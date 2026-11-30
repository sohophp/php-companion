import { registerPhpDocActions } from './actions.js';
import { renderDoc, styledType, type DocStyle } from './style.js';
import { parsePhpDocType } from '@php-companion/phpdoc';
import * as vscode from 'vscode';
import type { PhpSyntaxParser } from '@php-companion/parser';
import { inspectTarget, missingTags, syncInsert, type DocTag, type DocTarget } from './authoring.js';
import { t } from '../extension/localize.js';

type ParserFactory = () => Promise<PhpSyntaxParser>;
// Standard, analyzer and framework tag names supported by the built-in editor.
const docTags = [
  'abstract', 'after', 'afterClass', 'api', 'author', 'backupGlobals', 'backupStaticAttributes', 'before', 'beforeClass',
  'category', 'codeCoverageIgnore', 'codeCoverageIgnoreEnd', 'codeCoverageIgnoreStart', 'copyright', 'covers',
  'coversDefaultClass', 'coversNothing', 'dataProvider', 'depends', 'deprecated', 'doesNotPerformAssertions', 'example',
  'extends', 'filesource', 'final', 'global', 'group', 'ignore', 'inheritDoc', 'inherits', 'implements', 'internal', 'large',
  'license', 'link', 'medium', 'method', 'mixin', 'override', 'package', 'param', 'param-out', 'preserveGlobalState',
  'property', 'property-read', 'property-write', 'readonly', 'requires', 'return', 'runInSeparateProcess',
  'runTestsInSeparateProcesses', 'see', 'since', 'small', 'source', 'static', 'subpackage', 'suppress', 'template',
  'template-covariant', 'template-contravariant', 'test', 'testdox', 'testWith', 'throws', 'ticket', 'todo', 'use', 'uses', 'var', 'version',
  ...['param', 'param-out', 'return', 'var', 'assert', 'assert-if-true', 'assert-if-false'].flatMap(tag => ['phpstan-' + tag, 'psalm-' + tag]),
  ...['suppress', 'ignore-nullable-return', 'ignore-falsable-return', 'seal-properties', 'internal', 'readonly',
    'mutation-free', 'external-mutation-free', 'immutable', 'pure'].map(tag => 'psalm-' + tag),
  ...['suppress', 'suppress-current-line', 'suppress-next-line', 'file-suppress', 'assert', 'assert-true-condition',
    'assert-false-condition', 'closure-scope', 'read-only', 'write-only', 'pure', 'phan-output-reference',
    'phan-ignore-reference', 'var', 'param', 'return', 'method'].map(tag => 'phan-' + tag),
];

function relevantTag(label: string, target: DocTarget): boolean {
  if (target.kind === 'comment') return true;
  const kind = label.replace(/^(?:phpstan|psalm|phan)-/u, '');
  const callable = target.kind === 'function_definition' || target.kind === 'method_declaration';
  if (['param', 'param-out', 'return', 'throws'].includes(kind)) return callable;
  if (['property', 'property-read', 'property-write', 'method', 'mixin'].includes(kind)) {
    return ['class_declaration', 'interface_declaration', 'trait_declaration', 'enum_declaration'].includes(target.kind);
  }
  return true;
}

function appendTag(snippet: vscode.SnippetString, tag: DocTag, label: string, target: DocTarget, style: DocStyle): void {
  snippet.appendText('@' + label + ' ');
  const type = tag.type ? styledType(tag.type, target, style) : style.defaultType ?? 'mixed';
  if (tag.type && !style.editableTypes) snippet.appendText(type);
  else snippet.appendPlaceholder(type);
  if (tag.variable) snippet.appendText(' ' + (tag.variadic ? '...' : '') + tag.variable);
}

const bareTags = new Set(['abstract', 'after', 'afterClass', 'api', 'before', 'beforeClass', 'codeCoverageIgnore',
  'codeCoverageIgnoreEnd', 'codeCoverageIgnoreStart', 'coversNothing', 'doesNotPerformAssertions', 'filesource',
  'final', 'global', 'inheritDoc', 'internal', 'large', 'medium', 'override', 'preserveGlobalState', 'readonly',
  'runInSeparateProcess', 'runTestsInSeparateProcesses', 'small', 'static', 'test', 'ignore-nullable-return',
  'ignore-falsable-return', 'seal-properties', 'mutation-free', 'external-mutation-free', 'immutable', 'pure', 'read-only', 'write-only']);
