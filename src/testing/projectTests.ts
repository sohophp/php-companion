import { spawn } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { PhpSyntaxParser } from '@php-companion/parser';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { findComposerRoot, loadComposerProject } from '../composer/project.js';
import { discoverPhpExecutables } from '../php-version/executables.js';
import { resolvePhpVersion } from '../php-version/resolver.js';
import { SUPPORTED_PHP_VERSIONS, type PhpVersionSetting } from '../php-version/types.js';

export type TestFramework = 'phpunit' | 'pest';
export interface TestProject {
  root: string;
  framework: TestFramework;
  executable: string;
  config?: string;
}
export interface TestSelection { file?: string; filter?: string }
export interface TestCaseResult {
  name: string;
  className?: string;
  file?: string;
  line?: number;
  durationMs?: number;
  outcome: 'passed' | 'failed' | 'skipped' | 'errored';
  message?: string;
  failureLocation?: { file: string; line: number };
}
export interface TestRunResult { exitCode: number; cases: TestCaseResult[]; report: boolean; cancelled: boolean }
export interface TestDeclaration { file: string; name: string; className?: string; line?: number; pest?: boolean }

async function isFile(path: string): Promise<boolean> {
  return (await stat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
  }))?.isFile() ?? false;
}

function within(root: string, file: string): boolean {
  const path = relative(root, file);
  return !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep);
}

export async function findTestProject(start: string, boundary: string, selected?: TestFramework,
  executable?: string, config?: string): Promise<TestProject | undefined> {
  const info = await stat(start);
  if (!within(boundary, start)) return;
  const composer = await findComposerRoot(start, boundary);
  const runnerName = executable && /^pest(?:\.|$)/iu.test(basename(executable)) ? 'pest' : 'phpunit';
  let directory = composer ?? (info.isDirectory() ? start : dirname(start));
  for (;;) {
    if (!within(boundary, directory)) return;
    const chosen = selected ? [selected] : executable ? [runnerName] as const : ['pest', 'phpunit'] as const;
    const configured = config && resolve(directory, config);
    const standard = join(directory, 'phpunit.xml');
    const distributed = join(directory, 'phpunit.xml.dist');
    const configFile = configured || (await isFile(standard) ? standard : await isFile(distributed) ? distributed : undefined);
    if (executable && !composer && (!configFile || (configured && !await isFile(configured))) && directory !== boundary) {
      directory = dirname(directory);
      continue;
    }
    if (configured && !await isFile(configured)) throw new Error(`Test configuration not found: ${configured}`);
    for (const framework of chosen) {
      const candidate = resolve(directory, executable ?? join('vendor', 'bin', framework));
      if (await isFile(candidate)) return { root: directory, framework, executable: candidate, config: configFile };
    }
    if (executable) throw new Error(`Test runner not found: ${executable}`);
    if (composer || directory === boundary || directory === dirname(directory)) return;
    directory = dirname(directory);
  }
}

export async function testPhpExecutable(project: Pick<TestProject, 'root'>, setting: PhpVersionSetting, configured?: string): Promise<string> {
  if (setting !== 'auto' && !SUPPORTED_PHP_VERSIONS.includes(setting)) throw new Error('Invalid phpCompanion.phpVersion.');
  const path = configured && (configured.includes('/') || configured.includes('\\') ? resolve(project.root, configured) : configured);
  const composer = await loadComposerProject(project.root);
  const resolution = await resolvePhpVersion({ setting, composer, configuredExecutable: path });
  const runtimes = resolution.discovered.length ? resolution.discovered : await discoverPhpExecutables(path);
  if (path) {
    const explicit = runtimes.find(runtime => runtime.command === path);
    if (!explicit) throw new Error(`Configured PHP executable could not be used: ${path}`);
    return explicit.path;
  }
  const runtime = runtimes.find(item => item.minor === resolution.target) ?? resolution.executable ?? runtimes[0];
  if (!runtime) throw new Error(`No PHP executable found for ${project.root}.`);
  return runtime.path;
}

