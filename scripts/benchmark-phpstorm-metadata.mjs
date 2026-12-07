import { execFile } from 'node:child_process';
import console from 'node:console';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';
import { promisify } from 'node:util';

const script = fileURLToPath(new URL('./benchmark-project-completion.mjs', import.meta.url));
const asset = (name) => fileURLToPath(new URL('../dist/' + name, import.meta.url));
const [rounds = '240', mode = 'method'] = process.argv.slice(2);
if (!['method', 'function', 'position'].includes(mode)) throw new Error('Choose method, function, or position.');
const root = await mkdtemp(join(tmpdir(), 'sophp-metadata-ranking-'));
const path = join(root, 'Example.php');
const noise = 2000;
const mappings = [
  ...Array.from({ length: noise }, (_, index) => `'unused${index}' => \\Bench\\Other::class`),
  "'again' => \\Bench\\Factory::class",
  "'alpha' => \\Bench\\Alpha::class",
  "'beta' => \\Bench\\Beta::class",
];
try {
  await writeFile(join(root, 'composer.json'), '{"name":"sophp/metadata-benchmark"}');
  const subject = mode === 'method' ? '\\Bench\\Factory::get()' : '\\Bench\\factory(' + (mode === 'position' ? '1' : '0') + ')';
  await writeFile(join(root, '.phpstorm.meta.php'), `<?php namespace PHPSTORM_META;
override(${subject}, map([\n${mappings.join(',\n')}\n]));
`);
  const parameters = mode === 'position' ? 'int $scope, string $id' : 'string $id';
  await writeFile(path, `<?php namespace Bench;
function factory(${parameters}): object { throw new \\LogicException(); }
class Factory { function get(string $id) {} }
class Other {}
class Alpha { function alphaOnly() {} }
class Beta { function betaOnly() {} }
$factory = new Factory();
`);
  const chain = '$factory' + "->get('again')".repeat(6);
  const call = mode === 'method' ? chain + '->get(' : mode === 'position' ? 'factory(1, ' : 'factory(';
  const { stdout } = await promisify(execFile)(process.execPath, [script, root, path,
    call + "'alpha')->alphaOnly", 'alphaOnly', call + "'beta')->betaOnly", 'betaOnly', rounds], {
    env: {
      ...process.env,
      SOPHP_BENCHMARK_SERVER_ENTRY: process.env.SOPHP_BENCHMARK_SERVER_ENTRY ?? asset('language-server.js'),
      SOPHP_BENCHMARK_PARSER_CORE_WASM: process.env.SOPHP_BENCHMARK_PARSER_CORE_WASM ?? asset('web-tree-sitter.wasm'),
      SOPHP_BENCHMARK_PHP_WASM: process.env.SOPHP_BENCHMARK_PHP_WASM ?? asset('tree-sitter-php.wasm'),
      SOPHP_BENCHMARK_EXPECT_FIRST: '1',
    },
    timeout: 120_000,
    maxBuffer: 1024 * 1024,
  });
  console.log(JSON.stringify({ mode, metadataEntries: mappings.length, ...JSON.parse(stdout) }, null, 2));
} finally { await rm(root, { recursive: true, force: true }); }
