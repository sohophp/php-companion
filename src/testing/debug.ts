import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import * as vscode from 'vscode';

const exec = promisify(execFile);

export async function launchTestDebug(folder: vscode.WorkspaceFolder | undefined, cwd: string, php: string, args: string[],
  signal: AbortSignal, output: (chunk: string) => void): Promise<number> {
  if (signal.aborted) return 130;
  if (!vscode.extensions.getExtension('xdebug.php-debug')) throw new Error('Install the PHP Debug extension to debug PHP tests.');
  const { stdout } = await exec(php, ['-r', 'echo phpversion("xdebug");'], { cwd, signal, timeout: 5000, windowsHide: true });
  const version = Number.parseInt(stdout, 10);
  if (version !== 2 && version !== 3) throw new Error(`Xdebug is not loaded by ${php}.`);

  const id = randomUUID();
  const runtimeArgs = version === 3 ? [
    '-d', 'xdebug.mode=debug', '-d', 'xdebug.start_with_request=yes',
    '-d', 'xdebug.client_host=127.0.0.1', '-d', 'xdebug.client_port=${port}', '-d', 'xdebug.discover_client_host=0',
  ] : ['-d', 'xdebug.remote_enable=1', '-d', 'xdebug.remote_autostart=1',
    '-d', 'xdebug.remote_host=127.0.0.1', '-d', 'xdebug.remote_port=${port}', '-d', 'xdebug.remote_connect_back=0'];
  let session: vscode.DebugSession | undefined;
  let exitCode = 0;
  const matches = (candidate: vscode.DebugSession): boolean => candidate.configuration.soPhpTestRun === id;
  const stop = (): void => { if (session) void vscode.debug.stopDebugging(session).then(undefined, () => {}); };
  const start = vscode.debug.onDidStartDebugSession(candidate => {
    if (!matches(candidate)) return;
    session = candidate;
    if (signal.aborted) stop();
  });
  let terminate: vscode.Disposable | undefined;
  const stopped = new Promise<void>(resolve => {
    terminate = vscode.debug.onDidTerminateDebugSession(candidate => { if (matches(candidate)) resolve(); });
  });
  const tracker = vscode.debug.registerDebugAdapterTrackerFactory('php', {
    createDebugAdapterTracker(candidate) {
      if (!matches(candidate)) return;
      return {
        onDidSendMessage(message: { event?: string; body?: { output?: string; exitCode?: number } }): void {
          if (message.event === 'output' && message.body?.output) output(message.body.output);
          if (message.event === 'exited' && typeof message.body?.exitCode === 'number') exitCode = message.body.exitCode;
        },
      };
    },
  });
  signal.addEventListener('abort', stop, { once: true });
  try {
    const started = await vscode.debug.startDebugging(folder, {
      type: 'php', request: 'launch', name: 'SoPHP: Debug PHP tests', cwd, program: args[0], args: args.slice(1),
      runtimeExecutable: php, runtimeArgs, port: 0, console: 'internalConsole', soPhpTestRun: id,
      ...(version === 3 ? { env: { XDEBUG_MODE: 'debug' } } : {}),
    }, { suppressDebugView: true });
    if (!started) {
      if (signal.aborted) return 130;
      throw new Error('PHP Debug could not start the test runner.');
    }
    await stopped;
    return signal.aborted ? 130 : exitCode;
  } finally {
    signal.removeEventListener('abort', stop);
    start.dispose();
    terminate?.dispose();
    tracker.dispose();
  }
}
