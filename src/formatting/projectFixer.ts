import { readFile, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { Worker } from 'node:worker_threads';
import { createTwoFilesPatch } from 'diff';
import { minimatch } from 'minimatch';
import * as vscode from 'vscode';
import { findComposerRoot } from '../composer/project.js';
import { t } from '../extension/localize.js';
import { uniformEndOfLine } from './editorFixerEdits.js';
import { verifiedFixerRelease } from './fixerRelease.js';
import { bundledFixerPhp } from './fixerRuntime.js';
import { executeFixer, fixerArguments, fixerIncludesPath, fixSource, isFixerPhpEntry, type FixerInvocation } from './fixerEngine.js';
import type { HtmlLayoutRequest } from './mixedHtml.js';

const configNames = ['.php-cs-fixer.php', '.php-cs-fixer.dist.php', '.php_cs', '.php_cs.dist'];

async function isFile(path: string): Promise<boolean> {
  try { return (await stat(path)).isFile(); } catch { return false; }
}

let fixerAssets: { bufferPrelude: string; bundledFixer: string; workerPath: string } | undefined;

export function setProjectFixerAssets(bufferPrelude: string, bundledFixer: string, workerPath: string): void {
  fixerAssets = { bufferPrelude, bundledFixer, workerPath };
}

export async function projectFixerFor(document: vscode.TextDocument): Promise<FixerInvocation | undefined> {
  if (document.isUntitled || document.languageId !== 'php') return;
  return await projectFixerAt(document.uri);
}

async function projectFixerAt(uri: vscode.Uri, directory = false): Promise<FixerInvocation | undefined> {
  const folder = vscode.workspace.getWorkspaceFolder(uri);
  if (!vscode.workspace.isTrusted || !folder || !['file', 'vscode-remote'].includes(uri.scheme)) return;
  const scope = { uri, languageId: 'php' };
  const formatting = vscode.workspace.getConfiguration('phpCompanion.formatting', scope);
  const legacy = vscode.workspace.getConfiguration('php-cs-fixer', scope);
  const file = uri.fsPath;
  const relativePath = relative(folder.uri.fsPath, file).replaceAll('\\', '/');
  if (legacy.get<string[]>('exclude', []).some(pattern => minimatch(relativePath, pattern, { dot: true }))) return;
  const primaryConfig = formatting.get<string>('fixerConfig');
  const legacyConfig = legacy.inspect<string>('config');
  const configuredConfig = primaryConfig || legacyConfig?.workspaceFolderValue || legacyConfig?.workspaceValue || legacyConfig?.globalValue;
  const root = await findComposerRoot(file, folder.uri.fsPath);
  // A configuration may live in a non-Composer project or under a nested project.
  const physicalRoot = root ?? folder.uri.fsPath;
  let config: string | undefined;
  if (configuredConfig) {
    for (const candidate of configuredConfig.split(';').map(value => value.trim()).filter(Boolean)) {
      for (const base of [physicalRoot, join(folder.uri.fsPath, '.vscode')]) {
        const path = resolve(base, candidate);
        if (await isFile(path)) { config = path; break; }
      }
      if (config) break;
    }
    if (!config && primaryConfig) throw new Error(t('fixerConfigMissing', primaryConfig));
  } else {
    let dir = directory ? file : dirname(file);
    while (true) {
      for (const name of configNames) {
        const candidate = join(dir, name);
        if (await isFile(candidate)) { config = candidate; break; }
      }
      if (config || dir === physicalRoot || dir === dirname(dir)) break;
      dir = dirname(dir);
    }
    if (!config) {
      for (const name of configNames) {
        const candidate = join(folder.uri.fsPath, '.vscode', name);
        if (await isFile(candidate)) { config = candidate; break; }
      }
    }
  }
  const cwd = config ? dirname(config) : physicalRoot;
  const legacyExecutable = legacy.inspect<string>(process.platform === 'win32' ? 'executablePathWindows' : 'executablePath');
  const portableExecutable = legacyExecutable?.workspaceFolderValue ?? legacyExecutable?.workspaceValue ?? legacyExecutable?.globalValue
    ?? (process.platform === 'win32' ? legacy.get<string>('executablePath') : undefined);
  const configuredFixer = formatting.get<string>('fixerExecutable') || portableExecutable;
  let executable = join(physicalRoot, 'vendor', 'bin', 'php-cs-fixer');
  let executeDirect = false;
  let bundled = false;
  if (configuredFixer) {
    const path = resolve(physicalRoot, configuredFixer);
    if (await isFile(path)) {
      executable = path;
      executeDirect = !await isFixerPhpEntry(path);
    } else if (/^[\w.-]+$/u.test(configuredFixer) && !/\.(?:php|phar)$/iu.test(configuredFixer)) {
      executable = configuredFixer;
      executeDirect = true;
    } else throw new Error(t('fixerConfigMissing', path));
  } else if (!await isFile(executable)) {
    executable = await verifiedFixerRelease(fixerAssets?.bundledFixer);
    bundled = true;
  }
  const language = vscode.workspace.getConfiguration('phpCompanion', scope);
  const preferred = language.get<string>('phpExecutablePath');
  const target = language.get<string>('phpVersion');
  const ignorePhpVersion = legacy.get<boolean>('ignorePHPVersion');
  const runtime = formatting.get<string>('fixerPhpExecutable')
    || (bundled ? await bundledFixerPhp({ preferred, target: target === 'auto' ? undefined : target, allowNewer: ignorePhpVersion }) : preferred || 'php');
  const rules = formatting.get<string | Record<string, unknown>>('fixerRules') || legacy.get<string | Record<string, unknown>>('rules') || '@PSR12';
  const risky = formatting.get<boolean | null>('fixerAllowRisky');
  const legacyRisky = legacy.inspect<boolean>('allowRisky');
  const mode = legacy.inspect<FixerInvocation['pathMode']>('pathMode');
  return { executable, executeDirect, runtime, cwd, config, bufferPrelude: fixerAssets?.bufferPrelude, ignorePhpVersion,
    pathMode: mode?.workspaceFolderValue ?? mode?.workspaceValue ?? mode?.globalValue,
    rules: config ? undefined : typeof rules === 'string' ? rules : JSON.stringify(rules),
    allowRisky: risky ?? legacyRisky?.workspaceFolderValue ?? legacyRisky?.workspaceValue ?? legacyRisky?.globalValue };
}

async function layoutDocumentHtml(document: vscode.TextDocument, source: string, signal?: AbortSignal,
  editorOptions?: vscode.FormattingOptions): Promise<string> {
  const scope = { uri: document.uri, languageId: document.languageId };
  const config = vscode.workspace.getConfiguration('phpCompanion.formatting', scope);
  const legacy = vscode.workspace.getConfiguration('php-cs-fixer', scope);
  if (!fixerAssets || signal?.aborted || !(config.get<boolean | null>('fixerFormatHtml') ?? legacy.get<boolean>('formatHtml'))
    || !/<[!a-z]/iu.test(source)) return source;
  const editor = vscode.workspace.getConfiguration('editor', scope);
  const html = vscode.workspace.getConfiguration('html.format', scope);
  function tags(key: string): string[] | undefined {
    const value = html.get<string | string[]>(key);
    return typeof value === 'string' ? value.split(',').map(tag => tag.trim()).filter(Boolean) : value;
  }
  const request: HtmlLayoutRequest = { kind: 'html', source, phpVersion: '8.6', options: {
    indent_size: editorOptions?.tabSize ?? editor.get<number>('tabSize', 4),
    indent_with_tabs: !(editorOptions?.insertSpaces ?? editor.get<boolean>('insertSpaces', true)),
    eol: document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n',
    wrap_line_length: html.get('wrapLineLength'), wrap_attributes: html.get('wrapAttributes'),
    wrap_attributes_min_attrs: html.get('wrapAttributesMinAttrs'), wrap_attributes_indent_size: html.get('wrapAttributesIndentSize'),
    indent_inner_html: html.get('indentInnerHtml'), preserve_newlines: html.get('preserveNewLines'),
    max_preserve_newlines: html.get('maxPreserveNewLines'), content_unformatted: tags('contentUnformatted'),
    unformatted: tags('unformatted'), extra_liners: tags('extraLiners'),
  } };
  const worker = new Worker(fixerAssets.workerPath, { workerData: request });
  const abort = (): void => { void worker.terminate(); };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    return await new Promise<string>((done, reject) => {
      worker.once('message', done);
      worker.once('error', reject);
      worker.once('exit', () => done(source));
    });
  } finally { signal?.removeEventListener('abort', abort); }
}

