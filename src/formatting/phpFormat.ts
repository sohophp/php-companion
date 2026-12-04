import type { PhpStormStyle } from './phpStormSettings.js';
import { applyPhpStormDefaults } from './phpStormLayout.js';
import { applyProjectLayout } from './phpLayout.js';
import { diffArrays } from 'diff';
import { Engine, type Program } from 'php-parser';
import type { Plugin } from 'prettier';
import type { PhpVersion } from '../php-version/types.js';
import { format } from 'prettier/standalone';
import php from '@prettier/plugin-php/standalone';

export interface FormatRequest {
  source: string;
  phpVersion: PhpVersion;
  nativeStyle?: 'baseline' | 'phpstorm';
  phpStorm?: PhpStormStyle;
  alignArrayArrows?: boolean;
  keepChainBreaks?: boolean;
  wrapArguments?: 'auto' | 'onePerLine';
  continuationIndent?: number;
  tabSize: number;
  insertSpaces: boolean;
  printWidth: number;
  endOfLine: 'lf' | 'crlf';
  range?: { start: number; end: number };
  onType?: { offset: number; character: '}' | ';' };
}
export interface GapEdit { start: number; end: number; text: string }

export interface PhpToken {
  kind: string;
  text: string;
  start: number;
  end: number;
  enabled: boolean;
}

function projectEngine(version: PhpVersion): Engine {
  const engine = new Engine({ parser: { version, extractDoc: true }, ast: { withPositions: true, withSource: true } });
  // php-parser initializes the keyword table before applying its version option.
  if (Number(version) < 7.4) delete engine.lexer.keywords.fn;
  if (Number(version) < 8) delete engine.lexer.keywords.match;
  if (Number(version) < 8.1) delete engine.lexer.keywords.readonly;
  return engine;
}

export function phpTokens(source: string, version: PhpVersion): PhpToken[] | undefined {
  let offset = 0;
  let enabled = true;
  const result = [];
  let stream;
  try {
    stream = projectEngine(version).tokenGetAll(source);
  } catch {
    // Incomplete syntax and arbitrary binary data after __halt_compiler().
    return undefined;
  }
  for (const raw of stream) {
    const [kind, value] = typeof raw === 'string' ? [raw, raw] : raw;
    if (kind === undefined || value === undefined) return undefined;
    // php-parser can omit trivia before punctuation in named arguments.
    if (!source.startsWith(value, offset)) {
      offset += /^[ \t\r\n]*/u.exec(source.slice(offset))![0].length;
      if (!source.startsWith(value, offset)) return undefined;
    }
    const start = offset;
    offset += value.length;
    if (kind === 'T_WHITESPACE') continue;
    // The lexer includes the first separator in the opening tag.
    const text = kind === 'T_OPEN_TAG' ? value.trimEnd() : value;
    if (kind === 'T_COMMENT' || kind === 'T_DOC_COMMENT') {
      if (/@formatter:off\b/.test(text)) enabled = false;
      else if (/@formatter:on\b/.test(text)) enabled = true;
    }
    result.push({ kind, text, start, end: start + text.length, enabled });
  }
  if (/[^ \t\r\n]/u.test(source.slice(offset))) return undefined;
  return result;
}

// The upstream printer accepts a PHP target but its standard parser always uses
// the newest grammar. Use the same AST contract with the project's lexer mode.
function projectPlugin(version: PhpVersion): Plugin {
  function parse(source: string): Program {
    const parser = projectEngine(version);
    const ast = parser.parseCode(source.replace(/\?>\n<\?/g, '?>\n___PSEUDO_INLINE_PLACEHOLDER___<?'), 'document.php');
    for (const comment of ast.comments ?? []) {
      if (comment.value.endsWith('\n') && comment.loc) {
        comment.value = comment.value.slice(0, -1);
        comment.loc.end.offset--;
      }
    }
    return Object.assign(ast, { extra: { parseAsEval: false } });
  }
  return { ...php, parsers: { php: { ...php.parsers!.php!, parse } } };
}

export interface PhpTypingRequest {
  kind: 'typingRange';
  source: string;
  phpVersion: PhpVersion;
  onType: NonNullable<FormatRequest['onType']>;
}

export interface PhpSyntaxRequest {
  kind: 'validateSyntax';
  source: string;
  phpVersion: PhpVersion;
}

export function validPhpSyntax(request: PhpSyntaxRequest): boolean {
  try {
    projectEngine(request.phpVersion).parseCode(request.source, 'document.php');
    return true;
  } catch { return false; }
}

export function phpTypingRange(request: PhpTypingRequest): FormatRequest['range'] {
  const tokens = phpTokens(request.source, request.phpVersion);
  return tokens && typingRange(tokens, request.source, request.onType);
}

