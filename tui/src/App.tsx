import { Box, Text, useApp, useInput } from 'ink';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api.js';
import type { Launch } from './cli.js';
import { SessionPicker } from './components/SessionPicker.js';
import { StatusBar } from './components/StatusBar.js';
import type { ModeBadge, Status } from './components/StatusBar.js';
import { Sidebar } from './components/Sidebar.js';
import { Transcript } from './components/Transcript.js';
import type { Selection } from './components/Transcript.js';
import { describe, truncate } from './format.js';
import {
  IDLE_STREAM,
  buildLines,
  computeWindow,
  computeWindowAtLine,
  messagesInWindow,
  streamBlocks,
  streamLines,
} from './layout.js';
import type { Stream } from './layout.js';
import * as ed from './editor.js';
import type { Buffer } from './editor.js';
import { composeRows, divider, draftWidth, forkChrome, insertRows } from './prompt.js';
import type { PromptRow } from './prompt.js';
import { currentDirectory, projectForDirectory } from './project.js';
import { matchSession, resumable, shortId } from './sessions.js';
import { flatten } from './tree.js';
import type { BranchSummary, MessagesResponse, Project, RunEvent } from './types.js';
import { useTerminalSize } from './useTerminalSize.js';
import type { LaidLine, WordRef } from './words.js';
import { moveByLine, segmentWords, spanBetween } from './words.js';

type Focus = 'sidebar' | 'transcript';
/** What the transcript is doing. The composer, when open, has a mode of its own. */
type Mode = 'normal' | 'visual';

interface Visual {
  message: number;
  /** Where the selection was pinned, or null while only the cursor moves. */
  anchor: number | null;
  cursor: number;
}

/** What a finished draft turns into. */
type Target = { kind: 'message' } | { kind: 'fork'; messageUuid: string; span: string };

interface Composer {
  target: Target;
  buffer: Buffer;
  /** INSERT when true; the composer's own NORMAL mode when false. */
  insert: boolean;
  /** First visible display row. Allowed past the last one; see `editor.follow`. */
  top: number;
  /** An operator or prefix waiting for the key that completes it: d, c, g, z. */
  pending: string | null;
  /** Snapshots for `u` and ctrl-r, newest last. */
  undo: Buffer[];
  redo: Buffer[];
}

interface Yank {
  text: string;
  /** Whether it was taken as whole lines, which is what decides how `p` puts it back. */
  lines: boolean;
}

const UNDO_DEPTH = 200;

const SPINNER = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

const NORMAL_HINT = 'i write · v select · n new · s resume · tab focus · r reload · q quit';
const VISUAL_HINT = 'h/l word · j/k line · v anchor · enter fork · esc cancel';

function badgeFor(composer: Composer | null, mode: Mode): ModeBadge {
  if (!composer) {
    return mode === 'visual'
      ? { label: 'VISUAL', color: 'magenta' }
      : { label: 'NORMAL', color: 'cyan' };
  }
  const fork = composer.target.kind === 'fork';
  if (composer.insert) {
    return fork ? { label: 'FORK', color: 'magenta' } : { label: 'INSERT', color: 'green' };
  }
  return fork ? { label: 'FORK EDIT', color: 'magenta' } : { label: 'EDIT', color: 'cyan' };
}

function hintFor(composer: Composer | null, mode: Mode): string {
  if (!composer) return mode === 'visual' ? VISUAL_HINT : NORMAL_HINT;
  const send = composer.target.kind === 'fork' ? 'enter fork' : 'enter send';
  return composer.insert
    ? `${send} · ctrl-j newline · esc edit mode`
    : `hjkl move · w/b word · x/dd cut · i insert · ${send} · esc leave`;
}

/**
 * Lay the draft out and decide how tall its pane is.
 *
 * The composer grows with what is written until it would take half the body,
 * and scrolls from there: the answer being replied to has to stay readable
 * while the reply is written.
 */
function fieldOf(
  c: Composer,
  fieldWidth: number,
  promptWidth: number,
  bodyHeight: number,
): { rows: ed.DraftRow[]; height: number } {
  const rows = ed.layoutDraft(c.buffer.text, fieldWidth);
  const chrome = c.target.kind === 'fork' ? forkChrome(c.target.span, promptWidth) : 0;
  const room = Math.max(2, Math.floor((bodyHeight - 3 - chrome) / 2));
  return { rows, height: Math.max(1, Math.min(rows.length, room)) };
}

function opened(target: Target, text: string): Composer {
  return { target, buffer: ed.buffer(text), insert: true, top: 0, pending: null, undo: [], redo: [] };
}

/** Snapshot the buffer so `u` has somewhere to go back to. */
function remember(c: Composer): Composer {
  return { ...c, undo: [...c.undo, c.buffer].slice(-UNDO_DEPTH), redo: [] };
}

function step(c: Composer, buffer: Buffer): Composer {
  return { ...c, buffer, pending: null };
}

/** Where an operator like `d` or `c` reaches when the motion after it is `input`. */
function motionRange(b: Buffer, motion: string): [number, number] | null {
  switch (motion) {
    case 'w':
      return [b.cursor, ed.wordForward(b, true).cursor];
    case 'e':
      return [b.cursor, ed.stepRight(b.text, ed.wordEnd(b, true).cursor)];
    case 'b':
      return [ed.wordBack(b, true).cursor, b.cursor];
    case '$':
      return [b.cursor, ed.lineEndOf(b.text, b.cursor)];
    case '0':
      return [ed.lineStartOf(b.text, b.cursor), b.cursor];
    case 'G':
      return [b.cursor, b.text.length];
    default:
      return null;
  }
}

/**
 * `p` and `P`.
 *
 * What was taken by lines goes back as lines, above or below the caret's own;
 * anything else goes back beside the caret. Vim's distinction, and the reason
 * `dd` then `p` moves a line rather than jamming it into the middle of one.
 */
