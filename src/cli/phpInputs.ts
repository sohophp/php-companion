import { readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';

export type PhpInput = { file: string; bytes: Buffer; text: string };

export async function readPhpInputs(root: string, inputs: Map<string, Buffer | undefined>): Promise<PhpInput[]> {
  const documents: PhpInput[] = [];
  for (const [input, blob] of inputs) {
    const file = blob !== undefined ? input : await realpath(resolve(input));
    const path = relative(root, file);
    if (isAbsolute(path) || path === '..' || path.startsWith('..' + sep) || (blob === undefined && !(await stat(file)).isFile())) {
      throw new Error(`Expected a PHP file inside the workspace: ${input}`);
    }
    const bytes = blob ?? await readFile(file);
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    documents.push({ file, bytes, text });
  }
  return documents;
}
