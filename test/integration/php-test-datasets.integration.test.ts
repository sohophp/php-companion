import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { expect, it } from 'vitest';
import { exactTestFilter, listProjectTests, matchesTestResult, runProjectTests, testDataset, type TestFramework } from '../../src/testing/projectTests.js';

const php = process.env.SOPHP_TEST_DATASETS_PHP;
const executable = process.env.SOPHP_TEST_DATASETS_RUNNER;
const framework: TestFramework = process.env.SOPHP_TEST_DATASETS_FRAMEWORK === 'pest' ? 'pest' : 'phpunit';

it.skipIf(!php || !executable)('reports real named and unnamed datasets and reruns exactly one failure', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sophp-dataset-project-'));
  try {
    const directory = join(root, 'tests');
    const file = join(directory, 'ExampleTest.php');
    const config = join(root, 'phpunit.xml');
    await mkdir(directory);
    await writeFile(config, '<phpunit cacheResult="false"><testsuites><testsuite name="Cases"><directory>tests</directory></testsuite></testsuites></phpunit>');
    await writeFile(file, framework === 'pest' ? `<?php
test('compares :dataset rows', function (string $text) { expect($text)->toBe("one\\ntwo\\n"); })
    ->with(['passes' => ["one\\ntwo\\n"], 'quoted " /.* [x]' => ["one\\nwrong\\n"], ["without\\nnewline"]]);
test('ordinary error', function () { throw new RuntimeException('ordinary error'); });
` : `<?php
final class ExampleTest extends PHPUnit\\Framework\\TestCase {
    /** @dataProvider values */
    #[PHPUnit\\Framework\\Attributes\\DataProvider('values')]
    public function testCompare(string $text): void { self::assertSame("one\\ntwo\\n", $text); }
    public static function values(): array {
        return ['passes' => ["one\\ntwo\\n"], 'quoted " /.* [x]' => ["one\\nwrong\\n"], ["without\\nnewline"]];
    }
    public function testError(): void { throw new RuntimeException('ordinary error'); }
}
`);
    let runner = executable!;
    if (framework === 'pest') {
      await cp(dirname(dirname(runner)), join(root, 'vendor'), { recursive: true });
      runner = join(root, 'vendor', 'bin', basename(runner));
    }
    const project = { root, config, executable: runner, framework };
    const declaration = framework === 'pest'
      ? (await listProjectTests(project, php!, {})).find(test => test.name.includes('compares'))
      : { file, className: 'ExampleTest', name: 'testCompare' };
    expect(declaration).toBeDefined();
    const run = (filter?: string): ReturnType<typeof runProjectTests> =>
      runProjectTests(project, php!, { file, filter }, { comparisons: true });
    const report = await run();
    expect(report.report).toBe(true);
    const cases = report.cases.filter(test => matchesTestResult(declaration!, test));
    expect(cases.map(test => test.outcome)).toEqual(['passed', 'failed', 'failed']);
    expect(cases[1]).toMatchObject({ comparison: { expected: "'one\ntwo\n'", actual: "'one\nwrong\n'" },
      failureLocation: { file, line: expect.any(Number) } });
    expect(cases[2]?.comparison?.actual).toBe("'without\nnewline'");
    const error = report.cases.find(test => test.outcome === 'errored');
    expect(error?.message).toContain('ordinary error');
    expect(error?.comparison).toBeUndefined();

    const named = testDataset(declaration!, cases[1]!);
    const unnamed = testDataset(declaration!, cases[2]!);
    expect(named?.label).toBe('quoted " /.* [x]');
    expect(unnamed?.label).toBe(framework === 'pest' ? "('withoutnewline')" : '#0');
    for (const dataset of [named, unnamed]) {
      expect(dataset).toBeDefined();
      expect((await run(dataset!.filter)).cases.map(test => test.name)).toEqual([dataset!.name]);
    }
    expect((await run(exactTestFilter(declaration!))).cases.map(test => test.name)).toEqual(cases.map(test => test.name));
  } finally { await rm(root, { recursive: true, force: true }); }
}, 30_000);
