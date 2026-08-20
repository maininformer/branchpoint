import { render } from 'ink';
import { App } from './App.js';
import { ensureServer } from './server.js';

await ensureServer();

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

const instance = render(<App />, { exitOnCtrlC: true });
try {
  await instance.waitUntilExit();
} finally {
  restore();
  // A server we started ourselves holds the event loop open, so leaving is
  // explicit; its cleanup runs from the `exit` handler in server.ts.
  process.exit(0);
}
