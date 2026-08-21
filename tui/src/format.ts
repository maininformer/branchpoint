import { layoutWords } from './words.js';

/**
 * Wrap text to a column width.
 *
 * The wrapping is done here rather than left to Ink so that the transcript can
 * count the lines it is about to draw and scroll by exact rows. Width is
 * measured in code points, so double-width glyphs can still overhang by a
 * column; nothing in a transcript has been worth a dependency for that yet.
 */
export function wrap(text: string, width: number): string[] {
  return layoutWords(text, width).map((line) => line.text);
}

export function truncate(text: string, width: number): string {
  const limit = Math.max(1, width);
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= limit ? flat : `${flat.slice(0, Math.max(0, limit - 1))}…`;
}

export function relative(iso: string): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return 'unknown';
  const secs = Math.max(0, (Date.now() - then) / 1000);
  if (secs < 60) return 'just now';
  if (secs < 3600) return `${Math.floor(secs / 60)}m ago`;
  if (secs < 86400) return `${Math.floor(secs / 3600)}h ago`;
  return `${Math.floor(secs / 86400)}d ago`;
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

export function describe(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
