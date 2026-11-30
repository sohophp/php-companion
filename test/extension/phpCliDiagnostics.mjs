// Run against a built extension: node test/extension/phpCliDiagnostics.mjs /path/to/code
// Requires PHP 7.2 and PHP 8.5 on the extension host's PATH.
import { runTests } from '@vscode/test-electron';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';

async function run(assert, vscode, delay) {
  const cliDiagnostic = uri => vscode.languages.getDiagnostics(uri).find(diagnostic => diagnostic.source === 'SoPHP CLI');
  const waitFor = async (predicate, message) => {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const result = predicate();
      if (result) return result;
      await delay(100);
    }
    assert.fail(message);
  };

  const validation = vscode.workspace.getConfiguration('php.validate');
  assert.equal(validation.get('enable'), false);
  const [legacy, modern] = vscode.workspace.workspaceFolders;
  const oldUri = vscode.Uri.joinPath(legacy.uri, 'Directory.php');
  const newUri = vscode.Uri.joinPath(modern.uri, 'Directory.php');
  const document = await vscode.workspace.openTextDocument(newUri);
  await vscode.window.showTextDocument(document);
  await vscode.workspace.openTextDocument(oldUri);
  const legacyError = await waitFor(() => cliDiagnostic(oldUri), 'PHP 7.2 should reject the promoted readonly property.');
  assert.match(legacyError.message, /unexpected 'private'/);
  assert.equal(legacyError.range.start.line, 2);
  assert.equal(vscode.languages.getDiagnostics(oldUri).length, 1);
  assert.deepEqual(vscode.languages.getDiagnostics(newUri), []);

  const initialEnd = document.positionAt(document.getText().length);
  const edit = new vscode.WorkspaceEdit();
  edit.insert(newUri, initialEnd, '\nfunction broken( {\n');
  assert.equal(await vscode.workspace.applyEdit(edit), true);
  assert.equal(await document.save(), true);
  const modernError = await waitFor(() => cliDiagnostic(newUri), 'PHP 8.5 should diagnose the invalid saved edit.');
  assert.match(modernError.message, /unexpected token "\{"/);

  const repair = new vscode.WorkspaceEdit();
  repair.delete(newUri, new vscode.Range(initialEnd, document.positionAt(document.getText().length)));
  assert.equal(await vscode.workspace.applyEdit(repair), true);
  assert.equal(await document.save(), true);
  await delay(500);
  assert.deepEqual(vscode.languages.getDiagnostics(newUri), []);
  assert.ok(cliDiagnostic(oldUri));

  await validation.update('run', 'onType', vscode.ConfigurationTarget.Workspace);
  assert.equal(await vscode.workspace.applyEdit(edit), true);
  await waitFor(() => cliDiagnostic(newUri), 'Live CLI checking should diagnose an unsaved edit.');
  assert.equal(await vscode.workspace.applyEdit(repair), true);
  await waitFor(() => !cliDiagnostic(newUri), 'Repairing an unsaved edit should clear the diagnostic.');

  await validation.update('enable', false, vscode.ConfigurationTarget.Workspace);
  await waitFor(() => !cliDiagnostic(oldUri), 'Explicitly disabling CLI validation should clear its diagnostics.');
  await validation.update('enable', undefined, vscode.ConfigurationTarget.Workspace);
  await waitFor(() => cliDiagnostic(oldUri), 'Removing the override should restore SoPHP CLI validation.');

  const externalUri = vscode.Uri.joinPath(legacy.uri, '..', 'External.php');
  const companion = vscode.workspace.getConfiguration('phpCompanion');
  const target = vscode.ConfigurationTarget.Workspace;
  const legacyPhp = process.env.SOPHP_TEST_LEGACY_PHP;
  const modernPhp = process.env.SOPHP_TEST_MODERN_PHP;
  await validation.update('executablePath', legacyPhp, target);
  const external = await vscode.workspace.openTextDocument(externalUri);
  assert.equal(vscode.workspace.getWorkspaceFolder(external.uri), undefined);
  await waitFor(() => cliDiagnostic(externalUri), 'The configured legacy CLI should reject nullsafe access.');
  await companion.update('phpExecutablePath', modernPhp, target);
  const broken = new vscode.WorkspaceEdit();
  broken.insert(externalUri, external.positionAt(external.getText().length), '\nfunction broken( {\n');
  await vscode.workspace.applyEdit(broken);
  await waitFor(() => cliDiagnostic(externalUri)?.message.includes('unexpected token "{"'),
    'The configured modern CLI should accept nullsafe access and report the later syntax error.');
  await companion.update('phpExecutablePath', undefined, target);
  await waitFor(() => cliDiagnostic(externalUri)?.range.start.line === 1,
    'Changing the executable should revalidate an already open external file.');

}

if (!process.argv[2]) throw new Error('Pass the path to a VS Code executable.');
const temporary = await mkdtemp(join(tmpdir(), 'sophp-cli-check.'));
try {
  const fixture = '<?php\nfinal class Directory {\n    public function __construct(private readonly string $name) {}\n}\n';
  const folders = [{ path: 'legacy', php: '~7.2.0' }, { path: 'modern', php: '~8.5.0' }];
  for (const { path, php } of folders) {
    await mkdir(join(temporary, path));
    await writeFile(join(temporary, path, 'composer.json'), JSON.stringify({ require: { php } }));
    await writeFile(join(temporary, path, 'Directory.php'), fixture);
  }
  await writeFile(join(temporary, 'External.php'), '<?php\n$kernel?->shutdown();\n');
  const workspace = join(temporary, 'test.code-workspace');
  await writeFile(workspace, JSON.stringify({
    folders: folders.map(({ path }) => ({ path })),
    settings: { 'phpCompanion.languageServer.enabled': false },
  }));
  const suite = join(temporary, 'suite.cjs');
  await writeFile(suite, `exports.run = () => (${run.toString()})(
    require('node:assert/strict'), require('vscode'), require('node:timers/promises').setTimeout);\n`);
  const { resolveExecutable } = await import('@php-companion/runtime-probe');
  const legacyPhp = await resolveExecutable('php72');
  const modernPhp = await resolveExecutable('php85');
  if (!legacyPhp || !modernPhp) throw new Error('Test requires php72 and php85 on PATH.');
  await runTests({
    vscodeExecutablePath: resolve(process.argv[2]),
    extensionDevelopmentPath: fileURLToPath(new URL('../..', import.meta.url)),
    extensionTestsPath: suite,
    extensionTestsEnv: { SOPHP_TEST_LEGACY_PHP: legacyPhp, SOPHP_TEST_MODERN_PHP: modernPhp, ELECTRON_RUN_AS_NODE: undefined, VSCODE_IPC_HOOK_CLI: undefined },
    launchArgs: [workspace, '--disable-workspace-trust', '--disable-gpu',
      '--user-data-dir', join(temporary, 'user'), '--extensions-dir', join(temporary, 'extensions')],
  });
} finally {
  await rm(temporary, { recursive: true, force: true });
}
