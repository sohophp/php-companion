import type { VersionManager } from '../extension/versionManager.js';
import type { PhpVersionSetting } from '../php-version/types.js';
import { Worker } from 'node:worker_threads';
import * as vscode from 'vscode';
import type { FormatRequest, GapEdit } from './phpFormat.js';

export function registerPhpFormatting(context: vscode.ExtensionContext, versions: VersionManager): void {
  const workerPath = context.asAbsolutePath('dist/phpFormatWorker.js');
  const provide = async (document: vscode.TextDocument, options: vscode.FormattingOptions,
    token: vscode.CancellationToken, range?: vscode.Range): Promise<vscode.TextEdit[]> => {
    if (token.isCancellationRequested || range?.isEmpty) return [];
    const version = document.version;
    const config = vscode.workspace.getConfiguration('phpCompanion.formatting', document);
    const setting = vscode.workspace.getConfiguration('phpCompanion', document).get<PhpVersionSetting>('phpVersion', 'auto');
    // Detached and untitled buffers without a project still support modern PHP.
    const phpVersion = setting === 'auto' ? (await versions.ensureForUri(document.uri))?.resolution.target ?? '8.5' : setting;
    if (document.version !== version || token.isCancellationRequested || document.isClosed) return [];
    const request: FormatRequest = {
      phpVersion, alignArrayArrows: config.get('alignArrayArrows'), keepChainBreaks: config.get('keepChainBreaks'),
      wrapArguments: config.get('wrapArguments'), continuationIndent: config.get('continuationIndent'),
      source: document.getText(), tabSize: options.tabSize, insertSpaces: options.insertSpaces,
      printWidth: config.get('printWidth', 120),
      endOfLine: document.eol === vscode.EndOfLine.CRLF ? 'crlf' : 'lf',
      range: range && { start: document.offsetAt(range.start), end: document.offsetAt(range.end) },
    };
    const worker = new Worker(workerPath, { workerData: request });
    const cancel = token.onCancellationRequested(() => { void worker.terminate(); });
    try {
      const edits = await new Promise<GapEdit[]>((resolve, reject) => {
        worker.once('message', resolve);
        worker.once('error', reject);
        worker.once('exit', code => code && !token.isCancellationRequested
          ? reject(new Error(`PHP formatter exited with code ${code}`)) : resolve([]));
      });
      if (token.isCancellationRequested || document.isClosed || document.version !== version) return [];
      return edits.map(edit => vscode.TextEdit.replace(
        new vscode.Range(document.positionAt(edit.start), document.positionAt(edit.end)), edit.text));
    } finally {
      cancel.dispose();
    }
  };
  const selector = ['file', 'vscode-remote', 'untitled'].map(scheme => ({ language: 'php', scheme }));
  context.subscriptions.push(
    vscode.languages.registerDocumentFormattingEditProvider(selector, { provideDocumentFormattingEdits: provide }),
    vscode.languages.registerDocumentRangeFormattingEditProvider(selector, {
      provideDocumentRangeFormattingEdits: (document, range, options, token) => provide(document, options, token, range),
    }),
  );
}
