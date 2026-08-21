import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { encodeCwd, parseTranscriptFile } from '../src/transcript.js';

/**
 * These fixtures are shaped like real `~/.claude/projects/*.jsonl` entries.
 * The point of every case is the same: the parser must survive the file
 * changing shape, because that file is an internal format we do not own.
 */
const LINES = [
  // Housekeeping entries the CLI writes around the conversation.
  '{"type":"last-prompt","leafUuid":"x","sessionId":"s"}',
  '{"type":"mode","mode":"normal"}',
  '{"type":"attachment","uuid":"a1","attachment":{"type":"hook_success"}}',
  '{"type":"atis-latch","atis":"","sessionId":"s"}',

  // A real user turn.
  '{"type":"user","uuid":"u1","parentUuid":null,"timestamp":"2026-07-29T00:00:00.000Z","cwd":"/repo","message":{"role":"user","content":"what is a bloom filter?"}}',

  // Assistant turn with thinking, text and a tool call.
  '{"type":"assistant","uuid":"a2","parentUuid":"u1","timestamp":"2026-07-29T00:00:01.000Z","cwd":"/repo","message":{"role":"assistant","content":[{"type":"thinking","thinking":"hmm"},{"type":"text","text":"A **bloom filter** is probabilistic."},{"type":"tool_use","id":"t1","name":"Read","input":{"file_path":"/repo/x.ts"}}]}}',

  // The matching tool result, which arrives dressed as a user turn.
  '{"type":"user","uuid":"u2","parentUuid":"a2","timestamp":"2026-07-29T00:00:02.000Z","cwd":"/repo","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t1","content":[{"type":"text","text":"file contents"}]}]}}',

  // Subagent traffic: a different conversation, must not appear.
  '{"type":"assistant","uuid":"side","isSidechain":true,"message":{"role":"assistant","content":[{"type":"text","text":"subagent chatter"}]}}',

  // Meta entry and CLI plumbing dressed as user text.
  '{"type":"user","uuid":"meta","isMeta":true,"message":{"role":"user","content":"<local-command-caveat>ignore me</local-command-caveat>"}}',
  '{"type":"user","uuid":"stdout","message":{"role":"user","content":"<local-command-stdout>ran a thing</local-command-stdout>"}}',

  // Hostile input: malformed JSON, a bare array, an unknown event type, an
  // unknown content block, and a duplicate uuid.
  '{"type":"user","uuid":"broken",',
  '[1,2,3]',
  '{"type":"telemetry-v9","uuid":"t"}',
  '{"type":"assistant","uuid":"a3","message":{"role":"assistant","content":[{"type":"quantum_block","payload":1},{"type":"text","text":"still here"}]}}',
  '{"type":"assistant","uuid":"a3","message":{"role":"assistant","content":[{"type":"text","text":"duplicate uuid"}]}}',

  // A session that drifted to another directory.
  '{"type":"assistant","uuid":"a4","cwd":"/elsewhere","message":{"role":"assistant","content":[{"type":"text","text":"from another cwd"}]}}',
  '',
];

let file: string;

describe('transcript parser', () => {
  before(async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'branchpoint-test-'));
    file = path.join(dir, 'session.jsonl');
    await writeFile(file, LINES.join('\n'), 'utf8');
  });

  after(() => {
    // The temp dir is the OS's to clean up.
  });

  it('keeps only real user and assistant turns, in file order', async () => {
    const t = await parseTranscriptFile('s', file);
    assert.deepEqual(
      t.messages.map((m) => m.uuid),
      ['u1', 'a2', 'u2', 'a3', 'a4'],
    );
  });

  it('drops subagent, meta and CLI-plumbing turns', async () => {
    const t = await parseTranscriptFile('s', file);
    const uuids = t.messages.map((m) => m.uuid);
    assert.ok(!uuids.includes('side'), 'sidechain leaked in');
    assert.ok(!uuids.includes('meta'), 'meta entry leaked in');
    assert.ok(!uuids.includes('stdout'), 'command output leaked in');
  });

  it('splits content into typed parts and joins the text', async () => {
    const t = await parseTranscriptFile('s', file);
    const assistant = t.messages.find((m) => m.uuid === 'a2');
    assert.ok(assistant);
    assert.deepEqual(
      assistant.parts.map((p) => p.kind),
      ['thinking', 'text', 'tool_use'],
    );
    assert.equal(assistant.text, 'A **bloom filter** is probabilistic.');
  });

  it('flattens tool results, including array content', async () => {
    const t = await parseTranscriptFile('s', file);
    const result = t.messages.find((m) => m.uuid === 'u2');
    assert.ok(result);
    assert.deepEqual(result.parts, [
      { kind: 'tool_result', toolUseId: 't1', text: 'file contents', isError: false },
    ]);
  });

  it('survives malformed lines and reports how many', async () => {
    const t = await parseTranscriptFile('s', file);
    assert.equal(t.malformedLines, 2, 'truncated JSON and bare array should both count');
  });

  it('reports unrecognised event types instead of failing on them', async () => {
    const t = await parseTranscriptFile('s', file);
    assert.deepEqual(t.skipped, { 'telemetry-v9': 1 });
  });

  it('skips unknown content blocks but keeps the rest of the message', async () => {
    const t = await parseTranscriptFile('s', file);
    const message = t.messages.find((m) => m.uuid === 'a3');
    assert.ok(message);
    assert.equal(message.text, 'still here');
  });

  it('ignores a repeated uuid rather than rendering it twice', async () => {
    const t = await parseTranscriptFile('s', file);
    assert.equal(t.messages.filter((m) => m.uuid === 'a3').length, 1);
  });

  it('collects every cwd the file claims, so drift can be surfaced', async () => {
    const t = await parseTranscriptFile('s', file);
    assert.deepEqual(t.cwds.sort(), ['/elsewhere', '/repo']);
  });
});

describe('encodeCwd', () => {
  it('matches the directory naming Claude Code uses', () => {
    // Verified against real directories in ~/.claude/projects.
    assert.equal(encodeCwd('/private/tmp/bp-smoke'), '-private-tmp-bp-smoke');
    assert.equal(
      encodeCwd('/Users/plum/.claude/skills/create-task-engineer'),
      '-Users-plum--claude-skills-create-task-engineer',
    );
  });
});
