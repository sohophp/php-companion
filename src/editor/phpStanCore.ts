import { spawn } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';

export interface PhpStanIssue { message: string; line: number; identifier?: string }
export interface PhpStanReport { files: Map<string, PhpStanIssue[]>; errors: string[] }

export async function projectPhpStanExecutable(root: string, binDirectory = join(root, 'vendor', 'bin')): Promise<string | undefined> {
  const executable = join(binDirectory, 'phpstan');
  return (await stat(executable).catch(() => undefined))?.isFile() ? executable : undefined;
}

export function parsePhpStanReport(source: string, cwd: string): PhpStanReport {
  const report: unknown = JSON.parse(source);
  if (typeof report !== 'object' || !report || !('files' in report) || !('errors' in report)
    || typeof report.files !== 'object' || !report.files || !Array.isArray(report.errors)
    || report.errors.some(error => typeof error !== 'string')) throw new Error('Invalid PHPStan JSON report.');
  const files = new Map<string, PhpStanIssue[]>();
  for (const [file, entry] of Object.entries(report.files)) {
    if (!file || typeof entry !== 'object' || !entry || !Array.isArray(entry.messages)) throw new Error('Invalid PHPStan file report.');
    const issues: PhpStanIssue[] = [];
    for (const item of entry.messages) {
      if (!item || typeof item.message !== 'string') throw new Error('Invalid PHPStan diagnostic.');
      const line = Number.isSafeInteger(item.line) && item.line > 0 ? item.line - 1 : 0;
      issues.push({ message: item.message, line, identifier: typeof item.identifier === 'string' ? item.identifier : undefined });
    }
    files.set(resolve(cwd, file), issues);
  }
  return { files, errors: report.errors };
}

export async function analysePhpStan(root: string, php: string, executable: string, paths: readonly string[], signal: AbortSignal): Promise<PhpStanReport> {
  signal.throwIfAborted();
  const grouped = process.platform !== 'win32';
  const child = spawn(php, [executable, 'analyse', '--no-progress', '--no-ansi', '--error-format=json', ...(paths.length ? ['--', ...paths] : [])],
    { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: grouped });
  const stdout: Buffer[] = [], stderr: Buffer[] = [];
  let bytes = 0;
  let failure: Error | undefined;
  let forceKill: ReturnType<typeof setTimeout> | undefined;
  const kill = (name: NodeJS.Signals): void => {
    try {
      if (grouped && child.pid) process.kill(-child.pid, name);
      else child.kill(name);
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') failure ??= error as Error; }
  };
  const stop = (error: Error): void => {
    if (failure) return;
    failure = error;
    kill('SIGTERM');
    forceKill = setTimeout(() => { kill('SIGKILL'); child.stdout.destroy(); child.stderr.destroy(); }, 1000);
    forceKill.unref();
  };
  const abort = (): void => stop(new Error('PHPStan cancelled.'));
  signal.addEventListener('abort', abort, { once: true });
  if (signal.aborted) abort();
  const timeout = setTimeout(() => stop(new Error('PHPStan timed out after 120 seconds.')), 120_000);
  for (const [stream, chunks] of [[child.stdout, stdout], [child.stderr, stderr]] as const) {
    stream.on('data', (chunk: Buffer) => {
      if (failure) return;
      bytes += chunk.length;
      if (bytes > 16 * 1024 * 1024) stop(new Error('PHPStan output exceeded 16 MiB.'));
      else chunks.push(chunk);
    });
  }
  try {
    const code = await new Promise<number | null>((done, reject) => {
      child.once('error', reject);
      child.once('close', done);
    });
    signal.throwIfAborted();
    if (failure) throw failure;
    const details = Buffer.concat(stderr).toString('utf8').trim().slice(-8000);
    if (code !== 0 && code !== 1) throw new Error(details || `PHPStan exited with status ${code}.`);
    try { return parsePhpStanReport(Buffer.concat(stdout).toString('utf8'), root); }
    catch (error) { throw new Error(details || 'PHPStan did not produce a valid JSON report.', { cause: error }); }
  } finally {
    signal.removeEventListener('abort', abort);
    clearTimeout(timeout);
    // When the child closed early, an analyser worker may still own its process group.
    if (forceKill) {
      clearTimeout(forceKill);
      if (grouped) kill('SIGKILL');
    }
  }
}
