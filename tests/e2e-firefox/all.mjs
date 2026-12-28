// Runs the Firefox checks side by side, each in a Firefox of its own, and prints them one after the other.
import { spawn } from 'node:child_process';
import path from 'node:path';

const FILES = ['run.mjs', 'html-filters.mjs', 'private-windows.mjs', 'modifiers.mjs', 'frame-scriptlets.mjs'];
const base = Number(process.env.VELUM_FIREFOX_PORT ?? 9339);
const codes = await Promise.all(
  FILES.map(
    (file, i) =>
      new Promise((resolve) => {
        const child = spawn(process.execPath, [path.join(import.meta.dirname, file), ...process.argv.slice(2)], {
          env: { ...process.env, VELUM_FIREFOX_PORT: String(base + i) },
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        let out = '';
        child.stdout.on('data', (d) => (out += d));
        child.stderr.on('data', (d) => (out += d));
        child.on('close', (code) => {
          console.log(`── ${file}\n${out}`);
          resolve(code ?? 1);
        });
      }),
  ),
);
process.exit(codes.some(Boolean) ? 1 : 0);
