import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdtemp, open, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join, relative, sep } from 'node:path';
import { applyPatch, parsePatch } from 'diff';

export interface FixerInvocation {
  runtime: string;
  executable: string;
  executeDirect?: boolean;
  ignorePhpVersion?: boolean;
  cwd: string;
  config?: string;
  rules?: string;
  allowRisky?: boolean;
  pathMode?: 'override' | 'intersection';
  bufferPrelude?: string;
}

interface FixerReport {
  files: { name: string; diff: string }[];
}

interface BufferRun { path: string; prelude: string; witness: string; consumed: boolean }

export async function isFixerPhpEntry(path: string): Promise<boolean> {
  if (/\.(?:php|phar)$/iu.test(path)) return true;
  const file = await open(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });
  if (!file) return false;
  try {
    const prefix = Buffer.alloc(384);
    const { bytesRead } = await file.read(prefix, 0, prefix.length, 0);
    return /^(?:#![^\n]*\n)?\s*<\?php\b/u.test(prefix.toString('utf8', 0, bytesRead));
  } finally { await file.close(); }
}

export async function executeFixer(options: FixerInvocation, args: string[], signal?: AbortSignal, input?: string,
  buffer?: BufferRun): Promise<string> {
  const env = { ...process.env };
  if (options.ignorePhpVersion) env.PHP_CS_FIXER_IGNORE_ENV = '1';
  if (buffer) {
    env.PHP_CS_FIXER_ALLOW_XDEBUG = '1';
    env.SOPHP_INTERNAL_FIXER_BUFFER_PATH = buffer.path;
    env.SOPHP_INTERNAL_FIXER_BUFFER_WITNESS = buffer.witness;
  }
  const runtime = options.executeDirect ? options.executable : options.runtime;
  const preludeArgs = buffer && !options.executeDirect ? ['-d', 'auto_prepend_file=' + buffer.prelude] : [];
  const argv = options.executeDirect ? args : [...preludeArgs, options.executable, ...args];
  let iniDir: string | undefined;
  try {
    if (buffer && options.executeDirect) {
      // A wrapper chooses its own PHP runtime. Append to its PHP ini scan
      // path so it can use the same buffer reader without rewriting its argv.
      iniDir = await mkdtemp(join(tmpdir(), 'sophp-fixer-ini.'));
      await writeFile(join(iniDir, 'sophp-buffer.ini'), 'auto_prepend_file = "${SOPHP_INTERNAL_FIXER_BUFFER_PRELUDE}"\n');
      env.SOPHP_INTERNAL_FIXER_BUFFER_PRELUDE = buffer.prelude;
      env.PHP_INI_SCAN_DIR = (env.PHP_INI_SCAN_DIR ?? '') + delimiter + iniDir;
    }
    return await runFixer(runtime, argv, options.cwd, env, signal, input, buffer);
  } finally {
    if (iniDir) await rm(iniDir, { recursive: true, force: true });
  }
}

