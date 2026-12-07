import { lstat, opendir, readFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import type { PhpSyntaxParser } from '@php-companion/parser';
import type { LiteralFunctionReturnFact } from '@php-companion/semantic';
import type { ExternalLiteralMethodReturnFact } from '@php-companion/semantic-provider';

const metadataName = '.phpstorm.meta.php';
const maxFileBytes = 512 * 1024;
const maxFiles = 16;
const maxDirectoryEntries = 128;
const maxFacts = 2048;
const absoluteName = /^\\([A-Za-z_\u0080-\uffff][A-Za-z0-9_\u0080-\uffff]*(?:\\[A-Za-z_\u0080-\uffff][A-Za-z0-9_\u0080-\uffff]*)*)$/u;
type Node = ReturnType<PhpSyntaxParser['parseTree']>['rootNode'];
interface PhpStormFacts {
  literalMethodReturns: ExternalLiteralMethodReturnFact[];
  literalFunctionReturns: LiteralFunctionReturnFact[];
}

const emptyFacts = (): PhpStormFacts => ({ literalMethodReturns: [], literalFunctionReturns: [] });
const factCount = (facts: PhpStormFacts): number => facts.literalMethodReturns.length + facts.literalFunctionReturns.length;

export function isPhpStormMetadataPath(root: string, path: string): boolean {
  const base = join(root, metadataName);
  if (path === base) return true;
  const suffix = relative(base, path);
  return !!suffix && !isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith('..' + sep)
    && path.toLowerCase().endsWith('.php');
}

function positionalArguments(call: Node): Node[] | undefined {
  const args = call.childForFieldName('arguments');
  if (!args || args.hasError) return;
  const nodes = args.namedChildren.filter((node) => node.type !== 'comment');
  const values = nodes.map((node) => node.firstNamedChild);
  if (nodes.some((node, index) => node.type !== 'argument' || node.namedChildCount !== 1
    || node.childForFieldName('name') || !values[index] || values[index]?.type === 'variadic_unpacking')) return;
  return values as Node[];
}

function directive(node: Node | undefined, name: string): Node[] | undefined {
  const target = node?.childForFieldName('function');
  if (node?.type === 'function_call_expression' && target?.type === 'name' && target.text.toLowerCase() === name)
    return positionalArguments(node);
}

function readMetadata(source: string, uri: string, parser: PhpSyntaxParser, facts: PhpStormFacts): void {
  const tree = parser.parseTree(source);
  try {
    // Both namespace forms are valid. Inspect directives at namespace scope.
    let inMetadata = false;
    const statements = tree.rootNode.namedChildren.flatMap((node) => {
      if (node.type !== 'namespace_definition') return inMetadata ? [node] : [];
      const isMetadata = node.childForFieldName('name')?.text.toLowerCase() === 'phpstorm_meta';
      const body = node.childForFieldName('body');
      inMetadata = isMetadata && !body;
      return isMetadata && body ? body.namedChildren : [];
    });
    for (const statement of statements) {
      if (statement.type !== 'expression_statement' || statement.hasError) continue;
      const override = directive(statement.firstNamedChild ?? undefined, 'override');
      if (override?.length !== 2) continue;
      const [subject, mapping] = override;
      if (!subject) continue;
      const ownerFqcn = subject.type === 'scoped_call_expression'
        ? absoluteName.exec(subject.childForFieldName('scope')?.text ?? '')?.[1] : undefined;
      const name = ownerFqcn ? subject.childForFieldName('name') : undefined;
      const fqfn = subject.type === 'function_call_expression'
        ? absoluteName.exec(subject.childForFieldName('function')?.text ?? '')?.[1] : undefined;
      if (!fqfn && (!ownerFqcn || name?.type !== 'name' || name.text.startsWith('__'))) continue;
      const selectors = positionalArguments(subject);
      if (!selectors || selectors.length > 1) continue;
      const selector = selectors[0];
      if (selector && (selector.type !== 'integer' || !/^(?:0|[1-9]\d*)$/u.test(selector.text))) continue;
      const parameterIndex = selector ? Number(selector.text) : 0;
      if (!Number.isSafeInteger(parameterIndex) || (!fqfn && parameterIndex !== 0)) continue;
      const args = directive(mapping, 'map');
      const entries = args?.[0];
      if (args?.length !== 1 || entries?.type !== 'array_creation_expression') continue;
      for (const entry of entries.namedChildren) {
        if (entry.type !== 'array_element_initializer') continue;
        const elements = entry.namedChildren.filter((node) => node.type !== 'comment');
        const [key, value] = elements;
        if (elements.length !== 2 || (key?.type !== 'string' && key?.type !== 'encapsed_string')
          || value?.type !== 'class_constant_access_expression' || value.namedChildCount !== 2
          || value.lastNamedChild?.text.toLowerCase() !== 'class') continue;
        const argument = /^(['"])([^'"\\$]+)\1$/u.exec(source.slice(key.startIndex, key.endIndex))?.[2];
        const returnType = absoluteName.exec(value.firstNamedChild?.text ?? '')?.[1];
        if (!argument || !returnType || (fqfn && (fqfn.length > 4096 || argument.length > 32_768 || returnType.length > 4096))) continue;
        const location = { uri, start: value.startIndex, end: value.endIndex };
        if (fqfn) facts.literalFunctionReturns.push({ fqfn, parameterIndex, argument, returnType, ...location });
        else if (ownerFqcn && name) facts.literalMethodReturns.push({ ownerFqcn, name: name.text, argument, returnType, ...location });
        if (factCount(facts) > maxFacts) return;
      }
    }
  } finally { tree.delete(); }
}

export async function loadPhpStormMetadata(root: string, parser: PhpSyntaxParser, openSources: ReadonlyMap<string, string>,
  uriForPath: (path: string) => string): Promise<PhpStormFacts> {
  const base = join(root, metadataName);
  const info = await lstat(base).catch(() => undefined);
  if (info?.isSymbolicLink()) return emptyFacts();
  const paths = new Set<string>([base]);
  if (info?.isDirectory()) {
    paths.delete(base);
    const directories = [base];
    const inspected = new Set<string>();
    let scanned = 0;
    for (const path of directories) {
      if (path !== base && !(await lstat(path).catch(() => undefined))?.isDirectory()) continue;
      const directory = await opendir(path).catch(() => undefined);
      if (!directory) return emptyFacts();
      inspected.add(path);
      for await (const entry of directory) {
        if (++scanned > maxDirectoryEntries) return emptyFacts();
        if (entry.isDirectory()) directories.push(join(path, entry.name));
        else if (entry.isFile() && entry.name.toLowerCase().endsWith('.php')) paths.add(join(path, entry.name));
        if (paths.size > maxFiles) return emptyFacts();
      }
    }
    for (const path of openSources.keys()) {
      if (inspected.has(dirname(path)) && isPhpStormMetadataPath(root, path)) paths.add(path);
    }
  }
  if (paths.size > maxFiles) return emptyFacts();
  const facts = emptyFacts();
  for (const path of [...paths].sort()) {
    const file = path === base ? info : await lstat(path).catch(() => undefined);
    if (file && (!file.isFile() || file.size > maxFileBytes)) continue;
    const source = openSources.get(path) ?? (file && await readFile(path, 'utf8').catch(() => undefined));
    if (source === undefined || Buffer.byteLength(source) > maxFileBytes) continue;
    readMetadata(source, uriForPath(path), parser, facts);
    if (factCount(facts) > maxFacts) return emptyFacts();
  }
  return facts;
}
