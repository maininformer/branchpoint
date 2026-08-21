import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { baseUrl } from './api.js';

const here = path.dirname(fileURLToPath(import.meta.url));
/** repo root, from `tui/src/`. */
const repoRoot = path.resolve(here, '..', '..');

const STARTUP_TIMEOUT_MS = 15_000;
const POLL_INTERVAL_MS = 300;

async function healthy(timeoutMs: number): Promise<boolean> {
  try {
    const res = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(timeoutMs) });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Make sure the API is up before the terminal is taken over.
 *
 * An already-running server is left alone; one we start is ours to stop again,
 * so the TUI does not leak a background process when it exits.
 */
export async function ensureServer(): Promise<{ spawned: boolean }> {
  if (await healthy(1500)) return { spawned: false };

  const log: string[] = [];
  const child = spawn('npm', ['run', 'dev', '--workspace', 'server'], {
    cwd: repoRoot,
    stdio: ['ignore', 'pipe', 'pipe'],
    // Own process group, so stopping it also stops the watcher's own children.
    detached: true,
  });

  const collect = (chunk: Buffer) => {
    log.push(chunk.toString());
    if (log.length > 40) log.shift();
  };
  child.stdout?.on('data', collect);
  child.stderr?.on('data', collect);

  let exited = false;
  child.on('exit', () => {
    exited = true;
  });
  child.on('error', (err) => {
    exited = true;
    log.push(String(err));
  });

  let stopped = false;
  const stop = () => {
    if (stopped || exited || child.pid === undefined) return;
    stopped = true;
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      child.kill('SIGTERM');
    }
  };
  process.once('exit', stop);
  process.once('SIGINT', () => {
    stop();
    process.exit(130);
  });
  process.once('SIGTERM', () => {
    stop();
    process.exit(143);
  });

  const deadline = Date.now() + STARTUP_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (await healthy(1000)) return { spawned: true };
    if (exited) break;
    await delay(POLL_INTERVAL_MS);
  }

  stop();
  process.stderr.write(
    [
      `branchpoint: could not reach the API at ${baseUrl}.`,
      'Start it yourself with `npm run dev:server` and try again.',
      log.length > 0 ? `\nLast output from the server:\n${log.join('')}` : '',
      '',
    ].join('\n'),
  );
  process.exit(1);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
