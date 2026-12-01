# 投递通道参考

Bark、Server酱、Webhook、飞书和 Lark 自定义机器人均有内置 provider。额外 HTTP 服务通过 YAML 声明。每一路独立保存状态、超时和重试。供应商接受为 accepted，不保证设备展示、微信到账或用户已读。

## 内置通道

| 通道 | 凭据文件 | options | 成功条件 |
|---|---|---|---|
| `bark` | 纯文本设备 key | `base_url`、`archive`、`level`、`group`、`ttl` | HTTP 2xx 且 JSON code 为数字 200 |
| `serverchan` | 纯文本 SendKey | `channel`，默认字符串 `"9"` | HTTP 2xx 且 JSON code 为数字 0；若有 data.errno，也必须为数字 0 |
| `webhook` | 无 | 必填 `url`、可选 `export` | 任意 HTTP 2xx；允许空响应，如 204 |
| `feishu-bot`、`lark-bot` | JSON，必填 `webhook_url`，启用签名校验时填写 `signing_secret` | 空对象 | HTTP 2xx 且 JSON `code` 为数字 0，缺少 `code` 时兼容 `StatusCode` |

Bark 默认 base_url 为 `https://api.day.app`，archive=true、level=active，ttl 不设置。archive 控制 isArchive，ttl 是服务方/客户端的展示保留参数，与队列 expires_in_seconds 无关；具体效果依赖 Bark 版本。level 可为 passive/active/timeSensitive/critical，消息 severity 不自动映射 level。路由 presentation.group 优先于目标 group。base_url 可用自托管 Bark 地址，不能含用户名密码或 fragment。key 会在发送时加入路径，不写日志或任务快照。

Bark 发送 title/body、可选 subtitle/url/group；Markdown 原文透传，没有文本转换器。稳定通知 ID 使用 delivery ID 的 SHA-256 截断，长度不超过 APNs 的 64 字节限制。InvalidCollapseId 即使伴随 HTTP 500 也记永久失败。

Server酱只支持此处的 SCT HTTP 接口：`https://sctapi.ftqq.com/<SendKey>.send`。title 截为 32 个 Unicode 码点，body 原文作为 desp，url 追加为正文中的链接文本；subtitle 当前不转发。short 截取 body 前 64 码点，noip=1。最终 desp 超过 32768 UTF-8 字节时，整条消息在入队前返回 unsupported_content。channel 最多两个数字通道值，用 `|` 分隔，不填写使用 `"9"`。尚未查询异步回执，因此入队成功也不等于微信投递成功。

业务失败的未知 2xx 响应按 invalid_response 有限重试；通用 HTTP 408/429/5xx 可重试，其余非 2xx 永久失败，重定向拒绝跟随。已知 Bark 429 业务码也可重试。

## 飞书与 Lark 自定义机器人

在群内添加自定义机器人，复制对应机器人的 Webhook URL。把 URL 和签名密钥存入仅部署用户可读的 JSON 文件。飞书和 Lark 各自使用对应群提供的 URL。Ringlet 每次发送都会读取凭据，并在配置 `signing_secret` 时用当前 Unix 秒数计算签名。按需满足群机器人设置的关键词和出口 IP 限制。

