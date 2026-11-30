import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { formatPhp, type FormatRequest } from '../../src/formatting/phpFormat.js';
import { readProjectFormattingSettings } from '../../src/formatting/phpStormSettings.js';

it('reads PhpStorm project settings with EditorConfig overrides and matches the actual reference', async () => {
  const fixture = 'test/fixtures/php-format/phpstorm/project-style';
  const root = await mkdtemp(join(tmpdir(), 'sophp-style.'));
  try {
    const styles = join(root, '.idea', 'codeStyles');
    const subdirectory = join(root, 'src');
    await mkdir(styles, { recursive: true });
    await mkdir(subdirectory, { recursive: true });
    await copyFile(join(fixture, 'Project.xml'), join(styles, 'Project.xml'));
    await copyFile(join(fixture, 'EditorConfig'), join(root, '.editorconfig'));
    const file = join(subdirectory, 'Example.php');
    const configuration = await readProjectFormattingSettings(file, root);
    expect(configuration).toMatchObject({
      tabSize: 2, insertSpaces: true, printWidth: 100, continuationIndent: 6,
      phpStorm: { classBrace: 'end_of_line', methodBrace: 'end_of_line', spaceAfterCast: false,
        spaceAroundConcat: false, blankLinesAfterImports: 0 },
    });
    const source = await readFile(join(fixture, 'input.php'), 'utf8');
    const expected = await readFile(join(fixture, 'expected.php'), 'utf8');
    const request: FormatRequest = { source, phpVersion: '8.5', nativeStyle: 'phpstorm', tabSize: 4, insertSpaces: true,
      printWidth: 120, endOfLine: 'lf', ...Object.fromEntries(Object.entries(configuration).filter(([, value]) => value !== undefined)) };
    const edits = await formatPhp(request);
    let output = source;
    for (const edit of edits.reverse()) output = output.slice(0, edit.start) + edit.text + output.slice(edit.end);
    expect(output).toBe(expected);
    expect(await formatPhp({ ...request, source: expected })).toEqual([]);

    const nested = join(subdirectory, 'nested');
    await mkdir(nested);
    await copyFile(join(fixture, 'NestedEditorConfig'), join(nested, '.editorconfig'));
    const nestedFile = join(nested, 'Options.php');
    const nestedStyle = await readProjectFormattingSettings(nestedFile, root);
    const nestedSource = await readFile(join(fixture, 'nested.input.php'), 'utf8');
    const nestedExpected = await readFile(join(fixture, 'nested.expected.php'), 'utf8');
    const nestedRequest = { ...request, ...nestedStyle, tabSize: nestedStyle.tabSize ?? 4,
      printWidth: nestedStyle.printWidth ?? 120, insertSpaces: nestedStyle.insertSpaces ?? true, source: nestedSource };
    const nestedEdits = await formatPhp(nestedRequest);
    let actual = nestedSource;
    for (const edit of nestedEdits.reverse()) actual = actual.slice(0, edit.start) + edit.text + actual.slice(edit.end);
    expect(actual).toBe(nestedExpected);
    expect(await formatPhp({ ...nestedRequest, source: nestedExpected })).toEqual([]);

    // The nearest matching section wins and changes apply in the next request.
    await writeFile(join(subdirectory, '.editorconfig'), '[*.php]\nindent_size = 8\nij_php_space_after_type_cast = unset\n');
    const changed = await readProjectFormattingSettings(file, root);
    expect(changed).toMatchObject({ tabSize: 8, phpStorm: { spaceAfterCast: true } });
    await writeFile(join(subdirectory, '.editorconfig'), 'root=true\n[*.{php,phtml}]\nindent_style=tab\ntab_width=5\n');
    const nearer = await readProjectFormattingSettings(file, root);
    expect(nearer).toMatchObject({ tabSize: 5, insertSpaces: false, phpStorm: { spaceAfterCast: true } });
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('imports separate declaration, call, constructor and chain wrapping with the actual PhpStorm output', async () => {
  const fixture = 'test/fixtures/php-format/phpstorm/wrapping';
  const root = await mkdtemp(join(tmpdir(), 'sophp-wrapping.'));
  try {
    const styles = join(root, '.idea', 'codeStyles');
    await mkdir(styles, { recursive: true });
    await copyFile(join(fixture, 'Project.xml'), join(styles, 'Project.xml'));
    const cases = [
      { name: 'declaration', directory: root, source: 'sample', config: undefined },
      { name: 'call', directory: join(root, 'call'), source: 'sample', config: 'CallEditorConfig' },
      { name: 'long', directory: join(root, 'long'), source: 'long', config: 'LongEditorConfig' },
    ];
    for (const sample of cases) {
      if (sample.config) {
        await mkdir(sample.directory);
        await copyFile(join(fixture, sample.config), join(sample.directory, '.editorconfig'));
      }
      const settings = await readProjectFormattingSettings(join(sample.directory, 'Sample.php'), root);
      const source = await readFile(join(fixture, `${sample.source}.input.php`), 'utf8');
      const expected = await readFile(join(fixture, `${sample.name}.expected.php`), 'utf8');
      const request: FormatRequest = { ...settings, source, phpVersion: '8.5', nativeStyle: 'phpstorm',
        tabSize: settings.tabSize ?? 4, insertSpaces: settings.insertSpaces ?? true, printWidth: settings.printWidth ?? 120, endOfLine: 'lf' };
      let actual = source;
      for (const edit of (await formatPhp(request)).reverse()) actual = actual.slice(0, edit.start) + edit.text + actual.slice(edit.end);
      expect(actual, sample.name).toBe(expected);
      expect(await formatPhp({ ...request, source: expected }), sample.name).toEqual([]);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});
