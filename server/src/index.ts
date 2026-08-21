import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import cors from 'cors';
import express from 'express';
import type { Request, Response } from 'express';
import { runTurn } from './claude.js';
import type { RunEvent } from './claude.js';
import { config } from './config.js';
import { forkPrompt, previewFromText, titleFromText } from './prompt.js';
import { JsonStore } from './store.js';
import type { Store } from './store.js';
import { readTranscript, resolveCwd, sessionExists } from './transcript.js';
import type { Branch, Project } from './types.js';

const store: Store = new JsonStore(config.dataFile);
const app = express();

app.use(cors());
app.use(express.json({ limit: '2mb' }));

app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

/* ------------------------------------------------------------------ */
/* Projects                                                            */
/* ------------------------------------------------------------------ */

app.get('/api/projects', async (_req, res) => {
  const projects = await store.listProjects();
  res.json({ projects: await Promise.all(projects.map(withCwdHealth)) });
});

app.post('/api/projects', async (req, res) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  const rawCwd = typeof req.body?.cwd === 'string' ? req.body.cwd.trim() : '';
  if (!name || !rawCwd) {
    res.status(400).json({ error: 'name and cwd are required' });
    return;
  }

  // Pin the cwd once, resolved, at creation time. Every later SDK call uses
  // this exact string, which is what keeps resume pointing at real history.
  const cwd = await resolveCwd(expandHome(rawCwd));
  if (!(await isDirectory(cwd))) {
    res.status(400).json({ error: `Not a directory: ${cwd}` });
    return;
  }

  const project: Project = {
    id: randomUUID(),
    name,
    cwd,
    createdAt: new Date().toISOString(),
  };
  await store.addProject(project);
  res.status(201).json({ project: await withCwdHealth(project) });
});

/* ------------------------------------------------------------------ */
/* Branches                                                            */
/* ------------------------------------------------------------------ */

app.get('/api/projects/:id/branches', async (req, res) => {
  const project = await store.getProject(String(req.params.id));
  if (!project) {
    res.status(404).json({ error: 'no such project' });
    return;
  }
  const branches = await store.listBranches(project.id);
  const summaries = await Promise.all(branches.map((b) => summarise(b, project.cwd)));
  res.json({ project: await withCwdHealth(project), branches: summaries });
});

/** Create a root branch: a brand new Claude Code session, not yet spoken to. */
app.post('/api/projects/:id/branches', async (req, res) => {
  const project = await store.getProject(String(req.params.id));
  if (!project) {
    res.status(404).json({ error: 'no such project' });
    return;
  }
  const sessionId = randomUUID();
  const branch: Branch = {
    id: sessionId,
    projectId: project.id,
    sessionId,
    parentBranchId: null,
    forkPoint: null,
    title:
      typeof req.body?.title === 'string' && req.body.title.trim()
        ? req.body.title.trim()
        : 'New conversation',
    createdAt: new Date().toISOString(),
    ...(req.body?.ephemeral === true ? { ephemeral: true } : {}),
  };
  await store.addBranch(branch);
  res.status(201).json({ branch: await summarise(branch, project.cwd) });
});

app.patch('/api/branches/:id', async (req, res) => {
  const title = typeof req.body?.title === 'string' ? req.body.title : '';
  const branch = await store.updateBranch(String(req.params.id), { title });
  if (!branch) {
    res.status(404).json({ error: 'no such branch' });
    return;
  }
  res.json({ branch });
});

/**
 * Discard a branch that never became a conversation.
 *
 * The guards are the whole point: a branch with a transcript or with children
 * is somebody's history, and this route refuses rather than deciding for them.
 * That keeps the "sweep my abandoned sessions" policy on the client while the
 * rule about what is safe to remove stays here, in one place.
 */
app.delete('/api/branches/:id', async (req, res) => {
  const ctx = await loadBranch(String(req.params.id));
  if ('error' in ctx) {
    res.status(ctx.status).json({ error: ctx.error });
    return;
  }
  const { branch, project } = ctx;

  const siblings = await store.listBranches(project.id);
  if (siblings.some((b) => b.parentBranchId === branch.id)) {
    res.status(409).json({ error: 'this conversation has branches forked from it' });
    return;
  }
  if (await sessionExists(branch.sessionId, project.cwd)) {
    res.status(409).json({ error: 'this conversation has a transcript' });
    return;
  }

  await store.deleteBranch(branch.id);
  res.json({ deleted: branch.id });
});

