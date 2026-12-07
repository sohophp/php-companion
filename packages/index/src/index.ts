import { EntryStore, type IndexCacheEntry } from './entry-store.js';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { dependencyAutoloadPaths, isAutoloadPathExcluded, isWorkspaceIndexPathExcluded, loadComposerProject, projectAutoloadPaths, type ComposerProject } from '@php-companion/project';

export { DocumentKeyIndex, DEFAULT_DOCUMENT_KEY_INDEX_LIMITS,
  type DocumentKeyIndexLimits, type DocumentKeyIndexStats } from './inverted.js';
export { DocumentDependencyGraph, DEFAULT_DOCUMENT_DEPENDENCY_GRAPH_LIMITS,
  type DependencyNode, type DocumentDependencyGraphLimits, type DocumentDependencyGraphStats } from './dependency.js';
export { createSourceCandidateSummary, sourceCandidateSummaryDecision,
  type SourceCandidateMode, type SourceCandidateSummary, type SourceCandidateSummaryDecision } from './source-candidates.js';

export interface ProjectIndexLimits { maxFiles: number; maxFileSizeBytes: number; maxTotalBytes: number; }
export interface ProjectIndexResult { files: number; bytes: number; cached: number; complete: boolean; projectComplete: boolean; warnings: string[]; }
export interface IndexedSource { uri: string; path: string; source: string; bytes: number; hash: string; prepared?: unknown; }
export type ProjectIndexCacheRestoreResult = boolean | 'source';
export interface ProjectIndexCacheOptions { directory: string; version: string; key?: string; prepareRestore?: (payload: unknown, source: Omit<IndexedSource, 'source'>) => unknown | Promise<unknown>; finalizePayload?: (payload: unknown) => unknown | Promise<unknown>; restore: (payload: unknown, source: Omit<IndexedSource, 'source'>, prepared?: unknown) => ProjectIndexCacheRestoreResult | Promise<ProjectIndexCacheRestoreResult>; }
export interface IndexProgress { files: number; cached: number; total: number; phase: 'project' | 'dependencies'; }
export interface ProjectIndexOptions { onProgress?: (progress: IndexProgress) => void; limits?: ProjectIndexLimits; shouldContinue?: () => boolean; uriForPath?: (path: string) => string; onSource: (source: IndexedSource) => unknown | Promise<unknown>; prepareSource?: (source: IndexedSource) => unknown | Promise<unknown>;
  /** Hash every cached source before restoring facts, even when file metadata is unchanged. */
  verifyCachedSourceHash?: boolean;
  /** Use only with a conservative, complete source prefilter. */
  skipSource?: (path: string, info: { size: number; mtimeMs: number; ctimeMs: number }) => boolean;
  /** Charge only candidate files to read budgets; inspect at most 50,000 PHP paths by default. Requires skipSource. */
  skipSourceOutsideBudget?: boolean;
  /** Optional bounded inspector. It may supply current source text to avoid a second read. Failures make the scan incomplete. */
  inspectSource?: (path: string) => Promise<{ size: number; mtimeMs: number; ctimeMs: number; source?: string }>;
  onProjectComplete?: () => unknown | Promise<unknown>; includeDependencies?: boolean; yieldEvery?: number; readConcurrency?: number; cache?: ProjectIndexCacheOptions; project?: ComposerProject; }
export const DEFAULT_INDEX_LIMITS: ProjectIndexLimits = { maxFiles: 10_000, maxFileSizeBytes: 512 * 1024, maxTotalBytes: 128 * 1024 * 1024 };

function validateLimits(limits: ProjectIndexLimits): void {
  for (const [name, value] of Object.entries(limits)) {
    if (!Number.isSafeInteger(value) || value <= 0) throw new RangeError(`${name} must be a positive safe integer.`);
  }
}

