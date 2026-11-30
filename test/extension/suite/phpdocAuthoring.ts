import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { pressWorkbenchEnter } from './c1Ui.js';

export async function run(): Promise<void> {
  await verifyPhpDocAuthoring(process.env.PHP_COMPANION_TEST_PHPDOC_EXTERNAL === '1');
}

export async function verifyPhpDocAuthoring(expectExternal: boolean): Promise<void> {
  await vscode.extensions.getExtension('sohophp.php-companion')!.activate();
  const external = vscode.extensions.getExtension('neilbrayfield.php-docblocker');
  assert.equal(!!external, expectExternal);
  if (external) {
    assert.equal(external.packageJSON.version, '2.7.0');
    await external.activate();
  }
  const uri = vscode.Uri.joinPath(vscode.workspace.workspaceFolders![0].uri, 'SoPhpDocAuthoringProbe.php');
  const source = '<?php\r\nclass C {\r\n    \r\n    public function fetch(array $ids, $limit): bool { return true; }\r\n}\r\n';
  await vscode.workspace.fs.writeFile(uri, Buffer.from(source));
  const doc = await vscode.workspace.openTextDocument(uri);
  const editor = await vscode.window.showTextDocument(doc);
  function select(offset: number): void {
    editor.selection = new vscode.Selection(doc.positionAt(offset), doc.positionAt(offset));
  }
  async function replace(text: string): Promise<void> {
    assert.ok(await editor.edit(b => b.replace(new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length)), text)));
  }
  async function items(trigger: string): Promise<vscode.CompletionItem[]> {
    const list = await vscode.commands.executeCommand<vscode.CompletionList>('vscode.executeCompletionItemProvider', doc.uri, editor.selection.active, trigger);
    return list?.items ?? [];
  }
  select(source.indexOf('    \r\n') + 4);
  await vscode.commands.executeCommand('type', { text: '/**' });
  const generators = (await items('*')).filter(item => item.label === '/**');
  assert.equal(generators.length, 1);
  assert.equal(generators[0].detail, external ? 'PHP DocBlocker' : 'SoPHP PHPDoc');
  const item = generators[0];
  const range = item.range instanceof vscode.Range ? item.range : item.range?.replacing;
  assert.ok(range && item.insertText instanceof vscode.SnippetString);
  await editor.insertSnippet(item.insertText, range);
  assert.match(doc.getText(), /@param\s+array\s+\$ids/);
  assert.match(doc.getText(), /@return\s+(?:bool|boolean)/);
  assert.equal(doc.getText().split('/**').length, 2);
  if (!external) {
    await vscode.commands.executeCommand('jumpToNextSnippetPlaceholder');
    assert.equal(doc.getText(editor.selection), 'mixed');
  }
  const debugPort = Number(process.env.PHP_COMPANION_TEST_PHPDOC_DEBUG_PORT);
  if (!external && debugPort > 0) {
    await replace(source);
    select(source.indexOf('    \r\n') + 4);
    await vscode.commands.executeCommand('type', { text: '/**' });
    await new Promise(resolve => setTimeout(resolve, 150));
    await pressWorkbenchEnter(debugPort);
    for (let i = 0; i < 50 && !doc.getText().includes('@param'); i++) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.match(doc.getText(), /@param array \$ids/u);
    assert.equal(doc.getText().split('/**').length, 2);
  }
  if (!external) {
    const method = '    public function crop(Request $request, string $parent): Response {}';
    for (const opener of ['/** */', '        /** */']) {
      await replace('<?php\r\nclass C {\r\n' + opener + '\r\n' + method + '\r\n}');
      select(doc.getText().indexOf('*/') + 2);
      if (debugPort > 0) {
        await new Promise(resolve => setTimeout(resolve, 150));
        await pressWorkbenchEnter(debugPort);
        for (let i = 0; i < 50 && !doc.getText().includes('@param'); i++) {
          await new Promise(resolve => setTimeout(resolve, 50));
        }
      } else await vscode.commands.executeCommand('phpCompanion.phpDocEnter');
      const lines = doc.getText().split('\r\n');
      assert.equal(lines[2], '    /**');
      assert.ok(lines.includes('     * @param Request $request'));
      assert.ok(lines.includes('     * @return Response'));
      assert.equal(lines[lines.indexOf(method) - 1], '     */');
    }
  }
  const previous = '<?php\r\nclass C {\r\n    /** Summary.\r\n     * @param list<int> $ids IDs.\r\n     * @project Preserve.\r\n     */\r\n    #[A] public function fetch(array $ids, $limit): bool {}\r\n}';
  await replace(previous);
  select(doc.getText().indexOf('fetch'));
  await vscode.commands.executeCommand('phpCompanion.syncPhpDoc');
  const synced = previous.replace('     */','     * @param mixed $limit\r\n     * @return bool\r\n     */');
  assert.equal(doc.getText(), synced);
  const version = doc.version;
  await vscode.commands.executeCommand('phpCompanion.syncPhpDoc');
  assert.equal(doc.version, version);
  await vscode.commands.executeCommand('undo');
  assert.equal(doc.getText(), previous);
  if (!external) {
    const staleSource = previous.replace('@project Preserve.', '@param int $obsolete preserve until reviewed');
    await replace(staleSource);
    select(doc.getText().indexOf('$obsolete'));
    const fixes = await vscode.commands.executeCommand<vscode.CodeAction[]>('vscode.executeCodeActionProvider',
      uri, new vscode.Range(editor.selection.active, editor.selection.active), 'quickfix');
    assert.ok(fixes.some(action => action.command?.command === 'phpCompanion.previewPhpDocRepair'));
    assert.equal(doc.getText(), staleSource);
    const typing = previous.replace('     */','     * @param mixed $\r\n     */');
    await replace(typing);
    select(doc.getText().indexOf('mixed $') + 7);
    const params = (await items('$')).filter(item => item.detail === 'SoPHP PHPDoc');
    assert.deepEqual(params.map(item => item.label), ['$limit']);
    const partialTag = typing.replace('@param mixed $','@th');
    await replace(partialTag);
    select(doc.getText().indexOf('@th') + 3);
    assert.ok((await items('@')).some(item => item.label === '@throws' && item.detail === 'SoPHP PHPDoc'));
    for (const text of ['<article>\r\n/**\r\n</article>', "<?php\r\n$s=<<<'TEXT'\r\n/**\r\nTEXT;\r\nfunction f() {}"]) {
      await replace(text);
      select(doc.getText().indexOf('/**') + 3);
      assert.ok(!(await items('*')).some(item => item.detail === 'SoPHP PHPDoc'));
    }
    const typeProbe = '<?php\r\nnamespace Authoring;\r\nclass DocAuthorResult {}\r\n/** @return DocAuthorRes */\r\nfunction getResult() {}';
    await replace(typeProbe);
    select(doc.getText().lastIndexOf('DocAuthorRes') + 'DocAuthorRes'.length);
    let found = false;
    for (let attempt = 0; attempt < 100 && !found; attempt++) {
      const list = await vscode.commands.executeCommand<vscode.CompletionList>('vscode.executeCompletionItemProvider', uri, editor.selection.active);
      found = list.items.some(candidate => (typeof candidate.label === 'string' ? candidate.label : candidate.label.label) === 'DocAuthorResult');
      if (!found) await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(found, 'Project PHPDoc type completion should remain available.');
    const plain = '<?php\r\nclass C {\r\n    private string $name;\r\n}';
    await replace(plain);
    select(doc.getText().indexOf('private'));
    await vscode.commands.executeCommand('phpCompanion.generatePhpDoc');
    assert.match(doc.getText(), / {4}\/\*\*\r\n {5}\*.*\r\n {5}\*\r\n {5}\* @var string\r\n {5}\*\/\r\n {4}private/);
  }
  await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
  await vscode.workspace.fs.delete(uri);
  console.log(`PHPDoc authoring verified with ${external ? 'PHP DocBlocker 2.7.0' : 'standalone SoPHP'}`);

}
