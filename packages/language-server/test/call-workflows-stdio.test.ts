import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { expect, it } from 'vitest';
import { CancellationTokenSource, createProtocolConnection, StreamMessageReader, StreamMessageWriter, type CodeLens, type CompletionList, type DocumentLink, type Location, type Range, type SelectionRange } from 'vscode-languageserver/node.js';

function position(source: string, offset: number): { line: number; character: number } {
  const lines = source.slice(0, offset).split('\n');
  return { line: lines.length - 1, character: lines.at(-1)!.length };
}

async function inProject(indexingMode: string, run: (connection: ReturnType<typeof createProtocolConnection>,
  open: (name: string, source: string) => Promise<string>, store: (name: string, source: string) => Promise<string>) => Promise<void>,
  options: { autoloadFiles?: string[]; phpVersion?: string; fileExclusions?: string[]; maxFiles?: number } = {}): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'sophp-call-workflows-'));
  const folder = join(root, 'src');
  await mkdir(folder);
  await writeFile(join(root, 'composer.json'), JSON.stringify({ autoload: { 'psr-4': { 'Demo\\': 'src/' }, files: options.autoloadFiles } }));
  const server = spawn(process.execPath, [resolve('../../dist/language-server.js'), '--stdio',
    '--parser-core-wasm', resolve('../../dist/web-tree-sitter.wasm'), '--php-wasm', resolve('../../dist/tree-sitter-php.wasm')]);
  const exited = once(server, 'exit');
  const connection = createProtocolConnection(new StreamMessageReader(server.stdout), new StreamMessageWriter(server.stdin));
  connection.onRequest('window/workDoneProgress/create', () => null);
  connection.onRequest('client/registerCapability', () => null);
  connection.listen();
  const store = async (name: string, source: string): Promise<string> => {
    const file = join(folder, name + '.php');
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, source);
    return pathToFileURL(file).href;
  };
  const open = async (name: string, source: string): Promise<string> => {
    const uri = await store(name, source);
    await connection.sendNotification('textDocument/didOpen', { textDocument: { uri, languageId: 'php', version: 1, text: source } });
    return uri;
  };
  try {
    expect(await connection.sendRequest('initialize', { rootUri: pathToFileURL(root).href, capabilities: {},
      initializationOptions: {
        indexingMode, phpVersion: options.phpVersion ?? '7.2', testMode: true,
        workspaceIndexExclusions: [{ uri: pathToFileURL(root).href, patterns: options.fileExclusions ?? [] }],
        indexLimits: options.maxFiles && { maxFiles: options.maxFiles, maxFileSizeBytes: 1_048_576, maxTotalBytes: 4_194_304 },
      } })).toMatchObject({
      capabilities: { callHierarchyProvider: true, documentLinkProvider: { resolveProvider: false },
        selectionRangeProvider: true, codeLensProvider: { resolveProvider: false } },
    });
    await connection.sendNotification('initialized', {});
    await run(connection, open, store);
    await connection.sendRequest('shutdown');
    await connection.sendNotification('exit');
  } finally {
    connection.dispose();
    server.kill();
    await exited;
    await rm(root, { recursive: true, force: true });
  }
}

