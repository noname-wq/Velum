/**
 * Filter updates between releases (see `src/engine/updates-core.ts`).
 *
 *   tsx scripts/updates.ts keygen [--force]
 *       Creates the Ed25519 signing key pair. The private key is written outside
 *       the repository (`~/.config/velum/filter-updates-key.pem`, mode 600, or
 *       `--key=<file>`); the public key goes to `keys/filter-updates.pub`, which
 *       is bundled with the extension. Never commit a private key.
 *
 *   tsx scripts/updates.ts snapshot --out=<file.json.gz>
 *       Snapshot of the lists compiled in `public/` (run `npm run lists` first).
 *       Each release publishes the snapshot of its own build.
 *
 *   tsx scripts/updates.ts diff --baseline=<file.json.gz> --out=<dir> [--key=<pem>]
 *       Diffs the lists compiled in `public/` against a release snapshot and
 *       writes the signed update `<dir>/<buildId>.json`. The private key comes
 *       from `--key` or, in CI, the `VELUM_UPDATE_KEY` environment variable (PEM).
 */
import { createPrivateKey, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { CompiledIndex } from '../src/lists/compiled';
import type { SignedUpdate, UpdatePayload } from '../src/engine/updates-core';
import { diffSnapshots, readSnapshot, SNAPSHOT_FORMAT, type Snapshot } from './lib/update-diff';

const ROOT = path.resolve(import.meta.dirname, '..');
export const PUBLIC_KEY_FILE = path.join(ROOT, 'keys/filter-updates.pub');
const DEFAULT_PRIVATE_KEY = path.join(os.homedir(), '.config/velum/filter-updates-key.pem');

/** Signs a payload with an Ed25519 private key. */
export function signPayload(payload: UpdatePayload, key: KeyObject): SignedUpdate {
  const text = JSON.stringify(payload);
  return { payload: text, signature: sign(null, Buffer.from(text, 'utf8'), key).toString('base64') };
}

/** Raw 32-byte Ed25519 public key, base64 (the form the extension bundles). */
export function rawPublicKey(key: KeyObject): string {
  const jwk = key.export({ format: 'jwk' }) as { x: string };
  return Buffer.from(jwk.x, 'base64url').toString('base64');
}

export async function currentSnapshot(): Promise<Snapshot> {
  const index = JSON.parse(await readFile(path.join(ROOT, 'src/lists/generated/index.json'), 'utf8')) as CompiledIndex;
  return readSnapshot(path.join(ROOT, 'public'), index);
}

export async function loadSnapshot(file: string): Promise<Snapshot> {
  const raw = await readFile(file);
  const snap = JSON.parse((file.endsWith('.gz') ? gunzipSync(raw) : raw).toString('utf8')) as Snapshot;
  if (snap.format !== SNAPSHOT_FORMAT) throw new Error(`Unsupported snapshot format ${String(snap.format)}`);
  return snap;
}

const arg = (args: string[], name: string) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);

async function keygen(args: string[]) {
  const out = arg(args, 'key') ?? DEFAULT_PRIVATE_KEY;
  if (existsSync(out) && !args.includes('--force')) throw new Error(`${out} exists; pass --force to replace it`);
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  await mkdir(path.dirname(out), { recursive: true, mode: 0o700 });
  await writeFile(out, privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600 });
  await chmod(out, 0o600);
  await mkdir(path.dirname(PUBLIC_KEY_FILE), { recursive: true });
  await writeFile(PUBLIC_KEY_FILE, `${rawPublicKey(publicKey)}\n`);
  console.log(`Private key: ${out} (keep it secret; add it to CI as VELUM_UPDATE_KEY)`);
  console.log(`Public key:  ${path.relative(ROOT, PUBLIC_KEY_FILE)} (bundled with the extension)`);
}

async function snapshot(args: string[]) {
  const out = arg(args, 'out');
  if (!out) throw new Error('--out=<file> is required');
  const snap = await currentSnapshot();
  const json = Buffer.from(JSON.stringify(snap));
  await mkdir(path.dirname(path.resolve(out)), { recursive: true });
  await writeFile(out, out.endsWith('.gz') ? gzipSync(json, { level: 9 }) : json);
  console.log(`Snapshot of build ${snap.buildId}: ${out}`);
}

async function privateKey(args: string[]): Promise<KeyObject> {
  const file = arg(args, 'key');
  const pem = file ? await readFile(file, 'utf8') : process.env.VELUM_UPDATE_KEY;
  if (!pem) throw new Error('No signing key: pass --key=<pem> or set VELUM_UPDATE_KEY');
  const key = createPrivateKey(pem);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('The signing key is not an Ed25519 key');
  return key;
}

async function diff(args: string[]) {
  const baseline = arg(args, 'baseline');
  const out = arg(args, 'out');
  if (!baseline || !out) throw new Error('--baseline=<file> and --out=<dir> are required');
  const key = await privateKey(args);
  const [base, cur] = await Promise.all([loadSnapshot(baseline), currentSnapshot()]);
  const { payload, stats } = diffSnapshots(base, cur);
  const signed = signPayload(payload, key);
  await mkdir(out, { recursive: true });
  const file = path.join(out, `${base.buildId}.json`);
  await writeFile(file, JSON.stringify(signed));
  const n = Object.values(payload.lists);
  console.log(
    `Update for build ${base.buildId}: ${n.length} lists changed, ` +
      `${n.reduce((s, l) => s + (l.network?.add.length ?? 0), 0)} rules added, ` +
      `${n.reduce((s, l) => s + (l.network?.disable.length ?? 0), 0)} switched off, ` +
      `${n.reduce((s, l) => s + (l.popups?.add.length ?? 0) + (l.popups?.disable.length ?? 0), 0)} pop-up changes, ` +
      `${stats.deferred} changes wait for the next release → ${path.relative(process.cwd(), file)} ` +
      `(${(Buffer.byteLength(signed.payload) / 1024).toFixed(0)} kB)`,
  );
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename);
if (isMain) {
  const [command, ...args] = process.argv.slice(2);
  const run = { keygen, snapshot, diff }[command as 'keygen'];
  if (!run) {
    console.error('Usage: tsx scripts/updates.ts keygen | snapshot --out=<file> | diff --baseline=<file> --out=<dir> [--key=<pem>]');
    process.exit(2);
  }
  run(args).catch((err: Error) => {
    console.error(err.message);
    process.exit(1);
  });
}
