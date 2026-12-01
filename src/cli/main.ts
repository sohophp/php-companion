#!/usr/bin/env node
async function main([command, ...args]: string[]): Promise<number> {
  switch (command) {
    case 'format': return (await import('../formatting/formatCli.js')).formatCli(args);
    case 'test': return (await import('./test.js')).testCli(args);
    case 'diagnose': return (await import('./diagnose.js')).diagnoseCli(args);
    case undefined:
    case '--help':
    case 'help':
      console.log('Usage: sophp <format|test|diagnose> [options]\nUse sophp <command> --help for command options.');
      return 0;
    default: throw new Error(`Unknown command: ${command}. Run sophp --help.`);
  }
}

void main(process.argv.slice(2)).then(code => { process.exitCode = code; }, (error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
});