function pasteInto(c: Composer, y: Yank, after: boolean): Composer {
  if (y.text === '') return c;
  const { text, cursor } = c.buffer;

  if (y.lines) {
    const body = y.text.replace(/\n$/, '');
    const at = after ? ed.lineEndOf(text, cursor) : ed.lineStartOf(text, cursor);
    const grown = after
      ? `${text.slice(0, at)}\n${body}${text.slice(at)}`
      : `${text.slice(0, at)}${body}\n${text.slice(at)}`;
    return step(remember(c), { text: grown, cursor: ed.settle(grown, at + (after ? 1 : 0), false), goal: null });
  }

  const at = after ? Math.min(ed.lineEndOf(text, cursor), ed.stepRight(text, cursor)) : cursor;
  const grown = `${text.slice(0, at)}${y.text}${text.slice(at)}`;
  return step(remember(c), {
    text: grown,
    cursor: ed.settle(grown, at + y.text.length - 1, false),
    goal: null,
  });
}

function undoInto(c: Composer): Composer {
  const prev = c.undo[c.undo.length - 1];
  if (!prev) return { ...c, pending: null };
  return {
    ...c,
    pending: null,
    buffer: { ...prev, cursor: ed.settle(prev.text, prev.cursor, false) },
    undo: c.undo.slice(0, -1),
    redo: [...c.redo, c.buffer],
  };
}

function redoInto(c: Composer): Composer {
  const next = c.redo[c.redo.length - 1];
  if (!next) return { ...c, pending: null };
  return {
    ...c,
    pending: null,
    buffer: { ...next, cursor: ed.settle(next.text, next.cursor, false) },
    redo: c.redo.slice(0, -1),
    undo: [...c.undo, c.buffer],
  };
}

/** The whole line plus the newline that ends it, which is what `dd` takes. */
function lineCut(text: string, at: number): [number, number] {
  const from = ed.lineStartOf(text, at);
  const to = ed.lineEndOf(text, at);
  if (to < text.length) return [from, to + 1];
  return [from > 0 ? from - 1 : from, to];
}

