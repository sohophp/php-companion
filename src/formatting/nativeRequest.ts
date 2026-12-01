import type { FormatRequest } from './phpFormat.js';
import { readProjectFormattingSettings, type ProjectFormattingSettings } from './phpStormSettings.js';

export type ReadFormattingSetting = <T>(key: string) => T | undefined;

export async function nativeFormatRequest(
  input: Pick<FormatRequest, 'phpVersion' | 'source' | 'tabSize' | 'insertSpaces' | 'endOfLine' | 'onType' | 'range'>,
  setting: ReadFormattingSetting,
  location?: { file: string; root: string },
): Promise<FormatRequest> {
  const nativeStyle = setting<FormatRequest['nativeStyle']>('nativeStyle') ?? 'phpstorm';
  const project: ProjectFormattingSettings = nativeStyle === 'phpstorm' && location
    ? await readProjectFormattingSettings(location.file, location.root).catch(() => ({}))
    : {};
  const selected = <T>(key: string, value: T): T => setting<T>(key) ?? value;
  return {
    ...input,
    nativeStyle, phpStorm: project.phpStorm,
    alignArrayArrows: selected('alignArrayArrows', project.alignArrayArrows ?? false),
    keepChainBreaks: selected('keepChainBreaks', project.keepChainBreaks ?? true),
    wrapArguments: setting<FormatRequest['wrapArguments']>('wrapArguments'),
    continuationIndent: selected('continuationIndent', project.continuationIndent ?? 0),
    printWidth: selected('printWidth', project.printWidth ?? 120),
    tabSize: project.tabSize ?? input.tabSize,
    insertSpaces: project.insertSpaces ?? input.insertSpaces,
  };
}
