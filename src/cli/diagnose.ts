import { execFile, spawn } from 'node:child_process';
import { realpath, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { CancellationTokenSource, createMessageConnection, StreamMessageReader, StreamMessageWriter } from 'vscode-jsonrpc/node.js';
import { probePhpRuntime } from '@php-companion/runtime-probe';
import { findComposerRoot, loadComposerProject } from '../composer/project.js';
import { phpRuntimePayload } from '../extension/phpRuntimePayload.js';
import { resolvePhpVersion } from '../php-version/resolver.js';
import { SUPPORTED_PHP_VERSIONS, type PhpVersion, type PhpVersionSetting } from '../php-version/types.js';
import { type TestProject, testPhpExecutable } from '../testing/projectTests.js';
import { readPhpInputs, type PhpInput } from './phpInputs.js';
import { gitInputs } from './gitInputs.js';
import { readCliSettings } from './settings.js';

export interface Diagnostic {
  severity?: number;
  code?: string | number;
  source?: string;
  message: string;
  data?: { versionSyntax?: boolean };
  range: { start: { line: number; character: number }; end: { line: number; character: number } };
}

export interface ResolvedCall {
  start: number;
  end: number;
  resolution?: { name: string; builtin: boolean };
}

export interface FileReport {
  uri: string;
  file: string;
  phpVersion: string;
  indexComplete: boolean;
  diagnostics: Diagnostic[];
  calls?: ResolvedCall[];
}

const exec = promisify(execFile);
const severityLabels: Record<number, string> = { 1: 'error', 2: 'warning', 3: 'information', 4: 'hint' };
const help = `Usage: sophp diagnose [--json] [--workspace DIR] [--settings FILE] [--phpstan] (FILE... | --changed | --staged)

Check saved UTF-8 PHP files using the SoPHP language server.
  --json          Write structured results to stdout (positions are zero-based).
  --workspace DIR Workspace folder (default: current directory).
  --settings FILE Include a VS Code user settings file.
  --changed       Check changed and untracked PHP files in the working tree.
  --staged        Check changed PHP blobs from the Git index.
  --no-index      Check only the supplied files and built-in PHP definitions.
  --phpstan       Also run the project's installed PHPStan against the supplied files.
Exit codes: 0 no errors or warnings, 1 diagnostics found, 2 usage or execution error.`;

async function runPhpStan(root: string, files: FileReport[], version: PhpVersionSetting, configuredPhp: string | undefined,
  signal: AbortSignal): Promise<string[]> {
  const groups = new Map<string, FileReport[]>();
  for (const report of files) {
    const directory = await findComposerRoot(report.file, root) ?? root;
    const list = groups.get(directory) ?? [];
    list.push(report);
    groups.set(directory, list);
  }
  const global: string[] = [];
  for (const [cwd, group] of groups) {
    const executable = join(cwd, 'vendor', 'bin', 'phpstan');
    if (!(await stat(executable).catch(() => undefined))?.isFile()) throw new Error(`PHPStan is not installed in ${cwd}.`);
    const project: Pick<TestProject, 'root'> = { root: cwd };
    const php = await testPhpExecutable(project, version, configuredPhp);
    const args = [executable, 'analyse', '--no-progress', '--no-ansi', '--error-format=json', '--', ...group.map(item => item.file)];
    const stdout = (await exec(php, args, { cwd, signal, timeout: 120_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true }).catch(
      (error: NodeJS.ErrnoException & { stdout?: string; stderr?: string }) => {
        if (!error.stdout || Number(error.code) !== 1) throw error;
        return { stdout: error.stdout, stderr: error.stderr };
      })).stdout;
    const report = JSON.parse(stdout) as { errors?: string[]; files?: Record<string, { messages: { message: string; line?: number; identifier?: string }[] }> };
    global.push(...(report.errors ?? []));
    for (const file of group) for (const message of report.files?.[file.file]?.messages ?? []) {
      const position = { line: Math.max(0, (message.line ?? 1) - 1), character: 0 };
      file.diagnostics.push({ source: 'PHPStan', code: message.identifier, message: message.message, severity: 1,
        range: { start: position, end: position } });
    }
  }
  return global;
}

export async function diagnoseCli(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    json: { type: 'boolean' }, workspace: { type: 'string' }, settings: { type: 'string' },
    changed: { type: 'boolean' }, staged: { type: 'boolean' },
    'no-index': { type: 'boolean' }, phpstan: { type: 'boolean' }, help: { type: 'boolean' },
  } });
  if (values.help) { console.log(help); return 0; }
  if (Number(!!positionals.length) + Number(!!values.changed) + Number(!!values.staged) !== 1)
    throw new Error('Choose PHP files, --changed, or --staged.');
  if (values.staged && values.phpstan) throw new Error('PHPStan reads the working tree and cannot check staged blobs.');
  const root = await realpath(resolve(values.workspace ?? '.'));
  const inputs = values.staged || values.changed ? await gitInputs(root, !!values.staged)
    : new Map(positionals.map(path => [path, undefined]));
  const documents = await readPhpInputs(root, inputs);
  const settings = documents.length ? await readCliSettings(root, values.settings) : {};
  const { files, phpstanErrors } = await diagnoseInputs(root, documents, settings, {
    noIndex: values['no-index'], phpstan: values.phpstan,
  });
  if (values.json) console.log(JSON.stringify({ files, phpstanErrors }));
  else {
    for (const item of files) for (const diagnostic of item.diagnostics) {
      const position = diagnostic.range.start;
      console.log(`${item.file}:${position.line + 1}:${position.character + 1} ${severityLabels[diagnostic.severity ?? 1]} ${diagnostic.code ?? ''} ${diagnostic.message}`);
    }
    for (const error of phpstanErrors) console.error(error);
  }
  return files.some(item => item.diagnostics.some(diagnostic => (diagnostic.severity ?? 1) <= 2)) || phpstanErrors.length ? 1 : 0;
}

