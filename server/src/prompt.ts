/**
 * Branch titles and the quote-anchor fork prompt.
 *
 * Titles are a cheap heuristic on purpose -- no extra model call, because a
 * branch title is a navigation aid and a wrong one costs a glance, whereas an
 * extra round trip costs every fork a second of latency.
 */

/**
 * The first message of a forked branch.
 *
 * The last line is the entire point of forking: without it the model happily
 * drags the parent conversation's other topics into the new branch, which is
 * the problem this app exists to solve.
 */
export function forkPrompt(highlightedSpan: string, userQuestion: string): string {
  const quoted = highlightedSpan
    .trim()
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n');

  return [
    'Regarding this part of your earlier response:',
    '',
    quoted,
    '',
    userQuestion.trim(),
    '',
    'Stay focused on this thread only. Do not bring in the other topics from the parent conversation unless I ask.',
  ].join('\n');
}

const MAX_TITLE = 60;

/** Strip markdown down to the prose underneath it. */
function flatten(input: string): string {
  return input
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[*_>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** One line of the latest message, for the branch list. */
export function previewFromText(input: string, max = 80): string {
  // A reply that is nothing but a code block flattens to nothing, so fall
  // back to its first real line rather than showing an empty row.
  const cleaned =
    flatten(input) ||
    (input
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l && !l.startsWith('```')) ??
      '');
  if (!cleaned) return '';
  return cleaned.length <= max ? cleaned : `${cleaned.slice(0, max).trimEnd()}…`;
}

/** Squash a span of prose into something that fits on one line of a sidebar. */
export function titleFromText(input: string, fallback = 'Untitled branch'): string {
  const cleaned = flatten(input);

  if (!cleaned) return fallback;

  // Prefer a whole first sentence when there is a short one.
  const sentence = cleaned.match(/^[^.!?\n]{8,}?[.!?](\s|$)/)?.[0]?.trim();
  const base = sentence && sentence.length <= MAX_TITLE ? sentence : cleaned;

  if (base.length <= MAX_TITLE) return stripTrailingPunctuation(base);

  const cut = base.slice(0, MAX_TITLE);
  const lastSpace = cut.lastIndexOf(' ');
  const truncated = lastSpace > MAX_TITLE * 0.5 ? cut.slice(0, lastSpace) : cut;
  return `${stripTrailingPunctuation(truncated)}…`;
}

function stripTrailingPunctuation(s: string): string {
  return s.replace(/[\s,;:.]+$/, '');
}
