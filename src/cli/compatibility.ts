import { realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { SUPPORTED_PHP_VERSIONS } from '../php-version/types.js';
import { diagnoseInputs, type Diagnostic, type FileReport } from './diagnose.js';
import { readEditorInput } from './editorInput.js';
import { gitInputs } from './gitInputs.js';
import { readPhpInputs } from './phpInputs.js';
import { readCliSettings } from './settings.js';

type Category = 'syntax' | 'builtin-function' | 'parameter-signature' | 'version-rule';
interface Finding { category: Category; diagnostic: Diagnostic }

const signatureCodes = new Set([
  'php.argument.type-mismatch', 'php.argument.missing-required', 'php.argument.unknown-named',
  'php.argument.duplicate-named', 'php.argument.positional-after-named', 'php.argument.unpack-after-named',
]);

function category(diagnostic: Diagnostic): Category | undefined {
  const code = String(diagnostic.code);
  if (code === 'php.syntax' || diagnostic.data?.versionSyntax) return 'syntax';
  if (code === 'php.version.unsupported') return 'version-rule';
  if (signatureCodes.has(code)) return 'parameter-signature';
  if (diagnostic.source === 'SoPHP' && (/^php\.(attribute|enum|readonly-class)\./u.test(code)
    || ['php.property.dynamic-deprecated', 'php.symbol.deprecated', 'php.return-value.discarded', 'php.assignment.readonly-property'].includes(code))) return 'version-rule';
  return undefined;
}

function comparisonKey(diagnostic: Diagnostic, version: string): string {
  // A version diagnostic may include the selected target in its message;
  // compare the same location/rule even when both versions reject it.
  return JSON.stringify([diagnostic.range, diagnostic.code,
    diagnostic.code === 'php.version.unsupported' ? '' : diagnostic.message.replaceAll('PHP ' + version, 'PHP <target>')]);
}

function compareFile(source: string, before: FileReport, after: FileReport): Finding[] {
  const previous = new Set(before.diagnostics.map(item => comparisonKey(item, before.phpVersion)));
  const findings: Finding[] = [];
  for (const diagnostic of after.diagnostics) {
    const group = category(diagnostic);
    if (group && !previous.has(comparisonKey(diagnostic, after.phpVersion))) findings.push({ category: group, diagnostic });
  }
  if (!before.indexComplete || !after.indexComplete || after.diagnostics.some(item => item.code === 'php.syntax')) return findings;
  const afterCalls = new Map(after.calls?.map(call => [call.start, call]));
  const position = (offset: number): Diagnostic['range']['start'] => {
    const text = source.slice(0, offset);
    return { line: (text.match(/\n/gu) ?? []).length, character: offset - text.lastIndexOf('\n') - 1 };
  };
  for (const call of before.calls ?? []) {
    if (!call.resolution?.builtin || afterCalls.get(call.start)?.resolution || !afterCalls.has(call.start)) continue;
    findings.push({ category: 'builtin-function', diagnostic: {
      code: 'php.compatibility.builtin-unavailable', severity: 1, source: 'SoPHP',
      message: `${call.resolution.name}() resolves to a PHP built-in on ${before.phpVersion} and is unresolved on ${after.phpVersion}.`,
      range: { start: position(call.start), end: position(call.end) },
    } });
  }
  return findings;
}

export async function compatibilityCli(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    from: { type: 'string' }, to: { type: 'string' }, changed: { type: 'boolean' }, staged: { type: 'boolean' },
    workspace: { type: 'string' }, settings: { type: 'string' }, 'editor-input': { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean' },
  } });
  if (values.help) {
    console.log('Usage: sophp compatibility --from VERSION --to VERSION (FILE... | --changed | --staged) [--workspace DIR] [--settings FILE] [--json]');
    return 0;
  }
  const from = SUPPORTED_PHP_VERSIONS.find(version => version === values.from);
  const to = SUPPORTED_PHP_VERSIONS.find(version => version === values.to);
  if (!from || !to || from === to) throw new Error('Select two different supported PHP versions.');
  if (Number(!!positionals.length) + Number(!!values.changed) + Number(!!values.staged) !== 1) {
    throw new Error('Choose PHP files, --changed, or --staged.');
  }
  const root = await realpath(resolve(values.workspace ?? '.'));
  const editor = await readEditorInput(values['editor-input']);
  if (editor.source !== undefined && positionals.length !== 1) throw new Error('Pass exactly one path with editor source.');
  const snapshots = await readPhpInputs(root, positionals.length
    ? new Map(positionals.map(file => [resolve(file), editor.source === undefined ? undefined : Buffer.from(editor.source)])) : await gitInputs(root, !!values.staged));
  const settings = editor.settings ?? await readCliSettings(root, values.settings);
  const baseline = await diagnoseInputs(root, snapshots, settings, { target: from, compareCalls: true });
  const candidate = await diagnoseInputs(root, snapshots, settings, { target: to, compareCalls: true });
  const files = snapshots.map(({ file, text }, index) => {
    const before = baseline.files[index]!, after = candidate.files[index]!;
    return { file, indexComplete: before.indexComplete && after.indexComplete, findings: compareFile(text, before, after) };
  });
  if (values.json) console.log(JSON.stringify({ from, to, files }));
  else {
    console.log(`PHP ${from} → ${to}`);
    if (!files.some(file => file.findings.length)) console.log('No new compatibility findings.');
    for (const file of files) {
      for (const { category, diagnostic } of file.findings) {
        console.log(`${file.file}:${diagnostic.range.start.line + 1}:${diagnostic.range.start.character + 1} [${category}] ${diagnostic.message}`);
      }
      if (!file.indexComplete) console.log(`${file.file}: project index incomplete. Built-in availability comparison skipped.`);
    }
  }
  return files.some(file => file.findings.length) ? 1 : 0;
}
