import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseArgs } from '../src/cli.js';
import type { Invocation } from '../src/cli.js';

const parse = (...argv: string[]): Invocation => parseArgs(argv, '1.0.0');

test('a bare run starts a fresh conversation', () => {
  assert.deepEqual(parse(), { kind: 'run', launch: { kind: 'fresh' } });
});

test('--continue and -c pick up the last conversation', () => {
  assert.deepEqual(parse('-c'), { kind: 'run', launch: { kind: 'continue' } });
  assert.deepEqual(parse('--continue'), { kind: 'run', launch: { kind: 'continue' } });
});

test('--resume without an id asks for the picker', () => {
  assert.deepEqual(parse('-r'), { kind: 'run', launch: { kind: 'resume', id: null } });
  assert.deepEqual(parse('--resume'), { kind: 'run', launch: { kind: 'resume', id: null } });
});

test('--resume takes an id in either spelling', () => {
  assert.deepEqual(parse('-r', '93f2a1c8'), {
    kind: 'run',
    launch: { kind: 'resume', id: '93f2a1c8' },
  });
  assert.deepEqual(parse('--resume=93f2a1c8'), {
    kind: 'run',
    launch: { kind: 'resume', id: '93f2a1c8' },
  });
});

test('a flag after --resume is a flag, not the id', () => {
  // If `--list` were swallowed as the id this would parse cleanly. It must not.
  const out = parse('--resume', '--list');
  assert.equal(out.kind === 'print' && out.code, 1);
  assert.match(out.kind === 'print' ? out.text : '', /cannot be used together/);
});

test('--list prints and leaves', () => {
  assert.deepEqual(parse('--list'), { kind: 'run', launch: { kind: 'list' } });
  assert.deepEqual(parse('-l'), { kind: 'run', launch: { kind: 'list' } });
});

test('--help and --version print and exit cleanly', () => {
  for (const flag of ['-h', '--help']) {
    const out = parse(flag);
    assert.equal(out.kind, 'print');
    assert.equal(out.kind === 'print' && out.code, 0);
    assert.match(out.kind === 'print' ? out.text : '', /Usage/);
  }
  const version = parse('--version');
  assert.deepEqual(version, { kind: 'print', text: 'branchpoint 1.0.0', code: 0 });
});

test('conflicting session flags are refused rather than ranked', () => {
  const out = parse('-c', '-r');
  assert.equal(out.kind, 'print');
  assert.equal(out.kind === 'print' && out.code, 1);
  assert.match(out.kind === 'print' ? out.text : '', /cannot be used together/);
});

test('an unknown option fails with the usage attached', () => {
  const out = parse('--fork-everything');
  assert.equal(out.kind === 'print' && out.code, 1);
  assert.match(out.kind === 'print' ? out.text : '', /unknown option --fork-everything/);
  assert.match(out.kind === 'print' ? out.text : '', /Usage/);
});

test('a bare id says how to resume it rather than guessing', () => {
  const out = parse('93f2a1c8');
  assert.equal(out.kind === 'print' && out.code, 1);
  assert.match(out.kind === 'print' ? out.text : '', /--resume 93f2a1c8/);
});
