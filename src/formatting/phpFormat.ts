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
  alignArrayArrows?: boolean;
  keepChainBreaks?: boolean;
  wrapArguments?: 'auto' | 'onePerLine';
  continuationIndent?: number;
  tabSize: number;
  insertSpaces: boolean;
  printWidth: number;
  endOfLine: 'lf' | 'crlf';
  range?: { start: number; end: number };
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

function tokens(source: string, version: PhpVersion): PhpToken[] | undefined {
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
  if (offset !== source.length) return undefined;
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

export async function formatPhp(request: FormatRequest): Promise<GapEdit[]> {
  const { source } = request;
  const original = tokens(source, request.phpVersion);
  if (!original?.some(t => t.kind === 'T_OPEN_TAG' || t.kind === 'T_OPEN_TAG_WITH_ECHO')
    || original.some(t => t.kind === 'T_HALT_COMPILER')) return [];
  const formatted = await format(source, {
    parser: 'php', plugins: [projectPlugin(request.phpVersion)], tabWidth: request.tabSize, useTabs: !request.insertSpaces,
    printWidth: request.printWidth, endOfLine: request.endOfLine, braceStyle: 'per-cs',
    phpVersion: request.phpVersion === '8.6' ? '8.5' : request.phpVersion, trailingCommaPHP: false,
  });
  const layout = tokens(formatted, request.phpVersion);
  if (!layout) return [];
  // Use the printer only for layout. Keep original quotes, commas, parentheses,
  // comments, HTML, and literal contents even when its style would rewrite them.
  const chunks = diffArrays(original, layout, {
    comparator: (a, b) => a.kind === b.kind && (a.text === b.text || a.kind === 'T_CONSTANT_ENCAPSED_STRING'),
    maxEditLength: 1024,
  });
  if (!chunks) return [];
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

  const edits = applyProjectLayout(original, gaps, request);
  if (!edits.length) return [];
  // A whitespace edit can merge PHP tokens or change output at a closing tag.
  // Check the actual selected edits together, including for range formatting.
  let cursor = 0;
  const parts = [];
  for (const edit of edits) {
    parts.push(source.slice(cursor, edit.start), edit.text);
    cursor = edit.end;
  }
  const checked = tokens(parts.join('') + source.slice(cursor), request.phpVersion);
  return checked?.length === original.length && checked.every((t, index) =>
    t.kind === original[index]!.kind && t.text === original[index]!.text) ? edits : [];
}
