import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fixSource, fixerIncludesPath } from '../../src/formatting/fixerEngine.js';

const executable = process.env.SOPHP_TEST_FIXER;
const runtime = process.env.SOPHP_TEST_FIXER_PHP;
describe.skipIf(!executable || !runtime)('real PHP CS Fixer rule engine', () => {
  it('runs a configured rule set for the real path and keeps the original file bytes', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'sophp-fixer-rules.'));
    try {
      const source = '<?php\nuse App\\Unused;\n\n$value = array("one", "two");\n';
      const included = join(cwd, "file with ' quotes.php");
      const excluded = join(cwd, 'Excluded.php');
      const config = join(cwd, '.php-cs-fixer.dist.php');
      await writeFile(included, source);
      await writeFile(excluded, source);
      await writeFile(config, '<?php\nreturn (new PhpCsFixer\\Config())->setRules([\'single_quote\' => true,\'array_syntax\' => [\'syntax\'=>\'short\'],\'no_unused_imports\'=>true])->setFinder(PhpCsFixer\\Finder::create()->in(__DIR__)->notName(\'Excluded.php\'));');
      const options = { executable: executable!, runtime: runtime!, cwd, config };
      expect(await fixerIncludesPath(options, included)).toBe(true);
      expect(await fixerIncludesPath(options, excluded)).toBe(false);
      const expected = "<?php\n\n$value = ['one', 'two'];\n";
      expect((await fixSource(options, source, included)).text).toBe(expected);
      const buffer = source.replace('two', 'unsaved');
      expect((await fixSource(options, buffer)).text).toBe(expected.replace('two', 'unsaved'));
      expect((await fixSource(options, source, excluded)).text).toBe(source);
      expect(await readFile(included, 'utf8')).toBe(source);
    } finally { await rm(cwd, { recursive: true, force: true }); }
  });

  it('supports rule objects, UTF-8 and CRLF with final newline changes', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'sophp-fixer-buffer.'));
    try {
      const options = { executable: executable!, runtime: runtime!, cwd,
        rules: JSON.stringify({ line_ending: true, single_blank_line_at_eof: true, single_quote: true }) };
      const source = '<?php\r\n$value = "文字😀";';
      expect((await fixSource(options, source)).text).toBe("<?php\n$value = '文字😀';\n");
    } finally { await rm(cwd, { recursive: true, force: true }); }
  });
});

describe.skipIf(!executable || !runtime)('path-sensitive PHP CS Fixer buffer', () => {
  const modes = ['PHP entry', process.platform === 'win32' ? 'Windows batch wrapper' : 'POSIX wrapper'];
  it.each(modes)('uses the original file identity and lints the buffer via %s', async mode => {
    const cwd = await mkdtemp(join(tmpdir(), 'sophp-path-fixer.'));
    try {
      const config = join(cwd, '.php-cs-fixer.dist.php');
      const file = join(cwd, 'Expected.php');
      const excluded = join(cwd, 'Excluded.php');
      const saved = '<?php\nclass Disk {}\n';
      const source = '<?php\nclass Draft { public $source = "buffer"; }\n';
      await writeFile(file, saved);
      await writeFile(excluded, saved);
      await writeFile(config, `<?php
return (new PhpCsFixer\\Config())->setRiskyAllowed(true)
    ->setRules(['psr_autoloading'=>true, 'single_quote'=>true])
    ->setFinder(PhpCsFixer\\Finder::create()->in(__DIR__)->notName('Excluded.php'));
`);
      const bufferPrelude = join(cwd, 'buffer with spaces.php');
      await writeFile(bufferPrelude, await readFile(join(process.cwd(), 'resources', 'php-fixer-buffer.php')));
      const wrapper = join(cwd, process.platform === 'win32' ? 'fixer wrapper.bat' : 'fixer wrapper');
      const executeDirect = mode !== 'PHP entry';
      if (mode === 'Windows batch wrapper') {
        await writeFile(wrapper, `@echo off\r\n"${runtime!}" "${executable!}" %*\r\n`);
      } else if (executeDirect) {
        const quote = (value: string): string => "'" + value.replaceAll("'", "'\\''") + "'";
        await writeFile(wrapper, `#!/bin/sh\nexec ${quote(runtime!)} ${quote(executable!)} "$@"\n`, { mode: 0o700 });
      }
      const options = { executable: executeDirect ? wrapper : executable!, runtime: runtime!, executeDirect, cwd, config, bufferPrelude };
      const draft = await fixSource(options, source, file, undefined, true);
      expect(draft.text).toBe("<?php\nclass Expected { public $source = 'buffer'; }\n");
      expect(draft.consumed).toBe(true);
      expect(await fixSource(options, draft.text, file, undefined, true)).toEqual({ text: draft.text, consumed: true });
      expect(await readFile(file, 'utf8')).toBe(saved);
      expect(await fixSource(options, source, excluded, undefined, true)).toMatchObject({ text: source, consumed: false });
      await expect(fixSource(options, '<?php function broken( {', file, undefined, true)).rejects.toThrow();
      expect(await readFile(file, 'utf8')).toBe(saved);
      await writeFile(file, source);
      expect((await fixSource(options, source, file)).text).toBe(draft.text);
    } finally { await rm(cwd, { recursive: true, force: true }); }
  });
});
