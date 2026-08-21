import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeSession, matchSession, resumable, shortId } from '../src/sessions.js';
import type { BranchSummary } from '../src/types.js';

function branch(over: Partial<BranchSummary> & { sessionId: string }): BranchSummary {
  return {
    id: over.sessionId,
    projectId: 'p',
    parentBranchId: null,
    forkPoint: null,
    title: 'a conversation',
    createdAt: '2026-08-01T00:00:00.000Z',
    parentTitle: null,
    messageCount: 2,
    lastActivity: '2026-08-01T00:00:00.000Z',
    preview: '',
    started: true,
    ...over,
  };
}

const A = branch({ sessionId: '93f2a1c8-1111-4000-8000-000000000000', lastActivity: '2026-08-01T10:00:00.000Z' });
const B = branch({ sessionId: '93f2b000-2222-4000-8000-000000000000', lastActivity: '2026-08-02T10:00:00.000Z' });
const UNSTARTED = branch({ sessionId: 'cccccccc-3333-4000-8000-000000000000', started: false });

test('resumable hides conversations that were never spoken to', () => {
  assert.deepEqual(
    resumable([A, UNSTARTED, B]).map((b) => b.sessionId),
    [B.sessionId, A.sessionId],
  );
});

test('resumable puts the most recently active first', () => {
  assert.equal(resumable([A, B])[0]?.sessionId, B.sessionId);
});

test('an exact id matches even when it is also a prefix of nothing else', () => {
  const found = matchSession([A, B], A.sessionId);
  assert.equal(found.ok && found.branch.sessionId, A.sessionId);
});

test('a unique prefix is enough', () => {
  const found = matchSession([A, B], '93f2a');
  assert.equal(found.ok && found.branch.sessionId, A.sessionId);
});

test('an ambiguous prefix names the candidates instead of guessing', () => {
  const found = matchSession([A, B], '93f2');
  assert.equal(found.ok, false);
  assert.match(found.ok ? '' : found.reason, /matches 2 conversations/);
  assert.match(found.ok ? '' : found.reason, /93f2a1c8/);
  assert.match(found.ok ? '' : found.reason, /93f2b000/);
});

test('a prefix that matches nothing says so', () => {
  const found = matchSession([A, B], 'deadbeef');
  assert.equal(found.ok, false);
  assert.match(found.ok ? '' : found.reason, /no conversation here starts with deadbeef/);
});

test('an id can be named even for a conversation the list would not offer', () => {
  const found = matchSession([UNSTARTED], 'cccccccc');
  assert.equal(found.ok && found.branch.sessionId, UNSTARTED.sessionId);
});

test('matching is case-insensitive and ignores surrounding space', () => {
  const found = matchSession([A, B], '  93F2A  ');
  assert.equal(found.ok && found.branch.sessionId, A.sessionId);
});

test('the short id is the first eight characters', () => {
  assert.equal(shortId(A.sessionId), '93f2a1c8');
});

test('a described session leads with the id and fits the width', () => {
  const line = describeSession(branch({ sessionId: A.sessionId, title: 'x'.repeat(200) }), 60);
  assert.ok(line.startsWith('93f2a1c8'));
  assert.ok(line.length <= 60, `line was ${line.length} columns`);
});

test('a forked conversation is marked as one', () => {
  const forked = branch({
    sessionId: B.sessionId,
    forkPoint: { parentSessionId: A.sessionId, messageUuid: 'u1', highlightedSpan: 'span' },
  });
  assert.ok(describeSession(forked, 60).includes('⑂'));
});
