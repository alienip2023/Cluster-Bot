# Cluster-Bot

[ds-v4.14.13 · 更新说明与已知问题](docs/ds-v4.14.md)

Use the local archive for the first upgrade from `fork.190`. Package version `4.14.13` corresponds to release `ds-v4.14.13`. The DSH 0.3.0 compatibility matrix includes RC.1–RC.5. This release also supports DSH 0.4.0-rc.1. Check outstanding tasks before restarting a busy node.

**让一组长期协作的 Bot 在 DSH Desktop 和 Web 中工作。** 在同一个群聊里分派任务，让有权限的节点就地调用工具，最后把结果交回主控。

[中文使用指南](README.zh.md) · [Download plugin](https://github.com/alienip2023/Cluster-Bot/releases/latest) · [AC companion](https://github.com/alienip2023/dsh-ai-cluster) · [Report a bug](https://github.com/alienip2023/Cluster-Bot/issues/new/choose)

Cluster-Bot is a DeepSeek Harness (DSH) plugin for teams of persistent Bots. Give each Bot its own model, working folder and permissions. Talk to one Bot directly, or bring several into a group and delegate work across machines.

**Operating mode**: choose on first opening Overview. Standalone is the default. Both plugins share a choice per DSH_HOME. Existing configured roles, connection addresses and pairings are retained. Use **Switch operating mode** to change it, finish pending work and receipts, then restart DSH.

**Phone access**: in Desktop, open Cluster-Bot **Settings → Engine → Remote connection** or **Overview → Pair a phone**, then **Turn on & pair**. This pairs the Bot team, not the entire DSH host. Keep the code private. DSH Web retains its own login panel.

## How a team works

Suppose a build runs on Linux and the release notes live on a workstation. A coordinator can ask a build Bot to check the artifact and a documentation Bot to review the changes in parallel. The coordinator receives their results in the same conversation. Each Bot works in its own session.

| Task | Where to start |
| --- | --- |
| Create a specialist | Choose a role or a Bot Market template, then set the model, workspace and permissions. |
| Coordinate several Bots | Mention members in a group or delegate a tracked task. Use a one-way note when no reply is needed. |
| Work across machines | Pair the Hub and Nodes through [DSH AI Cluster](https://github.com/alienip2023/dsh-ai-cluster). Install the required tools on the machine that will execute them. |
| Share tools | Grant access to skills and connectors explicitly. Eligible MCP tools can run on a Node. A Hub fallback can also return a successful result, so check execution location when it matters. |

## Install

1. Download `cluster-bot-ds-v4.14.13.tgz` and `SHA256SUMS-ds-v4.14.13.txt` from the [ds-v4.14.13 release](https://github.com/alienip2023/Cluster-Bot/releases/tag/ds-v4.14.13). For newer builds, use [Latest](https://github.com/alienip2023/Cluster-Bot/releases/latest).
2. Compare the archive checksum with the corresponding entry. On Windows, run `Get-FileHash .\cluster-bot-ds-v4.14.13.tgz -Algorithm SHA256`.
3. In DSH Desktop, open **Settings → Plugins** in the active profile and choose the local archive. If `ds-bot` already exists, update that entry. Restart the host after active work finishes.
4. Open **About** and check the version, team and workspace. For multi-machine use, see [AC pairing](ds-bot/docs/ac-pairing.md). The reference pairing for this release is AC `0.5.2`.

### Moving from DS-Bot

The plugin ID, package name, CLI, profile keys and data paths retain `ds-bot`. Keep your existing `DSH_HOME` and profile. Select the new package explicitly when switching from the former repository. Installing `ds-bot` by name from npm can select a different distribution. Local archives require manual upgrades.

Only share credentials with trusted machines. A Node can use a granted value while the process runs. Hub-imported values stay out of the Node's local vault and must be obtained again after restart. Revoking a shared value and disabling a tool are separate actions.

## Development

Use Node.js 24 and npm. Run these commands from the repository root.

```sh
npm ci --prefix ds-bot
npm ci --prefix link
cd ds-bot
npm run harness
npm run build
node scripts/build-client.mjs --check
npm test
npm run lint
```

See the [plugin guide](ds-bot/README.md), [operating guide](docs/self-maintenance.md), [security model](SECURITY_MODEL.md) and [extension guide](docs/plugin-development.md). The repository includes the upstream desktop, mobile and relay sources. This release ships the DSH plugin only. Those separate clients and some historical documents still use the DS Bot name.

## Origin and license

Cluster-Bot starts from [alienip2023/DS-Bot at deebb4368](https://github.com/alienip2023/DS-Bot/commit/deebb4368ce4aaa1cd04385d5975735e22d8c4a8), based on [Fei-Craft/DS-Bot](https://github.com/Fei-Craft/DS-Bot). Earlier history is available in the source repository. Thanks to the original authors and contributors. Distributed under [Apache 2.0](LICENSE). See [NOTICE](NOTICE) for attribution.

## Chat shortcuts

Use `/scheduled-task` to manage scheduled tasks in this chat, `/new-part` to start a fresh part and `/goal` to manage the current goal.
