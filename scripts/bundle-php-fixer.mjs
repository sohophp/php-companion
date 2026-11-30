import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, rename, rm } from 'node:fs/promises';
import { fileURLToPath, URL } from 'node:url';
import { verifiedFixerRelease } from '../src/formatting/fixerRelease.ts';

const dist = new URL('../dist/', import.meta.url);
const target = fileURLToPath(new URL('php-cs-fixer.phar', dist));
const source = await verifiedFixerRelease();
const temporary = `${target}.${randomUUID()}`;
await mkdir(dist, { recursive: true });
try {
  await copyFile(source, temporary);
  await rename(temporary, target);
} finally {
  await rm(temporary, { force: true });
}
