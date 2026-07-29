import { useState } from 'react';
import type { BranchSummary, Project } from '../types';

interface TreeNode {
  branch: BranchSummary;
  children: TreeNode[];
}

/**
 * Build the branch forest.
 *
 * Any branch whose parent is missing is treated as a root so that a broken
 * link shows the branch somewhere rather than hiding it.
 */
function buildForest(branches: BranchSummary[]): TreeNode[] {
  const byId = new Map(branches.map((b) => [b.id, { branch: b, children: [] } as TreeNode]));
  const roots: TreeNode[] = [];
  for (const node of byId.values()) {
    const parentId = node.branch.parentBranchId;
    const parent = parentId ? byId.get(parentId) : undefined;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  const byCreated = (a: TreeNode, b: TreeNode) =>
    a.branch.createdAt.localeCompare(b.branch.createdAt);
  const sortDeep = (nodes: TreeNode[]) => {
    nodes.sort(byCreated);
    nodes.forEach((n) => sortDeep(n.children));
  };
  sortDeep(roots);
  return roots;
}

export function Sidebar(props: {
  projects: Project[];
  project: Project | null;
  branches: BranchSummary[];
  activeBranchId: string | null;
  onSelectProject: (id: string) => void;
  onSelectBranch: (id: string) => void;
  onNewBranch: () => void;
  onNewProject: () => void;
  onRenameBranch: (id: string, title: string) => void;
}) {
  const forest = buildForest(props.branches);

  return (
    <aside className="sidebar">
      <div className="sidebar-head">
        <div className="wordmark">
          Branch<span>point</span>
        </div>
        <div className="project-row">
          <select
            className="project-select"
            value={props.project?.id ?? ''}
            onChange={(e) => {
              if (e.target.value === '__new__') props.onNewProject();
              else props.onSelectProject(e.target.value);
            }}
          >
            {props.projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
            <option value="__new__">+ New project…</option>
          </select>
        </div>
        {props.project && (
          <div className={`cwd ${props.project.cwdExists ? '' : 'cwd-missing'}`} title={props.project.cwd}>
            {props.project.cwdExists ? props.project.cwd : `missing: ${props.project.cwd}`}
          </div>
        )}
      </div>

      <div className="branch-list">
        {forest.length === 0 && <p className="empty">No branches yet.</p>}
        {forest.map((node) => (
          <BranchNode
            key={node.branch.id}
            node={node}
            depth={0}
            activeBranchId={props.activeBranchId}
            onSelect={props.onSelectBranch}
            onRename={props.onRenameBranch}
          />
        ))}
      </div>

      <button className="new-branch" onClick={props.onNewBranch} disabled={!props.project}>
        + New conversation
      </button>
    </aside>
  );
}

function BranchNode(props: {
  node: TreeNode;
  depth: number;
  activeBranchId: string | null;
  onSelect: (id: string) => void;
  onRename: (id: string, title: string) => void;
}) {
  const { node, depth } = props;
  const b = node.branch;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(b.title);
  const active = props.activeBranchId === b.id;

  const commit = () => {
    setEditing(false);
    const next = draft.trim();
    if (next && next !== b.title) props.onRename(b.id, next);
    else setDraft(b.title);
  };

  return (
    <>
      <div
        className={`branch-item ${active ? 'active' : ''}`}
        style={{ paddingLeft: 12 + depth * 14 }}
        onClick={() => props.onSelect(b.id)}
      >
        {depth > 0 && (
          <span
            className="branch-elbow"
            aria-hidden="true"
            style={{ left: 12 + (depth - 1) * 14 + 3 }}
          />
        )}
        <div className="branch-body">
          {editing ? (
            <input
              className="branch-title-input"
              value={draft}
              autoFocus
              onChange={(e) => setDraft(e.target.value)}
              onBlur={commit}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commit();
                if (e.key === 'Escape') {
                  setDraft(b.title);
                  setEditing(false);
                }
              }}
              onClick={(e) => e.stopPropagation()}
            />
          ) : (
            <div
              className="branch-title"
              onDoubleClick={(e) => {
                e.stopPropagation();
                setDraft(b.title);
                setEditing(true);
              }}
              title="Double-click to rename"
            >
              {b.title}
            </div>
          )}
          {b.parentTitle && <div className="branch-from">from: {b.parentTitle}</div>}
          <div className="branch-meta">
            {b.messageCount} {b.messageCount === 1 ? 'message' : 'messages'} · {relative(b.lastActivity)}
          </div>
          {b.preview && <div className="branch-preview">{b.preview}</div>}
        </div>
      </div>
      {node.children.map((child) => (
        <BranchNode
          key={child.branch.id}
          node={child}
          depth={depth + 1}
          activeBranchId={props.activeBranchId}
          onSelect={props.onSelect}
          onRename={props.onRename}
        />
      ))}
    </>
  );
}

function relative(iso: string): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return 'unknown';
  const secs = Math.max(0, (Date.now() - then) / 1000);
  if (secs < 60) return 'just now';
  if (secs < 3600) return `${Math.floor(secs / 60)}m ago`;
  if (secs < 86400) return `${Math.floor(secs / 3600)}h ago`;
  return `${Math.floor(secs / 86400)}d ago`;
}
