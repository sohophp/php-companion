import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { exactTestFilter, findTestProject, matchesTestResult, parseListedTests, parseTestCoverage, parseTestResults, pestTestIdentifier, testDataset } from '../../src/testing/projectTests.js';
import { comparisonKey, parseTestComparisons } from '../../src/testing/comparisonReport.js';

it('discovers both frameworks using their own Composer root and honors an explicit runner', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sophp-project-runners-'));
  try {
    const parent = join(root, 'vendor', 'bin');
    const nested = join(root, 'nested');
    const custom = join(nested, 'tools');
    const missing = join(root, 'missing');
    for (const directory of [parent, custom, missing]) await mkdir(directory, { recursive: true });
    await writeFile(join(root, 'composer.json'), '{}');
    await writeFile(join(nested, 'composer.json'), JSON.stringify({ config: { 'bin-dir': 'tools' } }));
    await writeFile(join(missing, 'composer.json'), '{}');
    const phpunit = join(custom, 'phpunit');
    const pest = join(custom, 'pest');
    const override = join(nested, 'alternate-runner');
    for (const file of [join(parent, 'phpunit'), phpunit, pest, override]) await writeFile(file, '<?php');
    expect(await findTestProject(root, root)).toMatchObject({ root, executable: join(parent, 'phpunit') });
    expect(await findTestProject(nested, root)).toMatchObject({ root: nested, framework: 'pest', executable: pest });
    expect(await findTestProject(nested, root, 'phpunit')).toMatchObject({ root: nested, executable: phpunit });
    expect(await findTestProject(nested, root, undefined, 'alternate-runner')).toMatchObject({ executable: override });
    expect(await findTestProject(missing, root)).toBeUndefined();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('reads PHPUnit discovery reports from the current and legacy schemas', () => {
  const root = resolve('workspace');
  const current = '<testSuite><tests><testClass name="App\\ExampleTest" file="tests/ExampleTest.php"><testMethod name="testOne"/></testClass></tests></testSuite>';
  const legacy = '<tests><testCaseClass name="App\\ExampleTest"><testCaseMethod name="testOne"/></testCaseClass></tests>';
  const expected = { name: 'testOne', className: 'App\\ExampleTest' };
  expect(parseListedTests(current, root)).toEqual([{ ...expected, file: resolve(root, 'tests/ExampleTest.php') }]);
  expect(parseListedTests(legacy, root)).toEqual([expected]);
});

it('preserves test outcomes and normalizes Pest report paths', () => {
  const root = resolve('workspace');
  const report = '<testsuites><testsuite name="Example" file="tests/ExampleTest.php">'
    + '<testcase name="ok" time="0.01"/><testcase name="skip"><skipped/></testcase>'
    + '<testcase name="bad" file="tests/ExampleTest.php::bad"><failure>Expected &lt;a&gt;\nat tests/ExampleTest.php:8</failure></testcase>'
    + '</testsuite></testsuites>';
  expect(parseTestResults(report, root).map(({ outcome, line, file, message }) => ({ outcome, line, file, message }))).toEqual([
    { outcome: 'passed', file: resolve(root, 'tests/ExampleTest.php'), line: undefined, message: undefined },
    { outcome: 'skipped', file: resolve(root, 'tests/ExampleTest.php'), line: undefined, message: undefined },
    { outcome: 'failed', file: resolve(root, 'tests/ExampleTest.php'), line: 8, message: 'Expected <a>\nat tests/ExampleTest.php:8' },
  ]);
  expect(parseTestResults(report, root)[2]?.failureLocation).toEqual({ file: resolve(root, 'tests/ExampleTest.php'), line: 8 });
  expect(() => parseTestResults('<!DOCTYPE testsuites><testsuites/>', root)).toThrow('Invalid test XML report.');
});

it('anchors PHP test filters to their declared name and includes data sets', () => {
  const phpunit = exactTestFilter({ file: 'ExampleTest.php', className: 'App\\ExampleTest', name: 'testOne' });
  const pest = exactTestFilter({ file: 'ExampleTest.php', className: 'P\\Tests\\ExampleTest',
    name: pestTestIdentifier('it handles file names'), pest: true });
  expect(new RegExp(phpunit.slice(1, -1)).test('App\\ExampleTest::testOne with data set #0')).toBe(true);
  expect(new RegExp(phpunit.slice(1, -1)).test('App\\ExampleTest::testOneExtra')).toBe(false);
  expect(new RegExp(pest.slice(1, -1)).test('Tests\\ExampleTest::it handles file names')).toBe(true);
  expect(new RegExp(pest.slice(1, -1)).test('Tests\\ExampleTest::it handles file names extra')).toBe(false);
});

it('reads covered and uncovered Clover statements across nested packages and merges repeated file records', () => {
  const root = resolve('sample');
  const report = `<coverage><project timestamp="1">
    <file name="src/Example.php">
      <line num="2" type="stmt" count="0" /><line num="3" type="method" count="1" />
    </file>
    <package name="Demo"><file name="${resolve(root, 'src/Example.php')}">
      <line num="2" type="stmt" count="1" /><line num="4" type="stmt" count="0" />
    </file></package>
    <file name="../outside.php"><line num="1" type="stmt" count="1" /></file>
  </project></coverage>`;
  expect(parseTestCoverage(report, root)).toEqual([{ file: resolve(root, 'src/Example.php'), lines: new Map([[2, 1], [4, 0]]) }]);
  expect(() => parseTestCoverage('<testsuites/>', root)).toThrow('Invalid Clover coverage report.');
});

it('uses only distinguishable dataset identities, keeping parent-only results and same names in separate projects', () => {
  const file = resolve('workspace', 'tests', 'ExampleTest.php');
  const test = { file, className: 'App\\ExampleTest', name: 'testCompare' };
  const parent = { file, className: test.className, name: test.name, outcome: 'failed' as const };
  expect(matchesTestResult(test, parent)).toBe(true);
  expect(testDataset(test, parent)).toBeUndefined();
  expect(testDataset(test, { ...parent, name: 'testCompare with data set #2' })).toMatchObject({ label: '#2' });
  const named = { ...parent, name: 'testCompare with data set "escaped / .* "' };
  expect(testDataset(test, named)).toMatchObject({ label: 'escaped / .* ', filter: '/\\AApp\\\\ExampleTest::testCompare with data set "escaped \\/ \\.\\* "\\z/' });
  expect(testDataset(test, { ...named, file: resolve('other', 'tests', 'ExampleTest.php') })).toBeUndefined();
  expect(testDataset(test, { ...named, className: 'App\\AnotherTest' })).toBeUndefined();
  expect(testDataset(test, { ...named, file: undefined, className: undefined })).toBeUndefined();
  const pest = { file, className: 'P\\Tests\\ExampleTest', name: pestTestIdentifier('compares :dataset rows'), pest: true };
  expect(testDataset(pest, { file, className: 'Tests\\ExampleTest', outcome: 'failed',
    name: 'compares :dataset rows with data set "dataset "named""' })).toMatchObject({ label: 'named' });
  expect(matchesTestResult(pest, { file, className: 'Tests\\ExampleTest', outcome: 'passed', name: 'compares :dataset rows with prefix' })).toBe(false);
});

it('reads structured comparisons by case and flow and preserves literal output', () => {
  const report = [
    "##teamcity[testStarted name='testCase' locationHint='php_qn:///tests/Example.php::\\Example::testCase' flowId='one']",
    "##teamcity[testStarted name='testCase' locationHint='php_qn:///tests/Other.php::\\Other::testCase' flowId='two']",
    "##teamcity[testFailed name='testCase' message='ordinary exception' flowId='two']",
    "##teamcity[testFailed name='testCase' type='comparisonFailure' expected='One|nTwo|r|n|[x|]||' actual='|'' flowId='one']",
    "##teamcity[testFinished name='testCase' flowId='one']",
    "##teamcity[testFailed name='testCase' type='comparisonFailure' expected='wrong' actual='wrong' flowId='one']",
  ].join('\n');
  expect(parseTestComparisons(report)).toEqual(new Map([
    [comparisonKey('Example', 'testCase'), { expected: 'One\nTwo\r\n[x]|', actual: "'" }],
  ]));
});
