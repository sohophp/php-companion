import { expect, it, vi } from 'vitest';
import { scopedFixerEdits } from '../../src/formatting/editorFixerEdits.js';

vi.mock('vscode', () => ({}));

it('keeps project fixes inside the typed range and does not move UTF-16 offsets', () => {
  const source = '<?php\r\n$outside = "😀";\r\n$inside = "世界";\r\n$after = "untouched";\r\n';
  const result = source.replaceAll('"', "'").replaceAll('\r\n', '\n');
  const start = source.indexOf('$inside');
  const end = source.indexOf(';', start) + 1;
  const edits = scopedFixerEdits(source, result, { start, end });
  let localized = source;
  for (const edit of edits.reverse()) localized = localized.slice(0, edit.start) + edit.text + localized.slice(edit.end);
  expect(localized).toBe(source.replace('"世界"', "'世界'"));
});
