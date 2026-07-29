import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { forkPrompt, previewFromText, titleFromText } from '../src/prompt.js';

describe('forkPrompt', () => {
  it('quotes the span and keeps the focusing instruction last', () => {
    const out = forkPrompt('a bloom filter is probabilistic', 'why no false negatives?');
    assert.equal(
      out,
      [
        'Regarding this part of your earlier response:',
        '',
        '> a bloom filter is probabilistic',
        '',
        'why no false negatives?',
        '',
        'Stay focused on this thread only. Do not bring in the other topics from the parent conversation unless I ask.',
      ].join('\n'),
    );
  });

  it('quotes every line of a multi-line span', () => {
    const out = forkPrompt('line one\nline two', 'why?');
    assert.ok(out.includes('> line one\n> line two'));
  });
});

describe('titleFromText', () => {
  it('prefers a short leading sentence', () => {
    assert.equal(titleFromText('Backpressure is flow control. It matters a lot.'), 'Backpressure is flow control');
  });

  it('truncates on a word boundary', () => {
    const title = titleFromText(
      'A bloom filter is a space-efficient probabilistic data structure for set membership',
    );
    assert.ok(title.length <= 61, title);
    assert.ok(title.endsWith('…'));
    assert.ok(!title.includes('  '));
  });

  it('strips markdown noise', () => {
    assert.equal(titleFromText('## **Heading** with `code`'), 'Heading with code');
  });

  it('falls back when there is nothing usable', () => {
    assert.equal(titleFromText('```\ncode only\n```', 'Untitled'), 'Untitled');
  });
});

describe('previewFromText', () => {
  it('does not leak a code fence into the branch list', () => {
    const preview = previewFromText('```typescript\nfunction debounce() {}\n```\nUse it like this.');
    assert.equal(preview, 'Use it like this.');
  });

  it('collapses newlines and ellipsises past the limit', () => {
    assert.equal(previewFromText('one\ntwo\nthree', 7), 'one two…');
  });

  it('falls back to the first code line when the reply is only a code block', () => {
    assert.equal(previewFromText('```ts\nconst x = 1;\n```'), 'const x = 1;');
  });
});
