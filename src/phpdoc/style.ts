import type { DocTag, DocTarget } from './authoring.js';

export interface Section {
  content?: string;
  gapBefore?: boolean;
  gapAfter?: boolean;
}
export interface DocStyle {
  preset?: 'sophp' | 'phpstorm';
  editableTypes?: boolean;
  gap?: boolean;
  returnGap?: boolean;
  defaultType?: string;
  returnVoid?: boolean;
  extra?: string[];
  useShortNames?: boolean;
  qualifyClassNames?: boolean;
  alignParams?: boolean;
  alignReturn?: boolean;
  varDescription?: boolean | string;
  paramDescription?: boolean | string;
  returnDescription?: boolean | string;
  functionTemplate?: Record<string, Section>;
  propertyTemplate?: Record<string, Section>;
  classTemplate?: Record<string, Section>;
  author?: { name?: string; email?: string };
}
export interface DocPart { text: string; placeholder?: true; snippet?: true }
export type DocLine = DocPart[];

function plain(text: string): DocPart { return { text }; }

export function styledType(type: string, target: DocTarget, style: DocStyle): string {
  return type.replace(/\\?(?:[A-Za-z_\u0080-\u{10FFFF}][\w\u0080-\u{10FFFF}]*\\)*[A-Za-z_\u0080-\u{10FFFF}][\w\u0080-\u{10FFFF}]*/gu, name => {
    const lower = name.toLowerCase();
    if (/^(?:int|integer|bool|boolean)$/u.test(lower)) {
      const integer = lower === 'int' || lower === 'integer';
      return style.useShortNames === false ? (integer ? 'integer' : 'boolean') : integer ? 'int' : 'bool';
    }
    if (!style.qualifyClassNames || name.startsWith('\\') ||
        /^(?:self|parent|static|array|iterable|callable|void|never|null|true|false|float|string|object|mixed|resource)$/iu.test(name)) return name;
    const [head, ...rest] = name.split('\\');
    if (head!.toLowerCase() === 'namespace') return '\\' + [target.namespace, ...rest].filter(Boolean).join('\\');
    const imported = target.imports?.find(item => item.alias.toLowerCase() === head!.toLowerCase());
    return '\\' + (imported ? [imported.name, ...rest] : [target.namespace, name]).filter(Boolean).join('\\');
  });
}

export function renderDoc(target: DocTarget, style: DocStyle): DocLine[] {
  const phpstorm = style.preset === 'phpstorm';
  const groups: Record<string, DocLine[]> = { message: [[{ text: '', placeholder: true }]] };
  const functionLike = target.kind === 'function_definition' || target.kind === 'method_declaration';
  const propertyLike = target.kind === 'property_declaration' || target.kind === 'const_declaration';
  const tags = [...target.tags];
  if (style.returnVoid && target.canReturnVoid && !tags.some(tag => tag.kind === 'return')) tags.push({ kind: 'return', type: 'void' });
  const rows = tags.map(tag => ({ tag, type: phpstorm && tag.kind === 'param' && !tag.nativeType && !style.defaultType ? ''
    : tag.type ? styledType(tag.type, target, style) : style.defaultType ?? 'mixed' }));
  const params = rows.filter(row => row.tag.kind === 'param');
  const aligned = (tag: DocTag): boolean => !!style.alignParams && (tag.kind === 'param' || (tag.kind === 'return' && !!style.alignReturn));
  const labelWidth = style.alignParams && style.alignReturn && params.length ? '@return'.length : '@param'.length;
  const typeWidth = Math.max(0, ...rows.filter(row => aligned(row.tag)).map(row => row.type.length));
  const nameWidth = Math.max(0, ...params.map(({ tag }) => variableText(tag).length));
  for (const { tag, type } of rows) {
    const name = variableText(tag);
    const description = tag.kind === 'param' ? style.paramDescription
      : tag.kind === 'var' ? style.varDescription : tag.kind === 'return' ? style.returnDescription : undefined;
    const label = '@' + tag.kind;
    const line: DocLine = [plain(aligned(tag) ? label.padEnd(labelWidth) : label)];
    if (type) line.push(plain(' '), tag.type && !style.editableTypes ? plain(type) : { text: type, placeholder: true });
    if (name) line.push(plain(' '.repeat(type && aligned(tag) ? typeWidth - type.length + 1 : 1) + name));
    if (description) {
      const pad = !aligned(tag) ? 1 : name ? nameWidth - name.length + 1 : typeWidth - type.length + nameWidth + 2;
      line.push(plain(' '.repeat(pad)));
      line.push({ text: description === true ? '' : description, placeholder: true });
    }
    (groups[tag.kind] ??= []).push(line);
  }
  groups.extra = (style.extra ?? []).flatMap(line => typeof line === 'string' ? snippetLines(line) : []);
  const defaults: Record<string, Section> = {
    ...(!phpstorm || !rows.some(row => row.tag.kind !== 'throws') ? { message: { gapAfter: style.gap !== false } } : {}),
    ...(functionLike ? { param: {}, return: { gapBefore: !!style.returnGap }, ...(!phpstorm ? { throws: {} } : {}) }
      : propertyLike ? { var: {} } : {}),
    extra: {},
  };
  const configured = functionLike ? style.functionTemplate : propertyLike ? style.propertyTemplate : style.classTemplate;
  const sections = configured ?? defaults;
  const output: DocLine[] = [];
  for (const [key, section] of Object.entries(sections)) {
    const raw = typeof section?.content === 'string' ? section.content : undefined;
    const lines = groups[key]?.length ? groups[key] : raw !== undefined ? snippetLines(raw) : undefined;
    if (!lines?.length) continue;
    if ((section?.gapBefore ?? (key === 'return' && style.returnGap)) && output.at(-1)?.length) output.push([]);
    output.push(...lines);
    if ((section?.gapAfter ?? (key === 'message' && style.gap !== false)) && output.at(-1)?.length) output.push([]);
  }
  while (output.length && !output.at(-1)?.length) output.pop();
  return output;
}

function variableText(tag: DocTag): string {
  return (tag.variadic ? '...' : '') + (tag.variable ?? '');
}

function snippetLines(content: string): DocLine[] {
  return content.split(/\r?\n/u).map(text => [{ text, snippet: true }]);
}
