import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { exactTestFilter, parseListedTests, parseTestResults, pestTestIdentifier } from '../../src/testing/projectTests.js';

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
