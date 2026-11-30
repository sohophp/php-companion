#!/usr/bin/env node
import { stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { verifiedFixerRelease } from './fixerRelease.js';
import { fixerCommand, isFixerPhpEntry } from './fixerEngine.js';
import { bundledFixerPhp } from './fixerRuntime.js';

async function main(): Promise<number> {
  const composer = resolve('vendor', 'bin', 'php-cs-fixer');
  const local = process.env.SOPHP_FIXER_EXECUTABLE || ((await stat(composer).catch(() => undefined))?.isFile() ? composer : undefined);
  const executable = local ?? await verifiedFixerRelease(join(__dirname, 'php-cs-fixer.phar'));
  const phpEntry = await isFixerPhpEntry(executable);
  const runtime = phpEntry ? process.env.SOPHP_FIXER_PHP || (local ? 'php' : await bundledFixerPhp()) : executable;
  const args = process.argv.length > 2 ? process.argv.slice(2) : ['--help'];
  const command = fixerCommand(runtime, phpEntry ? [executable, ...args] : args, process.env);
  return await new Promise((resolve, reject) => {
    const child = spawn(command.runtime, command.argv, {
      stdio: 'inherit', windowsHide: true, windowsVerbatimArguments: command.windowsVerbatimArguments,
    });
    child.once('error', reject);
    child.once('exit', (code, signal) => resolve(code ?? (signal === 'SIGINT' ? 130 : signal === 'SIGTERM' ? 143 : 1)));
  });
}

void main().then(code => { process.exitCode = code; }, (error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
