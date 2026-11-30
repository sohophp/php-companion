import { DEFAULT_PHP_COMMANDS, resolveExecutable } from '@php-companion/runtime-probe';
import { runPhpVersion } from '../php-version/phpVersionRunner.js';

const cache = new Map<string, { until: number; path: Promise<string> }>();
const cacheDuration = 30_000;

async function discover(preferred: string | undefined, target: string | undefined, allowNewer: boolean,
  env: NodeJS.ProcessEnv): Promise<string> {
  const checked = new Set<string>();
  async function inspect(command: string): Promise<{ path: string; minor: number } | undefined> {
    checked.add(command);
    const path = await resolveExecutable(command, env);
    if (!path) return;
    try {
      const version = (await runPhpVersion(path, env)).match(/^(\d+)\.(\d+)\./u);
      return version ? { path, minor: Number(version[1]) * 100 + Number(version[2]) } : undefined;
    } catch { return; }
  }
  function supports(minor: number): boolean {
    // --version can succeed on newer PHP versions that the actual fix rejects.
    return minor >= 704 && (minor <= 805 || allowNewer);
  }
  const configured = preferred ? await inspect(preferred) : undefined;
  if (configured && supports(configured.minor)) return configured.path;
  const system = preferred === 'php' ? configured : await inspect('php');
  const legacy = target ? target.startsWith('7.') : (configured?.minor ?? system?.minor ?? 800) < 800;
  // A 7.x runtime can still parse legacy identifiers such as a function named
  // match. Prefer it for an old project before falling back to a modern PHP.
  if (legacy) {
    for (const command of ['php74', 'php7.4']) {
      if (checked.has(command)) continue;
      const runtime = await inspect(command);
      if (runtime?.minor === 704) return runtime.path;
    }
  }
  if (system && supports(system.minor)) return system.path;
  for (const command of DEFAULT_PHP_COMMANDS) {
    if (checked.has(command)) continue;
    const runtime = await inspect(command);
    if (runtime && supports(runtime.minor)) return runtime.path;
  }
  throw new Error('The bundled PHP CS Fixer requires PHP 7.4–8.5. Configure phpCompanion.formatting.fixerPhpExecutable or SOPHP_FIXER_PHP.');
}

export function bundledFixerPhp({ preferred, target, allowNewer = false, env = process.env }: {
  preferred?: string; target?: string; allowNewer?: boolean; env?: NodeJS.ProcessEnv;
} = {}): Promise<string> {
  const key = JSON.stringify([preferred, target, allowNewer, env.PATH ?? env.Path, env.PATHEXT, env.PHPRC, env.PHP_INI_SCAN_DIR]);
  const now = Date.now();
  const entry = cache.get(key);
  if (entry && entry.until > now) return entry.path;
  for (const [id, item] of cache) if (item.until <= now) cache.delete(id);
  const current = discover(preferred, target, allowNewer, env).catch((error: unknown) => {
    if (cache.get(key)?.path === current) cache.delete(key);
    throw error;
  });
  cache.set(key, { until: now + cacheDuration, path: current });
  return current;
}
