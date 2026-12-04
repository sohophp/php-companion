# PHP 测试与命令行诊断

## 在 VS Code 运行 PHPUnit 或 Pest

在受信任的 PHP 工作区打开「测试」面板。SoPHP 按项目调用现有的 PHPUnit 或 Pest，读取 `phpunit.xml` 或 `phpunit.xml.dist`，并显示测试套件、文件和用例。可从测试面板或编辑器旁运行用例，打开失败位置，或使用 VS Code 的「重新运行失败的测试」。

工作区默认优先使用项目的 `vendor/bin/pest`，再尝试 `vendor/bin/phpunit`。通过 `phpCompanion.testing.framework` 可以显式选择框架。使用独立 PHAR 或不同配置时，在工作区设置中指定 `phpCompanion.testing.executable` 或 `phpCompanion.testing.configuration`。相对路径以项目根目录为准。测试使用 `phpCompanion.phpExecutablePath` 指定的运行时，或按项目配置选择本机 PHP。

测试发现会运行测试框架的列表命令，项目的引导文件和测试文件可能在此时加载。首次发现后，保存、新增、删除或移动测试文件会自动刷新受影响项目的测试列表，保留仍存在的用例及结果。项目配置变化时会重新发现工作区目录内的测试项目。也可用「刷新测试」主动刷新。各项目需要安装自己的测试依赖。

在「测试」面板对单个用例选择「调试测试」，或在用例内执行「在光标处调试测试」。需要安装 PHP Debug（`xdebug.php-debug`），并在该项目使用的 PHP CLI 中加载 Xdebug。SoPHP 会沿用正常运行时的测试框架、配置和用例筛选，无需为每个测试项目创建 `launch.json`。

## 从 Codex 或 CI 调用

安装一次启动器后，Codex、脚本和本地 CI 可以直接调用 `sophp`，SoPHP 更新时通常无需重新指定安装路径。需要在运行命令的环境中安装 Node.js。

```sh
node "/path/to/SoPHP/dist/sophp.js" install-launcher
```

默认安装到用户目录的 `.local/bin`，也可用 `--bin-dir` 指定 PATH 中的目录。Windows 同时生成 `sophp.cmd`。启动器按当前环境优先检查本机或远程 VS Code 扩展目录，跳过已标记弃用的版本。便携安装或自定义扩展目录可以设置 `SOPHP_EXTENSIONS_DIR`，需要固定到指定安装时设置 `SOPHP_EXTENSION_DIR`。用 `sophp --version` 确认实际使用的版本。

从 VS Code 工作区根目录运行以下命令。

```sh
sophp test --list --json
sophp test --json
sophp test tests/CheckoutTest.php --filter testRejectsExpiredCart --json
sophp diagnose --json src/Checkout.php
```

`test` 透传框架退出码，`--json` 时把框架日志写到标准错误，标准输出仅包含 JSON。可用 `--project` 运行指定子项目的全部用例。命令行与测试面板共用测试配置、参数和结果解析。

`diagnose` 通过打包的 SoPHP 语言服务器分析已保存的 PHP 文件，沿用项目 PHP 版本、诊断开关和严重等级。JSON 包含诊断代码、严重等级与从 0 开始的行列号。默认在索引预算内分析项目，`indexComplete` 表示该文件所属项目的索引是否完整。仅需单文件和内建定义时可用 `--no-index`。另外指定 `--phpstan` 可显式调用项目已安装的 PHPStan，结果以 `PHPStan` 为来源保留在同一份报告里。两种来源可以产生各自的诊断。

`diagnose` 的退出码 `0` 表示没有错误或警告，`1` 表示发现诊断，`2` 表示执行失败。两个命令均支持 `--workspace` 指定工作区和 `--settings` 传入同一个 VS Code Profile 的用户设置文件。


## Project checks and reports

```sh
sophp check --changed
sophp check --staged --json
sophp check --changed --test
sophp compatibility --from 8.5 --to 7.2 --changed
sophp compatibility --from 7.2 --to 8.5 src/Service.php --json
sophp composer-changes --staged
sophp composer-changes --old-lock /old/composer.lock --new-lock /new/composer.lock --json
```

- **Verify PHP Changes** checks the configured formatter, SoPHP’s PHP syntax analysis, and semantic diagnostics. Each file reports passed, failed, skipped or execution error per step. A formatting difference or a diagnostic of severity warning or higher makes the check fail. Use `--test` with `--changed` to opt in to the affected projects’ installed PHPUnit/Pest suites.
- `--staged` supplies the same index blobs to formatting, syntax and semantic checks, including files deleted from disk after staging. Workspace settings, Composer metadata and dependency files outside the selected set are read from disk. The PHP CS Fixer intersection mode needs an existing file to verify scope against the project configuration. The report marks formatting as skipped when it cannot establish that the snapshot was checked.
- **Compare PHP Version Compatibility** compares the same source at the baseline and target versions using versioned syntax and built-in definitions. The editor also accepts the unsaved current buffer. Findings include unsupported syntax, newly unresolved built-in calls with complete indexes, and changed parameter diagnostics. Index limits appear in the report. Exit 1 indicates new findings.
- **Preview Composer Dependency Changes** reads the matching `composer.lock` and `composer.json` from HEAD and either the working tree (`--changed`) or the Git index (`--staged`). It lists version and source reference changes, production/development groups, direct dependencies, and PHP/extension requirements. When comparing two explicit lock files, each side uses its sibling `composer.json` if available. Branch aliases and version formats without a known numeric ordering are reported as changed. The command only reads Composer metadata.
- **Explain This Diagnostic** is available under Quick Fix for SoPHP’s argument, return and property type mismatches. The explanation shows the expected and inferred types and links to the expected contract and a directly resolved source call when available. Copy as Markdown to include the diagnostic code, location and evidence.

三个项目级命令都可在 VS Code 命令面板中运行。命令行支持 `--json`。语法或格式检查无法执行时，报告会给出原因。暂存区模式使用同一份 PHP 暂存内容进行检查，项目配置与外部依赖仍来自工作区。需要执行项目测试时，显式使用 `--changed --test`。
