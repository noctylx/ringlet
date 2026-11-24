# Ringlet

<img src="assets/ringlet-icon-v2.png" alt="Ringlet 图标，一条输入分发到两个目标" width="104" height="104">

**A lightweight, self-hosted notification router.**

Ringlet 接收本机或远程应用的通知，按规则分发到 Bark、Server酱、Webhook 或配置化 HTTP 通道，保存每一路的投递结果。

一个 Node.js 常驻服务，一个本地 SQLite 数据目录。默认监听 `127.0.0.1:8787`，可配置对外监听或通过反向代理提供 HTTPS。无需 Redis、独立 SDK 或动态插件平台。

## npm 安装

npm 首发后，可使用 Node.js 22.12+ 安装。SQLite 原生依赖在没有预编译包时需要 C/C++ 构建工具。

```bash
npm install -g @noctylx/ringlet
ringlet init --webhook-url https://webhook.example.com/notify
ringlet config check
ringlet serve
```

如果 npm 跳过了 `better-sqlite3` 的安装脚本，使用 `npm install -g --allow-scripts=better-sqlite3 @noctylx/ringlet` 安装。

在新目录中运行 `ringlet init`，把示例 URL 换成接收通知的 Webhook。它会生成 `config.local.yaml`、`secrets/source-token` 和令牌哈希。已有同名配置或 `secrets/` 时会拒绝初始化。省略 `--webhook-url` 时，默认使用本机模拟接收端 `http://127.0.0.1:8788/notify`。

服务启动后，在同一目录的另一个终端发送一条示例事件：

```bash
printf '%s\n' '{"type":"agent.run.completed","title":"Agent 执行完成","body":"Ringlet 测试通知"}' > message.json
ringlet send --file message.json --token-file secrets/source-token --key agent-run:sample-001:completed
ringlet inspect msg_REPLACE_WITH_RESPONSE_ID
```

`ringlet init --config PATH` 将配置和 `secrets/` 写入指定配置所在的目录，该目录须已存在。可用 `--port` 更改服务端口，发送时用 `--url` 指向对应地址。更多配置见 [通知通道示例](examples/config.example.yaml) 和 [部署指南](docs/deployment.md)。

## 快速开始

需要 Node.js 22.12+ 和 pnpm 10，生产使用受支持的 LTS。SQLite 原生依赖在没有预编译包时需要 C/C++ 构建工具。

```bash
git clone https://github.com/noctylx/ringlet.git
cd ringlet
pnpm install --frozen-lockfile
pnpm typecheck
pnpm docs:check
pnpm test
pnpm build
pnpm init:local
```

初始化创建本地配置和随机来源令牌，不覆盖已有文件。所有示例围绕独立虚构的 Agent 执行任务：完成文档整理后，向本机模拟接收端发送通知。

分别在两个终端启动模拟接收端与服务：

```bash
pnpm mock
```

```bash
pnpm start -- serve --config config.local.yaml
```

第三个终端提交 Agent 执行完成事件：

```bash
pnpm start -- send --file examples/message.minimal.json --token-file secrets/source-token --key agent-run:sample-001:completed
```

新事件返回 queued；再次执行相同命令返回同一 ID、duplicate=true，不重复入队。投递是异步的，通过响应 ID 查看状态：

```bash
pnpm start -- inspect msg_REPLACE_WITH_RESPONSE_ID --config config.local.yaml
pnpm start -- stats --config config.local.yaml
```

本机管理命令只读数据库；远程发送方用同一来源 Bearer 令牌请求 `GET /v1/messages/{id}`。连接失败、429 或 503 后重试必须复用原幂等键和原消息内容。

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

source/type/severity/tags_all/metadata 条件为 AND；多条规则命中目标取并集，同一目标只投递一次。凭据与目标授权在服务器配置，发送者不传通道 key 或投递地址。完整配置见 [Agent 示例](examples/config.example.yaml)。

```mermaid
flowchart LR
    A[Agent runner / HTTP client] --> B[认证 · 校验 · 幂等]
    B --> C[规则匹配]
    C --> D[(SQLite 消息与投递)]
    D --> E[有界并发 · 独立重试]
    E --> F[Bark / Server酱 / Webhook / HTTP]
    D --> G[状态 API / 本机 CLI]
```

## 当前能力

- HTTP 来源认证、请求校验、提交限流和来源隔离查询。
- 四级 severity、结构化 metadata/extensions、稳定内容规范化与入站幂等。
- SQLite 原子接收、多路独立重试、租约恢复、到期处理和历史清理。
- Bark、Server酱、Webhook；新增简单 HTTP 服务可只写 YAML。
- 单实例保护、健康检查、优雅退出、只读管理 CLI 和 systemd 示例。
- OpenAPI 3.1、消息/响应 JSON Schema、协议与故障恢复测试、Linux CI 配置。

`202` 表示持久接收，`accepted` 表示供应商接受请求，不代表设备展示或用户已读。远端接受但本地未保存结果时，恢复可能重复。没有回执查询、人工重试、UI、热更新或多副本调度。完整边界见 [实现状态](docs/implementation.md)。

## 文档

| 任务 | 入口 |
|---|---|
| 接入发送端 | [接入指南](docs/integration.md)、[fetch 示例](examples/send.mjs) |
| 了解协议 | [HTTP API](docs/api.md)、[消息格式](docs/message-format.md)、[OpenAPI](docs/openapi.json) |
| 配置与新增通道 | [配置参考](docs/configuration.md)、[通道参考](docs/providers.md)、[声明式 HTTP 示例](examples/http-provider.example.yaml) |
| 部署与排障 | [部署指南](docs/deployment.md)、[systemd](deploy/ringlet.service) |
| 了解实现 | [架构](docs/architecture.md)、[当前状态](docs/implementation.md)、[路线图](docs/roadmap.md) |
| 参与开发 | [贡献指南](CONTRIBUTING.md)、[变更记录](CHANGELOG.md)、[公开材料规则](docs/privacy-review.md) |

执行 `pnpm docs:generate` 更新 OpenAPI，`pnpm docs:check` 检查生成结果、引用和文档链接。测试只连接本机模拟端点，不需要供应商账号。

本项目采用 [MIT 许可证](LICENSE)，允许商业使用、修改和再分发，须保留版权及许可声明；软件按原样提供，不附带担保。
