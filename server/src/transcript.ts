/**
 * The one and only module that knows what Claude Code's session files look like.
 *
 * `~/.claude/projects/<encoded-cwd>/<session-id>.jsonl` is an internal format,
 * not a stable API, so everything here is written to survive drift:
 *
 *  - parsing is line by line, and one bad line never kills a transcript;
 *  - unknown event types are counted and skipped, never thrown on;
 *  - unknown content-block types degrade to nothing rather than crashing;
 *  - the encoded-directory naming scheme is treated as a hint, with a scan
 *    across all project directories as the fallback.
 *
 * If the format changes, this file is the only one that has to change.
 */

import { createReadStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { realpath } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { homedir } from 'node:os';
import path from 'node:path';
import type { ContentPart, Transcript, TranscriptMessage } from './types.js';

export const PROJECTS_ROOT = path.join(homedir(), '.claude', 'projects');

/** Event types we knowingly ignore. Anything outside this list is still skipped, but reported. */
const KNOWN_IGNORED = new Set([
  'summary',
  'system',
  'attachment',
  'file-history-snapshot',
  'last-prompt',
  'mode',
  'permission-mode',
  'queue-operation',
  'ai-title',
  'custom-title',
  'compact-boundary',
  'diagnostic',
  // Session-scoped scalar the CLI latches, with no message content. Seen on
  // any session the bare `claude` command has touched.
  'atis-latch',
]);

/**
 * Claude Code's directory name for a cwd: every character that is not
 * alphanumeric becomes a dash. Derived by observation, so it is only ever
 * used as a first guess -- `findSessionFile` falls back to a scan.
 */
export function encodeCwd(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/g, '-');
}

/**
 * Resolve a configured cwd to its real path.
 *
 * This matters more than it looks: the CLI records the resolved path, so a
 * project configured as `/tmp/x` lands in `-private-tmp-x` on macOS. Getting
 * this wrong is indistinguishable from "resume silently started a new
 * session", which is the failure mode this app exists to avoid.
 */
export async function resolveCwd(cwd: string): Promise<string> {
  try {
    return await realpath(cwd);
  } catch {
    return path.resolve(cwd);
  }
}

export function projectDirFor(resolvedCwd: string): string {
  return path.join(PROJECTS_ROOT, encodeCwd(resolvedCwd));
}

/**
 * Locate a session's transcript file.
 *
 * Tries the encoded directory first, then scans every project directory. The
 * scan is what keeps the app working if the encoding scheme ever changes.
 */
export async function findSessionFile(
  sessionId: string,
  resolvedCwd: string,
): Promise<{ file: string; dir: string; viaFallback: boolean } | null> {
  const preferred = projectDirFor(resolvedCwd);
  const direct = path.join(preferred, `${sessionId}.jsonl`);
  if (await isFile(direct)) return { file: direct, dir: preferred, viaFallback: false };

  let dirs: string[];
  try {
    dirs = await readdir(PROJECTS_ROOT);
  } catch {
    return null;
  }
  for (const d of dirs) {
    const candidate = path.join(PROJECTS_ROOT, d, `${sessionId}.jsonl`);
    if (await isFile(candidate)) {
      return { file: candidate, dir: path.join(PROJECTS_ROOT, d), viaFallback: true };
    }
  }
  return null;
}

async function isFile(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isFile();
  } catch {
    return false;
  }
}

/** True when the session has produced a transcript file at all. */
export async function sessionExists(sessionId: string, resolvedCwd: string): Promise<boolean> {
  return (await findSessionFile(sessionId, resolvedCwd)) !== null;
}

/**
 * Parse a session transcript into renderable messages.
 *
 * Returns an empty transcript (not an error) when the file does not exist yet:
 * a branch that has been created but never spoken to is a normal state.
 */
export async function readTranscript(
  sessionId: string,
  resolvedCwd: string,
): Promise<Transcript> {
  const empty: Transcript = {
    sessionId,
    cwds: [],
    messages: [],
    malformedLines: 0,
    skipped: {},
  };

  const found = await findSessionFile(sessionId, resolvedCwd);
  if (!found) return empty;
  return parseTranscriptFile(sessionId, found.file);
}

