import { readFile, realpath } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { readGit } from './gitInputs.js';
import { object } from './settings.js';

type Scope = 'direct' | 'indirect' | 'unknown';
type Section = 'production' | 'development';
type PlatformValue = string | false;
type PackageChange = 'added' | 'removed' | 'upgraded' | 'downgraded' | 'changed' | 'scope-changed';
interface LockSnapshot {
  packages: Map<string, LockedPackage>;
  requirements: Map<string, { owner: string; name: string; constraint: PlatformValue }>;
}

interface LockedPackage {
  name: string;
  version: string;
  reference?: string;
  section: Section;
  scope: Scope;
}

function platformRequirements(value: unknown): [string, PlatformValue][] {
  if (!object(value)) return [];
  return Object.entries(value).flatMap(([name, constraint]) =>
    /^(?:php(?:-[a-z0-9-]+)?|ext-[a-z0-9_-]+)$/iu.test(name) && (typeof constraint === 'string' || constraint === false)
      ? [[name.toLowerCase(), constraint]] : []);
}

function readObject(bytes: Buffer | undefined, label: string): Record<string, unknown> {
  if (bytes === undefined) return {};
  const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  if (!object(value)) throw new Error(`${label}: expected a JSON object.`);
  return value;
}

function snapshot(lockBytes: Buffer | undefined, manifestBytes: Buffer | undefined, label: string): LockSnapshot {
  const lock = readObject(lockBytes, label);
  const manifest = readObject(manifestBytes, label + ' composer.json');
  const direct = new Set([manifest.require, manifest['require-dev']].flatMap(value => object(value) ? Object.keys(value).map(name => name.toLowerCase()) : []));
  const packages = new Map<string, LockedPackage>();
  const requirements: LockSnapshot['requirements'] = new Map();
  const addRequirements = (owner: string, value: unknown): void => {
    for (const [name, constraint] of platformRequirements(value)) requirements.set(owner + ':' + name, { owner, name, constraint });
  };
  addRequirements('root', lock.platform);
  addRequirements('root-dev', lock['platform-dev']);
  addRequirements('platform-overrides', lock['platform-overrides']);
  for (const [key, section] of [['packages', 'production'], ['packages-dev', 'development']] as const) {
    const entries = lock[key];
    if (entries === undefined) continue;
    if (!Array.isArray(entries)) throw new Error(`${label}: ${key} must be an array.`);
    for (const entry of entries as unknown[]) {
      if (!object(entry) || typeof entry.name !== 'string' || typeof entry.version !== 'string') {
        throw new Error(`${label}: invalid package entry in ${key}.`);
      }
      const name = entry.name.toLowerCase();
      if (packages.has(name)) throw new Error(`${label}: duplicate package ${name}.`);
      const reference = [entry.source, entry.dist].flatMap(value =>
        object(value) && typeof value.reference === 'string' ? [value.reference] : []).join('/') || undefined;
      packages.set(name, { name, version: entry.version, reference, section,
        scope: direct.has(name) ? 'direct' : manifestBytes ? 'indirect' : 'unknown' });
      addRequirements(name, entry.require);
    }
  }
  return { packages, requirements };
}

function numericVersion(version: string): bigint[] | undefined {
  const parts = /^v?(\d+(?:\.\d+){0,3})(?:[.-]?(dev|alpha|beta|rc|stable|patch|pl|a|b|p)(?:[.-]?(\d+))?(-dev)?)?$/iu.exec(version);
  if (!parts) return;
  const stability = { dev: 0n, alpha: 1n, a: 1n, beta: 2n, b: 2n, rc: 3n, stable: 4n, patch: 5n, pl: 5n, p: 5n };
  const tag = (parts[2]?.toLowerCase() ?? 'stable') as keyof typeof stability;
  const numbers = parts[1]!.split('.');
  return [0, 1, 2, 3].map(index => BigInt(numbers[index] ?? '0'))
    .concat(stability[tag], BigInt(parts[3] ?? '0'), parts[4] ? 0n : 1n);
}

function packageChange(before?: LockedPackage, after?: LockedPackage): PackageChange | undefined {
  if (!before) return 'added';
  if (!after) return 'removed';
  const from = numericVersion(before.version), to = numericVersion(after.version);
  if (from && to) {
    const index = to.findIndex((part, index) => part !== from[index]);
    if (index !== -1) return to[index]! > from[index]! ? 'upgraded' : 'downgraded';
  }
  if (before.version !== after.version || before.reference !== after.reference) return 'changed';
  if (before.section !== after.section || before.scope !== after.scope) return 'scope-changed';
  return undefined;
}

async function worktreeFile(path: string): Promise<Buffer | undefined> {
  return readFile(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });
}

