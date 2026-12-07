import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';

const exec = promisify(execFile);
const cli = resolve('dist', 'sophp.js');

async function git(cwd: string, ...args: string[]): Promise<void> {
  await exec('git', args, { cwd });
}

async function run(cwd: string, ...args: string[]): Promise<{ code: number; report: unknown }> {
  try {
    const result = await exec(process.execPath, [cli, ...args, '--json'], { cwd, timeout: 30_000 });
    return { code: 0, report: JSON.parse(result.stdout) };
  } catch (error) {
    const failure = error as { code?: number; stdout?: string };
    if (failure.code !== 1 || !failure.stdout) throw error;
    return { code: failure.code, report: JSON.parse(failure.stdout) };
  }
}

it('checks format, syntax and semantics from the same staged snapshot and skips tests by default', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sophp-check-'));
  try {
    await git(root, 'init', '-q');
    await mkdir(join(root, '.vscode'));
    await writeFile(join(root, '.vscode', 'settings.json'), JSON.stringify({ 'phpCompanion.phpVersion': '8.5' }));
    const file = join(root, 'Source.php');
    await writeFile(file, "<?php\ndeclare(strict_types=1);\nfunction accept(array $input): void {}\naccept('wrong');\n");
    await git(root, 'add', 'Source.php');
    const badWorktree = '<?php\nclass Unclosed {\n';
    await writeFile(file, badWorktree);
    const staged = await run(root, 'check', '--staged');
    expect(staged).toMatchObject({ code: 1, report: { mode: 'staged', files: [{
      formatting: { status: 'failed' }, syntax: { status: 'passed' }, semantics: { status: 'failed' },
      diagnostics: expect.arrayContaining([expect.objectContaining({ code: 'php.argument.type-mismatch' })]),
    }], tests: [{ status: 'skipped' }] } });
    const changed = await run(root, 'check', '--changed');
    expect(changed).toMatchObject({ code: 1, report: { mode: 'changed', files: [{
      formatting: { status: 'skipped' }, syntax: { status: 'failed' }, semantics: { status: 'skipped' },
    }] } });
    expect(await readFile(file, 'utf8')).toBe(badWorktree);
    await unlink(file);
    expect(await run(root, 'check', '--staged')).toEqual(staged);
  } finally { await rm(root, { force: true, recursive: true }); }
}, 45_000);

it('compares newly incompatible syntax, resolved built-ins and parameter signatures across explicit PHP versions', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sophp-compatibility-'));
  try {
    const file = join(root, 'Compare.php');
    await writeFile(file, "<?php\ndeclare(strict_types=1);\nini_set('test', 42);\narray_is_list([]);\nenum Flag { case A; }\n");
    const comparison = await run(root, 'compatibility', '--from', '8.1', '--to', '8.0', file);
    expect(comparison).toMatchObject({ code: 1, report: { from: '8.1', to: '8.0', files: [{
      findings: expect.arrayContaining([
        expect.objectContaining({ category: 'builtin-function', diagnostic: expect.objectContaining({ message: expect.stringContaining('array_is_list()') }) }),
        expect.objectContaining({ category: 'syntax', diagnostic: expect.objectContaining({ code: 'php.version.unsupported' }) }),
        expect.objectContaining({ category: 'parameter-signature', diagnostic: expect.objectContaining({ code: 'php.argument.type-mismatch' }) }),
      ]),
    }] } });
    expect(await run(root, 'compatibility', '--from', '8.0', '--to', '8.1', file)).toMatchObject({
      code: 0, report: { files: [{ findings: [] }] },
    });
  } finally { await rm(root, { force: true, recursive: true }); }
}, 45_000);