/** The parser proper, split out so it can be exercised against fixture files. */
export async function parseTranscriptFile(
  sessionId: string,
  file: string,
): Promise<Transcript> {
  const skipped: Record<string, number> = {};
  const cwds = new Set<string>();
  const messages: TranscriptMessage[] = [];
  const seen = new Set<string>();
  let malformedLines = 0;

  const rl = createInterface({
    input: createReadStream(file, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });

  for await (const rawLine of rl) {
    const line = rawLine.trim();
    if (!line) continue;

    let entry: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(line);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        malformedLines++;
        continue;
      }
      entry = parsed as Record<string, unknown>;
    } catch {
      malformedLines++;
      continue;
    }

    const cwd = entry['cwd'];
    if (typeof cwd === 'string') cwds.add(cwd);

    const type = typeof entry['type'] === 'string' ? (entry['type'] as string) : '<missing>';
    if (type !== 'user' && type !== 'assistant') {
      if (!KNOWN_IGNORED.has(type)) skipped[type] = (skipped[type] ?? 0) + 1;
      continue;
    }

    // Subagent traffic belongs to a different conversation than the one the
    // user is reading, and meta entries are the CLI talking to itself.
    if (entry['isSidechain'] === true) continue;
    if (entry['isMeta'] === true) continue;

    const uuid = typeof entry['uuid'] === 'string' ? (entry['uuid'] as string) : null;
    if (!uuid || seen.has(uuid)) continue;

    const parts = extractParts(entry['message']);
    if (parts.length === 0) continue;

    const text = parts
      .filter((p) => p.kind === 'text')
      .map((p) => (p as { text: string }).text)
      .join('\n')
      .trim();

    // Drop CLI bookkeeping that arrives dressed as a user turn.
    if (type === 'user' && parts.every((p) => p.kind === 'text') && isNoiseUserText(text)) {
      continue;
    }

    seen.add(uuid);
    messages.push({
      uuid,
      parentUuid: typeof entry['parentUuid'] === 'string' ? (entry['parentUuid'] as string) : null,
      role: type,
      timestamp: typeof entry['timestamp'] === 'string' ? (entry['timestamp'] as string) : null,
      parts,
      text,
    });
  }

  return { sessionId, cwds: [...cwds], messages, malformedLines, skipped };
}

/** Wrappers the CLI uses for its own plumbing, which are not things the user said. */
const NOISE_PATTERNS = [
  /^<local-command-caveat>/,
  /^<local-command-stdout>/,
  /^<command-name>/,
  /^<command-message>/,
  /^<system-reminder>[\s\S]*<\/system-reminder>$/,
  /^Caveat: The messages below were generated by the user while running local commands\./,
];

function isNoiseUserText(text: string): boolean {
  if (!text) return true;
  return NOISE_PATTERNS.some((re) => re.test(text));
}

/** Turn a `message` field into content parts, tolerating every shape seen in the wild. */
function extractParts(message: unknown): ContentPart[] {
  if (typeof message === 'string') {
    const t = message.trim();
    return t ? [{ kind: 'text', text: t }] : [];
  }
  if (!message || typeof message !== 'object') return [];

  const content = (message as Record<string, unknown>)['content'];
  if (typeof content === 'string') {
    const t = content.trim();
    return t ? [{ kind: 'text', text: t }] : [];
  }
  if (!Array.isArray(content)) return [];

  const parts: ContentPart[] = [];
  for (const rawBlock of content) {
    if (typeof rawBlock === 'string') {
      const t = rawBlock.trim();
      if (t) parts.push({ kind: 'text', text: t });
      continue;
    }
    if (!rawBlock || typeof rawBlock !== 'object') continue;
    const block = rawBlock as Record<string, unknown>;

    switch (block['type']) {
      case 'text': {
        const t = typeof block['text'] === 'string' ? block['text'].trim() : '';
        if (t) parts.push({ kind: 'text', text: t });
        break;
      }
      case 'thinking': {
        const t = typeof block['thinking'] === 'string' ? block['thinking'].trim() : '';
        if (t) parts.push({ kind: 'thinking', text: t });
        break;
      }
      case 'tool_use': {
        parts.push({
          kind: 'tool_use',
          name: typeof block['name'] === 'string' ? block['name'] : 'tool',
          id: typeof block['id'] === 'string' ? block['id'] : '',
          input: block['input'] ?? null,
        });
        break;
      }
      case 'tool_result': {
        parts.push({
          kind: 'tool_result',
          toolUseId: typeof block['tool_use_id'] === 'string' ? block['tool_use_id'] : null,
          text: flattenToolResult(block['content']),
          isError: block['is_error'] === true,
        });
        break;
      }
      default:
        // Unknown block type: skip it rather than guessing.
        break;
    }
  }
  return parts;
}

function flattenToolResult(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const chunks: string[] = [];
  for (const item of content) {
    if (typeof item === 'string') {
      chunks.push(item);
    } else if (item && typeof item === 'object') {
      const block = item as Record<string, unknown>;
      if (typeof block['text'] === 'string') chunks.push(block['text']);
      else if (block['type'] === 'image') chunks.push('[image]');
    }
  }
  return chunks.join('\n');
}
