import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { expect, it } from 'vitest';
import { composerScriptNames, resolveComposerScript } from '../../src/composer/scriptTasks.js';
import { analysePhpStan, parsePhpStanReport } from '../../src/editor/phpStanCore.js';

it('reads local Composer scripts and only returns PHP entry points', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sophp-composer-script-test-'));
  try {
    await writeFile(join(root, 'composer.json'), JSON.stringify({ scripts: { 'lint:php': ['@php example.php'], 'post-install-cmd': '@lint:php', '': 'invalid' } }));
    expect(await composerScriptNames(root)).toEqual(['lint:php', 'post-install-cmd']);
    await writeFile(join(root, 'composer.phar'), '#!/usr/bin/env php\n<?php\n// Composer entry point\n');
    expect(await resolveComposerScript(root)).toBe(join(root, 'composer.phar'));
    expect(await resolveComposerScript(root, 'composer.phar')).toBe(join(root, 'composer.phar'));
    await writeFile(join(root, 'wrapper.sh'), '#!/bin/sh\nexec php composer.phar\n');
    expect(await resolveComposerScript(root, './wrapper.sh')).toBeUndefined();
    await writeFile(join(root, 'composer.json'), '{"scripts":');
    expect(await composerScriptNames(root)).toEqual([]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('preserves PHPStan file positions, identifiers and non-file errors', () => {
  const root = resolve('project-tools-sample');
  const parsed = parsePhpStanReport(JSON.stringify({
    files: { 'src/Example.php': { messages: [{ message: 'Invalid return', line: 4, identifier: 'return.type' }] } },
    errors: ['Configuration issue'],
  }), root);
  expect(parsed.files.get(join(root, 'src', 'Example.php'))).toEqual([{ message: 'Invalid return', line: 3, identifier: 'return.type' }]);
  expect(parsed.errors).toEqual(['Configuration issue']);
  expect(parsePhpStanReport('{"files":[],"errors":[]}', root).files.size).toBe(0);
  expect(() => parsePhpStanReport('{"files":{"src/Example.php":{}},"errors":[]}', root)).toThrow('Invalid PHPStan file report.');
});

it('cancels an analyser that is already running and leaves no successful report', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sophp-phpstan-cancel-'));
  const abort = new AbortController();
  try {
    const entry = join(root, 'stand-in.cjs');
    const started = join(root, 'started');
    await writeFile(entry, `require('node:fs').writeFileSync('started', String(process.pid));
      setTimeout(() => console.log('{"files":[],"errors":[]}'), 60_000);`);
    const run = analysePhpStan(root, process.execPath, entry, [], abort.signal);
    const cancelled = expect(run).rejects.toMatchObject({ name: 'AbortError' });
    let pid: number | undefined;
    for (let retry = 0; retry < 80 && !pid; retry += 1) {
      pid = Number(await readFile(started, 'utf8').catch(() => ''));
      if (!pid) await setTimeout(25);
    }
    expect(pid).toBeGreaterThan(0);
    abort.abort();
    await cancelled;
    expect(() => process.kill(pid!, 0)).toThrow();
  } finally { abort.abort(); await rm(root, { recursive: true, force: true }); }
});