/** `list` never reaches here: it prints and exits before the terminal is taken. */
export function App({ launch }: { launch: Exclude<Launch, { kind: 'list' }> }) {
  const { exit } = useApp();
  const { columns, rows } = useTerminalSize();

  const [projects, setProjects] = useState<Project[] | null>(null);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [branches, setBranches] = useState<BranchSummary[]>([]);
  const [cursorId, setCursorId] = useState<string | null>(null);
  const [branchId, setBranchId] = useState<string | null>(null);
  const [view, setView] = useState<MessagesResponse | null>(null);
  const [focus, setFocus] = useState<Focus>('sidebar');
  const [cursor, setCursor] = useState(0);
  const [status, setStatus] = useState<Status | null>(null);

  const [mode, setMode] = useState<Mode>('normal');
  const [visual, setVisual] = useState<Visual | null>(null);
  const [composer, setComposer] = useState<Composer | null>(null);
  /**
   * The message draft kept while the composer is shut.
   *
   * Escape leaving the composer must never be expensive, or nobody will use
   * the mode it leads to; so it puts the draft down here instead of binning it.
   */
  const [stash, setStash] = useState('');
  /** A message typed during someone else's turn, waiting for it to end. */
  const [queued, setQueued] = useState<{ branchId: string; text: string } | null>(null);
  const [stream, setStream] = useState<Stream>(IDLE_STREAM);
  const [tick, setTick] = useState(0);
  /** Non-null while the resume list is up, holding its cursor. */
  const [picker, setPicker] = useState<{ cursor: number } | null>(null);

  const pending = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  /** What the last cut or yank took, for `p`. */
  const yank = useRef<Yank>({ text: '', lines: false });
  /** Whether a bare ctrl-c has already been pressed with nothing to stop. */
  const armed = useRef(false);
  /** Whether the launch flags have been acted on; they apply to the first project only. */
  const launched = useRef(false);
  /** The branch list as of the last render, readable from quit handlers. */
  const branchesRef = useRef<BranchSummary[]>([]);

  const project = useMemo(
    () => projects?.find((p) => p.id === projectId) ?? null,
    [projects, projectId],
  );
  const treeRows = useMemo(() => flatten(branches), [branches]);

  /* ---------------------------------------------------------------- */

  /**
   * Open the project for the directory the command was run in, making it on
   * the first visit. Running `branchpoint` somewhere new should start a
   * conversation there, not ask a question about it first.
   */
  const bootstrap = useCallback(async () => {
    const { projects: list } = await api.listProjects();
    const cwd = await currentDirectory();
    try {
      const resolved = await projectForDirectory(cwd, list);
      setProjects(resolved.projects);
      setProjectId(resolved.project.id);
    } catch (e) {
      // A directory that cannot become a project is no reason to show nothing.
      setStatus({ kind: 'error', text: describe(e) });
      setProjects(list);
      setProjectId(list[0]?.id ?? null);
    }
  }, []);

  const loadBranches = useCallback(async (id: string) => {
    const { branches: list } = await api.listBranches(id);
    setBranches(list);
    return list;
  }, []);

  const loadMessages = useCallback(async (id: string) => {
    const ticket = (pending.current += 1);
    const data = await api.messages(id);
    // A slow response for a branch the user has already left is not news.
    if (ticket !== pending.current) return;
    setView(data);
    setCursor(Math.max(0, data.messages.length - 1));
  }, []);

  const openBranch = useCallback((branch: BranchSummary) => {
    setBranches((list) => (list.some((b) => b.id === branch.id) ? list : [...list, branch]));
    setCursorId(branch.id);
    setBranchId(branch.id);
    setFocus('transcript');
  }, []);

  /**
   * Start a conversation and open it.
   *
   * It is marked ephemeral, which is what lets an abandoned one be cleaned up
   * later: Claude Code writes nothing to disk until the first turn, and a
   * front-end that has to mint the session id up front should not be the
   * reason the list fills with conversations nobody had.
   */
  const newBranch = useCallback(async () => {
    if (!projectId) return null;
    try {
      const { branch } = await api.createBranch(projectId, { ephemeral: true });
      openBranch(branch);
      return branch;
    } catch (e) {
      setStatus({ kind: 'error', text: describe(e) });
      return null;
    }
  }, [projectId, openBranch]);

  /** Conversations abandoned before anything was said. See `newBranch`. */
  const abandoned = useCallback(
    (list: readonly BranchSummary[]) =>
      list.filter(
        (b) => b.ephemeral && !b.started && !list.some((child) => child.parentBranchId === b.id),
      ),
    [],
  );

  /**
   * Drop abandoned conversations, and return what survived.
   *
   * The server refuses to delete anything with a transcript or a fork hanging
   * off it, so a refusal here is information, not a failure: the branch is
   * real and stays.
   */
  const sweep = useCallback(
    async (list: BranchSummary[]) => {
      const doomed = abandoned(list);
      if (doomed.length === 0) return list;
      const removed = new Set<string>();
      await Promise.all(
        doomed.map(async (b) => {
          try {
            await api.deleteBranch(b.id);
            removed.add(b.id);
          } catch {
            // Kept by the server's own rules. Nothing to report.
          }
        }),
      );
      if (removed.size === 0) return list;
      const survivors = list.filter((b) => !removed.has(b.id));
      setBranches(survivors);
      return survivors;
    },
    [abandoned],
  );

  useEffect(() => {
    bootstrap().catch((e) => setStatus({ kind: 'error', text: describe(e) }));
  }, [bootstrap]);

  /**
   * Decide what is open when the command starts, from how it was invoked.
   *
   * This is the whole point of the session flags: a bare `branchpoint` is a
   * fresh conversation the way a bare `claude` is, and reopening an old one
   * is something you ask for by name or pick from a list.
   */
  const applyLaunch = useCallback(
    async (pid: string) => {
      const list = await sweep(await loadBranches(pid));
      const sessions = resumable(list);

      if (launch.kind === 'continue') {
        const latest = sessions[0];
        if (latest) {
          openBranch(latest);
          return;
        }
        setStatus({ kind: 'info', text: 'nothing to continue here, so this is a new one' });
      }

      if (launch.kind === 'resume') {
        if (launch.id !== null) {
          const found = matchSession(list, launch.id);
          if (found.ok) {
            openBranch(found.branch);
            return;
          }
          // A named id that misses is worth saying out loud, then the list is
          // the fastest way to find what was meant.
          setStatus({ kind: 'error', text: found.reason });
        }
        if (sessions.length > 0) {
          setPicker({ cursor: 0 });
          return;
        }
        setStatus(
          (current) =>
            current ?? { kind: 'info', text: 'nothing to resume here, so this is a new one' },
        );
      }

      await newBranch();
    },
    [launch, loadBranches, sweep, openBranch, newBranch],
  );

  useEffect(() => {
    if (!projectId) return;

    // The launch flags describe how the command started, so they are spent on
    // the first project only. Switching with 1-9 afterwards is a plain move:
    // show that project's tree and open the branch at the top of it.
    if (!launched.current) {
      launched.current = true;
      applyLaunch(projectId).catch((e) => setStatus({ kind: 'error', text: describe(e) }));
      return;
    }
    loadBranches(projectId)
      .then((list) => {
        const first = flatten(list)[0]?.branch.id ?? null;
        setCursorId(first);
        setBranchId(first);
      })
      .catch((e) => setStatus({ kind: 'error', text: describe(e) }));
  }, [projectId, applyLaunch, loadBranches]);

  useEffect(() => {
    branchesRef.current = branches;
  }, [branches]);

  useEffect(() => {
    if (!branchId) {
      setView(null);
      return;
    }
    setVisual(null);
    loadMessages(branchId).catch((e) => setStatus({ kind: 'error', text: describe(e) }));
  }, [branchId, loadMessages]);

  useEffect(() => {
    if (!stream.active) return;
    const timer = setInterval(() => setTick((n) => n + 1), 120);
    return () => clearInterval(timer);
  }, [stream.active]);

  const reload = useCallback(() => {
    setStatus({ kind: 'info', text: 'reloading…' });
    const work = [
      projectId ? loadBranches(projectId) : Promise.resolve(),
      branchId ? loadMessages(branchId) : Promise.resolve(),
    ];
    Promise.all(work)
      .then(() => setStatus(null))
      .catch((e) => setStatus({ kind: 'error', text: describe(e) }));
  }, [projectId, branchId, loadBranches, loadMessages]);

  /* ---------------------------------------------------------------- */

  /** Fold one SSE event into the pending turn. */
  const reduce = useCallback((event: RunEvent) => {
    switch (event.type) {
      case 'delta':
        setStream((s) => ({ ...s, draft: s.draft + event.text, label: null }));
        break;
      case 'tool':
        setStream((s) => ({ ...s, tools: [...s.tools, event.name] }));
        break;
      case 'warning':
      case 'notice':
        setStream((s) => ({ ...s, notices: [...s.notices, event.message] }));
        break;
      case 'error':
        setStatus({ kind: 'error', text: event.message });
        break;
      default:
        break;
    }
  }, []);

  const settle = useCallback(
    async (target: string) => {
      setStream(IDLE_STREAM);
      try {
        await loadMessages(target);
        if (projectId) await loadBranches(projectId);
      } catch (e) {
        setStatus({ kind: 'error', text: describe(e) });
      }
    },
    [loadMessages, loadBranches, projectId],
  );

  const send = useCallback(
    async (target: string, text: string) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setStatus(null);
      setStream({ ...IDLE_STREAM, active: true, userText: text });
      try {
        await api.send(target, text, reduce, controller.signal);
      } catch (e) {
        if (!controller.signal.aborted) setStatus({ kind: 'error', text: describe(e) });
      }
      await settle(target);
    },
    [reduce, settle],
  );

  /**
   * Send what was typed during someone else's turn, once that turn is over.
   *
   * It goes to the branch it was written in, not to whatever is on screen by
   * then: waiting for an answer is no reason to be pinned to one view.
   */
  useEffect(() => {
    if (stream.active || queued === null) return;
    const { branchId: target, text } = queued;
    setQueued(null);
    void send(target, text);
  }, [stream.active, queued, send]);

  const fork = useCallback(
    async (messageUuid: string, span: string, question: string) => {
      if (!branchId) return;
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      let child: BranchSummary | null = null;
      setStatus(null);
      setStream({ ...IDLE_STREAM, active: true, label: 'branching…' });

      try {
        await api.fork(
          branchId,
          { messageUuid, highlightedSpan: span, question },
          (event) => {
            if (event.type === 'branch') {
              child = event.branch;
              // Switch straight away so the answer streams into the new branch,
              // which is where the attention already went.
              setBranches((list) => [...list, event.branch]);
              setCursorId(event.branch.id);
              setBranchId(event.branch.id);
              setStream((s) => ({ ...s, label: null, userText: question }));
              return;
            }
            reduce(event);
          },
          controller.signal,
        );
      } catch (e) {
        if (!controller.signal.aborted) setStatus({ kind: 'error', text: describe(e) });
      }
      await settle((child as BranchSummary | null)?.id ?? branchId);
    },
    [branchId, reduce, settle],
  );

  /* ---------------------------------------------------------------- */

  const messages = view?.messages ?? [];
  const warnings = view?.warnings ?? [];
  const sessions = useMemo(() => resumable(branches), [branches]);

  const height = Math.max(6, rows - 1);
  const sidebarWidth = Math.max(20, Math.min(32, Math.floor(columns * 0.35)));
  const transcriptWidth = Math.max(20, columns - sidebarWidth - 1);
  const textWidth = Math.max(8, transcriptWidth - 4);
  const bodyHeight = Math.max(3, height - 1 - (warnings.length > 0 ? 1 : 0));

  const spinner = SPINNER[tick % SPINNER.length] ?? '·';

  const promptWidth = Math.max(8, transcriptWidth - 2);
  const fieldWidth = draftWidth(promptWidth);
  const draftRows = useMemo(
    () => (composer ? ed.layoutDraft(composer.buffer.text, fieldWidth) : []),
    [composer, fieldWidth],
  );
  const chrome =
    composer?.target.kind === 'fork' ? forkChrome(composer.target.span, promptWidth) : 0;
  /**
   * How tall the composer may grow before it starts scrolling instead.
   *
   * Never more than half the pane: the answer being replied to has to stay
   * readable while the reply is being written.
   */
  const fieldHeight = composer
    ? Math.max(1, Math.min(draftRows.length, Math.max(2, Math.floor((bodyHeight - 3 - chrome) / 2))))
    : 0;

  const promptRows = useMemo(() => {
    const notice: PromptRow[] =
      queued === null
        ? []
        : [
            {
              text: `⏎ queued · ctrl-c drops it · ${truncate(queued.text, Math.max(10, promptWidth - 32))}`,
              dim: true,
              color: 'yellow',
            },
          ];
    if (!composer) return notice.length > 0 ? [divider(promptWidth), ...notice] : [];

    const field = {
      rows: draftRows,
      cursor: composer.buffer.cursor,
      insert: composer.insert,
      top: composer.top,
      height: fieldHeight,
    };
    return composer.target.kind === 'fork'
      ? composeRows(composer.target.span, field, promptWidth, notice)
      : insertRows(field, promptWidth, notice);
  }, [composer, draftRows, fieldHeight, promptWidth, queued]);

  const paneRows = Math.max(1, bodyHeight - 2 - promptRows.length);

  const lines = useMemo(
    () => [
      ...buildLines(messages, view?.forksByMessage ?? {}, textWidth),
      ...streamLines(stream, textWidth, messages.length, spinner),
    ],
    [messages, view?.forksByMessage, textWidth, stream, spinner],
  );

  const blocks = messages.length + streamBlocks(stream);
  const at = stream.active ? Math.max(0, blocks - 1) : Math.min(cursor, Math.max(0, blocks - 1));

  // While words are being selected the view follows the word, not the message,
  // or the selection would vanish off the top of a long answer.
  const cursorLine = visual
    ? lines.findIndex(
        (l) => l.message === visual.message && l.words?.some((w) => w.word === visual.cursor),
      )
    : -1;
  const visibleWindow = useMemo(
    () =>
      cursorLine >= 0
        ? computeWindowAtLine(lines, cursorLine, paneRows)
        : computeWindow(lines, at, paneRows),
    [lines, at, cursorLine, paneRows],
  );

  const visualText = visual ? (messages[visual.message]?.text ?? '') : '';
  const visualWords = useMemo(() => segmentWords(visualText), [visualText]);
  const visualLines = useMemo<LaidLine[]>(
    () =>
      visual
        ? lines
            .filter((l) => l.message === visual.message && l.words)
            .map((l) => ({ text: l.text, words: l.words as WordRef[] }))
        : [],
    [lines, visual],
  );

  const selection: Selection | null = visual
    ? {
        message: visual.message,
        from: Math.min(visual.anchor ?? visual.cursor, visual.cursor),
        to: Math.max(visual.anchor ?? visual.cursor, visual.cursor),
      }
    : null;

  const moveBranch = useCallback(
    (delta: number) => {
      if (treeRows.length === 0) return;
      const index = treeRows.findIndex((r) => r.branch.id === cursorId);
      const next = Math.min(Math.max((index === -1 ? 0 : index) + delta, 0), treeRows.length - 1);
      setCursorId(treeRows[next]?.branch.id ?? null);
    },
    [treeRows, cursorId],
  );

  const moveMessage = useCallback(
    (delta: number) => {
      if (blocks === 0) return;
      setCursor((c) => Math.min(Math.max(c + delta, 0), blocks - 1));
    },
    [blocks],
  );

  const moveWord = useCallback(
    (delta: number) => {
      setVisual((v) =>
        v ? { ...v, cursor: clamp(v.cursor + delta, 0, visualWords.length - 1) } : v,
      );
    },
    [visualWords.length],
  );

  /**
   * Leave, taking any conversation nobody spoke in with us.
   *
   * The same sweep runs at startup, so a crash or a `kill` is tidied up on the
   * next run; doing it here as well means the usual exit leaves nothing behind
   * for the next run to explain.
   */
  const quit = useCallback(async () => {
    abortRef.current?.abort();
    await Promise.all(
      abandoned(branchesRef.current).map((b) => api.deleteBranch(b.id).catch(() => undefined)),
    );
    exit();
  }, [abandoned, exit]);

  const enterVisual = useCallback(() => {
    const message = messages[cursor];
    if (!message) return;
    if (message.role !== 'assistant' || message.text.trim() === '') {
      setStatus({ kind: 'info', text: 'only an assistant message can be forked' });
      return;
    }
    setVisual({ message: cursor, anchor: null, cursor: 0 });
    setMode('visual');
    setStatus(null);
  }, [messages, cursor]);

  /* ---------------------------------------------------------------- */

  const openComposer = useCallback(
    (target: Target, text: string) => {
      const seed = opened(target, text);
      const { rows, height } = fieldOf(seed, fieldWidth, promptWidth, bodyHeight);
      const row = ed.rowOfOffset(rows, seed.buffer.cursor);
      setComposer({ ...seed, top: ed.follow(0, row, rows.length, height) });
      setFocus('transcript');
      setStatus(null);
    },
    [fieldWidth, promptWidth, bodyHeight],
  );

  /**
   * Put the composer away, keeping what was in it.
   *
   * Leaving the composer has to be cheap or nobody will use the mode it leads
   * to, so Escape sets the draft down rather than throwing it away.
   */
  const closeComposer = useCallback((c: Composer) => {
    if (c.target.kind === 'message') {
      setStash(c.buffer.text);
      if (c.buffer.text.trim() !== '') {
        setStatus({ kind: 'info', text: 'draft kept · i picks it back up' });
      }
    }
    setComposer(null);
  }, []);

  /**
   * Change the composer, then move its window the least it can to keep the
   * caret in sight. `chase` is off for the keys whose whole point is to move
   * the window somewhere the caret would otherwise drag it back from.
   */
  const apply = useCallback(
    (change: (c: Composer, rows: ed.DraftRow[], height: number) => Composer, chase = true) => {
      setComposer((c) => {
        if (!c) return c;
        const before = fieldOf(c, fieldWidth, promptWidth, bodyHeight);
        const next = change(c, before.rows, before.height);
        if (!chase) return next;
        const after = fieldOf(next, fieldWidth, promptWidth, bodyHeight);
        const row = ed.rowOfOffset(after.rows, next.buffer.cursor);
        return { ...next, top: ed.follow(next.top, row, after.rows.length, after.height) };
      });
    },
    [fieldWidth, promptWidth, bodyHeight],
  );

  /** Cut a range out, remembering it for `p`. */
  const take = useCallback((c: Composer, from: number, to: number, lines: boolean, insert: boolean) => {
    const { buffer, taken } = ed.cut(c.buffer, from, to, insert);
    if (taken !== '') yank.current = { text: taken, lines };
    return { ...step(remember(c), buffer), insert };
  }, []);

  const submit = useCallback(
    (c: Composer) => {
      const text = c.buffer.text.trim();

      if (c.target.kind === 'fork') {
        if (text === '') {
          setStatus({ kind: 'info', text: 'ask something first' });
          return;
        }
        if (stream.active) {
          setStatus({ kind: 'info', text: 'still answering · ctrl-c to stop, then fork' });
          return;
        }
        const { messageUuid, span } = c.target;
        setComposer(null);
        setVisual(null);
        setMode('normal');
        void fork(messageUuid, span, text);
        return;
      }

      setComposer(null);
      setStash('');
      if (text === '' || !branchId) return;
      // Typing through someone else's turn is normal; losing what was typed
      // when it ends is not, so the message waits its turn instead.
      if (stream.active) {
        setQueued({ branchId, text });
        setStatus({ kind: 'info', text: 'queued · it sends when this turn ends' });
        return;
      }
      void send(branchId, text);
    },
    [branchId, stream.active, fork, send],
  );

  const openFork = useCallback(() => {
    if (!visual) return;
    const message = messages[visual.message];
    if (!message) return;
    const span = spanBetween(
      message.text,
      visualWords,
      visual.anchor ?? visual.cursor,
      visual.cursor,
    );
    if (span.trim() === '') {
      setStatus({ kind: 'info', text: 'nothing selected' });
      return;
    }
    openComposer({ kind: 'fork', messageUuid: message.uuid, span }, '');
  }, [visual, messages, visualWords, openComposer]);

  /* ---------------------------------------------------------------- */

  useInput((input, key) => {
    const typed = input !== '' && !key.ctrl && !key.meta && !key.return && !key.escape && !key.tab;

    /*
     * Ctrl-C is the one key that means the same thing everywhere: stop.
     *
     * It is the only way to interrupt an answer, which is what frees Escape to
     * be nothing but a mode key, whatever is running. With nothing to stop it
     * falls back to the terminal's other contract and offers to leave, but
     * only on the second press, so a habitual ctrl-c never costs a draft.
     */
    if (key.ctrl && input === 'c') {
      if (stream.active || queued !== null) {
        abortRef.current?.abort();
        setQueued(null);
        setStatus({ kind: 'info', text: 'stopped' });
        armed.current = false;
        return;
      }
      if (armed.current) {
        void quit();
        return;
      }
      armed.current = true;
      setStatus({ kind: 'info', text: 'nothing running · ctrl-c again to quit' });
      return;
    }
    armed.current = false;

    if (picker) {
      const move = (delta: number) =>
        setPicker((pv) =>
          pv ? { cursor: clamp(pv.cursor + delta, 0, sessions.length - 1) } : pv,
        );
      if (key.escape) {
        setPicker(null);
        // Cancelling a picker that was the whole invocation leaves nothing
        // open, and an empty screen is not an answer: start a conversation.
        if (!branchId) void newBranch();
        return;
      }
      if (input === 'q') {
        void quit();
        return;
      }
      if (key.return) {
        const chosen = sessions[picker.cursor];
        setPicker(null);
        if (chosen) openBranch(chosen);
        else if (!branchId) void newBranch();
        return;
      }
      if (input === 'j' || key.downArrow) move(1);
      else if (input === 'k' || key.upArrow) move(-1);
      else if (input === 'g') setPicker({ cursor: 0 });
      else if (input === 'G') setPicker({ cursor: Math.max(0, sessions.length - 1) });
      else if (input === 'n') {
        setPicker(null);
        void newBranch();
      }
      return;
    }

    if (composer) {
      const c = composer;
      const b = c.buffer;

      /* --- meant the same in both submodes ------------------------ */

      if (key.escape) {
        // Escape is scoped to the innermost thing that owns it: it steps out
        // of INSERT, then out of the composer, and never touches a running
        // turn. Stopping the answer is ctrl-c, and only ctrl-c.
        if (c.pending !== null) apply((cur) => ({ ...cur, pending: null }));
        else if (c.insert) apply((cur) => ({ ...step(cur, ed.left(cur.buffer, false)), insert: false }));
        else closeComposer(c);
        return;
      }

      // Ctrl-J, alt-enter, and a trailing backslash: three ways to say that
      // this line continues, because terminals disagree about the first two.
      const newline = input === '\n' || (key.return && key.meta);
      const continued = key.return && c.insert && b.text.slice(0, b.cursor).endsWith('\\');
      if (newline || continued) {
        apply((cur) => ({
          ...step(remember(cur), ed.insertText(continued ? ed.deleteBack(cur.buffer) : cur.buffer, '\n')),
          insert: true,
        }));
        return;
      }
      if (key.return) {
        submit(c);
        return;
      }

      /* --- INSERT ------------------------------------------------- */

      if (c.insert) {
        if (key.backspace || key.delete) {
          apply((cur) => step(remember(cur), ed.deleteBack(cur.buffer)));
          return;
        }
        if (key.ctrl) {
          if (input === 'h') apply((cur) => step(remember(cur), ed.deleteBack(cur.buffer)));
          else if (input === 'd') apply((cur) => step(remember(cur), ed.deleteForward(cur.buffer, true)));
          else if (input === 'w') apply((cur) => step(remember(cur), ed.deleteWordBack(cur.buffer)));
          else if (input === 'u') {
            apply((cur) => take(cur, ed.lineStartOf(cur.buffer.text, cur.buffer.cursor), cur.buffer.cursor, false, true));
          } else if (input === 'k') {
            apply((cur) => take(cur, cur.buffer.cursor, ed.lineEndOf(cur.buffer.text, cur.buffer.cursor), false, true));
          } else if (input === 'a') apply((cur, rows) => step(cur, ed.rowStart(cur.buffer, rows)));
          else if (input === 'e') apply((cur, rows) => step(cur, ed.rowEnd(cur.buffer, rows, true)));
          return;
        }
        if (key.meta) {
          if (input === 'b' || key.leftArrow) apply((cur) => step(cur, ed.wordBack(cur.buffer, true)));
          else if (input === 'f' || key.rightArrow) apply((cur) => step(cur, ed.wordForward(cur.buffer, true)));
          return;
        }
        if (key.leftArrow) apply((cur) => step(cur, ed.left(cur.buffer, true)));
        else if (key.rightArrow) apply((cur) => step(cur, ed.right(cur.buffer, true)));
        else if (key.upArrow) apply((cur, rows) => step(cur, ed.vertical(cur.buffer, rows, -1, true)));
        else if (key.downArrow) apply((cur, rows) => step(cur, ed.vertical(cur.buffer, rows, 1, true)));
        else if (typed) apply((cur) => step(remember(cur), ed.insertText(cur.buffer, input)));
        return;
      }

      /* --- the composer's own NORMAL ------------------------------ */

      if (c.pending === 'g') {
        apply((cur) => (input === 'g' ? step(cur, ed.bufferStart(cur.buffer)) : { ...cur, pending: null }));
        return;
      }
      if (c.pending === 'z') {
        const where = input === 't' ? 'top' : input === 'b' ? 'bottom' : input === 'z' ? 'center' : null;
        apply(
          (cur, rows, height) =>
            where === null
              ? { ...cur, pending: null }
              : {
                  ...cur,
                  pending: null,
                  top: ed.place(where, ed.rowOfOffset(rows, cur.buffer.cursor), rows.length, height),
                },
          false,
        );
        return;
      }
      if (c.pending === 'd' || c.pending === 'c') {
        const op = c.pending;
        const whole = input === op;
        apply((cur) => {
          const text = cur.buffer.text;
          const at = cur.buffer.cursor;
          if (whole) {
            const [from, to] = op === 'd' ? lineCut(text, at) : [ed.lineStartOf(text, at), ed.lineEndOf(text, at)];
            return take(cur, from, to, op === 'd', op === 'c');
          }
          const range = motionRange(cur.buffer, input);
          if (range === null) return { ...cur, pending: null };
          return take(cur, range[0], range[1], false, op === 'c');
        });
        return;
      }

      if (key.ctrl) {
        const scroll = (delta: number) =>
          apply((cur, rows, height) => {
            const row = ed.rowOfOffset(rows, cur.buffer.cursor);
            const moved = ed.scrollBy(cur.top, row, rows.length, height, delta);
            return {
              ...cur,
              top: moved.top,
              buffer: {
                ...cur.buffer,
                cursor: ed.offsetAt(rows, moved.row, cur.buffer.cursor - (rows[row]?.start ?? 0), false),
              },
            };
          }, false);

        if (input === 'e') scroll(1);
        else if (input === 'y') scroll(-1);
        else if (input === 'd') scroll(Math.max(1, Math.floor(fieldHeight / 2)));
        else if (input === 'u') scroll(-Math.max(1, Math.floor(fieldHeight / 2)));
        else if (input === 'r') apply((cur) => redoInto(cur));
        return;
      }

      if (input === 'i') apply((cur) => ({ ...cur, insert: true, pending: null }));
      else if (input === 'a') apply((cur) => ({ ...step(cur, ed.right(cur.buffer, true)), insert: true }));
      else if (input === 'I') apply((cur, rows) => ({ ...step(cur, ed.firstNonBlank(cur.buffer, rows)), insert: true }));
      else if (input === 'A') apply((cur, rows) => ({ ...step(cur, ed.rowEnd(cur.buffer, rows, true)), insert: true }));
      else if (input === 'o' || input === 'O') {
        apply((cur) => {
          const text = cur.buffer.text;
          const at = input === 'o' ? ed.lineEndOf(text, cur.buffer.cursor) : ed.lineStartOf(text, cur.buffer.cursor);
          const grown = `${text.slice(0, at)}\n${text.slice(at)}`;
          const landing = input === 'o' ? at + 1 : at;
          return { ...step(remember(cur), { text: grown, cursor: landing, goal: null }), insert: true };
        });
      } else if (input === 'h' || key.leftArrow) apply((cur) => step(cur, ed.left(cur.buffer, false)));
      else if (input === 'l' || key.rightArrow) apply((cur) => step(cur, ed.right(cur.buffer, false)));
      else if (input === 'j' || key.downArrow) apply((cur, rows) => step(cur, ed.vertical(cur.buffer, rows, 1, false)));
      else if (input === 'k' || key.upArrow) apply((cur, rows) => step(cur, ed.vertical(cur.buffer, rows, -1, false)));
      else if (input === 'w') apply((cur) => step(cur, ed.wordForward(cur.buffer, false)));
      else if (input === 'b') apply((cur) => step(cur, ed.wordBack(cur.buffer, false)));
      else if (input === 'e') apply((cur) => step(cur, ed.wordEnd(cur.buffer, false)));
      else if (input === '0') apply((cur, rows) => step(cur, ed.rowStart(cur.buffer, rows)));
      else if (input === '^') apply((cur, rows) => step(cur, ed.firstNonBlank(cur.buffer, rows)));
      else if (input === '$') apply((cur, rows) => step(cur, ed.rowEnd(cur.buffer, rows, false)));
      else if (input === 'g' || input === 'z' || input === 'd' || input === 'c') {
        apply((cur) => ({ ...cur, pending: input }));
      } else if (input === 'G') apply((cur) => step(cur, ed.bufferEnd(cur.buffer, false)));
      else if (input === 'x') apply((cur) => take(cur, cur.buffer.cursor, ed.stepRight(cur.buffer.text, cur.buffer.cursor), false, false));
      else if (input === 'X') apply((cur) => take(cur, ed.stepLeft(cur.buffer.text, cur.buffer.cursor), cur.buffer.cursor, false, false));
      else if (input === 'D') apply((cur) => take(cur, cur.buffer.cursor, ed.lineEndOf(cur.buffer.text, cur.buffer.cursor), false, false));
      else if (input === 'C') apply((cur) => take(cur, cur.buffer.cursor, ed.lineEndOf(cur.buffer.text, cur.buffer.cursor), false, true));
      else if (input === 's') apply((cur) => take(cur, cur.buffer.cursor, ed.stepRight(cur.buffer.text, cur.buffer.cursor), false, true));
      else if (input === 'S') {
        apply((cur) => take(cur, ed.lineStartOf(cur.buffer.text, cur.buffer.cursor), ed.lineEndOf(cur.buffer.text, cur.buffer.cursor), false, true));
      } else if (input === 'p' || input === 'P') {
        apply((cur) => pasteInto(cur, yank.current, input === 'p'));
      }
      else if (input === 'u') apply((cur) => undoInto(cur));
      return;
    }

    if (mode === 'visual') {
      if (key.escape) {
        setVisual(null);
        setMode('normal');
        return;
      }
      if (input === 'v' || input === ' ') {
        setVisual((v) => (v ? { ...v, anchor: v.anchor === null ? v.cursor : null } : v));
        return;
      }
      if (input === 'h' || input === 'b' || key.leftArrow) moveWord(-1);
      else if (input === 'l' || input === 'w' || key.rightArrow) moveWord(1);
      else if (input === 'j' || key.downArrow) {
        setVisual((v) => (v ? { ...v, cursor: moveByLine(visualLines, v.cursor, 1) } : v));
      } else if (input === 'k' || key.upArrow) {
        setVisual((v) => (v ? { ...v, cursor: moveByLine(visualLines, v.cursor, -1) } : v));
      } else if (input === '0') setVisual((v) => (v ? { ...v, cursor: 0 } : v));
      else if (input === '$') {
        setVisual((v) => (v ? { ...v, cursor: Math.max(0, visualWords.length - 1) } : v));
      } else if (key.return || input === 'f') openFork();
      return;
    }

    /* NORMAL */

    if (key.escape) {
      // Escape here has nothing left to leave, so it clears the last message
      // rather than reaching for the running turn. See the composer above.
      setStatus(null);
      return;
    }
    if (input === 'q') {
      void quit();
      return;
    }
    if (key.tab) {
      setFocus((f) => (f === 'sidebar' ? 'transcript' : 'sidebar'));
      return;
    }
    if (input === 'r') {
      reload();
      return;
    }
    if (input === 'n') {
      void newBranch();
      return;
    }
    if (input === 's') {
      if (sessions.length === 0) {
        setStatus({ kind: 'info', text: 'no conversation here has been started yet' });
        return;
      }
      const current = sessions.findIndex((b) => b.id === branchId);
      setPicker({ cursor: Math.max(0, current) });
      setStatus(null);
      return;
    }
    if (input === 'i') {
      // Writing while an answer streams is normal; `submit` decides whether
      // the message goes now or waits its turn.
      if (!branchId) return;
      openComposer({ kind: 'message' }, stash);
      return;
    }
    if (/^[1-9]$/.test(input) && projects && projects.length > 1) {
      const target = projects[Number(input) - 1];
      if (target && target.id !== projectId) {
        setProjectId(target.id);
        setStatus({ kind: 'info', text: `project: ${target.name}` });
      }
      return;
    }

    if (focus === 'sidebar') {
      if (input === 'j' || key.downArrow) moveBranch(1);
      else if (input === 'k' || key.upArrow) moveBranch(-1);
      else if (input === 'g') setCursorId(treeRows[0]?.branch.id ?? null);
      else if (input === 'G') setCursorId(treeRows[treeRows.length - 1]?.branch.id ?? null);
      else if (key.return && cursorId) {
        setBranchId(cursorId);
        setFocus('transcript');
      }
      return;
    }

    if (input === 'v') {
      enterVisual();
      return;
    }
    const half = Math.max(1, Math.floor(messagesInWindow(lines, visibleWindow) / 2));
    if (input === 'j' || key.downArrow) moveMessage(1);
    else if (input === 'k' || key.upArrow) moveMessage(-1);
    else if (input === 'g') setCursor(0);
    else if (input === 'G') setCursor(Math.max(0, blocks - 1));
    else if (key.ctrl && input === 'd') moveMessage(half);
    else if (key.ctrl && input === 'u') moveMessage(-half);
  });

  /* ---------------------------------------------------------------- */

  if (projects !== null && projects.length === 0) {
    return (
      <Box flexDirection="column" width={columns} height={height} padding={1}>
        <Text bold>
          Branch<Text color="cyan">point</Text>
        </Text>
        <Text> </Text>
        <Text>No projects yet.</Text>
        <Text dimColor>
          Start the web app with `npm run dev` and point a project at a directory. This terminal
          view reads and continues conversations; it does not create projects yet.
        </Text>
        <Text> </Text>
        <Text dimColor>q to quit</Text>
      </Box>
    );
  }

  const branch = branches.find((b) => b.id === branchId) ?? null;

  if (picker) {
    return (
      <Box flexDirection="column" width={columns} height={height}>
        <SessionPicker
          sessions={sessions}
          cursor={Math.min(picker.cursor, Math.max(0, sessions.length - 1))}
          width={columns}
          height={height - 1}
          cwd={project?.cwd ?? '-'}
        />
        <StatusBar
          mode={{ label: 'RESUME', color: 'yellow' }}
          hint={`${sessions.length} conversation${sessions.length === 1 ? '' : 's'}`}
          project={project?.name ?? '-'}
          branch={branch?.title ?? 'nothing open'}
          session={null}
          position={`${sessions.length === 0 ? 0 : picker.cursor + 1}/${sessions.length}`}
          status={status}
          width={columns}
        />
      </Box>
    );
  }

  const badge = badgeFor(composer, mode);
  // Escape no longer reaches a running turn, so while one is running the way
  // to stop it goes first on the bar, where truncation cannot reach it.
  const hint = stream.active
    ? `ctrl-c stop · ${hintFor(composer, mode)}`
    : composer === null && mode === 'normal' && branchId !== null && blocks === 0
      ? 'press i to start'
      : hintFor(composer, mode);
  const empty =
    projects === null
      ? 'Loading…'
      : branches.length === 0
        ? 'No conversations in this project yet.'
        : view === null
          ? 'Loading…'
          : blocks === 0
            ? 'This branch has not been spoken to yet. Press i to write.'
            : null;

  return (
    <Box flexDirection="column" width={columns} height={height}>
      <Box height={bodyHeight}>
        <Sidebar
          rows={treeRows}
          cursorId={cursorId}
          activeBranchId={branchId}
          focused={focus === 'sidebar' && mode === 'normal' && composer === null}
          width={sidebarWidth}
          height={bodyHeight}
        />
        <Box width={1} height={bodyHeight} flexDirection="column">
          <Text dimColor>{Array.from({ length: bodyHeight }, () => '│').join('\n')}</Text>
        </Box>
        <Transcript
          title={branch?.title ?? 'transcript'}
          lines={lines}
          window={visibleWindow}
          cursor={at}
          selection={selection}
          prompt={promptRows}
          accent={badge.color}
          focused={focus === 'transcript' || mode !== 'normal' || composer !== null}
          empty={empty}
          width={transcriptWidth}
          height={bodyHeight}
        />
      </Box>

      {warnings.length > 0 && (
        <Text color="yellow" dimColor wrap="truncate-end">
          {truncate(`⚠ ${warnings.map((w) => w.message).join(' · ')}`, columns)}
        </Text>
      )}

      <StatusBar
        mode={badge}
        hint={hint}
        project={project?.name ?? '-'}
        branch={branch?.title ?? 'no branch'}
        session={branch ? shortId(branch.sessionId) : null}
        position={blocks > 0 ? `${at + 1}/${blocks}` : '0/0'}
        status={status}
        width={columns}
      />
    </Box>
  );
}

function clamp(value: number, low: number, high: number): number {
  return Math.max(low, Math.min(value, Math.max(low, high)));
}
