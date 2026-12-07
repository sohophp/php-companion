import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { runProjectTests, type TestFramework } from '../../src/testing/projectTests.js';

const php = process.env.SOPHP_TEST_COVERAGE_PHP;
const executable = process.env.SOPHP_TEST_COVERAGE_RUNNER;
const framework: TestFramework = process.env.SOPHP_TEST_COVERAGE_FRAMEWORK === 'pest' ? 'pest' : 'phpunit';

it.skipIf(!php || !executable)('publishes coverage for selected real tests and isolates simultaneous reports', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sophp-coverage-project-'));
  try {
    await mkdir(join(root, 'src'));
    await mkdir(join(root, 'tests'));
    const file = join(root, 'src', 'Example.php');
    const config = join(root, 'phpunit.xml');
    await writeFile(file, "<?php\nfunction status_message(bool $ok): string {\n    if ($ok) {\n        return 'ready';\n    }\n    return 'waiting';\n}\n");
    await writeFile(config, `<phpunit bootstrap="src/Example.php" cacheResult="false">
      <testsuites><testsuite name="Coverage"><directory>tests</directory></testsuite></testsuites>
      <source><include><directory>src</directory></include></source>
    </phpunit>`);
    const tests = framework === 'pest' ? `<?php
test('ready', function () { expect(status_message(true))->toBe('ready'); });
test('waiting', function () { expect(status_message(false))->toBe('waiting'); });
` : `<?php
final class CoverageTest extends PHPUnit\\Framework\\TestCase {
    public function testReady(): void { self::assertSame('ready', status_message(true)); }
    public function testWaiting(): void { self::assertSame('waiting', status_message(false)); }
}
`;
    await writeFile(join(root, 'tests', 'CoverageTest.php'), tests);
    let runner = executable!;
    if (framework === 'pest') {
      // Pest discovers its tests relative to the Composer installation.
      await cp(dirname(dirname(runner)), join(root, 'vendor'), { recursive: true });
      runner = join(root, 'vendor', 'bin', basename(runner));
    }
    const project = { root, config, executable: runner, framework };
    const readyFilter = framework === 'pest' ? 'ready' : 'testReady';
    const waitingFilter = framework === 'pest' ? 'waiting' : 'testWaiting';
    const run = async (filter: string, coverage: boolean): ReturnType<typeof runProjectTests> => {
      let logs = '';
      const result = await runProjectTests(project, php!, { filter }, { coverage, output: chunk => { logs += chunk; } });
      expect(result.exitCode, logs).toBe(0);
      return result;
    };
    const [ready, waiting, ordinary] = await Promise.all([
      run(readyFilter, true), run(waitingFilter, true), run(readyFilter, false),
    ]);
    expect(ready).toMatchObject({ exitCode: 0, cases: [{ name: expect.stringMatching(/ready/iu), outcome: 'passed' }] });
    expect(waiting).toMatchObject({ exitCode: 0, cases: [{ name: expect.stringMatching(/waiting/iu), outcome: 'passed' }] });
    expect(ordinary).toMatchObject({ exitCode: 0, cases: [{ name: expect.stringMatching(/ready/iu), outcome: 'passed' }] });
    expect(ordinary.coverage).toBeUndefined();
    const readyLines = ready.coverage?.find(entry => entry.file === file)?.lines;
    const waitingLines = waiting.coverage?.find(entry => entry.file === file)?.lines;
    expect(readyLines?.get(4)).toBeGreaterThan(0);
    expect(readyLines?.get(6)).toBe(0);
    expect(waitingLines?.get(4)).toBe(0);
    expect(waitingLines?.get(6)).toBeGreaterThan(0);
    const execute = promisify(execFile);
    let noDriverOutput = '';
    const withoutDriver = await runProjectTests(project, php!, { filter: readyFilter }, {
      coverage: true,
      launch: async (command, args): Promise<number> => {
        try {
          const { stdout, stderr } = await execute(command, ['-d', 'pcov.enabled=0', ...args],
            { cwd: root, env: { ...process.env, XDEBUG_MODE: 'off' } });
          noDriverOutput = stdout + stderr;
          return 0;
        } catch (error) {
          const { code, stdout, stderr } = error as { code?: unknown; stdout?: string; stderr?: string };
          noDriverOutput = (stdout ?? '') + (stderr ?? '');
          if (typeof code === 'number') return code;
          throw error;
        }
      },
    });
    expect(withoutDriver.coverage).toBeUndefined();
    expect(noDriverOutput).toMatch(/coverage/i);
    if (withoutDriver.cases.length) expect(withoutDriver.cases).toEqual([expect.objectContaining({ outcome: 'passed' })]);
    else expect(withoutDriver.exitCode).toBeGreaterThan(0);
  } finally { await rm(root, { recursive: true, force: true }); }
}, 30_000);
