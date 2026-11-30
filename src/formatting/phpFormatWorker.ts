import { parentPort, workerData } from 'node:worker_threads';
import { formatPhp, phpTypingRange, validPhpSyntax, type FormatRequest, type PhpSyntaxRequest, type PhpTypingRequest } from './phpFormat.js';
import type { HtmlLayoutRequest } from './mixedHtml.js';

const request = workerData as FormatRequest | HtmlLayoutRequest | PhpTypingRequest | PhpSyntaxRequest;
if ('kind' in request && request.kind === 'typingRange') {
  parentPort!.postMessage(phpTypingRange(request));
} else if ('kind' in request && request.kind === 'validateSyntax') {
  parentPort!.postMessage(validPhpSyntax(request));
} else if ('kind' in request) {
  void import('./mixedHtml.js').then(({ formatMixedHtml }) => parentPort!.postMessage(formatMixedHtml(request)));
} else {
  formatPhp(request).then(edits => parentPort!.postMessage(edits)).catch(error => {
    if (!(error instanceof SyntaxError)) throw error;
    parentPort!.postMessage([]);
  });
}
