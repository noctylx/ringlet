# 产品范围与规则

Ringlet 是单管理员、自托管、单实例的通知收集与分发平台。来源提交统一事件，服务器管理留档、接收端、授权、投递与结果。默认回环 HTTP，可通过 HTTPS 代理提供远程访问。

## 术语

| 对象 | 定义 | 独立虚构示例 |
|---|---|---|
| Source | 经过认证的提交者 | agent_runner |
| Message | 一条通知事件 | agent.run.completed |
| Destination | 一个接收设备或地址 | device、inbox |
| Provider | 投递协议实现 | Bark、Server酱、声明式 HTTP |
| Route | 匹配消息并选择目标 | Agent 完成发设备，失败发设备与收件端 |
| Delivery | 消息到某个目标的任务 | 设备已接受，收件端待重试 |
| Attempt | 一次发送尝试 | 第 2 次调用遇到限流 |

一个消息和目标组合只有一个 Delivery，同 provider 的不同设备是不同目标。

## 配置与消息分离

来源身份来自 Bearer 令牌，不读请求里的身份字段。普通发送者不能指定 destinations、密钥、Header 或出站 URL。type/tags/metadata 表达业务含义，由预先授权的规则选择目标。

severity=info/warning/error/critical 用于匹配，不表示队列优先级，不自动穿透静音。subject 表示业务对象，correlation_id 关联流程，幂等键标识独立事件。标准字段、扩展预算及规范化规则见 [消息格式](message-format.md)。

metadata/extensions 不自动出站；管理员按通道显式选择导出。标准 title/body/url 等仍会转发，不能当作秘密存储。通道的格式与长度行为见 [通道参考](providers.md)。

## 路由与持久性

规则内部条件为 AND，多条命中目标取并集；同一目标采用首条命中规则的展示参数。严格匹配 metadata 类型，没有路由返回 422。启动时拒绝未知引用与静态越权。配置冻结，修改后重启生效。

所有目标预处理成功后，在同一事务中检查容量、写消息、幂等记录与全部 Delivery，才返回 202。任何失败不会留下部分任务。重放不会根据新配置重建目标或延长期限。

仅命中 `record_only: true` 的消息直接以 `recorded` 状态留档，投递任务为零。若同时匹配推送规则，按目标并集推送并保留一条消息历史。[留档规则与容量](configuration.md#仅记录与异常推送)

## 可靠性表达

202 表示持久接收；accepted 表示供应商接受请求，不代表终端展示或阅读。未知远端结果可能在恢复时重复，消息也可能因期限或持续错误终结，不承诺绝对必达。幂等记录有保留窗口，过期后同键可能成为新事件。

提交者在未确认接收时复用同键和原内容重试，并负责自身事件持久化/对账。核心无法恢复从未提交的事件。已接收后的 failed/expired 不应由发送者自动换键补发。

管理员可用 `route explain` 预览规则、`test` 试发、`list` 查历史、`inspect` 查单条尝试、`stats` 看积压与失败原因。修复故障后，可在原期限内按投递 ID [离线重试失败目标](design/operations.md#仅重试失败目标)。详见 [实现状态](implementation.md) 与 [路线图](roadmap.md)。
