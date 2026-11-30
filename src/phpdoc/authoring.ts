import { styledType, type DocStyle } from './style.js';
import type { PhpSyntaxParser } from '@php-companion/parser';
import { parsePhpDoc, type PhpDocDialect, type PhpDocTag } from '@php-companion/phpdoc';
import type { Node } from 'web-tree-sitter';

export interface DocTag {
  kind: 'param' | 'return' | 'var' | 'throws';
  type?: string;
  variable?: string;
  variadic?: boolean;
  nativeType?: string;
}
export interface DocTarget {
  start: number;
  namespace?: string;
  imports?: { alias: string; name: string }[];
  canReturnVoid?: boolean;
  tags: DocTag[];
  comment?: { start: number; end: number; text: string };
  kind: string;
}

const declarations = new Set(['function_definition', 'method_declaration', 'class_declaration', 'interface_declaration',
  'trait_declaration', 'enum_declaration', 'property_declaration', 'const_declaration', 'enum_case']);
const parameters = new Set(['simple_parameter', 'variadic_parameter', 'property_promotion_parameter']);

function expressionType(node: Node | null | undefined): string | undefined {
  if (!node) return;
  switch (node.type) {
    case 'integer': return 'int';
    case 'float': return 'float';
    case 'string': case 'encapsed_string': case 'heredoc': case 'nowdoc': return 'string';
    case 'array_creation_expression': return 'array';
    case 'boolean': return 'bool';
    case 'null': return 'null';
    case 'parenthesized_expression': return expressionType(node.namedChild(0));
    case 'unary_op_expression': {
      const operand = node.namedChild(0);
      const type = expressionType(operand);
      return operand && /^[+-]/u.test(node.text) && (type === 'int' || type === 'float') ? type : undefined;
    }
    case 'object_creation_expression': {
      const name = node.namedChild(0);
      if (name && ['name', 'qualified_name', 'relative_name'].includes(name.type)) return name.text;
    }
  }
  return undefined;
}

function bodyTags(body: Node, params: DocTag[]): DocTag[] {
  const pending = [...body.namedChildren].reverse();
  const returned = new Set<string>();
  const thrown = new Set<string>();
  let hasReturn = false;
  let generator = false;
  let unknown = false;
  // A variable is only treated as its declared parameter type in a single-return
  // body. Assignments and control flow require the semantic engine.
  const singleReturn = body.namedChildren.filter(node => node?.type !== 'comment').length === 1;

  while (pending.length) {
    const node = pending.pop();
    if (!node) continue;
    if (declarations.has(node.type) || ['anonymous_function', 'arrow_function', 'anonymous_class'].includes(node.type)) continue;
    if (node.type === 'yield_expression') generator = true;
    if (node.type === 'return_statement') {
      const expression = node.namedChildren.find(child => child?.type !== 'comment');
      if (expression) {
        hasReturn = true;
        const type = expressionType(expression) ?? (singleReturn && expression.type === 'variable_name'
          ? params.find(param => !param.variadic && param.variable === expression.text)?.nativeType : undefined);
        if (type) returned.add(type);
        else unknown = true;
      } else unknown = true;
    }
    if (node.type === 'throw_expression') {
      let cursor = node.parent;
      let caught = false;
      while (cursor && cursor.id !== body.id) {
        // Catch clauses can match subclasses. Defer those throws until semantic resolution is available.
        if (cursor.parent?.type === 'try_statement' && cursor.type === 'compound_statement'
          && cursor.parent.childForFieldName('body')?.id === cursor.id
          && cursor.parent.namedChildren.some(child => child?.type === 'catch_clause')) {
          caught = true;
          break;
        }
        cursor = cursor.parent;
      }
      const thrownExpression = node.namedChild(0);
      const type = thrownExpression?.type === 'object_creation_expression' && expressionType(thrownExpression);
      if (!caught && type) thrown.add(type);
    }
    for (let index = node.namedChildCount - 1; index >= 0; index--) pending.push(node.namedChild(index)!);
  }
  const inferredReturn = !unknown && body.namedChildren.at(-1)?.type === 'return_statement' ? [...returned].join('|') : '';
  const tags: DocTag[] = generator ? [{ kind: 'return', type: '\\Generator' }]
    : hasReturn ? [{ kind: 'return', type: inferredReturn || undefined }] : [];
  tags.push(...[...thrown].map(type => ({ kind: 'throws' as const, type })));
  return tags;
}

