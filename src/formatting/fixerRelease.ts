import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

const version = '3.95.22';
const releaseSize = 3_688_728;
const sha256 = 'cd3babeb6080aaae47d5887eafc583b76872d6c5e97db4c3eed961698b490b84';
let installation: Promise<string> | undefined;

export function validFixerRelease(bytes: Buffer): boolean {
  return bytes.length === releaseSize && createHash('sha256').update(bytes).digest('hex') === sha256;
}

async function install(): Promise<string> {
  const base = process.platform === 'win32' ? process.env.LOCALAPPDATA : process.env.XDG_CACHE_HOME;
  const directory = join(base || join(homedir(), '.cache'), 'sophp', 'formatting');
  const file = join(directory, 'php-cs-fixer-' + version + '.phar');
  const existing = await readFile(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });
  if (existing && validFixerRelease(existing)) return file;
  // GitHub redirects release assets to expiring signed URLs. Request a fresh redirect on a cache miss.
  const url = new URL('https://github.com/PHP-CS-Fixer/PHP-CS-Fixer/releases/download/v' + version + '/php-cs-fixer.phar');
  url.searchParams.set('download', randomUUID());
  const response = await fetch(url, {
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok || !response.body) throw new Error('Could not download PHP CS Fixer: HTTP ' + response.status);
  const parts: Uint8Array[] = [];
  let length = 0;
  const reader = response.body.getReader();
  try {
    for (;;) {
      const result = await reader.read();
      if (result.done) break;
      length += result.value.length;
      if (length > releaseSize) throw new Error('PHP CS Fixer release exceeds the published size.');
      parts.push(result.value);
    }
  } finally { await reader.cancel(); }
  const bytes = Buffer.concat(parts, length);
  if (!validFixerRelease(bytes)) throw new Error('PHP CS Fixer checksum does not match the pinned release.');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temp = file + '.' + randomUUID();
  try {
    await writeFile(temp, bytes, { flag: 'wx', mode: 0o600 });
    await rename(temp, file);
  } finally { await rm(temp, { force: true }); }
  return file;
}

export async function verifiedFixerRelease(bundledPath?: string): Promise<string> {
  if (bundledPath) {
    const bundled = await readFile(bundledPath).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return undefined;
    });
    if (bundled) {
      if (!validFixerRelease(bundled)) throw new Error('The bundled PHP CS Fixer checksum does not match the pinned release.');
      return bundledPath;
    }
  }
  return installation ??= install().finally(() => { installation = undefined; });
}
