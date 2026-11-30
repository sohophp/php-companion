import type { FormatRequest, GapEdit, PhpToken } from './phpFormat.js';

interface Scope {
  open: string;
  indent: string;
  arguments: boolean;
  chainIndent?: string;
  lastArrowLine?: number;
  arrows?: { index: number; column: number }[];
}

const member = new Set(['T_OBJECT_OPERATOR', 'T_NULLSAFE_OBJECT_OPERATOR']);
const argumentOwners = new Set(['T_STRING', 'T_VARIABLE', 'T_NAME_QUALIFIED', 'T_NAME_FULLY_QUALIFIED',
  'T_NAME_RELATIVE', 'T_FUNCTION', 'T_FN', ')', ']']);
const arrayKeys = new Set(['T_CONSTANT_ENCAPSED_STRING', 'T_LNUMBER', 'T_STRING', 'T_VARIABLE']);

function visualColumn(text: string, start: number, tabSize: number): number {
  let column = start;
  for (const character of text) column += character === '\t' ? tabSize - column % tabSize : 1;
  return column;
}

export function applyProjectLayout(tokens: PhpToken[], gaps: Map<number, string>, request: FormatRequest): GapEdit[] {
  const { source, range, tabSize } = request;
  const indentSize = request.continuationIndent || tabSize;
  const indent = (size: number): string => request.insertSpaces ? ' '.repeat(size)
    : '\t'.repeat(Math.floor(size / tabSize)) + ' '.repeat(size % tabSize);
  const eol = request.endOfLine === 'lf' ? '\n' : '\r\n';
  const scopes: Scope[] = [{ open: '', indent: '', arguments: false }];
  const groups: { index: number; column: number }[][] = [];
  let lineIndent = '';
  let line = 0;
  let column = 0;
  let keyOnOwnLine = false;
  function advance(text: string): void {
    const last = text.lastIndexOf('\n');
    if (last >= 0) {
      line += text.split('\n').length - 1;
      column = 0;
      lineIndent = text.slice(last + 1).match(/^[\t ]*/u)![0];
    }
    column = visualColumn(text.slice(last + 1), column, tabSize);
  }

  for (let i = 0; i < tokens.length; i++) {
    const right = tokens[i]!;
    const left = tokens[i - 1];
    const scope = scopes.at(-1)!;
    const old = source.slice(left?.end ?? 0, right.start);
    let next = gaps.get(i) ?? old;
    const close = right.kind === ')' || right.kind === ']';
    if (left && scope.open && scope.open !== '{') {
      const edge = left.kind === ',' || left.kind === '(' || left.kind === '[' || close;
      const force = scope.arguments && request.wrapArguments === 'onePerLine' && edge
        && !(left.kind === '(' && close) && !(left.kind === ',' && right.kind === 'T_COMMENT');
      if (edge && (old.includes('\n') || next.includes('\n') || force)) {
        const count = Math.max(1, old.split('\n').length - 1, next.split('\n').length - 1);
        next = eol.repeat(count) + scope.indent + (close ? '' : indent(scope.arguments ? indentSize : tabSize));
      }
    }
    if (member.has(right.kind)) {
      scope.chainIndent ??= lineIndent + indent(indentSize);
      if (next.includes('\n') || (request.keepChainBreaks !== false && old.includes('\n'))) {
        next = eol + scope.chainIndent;
      }
    } else if (right.kind === ';' || right.kind === ',' || right.kind === '=' || right.kind === 'T_DOUBLE_ARROW') {
      scope.chainIndent = undefined;
    }
    if (right.kind === 'T_COMMENT' && source[right.start - 1] === '\n') next = next.replace(/[ \t]+$/u, '');
    if (!left || !left.enabled || !right.enabled) next = old;
    gaps.set(i, next);
    if (request.alignArrayArrows && (scope.open === '[' || scope.open === 'array') && right.kind === 'T_DOUBLE_ARROW'
      && left && keyOnOwnLine && arrayKeys.has(left.kind) && !next.includes('\n') && right.enabled) {
      if (!scope.arrows || scope.lastArrowLine !== line - 1) {
        scope.arrows = [];
        groups.push(scope.arrows);
      }
      scope.arrows.push({ index: i, column });
      scope.lastArrowLine = line;
    }
    advance(next);
    keyOnOwnLine = column === visualColumn(lineIndent, 0, tabSize);
    if (['(', '[', '{', 'T_ATTRIBUTE', 'T_CURLY_OPEN', 'T_DOLLAR_OPEN_CURLY_BRACES'].includes(right.kind)) {
      const open = right.kind === '(' && left?.kind === 'T_ARRAY' ? 'array' : right.kind;
      scopes.push({ open, indent: lineIndent, arguments: open === '(' && argumentOwners.has(left?.kind ?? '') });
    } else if ([')', ']', '}'].includes(right.kind) && scopes.length > 1) {
      scopes.pop();
    }
    advance(right.text);
  }
  for (const group of groups) {
    const max = group.reduce((width, item) => Math.max(width, item.column), 0);
    for (const item of group) gaps.set(item.index, ' '.repeat(max - item.column + 1));
  }
  const edits: GapEdit[] = [];
  for (let i = 1; i < tokens.length; i++) {
    const start = tokens[i - 1]!.end;
    const end = tokens[i]!.start;
    const text = gaps.get(i)!;
    if (range && (start < range.start || start >= range.end || end > range.end)) continue;
    if (text !== source.slice(start, end)) edits.push({ start, end, text });
  }
  return edits;
}
