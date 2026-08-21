/**
 * The `branchpoint` command line.
 *
 * Modelled on how `claude` itself is driven, because that is the muscle
 * memory this front-end sits in: a bare run starts a fresh conversation,
 * `-c` picks up the last one, `-r` reopens a named one or offers a list.
 * Parsing is done here and nowhere else, so `main.tsx` receives an intent
 * rather than an argv.
 */

export type Launch =
  /** Start a new conversation in this directory. */
  | { kind: 'fresh' }
  /** Reopen the most recently active conversation in this directory. */
  | { kind: 'continue' }
  /** Reopen one by id, or offer the picker when the id is absent. */
  | { kind: 'resume'; id: string | null }
  /** Print the conversations in this directory and exit. */
  | { kind: 'list' };

export type Invocation =
  | { kind: 'run'; launch: Launch }
  /** Print `text` and exit with `code`; no terminal is taken over. */
  | { kind: 'print'; text: string; code: 0 | 1 };

export const USAGE = `branchpoint - a branching terminal front-end for your Claude Code conversations

Usage
  branchpoint                  start a new conversation in this directory
  branchpoint -c, --continue   reopen the most recent conversation here
  branchpoint -r, --resume     choose a conversation from a list
  branchpoint -r <id>          reopen a conversation by id (a prefix is enough)
  branchpoint -l, --list       print the conversations here and exit
  branchpoint -h, --help       show this
  branchpoint --version        show the version

Each conversation is one Claude Code session with a stable id, so it stays
resumable from here, from the browser UI, and from \`claude --resume <id>\`.
The directory you run in is the conversation's working directory.`;

export function parseArgs(argv: readonly string[], version: string): Invocation {
  const chosen: Launch[] = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] as string;

    if (arg === '-h' || arg === '--help') return { kind: 'print', text: USAGE, code: 0 };
    if (arg === '-v' || arg === '--version') {
      return { kind: 'print', text: `branchpoint ${version}`, code: 0 };
    }

    if (arg === '-c' || arg === '--continue') {
      chosen.push({ kind: 'continue' });
    } else if (arg === '-l' || arg === '--list') {
      chosen.push({ kind: 'list' });
    } else if (arg === '-r' || arg === '--resume') {
      // The id is optional, so the next word is only consumed when it could
      // not be a flag in its own right.
      const next = argv[i + 1];
      const id = next !== undefined && !next.startsWith('-') ? next : null;
      if (id !== null) i += 1;
      chosen.push({ kind: 'resume', id });
    } else if (arg.startsWith('--resume=')) {
      const id = arg.slice('--resume='.length).trim();
      if (!id) return fail('--resume= needs a conversation id after the equals sign');
      chosen.push({ kind: 'resume', id });
    } else {
      return fail(
        arg.startsWith('-')
          ? `unknown option ${arg}`
          : `unexpected argument ${arg}. To resume a conversation, name it with --resume ${arg}`,
      );
    }
  }

  const kinds = [...new Set(chosen.map((c) => c.kind))];
  if (kinds.length > 1) {
    return fail(`${kinds.map((k) => `--${k}`).join(' and ')} cannot be used together`);
  }
  return { kind: 'run', launch: chosen.at(-1) ?? { kind: 'fresh' } };
}

function fail(message: string): Invocation {
  return { kind: 'print', text: `branchpoint: ${message}\n\n${USAGE}`, code: 1 };
}