function signature(source: string, node: Node): DocTag[] | undefined {
  const field = (owner: Node, key: string): string | undefined => {
    const value = owner.childForFieldName(key);
    return value && !value.hasError ? source.slice(value.startIndex, value.endIndex) : undefined;
  };
  const type = (owner: Node, key: string): string | undefined => {
    const raw = field(owner, key);
    if (!raw) return undefined;
    // Comments are legal between tokens of a native type but cannot be copied inside another comment.
    return raw.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*|#[^\r\n]*/gu, '').replace(/\s+/gu, '');
  };
  if (node.type === 'property_declaration' || node.type === 'const_declaration') {
    const members = node.namedChildren.filter(child => child.type === 'property_element' || child.type === 'const_element');
    const first = members.length === 1 ? members[0] : undefined;
    const initial = first?.type === 'property_element' ? first.childForFieldName('default_value') : first?.namedChildren.at(-1);
    const nativeType = type(node, 'type');
    return [{ kind: 'var', nativeType, type: nativeType ?? expressionType(initial) }];
  }
  if (node.type !== 'function_definition' && node.type !== 'method_declaration') return [];
  const list = node.childForFieldName('parameters');
  if (!list || list.hasError || !field(node, 'name')) return undefined;
  const result: DocTag[] = [];
  for (const parameter of list.namedChildren) {
    if (!parameter || !parameters.has(parameter.type)) continue;
    const variable = field(parameter, 'name');
    if (!variable) return undefined;
    const nativeType = type(parameter, 'type');
    result.push({ kind: 'param', nativeType, type: nativeType ?? expressionType(parameter.childForFieldName('default_value')),
      variable, variadic: parameter.type === 'variadic_parameter' });
  }
  const returnType = type(node, 'return_type');
  const body = node.childForFieldName('body');
  const inferred = body && !body.hasError ? bodyTags(body, result) : [];
  const equivalent = inferred.find(tag => tag.kind === 'return');
  if (!/^__(?:construct|destruct)$/iu.test(field(node, 'name')!) && returnType?.toLowerCase() !== 'void'
    && (returnType || equivalent)) result.push({ kind: 'return', nativeType: returnType, type: returnType ?? equivalent?.type });
  result.push(...inferred.filter(tag => tag.kind === 'throws'));
  return result;
}

