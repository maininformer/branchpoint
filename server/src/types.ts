/**
 * The app's own data model.
 *
 * Deliberately small: Branchpoint stores tree metadata and nothing else.
 * The conversations themselves live in Claude Code's own session files and
 * are read from there on demand, so there is exactly one source of truth for
 * message content and it is not ours.
 */

export interface Project {
  id: string;
  name: string;
  /** Pinned working directory. Every SDK call for this project uses it verbatim. */
  cwd: string;
  createdAt: string;
}

export interface ForkPoint {
  parentSessionId: string;
  /** UUID of the message in the parent transcript that was forked from. */
  messageUuid: string;
  /** The exact text the user selected. */
  highlightedSpan: string;
}

export interface Branch {
  id: string;
  projectId: string;
  /**
   * Claude Code session id.
   *
   * Branchpoint generates this itself and hands it to the SDK, so a branch has
   * a stable session id from the moment it is created, before any message is
   * sent. `id === sessionId` in practice; both fields are kept because the
   * spec models them separately and a future storage change might diverge.
   */
  sessionId: string;
  parentBranchId: string | null;
  /** null for a root branch. */
  forkPoint: ForkPoint | null;
  title: string;
  createdAt: string;
  /**
   * Created speculatively by a front-end that opens a fresh conversation on
   * launch, and discardable until it is spoken to.
   *
   * Claude Code writes no session file until the first turn, so an abandoned
   * `claude` leaves nothing behind. Branchpoint has to mint the id up front,
   * so it marks the row instead and sweeps it later. Only ephemeral rows are
   * ever swept, which is what keeps a sweep from touching a conversation
   * someone opened in the browser and has not typed into yet.
   */
  ephemeral?: boolean;
}

/** Data shape persisted by the store. */
export interface Db {
  version: 1;
  projects: Project[];
  branches: Branch[];
}

/* ------------------------------------------------------------------ */
/* Parsed transcript shapes (produced by the transcript module only)   */
/* ------------------------------------------------------------------ */

export type ContentPart =
  | { kind: 'text'; text: string }
  | { kind: 'thinking'; text: string }
  | { kind: 'tool_use'; name: string; id: string; input: unknown }
  | { kind: 'tool_result'; toolUseId: string | null; text: string; isError: boolean };

export interface TranscriptMessage {
  uuid: string;
  parentUuid: string | null;
  role: 'user' | 'assistant';
  timestamp: string | null;
  parts: ContentPart[];
  /** Convenience: all `text` parts joined. Empty for tool-only turns. */
  text: string;
}

export interface Transcript {
  sessionId: string;
  /** The cwd each entry claims it ran in. Used to detect cwd mismatch. */
  cwds: string[];
  messages: TranscriptMessage[];
  /** Lines that could not be parsed at all. Surfaced, never silently dropped. */
  malformedLines: number;
  /** Event `type` values we skipped, with counts. Diagnostic only. */
  skipped: Record<string, number>;
}
