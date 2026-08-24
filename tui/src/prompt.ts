import type { DraftRow } from './editor.js';
import { rowOfOffset } from './editor.js';
import { wrap } from './format.js';

export interface PromptRow {
  text: string;
  dim?: boolean;
  color?: string;
  /**
   * Column to draw in reverse video: the block caret of the composer's NORMAL
   * mode, which sits *on* a character rather than between two.
   */
  caret?: number;
}

const BAR = '▌';
const GUTTER = 2;
const QUOTE_ROWS = 3;

/**
 * How wide the draft may be laid out in a pane of this width.
 *
 * One column is held back for the bar caret, so standing at the end of a full
 * row never pushes a character off the edge.
 */
export function draftWidth(width: number): number {
  return Math.max(4, width - GUTTER - 1);
}

/** Rows of chrome the fork composer draws above its field. */
export function forkChrome(span: string, width: number): number {
  return 1 + Math.min(wrap(span, Math.max(4, width - 2)).length, QUOTE_ROWS + 1);
}

export interface FieldView {
  rows: DraftRow[];
  cursor: number;
  insert: boolean;
  /** First visible row; may run past the last one, leaving blank rows below. */
  top: number;
  height: number;
}

/** The composer for a new message. */
export function insertRows(view: FieldView, width: number, notice: PromptRow[] = []): PromptRow[] {
  return [rule(view, width), ...notice, ...field('› ', view)];
}

/** The plain divider, for when there is something to say but no composer open. */
export function divider(width: number): PromptRow {
  return { text: '─'.repeat(Math.max(1, width)), dim: true };
}

/**
 * The fork composer: the span being asked about, quoted, and the question.
 *
 * The quote is shown head-first and elided at the bottom, because what a
 * selection starts with is what tells you whether you grabbed the right thing.
 */
export function composeRows(
  span: string,
  view: FieldView,
  width: number,
  notice: PromptRow[] = [],
): PromptRow[] {
  const quoted = wrap(span, Math.max(4, width - 2));
  const shown = quoted.slice(0, QUOTE_ROWS);
  if (quoted.length > QUOTE_ROWS) shown.push('…');

  return [
    rule(view, width),
    ...notice,
    { text: '⑂ fork on this span', dim: true, color: 'magenta' },
    ...shown.map((text) => ({ text: `> ${text}`, dim: true })),
    ...field('? ', view),
  ];
}

/**
 * The divider, carrying the caret's position once the draft outgrows its pane.
 *
 * A composer you can scroll is a composer you can get lost in, so the moment
 * scrolling becomes possible it starts saying where you are.
 */
function rule(view: FieldView, width: number): PromptRow {
  const scrolls = view.rows.length > view.height;
  const label = scrolls ? ` ${rowOfOffset(view.rows, view.cursor) + 1}/${view.rows.length} ` : '';
  return { text: `${'─'.repeat(Math.max(1, width - label.length))}${label}`, dim: true };
}

/**
 * The visible slice of the draft, with a gutter that says where it came from.
 *
 * The window is allowed to sit past the end of the draft; those rows come back
 * blank. That is what lets the last line of a long message be read somewhere
 * other than jammed against the bottom of the pane.
 */
function field(prefix: string, view: FieldView): PromptRow[] {
  const { rows, top, height, cursor, insert } = view;
  const caretRow = rowOfOffset(rows, cursor);
  const out: PromptRow[] = [];

  for (let i = top; i < top + height; i += 1) {
    const row = rows[i];
    if (!row) {
      // A space, not nothing: Ink gives an empty Text no height, and these
      // rows exist precisely to take up room below the end of the draft.
      out.push({ text: ' ' });
      continue;
    }

    const above = i === top && top > 0;
    const below = i === top + height - 1 && i < rows.length - 1;
    const mark = above || below ? '⋮ ' : i === 0 ? prefix : ' '.repeat(GUTTER);

    if (i !== caretRow) {
      out.push({ text: `${mark}${row.text}` });
      continue;
    }

    const column = cursor - row.start;
    if (insert) {
      out.push({ text: `${mark}${row.text.slice(0, column)}${BAR}${row.text.slice(column)}` });
    } else {
      const body = row.text.length > column ? row.text : `${row.text} `;
      out.push({ text: `${mark}${body}`, caret: GUTTER + column });
    }
  }

  return out;
}
