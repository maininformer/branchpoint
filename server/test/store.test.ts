import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { JsonStore } from '../src/store.js';
import type { Branch, Db } from '../src/types.js';

async function store(): Promise<JsonStore> {
  const dir = await mkdtemp(path.join(tmpdir(), 'branchpoint-store-'));
  return new JsonStore(path.join(dir, 'nested', 'branchpoint.json'));
}

function branch(over: Partial<Branch> & { id: string }): Branch {
  return {
    projectId: 'p1',
    sessionId: over.id,
    parentBranchId: null,
    forkPoint: null,
    title: 'New conversation',
    createdAt: '2026-08-01T00:00:00.000Z',
    ...over,
  };
}

describe('JsonStore', () => {
  it('keeps the ephemeral mark through a round trip to disk', async () => {
    const s = await store();
    await s.addProject({ id: 'p1', name: 'p', cwd: '/repo', createdAt: '2026-08-01T00:00:00.000Z' });
    await s.addBranch(branch({ id: 'b1', ephemeral: true }));

    const reread = JSON.parse(await readFile((s as unknown as { file: string }).file, 'utf8')) as Db;
    assert.equal(reread.branches[0]?.ephemeral, true);
  });

  it('clears the ephemeral mark once a branch is spoken to', async () => {
    const s = await store();
    await s.addBranch(branch({ id: 'b1', ephemeral: true }));
    const updated = await s.updateBranch('b1', { ephemeral: false, title: 'what is a bloom filter' });
    assert.equal(updated?.ephemeral, false);
    assert.equal(updated?.title, 'what is a bloom filter');
  });

  it('leaves the title alone when the patch has nothing to say about it', async () => {
    const s = await store();
    await s.addBranch(branch({ id: 'b1', title: 'named' }));
    const updated = await s.updateBranch('b1', { ephemeral: false });
    assert.equal(updated?.title, 'named');
  });

  it('deletes a branch and says whether there was one', async () => {
    const s = await store();
    await s.addBranch(branch({ id: 'b1' }));
    assert.equal(await s.deleteBranch('b1'), true);
    assert.equal(await s.getBranch('b1'), null);
    assert.equal(await s.deleteBranch('b1'), false);
  });

  it('deletes only the branch it was asked about', async () => {
    const s = await store();
    await s.addBranch(branch({ id: 'b1' }));
    await s.addBranch(branch({ id: 'b2' }));
    await s.deleteBranch('b1');
    assert.deepEqual((await s.listBranches('p1')).map((b) => b.id), ['b2']);
  });

  it('serialises concurrent writes instead of losing one', async () => {
    const s = await store();
    await Promise.all(
      Array.from({ length: 20 }, (_, i) => s.addBranch(branch({ id: `b${i}` }))),
    );
    assert.equal((await s.listBranches('p1')).length, 20);
    const reread = JSON.parse(await readFile((s as unknown as { file: string }).file, 'utf8')) as Db;
    assert.equal(reread.branches.length, 20);
  });
});
