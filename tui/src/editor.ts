/**
 * The text buffer behind the composer.
 *
 * The transcript wraps prose it will never edit, so `words.ts` is free to
 * collapse whitespace into columns. A composer cannot: every offset in the
 * draft has to be addressable, a run of spaces has to survive being typed, and
 * the caret has to land somewhere exact. So the composer lays itself out here,
 * and the two wrappers stay apart on purpose.
 *
 * Everything in this module is pure. The keys that drive it live in `App.tsx`;
 * what a motion *means* lives here, where it can be tested without a terminal.
 */

export interface Buffer {
  text: string;
  /** Caret offset into `text`. In NORMAL it sits on a character; in INSERT, before one. */
  cursor: number;
  /**
   * The column `j`/`k` are trying to keep, or null to take it from the caret.
   *
   * Vim's "sticky" column: walking down through a short line and out the other
   * side should come back to where the walk started, not to the short line's end.
   */
  goal: number | null;
}

export interface DraftRow {
  /** Exactly `text.slice(start, end)`: the row is a view, never a rewrite. */
  text: string;
  start: number;
  end: number;
  /** Whether the row ends at a real line ending rather than at the wrap column. */
  hard: boolean;
}

export function buffer(text: string, cursor = text.length): Buffer {
  return { text, cursor: clamp(cursor, 0, text.length), goal: null };
}

/* ------------------------------------------------------------------ */
/* layout                                                             */

/**
 * Wrap the draft into display rows, keeping the source offsets.
 *
 * Breaks after a space where one is in reach so the row ends where a reader
 * expects, and mid-word when a word is wider than the pane. The space stays on
 * the row it ended, which is what makes the caret land at column 0 of the next
 * row when you type past the break.
 */
export function layoutDraft(text: string, width: number): DraftRow[] {
  const limit = Math.max(1, width);
  const rows: DraftRow[] = [];
  let base = 0;

  for (const line of text.split('\n')) {
    if (line.length === 0) {
      rows.push({ text: '', start: base, end: base, hard: true });
    } else {
      let at = 0;
      while (at < line.length) {
        let end = Math.min(at + limit, line.length);
        if (end < line.length) {
          for (let j = end; j > at; j -= 1) {
            if (line[j - 1] === ' ') {
              end = j;
              break;
            }
          }
        }
        rows.push({
          text: line.slice(at, end),
          start: base + at,
          end: base + end,
          hard: end >= line.length,
        });
        at = end;
      }
    }
    base += line.length + 1;
  }

  return rows;
}

/**
 * Which row the caret is drawn on.
 *
 * An offset at a soft break belongs to the row below it, because that is where
 * the next character typed will appear. At a hard break it belongs to the row
 * above, because that is the end of the line the caret is on.
 */
export function rowOfOffset(rows: DraftRow[], offset: number): number {
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i] as DraftRow;
    if (offset < row.end) return i;
    if (offset === row.end && row.hard) return i;
  }
  return Math.max(0, rows.length - 1);
}

export function columnOfOffset(rows: DraftRow[], offset: number): number {
  const row = rows[rowOfOffset(rows, offset)];
  return row ? Math.max(0, offset - row.start) : 0;
}

/**
 * The rightmost column the caret may occupy on a row.
 *
 * INSERT may stand one past the last character, because that is how you append.
 * NORMAL may not, because there is no character there to be on.
 */
export function lastColumn(row: DraftRow, insert: boolean): number {
  const span = row.end - row.start;
  if (insert) return row.hard ? span : Math.max(0, span - 1);
  return Math.max(0, span - 1);
}

export function offsetAt(rows: DraftRow[], row: number, column: number, insert: boolean): number {
  const target = rows[clamp(row, 0, rows.length - 1)];
  if (!target) return 0;
  return target.start + clamp(column, 0, lastColumn(target, insert));
}

/** Pull a caret left off a position only INSERT is allowed to stand on. */
export function settle(text: string, cursor: number, insert: boolean): number {
  if (insert) return clamp(cursor, 0, text.length);
  const rows = layoutDraft(text, Number.MAX_SAFE_INTEGER);
  const at = clamp(cursor, 0, text.length);
  const row = rows[rowOfOffset(rows, at)];
  if (!row) return 0;
  return Math.min(at, row.start + lastColumn(row, false));
}

/* ------------------------------------------------------------------ */
/* motions                                                            */

/** Step one code point, so an astral character is one press wide. */
export function stepRight(text: string, at: number): number {
  if (at >= text.length) return text.length;
  const code = text.codePointAt(at);
  return at + (code !== undefined && code > 0xffff ? 2 : 1);
}