it('compares matching Composer lock and manifest snapshots in a nested Git project', async () => {
  const repo = await mkdtemp(join(tmpdir(), 'sophp-composer-changes-'));
  const root = join(repo, 'nested site');
  try {
    await git(repo, 'init', '-q');
    await mkdir(root);
    const lock = join(root, 'composer.lock'), manifest = join(root, 'composer.json');
    await writeFile(manifest, JSON.stringify({ require: { 'app/library': '^1' } }));
    await writeFile(lock, JSON.stringify({ packages: [{ name: 'app/library', version: 'v1.2.0.1', require: { php: '^7.2', 'ext-json': '*' } }],
      'packages-dev': [{ name: 'dev/tool', version: '2.0.0-RC2' }], platform: { php: '^7.2' } }));
    await git(root, 'add', '.');
    await git(root, '-c', 'user.name=SoPHP', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'baseline');
    await writeFile(manifest, JSON.stringify({ require: { 'dev/tool': '^2' } }));
    await writeFile(lock, JSON.stringify({ packages: [{ name: 'app/library', version: 'v1.2.0.2', require: { php: '^8.0' } },
      { name: 'dev/tool', version: '2.0.0-beta2' }], platform: { php: '^8.0' }, 'platform-overrides': { 'ext-redis': false } }));
    await git(root, 'add', '.');
    await writeFile(lock, JSON.stringify({ packages: [] }));
    await writeFile(manifest, '{}');
    const { report } = await run(root, 'composer-changes', '--staged');
    expect(report).toMatchObject({
      packages: [
        { name: 'app/library', change: 'upgraded', from: { scope: 'direct' }, to: { scope: 'indirect' } },
        { name: 'dev/tool', change: 'downgraded', from: { scope: 'indirect', section: 'development' }, to: { scope: 'direct', section: 'production' } },
      ],
      platform: expect.arrayContaining([
        { owner: 'app/library', name: 'ext-json', from: '*' },
        { owner: 'root', name: 'php', from: '^7.2', to: '^8.0' },
        { owner: 'platform-overrides', name: 'ext-redis', to: false },
      ]),
    });
    expect(await run(root, 'composer-changes', '--changed')).toMatchObject({ report: {
      packages: [{ change: 'removed' }, { change: 'removed' }],
    } });
  } finally { await rm(repo, { force: true, recursive: true }); }
});

it('records and applies a diagnostic baseline to staged bytes, retaining new occurrences and syntax failures', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sophp-check-baseline-'));
  try {
    await git(root, 'init', '-q');
    const file = join(root, 'Source.php');
    const source = "<?php\ndeclare(strict_types=1);\nfunction accept(array $input): void {}\naccept('wrong');\n";
    await writeFile(file, source);
    await git(root, 'add', 'Source.php');
    expect(await run(root, 'check', '--write-baseline', 'baseline.json')).toMatchObject({
      code: 0, report: { files: 1, diagnostics: 1 },
    });
    const baseline = await readFile(join(root, 'baseline.json'), 'utf8');
    await expect(exec(process.execPath, [cli, 'check', '--write-baseline', 'baseline.json'], { cwd: root })).rejects.toMatchObject({ code: 2 });
    expect(await readFile(join(root, 'baseline.json'), 'utf8')).toBe(baseline);

    const moved = source.replace('accept(\'wrong\');', "\n\naccept('wrong');");
    await writeFile(file, moved);
    await git(root, 'add', 'Source.php');
    await writeFile(file, moved + "accept('wrong');\n");
    expect(await run(root, 'check', '--staged', '--baseline', 'baseline.json')).toMatchObject({ report: { files: [{
      semantics: { status: 'passed' },
      diagnostics: [expect.objectContaining({ baseline: 'existing' })],
    }] } });
    expect(await run(root, 'check', '--changed', '--baseline', 'baseline.json')).toMatchObject({ code: 1, report: { files: [{
      semantics: { status: 'failed' },
      diagnostics: [expect.objectContaining({ baseline: 'existing' }), expect.objectContaining({ baseline: 'new' })],
    }] } });

    const settings = join(root, 'off.json');
    await writeFile(settings, JSON.stringify({ 'phpCompanion.indexing.mode': 'off' }));
    await writeFile(file, moved);
    expect(await run(root, 'check', '--changed', '--baseline', 'baseline.json', '--settings', settings))
      .toMatchObject({ code: 1, report: { files: [{
        indexComplete: false, semantics: { status: 'failed' },
        diagnostics: [expect.objectContaining({ baseline: 'new' })],
      }] } });

    await writeFile(file, '<?php\nclass Unclosed {\n');
    expect(await run(root, 'check', '--changed', '--baseline', 'baseline.json')).toMatchObject({ code: 1, report: { files: [{
      syntax: { status: 'failed' }, semantics: { status: 'skipped' },
      diagnostics: expect.arrayContaining([expect.objectContaining({ code: 'php.syntax' })]),
    }] } });
  } finally { await rm(root, { force: true, recursive: true }); }
}, 45_000);