export async function diagnoseInputs(root: string, documents: readonly PhpInput[], settings: Record<string, unknown>,
  options: { noIndex?: boolean; phpstan?: boolean; target?: PhpVersion; compareCalls?: boolean; includeSyntax?: boolean; signal?: AbortSignal } = {},
): Promise<{ files: FileReport[]; phpstanErrors: string[] }> {
  options.signal?.throwIfAborted();
  if (!documents.length) return { files: [], phpstanErrors: [] };
  const setting = <T>(key: string): T | undefined => settings['phpCompanion.' + key] as T | undefined;
  const version = options.target ?? setting<PhpVersionSetting>('phpVersion') ?? 'auto';
  if (version !== 'auto' && !SUPPORTED_PHP_VERSIONS.includes(version)) throw new Error('Invalid phpCompanion.phpVersion.');
  const configuredExecutable = setting<string>('phpExecutablePath');
  const roots = new Set([root]);
  for (const { file } of documents) {
    const composer = await findComposerRoot(file, root);
    if (composer) roots.add(composer);
  }
  const projects = await Promise.all([...roots].map(async directory => {
    const uri = pathToFileURL(directory).href;
    const composer = await loadComposerProject(directory, setting<boolean>('composer.includeDevAutoload') ?? true);
    const resolution = await resolvePhpVersion({ setting: version, configuredExecutable, composer });
    const target = resolution.target;
    const compact = target.replace('.', '');
    const commands = configuredExecutable ? [configuredExecutable] : resolution.executable ? [resolution.executable.path]
      : ['php', 'php' + compact, 'php' + target];
    const runtimes = options.compareCalls ? [] : await Promise.all(commands.map(command => probePhpRuntime(command)));
    const runtime = options.compareCalls ? undefined : runtimes.find(item => item?.minor === target);
    return { uri, version: target, disabledExtensions: setting<string[]>('disabledExtensions') ?? [],
      runtime: runtime && phpRuntimePayload(runtime) };
  }));

  options.signal?.throwIfAborted();
  const server = spawn(process.execPath, [join(__dirname, 'language-server.js'), '--stdio',
    '--parser-core-wasm', join(__dirname, 'web-tree-sitter.wasm'), '--php-wasm', join(__dirname, 'tree-sitter-php.wasm')],
    { stdio: ['pipe', 'pipe', 'pipe'], env: process.env, windowsHide: true });
  const token = new CancellationTokenSource();
  const signal = new AbortController();
  const cancel = (): void => { token.cancel(); signal.abort(); server.kill(); };
  let stderr = '';
  server.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-8192); });
  let childError: Error | undefined;
  server.on('error', error => { childError = error; });
  const connection = createMessageConnection(new StreamMessageReader(server.stdout), new StreamMessageWriter(server.stdin));
  connection.onError(() => {});
  connection.onClose(() => { connection.dispose(); });
  connection.listen();
  const timer = setTimeout(cancel, 120_000);
  options.signal?.addEventListener('abort', cancel, { once: true });
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  try {
    const rootUri = pathToFileURL(root).href;
    await connection.sendRequest('initialize', {
      processId: process.pid, rootUri, capabilities: {}, workspaceFolders: [{ uri: rootUri, name: root }],
      initializationOptions: {
        cliDiagnostics: true, phpVersion: projects[0]!.version, phpVersions: projects.map(project => ({ uri: project.uri, version: project.version })),
        phpExtensionAvailability: projects, indexingMode: options.compareCalls ? 'experimental' : options.noIndex ? 'off' : setting('indexing.mode') ?? 'experimental',
        indexLimits: { maxFiles: setting('indexing.maxFiles') ?? 10_000,
          maxFileSizeBytes: (setting<number>('indexing.maxFileSizeKb') ?? 512) * 1024,
          maxTotalBytes: (setting<number>('indexing.maxTotalMb') ?? 128) * 1024 * 1024 },
        disabledDiagnosticCodes: options.compareCalls ? undefined : options.includeSyntax
          ? (setting<string[]>('diagnostics.disabledCodes') ?? []).filter(code => code !== 'php.syntax' && code !== 'php.version.unsupported')
          : setting('diagnostics.disabledCodes'),
        diagnosticSeverity: options.compareCalls ? undefined : options.includeSyntax
          ? { ...setting<Record<string, string>>('diagnostics.severity'), 'php.syntax': 'error', 'php.version.unsupported': 'error' }
          : setting('diagnostics.severity'),
      },
    }, token.token);
    await connection.sendNotification('initialized', {});
    for (const doc of documents) await connection.sendNotification('textDocument/didOpen', {
      textDocument: { uri: pathToFileURL(doc.file).href, languageId: 'php', version: 1, text: doc.text },
    });
    const files: FileReport[] = [];
    for (const doc of documents) {
      const uri = pathToFileURL(doc.file).href;
      const report = await connection.sendRequest<Omit<FileReport, 'uri' | 'file'>>('phpCompanion/diagnoseFile', { uri, compareCalls: options.compareCalls }, token.token);
      files.push({ uri, file: doc.file, ...report });
    }
    await connection.sendRequest('shutdown', token.token);
    await connection.sendNotification('exit');
    const phpstanErrors = options.phpstan ? await runPhpStan(root, files, version, configuredExecutable, signal.signal) : [];
    return { files, phpstanErrors };
  } catch (error) {
    if (token.token.isCancellationRequested) throw new Error('Diagnostics cancelled or timed out.');
    throw new Error([childError?.message ?? (error instanceof Error ? error.message : String(error)), stderr.trim()].filter(Boolean).join('\n'));
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', cancel);
    process.removeListener('SIGINT', cancel);
    process.removeListener('SIGTERM', cancel);
    connection.dispose();
    server.kill();
    token.dispose();
  }
}
