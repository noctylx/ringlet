# 消息格式 v1

状态：v0.1 消息契约。本文定义业务语义，[JSON Schema](../schemas/message-v1.schema.json) 定义请求形状；服务端同时执行总字节、嵌套深度和来源权限检查。当前能力见 [实现状态](implementation.md)。

## 最小请求

`POST /v1/messages`，携带来源 Bearer 令牌和 `Idempotency-Key`。

```json
{
  "type": "agent.run.completed",
  "title": "Agent 执行完成",
  "body": "示例 Agent 已生成文档草稿。"
}
```

默认 `severity=info`、`format=text`、`tags=[]`、`metadata={}`、`extensions={}`、`expires_in_seconds=1800`。版本由 `/v1` 路径提供，不再添加重复的 `version` 字段。

## 等级

采用一个字段 `severity`，用于事件解释、路由和过滤：

| 值 | 中文 | 含义 | 示例 |
|---|---|---|---|
| `info` | 信息 | 正常事件或状态变化 | Agent 执行完成 |
| `warning` | 警告 | 风险或降级，需要关注 | 磁盘空间偏低、一次任务异常后恢复 |
| `error` | 错误 | 已发生的失败，通常需要处理 | Agent 执行失败 |
| `critical` | 严重 | 影响重大，需要尽快处理 | 核心服务不可用、数据损坏风险 |

固定次序为 `info < warning < error < critical`，不按字符串排序。首版路由精确匹配；以后可以扩展 `severity_at_least`，当前不在配置中使用。

“成功”由 `type=agent.run.completed` 等业务类型表达，仍为 `severity=info`。不用 `success` 混入严重程度。`debug` 属于日志，不设为通知等级。

等级不是发送队列优先级，也不直接要求手机响铃或穿透静音。首版按 next_attempt_at、入队时间和 ID 调度；高等级不抢占、不豁免限额。若以后需要排队优先级，应独立设计并处理低等级任务饥饿问题。

等级也不改变消息投递状态：`error` 通知可以投递成功，`info` 通知也可能投递失败。

## 标准字段

字符串长度按 Unicode 码点计，不使用 JavaScript `.length` 直接代替。JSON 总体上限为 64 KiB UTF-8 字节；以下上限必须同时满足。控制字符和仅空白标题/正文应拒绝，正文允许换行和制表符。

| 字段 | 必填 / 默认 | 限制与语义 |
|---|---|---|
| `type` | 必填 | 1–128 字符，点分小写标识，如 `agent.run.failed`、`agent.run.completed`；由 schema 约束 |
| `title` | 必填 | 非空，最多 256 码点，适合卡片标题 |
| `body` | 必填 | 非空，最多 16,384 码点，纯文本或 Markdown |
| `subtitle` | 可选 | 非空，最多 256 码点，补充上下文 |
| `format` | `text` | `text` / `markdown`，只影响 body；不支持 HTML |
| `severity` | `info` | 上述四级 |
| `tags` | `[]` | 最多 16 个非空标签，每个最多 64 码点；区分大小写，去重排序 |
| `url` | 可选 | 最多 2048 码点，合法 http/https URL，不含用户名密码，作为点击目标 |
| `occurred_at` | 可选 | 有显式时区的 RFC 3339 时间，小数秒最多 3 位，不接受闰秒；存储时统一 UTC 毫秒精度 |
| `expires_in_seconds` | `1800` | 1–86400 正整数，另受来源配置上限约束；从首次成功接收计算 |
| `subject` | 可选 | 最多 256 码点的业务对象标识，例如 `agent-run:sample-agent` |
| `correlation_id` | 可选 | 最多 128 个 ASCII 标识字符，关联同一工作流中的多条消息 |
| `metadata` | `{}` | 有限的扁平标量属性，可用于规则匹配和追查 |
| `extensions` | `{}` | 按命名空间分组的结构化业务数据 |

可选字段省略，不使用 null 代表“未提供”。metadata 和 extensions 内允许 null，但 null 与字段缺失不相等。source、服务器消息 ID、投递状态、重试次数和通道凭据均为服务端数据，不允许混入请求顶层。

subject 表示“哪个对象”，correlation_id 表示“哪次流程”，HTTP 幂等键表示“哪一个事件”。同一次 Agent 执行的开始、结束可共用 correlation_id，但必须使用不同幂等键。业务对象标识也可能敏感，不自动写日志。

## 扩展字段

### metadata：扁平、可路由

```json
{
  "metadata": {
    "environment": "sandbox",
    "agent": "sample-agent",
    "region": "example-region",
    "attempt": 2,
    "recovered": false
  }
}
```

最多 32 项，键为 1–64 个小写字母、数字、下划线、中划线或点，须以字母开头。值仅为 string / number / boolean / null；字符串最多 256 码点，数字须为有限数，整数须在 JS 安全整数范围内。metadata 序列化后不超过 4 KiB。

首版支持 `match.metadata` 的严格类型等值匹配，例如数字 2 不匹配字符串 "2"。key 为字面键名，`service.name` 不代表路径访问。每个列出的键都须存在且相等，空匹配对象视为不限制。

