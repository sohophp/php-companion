import { defaultPhpParserPaths } from '@php-companion/parser';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { coreImpact } from '../../packages/language-server/src/coreImpact.js';

it('distinguishes named, positional and unrelated calls across two core versions', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sophp-impact-'));
  try {
    for (const [name, source] of [
      ['old', 'class Api { function legacy(){} function set($lang){} function send($x){} }'],
      ['new', 'class Api { function set($locale){} function send($priority, $x){} }'],
      ['site', 'class Other { function legacy(){} } function run(Api $api, Other $other){\n'
        + '$api->set(lang: 1);\n$api->set(1);\n$api->legacy();\n$api->send(1);\n$other->legacy();}'],
    ] as const) {
      await mkdir(join(root, name));
      await writeFile(join(root, name, 'Sample.php'), '<?php ' + source);
    }
    const report = await coreImpact(join(root, 'old'), join(root, 'new'), join(root, 'site'), defaultPhpParserPaths());
    expect(report.impacts.map(i => [i.kind, i.line])).toEqual([['renamed-parameter', 2], ['removed', 4], ['required-parameter', 5]]);
  } finally { await rm(root, { recursive: true, force: true }); }
});
