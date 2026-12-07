import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import * as vscode from 'vscode';
import { PhpSyntaxParser } from '@php-companion/parser';
import type { Node as SyntaxNode } from 'web-tree-sitter';
import { t } from '../extension/localize.js';
import { launchTestDebug } from './debug.js';
import type { PhpVersionSetting } from '../php-version/types.js';
import { exactTestFilter, findTestProject, listProjectTests, matchesTestResult, pestTestIdentifier, projectTestPaths,
  runProjectTests, testDataset, testPhpExecutable, type TestCaseResult, type TestDataset, type TestDeclaration, type TestFramework,
  type TestProject } from './projectTests.js';

interface ProjectState { project: TestProject; php: string; testPaths: string[] }
interface TestNode extends ProjectState { file?: string; declaration?: TestDeclaration; dataset?: TestDataset }

function resultMessage(result: TestCaseResult, fallback: vscode.Uri): vscode.TestMessage {
  const text = result.message?.trim() || result.name;
  const message = result.comparison ? vscode.TestMessage.diff(text, result.comparison.expected, result.comparison.actual)
    : new vscode.TestMessage(text);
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
  const latestDatasetRun = new WeakMap<vscode.TestItem, number>();
  let nextRun = 0;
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
      const files = new Map<string, { item: vscode.TestItem; ranges: Map<string, vscode.Range>; tests: Map<string, vscode.TestItem> }>();
      for (const declaration of tests) {
        const file = declaration.file;
        const uri = vscode.Uri.file(file);
        let fileNode = files.get(file);
        if (!fileNode) {
          const item = suite.children.get(uri.toString()) ?? controller.createTestItem(uri.toString(), relative(project.root, file), uri);
          nodes.set(item, { ...state, file });
          fileNode = { item, ranges: await locations(uri), tests: new Map() };
          files.set(file, fileNode);
        }
        const label = declaration.pest ? declaration.name.slice('__pest_evaluable_'.length).replace(/__|_/gu,
          part => part === '__' ? '_' : ' ') : declaration.name;
        const id = (declaration.className ?? '') + '::' + declaration.name;
        if (fileNode.tests.has(id)) continue;
        const test = fileNode.item.children.get(id) ?? controller.createTestItem(id, label, uri);
        const key = declaration.pest ? declaration.name : (declaration.className?.split('\\').at(-1) ?? '') + '::' + declaration.name;
        test.range = fileNode.ranges.get(key) ?? (declaration.line && declaration.line > 0
          ? new vscode.Range(declaration.line - 1, 0, declaration.line - 1, 0) : undefined);
        nodes.set(test, { ...state, file, declaration });
        for (const [, child] of test.children) {
          const dataset = nodes.get(child)?.dataset;
          if (dataset) nodes.set(child, { ...state, file, declaration, dataset });
        }
        fileNode.tests.set(id, test);
      }
      for (const file of files.values()) file.item.children.replace([...file.tests.values()]);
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

  const coverageDetails = new WeakMap<vscode.FileCoverage, vscode.StatementCoverage[]>();

  function attached(item: vscode.TestItem): boolean {
    for (let current: vscode.TestItem | undefined = item; current; current = current.parent) {
      if ((current.parent?.children ?? controller.items).get(current.id) !== current) return false;
    }
    return true;
  }

  function reportRunState(run: vscode.TestRun, test: vscode.TestItem, matches: TestCaseResult[], exitCode: number): void {
    const issues = matches.filter(item => item.outcome === 'failed' || item.outcome === 'errored');
    if (issues.length) {
      const messages = issues.map(item => resultMessage(item, test.uri!));
      if (issues.some(item => item.outcome === 'errored')) run.errored(test, messages);
      else run.failed(test, messages);
    } else if (matches.some(item => item.outcome === 'passed')) {
      run.passed(test, matches.reduce((sum, item) => sum + (item.durationMs ?? 0), 0));
    } else if (matches.length || !exitCode) run.skipped(test);
    else run.errored(test, new vscode.TestMessage(`Test runner exited with status ${exitCode}. See test output.`));
  }

  function reportDatasets(run: vscode.TestRun, test: vscode.TestItem, state: TestNode, matches: TestCaseResult[], sequence: number): boolean {
    if (!state.declaration || state.dataset || !matches.length) return false;
    const data = new Map<string, { dataset: TestDataset; result: TestCaseResult }>();
    for (const result of matches) {
      const dataset = testDataset(state.declaration, result);
      if (!dataset || data.has(dataset.name)) {
        if (latestDatasetRun.get(test) === sequence) test.children.replace([]);
        return false;
      }
      data.set(dataset.name, { dataset, result });
    }
    const canUpdate = latestDatasetRun.get(test) === sequence;
    if (!canUpdate && [...data.keys()].some(id => !test.children.get(id))) return false;
    const children: Array<{ child: vscode.TestItem; result: TestCaseResult }> = [];
    for (const { dataset, result } of data.values()) {
      const child = test.children.get(dataset.name) ?? controller.createTestItem(dataset.name, dataset.label, test.uri);
      if (canUpdate) nodes.set(child, { ...state, dataset });
      children.push({ child, result });
    }
    if (canUpdate) test.children.replace(children.map(({ child }) => child));
    for (const { child, result } of children) {
      run.started(child);
      reportRunState(run, child, [result], 0);
    }
    // The native results tree computes the parent's failure from its children.
    // Recording the failure on the parent would also rerun all passing datasets.
    if (matches.every(item => item.outcome === 'skipped')) run.skipped(test);
    else run.passed(test);
    return true;
  }

  async function runTests(request: vscode.TestRunRequest, token: vscode.CancellationToken,
    mode: 'run' | 'debug' | 'coverage' = 'run'): Promise<void> {
    if (!vscode.workspace.isTrusted) return;
    if (refreshing) await refreshing;
    if (!discovered) await refresh();
    if (token.isCancellationRequested) return;
    const run = controller.createTestRun(request);
    const sequence = ++nextRun;
    const abort = new AbortController();
    const cancel = token.onCancellationRequested(() => abort.abort());
    if (token.isCancellationRequested) abort.abort();
    const excluded = new Set(request.exclude?.filter(attached));
    const coveredFiles = new Map<string, Map<number, number>>();
    const missingCoverage = new Set<string>();
    const selected = new Set(request.include?.filter(attached) ?? Array.from(controller.items, ([, item]) => item));
    const split = new Set<vscode.TestItem>();
    for (const item of excluded) for (let parent = item.parent; parent; parent = parent.parent) split.add(parent);
    function batchesFor(item: vscode.TestItem): vscode.TestItem[] {
      if (excluded.has(item)) return [];
      if (!split.has(item)) return [item];
      return Array.from(item.children, ([, child]) => batchesFor(child)).flat();
    }
    function resultTargets(item: vscode.TestItem): vscode.TestItem[] {
      if (nodes.get(item)?.declaration || !item.children.size) return [item];
      return Array.from(item.children, ([, child]) => resultTargets(child)).flat();
    }
    const items = [...selected].filter(item => {
      for (let parent = item.parent; parent; parent = parent.parent) if (selected.has(parent) || excluded.has(parent)) return false;
      return !excluded.has(item);
    });
    try {
      for (const item of items) {
        for (const batch of batchesFor(item)) {
          if (abort.signal.aborted) break;
          const target = nodes.get(batch);
          if (!target || !attached(batch) || !folderFor(target.project.root)) continue;
          const tests = resultTargets(batch);
          for (const test of tests) {
            const state = nodes.get(test);
            if (state?.declaration && !state.dataset) latestDatasetRun.set(test, sequence);
            run.started(test);
          }
          try {
            if (target.file && !await Promise.resolve(vscode.workspace.fs.stat(vscode.Uri.file(target.file))).catch((error: unknown) => {
              if (error instanceof vscode.FileSystemError && error.code === 'FileNotFound') return undefined;
              throw error;
            })) {
              for (const test of tests) run.skipped(test);
              continue;
            }
            const result = await runProjectTests(target.project, target.php, {
              file: target.file, filter: target.dataset?.filter ?? (target.declaration && exactTestFilter(target.declaration)),
            }, { signal: abort.signal, coverage: mode === 'coverage', comparisons: true,
              output: chunk => run.appendOutput(chunk.replace(/\r?\n/gu, '\r\n')),
              launch: mode === 'debug' ? (command, args): Promise<number> => launchTestDebug(folderFor(target.project.root), target.project.root,
                command, args, abort.signal, chunk => run.appendOutput(chunk.replace(/\r?\n/gu, '\r\n'))) : undefined });
            if (mode === 'coverage' && !result.cancelled && !result.coverage?.length) missingCoverage.add(target.project.root);
            for (const entry of result.coverage ?? []) {
              if (abort.signal.aborted) break;
              const lines = coveredFiles.get(entry.file) ?? new Map<number, number>();
              for (const [line, count] of entry.lines) lines.set(line, Math.max(lines.get(line) ?? 0, count));
              coveredFiles.set(entry.file, lines);
            }
            for (const test of tests) {
              const state = nodes.get(test);
              if (!state || result.cancelled || !attached(test)) { run.skipped(test); continue; }
              const { declaration, dataset } = state;
              const matches = declaration ? result.cases.filter(item => matchesTestResult(declaration, item)
                && (!dataset || item.name === dataset.name)) : result.cases;
              if (!reportDatasets(run, test, state, matches, sequence)) reportRunState(run, test, matches, result.exitCode);
              if (dataset && !matches.length && result.report && result.exitCode === 0) {
                test.parent?.children.delete(test.id);
              }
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
      if (!abort.signal.aborted) {
        for (const project of missingCoverage) {
          run.appendOutput(t('testCoverageMissing', project) + '\r\n');
        }
        for (const [file, lines] of coveredFiles) {
          const details = [...lines].sort(([left], [right]) => left - right)
            .map(([line, count]) => new vscode.StatementCoverage(count > 0, new vscode.Position(line - 1, 0)));
          const coverage = new vscode.FileCoverage(vscode.Uri.file(file), {
            covered: details.filter(detail => detail.executed).length, total: details.length,
          });
          coverageDetails.set(coverage, details);
          run.addCoverage(coverage);
        }
      }
    } finally { cancel.dispose(); run.end(); }
  }
  controller.createRunProfile('Run', vscode.TestRunProfileKind.Run, (request, token) => runTests(request, token), true);
  controller.createRunProfile('Debug', vscode.TestRunProfileKind.Debug, (request, token) => runTests(request, token, 'debug'), true);
  const coverage = controller.createRunProfile(t('testCoverage'), vscode.TestRunProfileKind.Coverage,
    (request, token) => runTests(request, token, 'coverage'), true);
  coverage.loadDetailedCoverage = async (_run, file, token): Promise<vscode.StatementCoverage[]> => token.isCancellationRequested ? [] : coverageDetails.get(file) ?? [];
  context.subscriptions.push(controller, output, { dispose: () => { clearTimeout(refreshTimer); discovery.cancel(); discovery.dispose(); void parser?.then(value => value.dispose(), () => {}); } });
}