export function fixerCommand(runtime: string, argv: string[], env: NodeJS.ProcessEnv): {
  runtime: string; argv: string[]; windowsVerbatimArguments: boolean;
} {
  const batch = process.platform === 'win32' && /\.(?:bat|cmd)$/iu.test(runtime);
  if (batch) {
    const command = [runtime, ...argv];
    if (command.some(value => /["%!\r\n\0]/u.test(value))) {
      throw new Error('The PHP CS Fixer batch wrapper cannot receive these arguments. Use its PHP entry point or a project configuration file.');
    }
    // cmd strips the outer quotes. Each value retains its own quotes, including
    // when a conventional wrapper forwards the complete command line with %*.
    const quoted = command.map(value => '"' + value.replace(/\\+$/u, tail => tail + tail) + '"').join(' ');
    runtime = env.ComSpec || 'cmd.exe';
    argv = ['/d', '/v:off', '/s', '/c', '"' + quoted + '"'];
  }
  return { runtime, argv, windowsVerbatimArguments: batch };
}

function runFixer(runtime: string, argv: string[], cwd: string, env: NodeJS.ProcessEnv, signal?: AbortSignal,
  input?: string, buffer?: BufferRun): Promise<string> {
  const command = fixerCommand(runtime, argv, env);
  return new Promise((resolve, reject) => {
    const child = execFile(command.runtime, command.argv, {
      cwd, env, signal, timeout: 60_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true,
      windowsVerbatimArguments: command.windowsVerbatimArguments,
    }, (error, stdout, stderr) => {
      if (!error || error.code === 8) {
        if (buffer) buffer.consumed = stderr.split(/\r?\n/u).includes(buffer.witness);
        if (buffer && !buffer.consumed) {
          try {
            if ((JSON.parse(stdout) as FixerReport).files.length > 0) {
              reject(new Error('PHP CS Fixer did not format the supplied editor buffer.'));
              return;
            }
          } catch { reject(new Error('PHP CS Fixer did not return an editor buffer report.')); return; }
        }
        resolve(stdout);
      }
      else reject(new Error(stderr.trim().slice(-1800) || error.message, { cause: error }));
    });
    child.stdin?.on('error', error => {
      if ((error as NodeJS.ErrnoException).code !== 'EPIPE') reject(error);
    });
    child.stdin?.end(input, 'utf8');
  });
}

export function fixerArguments(options: FixerInvocation, path: string): string[] {
  const args = ['--using-cache=no', '--no-interaction', '--no-ansi'];
  if (options.config) args.push('--config=' + options.config, '--path-mode=' + (options.pathMode ?? 'intersection'));
  if (options.rules) args.push('--rules=' + options.rules);
  if (options.allowRisky !== undefined) args.push('--allow-risky=' + (options.allowRisky ? 'yes' : 'no'));
  return [...args, '--', path];
}

export async function fixSource(options: FixerInvocation, source: string, path?: string,
  signal?: AbortSignal, editorBuffer = false): Promise<{ text: string; diff?: string; consumed?: boolean }> {
  const args = fixerArguments(options, path ?? '-');
  const buffer = editorBuffer && path && options.bufferPrelude
    ? { path, prelude: options.bufferPrelude, witness: 'SoPHP buffer ' + randomUUID(), consumed: false } : undefined;
  if (editorBuffer && !buffer) throw new Error('PHP CS Fixer needs an existing file and an editor buffer reader.');
  const flags = ['fix', '--dry-run', '--diff', '--format=json', ...(buffer ? ['--sequential'] : [])];
  const output = await executeFixer(options, [...flags, ...args], signal, !path || buffer ? source : undefined, buffer);
  const report = JSON.parse(output) as FixerReport;
  if (!Array.isArray(report.files) || report.files.length > 1) throw new Error('Unexpected PHP CS Fixer file report.');
  if (report.files.length === 0) return { text: source, consumed: buffer?.consumed };
  const diff = report.files[0]!.diff;
  if (typeof diff !== 'string' || !diff) throw new Error('PHP CS Fixer did not return a unified diff.');
  const patches = parsePatch(diff);
  if (patches.length !== 1 || !patches[0]!.hunks.length) throw new Error('Unexpected PHP CS Fixer diff.');
  // Ignore the diff's file labels. The caller has already selected one input.
  const text = applyPatch(source, patches[0]!, { fuzzFactor: 0, autoConvertLineEndings: false });
  if (text === false) throw new Error('The PHP CS Fixer diff does not match the current source.');
  return { text, diff, consumed: buffer?.consumed };
}

export async function fixerIncludesPath(options: FixerInvocation, file: string, signal?: AbortSignal): Promise<boolean> {
  if (!options.config || options.pathMode === 'override') return true;
  const resolved = await realpath(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });
  if (!resolved) return false;
  const name = '.' + sep + relative(options.cwd, resolved);
  // list-files emits one shell-escaped path per line. Compare the complete
  // escaped path as text, without sending any results to a shell.
  if (/[\r\n]/u.test(name)) return false;
  let escaped = "'" + name.replaceAll("'", "'\\''") + "'";
  if (process.platform === 'win32') {
    if (/[!%"]/u.test(name)) return false;
    escaped = '"' + name + '"';
  }
  const output = await executeFixer(options, ['list-files', '--config=' + options.config, '--no-ansi', '--no-interaction'], signal);
  return output.split(/\r?\n/u).includes(escaped);
}
