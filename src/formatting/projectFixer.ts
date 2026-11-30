import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import * as vscode from 'vscode';
import { findComposerRoot } from '../composer/project.js';
import { t } from '../extension/localize.js';

async function isFile(path: string): Promise<boolean> {
  try { return (await stat(path)).isFile(); } catch { return false; }
}

export async function previewProjectFixer(): Promise<void> {
  const document = vscode.window.activeTextEditor?.document;
  const folder = document && vscode.workspace.getWorkspaceFolder(document.uri);
  if (!vscode.workspace.isTrusted || !folder || !document || document.isUntitled || document.languageId !== 'php') {
    void vscode.window.showInformationMessage(t('fixerNeedsWorkspace'));
    return;
  }
  if (document.isDirty) {
    void vscode.window.showInformationMessage(t('fixerSaveFirst'));
    return;
  }
  const version = document.version;
  try {
    const file = document.uri.fsPath;
    const root = await findComposerRoot(file, folder.uri.fsPath);
    if (!root) { void vscode.window.showInformationMessage(t('fixerNeedsProject')); return; }
    const binary = join(root, 'vendor', 'bin', 'php-cs-fixer');
    const config = join(root, await isFile(join(root, '.php-cs-fixer.php')) ? '.php-cs-fixer.php' : '.php-cs-fixer.dist.php');
    if (!await isFile(binary) || !await isFile(config)) {
      void vscode.window.showInformationMessage(t('fixerNeedsProject'));
      return;
    }
    const runtime = vscode.workspace.getConfiguration('phpCompanion', document).get<string>('phpExecutablePath') || 'php';
    const args = [binary, 'fix', '--dry-run', '--diff', '--format=json', '--using-cache=no', '--no-interaction',
      '--path-mode=intersection', '--config=' + config, '--', file];
    const stdout = await promisify(execFile)(runtime, args, { cwd: root, timeout: 60_000, maxBuffer: 8 * 1024 * 1024 })
      .then(result => result.stdout, (error: Error & { code?: number; stdout?: string }) => {
        if (error.code === 8 && typeof error.stdout === 'string') return error.stdout;
        throw error;
      });
    if (document.isClosed || document.isDirty || version !== document.version) {
      void vscode.window.showInformationMessage(t('fixerChanged'));
      return;
    }
    const report = JSON.parse(stdout) as { files: { diff: string }[] };
    if (!report.files.length) { void vscode.window.showInformationMessage(t('fixerClean')); return; }
    const preview = await vscode.workspace.openTextDocument({ language: 'diff', content: report.files[0]!.diff });
    await vscode.window.showTextDocument(preview, { preview: true, viewColumn: vscode.ViewColumn.Beside });
  } catch (error) {
    void vscode.window.showErrorMessage(t('fixerError', error instanceof Error ? error.message.slice(0, 2000) : String(error)));
  }
}
