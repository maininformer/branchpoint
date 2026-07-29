import { useEffect, useRef, useState } from 'react';

export function Composer(props: {
  disabled: boolean;
  busy: boolean;
  onSend: (text: string) => void;
}) {
  const [text, setText] = useState('');
  const ref = useRef<HTMLTextAreaElement>(null);

  // Grow with the content instead of scrolling a three-line box.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    // scrollHeight excludes the border, and the box is border-box, so adding
    // it back keeps the field from overflowing itself by a pixel and showing
    // a phantom scrollbar.
    const border = el.offsetHeight - el.clientHeight;
    el.style.height = `${Math.min(el.scrollHeight + border, 240)}px`;
  }, [text]);

  const send = () => {
    const value = text.trim();
    if (!value || props.disabled || props.busy) return;
    props.onSend(value);
    setText('');
  };

  return (
    <div className="composer">
      <textarea
        ref={ref}
        rows={1}
        value={text}
        disabled={props.disabled}
        placeholder={
          props.disabled
            ? 'Create a conversation to start'
            : 'Message Claude Code…  (slash commands work here too)'
        }
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            send();
          }
        }}
      />
      <button className="primary send" onClick={send} disabled={props.disabled || props.busy || !text.trim()}>
        {props.busy ? 'Thinking…' : 'Send'}
      </button>
    </div>
  );
}
