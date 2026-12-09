// Creates an empty compiled-lists index on fresh clones so the project
// type-checks and `wxt prepare` works before `npm run lists` has run.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';

const file = 'src/lists/generated/index.json';
if (!existsSync(file)) {
  mkdirSync('src/lists/generated', { recursive: true });
  writeFileSync(file, `${JSON.stringify({ builtAt: 0, lists: [] }, null, 2)}\n`);
  console.log(`created empty ${file} — run \`npm run lists\` to compile filter lists`);
}
