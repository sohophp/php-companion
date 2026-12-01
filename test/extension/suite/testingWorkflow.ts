import * as assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import * as vscode from 'vscode';

const execute = promisify(execFile);

async function waitFor(check: () => Promise<boolean> | boolean, description: string): Promise<void> {
  const until = Date.now() + 20_000;
  while (Date.now() < until) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('Timed out: ' + description);
}

interface CommandResult { stdout: string; stderr: string; code: number }
async function command(script: string, cwd: string, args: string[], extra: NodeJS.ProcessEnv = {}): Promise<CommandResult> {
  const options = { cwd, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', ...extra }, timeout: 60_000, windowsHide: true };
  try { return { ...await execute(process.execPath, [script, ...args], options), code: 0 }; }
  catch (error) {
    const failure = error as { stdout?: string; stderr?: string; code?: unknown };
    if (typeof failure.code !== 'number') throw error;
    return { stdout: failure.stdout ?? '', stderr: failure.stderr ?? '', code: failure.code };
  }
}

export async function verifyTestingWorkflow(folder: vscode.WorkspaceFolder, php: string, phpunit: string): Promise<void> {
  const extension = vscode.extensions.getExtension('sohophp.php-companion')!;
  const cli = join(extension.extensionPath, 'dist', 'sophp.js');
  const root = join(folder.uri.fsPath, 'sophp-cli-parity');
  const modern = join(root, 'modern');
  const legacy = join(root, 'legacy');
  const tests = join(modern, 'specimens');
  const settings = vscode.workspace.getConfiguration('phpCompanion', folder.uri);
  const extra = {
    'testing.executable': phpunit, phpExecutablePath: php, 'formatting.engine': 'native',
    'formatting.fixerPhpExecutable': php, 'formatting.fixerConfig': '', 'formatting.fixerExecutable': '',
  };
  const previous = new Map<string, unknown>();
  try {
    for (const [key, value] of Object.entries(extra)) {
      previous.set(key, settings.inspect(key)?.workspaceValue);
      await settings.update(key, value, vscode.ConfigurationTarget.Workspace);
    }
    await mkdir(tests, { recursive: true });
    await mkdir(legacy, { recursive: true });
    await mkdir(join(root, '.vscode'), { recursive: true });
    await writeFile(join(root, '.vscode', 'settings.json'), JSON.stringify({
      'phpCompanion.testing.executable': phpunit, 'phpCompanion.phpExecutablePath': php, 'editor.tabSize': 3,
      'phpCompanion.formatting.engine': 'native', 'phpCompanion.formatting.fixerPhpExecutable': php,
    }));
    await writeFile(join(root, '.editorconfig'), 'root = true\n[*.php]\nindent_style = space\nindent_size = 3\n');
    for (const [dir, target] of [[modern, '8.5.0'], [legacy, '7.4.0']] as const) {
      await writeFile(join(dir, 'composer.json'), JSON.stringify({ config: { platform: { php: target } } }));
    }
    await writeFile(join(modern, 'phpunit.xml'), '<phpunit><testsuites><testsuite name="CLI"><directory suffix=".php">specimens</directory></testsuite></testsuites></phpunit>');
    const testFile = join(tests, 'CliParityTest.php');
    const source = `<?php
final class CliParityTest extends \\PHPUnit\\Framework\\TestCase {
    public function testAlpha(): void {
        file_put_contents(__DIR__ . '/alpha.txt', 'a', FILE_APPEND);
        self::assertTrue(true);
    }
    public function testBeta(): void {
        file_put_contents(__DIR__ . '/beta.txt', 'b', FILE_APPEND);
        self::assertTrue(true);
    }
}
`;
    await writeFile(testFile, source);
    const legacyTests = join(legacy, 'tests');
    await mkdir(legacyTests);
    await writeFile(join(legacyTests, 'LegacyWorkflowTest.php'), source.replace('CliParityTest', 'LegacyWorkflowTest'));
    await writeFile(join(legacy, 'phpunit.xml.dist'),
      '<phpunit bootstrap="bootstrap.php"><testsuites><testsuite name="Legacy"><directory>tests</directory></testsuite></testsuites></phpunit>');
    const legacyDiscovery = join(legacy, 'discovery.txt');
    await writeFile(join(legacy, 'bootstrap.php'), "<?php file_put_contents(__DIR__ . '/discovery.txt', 'x', FILE_APPEND);");
    const run = async (...args: string[]): Promise<CommandResult> => command(cli, root, args);
    for (const [args, count] of [
      [['test', '--project', 'modern', '--json'], 2],
      [['test', 'modern/specimens/CliParityTest.php', '--json'], 2],
      [['test', 'modern/specimens/CliParityTest.php', '--filter', 'testAlpha', '--json'], 1],
    ] as const) {
      const result = await run(...args);
      assert.equal(result.code, 0, result.stderr);
      const data = JSON.parse(result.stdout) as { cases: { name: string; outcome: string }[] };
      assert.equal(data.cases.length, count);
      assert.ok(data.cases.every(test => test.outcome === 'passed'));
      if (count === 1) assert.equal(data.cases[0]?.name, 'testAlpha');
    }

    const formattingSettings = join(root, '.vscode', 'settings.json');
    const cliSettings = JSON.parse(await readFile(formattingSettings, 'utf8')) as Record<string, unknown>;
    for (const engine of ['native', 'fixer'] as const) {
      await settings.update('formatting.engine', engine, vscode.ConfigurationTarget.Workspace);
      await writeFile(formattingSettings, JSON.stringify({ ...cliSettings, 'phpCompanion.formatting.engine': engine }));
      const formatted = join(modern, engine + 'Format.php');
      const raw = '<?php\nclass Format{function add($x){return $x+1;}}\n';
      await writeFile(formatted, raw);
      const checked = await run('format', '--check', '--diff', formatted);
      assert.equal(checked.code, 1, checked.stderr);
      assert.match(checked.stdout, /\+.*class Format/u);
      assert.equal(await readFile(formatted, 'utf8'), raw);
      const document = await vscode.workspace.openTextDocument(vscode.Uri.file(formatted));
      const editor = await vscode.window.showTextDocument(document);
      const edits = await vscode.commands.executeCommand<vscode.TextEdit[]>('vscode.executeFormatDocumentProvider',
        document.uri, { tabSize: 3, insertSpaces: true });
      assert.ok(edits?.length, engine + ' formatter produced edits');
      await editor.edit(builder => { for (const edit of edits) builder.replace(edit.range, edit.newText); });
      const expected = document.getText();
      const written = await run('format', '--write', formatted);
      assert.equal(written.code, 0, written.stderr);
      assert.equal(await readFile(formatted, 'utf8'), expected, engine + ' CLI and editor output match');
      assert.equal((await run('format', '--check', formatted)).code, 0);
      await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
    }

    const old = join(legacy, 'Version.php');
    const recent = join(modern, 'Version.php');
    await writeFile(old, '<?php readonly class Legacy {}\n');
    await writeFile(recent, '<?php readonly class Modern {}\n');
    const diagnostics = await run('diagnose', '--json', '--no-index', old, recent);
    assert.equal(diagnostics.code, 1, diagnostics.stderr);
    const { files } = JSON.parse(diagnostics.stdout) as { files: { phpVersion: string; diagnostics: { code: string }[] }[] };
    assert.deepEqual(files.map(file => file.phpVersion), ['7.4', '8.5']);
    assert.ok(files[0]?.diagnostics.some(item => item.code === 'php.version.unsupported'));
    assert.ok(!files[1]?.diagnostics.some(item => item.code === 'php.version.unsupported'));
    const clean = await run('diagnose', '--json', '--no-index', recent);
    assert.equal(clean.code, 0, clean.stderr);
    assert.equal((await run('diagnose', '--json', '--no-index', join(modern, 'Missing.php'))).code, 2);

    const bin = join(root, 'bin');
    assert.equal((await run('install-launcher', '--bin-dir', bin)).code, 0);
    const stable = await command(join(bin, 'sophp'), root, ['--version'], { SOPHP_EXTENSION_DIR: extension.extensionPath });
    assert.equal(stable.code, 0, stable.stderr);
    assert.equal(stable.stdout.trim(), extension.packageJSON.version);
    const launcherEnv = { ...process.env, SOPHP_EXTENSION_DIR: extension.extensionPath };
    const direct = process.platform === 'win32'
      ? await execute(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', '""' + join(bin, 'sophp.cmd') + '" --version"'],
        { env: launcherEnv, windowsVerbatimArguments: true, windowsHide: true })
      : await execute(join(bin, 'sophp'), ['--version'], { env: launcherEnv });
    assert.equal(direct.stdout.trim(), extension.packageJSON.version);

    const installed = join(root, 'extensions with spaces');
    const versions = ['0.6.0-dev.1', '0.6.0-dev.2', '0.6.0'];
    for (const version of versions) {
      const candidate = join(installed, 'sohophp.php-companion-' + version);
      await mkdir(join(candidate, 'dist'), { recursive: true });
      await writeFile(join(candidate, 'package.json'), JSON.stringify({ publisher: 'sohophp', name: 'php-companion', version }));
      await writeFile(join(candidate, 'dist', 'sophp.js'), await readFile(cli));
    }
    await writeFile(join(installed, '.obsolete'), JSON.stringify({ 'sohophp.php-companion-0.6.0': true }));
    const options = { SOPHP_EXTENSION_DIR: undefined, SOPHP_EXTENSIONS_DIR: installed };
    const selected = await command(join(bin, 'sophp'), root, ['--version'], options);
    assert.equal(selected.code, 0, selected.stderr);
    assert.equal(selected.stdout.trim(), '0.6.0-dev.2');
    await writeFile(join(installed, '.obsolete'), '{}');
    assert.equal((await command(join(bin, 'sophp'), root, ['--version'], options)).stdout.trim(), '0.6.0');

    await rm(join(tests, 'alpha.txt'), { force: true });
    await rm(join(tests, 'beta.txt'), { force: true });
    await vscode.commands.executeCommand('workbench.view.extension.test');
    await vscode.commands.executeCommand('testing.refreshTests');
    const testDocument = await vscode.workspace.openTextDocument(vscode.Uri.file(testFile));
    const selection = new vscode.Selection(3, 9, 3, 9);
    const testEditor = await vscode.window.showTextDocument(testDocument, { selection });
    await waitFor(() => vscode.window.activeTextEditor?.document === testDocument, 'test editor is active');
    await vscode.commands.executeCommand('testing.runAtCursor');
    await waitFor(async () => await readFile(join(tests, 'alpha.txt'), 'utf8').catch(() => '') === 'a', 'PHPUnit test at cursor');
    await assert.rejects(readFile(join(tests, 'beta.txt'), 'utf8'), { code: 'ENOENT' });

    const discoveryBefore = await readFile(legacyDiscovery, 'utf8');
    const addedFile = join(tests, 'AutoAdded.php');
    await writeFile(addedFile, source.replace('CliParityTest', 'AutoAdded').replaceAll('alpha.txt', 'new.txt'));
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(vscode.Uri.file(addedFile)), { selection });
    await waitFor(async () => {
      await vscode.commands.executeCommand('testing.runAtCursor');
      return !!await readFile(join(tests, 'new.txt'), 'utf8').catch(() => '');
    }, 'watcher discovers a new test without manual refresh');
    await vscode.commands.executeCommand('workbench.action.closeActiveEditor');

    const movedDirectory = join(tests, 'moved');
    await mkdir(movedDirectory);
    const moved = vscode.Uri.file(join(movedDirectory, 'AutoAdded.php'));
    const rename = new vscode.WorkspaceEdit();
    rename.renameFile(vscode.Uri.file(addedFile), moved);
    assert.ok(await vscode.workspace.applyEdit(rename));
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(moved), { selection });
    await waitFor(async () => {
      await vscode.commands.executeCommand('testing.runAtCursor');
      return !!await readFile(join(movedDirectory, 'new.txt'), 'utf8').catch(() => '');
    }, 'watcher discovers a moved test without manual refresh');
    await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
    assert.equal(await readFile(legacyDiscovery, 'utf8'), discoveryBefore, 'unchanged project was not refreshed');

    if (process.env.PHP_COMPANION_TEST_PHP_TEST_DEBUG === '1') {
      await verifyTestDebug(testEditor, tests);
    }
    console.log('Packaged SoPHP format, test, diagnose, launcher and test discovery passed.');
  } finally {
    for (const [key, value] of previous) await settings.update(key, value, vscode.ConfigurationTarget.Workspace);
    await rm(root, { recursive: true, force: true });
  }
}