const tagFields: Record<string, string[]> = {
  backupGlobals: ['switch'], backupStaticAttributes: ['switch'], category: ['description'], covers: ['ClassName::method'],
  coversDefaultClass: ['ClassName'], dataProvider: ['methodName'], depends: ['methodName'], copyright: ['Year', 'Name'],
  deprecated: ['version'], example: ['location', 'description'], group: ['group'], inherits: [], license: ['MIT'],
  link: ['https://example.com'], method: ['mixed', 'methodName()'], mixin: ['ClassName'], package: ['package'],
  requires: ['requirement'], see: ['ClassName::method'], since: ['1.0'], source: ['location', 'description'],
  subpackage: ['category'], suppress: ['IssueName'], 'suppress-current-line': ['IssueName'], 'suppress-next-line': ['IssueName'],
  'file-suppress': ['IssueName'], 'closure-scope': ['ClassName'], testdox: ['description'], testWith: ['[values]'],
  ticket: ['ticket'], todo: ['description'], uses: ['ClassName::method', 'description'], version: ['1.0'],
  assert: ['type', '$variable'], 'assert-if-true': ['type', '$variable'], 'assert-if-false': ['type', '$variable'],
  'assert-true-condition': ['type', '$variable'], 'assert-false-condition': ['type', '$variable'],
};

function tagSnippet(label: string, missing: DocTag[], target: DocTarget, style: DocStyle): vscode.SnippetString {
  const snippet = new vscode.SnippetString();
  const kind = label.replace(/^(?:phpstan|psalm|phan)-/u, '');
  const signatureTag = missing.find(tag => tag.kind === kind);
  if (signatureTag) {
    appendTag(snippet, signatureTag, label, target, style);
    return snippet;
  }
  snippet.appendText('@' + label);
  if (bareTags.has(kind)) return snippet;
  if (kind === 'author') return snippet.appendText(' ').appendPlaceholder(style.author?.name ?? 'Name')
    .appendText(' <').appendPlaceholder(style.author?.email ?? 'email@email.com').appendText('>');
  if (['param', 'param-out', 'phan-output-reference', 'phan-ignore-reference', 'property', 'property-read', 'property-write'].includes(kind)) {
    return snippet.appendText(' ').appendPlaceholder(style.defaultType ?? 'mixed').appendText(' $').appendPlaceholder('name');
  }
  const fields = kind === 'throws' ? ['\\Throwable', '']
    : kind.startsWith('template') ? ['T']
      : ['return', 'var'].includes(kind) ? [style.defaultType ?? 'mixed'] : tagFields[kind] ?? [''];
  for (const field of fields) snippet.appendText(' ').appendPlaceholder(field);
  return snippet;
}

function styleFor(document: vscode.TextDocument): DocStyle {
  return vscode.workspace.getConfiguration('phpCompanion.phpDoc', document).get<DocStyle>('style', {});
}

