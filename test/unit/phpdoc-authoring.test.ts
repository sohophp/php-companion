import { readFile } from 'node:fs/promises';
import { beforeAll, describe, expect, it } from 'vitest';
import { PhpSyntaxParser } from '@php-companion/parser';
import { inspectTarget, missingTags, repairDoc, syncInsert, tagText, type DocTarget } from '../../src/phpdoc/authoring.js';
import { renderDoc } from '../../src/phpdoc/style.js';

let parser: PhpSyntaxParser;
beforeAll(async () => { parser = await PhpSyntaxParser.create({ coreWasmPath: 'dist/web-tree-sitter.wasm', phpWasmPath: 'dist/tree-sitter-php.wasm' }); });
function target(source: string, at: string): DocTarget {
  return inspectTarget(parser, source, source.indexOf(at))!;
}

describe('PHPDoc authoring', () => {
  it('reads attributed methods, nullable, union/intersection, references and variadics from syntax', () => {
    const source = '<?php class C { /** */ #[Example] public function load((A&B)|C &$item, ?Name $name, string ...$rest): A|B {} }';
    expect(target(source, '/**').tags.map(tagText)).toEqual(['@param (A&B)|C $item', '@param ?Name $name', '@param string ...$rest', '@return A|B']);
  });
  it('recognizes promoted and untyped parameters while omitting constructor, destructor and void returns', () => {
    for (const sig of ['__construct(public readonly A $a, $b)', '__destruct()', 'f(): void']) {
      const declaration = target('<?php class C { function ' + sig + ' {} }', 'function');
      expect(declaration.tags.some(t => t.kind === 'return')).toBe(false);
      if (sig.startsWith('__construct')) expect(declaration.tags.map(tagText)).toEqual(['@param A $a', '@param mixed $b']);
    }
  });
  it('handles PHP 7 names, defaults containing commas, and ignores nested closure returns', () => {
    const source = '<?php function match($v = [1,2]) { $f = function () { return 42; }; }';
    expect(target(source, 'function').tags.map(tagText)).toEqual(['@param array $v']);
  });
  it('supports types, class members and typed constants', () => {
    for (const sig of ['class C {}', 'interface I {}', 'trait T {}', 'enum E {}']) {
      expect(target('<?php /** */ ' + sig, '/**').tags).toEqual([]);
    }
    expect(target('<?php class C { /** */ private array $xs = []; }', '/**').tags.map(tagText)).toEqual(['@var array']);
    expect(target('<?php class C { /** */ const int FOO=4; }', '/**').tags.map(tagText)).toEqual(['@var int']);
  });
  it('only appends missing tags; keeps prose, dialects, unknown tags, stale names and refined types', () => {
    const source = '<?php\r\n/** 说明😀\r\n * @param list<User> $xs manual\r\n * @psalm-param int $n\r\n * @param float $old\r\n * @project XYZ\r\n */\r\nfunction useIt(array $xs,int $n, $extra): bool {}';
    const decl = target(source, 'function');
    expect(missingTags(decl).map(tagText)).toEqual(['@param mixed $extra', '@return bool']);
    const edit = syncInsert(decl, source, '\r\n')!;
    const after = source.slice(0, edit.at) + edit.text + source.slice(edit.at);
    expect(after).toBe(source.replace(' */', ' * @param mixed $extra\r\n * @return bool\r\n */'));
    expect(syncInsert(target(after, 'function'), after, '\r\n')).toBeUndefined();
  });
  it('keeps Unicode names, untyped manual tags and unrelated syntax errors outside the declaration', () => {
    const source = '<?php function broken() { $error = ; }\n/**\n * @param list<int> $a列表\n * @param $manual explanation\n */\nfunction ok(array $a列表, $manual, int $new): void {}';
    const decl = target(source, 'function ok');
    expect(missingTags(decl).map(tagText)).toEqual(['@param int $new']);
  });
  it('preserves one-line comments and ignores declarations unrelated to a comment', () => {
    const source = '<?php /** old summary */ function f($a) {}';
    expect(syncInsert(target(source, '/**'), source, '\n')?.text).toBe('\n * @param mixed $a\n ');
    expect(target('<?php /** old */ $x=2; function f() {}', '/**')).toBeUndefined();
    expect(target('<?php // comment\nfunction f() {}','//')).toBeUndefined();
  });
});

