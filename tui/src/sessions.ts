/**
 * Choosing among conversations.
 *
 * A Branchpoint conversation is a Claude Code session, so it is addressed the
 * way Claude Code addresses one: by its session id. The rules for ordering
 * them, naming them shortly, and matching a typed id live here so the picker,
 * `--continue`, `--resume <id>` and `--list` all agree.
 */

import { plural, relative, truncate } from './format.js';
import type { BranchSummary } from './types.js';

/** How much of a session id is shown, and the least a user must type to match. */
export const SHORT_ID = 8;

export function shortId(sessionId: string): string {
  return sessionId.slice(0, SHORT_ID);
}

/**
 * Conversations worth resuming, most recently active first.
 *
 * A branch that has never been spoken to has no history to resume, so it is
 * not offered; it would be an empty screen wearing a timestamp.
 */
export function resumable(branches: readonly BranchSummary[]): BranchSummary[] {
  return branches
    .filter((b) => b.started)
    .sort((a, b) => b.lastActivity.localeCompare(a.lastActivity));
}

export type Match =
  | { ok: true; branch: BranchSummary }
  | { ok: false; reason: string };

/**
 * Find the conversation a typed id refers to.
 *
 * An exact id wins outright; otherwise a prefix has to be unambiguous, and an
 * ambiguous one names the candidates rather than guessing. Unstarted branches
 * are matchable here even though they are not listed: naming an id explicitly
 * is a deliberate act, and refusing it would be confusing.
 */
export function matchSession(branches: readonly BranchSummary[], needle: string): Match {
  const query = needle.trim().toLowerCase();
  if (!query) return { ok: false, reason: 'no conversation id given' };

  const exact = branches.find((b) => b.sessionId.toLowerCase() === query);
  if (exact) return { ok: true, branch: exact };

  const prefixed = branches.filter((b) => b.sessionId.toLowerCase().startsWith(query));
  if (prefixed.length === 1 && prefixed[0]) return { ok: true, branch: prefixed[0] };
  if (prefixed.length > 1) {
    return {
      ok: false,
      reason: `${query} matches ${prefixed.length} conversations: ${prefixed
        .map((b) => shortId(b.sessionId))
        .join(', ')}`,
    };
  }
  return { ok: false, reason: `no conversation here starts with ${query}` };
}

/** The line `--list` prints, and the same line the picker draws. */
export function describeSession(branch: BranchSummary, width: number): string {
  const glyph = branch.forkPoint ? '⑂ ' : '  ';
  const meta = `${relative(branch.lastActivity).padEnd(9)} ${plural(
    branch.messageCount,
    'msg',
  ).padStart(8)}`;
  const head = `${shortId(branch.sessionId)}  ${glyph}${meta}  `;
  return `${head}${truncate(branch.title, Math.max(8, width - head.length))}`;
}
