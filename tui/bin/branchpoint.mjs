#!/usr/bin/env node
/**
 * The `branchpoint` command.
 *
 * Everything is resolved from this file's own location rather than from the
 * shell's directory: the launcher is normally reached through a symlink in a
 * global bin directory, while the directory the user is standing in is the
 * subject of the conversation and must be left alone.
 *
 * tsx's loader is registered in process instead of spawning a child, so the
 * TUI keeps sole ownership of the terminal: raw mode, resize events, signals
 * and the exit code all belong to one process.
 */
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const workspace = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

try {
  const { register } = await import('tsx/esm/api');
  // The tsconfig has to be named outright. tsx would otherwise look for one
  // next to the user's directory, and the JSX transform would be wrong.
  register({ tsconfig: path.join(workspace, 'tsconfig.json') });
} catch {
  process.stderr.write(
    `branchpoint: could not load its TypeScript loader from ${workspace}.\n` +
      'Run `npm install` in the Branchpoint repo and try again.\n',
  );
  process.exit(1);
}

await import(pathToFileURL(path.join(workspace, 'src', 'main.tsx')).href);
