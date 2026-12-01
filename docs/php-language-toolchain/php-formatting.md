# SoPHP PHP 格式化

SoPHP 与 Dev Pack 默认使用内置排版引擎，支持整份文档、选区和保存时格式化。默认样式 `phpstorm` 以真实 PhpStorm 样例为基准；已有工作区也可以选择 `baseline` 排版。内置模式跟随目标 PHP 版本，在独立线程中运行。

`phpstorm` 样式读取工作区中的 `.idea/codeStyles/Project.xml` 及适用于当前文件的 `.editorconfig`。支持缩进、行宽、类和方法大括号、空行、数组键对齐，以及字符串拼接、强制类型转换、联合和交集类型的空格选项。函数声明参数、函数和构造器调用参数、链式调用可分别设定换行策略。适用的 EditorConfig 规则优先于 PhpStorm XML。在 SoPHP 中显式指定的对应选项优先级最高。

## 沿用项目规则

已有 PHP CS Fixer 项目可以在受信任的工作区配置整文件规则引擎。

```json
{
  "phpCompanion.formatting.engine": "fixer",
  "phpCompanion.formatting.fixerPhpExecutable": "/usr/bin/php85",
  "[php]": {
    "editor.defaultFormatter": "sohophp.php-companion",
    "editor.formatOnSave": true
  }
}
```

Fixer 模式无需安装 Composer。SoPHP 依次选择 `phpCompanion.formatting.fixerExecutable` 显式指定的入口脚本、PHAR 或包装脚本，项目已有的 `vendor/bin/php-cs-fixer`，以及随安装包提供的 PHAR。随包 PHAR 在执行前校验 SHA-256，缺少该构建产物的源码环境才会尝试下载。项目以 `.php-cs-fixer.php` 或 `.php-cs-fixer.dist.php` 配置为准，也会查找旧版 `.php_cs` 配置。未配置时可使用 `fixerRules`，接受规则集字符串或规则对象。`fixerAllowRisky` 可覆盖危险规则许可。PHP 可执行文件的版本由规则引擎决定，与项目语法版本分别配置。

已存在的文件使用真实路径执行 dry-run。项目 Finder 和依赖文件名的规则也会应用到未保存的编辑内容。编辑器预览或修复期间磁盘文件保持原内容。新建但尚无磁盘路径的文件可通过标准输入格式化，项目 Finder 排除时可先保存一次。编辑器支持统一的 LF 或 CRLF 转换。单文件修复如果同时更改内容和换行符，会产生两步撤销。需要逐字应用编码或混合换行符规则时可使用命令行 `fix`。

使用随包附带的 Fixer 时，SoPHP 会从已有 PHP 可执行文件中选择兼容的版本。目标为 PHP 7.x 且项目 PHP 低于 7.4 时，会优先尝试找到 PHP 7.4，便于保留旧语法。设置 `fixerPhpExecutable` 或 CLI 的 `SOPHP_FIXER_PHP` 可以显式指定运行时。Fixer 模式也支持选区格式化，编辑器用整份缓冲区执行项目规则，只应用选区内的改动。

使用 VS Code 的 `editor.defaultFormatter` 和 `editor.formatOnSave` 设置默认格式化器及保存时格式化。可在 SoPHP 命令面板修复当前文件或预览差异，也可在资源管理器预览目录差异并确认应用。

在 Fixer 模式下，可将 `phpCompanion.formatting.fixerOnType` 设为 `[";", "}"]`，输入标点时只应用受影响范围内的修改。默认关闭。缓冲区版本、光标或活动编辑器发生变化时，异步结果会被丢弃。

`phpCompanion.formatting.fixerExclude` 接受相对于工作区根目录的 glob 排除规则。`phpCompanion.formatting.fixerPathMode` 默认取所选路径与项目 Finder 的交集。`phpCompanion.formatting.fixerFormatHtml` 控制修复 PHP 前是否排版混合文档的 HTML，默认关闭。混排遵守项目 Finder，保留 PHP 字符串、内联文字间隔，以及 `pre`、`textarea` 等元素中的内容。

