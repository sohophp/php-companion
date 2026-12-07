import { readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';

export type PhpInput = { file: string; bytes: Buffer; text: string };

export async function readPhpInputs(root: string, inputs: Map<string, Buffer | undefined>,
  limits?: { files: number; bytes: number }): Promise<PhpInput[]> {
  if (limits && inputs.size > limits.files) throw new Error(`PHP input exceeds ${limits.files} files.`);
  const documents: PhpInput[] = [];
  let size = 0;
  for (const [input, blob] of inputs) {
    const file = blob !== undefined ? input : await realpath(resolve(input));
    const path = relative(root, file);
    if (isAbsolute(path) || path === '..' || path.startsWith('..' + sep)) {
      throw new Error(`Expected a PHP file inside the workspace: ${input}`);
    }
    const info = blob === undefined ? await stat(file) : undefined;
    if (info && !info.isFile()) throw new Error(`Expected a PHP file inside the workspace: ${input}`);
    if (limits && size + (blob?.length ?? info?.size ?? 0) > limits.bytes) throw new Error('PHP input exceeds the baseline size limit.');
    const bytes = blob ?? await readFile(file);
    size += bytes.length;
    if (limits && size > limits.bytes) throw new Error('PHP input exceeds the baseline size limit.');
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    documents.push({ file, bytes, text });
  }
  return documents;
}
