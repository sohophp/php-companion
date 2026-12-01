import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import * as vscode from 'vscode';
import { PhpSyntaxParser } from '@php-companion/parser';
import type { Node as SyntaxNode } from 'web-tree-sitter';
import { launchTestDebug } from './debug.js';
import type { PhpVersionSetting } from '../php-version/types.js';
import { exactTestFilter, findTestProject, listProjectTests, pestTestIdentifier, projectTestPaths, runProjectTests, testPhpExecutable,
  type TestCaseResult, type TestDeclaration, type TestFramework, type TestProject } from './projectTests.js';

interface ProjectState { project: TestProject; php: string; testPaths: string[] }
interface TestNode extends ProjectState { file?: string; declaration?: TestDeclaration }

function sameTest(test: TestDeclaration, result: TestCaseResult): boolean {
  if (result.file && vscode.Uri.file(result.file).toString() !== vscode.Uri.file(test.file).toString()) return false;
  if (test.pest) {
    const encoded = pestTestIdentifier(result.name);
    return encoded === test.name || encoded.startsWith(test.name + '_with_');
  }
  if (test.className && result.className && test.className !== result.className) return false;
  return result.name === test.name || result.name.startsWith(test.name + ' with data set ');
}

function resultMessage(result: TestCaseResult, fallback: vscode.Uri): vscode.TestMessage {
  const message = new vscode.TestMessage(result.message?.trim() || result.name);
  const file = result.failureLocation?.file ?? result.file;
  const uri = file ? vscode.Uri.file(file) : fallback;
  const line = Math.max(0, (result.failureLocation?.line ?? result.line ?? 1) - 1);
  message.location = new vscode.Location(uri, new vscode.Position(line, 0));
  return message;
}

function contains(directory: string, file: string): boolean {
  const path = relative(directory, file);
  return !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep);
}

