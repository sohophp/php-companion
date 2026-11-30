import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';

export async function verifyBuiltinPhpFormatting(): Promise<void> {
  const original = '<?php\n$a=1;\n$b=2;\n';
  const document = await vscode.workspace.openTextDocument({ language: 'php', content: original });
  const editor = await vscode.window.showTextDocument(document);
  editor.selection = new vscode.Selection(2, 0, 2, 5);
  await vscode.commands.executeCommand('editor.action.formatSelection');
  assert.equal(document.getText(), original.replace('$b=2', '$b = 2'));
  await vscode.commands.executeCommand('editor.action.formatDocument');
  assert.equal(document.getText(), '<?php\n$a = 1;\n$b = 2;\n');
  await vscode.commands.executeCommand('undo');
  assert.equal(document.getText(), original.replace('$b=2', '$b = 2'));
  await vscode.commands.executeCommand('undo');
  assert.equal(document.getText(), original);
  await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
}
