import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import * as vscode from 'vscode';
import { resolveProjectRuntime } from '../php-version/projectRuntime.js';
import type { PhpVersionSetting } from '../php-version/types.js';
import { t } from '../extension/localize.js';
import { lintPhp } from './phpCliDiagnostics.js';
import { projectRuntime, projectScopes, type ProjectScope } from './projectTools.js';

const scratchName = /^scratch-[\dTZ-]+-[0-9a-f]+\.php$/u;

async function open(uri: vscode.Uri): Promise<void> {
  await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri), { preview: false });
}

export function registerPhpScratch(context: vscode.ExtensionContext): (uri: vscode.Uri) => boolean {
  const directory = vscode.Uri.joinPath(context.globalStorageUri, 'scratch');
  const prefix = directory.path.replace(/\/$/u, '') + '/';
  const isScratch = (uri: vscode.Uri): boolean => uri.scheme === directory.scheme && uri.authority === directory.authority
    && uri.path.startsWith(prefix) && scratchName.test(uri.path.slice(prefix.length));
  const diagnostics = vscode.languages.createDiagnosticCollection('sophp-scratch');
  const running = new Map<string, AbortController>();

  function clear(uri: vscode.Uri): void {
    if (!isScratch(uri)) return;
    const key = uri.toString();
    running.get(key)?.abort();
    running.delete(key);
    diagnostics.delete(uri);
  }

  async function create(): Promise<void> {
    await vscode.workspace.fs.createDirectory(directory);
    const date = new Date().toISOString().replace(/[:.]/gu, '-');
    const uri = vscode.Uri.joinPath(directory, 'scratch-' + date + '-' + randomUUID().slice(0, 8) + '.php');
    await writeFile(uri.fsPath, '<?php\n\n', { flag: 'wx' });
    await open(uri);
  }

  async function reopen(): Promise<void> {
    let entries: [string, vscode.FileType][];
    try { entries = await vscode.workspace.fs.readDirectory(directory); }
    catch (error) {
      if (!(error instanceof vscode.FileSystemError) || error.code !== 'FileNotFound') throw error;
      entries = [];
    }
    const names = entries.filter(([name, type]) => type === vscode.FileType.File && scratchName.test(name))
      .map(([name]) => name).sort().reverse();
    if (!names.length) { void vscode.window.showInformationMessage(t('scratchNone')); return; }
    const name = names.length === 1 ? names[0] : await vscode.window.showQuickPick(names, { placeHolder: t('scratchChoose') });
    if (name) await open(vscode.Uri.joinPath(directory, name));
  }

  async function check(): Promise<void> {
    if (!vscode.workspace.isTrusted) { void vscode.window.showWarningMessage(t('checkTrustedWorkspace')); return; }
    const document = vscode.window.activeTextEditor?.document;
    if (!document || !isScratch(document.uri)) { void vscode.window.showWarningMessage(t('scratchRequired')); return; }
    const projects = await projectScopes(true);
    const choices: Array<{ label: string; description?: string; project?: ProjectScope }> = [{ label: t('scratchLocal') }];
    for (const project of projects) choices.push({ label: project.folder.name, description: project.path, project });
    const chosen = choices.length === 1 ? choices[0] : await vscode.window.showQuickPick(choices, { placeHolder: t('scratchChooseRuntime') });
    if (!chosen || document.isClosed) return;
    const version = document.version;
    const uri = document.uri;
    const key = uri.toString();
    clear(uri);
    const abort = new AbortController();
    running.set(key, abort);
    try {
      const settings = vscode.workspace.getConfiguration('phpCompanion', { languageId: 'php' });
      const target = settings.inspect<PhpVersionSetting>('phpVersion');
      const configured = settings.inspect<string>('phpExecutablePath');
      const { executable } = chosen.project ? await projectRuntime(chosen.project) : await resolveProjectRuntime(directory.fsPath,
        target?.globalLanguageValue ?? target?.globalValue ?? 'auto', configured?.globalLanguageValue ?? configured?.globalValue);
      if (abort.signal.aborted) return;
      const result = await lintPhp(executable.path, document.getText(), abort.signal);
      if (abort.signal.aborted || document.version !== version || document.isClosed || result.kind === 'cancelled') return;
      if (result.kind === 'syntax') {
        const line = Math.max(0, Math.min(result.line - 1, document.lineCount - 1));
        const diagnostic = new vscode.Diagnostic(document.lineAt(line).range, result.message, vscode.DiagnosticSeverity.Error);
        diagnostic.source = 'SoPHP Scratch · PHP ' + executable.version;
        diagnostics.set(uri, [diagnostic]);
        void vscode.window.showErrorMessage(t('scratchSyntaxError', executable.version));
      } else if (result.kind === 'runtime') {
        void vscode.window.showErrorMessage(t('scratchLintFailed', result.message));
      } else void vscode.window.showInformationMessage(t('scratchSyntaxOk', executable.version));
    } catch (error) {
      if (!abort.signal.aborted) void vscode.window.showErrorMessage(t('scratchLintFailed', String(error)));
    } finally { if (running.get(key) === abort) running.delete(key); }
  }

  context.subscriptions.push(diagnostics,
    vscode.commands.registerCommand('phpCompanion.newScratch', create),
    vscode.commands.registerCommand('phpCompanion.openScratch', reopen),
    vscode.commands.registerCommand('phpCompanion.checkScratchSyntax', check),
    vscode.workspace.onDidChangeTextDocument(event => { if (event.contentChanges.length) clear(event.document.uri); }),
    vscode.workspace.onDidCloseTextDocument(document => clear(document.uri)),
    { dispose: () => { for (const pending of running.values()) pending.abort(); } });
  return isScratch;
}