interface XmlNode {
  [name: string]: XmlNode | XmlNode[] | string | undefined;
}

function asList(value: XmlNode[string]): XmlNode[] {
  return (Array.isArray(value) ? value : [value]).filter((node): node is XmlNode => !!node && typeof node === 'object');
}

function attribute(node: XmlNode, name: string): string | undefined {
  const value = node['@_' + name];
  return typeof value === 'string' ? value : undefined;
}

function xml(source: string): XmlNode {
  if (/<!DOCTYPE|<!ENTITY/iu.test(source) || XMLValidator.validate(source) !== true) throw new Error('Invalid test XML report.');
  return new XMLParser({ ignoreAttributes: false, parseTagValue: false, processEntities: true,
    trimValues: false }).parse(source) as XmlNode;
}

function reportNumber(value?: string): number | undefined {
  const number = value && Number(value);
  return typeof number === 'number' && Number.isFinite(number) ? number : undefined;
}

function failureLocation(message: string | undefined, root: string): TestCaseResult['failureLocation'] {
  if (!message) return;
  for (const row of message.trimEnd().split(/\r?\n/u).reverse()) {
    const match = /^(?:at )?(.+\.php):(\d+)$/u.exec(row.trim());
    if (!match) continue;
    const file = resolve(root, match[1]!);
    const line = Number(match[2]);
    if (within(root, file) && Number.isSafeInteger(line) && line > 0) return { file, line };
  }
}

export function parseTestResults(source: string, root: string): TestCaseResult[] {
  const cases: TestCaseResult[] = [];
  function visit(node: XmlNode, file?: string, className?: string): void {
    for (const item of asList(node.testcase)) {
      const name = attribute(item, 'name');
      if (!name) continue;
      const path = attribute(item, 'file')?.split('::', 1)[0] ?? file;
      const issue = item.failure ?? item.error;
      const body = asList(issue)[0];
      const message = typeof issue === 'string' ? issue : body && (String(body['#text'] ?? '').trim() || attribute(body, 'message'));
      const seconds = reportNumber(attribute(item, 'time'));
      cases.push({ name, className: attribute(item, 'class') ?? attribute(item, 'classname') ?? className,
        file: path ? resolve(root, path) : undefined,
        line: reportNumber(attribute(item, 'line')) ?? reportNumber(message?.match(/(?:^|\n)at [^\n]+:(\d+)\s*$/u)?.[1]),
        durationMs: seconds === undefined ? undefined : seconds * 1000, failureLocation: failureLocation(message, root),
        outcome: item.error !== undefined ? 'errored' : item.failure !== undefined ? 'failed' :
          item.skipped !== undefined ? 'skipped' : 'passed', message });
    }
    for (const suite of asList(node.testsuite)) visit(suite, attribute(suite, 'file') ?? file,
      attribute(suite, 'file') ? attribute(suite, 'name') : className);
  }
  const report = xml(source);
  for (const rootNode of asList(report.testsuites)) visit(rootNode);
  visit(report);
  return cases;
}

type ListedTest = Omit<TestDeclaration, 'file'> & { file?: string };

export function parseListedTests(source: string, root: string): ListedTest[] {
  const declarations: ListedTest[] = [];
  function visit(node: XmlNode, file?: string, className?: string): void {
    for (const item of [...asList(node.testCaseMethod), ...asList(node.testMethod)]) {
      const name = attribute(item, 'name');
      if (name) declarations.push({ file: file ? resolve(root, file) : undefined, name, className, line: reportNumber(attribute(item, 'line')) });
    }
    for (const child of [...asList(node.testCaseClass), ...asList(node.testClass)]) visit(child, attribute(child, 'file') ?? attribute(child, 'filename') ?? file,
      attribute(child, 'name'));
    for (const suite of [...asList(node.testSuite), ...asList(node.tests)]) visit(suite, file, className);
  }
  visit(xml(source));
  return declarations;
}

