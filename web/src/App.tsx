import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api';
import { Composer } from './components/Composer';
import { Conversation } from './components/Conversation';
import type { StreamState } from './components/Conversation';
import { GlossaryPanel } from './components/GlossaryPanel';
import { ProjectSetup } from './components/ProjectSetup';
import { Sidebar } from './components/Sidebar';
import type { BranchSummary, MessagesResponse, Project, RunEvent } from './types';

const IDLE: StreamState = { active: false, draft: '', tools: [], notices: [], error: null, label: null };
const ACTIVE_PROJECT_KEY = 'branchpoint.activeProject';

export function App() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [branches, setBranches] = useState<BranchSummary[]>([]);
  const [branchId, setBranchId] = useState<string | null>(null);
  const [view, setView] = useState<MessagesResponse | null>(null);
  const [stream, setStream] = useState<StreamState>(IDLE);
  const [pendingUserText, setPendingUserText] = useState<string | null>(null);
  const [fatal, setFatal] = useState<string | null>(null);
  const [setupOpen, setSetupOpen] = useState(false);
  const [glossaryOpen, setGlossaryOpen] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const project = useMemo(
    () => projects.find((p) => p.id === projectId) ?? null,
    [projects, projectId],
  );
  const branch = useMemo(() => branches.find((b) => b.id === branchId) ?? null, [branches, branchId]);

  /* ---------------------------------------------------------------- */

  const loadProjects = useCallback(async () => {
    const { projects: list } = await api.listProjects();
    setProjects(list);
    if (list.length === 0) {
      setSetupOpen(true);
      return;
    }
    setProjectId((current) => {
      if (current && list.some((p) => p.id === current)) return current;
      const remembered = localStorage.getItem(ACTIVE_PROJECT_KEY);
      const match = remembered && list.find((p) => p.id === remembered);
      return match ? match.id : (list[0]?.id ?? null);
    });
  }, []);

  const loadBranches = useCallback(async (id: string) => {
    const { branches: list } = await api.listBranches(id);
    setBranches(list);
    return list;
  }, []);

  const loadMessages = useCallback(async (id: string) => {
    const data = await api.messages(id);
    setView(data);
  }, []);

  useEffect(() => {
    loadProjects().catch((e) => setFatal(describe(e)));
  }, [loadProjects]);

  useEffect(() => {
    if (!projectId) return;
    localStorage.setItem(ACTIVE_PROJECT_KEY, projectId);
    loadBranches(projectId)
      .then((list) => {
        // Reopening picks up where the tree left off, which is the whole point
        // of the transcripts living on disk.
        setBranchId((current) =>
          current && list.some((b) => b.id === current) ? current : (list[0]?.id ?? null),
        );
      })
      .catch((e) => setFatal(describe(e)));
  }, [projectId, loadBranches]);

  useEffect(() => {
    if (!branchId) {
      setView(null);
      return;
    }
    setStream(IDLE);
    setPendingUserText(null);
    setGlossaryOpen(false);
    loadMessages(branchId).catch((e) => setFatal(describe(e)));
  }, [branchId, loadMessages]);

  /* ---------------------------------------------------------------- */

  /** Fold one SSE event into the streaming view. */
  const reduce = useCallback((event: RunEvent) => {
    switch (event.type) {
      case 'delta':
        setStream((s) => ({ ...s, draft: s.draft + event.text, label: null }));
        break;
      case 'tool':
        setStream((s) => ({ ...s, tools: [...s.tools, event.name] }));
        break;
      case 'warning':
        setStream((s) => ({ ...s, notices: [...s.notices, event.message] }));
        break;
      case 'notice':
        setStream((s) => ({ ...s, notices: [...s.notices, event.message] }));
        break;
      case 'error':
        setStream((s) => ({ ...s, error: event.message }));
        break;
      default:
        break;
    }
  }, []);

  const settle = useCallback(
    async (targetBranchId: string) => {
      setStream((s) => ({ ...s, active: false, draft: '', tools: [], label: null }));
      setPendingUserText(null);
      try {
        await loadMessages(targetBranchId);
        if (projectId) await loadBranches(projectId);
      } catch (e) {
        setFatal(describe(e));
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

      setPendingUserText(text);
      setStream({ ...IDLE, active: true });
      try {
        await api.send(branchId, text, reduce, controller.signal);
      } catch (e) {
        if (!controller.signal.aborted) setStream((s) => ({ ...s, error: describe(e) }));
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
      setStream({ ...IDLE, active: true, label: 'Branching…' });
      setPendingUserText(null);
      setView(null);

      try {
        await api.fork(
          branchId,
          { messageUuid, highlightedSpan: span, question },
          (event) => {
            if (event.type === 'branch') {
              child = event.branch;
              // Switch immediately so the answer streams into the new branch,
              // which is where the user's attention already went.
              setBranches((list) => [...list, event.branch]);
              setBranchId(event.branch.id);
              setStream((s) => ({ ...s, label: null }));
              setPendingUserText(question);
              return;
            }
            reduce(event);
          },
          controller.signal,
        );
      } catch (e) {
        if (!controller.signal.aborted) setStream((s) => ({ ...s, error: describe(e) }));
      }
      await settle(child ? (child as BranchSummary).id : branchId);
    },
    [branchId, reduce, settle],
  );

  const newBranch = useCallback(async () => {
    if (!projectId) return;
    try {
      const { branch: created } = await api.createBranch(projectId);
      setBranches((list) => [...list, created]);
      setBranchId(created.id);
    } catch (e) {
      setFatal(describe(e));
    }
  }, [projectId]);

  const renameBranch = useCallback(
    async (id: string, title: string) => {
      try {
        await api.renameBranch(id, title);
        setBranches((list) => list.map((b) => (b.id === id ? { ...b, title } : b)));
        if (id === branchId) setView((v) => (v ? { ...v, branch: { ...v.branch, title } } : v));
      } catch (e) {
        setFatal(describe(e));
      }
    },
    [branchId],
  );

  /* ---------------------------------------------------------------- */

  return (
    <div className="app">
      <Sidebar
        projects={projects}
        project={project}
        branches={branches}
        activeBranchId={branchId}
        onSelectProject={setProjectId}
        onSelectBranch={setBranchId}
        onNewBranch={newBranch}
        onNewProject={() => setSetupOpen(true)}
        onRenameBranch={renameBranch}
      />

      <main className="main">
        {fatal && (
          <div className="banner banner-error">
            <strong>Branchpoint could not reach its server</strong>
            <span>{fatal}</span>
            <button className="ghost tiny" onClick={() => setFatal(null)}>
              dismiss
            </button>
          </div>
        )}

        <div className="pane-row">
          <div className="conv-column">
            <Conversation
              branch={view?.branch ?? branch}
              messages={view?.messages ?? []}
              warnings={view?.warnings ?? []}
              forksByMessage={view?.forksByMessage ?? {}}
              stream={stream}
              pendingUserText={pendingUserText}
              glossaryOpen={glossaryOpen}
              onToggleGlossary={() => setGlossaryOpen((v) => !v)}
              onOpenBranch={setBranchId}
              onFork={fork}
            />
            <div className="footer-row">
              <Composer disabled={!branchId} busy={stream.active} onSend={send} />
            </div>
          </div>
          {glossaryOpen && branchId && (
            <GlossaryPanel
              branchId={branchId}
              canRun={(view?.messages.length ?? 0) > 0}
              onClose={() => setGlossaryOpen(false)}
            />
          )}
        </div>
      </main>

      {setupOpen && (
        <ProjectSetup
          dismissable={projects.length > 0}
          onClose={() => setSetupOpen(false)}
          onCreated={async (created) => {
            setSetupOpen(false);
            await loadProjects();
            setProjectId(created.id);
          }}
        />
      )}
    </div>
  );
}

function describe(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
