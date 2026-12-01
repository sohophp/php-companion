# PHP 测试与命令行诊断

## 在 VS Code 运行 PHPUnit 或 Pest

在受信任的 PHP 工作区打开「测试」面板。SoPHP 按项目调用现有的 PHPUnit 或 Pest，读取 `phpunit.xml` 或 `phpunit.xml.dist`，并显示测试套件、文件和用例。可从测试面板或编辑器旁运行用例，打开失败位置，或使用 VS Code 的「重新运行失败的测试」。

工作区默认优先使用项目的 `vendor/bin/pest`，再尝试 `vendor/bin/phpunit`。通过 `phpCompanion.testing.framework` 可以显式选择框架。使用独立 PHAR 或不同配置时，在工作区设置中指定 `phpCompanion.testing.executable` 或 `phpCompanion.testing.configuration`。相对路径以项目根目录为准。测试使用 `phpCompanion.phpExecutablePath` 指定的运行时，或按项目配置选择本机 PHP。

测试发现会运行测试框架的列表命令，项目的引导文件和测试文件可能在此时加载。测试新增或移动后，可用「刷新测试」重新发现。默认配置支持工作区内多项目。各个项目仍需安装自己的测试依赖。

## 从 Codex 或 CI 调用

从 VS Code 工作区根目录运行同一个 SoPHP 安装包中的 `dist/sophp.js`。如果已将它绑定为 `sophp`，可直接使用下面的命令。

```sh
sophp test --list --json
sophp test --json
sophp test tests/CheckoutTest.php --filter testRejectsExpiredCart --json
sophp diagnose --json src/Checkout.php
```

`test` 透传框架退出码，`--json` 时把框架日志写到标准错误，标准输出仅包含 JSON。可用 `--project` 运行指定子项目的全部用例。命令行与测试面板共用测试配置、参数和结果解析。

`diagnose` 通过打包的 SoPHP 语言服务器分析已保存的 PHP 文件，沿用项目 PHP 版本、诊断开关和严重等级。JSON 包含诊断代码、严重等级与从 0 开始的行列号。默认在索引预算内分析项目，`indexComplete` 表示该文件所属项目的索引是否完整。仅需单文件和内建定义时可用 `--no-index`。另外指定 `--phpstan` 可显式调用项目已安装的 PHPStan，结果以 `PHPStan` 为来源保留在同一份报告里。两种来源可以产生各自的诊断。

`diagnose` 的退出码 `0` 表示没有错误或警告，`1` 表示发现诊断，`2` 表示执行失败。两个命令均支持 `--workspace` 指定工作区和 `--settings` 传入同一个 VS Code Profile 的用户设置文件。