## 命令行与 CI

在 VS Code 打开的工作区根目录运行 SoPHP 安装包里的 `dist/sophp.js`。Node.js 可直接执行此文件，也可安装稳定的 `sophp` 命令入口。见 [启动器安装](php-testing.md#从-codex-或-ci-调用)。传入本次改动的 PHP 文件路径，命令只检查或修改这些文件。

```sh
node "/path/to/sophp/dist/sophp.js" format --check --diff src/Foo.php
node "/path/to/sophp/dist/sophp.js" format --write src/Foo.php src/Bar.php
```

默认只检查。退出码 `0` 表示成功，`1` 表示检查发现格式差异，`2` 表示输入或格式化出错。可用 `--workspace DIR` 指定工作区文件夹，文件参数相对于命令运行目录。WSL 或 Remote 项目应在相同环境中运行命令，让 PHP 版本探测使用相同的运行时。

命令读取该工作区文件夹内的 `.vscode/settings.json`，支持 JSONC 和 `[php]` 覆盖。将共享规则放入项目设置、`.editorconfig` 或 PhpStorm 项目样式，可让 AI、CI 和 VS Code 的整文档格式化使用相同配置。需要复现个人 VS Code 设置时，通过 `--settings FILE` 传入相同 Profile 的设置文件。SoPHP 的整文档格式化采用配置的缩进，原生 PhpStorm 模式仍优先采用文件适用的项目样式。CLI 格式化磁盘上的 UTF-8 文件，编辑器格式化当前缓冲区。

`sophp format` 会根据 `phpCompanion.formatting.engine` 选择引擎。Fixer 模式会运行项目的 PHP CS Fixer 配置，请在信任的项目中使用。

### 直接调用 PHP CS Fixer

在项目根目录运行安装包里的 `phpFixerCli.js`。启动器向 PHP CS Fixer 透传参数和退出码，优先使用项目的 Composer 版本。可使用 `SOPHP_FIXER_PHP` 指定 PHP 路径，并使用 `SOPHP_FIXER_EXECUTABLE` 显式指定 PHP CS Fixer 脚本或 PHAR。

```sh
SOPHP_FIXER_PHP=php85 node <SoPHP安装目录>/dist/phpFixerCli.js check --diff
SOPHP_FIXER_PHP=php85 node <SoPHP安装目录>/dist/phpFixerCli.js fix
```

## 验收范围

- 比对 PHP CS Fixer 3.95.22 的引号、数组、未使用导入、Finder 排除和格式化存盘行为。
- [PhpStorm 对照样例](../../test/fixtures/php-format/phpstorm/README.md)覆盖数组、链式调用、属性、PHPDoc、分组导入和控制结构。格式化第二遍应无差异。
- 分别验证原生、项目配置、默认规则集、保存时格式化、撤销、错误恢复和打包后的 CLI 退出码。

## 当前验收记录

2026-12-01 在 WSL Linux 上验证本地候选 `0.4.17-dev.20261201.4`。

| 验证 | 结果 |
| --- | --- |
| SoPHP 项目规则 | 使用 PHP 8.5.9 和真实 PHP CS Fixer 3.95.22。整份文档应用三条规则，执行 Undo，修改缓冲区后保存触发规则，Finder 排除文件按原文保存 |
| 安装后的默认工具 | 安装八成员 Dev Pack 的真实 VS Code 1.140.0。PHP 默认格式化器为 SoPHP，命名参数及属性样例以 PhpStorm 内容存盘，文档格式化和撤销通过 |
| PhpStorm 默认排版 | PhpStorm 2026.3.0.1 的十份真实输出逐字匹配。90 个 PHP 测试文件的第二次格式化无新增变化 |
| CLI | 固定发行版下载及 SHA-256 校验通过，实际 `check --diff` 在有差异时返回 8，`fix` 写入预期内容 |
| 自动测试 | 153 项单元测试、2 项真实规则引擎集成测试、TypeScript 和改动范围的 ESLint 通过 |

同日在本地候选 `0.4.17-dev.20261201.5` 上继续验证。

| 验证 | 结果 |
| --- | --- |
| PhpStorm 项目样式 | 两份真实项目样式参考逐字匹配，包括 `.editorconfig` 覆盖 XML、嵌套目录样式、数组键对齐。新增一份真实参考验证空声明、多行参数对齐和参数属性 |
| PhpStorm 扩展对照 | 101 份测试文件中，94 份逐字匹配，4 份存在空白差异，3 份存在语法错误并由 SoPHP 跳过 |
| Linux VS Code 1.140.0 | 从 VSIX 解包运行。项目级原生样式、旧修复命令、旧 `onsave`、VS Code 保存格式化、换行转换、两步撤销和目录预览通过 |
| 原生 Windows VS Code 1.148.0 | 从 VSIX 解包运行。PHP 8.5.13 调用真实 PHP CS Fixer 3.95.22，经 `.bat` 修复未保存内容、按文件名应用规则、换行转换、两步撤销和旧默认格式化器的保存兼容通过 |
| 自动测试 | 156 项根目录单元测试、4 项真实规则引擎集成测试、TypeScript、改动范围的 ESLint、组件边界和公共接口检查通过 |

候选版 `0.4.17-dev.20261201.6` 随附 PHP CS Fixer 3.95.22 PHAR。在禁止下载且没有项目 Composer 版本的条件下，Linux 和原生 Windows VS Code 均验证了文档修复和保存格式化。Linux 同时验证了目录预览，CLI 的 `check --diff` 返回 8，`fix` 写入预期内容。包内 PHAR 与固定发行版的 SHA-256 相同。损坏 PHAR 的回归测试验证了在尝试下载或执行前报错。

候选版 `0.4.17-dev.20261201.8` 在隔离的 Linux VS Code 1.140.0 中与旧扩展 0.3.21 进行了同一份 [PHP/HTML 模板](../../test/fixtures/php-format/legacy-html/input.php) 的逐字对照。已验证保存格式化、Finder 排除、差异预览、撤销及显式关闭混排。输入分号和右大括号时，项目的单引号规则只修改触发范围内的内容，并在光标移开后丢弃等待中的结果。PhpStorm 风格的回归样例覆盖链首保留、长参数列表、布尔表达式和管道换行。

候选版 `0.4.17-dev.20261201.11` 与同一批 101 份测试文件重新对照，98 份可解析文件与 PhpStorm 2026.3.0.1 的默认输出逐字一致，第二次格式化均无差异。三份语法错误文件保留原输入。另有 [三组项目换行对照](../../test/fixtures/php-format/phpstorm/wrapping/) 验证 XML 与局部 EditorConfig 决定声明、调用、构造器和链式调用的换行。Linux 和原生 Windows VS Code 及 CLI 验证了从 PHP 7.2 项目自动选择 PHP 7.4，修复包含旧标识符的文件。Linux 还验证了选区修复与撤销、旧文件预览与直接修复命令、从资源管理器菜单预览并确认目录修改后落盘，以及加载全部八个成员的 Dev Pack 使用 SoPHP 完成默认格式化。167 项根目录单元测试和 4 项真实规则引擎集成测试通过。

## 使用边界

- Windows 批处理包装脚本可接收常规路径和参数。涉及命令解释器变量或 JSON 规则对象时，项目配置文件或 PHP 入口可以保持参数原样。
- 只有 PHP 7.2 或 7.3 的环境可使用原生排版。执行随包附带的 Fixer 仍需符合其要求的 PHP 运行时。