export async function fixProjectDocument(document: vscode.TextDocument, source: string,
  options: FixerInvocation, signal?: AbortSignal, editorOptions?: vscode.FormattingOptions, applyHtml = true): Promise<{ text: string; diff?: string } | undefined> {
  const file = document.uri.fsPath;
  const bytes = await readFile(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });
  if (!bytes && !await fixerIncludesPath(options, file, signal)) return { text: source };
  const prepared = applyHtml ? await layoutDocumentHtml(document, source, signal, editorOptions) : source;
  if (signal?.aborted) return;
  const decoded = bytes && new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  const dirty = decoded !== undefined && (prepared !== source || decoded.replace(/^\uFEFF/u, '') !== prepared);
  const result = await fixSource(options, dirty ? prepared : decoded ?? prepared, bytes ? file : undefined, signal, dirty);
  if (bytes && !(await readFile(file)).equals(bytes)) return;
  if (prepared !== source && bytes && !result.consumed) return { text: source };
  const text = result.text.replace(/^\uFEFF/u, '');
  if (prepared === source) return { text, diff: result.diff };
  const name = relative(options.cwd, file).replaceAll('\\', '/');
  return { text, diff: source === text ? undefined : createTwoFilesPatch('a/' + name, 'b/' + name, source, text) };
}

