import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buffer,
  columnOfOffset,
  cut,
  deleteBack,
  deleteForward,
  deleteWordBack,
  follow,
  insertText,
  layoutDraft,
  left,
  offsetAt,
  place,
  right,
  rowOfOffset,
  scrollBy,
  scrolloff,
  settle,
  vertical,
  wordBack,
  wordEnd,
  wordForward,
} from '../src/editor.js';

/* layout ----------------------------------------------------------- */

test('layoutDraft rows are exact slices of the source', () => {
  const text = 'the quick brown fox jumps over\nthe lazy dog';
  for (const row of layoutDraft(text, 12)) {
    assert.equal(text.slice(row.start, row.end), row.text);
  }
});

test('layoutDraft breaks after a space and keeps it on the row above', () => {
  const rows = layoutDraft('hello brave new world', 12);
  assert.deepEqual(
    rows.map((r) => r.text),
    ['hello brave ', 'new world'],
  );
  assert.equal(rows[0]?.hard, false);
  assert.equal(rows[1]?.hard, true);
});

test('layoutDraft breaks a word wider than the pane', () => {
  const rows = layoutDraft('supercalifragilistic', 6);
  assert.deepEqual(
    rows.map((r) => r.text),
    ['superc', 'alifra', 'gilist', 'ic'],
  );
});

test('layoutDraft keeps empty lines addressable', () => {
  const rows = layoutDraft('a\n\nb', 10);
  assert.deepEqual(
    rows.map((r) => [r.text, r.start, r.end]),
    [
      ['a', 0, 1],
      ['', 2, 2],
      ['b', 3, 4],
    ],
  );
});

test('a trailing newline gets a row of its own to stand on', () => {
  const rows = layoutDraft('hi\n', 10);
  assert.equal(rows.length, 2);
  assert.equal(rowOfOffset(rows, 3), 1);
});

test('an offset at a soft break belongs to the row below', () => {
  const rows = layoutDraft('hello brave new world', 12);
  assert.equal(rowOfOffset(rows, 12), 1);
  assert.equal(columnOfOffset(rows, 12), 0);
});

test('an offset at a hard break belongs to the row above', () => {
  const rows = layoutDraft('one\ntwo', 12);
  assert.equal(rowOfOffset(rows, 3), 0);
  assert.equal(columnOfOffset(rows, 3), 3);
});

test('the caret in the middle of an empty line finds that line', () => {
  const rows = layoutDraft('a\n\nb', 10);
  assert.equal(rowOfOffset(rows, 2), 1);
});

/* motions ---------------------------------------------------------- */

test('left stops at the start of the line rather than wrapping up', () => {
  const b = buffer('one\ntwo', 4);
  assert.equal(left(b, true).cursor, 4);
});

test('right in NORMAL stops on the last character, INSERT one past it', () => {
  const text = 'ab';
  assert.equal(right(buffer(text, 1), false).cursor, 1);
  assert.equal(right(buffer(text, 1), true).cursor, 2);
});

test('vertical moves by display row, not by paragraph', () => {
  const text = 'hello brave new world';
  const rows = layoutDraft(text, 12);
  const down = vertical(buffer(text, 2), rows, 1, true);
  assert.equal(rowOfOffset(rows, down.cursor), 1);
  assert.equal(columnOfOffset(rows, down.cursor), 2);
});

test('vertical keeps the goal column across a short row', () => {
  const text = 'aaaaaaaaaa\nbb\ncccccccccc';
  const rows = layoutDraft(text, 20);
  const start = buffer(text, 8);
  const short = vertical(start, rows, 1, true);
  assert.equal(short.cursor, 13); // clamped to the end of "bb"
  const back = vertical(short, rows, 1, true);
  assert.equal(columnOfOffset(rows, back.cursor), 8); // and the column comes back
});

test('vertical refuses to leave the buffer', () => {
  const text = 'only one row';
  const rows = layoutDraft(text, 40);
  assert.equal(vertical(buffer(text, 3), rows, -1, true).cursor, 3);
  assert.equal(vertical(buffer(text, 3), rows, 1, true).cursor, 3);
});

test('word motions treat punctuation as its own word', () => {
  const text = 'fix(api): retry once';
  assert.equal(wordForward(buffer(text, 0), true).cursor, 3); // fix -> (
  assert.equal(wordForward(buffer(text, 3), true).cursor, 4); // ( -> api
  assert.equal(wordEnd(buffer(text, 0), true).cursor, 2); // last char of fix
  assert.equal(wordBack(buffer(text, 10), true).cursor, 7); // back onto the "):" run
});

