import { open, readFile, stat } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { resolveExecutable } from '../php-version/executables.js';

export async function composerScriptNames(root: string): Promise<string[]> {
  const path = join(root, 'composer.json');
  try {
    const file = await stat(path);
    if (!file.isFile() || file.size > 1024 * 1024) return [];
    const manifest = JSON.parse(await readFile(path, 'utf8')) as { scripts?: unknown } | null;
    const scripts = manifest?.scripts;
    if (!scripts || typeof scripts !== 'object' || Array.isArray(scripts)) return [];
    return Object.keys(scripts).filter(name => !!name.trim() && ![...name].some(character => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    }));
  } catch { return []; }
}

async function phpEntry(path: string): Promise<boolean> {
  if (!(await stat(path).catch(() => undefined))?.isFile()) return false;
  const file = await open(path, 'r').catch(() => undefined);
  if (!file) return false;
  try {
    const header = Buffer.alloc(512);
    const { bytesRead } = await file.read(header, 0, header.length, 0);
    return /^(?:\uFEFF)?(?:#![^\r\n]*\r?\n)?<\?php\b/u.test(header.toString('utf8', 0, bytesRead));
  } catch { return false; }
  finally { await file.close(); }
}

export async function resolveComposerScript(root: string, configured?: string): Promise<string | undefined> {
  const pathLike = configured && (isAbsolute(configured) || configured.includes('/') || configured.includes('\\') || configured.endsWith('.phar'));
  if (!configured || pathLike) {
    const path = configured ? resolve(root, configured) : join(root, 'composer.phar');
    if (await phpEntry(path)) return path;
    if (configured) return undefined;
  }
  const resolved = await resolveExecutable(configured || 'composer');
  if (!resolved) return undefined;
  const path = resolve(resolved);
  if (await phpEntry(path)) return path;
  if (/\.(?:bat|cmd)$/iu.test(path)) {
    const phar = path.replace(/\.(?:bat|cmd)$/iu, '.phar');
    if (await phpEntry(phar)) return phar;
  }
  return undefined;
}
