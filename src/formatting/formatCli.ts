#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import { readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { createTwoFilesPatch } from 'diff';
import { parse, printParseErrorCode, type ParseError } from 'jsonc-parser';
import { findComposerRoot, loadComposerProject } from '../composer/project.js';
import { resolvePhpVersion } from '../php-version/resolver.js';
import { SUPPORTED_PHP_VERSIONS, type PhpVersion, type PhpVersionSetting } from '../php-version/types.js';
import { formatPhp } from './phpFormat.js';
import { nativeFormatRequest } from './nativeRequest.js';
import { formatMixedHtml } from './mixedHtml.js';
import { fixProjectSource, mixedHtmlRequest, resolveProjectFixer } from './projectFixerCore.js';

const help = `Usage: sophp format [--check | --write] [--diff] [--workspace DIR] [--settings FILE] FILE...

Format UTF-8 PHP files with SoPHP's configured engine. Run from the VS Code workspace root.
  --check          Exit 1 when formatting would change a file (default).
  --diff           Print a unified diff.
  --write          Apply formatting to the listed files.
  --workspace DIR  Use DIR as the VS Code workspace folder (default: current directory).
  --settings FILE  Read VS Code user settings before .vscode/settings.json.
  --help           Show this help.
Exit codes: 0 success, 1 formatting needed, 2 invalid input or formatting error.`;

type Settings = Record<string, unknown>;

function object(value: unknown): value is Settings {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function settingsFile(file: string, optional = false): Promise<Settings> {
  const source = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (!optional || error.code !== 'ENOENT') throw error;
    return '{}';
  });
  const errors: ParseError[] = [];
  const result: unknown = parse(source.replace(/^\uFEFF/u, ''), errors, { allowTrailingComma: true });
  if (errors[0]) throw new Error(`${file}: ${printParseErrorCode(errors[0].error)} at offset ${errors[0].offset}`);
  if (!object(result)) throw new Error(`${file}: expected an object`);
  return result;
}

function phpOverrides(settings: Settings): Settings {
  const scopes = Object.entries(settings).filter(([key, value]) =>
    key.startsWith('[') && key.endsWith(']') && key.includes('[php]') && object(value));
  return Object.assign({}, ...scopes.map(([, value]) => value), settings['[php]']);
}

