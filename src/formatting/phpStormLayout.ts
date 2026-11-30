import type { BraceStyle, ListWrapping } from './phpStormSettings.js';
import type { FormatRequest, PhpToken } from './phpFormat.js';

interface SyntaxNode {
  kind: string;
  loc: { start: { offset: number }; end: { offset: number } };
  children?: SyntaxNode[];
  attrGroups?: SyntaxNode[];
  leadingComments?: SyntaxNode[];
  body?: SyntaxNode | SyntaxNode[];
  arguments?: SyntaxNode[];
  name?: SyntaxNode;
  type?: SyntaxNode | string;
  properties?: SyntaxNode[];
  what?: SyntaxNode | SyntaxNode[];
  offset?: SyntaxNode;
  left?: SyntaxNode;
  right?: SyntaxNode;
  parenthesizedExpression?: boolean;
  test?: SyntaxNode;
  trueExpr?: SyntaxNode | null;
  falseExpr?: SyntaxNode;
}

const typeDeclarations = new Set(['class', 'interface', 'trait', 'enum']);

export function applyPhpStormDefaults(ast: unknown, tokens: PhpToken[], gaps: Map<number, string>,
  request: FormatRequest): Map<number, string> {
  const lineBreak = request.endOfLine === 'crlf' ? '\r\n' : '\n';
  const style = request.phpStorm;
  const replacements = new Map<number, string>();
  const parameterLists: SyntaxNode[][] = [];
  const memberChains = new Map<number, number[]>();
  const argumentLists: { first: number; last: number; argumentsAfterComma: number[]; wrapping: ListWrapping }[] = [];
  const wrappedBraces: { opening: number; first: number }[] = [];
  const pipes = new Set<number>();
  const oldGap = (index: number): string => request.source.slice(tokens[index - 1]?.end ?? 0, tokens[index]!.start);
  function at(offset: number): number {
    let begin = 0;
    let end = tokens.length;
    while (begin < end) {
      const middle = (begin + end) >>> 1;
      if (tokens[middle]!.start < offset) begin = middle + 1;
      else end = middle;
    }
    return begin;
  }
  function before(node: SyntaxNode): number {
    const offset = Math.min(node.loc.start.offset, node.leadingComments?.[0]?.loc.start.offset ?? Infinity,
      node.attrGroups?.[0]?.loc.start.offset ?? Infinity);
    return at(offset);
  }
  function set(index: number, text: string): void {
    if (index > 0 && tokens[index]?.enabled && tokens[index - 1]?.enabled && /^[ \t\r\n]*$/u.test(oldGap(index))) {
      gaps.set(index, text);
    }
  }
  function indentation(index: number): string {
    const text = gaps.get(index) ?? oldGap(index);
    return text.slice(text.lastIndexOf('\n') + 1).match(/^[\t ]*/u)![0];
  }
  function blank(index: number, lines = 1): void { set(index, lineBreak.repeat(lines + 1) + indentation(index)); }
  function bracePlacement(index: number, first: number, placement: BraceStyle): void {
    if (tokens[index]?.kind !== '{') return;
    let wrapped = false;
    if (placement === 'next_line_if_wrapped') {
      for (let i = first + 1; i < index; i++) {
        if ((gaps.get(i) ?? oldGap(i)).includes('\n')) { wrapped = true; break; }
      }
    }
    set(index, placement === 'next_line' || wrapped ? lineBreak + indentation(first) : ' ');
  }
  function tokenBetween(start: number, end: number, kind: string): number | undefined {
    for (let i = at(start); i < tokens.length && tokens[i]!.start < end; i++) {
      if (tokens[i]!.kind === kind) return i;
    }
    return undefined;
  }
  function collectArgumentList(node: SyntaxNode): void {
    if (request.wrapArguments || !node.arguments?.length) return;
    const declaration = ['function', 'method', 'closure', 'arrowfunc'].includes(node.kind);
    const owner = declaration ? node.name : node.what;
    if (Array.isArray(owner)) return;
    const wrapping = (declaration ? style?.declarationWrapping : style?.callWrapping)
      ?? (request.printWidth === 120 ? { mode: 'off' } : undefined);
    if (!wrapping) return;
    const firstArgument = before(node.arguments[0]!);
    const first = tokenBetween(owner?.loc.end.offset ?? node.loc.start.offset, tokens[firstArgument]!.start, '(');
    const last = tokenBetween(node.arguments.at(-1)!.loc.end.offset, node.loc.end.offset, ')');
    if (first === undefined || last === undefined) return;
    const argumentsAfterComma = node.arguments.slice(1).map(before).filter(index => tokens[index - 1]?.kind === ',');
    argumentLists.push({ first, last, argumentsAfterComma, wrapping });
  }

  const gap = (index: number): string => gaps.get(index) ?? oldGap(index);
  function visualWidth(text: string): number {
    let width = 0;
    for (const character of text) width += character === '\t' ? request.tabSize - width % request.tabSize : 1;
    return width;
  }
  function prefixAt(index: number): string {
    const pieces: string[] = [];
    for (let cursor = index; cursor >= 0; cursor--) {
      const text = tokens[cursor]!.text;
      if (text.includes('\n')) {
        pieces.push(text.slice(text.lastIndexOf('\n') + 1));
        break;
      }
      const before = gap(cursor);
      pieces.push(text, before.slice(before.lastIndexOf('\n') + 1));
      if (before.includes('\n')) break;
    }
    return pieces.reverse().join('');
  }

  function layoutArgumentList({ first, last, argumentsAfterComma, wrapping }: typeof argumentLists[number]): void {
    const rows = [first + 1, ...argumentsAfterComma];
    const edges = new Set([last, ...rows]);
    if (wrapping.mode === 'off') {
      const oldLineBreak = request.source.indexOf('\n', tokens[first]!.start);
      if ((oldLineBreak >= 0 && oldLineBreak < tokens[last]!.end) || ![...edges].some(index => gap(index).includes('\n'))) return;
    }
    const widths: number[] = [];
    for (const [part, start] of rows.entries()) {
      let width = 0;
      for (let index = start; index < (rows[part + 1] ?? last); index++) {
        const text = (edges.has(index) ? '' : gap(index)) + tokens[index]!.text;
        if (text.includes('\n')) return;
        width += visualWidth(text);
      }
      widths.push(width);
    }
    if (wrapping.mode === 'off') {
      for (const edge of edges) set(edge, edge === first + 1 || edge === last ? '' : ' ');
      return;
    }
    const prefix = prefixAt(first);
    const initial = visualWidth(prefix);
    const continuation = visualWidth(prefix.match(/^[\t ]*/u)![0]) + (request.continuationIndent || request.tabSize);
    const total = initial + widths.reduce((sum, width) => sum + width, 0) + rows.length;
    const wrapped = wrapping.mode === 'always' || total > request.printWidth;
    const chop = wrapping.mode === 'always' || (wrapping.mode === 'chop' && wrapped);
    let column = initial;
    for (const [part, start] of rows.entries()) {
      const width = widths[part]!;
      const shift = part === 0 ? wrapped && !!wrapping.afterOpen : chop || (wrapped && column + 1 + width > request.printWidth);
      set(start, shift ? lineBreak : part === 0 ? '' : ' ');
      column = (shift ? continuation : column + Number(part > 0)) + width;
    }
    set(last, wrapped && wrapping.beforeClose ? lineBreak : '');
  }
  function layoutPipeline(node: SyntaxNode): void {
    const indices: number[] = [];
    const expressions = [node];
    while (expressions.length) {
      const expression = expressions.pop()!;
      const { left, right } = expression;
      if (!left || !right) continue;
      const index = tokenBetween(left.loc.end.offset, right.loc.start.offset, 'T_PIPE');
      if (index !== undefined) indices.push(index);
      for (const side of [left, right]) if (side.kind === 'bin' && side.type === '|>' && !side.parenthesizedExpression) expressions.push(side);
    }
    if (indices.length < 2 || indices.some(index => pipes.has(index))) return;
    let first = at(node.loc.start.offset);
    while (first > 0 && !(gaps.get(first) ?? oldGap(first)).includes('\n')) first--;
    const size = request.continuationIndent || request.tabSize * 2;
    const continuation = request.insertSpaces ? ' '.repeat(size)
      : '\t'.repeat(Math.floor(size / request.tabSize)) + ' '.repeat(size % request.tabSize);
    for (const index of indices) {
      pipes.add(index);
      set(index, lineBreak + indentation(first) + continuation);
      if (!(gaps.get(index + 1) ?? oldGap(index + 1)).includes('\n')) set(index + 1, ' ');
    }
  }
  function children(nodes: SyntaxNode[], members: boolean): void {
    for (let index = 0; index < nodes.length; index++) {
      const node = nodes[index]!;
      const previous = nodes[index - 1];
      const first = before(node);
      if (members) {
        if (previous && node.kind === 'method') blank(first, style?.blankLinesAroundMethod);
      } else if (previous?.kind === 'usegroup' && node.kind !== 'usegroup') {
        const retained = oldGap(first).split('\n').length - 2;
        blank(first, style?.blankLinesAfterImports ?? Math.max(1, Math.min(2, retained)));
      }
      else if (previous?.kind === 'function' || (typeDeclarations.has(node.kind)
        && (previous ? typeDeclarations.has(previous.kind) : tokens[first - 1]?.kind === 'T_OPEN_TAG'))) blank(first);
    }
  }

  function alignParameters(parameters: SyntaxNode[]): void {
    if (style?.alignMultilineParameters === false || parameters.length < 2) return;
    const rows: { marker: number; width: number }[] = [];
    for (const parameter of parameters) {
      const first = at(parameter.loc.start.offset);
      const name = parameter.name && at(parameter.name.loc.start.offset);
      if (name === undefined || !parameter.type || (!gaps.get(first)?.includes('\n') && !oldGap(first).includes('\n'))) return;
      let marker = name;
      while (['&', '...'].includes(tokens[marker - 1]?.text ?? '')) marker--;
      let width = 0;
      for (let index = first; index < marker; index++) {
        const gap = index === first ? '' : gaps.get(index) ?? oldGap(index);
        if (gap.includes('\n')) return;
        width += gap.length + tokens[index]!.text.length;
      }
      rows.push({ marker, width });
    }
    const widest = Math.max(...rows.map(row => row.width));
    for (const row of rows) set(row.marker, ' '.repeat(widest - row.width + 1));
  }

  function keepParameterAttributeBreaks(parameters: SyntaxNode[]): void {
    for (const parameter of parameters) {
      const groups = parameter.attrGroups ?? [];
      if (!groups.length) continue;
      const first = at(groups[0]!.loc.start.offset);
      const previous = oldGap(first);
      const indent = indentation(first) || previous.slice(previous.lastIndexOf('\n') + 1).match(/^[\t ]*/u)![0];
      for (const group of groups) {
        const next = at(group.loc.end.offset);
        if (tokens[next] && oldGap(next).includes('\n')) set(next, lineBreak + indent);
      }
    }
  }

  const pending: unknown[] = [ast];
  const seen = new Set<unknown>();
  while (pending.length) {
    const value = pending.pop();
    if (!value || typeof value !== 'object' || seen.has(value)) continue;
    seen.add(value);
    if (Array.isArray(value)) { for (const item of value) pending.push(item); continue; }
    const node = value as SyntaxNode;
    for (const [name, child] of Object.entries(node)) if (name !== 'loc' && typeof child === 'object') pending.push(child);
    if (!node.loc?.start || !node.loc?.end) continue;
    const { start, end } = node.loc;
    if (['function', 'method', 'closure', 'arrowfunc', 'call', 'new'].includes(node.kind)) collectArgumentList(node);
    if (node.kind === 'assignref' && node.left && node.right) {
      const equals = tokenBetween(node.left.loc.end.offset, node.right.loc.start.offset, '=');
      if (equals !== undefined && tokens[equals + 1]?.kind === '&' && tokens[equals + 2]?.start === node.right.loc.start.offset
        && !oldGap(equals + 1).includes('\n') && !oldGap(equals + 2).includes('\n')) {
        const together = !oldGap(equals + 1);
        set(equals, ' ');
        set(equals + 1, together ? '' : ' ');
        set(equals + 2, together ? ' ' : '');
      }
    }
    if (node.kind === 'bin' && node.type === '|>') layoutPipeline(node);
    if ((request.keepChainBreaks !== false || style?.chainWrapping) && ['propertylookup', 'nullsafepropertylookup'].includes(node.kind)
      && node.offset && node.what && !Array.isArray(node.what)) {
      const operator = tokenBetween(node.what.loc.end.offset, node.offset.loc.start.offset,
        node.kind === 'propertylookup' ? 'T_OBJECT_OPERATOR' : 'T_NULLSAFE_OBJECT_OPERATOR');
      if (operator !== undefined) {
        let chain = memberChains.get(start.offset);
        if (!chain) memberChains.set(start.offset, chain = []);
        chain.push(operator);
      }
    }
    if (node.kind === 'namespace') {
      blank(before(node));
      if (node.children?.[0]?.kind === 'usegroup') blank(before(node.children[0]));
    }
    if (node.kind === 'program' || node.kind === 'namespace') children(node.children ?? [], false);
    if (['function', 'method', 'closure', 'arrowfunc'].includes(node.kind) && node.arguments?.length) {
      keepParameterAttributeBreaks(node.arguments);
      parameterLists.push(node.arguments);
    }
    if (typeDeclarations.has(node.kind) && Array.isArray(node.body)) {
      children(node.body, true);
      if (style?.classBrace || node.body.length === 0) {
        const opening = tokenBetween(start.offset, node.body[0]?.loc.start.offset ?? end.offset, '{');
        if (opening !== undefined) {
          const first = at(start.offset);
          bracePlacement(opening, first, style?.classBrace ?? 'next_line');
          if (tokens[opening + 1]?.kind === '}') set(opening + 1, lineBreak + indentation(first));
        }
      }
    }
    if (node.body && !Array.isArray(node.body) && node.body.kind === 'block') {
      const opening = at(node.body.loc.start.offset);
      const first = at(start.offset);
      if (['method', 'function'].includes(node.kind)) {
        if (style?.methodBrace === 'next_line_if_wrapped') wrappedBraces.push({ opening, first });
        else bracePlacement(opening, first, style?.methodBrace ?? 'next_line');
        if (tokens[opening]?.kind === '{' && tokens[opening + 1]?.kind === '}') {
          set(opening + 1, lineBreak + indentation(first));
        }
      } else if (node.kind === 'closure' && tokens[opening]?.kind === '{' && tokens[opening + 1]?.kind === '}') {
        set(opening + 1, lineBreak + prefixAt(first).match(/^[\t ]*/u)![0]);
      } else if (style?.controlBrace && ['if', 'for', 'foreach', 'while', 'do', 'catch', 'try', 'switch', 'finally'].includes(node.kind)) {
        bracePlacement(opening, first, style.controlBrace);
      }
    }
    if (node.kind === 'propertystatement') {
      for (const property of node.properties?.slice(1) ?? []) {
        const index = before(property);
        if (tokens[index - 1]?.kind === ',' && !oldGap(index).includes('\n')) set(index, ' ');
      }
    }
    const intersection = node.kind === 'intersectiontype';
    if (node.kind === 'catch' || (node.kind === 'uniontype' && style?.spaceAroundUnion !== undefined)
      || (intersection && style?.spaceAroundIntersection !== undefined)) {
      const spacing = (intersection ? style?.spaceAroundIntersection : style?.spaceAroundUnion) ? ' ' : '';
      const separator = intersection ? '&' : '|';
      const stop = node.kind === 'catch' && Array.isArray(node.what) ? node.what.at(-1)?.loc.end.offset ?? start.offset : end.offset;
      for (let index = at(start.offset); index < tokens.length && tokens[index]!.start < stop; index++) {
        if (tokens[index]!.kind === separator) { set(index, spacing); set(index + 1, spacing); }
      }
    }
    if (node.kind === 'retif' && node.test && node.falseExpr) {
      const question = tokenBetween(node.test.loc.end.offset, node.trueExpr?.loc.start.offset ?? node.falseExpr.loc.start.offset, '?');
      const colon = tokenBetween(node.trueExpr?.loc.end.offset ?? node.test.loc.end.offset, node.falseExpr.loc.start.offset, ':');
      if (question !== undefined) {
        set(question, ' ');
        set(question + 1, question + 1 === colon ? '' : ' ');
      }
      if (colon !== undefined) {
        if (question === undefined || question + 1 !== colon) set(colon, ' ');
        set(colon + 1, ' ');
      }
    }
    if (node.kind === 'match') {
      const closing = at(end.offset) - 1;
      if (tokens[closing]?.kind === '}' && tokens[closing - 1]?.kind === ',') {
        let index = at(start.offset);
        while (index > 0 && !(gaps.get(index) ?? oldGap(index)).includes('\n')) index--;
        set(closing, lineBreak + indentation(index));
      }
    }
  }
  for (let index = 1; index < tokens.length; index++) {
    const token = tokens[index]!;
    if (request.keepChainBreaks !== false && (token.kind === 'T_BOOLEAN_AND' || token.kind === 'T_BOOLEAN_OR') &&
      oldGap(index).includes('\n') && tokens[index + 1] && !oldGap(index + 1).includes('\n')) {
      const old = oldGap(index);
      const printedNext = gaps.get(index + 1);
      const continuation = printedNext?.includes('\n') ? printedNext : old;
      set(index, lineBreak + continuation.slice(continuation.lastIndexOf('\n') + 1));
      set(index + 1, ' ');
    }
    if (token.kind === 'T_ATTRIBUTE' && tokens[index - 1]!.kind === 'T_DOC_COMMENT' && oldGap(index).includes('\n')) {
      blank(index, 0);
    }
    if (/_CAST$/u.test(tokens[index - 1]!.kind) && !(gaps.get(index) ?? oldGap(index)).includes('\n')) set(index, style?.spaceAfterCast ? ' ' : '');
    if (token.kind === '.' && style?.spaceAroundConcat !== undefined) {
      const spacing = style.spaceAroundConcat ? ' ' : '';
      if (!(gaps.get(index) ?? oldGap(index)).includes('\n')) set(index, spacing);
      if (tokens[index + 1] && !(gaps.get(index + 1) ?? oldGap(index + 1)).includes('\n')) set(index + 1, spacing);
    }
    if (token.kind !== 'T_DOC_COMMENT' || !token.enabled || !token.text.includes('\n')) continue;
    const after = tokens[index + 1];
    if (after && !gaps.has(index) && !gaps.has(index + 1)) continue;
    const indent = indentation(index);
    // Only match ordinary PHPDoc decoration. Preserve code examples and tag bodies.
    let value = token.text.replace(/\r?\n[ \t]*\*/gu, lineBreak + indent + ' *');
    value = value.replace(/(\* @param)[ \t]+(?=\S)/gu, '$1 ');
    if (value !== token.text) replacements.set(index, value);
  }
  for (const chain of memberChains.values()) {
    if (chain.length < 2) continue;
    const first = Math.min(...chain);
    const mode = style?.chainWrapping;
    const long = chain.some(index => gap(index).includes('\n'));
    if (mode === 'always' || (mode === 'chop' && long)) {
      for (const index of chain) set(index, index === first ? '' : lineBreak);
    } else if (mode === 'off') {
      for (const index of chain) if (!oldGap(index).includes('\n')) set(index, '');
    } else if (!oldGap(first).includes('\n') && chain.some(index => index !== first && oldGap(index).includes('\n'))) set(first, '');
  }
  for (const list of argumentLists.sort((a, b) => (a.last - a.first) - (b.last - b.first))) layoutArgumentList(list);
  for (const brace of wrappedBraces) bracePlacement(brace.opening, brace.first, 'next_line_if_wrapped');
  for (const parameters of parameterLists) alignParameters(parameters);
  return replacements;
}
