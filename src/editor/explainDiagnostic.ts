import * as vscode from 'vscode';
import type { BuiltinDocumentation } from '../extension/builtinDocumentation.js';
import { t } from '../extension/localize.js';

interface Location {
  uri: string;
  range: { start: vscode.Position; end: vscode.Position };
}

export interface TypeDiagnostic {
  code: string;
  message: string;
  range: Location['range'];
}

export interface TypeDiagnosticExplanation {
  subject: string;
  parameter?: string;
  expectedType: string;
  actualType: string;
  expected?: Location;
  call?: { name: string; usage?: Location; definition?: Location };
}

export async function explainDiagnostic(builtins: BuiltinDocumentation, uri: string, version: number, diagnostic: TypeDiagnostic, evidence?: TypeDiagnosticExplanation): Promise<void> {
  const document = vscode.workspace.textDocuments.find(item => item.uri.toString() === uri);
  if (!evidence || !document || document.version !== version) {
    void vscode.window.showWarningMessage(t('diagnosticOutdated'));
    return;
  }
  const location = (item: Location): vscode.Location => new vscode.Location(vscode.Uri.parse(item.uri),
    new vscode.Range(item.range.start.line, item.range.start.character, item.range.end.line, item.range.end.character));
  const choices: (vscode.QuickPickItem & { location?: Location })[] = [{ label: t('diagnosticCopyMarkdown') }];
  if (evidence.expected) choices.push({ label: t('diagnosticGoExpected'), description: evidence.subject, location: evidence.expected });
  if (evidence.call?.usage) choices.push({ label: t('diagnosticGoCall'), description: evidence.call.name, location: evidence.call.usage });
  if (evidence.call?.definition) choices.push({ label: t('diagnosticGoCallDeclaration'), description: evidence.call.name, location: evidence.call.definition });
  const subject = evidence.parameter ? `${evidence.subject} ($${evidence.parameter})` : evidence.subject;
  const typeDetails = t('diagnosticTypeDetails', evidence.expectedType, evidence.actualType);
  const selected = await vscode.window.showQuickPick(choices, { title: t('diagnosticExplain'), placeHolder: typeDetails });
  if (!selected) return;
  if (document.isClosed || document.version !== version) { void vscode.window.showWarningMessage(t('diagnosticOutdated')); return; }
  if (selected.location) {
    const target = (await builtins.mapReferences([location(selected.location)]))?.[0];
    if (target) await vscode.window.showTextDocument(target.uri, { selection: target.range, preview: true });
    return;
  }
  const inline = (value: string): string => {
    const delimiter = '`'.repeat(1 + Math.max(0, ...(value.match(/`+/g) ?? []).map(run => run.length)));
    return delimiter + ' ' + value.replace(/[\r\n]+/gu, ' ') + ' ' + delimiter;
  };
  const asPath = (item: Location): string => {
    const parsed = vscode.Uri.parse(item.uri);
    return `${parsed.scheme === 'file' || parsed.scheme === 'vscode-remote' ? parsed.fsPath : parsed.toString()}:${item.range.start.line + 1}:${item.range.start.character + 1}`;
  };
  const markdown = [
    `### ${t('diagnosticExplain')}`,
    `- ${inline(diagnostic.code)} · ${inline(asPath({ uri, range: diagnostic.range }))}`,
    `- ${t('diagnosticSubject')} ${inline(subject)}`,
    `- ${t('diagnosticExpected')} ${inline(evidence.expectedType)}`,
    `- ${t('diagnosticActual')} ${inline(evidence.actualType)}`,
    ...(evidence.expected ? [`- ${t('diagnosticGoExpected')} ${inline(asPath(evidence.expected))}`] : []),
    ...(evidence.call ? [`- ${t('diagnosticGoCall')} ${inline(evidence.call.name)}${evidence.call.usage ? ' · ' + inline(asPath(evidence.call.usage)) : ''}`] : []),
    ...(evidence.call?.definition ? [`- ${t('diagnosticGoCallDeclaration')} ${inline(asPath(evidence.call.definition))}`] : []),
    '', inline(diagnostic.message),
  ].join('\n');
  await vscode.env.clipboard.writeText(markdown);
  void vscode.window.showInformationMessage(t('diagnosticCopied'));
}
