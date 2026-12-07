import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { runTests } from '@vscode/test-electron';

const testConfig = '<phpunit><testsuites><testsuite name="Workflows"><directory suffix="Test.php">tests</directory></testsuite></testsuites></phpunit>';

async function write(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
}

async function main(): Promise<void> {
  const composerPath = process.env.PHP_COMPANION_TEST_PROJECT_COMPOSER;
  if (!composerPath) throw new Error('Set PHP_COMPANION_TEST_PROJECT_COMPOSER to the Composer PHP entry point.');
  const composer = await realpath(composerPath);
  const php = execFileSync(process.env.PHP_COMPANION_TEST_PROJECT_PHP ?? 'php',
    ['-r', 'if (PHP_VERSION_ID < 80400) exit(1); echo PHP_BINARY;'], { encoding: 'utf8', timeout: 5_000 });
  const vscodeExecutable = process.env.PHP_COMPANION_TEST_VSCODE_EXECUTABLE;
  const root = await mkdtemp(join(await realpath(tmpdir()), 'sophp-project-workflows-'));
  const composerEnv = {
    ...process.env,
    COMPOSER: undefined,
    COMPOSER_VENDOR_DIR: undefined,
    COMPOSER_BIN_DIR: undefined,
    COMPOSER_HOME: join(root, 'composer-home'),
    COMPOSER_CACHE_DIR: process.env.PHP_COMPANION_TEST_PROJECT_COMPOSER_CACHE ?? join(root, 'composer-cache'),
  };
  try {
    for (const name of ['phpunit', 'pest', 'missing']) {
      const project = join(root, name);
      const framework = name === 'pest' ? { 'pestphp/pest': '4.7.8' } : { 'phpunit/phpunit': '12.5.33' };
      const config = name === 'phpunit' ? { 'vendor-dir': 'deps', 'bin-dir': '{$vendor-dir}/../project-bin' } : {};
      await write(join(project, 'composer.json'), JSON.stringify({
        name: 'sophp/workflows-' + name,
        config: { 'allow-plugins': false, ...config },
        autoload: { 'psr-4': { 'Workflow\\': 'src/' }, files: ['src/Factory.php'] },
        'require-dev': name === 'missing' ? {} : { 'phpstan/phpstan': '2.4.0', ...framework },
        scripts: { 'workflow-probe': '@php task-marker.php' },
      }));
      await write(join(project, '.vscode', 'settings.json'), JSON.stringify({
        'phpCompanion.phpExecutablePath': php,
        'phpCompanion.composer.executable': composer,
        'phpCompanion.indexing.mode': 'onDemand',
      }));
      await write(join(project, 'phpunit.xml'), testConfig);
      await write(join(project, 'phpstan.neon'), "parameters:\n    level: 5\n    paths:\n        - src/Issue.php\n    tmpDir: analysis-cache\n");
      await write(join(project, 'src', 'Issue.php'), "<?php\nfunction workflowIssue(): string { return 42; }\n");
      await write(join(project, 'src', 'Factory.php'), "<?php\nnamespace Workflow;\nfunction service(string $id): mixed { return null; }\n");
      await write(join(project, 'src', 'Result.php'), "<?php\nnamespace Workflow;\nclass Result { function workflowResult(): void {} }\n");
      await write(join(project, 'src', 'Consumer.php'),
        "<?php\n\\Workflow\\service('result')->workflowResult();\n(new \\Workflow\\Result())->workflowResult();\n");
      await write(join(project, 'task-marker.php'), "<?php\nfile_put_contents(__DIR__ . '/task.log', getcwd());\n"
        + (name === 'pest' ? 'exit(7);\n' : ''));
      const test = name === 'pest' ? [
        '<?php',
        "it('runs the independent project', function () {",
        "    file_put_contents(__DIR__ . '/run.log', \"pest\\n\", FILE_APPEND);",
        '    expect(true)->toBeTrue();',
        '});',
      ] : [
        '<?php',
        'final class WorkflowTest extends \\PHPUnit\\Framework\\TestCase {',
        "    public static function inputs(): array { return ['pass' => ['pass'], 'fail' => ['fail']]; }",
        '    #[\\PHPUnit\\Framework\\Attributes\\DataProvider("inputs")]',
        '    public function testDataset(string $value): void {',
        "        file_put_contents(__DIR__ . '/run.log', $value . \"\\n\", FILE_APPEND);",
        "        self::assertSame('pass', $value);",
        '    }',
        '}',
      ];
      await write(join(project, 'tests', 'WorkflowTest.php'), test.join('\n') + '\n');
      if (name === 'missing') continue;
      execFileSync(php, [composer, 'install', '--no-interaction', '--no-progress', '--no-scripts', '--no-plugins', '--prefer-dist'],
        { cwd: project, env: composerEnv, stdio: 'inherit', timeout: 180_000 });
    }
    const workspace = join(root, 'workflows.code-workspace');
    await write(workspace, JSON.stringify({
      folders: ['phpunit', 'pest', 'missing'].map(path => ({ path })),
      settings: { 'security.workspace.trust.enabled': false, 'task.allowAutomaticTasks': 'off', 'workbench.startupEditor': 'none' },
    }));
    await runTests({
      ...(vscodeExecutable ? { vscodeExecutablePath: resolve(vscodeExecutable) } : {}),
      extensionDevelopmentPath: resolve(__dirname, '..'),
      extensionTestsPath: join(__dirname, 'suite', 'projectWorkflows'),
      launchArgs: [workspace, '--skip-welcome', '--disable-extensions', '--disable-workspace-trust',
        '--user-data-dir=' + join(root, 'profile'), '--extensions-dir=' + join(root, 'extensions'), '--locale=en'],
      extensionTestsEnv: { ...composerEnv, ELECTRON_RUN_AS_NODE: undefined, VSCODE_ESM_ENTRYPOINT: undefined },
    });
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
}

void main().catch(error => { console.error(error); process.exitCode = 1; });