export async function previewProjectFixer(uri = vscode.window.activeTextEditor?.document.uri): Promise<void> {
  if (!uri || !vscode.workspace.isTrusted || !vscode.workspace.getWorkspaceFolder(uri)) {
    void vscode.window.showInformationMessage(t('fixerNeedsWorkspace'));
    return;
  }
  try {
    const document = await vscode.workspace.openTextDocument(uri);
    if (document.isUntitled || document.languageId !== 'php') {
      void vscode.window.showInformationMessage(t('fixerNeedsWorkspace'));
      return;
    }
    if (document.isDirty) { void vscode.window.showInformationMessage(t('fixerSaveFirst')); return; }
    const version = document.version;
    const options = await projectFixerFor(document);
    if (!options) { void vscode.window.showInformationMessage(t('fixerNeedsProject')); return; }
    const result = await fixProjectDocument(document, document.getText(), options);
    if (!result || document.isClosed || document.isDirty || version !== document.version) {
      void vscode.window.showInformationMessage(t('fixerChanged'));
      return;
    }
    if (!result.diff) { void vscode.window.showInformationMessage(t('fixerClean')); return; }
    const preview = await vscode.workspace.openTextDocument({ language: 'diff', content: result.diff });
    await vscode.window.showTextDocument(preview, { preview: true, viewColumn: vscode.ViewColumn.Beside });
  } catch (error) {
    void vscode.window.showErrorMessage(t('fixerError', error instanceof Error ? error.message : String(error)));
  }
}

async function runLegacyFixerPath(uri: vscode.Uri | undefined, output: vscode.LogOutputChannel): Promise<void> {
  if (!uri || !vscode.workspace.isTrusted || !vscode.workspace.getWorkspaceFolder(uri) || !['file', 'vscode-remote'].includes(uri.scheme)) return;
  try {
    if ((await stat(uri.fsPath)).isDirectory()) { await runProjectFixerFolder(uri, output, true); return; }
    const hasDirtyFile = (): boolean => vscode.workspace.textDocuments.some(doc => doc.uri.toString() === uri.toString() && doc.isDirty);
    const invocation = await projectFixerAt(uri);
    if (!invocation) return;
    if (hasDirtyFile()) { void vscode.window.showInformationMessage(t('fixerSaveFirst')); return; }
    const args = fixerArguments(invocation, uri.fsPath);
    output.info(await executeFixer(invocation, ['fix', '--format=json', ...args]));
  } catch (error) {
    const message = t('fixerError', error instanceof Error ? error.message : String(error));
    output.error(message);
    void vscode.window.showErrorMessage(message);
  }
}

export async function applyProjectFixer(): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor || !vscode.workspace.isTrusted || editor.document.languageId !== 'php') return;
  const doc = editor.document;
  const source = doc.getText();
  const version = doc.version;
  try {
    const invocation = await projectFixerFor(doc);
    if (!invocation || doc.isClosed || doc.version !== version) return;
    const { tabSize, insertSpaces } = editor.options;
    const editorOptions = typeof tabSize === 'number' && typeof insertSpaces === 'boolean' ? { tabSize, insertSpaces } : undefined;
    const result = await fixProjectDocument(doc, source, invocation, undefined, editorOptions);
    if (!result || source === result.text || doc.isClosed || doc.version !== version) return;
    const eol = uniformEndOfLine(result.text);
    // VS Code undo can reuse stale offsets when bulk edits change text and
    // the document EOL together. Keep these as two independent operations.
    const normalized = result.text.replace(/\r?\n/gu, doc.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n');
    if (source !== normalized && !await editor.edit(builder =>
      builder.replace(new vscode.Range(doc.positionAt(0), doc.positionAt(source.length)), normalized))) return;
    const expectedVersion = version + Number(source !== normalized);
    if (eol !== undefined && eol !== doc.eol && doc.version === expectedVersion && !doc.isClosed) {
      const edit = new vscode.WorkspaceEdit();
      edit.set(doc.uri, [vscode.TextEdit.setEndOfLine(eol)]);
      await vscode.workspace.applyEdit(edit);
    }
  } catch (error) {
    void vscode.window.showErrorMessage(t('fixerError', error instanceof Error ? error.message : String(error)));
  }
}

