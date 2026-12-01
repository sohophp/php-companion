import { lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

export async function installLauncherCli(args: string[]): Promise<number> {
  const { values } = parseArgs({ args, options: { 'bin-dir': { type: 'string' }, help: { type: 'boolean' } } });
  if (values.help) {
    console.log('Usage: sophp install-launcher [--bin-dir DIR]\nInstall a version-independent launcher into DIR (default: ~/.local/bin).');
    return 0;
  }
  const directory = resolve(values['bin-dir'] ?? join(homedir(), '.local', 'bin'));
  const launcher = await readFile(join(__dirname, 'sophp-launcher.js'), 'utf8');
  const script = launcher.replace(/^(#![^\n]*\n)/u, '$1/* SoPHP CLI launcher */\n');
  const files = [{ path: join(directory, 'sophp'), value: script }];
  if (process.platform === 'win32') {
    files.push({ path: join(directory, 'sophp.cmd'), value: '@echo off\r\nrem SoPHP CLI launcher\r\nnode "%~dp0sophp" %*\r\n' });
  }
  await mkdir(directory, { recursive: true });
  const pending: (typeof files[number] & { replace: boolean })[] = [];
  for (const file of files) {
    const info = await lstat(file.path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return undefined;
    });
    const existing = info?.isFile() ? await readFile(file.path, 'utf8') : undefined;
    if (info && (existing === undefined || !existing.split(/\r?\n/u, 3)[1]?.includes('SoPHP CLI launcher'))) {
      throw new Error(`Refusing to replace an existing command: ${file.path}`);
    }
    if (existing !== file.value) pending.push({ ...file, replace: info !== undefined });
  }
  if (pending.length) {
    const staging = await mkdtemp(join(directory, '.sophp-'));
    try {
      for (const file of pending) {
        const destination = file.replace ? join(staging, basename(file.path)) : file.path;
        await writeFile(destination, file.value, { mode: 0o755, flag: 'wx' });
        if (file.replace) await rename(destination, file.path);
      }
    } finally { await rm(staging, { recursive: true, force: true }); }
  }
  console.log(`Installed sophp in ${directory}. Include this directory in PATH.`);
  return 0;
}
