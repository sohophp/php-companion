import { parentPort, workerData } from 'node:worker_threads';
import { formatPhp, type FormatRequest } from './phpFormat.js';

formatPhp(workerData as FormatRequest).then(edits => parentPort!.postMessage(edits)).catch(error => {
  if (!(error instanceof SyntaxError)) throw error;
  parentPort!.postMessage([]);
});
