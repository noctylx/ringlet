# 发送端接入

服务端先配置来源、授权目标和路由，再将原始来源令牌交给发送者。所有消息通过同一个 `/v1/messages` 入口发送，无需 SDK。令牌仅代表来源，不包含目标的 Bark/Server酱凭据。

[Agent 与自动化集成示例](../examples/integrations/README.md) 提供 Claude Code、Codex、GitHub Actions 和 cron 的本机演示。

## 一条事件、一份固定内容、一个键

幂等键表示一个业务事件，按来源隔离；同键同内容返回原 ID，同键不同内容返回 409。示例 `agent-run:sample-run-001:failed`，长度 1–128 个 ASCII 可见字符（0x21–0x7E，不含空格）。不要每次 HTTP 重试生成新键，不要把检测时刻或会变化的标题重新写入同一事件。

如果发送者重启后还要继续重试，需要持久化“键 + 原消息内容”。一个从未提交到 Ringlet 的事件无法由聚合核心自动发现。Agent 执行结果对账由来源端完成。

## curl

本机初始化后可执行（远程将地址改为 HTTPS）：

```bash
SOURCE_TOKEN="$(cat secrets/source-token)"
curl --fail-with-body -i http://127.0.0.1:8787/v1/messages \
  -H "Authorization: Bearer $SOURCE_TOKEN" \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: agent-run:sample-001:completed' \
  --data-binary @examples/message.minimal.json
unset SOURCE_TOKEN
```

用响应中 Location 路径查询，附加同一 Bearer 令牌。每个响应的 X-Request-ID 均为服务端生成，可用于关联错误，不是幂等键。

## Node.js 原生 fetch

可直接运行 [示例脚本](../examples/send.mjs)：

```bash
node examples/send.mjs http://127.0.0.1:8787 secrets/source-token agent-run:sample-001:completed examples/message.minimal.json
```

示例只发一次请求，并输出响应状态和 JSON；失败后用相同参数重试，不会自动生成新键。生产环境建议上游持久化事件，然后采用有上限的退避重试。

## 应答与重试

| 结果 | 接入方行为 |
|---|---|
| 202 | 已持久接收，不用重提；按需查询各路结果 |
| 200 + duplicate | 原事件已接收；即使原投递 failed/expired，也不会再次发送 |
| 连接中断/超时 | 接收结果未知，复用原键和原内容重试 |
| 429 | 遵守 Retry-After；加适当抖动后重试 |
| 503 | 暂时无法接收，以同键退避重试 |
| 400/413/415/422 | 请求、路由或通道能力不符合要求；先修正原因 |
| 401 | 检查来源令牌，不要改用 SHA-256 哈希 |
| 409 | 同键内容发生变化，查明事件身份或内容冻结问题 |
| 410 | 历史正文已清理，墓碑仍阻止重发；error.message_id 为原 ID |

GET 的 404 同时表示不存在、已清理或不属于当前来源，不用于证明该事件从未接收。接收语义应以 POST 的幂等重放为准。

## 状态解释

首次 POST 有投递任务时返回 `queued`，GET 返回实际聚合状态。仍有任务活动时，聚合优先级为 retrying → sending → pending。全部终结后，全 accepted 为 accepted，部分 accepted 为 partial，没有 accepted 且有 failed 为 failed，其余为 expired。

启用[仅记录规则](configuration.md#仅记录与异常推送)前，确认客户端能处理 `recorded` 和空数组。只命中该规则的消息在首次 POST、重放和 GET 时均为 `recorded`。它只在本机留档，提交者无需轮询投递。`recorded`、`partial` 和 `queued` 都只用于消息级状态。

`accepted` 仅代表供应商确认，Server酱为异步入队，当前未查询微信回执。`failed` 和 `expired` 是已接收后的通道结果，发送方应保留原幂等键。管理员可在原期限内[离线重试失败目标](design/operations.md#仅重试失败目标)。此时原消息的状态可能从 `failed` 或 `partial` 回到活动状态，查询继续使用原 ID。

## v1 兼容约定

消息版本由 `/v1` 表达。入站未知字段拒绝；自定义数据放 metadata/extensions，不随意增加顶层键。JSON Schema 描述结构，额外语义预算见 [消息格式](message-format.md)。消息正文和 URL 不做 Unicode/HTML 清洗或自动抓取。

响应消费者应忽略将来新增的可选字段，并给未知状态/错误码保留兜底逻辑。当前发布的 schema 为精确验证基线；升级可加入可选响应字段，但不会无说明更改幂等默认值或删除已存在字段。改变入站既有语义或规范化规则需单独评估协议版本与迁移。

机器可读契约：[OpenAPI 3.1](openapi.json)、[消息 schema](../schemas/message-v1.schema.json)、[响应 schema](../schemas/responses-v1.schema.json)。OpenAPI 由 schema 生成；`pnpm docs:check` 检查是否过期，不运行独立文档服务器。
