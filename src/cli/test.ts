import { realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { findTestProject, listProjectTests, runProjectTests, testPhpExecutable, type TestFramework } from '../testing/projectTests.js';
import type { PhpVersionSetting } from '../php-version/types.js';
import { readCliSettings } from './settings.js';

const help = `Usage: sophp test [FILE] [--filter PATTERN] [--runner phpunit|pest] [--json]

Run the project's configured test suite, one file, or a matching test.
  --workspace DIR  Workspace boundary (default: current directory).
  --project DIR    Run the suite for a project inside the workspace.
  --settings FILE  Read VS Code user settings before workspace settings.
  --runner NAME    Auto-detect Pest or PHPUnit when omitted.
  --executable PHP_SCRIPT  Override the runner discovered in the project's Composer bin directory.
  --configuration FILE    Override the project's PHPUnit XML configuration.
  --php PATH       Override the PHP runtime.
  --list           List tests instead of running them. Supports --json.
  --json           Write machine-readable results to stdout and runner output to stderr.`;

export async function testCli(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    workspace: { type: 'string' }, project: { type: 'string' }, settings: { type: 'string' }, runner: { type: 'string' },
    executable: { type: 'string' }, configuration: { type: 'string' }, php: { type: 'string' }, filter: { type: 'string' },
    json: { type: 'boolean' }, list: { type: 'boolean' }, help: { type: 'boolean' },
  } });
  if (values.help) { console.log(help); return 0; }
  if (positionals.length > 1 || (values.list && (positionals.length || values.filter))) {
    throw new Error('Pass at most one file. --list discovers the selected project suite.');
  }
  const root = await realpath(resolve(values.workspace ?? '.'));
  const settings = await readCliSettings(root, values.settings);
  const configured = (key: string): string | undefined => {
    const value = settings['phpCompanion.' + key];
    return typeof value === 'string' && value ? value : undefined;
  };
  const runner = values.runner ?? configured('testing.framework') ?? 'auto';
  if (runner !== 'auto' && runner !== 'phpunit' && runner !== 'pest') throw new Error('Choose phpunit, pest, or auto.');
  const file = positionals[0] && resolve(positionals[0]);
  const start = values.project ? resolve(values.project) : file ?? root;
  const project = await findTestProject(start, root, runner === 'auto' ? undefined : runner as TestFramework,
    values.executable ?? configured('testing.executable'), values.configuration ?? configured('testing.configuration'));
  if (!project) throw new Error('No project test runner found. Install the project dependencies or pass --executable.');
  const php = await testPhpExecutable(project, (configured('phpVersion') ?? 'auto') as PhpVersionSetting,
    values.php ?? configured('phpExecutablePath'));
  const controller = new AbortController();
  const cancel = (): void => controller.abort();
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  try {
    const options = {
      signal: controller.signal,
      output: (chunk: string, stream: 'stdout' | 'stderr'): void => {
        (values.json || values.list || stream === 'stderr' ? process.stderr : process.stdout).write(chunk);
      },
    };
    if (values.list) {
      const tests = await listProjectTests(project, php, options);
      if (values.json) console.log(JSON.stringify({ framework: project.framework, root: project.root, tests }));
      else for (const test of tests) console.log(`${test.file}: ${test.className ? test.className + '::' : ''}${test.name}`);
      return controller.signal.aborted ? 130 : 0;
    }
    const result = await runProjectTests(project, php, { file, filter: values.filter }, options);
    if (values.json) console.log(JSON.stringify({ framework: project.framework, root: project.root, ...result }));
    return result.exitCode;
  } finally {
    process.removeListener('SIGINT', cancel);
    process.removeListener('SIGTERM', cancel);
  }
}
