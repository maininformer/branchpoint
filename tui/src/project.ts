import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { api } from './api.js';
import type { Project } from './types.js';

/**
 * The directory the command was run in, resolved the way the server resolves
 * one. Both sides call realpath, so `/tmp/x` and `/private/tmp/x` cannot end
 * up as two projects pointing at the same place.
 */
export async function currentDirectory(): Promise<string> {
  const cwd = process.cwd();
  try {
    return await realpath(cwd);
  } catch {
    return path.resolve(cwd);
  }
}

/**
 * The project for a directory, created on the first visit.
 *
 * Matching is against the cwd the server already stored, which is resolved,
 * so running the command again in the same place reopens the same tree
 * instead of growing a second one beside it.
 */
export async function projectForDirectory(
  cwd: string,
  projects: Project[],
): Promise<{ projects: Project[]; project: Project }> {
  const existing = projects.find((p) => p.cwd === cwd);
  if (existing) return { projects, project: existing };

  const { project } = await api.createProject(path.basename(cwd) || cwd, cwd);
  return { projects: [...projects, project], project };
}
