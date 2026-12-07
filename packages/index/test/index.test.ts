import { mkdtemp, mkdir, readdir, readFile, rm, writeFile, stat, utimes, cp } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DocumentKeyIndex, createSourceCandidateSummary, indexComposerSources, sourceCandidateSummaryDecision } from '../src/index.js';
import { loadComposerProject } from '@php-companion/project';

describe('incremental document-key inverted index', () => {
  it('replaces and removes document postings without disturbing shared keys', () => {
    const index = new DocumentKeyIndex();
    expect(index.replace('file:///A.php', ['type:user', 'member:method:save', 'type:user'])).toBe(true);
    expect(index.replace('file:///B.php', ['type:user', 'member:method:load'])).toBe(true);
    expect(index.documents('type:user')).toEqual(['file:///A.php', 'file:///B.php']);
    expect(index.stats()).toEqual({ documents: 2, keys: 3, postings: 4 });
    expect(index.replace('file:///A.php', ['member:method:flush'])).toBe(true);
    expect(index.documents('type:user')).toEqual(['file:///B.php']);
    expect(index.documents('member:method:save')).toEqual([]);
    expect(index.documentKeys('file:///A.php')).toEqual(['member:method:flush']);
    expect(index.remove('file:///B.php')).toBe(true);
    expect(index.stats()).toEqual({ documents: 1, keys: 1, postings: 1 });
  });

  it('rejects oversized replacement atomically and validates limits', () => {
    const index = new DocumentKeyIndex({ maxKeysPerDocument: 2, maxKeyLength: 8 });
    expect(index.replace('file:///A.php', ['one', 'two', 'two'])).toBe(true);
    expect(index.replace('file:///A.php', ['one', 'two', 'three'])).toBe(false);
    expect(index.documentKeys('file:///A.php')).toEqual(['one', 'two']);
    expect(index.replace('file:///A.php', ['too-long-key'])).toBe(false);
    expect(index.documentKeys('file:///A.php')).toEqual(['one', 'two']);
    expect(() => new DocumentKeyIndex({ maxKeysPerDocument: 0, maxKeyLength: 1 })).toThrow(RangeError);
  });
});

describe('bounded source candidate summaries', () => {
  it('keeps Unicode case mappings and repeated mixed-case lookups consistent', () => {
    const summary = createSourceCandidateSummary('<?php class ΟΣ { function İTEM($ÄRG) {} } new ΟΣ(ÄRG: 1);');
    expect(summary.symbols).toEqual(expect.arrayContaining(['ος', 'i̇tem', 'ärg']));
    for (let repeat = 0; repeat < 2; repeat += 1) {
      expect(sourceCandidateSummaryDecision(summary, new Set(['ΟΣ']), 'symbol')).toBe('source');
      expect(sourceCandidateSummaryDecision(summary, new Set(['İT']), 'substring-symbol')).toBe('source');
      expect(sourceCandidateSummaryDecision(summary, new Set(['ÄRG']), 'named-argument')).toBe('source');
      expect(sourceCandidateSummaryDecision(summary, new Set(['ARG']), 'named-argument')).toBe('skip');
    }
  });
  it('separates symbol and named-argument candidates including comments', () => {
    const summary = createSourceCandidateSummary('<?php new Service(dependency /* named */ : $dependency); $other = dependency;');
    expect(sourceCandidateSummaryDecision(summary, new Set(['dependency']), 'symbol')).toBe('source');
    expect(sourceCandidateSummaryDecision(summary, new Set(['dependency']), 'named-argument')).toBe('source');
    expect(sourceCandidateSummaryDecision(summary, new Set(['other']), 'named-argument')).toBe('skip');
  });
  it('never treats a symbol-only summary as proof that a named argument is absent', () => {
    const summary = createSourceCandidateSummary('<?php new Service(dependency: 1);', false);
    expect(sourceCandidateSummaryDecision(summary, new Set(['dependency']), 'symbol')).toBe('source');
    expect(sourceCandidateSummaryDecision(summary, new Set(['missing']), 'symbol')).toBe('skip');
    expect(sourceCandidateSummaryDecision(summary, new Set(['dependency']), 'named-argument')).toBe('rebuild');
    expect(sourceCandidateSummaryDecision(summary, new Set(['missing']), 'named-argument')).toBe('rebuild');
  });
  it('rebuilds invalid payloads and reads incomplete summaries conservatively', () => {
    expect(sourceCandidateSummaryDecision({}, new Set(['dependency']), 'symbol')).toBe('rebuild');
    expect(sourceCandidateSummaryDecision({ schema: 1, complete: true, symbols: [], namedArguments: [], namedArgumentsComplete: 'false' },
      new Set(['dependency']), 'named-argument')).toBe('rebuild');
    expect(sourceCandidateSummaryDecision({ schema: 1, complete: false, symbols: [], namedArguments: [] }, new Set(['missing']), 'symbol')).toBe('source');
  });
  it('preserves cold substring candidates after reload and treats oversized tokens as incomplete', () => {
    const summary = createSourceCandidateSummary('<?php final class Getter { public function helper(): void {} }');
    expect(sourceCandidateSummaryDecision(summary, new Set(['get']), 'symbol')).toBe('skip');
    expect(sourceCandidateSummaryDecision(summary, new Set(['get']), 'substring-symbol')).toBe('source');
    const oversized = createSourceCandidateSummary(`<?php $${'x'.repeat(129)} = 1;`);
    expect(oversized.complete).toBe(false);
    expect(sourceCandidateSummaryDecision(oversized, new Set(['get']), 'substring-symbol')).toBe('source');
  });
});