it('generates a versioned quick fix for a missing private method and declines existing, magic and unresolved inheritance cases', async () => {
  await inProject('onDemand', async (connection, open, store) => {
    const source = "<?php\nnamespace Demo;\nclass Target {\n    function start(string $title) { $this->normalize($title, 1); }\n}\n";
    const uri = await open('Target', source);
    const actions = async (text: string, version: number): Promise<any[]> => {
      if (version > 1) await connection.sendNotification('textDocument/didChange', {
        textDocument: { uri, version }, contentChanges: [{ text }],
      });
      const at = position(text, text.indexOf('->normalize') + 2);
      return await connection.sendRequest('textDocument/codeAction', { textDocument: { uri }, range: { start: at, end: at },
        context: { diagnostics: [], only: ['quickfix'], triggerKind: 1 } });
    };
    const fix = (await actions(source, 1)).find(action => action.title === 'Create private method normalize');
    expect(fix).toMatchObject({ edit: { documentChanges: [{ textDocument: { uri, version: 1 }, edits: [{ range: {
      start: { line: 4, character: 0 }, end: { line: 4, character: 0 },
    }, newText: expect.stringContaining('private function normalize(string $title, int $arg2)') }] }] },
    command: { command: 'phpCompanion.selectGeneratedMethodBody' } });
    const applied = source.slice(0, source.lastIndexOf('}')) + fix.edit.documentChanges[0].edits[0].newText + '}';
    const [, cursor, placeholder] = fix.command.arguments;
    expect(applied.slice(cursor, cursor + placeholder.length)).toBe(placeholder);
    expect(await actions(applied, 2)).not.toEqual(expect.arrayContaining([expect.objectContaining({ title: fix.title })]));
    expect(await actions(source.replace('class Target', 'class Target extends MissingBase'), 3))
      .not.toEqual(expect.arrayContaining([expect.objectContaining({ title: fix.title })]));
    await store('MagicBase', '<?php namespace Demo; class MagicBase { public function __call($name, $args) {} }');
    expect(await actions(source.replace('class Target', 'class Target extends MagicBase'), 4))
      .not.toEqual(expect.arrayContaining([expect.objectContaining({ title: fix.title })]));
  });
}, 30_000);

it('groups static call sites for the exact declaration and supports outgoing, cancellation and stale items', async () => {
  await inProject('onDemand', async (connection, open, store) => {
    const source = '<?php namespace Demo; class Target { function work() { helper(); helper(); } } function helper() {}';
    const uri = await open('Target', source);
    const caller = '<?php namespace Demo; class Caller { function test(Target $a) { $a->work(); $a->work(); (new Other())->work(); } }';
    const callerUri = await store('Caller', caller);
    await store('Other', '<?php namespace Demo; class Other { function work() {} }');
    await store('AliasUser', '<?php namespace Demo; use function Demo\\helper as alias; function test_alias() { alias(); }');
    const prepare = async (name: string): Promise<any> => {
      const at = position(source, source.lastIndexOf('function ' + name) + 'function '.length);
      const items: any[] = await connection.sendRequest('textDocument/prepareCallHierarchy', { textDocument: { uri }, position: at });
      expect(items).toHaveLength(1);
      return items[0];
    };
    const method = await prepare('work');
    const called = await connection.sendRequest('callHierarchy/outgoingCalls', { item: method });
    expect(called).toEqual([expect.objectContaining({ to: expect.objectContaining({ name: 'helper' }),
      fromRanges: expect.arrayContaining([expect.anything(), expect.anything()]) })]);
    const pause = { method: 'candidateScanStart' };
    expect(await connection.sendRequest('phpCompanion/testPauseNextQuery', pause)).toBe(true);
    const cancelled = new CancellationTokenSource();
    const pending = connection.sendRequest('callHierarchy/incomingCalls', { item: method }, cancelled.token);
    try {
      await expect.poll(() => connection.sendRequest('phpCompanion/testQueryState', { ...pause, uri }))
        .toMatchObject({ paused: true });
      cancelled.cancel();
      await expect(pending).resolves.toEqual([]);
    } finally {
      cancelled.dispose();
      await connection.sendRequest('phpCompanion/testReleaseQuery', pause);
    }
    expect(await connection.sendRequest('callHierarchy/incomingCalls', { item: method })).toEqual([
      expect.objectContaining({ from: expect.objectContaining({ uri: callerUri, name: 'test' }),
        fromRanges: [...caller.matchAll(/->work/g)].slice(0, 2).map(match => {
          const at = match.index + 2;
          return { start: position(caller, at), end: position(caller, at + 4) };
        }),
      }),
    ]);
    const helper = await prepare('helper');
    expect(await connection.sendRequest('callHierarchy/incomingCalls', { item: helper })).toEqual(expect.arrayContaining([
      expect.objectContaining({ from: expect.objectContaining({ name: 'test_alias' }), fromRanges: [expect.anything()] }),
    ]));
    await connection.sendNotification('textDocument/didChange', { textDocument: { uri, version: 2 },
      contentChanges: [{ text: source.replace('helper(); helper();', 'helper();') }] });
    expect(await connection.sendRequest('callHierarchy/outgoingCalls', { item: method })).toEqual([]);
  });
}, 30_000);

