import type {
  BranchSummary,
  GlossaryEntry,
  MessagesResponse,
  Project,
  RunEvent,
} from './types.js';

/**
 * The TUI is a plain HTTP client of the running server, exactly like the web
 * app. It never reads the metadata file itself: the server keeps that state in
 * process, so a second writer would clobber it.
 */
export const baseUrl = `http://localhost:${Number(process.env['BRANCHPOINT_PORT'] ?? 8787)}`;

async function json<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? `${res.status} ${res.statusText}`);
  }
  return (await res.json()) as T;
}

export const api = {
  health: () => json<{ ok: boolean }>('/api/health'),

  listProjects: () => json<{ projects: Project[] }>('/api/projects'),

  createProject: (name: string, cwd: string) =>
    json<{ project: Project }>('/api/projects', {
      method: 'POST',
      body: JSON.stringify({ name, cwd }),
    }),

  listBranches: (projectId: string) =>
    json<{ project: Project; branches: BranchSummary[] }>(
      `/api/projects/${projectId}/branches`,
    ),

  createBranch: (projectId: string, opts: { ephemeral?: boolean } = {}) =>
    json<{ branch: BranchSummary }>(`/api/projects/${projectId}/branches`, {
      method: 'POST',
      body: JSON.stringify(opts),
    }),

  deleteBranch: (branchId: string) =>
    json<{ deleted: string }>(`/api/branches/${branchId}`, { method: 'DELETE' }),

  renameBranch: (branchId: string, title: string) =>
    json<{ branch: BranchSummary }>(`/api/branches/${branchId}`, {
      method: 'PATCH',
      body: JSON.stringify({ title }),
    }),

  messages: (branchId: string) =>
    json<MessagesResponse>(`/api/branches/${branchId}/messages`),

  glossary: (branchId: string) =>
    json<{ entries: GlossaryEntry[] }>(`/api/branches/${branchId}/glossary`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  send: (branchId: string, text: string, onEvent: (e: RunEvent) => void, signal?: AbortSignal) =>
    sse(`/api/branches/${branchId}/messages`, { text }, onEvent, signal),

  fork: (
    branchId: string,
    payload: { messageUuid: string; highlightedSpan: string; question: string },
    onEvent: (e: RunEvent) => void,
    signal?: AbortSignal,
  ) => sse(`/api/branches/${branchId}/fork`, payload, onEvent, signal),
};

/**
 * Read a `text/event-stream` response from a POST.
 *
 * Both streaming endpoints need a request body, so the framing is parsed by
 * hand here rather than through an SSE client. Unused in the read-only build,
 * kept so sending and forking have a client to build on.
 */
async function sse(
  path: string,
  body: unknown,
  onEvent: (e: RunEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  });

  if (!res.ok || !res.body) {
    const detail = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(detail.error ?? `${res.status} ${res.statusText}`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let split: number;
    while ((split = buffer.indexOf('\n\n')) !== -1) {
      const frame = buffer.slice(0, split);
      buffer = buffer.slice(split + 2);
      for (const line of frame.split('\n')) {
        if (!line.startsWith('data:')) continue;
        try {
          onEvent(JSON.parse(line.slice(5).trim()) as RunEvent);
        } catch {
          // A truncated frame is not worth killing the stream over.
        }
      }
    }
  }
}
