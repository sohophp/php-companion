import { execFile } from 'node:child_process';
import * as vscode from 'vscode';
import { t } from '../extension/localize.js';
import { SUPPORTED_PHP_VERSIONS } from '../php-version/types.js';

const settingKeys = [
  'phpVersion', 'phpExecutablePath', 'disabledExtensions', 'composer.includeDevAutoload',
  'indexing.mode', 'indexing.maxFiles', 'indexing.maxFileSizeKb', 'indexing.maxTotalMb',
  'diagnostics.disabledCodes', 'diagnostics.severity', 'testing.framework', 'testing.executable', 'testing.configuration',
  ...['engine', 'nativeStyle', 'printWidth', 'alignArrayArrows', 'keepChainBreaks', 'wrapArguments', 'continuationIndent',
    'fixerConfig', 'fixerExecutable', 'fixerExclude', 'fixerRules', 'fixerAllowRisky', 'fixerPhpExecutable',
    'fixerIgnorePhpVersion', 'fixerFormatHtml', 'fixerPathMode'].map(key => 'formatting.' + key),
].map(key => 'phpCompanion.' + key);

const editorSettingKeys = [
  ...settingKeys, 'editor.tabSize', 'editor.insertSpaces', 'files.eol',
  ...['wrapLineLength', 'wrapAttributes', 'wrapAttributesMinAttrs', 'wrapAttributesIndentSize', 'indentInnerHtml',
    'preserveNewLines', 'maxPreserveNewLines', 'unformatted', 'contentUnformatted', 'extraLiners'].map(key => 'html.format.' + key),
];

function settingsFor(uri: vscode.Uri): Record<string, unknown> {
  const config = vscode.workspace.getConfiguration(undefined, { uri, languageId: 'php' });
  return Object.fromEntries(editorSettingKeys.map(key => {
    const setting = config.inspect(key);
    const configured = [setting?.globalValue, setting?.workspaceValue, setting?.workspaceFolderValue,
      setting?.globalLanguageValue, setting?.workspaceLanguageValue, setting?.workspaceFolderLanguageValue].some(value => value !== undefined);
    return [key, key.startsWith('phpCompanion.formatting.') && !configured ? undefined : config.get(key)];
  }));
}

async function workspaceFolder(): Promise<vscode.WorkspaceFolder | undefined> {
  const current = vscode.window.activeTextEditor?.document.uri;
  const folder = current && vscode.workspace.getWorkspaceFolder(current);
  if (folder) return folder;
  const folders = vscode.workspace.workspaceFolders;
  if (folders?.length === 1) return folders[0];
  return folders?.length ? vscode.window.showWorkspaceFolderPick() : undefined;
}

async function selectChanges(includeTest = false): Promise<string[] | undefined> {
  const modes = [
    { label: t('checkChanged'), args: ['--changed'] },
    { label: t('checkStaged'), args: ['--staged'] },
  ];
  if (includeTest) modes.push({ label: t('checkChangedAndTest'), args: ['--changed', '--test'] });
  return (await vscode.window.showQuickPick(modes, { placeHolder: t('checkScope') }))?.args;
}

function canRun(): boolean {
  if (vscode.workspace.isTrusted) return true;
  void vscode.window.showWarningMessage(t('checkTrustedWorkspace'));
  return false;
}

