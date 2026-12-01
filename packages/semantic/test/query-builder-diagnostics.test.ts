import { afterAll, beforeAll, expect, it } from 'vitest';
import { PhpSyntaxParser } from '@php-companion/parser';
import { SemanticWorkspace } from '../src/index.js';

let parser: PhpSyntaxParser;
beforeAll(async () => { parser = await PhpSyntaxParser.createDefault(); });
afterAll(() => parser.dispose());

it('distinguishes chained methods, guarded values and the native JSON throw flag', () => {
  const workspace = new SemanticWorkspace(parser);
  const uri = 'file:///QueryDiagnostics.php';
  const source = `<?php declare(strict_types=1);
    namespace App;
    use function is_array;
    enum Direction { case Ascending; }
    class Builder { function join(string $path, string $alias): self {return $this;} }
    function inspect(Builder $builder, array|string $part, Direction|string|null $order): void {
      $builder->join('a', 'b')->join('c', 'd');
      join(',', 'bad');
      if (is_array($part) && $order !== null) {
        $part = reset($part);
      }
      if ($order instanceof Direction) { return; }
      if ($order === null) { return; }
      strtolower($order);
      hash('sha256', json_encode([], JSON_THROW_ON_ERROR));
      hash('sha256', json_encode([]));
      if (is_array($part)) { $part = 'changed'; reset($part); }
    }`;
  try {
    workspace.update('php-companion-builtin:/common-core.php', `<?php
      const JSON_THROW_ON_ERROR = 4194304;
      function join(string $separator, array $array): string {}
      function is_array(mixed $value): bool {}
      function reset(array &$array): mixed {}
      function strtolower(string $string): string {}
      function json_encode(mixed $value, int $flags = 0): string|false {}
      function hash(string $algo, string $data): string {}`);
    workspace.update(uri, source, true);
    expect(workspace.incompatibleArguments(uri).map(d => [d.callable, source.slice(d.start,d.end)])).toEqual([
      ['join', "'bad'"], ['hash', 'json_encode([])'], ['reset', '$part'],
    ]);
  } finally { workspace.dispose(); }
});
