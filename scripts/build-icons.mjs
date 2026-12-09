// Rasterise assets/logo.svg into the toolbar/store icon sizes WXT picks up
// from public/icon/<size>.png. Requires `rsvg-convert` (librsvg).
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';

const sizes = [16, 32, 48, 96, 128];
mkdirSync('public/icon', { recursive: true });
for (const size of sizes) {
  execFileSync('rsvg-convert', ['-w', String(size), '-h', String(size), 'assets/logo.svg', '-o', `public/icon/${size}.png`]);
  console.log(`public/icon/${size}.png`);
}
