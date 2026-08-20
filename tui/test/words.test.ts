import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  layoutWords,
  lineOfWord,
  moveByLine,
  segmentWords,
  spanBetween,
  trimBlankLines,
} from '../src/words.js';

test('segmentWords records exact offsets', () => {
  const text = 'hello  brave\nnew world';
  const words = segmentWords(text);
  assert.deepEqual(
    words.map((w) => w.text),
    ['hello', 'brave', 'new', 'world'],
  );
  for (const word of words) {
    assert.equal(text.slice(word.start, word.end), word.text);
  }
});

test('segmentWords keeps punctuation attached', () => {
  const words = segmentWords('`marked` + highlight.js, then done.');
  assert.deepEqual(
    words.map((w) => w.text),
    ['`marked`', '+', 'highlight.js,', 'then', 'done.'],
  );
});

test('spanBetween returns the verbatim substring, whitespace and all', () => {
  const text = 'one two   three\nfour five';
  const words = segmentWords(text);
  assert.equal(spanBetween(text, words, 1, 3), 'two   three\nfour');
  assert.equal(spanBetween(text, words, 0, 0), 'one');
  assert.equal(spanBetween(text, words, 0, 4), text);
});

test('spanBetween accepts a reversed range and clamps out of range ends', () => {
  const text = 'alpha beta gamma';
  const words = segmentWords(text);
  assert.equal(spanBetween(text, words, 2, 0), text);
  assert.equal(spanBetween(text, words, -5, 99), text);
  assert.equal(spanBetween('', [], 0, 0), '');
});

test('layoutWords places every word at the column it is drawn on', () => {
  const text = 'the quick brown fox jumps over the lazy dog';
  const lines = layoutWords(text, 16);
  for (const line of lines) {
    assert.ok(line.text.length <= 16);
    for (const ref of line.words) {
      assert.equal(line.text.slice(ref.column, ref.column + ref.text.length), ref.text);
    }
  }
  assert.deepEqual(
    lines.flatMap((l) => l.words.map((w) => w.word)),
    [0, 1, 2, 3, 4, 5, 6, 7, 8],
  );
});

test('layoutWords keeps blank lines between paragraphs', () => {
  const lines = layoutWords('first\n\nsecond', 20);
  assert.deepEqual(
    lines.map((l) => l.text),
    ['first', '', 'second'],
  );
  assert.deepEqual(lines[1]?.words, []);
});

test('layoutWords breaks a word wider than the pane but keeps its identity', () => {
  const text = 'see aaaaaaaaaabbbbbbbbbb now';
  const lines = layoutWords(text, 10);
  assert.deepEqual(
    lines.map((l) => l.text),
    ['see', 'aaaaaaaaaa', 'bbbbbbbbbb', 'now'],
  );
  const fragments = lines.flatMap((l) => l.words.filter((w) => w.word === 1));
  assert.equal(fragments.length, 2);
  const words = segmentWords(text);
  assert.equal(spanBetween(text, words, 1, 1), 'aaaaaaaaaabbbbbbbbbb');
});

test('word indexes survive trimming, so display and offsets agree', () => {
  const text = '\n\n  padded start and end  \n\n';
  const drawn = trimBlankLines(layoutWords(text, 12));
  const words = segmentWords(text);
  const first = drawn[0]?.words[0];
  assert.ok(first);
  assert.equal(words[first.word]?.text, 'padded');
  assert.equal(text.slice(words[first.word]!.start, words[first.word]!.end), 'padded');
  assert.equal(drawn[0]?.text.startsWith('padded'), true);
});

test('moveByLine lands on the nearest word by column and stops at the edges', () => {
  const text = 'alpha beta gamma delta epsilon zeta';
  const lines = layoutWords(text, 12);
  assert.deepEqual(
    lines.map((l) => l.text),
    ['alpha beta', 'gamma delta', 'epsilon zeta'],
  );
  assert.equal(moveByLine(lines, 0, 1), 2);
  assert.equal(moveByLine(lines, 1, 1), 3);
  assert.equal(moveByLine(lines, 3, -1), 1);
  assert.equal(moveByLine(lines, 0, -1), 0);
  assert.equal(moveByLine(lines, 5, 1), 5);
});

test('moveByLine steps over blank lines', () => {
  const lines = layoutWords('one\n\ntwo', 10);
  assert.equal(moveByLine(lines, 0, 1), 1);
  assert.equal(moveByLine(lines, 1, -1), 0);
});

test('lineOfWord finds the line a word was drawn on', () => {
  const lines = layoutWords('alpha beta gamma delta', 12);
  assert.equal(lineOfWord(lines, 0), 0);
  assert.equal(lineOfWord(lines, 3), 1);
  assert.equal(lineOfWord(lines, 99), -1);
});

test('trimBlankLines only removes blank lines at the ends', () => {
  const lines = layoutWords('\nkeep\n\nthis\n', 10);
  assert.deepEqual(
    trimBlankLines(lines).map((l) => l.text),
    ['keep', '', 'this'],
  );
});
