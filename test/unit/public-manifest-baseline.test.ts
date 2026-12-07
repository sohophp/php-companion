import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

interface Manifest {
  publisher: string;
  name: string;
  activationEvents?: string[];
  contributes?: {
    commands?: Array<{ command: string; title: string; category?: string; enablement?: string }>;
    configuration?: { properties?: Record<string, Record<string, unknown>> };
  };
}

const readJson = async (path: string): Promise<Record<string, unknown>> =>
  JSON.parse(await readFile(resolve(path), 'utf8')) as Record<string, unknown>;

function resolveDescriptions(value: unknown, defaults: Record<string, unknown>): unknown {
  if (Array.isArray(value)) return value.map((item) => resolveDescriptions(item, defaults));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) =>
    [key, ['description', 'markdownDescription', 'deprecationMessage'].includes(key)
      ? resolveDescription(item, defaults) : resolveDescriptions(item, defaults)]));
  return value;
}

function resolveDescription(value: unknown, defaults: Record<string, unknown>): unknown {
  const key = typeof value === 'string' ? /^%([^%]+)%$/u.exec(value)?.[1] : undefined;
  return key ? defaults[key] : value;
}

function publicContract(manifest: Manifest, defaults: Record<string, unknown>, chinese: Record<string, unknown>): Record<string, unknown> {
  const properties = manifest.contributes?.configuration?.properties ?? {};
  return {
    extensionId: `${manifest.publisher}.${manifest.name}`,
    activationEvents: manifest.activationEvents ?? [],
    commands: (manifest.contributes?.commands ?? []).map(({ title, ...command }) => {
      const key = /^%([^%]+)%$/u.exec(title)?.[1];
      expect(key, `${command.command} must reference a package.nls key`).toBeDefined();
      const english = defaults[key!]; const translation = chinese[key!];
      expect(typeof english, `${key} must have an English string`).toBe('string');
      expect(typeof translation, `${key} must have a Simplified Chinese string`).toBe('string');
      expect(String(translation).trim()).not.toBe('');
      return { ...command, title: english };
    }),
    configuration: Object.fromEntries(Object.entries(properties).map(([name, schema]) => [name,
      resolveDescriptions(Object.fromEntries(Object.entries(schema).filter(([key]) => key !== 'description' && key !== 'markdownDescription')), defaults)])),
  };
}

