import { spawn } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { PhpSyntaxParser } from '@php-companion/parser';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { findComposerRoot, loadComposerBinDirectory } from '../composer/project.js';
import { resolveProjectRuntime } from '../php-version/projectRuntime.js';
import type { PhpVersionSetting } from '../php-version/types.js';
import { comparisonKey, parseTestComparisons, type AssertionComparison } from './comparisonReport.js';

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
  comparison?: AssertionComparison;
}
export interface CoveredFile { file: string; lines: Map<number, number> }
export interface TestRunResult {
  exitCode: number; cases: TestCaseResult[]; report: boolean; cancelled: boolean;
  coverage?: CoveredFile[];
}
export interface TestDeclaration { file: string; name: string; className?: string; line?: number; pest?: boolean }
export interface TestDataset { name: string; label: string; filter: string }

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
  const binDirectory = composer && !executable ? await loadComposerBinDirectory(composer) : undefined;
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
      const candidate = executable ? resolve(directory, executable)
        : join(binDirectory ?? join(directory, 'vendor', 'bin'), framework);
      if (await isFile(candidate)) return { root: directory, framework, executable: candidate, config: configFile };
    }
    if (executable) throw new Error(`Test runner not found: ${executable}`);
    if (composer || directory === boundary || directory === dirname(directory)) return;
    directory = dirname(directory);
  }
}