async function runReport(context: vscode.ExtensionContext, output: vscode.OutputChannel, title: string,
  root: vscode.Uri, args: string[], editor?: { uri: vscode.Uri; source?: string }): Promise<void> {
  const result = await vscode.window.withProgress({ title, location: vscode.ProgressLocation.Notification, cancellable: true },
    (_progress, token) => new Promise<string | undefined>((resolve, reject) => {
      if (token.isCancellationRequested) { resolve(undefined); return; }
      const [command, ...options] = args;
      const child = execFile(process.execPath, [context.asAbsolutePath('dist/sophp.js'), command!, '--workspace', root.fsPath,
        ...(editor ? ['--editor-input'] : []), ...options], {
        maxBuffer: 32 * 1024 * 1024, windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      }, (error, stdout, stderr) => {
        cancel.dispose();
        if (token.isCancellationRequested) resolve(undefined);
        else if (stdout || !error || error.code === 1) resolve([stdout.trimEnd(), stderr.trimEnd()].filter(Boolean).join('\n'));
        else reject(new Error(stderr.trim() || error.message));
      });
      const cancel = token.onCancellationRequested(() => { child.kill(); });
      child.stdin?.on('error', () => {});
      child.stdin?.end(editor ? JSON.stringify({ settings: settingsFor(editor.uri), source: editor.source }) : undefined);
    }));
  if (result === undefined) return;
  output.clear();
  output.appendLine(title);
  output.appendLine(result);
  output.show(true);
}

export async function verifyChanges(context: vscode.ExtensionContext, output: vscode.OutputChannel): Promise<void> {
  if (!canRun()) return;
  const folder = await workspaceFolder();
  if (!folder) { if (!vscode.workspace.workspaceFolders?.length) void vscode.window.showWarningMessage(t('checkOpenWorkspace')); return; }
  const mode = await selectChanges(true);
  if (mode) await runReport(context, output, t('verifyChanges'), folder.uri, ['check', ...mode], { uri: folder.uri });
}

export async function compareCompatibility(context: vscode.ExtensionContext, output: vscode.OutputChannel): Promise<void> {
  if (!canRun()) return;
  const document = vscode.window.activeTextEditor?.document;
  const php = document?.languageId === 'php' && ['file', 'vscode-remote'].includes(document.uri.scheme) ? document : undefined;
  const modes = [{ label: t('checkChanged'), args: ['--changed'] }, { label: t('checkStaged'), args: ['--staged'] }];
  if (php) modes.unshift({ label: t('checkCurrentFile'), args: ['--', php.uri.fsPath] });
  const mode = await vscode.window.showQuickPick(modes, { placeHolder: t('checkScope') });
  if (!mode) return;
  const active = mode.args[0] === '--' ? php : undefined;
  const folder = active ? vscode.workspace.getWorkspaceFolder(active.uri) : await workspaceFolder();
  const root = folder?.uri ?? (active && vscode.Uri.joinPath(active.uri, '..'));
  if (!root) { if (!vscode.workspace.workspaceFolders?.length) void vscode.window.showWarningMessage(t('checkOpenWorkspace')); return; }
  const from = await vscode.window.showQuickPick([...SUPPORTED_PHP_VERSIONS], { placeHolder: t('checkFromPhp') });
  if (!from) return;
  const to = await vscode.window.showQuickPick(SUPPORTED_PHP_VERSIONS.filter(version => version !== from), { placeHolder: t('checkToPhp') });
  if (!to) return;
  await runReport(context, output, t('compareCompatibility'), root,
    ['compatibility', '--from', from, '--to', to, ...mode.args], { uri: active?.uri ?? root, source: active?.getText() });
}

export async function previewComposerChanges(context: vscode.ExtensionContext, output: vscode.OutputChannel): Promise<void> {
  if (!canRun()) return;
  const folder = await workspaceFolder();
  const document = vscode.window.activeTextEditor?.document;
  const active = document && ['file', 'vscode-remote'].includes(document.uri.scheme) ? document.uri : undefined;
  if (!folder && !active) { if (!vscode.workspace.workspaceFolders?.length) void vscode.window.showWarningMessage(t('checkOpenWorkspace')); return; }
  const { findComposerRoot } = await import('../composer/project.js');
  const project = active && folder && await findComposerRoot(active.fsPath, folder.uri.fsPath);
  const root = project ? folder!.uri.with({ path: vscode.Uri.file(project).path }) : folder?.uri
    ?? vscode.Uri.joinPath(active!, '..');
  const mode = await selectChanges();
  if (mode) await runReport(context, output, t('previewComposerChanges'), root, ['composer-changes', ...mode]);
}
