# PHP 测试与命令行诊断

## 在 VS Code 运行 PHPUnit 或 Pest

在受信任的 PHP 工作区打开「测试」面板。SoPHP 按项目调用现有的 PHPUnit 或 Pest，读取 `phpunit.xml` 或 `phpunit.xml.dist`，并显示测试套件、文件和用例。可从测试面板或编辑器旁运行用例，打开失败位置，或使用 VS Code 的「重新运行失败的测试」。

运行带数据提供器的用例后，可展开用例查看命名或数字数据集的结果，也可单独运行某个数据集。VS Code 的失败重跑沿用各失败项所在的项目及筛选条件。测试运行器只报告用例汇总时，面板在用例上显示结果。

断言报告提供期望值和实际值时，在失败消息中可查看 VS Code 原生差异视图。普通异常和缺少比较值的断言仍显示错误信息，可用时保留源码位置。

工作区优先从项目的 Composer 工具目录查找 `pest`，再尝试 `phpunit`。通过 `phpCompanion.testing.framework` 可以显式选择框架。使用独立 PHAR 或不同配置时，在工作区设置中指定 `phpCompanion.testing.executable` 或 `phpCompanion.testing.configuration`。相对路径以项目根目录为准。测试使用 `phpCompanion.phpExecutablePath` 指定的运行时，或按项目配置选择本机 PHP。

编辑器和 CLI 从当前项目的 `composer.json` 读取 `config.bin-dir` 来定位 PHPStan、PHPUnit 和 Pest。省略 `bin-dir` 时使用 `config.vendor-dir` 下的 `bin`，两项均省略时使用 `vendor/bin`。相对目录以当前 Composer 项目为准，显式设置的 `phpCompanion.testing.executable` 优先于自动查找。[Composer 目录配置](https://getcomposer.org/doc/06-config.md#vendor-dir)

Pest 4.7.8 的入口按默认的 `vendor/autoload.php` 加载依赖。使用该版本时，自定义 `bin-dir` 仍可保留默认的 `vendor-dir`。[Pest 4.7.8 入口](https://github.com/pestphp/pest/blob/v4.7.8/bin/pest)

测试发现会运行测试框架的列表命令，项目的引导文件和测试文件可能在此时加载。首次发现后，保存、新增、删除或移动测试文件会自动刷新受影响项目的测试列表，保留仍存在的用例及结果。项目配置变化时会重新发现工作区目录内的测试项目。也可用「刷新测试」主动刷新。各项目需要安装自己的测试依赖。

在「测试」面板对单个用例选择「调试测试」，或在用例内执行「在光标处调试测试」。需要安装 PHP Debug（`xdebug.php-debug`），并在该项目使用的 PHP CLI 中加载 Xdebug。SoPHP 会沿用正常运行时的测试框架、配置和用例筛选，无需为每个测试项目创建 `launch.json`。

在测试面板选择「运行并查看覆盖率」，SoPHP 使用同一个项目的测试选择、PHP 运行时和配置。请在 PHPUnit 或 Pest 中配置源文件覆盖率范围，并在该 PHP CLI 启用 Xdebug 或 PCOV。VS Code 的「测试覆盖率」视图显示文件汇总，打开文件时显示已执行和未执行的代码行。驱动、配置或测试运行器没有生成行覆盖率时，可在测试输出中查看原因。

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

### 在编辑器中使用项目工具

- 在项目文件中打开命令面板，执行 **SoPHP: 对当前项目运行 PHPStan**。SoPHP 使用项目的 PHP CLI 和已安装的 PHPStan，分析磁盘上已保存的文件。PHPStan 有配置时使用其分析路径。没有配置时使用 Composer 声明的源码路径、现有的 `src` 和 `app` 目录，以及当前项目内打开的 PHP 文件。
- 在「问题」面板中选择来源为 `PHPStan` 的条目可跳到对应文件和行。修复后再次运行可更新该项目的结果。分析失败或取消时保留上一次结果。
- 执行 VS Code 的 **任务: 运行任务**，选择 `SoPHP Composer` 下的脚本。任务在脚本所属项目运行，并把所选项目的 PHP 传给 Composer。Composer 的 `@php` 使用同一 PHP。可用 `phpCompanion.composer.executable` 指定 PHP 入口或 PHAR。留空时依次查找项目的 `composer.phar` 和 PATH 中的 Composer。
- 执行 **SoPHP: 查看 PHP 项目工具**，可查看项目的 PHP 目标版本、实际 PHP CLI，以及 Composer、PHPUnit/Pest 和 PHPStan 的路径。未安装的工具会标为「未找到」。没有活动项目文件时可从工作区选择项目。

[PHPStan 配置与分析路径](https://phpstan.org/config-reference) · [Composer 脚本](https://getcomposer.org/doc/articles/scripts.md)

### 检查 PHP 临时文件

在命令面板执行 **SoPHP: 新建 PHP 临时文件**。临时文件保存在当前 VS Code 配置文件的 SoPHP 存储目录。保存编辑后，可在其他窗口执行 **SoPHP: 打开 PHP 临时文件**，重新打开同一配置文件中的片段。

在临时文件中执行 **SoPHP: 检查 PHP 临时文件语法**。有多个项目时，可选项目 PHP 或本机默认 PHP；无项目时使用本机默认 PHP。检查读取当前编辑器文本，调用本地 PHP 的 `-l`，问题面板会标出语法错误所在行。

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

## 旧项目诊断基线

首次记录使用当前工作树中由 Git 管理的 PHP 文件。也可以加 `--changed` 或 `--staged`，只记录对应 Git 快照中选中的文件。目标文件须为新路径，便于先审核并替换已有基线。生成基线需要语法有效且项目索引完整的输入。

```sh
sophp check --write-baseline sophp-baseline.json
sophp check --changed --baseline sophp-baseline.json
sophp check --staged --baseline sophp-baseline.json --json
```

命令保留全部诊断，JSON 使用 `baseline: "existing"` 或 `baseline: "new"` 标记语义诊断。匹配依据包括工作区相对路径、目标 PHP 版本、诊断及对应源码行内容。行号移动和行首尾的空白变化可以匹配，修改对应代码行、切换 PHP 目标或提高诊断严重级别会重新报告。重复诊断按基线记录的次数匹配。索引不完整时，语义告警直接参与检查。语法、格式和测试分别按原有规则返回结果。