现有 `ringlet init` 配置可以用下方条目替换 `destinations.local-hook`，来源授权和路由继续引用同一个目标。直连 Lark 时将 provider 改为 `lark-bot`。更换已有目标的接收群时按 [配置参考](configuration.md#destinations接收目标) 提升 `identity_version` 或新建目标 ID。

```yaml
destinations:
  local-hook:
    provider: feishu-bot
    identity_version: "1"
    credential_file: ./secrets/group-robot.json
```

本机验证时，将 `{"webhook_url":"http://127.0.0.1:8788/feishu"}` 写入凭据文件，并在另一个终端从仓库根目录运行 `pnpm mock`。测试 Lark 时将路径改为 `/lark`。运行 `ringlet config check`，再用 [README 上手命令](../README.md#三分钟上手) 发送普通消息并检查状态。模拟接收端按机器人协议应答。

实际部署只使用 HTTPS Webhook URL，回环地址允许 HTTP 供本机 mock 使用。URL、签名密钥和生成的签名均不进入任务快照。文本由 `title`、`body` 和可选 `url` 以空行拼接。Markdown 保留原文，metadata 和 extensions 均不发送。两份官方指南的请求体上限均为 20 KB，Ringlet 按 20,000 字节检查序列化 JSON，并预留签名空间。超限返回 `422 unsupported_content`。

机器人签名使用 `timestamp + "\n" + signing_secret` 作为 HMAC-SHA256 的键，对空内容计算并做 Base64 编码。机器人要求签名时间戳与服务端相差不超过一小时。业务码 `11232` 代表限流，Ringlet 会重试。`19021`（签名或时间戳）、`19022`（IP 白名单）、`19024`（关键词）和 `9499`（请求格式）会标记为永久失败。

验证覆盖本机 mock 收发、签名、凭据轮换和响应分类。真实群收件待验证。 [飞书自定义机器人指南](https://open.feishu.cn/document/client-docs/bot-v3/add-custom-bot) · [Lark 自定义机器人指南](https://open.larksuite.com/document/client-docs/bot-v3/add-custom-bot?lang=en-US)

## Webhook 出站协议 v1

Webhook 用 POST JSON 发送下列信封。message 为规范化入站字段，带固定默认值。message_id 对应同一入站事件，delivery_id 对应该目标投递，重试保持不变。接收方应以 delivery_id 幂等处理，提交成功后再返回 2xx。

```json
{
  "message_id": "msg_00000000-0000-4000-8000-000000000001",
  "delivery_id": "del_00000000-0000-4000-8000-000000000002",
  "message": {
    "type": "agent.run.completed",
    "title": "Agent 执行完成",
    "body": "示例 Agent 已生成文档草稿。",
    "format": "text",
    "severity": "info",
    "tags": [],
    "expires_in_seconds": 1800,
    "metadata": {},
    "extensions": {}
  }
}
```

默认 metadata/extensions 均为空对象。只有管理员允许的字段可出站，键名按字面值处理：

```yaml
destinations:
  audit:
    provider: webhook
    identity_version: "1"
    options:
      url: https://receiver.example.com/notify
      export:
        metadata_keys: [environment, service.name]
        extension_namespaces: [com.example.agent]
```

export 不控制标准字段，title/body/url/subject 等标准业务字段仍会发送。不要把不应发送给接收端的秘密放入这些字段。需要定制负载或认证，使用下面的声明式 HTTP。options 中不得嵌入密钥，所有 options 都会作为非秘密配置持久化。

## 声明式 HTTP

完整可合并配置见 [示例](../examples/http-provider.example.yaml)。协议定义 driver=http，options_schema 与 credentials_schema 均为 Ajv 校验的 JSON Schema；使用静态本地 schema，不远程下载 $ref。凭据文件为 JSON 对象，secret 引用字段需在 credentials_schema.properties 声明。省略 `credential_file` 时用空对象校验凭据。只有 schema 接受空对象时配置才能通过，引用了可选凭据的字段应设置 `omit_if_missing: true`。

request 支持固定 http/https URL、POST/PUT、json/form 编码；不支持动态 URL、文件上传、认证刷新、多步签名或执行脚本。endpoint 为管理员受信任配置，可以指向内网；当前没有 DNS/私网阻止规则，发送者不能修改 endpoint。

body 是一层字段到映射描述的对象。每个描述仅能包含 field/option/secret/literal 四者之一，以及可选布尔 omit_if_missing。不是递归模板。literal 或引用的值可以是 JSON 对象/数组（仅 JSON 编码）。

| 指令 | 例子 | 行为 |
|---|---|---|
| `field` | `{field: message.title}` | 入站标准字段或服务端 ID |
| `option` | `{option: target}` | 引用 options_schema.properties 声明的目标选项 |
| `secret` | `{secret: api_key}` | 发送时从当前凭据文件注入，可用于 body 或 header |
| `literal` | `{literal: false}` | 固定 JSON 值，保留类型，不执行插值 |

field 白名单：message.title/body/type/severity/format/url/subtitle/subject/occurred_at/correlation_id/tags、message_id、delivery_id、presentation.group。metadata 使用 `message.metadata.<字面键>`，extensions 使用 `message.extensions.<完整命名空间>`，需在 provider.export.metadata_keys/extension_namespaces 明确列出；不能读取任意深层路径。extensions 导出的是整个命名空间对象。

未提供的字段若 omit_if_missing=true 则完全省略（不同于 null、false 或空字符串）。非 secret 的必需字段缺失在 prepare 阶段拒绝整条消息；轮换后的凭据缺失在发送阶段失败。form 为单层标量，null 转字符串 `"null"`，boolean 转 `"true"`/`"false"`；对象/数组不可用。Header 仅允许非对象标量且不含 CR/LF；Host、Content-Length、Connection 等传输控制头禁止。Content-Type 由 encoding 决定。

response.accepted.http_status 必须为 2xx 的非空数组，可附加 json_equals 数组；所有接受条件为 AND。每个条件为 `{path: [data, code], value: 0}`，path 为字面键/数组索引列表，value 为 JSON 标量，严格类型比较。永久/重试业务错误各为 OR；优先级为 permanent_errors → retryable_errors → accepted → HTTP 默认分类。相同 path/value 重复出现在规则中启动即拒绝。

读取响应体最多 64 KiB。网络/超时/超大响应有限重试；非 JSON 无法满足 JSON 条件。仅当 accepted 条件匹配时，从 provider_message_id_path 提取字符串/数字 ID（最多 256 字符），不会返回原始响应。所有规则错误码须为固定的小写安全标识。

[通道预设](../examples/providers/README.md) 提供飞书、钉钉、企业微信、Telegram、Discord 和 ntfy 的 YAML、字段限制及本机 mock 验证入口。

## 历史任务与配置变更

入队时保存映射、选中内容、无密钥 options、响应规则、超时和重试策略，发送时只注入当前凭据。修改 providers 定义不会重新渲染老任务。删除目标或改其身份/options，使历史任务永久失败；更换接收人必须提升 identity_version。

默认 Webhook 导出策略的修正只作用于新任务，已有 prepared_json 保留原内容。升级前需检查或排空历史队列，不能假设新策略会改写旧任务。
