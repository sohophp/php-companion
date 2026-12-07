import { execFile } from 'node:child_process';
import { isAbsolute } from 'node:path';
import * as vscode from 'vscode';
import { resolveExecutable } from '@php-companion/runtime-probe';
import type { VersionManager } from '../extension/versionManager.js';

export class PhpCliDiagnostics implements vscode.Disposable {
  private readonly collection = vscode.languages.createDiagnosticCollection('sophp-cli');
  private readonly pending = new Map<vscode.TextDocument, { timer: NodeJS.Timeout; controller: AbortController }>();
  private readonly subscriptions: vscode.Disposable[];

  constructor(private readonly versions: VersionManager, private readonly output: vscode.LogOutputChannel,
    private readonly manualSyntaxCheck: (uri: vscode.Uri) => boolean) {
    const refresh = (): void => vscode.workspace.textDocuments.forEach(document => this.schedule(document));
    this.subscriptions = [
      vscode.workspace.onDidOpenTextDocument(document => this.schedule(document)),
      vscode.workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
        if (contentChanges.length) this.schedule(document);
      }),
      vscode.workspace.onDidSaveTextDocument(document => this.schedule(document)),
      vscode.workspace.onDidCloseTextDocument(document => this.cancel(document)),
      vscode.workspace.onDidChangeWorkspaceFolders(refresh),
      vscode.workspace.onDidGrantWorkspaceTrust(refresh),
      vscode.workspace.onDidChangeConfiguration(event => {
        if (event.affectsConfiguration('php.validate')) refresh();
        if (event.affectsConfiguration('phpCompanion.phpVersion') || event.affectsConfiguration('phpCompanion.phpExecutablePath')) {
          for (const document of vscode.workspace.textDocuments) {
            if (vscode.workspace.getWorkspaceFolder(document.uri)) this.cancel(document);
            else this.schedule(document);
          }
        }
      }),
      versions.onDidChangeState(state => {
        for (const document of vscode.workspace.textDocuments) {
          if (versions.stateForUri(document.uri) === state) this.schedule(document);
        }
      }),
    ];
    refresh();
  }

  private schedule(document: vscode.TextDocument): void {
    if (document.languageId !== 'php' || document.isUntitled || !['file', 'vscode-remote'].includes(document.uri.scheme)
      || this.manualSyntaxCheck(document.uri)) return;
    this.cancel(document);
    if (!vscode.workspace.isTrusted) return;
    // The built-in extension reads these settings at window scope.
    const validation = vscode.workspace.getConfiguration('php.validate');
    const enable = validation.inspect<boolean>('enable');
    if (enable?.workspaceValue !== undefined || enable?.globalValue !== undefined || validation.get('enable', false)) return;
    const onType = validation.get<string>('run') === 'onType';
    if (document.isDirty && !onType) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void this.validate(document, controller.signal)
        .catch((error: unknown) => {
          if (!controller.signal.aborted) this.output.warn(`PHP CLI validation failed: ${String(error)}`);
        })
        .finally(() => {
          if (!controller.signal.aborted) this.pending.delete(document);
        });
    }, onType ? 250 : 0);
    this.pending.set(document, { timer, controller });
  }

  private cancel(document: vscode.TextDocument): void {
    const pending = this.pending.get(document);
    if (pending) {
      clearTimeout(pending.timer);
      pending.controller.abort();
      this.pending.delete(document);
    }
    this.collection.delete(document.uri);
  }

  private async validate(document: vscode.TextDocument, signal: AbortSignal): Promise<void> {
    const version = document.version;
    const executable = await syntaxExecutable(document.uri, this.versions);
    if (signal.aborted || document.version !== version || !executable || !isAbsolute(executable)) return;
    const result = await lintPhp(executable, document.getText(), signal);
    if (signal.aborted || document.version !== version || result.kind !== 'syntax') return;
    const line = Math.max(0, Math.min(result.line - 1, document.lineCount - 1));
    const diagnostic = new vscode.Diagnostic(document.lineAt(line).range, result.message, vscode.DiagnosticSeverity.Error);
    diagnostic.source = 'SoPHP CLI';
    this.collection.set(document.uri, [diagnostic]);
  }

  dispose(): void {
    for (const document of this.pending.keys()) this.cancel(document);
    this.subscriptions.forEach(subscription => subscription.dispose());
    this.collection.dispose();
  }
}

type PhpLintResult = { kind: 'success' | 'cancelled' } | { kind: 'syntax'; message: string; line: number }
  | { kind: 'runtime'; message: string };

export function lintPhp(executable: string, source: string, signal: AbortSignal): Promise<PhpLintResult> {
  return new Promise(resolve => {
    const child = execFile(executable, ['-l', '-n', '-d', 'display_errors=stderr', '-d', 'log_errors=0'], {
      signal, timeout: 5_000, windowsHide: true, maxBuffer: 64 * 1024,
    }, (error, _stdout, stderr) => {
      if (signal.aborted) { resolve({ kind: 'cancelled' }); return; }
      if (!error) { resolve({ kind: 'success' }); return; }
      const match = error && /^(?:PHP )?(?:Parse|Fatal) error: (.+) in Standard input code on line (\d+)\s*$/m.exec(stderr);
      resolve(match ? { kind: 'syntax', message: match[1]!, line: Number(match[2]) }
        : { kind: 'runtime', message: stderr.trim() || error.message });
    });
    // PHP can exit before reading all input (for example when it cannot start).
    child.stdin?.on('error', () => {});
    child.stdin?.end(source);
  });
}

export async function syntaxExecutable(uri: vscode.Uri, versions: VersionManager): Promise<string | undefined> {
  const folder = vscode.workspace.getWorkspaceFolder(uri);
  return folder
    ? (await versions.ensureForUri(uri))?.runtime?.path
    : await resolveExecutable(vscode.workspace.getConfiguration('phpCompanion').get<string>('phpExecutablePath')
      || vscode.workspace.getConfiguration('php.validate').get<string>('executablePath') || 'php');
}
