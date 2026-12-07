import { createHash } from 'node:crypto';
import { link, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import type { Diagnostic, FileReport } from './diagnose.js';
import type { PhpInput } from './phpInputs.js';

const maxBaselineBytes = 16 * 1024 * 1024;
export type DiagnosticBaseline = Map<string, number>;

export function syntaxDiagnostic(item: Diagnostic): boolean {
  return item.code === 'php.syntax' || item.data?.versionSyntax === true;
}

export function baselineKey(root: string, report: FileReport, input: PhpInput, lines: string[], item: Diagnostic): string | undefined {
  if (item.source !== 'SoPHP' || !item.code || syntaxDiagnostic(item)) return undefined;
  const line = lines[item.range.start.line]?.trim();
  if (line === undefined) return undefined;
  const path = relative(root, input.file).split(sep).join('/');
  return createHash('sha256').update(JSON.stringify([path, report.phpVersion, item.code, item.severity ?? 1, item.message, line])).digest('hex');
}

export async function readDiagnosticBaseline(path: string): Promise<DiagnosticBaseline> {
  if ((await stat(path)).size > maxBaselineBytes) throw new Error('Diagnostic baseline exceeds 16 MiB.');
  const data = JSON.parse(await readFile(path, 'utf8')) as { version?: unknown; entries?: unknown } | null;
  if (data?.version !== 1 || !Array.isArray(data.entries)) throw new Error('Unsupported diagnostic baseline.');
  const entries: DiagnosticBaseline = new Map();
  for (const value of data.entries) {
    if (!Array.isArray(value) || value.length !== 2) throw new Error('Invalid diagnostic baseline entry.');
    const [key, count] = value;
    if (typeof key !== 'string' || !/^[a-f0-9]{64}$/u.test(key) || !Number.isSafeInteger(count) || count < 1 || entries.has(key))
      throw new Error('Invalid diagnostic baseline entry.');
    entries.set(key, count);
  }
  return entries;
}

export async function writeDiagnosticBaseline(path: string, baseline: DiagnosticBaseline): Promise<void> {
  const content = JSON.stringify({ version: 1, entries: [...baseline].sort() }, null, 2) + '\n';
  if (Buffer.byteLength(content) > maxBaselineBytes) throw new Error('Diagnostic baseline exceeds 16 MiB.');
  const temporary = await mkdtemp(join(dirname(path), '.sophp-baseline-'));
  try {
    const file = join(temporary, 'diagnostics.json');
    await writeFile(file, content);
    await link(file, path);
  } finally { await rm(temporary, { recursive: true, force: true }); }
}