export function stepLeft(text: string, at: number): number {
  if (at <= 0) return 0;
  const back = at - 1;
  const code = text.charCodeAt(back);
  return code >= 0xdc00 && code <= 0xdfff && back > 0 ? back - 1 : back;
}

/** Character left, stopping at the start of the line rather than wrapping onto the one above. */
export function left(b: Buffer, insert: boolean): Buffer {
  const home = lineStartOf(b.text, b.cursor);
  return move(b, Math.max(home, stepLeft(b.text, b.cursor)), insert);
}

export function right(b: Buffer, insert: boolean): Buffer {
  const rows = layoutDraft(b.text, Number.MAX_SAFE_INTEGER);
  const row = rows[rowOfOffset(rows, b.cursor)];
  const stop = row ? row.start + lastColumn(row, insert) : b.text.length;
  return move(b, Math.min(stop, stepRight(b.text, b.cursor)), insert);
}

/**
 * Up or down one *display* row, not one logical line.
 *
 * A draft is wrapped prose, so `k` on the third visual row of a paragraph has
 * to land on the second one; jumping a whole paragraph would make a long
 * message unnavigable, which is the complaint this module exists to answer.
 */
export function vertical(b: Buffer, rows: DraftRow[], delta: number, insert: boolean): Buffer {
  if (rows.length === 0) return b;
  const from = rowOfOffset(rows, b.cursor);
  const to = from + delta;
  if (to < 0 || to >= rows.length) return b;
  const goal = b.goal ?? b.cursor - (rows[from] as DraftRow).start;
  return { text: b.text, cursor: offsetAt(rows, to, goal, insert), goal };
}

/** Start of the display row, which is what `0` means when prose is wrapped. */
export function rowStart(b: Buffer, rows: DraftRow[]): Buffer {
  const row = rows[rowOfOffset(rows, b.cursor)];
  return row ? move(b, row.start, true) : b;
}

export function rowEnd(b: Buffer, rows: DraftRow[], insert: boolean): Buffer {
  const row = rows[rowOfOffset(rows, b.cursor)];
  return row ? move(b, row.start + lastColumn(row, insert), insert) : b;
}

export function firstNonBlank(b: Buffer, rows: DraftRow[]): Buffer {
  const row = rows[rowOfOffset(rows, b.cursor)];
  if (!row) return b;
  const lead = row.text.length - row.text.trimStart().length;
  return move(b, row.start + Math.min(lead, Math.max(0, row.text.length - 1)), true);
}

export function bufferStart(b: Buffer): Buffer {
  return move(b, 0, true);
}

export function bufferEnd(b: Buffer, insert: boolean): Buffer {
  return move(b, settle(b.text, b.text.length, insert), insert);
}

type Class = 'blank' | 'word' | 'punct';

function classOf(ch: string | undefined): Class {
  if (ch === undefined || /\s/u.test(ch)) return 'blank';
  return /[\p{L}\p{N}_]/u.test(ch) ? 'word' : 'punct';
}

/** `w`: the start of the next word, counting punctuation as its own word. */
export function wordForward(b: Buffer, insert: boolean): Buffer {
  const { text } = b;
  let at = b.cursor;
  const start = classOf(text[at]);
  if (start !== 'blank') {
    while (at < text.length && classOf(text[at]) === start) at = stepRight(text, at);
  }
  while (at < text.length && classOf(text[at]) === 'blank') at = stepRight(text, at);
  return move(b, insert ? at : settle(text, at, false), insert);
}

/** `b`: the start of the word the caret is in, or of the one before it. */
export function wordBack(b: Buffer, insert: boolean): Buffer {
  const { text } = b;
  let at = b.cursor;
  at = stepLeft(text, at);
  while (at > 0 && classOf(text[at]) === 'blank') at = stepLeft(text, at);
  const kind = classOf(text[at]);
  if (kind === 'blank') return move(b, 0, insert);
  while (at > 0 && classOf(text[stepLeft(text, at)]) === kind) at = stepLeft(text, at);
  return move(b, at, insert);
}

/** `e`: the last character of the current word, or of the next one. */
export function wordEnd(b: Buffer, insert: boolean): Buffer {
  const { text } = b;
  let at = stepRight(text, b.cursor);
  while (at < text.length && classOf(text[at]) === 'blank') at = stepRight(text, at);
  if (at >= text.length) return move(b, settle(text, text.length, insert), insert);
  const kind = classOf(text[at]);
  while (at < text.length && classOf(text[stepRight(text, at)]) === kind) at = stepRight(text, at);
  return move(b, at, insert);
}

