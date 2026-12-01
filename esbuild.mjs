import { build, context } from 'esbuild';
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, URL } from 'node:url';
import process from 'node:process';
import { ENGINE_BUILD_PLACEHOLDER, finalizeReferenceEngineBuild } from './scripts/reference-engine-build.mjs';

const watch = process.argv.includes('--watch');
const production = process.argv.includes('--production');
const options = {
  entryPoints: {
    extension: 'src/extension/extension.ts',
    sophp: 'src/cli/main.ts',
    'sophp-launcher': 'src/cli/launcher.ts',
    phpFixerCli: 'src/formatting/fixerCli.ts',
    phpFormatWorker: 'src/formatting/phpFormatWorker.ts',
    'language-server': 'packages/language-server/src/server.ts',
    candidateWorker: 'packages/language-server/src/candidateWorker.ts',
    portableCandidateSearchWorker: 'packages/language-server/src/portableCandidateSearchWorker.ts',
    sourceStatWorker: 'packages/language-server/src/sourceStatWorker.ts',
    builtinSnapshotWorker: 'packages/language-server/src/builtinSnapshotWorker.ts',
  },
  bundle: true,
  outdir: 'dist',
  write: false,
  external: ['vscode'],
  alias: { 'jsonc-parser': fileURLToPath(new URL('node_modules/jsonc-parser/lib/esm/main.js', import.meta.url)) },
  format: 'cjs',
  platform: 'node',
  target: 'node20',
  sourcemap: !production,
  minify: production,
  define: { 'import.meta.url': '__filename', __PHP_COMPANION_ENGINE_BUILD__: JSON.stringify(ENGINE_BUILD_PLACEHOLDER) },
  plugins: [{ name: 'reference-engine-identity', setup(builder) {
    builder.onEnd(async (result) => {
      if (result.errors.length) return;
      const assets = new Map(await Promise.all(['web-tree-sitter.wasm', 'tree-sitter-php.wasm']
        .map(async (name) => [name, await readFile(`dist/${name}`)])));
      const finalized = finalizeReferenceEngineBuild(result.outputFiles, assets);
      await Promise.all(finalized.files.map(async (file) => {
        await mkdir(dirname(file.path), { recursive: true });
        await writeFile(file.path, file.contents, { mode: file.contents[0] === 35 && file.contents[1] === 33 ? 0o755 : 0o644 });
      }));
    });
  } }],
  logLevel: 'info',
};

async function copyRuntimeAssets() {
  await mkdir('dist', { recursive: true });
  await rm('dist/winstar-route-provider.js', { force: true });
  const phpPluginRequire = createRequire(import.meta.resolve('@prettier/plugin-php'));
  const linguistDirectory = dirname(phpPluginRequire.resolve('linguist-languages'));
  const editorConfigRequire = createRequire(import.meta.resolve('editorconfig'));
  const iniDirectory = dirname(editorConfigRequire.resolve('@one-ini/wasm'));
  await copyFile(join(iniDirectory, 'one_ini_bg.wasm'), 'dist/one_ini_bg.wasm');
  const notices = [
    'node_modules/prettier/LICENSE', 'node_modules/prettier/THIRD-PARTY-NOTICES.md',
    'node_modules/@prettier/plugin-php/LICENSE', 'node_modules/php-parser/LICENSE', 'node_modules/diff/LICENSE',
    'node_modules/editorconfig/LICENSE', 'node_modules/fast-xml-parser/LICENSE',
    'node_modules/js-beautify/LICENSE',
    join(iniDirectory, 'LICENSE'),
    join(linguistDirectory, 'LICENSE'), join(linguistDirectory, 'ThirdPartyNoticeText.txt'),
  ];
  const texts = await Promise.all(notices.map(path => readFile(path, 'utf8')));
  await writeFile('dist/LICENSE-php-formatter.txt', texts.join('\n\n'));
  await Promise.all([
    copyFile('node_modules/web-tree-sitter/web-tree-sitter.wasm', 'dist/web-tree-sitter.wasm'),
    copyFile('packages/parser/vendor/tree-sitter-php.wasm', 'dist/tree-sitter-php.wasm'),
    copyFile('packages/parser/vendor/LICENSE-tree-sitter-php', 'dist/LICENSE-tree-sitter-php'),
  ]);
}

await copyRuntimeAssets();

if (watch) {
  const ctx = await context(options);
  await ctx.watch();
} else {
  await build(options);
}