it('reports missing project coverage instead of returning an empty caller list when indexing is off', async () => {
  await inProject('off', async (connection, open) => {
    const source = '<?php function example() {}';
    const uri = await open('Example', source);
    const [item] = await connection.sendRequest<any[]>('textDocument/prepareCallHierarchy', {
      textDocument: { uri }, position: position(source, source.indexOf('example')),
    });
    await expect(connection.sendRequest('callHierarchy/incomingCalls', { item }))
      .rejects.toMatchObject({ data: { kind: 'sophp.navigationIncomplete' } });
  });
}, 30_000);

function rangeOf(source: string, needle: string, from = 0): Range {
  const start = source.indexOf(needle, from);
  expect(start).toBeGreaterThanOrEqual(0);
  return { start: position(source, start), end: position(source, start + needle.length) };
}

it('links existing static PHP includes in a mixed template and refreshes links from an unsaved edit', async () => {
  await inProject('onDemand', async (connection, open, store) => {
    const shell = "<p>🌿 require 'Part #1.php'</p>";
    const source = `${shell}
<?php
require_once __DIR__ . '/Part #1.php';
include __DIR__ . '/Nonexistent.php';
include 'Part #1.php';
require $prefix . '/Part #1.php';
// require __DIR__ . '/Spare.php';
?>
<p>Done</p>`;
    const target = await store('Part #1', '<?php return 1;');
    const spare = await store('Spare', '<?php return 2;');
    const uri = await open('Template', source);
    const request = (): Promise<DocumentLink[]> =>
      connection.sendRequest('textDocument/documentLink', { textDocument: { uri } });
    const range = rangeOf(source, '/Part #1.php');
    expect(await request()).toEqual([{ target, range }]);
    expect(await connection.sendRequest('textDocument/definition', { textDocument: { uri }, position: range.start }))
      .toEqual([expect.objectContaining({ uri: target })]);
    const edited = source.replace(" . '/Part #1.php'", " . '/Spare.php'");
    await connection.sendNotification('textDocument/didChange', { textDocument: { uri, version: 2 },
      contentChanges: [{ text: edited }] });
    expect(await request()).toEqual([{ target: spare, range: rangeOf(edited, '/Spare.php') }]);
  });
}, 30_000);

it('finds the return type of a named function or imported alias without treating scalar calls as types', async () => {
  await inProject('onDemand', async (connection, open, store) => {
    const declared = '<?php namespace Demo; class Result {}';
    const target = await store('Result', declared);
    const editedType = '<?php namespace Demo; class Widget {}';
    const newTarget = await store('Widget', editedType);
    await open('Ghost', '<?php class Ghost {}');
    await store('Factories', '<?php namespace Demo\\Factory; use Demo\\Result as Product; function make(): ?Product { return null; }');
    const source = `<?php
namespace Demo;
use function Demo\\Factory\\make as build;
class scalar {}
function scalar(): int { return 1; }
function missingType(): Ghost { throw new \\LogicException(); }
function local(): Result { return new Result(); }
local();
build();
scalar();
missingType();
build(...);
function inspect(Result $value): Result { return $value; }
`;
    const uri = await open('Consumer', source);
    const definition = (name: string, from: number): Promise<Location[]> => connection.sendRequest(
      'textDocument/typeDefinition', { textDocument: { uri }, position: rangeOf(source, name, from).start });
    const expected = [{ uri: target, range: rangeOf(declared, 'Result') }];
    expect(await definition('build', source.indexOf('\nbuild();'))).toEqual(expected);
    expect(await definition('local', source.indexOf('\nlocal();'))).toEqual(expected);
    expect(await definition('scalar', source.indexOf('\nscalar();'))).toEqual([]);
    expect(await definition('missingType', source.indexOf('\nmissingType();'))).toEqual([]);
    expect(await definition('build', source.indexOf('\nbuild(...);'))).toEqual([]);
    expect(await definition('value', source.lastIndexOf('$value'))).toEqual(expected);
    await connection.sendNotification('textDocument/didChange', { textDocument: { uri, version: 2 },
      contentChanges: [{ text: source.replace('function local(): Result { return new Result(); }',
        'function local(): Widget { return new Widget(); }') }] });
    expect(await definition('local', source.indexOf('\nlocal();'))).toEqual([{ uri: newTarget, range: rangeOf(editedType, 'Widget') }]);
  }, { autoloadFiles: ['src/Factories.php'], phpVersion: '8.5' });
}, 30_000);

