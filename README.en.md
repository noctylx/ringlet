<p align="center">
  <img src="assets/ringlet-icon-v3.svg" alt="Ringlet" width="104" height="104">
</p>
<h1 align="center">Ringlet</h1>
<p align="center">A lightweight, self-hosted notification hub</p>

[简体中文](README.md) · [![CI](https://github.com/noctylx/ringlet/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/noctylx/ringlet/actions/workflows/ci.yml) · [npm](https://www.npmjs.com/package/@noctylx/ringlet) · [Quick start](#three-minute-quick-start) · [Docker Compose](docs/deployment.md#docker-compose) · [Roadmap](docs/roadmap.md)

Send events from agents, scripts, and services to one HTTP endpoint. Ringlet uses YAML rules to route each event and records each delivery in SQLite. The service runs as a single Node.js process with a local data directory.

| Source | Event | Example route |
| --- | --- | --- |
| Claude Code or Codex | A Claude Code permission prompt or the end of an agent turn | Send a phone notification through Bark |
| A cron job, backup script, or self-hosted service | A scheduled task fails | Notify ServerChan and your own webhook |
| CI/CD or monitoring | A build fails or a service raises an alert | Post to a Feishu or Lark group and send critical alerts to a phone too |

Senders only need a source token and the event details. The server manages channel credentials. **If one destination accepts a message and another has a temporary failure, Ringlet retries only the failed delivery.** Pending work resumes after a restart.

## Three-minute quick start

Start with Node.js 22.12+ and an empty directory. Open three terminals in that directory to test delivery and idempotency with a local webhook. You can also run the [Docker Compose demo](docs/deployment.md#docker-compose) from the repository root.

### 1. Install and start Ringlet

Run these commands in the first terminal.

```bash
npm install -g @noctylx/ringlet
ringlet --help
ringlet init
ringlet config check
ringlet serve
```

`init` creates `config.local.yaml`, `secrets/source-token`, and a token hash. It stops if it finds an existing configuration or credentials directory. Ringlet listens on `127.0.0.1:8787` by default. For version pinning and native dependency troubleshooting, see the [npm installation guide](docs/deployment.md#npm-安装).

### 2. Start a local receiver

In the second terminal, run this Node.js command. The receiver prints the message ID and delivery ID, then replies with HTTP `204`.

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

### 3. Send, inspect, and replay an event

Submit a sample event in the third terminal.

```bash
ringlet send --type agent.run.completed \
  --title "Agent finished" --body "The sample document is ready" \
  --token-file secrets/source-token --key agent-run:sample-001:completed
```

Replace `MESSAGE_ID` with the `id` in the response to see each destination's status and attempt count.

```bash
ringlet inspect MESSAGE_ID
ringlet stats
```

Once the second terminal prints both IDs, `inspect` should show `accepted` for `local-hook`. **Run the same `send` command again.** The response should contain the original ID and `duplicate=true`. The receiver should print just one line in total. Press `Ctrl+C` in the first two terminals when you finish.

## Connect a real channel

Ringlet has built-in support for Bark, ServerChan, Feishu, Lark, and webhooks. To try a Feishu group bot, replace `destinations.local-hook` in the generated `config.local.yaml`. The existing source permissions and routes already reference this destination.

```yaml
destinations:
  local-hook:
    provider: feishu-bot
    identity_version: "1"
    credential_file: ./secrets/group-robot.json
```

Follow the [group bot instructions](docs/providers.md#飞书与-lark-自定义机器人) to create the credentials file and restrict read access to the service user. Run `ringlet config check`, then `ringlet serve`. Send a new test event with `--key agent-run:sample-002:completed` and confirm that it appears in the group. Replaying the original key returns the earlier delivery record.

For other HTTP services, describe requests and response handling in YAML. Presets that require signing or credentials in the URL include instructions for using a relay. [Provider reference](docs/providers.md) · [Six HTTP presets](examples/providers/README.md) · [Declarative HTTP example](examples/http-provider.example.yaml)

## Route one event to multiple destinations

For example, send completions to a phone and failures to both the phone and an inbox. These rules use the `device` and `inbox` destinations defined and authorized in the [full configuration example](examples/config.example.yaml).

```yaml
routes:
  - id: agent-completed
    match: { source: agent_runner, type: agent.run.completed }
    send_to: [device]
  - id: agent-failed
    match: { source: agent_runner, type: agent.run.failed }
    send_to: [device, inbox]
```

All specified `source`, `type`, `severity`, `tags_all`, and `metadata` conditions in a rule must match. Ringlet combines the destinations of all matching rules and creates one delivery per destination. Restart the service to apply configuration changes. [Configuration reference](docs/configuration.md)

Use `--severity` and repeat `--tag` when passing fields directly. To submit a complete JSON message, use `--file message.json` in place of those fields. Other programs can call `POST /v1/messages` and query `GET /v1/messages/{id}` with the same source bearer token. [Sender guide](docs/integration.md) · [Fetch example](examples/send.mjs) · [Agent, Actions, and cron examples](examples/integrations/README.md)

## Check delivery and troubleshoot

| Result | What it means and what to do |
| --- | --- |
| `202` / `queued` | Ringlet persisted the message and delivery tasks. Track progress with `inspect` or the status API. |
| `accepted` | The provider accepted the request. Check the device or group to verify receipt. |
| `retrying` | At least one destination is waiting for a retry. Check its next attempt time. |
| `partial` | All deliveries have finished with mixed results. Inspect the error codes and attempts for the failed destinations. |
| `422` | Check routing conditions, required fields, and channel size limits. |
| Connection loss, `429`, or `503` | Back off and retry with **the original key and message content**. Honor `Retry-After` on `429`. |

Ringlet deduplicates submissions per source within the key retention window. Delivery attempts follow at-least-once semantics. If a provider accepts a request and Ringlet stops before recording the result, recovery may repeat that attempt. Webhook receivers can deduplicate by `delivery_id`. [HTTP API](docs/api.md) · [Deployment and troubleshooting](docs/deployment.md)

## Run from source

The **development build** includes v0.2 recording and history queries, plus v0.3 queue statistics, per-delivery retries, and optional monitoring. The npm quick start above works with the published v0.1.0 package. The first `serve` run on an existing installation upgrades SQLite to v2. [Back up the database and configuration first.](docs/deployment.md#备份升级与回滚)

<details>
<summary>Build and run the local example with Node.js 22.12+ and pnpm 10</summary>

Clone the [Ringlet repository](https://github.com/noctylx/ringlet), then run these commands.

```bash
cd ringlet
pnpm install --frozen-lockfile
pnpm typecheck && pnpm test && pnpm docs:check && pnpm build
pnpm init:local
```

Run `pnpm mock` and `pnpm start serve --config config.local.yaml` in separate terminals. Use a third terminal for the following commands, replacing `MESSAGE_ID` with the `id` from the send response.

```bash
pnpm start send --file examples/message.minimal.json \
  --token-file secrets/source-token --key agent-run:source-001:completed
pnpm start list --source agent_runner --since 1h
pnpm start inspect MESSAGE_ID --config config.local.yaml
pnpm start stats --config config.local.yaml
```

Tests use temporary SQLite databases and local mock endpoints. After changing the protocol, run `pnpm docs:generate` to update OpenAPI and `pnpm docs:check` to verify the documentation.

</details>

### Collect events locally and choose which ones to send

After building from source, use a fresh configuration directory to try record-only mode. This example runs just the Ringlet service on port `8789`.

```bash
mkdir -p data/collector
pnpm start init --record-only --source nas --config data/collector/config.yaml --port 8789
pnpm start serve --config data/collector/config.yaml
```

Open another terminal at the repository root. Preview a sample message, submit a backup completion event with `test`, then list records from the past hour.

```bash
pnpm start route explain --file examples/message.minimal.json --config data/collector/config.yaml
pnpm start test --type backup.completed --config data/collector/config.yaml
pnpm start list --source nas --status recorded --since 1h --config data/collector/config.yaml
```

`recorded` means Ringlet stored the event locally with zero outbound requests. To send alerts, authorize a destination for the source and add a `send_to` rule. To start with a delivery channel, use `init --template generic` with a built-in provider. [Setup and test notifications](docs/configuration.md#初始化与试发) · [Local recording and alerts](docs/configuration.md#仅记录与异常推送) · [Route previews and history filters](docs/design/operations.md#预览一条消息)

### Check the backlog and retry one delivery

Use `stats` to see how many deliveries are ready, how long they have waited, and why others failed. `list --delivery-status failed` includes messages with mixed outcomes. These commands use the default `config.local.yaml`.

```bash
pnpm start stats
pnpm start list --delivery-status failed --since 1h
pnpm start inspect MESSAGE_ID
```

For example, your phone received a notification but a group bot rejected it. Fix the bot, stop `serve`, and use the bot's **delivery ID** from `inspect` to start a new round. Only the bot gets another attempt when you restart the service.

```bash
pnpm start retry DELIVERY_ID --reason "Fixed bot configuration"
pnpm start serve
```

Retries preserve the original deadline and attempt history. The optional `/metrics` endpoint uses a dedicated token for Prometheus. [Queue statistics](docs/design/operations.md#判断队列是否积压) · [Offline retries](docs/design/operations.md#仅重试失败目标) · [Monitoring](docs/configuration.md#监控采集)

## More documentation

| Task | Resources |
| --- | --- |
| Check the message contract | [Message format](docs/message-format.md) · [OpenAPI](docs/openapi.json) |
| Deploy a single instance | [Docker Compose](docs/deployment.md#docker-compose) · [systemd](deploy/ringlet.service) |
| Explore implementation and plans | [Architecture](docs/architecture.md) · [Features and limitations](docs/implementation.md) · [Roadmap](docs/roadmap.md) |
| Contribute | [Contribution guide](CONTRIBUTING.md) · [Changelog](CHANGELOG.md) · [Public materials guidelines](docs/privacy-review.md) |

[MIT License](LICENSE)
