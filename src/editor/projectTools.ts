import * as vscode from 'vscode';
import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { discoverComposerRoots, findComposerRoot, loadComposerProject, projectAutoloadPaths, type ComposerProject } from '../composer/project.js';
import { composerScriptNames, resolveComposerScript } from '../composer/scriptTasks.js';
import { resolveProjectRuntime } from '../php-version/projectRuntime.js';
import type { PhpVersionSetting } from '../php-version/types.js';
import { findTestProject, type TestFramework } from '../testing/projectTests.js';
import { t } from '../extension/localize.js';
import { analysePhpStan, projectPhpStanExecutable } from './phpStanCore.js';

const taskType = 'sophp-composer';
export interface ProjectScope { folder: vscode.WorkspaceFolder; uri: vscode.Uri; path: string }
interface ComposerTaskDefinition extends vscode.TaskDefinition { script: string; project?: string }
interface ProjectProblems { project: ProjectScope; files: Map<string, [vscode.Uri, vscode.Diagnostic[]]> }

function inside(root: string, path: string): boolean {
  const part = relative(root, path);
  return !isAbsolute(part) && part !== '..' && !part.startsWith('..' + sep);
}

function scope(folder: vscode.WorkspaceFolder, path: string): ProjectScope {
  return { folder, path, uri: folder.uri.with({ path: vscode.Uri.file(path).path }) };
}

function config(project: ProjectScope): vscode.WorkspaceConfiguration {
  return vscode.workspace.getConfiguration('phpCompanion', { uri: project.uri, languageId: 'php' });
}

export function projectRuntime(project: ProjectScope, composer?: ComposerProject): ReturnType<typeof resolveProjectRuntime> {
  const settings = config(project);
  return resolveProjectRuntime(project.path, settings.get<PhpVersionSetting>('phpVersion', 'auto'),
    settings.get<string | null>('phpExecutablePath') ?? undefined, composer);
}

export async function projectScopes(fallback: boolean, token?: vscode.CancellationToken): Promise<ProjectScope[]> {
  const projects: ProjectScope[] = [];
  for (const folder of vscode.workspace.workspaceFolders ?? []) {
    if (token?.isCancellationRequested) return [];
    if (!['file', 'vscode-remote'].includes(folder.uri.scheme)) continue;
    const { roots } = await discoverComposerRoots(folder.uri.fsPath, { shouldContinue: () => !token?.isCancellationRequested });
    if (fallback && !roots.length) roots.push(folder.uri.fsPath);
    for (const root of roots) {
      const project = scope(folder, root);
      if (vscode.workspace.getWorkspaceFolder(project.uri)?.uri.toString() === folder.uri.toString()) projects.push(project);
    }
  }
  return projects;
}

async function chooseProject(resource?: vscode.Uri): Promise<ProjectScope | undefined> {
  const uri = resource ?? vscode.window.activeTextEditor?.document.uri;
  const folder = uri && vscode.workspace.getWorkspaceFolder(uri);
  if (uri && folder && ['file', 'vscode-remote'].includes(uri.scheme)) {
    const root = await findComposerRoot(uri.fsPath, folder.uri.fsPath);
    return scope(folder, root ?? folder.uri.fsPath);
  }
  if (!vscode.workspace.workspaceFolders?.length) {
    void vscode.window.showWarningMessage(t('checkOpenWorkspace'));
    return;
  }
  const projects = await projectScopes(true);
  if (projects.length === 1) return projects[0];
  return (await vscode.window.showQuickPick(projects.map(project => ({
    project, label: project.folder.name + (project.path === project.folder.uri.fsPath ? '' : '/' + relative(project.folder.uri.fsPath, project.path)),
    description: project.path,
  })), { placeHolder: t('projectToolsChoose') }))?.project;
}

async function phpStanPaths(project: ProjectScope, composer?: ComposerProject, resource?: vscode.Uri): Promise<string[]> {
  const configNames = ['phpstan.neon', 'phpstan.neon.dist', 'phpstan.dist.neon'];
  const configured = await Promise.all(configNames.flatMap(name => [name, '.' + name]).map(name =>
    stat(join(project.path, name)).catch(() => undefined)));
  if (configured.some(file => file?.isFile())) return [];
  const vendor = composer?.vendorDirectory ?? join(project.path, 'vendor');
  const paths = [...new Set([...(composer ? projectAutoloadPaths(composer) : []), join(project.path, 'src'), join(project.path, 'app')])]
    .filter(path => path !== project.path && inside(project.path, path) && !inside(vendor, path));
  const uri = resource ?? vscode.window.activeTextEditor?.document.uri;
  if (uri && ['file', 'vscode-remote'].includes(uri.scheme) && /\.php$/iu.test(uri.fsPath) && inside(project.path, uri.fsPath)
    && !inside(vendor, uri.fsPath) && !paths.some(path => inside(path, uri.fsPath))) paths.push(uri.fsPath);
  const stats = await Promise.all(paths.map(path => stat(path).catch(() => undefined)));
  return paths.filter((_, index) => stats[index]?.isDirectory() || stats[index]?.isFile());
}

