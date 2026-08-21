import type { BranchSummary } from './types.js';

export interface TreeNode {
  branch: BranchSummary;
  children: TreeNode[];
}

export interface TreeRow {
  branch: BranchSummary;
  depth: number;
}

/**
 * Build the branch forest.
 *
 * Any branch whose parent is missing is treated as a root so that a broken
 * link shows the branch somewhere rather than hiding it.
 */
export function buildForest(branches: BranchSummary[]): TreeNode[] {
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

/** Flatten the forest into the rows the sidebar draws, depth-first. */
export function flatten(branches: BranchSummary[]): TreeRow[] {
  const rows: TreeRow[] = [];
  const walk = (nodes: TreeNode[], depth: number) => {
    for (const node of nodes) {
      rows.push({ branch: node.branch, depth });
      walk(node.children, depth + 1);
    }
  };
  walk(buildForest(branches), 0);
  return rows;
}
