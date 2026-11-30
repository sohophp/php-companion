import { expect, it, vi } from 'vitest';
import { bundledFixerPhp } from '../../src/formatting/fixerRuntime.js';
import { runPhpVersion } from '../../src/php-version/phpVersionRunner.js';

vi.mock('@php-companion/runtime-probe', () => ({
  DEFAULT_PHP_COMMANDS: ['php', 'php86', 'php85', 'php74', 'php7.4'],
  resolveExecutable: async (command: string): Promise<string> => `/bin/${command}`,
}));
vi.mock('../../src/php-version/phpVersionRunner.js', () => ({
  runPhpVersion: vi.fn(),
}));

function available(versions: Record<string, string>): void {
  vi.mocked(runPhpVersion).mockImplementation(async path => versions[path.slice('/bin/'.length)] ?? '');
}

it('prefers a compatible legacy runtime for a PHP 7.2 project and shares concurrent detection', async () => {
  vi.mocked(runPhpVersion).mockClear();
  available({ php: '8.5.9', php72: '7.2.34', php74: '7.4.33' });
  const options = { preferred: 'php72', target: '7.2', env: { PATH: 'legacy' } };
  const first = bundledFixerPhp(options);
  expect(bundledFixerPhp(options)).toBe(first);
  await expect(first).resolves.toBe('/bin/php74');
  expect(vi.mocked(runPhpVersion).mock.calls.map(call => call[0])).toEqual(['/bin/php72', '/bin/php', '/bin/php74']);
});

it('preserves a compatible configured runtime and rejects unsupported defaults unless allowed', async () => {
  available({ php: '8.6.0', php85: '8.5.9', selected: '8.3.25' });
  const env = { PATH: 'current' };
  await expect(bundledFixerPhp({ preferred: 'selected', env })).resolves.toBe('/bin/selected');
  await expect(bundledFixerPhp({ env })).resolves.toBe('/bin/php85');
  await expect(bundledFixerPhp({ env, allowNewer: true })).resolves.toBe('/bin/php');
});
