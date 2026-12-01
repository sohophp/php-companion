#!/usr/bin/env node
/* SoPHP CLI launcher */
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { readFile, readdir, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import semver from 'semver';

const product = 'sohophp.php-companion';
interface InstalledExtension { version: string; entry: string }

async function entryAt(directory: string): Promise<InstalledExtension | undefined> {
  try {
    const metadata = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8')) as {
      name?: string; publisher?: string; version?: string;
    };
    if (`${metadata.publisher}.${metadata.name}` !== product || !metadata.version || !semver.valid(metadata.version)) return;
    const entry = join(directory, 'dist', 'sophp.js');
    if ((await stat(entry)).isFile()) return { version: metadata.version, entry };
  } catch { /* Installations in progress may not yet contain all files. */ }
}

async function findExtension(): Promise<InstalledExtension | undefined> {
  if (process.env.SOPHP_EXTENSION_DIR) return entryAt(resolve(process.env.SOPHP_EXTENSION_DIR));
  const user = homedir();
  const local = [join(user, '.vscode', 'extensions'), join(user, '.vscode-insiders', 'extensions')];
  const remote = [join(user, '.vscode-server', 'extensions'), join(user, '.vscode-server-insiders', 'extensions')];
  const roots = process.env.SOPHP_EXTENSIONS_DIR ? [resolve(process.env.SOPHP_EXTENSIONS_DIR)]
    : process.env.WSL_DISTRO_NAME || process.env.VSCODE_IPC_HOOK_CLI || process.env.SSH_CONNECTION
      ? [...remote, ...local] : [...local, ...remote];
  for (const root of roots) {
    const names = await readdir(root).catch(() => []);
    const obsolete: Record<string, boolean> = await readFile(join(root, '.obsolete'), 'utf8')
      .then(value => JSON.parse(value) as Record<string, boolean>).catch(() => ({}));
    const candidates = await Promise.all(names.filter(name => name.toLowerCase().startsWith(product + '-') && !obsolete?.[name])
      .map(name => entryAt(join(root, name))));
    const latest = candidates.filter((candidate): candidate is InstalledExtension => !!candidate)
      .sort((left, right) => semver.rcompare(left.version, right.version))[0];
    if (latest) return latest;
  }
}

async function main(): Promise<number> {
  const extension = await findExtension();
  if (!extension) throw new Error('SoPHP CLI was not found. Install SoPHP with CLI support or set SOPHP_EXTENSION_DIR.');
  const child = spawn(process.execPath, [extension.entry, ...process.argv.slice(2)], { stdio: 'inherit', windowsHide: true });
  const forward = (signal: NodeJS.Signals): void => { child.kill(signal); };
  const interrupt = (): void => forward('SIGINT');
  const terminate = (): void => forward('SIGTERM');
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', terminate);
  try {
    return await new Promise<number>((done, reject) => {
      child.once('error', reject);
      child.once('close', (code, signal) => done(code ?? (signal === 'SIGINT' ? 130 : signal === 'SIGTERM' ? 143 : 2)));
    });
  } finally {
    process.removeListener('SIGINT', interrupt);
    process.removeListener('SIGTERM', terminate);
  }
}

void main().then(code => { process.exitCode = code; }, (error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
});
