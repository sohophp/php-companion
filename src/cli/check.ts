import { realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { findComposerRoot } from '../composer/project.js';
import { createInputFormatter } from '../formatting/formatCli.js';
import { findTestProject, runProjectTests, testPhpExecutable } from '../testing/projectTests.js';
import type { PhpVersionSetting } from '../php-version/types.js';
import { diagnoseInputs } from './diagnose.js';
import { readEditorInput } from './editorInput.js';
import { gitInputs, trackedPhpInputs } from './gitInputs.js';
import { readPhpInputs } from './phpInputs.js';
import { readCliSettings } from './settings.js';
import { baselineKey, readDiagnosticBaseline, syntaxDiagnostic, writeDiagnosticBaseline } from './diagnosticBaseline.js';

interface Step {
  status: 'passed' | 'failed' | 'skipped' | 'error';
  reason?: string;
}

export async function checkCli(args: string[]): Promise<number> {
  const { values } = parseArgs({ args, options: {
    changed: { type: 'boolean' }, staged: { type: 'boolean' }, test: { type: 'boolean' },
    baseline: { type: 'string' }, 'write-baseline': { type: 'string' },
    json: { type: 'boolean' }, workspace: { type: 'string' }, settings: { type: 'string' }, 'editor-input': { type: 'boolean' }, help: { type: 'boolean' },
  } });
  if (values.help) {
    console.log(`Usage: sophp check (--changed | --staged) [--test] [--baseline FILE] [--json] [--workspace DIR] [--settings FILE]
sophp check --write-baseline FILE [--changed | --staged] [--workspace DIR] [--settings FILE]
Check format, syntax and semantics of the selected PHP snapshots. --test runs the affected projects' working-tree suites with --changed.
Write a new baseline for tracked PHP files, or a selected Git snapshot when specified.
Exit codes: 0 checks passed or skipped, 1 findings or test failures, 2 usage or execution error.`);
    return 0;
  }
  const writeBaseline = values['write-baseline'];
  if (writeBaseline === '' || values.baseline === '') throw new Error('Provide a path for the diagnostic baseline.');
  if ((values.changed && values.staged) || (!writeBaseline && !values.changed && !values.staged)) throw new Error('Choose --changed or --staged.');
  if (writeBaseline && (values.baseline || values.test)) throw new Error('Baseline creation cannot load a baseline or run tests.');
  if (values.test && values.staged) throw new Error('Project tests run against the working tree. Use --test with --changed.');
  const root = await realpath(resolve(values.workspace ?? '.'));
  const inputs = values.changed || values.staged ? await gitInputs(root, !!values.staged) : await trackedPhpInputs(root);
  const documents = await readPhpInputs(root, inputs, writeBaseline ? { files: 10_000, bytes: 128 * 1024 * 1024 } : undefined);
  const baseline = values.baseline ? await readDiagnosticBaseline(resolve(root, values.baseline)) : undefined;
  const editor = await readEditorInput(values['editor-input']);
  const settings = editor.settings ?? await readCliSettings(root, values.settings);
  const controller = new AbortController();
  const cancel = (): void => controller.abort();
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  try {
    const { files: reports } = await diagnoseInputs(root, documents, settings, { signal: controller.signal, includeSyntax: true });
    if (writeBaseline) {
      if (!reports.length) throw new Error('No PHP files to baseline.');
      if (reports.some(report => !report.indexComplete || report.diagnostics.some(syntaxDiagnostic)))
        throw new Error('Baseline creation requires complete indexes and PHP files without syntax errors.');
      const entries = new Map<string, number>();
      for (const [index, report] of reports.entries()) {
        const input = documents[index]!;
        const lines = input.text.split(/\r?\n/u);
        for (const item of report.diagnostics) {
          const key = baselineKey(root, report, input, lines, item);
          if (key) entries.set(key, (entries.get(key) ?? 0) + 1);
        }
      }
      const path = resolve(root, writeBaseline);
      controller.signal.throwIfAborted();
      await writeDiagnosticBaseline(path, entries);
      const result = { baseline: path, files: reports.length, diagnostics: [...entries.values()].reduce((sum, count) => sum + count, 0) };
      console.log(values.json ? JSON.stringify(result) : `Recorded ${result.diagnostics} diagnostics from ${result.files} files in ${result.baseline}.`);
      return 0;
    }
    const format = createInputFormatter(root, settings);
    const files = [];
    for (const [index, input] of documents.entries()) {
      const report = reports[index]!;
      const syntaxDiagnostics = report.diagnostics.filter(syntaxDiagnostic);
      const existing = new Set<typeof report.diagnostics[number]>();
      if (baseline && report.indexComplete && !syntaxDiagnostics.length) {
        const lines = input.text.split(/\r?\n/u);
        for (const item of report.diagnostics) {
          const key = baselineKey(root, report, input, lines, item);
          const count = key && baseline.get(key);
          if (!key || !count) continue;
          existing.add(item);
          baseline.set(key, count - 1);
        }
      }
      const semanticDiagnostics = report.diagnostics.filter(item => !syntaxDiagnostic(item) && !existing.has(item));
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
      const diagnostics = baseline ? report.diagnostics.map(item => syntaxDiagnostic(item) ? item
        : { ...item, baseline: existing.has(item) ? 'existing' as const : 'new' as const }) : report.diagnostics;
      files.push({ ...report, diagnostics, formatting, syntax, semantics });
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
        for (const item of file.diagnostics) console.log(`${file.file}:${item.range.start.line + 1}:${item.range.start.character + 1} ${'baseline' in item ? '[' + item.baseline + '] ' : ''}${item.message}`);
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