async function phpFiles(directory: string, output: Set<string>, limit: number, include: (path: string) => boolean, shouldContinue?: () => boolean, prune?: (path: string) => boolean): Promise<boolean> {
  if (shouldContinue?.() === false) return false;
  if (output.size >= limit || prune?.(directory)) return true;
  let entries;
  if (!prune) {
    try { entries = await readdir(directory, { recursive: true, withFileTypes: true }); } catch { return true; }
  }
  let files: string[];
  // Node 20.0 predates recursive readdir and both Dirent path fields.
  if (!entries || entries.some(entry => entry.parentPath === undefined && entry.path === undefined)) {
    files = [];
    const pending = [directory];
    try {
      while (pending.length) {
        if (shouldContinue?.() === false) return false;
        const current = pending.pop()!;
        const children = await readdir(current, { withFileTypes: true });
        for (const entry of children) {
          const path = join(current, entry.name);
          if (entry.isDirectory() && !prune?.(path)) pending.push(path);
          else if (entry.isFile() && entry.name.toLowerCase().endsWith('.php')) files.push(path);
        }
      }
    } catch { return true; }
    files.sort((left, right) => left.localeCompare(right));
  } else {
    files = entries.filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.php'))
      .map((entry) => join(entry.parentPath ?? entry.path, entry.name)).sort((left, right) => left.localeCompare(right));
  }
  for (const path of files) {
    if (shouldContinue?.() === false) return false;
    if (output.size >= limit) return true;
    if (include(path)) output.add(path);
  }
  return true;
}

