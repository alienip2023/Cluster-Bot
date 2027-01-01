# Cluster-Bot 中文使用指南

[ds-v4.14.15 · 更新说明与已知问题](docs/ds-v4.14.md)

从 `fork.190` 首次升级请手动选择新包。安装包版本 `4.14.15` 对应 `ds-v4.14.15`。DSH 0.3.0 系列兼容验证覆盖 RC.1–RC.5。本版同时适配 DSH 0.4.0-rc.1。重启前请核对未完成任务。

[项目首页](README.md) · [下载插件](https://github.com/alienip2023/Cluster-Bot/releases/latest) · [AC 节点插件](https://github.com/alienip2023/dsh-ai-cluster/releases) · [提交问题](https://github.com/alienip2023/Cluster-Bot/issues/new/choose)

Cluster-Bot 是运行在 DeepSeek Harness（DSH）Desktop 和 Web 中的多 Bot 协作插件。单机可以用它管理角色、群聊和任务。接入 AC 后，还可以把工作分配给不同机器上的 Bot，让工具在具备运行环境的节点执行。

**运行模式**：首次打开设置总览时选择，默认单机。两插件共用同一 DSH_HOME 下的选择。已有联盟角色、接入地址或配对记录的用户保留原配置。使用「切换运行模式」修改，等待在途任务与回执完成后重启 DSH 生效。

**手机访问**：在 Desktop 进入 Cluster-Bot「设置 → 引擎 → 远程连接」，或在概览点「配对手机」，再点「开启并配对」。无需联盟模式。Desktop 不显示 DSH Web 的远程登录面板；Cluster-Bot 的配对码只用于访问 Bot 团队，请勿分享。

## 第一个协作任务

假设一台 Linux 机器负责构建，另一台机器保存项目文档。可以创建两个 Bot，给构建 Bot 分配构建目录，给文档 Bot 分配只读目录。把它们加入同一个群聊，再发出这条消息。

> @构建助手 请核对产物的版本号和校验结果。@文档助手 请检查升级说明里的版本号。各自列出证据，由主控汇总差异，不执行发布。

同一条消息中被点名的成员可以并行工作。需要跟踪完成状态时，主控可以通过 `delegate_work` 委派任务。只想补充上下文时，可以用 `note_bot` 留言，不必唤醒接收方。

## 安装

1. 从 [GitHub Release](https://github.com/alienip2023/Cluster-Bot/releases/latest) 下载 `cluster-bot-*.tgz` 和 `SHA256SUMS-ds-v4.14.15.txt`。GitHub 自动生成的 Source code 压缩包用于查看源码。
2. Windows 用户在下载目录打开 PowerShell，执行下方命令，将结果和校验文件中同名包的值进行比较。
3. 在 DSH Desktop 当前配置的 **设置 → 插件** 中选择本地 `.tgz` 安装。已有 `ds-bot` 时更新原插件，避免重复加载。
4. 等待当前任务结束后重启宿主，在「关于」中确认 Cluster-Bot 和版本号。检查原团队、群聊、工作目录是否正确，再启用自动化。

```powershell
Get-FileHash .\cluster-bot-ds-v4.14.15.tgz -Algorithm SHA256
```

## 从 DS-Bot 升级

- **保留原配置。** 新仓库和界面使用 Cluster-Bot，插件 ID、包名、CLI 和数据路径继续使用 `ds-bot`。先核对原有 `DSH_HOME` 与实际启用的 profile。若升级后团队为空，先确认目录与 profile，不要清空数据或重新创建团队。
- **切换下载来源。** 原仓库和 npm 安装源不会自动切换到新仓库。首次请手动选择这里发布的安装包。后续使用本地包的用户也需手动升级。
- **回退准备。** 升级前保留原安装包并按现有运维流程备份配置。若需回退，暂停新任务并等待在途工作结束，再用同一 profile 恢复原版本。避免回退至曾将共享密钥写入节点磁盘的 `fork.189.rc.11`。

## 多节点部署

本版配套 AC `0.5.3`。单机无需 AC。多机先确认 Hub 和各节点的 AC，再分别升级 Cluster-Bot。先在一台空闲节点试用，确认宿主实际加载版本、Bot 在线状态和任务结果，再扩展到其他节点。详见 [AC 配套表](ds-bot/docs/ac-pairing.md)。

| 观察到的现象 | 建议核对 |
| --- | --- |
| 节点工具不可用 | 节点是否已安装对应程序、是否启用了连接器、Bot 是否获得能力和所需密钥授权。 |
| 工具成功但节点没有运行进程 | 检查 Hub 的 `cap_call` 审计和节点执行记录，区分本机执行与 Hub 代执行。 |
| 重启后暂时无法调用 | 检查 AC 是否完成重连，Hub 是否重新授权，节点是否重新挂载能力。 |

共享密钥默认关闭。只给可信节点授权，优先使用最小权限的专用凭证。Hub 导入的值保存在节点进程内存中，节点重启后需要重新获取。撤销密钥共享后，若要同时禁止 Hub 代执行，还需检查对应工具的调用权限。提交问题时请移除密钥、会话内容和业务数据。

## 代码与许可

本仓库基于 [DS-Bot 的 main 快照](https://github.com/alienip2023/DS-Bot/commit/deebb4368ce4aaa1cd04385d5975735e22d8c4a8)，上游为 [Fei-Craft/DS-Bot](https://github.com/Fei-Craft/DS-Bot)。本次发布提供 DSH 插件。独立桌面端、移动端源码及部分历史资料沿用原名。开发请参阅 [构建步骤](README.md#development)、[插件扩展说明](docs/plugin-development.md) 和 [运维手册](docs/self-maintenance.md)。许可与署名见 [LICENSE](LICENSE) 和 [NOTICE](NOTICE)。

## 聊天快捷命令

`/scheduled-task` 管理当前聊天的定时任务，`/new-part` 开始新分段，`/goal` 管理当前目标。