it('returns strictly nested selection ranges for two PHP cursors and mixed HTML text', async () => {
  await inProject('off', async (connection, open) => {
    const source = "<section>🌿 Header</section>\n<?php $args = run(['color' => 'blue', 'space' => 2], count: 1); ?>\n<footer>Footer</footer>\n";
    const uri = await open('Template', source);
    const blue = rangeOf(source, 'blue');
    const count = rangeOf(source, 'count');
    const footer = rangeOf(source, 'Footer');
    const selections: SelectionRange[] = await connection.sendRequest('textDocument/selectionRange', {
      textDocument: { uri }, positions: [blue.start, count.start, footer.start],
    });
    const chains = selections.map(selection => {
      const result: Range[] = [];
      for (let node: SelectionRange | undefined = selection; node; node = node.parent) result.push(node.range);
      return result;
    });
    const many = await connection.sendRequest<SelectionRange[]>('textDocument/selectionRange', {
      textDocument: { uri }, positions: Array.from({ length: 300 }, () => blue.start),
    });
    expect(many).toHaveLength(300);
    expect(many[299]).toEqual(selections[0]);
    expect(chains).toHaveLength(3);
    expect(chains[0]).toEqual(expect.arrayContaining([rangeOf(source, "'blue'"), rangeOf(source, "'color' => 'blue'"),
      rangeOf(source, "['color' => 'blue', 'space' => 2]")]));
    expect(chains[1]).toEqual(expect.arrayContaining([count, rangeOf(source, 'count: 1')]));
    expect(chains[2]![0]!.start.line).toBeGreaterThanOrEqual(1);
    for (const chain of chains) {
      expect(chain.at(-1)).toEqual({ start: { line: 0, character: 0 }, end: position(source, source.length) });
      expect(new Set(chain.map(range => JSON.stringify(range))).size).toBe(chain.length);
      for (let index = 1; index < chain.length; index++) {
        const key = (point: Range['start']): number => point.line * (source.length + 1) + point.character;
        expect(key(chain[index]!.start)).toBeLessThanOrEqual(key(chain[index - 1]!.start));
        expect(key(chain[index]!.end)).toBeGreaterThanOrEqual(key(chain[index - 1]!.end));
      }
    }
  });
}, 30_000);

it('offers an inherited-method lens only over matching public declarations and hydrates unopened parents', async () => {
  await inProject('onDemand', async (connection, open, store) => {
    const baseSource = '<?php namespace Demo; class ParentType { public function work() {} private function hidden() {} }';
    const base = await store('ParentType', baseSource);
    const source = `<?php namespace Demo;
interface LocalContract { public function work(); }
class Child extends ParentType implements LocalContract {
  public function work() {}
  public function hidden() {}
  private function unique() {}
}`;
    const uri = await open('Child', source);
    const request = (): Promise<CodeLens[]> => connection.sendRequest('textDocument/codeLens', { textDocument: { uri } });
    const work = rangeOf(source, 'work', source.indexOf('class Child'));
    expect(await request()).toEqual([{
      range: work,
      command: { title: 'Go to inherited declaration', command: 'phpCompanion.showInheritedMethod', arguments: [uri, 1, work.start] },
    }]);
    expect(await connection.sendRequest<Location[]>('textDocument/definition', { textDocument: { uri }, position: work.start }))
      .toEqual(expect.arrayContaining([
        { uri: base, range: rangeOf(baseSource, 'work') },
        { uri, range: rangeOf(source, 'work') },
      ]));
    const edited = source.replace('public function work() {}', 'public function another() {}');
    await connection.sendNotification('textDocument/didChange', { textDocument: { uri, version: 2 },
      contentChanges: [{ text: edited }] });
    expect(await request()).toEqual([]);
  });
}, 30_000);