async function gitFile(root: string, commit: string | undefined, file: string): Promise<Buffer | undefined> {
  if (!commit) return;
  const spec = commit + ':./' + file;
  const oid = await readGit(root, 'rev-parse', '--verify', '--quiet', spec).catch((error: { code?: number | string }) => {
    if (error.code !== 1) throw error;
    return undefined;
  });
  return oid && readGit(root, 'cat-file', 'blob', oid.toString('ascii').trim());
}

async function stagedComposerFiles(root: string): Promise<(Buffer | undefined)[]> {
  const rows = (await readGit(root, 'ls-files', '--stage', '-z', '--', 'composer.lock', 'composer.json')).toString('utf8').split('\0');
  const ids = new Map<string, string>();
  for (const row of rows.filter(Boolean)) {
    const tab = row.indexOf('\t');
    const [mode, oid, stage] = row.slice(0, tab).split(' ');
    if (stage !== '0') throw new Error('Resolve the Composer file conflicts in the Git index first.');
    if (oid && (mode === '100644' || mode === '100755')) ids.set(row.slice(tab + 1), oid);
  }
  return Promise.all(['composer.lock', 'composer.json'].map(async (file): Promise<Buffer | undefined> => {
    const oid = ids.get(file);
    return oid ? readGit(root, 'cat-file', 'blob', oid) : undefined;
  }));
}

export async function composerChangesCli(args: string[]): Promise<number> {
  const { values } = parseArgs({ args, options: {
    changed: { type: 'boolean' }, staged: { type: 'boolean' }, workspace: { type: 'string' }, json: { type: 'boolean' },
    'old-lock': { type: 'string' }, 'new-lock': { type: 'string' }, help: { type: 'boolean' },
  } });
  if (values.help) {
    console.log('Usage: sophp composer-changes (--changed | --staged | --old-lock FILE --new-lock FILE) [--workspace PROJECT] [--json]');
    return 0;
  }
  const explicit = values['old-lock'] !== undefined && values['new-lock'] !== undefined;
  if (Number(!!values.changed) + Number(!!values.staged) + Number(explicit) !== 1
    || (!explicit && (values['old-lock'] !== undefined || values['new-lock'] !== undefined))) {
    throw new Error('Choose --changed, --staged, or two lock files.');
  }
  const root = await realpath(resolve(values.workspace ?? '.'));
  let before: LockSnapshot;
  let after: LockSnapshot;
  if (explicit) {
    const load = async (file: string): Promise<LockSnapshot> => {
      const path = resolve(file);
      return snapshot(await readFile(path), await worktreeFile(join(dirname(path), 'composer.json')), path);
    };
    [before, after] = await Promise.all([load(values['old-lock']!), load(values['new-lock']!)]);
  } else {
    await readGit(root, 'rev-parse', '--show-toplevel');
    const head = await readGit(root, 'rev-parse', '--verify', '--quiet', 'HEAD').catch((error: { code?: number | string }) => {
      if (error.code !== 1) throw error;
      return undefined;
    });
    const commit = head?.toString('ascii').trim();
    const [[oldLock, oldManifest], [newLock, newManifest]] = await Promise.all([
      Promise.all([gitFile(root, commit, 'composer.lock'), gitFile(root, commit, 'composer.json')]),
      values.staged ? stagedComposerFiles(root) : Promise.all([worktreeFile(join(root, 'composer.lock')), worktreeFile(join(root, 'composer.json'))]),
    ]);
    before = snapshot(oldLock, oldManifest, 'HEAD');
    after = snapshot(newLock, newManifest, values.staged ? 'Git index' : 'Working tree');
  }
  const keys = <T>(one: Map<string, T>, two: Map<string, T>): string[] => [...new Set([...one.keys(), ...two.keys()])].sort();
  const packages = keys(before.packages, after.packages).flatMap(name => {
    const from = before.packages.get(name), to = after.packages.get(name);
    const change = packageChange(from, to);
    return change ? [{ name, change, from, to }] : [];
  });
  const platform = keys(before.requirements, after.requirements).flatMap(key => {
    const from = before.requirements.get(key), to = after.requirements.get(key);
    return from?.constraint === to?.constraint ? [] : [{ owner: (to ?? from)!.owner, name: (to ?? from)!.name,
      from: from?.constraint, to: to?.constraint }];
  });
  if (values.json) console.log(JSON.stringify({ packages, platform }));
  else {
    if (!packages.length && !platform.length) console.log('No Composer dependency or platform changes.');
    for (const entry of packages) {
      const side = (pkg?: LockedPackage): string => pkg ? `${pkg.version} (${pkg.scope}, ${pkg.section}${pkg.reference ? ', ' + pkg.reference : ''})` : '—';
      console.log(`[${entry.change}] ${entry.name} ${side(entry.from)} → ${side(entry.to)}`);
    }
    for (const entry of platform) console.log(`[platform] ${entry.owner} ${entry.name}: ${entry.from ?? '—'} → ${entry.to ?? '—'}`);
  }
  return 0;
}
