import { wrap } from './format.js';

export interface PromptRow {
  text: string;
  dim?: boolean;
  color?: string;
}

const CARET = '▌';
const DRAFT_ROWS = 5;
const QUOTE_ROWS = 3;

/** The one-line-that-grows composer used by INSERT mode. */
export function insertRows(draft: string, width: number): PromptRow[] {
  return [rule(width), ...field('› ', draft, width, DRAFT_ROWS)];
}

/**
 * The fork composer: the span being asked about, quoted, and the question.
 *
 * The quote is shown head-first and elided at the bottom, because what a
 * selection starts with is what tells you whether you grabbed the right thing.
 */
export function composeRows(span: string, question: string, width: number): PromptRow[] {
  const quoted = wrap(span, Math.max(4, width - 2));
  const shown = quoted.slice(0, QUOTE_ROWS);
  if (quoted.length > QUOTE_ROWS) shown.push('…');

  return [
    rule(width),
    { text: '⑂ fork on this span', dim: true, color: 'magenta' },
    ...shown.map((text) => ({ text: `> ${text}`, dim: true })),
    ...field('? ', question, width, DRAFT_ROWS - 1),
  ];
}

function rule(width: number): PromptRow {
  return { text: '─'.repeat(Math.max(1, width)), dim: true };
}

/**
 * Wrap an editable value under a prefix, keeping the tail visible so the caret
 * never scrolls off the panel.
 */
function field(prefix: string, value: string, width: number, max: number): PromptRow[] {
  const body = wrap(`${value}${CARET}`, Math.max(4, width - prefix.length));
  const tail = body.slice(Math.max(0, body.length - max));
  return tail.map((text, i) => ({
    text: `${i === 0 && tail.length === body.length ? prefix : ' '.repeat(prefix.length)}${text}`,
  }));
}
