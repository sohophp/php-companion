import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parse, printParseErrorCode, type ParseError } from 'jsonc-parser';

type Settings = Record<string, unknown>;

export function object(value: unknown): value is Settings {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function settingsFile(file: string, optional = false): Promise<Settings> {
  const source = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (!optional || error.code !== 'ENOENT') throw error;
    return '{}';
  });
  const errors: ParseError[] = [];
  const result: unknown = parse(source.replace(/^\uFEFF/u, ''), errors, { allowTrailingComma: true });
  if (errors[0]) throw new Error(`${file}: ${printParseErrorCode(errors[0].error)} at offset ${errors[0].offset}`);
  if (!object(result)) throw new Error(`${file}: expected an object`);
  return result;
}

function phpOverrides(settings: Settings): Settings {
  const scopes = Object.entries(settings).filter(([key, value]) =>
    key.startsWith('[') && key.endsWith(']') && key.includes('[php]') && object(value));
  return Object.assign({}, ...scopes.map(([, value]) => value), settings['[php]']);
}

export async function readCliSettings(root: string, userFile?: string): Promise<Settings> {
  const user = userFile ? await settingsFile(resolve(userFile)) : {};
  const workspace = await settingsFile(join(root, '.vscode', 'settings.json'), true);
  return { ...user, ...workspace, ...phpOverrides(user), ...phpOverrides(workspace) };
}
