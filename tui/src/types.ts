export interface Project {
  id: string;
  name: string;
  cwd: string;
  createdAt: string;
  cwdExists: boolean;
}

export interface ForkPoint {
  parentSessionId: string;
  messageUuid: string;
  highlightedSpan: string;
}

export interface BranchSummary {
  id: string;
  projectId: string;
  sessionId: string;
  parentBranchId: string | null;
  forkPoint: ForkPoint | null;
  title: string;
  createdAt: string;
  /** Created on launch and discardable until it is spoken to. */
  ephemeral?: boolean;
  parentTitle: string | null;
  messageCount: number;
  lastActivity: string;
  preview: string;
  started: boolean;
}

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
  text: string;
}

export interface Warning {
  code: string;
  message: string;
}

export interface ForkRef {
  id: string;
  title: string;
}

export interface MessagesResponse {
  branch: BranchSummary;
  project: Project;
  messages: TranscriptMessage[];
  warnings: Warning[];
  forksByMessage: Record<string, ForkRef[]>;
  parseHealth: { malformedLines: number; skipped: Record<string, number> };
}

export type RunEvent =
  | { type: 'branch'; branch: BranchSummary }
  | { type: 'init'; sessionId: string; cwd: string; model: string }
  | { type: 'warning'; code: string; message: string }
  | { type: 'delta'; text: string }
  | { type: 'thinking' }
  | { type: 'tool'; name: string }
  | { type: 'notice'; message: string }
  | { type: 'error'; message: string }
  | { type: 'done'; sessionId: string; isError: boolean };

export interface GlossaryEntry {
  term: string;
  definition: string;
}