export async function indexComposerSources(root: string, options: ProjectIndexOptions): Promise<ProjectIndexResult> {
  const limits = options.limits ?? DEFAULT_INDEX_LIMITS; const project = options.project ?? await loadComposerProject(root);
  validateLimits(limits);
  const readConcurrency = options.readConcurrency ?? 1;
  if (!Number.isSafeInteger(readConcurrency) || readConcurrency < 1 || readConcurrency > 128) throw new RangeError('readConcurrency must be a safe integer between 1 and 128.');
  if (options.skipSourceOutsideBudget && !options.skipSource) throw new RangeError('skipSourceOutsideBudget requires skipSource.');
  if (!project) return { files: 0, bytes: 0, cached: 0, complete: true, projectComplete: true, warnings: ['composer.json was not readable.'] };
  const warnings = [...project.warnings];
  const cacheIdentity = options.cache?.key === undefined ? root : `${root}\0${options.cache.key}`;
  const cachePath = options.cache ? join(options.cache.directory, `${createHash('sha256').update(cacheIdentity).digest('hex')}.json`) : undefined;
  const store = cachePath && options.cache ? await EntryStore.load(cachePath, root, options.cache.version) : undefined;
  const previous = store?.previous ?? new Map<string, IndexCacheEntry>();
  warnings.push(...store?.warnings ?? []);
  try {
  const inventoryLimit = options.skipSourceOutsideBudget ? Math.max(50_000, limits.maxFiles) : limits.maxFiles;
  const projectCandidates = new Set<string>();
  const include = (path: string): boolean => !isAutoloadPathExcluded(project, path);
  const prune = project.workspaceIndexExclusions
    ? (path: string): boolean => isWorkspaceIndexPathExcluded(project, path, true) : undefined;
  for (const path of projectAutoloadPaths(project)) {
    if (options.shouldContinue?.() === false) return { files: 0, bytes: 0, cached: 0, complete: false, projectComplete: false, warnings: [...warnings, 'Project indexing was cancelled.'] };
    let info; try { info = await stat(path); } catch { continue; }
    if (info.isDirectory() && !await phpFiles(path, projectCandidates, inventoryLimit + 1, include, options.shouldContinue, prune)) return { files: 0, bytes: 0, cached: 0, complete: false, projectComplete: false, warnings: [...warnings, 'Project indexing was cancelled.'] };
    else if (info.isFile() && path.toLowerCase().endsWith('.php') && include(path)) projectCandidates.add(path);
  }
  const projectFiles = [...projectCandidates];
  if (projectFiles.length > inventoryLimit) return { files: 0, bytes: 0, cached: 0, complete: false, projectComplete: false, warnings: [...warnings, `Project source index exceeded ${inventoryLimit} files.`] };
  let bytes = 0; let indexed = 0; let chargedFiles = 0; let cached = 0; let cacheChanged = false; let cacheWriteFailed = false; const next = new Map<string, IndexCacheEntry>();
  const pendingPayloads = new Set<Promise<void>>();
  // The sequential producer needs one notification, without adding handlers to slow tasks.
  let payloadReady: (() => void) | undefined;
  const waitForPayloads = async (limit: number): Promise<boolean> => {
    while (pendingPayloads.size >= limit) {
      if (options.shouldContinue?.() === false) return false;
      await new Promise<void>((done) => {
        let timer: ReturnType<typeof setInterval> | undefined;
        const finish = (): void => {
          if (timer) clearInterval(timer);
          if (payloadReady === finish) payloadReady = undefined;
          done();
        };
        payloadReady = finish;
        // A stalled optional worker must not prevent cancellation of the scan.
        if (options.shouldContinue) timer = setInterval(() => {
          if (options.shouldContinue?.() === false) finish();
        }, 10);
      });
    }
    return options.shouldContinue?.() !== false;
  };
  let projectIncomplete = false; let dependencyIncomplete = false;
  const skipped = (candidate: { path: string; project: boolean }, reason: string): void => {
    if (candidate.project) projectIncomplete = true; else dependencyIncomplete = true;
    warnings.push(`${candidate.project ? 'Project source' : 'Dependency source'} ${candidate.path} ${reason}`);
  };
  type PrefetchedSource = { info?: { size: number; mtimeMs: number; ctimeMs: number }; source?: string; hash?: string; prepared?: unknown; preparedRestore?: unknown; cachedPayload?: unknown; inspectFailed?: boolean; readFailed?: boolean; omitted?: boolean };
  const prefetch = async (path: string, inspect: typeof stat | NonNullable<ProjectIndexOptions['inspectSource']>): Promise<PrefetchedSource> => {
    let information;
    try { information = await inspect(path); } catch { return { inspectFailed: true }; }
    const info = { size: information.size, mtimeMs: information.mtimeMs, ctimeMs: information.ctimeMs };
    if (info.size > limits.maxFileSizeBytes) return { info };
    if (options.skipSource?.(path, info)) return { info, omitted: true };
    const old = previous.get(path);
    let verifiedSource = 'source' in information && typeof information.source === 'string' ? information.source : undefined;
    let verifiedHash: string | undefined;
    if (options.cache && old && old.size === info.size && old.mtimeMs === info.mtimeMs && old.ctimeMs === info.ctimeMs) {
      const verifySource = options.verifyCachedSourceHash || verifiedSource !== undefined;
      if (verifySource) {
        try { verifiedSource ??= await readFile(path, 'utf8'); verifiedHash = createHash('sha256').update(verifiedSource).digest('hex'); }
        catch { return { info, readFailed: true }; }
      }
      if (!verifySource || verifiedHash === old.hash) {
        if (!options.cache.prepareRestore || options.shouldContinue?.() === false) return { info, hash: verifiedHash };
        let cachedPayload: unknown;
        let payloadLoaded = false;
        try {
          const uri = options.uriForPath?.(path) ?? pathToFileURL(path).toString();
          cachedPayload = await store!.payload(old);
          payloadLoaded = true;
          const preparedRestore = await options.cache.prepareRestore(cachedPayload, { uri, path, bytes: info.size, hash: old.hash });
          return { info, hash: verifiedHash, cachedPayload, preparedRestore };
        } catch {
          // Preserve the original callback's payload even when preparation rejects.
          return payloadLoaded ? { info, hash: verifiedHash, cachedPayload } : { info, hash: verifiedHash };
        }
      }
    }
    if (options.cache && !options.prepareSource) return verifiedSource !== undefined ? { info, source: verifiedSource, hash: verifiedHash } : { info };
    let source: string; try { source = verifiedSource ?? await readFile(path, 'utf8'); } catch { return { info, readFailed: true }; }
    if (!options.prepareSource || options.shouldContinue?.() === false) return { info, source, hash: verifiedHash };
    const uri = options.uriForPath?.(path) ?? pathToFileURL(path).toString();
    const hash = verifiedHash ?? createHash('sha256').update(source).digest('hex');
    try { return { info, source, hash, prepared: await options.prepareSource({ uri, path, source, bytes: info.size, hash }) }; }
    catch { return { info, source, hash }; }
  };
  // Keep at most one bounded window in flight, without a slow-file batch barrier.
  // Preparation is speculative; semantic callbacks still run in file order.
  const preparedSources = async function* (paths: string[]): AsyncGenerator<{ path: string; source?: PrefetchedSource }> {
    if (readConcurrency === 1 && !options.inspectSource) {
      for (const path of paths) yield { path };
      return;
    }
    const pending = new Map<number, Promise<PrefetchedSource>>();
    const inspect = options.inspectSource ?? stat;
    let nextPath = 0;
    const fill = (): void => {
      while (nextPath < paths.length && pending.size < readConcurrency && options.shouldContinue?.() !== false) {
        const index = nextPath++;
        pending.set(index, prefetch(paths[index]!, inspect).catch(() => ({ inspectFailed: true })));
      }
    };
    fill();
    for (const [index, path] of paths.entries()) {
      const source = await pending.get(index);
      pending.delete(index);
      fill();
      yield { path, source };
    }
  };
  const indexCandidate = async (candidate: { path: string; project: boolean }, progressTotal: number,
    prefetched?: PrefetchedSource): Promise<'indexed' | 'skipped' | 'cancelled' | 'budget'> => {
    const path = candidate.path;
    if (options.shouldContinue?.() === false) return 'cancelled';
    let info;
    if (prefetched?.inspectFailed) { skipped(candidate, 'could not be inspected and was skipped.'); return 'skipped'; }
    try { info = prefetched?.info ?? await stat(path); } catch { skipped(candidate, 'could not be inspected and was skipped.'); return 'skipped'; } const size = info.size;
    if (options.skipSourceOutsideBudget && (prefetched?.omitted || options.skipSource?.(path, info))) {
      const old = previous.get(path);
      if (old && old.size === size && old.mtimeMs === info.mtimeMs && old.ctimeMs === info.ctimeMs) next.set(path, old);
      indexed += 1;
      options.onProgress?.({ files: indexed, cached, total: progressTotal, phase: candidate.project ? 'project' : 'dependencies' });
      if (indexed % (options.yieldEvery ?? 10) === 0) await new Promise<void>((resolve) => setImmediate(resolve));
      return 'indexed';
    }
    if (chargedFiles >= limits.maxFiles) {
      if (candidate.project) projectIncomplete = true; else dependencyIncomplete = true;
      warnings.push(`${candidate.project ? 'Project source' : 'Dependency source'} index exceeded ${limits.maxFiles} candidate files.`);
      return 'budget';
    }
    if (size > limits.maxFileSizeBytes) { skipped(candidate, `exceeded the ${limits.maxFileSizeBytes}-byte per-file budget and was skipped.`); return 'skipped'; }
    if (bytes + size > limits.maxTotalBytes) {
      if (candidate.project) warnings.push(`Project source index exceeded ${limits.maxTotalBytes} bytes.`);
      else warnings.push(`Dependency index was truncated to fit the ${limits.maxTotalBytes}-byte budget.`);
      if (candidate.project) projectIncomplete = true; else dependencyIncomplete = true;
      return 'budget';
    }
    if (prefetched?.omitted || !prefetched && options.skipSource?.(path, info)) {
      const old = previous.get(path);
      if (old && old.size === size && old.mtimeMs === info.mtimeMs && old.ctimeMs === info.ctimeMs) next.set(path, old);
      bytes += size; indexed += 1;
      options.onProgress?.({ files: indexed, cached, total: progressTotal, phase: candidate.project ? 'project' : 'dependencies' });
      if (indexed % (options.yieldEvery ?? 10) === 0) await new Promise<void>((resolve) => setImmediate(resolve));
      return 'indexed';
    }
    chargedFiles += 1;
    try {
      const uri = options.uriForPath?.(path) ?? pathToFileURL(path).toString(); const old = previous.get(path); let restoreAttempted = false;
      if (old && old.size === size && old.mtimeMs === info.mtimeMs && old.ctimeMs === info.ctimeMs && options.cache
        && (prefetched?.hash === undefined ? !options.verifyCachedSourceHash : prefetched.hash === old.hash)) {
        restoreAttempted = true;
        try {
          // Own-property presence also preserves valid null/undefined payloads.
          const payload = prefetched && Object.hasOwn(prefetched, 'cachedPayload')
            ? prefetched.cachedPayload : await store!.payload(old);
          const decision = await options.cache.restore(payload, { uri, path, bytes: size, hash: old.hash }, prefetched?.preparedRestore);
          if (decision === true) {
            next.set(path, old); cached += 1; bytes += size; indexed += 1;
            options.onProgress?.({ files: indexed, cached, total: progressTotal, phase: candidate.project ? 'project' : 'dependencies' });
            if (indexed % (options.yieldEvery ?? 10) === 0) await new Promise<void>((resolve) => setImmediate(resolve));
            return 'indexed';
          }
        } catch { warnings.push(`Persistent index entry for ${path} was rejected and rebuilt.`); }
      }
      if (prefetched?.readFailed) throw new Error('Source prefetch failed.');
      const source = prefetched?.source ?? await readFile(path, 'utf8');
      const hash = prefetched?.hash ?? createHash('sha256').update(source).digest('hex');
      let restored = false;
      if (!restoreAttempted && old && old.size === size && old.hash === hash && options.cache) {
        try { restored = await options.cache.restore(await store!.payload(old), { uri, path, bytes: size, hash }) === true; }
        catch { warnings.push(`Persistent index entry for ${path} was rejected and rebuilt.`); }
      }
      if (old && restored) {
        next.set(path, { ...old, mtimeMs: info.mtimeMs, ctimeMs: info.ctimeMs }); cacheChanged = true; cached += 1; bytes += size; indexed += 1;
        options.onProgress?.({ files: indexed, cached, total: progressTotal, phase: candidate.project ? 'project' : 'dependencies' });
      if (indexed % (options.yieldEvery ?? 10) === 0) await new Promise<void>((resolve) => setImmediate(resolve));
        return 'indexed';
      }
      // Bound retained source facts as well as speculative reads. Finalizers may
      // run on a slower worker while the producer keeps discovering new files.
      if (pendingPayloads.size >= readConcurrency && !await waitForPayloads(readConcurrency)) return 'cancelled';
      const payload = await options.onSource({ uri, path, source, bytes: size, hash, prepared: prefetched?.prepared });
      if (payload !== undefined && store) {
        cacheChanged = true;
        const entry: IndexCacheEntry = { size, mtimeMs: info.mtimeMs, ctimeMs: info.ctimeMs, hash };
        next.set(path, entry);
        let payloadFinalized = false;
        const finish: Promise<void> = Promise.resolve().then(() => options.cache?.finalizePayload ? options.cache.finalizePayload(payload) : payload)
          .then(async (finalized) => {
            payloadFinalized = true;
            if (finalized === undefined) next.delete(path);
            else Object.assign(entry, await store.stage(finalized));
          })
          .catch(() => { if (payloadFinalized || store.loadedManifestDigest !== undefined) cacheWriteFailed = true; next.delete(path); warnings.push(`Persistent index entry for ${path} could not be finalized.`); })
          .finally(() => { pendingPayloads.delete(finish); payloadReady?.(); });
        pendingPayloads.add(finish);
      }
      bytes += size; indexed += 1;
      options.onProgress?.({ files: indexed, cached, total: progressTotal, phase: candidate.project ? 'project' : 'dependencies' });
      if (indexed % (options.yieldEvery ?? 10) === 0) await new Promise<void>((resolve) => setImmediate(resolve));
    } catch { skipped(candidate, 'could not be read or analyzed and was skipped.'); }
    return 'indexed';
  };
  for await (const { path, source } of preparedSources(projectFiles)) {
    const status = await indexCandidate({ path, project: true }, projectFiles.length, source);
    if (status === 'cancelled') return { files: indexed, bytes, cached, complete: false, projectComplete: false, warnings: [...warnings, 'Project indexing was cancelled.'] };
    if (status === 'budget') return { files: indexed, bytes, cached, complete: false, projectComplete: false, warnings };
  }
  if (!projectIncomplete && options.shouldContinue?.() !== false) await options.onProjectComplete?.();
  if (options.shouldContinue?.() === false) return { files: indexed, bytes, cached, complete: false, projectComplete: !projectIncomplete, warnings: [...warnings, 'Project indexing was cancelled.'] };
  const commitCache = async (): Promise<boolean> => {
    if (!cachePath || !options.cache) return true;
    if (!await waitForPayloads(1)) return false;
    if (cacheWriteFailed) { warnings.push('Persistent index cache could not be written.'); return true; }
    if (!cacheChanged && store!.readonlyGeneration !== undefined && previous.size === next.size && [...next].every(([path, entry]) => previous.get(path) === entry)) return true;
    try { return await store!.commit(next, options.shouldContinue); }
    catch { warnings.push('Persistent index cache could not be written.'); }
    return true;
  };
  if (options.includeDependencies === false) {
    if (!await commitCache()) return { files: indexed, bytes, cached, complete: false, projectComplete: !projectIncomplete,
      warnings: [...warnings, 'Project indexing was cancelled.'] };
    return { files: indexed, bytes, cached, complete: false, projectComplete: !projectIncomplete, warnings };
  }
  const dependencyCandidates = new Set<string>(); const remaining = options.skipSourceOutsideBudget
    ? inventoryLimit - projectFiles.length : limits.maxFiles - projectFiles.length;
  for (const path of dependencyAutoloadPaths(project)) {
    if (options.shouldContinue?.() === false) return { files: indexed, bytes, cached, complete: false, projectComplete: !projectIncomplete, warnings: [...warnings, 'Project indexing was cancelled.'] };
    let info; try { info = await stat(path); } catch { continue; }
    if (info.isDirectory() && !await phpFiles(path, dependencyCandidates, remaining + 1, include, options.shouldContinue)) return { files: indexed, bytes, cached, complete: false, projectComplete: !projectIncomplete, warnings: [...warnings, 'Project indexing was cancelled.'] };
    else if (info.isFile() && path.toLowerCase().endsWith('.php') && include(path)) dependencyCandidates.add(path);
  }
  const projectFileSet = new Set(projectFiles); const uniqueDependencies = [...dependencyCandidates].filter((path) => !projectFileSet.has(path));
  const dependencyTruncatedByCount = uniqueDependencies.length > remaining;
  dependencyIncomplete = dependencyTruncatedByCount;
  if (dependencyTruncatedByCount) warnings.push(options.skipSourceOutsideBudget
    ? `Dependency index was truncated to fit the ${inventoryLimit}-file inventory after inspecting ${projectFiles.length} project files.`
    : `Dependency index was truncated to fit the ${limits.maxFiles}-file budget after indexing ${projectFiles.length} project files.`);
  const dependencies = uniqueDependencies.slice(0, remaining);
  const dependencyProgressTotal = projectFiles.length + dependencies.length;
  for await (const { path, source } of preparedSources(dependencies)) {
    const status = await indexCandidate({ path, project: false }, dependencyProgressTotal, source);
    if (status === 'cancelled') return { files: indexed, bytes, cached, complete: false, projectComplete: true, warnings: [...warnings, 'Project indexing was cancelled.'] };
    if (status === 'budget') break;
  }
  if (!await commitCache()) return { files: indexed, bytes, cached, complete: false, projectComplete: !projectIncomplete,
    warnings: [...warnings, 'Project indexing was cancelled.'] };
  return { files: indexed, bytes, cached, complete: !projectIncomplete && !dependencyIncomplete, projectComplete: !projectIncomplete, warnings };
  } finally { await store?.dispose(); }
}

export { PendingChanges } from './pending.js';
