import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { gitInputs } from '../../src/cli/gitInputs.js';

it('reads index blobs independently of the worktree and scopes changed paths to the requested folder', async () => {
  const repo = await mkdtemp(join(tmpdir(), 'sophp-git-inputs-'));
  try {
    const root = join(repo, 'site');
    await mkdir(root);
    const file = join(root, 'My class.php');
    execFileSync('git', ['init', '-q', repo]);
    await writeFile(file, '<?php echo 1;');
    await writeFile(join(repo, 'Outside.php'), '<?php');
    execFileSync('git', ['-C', repo, 'add', '.']);
    await unlink(file);
    const untracked = join(root, 'Other.php');
    await writeFile(untracked, '<?php echo 2;');
    expect([...(await gitInputs(root, true))].map(([path, blob]) => [path, blob?.toString()])).toEqual([[file, '<?php echo 1;']]);
    expect([...(await gitInputs(root, false)).keys()]).toEqual([untracked]);
  } finally { await rm(repo, { recursive: true, force: true }); }
});
