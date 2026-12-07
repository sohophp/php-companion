import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolve } from 'node:path';

const run = promisify(execFile);

export async function readGit(root: string, ...args: string[]): Promise<Buffer> {
  return (await run('git', ['-C', root, ...args],
    { encoding: 'buffer', maxBuffer: 32 * 1024 * 1024, windowsHide: true })).stdout;
}

export async function gitInputs(root: string, staged: boolean): Promise<Map<string, Buffer | undefined>> {
  const git = (...args: string[]): Promise<Buffer> => readGit(root, ...args);
  const entries = (data: Buffer): string[] => data.toString('utf8').split('\0').filter(Boolean);
  const list = async (...args: string[]): Promise<string[]> => entries(await git(...args, '--', '.'));
  const files = new Map<string, Buffer | undefined>();
  if (staged) {
    for (const item of await list('ls-files', '--unmerged', '-z')) {
      const path = item.slice(item.indexOf('\t') + 1);
      if (/\.php$/i.test(path)) throw new Error('Unresolved index conflict: ' + path);
    }
    const changes = await list('diff', '--cached', '--raw', '--no-abbrev', '--no-renames', '--relative', '-z', '--diff-filter=ACMT');
    for (let index = 0; index + 1 < changes.length; index += 2) {
      const path = changes[index + 1]!;
      const [, mode, , oid] = changes[index]!.split(' ');
      if (!/\.php$/i.test(path) || (mode !== '100644' && mode !== '100755') || !oid) continue;
      files.set(resolve(root, path), await git('cat-file', 'blob', oid));
    }
  } else {
    const cached = await list('diff', '--cached', '--name-only', '--relative', '-z', '--diff-filter=ACMRT');
    const deleted = new Set(await list('ls-files', '--deleted', '-z'));
    const paths = [...cached, ...await list('diff', '--name-only', '--relative', '-z', '--diff-filter=ACMRT'),
      ...await list('ls-files', '--others', '--exclude-standard', '-z')];
    for (const path of paths) if (!deleted.has(path) && /\.php$/i.test(path)) files.set(resolve(root, path), undefined);
  }
  return files;
}

export async function trackedPhpInputs(root: string): Promise<Map<string, Buffer | undefined>> {
  const list = async (...args: string[]): Promise<string[]> =>
    (await readGit(root, 'ls-files', ...args, '-z', '--', '.')).toString('utf8').split('\0').filter(Boolean);
  const deleted = new Set(await list('--deleted'));
  const files = new Map<string, Buffer | undefined>();
  for (const entry of await list('--stage')) {
    const split = entry.indexOf('\t');
    const [mode, , stage] = entry.slice(0, split).split(' ');
    const path = entry.slice(split + 1);
    if (!/\.php$/iu.test(path)) continue;
    if (stage !== '0') throw new Error('Unresolved index conflict: ' + path);
    if ((mode === '100644' || mode === '100755') && !deleted.has(path)) files.set(resolve(root, path), undefined);
  }
  return files;
}
