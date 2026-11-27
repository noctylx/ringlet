# 声明式 HTTP 通道预设

从对应 YAML 复制 `providers` 条目到 Ringlet 配置，添加 `destinations`、来源授权和路由。以下目标示例使用 ntfy 预设。将 `local-ntfy` 同时添加到来源的 `allowed_destinations` 和相应规则的 `send_to`。配置合并方式见 [通道参考](../../docs/providers.md#声明式-http)。

```yaml
destinations:
  local-ntfy:
    provider: ntfy
    identity_version: "1"
    options:
      topic: sample-events
```

运行 `pnpm test tests/deployment-examples.test.ts` 可在本机临时端口验证各预设的请求体与响应处理。运行 `pnpm mock` 后，上面的 ntfy 例子可使用默认的回环 URL。示例的凭据 schema 接受空对象，所以无认证目标可省略 `credential_file`。

| 预设 | 请求字段和限制 | 接受条件 |
|---|---|---|
| [飞书](feishu.yaml) | 文本机器人，整个请求不超过 20 KiB。`content.text` 来自扩展对象。 | HTTP 200 且数字 `code: 0` |
| [钉钉](dingtalk.yaml) | 文本机器人，建议将 `text.content` 保持在 18,000 UTF-8 字节以内。 | HTTP 200 且数字 `errcode: 0` |
| [企业微信](wecom.yaml) | 群机器人，`text.content` 最多 2,048 UTF-8 字节。 | HTTP 200 且数字 `errcode: 0` |
| [Telegram](telegram.yaml) | `sendMessage`，`chat_id` 为字符串，`text` 最多 4,096 字符。 | HTTP 200 且布尔 `ok: true` |
| [Discord](discord.yaml) | Webhook `content` 最多 2,000 字符，固定关闭 mentions。 | HTTP 200 或 204 |
| [ntfy](ntfy.yaml) | JSON 发布，`topic` 使用 1–64 个 ASCII 字母、数字、下划线或连字符，正文默认最多 4,096 字节，实际以服务端配置为准。 | HTTP 200，可读取回执 `id` |

前三项协议要求嵌套对象。发送者显式提供 `extensions["com.example.robot_text"]`，飞书用 `{"text":"Example completed"}`，钉钉和企业微信用 `{"content":"Example completed"}`。声明式映射可以转发整个扩展对象。请只在对象里包含要投递的字段，扩展对象和消息仍适用 [入站契约](../../docs/message-format.md) 的尺寸限制。预设不会自动转换 Markdown、截断文本或签名。发送者需确保内容符合通道限制。

示例 URL 默认指向本机。使用本页的声明式预设部署时，将飞书、钉钉、企业微信、Telegram 和 Discord 的 URL 凭据及签名留在受信任的中继端，Ringlet 只配置中继的固定地址。飞书或 Lark 群机器人也可以选择 [内置直连通道](../../docs/providers.md#飞书与-lark-自定义机器人)，使用标准 `title` 和 `body`。中继应保留表中列出的供应商接受信号。ntfy 可用兼容的自托管 JSON 发布地址。需要认证时，在目标的 `credential_file` 中提供 JSON 字段 `authorization`，包含完整 Authorization 头值。URL 会写入任务快照，凭据文件在发送时读取。预设维护可按表的六行拆分，每项独立维护 YAML、字段约束和 mock 断言。
