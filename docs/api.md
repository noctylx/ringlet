# HTTP API

本文描述当前源码提供的消息 v1、健康检查和可选指标接口。版本差异见[实现状态](implementation.md)。

字段完整定义以 [消息格式 v1](message-format.md) 和 [JSON Schema](../schemas/message-v1.schema.json) 为准。本页描述提交与查询行为。

## 认证和限制

机器可读契约：[OpenAPI 3.1](openapi.json)、[响应 Schema](../schemas/responses-v1.schema.json)。客户端重试与版本策略见 [接入指南](integration.md)。

提交必须使用 `Content-Type: application/json`，可带 charset；非 JSON 类型返回 415。Bearer scheme 大小写不敏感，令牌值大小写敏感。401 带 `WWW-Authenticate: Bearer realm="ringlet"`。

所有响应带服务端生成的 `X-Request-ID` 和 `Cache-Control: no-store`；不采信客户端提交的追踪 ID。错误中的 request_id 与响应头一致。

`/v1/messages` 及其子路径要求 `Authorization: Bearer <source-token>`。来源身份从令牌获取，消息体禁止指定 `source` 或接收端凭据。来源只能查看自己的消息，查询其他来源的消息与不存在均返回 404。健康检查公开，`/metrics` 使用独立监控令牌。

默认请求体上限 64 KiB，标题 256 个 Unicode 码点、正文 16,384 个码点、标签最多 16 个、每标签 64 个码点；字节上限与字段上限都要满足。未知字段拒绝，避免拼写错误被静默忽略。供应商进一步限制由渲染层处理。

## 提交通知

`POST /v1/messages`

```http
Authorization: Bearer <source-token>
Idempotency-Key: agent-run:sample-001:failed
Content-Type: application/json
```

```json
{
  "type": "agent.run.failed",
  "title": "Agent 执行失败",
  "body": "示例 Agent 未能完成文档整理。",
  "format": "text",
  "severity": "error",
  "tags": ["agent", "sandbox"],
  "url": "https://example.com/agent/runs/sample-run-001",
  "occurred_at": "2030-01-02T12:00:00Z",
  "expires_in_seconds": 1800
}
```

| 字段 | 约定 |
|---|---|
| `type` | 必填，1–128 个 ASCII 字符，点分小写标识，例如 `agent.run.completed` |
| `title` / `body` | 必填，非空 |
| `subtitle` | 可选，最多 256 码点；Server酱当前不转发 |
| `format` | `text` 或 `markdown`；默认 `text` |
| `severity` | `info`、`warning`、`error`、`critical`；默认 `info` |
| `tags` | 默认空数组；去重排序后参与哈希 |
| `url` | 可选，仅 http/https，作为通知点击链接；服务器不主动抓取 |
| `occurred_at` | 可选，显式时区的 RFC 3339 时间；仅表示业务发生时间 |
| `expires_in_seconds` | 可选，默认 1800；正整数，受来源上限约束，全局上限 86400 |
| `subject` | 可选，业务对象标识，不用作去重键 |
| `correlation_id` | 可选，跨事件关联同一流程，不用作去重键 |
| `metadata` | 默认 `{}`；受限扁平标量，可精确匹配路由 |
| `extensions` | 默认 `{}`；命名空间下的结构化业务数据，不自动向外转发 |

期限从首次接收成功时计算，occurred_at 不改变期限。幂等键必填、1–128 个可见 ASCII 字符（0x21–0x7E，不含空格）；应使用上游事件的稳定 ID，而非每次重试生成随机值。

持久事务成功返回 `202 Accepted`，并带 `Location: /v1/messages/{id}`：

```json
{
  "id": "msg_00000000-0000-4000-8000-000000000001",
  "status": "queued",
  "duplicate": false,
  "destinations": ["device", "inbox"],
  "expires_at": "2030-01-02T12:30:00Z"
}
```

