/**
 * Builds the filter-update files of every release still in use, for
 * `.github/workflows/filter-updates.yml`:
 *
 *   node scripts/publish-updates.ts --out=<dir> [--base-url=<url of the live files>]
 *
 * A deployment replaces the whole site, and an update belongs to one build id,
 * so each run has to bring a file for every release people may still have:
 * stores review new versions for days, and browsers update on their own time.
 *
 * Each release is checked out and compiled with its own catalogue and compiler
 * (`git worktree`), then diffed against the snapshot published with it. The
 * list downloads are shared, so the list servers see one download per run. When a
 * release cannot be built, its live file is published again and its tag is
 * reported (`failed` in `$GITHUB_OUTPUT`), so one broken release neither holds
 * back the others nor goes unnoticed.
 *
 * Runs on plain Node (type stripping) before any `npm ci`: only Node's own
 * modules here. The signing key (`VELUM_UPDATE_KEY`) is handed to the signing
 * step alone, never to `npm ci` or the compiler.
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';

export interface Release {
  tagName: string;
  publishedAt: string;
  isDraft: boolean;
  isPrerelease: boolean;
}

/** Releases stay served this long after the next one replaced them. */
export const KEEP_DAYS = 60;
/** …and the newest ones always, however old. */
export const KEEP_AT_LEAST = 3;
/** Most releases served, to bound the run. */
export const KEEP_AT_MOST = 10;

/**
 * Tags of the releases to publish updates for, newest first. What counts is when
 * a release was replaced, not when it came out: until then it was the latest.
 */
export function releasesToServe(releases: readonly Release[], now: number): string[] {
  const published = releases
    .filter((r) => !r.isDraft && !r.isPrerelease)
    .sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
  return published
    .filter((_, i) => i < KEEP_AT_LEAST || now - Date.parse(published[i - 1]!.publishedAt) < KEEP_DAYS * 86_400_000)
    .slice(0, KEEP_AT_MOST)
    .map((r) => r.tagName);
}

const isBuildId = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{16}$/.test(v);

/** Variables for child processes: everything but the signing key. */
const { VELUM_UPDATE_KEY: signingKey, ...env } = process.env;

function run(command: string, args: string[], cwd: string, extra: Record<string, string> = {}): string {
  const r = spawnSync(command, args, { cwd, env: { ...env, ...extra }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 1 << 28 });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`${command} ${args.join(' ')} exited with ${r.status}\n${r.stdout.slice(-2000)}`);
  return r.stdout;
}

async function main() {
  const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
  const out = path.resolve(arg('out') ?? '');
  if (!arg('out')) throw new Error('--out=<dir> is required');
  if (!signingKey) throw new Error('VELUM_UPDATE_KEY is not set');
  const root = path.resolve(import.meta.dirname, '..');
  const work = mkdtempSync(path.join(os.tmpdir(), 'velum-updates-'));
  const cache = path.join(work, 'lists');
  mkdirSync(out, { recursive: true });

  const releases = JSON.parse(run('gh', ['release', 'list', '--limit', '50', '--json', 'tagName,publishedAt,isDraft,isPrerelease'], root)) as Release[];
  const tags = releasesToServe(releases, Date.now());
  const done: string[] = [];
  const failed: string[] = [];

  for (const tag of tags) {
    const started = Date.now();
    const tree = path.join(work, tag);
    let buildId: string | undefined;
    try {
      const baseline = path.join(work, `${tag}-baseline.json.gz`);
      run('gh', ['release', 'download', tag, '--pattern', 'baseline.json.gz', '--output', baseline], root);
      const id = (JSON.parse(gunzipSync(readFileSync(baseline)).toString('utf8')) as { buildId?: unknown }).buildId;
      if (!isBuildId(id)) throw new Error('the snapshot has no build id');
      buildId = id;
      // The release's own catalogue and compiler, so the lists compile the way its build did.
      run('git', ['worktree', 'add', '--detach', tree, `refs/tags/${tag}`], root);
      run('npm', ['ci', '--no-audit', '--no-fund'], tree);
      if (existsSync(cache)) cpSync(cache, path.join(tree, '.cache/lists'), { recursive: true, preserveTimestamps: true });
      run('npm', ['run', 'lists'], tree);
      cpSync(path.join(tree, '.cache/lists'), cache, { recursive: true, preserveTimestamps: true });
      const log = run('npx', ['tsx', 'scripts/updates.ts', 'diff', `--baseline=${baseline}`, `--out=${out}`], tree, { VELUM_UPDATE_KEY: signingKey });
      if (!existsSync(path.join(out, `${buildId}.json`))) throw new Error('no update file was written');
      done.push(tag);
      console.log(`${tag}: ${log.trim().split('\n').at(-1)} in ${Math.round((Date.now() - started) / 1000)} s`);
    } catch (err) {
      failed.push(tag);
      console.log(`::error::${tag}: ${(err as Error).message.split('\n')[0]}`);
      console.log((err as Error).message);
      if (buildId && (await keepLive(buildId))) console.log(`${tag}: its live file is published again`);
    } finally {
      if (existsSync(tree)) run('git', ['worktree', 'remove', '--force', tree], root);
    }
  }

  /** The file served now, unchanged: it is signed, so nothing about it needs trusting here. */
  async function keepLive(id: string): Promise<boolean> {
    const base = arg('base-url');
    if (!base) return false;
    try {
      const res = await fetch(new URL(`${id}.json`, base));
      if (!res.ok) return false;
      writeFileSync(path.join(out, `${id}.json`), await res.text());
      return true;
    } catch {
      return false;
    }
  }

  rmSync(work, { recursive: true, force: true });
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `failed=${failed.join(' ')}\nready=${done.length > 0}\n`);
  console.log(`Published for ${done.join(', ') || 'no release'}${failed.length ? `; failed: ${failed.join(', ')}` : ''}`);
  if (!done.length) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) await main();
