import type { ExternalLiteralMethodReturnFact, SemanticFactLocation, SemanticFactsContribution } from '@php-companion/semantic-provider';

export interface LiteralFunctionReturnFact extends SemanticFactLocation {
  fqfn: string;
  parameterIndex?: number;
  argument: string;
  returnType: string;
}

export interface WorkspaceSemanticFacts extends SemanticFactsContribution {
  literalFunctionReturns?: readonly LiteralFunctionReturnFact[];
}

type LiteralReturnCandidates<Key, Fact> = Map<Key, Map<string, Fact[]>>;

function add<Key, Fact extends { argument: string }>(index: LiteralReturnCandidates<Key, Fact>, key: Key, fact: Fact): void {
  let entries = index.get(key);
  if (!entries) { entries = new Map(); index.set(key, entries); }
  const candidates = entries.get(fact.argument);
  if (candidates) candidates.push(fact);
  else entries.set(fact.argument, [fact]);
}

export function createLiteralReturnIndex(contributions: Iterable<WorkspaceSemanticFacts>): {
  methods: LiteralReturnCandidates<string, ExternalLiteralMethodReturnFact>;
  functions: Map<string, LiteralReturnCandidates<number, LiteralFunctionReturnFact>>;
} {
  const methods = new Map<string, Map<string, ExternalLiteralMethodReturnFact[]>>();
  const functions = new Map<string, LiteralReturnCandidates<number, LiteralFunctionReturnFact>>();
  for (const contribution of contributions) {
    for (const fact of contribution.literalMethodReturns) add(methods, fact.name.toLowerCase(), fact);
    for (const fact of contribution.literalFunctionReturns ?? []) {
      const name = fact.fqfn.toLowerCase();
      let positions = functions.get(name);
      if (!positions) { positions = new Map(); functions.set(name, positions); }
      add(positions, fact.parameterIndex ?? 0, fact);
    }
  }
  return { methods, functions };
}