async function writeFormatted(file: string, original: Buffer, formatted: string): Promise<void> {
  const temporary = join(dirname(file), '.sophp-format-' + randomUUID());
  const { mode } = await stat(file);
  try {
    await writeFile(temporary, formatted, { flag: 'wx', mode });
    if (!(await readFile(file)).equals(original)) throw new Error(`${file}: changed while formatting`);
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function main(args: string[]): Promise<number> {
  if (!args.length || args[0] === '--help' || args[0] === 'help') {
    console.log(help);
    return 0;
  }
  if (args[0] !== 'format') throw new Error('Expected the format subcommand. Run sophp --help.');
  const { values, positionals } = parseArgs({ args: args.slice(1), allowPositionals: true, options: {
    check: { type: 'boolean' }, write: { type: 'boolean' }, diff: { type: 'boolean' },
    workspace: { type: 'string' }, settings: { type: 'string' }, help: { type: 'boolean' },
  } });
  if (values.help) { console.log(help); return 0; }
  if (!positionals.length || (values.check && values.write)) throw new Error('Pass files and at most one of --check and --write.');

  const root = await realpath(resolve(values.workspace ?? '.'));
  const user = values.settings ? await settingsFile(resolve(values.settings)) : {};
  const workspace = await settingsFile(join(root, '.vscode', 'settings.json'), true);
  const effective = { ...user, ...workspace, ...phpOverrides(user), ...phpOverrides(workspace) };
  const setting = <T>(key: string): T | undefined => effective[key] as T | undefined;
  const formatting = <T>(key: string): T | undefined => setting('phpCompanion.formatting.' + key);
  const language = <T>(key: string): T | undefined => setting('phpCompanion.' + key);
  const fixer = formatting('engine') === 'fixer';
  const assets = { bundledFixer: join(__dirname, 'php-cs-fixer.phar'),
    bufferPrelude: join(__dirname, '..', 'resources', 'php-fixer-buffer.php') };
  const version = setting<PhpVersionSetting>('phpCompanion.phpVersion') ?? 'auto';
  if (version !== 'auto' && !SUPPORTED_PHP_VERSIONS.includes(version)) throw new Error('Invalid phpCompanion.phpVersion.');
  const configuredExecutable = setting<string>('phpCompanion.phpExecutablePath');
  const versions = new Map<string, PhpVersion>();
  const changes: { file: string; name: string; bytes: Buffer; before: string; after: string }[] = [];
  const seen = new Set<string>();
  for (const input of positionals) {
    const file = await realpath(resolve(input));
    const path = relative(root, file);
    if (isAbsolute(path) || path === '..' || path.startsWith('..' + sep)) throw new Error(`${input}: outside the workspace folder`);
    if (seen.has(file)) continue;
    seen.add(file);
    if (!(await stat(file)).isFile()) throw new Error(`${input}: expected a PHP file`);
    const bytes = await readFile(file);
    const before = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    const bom = before.startsWith('\uFEFF') ? '\uFEFF' : '';
    const source = before.slice(bom.length);
    const lineBreaks = source.match(/\r?\n/gu) ?? [];
    const configuredEol = setting<string>('files.eol');
    const endOfLine = lineBreaks.length
      ? (lineBreaks.filter(line => line === '\r\n').length * 2 > lineBreaks.length ? 'crlf' : 'lf')
      : configuredEol === '\r\n' || (configuredEol !== '\n' && process.platform === 'win32') ? 'crlf' : 'lf';
    const indent = { tabSize: setting<number>('editor.tabSize') ?? 4, insertSpaces: setting<boolean>('editor.insertSpaces') ?? true };
    let formatted = source;
    try {
      if (fixer) {
        const invocation = await resolveProjectFixer(file, root, false, formatting, language, assets,
          path => `PHP CS Fixer configuration or executable is missing: ${path}`);
        if (!invocation) continue;
        const prepared = formatting('fixerFormatHtml') && /<[!a-z]/iu.test(source)
          ? formatMixedHtml(mixedHtmlRequest(source, endOfLine === 'crlf' ? '\r\n' : '\n', indent, key => setting('html.format.' + key)))
          : source;
        const result = await fixProjectSource(file, source, prepared, bytes, invocation);
        if (!result) throw new Error('File changed while formatting');
        formatted = result.text;
      } else {
        const composerRoot = version === 'auto' ? await findComposerRoot(file, root) : undefined;
        const key = composerRoot ?? root;
        let phpVersion = versions.get(key);
        if (!phpVersion) {
          const composer = composerRoot ? await loadComposerProject(composerRoot, language<boolean>('composer.includeDevAutoload') ?? true) : undefined;
          phpVersion = (await resolvePhpVersion({ setting: version, configuredExecutable, composer })).target;
          versions.set(key, phpVersion);
        }
        const request = await nativeFormatRequest({ source, phpVersion, endOfLine, ...indent }, formatting, { file, root });
        for (const edit of (await formatPhp(request)).reverse()) {
          formatted = formatted.slice(0, edit.start) + edit.text + formatted.slice(edit.end);
        }
      }
    } catch (error) {
      throw new Error(`${input}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
    if (formatted !== source) changes.push({ file, name: path.split(sep).join('/'), bytes, before, after: bom + formatted });
  }
  for (const change of changes) {
    if (values.diff) process.stdout.write(createTwoFilesPatch('a/' + change.name, 'b/' + change.name, change.before, change.after));
    if (values.write) await writeFormatted(change.file, change.bytes, change.after);
    if (!values.diff) console.log(`${values.write ? 'Formatted' : 'Needs formatting'} ${change.name}`);
  }
  return changes.length && !values.write ? 1 : 0;
}

void main(process.argv.slice(2)).then(code => { process.exitCode = code; }, (error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
});
