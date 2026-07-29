/**
 * The bridge to the user's own Claude Code install.
 *
 * Pass-through is the rule here: the only options this module ever sets are
 * the ones that identify *which* session to talk to (cwd, session id, resume,
 * fork). No system prompt, no model, no tool config, no API key -- whatever
 * the user's Claude Code environment does (CLAUDE.md, skills, MCP servers,
 * permission settings) is what happens, and slash commands go through
 * verbatim as ordinary prompt text.
 */

import { query } from '@anthropic-ai/claude-agent-sdk';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';

export type RunEvent =
  | { type: 'init'; sessionId: string; cwd: string; model: string }
  /** Something the user must know about but which is not fatal. */
  | { type: 'warning'; code: string; message: string }
  | { type: 'delta'; text: string }
  | { type: 'thinking' }
  | { type: 'tool'; name: string }
  | { type: 'notice'; message: string }
  | { type: 'error'; message: string }
  | { type: 'done'; sessionId: string; isError: boolean };

export interface RunOptions {
  /** Already resolved (realpath'd) project cwd. Pinned on every call. */
  cwd: string;
  prompt: string;
  /** Session id to create or fork into. */
  sessionId?: string;
  /** Session id to resume. */
  resume?: string;
  /** Message UUID inside `resume` to rewind to before continuing. */
  resumeSessionAt?: string;
  /** With `resume`, branch off into `sessionId` instead of continuing in place. */
  forkSession?: boolean;
  signal?: AbortSignal;
}

/**
 * Run one turn and yield normalised events.
 *
 * Never throws for a model-side failure: errors arrive as an `error` event
 * followed by `done`, so an SSE stream always terminates cleanly and the UI
 * always has something to show. Swallowing failures is the one thing this app
 * must not do.
 */
export async function* runTurn(opts: RunOptions): AsyncGenerator<RunEvent> {
  const {
    cwd,
    prompt,
    sessionId,
    resume,
    resumeSessionAt,
    forkSession,
    signal,
  } = opts;

  let observedSessionId = sessionId ?? resume ?? '';
  let sawInit = false;

  try {
    const stream = query({
      prompt,
      options: {
        cwd,
        includePartialMessages: true,
        ...(sessionId ? { sessionId } : {}),
        ...(resume ? { resume } : {}),
        ...(resumeSessionAt ? { resumeSessionAt } : {}),
        ...(forkSession ? { forkSession: true } : {}),
        ...(signal ? { abortController: toAbortController(signal) } : {}),
      },
    });

    for await (const message of stream as AsyncIterable<SDKMessage>) {
      for (const event of translate(message, { cwd, resume, forkSession, sawInit })) {
        if (event.type === 'init') {
          sawInit = true;
          observedSessionId = event.sessionId;
        }
        yield event;
      }
    }
  } catch (err) {
    yield { type: 'error', message: errorText(err) };
    yield { type: 'done', sessionId: observedSessionId, isError: true };
    return;
  }

  if (!sawInit) {
    yield {
      type: 'error',
      message:
        'Claude Code exited without starting a session. Check that `claude` is installed and logged in (`claude /status`).',
    };
    yield { type: 'done', sessionId: observedSessionId, isError: true };
  }
}

function toAbortController(signal: AbortSignal): AbortController {
  const controller = new AbortController();
  if (signal.aborted) controller.abort();
  else signal.addEventListener('abort', () => controller.abort(), { once: true });
  return controller;
}

interface TranslateContext {
  cwd: string;
  resume?: string | undefined;
  forkSession?: boolean | undefined;
  sawInit: boolean;
}

function* translate(message: SDKMessage, ctx: TranslateContext): Generator<RunEvent> {
  const m = message as unknown as Record<string, any>;

  switch (m['type']) {
    case 'system': {
      if (m['subtype'] === 'init') {
        const initCwd = String(m['cwd'] ?? '');
        yield {
          type: 'init',
          sessionId: String(m['session_id'] ?? ''),
          cwd: initCwd,
          model: String(m['model'] ?? ''),
        };
        // cwd mismatch is the #1 silent failure: sessions are stored per-cwd,
        // so a drifted cwd means resume quietly opens a different history.
        if (initCwd && initCwd !== ctx.cwd) {
          yield {
            type: 'warning',
            code: 'cwd_mismatch',
            message: `Claude Code is running in ${initCwd} but this project is pinned to ${ctx.cwd}. Session history will not line up.`,
          };
        }
        // Resuming without forking must land back in the same session. A new
        // id here means the resume failed and we are silently talking to a
        // fresh conversation.
        if (ctx.resume && !ctx.forkSession && m['session_id'] !== ctx.resume) {
          yield {
            type: 'warning',
            code: 'resume_started_new_session',
            message: `Resuming session ${ctx.resume} unexpectedly started a new session (${String(m['session_id'])}). This branch's history was not loaded.`,
          };
        }
      } else if (m['subtype'] === 'permission_denied') {
        yield {
          type: 'notice',
          message: `Permission denied for tool ${String(m['tool_name'] ?? 'unknown')}. Branchpoint inherits your Claude Code permission settings and cannot prompt; approve it in settings.json or run the tool in the CLI.`,
        };
      }
      return;
    }

    case 'stream_event': {
      const event = m['event'] as Record<string, any> | undefined;
      if (!event) return;
      if (event['type'] === 'content_block_delta') {
        const delta = event['delta'] as Record<string, any> | undefined;
        if (delta?.['type'] === 'text_delta' && typeof delta['text'] === 'string') {
          yield { type: 'delta', text: delta['text'] };
        } else if (delta?.['type'] === 'thinking_delta') {
          yield { type: 'thinking' };
        }
      } else if (event['type'] === 'content_block_start') {
        const block = event['content_block'] as Record<string, any> | undefined;
        if (block?.['type'] === 'tool_use') {
          yield { type: 'tool', name: String(block['name'] ?? 'tool') };
        }
      }
      return;
    }

    case 'result': {
      const isError = m['subtype'] !== 'success' || m['is_error'] === true;
      if (isError) {
        yield {
          type: 'error',
          message: resultErrorText(m),
        };
      }
      yield { type: 'done', sessionId: String(m['session_id'] ?? ''), isError };
      return;
    }

    default:
      // Every other SDK message type is progress chatter this UI does not
      // render. Skipping is intentional and safe.
      return;
  }
}

function resultErrorText(m: Record<string, any>): string {
  const subtype = String(m['subtype'] ?? 'error');
  const detail =
    typeof m['result'] === 'string' && m['result'].trim()
      ? m['result'].trim()
      : subtype === 'error_max_turns'
        ? 'The turn limit was reached.'
        : 'Claude Code reported an error without a message.';
  return `${subtype}: ${detail}`;
}

function errorText(err: unknown): string {
  if (err instanceof Error) return err.message || String(err);
  return String(err);
}
