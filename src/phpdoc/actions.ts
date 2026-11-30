import * as vscode from 'vscode';
import type { PhpSyntaxParser } from '@php-companion/parser';
import { inspectTarget, repairDoc } from './authoring.js';
import { t } from '../extension/localize.js';
import { forgetRenamePreviewSnapshots, openRenamePreviewSnapshot } from '../refactor/renamePreview.js';

interface Plan {
  uri: vscode.Uri;
  version: number;
  start: number;
  end: number;
  text: string;
  title: string;
}

export function registerPhpDocActions(context: vscode.ExtensionContext, selector: vscode.DocumentSelector,
  parserFor: () => Promise<PhpSyntaxParser>): void {
  context.subscriptions.push(vscode.languages.registerCodeActionsProvider(selector, {
    async provideCodeActions(doc, selection, actionContext, token): Promise<vscode.CodeAction[] | undefined> {
      const diagnostic = actionContext.diagnostics.find(item => item.source === 'SoPHP' && item.code === 'php.phpdoc.type-conflict');
      const line = doc.lineAt(selection.start.line).text;
      if (!diagnostic && !/^\s*\*\s*@(?:phpstan-|psalm-)?param\b/u.test(line)) return;
      const version = doc.version;
      const parser = await parserFor();
      if (token.isCancellationRequested || doc.isClosed || doc.version !== version) return;
      const source = doc.getText();
      const conflict = diagnostic ? { start: doc.offsetAt(diagnostic.range.start), end: doc.offsetAt(diagnostic.range.end) } : undefined;
      const selected = conflict?.start ?? doc.offsetAt(selection.start);
      const marker = line.indexOf('@');
      const offset = conflict?.start ?? doc.offsetAt(new vscode.Position(selection.start.line, marker));
      const target = inspectTarget(parser, source, offset);
      const repair = target && repairDoc(target, source, Math.max(selected, offset), conflict);
      if (!repair) return;
      const title = t(repair.remove ? 'docRemoveStale' : 'docFixType');
      const action = new vscode.CodeAction(title, vscode.CodeActionKind.QuickFix);
      action.command = { command: 'phpCompanion.previewPhpDocRepair', title,
        arguments: [{ uri: doc.uri, version, title, ...repair } satisfies Plan] };
      if (diagnostic) action.diagnostics = [diagnostic];
      return [action];
    },
  }, { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }),
  vscode.commands.registerCommand('phpCompanion.previewPhpDocRepair', async (plan: Plan): Promise<void> => {
    const document = vscode.workspace.textDocuments.find(doc => doc.uri.toString() === plan.uri.toString());
    if (!document || document.version !== plan.version) return;
    const source = document.getText();
    const after = source.slice(0, plan.start) + plan.text + source.slice(plan.end);
    const preview = await openRenamePreviewSnapshot(document.uri, after);
    function tabs(): vscode.Tab[] {
      return vscode.window.tabGroups.all.flatMap(group => group.tabs).filter(tab =>
        tab.input instanceof vscode.TabInputTextDiff && tab.input.modified.toString() === preview.uri.toString());
    }
    try {
      await vscode.commands.executeCommand('vscode.diff', document.uri, preview.uri, plan.title, { preview: false });
      if (await vscode.window.showInformationMessage(t('docApplyRepair'), t('apply')) !== t('apply')
        || document.isClosed || document.version !== plan.version || tabs().length !== 1) return;
      const edit = new vscode.WorkspaceEdit();
      edit.replace(document.uri, new vscode.Range(document.positionAt(plan.start), document.positionAt(plan.end)), plan.text);
      await vscode.workspace.applyEdit(edit);
    } finally {
      const opened = tabs();
      if (opened.length) await vscode.window.tabGroups.close(opened);
      forgetRenamePreviewSnapshots([preview.uri.toString()]);
    }
  }));
}