async function verifyTestDebug(editor: vscode.TextEditor, tests: string): Promise<void> {
  await vscode.window.showTextDocument(editor.document, { selection: new vscode.Selection(3, 9, 3, 9) });
  const breakpoint = new vscode.SourceBreakpoint(new vscode.Location(editor.document.uri, new vscode.Position(3, 0)));
  let session: vscode.DebugSession | undefined;
  let thread: number | undefined;
  let ended = false;
  const tracker = vscode.debug.registerDebugAdapterTrackerFactory('php', {
    createDebugAdapterTracker(candidate) {
      if (!candidate.configuration.soPhpTestRun) return;
      session = candidate;
      return { onDidSendMessage(message: { event?: string; body?: { reason?: string; threadId?: number } }): void {
        if (message.event === 'stopped' && message.body?.reason === 'breakpoint') thread = message.body.threadId;
      } };
    },
  });
  const end = vscode.debug.onDidTerminateDebugSession(candidate => { if (candidate.id === session?.id) ended = true; });
  vscode.debug.addBreakpoints([breakpoint]);
  try {
    void vscode.commands.executeCommand('testing.debugAtCursor');
    await waitFor(() => thread !== undefined, 'Xdebug stops in the selected PHPUnit test');
    await session!.customRequest('continue', { threadId: thread });
    await waitFor(() => ended, 'test debug session terminates');
    assert.equal(await readFile(join(tests, 'alpha.txt'), 'utf8'), 'aa');
    await assert.rejects(readFile(join(tests, 'beta.txt'), 'utf8'), { code: 'ENOENT' });
    console.log('PHPUnit test debug stopped at a real Xdebug breakpoint.');
  } finally {
    if (session && !ended) await vscode.debug.stopDebugging(session);
    vscode.debug.removeBreakpoints([breakpoint]);
    tracker.dispose();
    end.dispose();
  }
}
