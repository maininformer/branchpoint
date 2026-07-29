import { useCallback, useEffect, useRef, useState } from 'react';
import { MessageView } from './MessageView';
import type { BranchSummary, TranscriptMessage, Warning } from '../types';

export interface StreamState {
  active: boolean;
  /** What the model has said so far this turn. */
  draft: string;
  /** Tools it reached for this turn, in order. */
  tools: string[];
  notices: string[];
  error: string | null;
  /** Set while a fork is being created, so the pane can say what is happening. */
  label: string | null;
}

interface Selection {
  messageUuid: string;
  text: string;
  x: number;
  y: number;
}

export function Conversation(props: {
  branch: BranchSummary | null;
  messages: TranscriptMessage[];
  warnings: Warning[];
  forksByMessage: Record<string, { id: string; title: string }[]>;
  stream: StreamState;
  pendingUserText: string | null;
  glossaryOpen: boolean;
  onToggleGlossary: () => void;
  onOpenBranch: (id: string) => void;
  onFork: (messageUuid: string, span: string, question: string) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [composing, setComposing] = useState<Selection | null>(null);
  const [question, setQuestion] = useState('');

  // Follow the stream, but only when the reader is already at the bottom, so
  // scrolling up to re-read something is not fought by the autoscroll.
  // Opening a different branch always lands at the latest message.
  const lastBranchId = useRef<string | null>(null);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const branchChanged = props.branch?.id !== lastBranchId.current;
    lastBranchId.current = props.branch?.id ?? null;
    if (branchChanged) {
      el.scrollTo({ top: el.scrollHeight, behavior: 'auto' });
      return;
    }
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 160;
    if (nearBottom) el.scrollTop = el.scrollHeight;
  }, [props.branch?.id, props.messages, props.stream.draft, props.pendingUserText]);

  const captureSelection = useCallback(() => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      setSelection(null);
      return;
    }
    const text = sel.toString().trim();
    if (!text) {
      setSelection(null);
      return;
    }
    const range = sel.getRangeAt(0);
    const host = (
      range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
        ? (range.commonAncestorContainer as Element)
        : range.commonAncestorContainer.parentElement
    )?.closest('[data-assistant-uuid]');
    if (!host) {
      setSelection(null);
      return;
    }
    const rect = range.getBoundingClientRect();
    setSelection({
      messageUuid: host.getAttribute('data-assistant-uuid') ?? '',
      text,
      x: rect.left + rect.width / 2,
      y: rect.top,
    });
  }, []);

  useEffect(() => {
    // Selection can also end on keyboard (shift+arrow) or a double-click, so
    // listen to the selection itself rather than only to mouseup.
    const onUp = () => window.setTimeout(captureSelection, 0);
    document.addEventListener('mouseup', onUp);
    document.addEventListener('keyup', onUp);
    return () => {
      document.removeEventListener('mouseup', onUp);
      document.removeEventListener('keyup', onUp);
    };
  }, [captureSelection]);

  const startCompose = (target: Selection) => {
    setComposing(target);
    setQuestion('');
    setSelection(null);
    window.getSelection()?.removeAllRanges();
  };

  const submitFork = () => {
    if (!composing || !question.trim()) return;
    props.onFork(composing.messageUuid, composing.text, question.trim());
    setComposing(null);
    setQuestion('');
  };

  if (!props.branch) {
    return (
      <div className="conversation empty-pane">
        <p>Select a branch, or start a new conversation.</p>
      </div>
    );
  }

  return (
    <div className="conversation">
      <header className="conv-head">
        <div className="conv-head-row">
          <h1>{props.branch.title}</h1>
          <button className="ghost tiny" onClick={props.onToggleGlossary}>
            {props.glossaryOpen ? 'hide glossary' : 'glossary'}
          </button>
        </div>
        {props.branch.forkPoint && (
          <blockquote className="anchor-quote" title="The span this branch was forked from">
            {props.branch.forkPoint.highlightedSpan}
          </blockquote>
        )}
      </header>

      {props.warnings.map((w) => (
        <div key={w.code} className="banner banner-warn">
          <strong>{humanCode(w.code)}</strong>
          <span>{w.message}</span>
        </div>
      ))}

      <div className="messages" ref={scrollRef}>
        {props.messages.length === 0 && !props.stream.active && !props.pendingUserText && (
          <p className="empty">
            Nothing here yet. Ask something below — this runs against your own Claude Code install,
            with your skills, CLAUDE.md and MCP servers.
          </p>
        )}

        {props.messages.map((m) => (
          <MessageView
            key={m.uuid}
            message={m}
            forks={props.forksByMessage[m.uuid] ?? []}
            onOpenBranch={props.onOpenBranch}
          />
        ))}

        {props.pendingUserText && (
          <div className="msg msg-user pending">
            <div className="msg-role">You</div>
            <div className="msg-body user-text">{props.pendingUserText}</div>
          </div>
        )}

        {props.stream.active && (
          <div className="msg msg-assistant streaming">
            <div className="msg-role">Claude</div>
            {props.stream.label && <div className="stream-label">{props.stream.label}</div>}
            {props.stream.tools.length > 0 && (
              <div className="msg-trace">
                <span className="chip">
                  running {props.stream.tools[props.stream.tools.length - 1]}…
                </span>
              </div>
            )}
            <div className="msg-body streaming-text">
              {props.stream.draft}
              <span className="caret" />
            </div>
          </div>
        )}

        {props.stream.notices.map((n, i) => (
          <div key={i} className="banner banner-note">
            {n}
          </div>
        ))}

        {props.stream.error && (
          <div className="banner banner-error">
            <strong>Claude Code failed</strong>
            <span>{props.stream.error}</span>
          </div>
        )}
      </div>

      {selection && (
        <button
          className="fork-fab"
          style={{ left: selection.x, top: selection.y - 12 }}
          // mousedown would clear the selection before the click lands.
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => startCompose(selection)}
        >
          Ask about this <span aria-hidden="true">⑂</span>
        </button>
      )}

      {composing && (
        <div className="fork-composer-backdrop" onClick={() => setComposing(null)}>
          <div className="fork-composer" onClick={(e) => e.stopPropagation()}>
            <div className="fork-composer-head">New branch from this span</div>
            <blockquote className="anchor-quote">{composing.text}</blockquote>
            <textarea
              autoFocus
              placeholder="What do you want to ask about it?"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) submitFork();
                if (e.key === 'Escape') setComposing(null);
              }}
            />
            <div className="fork-composer-actions">
              <span className="hint">⌘↵ to branch</span>
              <button className="ghost" onClick={() => setComposing(null)}>
                Cancel
              </button>
              <button className="primary" onClick={submitFork} disabled={!question.trim()}>
                Branch
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function humanCode(code: string): string {
  switch (code) {
    case 'cwd_mismatch':
      return 'Working directory mismatch';
    case 'resume_started_new_session':
      return 'Resume did not load this branch';
    case 'malformed_transcript_lines':
      return 'Partly unreadable session file';
    case 'unknown_event_types':
      return 'Unfamiliar session file entries';
    default:
      return 'Warning';
  }
}
