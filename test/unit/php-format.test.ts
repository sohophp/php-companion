import { readFile, readdir } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { formatPhp, type FormatRequest } from '../../src/formatting/phpFormat.js';

async function apply(source: string, options: Partial<FormatRequest> = {}): Promise<string> {
  const edits = await formatPhp({ phpVersion: '8.5', tabSize: 4, insertSpaces: true, printWidth: 120, endOfLine: 'lf', ...options, source });
  for (const edit of edits.reverse()) source = source.slice(0, edit.start) + edit.text + source.slice(edit.end);
  return source;
}

describe('PHP formatting', () => {
  it('places declaration and control braces and keeps the result stable', async () => {
    const input = '<?php\nclass C{function id(int $a):int{if($a>0){return $a;}return 0;}}';
    const expected = '<?php\nclass C\n{\n    function id(int $a): int\n    {\n        if ($a > 0) {\n            return $a;\n        }\n        return 0;\n    }\n}';
    expect(await apply(input)).toBe(expected);
    expect(await apply(expected)).toBe(expected);
  });
  it('restricts changes to the selected offsets including after non-ASCII text', async () => {
    const input = '<?php\n$a="你好😀";\n$b=2;\n$c=3;\n';
    expect(await apply(input, { range: { start: input.indexOf('$b'), end: input.indexOf('$c') } }))
      .toBe(input.replace('$b=2', '$b = 2'));
  });
  it('wraps chained calls at the preferred width using CRLF and tabs', async () => {
    const input = '<?php\r\n$r=$service->firstMethod($value)->secondMethod($value)->thirdMethod($value);\r\n';
    const result = await apply(input, { printWidth: 40, endOfLine: 'crlf', insertSpaces: false });
    expect(result).toContain('\r\n\t->secondMethod($value)');
    expect(result).not.toMatch(/(?<!\r)\n/);
  });
  it('preserves rendered HTML, string quotes, comments, and nowdoc contents', async () => {
    const input = "<b>  <?= $a+1 ?>  </b>\n<?php\n// keep  me\n$x=<<<'DATA'\n  hello   世界\nDATA;\n$y='z';";
    expect(await apply(input)).toBe(input.replace('$a+1', '$a + 1').replace('$x=', '$x = ').replace("$y='z'", "$y = 'z'"));
  });
  it('keeps intentionally multiline arrays with a trailing comma and nested indentation', async () => {
    const input = '<?php\n$x=[\n  1,\n [\n 2,\n ],\n];';
    const expected = '<?php\n$x = [\n    1,\n    [\n        2,\n    ],\n];';
    expect(await apply(input)).toBe(expected);
    expect(await apply(expected)).toBe(expected);
  });
  it('honors formatter markers and leaves the halt payload untouched', async () => {
    const input = '<?php\n// @formatter:off\n$a=1;\n// @formatter:on\n$b=2;';
    expect(await apply(input)).toBe(input.replace('$b=2', '$b = 2'));
    const binary = '<?php $a=1;__halt_compiler();abc\u0000';
    expect(await apply(binary)).toBe(binary);
  });
});

describe('PhpStorm reference output', async () => {
  const root = 'test/fixtures/php-format/phpstorm';
  for (const file of await readdir(root + '/input')) {
    it(file, async () => {
      const input = await readFile(root + '/input/' + file, 'utf8');
      const expected = await readFile(root + '/expected/' + file, 'utf8');
      const output = await apply(input);
      expect(output).toBe(expected);
      expect(await apply(output)).toBe(expected);
      expect(await apply(input, { nativeStyle: 'phpstorm' })).toBe(expected);
    });
  }
});

it('uses the project grammar across legacy keywords, attributes, unions and property hooks', async () => {
  const legacy = '<?php\nfunction match($x){return $x+1;}';
  expect(await apply(legacy, { phpVersion: '7.2' })).toContain('return $x + 1;');
  await expect(apply(legacy, { phpVersion: '8.0' })).rejects.toThrow();
  expect(await apply('<?php\n#[Attr] function f(int|string $v){return $v;}', { phpVersion: '8.0' })).toContain('return $v;');
  const hooks = '<?php\nclass C{public string $name {get=>strtoupper($this->name);}}';
  expect(await apply(hooks, { phpVersion: '8.4' })).toContain('get => strtoupper(');
  await expect(apply(hooks, { phpVersion: '7.2' })).rejects.toThrow();
});

