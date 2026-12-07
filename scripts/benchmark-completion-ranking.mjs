import { execFile } from 'node:child_process';
import console from 'node:console';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';
import { promisify } from 'node:util';

const script = fileURLToPath(new URL('./benchmark-project-completion.mjs', import.meta.url));
const root = fileURLToPath(new URL('./fixtures/completion-ranking', import.meta.url));
const defaultAsset = (name) => fileURLToPath(new URL('../dist/' + name, import.meta.url));
const server = process.env.SOPHP_BENCHMARK_SERVER_ENTRY ?? defaultAsset('language-server.js');
const [rounds = '100'] = process.argv.slice(2);
const run = promisify(execFile);

const cases = [
  { group: 'camelCase', queries: [['$request->gci', 'getClientIp'], ['$request->getCon', 'getContent']] },
  { group: 'snake_case', queries: [['get_post_m', 'get_post_meta'], ['wp_get_attachment_i', 'wp_get_attachment_image']] },
  { group: 'short-prefix', queries: [['$parameters->a', 'all'], ['$headers->h', 'has']] },
  { group: 'same-member-name', queries: [
    ['$parameters->get', 'get', 'RankingSamples\\ParameterBag::get('],
    ['$headers->get', 'get', 'RankingSamples\\HeaderBag::get('],
  ] },
];

const results = [];
for (const { group, queries } of cases) {
  const [a, b] = queries;
  const { stdout } = await run(process.execPath, [script, root, join(root, 'RankSamples.php'), a[0], a[1], b[0], b[1], rounds], {
    env: { ...process.env,
      SOPHP_BENCHMARK_SERVER_ENTRY: server,
      SOPHP_BENCHMARK_PARSER_CORE_WASM: process.env.SOPHP_BENCHMARK_PARSER_CORE_WASM ?? defaultAsset('web-tree-sitter.wasm'),
      SOPHP_BENCHMARK_PHP_WASM: process.env.SOPHP_BENCHMARK_PHP_WASM ?? defaultAsset('tree-sitter-php.wasm'),
      SOPHP_BENCHMARK_REPORT_RANKING: '1', SOPHP_BENCHMARK_RANKING_DETAIL_A: a[2] ?? '', SOPHP_BENCHMARK_RANKING_DETAIL_B: b[2] ?? '',
    },
    timeout: 120_000, maxBuffer: 1024 * 1024,
  });
  const { ranking } = JSON.parse(stdout);
  results.push({ group, queries: [
    { prefix: a[0], expected: a[1], ...ranking.a },
    { prefix: b[0], expected: b[1], ...ranking.b },
  ] });
}
console.log(JSON.stringify({ server, roundsPerPair: Number(rounds), warmupPerQuery: 5, results }, null, 2));
