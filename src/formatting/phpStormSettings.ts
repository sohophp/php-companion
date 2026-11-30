import { readFile, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { parse } from 'editorconfig';
import { XMLParser } from 'fast-xml-parser';
import type { FormatRequest } from './phpFormat.js';

export type BraceStyle = 'end_of_line' | 'next_line' | 'next_line_if_wrapped';
export type WrapStyle = 'off' | 'normal' | 'always' | 'chop';
export interface ListWrapping {
  mode: WrapStyle;
  afterOpen?: boolean;
  beforeClose?: boolean;
}
export interface PhpStormStyle {
  classBrace?: BraceStyle;
  methodBrace?: BraceStyle;
  controlBrace?: BraceStyle;
  spaceAfterCast?: boolean;
  spaceAroundConcat?: boolean;
  spaceAroundUnion?: boolean;
  spaceAroundIntersection?: boolean;
  blankLinesAfterImports?: number;
  blankLinesAroundMethod?: number;
  alignMultilineParameters?: boolean;
  declarationWrapping?: ListWrapping;
  callWrapping?: ListWrapping;
  chainWrapping?: WrapStyle;
}
export interface ProjectFormattingSettings extends Partial<Pick<FormatRequest,
  'alignArrayArrows' | 'keepChainBreaks' | 'continuationIndent' | 'tabSize' | 'insertSpaces' | 'printWidth'>> {
  phpStorm?: PhpStormStyle;
}

interface OptionNode { '@_name'?: string; '@_value'?: string }
interface SettingsNode { option?: OptionNode | OptionNode[]; indentOptions?: SettingsNode }
interface SchemeNode extends SettingsNode {
  PHPCodeStyleSettings?: SettingsNode;
  codeStyleSettings?: (SettingsNode & { '@_language'?: string }) | (SettingsNode & { '@_language'?: string })[];
}

function list<T>(value: T | T[] | undefined): T[] {
  return Array.isArray(value) ? value : value ? [value] : [];
}

function optionValues(node: SettingsNode | undefined): Record<string, string> {
  return Object.fromEntries(list(node?.option).flatMap(option => {
    const name = option['@_name'];
    const value = option['@_value'];
    return name && value !== undefined ? [[name, value]] : [];
  }));
}

async function projectScheme(file: string, boundary: string): Promise<SchemeNode | undefined> {
  let directory = dirname(file);
  for (;;) {
    const within = relative(boundary, directory);
    if (within === '..' || within.startsWith('../') || within.startsWith('..\\') || isAbsolute(within)) return;
    const path = join(directory, '.idea', 'codeStyles', 'Project.xml');
    const info = await stat(path).catch(() => undefined);
    if (info?.isFile()) {
      if (info.size > 256 * 1024) return;
      const source = await readFile(path, 'utf8');
      if (/<!DOCTYPE|<!ENTITY/iu.test(source)) return;
      const xml = new XMLParser({ ignoreAttributes: false, processEntities: false, parseAttributeValue: false });
      const result = xml.parse(source) as { code_scheme?: SchemeNode; component?: { code_scheme?: SchemeNode } };
      return result.code_scheme ?? result.component?.code_scheme;
    }
    if (directory === boundary || directory === dirname(directory)) return;
    directory = dirname(directory);
  }
}

function numeric(value: unknown, min: number, max: number): number | undefined {
  const number = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/u.test(value) ? Number(value) : NaN;
  return Number.isInteger(number) && number >= min && number <= max ? number : undefined;
}

function boolean(value: unknown): boolean | undefined {
  return value === 'true' || value === true ? true : value === 'false' || value === false ? false : undefined;
}

function brace(value: unknown): BraceStyle | undefined {
  switch (String(value)) {
    case 'end_of_line': case '1': return 'end_of_line';
    case 'next_line': case '2': return 'next_line';
    case 'next_line_if_wrapped': case '5': return 'next_line_if_wrapped';
    default: return undefined;
  }
}

function wrapping(value: unknown): WrapStyle | undefined {
  switch (String(value)) {
    case 'off': case 'do_not_wrap': case '0': return 'off';
    case 'normal': case 'wrap_if_long': case '1': return 'normal';
    case 'always': case 'wrap_always': case 'split_into_lines': case '2': return 'always';
    case 'on_every_item': case 'chop_down_if_long': case '5': return 'chop';
    default: return undefined;
  }
}

export async function readProjectFormattingSettings(file: string, boundary: string): Promise<ProjectFormattingSettings> {
  const [scheme, editor] = await Promise.all([projectScheme(file, boundary).catch(() => undefined), parse(file, { unset: true }).catch(() => ({} as Record<string, unknown>))]);
  const php = list(scheme?.codeStyleSettings).find(item => item['@_language']?.toLowerCase() === 'php');
  const xml = { ...optionValues(scheme), ...optionValues(php), ...optionValues(scheme?.PHPCodeStyleSettings), ...optionValues(php?.indentOptions) };
  // PhpStorm lets EditorConfig override the project scheme. An undefined or
  // unsupported setting leaves the formatter's own default in effect.
  const read = (name: string, alias = name.toLowerCase()): unknown => editor['ij_php_' + alias]
    ?? editor['ij_php_' + name.toLowerCase()] ?? editor['ij_any_' + alias] ?? xml[name];
  function listWrapping(prefix: 'METHOD' | 'CALL'): ListWrapping | undefined {
    const key = prefix + '_PARAMETERS';
    const mode = wrapping(read(key + '_WRAP'));
    if (mode === undefined) return;
    return { mode, afterOpen: boolean(read(key + '_LPAREN_ON_NEXT_LINE', key.toLowerCase() + '_new_line_after_left_paren')),
      beforeClose: boolean(read(key + '_RPAREN_ON_NEXT_LINE', key.toLowerCase() + '_right_paren_on_new_line')) };
  }
  const indent = numeric(editor.indent_size, 1, 32) ?? numeric(editor.indent_size === 'tab' ? editor.tab_width : xml.INDENT_SIZE, 1, 32);
  const tabs = editor.indent_style === 'tab' ? true : editor.indent_style === 'space' ? false : boolean(xml.USE_TAB_CHARACTER);
  return {
    tabSize: indent,
    insertSpaces: tabs === undefined ? undefined : !tabs,
    printWidth: numeric(editor.max_line_length ?? editor.ij_php_right_margin ?? xml.RIGHT_MARGIN, 40, 500),
    continuationIndent: numeric(editor.ij_php_continuation_indent_size ?? editor.ij_continuation_indent_size ?? xml.CONTINUATION_INDENT_SIZE, 1, 32),
    alignArrayArrows: boolean(read('ALIGN_KEY_VALUE_PAIRS')),
    keepChainBreaks: boolean(read('KEEP_LINE_BREAKS')),
    phpStorm: {
      classBrace: brace(read('CLASS_BRACE_STYLE')),
      methodBrace: brace(read('METHOD_BRACE_STYLE')),
      controlBrace: brace(read('BRACE_STYLE')),
      spaceAfterCast: boolean(read('SPACE_AFTER_TYPE_CAST')),
      spaceAroundConcat: boolean(read('CONCAT_SPACES')),
      spaceAroundUnion: boolean(read('SPACES_AROUND_PIPE_IN_UNION_TYPE')),
      spaceAroundIntersection: boolean(read('SPACES_AROUND_AMPERSAND_IN_INTERSECTION_TYPE')),
      blankLinesAfterImports: numeric(read('BLANK_LINES_AFTER_IMPORTS'), 0, 8),
      blankLinesAroundMethod: numeric(read('BLANK_LINES_AROUND_METHOD'), 0, 8),
      alignMultilineParameters: boolean(read('ALIGN_MULTILINE_PARAMETERS')),
      declarationWrapping: listWrapping('METHOD'),
      callWrapping: listWrapping('CALL'),
      chainWrapping: wrapping(read('METHOD_CALL_CHAIN_WRAP')),
    },
  };
}
