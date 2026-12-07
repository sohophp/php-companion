import { resolve } from 'node:path';
import { loadComposerProject, type ComposerProject } from '../composer/project.js';
import { discoverPhpExecutables } from './executables.js';
import { resolvePhpVersion } from './resolver.js';
import { SUPPORTED_PHP_VERSIONS, type PhpExecutable, type PhpVersionResolution, type PhpVersionSetting } from './types.js';

export async function resolveProjectRuntime(root: string, setting: PhpVersionSetting, configured?: string,
  composer?: ComposerProject): Promise<{ executable: PhpExecutable; resolution: PhpVersionResolution }> {
  if (setting !== 'auto' && !SUPPORTED_PHP_VERSIONS.includes(setting)) throw new Error('Invalid phpCompanion.phpVersion.');
  const path = configured && (configured.includes('/') || configured.includes('\\') ? resolve(root, configured) : configured);
  const resolution = await resolvePhpVersion({ setting, composer: composer ?? await loadComposerProject(root), configuredExecutable: path });
  const runtimes = resolution.discovered.length ? resolution.discovered : await discoverPhpExecutables(path);
  if (path) {
    const executable = runtimes.find(runtime => runtime.command === path);
    if (!executable) throw new Error(`Configured PHP executable could not be used: ${path}`);
    return { executable, resolution };
  }
  const executable = runtimes.find(item => item.minor === resolution.target) ?? resolution.executable ?? runtimes[0];
  if (!executable) throw new Error(`No PHP executable found for ${root}.`);
  return { executable, resolution };
}
