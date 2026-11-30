import type { VersionManager } from '../extension/versionManager.js';
import type { PhpVersionSetting } from '../php-version/types.js';
import { Worker } from 'node:worker_threads';
import * as vscode from 'vscode';
import { fixProjectDocument, projectFixerFor, setProjectFixerAssets } from './projectFixer.js';
import { readProjectFormattingSettings, type ProjectFormattingSettings } from './phpStormSettings.js';
import { scopedFixerEdits, uniformEndOfLine } from './editorFixerEdits.js';
import { t } from '../extension/localize.js';
import type { FormatRequest, GapEdit, PhpSyntaxRequest, PhpTypingRequest } from './phpFormat.js';

export function registerPhpFormatting(context: vscode.ExtensionContext, versions: VersionManager, output: vscode.LogOutputChannel): void {
  const workerPath = context.asAbsolutePath('dist/phpFormatWorker.js');
  setProjectFixerAssets(context.asAbsolutePath('resources/php-fixer-buffer.php'), context.asAbsolutePath('dist/php-cs-fixer.phar'), workerPath);

  async function runWorker<T>(workerData: FormatRequest | PhpTypingRequest | PhpSyntaxRequest, token: vscode.CancellationToken, fallback: T): Promise<T> {
    const worker = new Worker(workerPath, { workerData });
    const cancel = token.onCancellationRequested(() => { void worker.terminate(); });
    try {
      return await new Promise<T>((resolve, reject) => {
        worker.once('message', resolve);
        worker.once('error', reject);
        worker.once('exit', code => code && !token.isCancellationRequested
          ? reject(new Error(`PHP formatter exited with code ${code}`)) : resolve(fallback));
      });
    } finally { cancel.dispose(); }
  }

  const provide = async (document: vscode.TextDocument, options: vscode.FormattingOptions,
    token: vscode.CancellationToken, range?: vscode.Range, onType?: FormatRequest['onType'], forceFixer = false): Promise<vscode.TextEdit[]> => {
    if (token.isCancellationRequested || range?.isEmpty) return [];
    const version = document.version;
    const current = (): boolean => document.version === version && !token.isCancellationRequested && !document.isClosed;
    const asTextEdits = (edits: GapEdit[]): vscode.TextEdit[] => edits.map(edit => vscode.TextEdit.replace(
      new vscode.Range(document.positionAt(edit.start), document.positionAt(edit.end)), edit.text));
    const targetPhp = async (): Promise<FormatRequest['phpVersion']> => {
      const setting = vscode.workspace.getConfiguration('phpCompanion', document).get<PhpVersionSetting>('phpVersion', 'auto');
      return setting === 'auto' ? (await versions.ensureForUri(document.uri))?.resolution.target ?? '8.5' : setting;
    };
    const scopedEdits = async (source: string, result: string, scope: NonNullable<FormatRequest['range']>,
      phpVersion: FormatRequest['phpVersion']): Promise<vscode.TextEdit[]> => {
      const normalized = result.replace(/\r?\n/gu, document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n');
      const edits = scopedFixerEdits(source, normalized, scope);
      if (!edits.length) return [];
      let proposed = source;
      for (let index = edits.length - 1; index >= 0; index--) {
        const edit = edits[index]!;
        proposed = proposed.slice(0, edit.start) + edit.text + proposed.slice(edit.end);
      }
      if (proposed !== normalized && !await runWorker({ kind: 'validateSyntax', phpVersion, source: proposed }, token, false)) return [];
      return current() ? asTextEdits(edits) : [];
    };
    const config = vscode.workspace.getConfiguration('phpCompanion.formatting', document);
    if (!onType && vscode.workspace.isTrusted && (forceFixer || config.get('engine') === 'fixer') && !document.isUntitled) {
      const controller = new AbortController();
      const cancel = token.onCancellationRequested(() => controller.abort());
      try {
        const source = document.getText();
        const invocation = await projectFixerFor(document);
        if (!invocation || controller.signal.aborted || version !== document.version) return [];
        const result = await fixProjectDocument(document, source, invocation, controller.signal, forceFixer ? undefined : options, !range);
        if (controller.signal.aborted || version !== document.version || document.isClosed) return [];
        if (!result) {
          void vscode.window.showInformationMessage(t('fixerSaveFirst'));
          return [];
        }
        if (source === result.text) return [];
        if (range) {
          const phpVersion = await targetPhp();
          if (!current()) return [];
          return await scopedEdits(source, result.text, { start: document.offsetAt(range.start), end: document.offsetAt(range.end) }, phpVersion);
        }
        const edits = [vscode.TextEdit.replace(new vscode.Range(document.positionAt(0), document.positionAt(source.length)), result.text)];
        const eol = uniformEndOfLine(result.text);
        if (eol !== undefined && eol !== document.eol) edits.push(vscode.TextEdit.setEndOfLine(eol));
        return edits;
      } catch (error) {
        if (!controller.signal.aborted) {
          const message = t('fixerError', error instanceof Error ? error.message : String(error));
          output.error(message);
          if (!forceFixer) void vscode.window.showErrorMessage(message);
        }
        return [];
      } finally { cancel.dispose(); }
    }
    const phpVersion = await targetPhp();
    if (!current()) return [];
    if (onType && vscode.workspace.isTrusted && !document.isUntitled && vscode.workspace.getWorkspaceFolder(document.uri)) {
      const source = document.getText();
      const scope = await runWorker<FormatRequest['range']>({ kind: 'typingRange', source, phpVersion, onType }, token, undefined);
      if (!scope || !current()) return [];
      const controller = new AbortController();
      const cancel = token.onCancellationRequested(() => controller.abort());
      const timeout = setTimeout(() => controller.abort(), 1200);
      try {
        const invocation = await projectFixerFor(document);
        if (!invocation || !current() || controller.signal.aborted) return [];
        const result = await fixProjectDocument(document, source, invocation, controller.signal, options, false);
        if (!result || !current()) return [];
        return await scopedEdits(source, result.text, scope, phpVersion);
      } catch {
        // Incomplete buffers can fail the Fixer lint pass. The native pass
        // can still handle punctuation when its parser accepts the buffer.
        if (!current() || controller.signal.aborted) return [];
      } finally {
        clearTimeout(timeout);
        cancel.dispose();
      }
    }
    const nativeStyle = config.get<FormatRequest['nativeStyle']>('nativeStyle', 'phpstorm');
    const folder = vscode.workspace.getWorkspaceFolder(document.uri);
    const project: ProjectFormattingSettings = nativeStyle === 'phpstorm' && folder && !document.isUntitled
      ? await readProjectFormattingSettings(document.uri.fsPath, folder.uri.fsPath).catch(() => ({}))
      : {};
    if (!current()) return [];
    function selected<T>(key: string, projectValue: T | undefined, baseline: T): T {
      const item = config.inspect<T>(key);
      return item?.workspaceFolderLanguageValue ?? item?.workspaceLanguageValue ?? item?.globalLanguageValue
        ?? item?.workspaceFolderValue ?? item?.workspaceValue ?? item?.globalValue ?? projectValue ?? baseline;
    }
    const request: FormatRequest = {
      phpVersion, nativeStyle, phpStorm: project.phpStorm,
      alignArrayArrows: selected('alignArrayArrows', project.alignArrayArrows, false),
      keepChainBreaks: selected('keepChainBreaks', project.keepChainBreaks, true),
      wrapArguments: selected<FormatRequest['wrapArguments']>('wrapArguments', undefined, undefined),
      continuationIndent: selected('continuationIndent', project.continuationIndent, 0),
      source: document.getText(), tabSize: project.tabSize ?? options.tabSize, insertSpaces: project.insertSpaces ?? options.insertSpaces,
      printWidth: selected('printWidth', project.printWidth, 120),
      endOfLine: document.eol === vscode.EndOfLine.CRLF ? 'crlf' : 'lf',
      onType, range: range && { start: document.offsetAt(range.start), end: document.offsetAt(range.end) },
    };
    const edits = await runWorker<GapEdit[]>(request, token, []);
    return current() ? asTextEdits(edits) : [];
  };
  const selector = ['file', 'vscode-remote', 'untitled'].map(scheme => ({ language: 'php', scheme }));
  const legacyExtension = (): vscode.Extension<unknown> | undefined => vscode.extensions.getExtension('junstyle.php-cs-fixer');
  function legacyPunctuation(document: vscode.TextDocument, character: '}' | ';'): boolean {
    const legacy = vscode.workspace.getConfiguration('php-cs-fixer', { uri: document.uri, languageId: 'php' });
    return !legacyExtension() && legacy.get<boolean>(character === '}' ? 'autoFixByBracket' : 'autoFixBySemicolon', false);
  }
  context.subscriptions.push(
    vscode.languages.registerOnTypeFormattingEditProvider(selector, {
      provideOnTypeFormattingEdits(document, position, character, options, token): Promise<vscode.TextEdit[]> {
        if ((character !== '}' && character !== ';') || !legacyPunctuation(document, character)) return Promise.resolve([]);
        return provide(document, options, token, undefined, { offset: document.offsetAt(position), character });
      },
    }, '}', ';'),
    vscode.workspace.onDidChangeTextDocument(event => {
      const editor = vscode.window.activeTextEditor;
      const document = event.document;
      const change = event.contentChanges[0];
      if (!editor || editor.document !== document || document.languageId !== 'php' || event.reason || event.contentChanges.length !== 1
        || !change || change.rangeLength || (change.text !== ';' && change.text !== '}') || !legacyPunctuation(document, change.text)) return;
      const scope = { uri: document.uri, languageId: 'php' };
      if (vscode.workspace.getConfiguration('editor', scope).get('formatOnType')) return;
      const { tabSize, insertSpaces } = editor.options;
      if (typeof tabSize !== 'number' || typeof insertSpaces !== 'boolean') return;
      const version = document.version;
      const offset = change.rangeOffset + 1;
      const cancellation = new vscode.CancellationTokenSource();
      const changed = vscode.workspace.onDidChangeTextDocument(next => {
        if (next.document === document && document.version !== version) cancellation.cancel();
      });
      const focus = vscode.window.onDidChangeActiveTextEditor(active => { if (active !== editor) cancellation.cancel(); });
      void provide(document, { tabSize, insertSpaces }, cancellation.token, undefined, { offset, character: change.text }).then(edits => {
        if (!edits.length || document.version !== version || vscode.window.activeTextEditor !== editor || editor.selections.length !== 1
          || !editor.selection.isEmpty || document.offsetAt(editor.selection.active) !== offset) return;
        return editor.edit(builder => { for (const edit of edits) builder.replace(edit.range, edit.newText); });
      }).catch(() => {}).finally(() => {
        changed.dispose();
        focus.dispose();
        cancellation.dispose();
      });
    }),
    vscode.workspace.onWillSaveTextDocument(event => {
      const document = event.document;
      if (document.languageId !== 'php' || document.isUntitled || !vscode.workspace.getWorkspaceFolder(document.uri)
        || !vscode.workspace.isTrusted || legacyExtension()) return;
      const scope = { uri: document.uri, languageId: document.languageId };
      const legacy = vscode.workspace.getConfiguration('php-cs-fixer', scope);
      const editor = vscode.workspace.getConfiguration('editor', scope);
      // Handle a saved legacy choice when VS Code can no longer dispatch to
      // that extension. Otherwise let the selected formatter handle the save.
      const legacyDefault = editor.get('defaultFormatter') === 'junstyle.php-cs-fixer';
      if (editor.get('formatOnSave') ? !legacyDefault : !legacy.get('onsave')) return;
      const cancel = new vscode.CancellationTokenSource();
      const timeout = setTimeout(() => cancel.cancel(), 1400);
      event.waitUntil(provide(document, { insertSpaces: true, tabSize: 4 }, cancel.token, undefined, undefined, true).finally(() => {
        clearTimeout(timeout);
        cancel.dispose();
      }));
    }),
    vscode.languages.registerDocumentFormattingEditProvider(selector, { provideDocumentFormattingEdits: provide }),
    vscode.languages.registerDocumentRangeFormattingEditProvider(selector, {
      provideDocumentRangeFormattingEdits: (document, range, options, token) => provide(document, options, token, range),
    }),
  );
}
