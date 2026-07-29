import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
/** repo root, from either `src/` (tsx) or `dist/src/` (built). */
const repoRoot = path.resolve(here, '..', '..');

export const config = {
  port: Number(process.env['BRANCHPOINT_PORT'] ?? 8787),
  dataFile:
    process.env['BRANCHPOINT_DATA'] ?? path.join(repoRoot, 'data', 'branchpoint.json'),
};
