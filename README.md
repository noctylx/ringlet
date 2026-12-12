# Ringlet

[English](README.en.md) · [![CI](https://github.com/noctylx/ringlet/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/noctylx/ringlet/actions/workflows/ci.yml)

<img src="assets/ringlet-icon-v3.svg" alt="Ringlet 图标，薄荷绿圆环、左上方的外弧和右上方的通知点" width="104" height="104">

**给 AI Agent 和脚本用的自托管通知路由。**
*Self-hosted notification outbox for AI agents and scripts.*

Agent 跑了 40 分钟，失败了你却第二天才知道？Ringlet 让任何程序只发一条 HTTP 请求，就按规则同时推送到 Bark、Server酱、飞书、Lark、Webhook 或其他 HTTP 通道；每一路都有投递记录，失败自动重试，重复提交不会重复推送。

*One POST from your agent, cron job or CI — routed to every channel you already use, with per-channel retries, idempotency and delivery records.*

- **用你已有的通道**：内置 Bark、Server酱、Webhook 和 [飞书 / Lark 自定义机器人](docs/providers.md#飞书与-lark-自定义机器人)。其他简单 HTTP 服务可通过 YAML 接入。
- **每一路都查得到**：每个目标独立排队、独立重试、独立记录结果，重启后自动恢复。
- **提交幂等，消息持久化**：幂等键去重，SQLite 原子落盘，`202` 返回即已持久接收。
- **部署很轻**：一个 Node.js 进程 + 一个 SQLite 数据目录，不需要 Redis、SDK 或插件平台。

```mermaid
flowchart LR
    A[Agent / 脚本 / CI] -->|POST /v1/messages| B[认证 · 校验 · 幂等]
    B --> C[规则匹配]
    C --> D[(SQLite 消息与投递)]
    D --> E[有界并发 · 独立重试]
    E --> F[Bark / Server酱 / Webhook / HTTP]
    D --> G[状态 API / 本机 CLI]
```

## 适合的场景

- AI Agent（Claude Code、Codex 等）长任务完成或失败时推送到手机。
- cron、备份、爬虫等脚本的结果通知。
- CI/CD、自托管服务的告警，按严重程度分发到不同通道。

## 三分钟上手

使用 Node.js 22.12 或更新版本。Ringlet 已发布到公共 npm，可以直接全局安装。 [npm 包](https://www.npmjs.com/package/@noctylx/ringlet)

```bash
npm install -g @noctylx/ringlet
ringlet --help
ringlet init
ringlet config check
ringlet serve
```

`ringlet init` 在当前目录生成 `config.local.yaml`、`secrets/source-token` 和令牌哈希，不覆盖已有文件。默认投递到本机模拟接收端 `http://127.0.0.1:8788/notify`。安装特定版本和排查 `better-sqlite3` 原生依赖见 [npm 安装说明](docs/deployment.md#npm-安装)。

在另一个终端启动模拟接收端。

```bash
node -e 'require("node:http").createServer((req, res) => { req.on("end", () => res.writeHead(204).end()); req.resume() }).listen(8788, "127.0.0.1")'
```

在第三个终端进入初始化时的目录，一行命令发送 Agent 完成事件。

```bash
ringlet send --type agent.run.completed --title "Agent 执行完成" --body "Ringlet 测试通知" --token-file secrets/source-token --key agent-run:sample-001:completed
```

用 `ringlet inspect MESSAGE_ID` 查看各路结果，`MESSAGE_ID` 替换为发送响应里的 `id`。用同一个 `--key` 和同样的消息再发一次，会返回同一 ID 和 `duplicate=true`，不会重复推送。

直接传参可加 `--severity` 和多个 `--tag`（每个标签传一次）。也可改用 `--file message.json` 提交 JSON，两种方式互斥。任何语言都可以直接调用 HTTP 接口，见 [接入指南](docs/integration.md) 和 [fetch 示例](examples/send.mjs)。

## 规则分发

```yaml
routes:
  - id: agent-completed
    match:
      source: agent_runner
      type: agent.run.completed
    send_to: [device]
    presentation:
      group: Agent 执行结果
```

source/type/severity/tags_all/metadata 条件为 AND；多条规则命中的目标取并集，同一目标只投递一次。通道凭据和投递地址只存在服务器配置里，发送方不需要知道。完整配置见 [Agent 示例](examples/config.example.yaml)，新增通道见 [声明式 HTTP 示例](examples/http-provider.example.yaml)。

## 与其他工具的区别

- **ntfy / Gotify** 是推送服务器，需要安装它们自己的客户端；Ringlet 投递到你已经在用的通道。
- **Apprise** 等通知库是无状态的一次性发送；Ringlet 提供持久队列、幂等、逐路重试和结果查询。

## 当前边界

`202` 表示持久接收，`accepted` 表示供应商接受了请求，不代表设备已展示或用户已读。投递为至少一次语义：远端已接受但本地未保存结果时，恢复可能重复。暂无回执查询、人工重试、UI、热更新和多副本调度。完整说明见 [实现状态](docs/implementation.md)，后续计划见 [路线图](docs/roadmap.md)。

## 从源码运行

需要 Node.js 22.12+ 和 pnpm 10。先克隆 [Ringlet 仓库](https://github.com/noctylx/ringlet)，然后运行以下命令。

```bash
cd ringlet
pnpm install --frozen-lockfile
pnpm typecheck && pnpm test && pnpm docs:check && pnpm build
pnpm init:local
```

分别在两个终端启动模拟接收端与服务，再在第三个终端发送示例事件：

```bash
pnpm mock
```

```bash
pnpm start serve --config config.local.yaml
```

```bash
pnpm start send --type agent.run.completed --title "Agent 执行完成" --body "Ringlet 测试通知" --severity info --tag agent --tag local --token-file secrets/source-token --key agent-run:sample-002:completed
pnpm start inspect msg_REPLACE_WITH_RESPONSE_ID --config config.local.yaml
pnpm start stats --config config.local.yaml
```

本机管理命令只读数据库；远程发送方用同一来源 Bearer 令牌请求 `GET /v1/messages/{id}`。连接失败、429 或 503 后重试必须复用原幂等键和原消息内容。测试只连接本机模拟端点，不需要供应商账号。

## 文档

| 任务 | 入口 |
|---|---|
| 接入发送端 | [接入指南](docs/integration.md)、[fetch 示例](examples/send.mjs) |
| 了解协议 | [HTTP API](docs/api.md)、[消息格式](docs/message-format.md)、[OpenAPI](docs/openapi.json) |
| 配置与新增通道 | [配置参考](docs/configuration.md)、[通道参考](docs/providers.md)、[声明式 HTTP 示例](examples/http-provider.example.yaml) |
| Agent 与自动化 | [集成示例](examples/integrations/README.md) |
| 通道预设 | [预设库](examples/providers/README.md) |
| 部署与排障 | [部署指南](docs/deployment.md)、[Docker Compose](docs/deployment.md#docker-compose)、[systemd](deploy/ringlet.service) |
| 了解实现 | [架构](docs/architecture.md)、[当前状态](docs/implementation.md)、[路线图](docs/roadmap.md) |
| 参与开发 | [贡献指南](CONTRIBUTING.md)、[变更记录](CHANGELOG.md)、[公开材料规则](docs/privacy-review.md) |

执行 `pnpm docs:generate` 更新 OpenAPI，`pnpm docs:check` 检查生成结果、引用和文档链接。

## 许可证

[MIT](LICENSE)：允许商业使用、修改和再分发，须保留版权及许可声明；软件按原样提供，不附带担保。
