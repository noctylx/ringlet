# Ringlet

[简体中文](README.md) · [![CI](https://github.com/noctylx/ringlet/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/noctylx/ringlet/actions/workflows/ci.yml)

<img src="assets/ringlet-icon-v3.svg" alt="Ringlet icon with a mint ring, an outer arc at the upper left and a notification dot at the upper right" width="104" height="104">

**Self-hosted notification outbox for AI agents and scripts.**

An agent runs for 40 minutes, fails, and you find out the next morning. With one HTTP request, any program can use Ringlet to route an event to Bark, ServerChan, Feishu, Lark, a webhook, or another HTTP channel. Each delivery has a record and retries independently. An idempotency key prevents duplicate submissions from queuing another delivery.

- **Use your existing channels.** Bark, ServerChan, webhooks, and [Feishu and Lark custom bots](docs/providers.md#飞书与-lark-自定义机器人) are built in. Configure other HTTP services in YAML.
- **Track each delivery.** Each destination has its own queue entry, retry schedule, and delivery record. Pending work resumes after a restart.
- **Queue messages durably.** Ringlet deduplicates by idempotency key and writes atomically to SQLite before returning `202`.
- **Keep deployment small.** Run one Node.js process with one SQLite data directory. Ringlet runs without Redis, an SDK, or a plugin platform.

```mermaid
flowchart LR
    A[Agent / Script / CI] -->|POST /v1/messages| B[Auth · Validation · Idempotency]
    B --> C[Match routing rules]
    C --> D[(SQLite messages and deliveries)]
    D --> E[Bounded concurrency · Independent retries]
    E --> F[Bark / ServerChan / Webhook / HTTP]
    D --> G[Status API / Local CLI]
```

## Use cases

- Get a phone notification when a long task in Claude Code, Codex, or another AI agent finishes or fails.
- Send results from cron jobs, backups, scrapers, and other scripts.
- Route CI/CD and self-hosted service alerts to different channels by severity.

## Three-minute quick start

Use Node.js 22.12 or later. Ringlet is available for global installation from the public npm registry. [npm package](https://www.npmjs.com/package/@noctylx/ringlet)

```bash
npm install -g @noctylx/ringlet
ringlet --help
ringlet init
ringlet config check
ringlet serve
```

`ringlet init` creates `config.local.yaml`, `secrets/source-token`, and a token hash in the current directory. It preserves existing files and defaults to the local mock receiver at `http://127.0.0.1:8788/notify`. See the [npm installation guide](docs/deployment.md#npm-安装) for pinning a version and troubleshooting `better-sqlite3`.

Start the mock receiver in another terminal.

```bash
node -e 'require("node:http").createServer((req, res) => { req.on("end", () => res.writeHead(204).end()); req.resume() }).listen(8788, "127.0.0.1")'
```

In a third terminal, go to the directory where you ran `ringlet init` and submit an agent completion event.

```bash
ringlet send --type agent.run.completed --title "Agent finished" --body "Ringlet test notification" --token-file secrets/source-token --key agent-run:sample-001:completed
```

Run `ringlet inspect MESSAGE_ID` to see the result for each destination. Replace `MESSAGE_ID` with the `id` in the send response. Resending the same message with the same `--key` returns the same ID and `duplicate=true` without queuing another delivery.

When passing fields directly, you can add `--severity` and repeat `--tag` once per tag. To submit JSON, use `--file message.json` by itself in place of the message fields. You can also call the HTTP API from any language. See the [integration guide](docs/integration.md) and [fetch example](examples/send.mjs).

## Routing rules

```yaml
routes:
  - id: agent-completed
    match:
      source: agent_runner
      type: agent.run.completed
    send_to: [device]
    presentation:
      group: Agent run results
```

A rule matches when all specified `source`, `type`, `severity`, `tags_all`, and `metadata` conditions match. Ringlet combines destinations from all matching rules and queues each destination once. Delivery addresses and credentials live in the server configuration. See the [agent example](examples/config.example.yaml) for a full configuration and the [declarative HTTP example](examples/http-provider.example.yaml) for adding a channel.

## How Ringlet compares

- **ntfy and Gotify** provide push servers with dedicated clients. Ringlet delivers to channels you already use.
- **Apprise** and similar notification libraries send messages in a single operation. Ringlet provides a durable queue, idempotency, per-destination retries, and delivery status queries.

## Current limits

A `202` confirms that Ringlet stored the message durably. An `accepted` delivery means the provider accepted the request. Device display and read status are outside Ringlet's visibility. Delivery attempts are at least once. If a provider accepts a request and Ringlet stops before saving the result, recovery may repeat the attempt. The current release has no receipt lookup, manual retries, web UI, hot reload, or multi-instance scheduling. See the [implementation status](docs/implementation.md) and [roadmap](docs/roadmap.md).

## Run from source

Use Node.js 22.12 or later and pnpm 10. Clone the [Ringlet repository](https://github.com/noctylx/ringlet), then run these commands.

```bash
cd ringlet
pnpm install --frozen-lockfile
pnpm typecheck && pnpm test && pnpm docs:check && pnpm build
pnpm init:local
```

Start the mock receiver and Ringlet in separate terminals, then send the sample event in a third terminal.

```bash
pnpm mock
```

```bash
pnpm start serve --config config.local.yaml
```

```bash
pnpm start send --type agent.run.completed --title "Agent finished" --body "Ringlet test notification" --severity info --tag agent --tag local --token-file secrets/source-token --key agent-run:sample-002:completed
pnpm start inspect msg_REPLACE_WITH_RESPONSE_ID --config config.local.yaml
pnpm start stats --config config.local.yaml
```

Local administration commands open the database read-only. Remote senders query `GET /v1/messages/{id}` with the same source bearer token. After a connection failure, `429`, or `503`, retry with the original idempotency key and message content. Tests connect only to local mock endpoints and require no provider accounts.

## Documentation

| Task | Resources |
|---|---|
| Connect a sender | [Integration guide](docs/integration.md), [fetch example](examples/send.mjs) |
| Understand the protocol | [HTTP API](docs/api.md), [message format](docs/message-format.md), [OpenAPI](docs/openapi.json) |
| Configure Ringlet or add a channel | [Configuration reference](docs/configuration.md), [provider reference](docs/providers.md), [declarative HTTP example](examples/http-provider.example.yaml) |
| Integrate agents and automation | [Integration examples](examples/integrations/README.md) |
| Configure channel presets | [Provider presets](examples/providers/README.md) |
| Deploy and troubleshoot | [Deployment guide](docs/deployment.md), [Docker Compose](docs/deployment.md#docker-compose), [systemd](deploy/ringlet.service) |
| Understand the implementation | [Architecture](docs/architecture.md), [implementation status](docs/implementation.md), [roadmap](docs/roadmap.md) |
| Contribute | [Contribution guide](CONTRIBUTING.md), [changelog](CHANGELOG.md), [public materials guidelines](docs/privacy-review.md) |

Run `pnpm docs:generate` to update OpenAPI and `pnpm docs:check` to verify the generated file, references, and documentation links.

## License

The [MIT License](LICENSE) permits commercial use, modification, and redistribution with the copyright and license notices retained. The software is provided as is, without warranty.
