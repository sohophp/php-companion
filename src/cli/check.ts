import { realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { findComposerRoot } from '../composer/project.js';
import { createInputFormatter } from '../formatting/formatCli.js';
import { findTestProject, runProjectTests, testPhpExecutable } from '../testing/projectTests.js';
import type { PhpVersionSetting } from '../php-version/types.js';
import { diagnoseInputs } from './diagnose.js';
import { readEditorInput } from './editorInput.js';
import { gitInputs } from './gitInputs.js';
import { readPhpInputs } from './phpInputs.js';
import { readCliSettings } from './settings.js';

interface Step {
  status: 'passed' | 'failed' | 'skipped' | 'error';
  reason?: string;
}

export async function checkCli(args: string[]): Promise<number> {
  const { values } = parseArgs({ args, options: {
    changed: { type: 'boolean' }, staged: { type: 'boolean' }, test: { type: 'boolean' },
    json: { type: 'boolean' }, workspace: { type: 'string' }, settings: { type: 'string' }, 'editor-input': { type: 'boolean' }, help: { type: 'boolean' },
  } });
  if (values.help) {
    console.log(`Usage: sophp check (--changed | --staged) [--test] [--json] [--workspace DIR] [--settings FILE]
Check format, syntax and semantics of the selected PHP snapshots. --test runs the affected projects' working-tree suites with --changed.
Exit codes: 0 checks passed or skipped, 1 findings or test failures, 2 usage or execution error.`);
    return 0;
  }
  if (!!values.changed === !!values.staged) throw new Error('Choose --changed or --staged.');
  if (values.test && values.staged) throw new Error('Project tests run against the working tree. Use --test with --changed.');
  const root = await realpath(resolve(values.workspace ?? '.'));
  const documents = await readPhpInputs(root, await gitInputs(root, !!values.staged));
  const editor = await readEditorInput(values['editor-input']);
  const settings = editor.settings ?? await readCliSettings(root, values.settings);
  const controller = new AbortController();
  const cancel = (): void => controller.abort();
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  try {
    const { files: reports } = await diagnoseInputs(root, documents, settings, { signal: controller.signal, includeSyntax: true });
    const format = createInputFormatter(root, settings);
    const files = [];
    for (const [index, input] of documents.entries()) {
      const report = reports[index]!;
      const syntaxIssue = (item: typeof report.diagnostics[number]): boolean => item.code === 'php.syntax' || item.data?.versionSyntax === true;
      const syntaxDiagnostics = report.diagnostics.filter(syntaxIssue);
      const semanticDiagnostics = report.diagnostics.filter(item => !syntaxIssue(item));
      const syntax: Step = { status: syntaxDiagnostics.length ? 'failed' : 'passed' };
      const semantics: Step = syntaxDiagnostics.length
        ? { status: 'skipped', reason: 'PHP syntax errors prevent semantic validation.' }
        : { status: semanticDiagnostics.some(item => (item.severity ?? 1) <= 2) ? 'failed' : 'passed' };
      let formatting: Step = { status: 'skipped', reason: 'PHP syntax errors prevent formatting.' };
      if (syntax.status === 'passed') {
        try {
          const result = await format(input, true, controller.signal);
          formatting = 'reason' in result ? { status: 'skipped', reason: result.reason }
            : { status: result.before === result.after ? 'passed' : 'failed' };
        } catch (error) {
          controller.signal.throwIfAborted();
          formatting = { status: 'error', reason: error instanceof Error ? error.message : String(error) };
        }
      }
      files.push({ ...report, formatting, syntax, semantics });
    }
    const tests = values.test && documents.length
      ? await checkTests(root, documents.map(item => item.file), settings, controller.signal, !!values.json)
      : [{ status: 'skipped', reason: values.test ? 'No changed PHP files.' : 'Tests were not requested.' } satisfies Step];
    const report = { mode: values.staged ? 'staged' : 'changed', files, tests };
    if (values.json) console.log(JSON.stringify(report));
    else {
      if (!files.length) console.log('No PHP files to check.');
      for (const file of files) {
        for (const [stage, result] of Object.entries({ format: file.formatting, syntax: file.syntax, semantic: file.semantics })) {
          console.log(`${file.file} [${stage}] ${result.status}${result.reason ? ' — ' + result.reason : ''}`);
        }
        for (const item of file.diagnostics) console.log(`${file.file}:${item.range.start.line + 1}:${item.range.start.character + 1} ${item.message}`);
        if (!file.indexComplete && file.semantics.status !== 'skipped') console.log(`${file.file} [semantic] Project index incomplete.`);
      }
      for (const test of tests) console.log(`[test] ${'project' in test ? test.project + ' ' : ''}${test.status}${test.reason ? ' — ' + test.reason : ''}`);
    }
    const steps = [...files.flatMap(file => [file.formatting, file.syntax, file.semantics]), ...tests];
    return steps.some(step => step.status === 'error') ? 2 : steps.some(step => step.status === 'failed') ? 1 : 0;
  } finally {
    process.removeListener('SIGINT', cancel);
    process.removeListener('SIGTERM', cancel);
  }
}

async function checkTests(root: string, files: string[], settings: Record<string, unknown>,
  signal: AbortSignal, json: boolean): Promise<(Step & { project: string })[]> {
  const configured = (key: string): string | undefined => {
    const value = settings['phpCompanion.' + key];
    return typeof value === 'string' && value ? value : undefined;
  };
  const framework = configured('testing.framework');
  const seen = new Set<string>();
  const results: (Step & { project: string })[] = [];
  for (const file of files) {
    signal.throwIfAborted();
    let project = root;
    try {
      project = await findComposerRoot(file, root) ?? root;
      const runner = await findTestProject(file, root, framework === 'phpunit' || framework === 'pest' ? framework : undefined,
        configured('testing.executable'), configured('testing.configuration'));
      project = runner?.root ?? project;
      if (seen.has(project)) continue;
      seen.add(project);
      if (!runner) {
        results.push({ project, status: 'skipped', reason: 'No installed PHPUnit or Pest runner.' });
        continue;
      }
      const php = await testPhpExecutable(runner, (configured('phpVersion') ?? 'auto') as PhpVersionSetting, configured('phpExecutablePath'));
      const result = await runProjectTests(runner, php, {}, {
        signal, output: (chunk, stream) => (json || stream === 'stderr' ? process.stderr : process.stdout).write(chunk),
      });
      signal.throwIfAborted();
      results.push({ project, status: result.exitCode ? 'failed' : 'passed', reason: `Exit code ${result.exitCode}` });
    } catch (error) {
      signal.throwIfAborted();
      if (!results.some(result => result.project === project && result.status === 'error')) {
        results.push({ project, status: 'error', reason: error instanceof Error ? error.message : String(error) });
      }
    }
  }
  return results;
}