it('keeps excluded generated sources out of a bounded candidate scan and supports opening and closing them', async () => {
  await inProject('onDemand', async (connection, open, store) => {
    const source = '<?php namespace Demo; function trackedMethod() {}';
    const uri = await open('Entry', source);
    const ordinary = await store('Caller', '<?php namespace Demo; function ordinary() { trackedMethod(); }');
    await Promise.all(Array.from({ length: 24 }, (_, index) =>
      store(`generated/Hidden${index}`, `<?php namespace Demo; function hidden${index}() { trackedMethod(); }`)));
    const [item] = await connection.sendRequest('textDocument/prepareCallHierarchy', {
      textDocument: { uri }, position: rangeOf(source, 'trackedMethod').start,
    });
    const callers = async (): Promise<string[]> => {
      const calls = await connection.sendRequest<Array<{ from: { uri: string } }>>('callHierarchy/incomingCalls', { item });
      return calls.map(call => call.from.uri).sort();
    };
    expect(await callers()).toEqual([ordinary]);
    const generatedSource = '<?php namespace Demo; function hidden0() { trackedMethod(); }';
    const excluded = await open('generated/Hidden0', generatedSource);
    expect(await connection.sendRequest('textDocument/definition', {
      textDocument: { uri: excluded }, position: rangeOf(generatedSource, 'trackedMethod').start,
    })).toEqual([{ uri, range: rangeOf(source, 'trackedMethod') }]);
    expect(await callers()).toEqual([ordinary, excluded].sort());
    await connection.sendNotification('textDocument/didClose', { textDocument: { uri: excluded } });
    await connection.sendNotification('workspace/didChangeWatchedFiles', { changes: [{ uri: excluded, type: 2 }] });
    expect(await callers()).toEqual([ordinary]);
  }, { fileExclusions: ['**/generated/**'], maxFiles: 3 });
}, 30_000);

it('uses static metadata for unopened mapped classes and restores disk mappings after unsaved edits', async () => {
  await inProject('onDemand', async (connection, open, store) => {
    await store('Factory', '<?php namespace Demo; class Factory { function find($id) {} static function fetch($id) {} }');
    await store('Other', '<?php namespace Demo; class Other { function find($id) {} }');
    const mapped = await store('Mapped', '<?php namespace Demo; class Mapped { function readMapped() {} }');
    await store('Alternate', '<?php namespace Demo; class Alternate { function readAlternate() {} }');
    const source = [
      '<?php namespace Demo;',
      'function useFactory(Factory $factory, Other $other, $dynamic) {',
      "  $factory->find('item')->readMapped();",
      "  Factory::fetch('item')->readMapped();",
      "  $chosen = Factory::fetch('assigned');",
      '  $chosen->readMapped();',
      "  $factory->find('unknown')->readMapped();",
      "  $factory->find('nested')->readMapped();",
      "  $factory->find('pattern')->readMapped();",
      "  $other->find('item')->readMapped();",
      '  $factory->find($dynamic)->readMapped();',
      '}',
    ].join('\n');
    const uri = await open('UseFactory', source);
    const suggest = async (line: number): Promise<string[]> => {
      const character = source.split('\n')[line]!.lastIndexOf('->') + 2;
      const result = await connection.sendRequest<CompletionList | CompletionList['items']>('textDocument/completion',
        { textDocument: { uri }, position: { line, character } });
      return (Array.isArray(result) ? result : result.items).map(item => item.label);
    };
    const changed = (uri: string, type: number): Promise<void> =>
      connection.sendNotification('workspace/didChangeWatchedFiles', { changes: [{ uri, type }] });
    expect(await suggest(2)).not.toContain('readMapped');
    const metadata = [
      '<?php namespace PHPSTORM_META {',
      '  throw new \\LogicException("Metadata contains declarations.");',
      "  override(\\Demo\\Factory::find(), map(['item' => \\Demo\\Mapped::class, '' => \\Demo\\Mapped::class]));",
      "  override(\\Demo\\Factory::fetch(0), map(['item' => \\Demo\\Mapped::class, 'assigned' => \\Demo\\Mapped::class]));",
      "  if (true) { override(\\Demo\\Factory::find(), map(['nested' => \\Demo\\Mapped::class])); }",
      "  override(\\Demo\\Factory::find(1), map(['unknown' => \\Demo\\Mapped::class]));",
      "  override(\\Demo\\Factory::find(), map(['pattern' => '\\Demo\\Mapped']));",
      '}',
    ].join('\n');
    const metadataUri = await store('../.phpstorm.meta', metadata);
    await changed(metadataUri, 1);
    // The return type should be loaded through Composer on the first query.
    expect(await suggest(3)).toContain('readMapped');
    expect(await suggest(2)).toContain('readMapped');
    expect(await suggest(5)).toContain('readMapped');
    const definition = await connection.sendRequest<Location[]>('textDocument/definition', {
      textDocument: { uri }, position: { line: 3, character: source.split('\n')[3]!.indexOf('readMapped') + 2 },
    });
    expect(definition).toEqual([expect.objectContaining({ uri: mapped })]);
    for (const line of [6, 7, 8, 9, 10]) expect(await suggest(line)).not.toContain('readMapped');

    await connection.sendNotification('textDocument/didOpen', { textDocument: { uri: metadataUri, languageId: 'php', version: 1, text: metadata } });
    await connection.sendNotification('textDocument/didChange', { textDocument: { uri: metadataUri, version: 2 },
      contentChanges: [{ text: metadata.replaceAll('\\Demo\\Mapped::class', '\\Demo\\Alternate::class') }] });
    expect(await suggest(2)).toContain('readAlternate');
    expect(await suggest(2)).not.toContain('readMapped');
    await connection.sendNotification('textDocument/didClose', { textDocument: { uri: metadataUri } });
    expect(await suggest(2)).toContain('readMapped');
    await rm(fileURLToPath(metadataUri));
    await changed(metadataUri, 3);
    expect(await suggest(2)).not.toContain('readMapped');
  });
}, 30_000);

