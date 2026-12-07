import * as assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import * as vscode from 'vscode';

const exec = promisify(execFile);

async function eventually(accept: () => boolean | Promise<boolean>, label: string): Promise<void> {
  const deadline = Date.now() + 30_000;
  do {
    if (await accept()) return;
    await delay(100);
  } while (Date.now() < deadline);
  throw new Error('Timed out waiting for ' + label);
}

function project(name: string): vscode.WorkspaceFolder {
  const folder = vscode.workspace.workspaceFolders?.find(item => item.name === name);
  assert.ok(folder, 'Missing test workspace folder ' + name);
  return folder;
}

function file(folder: vscode.WorkspaceFolder, ...parts: string[]): vscode.Uri {
  return vscode.Uri.joinPath(folder.uri, ...parts);
}

async function optionalText(uri: vscode.Uri): Promise<string> {
  return readFile(uri.fsPath, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
}

interface TestResult { framework: string; root: string; cases: { outcome: string }[] }

async function verifyTools(folder: vscode.WorkspaceFolder, expected: string[]): Promise<void> {
  await vscode.commands.executeCommand('phpCompanion.showProjectTools', folder.uri);
  const document = vscode.window.activeTextEditor?.document.getText() ?? '';
  for (const line of expected) assert.ok(document.includes(line), document);
}

async function cli<T>(extensionPath: string, folder: vscode.WorkspaceFolder, args: string[], code: number): Promise<T> {
  const result = await exec(process.execPath, [join(extensionPath, 'dist', 'sophp.js'), ...args, '--json'], {
    cwd: folder.uri.fsPath, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 45_000, windowsHide: true,
  }).then(success => ({ ...success, code: 0 }), (error: { stdout?: string; stderr?: string; code?: number }) => {
    if (typeof error.code !== 'number') throw error;
    return { ...error, code: error.code };
  });
  assert.equal(result.code, code, result.stderr);
  return JSON.parse(result.stdout ?? '') as T;
}

async function verifyTests(phpunit: vscode.WorkspaceFolder, pest: vscode.WorkspaceFolder, missing: vscode.WorkspaceFolder): Promise<void> {
  const first = file(phpunit, 'tests', 'run.log');
  const second = file(pest, 'tests', 'run.log');
  for (const mark of [first, second]) await rm(mark.fsPath, { force: true });
  await vscode.commands.executeCommand('workbench.view.extension.test');
  await vscode.commands.executeCommand('testing.refreshTests');
  await vscode.commands.executeCommand('testing.runAll');
  await eventually(async () => await optionalText(first) === 'pass\nfail\n'
    && await optionalText(second) === 'pest\n', 'initial PHPUnit and Pest runs');
  assert.equal(await optionalText(file(missing, 'tests', 'run.log')), '');
  await vscode.commands.executeCommand('testing.reRunFailTests');
  await eventually(async () => await optionalText(first) === 'pass\nfail\nfail\n', 'native rerun of the failed dataset');
  assert.equal(await optionalText(second), 'pest\n', 'rerun touched the other project');
}

function phpStanIssues(uri: vscode.Uri): vscode.Diagnostic[] {
  return vscode.languages.getDiagnostics(uri).filter(issue => issue.source === 'PHPStan');
}

async function verifyPhpStan(first: vscode.WorkspaceFolder, second: vscode.WorkspaceFolder, missing: vscode.WorkspaceFolder): Promise<void> {
  const firstIssue = file(first, 'src', 'Issue.php');
  const secondIssue = file(second, 'src', 'Issue.php');
  const analyse = (uri: vscode.Uri): Thenable<unknown> => vscode.commands.executeCommand('phpCompanion.runPhpStan', uri);
  await analyse(firstIssue);
  await analyse(secondIssue);
  for (const issue of [firstIssue, secondIssue]) {
    assert.deepEqual(phpStanIssues(issue).map(item => item.code), ['return.type']);
  }
  await analyse(file(missing, 'src', 'Issue.php'));
  assert.equal(phpStanIssues(file(missing, 'src', 'Issue.php')).length, 0);

  const launcher = file(first, 'project-bin', 'phpstan');
  const original = await readFile(launcher.fsPath);
  const started = file(first, 'slow-analysis.pid');
  await writeFile(launcher.fsPath, "<?php\nfile_put_contents('slow-analysis.pid', (string) getmypid());\nsleep(45);\n");
  const slow = analyse(firstIssue);
  try {
    await eventually(async () => /^\d+$/u.test(await optionalText(started)), 'PHPStan cancellation probe');
    assert.equal(phpStanIssues(firstIssue).length, 1, 'running analysis cleared the previous result');
    await writeFile(firstIssue.fsPath, "<?php\nfunction workflowIssue(): string { return 'fixed'; }\n");
  } finally {
    await writeFile(launcher.fsPath, original);
    await Promise.all([slow, analyse(firstIssue)]);
  }
  const pid = Number(await optionalText(started));
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' }, 'the superseded analyser process is still alive');
  assert.equal(phpStanIssues(firstIssue).length, 0, 'stale PHPStan diagnostic after fixing the file');
  assert.equal(phpStanIssues(secondIssue).length, 1, 'the other project lost its diagnostic');
}

async function verifyComposerTask(folder: vscode.WorkspaceFolder, expectedExit: number): Promise<void> {
  const task = (await vscode.tasks.fetchTasks({ type: 'sophp-composer' })).find(item =>
    typeof item.scope === 'object' && item.scope.uri.toString() === folder.uri.toString()
    && item.definition.script === 'workflow-probe' && item.definition.project === '.');
  assert.ok(task, 'Composer task not discovered in ' + folder.name);
  let ended: vscode.TaskProcessEndEvent | undefined;
  let taskEnded = false;
  let execution: vscode.TaskExecution | undefined;
  const observed: string[] = [];
  const belongs = (finished: vscode.Task): boolean => finished.name === task.name && typeof finished.scope === 'object'
    && finished.scope.uri.toString() === folder.uri.toString();
  const observe = (phase: string, task: vscode.Task): void => {
    observed.push(phase + ' ' + task.name + ' ' + (typeof task.scope === 'object' ? task.scope.name : task.scope));
  };
  const listeners = [
    vscode.tasks.onDidStartTaskProcess(event => observe('started process', event.execution.task)),
    vscode.tasks.onDidEndTaskProcess(event => {
      observe('ended process', event.execution.task);
      if (belongs(event.execution.task)) ended = event;
    }),
    vscode.tasks.onDidEndTask(event => {
      observe('ended task', event.execution.task);
      if (belongs(event.execution.task)) taskEnded = true;
    }),
  ];
  try {
    execution = await vscode.tasks.executeTask(task);
    await eventually(() => !!ended && taskEnded, 'Composer task and process exit in ' + folder.name);
    assert.equal(ended?.exitCode, expectedExit);
    assert.equal(vscode.Uri.file(await optionalText(file(folder, 'task.log'))).fsPath, folder.uri.fsPath);
  } catch (error) {
    throw new Error(folder.name + ' Composer task events: ' + observed.join(', '), { cause: error });
  } finally {
    for (const listener of listeners) listener.dispose();
    if (!taskEnded) execution?.terminate();
  }
}

async function verifyCompletion(first: vscode.WorkspaceFolder, second: vscode.WorkspaceFolder): Promise<void> {
  const a = await vscode.workspace.openTextDocument(file(first, 'src', 'Consumer.php'));
  const b = await vscode.workspace.openTextDocument(file(second, 'src', 'Consumer.php'));
  const contains = async (doc: vscode.TextDocument, line: number): Promise<boolean> => {
    const position = new vscode.Position(line, doc.lineAt(line).text.indexOf('->') + 2);
    const result = await vscode.commands.executeCommand<vscode.CompletionList>(
      'vscode.executeCompletionItemProvider', doc.uri, position);
    return result?.items.some(item => (typeof item.label === 'string' ? item.label : item.label.label) === 'workflowResult') ?? false;
  };
  await eventually(async () => await contains(a, 2) && await contains(b, 2), 'ordinary member completion in both roots');
  assert.equal(await contains(a, 1), false);
  assert.equal(await contains(b, 1), false);
  const metadata = file(first, '.phpstorm.meta.php');
  await writeFile(metadata.fsPath, "<?php namespace PHPSTORM_META;\noverride(\\Workflow\\service(), map(['result' => \\Workflow\\Result::class]));\n");
  await eventually(() => contains(a, 1), 'factory completion after adding metadata');
  assert.equal(await contains(b, 1), false, 'metadata leaked into the other project');
  await rm(metadata.fsPath);
  await eventually(async () => !await contains(a, 1), 'factory completion after removing metadata');
  assert.equal(await contains(a, 2), true);
}

async function verifyScratch(): Promise<void> {
  await vscode.commands.executeCommand('phpCompanion.newScratch');
  const editor = vscode.window.activeTextEditor;
  assert.ok(editor);
  const document = editor.document;
  assert.match(document.uri.path, /\/scratch\/scratch-.*\.php$/u);
  assert.equal(vscode.workspace.getWorkspaceFolder(document.uri), undefined);
  const text = "<?php\nreturn 'stored by workspace smoke test';\n";
  assert.ok(await editor.edit(edit => edit.replace(new vscode.Range(0, 0, document.lineCount, 0), text)));
  assert.ok(await document.save());
  await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
  await vscode.commands.executeCommand('phpCompanion.openScratch');
  assert.equal(vscode.window.activeTextEditor?.document.uri.toString(), document.uri.toString());
  assert.equal(vscode.window.activeTextEditor?.document.getText(), text);
}

export async function run(): Promise<void> {
  const extension = vscode.extensions.getExtension('sohophp.php-companion');
  assert.ok(extension);
  await extension.activate();
  const phpunit = project('phpunit');
  const pest = project('pest');
  const missing = project('missing');
  await verifyTools(phpunit, [
    file(phpunit, 'project-bin', 'phpstan').fsPath, file(phpunit, 'project-bin', 'phpunit').fsPath,
  ]);
  await verifyTools(pest, [file(pest, 'vendor', 'bin', 'phpstan').fsPath, file(pest, 'vendor', 'bin', 'pest').fsPath]);
  await verifyTools(missing, ['Test runner · Not found', 'PHPStan · Not found']);
  console.log('[project workflows] tool paths and missing dependencies');

  const reported = await cli<{ files: { diagnostics: { source?: string; code?: string }[] }[] }>(
    extension.extensionPath, phpunit, ['diagnose', '--no-index', '--phpstan', 'src/Issue.php'], 1);
  assert.ok(reported.files[0]?.diagnostics.some(issue => issue.source === 'PHPStan' && issue.code === 'return.type'));
  for (const [folder, code, outcomes] of [[phpunit, 1, ['passed', 'failed']], [pest, 0, ['passed']]] as const) {
    const result: TestResult = await cli<TestResult>(extension.extensionPath, folder, ['test'], code);
    assert.equal(vscode.Uri.file(result.root).fsPath, folder.uri.fsPath);
    assert.equal(result.framework, folder.name);
    assert.deepEqual(result.cases.map(item => item.outcome), outcomes);
  }
  console.log('[project workflows] CLI PHPStan, PHPUnit and Pest');
  await verifyTests(phpunit, pest, missing);
  console.log('[project workflows] native test selection and failed dataset rerun');
  await verifyPhpStan(phpunit, pest, missing);
  console.log('[project workflows] PHPStan cancellation, issue replacement and root isolation');
  await verifyComposerTask(phpunit, 0);
  await verifyComposerTask(pest, 7);
  console.log('[project workflows] Composer task cwd and exit codes');
  await verifyCompletion(phpunit, pest);
  console.log('[project workflows] completion before, during and after metadata');
  await verifyScratch();
  console.log('[project workflows] scratch creation, save and reopen');
}