export function pestTestIdentifier(description: string): string {
  return '__pest_evaluable_' + description.replaceAll('_', '__').replace(/[^a-zA-Z0-9_\u0080-\u{10FFFF}]/gu, '_');
}

export function exactTestFilter(test: TestDeclaration): string {
  if (test.pest) {
    const owner = test.className?.slice(2).replaceAll('\\', '\\\\') ?? '';
    const method = test.name.slice('__pest_evaluable_'.length).replaceAll('_', '[^a-zA-Z0-9\\x80-\\xff]');
    return `/^${owner}::${method}(?: with |$)/`;
  }
  const pattern = (test.className ? test.className + '::' : '') + test.name;
  const escaped = pattern.replace(/[\\^$.*+?()[\]{}|/]/gu, '\\$&');
  return test.className ? `/^${escaped}(?: with data set |$)/` : `/${escaped}(?: with data set |$)/`;
}

interface RunOptions {
  signal?: AbortSignal;
  output?: (chunk: string, stream: 'stdout' | 'stderr') => void;
  launch?: (php: string, args: string[]) => Promise<number>;
}
const maxReportBytes = 25 * 1024 * 1024;

async function invoke(project: TestProject, php: string, arguments_: string[], options: RunOptions): Promise<number> {
  if (options.signal?.aborted) return 130;
  const args = [project.executable, ...(project.config ? ['--configuration', project.config] : []), ...arguments_];
  if (options.launch) return options.launch(php, args);
  const child = spawn(php, args,
    { cwd: project.root, shell: false, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let killTimer: NodeJS.Timeout | undefined;
  const abort = (): void => {
    child.kill();
    killTimer = setTimeout(() => child.kill('SIGKILL'), 1500);
    killTimer.unref();
  };
  options.signal?.addEventListener('abort', abort, { once: true });
  if (options.signal?.aborted) abort();
  for (const stream of ['stdout', 'stderr'] as const) {
    const decode = new StringDecoder('utf8');
    child[stream].on('data', (data: Buffer) => options.output?.(decode.write(data), stream));
    child[stream].on('end', () => { const remainder = decode.end(); if (remainder) options.output?.(remainder, stream); });
  }
  try {
    return await new Promise<number>((done, reject) => {
      child.once('error', reject);
      child.once('close', (code) => done(options.signal?.aborted ? 130 : code ?? 2));
    });
  } finally {
    clearTimeout(killTimer);
    options.signal?.removeEventListener('abort', abort);
  }
}

async function invokeWithReport(project: TestProject, php: string, option: string, args: string[],
  options: RunOptions): Promise<{ exitCode: number; xml?: string }> {
  const temporary = await mkdtemp(join(tmpdir(), 'sophp-test-'));
  const report = join(temporary, 'results.xml');
  try {
    const exitCode = await invoke(project, php, [option, report, ...args], options);
    if (options.signal?.aborted || !await isFile(report)) return { exitCode };
    if ((await stat(report)).size > maxReportBytes) throw new Error('Test report exceeded 25 MiB.');
    return { exitCode, xml: await readFile(report, 'utf8') };
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

export async function projectTestPaths(project: Pick<TestProject, 'root' | 'config'>): Promise<string[]> {
  const configRoot = project.config ? dirname(project.config) : project.root;
  const configured = project.config ? asList(asList(xml(await readFile(project.config, 'utf8')).phpunit)[0]?.testsuites)
    .flatMap(group => asList(group.testsuite)).flatMap(suite => [suite.directory, suite.file].flatMap(value =>
      (Array.isArray(value) ? value : [value]).map(item => typeof item === 'string' ? item.trim()
        : typeof item?.['#text'] === 'string' ? item['#text'].trim() : '').filter(Boolean))) : [];
  return (configured.length ? configured : ['tests']).map(path => resolve(configRoot, path));
}

async function resolveTestFiles(project: TestProject, names: Set<string>, pestClasses: Set<string>, signal?: AbortSignal): Promise<Map<string, string>> {
  const paths = new Map<string, string>();
  const seen = new Set<string>();
  let parser: PhpSyntaxParser | undefined;
  async function scan(path: string): Promise<void> {
    if (signal?.aborted || seen.has(path) || seen.size >= 10_000) return;
    seen.add(path);
    const info = await stat(path).catch(() => undefined);
    if (info?.isDirectory()) {
      for (const child of await readdir(path, { withFileTypes: true })) {
        if (!child.isSymbolicLink() && !['vendor', 'node_modules', '.git'].includes(child.name)) await scan(join(path, child.name));
      }
    } else if (info?.isFile() && path.endsWith('.php') && info.size <= 1024 * 1024) {
      if (pestClasses.size) {
        const pathParts = relative(project.root, path).split(sep);
        const file = pathParts.pop()!.split('.', 1)[0]!;
        if (pathParts[0]) pathParts[0] = pathParts[0][0]!.toUpperCase() + pathParts[0].slice(1);
        const pestClass = 'P\\' + [...pathParts, file].join('\\').replace(/[^A-Za-z0-9\\]/gu, '');
        if (pestClasses.has(pestClass)) paths.set(pestClass, path);
      }
      if (!names.size) return;
      const source = await readFile(path, 'utf8');
      if (![...names].some(name => source.includes(name))) return;
      parser ??= await PhpSyntaxParser.create({
        coreWasmPath: join(__dirname, 'web-tree-sitter.wasm'), phpWasmPath: join(__dirname, 'tree-sitter-php.wasm'),
      });
      const parsed = parser.parseDeclarations(source);
      try {
        for (const declaration of parsed.declarations) {
          if (declaration.kind === 'class' && !declaration.anonymous && names.has(declaration.name)
            && (!paths.has(declaration.fqcn) || basename(path) === declaration.name + '.php')) paths.set(declaration.fqcn, path);
        }
      } finally { parsed.tree.delete(); }
    }
  }
  try {
    for (const path of await projectTestPaths(project)) await scan(path);
    return paths;
  } finally { parser?.dispose(); }
}

export async function listProjectTests(project: TestProject, php: string, options: RunOptions): Promise<TestDeclaration[]> {
  const result = await invokeWithReport(project, php, '--list-tests-xml', [], options);
  if (options.signal?.aborted) return [];
  if (result.exitCode !== 0 || !result.xml) throw new Error(`Test discovery failed (exit ${result.exitCode}).`);
  const declarations = parseListedTests(result.xml, project.root);
  if (!declarations.length) return [];
  const generated = (test: ListedTest): boolean => project.framework === 'pest'
    && test.name.startsWith('__pest_evaluable_') && !!test.className?.startsWith('P\\');
  const missing = new Set(declarations.filter(test => !test.file && test.className && !generated(test))
    .map(test => test.className!.split('\\').at(-1)!));
  const pest = new Set(declarations.filter(generated).map(test => test.className!));
  const paths = missing.size || pest.size ? await resolveTestFiles(project, missing, pest, options.signal) : new Map<string, string>();
  return declarations.flatMap(test => {
    const isPest = generated(test);
    const file = (isPest ? undefined : test.file) ?? paths.get(test.className ?? '');
    return file ? [{ ...test, file, ...(isPest ? { pest: true } : {}) }] : [];
  });
}

export async function runProjectTests(project: TestProject, php: string, selection: TestSelection, options: RunOptions = {}): Promise<TestRunResult> {
  const args = selection.filter ? ['--filter', selection.filter] : [];
  if (selection.file) {
    const file = resolve(project.root, selection.file);
    if (!within(project.root, file) || !await isFile(file)) throw new Error(`Test file is not a file in this project: ${file}`);
    args.push(file);
  }
  const result = await invokeWithReport(project, php, '--log-junit', args, options);
  return { exitCode: options.launch && !result.xml && result.exitCode === 0 ? 2 : result.exitCode, cases: result.xml ? parseTestResults(result.xml, project.root) : [],
    report: result.xml !== undefined, cancelled: options.signal?.aborted ?? false };
}
