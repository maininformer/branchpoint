import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  IDLE_STREAM,
  buildLines,
  computeWindow,
  messagesInWindow,
  streamBlocks,
  streamLines,
} from '../src/layout.js';
import type { ContentPart, TranscriptMessage } from '../src/types.js';
import { segmentWords, spanBetween } from '../src/words.js';

function message(
  role: 'user' | 'assistant',
  text: string,
  parts?: ContentPart[],
  uuid = `${role}-1`,
): TranscriptMessage {
  return {
    uuid,
    parentUuid: null,
    role,
    timestamp: null,
    parts: parts ?? (text ? [{ kind: 'text', text }] : []),
    text,
  };
}

test('body lines carry the words they drew, indexed against message.text', () => {
  const source = message('assistant', 'The quick brown fox\n\njumps over the lazy dog.');
  const words = segmentWords(source.text);
  const body = buildLines([source], {}, 12).filter((l) => l.words);

  assert.ok(body.length > 1);
  for (const line of body) {
    for (const ref of line.words ?? []) {
      assert.equal(line.text.slice(ref.column, ref.column + ref.text.length), ref.text);
      assert.ok(words[ref.word]?.text.includes(ref.text));
    }
  }
});

test('a selection taken off the rendered lines quotes the source verbatim', () => {
  const source = message('assistant', 'The quick brown fox\n\njumps over the lazy dog.');
  const words = segmentWords(source.text);
  const body = buildLines([source], {}, 12).filter((l) => l.words);

  const first = body[0]?.words?.[0];
  const last = body[body.length - 1]?.words?.at(-1);
  assert.ok(first && last);
  assert.equal(spanBetween(source.text, words, first.word, last.word), source.text);
  assert.equal(spanBetween(source.text, words, 2, 4), 'brown fox\n\njumps');
});

test('a turn of nothing but tool traffic collapses to one dim line', () => {
  const source = message('assistant', '', [
    { kind: 'tool_use', name: 'Read', id: 't1', input: {} },
    { kind: 'tool_use', name: 'Grep', id: 't2', input: {} },
  ]);
  const lines = buildLines([source], {}, 40);
  assert.equal(lines.length, 1);
  assert.equal(lines[0]?.text, '· ran 2 tool calls');
  assert.equal(lines[0]?.dim, true);
  assert.equal(lines[0]?.words, undefined);
});

test('a failed tool result says so', () => {
  const source = message('assistant', '', [
    { kind: 'tool_result', toolUseId: 't1', text: 'boom', isError: true },
  ]);
  assert.equal(buildLines([source], {}, 40)[0]?.text, '· 1 tool result (with errors)');
});

test('fork children are marked under the message they hang off', () => {
  const source = message('assistant', 'hello there', undefined, 'm1');
  const lines = buildLines([source], { m1: [{ id: 'b1', title: 'first' }, { id: 'b2', title: 'second' }] }, 40);
  const marker = lines.find((l) => l.text.startsWith('⑂'));
  assert.equal(marker?.text, '⑂ 2 branches: first, second');
  assert.equal(marker?.color, 'magenta');
});

test('a user turn is labelled and an empty one says so', () => {
  const lines = buildLines([message('user', 'hi'), message('assistant', '', [])], {}, 40);
  assert.equal(lines[0]?.text, 'you:');
  assert.equal(lines.at(-1)?.text, '· no text in this turn');
});

test('computeWindow shows everything that fits', () => {
  const lines = buildLines([message('assistant', 'one two three')], {}, 40);
  assert.deepEqual(computeWindow(lines, 0, 20), { start: 0, end: lines.length });
});

test('computeWindow keeps the cursor block on screen', () => {
  const many = Array.from({ length: 12 }, (_, i) =>
    message('assistant', `message number ${i}`, undefined, `m${i}`),
  );
  const lines = buildLines(many, {}, 40);
  for (const cursor of [0, 5, 11]) {
    const window = computeWindow(lines, cursor, 6);
    assert.equal(window.end - window.start, 6);
    const shown = lines.slice(window.start, window.end).some((l) => l.message === cursor);
    assert.ok(shown, `cursor ${cursor} should be visible`);
  }
});

test('computeWindow shows the tail of a message taller than the pane', () => {
  const long = message('assistant', Array.from({ length: 40 }, (_, i) => `line${i}`).join('\n'));
  const lines = buildLines([long], {}, 20);
  const window = computeWindow(lines, 0, 5);
  assert.equal(window.end, lines.length);
});

test('messagesInWindow counts the blocks on screen', () => {
  const lines = buildLines(
    [message('user', 'hi', undefined, 'a'), message('assistant', 'hello', undefined, 'b')],
    {},
    40,
  );
  assert.equal(messagesInWindow(lines, { start: 0, end: lines.length }), 2);
});

test('an idle stream adds nothing', () => {
  assert.equal(streamBlocks(IDLE_STREAM), 0);
  assert.deepEqual(streamLines(IDLE_STREAM, 40, 3, '⠋'), []);
});

test('a pending turn adds a block for what was sent and one for the reply', () => {
  const stream = { ...IDLE_STREAM, active: true, userText: 'ping', draft: 'pong' };
  assert.equal(streamBlocks(stream), 2);
  const lines = streamLines(stream, 40, 7, '⠋');
  assert.deepEqual(
    lines.filter((l) => l.text !== '').map((l) => [l.message, l.text]),
    [
      [7, 'you:'],
      [7, 'ping'],
      [8, 'claude:'],
      [8, 'pong▌'],
    ],
  );
});

test('a pending turn with no text yet shows the spinner', () => {
  const stream = { ...IDLE_STREAM, active: true, userText: 'ping', tools: ['Read'] };
  const lines = streamLines(stream, 40, 0, '⠹');
  assert.ok(lines.some((l) => l.text === '⠹ working…'));
  assert.ok(lines.some((l) => l.text === '· ran 1 tool call'));
});

test('a fork announces itself before the model answers', () => {
  const stream = { ...IDLE_STREAM, active: true, label: 'branching…' };
  assert.equal(streamBlocks(stream), 1);
  assert.ok(streamLines(stream, 40, 0, '⠋').some((l) => l.text === '⠋ branching…'));
});
