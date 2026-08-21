/**
 * Word segmentation and wrapping that remembers where every word came from.
 *
 * VISUAL mode selects words, but the server stores the highlighted span
 * verbatim and the web app re-parses it out of the fork prompt, so a selection
 * has to map back to an exact substring of `message.text`. Wrapping and
 * segmentation therefore happen together: the renderer gets columns, the fork
 * gets offsets, and neither is reconstructed by guesswork.
 */

export interface WordSpan {
  /** Offsets into the source text, so `text.slice(start, end)` is the word. */
  start: number;
  end: number;
  text: string;
}

export interface WordRef {
  /** Index into the word list of the same source text. */
  word: number;
  /** Column this fragment starts at on its rendered line. */
  column: number;
  /** What is drawn, which is the whole word unless it had to be broken. */
  text: string;
}

export interface LaidLine {
  text: string;
  words: WordRef[];
}

export function segmentWords(text: string): WordSpan[] {
  const words: WordSpan[] = [];
  const pattern = /\S+/gu;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    words.push({ start: match.index, end: match.index + match[0].length, text: match[0] });
  }
  return words;
}

/** The exact substring covered by a range of words, inclusive, in any order. */
export function spanBetween(
  text: string,
  words: WordSpan[],
  a: number,
  b: number,
): string {
  if (words.length === 0) return '';
  const first = words[Math.max(0, Math.min(a, b))];
  const last = words[Math.min(words.length - 1, Math.max(a, b))];
  if (!first || !last) return '';
  return text.slice(first.start, last.end);
}

/**
 * Greedy word wrap that keeps blank lines between paragraphs and records the
 * column of every word it places. A word wider than the pane is broken across
 * lines; each fragment still points at the whole word.
 */
export function layoutWords(text: string, width: number): LaidLine[] {
  const limit = Math.max(1, width);
  const words = segmentWords(text);
  const lines: LaidLine[] = [];

  let next = 0;
  let offset = 0;

  for (const paragraph of text.split('\n')) {
    const paragraphEnd = offset + paragraph.length;
    offset = paragraphEnd + 1;

    let current: WordRef[] = [];
    let column = 0;
    const flush = () => {
      lines.push({ text: draw(current), words: current });
      current = [];
      column = 0;
    };

    while (next < words.length && (words[next] as WordSpan).start < paragraphEnd) {
      const index = next;
      const word = words[next] as WordSpan;
      next += 1;

      if (word.text.length > limit) {
        if (current.length > 0) flush();
        let rest = word.text;
        while (rest.length > limit) {
          const head = rest.slice(0, limit);
          lines.push({ text: head, words: [{ word: index, column: 0, text: head }] });
          rest = rest.slice(limit);
        }
        if (rest.length > 0) {
          current = [{ word: index, column: 0, text: rest }];
          column = rest.length;
        }
        continue;
      }

      const needed = current.length === 0 ? word.text.length : word.text.length + 1;
      if (current.length > 0 && column + needed > limit) flush();
      const at = current.length === 0 ? 0 : column + 1;
      current.push({ word: index, column: at, text: word.text });
      column = at + word.text.length;
    }

    flush();
  }

  return lines;
}

function draw(refs: WordRef[]): string {
  let out = '';
  for (const ref of refs) out += `${' '.repeat(Math.max(0, ref.column - out.length))}${ref.text}`;
  return out;
}

/** Which laid line a word landed on, or -1. */
export function lineOfWord(lines: LaidLine[], word: number): number {
  return lines.findIndex((line) => line.words.some((ref) => ref.word === word));
}

/**
 * Move the word cursor one rendered line up or down, landing on the word
 * nearest the column it started from. Blank lines are stepped over.
 */
export function moveByLine(lines: LaidLine[], word: number, delta: number): number {
  const from = lineOfWord(lines, word);
  if (from === -1) return word;
  const origin = (lines[from] as LaidLine).words.find((ref) => ref.word === word);
  if (!origin) return word;

  const step = delta >= 0 ? 1 : -1;
  for (let i = from + step; i >= 0 && i < lines.length; i += step) {
    const line = lines[i] as LaidLine;
    if (line.words.length === 0) continue;
    let best = line.words[0] as WordRef;
    for (const candidate of line.words) {
      if (Math.abs(candidate.column - origin.column) < Math.abs(best.column - origin.column)) {
        best = candidate;
      }
    }
    return best.word;
  }
  return word;
}

/** Drop the blank lines a leading or trailing newline would leave behind. */
export function trimBlankLines(lines: LaidLine[]): LaidLine[] {
  let start = 0;
  let end = lines.length;
  while (start < end && (lines[start] as LaidLine).words.length === 0) start += 1;
  while (end > start && (lines[end - 1] as LaidLine).words.length === 0) end -= 1;
  return lines.slice(start, end);
}