metadata 不自动拼入通知正文，不用作授权依据，也不自动转发给外部 Webhook。来源身份和接收端权限由认证与服务端配置决定。

### extensions：有命名空间的业务结构

```json
{
  "extensions": {
    "com.example.agent": {
      "duration_seconds": 42,
      "artifact_count": 3,
      "warnings": ["example warning"]
    }
  }
}
```

建议使用反向域名式命名空间，首版要求至少两个点分段，如 `com.example.agent`。每个命名空间的根必须为对象；内部可包含对象、数组和 JSON 标量。数字范围与 metadata 相同，大整数和高精度业务数值使用字符串。

最多 8 个命名空间、名称最多 128 个 ASCII 字符，总体序列化后不超过 8 KiB；每个容器最多 64 项/元素，字符串最多 4096 码点，从命名空间根对象计最多 5 层容器嵌套。拒绝所有层级的 `__proto__`、`prototype`、`constructor` 键。解析对象和模板读取仍须采用安全实现，不能只依赖键黑名单。

首版仅保存 extensions，不支持按其深层内容路由，也不支持在模板中执行表达式。通用 Webhook 需要管理员显式列出允许转发的 metadata 键和扩展命名空间；未列出的字段不出站。

extensions 内出现 `bark`、`headers`、`url` 等键也只是业务数据，不执行，不覆盖接收端配置。不能通过 extensions 自由传入 Bark key、Server酱 SendKey、出站认证 Header 等供应商参数。

标准字段未知则拒绝；扩展命名空间未知但满足结构和大小约束则接受。对于多个来源之间需要长期共用的字段，优先考虑提升为有文档的标准字段，避免无限扩展。

## 完整示例

以下为独立虚构的 Agent 执行失败事件：

```json
{
  "type": "agent.run.failed",
  "title": "Agent 执行失败",
  "subtitle": "sample-agent · sandbox",
  "body": "示例 Agent 未能完成文档整理。",
  "format": "text",
  "severity": "error",
  "tags": ["agent", "sandbox"],
  "url": "https://example.com/agent/runs/sample-run-001",
  "occurred_at": "2030-01-02T03:04:05Z",
  "expires_in_seconds": 1800,
  "subject": "agent-run:sample-agent",
  "correlation_id": "sample-run-001",
  "metadata": {
    "environment": "sandbox",
    "agent": "sample-agent",
    "attempt": 2
  },
  "extensions": {
    "com.example.agent": {
      "duration_seconds": 42,
      "artifact_count": 0
    }
  }
}
```

## 幂等与字段变化

schema 默认值显式化，tags 排序去重，occurred_at 按同一时间点的 UTC 毫秒格式规范化；metadata 和 extensions 的对象键递归排序，数组保留顺序。除这些明确规则外，不修改正文、做 Unicode 归一化或自动增删字段。

全部规范化客户端字段参与内容哈希，包括 subject、correlation_id、metadata 和 extensions。同一幂等键重试却改变扩展字段或标题，返回 409。希望追踪变化但不改变原事件的流程，应生成另一条事件，而不是偷偷修改同键内容。

不存在的 occurred_at 不用接收时间补进哈希。标准默认值是 v1 固定协议值；管理员配置变化不能改变重放哈希。expires_in_seconds 的来源上限在识别已有提交之后验证，重放旧请求不重新延期。

## 通道展示与能力降级

| 通用字段 | Bark | Server酱 | 通用 Webhook |
|---|---|---|---|
| title | title，按通道限制渲染 | title，按通道限制渲染 | title |
| subtitle | subtitle | 当前不转发 | subtitle |
| body / format | 原文透传，不转换 Markdown | 原文作为 desp，超出字节预算拒绝 | body + format |
| url | 点击链接 | 正文中的安全链接 | url |
| severity | 参与服务器规则；铃声级别由配置决定 | 参与服务器规则 | severity |
| metadata / extensions | 不自动显示 | 不自动显示 | 仅管理员允许的字段可转发 |

服务器不抓取 notification URL 或 Markdown 图片，也不转换 Markdown。Server酱标题截断为 32 码点。用 [路由预览](design/operations.md#预览一条消息) 查看截断、字段过滤和超限提示。具体能力与长度边界见 [通道参考](providers.md)。

首版不提供客户端指定 sound、ttl、APNs level、任意 headers、HTML、附件、远程图片或可执行按钮。通道选项留在接收端/路由配置；后续若增加媒体与动作，应通过明确的能力模型扩展。

## 存储与日志

metadata 和 extensions 不是秘密存储区。正文、链接、业务对象和扩展字段都可能含敏感信息，默认不写访问日志、错误日志或指标标签；错误响应只给安全错误码和 request_id；410 另给原消息 ID，不回显失败值。日志使用服务端消息 ID 和 request_id 追查。

运行数据按保留策略进入受限数据库，不能将生产消息复制到公开样例。系统不会自动对任意上游业务内容完成语义脱敏；公开案例必须另行检查。详见 [脱敏核对记录](privacy-review.md)。