it('combines nested project metadata files and leaves conflicting mappings unresolved', async () => {
  await inProject('onDemand', async (connection, open, store) => {
    await store('Factory', '<?php namespace Demo; class Factory { static function find($id) {} }');
    await store('Mapped', '<?php namespace Demo; class Mapped { function mappedMethod() {} }');
    await store('Alternate', '<?php namespace Demo; class Alternate { function alternateMethod() {} }');
    const first = await store('../.phpstorm.meta.php/one', "<?php namespace PHPSTORM_META; override(\\Demo\\Factory::find(), map(['item' => \\Demo\\Mapped::class]));");
    const nested = "<?php namespace PHPSTORM_META; override(\\Demo\\Factory::find(), map(['item' => \\Demo\\Alternate::class]));";
    const second = await store('../.phpstorm.meta.php/services/nested/two', nested);
    await store('../.phpstorm.meta.php-other/services/two', nested);
    const source = "<?php namespace Demo; Factory::find('item')->mappedMethod();";
    const uri = await open('Entry', source);
    const suggest = async (): Promise<string[]> => {
      const result = await connection.sendRequest<CompletionList | CompletionList['items']>('textDocument/completion',
        { textDocument: { uri }, position: position(source, source.indexOf('mappedMethod')) });
      return (Array.isArray(result) ? result : result.items).map(item => item.label);
    };
    expect(await suggest()).not.toEqual(expect.arrayContaining(['mappedMethod']));
    await rm(fileURLToPath(second));
    await connection.sendNotification('workspace/didChangeWatchedFiles', { changes: [{ uri: second, type: 3 }] });
    expect(await suggest()).toContain('mappedMethod');
    await rm(fileURLToPath(first));
    await connection.sendNotification('workspace/didChangeWatchedFiles', { changes: [{ uri: first, type: 3 }] });
    expect(await suggest()).not.toContain('mappedMethod');
    const edited = nested.replace('\\Demo\\Alternate::class', '\\Demo\\Mapped::class');
    await writeFile(fileURLToPath(second), edited);
    await connection.sendNotification('workspace/didChangeWatchedFiles', { changes: [{ uri: second, type: 1 }] });
    expect(await suggest()).toContain('mappedMethod');
    await connection.sendNotification('textDocument/didOpen', { textDocument: { uri: second, languageId: 'php', version: 1, text: edited } });
    await connection.sendNotification('textDocument/didChange', { textDocument: { uri: second, version: 2 }, contentChanges: [{ text: nested }] });
    expect(await suggest()).not.toContain('mappedMethod');
    await connection.sendNotification('textDocument/didClose', { textDocument: { uri: second } });
    expect(await suggest()).toContain('mappedMethod');
  });
}, 30_000);

