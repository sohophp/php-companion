import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { coreImpact } from '../../packages/language-server/src/coreImpact.js';

export async function coreImpactCli(args: string[]): Promise<number> {
  const { values } = parseArgs({ args, options: { old: { type: 'string' }, new: { type: 'string' }, site: { type: 'string' },
    json: { type: 'boolean' }, help: { type: 'boolean' } } });
  if (values.help) { console.log('Usage: sophp core-impact --old DIR --new DIR --site DIR [--json]'); return 0; }
  if (!values.old || !values.new || !values.site) throw new Error('Pass --old, --new and --site directories.');
  const report = await coreImpact(values.old, values.new, values.site, {
    coreWasmPath: join(__dirname, 'web-tree-sitter.wasm'), phpWasmPath: join(__dirname, 'tree-sitter-php.wasm'),
  });
  console.log(JSON.stringify(report, null, values.json ? undefined : 2));
  return 0;
}