export function registerPhpTests(context: vscode.ExtensionContext): void {
  const controller = vscode.tests.createTestController('sohophp.tests', 'SoPHP');
  const output = vscode.window.createOutputChannel('SoPHP Tests');
  const nodes = new WeakMap<vscode.TestItem, TestNode>();
  const discovery = new vscode.CancellationTokenSource();
  let refreshing: Promise<void> | undefined;
  let discovered = false;
  let refreshTimer: NodeJS.Timeout | undefined;
  const changedFiles = new Set<string>();
  let parser: Promise<PhpSyntaxParser> | undefined;

  async function locations(file: vscode.Uri): Promise<Map<string, vscode.Range>> {
    const ranges = new Map<string, vscode.Range>();
    try {
      if ((await vscode.workspace.fs.stat(file)).size > 1024 * 1024) return ranges;
      const source = new TextDecoder().decode(await vscode.workspace.fs.readFile(file));
      parser ??= PhpSyntaxParser.create({
        coreWasmPath: context.asAbsolutePath('dist/web-tree-sitter.wasm'),
        phpWasmPath: context.asAbsolutePath('dist/tree-sitter-php.wasm'),
      });
      const tree = (await parser).parseTree(source);
      function collect(node: SyntaxNode): void {
        const name = node.childForFieldName('name');
        if (node.type === 'method_declaration' && name) {
          const owner = node.parent?.parent?.childForFieldName('name');
          const { startPosition, endPosition } = node;
          if (owner) ranges.set(owner.text + '::' + name.text, new vscode.Range(startPosition.row, startPosition.column,
            endPosition.row, endPosition.column));
          return;
        }
        if (node.type === 'function_call_expression') {
          const name = node.childForFieldName('function');
          const literal = node.childForFieldName('arguments')?.namedChild(0)?.namedChild(0);
          if (name && ['it', 'test'].includes(name.text) && literal && ['string', 'encapsed_string'].includes(literal.type)) {
            const text = literal.text.slice(1, -1);
            if (!/[\\$]/u.test(text)) {
              const { startPosition, endPosition } = node;
              ranges.set(pestTestIdentifier((name.text === 'it' ? 'it ' : '') + text), new vscode.Range(startPosition.row,
                startPosition.column, endPosition.row, endPosition.column));
            }
          }
        }
        for (const child of node.namedChildren) if (child) collect(child);
      }
      try { collect(tree.rootNode); } finally { tree.delete(); }
    } catch (error) {
      output.appendLine(String(error));
    }
    return ranges;
  }

  async function addProject(state: ProjectState, label: string): Promise<vscode.TestItem> {
    const { project, php } = state;
    const rootUri = vscode.Uri.file(project.root);
    const suite = controller.items.get(rootUri.toString()) ?? controller.createTestItem(rootUri.toString(), label, rootUri);
    suite.label = label;
    nodes.set(suite, state);
    const signal = new AbortController();
    const cancellation = discovery.token.onCancellationRequested(() => signal.abort());
    try {
      const tests = await listProjectTests(project, php, { signal: signal.signal, output: chunk => output.append(chunk) });
      const files = new Map<string, { item: vscode.TestItem; ranges: Map<string, vscode.Range>; tests: vscode.TestItem[] }>();
      for (const declaration of tests) {
        const file = declaration.file;
        const uri = vscode.Uri.file(file);
        let fileNode = files.get(file);
        if (!fileNode) {
          const item = suite.children.get(uri.toString()) ?? controller.createTestItem(uri.toString(), relative(project.root, file), uri);
          nodes.set(item, { ...state, file });
          fileNode = { item, ranges: await locations(uri), tests: [] };
          files.set(file, fileNode);
        }
        const label = declaration.pest ? declaration.name.slice('__pest_evaluable_'.length).replace(/__|_/gu,
          part => part === '__' ? '_' : ' ') : declaration.name;
        const id = (declaration.className ?? '') + '::' + declaration.name;
        const test = fileNode.item.children.get(id) ?? controller.createTestItem(id, label, uri);
        const key = declaration.pest ? declaration.name : (declaration.className?.split('\\').at(-1) ?? '') + '::' + declaration.name;
        test.range = fileNode.ranges.get(key) ?? (declaration.line && declaration.line > 0
          ? new vscode.Range(declaration.line - 1, 0, declaration.line - 1, 0) : undefined);
        nodes.set(test, { ...state, file, declaration });
        fileNode.tests.push(test);
      }
      for (const file of files.values()) file.item.children.replace(file.tests);
      suite.children.replace([...files.values()].map(file => file.item));
      suite.error = undefined;
    } catch (error) {
      suite.error = error instanceof Error ? error.message : String(error);
    } finally { cancellation.dispose(); }
    return suite;
  }

  async function discover(affected?: Set<string>, rerun?: Set<vscode.TestItem>): Promise<void> {
    if (!vscode.workspace.isTrusted || discovery.token.isCancellationRequested) return;
    const items: vscode.TestItem[] = [];
    for (const folder of vscode.workspace.workspaceFolders ?? []) {
      if (affected && !affected.has(folder.uri.fsPath)) {
        items.push(...Array.from(controller.items, ([, item]) => item)
          .filter(item => item.uri && contains(folder.uri.fsPath, item.uri.fsPath)));
        continue;
      }
      const configs = await vscode.workspace.findFiles(
        new vscode.RelativePattern(folder, '**/{phpunit.xml,phpunit.xml.dist}'),
        '**/{vendor,node_modules,.git}/**', 100, discovery.token);
      const directories = new Set([folder.uri.fsPath, ...configs.map(uri => dirname(uri.fsPath))]);
      const projects = new Set<string>();
      for (const directory of directories) {
        const uri = vscode.Uri.file(directory);
        const language = vscode.workspace.getConfiguration('phpCompanion', { uri, languageId: 'php' });
        const framework = language.get<TestFramework | 'auto'>('testing.framework', 'auto');
        const label = folder.name + (directory === folder.uri.fsPath ? '' : '/' + relative(folder.uri.fsPath, directory));
        try {
          const project = await findTestProject(directory, folder.uri.fsPath, framework === 'auto' ? undefined : framework,
            language.get<string>('testing.executable') || undefined, language.get<string>('testing.configuration') || undefined);
          if (!project || projects.has(project.root) || discovery.token.isCancellationRequested) continue;
          projects.add(project.root);
          const previous = controller.items.get(vscode.Uri.file(project.root).toString());
          if (previous && rerun && !rerun.has(previous) && nodes.get(previous)?.project.config === project.config && !previous.error) {
            items.push(previous);
            continue;
          }
          const php = await testPhpExecutable(project, language.get<PhpVersionSetting>('phpVersion', 'auto'),
            language.get<string>('phpExecutablePath'));
          const testPaths = await projectTestPaths(project).catch(() => []);
          items.push(await addProject({ project, php, testPaths }, label));
        } catch (error) {
          const item = controller.createTestItem(uri.toString(), label, uri);
          item.error = error instanceof Error ? error.message : String(error);
          items.push(item);
        }
      }
    }
    if (!discovery.token.isCancellationRequested) {
      controller.items.replace(items);
      discovered = true;
    }
  }

  const queueRefresh = (operation: () => Promise<void>): Promise<void> => {
    const next = (refreshing ?? Promise.resolve()).catch(() => {}).then(operation);
    refreshing = next;
    const clear = (): void => { if (refreshing === next) refreshing = undefined; };
    void next.then(clear, clear);
    return next;
  };
  const refresh = (): Promise<void> => queueRefresh(() => discover());
  controller.resolveHandler = (): Promise<void> => refreshing ?? (discovered ? Promise.resolve() : refresh());
  controller.refreshHandler = refresh;

  const folderFor = (path: string): vscode.WorkspaceFolder | undefined => (vscode.workspace.workspaceFolders ?? [])
    .filter(folder => contains(folder.uri.fsPath, path)).sort((a, b) => b.uri.fsPath.length - a.uri.fsPath.length)[0];

  async function refreshChanged(paths: string[]): Promise<void> {
    if (discovery.token.isCancellationRequested || !vscode.workspace.isTrusted) return;
    const topology = new Set<string>();
    const suites = new Set<vscode.TestItem>();
    for (const path of paths) {
      const folder = folderFor(path);
      if (!folder) continue;
      const candidates = Array.from(controller.items, ([, item]) => item)
        .filter(item => item.uri && nodes.has(item) && contains(item.uri.fsPath, path))
        .sort((left, right) => right.uri!.fsPath.length - left.uri!.fsPath.length);
      if (/(?:^|[\\/])(?:phpunit\.xml(?:\.dist)?|composer\.(?:json|lock))$/iu.test(path) || !candidates.length) {
        topology.add(folder.uri.fsPath);
      }
      if (candidates[0]) suites.add(candidates[0]);
    }
    if (topology.size) await discover(topology, suites);
    for (const suite of suites) {
      const folder = suite.uri && folderFor(suite.uri.fsPath);
      if (folder && !topology.has(folder.uri.fsPath)) await addProject(nodes.get(suite)!, suite.label);
    }
  }

  function changed(uri: vscode.Uri, existingOnly = false): void {
    const path = uri.fsPath;
    if (!discovered || /(?:^|[\\/])(?:vendor|node_modules|\.git)[\\/]/u.test(path)) return;
    const id = vscode.Uri.file(path).toString();
    const current = Array.from(controller.items, ([, item]) => item).some(item => {
      const state = nodes.get(item);
      return item.children.get(id) || state?.project.config === path
        || (/\.php$/iu.test(path) && state?.testPaths.some(directory => contains(directory, path)));
    });
    if (!current && (existingOnly || !/(?:Test\.php$|[\\/]tests?[\\/]|(?:phpunit\.xml(?:\.dist)?|composer\.(?:json|lock))$)/iu.test(path))) return;
    changedFiles.add(path);
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      const paths = [...changedFiles];
      changedFiles.clear();
      void queueRefresh(() => refreshChanged(paths)).catch(error => output.appendLine(String(error)));
    }, 350);
  }

  const watcher = vscode.workspace.createFileSystemWatcher('**/*.{php,xml,dist,json,lock}');
  context.subscriptions.push(watcher, watcher.onDidCreate(uri => changed(uri)), watcher.onDidDelete(uri => changed(uri)),
    watcher.onDidChange(uri => changed(uri, !/(?:phpunit\.xml(?:\.dist)?|composer\.(?:json|lock))$/iu.test(uri.fsPath))),
    vscode.workspace.onDidRenameFiles(event => {
      for (const { oldUri, newUri } of event.files) {
        changed(oldUri);
        changed(newUri);
        for (const [, project] of controller.items) for (const [, file] of project.children) {
          if (!file.uri || !contains(oldUri.fsPath, file.uri.fsPath)) continue;
          changed(file.uri);
          changed(vscode.Uri.file(join(newUri.fsPath, relative(oldUri.fsPath, file.uri.fsPath))));
        }
      }
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => { if (discovered) void refresh().catch(error => output.appendLine(String(error))); }),
    vscode.workspace.onDidChangeConfiguration(event => {
      if (discovered && ['phpCompanion.testing', 'phpCompanion.phpVersion', 'phpCompanion.phpExecutablePath'].some(key => event.affectsConfiguration(key))) {
        void refresh().catch(error => output.appendLine(String(error)));
      }
    }));

  async function runTests(request: vscode.TestRunRequest, token: vscode.CancellationToken, debug = false): Promise<void> {
    if (!vscode.workspace.isTrusted) return;
    if (!controller.items.size) await refresh();
    const run = controller.createTestRun(request);
    const abort = new AbortController();
    const cancel = token.onCancellationRequested(() => abort.abort());
    if (token.isCancellationRequested) abort.abort();
    const excluded = new Set(request.exclude);
    const selected = new Set(request.include ?? Array.from(controller.items, ([, item]) => item));
    function collect(item: vscode.TestItem): vscode.TestItem[] {
      if (excluded.has(item)) return [];
      if (!item.children.size) return [item];
      return Array.from(item.children, ([, child]) => collect(child)).flat();
    }
    const items = [...selected].filter(item => {
      for (let parent = item.parent; parent; parent = parent.parent) if (selected.has(parent)) return false;
      return !excluded.has(item);
    });
    try {
      for (const item of items) {
        const state = nodes.get(item);
        if (!state || abort.signal.aborted) continue;
        const descendants = collect(item);
        const batches = excluded.size ? descendants : [item];
        for (const batch of batches) {
          if (abort.signal.aborted) break;
          const target = nodes.get(batch)!;
          const tests = collect(batch);
          for (const test of tests) run.started(test);
          try {
            const result = await runProjectTests(target.project, target.php, {
              file: target.file, filter: target.declaration && exactTestFilter(target.declaration),
            }, { signal: abort.signal,
              output: chunk => run.appendOutput(chunk.replace(/\r?\n/gu, '\r\n')),
              launch: debug ? (command, args): Promise<number> => launchTestDebug(folderFor(target.project.root), target.project.root,
                command, args, abort.signal, chunk => run.appendOutput(chunk.replace(/\r?\n/gu, '\r\n'))) : undefined });
            for (const test of tests) {
              const declaration = nodes.get(test)?.declaration;
              const matches = declaration ? result.cases.filter(item => sameTest(declaration, item)) : result.cases;
              const failures = matches.filter(item => item.outcome === 'failed' || item.outcome === 'errored');
              if (result.cancelled || matches.length && matches.every(item => item.outcome === 'skipped')) run.skipped(test);
              else if (failures.length) run.failed(test, failures.map(item => resultMessage(item, test.uri!)));
              else if (matches.length) run.passed(test, matches.reduce((sum, item) => sum + (item.durationMs ?? 0), 0));
              else if (result.exitCode) run.errored(test, new vscode.TestMessage(`Test runner exited with status ${result.exitCode}. See test output.`));
              else run.skipped(test);
            }
            if (!batch.parent && result.exitCode && !result.cases.some(test => ['failed', 'errored'].includes(test.outcome))) {
              run.errored(batch, new vscode.TestMessage(`Test runner exited with status ${result.exitCode}. See test output.`));
            }
          } catch (error) {
            const message = new vscode.TestMessage(error instanceof Error ? error.message : String(error));
            for (const test of tests) {
              if (abort.signal.aborted) run.skipped(test);
              else run.errored(test, message);
            }
          }
        }
      }
    } finally { cancel.dispose(); run.end(); }
  }
  controller.createRunProfile('Run', vscode.TestRunProfileKind.Run, (request, token) => runTests(request, token), true);
  controller.createRunProfile('Debug', vscode.TestRunProfileKind.Debug, (request, token) => runTests(request, token, true), true);
  context.subscriptions.push(controller, output, { dispose: () => { clearTimeout(refreshTimer); discovery.cancel(); discovery.dispose(); void parser?.then(value => value.dispose(), () => {}); } });
}
