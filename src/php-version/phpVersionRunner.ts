import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
export type PhpVersionRunner = (path: string, env: NodeJS.ProcessEnv) => Promise<string>;

export const runPhpVersion: PhpVersionRunner = async (path, env) => {
  const { stdout } = await execFileAsync(path, ['-r', 'echo PHP_VERSION;'], { timeout: 3000, windowsHide: true, env });
  return stdout.trim();
};