function typingRange(tokens: PhpToken[], source: string, trigger: NonNullable<FormatRequest['onType']>): FormatRequest['range'] {
  const index = tokens.findIndex(token => token.end === trigger.offset && token.kind === trigger.character && token.enabled);
  if (index < 0) return;
  if (trigger.character === ';') {
    const start = source.lastIndexOf('\n', trigger.offset - 1) + 1;
    return { start, end: trigger.offset };
  }
  let depth = 1;
  for (let i = index - 1; i >= 0; i--) {
    const token = tokens[i]!;
    if (token.kind === '}') depth++;
    if (['{', 'T_CURLY_OPEN', 'T_DOLLAR_OPEN_CURLY_BRACES'].includes(token.kind) && --depth === 0) {
      if (token.kind === '{' && token.enabled) return { start: token.start, end: trigger.offset };
      return;
    }
  }
  return undefined;
}

export async function formatPhp(request: FormatRequest, onSkipped?: (reason: string) => void): Promise<GapEdit[]> {
  const { source } = request;
  const original = phpTokens(source, request.phpVersion);
  if (!original?.some(t => t.kind === 'T_OPEN_TAG' || t.kind === 'T_OPEN_TAG_WITH_ECHO')
    || original.some(t => t.kind === 'T_HALT_COMPILER')) {
    onSkipped?.('The native formatter cannot inspect this PHP source.');
    return [];
  }
  if (request.onType) {
    const range = typingRange(original, source, request.onType);
    if (!range) return [];
    request = { ...request, range };
  }
  const phpstorm = request.nativeStyle === 'phpstorm';
  const comparableDoc = (text: string): string => text.replace(/\s+/gu, ' ').trim();
  const formatted = await format(source, {
    parser: 'php', plugins: [projectPlugin(request.phpVersion)], tabWidth: request.tabSize, useTabs: !request.insertSpaces,
    printWidth: request.printWidth, endOfLine: request.endOfLine, braceStyle: 'per-cs',
    phpVersion: request.phpVersion === '8.6' ? '8.5' : request.phpVersion, trailingCommaPHP: false,
  });
  const layout = phpTokens(formatted, request.phpVersion);
  if (!layout) {
    onSkipped?.('The native formatter could not tokenize its layout.');
    return [];
  }
  // Use the printer only for layout. Keep original quotes, commas, parentheses,
  // comments, HTML, and literal contents even when its style would rewrite them.
  const chunks = diffArrays(original, layout, {
    comparator: (a, b) => a.kind === b.kind && (a.text === b.text || a.kind === 'T_CONSTANT_ENCAPSED_STRING'
      || (phpstorm && a.kind === 'T_DOC_COMMENT' && comparableDoc(a.text) === comparableDoc(b.text))),
    maxEditLength: 1024,
  });
  if (!chunks) {
    onSkipped?.('The native formatter could not establish a bounded token comparison.');
    return [];
  }
  let i = 0;
  let j = 0;
  const gaps = new Map<number, string>();
  for (const chunk of chunks) {
    if (!chunk.added && !chunk.removed) {
      for (let n = 1; n < chunk.count; n++) {
        gaps.set(i + n, formatted.slice(layout[j + n - 1]!.end, layout[j + n]!.start));
      }
    }
    if (!chunk.added) i += chunk.count;
    if (!chunk.removed) j += chunk.count;
  }

  const replacements = phpstorm ? applyPhpStormDefaults(projectEngine(request.phpVersion).parseCode(source, 'document.php'),
    original, gaps, request) : new Map<number, string>();
  const edits = applyProjectLayout(original, gaps, request);
  for (const [index, text] of replacements) {
    const token = original[index]!;
    if (request.range && (token.start < request.range.start || token.end > request.range.end)) {
      replacements.delete(index);
      continue;
    }
    edits.push({ start: token.start, end: token.end, text });
  }
  if (replacements.size) edits.sort((left, right) => left.start - right.start || left.end - right.end);
  if (!edits.length) return [];
  // A whitespace edit can merge PHP tokens or change output at a closing tag.
  // Check the actual selected edits together, including for range formatting.
  let cursor = 0;
  const parts = [];
  for (const edit of edits) {
    parts.push(source.slice(cursor, edit.start), edit.text);
    cursor = edit.end;
  }
  const checked = phpTokens(parts.join('') + source.slice(cursor), request.phpVersion);
  if (checked?.length === original.length && checked.every((t, index) =>
    t.kind === original[index]!.kind && t.text === (replacements.get(index) ?? original[index]!.text))) return edits;
  onSkipped?.('The proposed PHP layout did not preserve the source tokens.');
  return [];
}
