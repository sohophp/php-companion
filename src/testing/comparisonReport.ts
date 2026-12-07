export interface AssertionComparison { expected: string; actual: string }

export function comparisonKey(className: string, testName: string): string {
  return JSON.stringify([className, testName]);
}

const escapes: Record<string, string> = { n: '\n', r: '\r', "'": "'", '|': '|', '[': '[', ']': ']' };

export function parseTestComparisons(report: string): Map<string, AssertionComparison> {
  const comparisons = new Map<string, AssertionComparison>();
  const active = new Map<string, { key: string; name: string }>();
  const ambiguous = new Set<string>();
  for (const line of report.split(/\r?\n/u)) {
    const event = /^##teamcity\[(testStarted|testFailed|testFinished)((?: [^\n]*)?)\]$/u.exec(line);
    if (!event) continue;
    const attributes = new Map<string, string>();
    const fields = / ([a-zA-Z]+)='((?:\|[nr'|[\]]|[^'|])*)'/guy;
    let field: RegExpExecArray | null;
    let offset = 0;
    while ((field = fields.exec(event[2]!))) {
      if (attributes.has(field[1]!)) break;
      attributes.set(field[1]!, field[2]!.replace(/\|([nr'|[\]])/gu, (_, character: string) => escapes[character]!));
      offset = fields.lastIndex;
    }
    if (offset !== event[2]!.length) continue;
    const name = attributes.get('name');
    const flow = attributes.get('flowId') ?? '';
    if (!name) continue;
    if (event[1] === 'testStarted') {
      const hint = attributes.get('locationHint');
      const method = '::' + name;
      const owner = hint?.startsWith('php_qn://') && hint.endsWith(method) ? hint.slice(0, -method.length) : '';
      const separator = owner.lastIndexOf('::');
      const className = separator >= 0 ? owner.slice(separator + 2).replace(/^\\/u, '') : '';
      active.delete(flow);
      if (className) active.set(flow, { name, key: comparisonKey(className, name) });
    } else if (event[1] === 'testFinished') {
      active.delete(flow);
    } else {
      const test = active.get(flow);
      const expected = attributes.get('expected');
      const actual = attributes.get('actual');
      if (test?.name !== name || attributes.get('type') !== 'comparisonFailure' || expected === undefined || actual === undefined
        || ambiguous.has(test.key)) continue;
      if (comparisons.has(test.key)) {
        comparisons.delete(test.key);
        ambiguous.add(test.key);
      } else comparisons.set(test.key, { expected, actual });
    }
  }
  return comparisons;
}
