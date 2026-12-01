import { readFile, stat } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { createTwoFilesPatch } from 'diff';
import { minimatch } from 'minimatch';
import { findComposerRoot } from '../composer/project.js';
import { verifiedFixerRelease } from './fixerRelease.js';
import { bundledFixerPhp } from './fixerRuntime.js';
import { fixSource, isFixerPhpEntry, type FixerInvocation } from './fixerEngine.js';
import type { HtmlLayoutRequest } from './mixedHtml.js';
import type { ReadFormattingSetting } from './nativeRequest.js';

const configNames = ['.php-cs-fixer.php', '.php-cs-fixer.dist.php', '.php_cs', '.php_cs.dist'];

async function isFile(path: string): Promise<boolean> {
  try { return (await stat(path)).isFile(); } catch { return false; }
}

export async function resolveProjectFixer(file: string, workspaceRoot: string, directory: boolean,
  formatting: ReadFormattingSetting, language: ReadFormattingSetting,
  assets: { bundledFixer: string; bufferPrelude: string } | undefined,
  missing: (path: string) => string): Promise<FixerInvocation | undefined> {
  const relativePath = relative(workspaceRoot, file).replaceAll('\\', '/');
  if ((formatting<string[]>('fixerExclude') ?? []).some(pattern => minimatch(relativePath, pattern, { dot: true }))) return;
  const configuredConfig = formatting<string>('fixerConfig');
  const root = await findComposerRoot(file, workspaceRoot);
  // A configuration may live in a non-Composer project or under a nested project.
  const physicalRoot = root ?? workspaceRoot;
  let config: string | undefined;
  if (configuredConfig) {
    for (const candidate of configuredConfig.split(';').map(value => value.trim()).filter(Boolean)) {
      for (const base of [physicalRoot, join(workspaceRoot, '.vscode')]) {
        const path = resolve(base, candidate);
        if (await isFile(path)) { config = path; break; }
      }
      if (config) break;
    }
    if (!config) throw new Error(missing(configuredConfig));
  } else {
    let dir = directory ? file : dirname(file);
    while (true) {
      for (const name of configNames) {
        const candidate = join(dir, name);
        if (await isFile(candidate)) { config = candidate; break; }
      }
      if (config || dir === physicalRoot || dir === dirname(dir)) break;
      dir = dirname(dir);
    }
    if (!config) {
      for (const name of configNames) {
        const candidate = join(workspaceRoot, '.vscode', name);
        if (await isFile(candidate)) { config = candidate; break; }
      }
    }
  }
  const cwd = config ? dirname(config) : physicalRoot;
  const configuredFixer = formatting<string>('fixerExecutable');
  let executable = join(physicalRoot, 'vendor', 'bin', 'php-cs-fixer');
  let executeDirect = false;
  let bundled = false;
  if (configuredFixer) {
    const path = resolve(physicalRoot, configuredFixer);
    if (await isFile(path)) {
      executable = path;
      executeDirect = !await isFixerPhpEntry(path);
    } else if (/^[\w.-]+$/u.test(configuredFixer) && !/\.(?:php|phar)$/iu.test(configuredFixer)) {
      executable = configuredFixer;
      executeDirect = true;
    } else throw new Error(missing(path));
  } else if (!await isFile(executable)) {
    executable = await verifiedFixerRelease(assets?.bundledFixer);
    bundled = true;
  }
  const preferred = language<string>('phpExecutablePath');
  const target = language<string>('phpVersion');
  const ignorePhpVersion = formatting<boolean>('fixerIgnorePhpVersion');
  const runtime = formatting<string>('fixerPhpExecutable')
    || (bundled ? await bundledFixerPhp({ preferred, target: target === 'auto' ? undefined : target, allowNewer: ignorePhpVersion }) : preferred || 'php');
  const rules = formatting<string | Record<string, unknown>>('fixerRules') || '@PSR12';
  return { executable, executeDirect, runtime, cwd, config, bufferPrelude: assets?.bufferPrelude, ignorePhpVersion,
    pathMode: formatting<FixerInvocation['pathMode']>('fixerPathMode'),
    rules: config ? undefined : typeof rules === 'string' ? rules : JSON.stringify(rules),
    allowRisky: formatting<boolean | null>('fixerAllowRisky') ?? undefined };
}

export function mixedHtmlRequest(source: string, eol: string, options: { tabSize: number; insertSpaces: boolean },
  html: ReadFormattingSetting): HtmlLayoutRequest {
  function tags(key: string): string[] | undefined {
    const value = html<string | string[]>(key);
    return typeof value === 'string' ? value.split(',').map(tag => tag.trim()).filter(Boolean) : value;
  }
  return { kind: 'html', source, phpVersion: '8.6', options: {
    indent_size: options.tabSize,
    indent_with_tabs: !(options.insertSpaces),
    eol: eol,
    wrap_line_length: html('wrapLineLength'), wrap_attributes: html('wrapAttributes'),
    wrap_attributes_min_attrs: html('wrapAttributesMinAttrs'), wrap_attributes_indent_size: html('wrapAttributesIndentSize'),
    indent_inner_html: html('indentInnerHtml'), preserve_newlines: html('preserveNewLines'),
    max_preserve_newlines: html('maxPreserveNewLines'), content_unformatted: tags('contentUnformatted'),
    unformatted: tags('unformatted'), extra_liners: tags('extraLiners'),
  } };
}

export async function fixProjectSource(file: string, source: string, prepared: string, bytes: Buffer | undefined,
  options: FixerInvocation, signal?: AbortSignal): Promise<{ text: string; diff?: string } | undefined> {
  if (signal?.aborted) return;
  const decoded = bytes && new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  const dirty = decoded !== undefined && (prepared !== source || decoded.replace(/^\uFEFF/u, '') !== prepared);
  const result = await fixSource(options, dirty ? prepared : decoded ?? prepared, bytes ? file : undefined, signal, dirty);
  if (bytes && !(await readFile(file)).equals(bytes)) return;
  if (prepared !== source && bytes && !result.consumed) return { text: source };
  const text = result.text.replace(/^\uFEFF/u, '');
  if (prepared === source) return { text, diff: result.diff };
  const name = relative(options.cwd, file).replaceAll('\\', '/');
  return { text, diff: source === text ? undefined : createTwoFilesPatch('a/' + name, 'b/' + name, source, text) };
}