it('uses literal function maps for resolved factories and preserves native return types', async () => {
  await inProject('onDemand', async (connection, open, store) => {
    await store('Factories', [
      '<?php namespace Demo {',
      'function service(string $id): object { throw new \\LogicException(); }',
      'function fixed(string $id): Fallback { throw new \\LogicException(); }',
      'function sequence(string $id) { yield 1; }',
      '} namespace Other {',
      'function service(string $id) {}',
      '} namespace {',
      'function global_service(string $id) {}',
      '}',
    ].join('\n'));
    const mapped = await store('Mapped', '<?php namespace Demo; class Mapped { function onlyMapped() {} }');
    await store('Alternate', '<?php namespace Demo; class Alternate { function onlyAlternate() {} }');
    await store('Fallback', '<?php namespace Demo; class Fallback { function onlyNative() {} }');
    const source = [
      '<?php namespace Client;',
      'use function Demo\\service as localService;',
      'function consumer($dynamic) {',
      "  localService('one')->onlyMapped();",
      "  \\Demo\\service('one')->onlyMapped();",
      "  \\global_service('one')->onlyMapped();",
      "  $service = localService('one');",
      '  $service->onlyMapped();',
      "  \\Other\\service('one')->onlyMapped();",
      "  \\Demo\\fixed('one')->onlyNative();",
      "  localService('unknown')->onlyMapped();",
      '  localService($dynamic)->onlyMapped();',
      "  localService(id: 'one')->onlyMapped();",
      "  localService(...['one'])->onlyMapped();",
      '  localService(...)->onlyMapped();',
      "  \\Demo\\sequence('one')->onlyMapped();",
      '}',
    ].join('\n');
    const uri = await open('Consumer', source);
    const suggest = async (line: number): Promise<string[]> => {
      const character = source.split('\n')[line]!.lastIndexOf('->') + 2;
      const result = await connection.sendRequest<CompletionList | CompletionList['items']>('textDocument/completion',
        { textDocument: { uri }, position: { line, character } });
      return (Array.isArray(result) ? result : result.items).map(item => item.label);
    };
    const changed = (uri: string, type: number): Promise<void> =>
      connection.sendNotification('workspace/didChangeWatchedFiles', { changes: [{ uri, type }] });
    expect(await suggest(3)).not.toContain('onlyMapped');
    const metadata = [
      '<?php namespace PHPSTORM_META;',
      "override(\\Demo\\service(), map(['one' => \\Demo\\Mapped::class]));",
      "override(\\global_service(0), map(['one' => \\Demo\\Mapped::class]));",
      "override(\\Demo\\fixed(), map(['one' => \\Demo\\Mapped::class]));",
      "override(\\Demo\\sequence(), map(['one' => \\Demo\\Mapped::class]));",
    ].join('\n');
    const meta = await store('../.phpstorm.meta.php/factories/return', metadata);
    await changed(meta, 1);
    for (const line of [3, 4, 5, 7]) expect(await suggest(line)).toContain('onlyMapped');
    expect(await suggest(9)).toContain('onlyNative');
    for (const line of [8, 9, 10, 11, 12, 13, 14, 15]) expect(await suggest(line)).not.toContain('onlyMapped');
    const definition = await connection.sendRequest<Location[]>('textDocument/definition', {
      textDocument: { uri }, position: { line: 3, character: source.split('\n')[3]!.indexOf('onlyMapped') + 2 },
    });
    expect(definition).toEqual([expect.objectContaining({ uri: mapped })]);

    const alternate = metadata.replaceAll('\\Demo\\Mapped::class', '\\Demo\\Alternate::class');
    const conflicting = await store('../.phpstorm.meta.php/factories/conflict', alternate);
    await changed(conflicting, 1);
    expect(await suggest(3)).not.toContain('onlyMapped');
    expect(await suggest(3)).not.toContain('onlyAlternate');
    await rm(fileURLToPath(conflicting));
    await changed(conflicting, 3);
    expect(await suggest(3)).toContain('onlyMapped');
    await connection.sendNotification('textDocument/didOpen', { textDocument: { uri: meta, languageId: 'php', version: 1, text: metadata } });
    await connection.sendNotification('textDocument/didChange', { textDocument: { uri: meta, version: 2 }, contentChanges: [{ text: alternate }] });
    expect(await suggest(3)).toContain('onlyAlternate');
    await connection.sendNotification('textDocument/didClose', { textDocument: { uri: meta } });
    expect(await suggest(3)).toContain('onlyMapped');
    await rm(fileURLToPath(meta));
    await changed(meta, 3);
    expect(await suggest(3)).not.toContain('onlyMapped');
  }, { autoloadFiles: ['src/Factories.php'], phpVersion: '8.5' });
}, 30_000);