test('wordBack from inside a word lands on its first character', () => {
  const text = 'alpha beta gamma';
  assert.equal(wordBack(buffer(text, 8), true).cursor, 6);
});

test('settle pulls a NORMAL caret off the position past the line', () => {
  assert.equal(settle('abc', 3, false), 2);
  assert.equal(settle('abc', 3, true), 3);
  assert.equal(settle('', 0, false), 0);
});

test('settle leaves an empty line alone', () => {
  assert.equal(settle('a\n\nb', 2, false), 2);
});

test('offsetAt clamps into the row it was given', () => {
  const rows = layoutDraft('one\ntwo', 12);
  assert.equal(offsetAt(rows, 1, 99, true), 7);
  assert.equal(offsetAt(rows, 1, 99, false), 6);
});

/* edits ------------------------------------------------------------ */

test('insertText goes in at the caret, not at the end', () => {
  const b = insertText(buffer('ac', 1), 'b');
  assert.equal(b.text, 'abc');
  assert.equal(b.cursor, 2);
});

test('deleteBack at the start of the buffer is a no-op', () => {
  assert.equal(deleteBack(buffer('abc', 0)).text, 'abc');
});

test('deleteBack takes a whole astral character', () => {
  const b = deleteBack(buffer('a🌱', 3));
  assert.equal(b.text, 'a');
  assert.equal(b.cursor, 1);
});

test('deleteForward takes the character under the caret', () => {
  const b = deleteForward(buffer('abc', 1), false);
  assert.equal(b.text, 'ac');
  assert.equal(b.cursor, 1);
});

test('deleting the last character pulls a NORMAL caret back', () => {
  const b = deleteForward(buffer('ab', 1), false);
  assert.equal(b.text, 'a');
  assert.equal(b.cursor, 0);
});

test('cut returns what it took so it can be put back', () => {
  const { buffer: after, taken } = cut(buffer('hello world', 11), 6, 11, true);
  assert.equal(after.text, 'hello ');
  assert.equal(taken, 'world');
});

test('deleteWordBack clears one word, not the whole line', () => {
  const b = deleteWordBack(buffer('one two three', 13));
  assert.equal(b.text, 'one two ');
});

test('deleteWordBack over trailing space keeps going to the word', () => {
  const b = deleteWordBack(buffer('one two   ', 10));
  assert.equal(b.text, 'one ');
});

/* viewport --------------------------------------------------------- */

test('follow leaves a window that already holds the caret alone', () => {
  assert.equal(follow(10, 14, 40, 10), 10);
});

test('follow scrolls the least it can to bring the caret back', () => {
  assert.equal(follow(10, 5, 40, 10), 2); // caret above: 5 - scrolloff
  assert.equal(follow(0, 12, 40, 10), 6); // caret below: 12 - 10 + 1 + 3
});

test('the window runs past the last row so the end is not pinned to the floor', () => {
  const top = follow(0, 39, 40, 10);
  assert.equal(top, 33);
  assert.equal(top + 10 > 40, true); // three blank rows below the final line
});

test('a draft shorter than the pane never scrolls', () => {
  assert.equal(follow(0, 2, 3, 10), 0);
});

test('scrollBy drags the caret only when it would fall out of view', () => {
  assert.deepEqual(scrollBy(0, 1, 40, 10, 5), { top: 5, row: 8 });
  assert.deepEqual(scrollBy(0, 5, 40, 10, 1), { top: 1, row: 5 });
});

test('scrollBy stops at the last row rather than scrolling into nothing', () => {
  assert.equal(scrollBy(30, 30, 40, 10, 100).top, 39);
});

test('place centres, tops and bottoms the caret row', () => {
  assert.equal(place('top', 20, 40, 10), 20);
  assert.equal(place('center', 20, 40, 10), 16);
  assert.equal(place('bottom', 20, 40, 10), 11);
  assert.equal(place('center', 1, 40, 10), 0);
});

test('scrolloff shrinks with the pane', () => {
  assert.equal(scrolloff(30), 3);
  assert.equal(scrolloff(6), 2);
  assert.equal(scrolloff(3), 1);
  assert.equal(scrolloff(1), 0);
});
