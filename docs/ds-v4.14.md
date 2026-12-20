# Cluster-Bot ds-v4.14

面向 DSH Desktop 和 Web 的多节点 Bot 协作插件。首次从旧版升级时，请下载本版的 `cluster-bot-ds-v4.14.tgz`，在现有 DSH profile 中更新 `ds-bot`。旧版更新器不能识别新的 `ds-v` 标签。本版继续使用原来的数据目录、插件 ID 和 AC 接口。`ds-v4.14` 是公开版本名，包内 SemVer 为 `4.14.0`。

## 运行变化

- **多节点团队。** `list_bots` 为本次查询建立本地名称索引，保留 ID 优先、大小写和引号处理。`team_health` 每轮读取一次在线目录，最多同时检查 4 台机器，按原顺序汇报。单台返回错误时单独标记。
- **工具并发。** 10 个只读工具改用 DSH 可调用的并发判断函数，参数校验仍由宿主执行。消息发送和其他写入操作维持原调度方式。
- **长群聊。** 读取群聊片段时复用账本索引，追加消息时同步更新被替换的消息、旧版跳过标记和旧消息候选。读取时重新判断候选是否持久化。插件能从群聊本身、当前分段和成员会话找到所属群聊。
- **任务调度。** 调度器确认暂停成功后才在同一事务中登记重试消息。工作项按归属核对后台活动，用户取消时使用停止前保存的执行快照。模型不可用、节点缺少模型密钥和推理档位不可用均进入需要人工修复的状态。
- **请求过大。** 区分请求字节上限和模型上下文上限，减少对超大请求的无效压缩。
- **界面。** 插件与桌面界面共用仓库内的 Deep View 渲染组件，浏览器测试安装共享界面依赖。

## 验证与风险

Windows、Node 24 下，512 个本地 Bot 对 512 个远端目录条目的过滤中位耗时由 7.044 ms 降到 0.206 ms。两轮预热后各取 21 次，结果逐项相等。这个基准只衡量进程内过滤。真实生产网络、多节点并发吞吐和 Desktop 端到端发消息耗时尚未复测。

插件构建、生成文件校验、桌面 UI 构建和学习审批浏览器回归通过。最后一轮群聊、账本、网络及更新相关测试共 526 项，498 项通过、28 项跳过。不同批次有重叠，未相加。

**已知问题**　`message-coordination.test.js` 中 14 个用例在本版扩展测试和原版对照中均失败，涉及旧 SQLite 消息恢复、任务及群组回执、冷启动核对、分组工作备注等。用户取消超时另已修复，5 条取消路径均通过。尚无全量通过结论。建议先在空闲节点验证重启后的任务和回执，再推广到其他机器。对中断前已有外部操作的任务，先核对业务结果，避免重复执行。

## 参考范围

