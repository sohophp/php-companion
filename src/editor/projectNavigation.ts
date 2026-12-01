import * as vscode from 'vscode';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { stat } from 'node:fs/promises';
import { resolveExecutable } from '@php-companion/runtime-probe';
import type { PhpSyntaxParser } from '@php-companion/parser';
import { findComposerRoot, loadComposerProject, loadGeneratedClassmap, resolvePsr0Class, resolvePsr4Class,
  type ComposerProject } from '../composer/project.js';
import type { VersionManager } from '../extension/versionManager.js';
import { projectTestPaths } from '../testing/projectTests.js';
import { syntaxExecutable } from './phpCliDiagnostics.js';
import { t } from '../extension/localize.js';

function inside(root: string, file: string): boolean {
  const part = relative(root, file);
  return !isAbsolute(part) && part !== '..' && !part.startsWith('..' + sep);
}

async function mappingEvidence(project: ComposerProject, fqcn: string, file: string): Promise<string[]> {
  const evidence: string[] = [];
  for (const unit of [project, ...project.dependencies]) {
    for (const [name, mappings, paths] of [
      ['PSR-4', unit.psr4, resolvePsr4Class], ['PSR-0', unit.psr0, resolvePsr0Class],
    ] as const) for (const mapping of mappings) {
      if (paths(fqcn, [mapping]).includes(file)) evidence.push(`${name} ${mapping.prefix} → ${file} (${unit.root})`);
    }
  }
  const classmap = await loadGeneratedClassmap(project);
  if (classmap.kind === 'complete' && classmap.classes.get(fqcn.toLowerCase()) === file) evidence.push('classmap → ' + file);
  return evidence;
}

export async function showEnvironment(versions: VersionManager, parser: () => Promise<PhpSyntaxParser>): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor || editor.document.languageId !== 'php') return;
  const { uri } = editor.document;
  const position = editor.selection.active;
  const state = await versions.ensureForUri(uri);
  const validation = vscode.workspace.getConfiguration('php.validate');
  const enable = validation.inspect<boolean>('enable');
  const explicit = enable?.workspaceValue ?? enable?.globalValue;
  let cli: string;
  if (!vscode.workspace.isTrusted || explicit === false) cli = t('syntaxDisabled');
  else if (explicit === true || validation.get('enable', false)) {
    const command = validation.get<string>('executablePath') || 'php';
    cli = 'VS Code PHP · ' + (await resolveExecutable(command) ?? command + ' · ' + t('runtimeUnknown'));
  } else cli = await syntaxExecutable(uri, versions) ?? t('runtimeUnknown');
  const first = vscode.workspace.workspaceFolders?.[0];
  const fallback = first ? versions.stateForUri(first.uri)?.resolution : undefined;
  const setting = vscode.workspace.getConfiguration('phpCompanion', first?.uri).get<string>('phpVersion', 'auto');
  const target = state?.resolution ?? fallback;
  const lines = [uri.fsPath, 'PHP · ' + (target ? target.target + ' · ' + target.sourceDetail :
    setting === 'auto' ? '7.2 · SoPHP default' : setting + ' · phpCompanion.phpVersion'),
    'CLI · ' + cli, 'Composer · ' + (state?.projectRoot ?? t('outsideProject'))];
  const definitions = await vscode.commands.executeCommand<(vscode.Location | vscode.LocationLink)[]>(
    'vscode.executeDefinitionProvider', uri, position);
  for (const item of definitions ?? []) {
    const target = 'targetUri' in item ? item.targetUri : item.uri;
    const range = 'targetUri' in item ? item.targetSelectionRange ?? item.targetRange : item.range;
    lines.push(`F12 → ${target.scheme === 'file' ? target.fsPath : target.toString()}:${range.start.line + 1}`);
    if (!['file', 'vscode-remote'].includes(target.scheme)) continue;
    const doc = await vscode.workspace.openTextDocument(target);
    if (doc.languageId !== 'php') continue;
    const parsed = (await parser()).parse(doc.getText());
    try {
      const offset = doc.offsetAt(range.start);
      const decl = parsed.declarations.find(d => d.start <= offset && offset <= d.end);
      if (!decl) continue;
      const root = await findComposerRoot(target.fsPath);
      const projects = [state?.composer];
      if (root && root !== state?.projectRoot) projects.push(await loadComposerProject(root));
      const matches = new Set<string>();
      for (const project of projects) if (project) {
        for (const match of await mappingEvidence(project, decl.fqcn, target.fsPath)) matches.add(match);
      }
      lines.push(...(matches.size ? [...matches] : [t('unknownMapping')]));
    } finally { parsed.tree.delete(); }
  }
  await vscode.window.showTextDocument(await vscode.workspace.openTextDocument({ content: lines.join('\n') }), { preview: true });
}

