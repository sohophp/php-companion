# SoPHP 日常开发组合方案

2026-10-21 后续：[现有 Alpha Profile 已授权更新](reports/profile-cb14-update-2026-10-21.md)，WSL 安装 Core 现为 `4a71f296…`，旧包已备份。需重载窗口后再记录实际加载版本；以下 `5095cf15…` 安装描述属于更新前快照。

2026-10-21：本轮固定 cb14ce44 / Core `4a71f296…`，来源核对已通过，日常 WSL 安装仍为 `5095cf15…`，不能互授资格。用户无本轮人工窗口，按**待人工验收**收口；下次直接使用[本候选六步与两小时交接表](alpha-human-acceptance-2026-10-21.md)。下方安装摘要和“当前”描述均保留各自历史日期。

2026-10-20：当前Alpha的YAML2.0.0、PHP Debug1.40.2已通过[Linux/VS Code1.142隔离完整组合](reports/current-alpha-profile-2026-10-20.md)，包含真实断点、任务及50/30轮反馈。日常Profile未改，真人窗口重载与实际项目验收仍待记录。


2026-10-14：近期按[稳定性优先计划](stability-first-delivery.md#近期执行顺序先精再扩)执行，新增组合成员和功能暂缓。下方版本、安装及候选描述保留对应历史快照；本机当前安装与本地候选的区别见[真人 WSL 验收记录](#真人-wsl-验收记录)。

2026-09-27 当前公开版本为 [SoPHP 0.4.12](https://github.com/sohophp/php-companion/releases/tag/v0.4.12)：Core、Symfony、Open Source Pack 同批三份 VSIX 已通过发布门禁，Marketplace 公开查询现已显示三份 0.4.12。真实 WSL Remote 安装和长时间使用仍待验。[当前 Pack 整理与 SoPHP 开发顺序](reports/open-source-pack-current-priority-2026-09-27.md)是执行入口；下文的旧候选号是历史验证记录。

更新：2026-09-25。目标是先用 SoPHP 与成熟扩展组成**可开始使用的 PHP 开发环境**，再根据实际缺口逐项改进；[R4 的 PhpStorm 式最终目标](releases.md)保持不变。本方案的“可使用”只适用于已验证的功能和环境，不等于 P0–P9 或 F01–F14 最终验收完成。

当前 [Open Source Pack](../../packages/php-companion-extension-pack/package.json)为 **10 项**（Core、Symfony、8 个外部扩展）。原版 PHPUnit & Pest Test Explorer 3.9.40 在完整组合中因测试文件 Rename 读取旧路径，已从默认清单移出；PHPUnit/Pest 默认由项目 CLI 执行。详见[原版复核](reports/open-source-pack-c3-original-recheck-2026-09-25.md)。下文的 11 项记录是历史阶段证据；当前能力所有者、候选及 Core 顺序以[执行入口](reports/open-source-pack-current-priority-2026-09-27.md)为准。

此前组合复核发现，`recca0120.vscode-phpunit` 3.9.40 在已配置测试项目的文件事件与 Rename 交错中，间歇性读取旧路径并抛出未处理错误；一次单独重跑通过，不能据此判定稳定。见[Composer 生成快照与 Pack 复核](reports/c3-generation-composer-snapshot-2026-09-25.md)。这一阶段的判断已由上面的默认清单决定取代。

[三项隔离与完整 Pack 对照](reports/open-source-pack-phpunit-isolation-2026-09-25.md)随后运行了 PHPUnit 单独、Core + PHPUnit，以及 Core + Symfony + PHPUnit 的创建/删除和 Rename 序列，均未复现异常；完整 Pack 先前的失败仍有效。下一步按相同序列分批加入其它成员查交互，不能把三项组合通过解释为完整 Pack 通过。

再将全部外部成员同时加入、但不加载 Pack 元数据，同一序列复现了两次 PHPUnit 旧路径异常；PHP 相关工具半组与 Twig/YAML/XML/Apache 半组各单次通过。这个阶段的证据指向组合负载或事件时序风险。原版 3.9.40 的完整组合门禁保持失败，测试扩展仍列为使用边界与替代 Provider 评估项。

[上游源码隔离补丁评估](reports/phpunit-enoent-patch-evaluation-2026-09-25.md)把故障定位到 PHPUnit 扩展读取已 Rename 或删除的旧测试文件。补丁构建在全部外部成员组合下连续三次通过，并在完整 11 项 Pack 源码宿主单次通过相同 C3 序列。补丁尚未进入 Marketplace 或当前 Pack 候选；日常使用仍按原版 3.9.40 的组合风险处理。

[单个补丁 VSIX 的隔离安装](reports/phpunit-enoent-installed-vsix-2026-09-25.md)又通过了当时完整 Pack C3 及 PHPUnit 实际运行 Profile，安装后的入口字节与构建产物一致。这个同 ID 本地包仅是可追溯评估产物；当前源码 Pack 已移出原版测试扩展，不因本地补丁通过而改变默认清单。

受影响项目的具体回退操作已写入 [Open Source Pack README](../../packages/php-companion-extension-pack/README.md)：只在该工作区禁用测试扩展，使用项目根目录的 `./vendor/bin/phpunit` 或 `./vendor/bin/pest` 运行测试。2026-09-25 复核时，Marketplace 仍提供原版 3.9.40；[上游修复说明草稿](patches/vscode-phpunit-enoent-upstream-draft.md)已备好，但尚未提交给上游，也未改变默认成员。

## 安装入口与能力所有者

[Open Source Pack](../../packages/php-companion-extension-pack/package.json) 是当前唯一维护的组合安装入口。当前源码清单为 **SoPHP Core、SoPHP Symfony 和 8 个外部扩展**；格式化、调试、Twig、YAML、XML、PHPDoc 生成各有明确所有者，测试默认归项目 CLI。Pack 的 `extensionPack` 只声明扩展 ID，不锁定 Marketplace 上的成员版本；安装成功也不等于运行时组合已验收。0.4.12 可从同一 GitHub Release 下载三份 VSIX；也可从 Marketplace 安装，并应记录摘要。旧版 Recommended Pack 与当前包曾有相同清单；已有用户可卸载旧 Pack，再安装 Open Source Pack，并核对成员扩展。

当前 0.4.12 三份 VSIX 可从[同一 GitHub Release](https://github.com/sohophp/php-companion/releases/tag/v0.4.12)取得；外部成员的实际版本仍以安装环境为准。[较早私有候选记录](reports/open-source-pack-047-postfreeze-alpha-2026-09-27.md)仅用于复现当时的组合。

当前成员清单可直接在 [Pack manifest](../../packages/php-companion-extension-pack/package.json) 核对：`sohophp.php-companion`、`sohophp.php-companion-symfony`、`sohophp.twig-plus`、`redhat.vscode-yaml`、`redhat.vscode-xml`、`xdebug.php-debug`、`junstyle.php-cs-fixer`、`EditorConfig.EditorConfig`、`eiminsasete.apacheconf-snippets`、`neilbrayfield.php-docblocker`。Apache Conf Snippets 依赖的 Apache 语法扩展由其自身安装。冻结试用版本记录在 [Profile 清单](../../test/extension/open-source-profile.extensions.json)；该文件用于复核，不会锁住 Pack 安装时的 Marketplace 版本。

| 日常任务 | 当前所有者 | 进入首批使用的条件 |
| --- | --- | --- |
| PHP 补全、类型、Hover、参数提示、导航、诊断与受限重构 | SoPHP Core | 一个工作区只启用一个通用 PHP 语言服务；按已声明支持范围使用，危险重构先看完整预览 |
| Symfony 服务、路由、Controller 的可证明上下文 | SoPHP Symfony | 与 Core 同候选；只对已证明的框架事实返回结果，动态配置保持显式边界 |
| Twig 编辑、格式化及模板语言服务 | TwigPlus | Twig 的通用功能由 TwigPlus 独占，SoPHP 只通过已定义的互操作契约提供 PHP 上下文 |
| YAML / XML | Red Hat YAML / Red Hat XML | 语法、schema、格式化由各自扩展负责；Symfony 扩展只贡献框架上下文 |
| JSON、HTML、CSS、JavaScript、TypeScript | VS Code 内建语言服务 | 不另装重复的基础语言服务器；PHP 混合文件另行检验 |
| Git、终端与 Composer 命令 | VS Code 内建 Git/终端及项目 Composer CLI | 依赖安装和脚本继续由项目自身管理，SoPHP 读取 Composer 事实，不另造包管理器 |
| PHP 格式化 | PHP CS Fixer VS Code 扩展 | 只选它作为 PHP 默认 formatter，使用兼容目标 PHP 的项目级 fixer；避免两个保存时格式化入口 |
| PHPDoc 注释生成与标签补全 | PHP DocBlocker | 只负责写注释；SoPHP 负责解析生成的 PHPDoc 类型。PHP 7.2/8.5 的隔离 Profile 已验证常用函数与 `@param` 生成 |
| 调试、测试 | PHP Debug + 项目 PHPUnit/Pest CLI | 项目已配置相应 Xdebug、PHPUnit/Pest；执行 PHP 路径、工作目录及 Remote 映射须正确 |
| 编辑约定、Apache 配置 | EditorConfig + Apache Conf Snippets | 保留现有 Pack 成员；Apache 配置语法由其依赖扩展提供 |

`recca0120.vscode-phpunit` 不由当前源码 Pack 自动安装；已单独安装原版的工作区若遇到旧路径错误，可单独禁用它，其余 Pack 成员仍可用于 PHP 编辑。该测试扩展的[官方入门步骤](https://marketplace.visualstudio.com/items?itemName=recca0120.vscode-phpunit)以 `phpunit.xml` 或 `phpunit.xml.dist` 为入口；原版 3.9.40 在无配置和已配置项目的完整组合文件事件中均出现过[旧路径读取异常](reports/open-source-pack-phpunit-isolation-2026-09-25.md)。

以上是当前 Pack 已声明的组合，具体来源和限制见[外部工具集成](integrations.md)。Pack 无法固定外部扩展的 Marketplace 版本；成员升级后仍要重跑组合门禁。0.4.12 有跨平台自动门禁，真实 WSL Remote 与长期使用仍需单独验收。后续源码修复不会自动进入已经安装的 0.4.12。

### Open Source Pack 整理结果

| 处理 | 扩展或能力 | 当前依据与使用边界 |
| --- | --- | --- |
| 保留在 Pack | SoPHP Core、SoPHP Symfony、TwigPlus、Red Hat YAML/XML | 组成 PHP 与框架/模板/配置的编辑链；Core 与 Symfony 使用兼容版本，Marketplace 安装后仍需核对实际宿主和操作结果 |
| 保留在 Pack | PHP Debug | 已有隔离 Linux 组合运行证据；实际项目须提供可用的 PHP、Xdebug 和路径映射 |
| 默认移出，保留可选评估 | PHPUnit & Pest Test Explorer | 原版 3.9.40 的旧路径错误在已配置项目复现；当前测试由项目 CLI 执行，修复版须重过组合门禁 |
| 保留在 Pack | PHP CS Fixer、EditorConfig | 格式化与项目编辑约定各有一个所有者；PHP CS Fixer 扩展自带 PHAR 曾在 PHP 8.5 被拒绝，须使用与目标 PHP 兼容的项目级 fixer |
| 保留在 Pack | Apache Conf Snippets | 用户要求的 Apache 配置片段；其 `mrmlnc.vscode-apache` 依赖由扩展自身声明，Pack 不重复列入 |
| 保留在 Pack | PHP DocBlocker | [完整成员 Profile 的 PHP 7.2/8.5 宿主门禁](reports/php-docblocker-composition-2026-09-24.md)中 `/**` 生成项和 `@param` 标签各只有一个；生成注释由 SoPHP 解析，超出已测语法的结果继续观察 |
| 单独试用 | 项目自选 PHPStan | 需要项目分析配置和兼容运行时；暂不自动安装 |
| 不纳入 | 额外通用 PHP Language Server、Symfony Language Tools | 前者会造成 PHP 能力所有者冲突；后者已有普通 PHP Rename 冲突证据 |

这份整理对应当前 10 项 `extensionPack` 清单；它是已选工具的安装入口，不表示每个成员在所有 PHP 版本、系统和 Remote 环境都已通过最终验收。成员版本及其依赖以 [Profile 清单](../../test/extension/open-source-profile.extensions.json)和下一次候选冻结记录为准。

SoPHP Core 与 Open Source Pack 现在都把 VS Code 内建 `php.suggest.basic` 默认设为 `false`。VS Code 内建 PHP Language Features 原本也提供 Completion、Hover 和参数提示；关闭基础提示后，这三项默认由 SoPHP 负责，隔离 Core 宿主中的 `abs` 函数补全只出现一次。PHP 的 `editor.wordBasedSuggestions` 默认设为 `off`，由 SoPHP 按当前作用域补全参数、已赋值和解构绑定的局部变量、函数内 `global` / `static` 名字、`foreach` 键和值、闭包显式捕获和箭头函数自动捕获的变量、可用的 `$this` 以及常见超全局变量；这样同一文件其它函数里的局部变量不会作为普通单词混入建议。[变量作用域记录](reports/c1-scoped-variable-completion-2026-09-26.md)、[闭包和循环补充范围](reports/c1-scoped-foreach-and-this-completion-2026-09-26.md)、[解构补充范围](reports/c1-destructured-variable-completion-2026-09-26.md)及[声明补充范围](reports/c1-global-static-local-completion-2026-09-26.md)包含复现与源码宿主结果。若明确关闭 SoPHP 语言服务器、又希望改用 VS Code 内建 PHP 提示，可在用户或工作区设置显式指定 `"php.suggest.basic": true` 及适合自己的 PHP 单词建议范围。这些默认设置可被用户配置覆盖；同版本完整 Pack 的实际安装仍须在候选门禁复核。

SoPHP Core 与 Pack 还默认把 PHP 加入 `emmet.excludeLanguages`，避免在 PHP 语句中混入 `nav`、`noframes` 等 HTML 缩写；SoPHP 按顶层、类成员、语句、表达式和目标 PHP 版本提供匹配的关键字补全，覆盖真实输入中的 `n → new`、`func → function`、`retu → return`。代价是 `.php` 文件内的 HTML 区域也不再自动提供 Emmet 建议；需要此功能时可在个人设置中显式恢复 `"emmet.excludeLanguages": ["markdown"]`。独立 HTML/Twig 文件不在该排除范围。[真实输入复现与宿主验证](reports/c1-new-keyword-php-emmet-2026-09-28.md)、[上下文关键字补全范围](reports/c1-contextual-keyword-completion-2026-09-28.md)。

## 可选增强：先隔离验证，再决定是否纳入 Pack

| 候选 | 可提供的增益 | 准入检查 |
| --- | --- | --- |
| [PHPUnit Runner 0.2.0](https://marketplace.visualstudio.com/items?itemName=AOSSoftware.aos-phpunit) | 可选的原生 PHPUnit 测试视图和编辑器内运行 | 已在隔离 Linux 的完整 Pack 中通过实际 PHPUnit 12 运行、测试文件 Rename 与 Undo/Redo；Pest、真实 WSL Remote 和持续使用仍待验，默认继续用项目 CLI。见[组合记录](reports/open-source-pack-test-provider-candidates-2026-09-25.md) |
| [PHPStan 扩展](https://marketplace.visualstudio.com/items?itemName=swordev.phpstan)及项目 PHPStan | 项目选择的更深静态分析诊断 | 仅在项目已有兼容的 PHPStan 配置与运行时、用户明确选择时启用；核查重复诊断、自动运行耗时及关闭后的恢复。暂不作为默认 Pack 成员 |

其他候选也走同一门禁：明确能补哪段工作流、许可与维护、PHP/VS Code/WSL 兼容性、唯一能力所有者、自动和真实操作证据、失败后的回退。Symfony Language Tools 0.20.1/0.20.2 已在普通 PHP Rename 中发生 Provider 冲突，目前不进入受支持组合；不能因为它能补部分路由能力就绕过冲突结果。

PHP DocBlocker 已通过 PHP 7.2/8.5 的隔离完整成员 Profile 门禁，当前 `21977ee1` 私有候选包含它；用户机器已安装的旧 0.4.5 不会自动获得该成员。PHPStan 更适合作为显式启用的项目分析入口。数据库管理、容器和 HTTP 客户端可由用户按项目选择，不作为通用 PHP 编码闭环的默认依赖；没有通过组合门禁的候选不写成“稳定成员”。

## 从安装到日常使用

1. **选版本与 Profile。** 对当前已安装的 0.4.5，只使用其已声明的 R1 范围；评估当前源码的新功能时，冻结单一候选并记录 Core/Symfony/Pack 的版本与摘要。在干净 VS Code Profile 中安装 Open Source Pack。私有候选的安装和预检步骤见[Alpha 试用说明](alpha-candidate.md)。
2. **确认运行位置和 PHP 校验器。** 在 Windows+WSL Remote、SSH 或容器中，检查 SoPHP、Symfony、formatter 和 PHP Debug 运行于能访问项目 PHP 与 Composer 的 Extension Host；PHP CLI、fixer、测试命令和路径映射使用该环境的实际路径。内建 PHP 校验默认启用，`php.validate.executablePath` 应指向同一目标 PHP；多根 `.code-workspace` 须在工作区级 `settings` 指定，且内建校验一次只使用一个 PHP 可执行文件，混合 PHP 版本的根目录应分开工作区验证。仅本地安装成功不足以证明 Remote 可用。
3. **确认唯一所有者。** 禁用其它通用 PHP LS；PHP 只由 SoPHP 返回通用补全、Definition、Rename 与诊断。PHP 格式化只由 PHP CS Fixer 提供，Twig 只由 TwigPlus 提供；YAML/XML 的通用语言功能归 Red Hat 扩展。可选静态分析诊断单独标明来源。
4. **用独立 Composer 项目完成日常闭环。** 打开项目和 vendor → 输入并修改尚未保存的 PHP → 补全、Hover、参数提示、定义、实现、引用 → import/生成 → 预览一次受支持 Rename 并撤销 → 编辑 Twig 与 YAML/XML → 格式化 → 运行及调试测试。记录每步的扩展版本、结果、等待、重复 Provider 和失败提示。业务项目只做只读复核，不为编辑器验收修改其代码。
5. **开始受限试用。** 上述闭环通过且已知限制可见时，可用该候选进行日常开发并持续报告问题。动态或歧义 PHP、工作区外公开 API、未完成索引及跨语言编辑按当前支持清单处理；不把候选称为已达到 R4。发现回归时按候选摘要退回上一已验证版本或关闭对应可选增强，保留问题输入与日志。

自动测试和独立示例项目的改进**不等待人工试用**；需要实际 VS Code 操作才能证明的体验、Extension Host 归属及持续使用记录仍是组合资格和 R4 的验收内容。日常源码增量不打包三份 VSIX；仅在冻结新组合候选或真实宿主门禁需要时构建对应产物。

### 真人 WSL 验收记录

2026-10-20 后续执行：已将Symfony安装与同次CI候选统一；Core/Symfony/Pack共39个包内文件核对一致，Core为`5095cf15…`。Alpha Profile其余14个扩展条目保持。详见[候选及安装终态](reports/stable-candidate-1f096ff1-2026-10-20.md)。这只证明安装状态，窗口重载和下方真人六步操作仍未验证；下述8219及更早安装值保留为各次历史快照。

2026-10-20 只读复核：本地候选 `dist/language-server.js` 仍为 `8219f6c6f816422e36ac0f4543aaefb2ee04cdb8337bbcdb37c8bc5aa3d14bea`；下述 WSL 安装路径中的文件现为 `5095cf1541e5fdbe8d72277987358676e21382bcdcc2f6429700e3aadafe7e8c`。下方 `5c231542…` 为2026-10-14历史值，不能当作当前安装摘要。两者仍不同，本次未核对窗口实际加载构建，也未执行真人操作验收。收口顺序见[统一计划](stability-first-delivery.md#稳定版评估与收口清单)。

2026-10-14 的[历史只读安装核对](../../.vscode-test/final-default-2026-10-14/installed-profile-readonly.json)确认 `PHP Companion Alpha`（Profile `5db630d7`）清单中的 Core、Symfony、Open Source Pack 均为 `0.4.13`。该记录中的本地候选为 `f60765a40ed94dbe9a85d9692203af9c986c971ba3c834108b1ef1d8abc93375`，保留为历史快照。

本轮重新读取文件确认：当前本地 Core 候选 `dist/language-server.js` 摘要为 `8219f6c6f816422e36ac0f4543aaefb2ee04cdb8337bbcdb37c8bc5aa3d14bea`；WSL 已安装的 `/home/jason/.vscode-server/extensions/sohophp.php-companion-0.4.13/dist/language-server.js` 仍为 `5c23154249f54545b4d04356a05eb82f5bea51698fe91a945acc2e4ee1527e60`。版本号相同、构建不同；安装目录核对不能证明窗口实际加载了哪一个构建。当前候选的[本地包核对](reports/8219-local-vsix-2026-10-14.md)已通过，真人窗口验收仍未执行。

验收结果必须注明实际加载的构建。已安装正式版的操作结果用于正式版日常资格；本地8219及历史f607的自动化结果分别保留，不能据相同版本号互相转移资格。本轮核对没有修改安装或 Profile。

在独立 Composer 示例项目或业务项目的隔离副本中依次执行下表，逐项填写“通过 / 失败 / 未执行”。保存和重构操作留在副本，原业务项目只读。

| 顺序 | 操作 | 记录与通过依据 |
| --- | --- | --- |
| 1 | 选择上述 Profile，执行 `Developer: Reload Window`，确认窗口连接预期 WSL | VS Code 版本、WSL 环境、Profile 名称、Core/Symfony/Pack 版本及加载构建；确认扩展运行位置 |
| 2 | 打开示例项目，检查 PHP 语言服务和默认格式化器的所有者 | 同一 PHP 文件只有预期语言服务；PHP CLI 和工具路径属于该 WSL 环境 |
| 3 | 修改未保存的 PHP，触发成员补全、Hover、参数提示、定义与引用；再切换成员类型 | 返回内容、目标位置和诊断对应最新缓冲区；记录明显等待、旧结果或重复列表 |
| 4 | 保存，再做一次 Undo 和 Redo | 文本、光标、dirty 状态及磁盘内容符合每步操作；保存前后的导航仍正确 |
| 5 | 在已支持场景预览 Rename，分别取消和应用，再 Undo/Redo | 取消不改文件；应用范围与预览相符；撤销重做完整恢复；涉及创建文件的限制单独记录 |
| 6 | 重载窗口并重新打开项目，重复补全与导航 | 首次结果可用、目标正确；记录等待与错误，不以重载后最终出现结果代替首次等待记录 |

可直接用以下格式返回结果，无需先整理长报告：

```text
环境：VS Code / WSL / PHP / Profile
加载构建：Core、Symfony、Pack 的版本及可核对摘要
步骤 1–6：逐项通过、失败或未执行
失败复现：文件或最小代码、具体操作、预期结果、实际结果
等待表现：发生步骤、持续时间；是否卡住或返回旧结果
```

这条操作链补真人 WSL 日常证据；不替代原性能预算、全版本/平台矩阵、多小时会话或 R4 全部最终检查。缺少实际操作结果时，真人验收保持未执行。

## 当前整理结论与进入 Core 的顺序

Pack 的成员和默认设置已与 [manifest 单元检查](../../test/unit/extension-pack.test.ts)及冻结 Profile 清单对齐；Apache Conf Snippets 和 PHP DocBlocker 已纳入，Recommended Pack 不再维护。已移出组合的 Symfony Language Tools 设置也从 Pack 默认值和组合测试中清除，见[本轮整理记录](reports/open-source-pack-core-start-2026-09-24.md)。PHPStan 保持可选。[同批私有 Alpha 候选 21977ee1](reports/alpha-21977ee1-packaged-profile-2026-09-25.md)包含当前 10 项 Pack 清单并通过隔离 Linux 安装宿主；候选冻结后完成的 Core 改动仍只在源码和源码宿主中，须待下一次候选冻结才能进行安装验收。WSL Remote、跨平台及持续使用门槛仍开放。

当前 10 项源码组合的 C3 宿主已通过（`/tmp/sophp-c3-pack-10-configured-20260925.log`，退出码 0）：在不含 PHPUnit 扩展的冻结外部目录、独立临时 Composer 项目和隔离 VS Code Profile 中加载 Core、Symfony、Pack 源码，无需生成 VSIX。日常组合源码宿主也通过（`/tmp/sophp-pack-10-source-cli-config-20260925.log`，退出码 0），实际执行项目 PHPUnit CLI，并检查格式化、Twig/YAML/XML 与调试入口。这些自动门禁仍不能替代下一次候选的 VSIX 安装和 WSL Remote 验收。

此前 11 项组合曾通过[带明确 PHPUnit 测试目录的 C3 源码宿主门禁](reports/open-source-pack-c3-profile-2026-09-24.md)，但[同日原版复核](reports/open-source-pack-c3-original-recheck-2026-09-25.md)也在已配置项目复现旧路径错误。准确限定测试套件是运行测试的条件，不能证明原版在文件操作时稳定。当前 10 项默认组合把测试视图排除在外，项目 CLI 仍可运行 PHPUnit/Pest。

| 层次 | 当前可核对的结果 | 下一道门槛 |
| --- | --- | --- |
| Pack 源码 | 10 项清单；Core、Symfony、8 个外部扩展；manifest 定向检查 4/4 通过 | 保持单一 PHP 语言服务和 formatter 所有权 |
| 公开 0.4.12 | Core、Symfony、Pack 的标签构建和三平台自动矩阵通过；[发布报告](reports/sophp-0412-release-gate-2026-09-27.md)记录门禁和限制 | 真实 WSL Remote、实际安装宿主及长期使用 |
| 已冻结 0.4.5 私有候选 `21977ee1` | Core、Symfony、Pack 三份 VSIX 及 8 个外部成员（包括 PHP DocBlocker）完成隔离 Linux 组合门禁 | 尚未进入该候选的 Core 源码改动和真实 WSL Remote 仍需验收 |
| 当前源码成员组合 | PHP DocBlocker 的 PHP 7.2/8.5 原 11 项 Profile 已单独通过；[原 11 项 Pack 的 C2 编辑链](reports/open-source-pack-c2-local-feedback-2026-09-24.md)在隔离宿主完成 10 轮未保存切换 | 后续 Core 改动进入新候选时重跑组合门禁，并复核实际安装和 Extension Host |
| 更广的日常使用 | 独立 Composer 项目的编码、格式化、测试和调试有自动宿主证据；Windows/macOS 自动矩阵已通过 | WSL Remote、较长真实使用及项目工具路径仍需验收 |

因此可从 0.4.12 开始在已声明的支持范围内使用，并把发现的问题交给 Core 或对应的外部扩展所有者；自动门禁不能代替 WSL Remote 的实际 Extension Host 归属和长期人工编辑验收。下一次只在组合候选冻结时打包 Core、Symfony、Pack，不因每项 Core 修复重复打包。

Core 当前按 [Pack 整理与 Core 起点](reports/open-source-pack-next-core-2026-09-25.md)复核独立 Composer 项目的 C1/C2 日常编辑链，并收口 C3 高频编辑的可复现缺口。类型生成改用预先准备文件的移动编辑后，已在本机 Linux 源码宿主通过一次 Undo/Redo；移动失败时的创建回退路径、临时文件过期清理、真实 Remote 和跨平台仍开放，见[生成文件验证报告](reports/c3-type-generation-staged-redo-2026-09-25.md)。C1 已有未保存编辑、不同 Composer 根、真实 vendor、10k 文件和六项编辑查询的自动及隔离宿主证据；真实 Remote 和跨平台结果进入 C4 验收，R4 最终目标保持开放。

独立 Composer path repository 的[双路径打开回归](reports/c2-dual-path-open-2026-09-24.md)现规定冲突时最近编辑的缓冲区拥有跨文件项目事实，并向用户说明歧义。默认 `onDemand` 的[可证明跨文件参数诊断](reports/c2-ondemand-psr4-literal-diagnostics-2026-09-24.md)已覆盖唯一 PSR-4 类方法、直接或稳定局部标量字面量，以及直接或稳定局部赋值的原生标量方法返回；未保存声明、使用方编辑及 watcher 的诊断往返已有真实 stdio 证据，隔离 VS Code 宿主也观察到诊断撤销和恢复。[局部值 Hover](reports/c2-local-value-hover-2026-09-24.md)补齐了同一类型事实的显示，[完整 Pack 源码组合](reports/open-source-pack-c2-local-feedback-2026-09-24.md)的 10 轮未保存切换也未出现旧 Hover 或旧诊断。复杂控制流、动态返回和仅 PHPDoc 声明的跨文件返回仍保持保守。下一步在更大的独立 Composer 项目观察等待与长期稳定性，并继续核对数组、联合类型的跨能力反馈。人工使用反馈可以并行进入，不阻塞这些独立测试。

### 下一次执行顺序

1. **固定 Pack 的职责与清单。** 当前源码为 10 项：Core、Symfony 和 8 个外部扩展；外部扩展分别负责 Twig、YAML、XML、调试、格式化、EditorConfig、Apache 配置和 PHPDoc 注释生成，测试由项目 CLI 负责。PHPStan 仅供项目自选。保持一个通用 PHP 语言服务和一个 PHP 默认格式化器；成员版本变化时重新检查冲突，不按 Core 每次提交重新打包。
2. **先补 C1/C2 的开放证据。** 当前 10 项 Pack 已在独立 Composer 项目和真实 vendor/约 10k 文件夹具完成[200 轮标量和 30 轮联合形状反馈](reports/open-source-pack-10-real-vendor-c2-2026-09-25.md)；接下来定位完整组合后首次合成 Hover 的等待，再检查取消、关闭与 watcher 重叠时的旧结果。优先修复可复现的错误诊断、旧结果和明显卡顿；实际 Remote 与数小时使用另行验收。
3. **继续 C3 剩余编辑阻断项。** Rename、导入和 Safe Move 的预览及并发磁盘变动已有受控宿主证据；类型生成已有[预览、取消、应用和一次 Undo 的宿主证据](reports/c3-type-generation-preview-2026-09-24.md)。[最小资源编辑探针](reports/c3-type-generation-undo-redo-probe-2026-09-24.md)确认文件创建的 Redo 尚未恢复；找到可验证的 VS Code 文件资源撤销/重做路径后继续修复，不能把未通过的生成流程标为 C3 完成。
4. **冻结组合候选后进入 C4 门禁。** 只有组合成员或候选需要交付时，才固定外部版本、生成同批 Core/Symfony/Pack VSIX 并核对摘要、安装与 Extension Host；再验证 WSL Remote、跨平台、PHP 版本矩阵和持续使用。R4 的整体体验目标保持开放。

## 与 R2–R4 的关系

- **当前可用组合**先让 PHP 编码、Twig/YAML/XML、格式化、测试和调试形成闭环；它有明确支持范围与限制，不等于完整 PhpStorm。
- **R2** 优先修复这套组合暴露的通用 PHP 类型、导航和诊断缺口，同时评估外部工具是否能更快补足独立能力。
- **R3** 逐项完善安全重构与框架体验；接管某个外部能力前，先比较相同操作输入、准确性、等待与回退，验证更好后才切换默认所有者。稳定外部扩展可以长期保留。
- **R4** 仍按[最终验收](acceptance.md)完成所有承诺的工作流、版本/系统/Remote 矩阵和长时间使用。R4 衡量整体 PHP 开发体验，不要求所有组成部分都由 SoPHP 自研。