app.get('/api/branches/:id/messages', async (req, res) => {
  const ctx = await loadBranch(String(req.params.id));
  if ('error' in ctx) {
    res.status(ctx.status).json({ error: ctx.error });
    return;
  }
  const { branch, project } = ctx;

  const transcript = await readTranscript(branch.sessionId, project.cwd);

  // Fork markers: which messages in this branch have children hanging off them.
  const siblings = await store.listBranches(project.id);
  const forksByMessage: Record<string, { id: string; title: string }[]> = {};
  for (const b of siblings) {
    if (b.forkPoint?.parentSessionId !== branch.sessionId) continue;
    const list = (forksByMessage[b.forkPoint.messageUuid] ??= []);
    list.push({ id: b.id, title: b.title });
  }

  res.json({
    branch,
    project: await withCwdHealth(project),
    messages: transcript.messages,
    warnings: transcriptWarnings(transcript, project.cwd),
    forksByMessage,
    parseHealth: {
      malformedLines: transcript.malformedLines,
      skipped: transcript.skipped,
    },
  });
});

/* ------------------------------------------------------------------ */
/* Talking to Claude                                                   */
/* ------------------------------------------------------------------ */

app.post('/api/branches/:id/messages', async (req, res) => {
  const ctx = await loadBranch(String(req.params.id));
  if ('error' in ctx) {
    res.status(ctx.status).json({ error: ctx.error });
    return;
  }
  const { branch, project } = ctx;

  const text = typeof req.body?.text === 'string' ? req.body.text : '';
  if (!text.trim()) {
    res.status(400).json({ error: 'text is required' });
    return;
  }

  // A branch that has never been spoken to has no session file yet, so the
  // first turn creates the session under our own id instead of resuming.
  const started = await sessionExists(branch.sessionId, project.cwd);

  const stream = runTurn({
    cwd: project.cwd,
    prompt: text,
    ...(started ? { resume: branch.sessionId } : { sessionId: branch.sessionId }),
    signal: abortSignalFor(req, res),
  });

  await pipeSse(res, stream, async () => {
    if (started) return;
    // The branch is now a real conversation: it can no longer be swept, and an
    // unnamed root gets its title from what the user actually opened with.
    await store.updateBranch(branch.id, {
      ephemeral: false,
      ...(branch.title === 'New conversation' ? { title: titleFromText(text) } : {}),
    });
  });
});

app.post('/api/branches/:id/fork', async (req, res) => {
  const ctx = await loadBranch(String(req.params.id));
  if ('error' in ctx) {
    res.status(ctx.status).json({ error: ctx.error });
    return;
  }
  const { branch: parent, project } = ctx;

  const messageUuid = String(req.body?.messageUuid ?? '').trim();
  const highlightedSpan = String(req.body?.highlightedSpan ?? '');
  const question = String(req.body?.question ?? '');
  if (!messageUuid || !highlightedSpan.trim() || !question.trim()) {
    res
      .status(400)
      .json({ error: 'messageUuid, highlightedSpan and question are all required' });
    return;
  }

  if (!(await sessionExists(parent.sessionId, project.cwd))) {
    res.status(409).json({ error: 'the parent branch has no transcript to fork from yet' });
    return;
  }

  const sessionId = randomUUID();
  const child: Branch = {
    id: sessionId,
    projectId: project.id,
    sessionId,
    parentBranchId: parent.id,
    forkPoint: {
      parentSessionId: parent.sessionId,
      messageUuid,
      highlightedSpan,
    },
    title: titleFromText(highlightedSpan, titleFromText(question)),
    createdAt: new Date().toISOString(),
  };
  await store.addBranch(child);

  // Tell the client which branch to navigate to before the model says anything,
  // so the UI can switch immediately and stream into the new branch.
  writeSseHeaders(res);
  writeSse(res, { type: 'branch', branch: await summarise(child, project.cwd) });

  const stream = runTurn({
    cwd: project.cwd,
    prompt: forkPrompt(highlightedSpan, question),
    sessionId,
    resume: parent.sessionId,
    resumeSessionAt: messageUuid,
    forkSession: true,
    signal: abortSignalFor(req, res),
  });

  await pipeSse(res, stream, undefined, { headersAlreadySent: true });
});

/* ------------------------------------------------------------------ */
/* Glossary (§7 nice-to-have)                                          */
/* ------------------------------------------------------------------ */

app.post('/api/branches/:id/glossary', async (req, res) => {
  const ctx = await loadBranch(String(req.params.id));
  if ('error' in ctx) {
    res.status(ctx.status).json({ error: ctx.error });
    return;
  }
  const { branch, project } = ctx;

  if (!(await sessionExists(branch.sessionId, project.cwd))) {
    res.status(409).json({ error: 'this branch has no conversation yet' });
    return;
  }

  const prompt = [
    'List the technical terms and jargon used in this conversation so far, with a one-line plain-English definition for each.',
    'Format each as `term — definition` on its own line. No preamble, no closing remark, at most 12 entries.',
    'Answer from the conversation only; do not use any tools.',
  ].join('\n');

  // Forked so the glossary question never enters the branch's own history.
  const stream = runTurn({
    cwd: project.cwd,
    prompt,
    sessionId: randomUUID(),
    resume: branch.sessionId,
    forkSession: true,
    signal: abortSignalFor(req, res),
  });

  let text = '';
  let failure: string | null = null;
  for await (const event of stream) {
    if (event.type === 'delta') text += event.text;
    if (event.type === 'error') failure = event.message;
  }
  if (!text.trim() && failure) {
    res.status(502).json({ error: failure });
    return;
  }
  res.json({ entries: parseGlossary(text) });
});

