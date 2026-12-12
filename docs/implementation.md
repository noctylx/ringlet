# 实现状态

此页描述当前源码的能力。已发布版本和后续修复见[变更记录](../CHANGELOG.md)，后续设计目标见[路线图](roadmap.md)。

## v0.3 开发版

- `stats` 按投递统计活动队列、计划退避、最老待处理任务、调度等待和终态失败原因。[统计口径](design/operations.md#判断队列是否积压)
- `retry DELIVERY_ID --reason "修复说明"` 在停服时只将指定失败目标重新排队。`inspect` 提供原始尝试、轮次和管理操作。复用已有 v1、v2 表结构。[离线重试](design/operations.md#仅重试失败目标)
- 可选 `/metrics` 采用独立令牌。启用后采集队列、进程资源、事件循环延迟和投递尝试结果。[监控配置](configuration.md#监控采集)

## v0.2 开发版

- `init --template generic` 接入任意合法事件，可指定来源名和五种内置通道。`test` 通过运行中的服务试发并查询状态。[初始化与试发](configuration.md#初始化与试发)
- `list` 按来源、接收时间、事件类型、目标及两级状态查询。`route explain` 在本机预览规则、目标与通道限制。[运行说明](design/operations.md)
- `init --record-only` 生成仅记录配置。`record_only: true` 路由可与异常推送并用，留档消息使用独立的 `recorded` 终态和历史容量。[仅记录与异常推送](configuration.md#仅记录与异常推送)
- SQLite v1 → v2 事务迁移覆盖旧任务恢复、同键重放和迁移失败回滚。旧程序需要配套的 v1 快照。[备份、升级与回滚](deployment.md#备份升级与回滚)

## v0.1.1 待发布修复

- 调度器在新消息提交、并发位释放或重试到点时检查可用目标。另一路请求挂起时，空闲目标仍可开始投递。
- SQLite 写锁争用导致入队事务未开始或已回滚时，服务返回 `503` 并退还本次配额。调度器遇到同类争用会稍后再扫描。结果写回失败仍按租约恢复流程处理。

## 已实现

- OpenAPI 3.1 与响应 JSON Schema，统一请求 ID/错误信封、精确 Retry-After 与 410 消息 ID。
- Webhook 显式字段导出、声明式通道预处理检查、文档生成核对与 CI 配置。
- [中文 README](../README.md) 与 [英文 README](../README.en.md) 提供相同的上手、配置和部署入口，页首互相链接并显示主分支 CI 状态。

- 单 package TypeScript 服务，Fastify HTTP 入口；默认 `127.0.0.1:8787`，监听地址和端口可配置。
- SHA-256 来源令牌、固定长度比较、来源隔离查询、来源 token bucket 限流。
- JSON Schema + Ajv 入站校验、语义预算与规范化；四级 severity、metadata、extensions。
- 按 source/type/severity/tags_all/metadata 进行 AND 匹配；目标取并集，首条规则决定该目标展示配置。
- SQLite 事务迁移、WAL/FULL、幂等、容量原子检查、独立投递和 attempts 记录。
- 全局/每目标并发、单飞 tick、租约、未知结果恢复、条件结果提交、消息到期、历史清理和幂等墓碑。
- 指数表退避与 0.8–1.2 抖动、Retry-After（最多一天）、有限重试、请求超时、64 KiB 响应限制、拒绝重定向。
- 内置 Bark、Server酱、Webhook、飞书和 Lark 自定义机器人。飞书和 Lark 使用标准消息字段生成文本，Webhook URL 与可选签名密钥从凭据文件读取。通过 YAML 定义额外 HTTP 通道，支持 JSON/form、字段/选项/密钥/字面量映射和业务码分类。
- 无密钥任务快照、显式 metadata/extensions 导出、目标身份指纹；旧任务不根据新规则重建。
- SQLite 辅助锁文件上的 OS 独占锁：跨进程拒绝同库第二个调度器，崩溃后释放，无需删除 PID 文件。
- 默认 `init` 生成 Webhook 配置、来源令牌和哈希，以及完成、失败和通知事件的路由。`config check` 校验配置。`serve` 提供存活/就绪检查，SIGTERM 停止领取并等待在途任务。
- `send` 支持两种互斥的输入方式。可用 `--file` 提交 JSON，也可直接提供必填的 `--type`、`--title`、`--body`，以及可选的 `--severity`（默认 `info`）和可重复的 `--tag`。两种方式都需要 `--token-file`，并使用服务端同一套幂等规则。直接传参按消息 v1 契约在本地校验。
- 存储落结果失败时停止新领取、等其他在途结果收尾，再退出；未保存结果通过租约恢复。
- [Docker Compose](deployment.md#docker-compose) 提供非 root 镜像、本机卷和 mock 接收端。CI 为 Linux amd64 和 arm64 分别构建、收发并验证容器重建后的幂等重放。
- [集成示例](../examples/integrations/README.md) 覆盖 Claude Code Stop 和 Notification、Codex Stop、GitHub Actions 及 cron + curl，使用本机 mock 核对请求。
- [声明式通道预设](../examples/providers/README.md) 覆盖六个通道，测试验证请求体和接受条件。嵌套文本对象使用明确导出的扩展。含 URL 凭据的通道通过受信任的中继保留凭据。

## 当前边界

- 供应商接受请求记为 `accepted`，不代表手机展示或微信收到；未实现 Server酱异步回执查询。
- 人工重试需要停止对应实例。过期延期、配置热更新和 UI 尚未实现。
- 投递为至少一次尝试语义：远端已接受但本地未记录时，恢复可能重复。Bark 使用稳定短 ID 降低影响。
- 任务快照支持 payload v1。服务初始化空库、升级 v1 库或直接打开 v2 库。
- `send` 单次调用，不自动重试；未提供 `--key` 时生成随机键。调用失败再次运行时必须显式复用原键。
- `list`、`inspect` 和 `stats` 只读本地数据库，输出标识、时间、状态、计数和安全错误码。`inspect` 还显示管理员填写的重试原因。本机文件权限承担管理授权。
- Bark 丢弃不支持字段。Server酱标题截为 32 码点、最终 desp 超出 32 KiB 时在入队前拒绝。`route explain` 输出预处理提示，Markdown 原文交给通道。
- 没有高精度实时/严格顺序保证；空闲每秒扫描，系统时钟需正常校准。显著时钟跳变告警尚未实现。
- 本地文件系统单实例；不支持 NFS、SQLite 网络盘、多副本调度和 Node cluster。SQLite 辅助 `.lock` 文件不可在运行中删除或替换。
- 凭据文件在每次发送时读取；配置结构需重启生效。更换接收人需提升 identity_version，密钥轮换保留版本。
- 默认关闭指标和逐条请求日志。启用指标后，由外部监控系统配置告警。

## 实际验证

测试覆盖领域、HTTP、通道、配置、进程生命周期，以及 README 入口与 CI 矩阵。本地已通过类型检查、完整测试、文档检查及构建。GitHub Actions 在 Linux 上使用 Node.js 22 和 24，依次执行类型检查、测试、文档检查、构建和 npm 包验证。工作流在 `main` 或 `ci/**` 分支收到推送时运行，也为拉取请求运行。具体平台、版本及验证记录见 [发布指南](releasing.md#支持矩阵)。

`0.1.0` 已发布到公共 npm。从空缓存和临时全局前缀按包名安装，两份 README 的上手示例均已用本机模拟接收端跑通。`inspect` 返回 `accepted`，同键重放返回同一消息 ID 和 `duplicate=true`。公共下载包与发布前验证过的压缩包 SHA-256 一致。 [npm 安装说明](deployment.md#npm-安装) · [发布条件](roadmap.md#发布条件)

测试先于实现运行并观察失败，再逐项补齐实现。Vitest 覆盖消息契约、HTTP 来源鉴权与并发幂等、原子容量、独立重试、租约恢复、TTL/清理、慢目标、配置化通道、字段类型、密钥快照隔离、限流、目标删除、Retry-After、Server酱业务码和存储落结果故障。

飞书和 Lark 通过本机 HTTP mock 验证普通消息、签名、凭据轮换、限流和拒绝响应，并核对 SQLite 任务快照不含凭据。另有无认证 ntfy 和新初始化路由的验证。

CLI 测试覆盖缺少必填参数、字段值无效，以及直接传参和 `--file` 混用的情况。子进程集成测试使用本机临时端口启动服务，直接传参提交虚构事件，通过模拟接收端确认投递，并查询状态。SIGKILL 后用同库重启，直接传参或改用 `--file` 以同键重放均返回原消息 ID，无重复投递；同键更改正文则返回冲突。最后验证 SIGTERM 正常退出。

积压验收在独立服务进程中暂停本机接收端响应，核对满队列拒收、重放、恢复和资源指标。长期负载、完整满盘故障与真实供应商收件仍待验收。[验证方法](design/verification.md#队列突发与恢复)
