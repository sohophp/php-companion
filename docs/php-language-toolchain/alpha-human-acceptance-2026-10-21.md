# cb14 Alpha 真人 Windows / WSL 验收交接

本轮用户明确没有人工窗口，以下全部为**待执行步骤**，不是通过记录。完成记录前保持“待人工验收”。对应[短期收口报告](reports/short-term-closeout-2026-10-21.md)。

后续已按用户授权更新现有 **PHP Companion Alpha**（`5db630d7`）的 WSL 三包，39 个产品文件核对通过，[原包和设置已备份](reports/profile-cb14-update-2026-10-21.md)。现在无需重复安装；选择该 Profile、连接 WSL 后，从 **Developer: Reload Window** 开始验收。下文独立 Profile 安装说明保留给全新验收环境。

## 固定候选与安装

- 源码：`cb14ce44287f2d8092ef57240a670d38293dfcfc`，分支 `work/stable-chain-signature-20261020`。
- 交付目录：`/var/www/node/php-companion-chain-signature-20261020/artifacts/php-companion-delivery-cb14ce44`。
- 三包文件：`php-companion-0.4.13.vsix`、`php-companion-symfony-0.4.13.vsix`、`php-companion-open-source-pack-0.4.13.vsix`。完整摘要见[机器清单](reports/short-term-closeout-2026-10-21.json)的 `packages`。
- Core 的 `dist/language-server.js` 必须为 `4a71f296580820ebcf68e5e0dd88b3eb3a68108fef145e740582e9ca2ca424f4`。同为 0.4.13 的其它构建不计本候选结果。

先记录原 Profile 名称，在 VS Code 创建独立验收 Profile；在 Windows 客户端连接 `WSL: RockyLinux8`，用实际业务项目的隔离副本进行保存和重构。核对目录内 `SHA256SUMS` 后，依次从 VSIX 安装三包，确认 Core、Symfony 及需要访问 PHP 工具的扩展安装在 WSL 端，随后重载窗口。保留原 Profile 和业务项目未提交修改。

本候选的外部受测版本以交付目录 `evidence/tested-external-extension-versions.json` 为准：TwigPlus 1.3.8、EditorConfig 0.18.2、Apache Conf Snippets 1.4.0、Apache Conf 1.2.0、PHP CS Fixer 0.3.21、PHP DocBlocker 2.7.0、XML 0.29.3、YAML 2.0.0、PHP Debug 1.40.2。旧 `candidate.json` 遗留 YAML 1.24.0 / Debug 1.40.1 且漏列 Apache Conf，不能用作本次实装版本清单；原交付保持不变。若网络安装取得其它版本，记录为组合变化，不能直接套用已有组合资格。

安装目录文件摘要仅证明磁盘内容。还需通过 `Developer: Show Running Extensions` 与扩展宿主日志确认扩展运行在预期 WSL、对应候选安装路径，再记录实际加载构建。更新前日常 WSL 安装为 `5095cf15…`，本次已替换为 `4a71f296…`；重载和实际操作尚未验证，不能仅凭安装完成填写通过。

## 六步与补充入口

| 项目 | 操作及通过条件 | 本轮状态 |
| --- | --- | --- |
| 1. 环境和重载 | 记录 Windows / VS Code / WSL / PHP / Profile、三包版本与加载路径；重载后确认运行位置和候选摘要 | 未执行 |
| 2. 能力所有者 | 实际 PHP 文件只有预期语言服务；PHP 默认格式化器及 CLI、fixer、测试工具路径均正确，独立 Profile 无其它通用 PHP LS 竞争 | 未执行 |
| 3. 未保存编辑 | 修改成员类型，检查补全、Hover、参数提示、定义、引用与诊断刷新均对应最新缓冲区；记录目标、明显等待、重复列表及陈旧结果 | 未执行 |
| 4. 保存与撤销 | 保存前后导航正确；Undo / Redo 的文本、光标、dirty 状态与磁盘内容符合各步预期 | 未执行 |
| 5. Rename | 在已支持场景预览后取消，文件不变；重新预览并应用，范围一致；一次 Undo / Redo 完整恢复，创建文件已知限制单列 | 未执行 |
| 6. 冷重开 | 重载并重新打开同一隔离项目，检查首次补全与导航目标、耗时、错误；不能仅以最终出现结果判通过 | 未执行 |
| 补充：格式化 | 执行 PHP 格式化与保存，确认格式化器唯一、结果可撤销；涉及 Twig 时单独确认对应格式化器 | 未执行 |
| 补充：调试 / 测试 | 按项目配置触发真实断点、单步、变量观察与终止；运行既有通过测试及可恢复的失败场景，记录命令、PHP 路径和退出码 | 未执行 |
| 持续使用 ≥120 分钟 | 在同一候选、同一实际项目副本中持续编辑，记录开始/结束时间、编辑活动、崩溃、旧结果、错误改写及恢复；空置窗口不计持续使用 | 未执行 |

任一崩溃、错误改写、陈旧结果或妨碍主流程的故障，保留最小复现，标记阻断并结束本轮，不自行追加修复—重测循环。即使上述均通过，复杂 Controller 原 500/150ms 预算失败仍阻止宣布稳定版。

## 回退与结果填写

需要回退时关闭验收窗口，切回事先记录的原 Profile，重新打开原项目；本轮不迁移原 Profile。Profile 切换不会恢复项目文件，验收编辑只留在隔离副本。不要通过删除来源不明的缓存目录回退。

```text
环境：Windows / VS Code / WSL / PHP / Profile
项目隔离副本路径：
Core/Symfony/Pack 版本与加载路径：
Core 摘要：
九个外部扩展版本：
步骤 1–6：逐项通过 / 失败 / 未执行，注明实际结果
格式化、调试、测试：操作、实际结果、命令/退出码
持续使用：开始 / 结束（含时区），实际编辑活动
崩溃 / 陈旧结果 / 错误改写：次数与最小复现
等待：步骤、持续时间、是否恢复
回退：是否执行、恢复结果
```