function parseGlossary(text: string): { term: string; definition: string }[] {
  const entries: { term: string; definition: string }[] = [];
  for (const rawLine of text.split('\n')) {
    const line = rawLine.replace(/^[-*\d.\s]+/, '').trim();
    const match = line.match(/^(.{1,60}?)\s*[—–:-]\s+(.+)$/);
    if (!match?.[1] || !match[2]) continue;
    entries.push({ term: match[1].replace(/[`*]/g, '').trim(), definition: match[2].trim() });
  }
  return entries;
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

async function loadBranch(
  id: string,
): Promise<{ branch: Branch; project: Project } | { error: string; status: number }> {
  const branch = await store.getBranch(id);
  if (!branch) return { error: 'no such branch', status: 404 };
  const project = await store.getProject(branch.projectId);
  if (!project) return { error: 'branch has no project', status: 500 };
  return { branch, project };
}

async function summarise(branch: Branch, cwd: string) {
  const transcript = await readTranscript(branch.sessionId, cwd);
  const visible = transcript.messages.filter((m) => m.text);
  const last = visible.at(-1);
  const parent = branch.parentBranchId ? await store.getBranch(branch.parentBranchId) : null;
  return {
    ...branch,
    parentTitle: parent?.title ?? null,
    messageCount: visible.length,
    lastActivity: last?.timestamp ?? branch.createdAt,
    preview: last ? previewFromText(last.text) : '',
    started: transcript.messages.length > 0,
  };
}

function transcriptWarnings(
  transcript: Awaited<ReturnType<typeof readTranscript>>,
  projectCwd: string,
): { code: string; message: string }[] {
  const warnings: { code: string; message: string }[] = [];
  const foreign = transcript.cwds.filter((c) => c !== projectCwd);
  if (foreign.length > 0) {
    warnings.push({
      code: 'cwd_mismatch',
      message: `This session was recorded under ${foreign.join(', ')}, but the project is pinned to ${projectCwd}. Claude Code stores sessions per directory, so resuming from here may not see this history.`,
    });
  }
  if (transcript.malformedLines > 0) {
    warnings.push({
      code: 'malformed_transcript_lines',
      message: `${transcript.malformedLines} line(s) of the session file could not be parsed and were skipped.`,
    });
  }
  const unknown = Object.keys(transcript.skipped);
  if (unknown.length > 0) {
    warnings.push({
      code: 'unknown_event_types',
      message: `Skipped unrecognised transcript event types: ${unknown.join(', ')}. The session file format may have changed.`,
    });
  }
  return warnings;
}

async function withCwdHealth(project: Project) {
  return { ...project, cwdExists: await isDirectory(project.cwd) };
}

async function isDirectory(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isDirectory();
  } catch {
    return false;
  }
}

function expandHome(p: string): string {
  if (p === '~' || p.startsWith('~/')) {
    return p.replace(/^~/, process.env['HOME'] ?? '~');
  }
  return p;
}

function abortSignalFor(req: Request, res: Response): AbortSignal {
  const controller = new AbortController();
  const abort = () => controller.abort();
  req.on('close', () => {
    if (!res.writableEnded) abort();
  });
  return controller.signal;
}

function writeSseHeaders(res: Response): void {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders?.();
}

function writeSse(res: Response, payload: unknown): void {
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

async function pipeSse(
  res: Response,
  stream: AsyncGenerator<RunEvent>,
  onFirstSuccess?: (() => Promise<void>) | undefined,
  opts: { headersAlreadySent?: boolean } = {},
): Promise<void> {
  if (!opts.headersAlreadySent) writeSseHeaders(res);
  let errored = false;
  try {
    for await (const event of stream) {
      if (event.type === 'error') errored = true;
      writeSse(res, event);
    }
    if (!errored && onFirstSuccess) await onFirstSuccess();
  } catch (err) {
    writeSse(res, {
      type: 'error',
      message: err instanceof Error ? err.message : String(err),
    });
  } finally {
    res.end();
  }
}

app.listen(config.port, () => {
  console.log(`[branchpoint] api on http://localhost:${config.port}`);
  console.log(`[branchpoint] metadata at ${config.dataFile}`);
});
