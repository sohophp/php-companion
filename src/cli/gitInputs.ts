import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolve } from 'node:path';

const run = promisify(execFile);

export async function gitInputs(root: string, staged: boolean): Promise<Map<string, Buffer | undefined>> {
  const git = async (...args: string[]): Promise<Buffer> => (await run('git', ['-C', root, ...args],
    { encoding: 'buffer', maxBuffer: 32 * 1024 * 1024, windowsHide: true })).stdout;
  const entries = (data: Buffer): string[] => data.toString('utf8').split('\0').filter(Boolean);
  const list = async (...args: string[]): Promise<string[]> => entries(await git(...args, '--', '.'));
  const cached = await list('diff', '--cached', '--name-only', '--relative', '-z', '--diff-filter=ACMRT');
  const files = new Map<string, Buffer | undefined>();
  if (staged) {
    // Resolve blob IDs from the index, including when the worktree file has since been deleted.
    const wanted = new Set(cached);
    for (const item of await list('ls-files', '--stage', '-z')) {
      const tab = item.indexOf('\t');
      const path = item.slice(tab + 1);
      const [mode, oid, stage] = item.slice(0, tab).split(' ');
      if (!/\.php$/i.test(path)) continue;
      if (stage !== '0') throw new Error('Unresolved index conflict: ' + path);
      if (!wanted.has(path) || (mode !== '100644' && mode !== '100755') || !oid) continue;
      files.set(resolve(root, path), await git('cat-file', 'blob', oid));
    }
  } else {
    const deleted = new Set(await list('ls-files', '--deleted', '-z'));
    const paths = [...cached, ...await list('diff', '--name-only', '--relative', '-z', '--diff-filter=ACMRT'),
      ...await list('ls-files', '--others', '--exclude-standard', '-z')];
    for (const path of paths) if (!deleted.has(path) && /\.php$/i.test(path)) files.set(resolve(root, path), undefined);
  }
  return files;
}