function block(target: DocTarget, style: DocStyle): vscode.SnippetString {
  const snippet = new vscode.SnippetString().appendText('/**');
  const lines = renderDoc(target, style);
  const highest = Math.max(0, ...lines.flatMap(parts => parts.flatMap(part => part.snippet
    ? [...part.text.matchAll(/\$(?:\{)?(\d+)/gu)].map(match => Number(match[1])) : [])));
  let index = highest + 1;
  for (const parts of lines) {
    snippet.appendText(parts.length ? '\n * ' : '\n *');
    for (const part of parts) {
      const text = part.text.replaceAll('*/', '* /');
      if (part.placeholder) snippet.appendPlaceholder(text, index++);
      else if (part.snippet) snippet.value += text.replace(/\$\{###(?=[:}])/gu, () => '${' + index++);
      else snippet.appendText(text);
    }
  }
  return snippet.appendText('\n */');
}

function triggerBlock(document: vscode.TextDocument, line: number, target: DocTarget & { indent: string }, style: DocStyle): vscode.SnippetString {
  const snippet = block(target, style);
  snippet.value = target.indent + snippet.value.replaceAll('\n', '\n' + target.indent);
  if (style.preset === 'phpstorm' && line > 0 && !target.indent
    && document.lineAt(line - 1).text.trim()) snippet.value = '\n' + snippet.value;
  return snippet;
}

function candidate(label: string, value: vscode.SnippetString | string, range: vscode.Range): vscode.CompletionItem {
  const item = new vscode.CompletionItem(label, vscode.CompletionItemKind.Text);
  item.insertText = value;
  item.range = range;
  item.detail = 'SoPHP PHPDoc';
  return item;
}

function lineOffset(source: string, offset: number): number {
  const end = source.indexOf('\n', offset);
  return end < 0 ? source.length : end - Number(source[end - 1] === '\r');
}

function triggerTarget(parser: PhpSyntaxParser, source: string, start: number, end: number, qualify = false): (DocTarget & { indent: string }) | undefined {
  const synthetic = source.slice(0, start) + '/** */' + source.slice(end);
  const target = inspectTarget(parser, synthetic, start + 2, false, qualify);
  if (target?.comment?.start !== start) return;
  // A second trigger immediately above an already documented declaration has no work to do.
  if (source.slice(0, start).trimEnd().endsWith('*/')) {
    const prev = source.slice(0, start).trimEnd().length;
    const existing = inspectTarget(parser, source.slice(0, start) + source.slice(end), prev - 1);
    if (existing?.comment?.end === prev) return;
  }
  const lineStart = synthetic.lastIndexOf('\n', target.start - 1) + 1;
  const indent = /^[\t ]*/u.exec(synthetic.slice(lineStart, target.start))![0];
  return { ...target, indent };
}

export function registerPhpDoc(context: vscode.ExtensionContext, parserFor: ParserFactory): void {
  const selector = ['file', 'untitled', 'vscode-remote'].map(scheme => ({ scheme, language: 'php' }));
  registerPhpDocActions(context, selector, parserFor);
  context.subscriptions.push(vscode.languages.registerCompletionItemProvider(selector, {
    async provideCompletionItems(doc, pos, token) {
      const line = doc.lineAt(pos.line).text;
      const before = line.slice(0, pos.character);
      const opener = /^\s*\/\*\*$/u.test(before) && /^\s*(?:\*?\/)?\s*$/u.test(line.slice(pos.character));
      const tagMatch = /^\s*(?:\/\*\*|\*)\s*(@[\w-]*)$/u.exec(before);
      const paramMatch = /^\s*(?:\/\*\*|\*)\s*@(?:phpstan-|psalm-)?param\s+(.*?)((?:\$[\w\u0080-\u{10FFFF}]*)?)$/u.exec(before);
      if (!opener && !tagMatch && !paramMatch) return;
      if (vscode.extensions.getExtension('neilbrayfield.php-docblocker')) return;
      const version = doc.version;
      const parser = await parserFor();
      if (token.isCancellationRequested || version !== doc.version || doc.isClosed) return;
      const style = styleFor(doc);
      const source = doc.getText();
      const offset = doc.offsetAt(pos);
      if (opener) {
        const start = offset - 3;
        const target = triggerTarget(parser, source, start, lineOffset(source, offset), style.qualifyClassNames);
        if (target) {
          const item = candidate('/**', triggerBlock(doc, pos.line, target, style), doc.lineAt(pos.line).range);
          item.keepWhitespace = true;
          return [item];
        }
        return;
      }
      const target = inspectTarget(parser, source, offset - 1, true, style.qualifyClassNames);
      if (!target?.comment || offset <= target.comment.start || offset > target.comment.end - 2) return;
      if (paramMatch) {
        const dialect = /@(phpstan|psalm)-param\b/u.exec(before)?.[1];
        const missing = missingTags(target, dialect === 'phpstan' || dialect === 'psalm' ? dialect : undefined);
        const [, type, prefix] = paramMatch;
        if (type) {
          const fragment = type.trimEnd();
          const parsed = parsePhpDocType(fragment);
          if (type === fragment || parsed.errors.length || parsed.consumed !== fragment.length) return;
        }
        return missing.filter(tag => tag.variable && tag.variable.startsWith(prefix!)).map(tag => {
          const snippet = new vscode.SnippetString();
          if (!type) {
            if (tag.type) snippet.appendText(styledType(tag.type, target, style));
            else snippet.appendPlaceholder(style.defaultType ?? 'mixed');
            snippet.appendText(' ');
          }
          snippet.appendText((tag.variadic ? '...' : '') + tag.variable!);
          return candidate(tag.variable!, snippet, new vscode.Range(doc.positionAt(offset - prefix!.length), pos));
        });
      }
      const suffix = /^[\w-]*/u.exec(line.slice(pos.character))![0];
      const range = new vscode.Range(doc.positionAt(offset - tagMatch![1]!.length), doc.positionAt(offset + suffix.length));
      const available = { ordinary: missingTags(target), phpstan: missingTags(target, 'phpstan'), psalm: missingTags(target, 'psalm') };
      return docTags.filter(tag => ('@' + tag).toLowerCase().startsWith(tagMatch![1]!.toLowerCase()) && relevantTag(tag, target))
        .map(tag => candidate('@' + tag, tagSnippet(tag, tag.startsWith('phpstan-') ? available.phpstan
          : tag.startsWith('psalm-') ? available.psalm : available.ordinary, target, style), range));
    },
  }, '*', '@', '$', ' '));

  async function run(sync: boolean, enter = false): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.languageId !== 'php' || !editor.selection.isEmpty) return;
    const doc = editor.document;
    const version = doc.version;
    const pos = editor.selection.active;
    const parser = await parserFor();
    if (version !== doc.version || vscode.window.activeTextEditor !== editor || !editor.selection.active.isEqual(pos)) return;
    const style = styleFor(doc);
    const source = doc.getText();
    const offset = doc.offsetAt(pos);
    const trigger = /^(\s*)\/\*\*\s*(?:\*?\/)?\s*$/u.exec(doc.lineAt(pos.line).text);
    if (trigger) {
      const start = doc.offsetAt(new vscode.Position(pos.line, trigger[1]!.length));
      const target = triggerTarget(parser, source, start, lineOffset(source, start), style.qualifyClassNames);
      if (target && (!enter || pos.character >= trigger[1]!.length + 3)) {
        if (enter) await vscode.commands.executeCommand('hideSuggestWidget');
        if (doc.version === version && editor.selection.active.isEqual(pos)) {
          await editor.insertSnippet(triggerBlock(doc, pos.line, target, style), doc.lineAt(pos.line).range);
        }
      } else if (enter) await vscode.commands.executeCommand('type', { text: '\n' });
      return;
    }
    if (enter) { await vscode.commands.executeCommand('type', { text: '\n' }); return; }
    const target = inspectTarget(parser, source, offset + (source.slice(offset).match(/^\s*/u)?.[0].length ?? 0), false, style.qualifyClassNames);
    if (!target) { void vscode.window.showInformationMessage(t('docTarget')); return; }
    if (sync && target.comment) {
      const edit = syncInsert(target, source, doc.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n', style);
      if (edit) await editor.edit(builder => builder.insert(doc.positionAt(edit.at), edit.text));
      return;
    }
    if (target.comment) { void vscode.window.showInformationMessage(t('docExists')); return; }
    await editor.insertSnippet(block(target, style).appendText('\n'), doc.positionAt(target.start));
  }
  let enterAvailable: boolean | undefined;
  function updateEnterContext(): void {
    const editor = vscode.window.activeTextEditor;
    const eligible = !!editor && editor.document.languageId === 'php' && editor.selections.length === 1
      && editor.selection.isEmpty && !vscode.extensions.getExtension('neilbrayfield.php-docblocker')
      && ((): boolean => {
        const position = editor.selection.active;
        const line = editor.document.lineAt(position.line).text;
        const opener = /^(\s*)\/\*\*\s*(?:\*?\/)?\s*$/u.exec(line);
        return !!opener && position.character >= opener[1]!.length + 3;
      })();
    if (eligible === enterAvailable) return;
    enterAvailable = eligible;
    void vscode.commands.executeCommand('setContext', 'phpCompanion.phpDocEnterAvailable', eligible);
  }
  context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(updateEnterContext),
    vscode.window.onDidChangeTextEditorSelection(updateEnterContext), vscode.extensions.onDidChange(updateEnterContext));
  updateEnterContext();
  context.subscriptions.push(vscode.commands.registerCommand('phpCompanion.generatePhpDoc', () => run(false)),
    vscode.commands.registerCommand('phpCompanion.syncPhpDoc', () => run(true)),
    vscode.commands.registerCommand('phpCompanion.phpDocEnter', () => run(false, true)));
}
