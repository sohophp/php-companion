import type { PhpSyntaxParser } from '@php-companion/parser';
import type { SemanticWorkspace } from '@php-companion/semantic';

export async function enumMatchEdit(parser: PhpSyntaxParser, workspace: SemanticWorkspace, uri: string, source: string,
  offset: number, hydrate: (name: string) => Promise<void>): Promise<{ start: number; text: string; cursor: number } | undefined> {
  const tree = parser.parseTree(source, undefined, uri);
  try {
    let node = tree.rootNode.descendantForIndex(offset);
    while (node && node.type !== 'match_expression') node = node.parent;
    const subject = node?.childForFieldName('condition')?.namedChildren.find(child => child?.type !== 'comment');
    const body = node?.childForFieldName('body');
    if (!subject || !body || body.hasError || body.lastChild?.text !== '}') return;
    const infer = (): string | undefined => workspace.provenExpressionType(uri, subject.startIndex, subject.endIndex)?.replace(/^\\/, '');
    let type = infer();
    if (!type && subject.type === 'variable_name') {
      const owners = workspace.typeDefinitionOwnerTypeNamesAt(uri, subject.startIndex + 1);
      if (owners.length === 1) { await hydrate(owners[0]!); type = infer(); }
    }
    if (!type || !/^[\p{L}_][\p{L}\p{N}_\\]*$/u.test(type)) return;
    if (!workspace.typeByFqcn(type)) await hydrate(type);
    const declaration = workspace.typeByFqcn(type);
    if (declaration?.kind !== 'enum') return;
    const present = new Set<string>();
    for (const arm of body.namedChildren) {
      if (!arm || arm.type === 'comment' || arm.type === 'match_default_expression') continue;
      for (const item of arm.childForFieldName('conditional_expressions')?.namedChildren ?? []) {
        if (!item || item.type === 'comment') continue;
        if (item.type !== 'class_constant_access_expression') return;
        const name = item.lastNamedChild;
        const member = name && workspace.memberAt(uri, name.startIndex);
        if (!member || member.constantKind !== 'enum-case' || member.typeScopeFqcn !== declaration.fqcn) return;
        present.add(member.name);
      }
    }
    const cases = workspace.publicTypeMembers(type).filter(member => member.constantKind === 'enum-case' && !present.has(member.name));
    if (!cases.length) return;
    const start = body.startIndex + 1;
    const base = /^[\t ]*/.exec(source.slice(source.lastIndexOf('\n', body.startIndex) + 1))![0];
    const existing = /^\r?\n([\t ]*)\S/.exec(source.slice(start));
    const indent = existing && existing[1]!.length > base.length ? existing[1]! : base + (base.includes('\t') ? '\t' : '    ');
    const eol = source.includes('\r\n') ? '\r\n' : '\n';
    const prefix = eol + indent + '\\' + declaration.fqcn + '::';
    let text = cases.map(item => prefix + item.name + ' => null,').join('');
    const cursor = start + prefix.length + cases[0]!.name.length + ' => '.length;
    if (!/^\s*\n/.test(source.slice(start))) text += eol + (body.namedChildCount ? indent : base);
    return { start, text, cursor };
  } finally { tree.delete(); }
}
