# 配置参考

配置为单个 YAML 文件，启动时校验并冻结，无热更新。`config check` 读取本机凭据文件并校验，不发送通知、不打开队列数据库。相对路径均相对于 YAML 所在目录，CLI 的 `--config` 相对于当前工作目录。

```bash
node dist/src/cli.js config check --config /etc/ringlet/config.yaml
```

从 [完整双路示例](../examples/config.example.yaml) 开始；只在本机体验可运行 `pnpm init:local`，它会创建被 Git 忽略的配置和随机来源令牌。示例中的 `/run/secrets` 路径需自行创建或修改。

## 初始化与试发

以下命令适用于 v0.2 开发版。用空目录和已有的[飞书机器人凭据文件](providers.md#飞书与-lark-自定义机器人)接入备份服务。

```bash
ringlet init --template generic --source nas --provider feishu-bot --credential-file ./robot.json
ringlet config check
ringlet serve
```

在同目录另开终端执行 `ringlet test --key nas:test:001`。命令使用配置中的地址、端口和配置目录下的 `secrets/source-token`，通过实际 HTTP 入口试发一条固定内容的通知。用 `--config` 指定其他配置，用 `--token-file` 指定其他来源令牌。默认事件为 `ringlet.test`，初始化的 Agent 路由使用 `agent.notification`。可以用 `--type backup.failed` 指定事件类型。省略 `--key` 时每次生成新键。

试发最多轮询 15 秒，输出消息 ID 和各路状态。若目标拒绝、等待重试或查询超时，命令以 1 退出，可用 `ringlet inspect MESSAGE_ID` 查看后续进度。服务继续按队列策略处理。`accepted` 表示供应商接受，收件请在目标设备或群中确认。只想验证规则时用[路由预览](design/operations.md#预览一条消息)。

| 参数 | 用法 |
| --- | --- |
| `--template agent` | 默认生成 `agent_runner`，匹配 `agent.run.completed`、`agent.run.failed` 和 `agent.notification` |
| `--template generic` | 默认生成 `app`，允许该来源的全部合法事件类型发往选定目标 |
| `--record-only` | 仅本机留档，默认使用 `generic` 模板，可配合 `--template agent`。与通道、地址和凭据参数互斥 |
| `--source ID` | 为模板指定来源名，适用于两种模板 |
| `--provider webhook` | 默认使用本机 `local-hook`，可指定 `--webhook-url`，默认地址为 `http://127.0.0.1:8788/notify` |
| `--provider bark` 或 `serverchan` | 用 `--credential-file` 指向已有的纯文本设备密钥或 SendKey |
| `--provider feishu-bot` 或 `lark-bot` | 用 `--credential-file` 指向已有的机器人 JSON 文件 |

凭据参数相对当前目录解析，生成的 YAML 保存相对于配置文件的路径。将已有通道凭据放在新建的 `secrets/` 之外。`init_path_exists` 表示配置或凭据目录已存在。`invalid_yaml` 表示语法错误，`unknown_config_field` 表示存在未知字段，`credential_unavailable` 表示凭据或哈希文件不可读，`invalid_robot_credentials` 表示机器人配置或地址无效。

## 全局参数

配置不存在时使用下列默认值；未知字段拒绝。

| 路径 | 默认值 | 说明 |
|---|---|---|
| `server.host` | `127.0.0.1` | HTTP 监听地址；`0.0.0.0` 监听所有 IPv4 接口 |
| `server.port` | `8787` | 1–65535 |
| `server.body_limit_bytes` | `65536` | 1024–65536；限制原始请求字节数 |
| `server.metrics_token_hash_file` | 关闭 | 指定独立监控令牌的 SHA-256 哈希文件后启用 `GET /metrics` |
| `storage.path` | `./data/notify.sqlite` | SQLite 文件；数据目录应仅让服务用户访问 |
| `storage.history_retention_days` | `7` | 从消息全部目标终结起保留历史的天数，最少 1 天 |
| `storage.idempotency_retention_days` | `30` | 从首次接收起保留幂等记录，不能小于历史天数 |
| `storage.max_pending_deliveries` | `10000` | pending/sending/retrying 总容量，按投递任务计数 |
| `storage.max_recorded_messages` | `10000` | 仅记录消息的独立历史容量，最少 1 条。达到上限时新留档返回 `503 queue_unavailable`，历史清理后释放名额 |
| `delivery.concurrency` | `4` | 全局并发，1–256 |
| `delivery.per_destination_concurrency` | `1` | 同一目标并发，不能大于全局并发 |
| `delivery.request_timeout_seconds` | `10` | 一次 HTTP 请求的总超时，含响应读取 |
| `delivery.lease_seconds` | `30` | 大于请求超时；历史任务实际租约至少覆盖快照超时 + 5 秒 |
| `delivery.max_attempts` | `10` | 每目标最多尝试次数，含首次与崩溃后未知尝试 |
| `delivery.retry_delays_seconds` | `[5,15,30,60,120,300,600,900]` | 正整数非空数组，依次使用，耗尽后用末项；乘以 0.8–1.2 抖动 |

消息有效期与通道显示历史不同。消息省略期限固定为 1800 秒，不受配置默认值影响。过期后不发起新请求；已发出的请求稍晚确认接受仍记成功。`Retry-After` 与抖动退避取较大值；若下次时间已达期限，直接记 expired。

## 监控采集

在初始化后的配置目录中生成监控令牌与哈希文件。下面的命令使用独占创建，遇到同名文件会停止。

```bash
node -e '
const { randomBytes, createHash } = require("node:crypto")
const { writeFileSync } = require("node:fs")
const token = randomBytes(32).toString("base64url")
const options = { flag: "wx", mode: 0o600 }
writeFileSync("secrets/metrics-token", token + "\n", options)
writeFileSync("secrets/metrics-token.sha256", createHash("sha256").update(token).digest("hex") + "\n", options)'
```

将哈希路径加入现有 `server` 配置，运行 `ringlet config check` 后重启服务。监控令牌与每个来源的令牌必须不同。

```yaml
server:
  metrics_token_hash_file: ./secrets/metrics-token.sha256
```

将原始 `metrics-token` 文件交给采集端。下例假设 Prometheus 与 Ringlet 同机，采集端可读取指定文件。

```yaml
scrape_configs:
  - job_name: ringlet
    authorization:
      type: Bearer
      credentials_file: /etc/prometheus/secrets/metrics-token
    static_configs:
      - targets: ["127.0.0.1:8787"]
```

跨主机采集时使用 HTTPS 代理。指标仅含固定名称、尝试结果和数值。管理员可通过本地 `stats` 查询具体失败码。[指标清单](api.md#监控指标)

## sources：提交者身份

```yaml
sources:
  agent_runner:
    token_hash_file: ./secrets/agent-runner.sha256
    allowed_destinations: [device, inbox]
    max_expires_in_seconds: 86400
    rate_limit_per_minute: 60
```

来源 ID 和目标 ID 为 1–64 个小写字母、数字、下划线或中划线，以字母开头。`token_hash_file` 是原始令牌的 UTF-8 字节的 SHA-256 十六进制小写值，可有末尾换行；原始令牌交给发送者，不能用哈希代替 Bearer 令牌。建议 32 随机字节以上。初始化脚本展示了生成方法。

`allowed_destinations` 必填，所有引用需存在。`max_expires_in_seconds` 默认 86400，范围 1–86400；小于 1800 时发送者必须显式填写符合上限的期限。来源令牌哈希不能重复。

`rate_limit_per_minute` 默认 60，既表示补充速度，也表示桶容量。启动时为满桶，随时间连续补充，重启重置。新且通过消息校验的提交会消耗额度，即使随后没有路由或队列满；已存在且内容相同的幂等重放不消耗额度。HTTP 429 的 Retry-After 向上取整为至少一秒。查询不受这个提交配额限制；公网入口可额外由代理限流。

## destinations：接收目标

```yaml
destinations:
  device:
    provider: bark
    identity_version: "1"
    credential_file: ./secrets/bark-key
    options:
      archive: true
      level: active
```

`provider` 是内置名称或 `providers` 下的声明式 ID。`identity_version` 是必填非空字符串，写数字版本时需加引号。`options` 默认空对象，各通道选项见 [通道参考](providers.md)。

凭据文件仅在启动检查/实际发送时读取，不持久化到队列。内置 Bark/Server酱用纯文本密钥，飞书/Lark 自定义机器人和声明式 HTTP 用 JSON 对象。声明式 HTTP 的凭据 schema 接受空对象时可省略 `credential_file`。内置 Webhook 不支持认证凭据；需要认证时使用声明式 HTTP，避免把 token 拼到 URL 中。

更换设备、接收账号或地址时创建新目标 ID 或提升 identity_version；兼容的密钥轮换可保持版本。改变 options 也会改变目标指纹，旧任务将 failed/destination_changed；只改 routes 不会改变旧任务。修改声明式定义后，原有任务仍使用自己的协议快照。

## routes：规则与授权

```yaml
routes:
  - id: agent-errors
    match:
      source: agent_runner
      type: agent.run.failed
      severity: error
      tags_all: [sandbox]
      metadata:
        environment: sandbox
    send_to: [device, inbox]
    presentation:
      group: Agent 执行异常
```

每条规则必须有唯一 id、match 对象，并选择非空 `send_to` 或 `record_only: true`。所有已写匹配项为 AND，未写的项不限制。tags_all 要求所有标签存在，metadata 按字面键名与严格标量类型比较，null 不等于缺失。

规则按配置顺序扫描，命中目标取并集；同一目标仅创建一个投递，首个命中规则的 presentation 生效。presentation 目前仅 group，供 Bark 使用。单消息最多 32 个目标；超限返回 422，全部不入队。

启动时检查静态授权，省略 source 的规则必须对所有来源都合法。来源只能提交业务字段，不能在消息中指定 destinations 或覆盖路由。没有命中任何规则时返回 `422 no_route`。

## 仅记录与异常推送

执行 `ringlet init --record-only --source nas` 可生成只收集历史的配置。启动后执行 `ringlet test`，结果应为 `recorded`。用 `ringlet list --source nas --status recorded` 查看。仅记录的来源允许 `allowed_destinations: []`，目标表可为空。

需要提醒异常时，先配置目标并在对应来源的 `allowed_destinations` 中授权。下面的规则适用于已授权 `device` 的 `agent_runner`。

```yaml
routes:
  - id: collect
    match: { source: agent_runner }
    record_only: true
  - id: alert
    match: { source: agent_runner, severity: error }
    send_to: [device]
```

仅记录规则必须显式写 `true`，禁止同时填写 `send_to` 或 `presentation`。只有留档规则命中时，服务保存消息与幂等记录，立即进入 `recorded` 终态，投递和尝试数都为零。历史保留从接收时刻起算，消息期限不影响历史查询。来源配额和幂等保留期照常生效。

如果同时命中推送规则，服务保存一份消息并向所有命中目标投递，使用普通投递状态。推送目标无法预处理或队列已满时，整个提交失败。修改规则后以旧键重放仍返回原结果。

## providers：额外 HTTP 协议

`providers` 可省略。该节声明协议，destinations 绑定具体目标与凭据。见 [HTTP 配置示例](../examples/http-provider.example.yaml) 和 [通道参考](providers.md)。没有动态 npm 包、脚本表达式或模板执行。
