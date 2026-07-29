import { useMemo, useState } from 'react';
import { renderMarkdown } from '../markdown';
import type { ContentPart, TranscriptMessage } from '../types';

export function MessageView(props: {
  message: TranscriptMessage;
  forks: { id: string; title: string }[];
  onOpenBranch: (id: string) => void;
}) {
  const { message } = props;
  const tools = message.parts.filter(
    (p): p is Extract<ContentPart, { kind: 'tool_use' }> => p.kind === 'tool_use',
  );
  const results = message.parts.filter(
    (p): p is Extract<ContentPart, { kind: 'tool_result' }> => p.kind === 'tool_result',
  );
  const thinking = message.parts.some((p) => p.kind === 'thinking');

  const html = useMemo(
    () => (message.role === 'assistant' ? renderMarkdown(message.text) : null),
    [message.role, message.text],
  );

  // A turn that is nothing but a tool result is Claude Code talking to itself;
  // it belongs in the transcript as a trace, not as a message bubble.
  const isToolOnly = message.parts.length > 0 && message.parts.every((p) => p.kind === 'tool_result');
  if (isToolOnly) return <ToolTrace results={results} />;

  return (
    <div className={`msg msg-${message.role}`} data-uuid={message.uuid}>
      <div className="msg-role">{message.role === 'user' ? 'You' : 'Claude'}</div>

      {message.text &&
        (message.role === 'assistant' ? (
          <div
            className="msg-body markdown"
            data-assistant-uuid={message.uuid}
            dangerouslySetInnerHTML={{ __html: html ?? '' }}
          />
        ) : (
          <UserBody text={message.text} />
        ))}

      {(tools.length > 0 || thinking) && (
        <div className="msg-trace">
          {thinking && <span className="chip">thought</span>}
          {tools.length > 0 && <ToolChips tools={tools} />}
        </div>
      )}

      {props.forks.length > 0 && (
        <div className="fork-marker">
          <span className="fork-glyph" aria-hidden="true">
            ⑂
          </span>
          {props.forks.map((f) => (
            <button key={f.id} className="fork-chip" onClick={() => props.onOpenBranch(f.id)}>
              {f.title}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * The quote-anchor prompt is machine-written, so it renders as what the user
 * meant rather than as what was sent: the span as a quote, the question as the
 * message, and the focusing instruction as a footnote. The raw text is still
 * one click away because that is what actually went to the model.
 */
const ANCHOR = /^Regarding this part of your earlier response:\n\n((?:>.*\n?)+)\n([\s\S]*?)\n\n(Stay focused on this thread only\..*)$/;

function UserBody(props: { text: string }) {
  const [raw, setRaw] = useState(false);
  const match = props.text.match(ANCHOR);

  if (!match || raw) {
    return (
      <>
        <div className="msg-body user-text">{props.text}</div>
        {match && (
          <button className="chip chip-button anchor-toggle" onClick={() => setRaw(false)}>
            show as branch anchor
          </button>
        )}
      </>
    );
  }

  const span = (match[1] ?? '')
    .split('\n')
    .map((l) => l.replace(/^>\s?/, ''))
    .join('\n')
    .trim();

  return (
    <>
      <div className="msg-body user-text">
        <blockquote className="anchor-quote">{span}</blockquote>
        {match[2]}
      </div>
      <div className="msg-trace">
        <span className="chip">focused on this span only</span>
        <button className="chip chip-button" onClick={() => setRaw(true)}>
          show sent prompt
        </button>
      </div>
    </>
  );
}

function ToolChips(props: { tools: Extract<ContentPart, { kind: 'tool_use' }>[] }) {
  const [open, setOpen] = useState(false);
  const { tools } = props;
  return (
    <>
      <button className="chip chip-button" onClick={() => setOpen((v) => !v)}>
        {open ? '▾' : '▸'} ran {tools.length} tool {tools.length === 1 ? 'call' : 'calls'}
      </button>
      {open && (
        <ul className="tool-list">
          {tools.map((t, i) => (
            <li key={`${t.id}-${i}`}>
              <span className="tool-name">{t.name}</span>
              <code className="tool-input">{summariseInput(t.input)}</code>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function ToolTrace(props: { results: Extract<ContentPart, { kind: 'tool_result' }>[] }) {
  const [open, setOpen] = useState(false);
  const failed = props.results.some((r) => r.isError);
  return (
    <div className="msg msg-trace-only">
      <button className={`chip chip-button ${failed ? 'chip-error' : ''}`} onClick={() => setOpen((v) => !v)}>
        {open ? '▾' : '▸'} {props.results.length} tool {props.results.length === 1 ? 'result' : 'results'}
        {failed ? ' (with errors)' : ''}
      </button>
      {open && (
        <pre className="tool-output">
          {props.results.map((r) => r.text).join('\n\n').slice(0, 4000) || '(empty)'}
        </pre>
      )}
    </div>
  );
}

function summariseInput(input: unknown): string {
  if (input === null || input === undefined) return '';
  const text = typeof input === 'string' ? input : JSON.stringify(input);
  return text.length > 120 ? `${text.slice(0, 120)}…` : text;
}
