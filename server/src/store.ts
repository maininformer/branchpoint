/**
 * Tree metadata persistence.
 *
 * Deliberately behind a narrow interface: the data is a few dozen rows of
 * pure metadata, so a JSON file with atomic writes is the right size of
 * solution, and swapping it for SQLite later means implementing `Store` and
 * nothing else.
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Branch, Db, Project } from './types.js';

export interface Store {
  listProjects(): Promise<Project[]>;
  getProject(id: string): Promise<Project | null>;
  addProject(p: Project): Promise<Project>;

  listBranches(projectId: string): Promise<Branch[]>;
  getBranch(id: string): Promise<Branch | null>;
  addBranch(b: Branch): Promise<Branch>;
  updateBranch(
    id: string,
    patch: Partial<Pick<Branch, 'title' | 'ephemeral'>>,
  ): Promise<Branch | null>;
  /** Remove a branch. Returns false when there was nothing to remove. */
  deleteBranch(id: string): Promise<boolean>;
  /** Branches whose fork point sits on the given message of the given session. */
  childrenOfMessage(parentSessionId: string, messageUuid: string): Promise<Branch[]>;
}

const EMPTY: Db = { version: 1, projects: [], branches: [] };

export class JsonStore implements Store {
  private readonly file: string;
  private cache: Db | null = null;
  /** Serialises writes so two concurrent requests cannot interleave read-modify-write. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(file: string) {
    this.file = file;
  }

  private async load(): Promise<Db> {
    if (this.cache) return this.cache;
    try {
      const raw = await readFile(this.file, 'utf8');
      const parsed = JSON.parse(raw) as Partial<Db>;
      this.cache = {
        version: 1,
        projects: Array.isArray(parsed.projects) ? parsed.projects : [],
        branches: Array.isArray(parsed.branches) ? parsed.branches : [],
      };
    } catch {
      // Missing or corrupt: start clean rather than refusing to boot. The file
      // is metadata; the conversations themselves are never at risk here.
      this.cache = { ...EMPTY, projects: [], branches: [] };
    }
    return this.cache;
  }

  private async mutate<T>(fn: (db: Db) => T | Promise<T>): Promise<T> {
    const run = this.queue.then(async () => {
      const db = await this.load();
      const result = await fn(db);
      await mkdir(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      await writeFile(tmp, JSON.stringify(db, null, 2), 'utf8');
      await rename(tmp, this.file);
      return result;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  async listProjects(): Promise<Project[]> {
    return [...(await this.load()).projects];
  }

  async getProject(id: string): Promise<Project | null> {
    return (await this.load()).projects.find((p) => p.id === id) ?? null;
  }

  async addProject(p: Project): Promise<Project> {
    return this.mutate((db) => {
      db.projects.push(p);
      return p;
    });
  }

  async listBranches(projectId: string): Promise<Branch[]> {
    return (await this.load()).branches.filter((b) => b.projectId === projectId);
  }

  async getBranch(id: string): Promise<Branch | null> {
    return (await this.load()).branches.find((b) => b.id === id) ?? null;
  }

  async addBranch(b: Branch): Promise<Branch> {
    return this.mutate((db) => {
      db.branches.push(b);
      return b;
    });
  }

  async updateBranch(
    id: string,
    patch: Partial<Pick<Branch, 'title' | 'ephemeral'>>,
  ): Promise<Branch | null> {
    return this.mutate((db) => {
      const branch = db.branches.find((b) => b.id === id);
      if (!branch) return null;
      if (typeof patch.title === 'string' && patch.title.trim()) {
        branch.title = patch.title.trim();
      }
      if (typeof patch.ephemeral === 'boolean') {
        branch.ephemeral = patch.ephemeral;
      }
      return branch;
    });
  }

  async deleteBranch(id: string): Promise<boolean> {
    return this.mutate((db) => {
      const index = db.branches.findIndex((b) => b.id === id);
      if (index === -1) return false;
      db.branches.splice(index, 1);
      return true;
    });
  }

  async childrenOfMessage(parentSessionId: string, messageUuid: string): Promise<Branch[]> {
    return (await this.load()).branches.filter(
      (b) =>
        b.forkPoint?.parentSessionId === parentSessionId &&
        b.forkPoint?.messageUuid === messageUuid,
    );
  }
}
