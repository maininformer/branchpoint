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
import { composeRows, insertRows } from './prompt.js';
import { currentDirectory, projectForDirectory } from './project.js';
import { matchSession, resumable, shortId } from './sessions.js';
import { flatten } from './tree.js';
import type { BranchSummary, MessagesResponse, Project, RunEvent } from './types.js';
import { useTerminalSize } from './useTerminalSize.js';
import type { LaidLine, WordRef } from './words.js';
import { moveByLine, segmentWords, spanBetween } from './words.js';

type Focus = 'sidebar' | 'transcript';
type Mode = 'normal' | 'insert' | 'visual' | 'compose';

interface Visual {
  message: number;
  /** Where the selection was pinned, or null while only the cursor moves. */
  anchor: number | null;
  cursor: number;
}

interface Compose {
  messageUuid: string;
  span: string;
  question: string;
}

const BADGES: Record<Mode, ModeBadge> = {
  normal: { label: 'NORMAL', color: 'cyan' },
  insert: { label: 'INSERT', color: 'green' },
  visual: { label: 'VISUAL', color: 'magenta' },
  compose: { label: 'FORK', color: 'magenta' },
};

const HINTS: Record<Mode, string> = {
  normal: 'i write · v select · n new · s resume · tab focus · r reload · q quit',
  insert: 'enter send · esc cancel',
  visual: 'h/l word · j/k line · v anchor · enter fork · esc cancel',
  compose: 'enter fork · esc back',
};

const SPINNER = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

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
  const [draft, setDraft] = useState('');
  const [visual, setVisual] = useState<Visual | null>(null);
  const [compose, setCompose] = useState<Compose | null>(null);
  const [stream, setStream] = useState<Stream>(IDLE_STREAM);
  const [tick, setTick] = useState(0);
  /** Non-null while the resume list is up, holding its cursor. */
  const [picker, setPicker] = useState<{ cursor: number } | null>(null);

  const pending = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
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
    async (text: string) => {
      if (!branchId) return;
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setStatus(null);
      setStream({ ...IDLE_STREAM, active: true, userText: text });
      try {
        await api.send(branchId, text, reduce, controller.signal);
      } catch (e) {
        if (!controller.signal.aborted) setStatus({ kind: 'error', text: describe(e) });
      }
      await settle(branchId);
    },
    [branchId, reduce, settle],
  );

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
  const promptRows = useMemo(() => {
    if (mode === 'insert') return insertRows(draft, transcriptWidth - 2);
    if (mode === 'compose' && compose) {
      return composeRows(compose.span, compose.question, transcriptWidth - 2);
    }
    return [];
  }, [mode, draft, compose, transcriptWidth]);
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

  const openComposer = useCallback(() => {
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
    setCompose({ messageUuid: message.uuid, span, question: '' });
    setMode('compose');
  }, [visual, messages, visualWords]);

  /* ---------------------------------------------------------------- */

  useInput((input, key) => {
    const typed = input !== '' && !key.ctrl && !key.meta && !key.return && !key.escape && !key.tab;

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

    if (mode === 'insert') {
      if (key.escape) {
        setMode('normal');
        setDraft('');
        return;
      }
      if (key.return) {
        const text = draft.trim();
        setDraft('');
        setMode('normal');
        if (text) void send(text);
        return;
      }
      if (key.backspace || key.delete) {
        setDraft((d) => d.slice(0, -1));
        return;
      }
      if (typed) setDraft((d) => d + input);
      return;
    }

    if (mode === 'compose') {
      if (key.escape) {
        setCompose(null);
        setMode('visual');
        return;
      }
      if (key.return) {
        const question = compose?.question.trim() ?? '';
        if (!compose || !question) {
          setStatus({ kind: 'info', text: 'ask something first' });
          return;
        }
        const { messageUuid, span } = compose;
        setCompose(null);
        setVisual(null);
        setMode('normal');
        void fork(messageUuid, span, question);
        return;
      }
      if (key.backspace || key.delete) {
        setCompose((c) => (c ? { ...c, question: c.question.slice(0, -1) } : c));
        return;
      }
      if (typed) setCompose((c) => (c ? { ...c, question: c.question + input } : c));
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
      } else if (key.return || input === 'f') openComposer();
      return;
    }

    /* NORMAL */

    if (key.escape && stream.active) {
      abortRef.current?.abort();
      setStatus({ kind: 'info', text: 'stopped' });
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
      if (stream.active) {
        setStatus({ kind: 'info', text: 'wait for the current turn to finish' });
        return;
      }
      if (!branchId) return;
      setFocus('transcript');
      setMode('insert');
      setStatus(null);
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

  const hint =
    mode === 'normal' && branchId !== null && blocks === 0 ? 'press i to start' : HINTS[mode];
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
          focused={focus === 'sidebar' && mode === 'normal'}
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
          accent={BADGES[mode].color}
          focused={focus === 'transcript' || mode !== 'normal'}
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
        mode={BADGES[mode]}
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