export async function runProjectFixerFolder(uri: vscode.Uri | undefined, output: vscode.LogOutputChannel,
  apply: boolean): Promise<void> {
  if (!uri) {
    const active = vscode.window.activeTextEditor?.document.uri;
    const folders = vscode.workspace.workspaceFolders;
    uri = (active && vscode.workspace.getWorkspaceFolder(active)?.uri) ?? (folders?.length === 1 ? folders[0]?.uri : undefined);
  }
  if (!uri || !vscode.workspace.isTrusted || !vscode.workspace.getWorkspaceFolder(uri)) return;
  const folder = uri.fsPath;
  const hasDirtyFiles = (): boolean => vscode.workspace.textDocuments.some(doc => {
    const path = relative(folder, doc.uri.fsPath);
    return doc.isDirty && (doc.uri.scheme === 'file' || doc.uri.scheme === 'vscode-remote')
      && path !== '..' && !path.startsWith('../') && !path.startsWith('..\\') && !isAbsolute(path);
  });
  try {
    if (!(await stat(folder)).isDirectory()) return;
    if (hasDirtyFiles()) { void vscode.window.showInformationMessage(t('fixerFolderSaveFirst')); return; }
    const options = await projectFixerAt(uri, true);
    if (!options) return;
    const args = fixerArguments(options, folder);
    const result = await executeFixer(options, ['fix', '--dry-run', '--diff', '--format=json', ...args]);
    const report = JSON.parse(result) as { files: { name: string; diff: string }[] };
    if (!report.files.length) { void vscode.window.showInformationMessage(t('fixerClean')); return; }
    const preview = await vscode.workspace.openTextDocument({ language: 'diff',
      content: report.files.map(file => file.diff).join('\n') });
    await vscode.window.showTextDocument(preview, { preview: true, viewColumn: vscode.ViewColumn.Beside });
    if (!apply || await vscode.window.showWarningMessage(t('fixerApplyFolder', String(report.files.length)), { modal: true }, t('apply')) !== t('apply')) return;
    if (hasDirtyFiles()) { void vscode.window.showInformationMessage(t('fixerFolderSaveFirst')); return; }
    // Recheck the preview before executing the user's explicit batch operation.
    const refreshed = JSON.parse(await executeFixer(options, ['fix', '--dry-run', '--diff', '--format=json', ...args])) as typeof report;
    if (JSON.stringify(refreshed.files) !== JSON.stringify(report.files) || hasDirtyFiles()) {
      void vscode.window.showInformationMessage(t('fixerChanged'));
      return;
    }
    output.info(await executeFixer(options, ['fix', '--format=json', ...args]));
    output.show(true);
  } catch (error) {
    const message = t('fixerError', error instanceof Error ? error.message : String(error));
    output.error(message);
    void vscode.window.showErrorMessage(message);
  }
}

export function registerLegacyFixerCommands(context: vscode.ExtensionContext, output: vscode.LogOutputChannel): void {
  let commands: vscode.Disposable | undefined;
  function update(): void {
    if (vscode.extensions.getExtension('junstyle.php-cs-fixer')) {
      commands?.dispose();
      commands = undefined;
    } else {
      commands ??= vscode.Disposable.from(
        vscode.commands.registerCommand('php-cs-fixer.fix', applyProjectFixer),
        vscode.commands.registerCommand('php-cs-fixer.diff', previewProjectFixer),
        vscode.commands.registerCommand('php-cs-fixer.fix2', (uri?: vscode.Uri) => runLegacyFixerPath(uri ?? vscode.window.activeTextEditor?.document.uri, output)),
        vscode.commands.registerCommand('php-cs-fixer.showOutput', () => output.show(true)),
      );
    }
  }
  update();
  context.subscriptions.push(vscode.extensions.onDidChange(update), { dispose: () => commands?.dispose() });
}