只命中[仅记录规则](configuration.md#仅记录与异常推送)的消息同样返回 `202` 和 `Location`，直接进入 `recorded` 终态。

```json
{
  "id": "msg_00000000-0000-4000-8000-000000000005",
  "status": "recorded",
  "duplicate": false,
  "destinations": [],
  "expires_at": "2030-01-02T12:30:00Z"
}
```

同来源、同键且内容相同返回 `200 OK`，`duplicate: true`，其余显示原消息当前结果。同键内容不同返回 `409 idempotency_conflict`。

内容哈希由稳定序列化的全部规范化客户端字段计算，包括 metadata 和 extensions：固定协议默认值显式化、标签去重排序、对象键递归排序、时间规范到 UTC 毫秒，正文和数组顺序保留。不加入服务端生成 ID、接收时间、路由快照；客户端未提供的 occurred_at 不用当前时间补入哈希。已有幂等记录必须先识别，不能因当前规则改变而重建目标；扩展字段内容变化也会造成 409。

正文已清理但幂等记录仍存在时，相同内容提交返回 `410 message_pruned`，error.message_id 为原消息 ID，明确不会重新入队；内容不同仍为 409。幂等保留期结束后同键可能被当成新事件，必须在文档与客户端约定中说明。

## 查询状态

`GET /v1/messages/{id}`

```json
{
  "id": "msg_00000000-0000-4000-8000-000000000001",
  "status": "retrying",
  "created_at": "2030-01-02T12:00:00Z",
  "expires_at": "2030-01-02T12:30:00Z",
  "deliveries": [
    {
      "id": "del_00000000-0000-4000-8000-000000000002",
      "destination": "device",
      "status": "accepted",
      "attempts": 1,
      "deadline_at": "2030-01-02T12:30:00Z",
      "accepted_at": "2030-01-02T12:00:01Z"
    },
    {
      "id": "del_00000000-0000-4000-8000-000000000003",
      "destination": "inbox",
      "status": "retrying",
      "attempts": 2,
      "deadline_at": "2030-01-02T12:30:00Z",
      "next_attempt_at": "2030-01-02T12:00:30Z",
      "last_error": {"code": "provider_rate_limited"}
    }
  ]
}
```

只有 `recorded` 消息的 `destinations` 和 `deliveries` 数组为空。它没有出站请求，`expires_at` 延续统一的消息期限字段，历史清理由服务端保留期决定。

来源可见接收端别名和安全摘要，不返回原始供应商响应、凭据、含凭据的 URL 或回执查询密钥。历史查询、详细尝试记录与全局统计通过本机 list、inspect 和 stats CLI 提供。

每路 `deadline_at` 表示投递期限，当前等于消息 `expires_at`。管理员[离线重试](design/operations.md#仅重试失败目标)时保留该期限、投递 ID 和累计 `attempts`，该路状态从 `failed` 回到 `pending`。来源可继续用原消息 ID 查询。`accepted` 仅代表供应商确认。

## 错误

```json
{
  "error": {
    "code": "no_route"
  },
  "request_id": "req_00000000-0000-4000-8000-000000000004"
}
```

| HTTP | code | 行为 |
|---|---|---|
| 400 | `invalid_request` / `invalid_message` | JSON、字段或幂等键无效 |
| 401 | `unauthorized` | 认证无效 |
| 404 | `not_found` | 消息不存在或无权访问 |
| 409 | `idempotency_conflict` | 同键不同内容 |
| 410 | `message_pruned` | 幂等记录仍在，消息正文已清理 |
| 413 | `payload_too_large` | 请求字节数超限 |
| 415 | `unsupported_media_type` | 必须 JSON |
| 422 | `no_route` | 没有命中推送或仅记录规则 |
| 422 | `unsupported_content` | 目标无法预处理这条消息，全部目标均未入队 |
| 429 | `rate_limited` | 来源限流，带 Retry-After |
| 503 | `queue_unavailable` | 容量不足或数据库不可写，未接收 |

上游收到 202/200 后无需重复提交；连接超时、429、503 时复用幂等键退避重试，其他 4xx 通常先修正请求。供应商错误不会使已入队请求重新返回提交失败，结果通过状态接口查询。

## 监控指标

`GET /metrics` 默认关闭，返回 `404`。配置 `server.metrics_token_hash_file` 后，采集端使用 `Authorization: Bearer <metrics-token>`。令牌无效或使用普通来源令牌时返回 `401`。成功时返回 Prometheus 文本格式，内容类型为 `text/plain; version=0.0.4`。监控令牌只允许采集指标。[配置与采集](configuration.md#监控采集)

| 指标 | 含义 |
| --- | --- |
| `ringlet_ready` | 就绪状态，1 表示可用 |
| `ringlet_queue_capacity` | 配置的活动投递上限 |
| `ringlet_queue_active`、`ringlet_queue_ready`、`ringlet_queue_scheduled`、`ringlet_queue_sending`、`ringlet_queue_past_deadline` | 占用、待调度、退避、在途、过期待清理，口径与 [stats](design/operations.md#判断队列是否积压) 一致 |
| `ringlet_queue_oldest_wait_seconds`、`ringlet_queue_oldest_due_seconds` | 最老待发送任务年龄和最久调度等待时间 |
| `ringlet_delivery_attempts_total{outcome}` | 本进程已保存的尝试结果计数，标签固定为 `accepted`、`retryable`、`permanent_failure` 和 `unknown`。租约恢复时计入 `unknown`，进程重启后计数从零开始 |
| `ringlet_event_loop_delay_p99_seconds`、`ringlet_event_loop_delay_max_seconds` | 上一个完整 60 秒窗口的事件循环延迟，采样分辨率为 20 毫秒。首个窗口使用当前样本，尚无样本时为零 |
| `ringlet_process_resident_memory_bytes`、`ringlet_process_cpu_seconds_total` | 进程当前常驻内存和累计 CPU 时间 |

## 健康与客户端

- `GET /health/live`：精简存活结果。
- `GET /health/ready`：数据库与调度器就绪；200 或 503。公开响应只含安全的简要状态。
- `ringlet send` 是单次 HTTP 客户端。可用 `--type`、`--title`、`--body` 直接传参，也可单独用 `--file` 提交 JSON。两种方式都需要 `--token-file`。省略 `--key` 时生成随机键；重试时应显式复用原键和原消息。
- 发送端客户端 SDK 可在 API 稳定后补充；它与投递适配器无关，第一版 curl 和原生 fetch 示例即可。

普通发送者不传 `destinations`。希望按业务切换目标时，通过 type/tags 和预设路由表达，授权边界留在服务端。

扩展字段内放任意通道参数不会触发执行。严重程度只表达业务含义，不自动启用高音量、穿透静音或发送抢占；这些能力由服务端规则与接收端配置决定。

当前聚合状态为 pending/sending/retrying/accepted/partial/failed/expired/recorded。partial 表示全部任务已终结，但仅部分目标 accepted。错误响应包含安全 code 与 request_id，410 额外含 error.message_id。

来源提交配额采用连续补充的 token bucket，容量等于 rate_limit_per_minute；429 的 Retry-After 为至少一个额度可用所需秒数，向上取整。已存在的相同幂等重放不消耗配额；GET 不受此提交配额限制。
