#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

async function main([command, ...args]: string[]): Promise<number> {
  switch (command) {
    case '--version': {
      const manifest = JSON.parse(await readFile(join(__dirname, '..', 'package.json'), 'utf8')) as { version: string };
      console.log(manifest.version);
      return 0;
    }
    case 'format': return (await import('../formatting/formatCli.js')).formatCli(args);
    case 'test': return (await import('./test.js')).testCli(args);
    case 'core-impact': return (await import('./coreImpact.js')).coreImpactCli(args);
    case 'check': return (await import('./check.js')).checkCli(args);
    case 'compatibility': return (await import('./compatibility.js')).compatibilityCli(args);
    case 'composer-changes': return (await import('./composerChanges.js')).composerChangesCli(args);
    case 'diagnose': return (await import('./diagnose.js')).diagnoseCli(args);
    case 'install-launcher': return (await import('./installLauncher.js')).installLauncherCli(args);
    case undefined:
    case '--help':
    case 'help':
      console.log('Usage: sophp <format|test|diagnose|check|compatibility|composer-changes|core-impact|install-launcher> [options]\nUse sophp <command> --help for command options.');
      return 0;
    default: throw new Error(`Unknown command: ${command}. Run sophp --help.`);
  }
}

void main(process.argv.slice(2)).then(code => { process.exitCode = code; }, (error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
});
