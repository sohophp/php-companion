import { PhpSyntaxParser } from '@php-companion/parser';
import { SemanticWorkspace } from '@php-companion/semantic';
import { expect, it } from 'vitest';
import { enumMatchEdit } from '../src/enumMatch.js';

it('hydrates a separate enum and preserves grouped cases, aliases and the default arm', async () => {
  const parser = await PhpSyntaxParser.createDefault();
  const workspace = new SemanticWorkspace(parser);
  try {
    const uri = 'file:///site/Check.php';
    const source = '<?php namespace App; use Lib\\State as S; function f(S $v){return match ($v) { S::A, S::B => 1, default => 2 };}';
    workspace.update(uri, source, true);
    const result = await enumMatchEdit(parser, workspace, uri, source, source.indexOf('match'), async name => {
      expect(name).toBe('Lib\\State');
      workspace.updateDeclarations('file:///core/State.php', '<?php namespace Lib; enum State {case A; case B; case C;}');
    });
    expect(result?.text).toContain('\\Lib\\State::C => null,');
    expect(result?.text).not.toContain('::A');
    const updated = source.slice(0, result!.start) + result!.text + source.slice(result!.start);
    expect(updated.slice(result!.cursor, result!.cursor + 4)).toBe('null');
    workspace.update(uri, updated, true);
    expect(await enumMatchEdit(parser, workspace, uri, updated, updated.indexOf('match'), async () => {})).toBeUndefined();
  } finally { workspace.dispose(); parser.dispose(); }
});
