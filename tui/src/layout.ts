import { plural, wrap } from './format.js';
import type { ForkRef, TranscriptMessage } from './types.js';
import type { WordRef } from './words.js';
import { layoutWords, trimBlankLines } from './words.js';

export interface TranscriptLine {
  text: string;
  /** Index into the message array, so the gutter can mark the cursor. */
  message: number;
  dim?: boolean;
  bold?: boolean;
  color?: string;
  /** Set on body lines only: where each word of `message.text` was drawn. */
  words?: WordRef[];
}

/**
 * Flatten the transcript into the exact lines that will be drawn.
 *
 * Scrolling then works in rows rather than in messages, so a message longer
 * than the pane is still reachable.
 */
export function buildLines(
  messages: TranscriptMessage[],
  forksByMessage: Record<string, ForkRef[]>,
  width: number,
): TranscriptLine[] {
  const lines: TranscriptLine[] = [];

  messages.forEach((message, index) => {
    if (index > 0) lines.push({ text: '', message: index });

    const toolUses = message.parts.filter((p) => p.kind === 'tool_use');
    const results = message.parts.filter((p) => p.kind === 'tool_result');
    const thinking = message.parts.some((p) => p.kind === 'thinking');
    const failed = results.some((r) => r.kind === 'tool_result' && r.isError);

    // A turn that is only tool traffic is Claude Code talking to itself; it
    // belongs in the transcript as one quiet line, not as a message.
    const traceOnly =
      message.parts.length > 0 &&
      message.parts.every((p) => p.kind === 'tool_use' || p.kind === 'tool_result') &&
      !message.text.trim();

    if (traceOnly) {
      const what =
        toolUses.length > 0
          ? `ran ${plural(toolUses.length, 'tool call')}`
          : plural(results.length, 'tool result');
      lines.push({
        text: `· ${what}${failed ? ' (with errors)' : ''}`,
        message: index,
        dim: true,
      });
    } else {
      lines.push({
        text: message.role === 'user' ? 'you:' : 'claude:',
        message: index,
        dim: message.role === 'user',
        bold: message.role === 'assistant',
      });

      // Laid out from the untrimmed text so a word's index and its offsets
      // both refer to `message.text`, which is what a fork has to quote.
      const body = trimBlankLines(layoutWords(message.text, width));
      if (body.length > 0) {
        for (const line of body) {
          lines.push({ text: line.text, message: index, words: line.words });
        }
      } else {
        lines.push({ text: '· no text in this turn', message: index, dim: true });
      }

      if (thinking) lines.push({ text: '· thought', message: index, dim: true });
      if (toolUses.length > 0) {
        lines.push({
          text: `· ran ${plural(toolUses.length, 'tool call')}`,
          message: index,
          dim: true,
        });
      }
    }

    const forks = forksByMessage[message.uuid] ?? [];
    if (forks.length > 0) {
      lines.push({ text: '', message: index });
      const titles = forks.map((f) => f.title).join(', ');
      for (const text of wrap(`⑂ ${plural(forks.length, 'branch', 'branches')}: ${titles}`, width)) {
        lines.push({ text, message: index, dim: true, color: 'magenta' });
      }
    }
  });

  return lines;
}

/** The turn currently being streamed, drawn below the settled transcript. */
export interface Stream {
  active: boolean;
  /** Set while a fork is being created, before the model has said anything. */
  label: string | null;
  /** What was just sent, shown before the session file has caught up. */
  userText: string | null;
  draft: string;
  tools: string[];
  notices: string[];
}

export const IDLE_STREAM: Stream = {
  active: false,
  label: null,
  userText: null,
  draft: '',
  tools: [],
  notices: [],
};

/** How many blocks the pending turn adds after the settled messages. */
export function streamBlocks(stream: Stream): number {
  if (!stream.active) return 0;
  return stream.userText === null ? 1 : 2;
}

export function streamLines(
  stream: Stream,
  width: number,
  base: number,
  spinner: string,
): TranscriptLine[] {
  if (!stream.active) return [];
  const lines: TranscriptLine[] = [];
  let index = base;

  if (stream.userText !== null) {
    lines.push({ text: '', message: index });
    lines.push({ text: 'you:', message: index, dim: true });
    for (const text of wrap(stream.userText, width)) lines.push({ text, message: index });
    index += 1;
  }

  lines.push({ text: '', message: index });
  lines.push({ text: 'claude:', message: index, bold: true });

  if (stream.label !== null) {
    lines.push({ text: `${spinner} ${stream.label}`, message: index, dim: true });
  } else if (stream.draft === '') {
    lines.push({ text: `${spinner} working…`, message: index, dim: true });
  } else {
    for (const text of wrap(`${stream.draft}▌`, width)) lines.push({ text, message: index });
  }

  if (stream.tools.length > 0) {
    lines.push({
      text: `· ran ${plural(stream.tools.length, 'tool call')}`,
      message: index,
      dim: true,
    });
  }
  for (const notice of stream.notices) {
    for (const text of wrap(`· ${notice}`, width)) {
      lines.push({ text, message: index, dim: true, color: 'yellow' });
    }
  }

  return lines;
}

export interface Window {
  start: number;
  end: number;
}

/**
 * Pick the slice of lines to draw.
 *
 * A message that fits sits a little below the top, so what came before it is
 * still readable. A message taller than the pane shows its tail instead, which
 * is where the newest text and any fork markers are. Reading the head of an
 * over-long message needs line-level scrolling, which this build does not have.
 */
export function computeWindow(
  lines: TranscriptLine[],
  cursor: number,
  height: number,
): Window {
  const rows = Math.max(1, height);
  if (lines.length <= rows) return { start: 0, end: lines.length };

  let first = lines.findIndex((l) => l.message === cursor);
  if (first === -1) first = Math.max(0, lines.length - rows);
  let last = first;
  while (last + 1 < lines.length && lines[last + 1]?.message === cursor) last += 1;

  const block = last - first + 1;
  const start =
    block >= rows
      ? last - rows + 1
      : first - Math.floor((rows - block) * 0.4);

  const clamped = Math.max(0, Math.min(start, lines.length - rows));
  return { start: clamped, end: clamped + rows };
}

/**
 * Window around one rendered line, used while a word cursor is moving.
 *
 * The line is held at a fixed height in the pane, so selecting through a
 * message scrolls it steadily instead of jumping a screen at a time.
 */
export function computeWindowAtLine(
  lines: TranscriptLine[],
  line: number,
  height: number,
): Window {
  const rows = Math.max(1, height);
  if (lines.length <= rows) return { start: 0, end: lines.length };
  const start = Math.max(0, Math.min(line - Math.floor(rows * 0.4), lines.length - rows));
  return { start, end: start + rows };
}

/** How many messages the current window shows, for half-page jumps. */
export function messagesInWindow(lines: TranscriptLine[], window: Window): number {
  const seen = new Set<number>();
  for (let i = window.start; i < window.end; i += 1) {
    const line = lines[i];
    if (line) seen.add(line.message);
  }
  return seen.size;
}