async function composerTaskRuntime(project: ProjectScope): Promise<{ php: string; composer: string } | undefined> {
  const composer = await resolveComposerScript(project.path, config(project).get<string>('composer.executable'));
  if (!composer) return;
  const { executable } = await projectRuntime(project);
  return { php: executable.path, composer };
}

function makeComposerTask(project: ProjectScope, definition: ComposerTaskDefinition, runtime: { php: string; composer: string }): vscode.Task {
  const directory = definition.project ?? '.';
  const name = directory === '.' ? definition.script : definition.script + ' (' + directory + ')';
  const execution = new vscode.ProcessExecution(runtime.php, [runtime.composer, 'run-script', '--', definition.script],
    { cwd: project.path, env: { COMPOSER: join(project.path, 'composer.json') } });
  return new vscode.Task(definition, project.folder, name, 'SoPHP Composer', execution, []);
}

function registerComposerTasks(context: vscode.ExtensionContext, output: vscode.LogOutputChannel): void {
  context.subscriptions.push(vscode.tasks.registerTaskProvider(taskType, {
    async provideTasks(token): Promise<vscode.Task[]> {
      if (!vscode.workspace.isTrusted) return [];
      const tasks: vscode.Task[] = [];
      for (const project of await projectScopes(false, token)) {
        if (token.isCancellationRequested) return [];
        const scripts = await composerScriptNames(project.path);
        if (!scripts.length) continue;
        try {
          const runtime = await composerTaskRuntime(project);
          if (!runtime || token.isCancellationRequested) continue;
          const directory = relative(project.folder.uri.fsPath, project.path).split(sep).join('/') || '.';
          for (const script of scripts) tasks.push(makeComposerTask(project, { type: taskType, script, project: directory }, runtime));
        } catch (error) { output.debug(String(error)); }
      }
      return tasks;
    },
    async resolveTask(task, token): Promise<vscode.Task | undefined> {
      if (!vscode.workspace.isTrusted || token.isCancellationRequested) return;
      const folder = typeof task.scope === 'object' ? task.scope : vscode.workspace.workspaceFolders?.length === 1
        ? vscode.workspace.workspaceFolders[0] : undefined;
      const { script, project: directory = '.' } = task.definition;
      if (!folder || !['file', 'vscode-remote'].includes(folder.uri.scheme) || typeof directory !== 'string'
        || isAbsolute(directory) || typeof script !== 'string') return;
      const path = resolve(folder.uri.fsPath, directory);
      if (!inside(folder.uri.fsPath, path) || !(await composerScriptNames(path)).includes(script)) return;
      const project = scope(folder, path);
      try {
        const runtime = await composerTaskRuntime(project);
        if (runtime && !token.isCancellationRequested) return makeComposerTask(project, task.definition as ComposerTaskDefinition, runtime);
      } catch (error) { output.debug(String(error)); }
    },
  }));
}

async function showProjectTools(resource?: vscode.Uri): Promise<void> {
  if (!vscode.workspace.isTrusted) { void vscode.window.showWarningMessage(t('checkTrustedWorkspace')); return; }
  const project = await chooseProject(resource);
  if (!project) return;
  const settings = config(project);
  const framework = settings.get<TestFramework | 'auto'>('testing.framework', 'auto');
  const composer = await loadComposerProject(project.path);
  const [php, manager, tests, stan] = await Promise.all([
    projectRuntime(project, composer).catch((error: unknown) => String(error)),
    resolveComposerScript(project.path, settings.get<string>('composer.executable')),
    findTestProject(project.path, project.path, framework === 'auto' ? undefined : framework,
      settings.get<string>('testing.executable') || undefined, settings.get<string>('testing.configuration') || undefined)
      .catch((error: unknown) => String(error)),
    projectPhpStanExecutable(project.path, composer?.binDirectory),
  ]);
  const missing = t('projectToolMissing');
  const configuredComposer = settings.get<string>('composer.executable');
  const lines = [t('projectToolsTitle'), project.path, '',
    ...(typeof php === 'string' ? [t('projectToolPhpCli', php)] : [
      t('projectToolPhpTarget', php.resolution.target + ' · ' + php.resolution.sourceDetail),
      t('projectToolPhpCli', php.executable.path + ' · ' + php.executable.version),
    ]),
    'Composer · ' + (manager ?? (configuredComposer ? missing + ' · ' + configuredComposer : missing)),
    t('projectToolTests', typeof tests === 'string' ? tests : tests ? tests.framework + ' · ' + tests.executable : missing),
    'PHPStan · ' + (stan ?? missing)];
  await vscode.window.showTextDocument(await vscode.workspace.openTextDocument({ content: lines.join('\n') }), { preview: true });
}