export function inspectTarget(parser: PhpSyntaxParser, source: string, offset: number, allowUnattachedDoc = false, qualify = false): DocTarget | undefined {
  let tree = parser.parseTree(source);
  try {
    let node = tree.rootNode.namedDescendantForIndex(offset, offset);
    // The modern PHP grammar treats legacy function names such as match as keywords.
    // Recover only an erroneous declaration at the cursor, preserving all source offsets.
    const near = node?.type === 'comment' ? node.nextNamedSibling : node;
    let error = near;
    while (error && error.type !== 'ERROR') error = error.parent;
    const legacy = error && /^(function\s+&?\s*)(match|fn|readonly|enum)\b(?=\s*\()/iu.exec(source.slice(error.startIndex, error.endIndex));
    if (legacy && error) {
      const name = error.startIndex + legacy[1]!.length;
      const repaired = parser.parseTree(source.slice(0, name) + 'x'.repeat(legacy[2]!.length) + source.slice(name + legacy[2]!.length));
      tree.delete();
      tree = repaired;
      node = tree.rootNode.namedDescendantForIndex(offset, offset);
    }
    if (node?.type === 'comment') {
      if (!source.startsWith('/**', node.startIndex) || !source.slice(node.startIndex, node.endIndex).endsWith('*/')) return;
      const comment = { start: node.startIndex, end: node.endIndex, text: source.slice(node.startIndex, node.endIndex) };
      node = node.nextNamedSibling;
      if (!node || !declarations.has(node.type)) return allowUnattachedDoc
        ? { start: comment.start, tags: [], kind: 'comment', comment } : undefined;
    } else {
      while (node && !declarations.has(node.type)) {
        if (['compound_statement', 'declaration_list', 'comment', 'program'].includes(node.type)) return;
        node = node.parent;
      }
    }
    if (!node) return;
    const tags = signature(source, node);
    if (!tags) return;
    const previous = node.previousNamedSibling;
    const comment = previous?.type === 'comment' && source.startsWith('/**', previous.startIndex)
      ? { start: previous.startIndex, end: previous.endIndex, text: source.slice(previous.startIndex, previous.endIndex) } : undefined;
    const name = node.childForFieldName('name')?.text ?? '';
    const canReturnVoid = !!node.childForFieldName('parameters') && !/^__(?:construct|destruct)$/iu.test(name);
    const scope = qualify || tags.some(tag => tag.kind === 'throws') ? importScope(source, tree.rootNode, node) : {};
    return { start: node.startIndex, tags, comment, kind: node.type, canReturnVoid, ...scope };
  } finally { tree.delete(); }
}

function documentedParameter(text: string, tag: PhpDocTag, origin = 0): string | undefined {
  const body = text.slice((tag.type?.end ?? tag.start) - origin, tag.end - origin);
  return /^\s*(?:&\s*)?(?:\.\.\.\s*)?(\$[\w\u0080-\u{10FFFF}]+)/u.exec(body)?.[1]
    ?? /^@(?:phpstan-|psalm-)?param\s+(\$[\w\u0080-\u{10FFFF}]+)/u.exec(text.slice(tag.start - origin))?.[1]
    ?? tag.variable;
}

export function missingTags(target: DocTarget, dialect?: PhpDocDialect): DocTag[] {
  const text = target.comment?.text ?? '';
  const existing = parsePhpDoc(text).tags;
  return target.tags.filter(tag => !existing.some(old => {
    if (old.name !== tag.kind || (dialect && dialect !== old.dialect)) return false;
    if (tag.kind === 'throws') {
      const expected = tag.type && styledType(tag.type, target, { qualifyClassNames: true }).toLowerCase();
      const documented = old.type && text.slice(old.type.start, old.type.end);
      return !!expected && !!documented && styledType(documented, target, { qualifyClassNames: true }).toLowerCase().split('|').includes(expected);
    }
    if (tag.kind !== 'param') return true;
    return documentedParameter(text, old) === tag.variable;
  }));
}

export function tagText(tag: DocTag): string {
  return '@' + tag.kind + ' ' + (tag.type ?? 'mixed') + (tag.variable ? ' ' + (tag.variadic ? '...' : '') + tag.variable : '');
}

export function syncInsert(target: DocTarget, source: string, eol: string, style: DocStyle = {}): { at: number; text: string } | undefined {
  const comment = target.comment;
  if (!comment) return;
  const tags = missingTags(target);
  if (!tags.length) return;
  const close = comment.end - 2;
  const closingStart = source.lastIndexOf('\n', close - 1) + 1;
  const indent = source.slice(source.lastIndexOf('\n', comment.start - 1) + 1, comment.start).match(/^[\t ]*/u)![0];
  const ownLine = closingStart > comment.start && /^[\t ]*$/u.test(source.slice(closingStart, close));
  const lines = tags.map(tag => indent + ' * ' + tagText({ ...tag,
    type: (tag.type ? styledType(tag.type, target, style) : style.defaultType)?.replaceAll('*/', '* /').replace(/[\r\n]/gu, ' '),
  })).join(eol);
  return ownLine ? { at: closingStart, text: lines + eol } : { at: close, text: eol + lines + eol + indent + ' ' };
}

function importScope(source: string, root: Node, node: Node): Pick<DocTarget, 'namespace' | 'imports'> {
  const namespace = root.namedChildren.filter(child => child.type === 'namespace_definition' && child.startIndex < node.startIndex).at(-1);
  const body = namespace?.childForFieldName('body');
  const container = body && body.endIndex >= node.endIndex ? body : root;
  const start = namespace?.endIndex && !body ? namespace.endIndex : container.startIndex;
  const imports: NonNullable<DocTarget['imports']> = [];
  for (const statement of container.namedChildren) {
    if (statement.startIndex < start || statement.startIndex >= node.startIndex || statement.type !== 'namespace_use_declaration') continue;
    const raw = source.slice(statement.startIndex, statement.endIndex).replace(/^use\s+|;$/gu, '').trim();
    if (/^(?:function|const)\s/u.test(raw)) continue;
    const group = /^(.*?)\{([\s\S]*)\}$/u.exec(raw);
    for (const clause of (group?.[2] ?? raw).split(',')) {
      const parts = /^([\w\\\u0080-\u{10FFFF}]+)(?:\s+as\s+([\w\u0080-\u{10FFFF}]+))?$/iu.exec(clause.trim());
      if (!parts) continue;
      const name = ((group?.[1]?.trim() ?? '') + parts[1]).replace(/^\\/u, '');
      imports.push({ alias: parts[2] ?? name.split('\\').at(-1)!, name });
    }
  }
  return { namespace: !body || container === body ? namespace?.childForFieldName('name')?.text : undefined, imports };
}

export function repairDoc(target: DocTarget, source: string, selected: number,
  conflict?: { start: number; end: number }): { start: number; end: number; text: string; remove: boolean } | undefined {
  const comment = target.comment;
  if (!comment) return;
  const tag = parsePhpDoc(comment.text, comment.start).tags.find(item => item.start <= selected && selected <= item.end);
  if (!tag) return;
  const variable = tag.name === 'param' ? documentedParameter(comment.text, tag, comment.start) : tag.variable;
  if (conflict && tag.type?.start === conflict.start && tag.type.end === conflict.end) {
    const native = target.tags.find(item => item.kind === tag.name && item.variable === variable)?.nativeType;
    if (native && !tag.invalid) return { ...conflict, text: native, remove: false };
  }
  if (tag.name !== 'param' || !variable || tag.invalid ||
      !['method_declaration', 'function_definition'].includes(target.kind) ||
      target.tags.some(item => item.kind === 'param' && item.variable === variable)) return;
  const start = source.lastIndexOf('\n', tag.start - 1) + 1;
  const nextLine = source.indexOf('\n', tag.end);
  if (start <= comment.start || nextLine < 0 || nextLine >= comment.end ||
      !/^[ \t]*\*[ \t]*$/u.test(source.slice(start, tag.start)) ||
      !/^[ \t\r]*$/u.test(source.slice(tag.end, nextLine))) return;
  // A tag may have a continuation line containing an unknown tag. Only offer
  // removal for a single physical line to keep unrelated content out of the edit.
  if (source.slice(start, nextLine).includes('\n')) return;
  return { start, end: nextLine + 1, text: '', remove: true };
}
