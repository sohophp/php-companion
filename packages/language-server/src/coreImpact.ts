import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import { PhpSyntaxParser, type PhpParserPaths, type ParsedCall, type ParsedParameter } from '@php-companion/parser';
import { SemanticWorkspace } from '@php-companion/semantic';

type Parameter = Pick<ParsedParameter, 'name' | 'variadic' | 'defaultValue'>;
type Change = { method: string; kind: 'removed' | 'renamed-parameter' | 'required-parameter'; before?: string; after?: string; index?: number };
type SiteCall = { file: string; call: ParsedCall; line: number };
const excluded = new Set(['.git', 'vendor', 'node_modules']);

async function* phpFiles(root: string, skip: Set<string>, limits: { bytes: number; files: number }): AsyncGenerator<string> {
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory() && !excluded.has(entry.name) && !skip.has(path)) yield* phpFiles(path, skip, limits);
    if (entry.isFile() && /\.php$/i.test(entry.name)) {
      limits.bytes += (await stat(path)).size;
      if (++limits.files > 20_000 || limits.bytes > 128 * 1024 * 1024) throw new Error('Core impact scan exceeds 20,000 PHP files or 128 MiB.');
      yield path;
    }
  }
}

function signatureChanges(method: string, old: Parameter[], current: Parameter[]): Change[] {
  const changes: Change[] = [];
  for (const [index, param] of current.entries()) {
    const previous = old.find(p => p.name === param.name);
    const oldAt = old[index];
    const renamed = !previous && oldAt && !current.some(p => p.name === oldAt.name);
    if (renamed) changes.push({ method, kind: 'renamed-parameter', before: oldAt.name, after: param.name, index });
    const prior = previous ?? (renamed ? oldAt : undefined);
    if (param.defaultValue === undefined && !param.variadic && (!prior || prior.defaultValue !== undefined || prior.variadic))
      changes.push({ method, kind: 'required-parameter', after: param.name, index });
  }
  return changes;
}

function affected(call: ParsedCall, change: Change, parameters: Parameter[]): boolean {
  if (change.kind === 'removed') return true;
  if (call.firstClassCallable || call.partialApplication) return false;
  if (change.kind === 'renamed-parameter') return call.arguments.some(arg => arg.name === change.before);
  if (call.arguments.some(arg => arg.unpacked)) return false;
  const positional = call.arguments.filter(arg => !arg.name).length;
  const named = new Set(call.arguments.map(arg => arg.name));
  return parameters.some((param, index) => param.defaultValue === undefined && !param.variadic
    && index >= positional && !named.has(param.name));
}

interface ImpactReport {
  oldRoot: string; newRoot: string; site: string;
  changes: Change[];
  impacts: Array<Change & { file: string; line: number }>;
  unresolved: number; skipped: string[]; uncertainMethods: string[];
}

export async function coreImpact(oldDir: string, newDir: string, siteDir: string, paths: PhpParserPaths): Promise<ImpactReport> {
  const [oldRoot, newRoot, site] = await Promise.all([realpath(resolve(oldDir)), realpath(resolve(newDir)), realpath(resolve(siteDir))]);
  if (new Set([oldRoot, newRoot, site]).size !== 3) throw new Error('Select distinct old core, new core and site directories.');
  const parser = await PhpSyntaxParser.create(paths);
  const old = new SemanticWorkspace(parser), current = new SemanticWorkspace(parser);
  const methods = new Map<string, { owner: string; name: string; parameters: Parameter[]; file: string }>();
  const newMethods = new Map<string, Parameter[]>();
  const uncertainMethods: string[] = [];
  const calls: SiteCall[] = [];
  const skipped: string[] = [];
  const limits = { files: 0, bytes: 0 };
  try {
    for (const root of [oldRoot, newRoot, site]) {
      for await (const file of phpFiles(root, new Set([oldRoot, newRoot, site]), limits)) {
        const source = await readFile(file, 'utf8');
        const facts = parser.parse(source);
        try {
          if (facts.errors.length) { skipped.push(file); continue; }
          if (root === newRoot) {
            current.updateDeclarations(file, source);
            for (const method of facts.callables) if (method.containerFqcn && method.visibility === 'public')
              newMethods.set(method.fqcn.toLowerCase(), method.parameters);
            continue;
          }
          if (root === oldRoot) {
            old.updateDeclarations(file, source);
            for (const method of facts.callables) if (method.containerFqcn && method.visibility === 'public')
              methods.set(method.fqcn.toLowerCase(), { owner: method.containerFqcn, name: method.name, parameters: method.parameters, file });
          } else {
            old.update(file, source);
            const lines = [0];
            for (let i = source.indexOf('\n'); i >= 0; i = source.indexOf('\n', i + 1)) lines.push(i + 1);
            let line = 0;
            for (const call of [...facts.calls].sort((a, b) => a.nameStart - b.nameStart)) {
              while (line + 1 < lines.length && lines[line + 1]! <= call.nameStart) line++;
              if (call.kind !== 'function') calls.push({ file, call, line: line + 1 });
            }
          }
        } finally { facts.tree.delete(); }
      }
    }
    const changes = new Map<string, Change[]>();
    const signatures = new Map<string, Parameter[]>();
    for (const [key, method] of methods) {
      const type = current.typeByFqcn(method.owner);
      const next = newMethods.get(key) ?? (type && current.publicTypeMembers(type.fqcn)
        .find(m => m.kind === 'method' && m.name.toLowerCase() === method.name.toLowerCase())?.parameters);
      const name = method.owner + '::' + method.name;
      if (!next && ((!type && skipped.some(path => path.startsWith(newRoot + sep))) ||
        (type && !current.declarationHierarchySourceUris(type.fqcn)))) { uncertainMethods.push(name); continue; }
      const list: Change[] = next ? signatureChanges(name, method.parameters, next) : [{ method: name, kind: 'removed' }];
      if (list.length) { changes.set(key, list); signatures.set(key, next ?? []); }
    }
    const impacts = [];
    let unresolved = 0;
    for (const { file, call, line } of calls) {
      let member = old.memberAt(file, call.nameStart);
      if (!member && call.kind === 'constructor') {
        const type = old.typeAt(file, call.nameStart);
        if (type) member = old.publicTypeMembers(type.fqcn).find(m => m.name.toLowerCase() === '__construct');
      }
      if (!member) { unresolved++; continue; }
      const key = member.fqcn.toLowerCase();
      if (methods.get(key)?.file !== member.uri) continue;
      for (const change of changes.get(key) ?? []) if (affected(call, change, signatures.get(key) ?? [])) impacts.push({ file: relative(site, file), line, ...change });
    }
    return { oldRoot, newRoot, site, changes: [...changes.values()].flat(), impacts, unresolved, skipped, uncertainMethods };
  } finally { old.dispose(); current.dispose(); parser.dispose(); }
}