export function registerProjectTools(context: vscode.ExtensionContext, output: vscode.LogOutputChannel): void {
  registerComposerTasks(context, output);
  const collection = vscode.languages.createDiagnosticCollection('phpstan');
  const reports = new Map<string, ProjectProblems>();
  const running = new Map<string, { project: ProjectScope; abort: AbortController }>();

  function publish(affected: Iterable<[vscode.Uri, vscode.Diagnostic[]]>): void {
    const ordered = [...reports.values()].sort((a, b) => b.project.path.length - a.project.path.length);
    const unique = new Map(Array.from(affected, ([uri]) => [uri.toString(), uri]));
    const entries: Array<[vscode.Uri, vscode.Diagnostic[] | undefined]> = [];
    for (const [id, uri] of unique) {
      const folder = vscode.workspace.getWorkspaceFolder(uri)?.uri.toString();
      const owner = ordered.find(report => report.project.folder.uri.toString() === folder && inside(report.project.path, uri.fsPath));
      entries.push([uri, owner?.files.get(id)?.[1]]);
    }
    collection.set(entries);
  }

  async function run(resource?: vscode.Uri): Promise<void> {
    if (!vscode.workspace.isTrusted) { void vscode.window.showWarningMessage(t('checkTrustedWorkspace')); return; }
    const project = await chooseProject(resource);
    if (!project) return;
    const key = project.uri.toString();
    running.get(key)?.abort.abort();
    const abort = new AbortController();
    running.set(key, { project, abort });
    try {
      const completed = await vscode.window.withProgress({
        title: t('phpStanProgress', project.folder.name), location: vscode.ProgressLocation.Notification, cancellable: true,
      }, async (_progress, token) => {
        const cancelled = token.onCancellationRequested(() => abort.abort());
        if (token.isCancellationRequested) abort.abort();
        try {
          const composer = await loadComposerProject(project.path);
          const executable = await projectPhpStanExecutable(project.path, composer?.binDirectory);
          if (!executable) throw new Error(t('phpStanMissing', project.path));
          const { executable: php } = await projectRuntime(project, composer);
          const paths = await phpStanPaths(project, composer, resource);
          return await analysePhpStan(project.path, php.path, executable, paths, abort.signal);
        } finally { cancelled.dispose(); }
      });
      if (completed.errors.length) throw new Error(completed.errors.join('\n'));
      const physicalRoot = await realpath(project.path).catch(() => project.path);
      if (abort.signal.aborted || running.get(key)?.abort !== abort) return;
      const files: ProjectProblems['files'] = new Map();
      for (const [path, messages] of completed.files) {
        const editorPath = inside(project.path, path) ? path
          : inside(physicalRoot, path) ? join(project.path, relative(physicalRoot, path)) : undefined;
        if (!editorPath) continue;
        const uri = scope(project.folder, editorPath).uri;
        if (vscode.workspace.getWorkspaceFolder(uri)?.uri.toString() !== project.folder.uri.toString()) continue;
        const diagnostics = messages.map(issue => {
          const value = new vscode.Diagnostic(new vscode.Range(issue.line, 0, issue.line, 0), issue.message, vscode.DiagnosticSeverity.Error);
          value.source = 'PHPStan';
          value.code = issue.identifier;
          return value;
        });
        files.set(uri.toString(), [uri, diagnostics]);
      }
      const previous = reports.get(key);
      reports.set(key, { project, files });
      publish([...files.values(), ...(previous?.files.values() ?? []),
        ...[...reports.values()].filter(report => inside(report.project.path, project.path))
          .flatMap(report => [...report.files.values()].filter(([uri]) => inside(project.path, uri.fsPath)))]);
      const count = [...files.values()].reduce((sum, [, diagnostics]) => sum + diagnostics.length, 0);
      void vscode.window.showInformationMessage(t('phpStanCompleted', String(count)));
    } catch (error) {
      if (!abort.signal.aborted) {
        const message = error instanceof Error ? error.message : String(error);
        output.error(message);
        void vscode.window.showErrorMessage(t('phpStanFailed', message.split('\n')[0]!));
      }
    } finally { if (running.get(key)?.abort === abort) running.delete(key); }
  }

  context.subscriptions.push(collection,
    vscode.commands.registerCommand('phpCompanion.runPhpStan', run),
    vscode.commands.registerCommand('phpCompanion.showProjectTools', showProjectTools),
    vscode.workspace.onDidChangeWorkspaceFolders(event => {
      const removed = new Set(event.removed.map(folder => folder.uri.toString()));
      for (const entry of running.values()) if (removed.has(entry.project.folder.uri.toString())) entry.abort.abort();
      const affected: Array<[vscode.Uri, vscode.Diagnostic[]]> = [];
      for (const [key, reportsForProject] of reports) if (removed.has(reportsForProject.project.folder.uri.toString())) {
        reports.delete(key);
        affected.push(...reportsForProject.files.values());
      }
      publish(affected);
    }),
    { dispose: () => { for (const entry of running.values()) entry.abort.abort(); } });
}
