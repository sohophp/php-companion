import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { verifiedFixerRelease } from '../../src/formatting/fixerRelease.js';

it('rejects a corrupt packaged PHP CS Fixer before downloading or executing it', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sophp-fixer-integrity.'));
  const download = vi.fn();
  vi.stubGlobal('fetch', download);
  try {
    const bundled = join(directory, 'php-cs-fixer.phar');
    await writeFile(bundled, '<?php');
    await expect(verifiedFixerRelease(bundled)).rejects.toThrow(/bundled PHP CS Fixer checksum/u);
    expect(download).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
    await rm(directory, { recursive: true, force: true });
  }
});