describe('bounded project source index', () => {
  let root: string | undefined;
  afterEach(async () => { if (root) await rm(root, { recursive: true, force: true }); });
  it('emits source snapshots without depending on a semantic consumer', async () => {
    root = await mkdtemp(join(tmpdir(), 'php-companion-index-')); await mkdir(join(root, 'src'));
    await writeFile(join(root, 'composer.json'), JSON.stringify({ autoload: { 'psr-4': { 'App\\': 'src/' } } }));
    await writeFile(join(root, 'src', 'User.php'), '<?php class User {}'); const sources: string[] = [];
    const result = await indexComposerSources(root, { onSource: ({ source }) => { sources.push(source); } });
    expect(result).toMatchObject({ files: 1, complete: true }); expect(sources).toEqual(['<?php class User {}']);
  });
  it('prunes excluded project trees before the file budget and retains installed dependency sources', async () => {
    root = await mkdtemp(join(tmpdir(), 'php-companion-index-exclusions-'));
    const current = root;
    const dependency = join(root, 'vendor', 'demo', 'library', 'src');
    await mkdir(join(root, 'src', 'generated', 'nested'), { recursive: true });
    await mkdir(dependency, { recursive: true });
    await writeFile(join(root, 'composer.json'), JSON.stringify({ autoload: { 'psr-4': { 'App\\': 'src/' } } }));
    await writeFile(join(root, 'src', 'Target.php'), '<?php class Target {}');
    await writeFile(join(root, 'src', 'Discard.tmp.php'), '<?php');
    await writeFile(join(dependency, 'Dependency.php'), '<?php class Dependency {}');
    await Promise.all(Array.from({ length: 128 }, (_, index) =>
      writeFile(join(current, 'src', 'generated', 'nested', `Generated${index}.php`), '<?php')));
    const project = (await loadComposerProject(root))!;
    project.dependencies.push({ name: 'demo/library', root: join(root, 'vendor', 'demo', 'library'), development: false,
      psr4: [{ prefix: 'Demo\\', directories: [dependency], development: false }], psr0: [], classmap: [], files: [], excludeFromClassmap: [] });
    project.workspaceIndexExclusions = { root, patterns: ['**/generated/**', '**/vendor/**', '**/*.tmp.php'] };
    const emitted: string[] = [];
    expect(await indexComposerSources(root, {
      project, limits: { maxFiles: 3, maxFileSizeBytes: 1_024, maxTotalBytes: 4_096 },
      onSource: file => { emitted.push(file.path); },
    })).toMatchObject({ files: 2, complete: true, projectComplete: true });
    expect(emitted).toEqual([join(root, 'src', 'Target.php'), join(dependency, 'Dependency.php')]);
  });
  it.each([false, true].flatMap(verifyCachedSourceHash => [1, 128].map(readConcurrency => ({ verifyCachedSourceHash, readConcurrency }))))(
    'prepares inspected small-project snapshots with colliding metadata (verify=$verifyCachedSourceHash, concurrency=$readConcurrency)', async ({ verifyCachedSourceHash, readConcurrency }) => {
    root = await mkdtemp(join(tmpdir(), 'php-companion-inspected-source-')); await mkdir(join(root, 'src'));
    await writeFile(join(root, 'composer.json'), JSON.stringify({ autoload: { 'psr-4': { 'App\\': 'src/' } } }));
    const path = join(root, 'src', 'A.php'); const original = '<?php class Receipt {}';
    const changed = original.replace('Receipt', 'Removed'); await writeFile(path, original);
    await writeFile(join(root, 'src', 'Noise.php'), '<?php');
    const cache = join(root, 'cache'); const seen: string[] = []; let readOnce = false;
    const originalStamp = await stat(path);
    const inspectSource = async (candidate: string): Promise<{ size: number; mtimeMs: number; ctimeMs: number; source: string }> => {
      const info = await stat(candidate); const source = await readFile(candidate, 'utf8');
      if (candidate === path && !readOnce) { readOnce = true; await writeFile(path, changed); }
      const stamp = candidate === path ? originalStamp : info; // Metadata may collide across equal-size writes.
      return { size: stamp.size, mtimeMs: stamp.mtimeMs, ctimeMs: stamp.ctimeMs, source };
    };
    const options = { readConcurrency, inspectSource, verifyCachedSourceHash,
      cache: { directory: cache, version: 'inspected-v1', restore: (): boolean => true },
      onSource: (file: { path: string; source: string; hash: string }): unknown => {
        expect(file.hash).toBe(createHash('sha256').update(file.source).digest('hex'));
        if (file.path === path) seen.push(file.source); return { source: file.source };
      } };
    expect(await indexComposerSources(root, options)).toMatchObject({ files: 2, complete: true, cached: 0 });
    expect(seen).toEqual([original]);
    expect(await indexComposerSources(root, options)).toMatchObject({ files: 2, complete: true, cached: 1 });
    expect(seen).toEqual([original, changed]);
  });

  it('accounts for filtered files without preparing or emitting their source', async () => {
    root = await mkdtemp(join(tmpdir(), 'php-companion-index-filtered-')); await mkdir(join(root, 'src'));
    await writeFile(join(root, 'composer.json'), JSON.stringify({ autoload: { 'psr-4': { 'App\\': 'src/' } } }));
    await writeFile(join(root, 'src', 'Target.php'), '<?php class Target {}');
    await writeFile(join(root, 'src', 'Noise.php'), '<?php class Noise {}');
    const prepared: string[] = []; const emitted: string[] = [];
    const result = await indexComposerSources(root, { readConcurrency: 2,
      skipSource: (path) => path.endsWith('Noise.php'),
      prepareSource: async ({ path }) => { prepared.push(path); },
      onSource: ({ path }) => { emitted.push(path); },
    });
    expect(result).toMatchObject({ files: 2, projectComplete: true });
    expect(prepared).toEqual([join(root, 'src', 'Target.php')]);
    expect(emitted).toEqual(prepared);
  });
  it('keeps verified nonmatches outside candidate budgets while preserving inspected file counts', async () => {
    root = await mkdtemp(join(tmpdir(), 'php-companion-candidate-budget-')); await mkdir(join(root, 'src'));
    await writeFile(join(root, 'composer.json'), JSON.stringify({ autoload: { 'psr-4': { 'App\\': 'src/' } } }));
    await writeFile(join(root, 'src', 'Target.php'), '<?php class Target { function answerStatus() {} }');
    await Promise.all(Array.from({ length: 5 }, (_, index) => writeFile(join(root!, 'src', `Noise${index}.php`), '<?php class Noise {}')));
    const selected: string[] = [];
    const result = await indexComposerSources(root, {
      limits: { maxFiles: 1, maxFileSizeBytes: 100, maxTotalBytes: 100 },
      skipSource: (path) => !path.endsWith('Target.php'), skipSourceOutsideBudget: true,
      onSource: ({ path }) => { selected.push(path); },
    });
    expect(result).toMatchObject({ files: 6, bytes: Buffer.byteLength('<?php class Target { function answerStatus() {} }'),
      complete: true, projectComplete: true });
    expect(selected).toEqual([join(root, 'src', 'Target.php')]);
  });
  it('uses a batch inspector for large inventories and rejects missing metadata', async () => {
    root = await mkdtemp(join(tmpdir(), 'php-companion-candidate-inspector-')); await mkdir(join(root, 'src'));
    await writeFile(join(root, 'composer.json'), JSON.stringify({ autoload: { 'psr-4': { 'App\\': 'src/' } } }));
    // Keep the full inventory without opening a thousand writable handles at once.
    for (let start = 0; start < 1_000; start += 32) {
      await Promise.all(Array.from({ length: Math.min(32, 1_000 - start) }, (_, offset) =>
        writeFile(join(root!, 'src', `Noise${start + offset}.php`), '<?php class Noise {}')));
    }
    const inspected: string[] = [];
    const result = await indexComposerSources(root, { readConcurrency: 128, skipSourceOutsideBudget: true,
      skipSource: () => true,
      inspectSource: async (path) => {
        inspected.push(path);
        if (path.endsWith('Noise999.php')) throw new Error('metadata unavailable');
        const info = await stat(path);
        return { size: info.size, mtimeMs: info.mtimeMs, ctimeMs: info.ctimeMs };
      },
      onSource: () => undefined,
    });
    expect(inspected).toHaveLength(1_000);
    expect(result).toMatchObject({ files: 999, complete: false, projectComplete: false });
  });
  it('reports an incomplete candidate scan when matching sources exceed the read budget', async () => {
    root = await mkdtemp(join(tmpdir(), 'php-companion-candidate-overflow-')); await mkdir(join(root, 'src'));
    await writeFile(join(root, 'composer.json'), JSON.stringify({ autoload: { 'psr-4': { 'App\\': 'src/' } } }));
    for (const name of ['A', 'B']) await writeFile(join(root, 'src', `${name}.php`), `<?php class ${name} { function answerStatus() {} }`);
    const result = await indexComposerSources(root, {
      limits: { maxFiles: 1, maxFileSizeBytes: 100, maxTotalBytes: 100 },
      skipSource: () => false, skipSourceOutsideBudget: true, onSource: () => undefined,
    });
    expect(result).toMatchObject({ complete: false, projectComplete: false });
    expect(result.warnings).toContain('Project source index exceeded 1 candidate files.');
    await expect(indexComposerSources(root, { skipSourceOutsideBudget: true, onSource: () => undefined })).rejects.toThrow(RangeError);
  });
  it('retains unchanged cache entries for files omitted by a source prefilter', async () => {
    root = await mkdtemp(join(tmpdir(), 'php-companion-index-filter-cache-')); await mkdir(join(root, 'src'));
    await writeFile(join(root, 'composer.json'), JSON.stringify({ autoload: { 'psr-4': { 'App\\': 'src/' } } }));
    await writeFile(join(root, 'src', 'Target.php'), '<?php class Target {}');
    await writeFile(join(root, 'src', 'Noise.php'), '<?php class Noise {}');
    const cache = { directory: join(root, '.cache'), version: 'prefilter-v1', restore: (): boolean => true };
    await indexComposerSources(root, { cache, onSource: ({ path }) => ({ path }) });
    const filtered = await indexComposerSources(root, { cache, skipSource: (path) => path.endsWith('Noise.php'), onSource: () => undefined });
    expect(filtered).toMatchObject({ files: 2, cached: 1, projectComplete: true });
    const reused = await indexComposerSources(root, { cache, onSource: () => undefined });
    expect(reused).toMatchObject({ files: 2, cached: 2, projectComplete: true });
  });
  it('reuses a caller-owned immutable Composer project snapshot', async () => {
    root = await mkdtemp(join(tmpdir(), 'php-companion-index-project-snapshot-')); await mkdir(join(root, 'src'));
    const composerPath = join(root, 'composer.json');
    await writeFile(composerPath, JSON.stringify({ autoload: { 'psr-4': { 'App\\': 'src/' } } }));
    await writeFile(join(root, 'src', 'User.php'), '<?php class User {}');
    const project = await loadComposerProject(root); expect(project).toBeTruthy(); await rm(composerPath);
    const sources: string[] = [];
    const result = await indexComposerSources(root, { project, onSource: ({ source }) => { sources.push(source); } });
    expect(result).toMatchObject({ files: 1, projectComplete: true }); expect(sources).toEqual(['<?php class User {}']);
  });
  it('lets an adapter preserve its remote document URI scheme', async () => {
    root = await mkdtemp(join(tmpdir(), 'php-companion-index-uri-')); await mkdir(join(root, 'src'));
    await writeFile(join(root, 'composer.json'), JSON.stringify({ autoload: { 'psr-4': { 'App\\': 'src/' } } }));
    await writeFile(join(root, 'src', 'Remote.php'), '<?php class Remote {}'); const uris: string[] = [];
    await indexComposerSources(root, { uriForPath: (path) => `remote:${path}`, onSource: ({ uri }) => { uris.push(uri); } });
    expect(uris).toEqual([`remote:${join(root, 'src', 'Remote.php')}`]);
  });
  it('does not emit a partial set when the file-count budget is exceeded', async () => {
    root = await mkdtemp(join(tmpdir(), 'php-companion-index-budget-')); await mkdir(join(root, 'src'));
    await writeFile(join(root, 'composer.json'), JSON.stringify({ autoload: { 'psr-4': { 'App\\': 'src/' } } }));
    await Promise.all(['A', 'B'].map((name) => writeFile(join(root!, 'src', `${name}.php`), '<?php')));
    let emitted = 0; const result = await indexComposerSources(root, { limits: { maxFiles: 1, maxFileSizeBytes: 100, maxTotalBytes: 100 }, onSource: () => { emitted += 1; } });
    expect(result).toMatchObject({ complete: false, projectComplete: false }); expect(emitted).toBe(0);
  });
  it('rejects invalid resource limits', async () => {
    root = await mkdtemp(join(tmpdir(), 'php-companion-index-invalid-limit-'));
    await writeFile(join(root, 'composer.json'), JSON.stringify({}));
    await expect(indexComposerSources(root, { limits: { maxFiles: 0, maxFileSizeBytes: 100, maxTotalBytes: 100 }, onSource: () => undefined })).rejects.toThrow(RangeError);
  });
  it('marks a skipped oversized project source as project-incomplete', async () => {
    root = await mkdtemp(join(tmpdir(), 'php-companion-index-project-size-')); await mkdir(join(root, 'src'));
    await writeFile(join(root, 'composer.json'), JSON.stringify({ autoload: { 'psr-4': { 'App\\': 'src/' } } }));
    const path = join(root, 'src', 'Large.php'); await writeFile(path, '<?php class Large {}');
    const result = await indexComposerSources(root, { limits: { maxFiles: 10, maxFileSizeBytes: 10, maxTotalBytes: 1_000 }, onSource: () => undefined });
    expect(result).toMatchObject({ files: 0, complete: false, projectComplete: false });
    expect(result.warnings).toContain(`Project source ${path} exceeded the 10-byte per-file budget and was skipped.`);
  });
  it('keeps project completeness while marking an oversized dependency as incomplete', async () => {
    root = await mkdtemp(join(tmpdir(), 'php-companion-index-dependency-size-'));
    await mkdir(join(root, 'src')); await mkdir(join(root, 'vendor', 'composer'), { recursive: true }); await mkdir(join(root, 'vendor', 'acme', 'lib', 'src'), { recursive: true });
    await writeFile(join(root, 'composer.json'), JSON.stringify({ autoload: { 'psr-4': { 'App\\': 'src/' } } }));
    await writeFile(join(root, 'composer.lock'), JSON.stringify({ packages: [{ name: 'acme/lib', autoload: { 'psr-4': { 'Acme\\': 'src/' } } }] }));
    await writeFile(join(root, 'vendor', 'composer', 'installed.json'), JSON.stringify({ packages: [{ name: 'acme/lib', install_path: '../acme/lib' }] }));
    await writeFile(join(root, 'src', 'Project.php'), '<?php');
    const dependency = join(root, 'vendor', 'acme', 'lib', 'src', 'Large.php'); await writeFile(dependency, '<?php class LargeDependency {}');
    const result = await indexComposerSources(root, { limits: { maxFiles: 10, maxFileSizeBytes: 10, maxTotalBytes: 1_000 }, onSource: () => undefined });
    expect(result).toMatchObject({ files: 1, complete: false, projectComplete: true });
    expect(result.warnings).toContain(`Dependency source ${dependency} exceeded the 10-byte per-file budget and was skipped.`);
  });
  it('indexes project sources first and deterministically truncates dependencies', async () => {
    root = await mkdtemp(join(tmpdir(), 'php-companion-index-dependency-budget-'));
    await mkdir(join(root, 'src')); await mkdir(join(root, 'vendor', 'composer'), { recursive: true }); await mkdir(join(root, 'vendor', 'acme', 'lib', 'src'), { recursive: true });
    await writeFile(join(root, 'composer.json'), JSON.stringify({ autoload: { 'psr-4': { 'App\\': 'src/' } } }));
    await writeFile(join(root, 'composer.lock'), JSON.stringify({ packages: [{ name: 'acme/lib', autoload: { 'psr-4': { 'Acme\\': 'src/' } } }] }));
    await writeFile(join(root, 'vendor', 'composer', 'installed.json'), JSON.stringify({ packages: [{ name: 'acme/lib', install_path: '../acme/lib' }] }));
    await writeFile(join(root, 'src', 'Project.php'), '<?php class Project {}');
    await writeFile(join(root, 'vendor', 'acme', 'lib', 'src', 'A.php'), '<?php class A {}');
    await writeFile(join(root, 'vendor', 'acme', 'lib', 'src', 'B.php'), '<?php class B {}');
    const indexed: string[] = [];
    const result = await indexComposerSources(root, { limits: { maxFiles: 2, maxFileSizeBytes: 100, maxTotalBytes: 1_000 }, onSource: ({ path }) => { indexed.push(path); } });
    expect(result).toMatchObject({ files: 2, complete: false, projectComplete: true, warnings: [expect.stringContaining('Dependency index was truncated')] });
    expect(indexed).toEqual([join(root, 'src', 'Project.php'), join(root, 'vendor', 'acme', 'lib', 'src', 'A.php')]);
  });
  it('reports cumulative dependency progress against the full planned file count', async () => {
    root = await mkdtemp(join(tmpdir(), 'php-companion-index-progress-total-'));
    await mkdir(join(root, 'src')); await mkdir(join(root, 'vendor', 'composer'), { recursive: true }); await mkdir(join(root, 'vendor', 'acme', 'lib', 'src'), { recursive: true });
    await writeFile(join(root, 'composer.json'), JSON.stringify({ autoload: { 'psr-4': { 'App\\': 'src/' } } }));
    await writeFile(join(root, 'composer.lock'), JSON.stringify({ packages: [{ name: 'acme/lib', autoload: { 'psr-4': { 'Acme\\': 'src/' } } }] }));
    await writeFile(join(root, 'vendor', 'composer', 'installed.json'), JSON.stringify({ packages: [{ name: 'acme/lib', install_path: '../acme/lib' }] }));
    await writeFile(join(root, 'src', 'Project.php'), '<?php class Project {}');
    await writeFile(join(root, 'vendor', 'acme', 'lib', 'src', 'A.php'), '<?php class A {}');
    await writeFile(join(root, 'vendor', 'acme', 'lib', 'src', 'B.php'), '<?php class B {}');
    const progress: Array<{ files: number; total: number; phase: string }> = [];
    await indexComposerSources(root, { onSource: () => undefined, onProgress: (state) => { progress.push(state); } });
    expect(progress).toEqual([
      expect.objectContaining({ files: 1, total: 1, phase: 'project' }),
      expect.objectContaining({ files: 2, total: 3, phase: 'dependencies' }),
      expect.objectContaining({ files: 3, total: 3, phase: 'dependencies' }),
    ]);
    expect(progress.every((state) => state.files <= state.total)).toBe(true);
  });
  it('signals project completeness before dependency sources are discovered and indexed', async () => {
    root = await mkdtemp(join(tmpdir(), 'php-companion-index-project-ready-'));
    await mkdir(join(root, 'src')); await mkdir(join(root, 'vendor', 'composer'), { recursive: true }); await mkdir(join(root, 'vendor', 'acme', 'lib', 'src'), { recursive: true });
    await writeFile(join(root, 'composer.json'), JSON.stringify({ autoload: { 'psr-4': { 'App\\': 'src/' } } }));
    await writeFile(join(root, 'composer.lock'), JSON.stringify({ packages: [{ name: 'acme/lib', autoload: { 'psr-4': { 'Acme\\': 'src/' } } }] }));
    await writeFile(join(root, 'vendor', 'composer', 'installed.json'), JSON.stringify({ packages: [{ name: 'acme/lib', install_path: '../acme/lib' }] }));
    const projectPath = join(root, 'src', 'Project.php'); const dependencyPath = join(root, 'vendor', 'acme', 'lib', 'src', 'Dependency.php');
    await writeFile(projectPath, '<?php class Project {}'); await writeFile(dependencyPath, '<?php class Dependency {}');
    const events: string[] = [];
    await indexComposerSources(root, {
      onSource: ({ path }) => { events.push(path); },
      onProjectComplete: () => { events.push('project-complete'); },
    });
    expect(events).toEqual([projectPath, 'project-complete', dependencyPath]);
  });
  it('can stop after the complete project phase for on-demand indexing', async () => {
    root = await mkdtemp(join(tmpdir(), 'php-companion-index-project-only-'));
    await mkdir(join(root, 'src')); await mkdir(join(root, 'vendor', 'composer'), { recursive: true }); await mkdir(join(root, 'vendor', 'acme', 'lib', 'src'), { recursive: true });
    await writeFile(join(root, 'composer.json'), JSON.stringify({ autoload: { 'psr-4': { 'App\\': 'src/' } } }));
    await writeFile(join(root, 'composer.lock'), JSON.stringify({ packages: [{ name: 'acme/lib', autoload: { 'psr-4': { 'Acme\\': 'src/' } } }] }));
    await writeFile(join(root, 'vendor', 'composer', 'installed.json'), JSON.stringify({ packages: [{ name: 'acme/lib', install_path: '../acme/lib' }] }));
    const projectPath = join(root, 'src', 'Project.php'); const dependencyPath = join(root, 'vendor', 'acme', 'lib', 'src', 'Dependency.php');
    await writeFile(projectPath, '<?php class Project {}'); await writeFile(dependencyPath, '<?php class Dependency {}');
    const indexed: string[] = [];
    const result = await indexComposerSources(root, { includeDependencies: false, onSource: ({ path }) => { indexed.push(path); } });
    expect(result).toMatchObject({ files: 1, complete: false, projectComplete: true, warnings: [] });
    expect(indexed).toEqual([projectPath]);
  });
  it('prefetches source reads concurrently while preserving deterministic callback order', async () => {
    root = await mkdtemp(join(tmpdir(), 'php-companion-index-prefetch-')); await mkdir(join(root, 'src'));
    await writeFile(join(root, 'composer.json'), JSON.stringify({ autoload: { 'psr-4': { 'App\\': 'src/' } } }));
    await Promise.all(['C', 'A', 'B'].map((name) => writeFile(join(root!, 'src', `${name}.php`), `<?php class ${name} {}`)));
    const visited: string[] = [];
    const result = await indexComposerSources(root, { readConcurrency: 128, onSource: ({ path }) => { visited.push(path.split(sep).at(-1)!); } });
    expect(result.projectComplete).toBe(true);
    expect(visited).toEqual(['A.php', 'B.php', 'C.php']);
    await expect(indexComposerSources(root, { readConcurrency: 0, onSource: () => undefined })).rejects.toThrow(RangeError);
    await expect(indexComposerSources(root, { readConcurrency: 129, onSource: () => undefined })).rejects.toThrow(RangeError);
  });
  it('prepares cold sources concurrently and commits them in path order while skipping warm cache hits', async () => {
    root = await mkdtemp(join(tmpdir(), 'php-companion-prepared-')); await mkdir(join(root, 'src'));
    await writeFile(join(root, 'composer.json'), JSON.stringify({ autoload: { 'psr-4': { 'App\\': 'src/' } } }));
    await Promise.all(['A', 'B', 'C', 'D'].map((name) => writeFile(join(root!, 'src', `${name}.php`), `<?php class ${name} {}`)));
    const cache = join(root, 'cache'); let active = 0; let peak = 0; const committed: string[] = [];
    const options = { includeDependencies: false, readConcurrency: 4, cache: { directory: cache, version: 'prepared-v1', restore: (): boolean => true },
      prepareSource: async ({ path }: { path: string }): Promise<string | undefined> => { active += 1; peak = Math.max(peak, active); await new Promise((done) => setTimeout(done, path.endsWith('A.php') ? 20 : 1)); active -= 1; return path.split(sep).at(-1); },
      onSource: ({ path, prepared }: { path: string; prepared?: unknown }): { selected: boolean } => { committed.push(`${path.split(sep).at(-1)}:${prepared}`); return { selected: true }; } };
    const cold = await indexComposerSources(root, options);
    expect(cold.projectComplete).toBe(true);
    expect(peak).toBeGreaterThan(1);
    expect(committed).toEqual(['A.php:A.php', 'B.php:B.php', 'C.php:C.php', 'D.php:D.php']);
    committed.length = 0;
    const warm = await indexComposerSources(root, options);
    expect(warm.cached).toBe(4); expect(committed).toEqual([]);
  });
  it('commits a ready source without waiting for later preparation while keeping the window bounded', async () => {
    root = await mkdtemp(join(tmpdir(), 'php-companion-rolling-')); await mkdir(join(root, 'src'));
    await writeFile(join(root, 'composer.json'), JSON.stringify({ autoload: { 'psr-4': { 'App\\': 'src/' } } }));
    await Promise.all(['A', 'B', 'C', 'D', 'E'].map((name) => writeFile(join(root!, 'src', `${name}.php`), `<?php class ${name} {}`)));
    let release!: () => void;
    const firstCommitted = new Promise<void>((resolve) => { release = resolve; });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<string>((resolve) => { timer = setTimeout(() => resolve('blocked'), 2_000); });
    let active = 0; let peak = 0; const committed: string[] = [];
    try {
      const result = await indexComposerSources(root, { readConcurrency: 2,
        prepareSource: async ({ path }) => {
          active += 1; peak = Math.max(peak, active);
          const name = path.split(sep).at(-1)!;
          const prepared = name === 'B.php' ? await Promise.race([firstCommitted.then(() => name), timeout]) : name;
          active -= 1; return prepared;
        },
        onSource: ({ path, prepared }) => { committed.push(`${path.split(sep).at(-1)}:${prepared}`); if (path.endsWith('A.php')) release(); },
      });
      expect(result.complete).toBe(true);
      expect(peak).toBeLessThanOrEqual(2);
      expect(committed).toEqual(['A.php:A.php', 'B.php:B.php', 'C.php:C.php', 'D.php:D.php', 'E.php:E.php']);
    } finally { release(); clearTimeout(timer); }
  });
  it('stops ordered commits after cancellation with speculative preparations still in flight', async () => {
    root = await mkdtemp(join(tmpdir(), 'php-companion-rolling-cancel-')); await mkdir(join(root, 'src'));
    await writeFile(join(root, 'composer.json'), JSON.stringify({ autoload: { 'psr-4': { 'App\\': 'src/' } } }));
    await Promise.all(['A', 'B', 'C', 'D'].map((name) => writeFile(join(root!, 'src', `${name}.php`), `<?php class ${name} {}`)));
    let cancelled = false; const committed: string[] = [];
    const result = await indexComposerSources(root, { readConcurrency: 2, shouldContinue: () => !cancelled,
      prepareSource: ({ path }) => path,
      onSource: ({ path }) => { committed.push(path.split(sep).at(-1)!); cancelled = true; },
    });
    expect(committed).toEqual(['A.php']);
    expect(result).toMatchObject({ files: 1, complete: false, projectComplete: false,
      warnings: expect.arrayContaining(['Project indexing was cancelled.']) });
  });
  it('prepares warm restores concurrently and commits them in path order with fallback', async () => {
    root = await mkdtemp(join(tmpdir(), 'php-companion-restore-prefetch-')); await mkdir(join(root, 'src'));
    await writeFile(join(root, 'composer.json'), JSON.stringify({ autoload: { 'psr-4': { 'App\\': 'src/' } } }));
    await Promise.all(['A', 'B', 'C'].map((name) => writeFile(join(root!, 'src', `${name}.php`), `<?php class ${name} {}`)));
    const directory = join(root, 'cache'); const commits: string[] = []; let active = 0; let peak = 0;
    const cache = { directory, version: 'restore-prefetch-v1',
      prepareRestore: async (_payload: unknown, source: { path: string }): Promise<string> => {
        active += 1; peak = Math.max(peak, active);
        await new Promise((done) => setTimeout(done, source.path.endsWith('A.php') ? 20 : 1));
        active -= 1;
        if (source.path.endsWith('B.php')) throw new Error('Worker unavailable');
        return source.path.split(sep).at(-1)!;
      },
      restore: (_payload: unknown, source: { path: string }, prepared?: unknown): boolean => {
        commits.push(`${source.path.split(sep).at(-1)}:${prepared ?? 'fallback'}`); return true;
      } };
    await indexComposerSources(root, { includeDependencies: false, cache, onSource: ({ path }) => ({ path }) });
    const warm = await indexComposerSources(root, { includeDependencies: false, readConcurrency: 3, cache,
      onSource: () => { throw new Error('Warm restore should not rebuild source.'); } });
    expect(warm.cached).toBe(3); expect(peak).toBeGreaterThan(1);
    expect(commits).toEqual(['A.php:A.php', 'B.php:fallback', 'C.php:C.php']);
  });
  it('waits for deferred cache payloads before persisting ordered source entries', async () => {
    root = await mkdtemp(join(tmpdir(), 'php-companion-finalize-cache-')); await mkdir(join(root, 'src'));
    await writeFile(join(root, 'composer.json'), JSON.stringify({ autoload: { 'psr-4': { 'App\\': 'src/' } } }));
    await Promise.all(['A', 'B'].map((name) => writeFile(join(root!, 'src', `${name}.php`), `<?php class ${name} {}`)));
    const restored: string[] = [];
    const cache = { directory: join(root, 'cache'), version: 'finalize-v1',
      finalizePayload: async (payload: unknown): Promise<{ ready: string }> => {
        const name = (payload as { name: string }).name;
        await new Promise((done) => setTimeout(done, name === 'A.php' ? 15 : 1));
        return { ready: name };
      },
      restore: (payload: unknown): boolean => { restored.push((payload as { ready: string }).ready); return true; } };
    const cold = await indexComposerSources(root, { includeDependencies: false, readConcurrency: 2, cache,
      onSource: ({ path }) => ({ name: path.split(sep).at(-1)! }) });
    expect(cold.projectComplete).toBe(true); expect(cold.warnings).toEqual([]);
    const warm = await indexComposerSources(root, { includeDependencies: false, readConcurrency: 2, cache,
      onSource: () => { throw new Error('Finalized cache entries should restore.'); } });
    expect(warm.cached).toBe(2); expect(restored).toEqual(['A.php', 'B.php']);
  });
  it.each([1, 3])('bounds pending payload finalization to the read window (%s)', async (readConcurrency) => {
    root = await mkdtemp(join(tmpdir(), 'php-companion-bounded-finalize-')); await mkdir(join(root, 'src'));
    await writeFile(join(root, 'composer.json'), JSON.stringify({ autoload: { 'psr-4': { 'App\\': 'src/' } } }));
    const names = Array.from({ length: 12 }, (_, index) => `File${String(index).padStart(2, '0')}.php`);
    await Promise.all(names.map((name) => writeFile(join(root!, 'src', name), '<?php class Item {}')));
    let active = 0; let peak = 0; let released = false;
    const held: Array<() => void> = []; const restored: string[] = [];
    let releaseTimer: ReturnType<typeof setTimeout> | undefined;
    const release = (): void => { released = true; for (const done of held.splice(0)) done(); };
    const cache = { directory: join(root, 'cache'), version: 'bounded-finalize-v1',
      finalizePayload: async (payload: unknown): Promise<{ ready: string }> => {
        active += 1; peak = Math.max(peak, active);
        try {
          if (!released) await new Promise<void>((done) => {
            held.push(done);
            // Hold the first window while the producer attempts more files.
            if (held.length === readConcurrency) releaseTimer = setTimeout(release, 100);
          });
          return { ready: (payload as { name: string }).name };
        } finally { active -= 1; }
      },
      restore: (payload: unknown): boolean => { restored.push((payload as { ready: string }).ready); return true; } };
    let cold;
    try {
      cold = await indexComposerSources(root, { readConcurrency, cache,
        onSource: ({ path }) => ({ name: path.split(sep).at(-1)! }) });
    } finally { if (releaseTimer) clearTimeout(releaseTimer); release(); }
    expect(cold).toMatchObject({ files: 12, cached: 0, complete: true, warnings: [] });
    expect(active).toBe(0); expect(peak).toBe(readConcurrency);
    const warm = await indexComposerSources(root, { readConcurrency, cache,
      onSource: () => { throw new Error('Every finalized payload must restore.'); } });
    expect(warm).toMatchObject({ files: 12, cached: 12, complete: true, warnings: [] });
    expect(restored).toEqual(names);
  });
  it.each([1, 3])('cancels a blocked payload window without replacing the cache (%s files)', async (files) => {
    root = await mkdtemp(join(tmpdir(), 'php-companion-cancel-finalize-')); await mkdir(join(root, 'src'));
    await writeFile(join(root, 'composer.json'), JSON.stringify({ autoload: { 'psr-4': { 'App\\': 'src/' } } }));
    const names = ['A', 'B', 'C'].slice(0, files);
    await Promise.all(names.map((name) => writeFile(join(root!, 'src', `${name}.php`), `<?php class ${name} {}`)));
    const directory = join(root, 'cache');
    await indexComposerSources(root, { onSource: ({ path }) => ({ path }),
      cache: { directory, version: 'cancel-finalize-v1', restore: () => false } });
    const cacheFile = join(directory, (await readdir(directory)).find((name) => name.endsWith('.json'))!);
    const original = await readFile(cacheFile, 'utf8');
    const originalNames = await readdir(directory);
    const originalGenerations = await readdir(cacheFile + '.entries');
    await Promise.all(names.map((name) => writeFile(join(root!, 'src', `${name}.php`), `<?php class ${name} { public $changed; }`)));
    let cancelled = false; let release: (() => void) | undefined;
    let queued: (() => void) | undefined; const started = new Promise<void>((done) => { queued = done; });
    const held = new Promise<void>((done) => { release = done; });
    const analyzed: string[] = [];
    const running = indexComposerSources(root, { readConcurrency: 1, shouldContinue: () => !cancelled,
      onSource: ({ path }) => { analyzed.push(path.split(sep).at(-1)!); return { path }; },
      cache: { directory, version: 'cancel-finalize-v1', restore: () => false,
        finalizePayload: async (payload): Promise<unknown> => { queued!(); await held; return payload; } } });
    try {
      await started;
      // Cancel after the producer reaches its blocked window, before any finalizer can finish.
      await new Promise<void>((done) => setTimeout(done, 30));
      cancelled = true;
      const result = await running;
      expect(result).toMatchObject({ files: 1, complete: false, projectComplete: files === 1,
        warnings: expect.arrayContaining(['Project indexing was cancelled.']) });
      expect(analyzed).toEqual(['A.php']);
      expect(await readFile(cacheFile, 'utf8')).toBe(original);
      expect(await readdir(directory)).toEqual(originalNames);
      expect(await readdir(cacheFile + '.entries')).toEqual(originalGenerations);
    } finally { cancelled = true; release!(); await running; }
  });
  it('continues after a payload finalizer rejects and persists only completed entries', async () => {
    root = await mkdtemp(join(tmpdir(), 'php-companion-reject-finalize-')); await mkdir(join(root, 'src'));
    await writeFile(join(root, 'composer.json'), JSON.stringify({ autoload: { 'psr-4': { 'App\\': 'src/' } } }));
    await Promise.all(['A', 'B', 'C'].map((name) => writeFile(join(root!, 'src', `${name}.php`), `<?php class ${name} {}`)));
    const restored: string[] = []; const directory = join(root, 'cache');
    const cold = await indexComposerSources(root, { readConcurrency: 1,
      onSource: ({ path }) => ({ name: path.split(sep).at(-1)! }),
      cache: { directory, version: 'reject-finalize-v1', restore: () => false,
        finalizePayload: async (payload): Promise<unknown> => {
          if ((payload as { name: string }).name === 'B.php') throw new Error('Worker failed.');
          return payload;
        } } });
    expect(cold).toMatchObject({ files: 3, cached: 0, complete: true });
    expect(cold.warnings).toEqual([`Persistent index entry for ${join(root, 'src', 'B.php')} could not be finalized.`]);
    const rebuilt: string[] = [];
    const warm = await indexComposerSources(root, { readConcurrency: 1,
      onSource: ({ path }) => { rebuilt.push(path.split(sep).at(-1)!); return { name: 'B.php' }; },
      cache: { directory, version: 'reject-finalize-v1',
        restore: (payload): boolean => { restored.push((payload as { name: string }).name); return true; } } });
    expect(warm).toMatchObject({ files: 3, cached: 2, complete: true, warnings: [] });
    expect(restored).toEqual(['A.php', 'C.php']); expect(rebuilt).toEqual(['B.php']);
  });
  it('restores unchanged payloads and rebuilds a corrupt persistent cache', async () => {
    root = await mkdtemp(join(tmpdir(), 'php-companion-index-cache-')); await mkdir(join(root, 'src')); const cache = join(root, 'cache');
    await writeFile(join(root, 'composer.json'), JSON.stringify({ autoload: { 'psr-4': { 'App\\': 'src/' } } }));
    const source = '<?php class User {}'; const expectedHash = createHash('sha256').update(source).digest('hex');
    await writeFile(join(root, 'src', 'User.php'), source);
    let indexedHash: string | undefined;
    const first = await indexComposerSources(root, { cache: { directory: cache, version: 'test-v1', restore: () => false },
      onSource: ({ source, hash }) => { indexedHash = hash; return { sourceLength: source.length }; } });
    expect(first.cached).toBe(0); expect(indexedHash).toBe(expectedHash);
    let parsed = 0; let restoredHash: string | undefined;
    const second = await indexComposerSources(root, { cache: { directory: cache, version: 'test-v1', restore: (payload, source) => {
      restoredHash = source.hash; return (payload as { sourceLength?: number }).sourceLength === 19;
    } }, onSource: () => { parsed += 1; } });
    expect(second.cached).toBe(1); expect(parsed).toBe(0); expect(restoredHash).toBe(expectedHash);
    const cacheFile = join(cache, (await readdir(cache)).find((name) => name.endsWith('.json'))!); await writeFile(cacheFile, '{broken');
    const third = await indexComposerSources(root, { cache: { directory: cache, version: 'test-v1', restore: (): boolean => true }, onSource: () => { parsed += 1; return {}; } });
    expect(third.cached).toBe(0); expect(parsed).toBe(1); expect(third.warnings).toContain('Persistent index cache was unreadable and will be rebuilt.');
  });
  it('restores multi-batch Unicode cache payloads and preserves the prior cache when serialization fails', async () => {
    root = await mkdtemp(join(tmpdir(), 'php-companion-index-cache-batches-'));
    await mkdir(join(root, 'src'));
    await writeFile(join(root, 'composer.json'), JSON.stringify({ autoload: { 'psr-4': { 'App\\': 'src/' } } }));
    await Promise.all(['A', 'B', 'C'].map(name => writeFile(join(root!, 'src', `${name}.php`), `<?php class ${name} {}`)));
    const payload = { text: '中文🙂"\\\n'.repeat(40_000) };
    const directory = join(root, 'cache'); const restored: unknown[] = [];
    const cache = { directory, version: 'batches-v1', restore: (value: unknown): boolean => { restored.push(value); return true; } };
    const cold = await indexComposerSources(root, { cache, onSource: () => payload });
    expect(cold).toMatchObject({ files: 3, cached: 0, complete: true, warnings: [] });
    const names = await readdir(directory); expect(names).toHaveLength(2);
    const manifestName = names.find((name) => name.endsWith('.json'))!;
    expect([...names].sort()).toEqual([manifestName, manifestName + '.entries'].sort());
    const cacheFile = join(directory, manifestName); const before = await readFile(cacheFile, 'utf8');
    const originalGenerations = await readdir(cacheFile + '.entries');
    const warm = await indexComposerSources(root, { cache, onSource: () => { throw new Error('Must restore every payload'); } });
    expect(warm).toMatchObject({ files: 3, cached: 3, complete: true, warnings: [] });
    expect(restored).toEqual([payload, payload, payload]);
    let analyzed = 0; const cyclic: { self?: unknown } = {}; cyclic.self = cyclic;
    const failed = await indexComposerSources(root, { cache: { ...cache, restore: () => false },
      onSource: () => ++analyzed === 3 ? cyclic : payload });
    expect(failed.warnings).toContain('Persistent index cache could not be written.');
    expect(await readFile(cacheFile, 'utf8')).toBe(before);
    expect(await readdir(directory)).toEqual(names);
    expect(await readdir(cacheFile + '.entries')).toEqual(originalGenerations);
  });
  it('isolates malformed entry metadata and rebuilds unsupported cache versions', async () => {
    root = await mkdtemp(join(tmpdir(), 'php-companion-index-cache-metadata-'));
    await mkdir(join(root, 'src'));
    await writeFile(join(root, 'composer.json'), JSON.stringify({ autoload: { 'psr-4': { 'App\\': 'src/' } } }));
    const damagedPath = join(root, 'src', 'A.php');
    const intactPath = join(root, 'src', 'B.php');
    await writeFile(damagedPath, '<?php class A {}'); await writeFile(intactPath, '<?php class B {}');
    const directory = join(root, 'cache'); const restored: string[] = []; const parsed: string[] = [];
    const options = { cache: { directory, version: 'metadata-v1', restore: (_payload: unknown, source: { path: string }): boolean => {
      restored.push(source.path); return true;
    } }, onSource: ({ path }: { path: string }): { path: string } => { parsed.push(path); return { path }; } };
    await indexComposerSources(root, options);
    const cacheFile = join(directory, (await readdir(directory)).find((name) => name.endsWith('.json'))!);
    const original = JSON.parse(await readFile(cacheFile, 'utf8'));
    const originalGeneration = join(cacheFile + '.entries', original.generation);
    const generationBackup = join(root, 'original-generation-backup');
    await cp(originalGeneration, generationBackup, { recursive: true });
    for (const mutation of [null, [], { ...original.entries[damagedPath], hash: 'invalid' },
      { ...original.entries[damagedPath], size: -1 }, { ...original.entries[damagedPath], mtimeMs: 'invalid' },
      { ...original.entries[damagedPath], ctimeMs: null }]) {
      const manifest = structuredClone(original); manifest.entries[damagedPath] = mutation;
      await cp(generationBackup, originalGeneration, { recursive: true });
      await writeFile(cacheFile, JSON.stringify(manifest)); restored.length = 0; parsed.length = 0;
      const result = await indexComposerSources(root, options);
      expect(result).toMatchObject({ files: 2, cached: 1, complete: true });
      expect(restored).toEqual([intactPath]); expect(parsed).toEqual([damagedPath]);
      expect(result.warnings).toContain(`Persistent index entry for ${damagedPath} was rejected and rebuilt.`);
    }
    for (const override of [{ schema: 3 }, { version: 'metadata-v0' }, { entries: [] }]) {
      await writeFile(cacheFile, JSON.stringify({ ...original, ...override })); restored.length = 0; parsed.length = 0;
      const result = await indexComposerSources(root, options);
      expect(result).toMatchObject({ files: 2, cached: 0, complete: true });
      expect(restored).toEqual([]); expect(parsed).toEqual([damagedPath, intactPath]);
      restored.length = 0; parsed.length = 0;
      expect((await indexComposerSources(root, options)).cached).toBe(2);
      expect(parsed).toEqual([]);
    }
  });

  it('does not rewrite a fully restored cache when source metadata is unchanged', async () => {
    root = await mkdtemp(join(tmpdir(), 'php-companion-index-cache-stable-')); await mkdir(join(root, 'src')); const cache = join(root, 'cache');
    await writeFile(join(root, 'composer.json'), JSON.stringify({ autoload: { 'psr-4': { 'App\\': 'src/' } } }));
    await writeFile(join(root, 'src', 'User.php'), '<?php class User {}');
    const options = { cache: { directory: cache, version: 'test-v1', restore: (): boolean => true }, onSource: (): { schema: number } => ({ schema: 1 }) };
    await indexComposerSources(root, options);
    const cacheFile = join(cache, (await readdir(cache)).find((name) => name.endsWith('.json'))!); const fixed = new Date('2001-02-03T04:05:06.000Z'); await utimes(cacheFile, fixed, fixed);
    const result = await indexComposerSources(root, options);
    expect(result.cached).toBe(1); expect((await stat(cacheFile)).mtimeMs).toBe(fixed.getTime());
  });
  it('checks cached source hashes before restoring complete reference facts', async () => {
    root = await mkdtemp(join(tmpdir(), 'php-companion-index-cache-hash-')); await mkdir(join(root, 'src'));
    const path = join(root, 'src', 'User.php'); const directory = join(root, 'cache');
    await writeFile(join(root, 'composer.json'), JSON.stringify({ autoload: { 'psr-4': { 'App\\': 'src/' } } }));
    await writeFile(path, '<?php class User {}');
    const cache = { directory, version: 'hash-v1', restore: (): boolean => true };
    await indexComposerSources(root, { cache, onSource: ({ source }) => ({ source }) });
    await writeFile(path, '<?php class Team {}');
    const information = await stat(path);
    const cacheFile = join(directory, (await readdir(directory)).find((name) => name.endsWith('.json'))!);
    const manifest = JSON.parse(await readFile(cacheFile, 'utf8')) as { entries: Record<string, { mtimeMs: number; ctimeMs: number }> };
    manifest.entries[path]!.mtimeMs = information.mtimeMs;
    manifest.entries[path]!.ctimeMs = information.ctimeMs;
    await writeFile(cacheFile, JSON.stringify(manifest));
    const indexed: string[] = [];
    const result = await indexComposerSources(root, { cache, verifyCachedSourceHash: true,
      onSource: ({ source }) => { indexed.push(source); return { source }; } });
    expect(result.cached).toBe(0);
    expect(indexed).toEqual(['<?php class Team {}']);
  });
  it('reads only cache-selected sources while restoring skipped files concurrently', async () => {
    root = await mkdtemp(join(tmpdir(), 'php-companion-index-cache-source-')); await mkdir(join(root, 'src')); const cache = join(root, 'cache');
    await writeFile(join(root, 'composer.json'), JSON.stringify({ autoload: { 'psr-4': { 'App\\': 'src/' } } }));
    await writeFile(join(root, 'src', 'A.php'), '<?php class A {}'); await writeFile(join(root, 'src', 'B.php'), '<?php class B {}');
    const cacheOptions = { directory: cache, version: 'candidate-v1', key: 'candidates', restore: (payload: unknown): true | 'source' => (payload as { selected?: boolean }).selected ? 'source' : true };
    await indexComposerSources(root, { cache: cacheOptions, onSource: ({ path }) => ({ selected: path.endsWith('B.php') }) });
    const read: string[] = [];
    const result = await indexComposerSources(root, { readConcurrency: 4, cache: cacheOptions, onSource: ({ path }) => { read.push(path.split(sep).at(-1)!); return { selected: true }; } });
    expect(read).toEqual(['B.php']); expect(result).toMatchObject({ files: 2, cached: 1, projectComplete: true });
  });
  it('rebuilds a cache entry when its restore adapter rejects the payload', async () => {
    root = await mkdtemp(join(tmpdir(), 'php-companion-index-cache-entry-')); await mkdir(join(root, 'src')); const cache = join(root, 'cache');
    await writeFile(join(root, 'composer.json'), JSON.stringify({ autoload: { 'psr-4': { 'App\\': 'src/' } } }));
    const path = join(root, 'src', 'User.php'); await writeFile(path, '<?php class User {}');
    await indexComposerSources(root, { cache: { directory: cache, version: 'test-v1', restore: () => false }, onSource: () => ({ schema: 1 }) });
    let parsed = 0;
    const result = await indexComposerSources(root, { cache: { directory: cache, version: 'test-v1', restore: () => { throw new Error('invalid payload'); } }, onSource: () => { parsed += 1; return { schema: 1 }; } });
    expect(result).toMatchObject({ files: 1, cached: 0, complete: true, projectComplete: true }); expect(parsed).toBe(1);
    expect(result.warnings).toContain(`Persistent index entry for ${path} was rejected and rebuilt.`);
  });
  it('does not index files excluded from Composer classmaps', async () => {
    root = await mkdtemp(join(tmpdir(), 'php-companion-index-exclude-'));
    await mkdir(join(root, 'src', 'Tests'), { recursive: true });
    await writeFile(join(root, 'composer.json'), JSON.stringify({ autoload: { 'psr-4': { 'App\\': 'src/' }, 'exclude-from-classmap': ['/src/Tests/'] } }));
    await writeFile(join(root, 'src', 'Included.php'), '<?php class Included {}');
    await writeFile(join(root, 'src', 'Tests', 'Excluded.php'), '<?php class Excluded {}');
    const indexed: string[] = [];
    const result = await indexComposerSources(root, { onSource: ({ path }) => { indexed.push(path); } });
    expect(result).toMatchObject({ files: 1, complete: true });
    expect(indexed).toEqual([join(root, 'src', 'Included.php')]);
  });
  it('stops during directory discovery before emitting a partial index', async () => {
    root = await mkdtemp(join(tmpdir(), 'php-companion-index-cancel-'));
    await mkdir(join(root, 'src', 'Nested'), { recursive: true });
    await writeFile(join(root, 'composer.json'), JSON.stringify({ autoload: { 'psr-4': { 'App\\': 'src/' } } }));
    await writeFile(join(root, 'src', 'Nested', 'User.php'), '<?php class User {}');
    let checks = 0; let emitted = 0;
    const result = await indexComposerSources(root, { shouldContinue: () => ++checks < 3, onSource: () => { emitted += 1; } });
    expect(result).toMatchObject({ files: 0, complete: false, warnings: expect.arrayContaining(['Project indexing was cancelled.']) });
    expect(emitted).toBe(0);
  });
});

it('invalidates same-size content changes even when the timestamp is preserved', async () => {
  const root = await mkdtemp(join(tmpdir(), 'php-index-digest-'));
  try {
    await mkdir(join(root, 'src')); await writeFile(join(root, 'composer.json'), JSON.stringify({ autoload: { 'psr-4': { 'App\\': 'src/' } } }));
    const file = join(root, 'src', 'C.php'); await writeFile(file, '<?php class A {}'); const before = await stat(file);
    const seen: string[] = [];
    const options = { includeDependencies: false, onSource: ({ source }: { source: string }): { source: string } => { seen.push(source); return { source }; }, cache: { directory: join(root, 'cache'), version: 'test', restore: (): boolean => true } };
    await indexComposerSources(root, options);
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
    await writeFile(file, '<?php class B {}'); await utimes(file, before.atime, before.mtime);
    const result = await indexComposerSources(root, options);
    expect(result.cached).toBe(0); expect(seen).toEqual(['<?php class A {}', '<?php class B {}']);
  } finally { await rm(root, { recursive: true, force: true }); }
});
