<p align="center">
  <img src="assets/ringlet-icon-v3.svg" alt="Ringlet" width="104" height="104">
</p>
<h1 align="center">Ringlet</h1>
<p align="center">轻量、自托管的通知收集与分发平台</p>

[English](README.en.md) · [![CI](https://github.com/noctylx/ringlet/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/noctylx/ringlet/actions/workflows/ci.yml) · [npm](https://www.npmjs.com/package/@noctylx/ringlet) · [三分钟上手](#三分钟上手) · [Docker Compose](docs/deployment.md#docker-compose) · [路线图](docs/roadmap.md)

把 Agent、脚本和服务的通知发到同一个 HTTP 入口。Ringlet 按 YAML 规则选择目标，在本地 SQLite 中保存消息和每一路的投递记录。整个服务只需一个 Node.js 进程和一个数据目录。

| 来源 | 事件 | 分发示例 |
| --- | --- | --- |
| Claude Code、Codex | Claude Code 等待授权，或 Agent 一轮执行结束 | 通过 Bark 推送到手机 |
| cron、备份脚本、自托管服务 | 定时任务失败 | 发到 Server酱和自己的 Webhook |
| CI/CD、监控系统 | 构建失败或服务异常 | 发到飞书或 Lark 群，严重告警同时推送到手机 |

发送方只需要来源令牌和事件内容。管理员集中管理通道凭据，同一事件可以发给多个目标。**一路成功、另一路暂时失败时，Ringlet 只重试失败的目标**，重启后也能继续处理队列。

## 三分钟上手

准备 Node.js 22.12+ 和一个空目录。下面用本机 Webhook 验证收发和幂等，三个终端都在这个目录里操作。也可以从仓库根目录运行 [Docker Compose 演示](docs/deployment.md#docker-compose)。

### 1. 安装并启动 Ringlet

在第一个终端执行以下命令。

```bash
npm install -g @noctylx/ringlet
ringlet --help
ringlet init
ringlet config check
ringlet serve
```

`init` 创建 `config.local.yaml`、`secrets/source-token` 和令牌哈希，遇到已有配置或凭据目录会停止。服务默认监听 `127.0.0.1:8787`。版本固定和原生依赖排查见 [npm 安装说明](docs/deployment.md#npm-安装)。

### 2. 启动本机接收端

在第二个终端运行下面的 Node.js 命令。接收端会输出消息 ID 和投递 ID，并返回 HTTP `204`。

```bash
node -e '
const { json } = require("node:stream/consumers")
require("node:http").createServer(async (req, res) => {
  try {
    const { message_id, delivery_id } = await json(req)
    console.log(message_id, delivery_id)
    res.writeHead(204).end()
  } catch { res.writeHead(400).end() }
}).listen(8788, "127.0.0.1")'
```

### 3. 发送、查询、验证重放

在第三个终端提交一条示例事件。

```bash
ringlet send --type agent.run.completed \
  --title "Agent 执行完成" --body "示例文档已整理完成" \
  --token-file secrets/source-token --key agent-run:sample-001:completed
```

把响应中的 `id` 填入下面的 `MESSAGE_ID`，查看每个目标的状态和尝试次数。

```bash
ringlet inspect MESSAGE_ID
ringlet stats
```

等第二个终端打印出两个 ID 后，`inspect` 应显示 `local-hook` 已 `accepted`。**原样再执行一次 `send`**，应返回相同的消息 ID 和 `duplicate=true`，接收端只打印一次。测试结束后，在前两个终端分别按 `Ctrl+C`。

## 接入真实通道

内置通道覆盖 Bark、Server酱、飞书、Lark 和通用 Webhook。以飞书群机器人为例，在刚生成的 `config.local.yaml` 里替换 `destinations.local-hook`，沿用已有来源授权和路由。

```yaml
destinations:
  local-hook:
    provider: feishu-bot
    identity_version: "1"
    credential_file: ./secrets/group-robot.json
```

按[群机器人凭据说明](docs/providers.md#飞书与-lark-自定义机器人)填写仅服务用户可读的凭据文件。运行 `ringlet config check`，再用 `ringlet serve` 启动服务。发送一条新的测试事件，把上面的 `--key` 换成 `agent-run:sample-002:completed`，然后去群里确认收件。旧键重放会返回原投递记录。

其他 HTTP 服务可用 YAML 描述请求和响应。需要签名或在 URL 中携带密钥的预设，请按对应说明配置中继。[通道参考](docs/providers.md) · [六种通道预设](examples/providers/README.md) · [声明式 HTTP 示例](examples/http-provider.example.yaml)

## 一条事件，多个目标

例如，完成时发到手机，失败时同时发到手机和收件端。下面的规则使用[完整配置示例](examples/config.example.yaml)中已定义并授权的 `device` 和 `inbox`。

```yaml
routes:
  - id: agent-completed
    match: { source: agent_runner, type: agent.run.completed }
    send_to: [device]
  - id: agent-failed
    match: { source: agent_runner, type: agent.run.failed }
    send_to: [device, inbox]
```

同一规则中的 `source`、`type`、`severity`、`tags_all` 和 `metadata` 条件要同时满足。多条规则命中时，目标取并集，每个目标只创建一条投递记录。修改配置后重启生效。[配置参考](docs/configuration.md)

命令行可用 `--severity` 和多个 `--tag`，也可改用 `--file message.json` 提交完整消息。其他程序直接调用 `POST /v1/messages`，使用同一来源的 Bearer 令牌查询 `GET /v1/messages/{id}`。[发送端接入](docs/integration.md) · [fetch 示例](examples/send.mjs) · [Agent、Actions 和 cron 示例](examples/integrations/README.md)

## 如何判断通知发到了哪里？

| 看到的结果 | 含义与下一步 |
| --- | --- |
| `202` / `queued` | 消息和投递任务已持久化。用 `inspect` 或状态 API 查询进度。 |
| `accepted` | 通道接受了请求。设备展示或群内收件需要在终端确认。 |
| `retrying` | 仍有目标等待重试。查看该目标的下次尝试时间。 |
| `partial` | 全部投递已结束，只有部分成功。查看失败目标的错误码和尝试记录。 |
| `422` | 检查是否命中规则，以及各通道的必填字段和内容长度限制。 |
| 连接中断、`429` 或 `503` | 使用**原幂等键和原消息内容**退避重试。遇到 `429` 时遵守 `Retry-After`。 |

幂等键在同一来源的保留窗口内去重。出站投递采用至少一次尝试语义。如果通道已接受请求，Ringlet 在保存结果前中断，恢复时可能重复投递。Webhook 接收端可按 `delivery_id` 去重。[HTTP API](docs/api.md) · [部署与排障](docs/deployment.md)

## 从源码运行

**当前开发版** 包含 v0.2 的留档和查询功能，以及 v0.3 的积压统计、单路重试和可选监控。上面的 npm 快速上手适用于已发布的 v0.1.0。已有实例首次用新版 `serve` 启动时会自动升级 SQLite 到 v2，请先[备份数据库和配置](docs/deployment.md#备份升级与回滚)。

<details>
<summary>使用 Node.js 22.12+ 和 pnpm 10 构建并运行本机示例</summary>

克隆 [Ringlet 仓库](https://github.com/noctylx/ringlet)后执行以下命令。

```bash
cd ringlet
pnpm install --frozen-lockfile
pnpm typecheck && pnpm test && pnpm docs:check && pnpm build
pnpm init:local
```

分别在两个终端运行 `pnpm mock` 和 `pnpm start serve --config config.local.yaml`。在第三个终端执行以下命令，把 `MESSAGE_ID` 替换成发送响应中的 `id`。

```bash
pnpm start send --file examples/message.minimal.json \
  --token-file secrets/source-token --key agent-run:source-001:completed
pnpm start list --source agent_runner --since 1h
pnpm start inspect MESSAGE_ID --config config.local.yaml
pnpm start stats --config config.local.yaml
```

测试使用临时 SQLite 和本机模拟端点。修改协议后，运行 `pnpm docs:generate` 更新 OpenAPI，再用 `pnpm docs:check` 核对文档。

</details>

### 先收集，再选择提醒

在已构建的仓库中，使用新的配置目录试用仅记录模式。此示例只需要 Ringlet 服务，端口为 `8789`。

```bash
mkdir -p data/collector
pnpm start init --record-only --source nas --config data/collector/config.yaml --port 8789
pnpm start serve --config data/collector/config.yaml
```

在仓库根目录另开终端。先预览一条消息，再用 `test` 提交一条备份完成事件，最后查最近一小时的记录。

```bash
pnpm start route explain --file examples/message.minimal.json --config data/collector/config.yaml
pnpm start test --type backup.completed --config data/collector/config.yaml
pnpm start list --source nas --status recorded --since 1h --config data/collector/config.yaml
```

`recorded` 表示已在本机留档，出站请求为零。需要推送异常时，给来源授权目标并添加一条 `send_to` 规则。也可以直接使用 `init --template generic` 和内置通道模板开始试发。[初始化与试发](docs/configuration.md#初始化与试发) · [仅记录与异常推送](docs/configuration.md#仅记录与异常推送) · [路由预览和历史筛选](docs/design/operations.md#预览一条消息)

### 排查积压与补发

用 `stats` 看有多少路正在等待调度、最久等了多久，以及失败原因。`list --delivery-status failed` 也能找到部分成功的消息。下面的命令使用默认的 `config.local.yaml`。

```bash
pnpm start stats
pnpm start list --delivery-status failed --since 1h
pnpm start inspect MESSAGE_ID
```

例如手机已经收到通知，群机器人拒绝了请求。修复机器人后，停止 `serve`，用 `inspect` 中机器人的 **投递 ID** 开启新一轮。重启服务后只有该目标会再次发送。

```bash
pnpm start retry DELIVERY_ID --reason "已修复机器人配置"
pnpm start serve
```

重试保留原期限和全部尝试记录。可选的 `/metrics` 使用独立令牌，供 Prometheus 采集。[队列统计](docs/design/operations.md#判断队列是否积压) · [离线重试](docs/design/operations.md#仅重试失败目标) · [监控采集](docs/configuration.md#监控采集)

## 更多文档

| 任务 | 入口 |
| --- | --- |
| 核对消息和协议 | [消息格式](docs/message-format.md) · [OpenAPI](docs/openapi.json) |
| 部署单实例服务 | [Docker Compose](docs/deployment.md#docker-compose) · [systemd](deploy/ringlet.service) |
| 了解实现和计划 | [架构](docs/architecture.md) · [当前能力与限制](docs/implementation.md) · [路线图](docs/roadmap.md) |
| 参与开发 | [贡献指南](CONTRIBUTING.md) · [变更记录](CHANGELOG.md) · [公开材料规则](docs/privacy-review.md) |

[MIT 许可证](LICENSE)
