import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { render } from 'ink';
import { App } from './App.js';
import { api } from './api.js';
import { parseArgs } from './cli.js';
import { describe } from './format.js';
import { currentDirectory } from './project.js';
import { describeSession, resumable } from './sessions.js';
import { ensureServer } from './server.js';

const here = path.dirname(fileURLToPath(import.meta.url));

const invocation = parseArgs(process.argv.slice(2), await version());

if (invocation.kind === 'print') {
  const out = invocation.code === 0 ? process.stdout : process.stderr;
  out.write(`${invocation.text}\n`);
  process.exit(invocation.code);
}

// Everything past this point talks to the API, so it has to be up first.
await ensureServer();

if (invocation.launch.kind === 'list') {
  await printSessions();
  process.exit(0);
}

const ESC = '\u001B';

/**
 * Draw on the alternate screen so quitting hands the terminal back exactly as
 * it was found, scrollback and all. Skipped when stdout is not a terminal,
 * which is how the frame gets captured in tests.
 */
const alternate = process.stdout.isTTY === true;
let restored = false;
const restore = () => {
  if (restored || !alternate) return;
  restored = true;
  process.stdout.write(`${ESC}[?1049l${ESC}[?25h`);
};

if (alternate) process.stdout.write(`${ESC}[?1049h${ESC}[H`);
process.once('exit', restore);

// Ctrl-C is handled in the app: it stops the running turn, and only offers to
// quit when there is nothing to stop. Ink's own handler would take it first.
const instance = render(<App launch={invocation.launch} />, { exitOnCtrlC: false });
try {
  await instance.waitUntilExit();
} finally {
  restore();
  // A server we started ourselves holds the event loop open, so leaving is
  // explicit; its cleanup runs from the `exit` handler in server.ts.
  process.exit(0);
}

/**
 * `--list`: the conversations in this directory, printed and gone.
 *
 * No project is created here. Asking what is in a directory should not be the
 * thing that starts recording it.
 */
async function printSessions(): Promise<void> {
  const cwd = await currentDirectory();
  try {
    const { projects } = await api.listProjects();
    const project = projects.find((p) => p.cwd === cwd);
    const branches = project ? (await api.listBranches(project.id)).branches : [];
    const sessions = resumable(branches);

    if (sessions.length === 0) {
      process.stdout.write(
        `No Branchpoint conversations in ${cwd} yet. Run \`branchpoint\` to start one.\n`,
      );
      return;
    }

    const width = Math.max(60, (process.stdout.columns ?? 80) - 4);
    process.stdout.write(`Conversations in ${cwd}\n\n`);
    for (const branch of sessions) {
      process.stdout.write(`  ${describeSession(branch, width)}\n`);
    }
    process.stdout.write(
      '\nReopen one with `branchpoint --resume <id>`, or the newest with `branchpoint -c`.\n',
    );
  } catch (e) {
    process.stderr.write(`branchpoint: ${describe(e)}\n`);
    process.exit(1);
  }
}

async function version(): Promise<string> {
  try {
    const raw = await readFile(path.resolve(here, '..', 'package.json'), 'utf8');
    return String((JSON.parse(raw) as { version?: string }).version ?? '0.0.0');
  } catch {
    return '0.0.0';
  }
}