it('applies project alignment, argument wrapping and continuation indentation', async () => {
  const input = "<?php\n$x=[\n'a'=>1,\n'long'=>2,\n];\nf($x,42);";
  const config = { alignArrayArrows: true, continuationIndent: 2, wrapArguments: 'onePerLine' } as const;
  const result = await apply(input, config);
  expect(result).toContain("'a'    => 1,\n    'long' => 2");
  expect(result).toContain('f(\n  $x,\n  42\n);');
  expect(await apply(result, config)).toBe(result);
  const chain = '<?php\n$x=$obj\n->a()\n->b();';
  expect(await apply(chain, { keepChainBreaks: true, continuationIndent: 2 })).toContain('\n  ->a()\n  ->b()');
  expect(await apply(chain, { keepChainBreaks: false })).toContain('$obj->a()->b()');
});

describe('PhpStorm layout preset', async () => {
  const root = 'test/fixtures/php-format/phpstorm/preset';
  for (const file of await readdir(root + '/input')) {
    it(file, async () => {
      const input = await readFile(root + '/input/' + file, 'utf8');
      const expected = await readFile(root + '/expected/' + file, 'utf8');
      expect(await apply(input, { nativeStyle: 'phpstorm' })).toBe(expected);
      expect(await apply(expected, { nativeStyle: 'phpstorm' })).toBe(expected);
    });
  }
});

it('limits punctuation formatting to the current line or matched block', async () => {
  const line = '<?php\n$a=1;\n$b=2;\n$c=3;\n';
  expect(await apply(line, { onType: { character: ';', offset: line.indexOf('$b=2;') + 5 } }))
    .toBe(line.replace('$b=2;', '$b = 2;'));
  const block = '<?php\n$a=1;\nif($a){$b=2;}\n$c=3;\n';
  const result = await apply(block, { onType: { character: '}', offset: block.indexOf('}') + 1 } });
  expect(result).toContain('$a=1;\nif($a) {');
  expect(result).toContain('$b = 2;');
  expect(result).toContain("}\n$c=3;");
  const literal = '<?php\n$a="text;";\n$b=2;\n';
  expect(await apply(literal, { onType: { character: ';', offset: literal.indexOf(';') + 1 } })).toBe(literal);
});

it('keeps the first call inline when later links already start on new lines', async () => {
  const source = "<?php\n$container->services()\n    ->set('app.php.consumer')\n    ->arg('$mailer', service('App\\Service\\Mailer'))\n    ->property('fallback', service('app.mailer'))\n    ->arg('$transport', param('app.transport'))\n    ?->arg('$fallbackTransport', param('app.php_transport'));\n";
  expect(await apply(source, { nativeStyle: 'phpstorm' })).toBe(source);
});

it('keeps compact arguments at the default PhpStorm width and preserves explicit boolean breaks', async () => {
  const compact = '<?php\nfunction checkGenericCallResults(GenericCallMethods $methods, array $dynamicGenericArguments, array $shapedGenericArguments, ReversedPair $reorderedGenericPair, ReversedPair $reorderedGenericPairTwo): void\n{\n    acceptNamedCallableState($variadic(new InheritedConstructedReadonlyState(), new InheritedConstructedReadonlyState()));\n}\n';
  expect(await apply(compact, { nativeStyle: 'phpstorm' })).toBe(compact);
  const boolean = '<?php\nfunction test($class, $item, $expected): bool\n{\n    return class_exists($class)\n        && is_a($item, $expected)\n        && count(get_class_methods($class)) > 0;\n}\n';
  expect(await apply(boolean, { nativeStyle: 'phpstorm' })).toBe(boolean);
});

it('uses a continuation line for each operator in a PHP pipeline', async () => {
  const source = '<?php\nfunction inspectPipe(PipeInput $input): void\n{\n    $result = $input |> pipeToMiddle(...) |> pipeToOutput(...);\n    $single = $input |> pipeToOutput(...);\n}\n';
  const expected = source.replace('$input |> pipeToMiddle(...) |> pipeToOutput(...);', '$input\n            |> pipeToMiddle(...)\n            |> pipeToOutput(...);');
  expect(await apply(source, { nativeStyle: 'phpstorm' })).toBe(expected);
  expect(await apply(expected, { nativeStyle: 'phpstorm' })).toBe(expected);
});