describe('PHPDoc generation style', () => {
  it('honors template order, spacing, descriptions and grouped imports', () => {
    const source = '<?php namespace App; use Vendor\\Model\\{User as Account, Group}; function find(Account|Group $value, int $flag): bool {}';
    const decl = inspectTarget(parser, source, source.indexOf('function'), false, true)!;
    const lines = renderDoc(decl, {
      useShortNames: false, qualifyClassNames: true, alignParams: true, alignReturn: true, paramDescription: 'explain',
      functionTemplate: { message: { gapAfter: false }, return: {}, extraTag: { content: '@since ${###:1.0}' }, param: { gapBefore: true } },
    });
    const rendered = lines.map(line => line.map(part => part.text).join(''));
    expect(rendered).toEqual(['', '@return boolean', '@since ${###:1.0}', '',
      '@param  \\Vendor\\Model\\User|\\Vendor\\Model\\Group $value explain',
      '@param  integer                                $flag  explain']);
  });
  it('supports separate member templates, descriptions, extra tags and optional void', () => {
    const text = (decl: DocTarget, style: Parameters<typeof renderDoc>[1]): string[] =>
      renderDoc(decl, style).map(line => line.map(part => part.text).join(''));
    const klass = target('<?php class C {}', 'class');
    expect(text(klass, { classTemplate: { copyright: { content: '@copyright Project' }, extra: {} }, extra: ['@package Lib'] }))
      .toEqual(['@copyright Project', '@package Lib']);
    const prop = target('<?php class C { public $thing; }', 'public');
    expect(text(prop, { propertyTemplate: { var: {} }, defaultType: 'unknown', varDescription: 'property' }))
      .toEqual(['@var unknown property']);
    const callable = target('<?php function reset(): void {}', 'function');
    expect(text(callable, { returnVoid: true, returnDescription: 'none', gap: false, returnGap: true }))
      .toEqual(['', '', '@return void none']);
    expect(text(callable, { returnVoid: false })).toEqual(['']);
    const decl = target('<?php function useFlag(bool $flag): int {}', 'function');
    expect(renderDoc(decl, { editableTypes: true }).flat().filter(part => part.placeholder).map(part => part.text))
      .toEqual(['', 'bool', 'int']);
  });
  it('uses literal evidence for types and only documents direct exceptions outside a catch boundary', () => {
    const declaration = target('<?php function read($xs = []) { try { throw new Hidden(); } catch (Hidden $e) {} if ($xs) throw new Failure(); return "ok"; }', 'function');
    expect(declaration.tags.map(tagText)).toEqual(['@param array $xs', '@return string', '@throws Failure']);
    expect(target('<?php function pass(Record $item) { return $item; }', 'function').tags.map(tagText)).toEqual(['@param Record $item', '@return Record']);
    expect(target('<?php function gen() { yield 1; return 2; }', 'function').tags.map(tagText)).toEqual(['@return \\Generator']);
    expect(target('<?php class C { public $ids = [1, 2]; }','public').tags.map(tagText)).toEqual(['@var array']);
  });
});

it('plans only a reviewed stale tag line or the exact conflicting native type', () => {
  const source = '<?php\n/** Summary\n * @param int $stale explanation\n * @param int $current actual description\n * @custom keep\n */\nfunction run(string $current): void {}';
  const decl = target(source, 'function');
  const stale = source.indexOf('@param');
  const current = source.indexOf('int $current');
  const remove = repairDoc(decl, source, stale)!;
  expect(source.slice(remove.start, remove.end)).toBe(' * @param int $stale explanation\n');
  expect(repairDoc(decl, source, current, { start: current, end: current + 3 })).toEqual({ start: current, end: current + 3, text: 'string', remove: false });
});

it('matches the PhpStorm Enter reference for functions, a class, a property and a constructor', async () => {
  const reference = JSON.parse(await readFile('test/fixtures/phpdoc/phpstorm-2026.3.0.1.json', 'utf8')) as {
    fixtures: { input: string; expected: string; declarations: string[] }[];
  };
  for (const { input, expected, declarations } of reference.fixtures) {
    let generated = input;
    for (const name of [...declarations].reverse()) {
      const decl = target(generated, name);
      const lineStart = generated.lastIndexOf('\n', decl.start - 1) + 1;
      const previousLine = generated.lastIndexOf('\n', lineStart - 2) + 1;
      const indent = generated.slice(lineStart, decl.start);
      const lines = renderDoc(decl, { preset: 'phpstorm' })
        .map(parts => indent + (parts.length ? ' * ' : ' *') + parts.map(part => part.text).join(''));
      const before = !indent && generated.slice(0, previousLine).split('\n').at(-2)?.trim() ? '\n' : '';
      generated = generated.slice(0, previousLine) + before + indent + '/**\n' + lines.join('\n') + '\n'
        + indent + ' */\n' + generated.slice(lineStart);
    }
    expect(generated).toBe(expected);
  }
});
