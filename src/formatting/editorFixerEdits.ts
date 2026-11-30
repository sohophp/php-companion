import { diffChars } from 'diff';
import type { FormatRequest, GapEdit } from './phpFormat.js';
import * as vscode from 'vscode';

export function scopedFixerEdits(source: string, result: string, range: NonNullable<FormatRequest['range']>): GapEdit[] {
  const edits: GapEdit[] = [];
  let offset = 0;
  let pending: GapEdit | undefined;
  function flush(): void {
    if (pending && pending.start >= range.start && pending.start < range.end && pending.end <= range.end) edits.push(pending);
    pending = undefined;
  }
  for (const change of diffChars(source, result, { maxEditLength: 1024, timeout: 75 }) ?? []) {
    if (change.added || change.removed) {
      pending ??= { start: offset, end: offset, text: '' };
      if (change.added) pending.text += change.value;
      else { offset += change.value.length; pending.end = offset; }
    } else {
      flush();
      offset += change.value.length;
    }
  }
  flush();
  return edits;
}

export function uniformEndOfLine(text: string): vscode.EndOfLine | undefined {
  if (!text.includes('\n') || /\r(?!\n)/u.test(text)) return;
  const crlf = text.includes('\r\n');
  if (crlf && /(?<!\r)\n/u.test(text)) return;
  return crlf ? vscode.EndOfLine.CRLF : vscode.EndOfLine.LF;
}
