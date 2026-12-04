import { object } from './settings.js';

export async function readEditorInput(enabled?: boolean): Promise<{ settings?: Record<string, unknown>; source?: string }> {
  if (!enabled) return {};
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > 16 * 1024 * 1024) throw new Error('Editor input exceeds 16 MiB.');
    chunks.push(chunk);
  }
  const payload: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!object(payload) || (payload.settings !== undefined && !object(payload.settings))
    || (payload.source !== undefined && typeof payload.source !== 'string')) throw new Error('Invalid editor input.');
  return { settings: payload.settings, source: payload.source };
}