export async function testPhpExecutable(project: Pick<TestProject, 'root'>, setting: PhpVersionSetting, configured?: string): Promise<string> {
  return (await resolveProjectRuntime(project.root, setting, configured)).executable.path;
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

export function parseTestCoverage(source: string, root: string): CoveredFile[] {
  const project = asList(asList(xml(source).coverage)[0]?.project)[0];
  if (!project) throw new Error('Invalid Clover coverage report.');
  const files = new Map<string, Map<number, number>>();
  const entries = [...asList(project.file), ...asList(project.package).flatMap(group => asList(group.file))];
  for (const entry of entries) {
    const name = attribute(entry, 'name');
    if (!name) continue;
    const file = resolve(root, name);
    if (!within(root, file) || file === root) continue;
    const lines = files.get(file) ?? new Map<number, number>();
    for (const line of asList(entry.line)) {
      if (attribute(line, 'type') !== 'stmt') continue;
      const number = Number(attribute(line, 'num'));
      const hits = Number(attribute(line, 'count'));
      if (Number.isSafeInteger(number) && number > 0 && Number.isSafeInteger(hits) && hits >= 0)
        lines.set(number, Math.max(lines.get(number) ?? 0, hits));
    }
    if (lines.size) files.set(file, lines);
  }
  return [...files].map(([file, lines]) => ({ file, lines }));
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

function splitDataset(name: string): { base: string; suffix: string; label?: string } {
  const dataset = /^(.*?) with data set (#\d+|"(.*)")$/su.exec(name);
  return dataset ? { base: dataset[1]!, suffix: name.slice(dataset[1]!.length), label: dataset[3] ?? dataset[2] }
    : { base: name, suffix: '' };
}

export function matchesTestResult(test: TestDeclaration, result: TestCaseResult): boolean {
  if (result.file && relative(test.file, result.file)) return false;
  const owner = test.pest ? test.className?.replace(/^P\\/u, '') : test.className;
  if (owner && result.className && owner !== result.className) return false;
  const identify = test.pest ? pestTestIdentifier : (name: string): string => name;
  return identify(result.name) === test.name || identify(splitDataset(result.name).base) === test.name;
}

function quoteFilter(value: string): string {
  return value.replace(/[\\^$.*+?()[\]{}|/]/gu, '\\$&').replaceAll('\r', '\\r').replaceAll('\n', '\\n');
}

export function testDataset(test: TestDeclaration, result: TestCaseResult): TestDataset | undefined {
  if ((!result.file && !result.className) || !matchesTestResult(test, result)) return;
  const { base, label } = splitDataset(result.name);
  if (label === undefined || (test.pest ? pestTestIdentifier(base) : base) !== test.name) return;
  const owner = result.className ?? (test.pest ? test.className?.replace(/^P\\/u, '') : test.className);
  if (!owner) return;
  const display = test.pest ? /^dataset "(.*)"$/su.exec(label)?.[1] ?? label : label;
  return { name: result.name, label: display, filter: '/\\A' + quoteFilter(owner + '::' + result.name) + '\\z/' };
}

export function exactTestFilter(test: TestDeclaration): string {
  if (test.pest) {
    const owner = test.className?.slice(2).replaceAll('\\', '\\\\') ?? '';
    const method = test.name.slice('__pest_evaluable_'.length).replaceAll('_', '[^a-zA-Z0-9\\x80-\\xff]');
    return `/^${owner}::${method}(?: with |$)/`;
  }
  const pattern = (test.className ? test.className + '::' : '') + test.name;
  const escaped = quoteFilter(pattern);
  return test.className ? `/^${escaped}(?: with data set |$)/` : `/${escaped}(?: with data set |$)/`;
}

interface RunOptions {
  signal?: AbortSignal;
  output?: (chunk: string, stream: 'stdout' | 'stderr') => void;
  launch?: (php: string, args: string[]) => Promise<number>;
  coverage?: boolean;
  comparisons?: boolean;
}
const maxReportBytes = 25 * 1024 * 1024;

async function invoke(project: TestProject, php: string, arguments_: string[], options: RunOptions): Promise<number> {
  if (options.signal?.aborted) return 130;
  const args = [project.executable, ...(project.config ? ['--configuration', project.config] : []), ...arguments_];
  if (options.launch) return options.launch(php, args);
  const child = spawn(php, args,
    { cwd: project.root, shell: false, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
      env: options.coverage ? { ...process.env, XDEBUG_MODE: 'coverage' } : undefined });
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
  options: RunOptions): Promise<{ exitCode: number; xml?: string; coverage?: CoveredFile[]; comparisons?: Map<string, AssertionComparison> }> {
  const temporary = await mkdtemp(join(tmpdir(), 'sophp-test-'));
  const report = join(temporary, 'results.xml');
  const clover = join(temporary, 'coverage.xml');
  const teamCity = join(temporary, 'comparisons.log');
  const readReport = async (path: string): Promise<string | undefined> => {
    if (!await isFile(path)) return undefined;
    if ((await stat(path)).size > maxReportBytes) throw new Error('Test report exceeded 25 MiB.');
    return readFile(path, 'utf8');
  };
  try {
    const coverageArgs = options.coverage ? ['--coverage-clover', clover] : [];
    const comparisonArgs = options.comparisons ? ['--log-teamcity', teamCity] : [];
    const exitCode = await invoke(project, php, [option, report, ...coverageArgs, ...comparisonArgs, ...args], options);
    if (options.signal?.aborted) return { exitCode };
    const result = await readReport(report);
    const coverage = options.coverage ? await readReport(clover) : undefined;
    const comparisonReport = options.comparisons && result ? await readReport(teamCity).catch(() => undefined) : undefined;
    return { exitCode, xml: result, ...(coverage === undefined ? {} : { coverage: parseTestCoverage(coverage, project.root) }),
      ...(comparisonReport ? { comparisons: parseTestComparisons(comparisonReport) } : {}) };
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
  const cases = result.xml ? parseTestResults(result.xml, project.root) : [];
  for (const test of cases) {
    if (!result.comparisons || test.outcome !== 'failed' || !test.className) continue;
    const { base, suffix } = splitDataset(test.name);
    const generated = project.framework === 'pest'
      ? result.comparisons.get(comparisonKey('P\\' + test.className, pestTestIdentifier(base) + suffix)) : undefined;
    const comparison = result.comparisons.get(comparisonKey(test.className, test.name)) ?? generated;
    if (comparison) test.comparison = comparison;
  }
  return { exitCode: options.launch && !result.xml && result.exitCode === 0 ? 2 : result.exitCode, cases,
    report: result.xml !== undefined, cancelled: options.signal?.aborted ?? false, ...(result.coverage === undefined ? {} : { coverage: result.coverage }) };
}