it('maps the declared positional argument of a factory and ignores ambiguous calls', async () => {
  await inProject('onDemand', async (connection, open, store) => {
    await store('Factories', [
      '<?php namespace Demo;',
      'function resolve(int|string $scope, string $key = "one", string $suffix = ""): object { throw new \\LogicException(); }',
      'function fixed(int $scope, string $key): Alternate { throw new \\LogicException(); }',
    ].join('\n'));
    const mapped = await store('Mapped', '<?php namespace Demo; class Mapped { function onlyMapped() {} }');
    await store('Alternate', '<?php namespace Demo; class Alternate { function onlyAlternate() {} }');
    const cases = [
      ["locate(1, 'one')->onlyMapped();", 'onlyMapped', true],
      ["locate(1, 'one', 'same')->onlyMapped();", 'onlyMapped', true],
      ["locate(1, 'other', 'third')->onlyAlternate();", 'onlyAlternate', true],
      ["\\Demo\\fixed(1, 'one')->onlyAlternate();", 'onlyAlternate', true],
      ["locate('one', 'other')->onlyMapped();", 'onlyMapped', false],
      ["locate(1)->onlyMapped();", 'onlyMapped', false],
      ["locate(1, $key)->onlyMapped();", 'onlyMapped', false],
      ["locate([], 'one')->onlyMapped();", 'onlyMapped', false],
      ["locate(key: 'one', scope: 1)->onlyMapped();", 'onlyMapped', false],
      ["locate(...[1, 'one'])->onlyMapped();", 'onlyMapped', false],
      ["locate(1, 'one', 'third')->onlyMapped();", 'onlyMapped', false],
      ["locate(1, 'one', 'third')->onlyAlternate();", 'onlyAlternate', false],
      ["\\Demo\\fixed(1, 'one')->onlyMapped();", 'onlyMapped', false],
    ] as const;
    const source = ['<?php namespace Client;', 'use function Demo\\resolve as locate;', 'function consumer(string $key) {',
      ...cases.map(([call]) => '  ' + call), '}'].join('\n');
    const lines = source.split('\n');
    const uri = await open('Consumer', source);
    const has = async (line: number, label: string): Promise<boolean> => {
      const result = await connection.sendRequest<CompletionList | CompletionList['items']>('textDocument/completion',
        { textDocument: { uri }, position: { line, character: lines[line]!.lastIndexOf('->') + 2 } });
      return (Array.isArray(result) ? result : result.items).some(item => item.label === label);
    };
    expect(await has(3, 'onlyMapped')).toBe(false);
    const meta = await store('../.phpstorm.meta', [
      '<?php namespace PHPSTORM_META;',
      "override(\\Demo\\resolve(1), map(['one' => \\Demo\\Mapped::class]));",
      "override(\\Demo\\resolve(2), map(['third' => \\Demo\\Alternate::class, 'same' => \\Demo\\Mapped::class]));",
      "override(\\Demo\\fixed(1), map(['one' => \\Demo\\Mapped::class]));",
      "override(\\Demo\\resolve(-1), map(['one' => \\Demo\\Alternate::class]));",
    ].join('\n'));
    await connection.sendNotification('workspace/didChangeWatchedFiles', { changes: [{ uri: meta, type: 1 }] });
    for (const [index, [call, label, expected]] of cases.entries()) {
      expect(await has(index + 3, label), call).toBe(expected);
    }
    const definition = await connection.sendRequest<Location[]>('textDocument/definition', {
      textDocument: { uri }, position: { line: 3, character: lines[3]!.indexOf('onlyMapped') + 3 },
    });
    expect(definition).toEqual([expect.objectContaining({ uri: mapped })]);
  }, { phpVersion: '8.5', autoloadFiles: ['src/Factories.php'] });
}, 30_000);