以 Cluster-Bot `255b8a3` 为基线，对照上游 [v0.4.14-alpha.1](https://github.com/Fei-Craft/DS-Bot/releases/tag/v0.4.14-alpha.1) 和 [dev 快照](https://github.com/Fei-Craft/DS-Bot/tree/92a2cf2b1f97ca0560557355cf7605ff68e58bb5)。两者有 104 个文件差异。本版按功能审查并独立修改，保留 Cluster-Bot 的调度与授权实现。

2026-12-13 07:25 至 2026-12-18 07:25（北京时间）按更新时间汇集 369 条上游 Issue，排除 PR，其中 131 条在区间内创建。以下是本次重点审阅的问题。链接表示设计参考，未对上游工单作关闭或解决声明。

| 上游讨论 | 本次处理 |
| --- | --- |
| [#4083](https://github.com/Fei-Craft/DS-Bot/issues/4083)、[#4162](https://github.com/Fei-Craft/DS-Bot/issues/4162) | 降低群聊片段查询与历史回填的重复扫描开销。仍需大型真实群聊的切换和发送计时。 |
| [#4159](https://github.com/Fei-Craft/DS-Bot/issues/4159) | 解析群聊主会话和分段会话，避免对群聊主会话虚构成员身份。 |
| [#4141](https://github.com/Fei-Craft/DS-Bot/issues/4141) | 接入宿主只读并发判断，并检查无效参数和发送工具的行为。 |
| [#3965](https://github.com/Fei-Craft/DS-Bot/issues/3965)、[#3932](https://github.com/Fei-Craft/DS-Bot/issues/3932) | 检查等待状态与委派回复的归属。保留必要等待和真实活动，不强制唤醒所有会话。 |

[使用指南](../README.zh.md) · [配套版本](../ds-bot/docs/ac-pairing.md) · [源码](https://github.com/alienip2023/Cluster-Bot/tree/ds-v4.14)

## Patch follow-up

`ds-v4.14.1` (package `4.14.1`) removes the API-chat exclusion for a narrowly scoped foreground interjection. Existing checks for an active user turn, foreground address, non-group, non-IM, and request role remain. A focused regression test verifies that the active API user turn receives the next-step steer, while a background turn remains queued. This only closes the API delivery delay observed in round 2; it does not establish native Desktop GUI timing or production multi-node behavior.

## ds-v4.14.3

- 连接器按当前会话和工具授权过滤；审批校验请求来源。记忆后端按 Bot 和宿主选择，保留旧身份的私有归档。
- 中断重投、孤儿任务恢复和跨节点回执按会话及来源核对。启动查询避免重复载入已结束的任务；设置页复用有效模型信息。
- UI 展示 Cluster-Bot，延续旧插件 ID、协议、配置与目录。配合 AI Cluster 的 VPS 模式请使用 WSS 中继，不要将 DSH 管理面板暴露到公网。

## ds-v4.14.4

- 设置页先展示本地插件列表，后台最多并行读取 4 个目录源，按配置顺序合并。预览完成校验后才可更改插件；安装、批准和撤销校验不跳过。
- 减少启动脚本体积，按需加载表格预览、HTML 框架和脚本静态检查。修复会话流打开阶段的超时和退出竞态。
- 建议搭配 AI Cluster 0.4.41-rc.24。WSS 中继与断线重连使用本机隔离节点验证，不等于公网延迟或真实多机容量保证。

## ds-v4.14.5

- 发布包用 `cd ds-bot && npm run pack:plugin -- <输出目录>` 构建。只在临时目录合并宿主模块；保留 DSH 外部依赖和按需导入，源码安装仍走普通入口。
- 设置总览不再构建隐藏布局。打开总览后，未配置其他目录的可写窗口预热公共官方目录；仅请求目录，不发送团队信息。不希望预取时，启动前设置 `DS_BOT_CATALOG_PREFETCH=0`。显式刷新仍重新获取、检查撤销与授权。
- 飞书应用需要 `im:resource`；普通回复中的工作区文件链接可作为附件发送，单文件上限 30 MiB，仍受工作区授权和回复总大小约束。单选问题卡片绑定发起本轮的飞书私聊，来源冲突时仅留在应用内。
- 建议搭配 AI Cluster 0.4.41-rc.25。本版参考 Fei-Craft/DS-Bot #4337、#4348，并同步 880718b0e 的交互保护。

## ds-v4.14.6

- 模型目录按每批最多四个提供商并发读取，默认模型沿用原顺序。启动时复用宿主中的代码模式桥接。
- 发布包缩短宿主局部变量名，保留函数名和公开接口。浏览器包共享翻译键，构建时转换繁体，仍然同步注册七种非英语语言。
- 设置总览首帧后再统计用量，预先准备只读插件列表（上游 #4239）。本地预览不会触发安装、审批或自定义目录请求。操作仍须等待实际目录与授权校验完成。
- 建议搭配 AI Cluster 0.4.41-rc.26。多节点测试使用本机隔离实例，不能推算公网容量。

## ds-v4.14.7

- 启动和设置总览减少重复的提供商配置读取。没有在线节点时不再定时扫描全部设置和凭据做同步比较；节点接入时仍读取新配置。
- 同步上游 DS-Bot #4131，处理 #4126、#4239：共用 DSH 配置时，不因旧的自动审批基线与当前版本不符而禁用其他 DSH 插件。Cluster-Bot 自己管理的插件仍做完整校验，明确撤销仍优先。专用桌面配置保留原有审批要求。
- 合并插件变更通知的重复扫描；设置总览打开后并行预取默认公共目录，设置环境变量 `DS_BOT_CATALOG_PREFETCH=0` 可关闭。插件操作仍须完成验证。
- 桌面图片解码失败后立即释放预览资源（参考上游 #4355）。建议搭配 AI Cluster 0.4.41-rc.27。

## ds-v4.14.8

- 搭配 AI Cluster 0.4.41-rc.28。在任一插件的总览选择单机或联盟，选择保存在同一 DSH_HOME 下的 `cluster-mode.json`。首次安装默认单机；有明确角色、配对或接入配置时沿用联盟，不覆盖原配置。
- 单机不启动节点同步、联盟模型网关、设备发现与跨机重试。保留队列、本地任务和 IM；设置总览不再预取公共插件目录。
- 切换不会强制中断任务。待跨机任务及回执完成后重启 DSH；页面会区分当前与重启后的模式。