export async function switchTest(versions: VersionManager): Promise<void> {
  const doc = vscode.window.activeTextEditor?.document;
  if (!doc || doc.languageId !== 'php') return;
  const state = await versions.ensureForUri(doc.uri);
  if (!state) { await vscode.window.showInformationMessage(t('outsideProject')); return; }
  const root = state.projectRoot ?? state.folder.uri.fsPath;
  const file = doc.uri.fsPath;
  const setting = vscode.workspace.getConfiguration('phpCompanion', doc.uri).get<string>('testing.configuration');
  let config = setting ? resolve(root, setting) : undefined;
  if (!config) for (const name of ['phpunit.xml', 'phpunit.xml.dist']) {
    if ((await stat(join(root, name)).catch(() => undefined))?.isFile()) { config = join(root, name); break; }
  }
  const testPaths = await projectTestPaths({ root, config });
  const mappings = state.composer?.psr4 ?? [];
  const tests = [...new Set([...mappings.filter(m => m.development).flatMap(m => m.directories), ...testPaths])];
  const sources = mappings.filter(m => !m.development).flatMap(m => m.directories);
  if (!sources.length) sources.push(join(root, 'src'), root);
  const fromTest = /Test\.php$/i.test(file) && tests.some(path => inside(path, file));
  const name = fromTest ? basename(file).replace(/Test\.php$/i, '.php') : basename(file).replace(/\.php$/i, 'Test.php');
  const targets = fromTest ? sources : tests;
  const fromRoots = fromTest ? tests : sources;
  const found = new Set<string>();
  const targetPaths = [...new Set(targets)].filter(path => inside(root, path));
  const uriFor = (path: string): vscode.Uri => doc.uri.with({ path: vscode.Uri.file(path).path });
  const pattern = '**/' + name.replace(/[?*{}[\]]/g, char => '[' + char + ']');
  for (const target of targetPaths) {
    if (basename(target) === name && (await stat(target).catch(() => undefined))?.isFile()) found.add(target);
    for (const from of fromRoots.filter(path => inside(path, file))) {
      const path = join(target, relative(from, dirname(file)), name);
      if (inside(root, path) && (await stat(path).catch(() => undefined))?.isFile()) found.add(path);
    }
    if (!(await stat(target).catch(() => undefined))?.isDirectory()) continue;
    const candidates = await vscode.workspace.findFiles(new vscode.RelativePattern(uriFor(target), pattern), '**/{vendor,node_modules,.git}/**');
    for (const candidate of candidates) {
      if (basename(candidate.fsPath) === name && candidate.fsPath !== file) found.add(candidate.fsPath);
    }
  }
  if (!found.size) {
    if (fromTest) await vscode.window.showInformationMessage(t('sourceNotFound'));
    else await vscode.commands.executeCommand('phpCompanion.new.test', doc.uri);
    return;
  }
  const paths = [...found].sort();
  const selected = paths.length === 1 ? paths[0] : (await vscode.window.showQuickPick(paths.map(path => ({ label: relative(root, path), path }))))?.path;
  if (selected) await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uriFor(selected)));
}
