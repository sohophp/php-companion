import * as vscode from 'vscode';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { t } from '../extension/localize.js';

export async function previewCoreImpact(context: vscode.ExtensionContext): Promise<void> {
  const paths: string[] = [];
  for (const label of [t('selectOldCore'), t('selectNewCore'), t('selectImpactSite')]) {
    const choice = await vscode.window.showOpenDialog({ title: label, openLabel: label, canSelectFiles: false,
      canSelectFolders: true, canSelectMany: false, defaultUri: vscode.workspace.workspaceFolders?.[0]?.uri });
    if (!choice?.[0]) return;
    paths.push(choice[0].fsPath);
  }
  const result = await vscode.window.withProgress({ title: t('coreImpactTitle'), location: vscode.ProgressLocation.Notification,
    cancellable: true }, async (_progress, token) => {
    const abort = new AbortController();
    const subscription = token.onCancellationRequested(() => abort.abort());
    try {
      const report = await promisify(execFile)(process.execPath, [context.asAbsolutePath('dist/sophp.js'), 'core-impact',
        '--old', paths[0]!, '--new', paths[1]!, '--site', paths[2]!], {
        signal: abort.signal, maxBuffer: 32 * 1024 * 1024, windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      });
      return report.stdout;
    } catch (error) {
      if (!token.isCancellationRequested) throw error;
    } finally { subscription.dispose(); }
  });
  if (result) await vscode.window.showTextDocument(await vscode.workspace.openTextDocument({ language: 'json', content: result }));
}