describe('F14 public manifest baseline', () => {
  it('preserves the Core and Symfony command, activation and setting contracts', async () => {
    const baseline = await readJson('docs/php-language-toolchain/reports/f14-public-manifest-baseline-2026-09-23.json');
    expect(baseline.schema).toBe(1);
    const core = publicContract(await readJson('package.json') as unknown as Manifest,
      await readJson('package.nls.json'), await readJson('package.nls.zh-cn.json'));
    const symfony = publicContract(await readJson('packages/php-companion-symfony/package.json') as unknown as Manifest,
      await readJson('packages/php-companion-symfony/package.nls.json'),
      await readJson('packages/php-companion-symfony/package.nls.zh-cn.json'));
    const { ['phpCompanion.phpDoc.style']: phpDocStyle, ...coreConfiguration } = core.configuration as Record<string, unknown>;
    expect(phpDocStyle).toMatchObject({ type: 'object', scope: 'resource', default: {}, properties: {
      functionTemplate: { type: 'object' }, propertyTemplate: { type: 'object' }, classTemplate: { type: 'object' },
      alignParams: { type: 'boolean' }, qualifyClassNames: { type: 'boolean' },
    } });
    const coreBaseline = baseline.core as {
      commands: Array<{ command: string }>;
      configuration: Record<string, Record<string, unknown>> & { 'phpCompanion.phpVersion': { enum: string[] } };
    };
    const phpVersion = coreBaseline.configuration['phpCompanion.phpVersion'];
    expect({ ...core, configuration: coreConfiguration }).toEqual({ ...coreBaseline, commands: [
      { command: 'phpCompanion.verifyChanges', title: 'Verify PHP changes', category: 'SoPHP' },
      { command: 'phpCompanion.compareCompatibility', title: 'Compare PHP version compatibility', category: 'SoPHP' },
      { command: 'phpCompanion.previewComposerChanges', title: 'Preview Composer dependency changes', category: 'SoPHP' },
      { command: 'phpCompanion.previewCoreImpact', title: 'Preview Shared Core Upgrade Impact', category: 'SoPHP' },
      { command: 'phpCompanion.showEnvironment', title: 'Show PHP Resolution Environment', category: 'SoPHP' },
      { command: 'phpCompanion.runPhpStan', title: 'Run PHPStan for Project', category: 'SoPHP', enablement: 'isWorkspaceTrusted' },
      { command: 'phpCompanion.showProjectTools', title: 'Show PHP Project Tools', category: 'SoPHP', enablement: 'isWorkspaceTrusted' },
      { command: 'phpCompanion.newScratch', title: 'New PHP Scratch File', category: 'SoPHP' },
      { command: 'phpCompanion.openScratch', title: 'Open PHP Scratch File', category: 'SoPHP' },
      { command: 'phpCompanion.checkScratchSyntax', title: 'Check PHP Scratch Syntax', category: 'SoPHP', enablement: 'isWorkspaceTrusted && editorLangId == php' },
      { command: 'phpCompanion.switchTest', title: 'Switch between PHP Source and Test', category: 'SoPHP' },
      ...coreBaseline.commands, {
      command: 'phpCompanion.moveMember', title: 'Move PHP Member with Preview', category: 'SoPHP',
      enablement: 'phpCompanion.safeRenameAvailable',
    }, {
      command: 'phpCompanion.previewProjectFixer', title: 'Preview Project PHP CS Fixer Changes', category: 'SoPHP',
      enablement: 'isWorkspaceTrusted && editorLangId == php',
    }, { command: 'phpCompanion.generatePhpDoc', title: 'Generate PHPDoc', category: 'SoPHP', enablement: 'editorLangId == php && !editorReadonly' }, { command: 'phpCompanion.syncPhpDoc', title: 'Sync PHPDoc with Signature', category: 'SoPHP', enablement: 'editorLangId == php && !editorReadonly' }, { command: 'phpCompanion.applyProjectFixer', title: 'Apply Project PHP CS Fixer Rules', category: 'SoPHP', enablement: 'isWorkspaceTrusted && editorLangId == php && !editorReadonly' }, { command: 'phpCompanion.previewFolderFixer', title: 'Preview PHP CS Fixer Changes in Folder', category: 'SoPHP', enablement: 'isWorkspaceTrusted' }, { command: 'phpCompanion.applyFolderFixer', title: 'Apply PHP CS Fixer Rules in Folder', category: 'SoPHP', enablement: 'isWorkspaceTrusted' }], configuration: {
      ...coreBaseline.configuration,
      'phpCompanion.composer.executable': { type: 'string', default: '', scope: 'resource' },
      'phpCompanion.codeLens.inheritedMethods': { type: 'boolean', scope: 'resource', default: false },
      'phpCompanion.formatting.nativeStyle': { type: 'string', scope: 'resource', enum: ['phpstorm', 'baseline'], default: 'phpstorm' },
      'phpCompanion.formatting.engine': {"type": "string", "enum": ["native", "fixer"], "default": "native", "scope": "resource"},
      'phpCompanion.formatting.fixerConfig': {"type": "string", "default": "", "scope": "resource"},
      'phpCompanion.formatting.fixerExecutable': {"type": "string", "default": "", "scope": "resource"},
      'phpCompanion.formatting.fixerPhpExecutable': {"type": "string", "default": "", "scope": "resource"},
      'phpCompanion.formatting.fixerRules': {"type": ["string", "object"], "default": "", "scope": "resource"},
      'phpCompanion.formatting.fixerAllowRisky': {"type": ["boolean", "null"], "default": null, "scope": "resource"},
      'phpCompanion.formatting.fixerFormatHtml': {"type": ["boolean", "null"], "default": null, "scope": "resource"},
      'phpCompanion.formatting.fixerOnType': { type: 'array', items: { enum: [';', '}'] }, uniqueItems: true, default: [], scope: 'resource' },
      'phpCompanion.formatting.fixerExclude': { type: 'array', items: { type: 'string' }, default: [], scope: 'resource' },
      'phpCompanion.formatting.fixerPathMode': { type: 'string', enum: ['intersection', 'override'], default: 'intersection', scope: 'resource' },
      'phpCompanion.formatting.fixerIgnorePhpVersion': { type: 'boolean', default: false, scope: 'resource' },
      'phpCompanion.testing.framework': { type: 'string', enum: ['auto', 'phpunit', 'pest'], default: 'auto', scope: 'resource' },
      'phpCompanion.testing.executable': { type: 'string', default: '', scope: 'resource' },
      'phpCompanion.testing.configuration': { type: 'string', default: '', scope: 'resource' },
      'phpCompanion.phpDoc.enterToGenerate': { type: 'boolean', default: true, scope: 'resource' },
      'phpCompanion.formatting.alignArrayArrows': { type: 'boolean', default: false, scope: 'resource' },
      'phpCompanion.formatting.keepChainBreaks': { type: 'boolean', default: true, scope: 'resource' },
      'phpCompanion.formatting.wrapArguments': { type: 'string', enum: ['auto', 'onePerLine'], default: 'auto', scope: 'resource' },
      'phpCompanion.formatting.continuationIndent': { type: 'integer', minimum: 0, maximum: 32, default: 0, scope: 'resource' },
      'phpCompanion.formatting.printWidth': { type: 'integer', scope: 'resource', minimum: 40, maximum: 500, default: 120 },
      'phpCompanion.phpVersion': { ...phpVersion, enum: [...phpVersion.enum, '8.6'] },
    } });
    expect(symfony).toEqual(baseline.symfony);
    const commands = [...(core.commands as Array<{ command: string; category?: string }>),
      ...(symfony.commands as Array<{ command: string; category?: string }>)];
    expect(new Set(commands.map(({ command }) => command)).size).toBe(commands.length);
    expect(commands.every(({ category }) => category?.startsWith('SoPHP'))).toBe(true);
  });

  it('localizes Core setting descriptions while correcting the Rename preview shortcut', async () => {
    const baseline = await readJson('docs/php-language-toolchain/reports/f14-setting-description-baseline-2026-09-23.json');
    const englishBaseline = baseline.english as Record<string, string>;
    const formattingDescriptions: Record<string, string> = {
      'codeLens.inheritedMethods': 'Show a CodeLens above PHP methods that override or implement an inherited declaration.',
      'composer.executable': "Composer PHP script or PHAR used by Composer tasks. Empty uses the project's composer.phar or Composer on PATH.",
      'formatting.engine': 'Select the native layout engine or the PHP CS Fixer rules engine for whole files.',
      'formatting.fixerConfig': 'PHP CS Fixer project configuration path. Empty discovers a project configuration.',
      'formatting.fixerExecutable': 'PHP CS Fixer PHP entry script or PHAR. Empty uses Composer or the pinned release.',
      'formatting.fixerPhpExecutable': 'PHP executable used to run the rules engine.',
      'formatting.fixerRules': 'Rules or rule set names to use when the project has no PHP CS Fixer configuration.',
      'formatting.fixerAllowRisky': 'Override permission to run risky rules. Null follows the project configuration.',
      'formatting.fixerFormatHtml': 'Format HTML in mixed PHP documents before running PHP CS Fixer. Disabled by default.',
      'formatting.fixerOnType': 'Characters that trigger PHP CS Fixer in the affected code when typed in Fixer mode.',
      'formatting.fixerExclude': 'Workspace-relative glob patterns excluded from PHP CS Fixer.',
      'formatting.fixerPathMode': 'How PHP CS Fixer combines the selected path with the project Finder rules.',
      'formatting.fixerIgnorePhpVersion': 'Allow PHP CS Fixer to start even if it reports an unsupported PHP runtime.',
      'testing.framework': "Choose the PHP test framework for this project.",
      'testing.executable': "Override the project test runner with a PHP entry script or PHAR.",
      'testing.configuration': "Override the project's PHPUnit XML configuration file.",
      'phpDoc.enterToGenerate': 'Generate PHPDoc when Enter is pressed after /** above a PHP declaration.',
      'phpDoc.style': 'SoPHP PHPDoc generation style and templates.',
      'formatting.nativeStyle': 'Layout preset for the native PHP formatter.',
      'formatting.printWidth': 'Preferred line width for the built-in PHP formatter.',
      'formatting.alignArrayArrows': 'Align the arrows of consecutive multiline array entries with simple keys.',
      'formatting.keepChainBreaks': 'Preserve existing line breaks before chained member access.',
      'formatting.wrapArguments': 'Wrap call arguments and declaration parameters at the preferred width or put each on a separate line.',
      'formatting.continuationIndent': 'Continuation indentation in columns for arguments and chains. Zero uses the editor indentation size.'
    };
    const manifest = await readJson('package.json') as unknown as Manifest;
    const defaults = await readJson('package.nls.json');
    const chinese = await readJson('package.nls.zh-cn.json');
    const properties = manifest.contributes?.configuration?.properties ?? {};
    expect(baseline.schema).toBe(1);
    expect(Object.keys(properties)).toHaveLength(54);
    expect(Object.keys(englishBaseline)).toHaveLength(32);
    for (const [name, schema] of Object.entries(properties)) {
      const suffix = name.replace(/^phpCompanion\./u, '');
      const key = `config.${suffix}`;
      expect(schema.description, `${name} must use ${key}`).toBe(`%${key}%`);
      const expected = suffix === 'rename.file'
        ? 'Controls renaming a matching PSR-4 PHP file. Use Ctrl+Enter (Windows/Linux) or Cmd+Enter (macOS) in the Rename input to inspect the ordered file and text edits in VS Code\'s standard preview.'
        : formattingDescriptions[suffix] ?? englishBaseline[suffix];
      expect(defaults[key], `${key} English default`).toBe(expected);
      expect(typeof chinese[key], `${key} Simplified Chinese`).toBe('string');
      expect(String(chinese[key]).trim()).not.toBe('');
    }
    const nested = properties['phpCompanion.routeProviders']?.items as { properties?: { cacheUntilInvalidated?: { description?: string } } } | undefined;
    expect(nested?.properties?.cacheUntilInvalidated?.description).toBe('%config.routeProviders.cacheUntilInvalidated%');
    expect(properties['phpCompanion.indexing.onStartup']?.deprecationMessage).toBe('%config.indexing.onStartup.deprecation%');
    for (const suffix of ['routeProviders.cacheUntilInvalidated', 'indexing.onStartup.deprecation']) {
      const key = `config.${suffix}`;
      expect(defaults[key]).toBe(englishBaseline[suffix]);
      expect(typeof chinese[key]).toBe('string');
      expect(String(chinese[key]).trim()).not.toBe('');
    }
  });
});