function move(b: Buffer, cursor: number, insert: boolean): Buffer {
  return { text: b.text, cursor: clamp(settle(b.text, cursor, insert), 0, b.text.length), goal: null };
}

/* ------------------------------------------------------------------ */
/* edits                                                              */

export function insertText(b: Buffer, what: string): Buffer {
  return {
    text: b.text.slice(0, b.cursor) + what + b.text.slice(b.cursor),
    cursor: b.cursor + what.length,
    goal: null,
  };
}

/** Backspace: one code point back, or nothing at the very start. */
export function deleteBack(b: Buffer): Buffer {
  if (b.cursor === 0) return b;
  const from = stepLeft(b.text, b.cursor);
  return { text: b.text.slice(0, from) + b.text.slice(b.cursor), cursor: from, goal: null };
}

/** `x` and forward-delete: the character under the caret. */
export function deleteForward(b: Buffer, insert: boolean): Buffer {
  if (b.cursor >= b.text.length) return b;
  const to = stepRight(b.text, b.cursor);
  const text = b.text.slice(0, b.cursor) + b.text.slice(to);
  return { text, cursor: settle(text, b.cursor, insert), goal: null };
}

export function cut(b: Buffer, from: number, to: number, insert: boolean): { buffer: Buffer; taken: string } {
  const lo = clamp(Math.min(from, to), 0, b.text.length);
  const hi = clamp(Math.max(from, to), 0, b.text.length);
  const text = b.text.slice(0, lo) + b.text.slice(hi);
  return {
    buffer: { text, cursor: settle(text, lo, insert), goal: null },
    taken: b.text.slice(lo, hi),
  };
}

/** Ctrl-W: back over one word, the way every shell does it. */
export function deleteWordBack(b: Buffer): Buffer {
  const target = wordBack({ ...b, goal: null }, true).cursor;
  return cut(b, target, b.cursor, true).buffer;
}

export function lineStartOf(text: string, at: number): number {
  const before = text.lastIndexOf('\n', Math.max(0, at - 1));
  return before === -1 ? 0 : before + 1;
}

export function lineEndOf(text: string, at: number): number {
  const after = text.indexOf('\n', at);
  return after === -1 ? text.length : after;
}

function clamp(value: number, low: number, high: number): number {
  return Math.max(low, Math.min(value, Math.max(low, high)));
}

/* ------------------------------------------------------------------ */
/* viewport                                                           */

/**
 * How many rows of context to keep between the caret and the edge of the pane.
 *
 * This is also what puts breathing room *below* the last line: the window is
 * allowed to run past the end of the draft, so writing at the bottom of a long
 * message leaves blank rows underneath instead of pinning the caret to the
 * final row of the pane.
 */
export function scrolloff(paneRows: number): number {
  return Math.max(0, Math.min(3, Math.floor(paneRows / 3)));
}

/** The furthest the window may be scrolled: far enough to put the last row on top. */
function deepest(rowCount: number): number {
  return Math.max(0, rowCount - 1);
}

/** Move the window the least it can to keep the caret in view. */
export function follow(top: number, cursorRow: number, rowCount: number, paneRows: number): number {
  // A draft that fits has nothing to scroll: the pane grew to meet it instead.
  if (rowCount <= paneRows) return 0;
  const off = scrolloff(paneRows);
  let next = clamp(top, 0, deepest(rowCount));
  if (cursorRow < next + off) next = cursorRow - off;
  if (cursorRow > next + paneRows - 1 - off) next = cursorRow - paneRows + 1 + off;
  return clamp(next, 0, deepest(rowCount));
}

/** Move the window by hand, dragging the caret along only if it would fall out. */
export function scrollBy(
  top: number,
  cursorRow: number,
  rowCount: number,
  paneRows: number,
  delta: number,
): { top: number; row: number } {
  if (rowCount <= paneRows) return { top: 0, row: cursorRow };
  const off = scrolloff(paneRows);
  const next = clamp(top + delta, 0, deepest(rowCount));
  const low = Math.min(next + off, deepest(rowCount));
  const high = Math.max(0, Math.min(next + paneRows - 1 - off, deepest(rowCount)));
  return { top: next, row: clamp(cursorRow, Math.min(low, high), high) };
}

/** `zt`, `zz`, `zb`: put the caret's row at the top, middle, or bottom of the pane. */
export function place(
  where: 'top' | 'center' | 'bottom',
  cursorRow: number,
  rowCount: number,
  paneRows: number,
): number {
  const offset =
    where === 'top' ? 0 : where === 'center' ? Math.floor((paneRows - 1) / 2) : paneRows - 1;
  return clamp(cursorRow - offset, 0, deepest(rowCount));
}
