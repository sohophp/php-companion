# PHP Companion Alpha Profile 更新

2026-10-21。按用户“你帮我更新profile”的授权，更新现有 `PHP Companion Alpha`（`5db630d7`）的 WSL 安装，候选为 `cb14ce44287f2d8092ef57240a670d38293dfcfc`。**安装文件核对通过；窗口重载和真人验收尚未执行。**

- Core、Symfony、Open Source Pack 均为 0.4.13 Alpha；39 个产品文件与固定三包核对一致，`package.json` 仅允许 VS Code 生成的 `__metadata` 差异。
- Core `dist/language-server.js` 从 `5095cf1541e5fdbe8d72277987358676e21382bcdcc2f6429700e3aadafe7e8c` 更新为 `4a71f296580820ebcf68e5e0dd88b3eb3a68108fef145e740582e9ca2ca424f4`。
- 保留 Profile 全部 15 条扩展记录，未改 Windows/WSL 扩展清单及配置；其余 12 个扩展的安装文件独立核对。九个外部受测扩展版本均已匹配，无需升级。
- 安装采用 VS Code 服务端自带安装器，在隔离目录安装三个官方 VSIX 并跳过扩展包依赖下载；核对后替换实际同版本目录。未使用不支持 Profile 的服务端选项直接修改默认 Profile。默认扩展清单与 `.obsolete` 保持原字节。
- 三个 WSL 安装目录是共享目录，其他引用相同目录的 Profile 重载后也会使用本构建；其扩展列表及设置未被修改。

备份位于 `/var/www/node/php-companion/.vscode-test/profile-cb14-update-2026-10-21/before`，包含原三包、Windows/WSL Profile 配置及控制清单；原安装目录另保留于相邻 `replaced/`。首次普通复制后，运行中的 Windows 状态库发生变化，字节复核未通过；随后使用 SQLite 一致性备份，`integrity_check` 通过。运行中状态库的动态字节不计入“配置保持不变”的断言。

回滚时先关闭使用这些包的窗口，保留当前包后，将 `replaced/` 中三个原目录恢复到对应 `/home/jason/.vscode-server/extensions/` 目录，再重新打开窗口。未执行回滚，原包备份已逐文件复核；Profile 切换本身不会恢复已替换的共享包。

下一步：在 Windows VS Code 中选择 **PHP Companion Alpha**，确认连接 **WSL: RockyLinux8**，运行 **Developer: Reload Window**。重载前的进程可能仍使用旧代码，当前安装摘要不能证明运行中窗口已加载新构建。随后按[六步验收表](../alpha-human-acceptance-2026-10-21.md)验证；这次更新不改变“待人工验收”和复杂性能未达标的结论。

核对结果：[机器报告](profile-cb14-update-2026-10-21.json)。本地备份、安装器日志及更新前后审计程序保存在 `.vscode-test/profile-cb14-update-2026-10-21/`，不将私人 Profile 内容提交仓库。
