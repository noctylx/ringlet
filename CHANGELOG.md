# Changelog

## Unreleased

- 可选的 `GET /metrics` 通过独立令牌提供 Prometheus 队列、尝试结果、事件循环和进程指标。
- 新增离线 `ringlet retry DELIVERY_ID --reason "修复说明"`。重用原快照，按目标校验身份、授权和期限。`inspect` 显示重试轮次和操作记录。
- 扩展 `ringlet stats` 的 JSON 输出，增加队列占用、调度等待、退避、在途任务和终态失败原因汇总。
- 支持 `ringlet init --record-only` 和显式 `record_only: true` 路由，新增 `recorded` 消息状态和独立历史容量。使用严格响应校验的客户端应先更新 schema，再启用仅记录规则。
- **数据库升级**。首次运行新版 `serve` 会将 v1 库事务迁移至 v2，增加留档标记和查询索引。升级前备份数据库和配置，回滚 v0.1 时需恢复配套快照。详见[升级步骤](docs/deployment.md#备份升级与回滚)。
- `init` 支持通用来源、指定来源名和五种内置通道模板。`ringlet test` 通过真实入口试发并查询各路结果。配置错误使用安全错误码。
- 新增 `ringlet route explain`，本机预览条件命中、目标合并、展示规则和通道限制。
- 新增 `ringlet list`，按时间、来源、类型、目标、消息状态和逐路状态查询本机历史。
- 修复 SQLite 写锁短暂争用后服务持续拒收的问题。写入回滚后返还本次提交配额，发送端可用原幂等键重试。
- 修复慢通道占用一个并发位时，其他通道后来入队或到达重试时间的任务被迫等待的问题。
- 更新中英文 README 和部署指南，补充公共 npm 安装、版本固定和原生依赖排查说明。

## 0.1.0

### 打包与发布

- 增加非 root、多阶段 Docker 镜像和本机 Compose 演示。CI 验证 Linux amd64 和 arm64 镜像，SQLite 存放在本机卷。
- 首次发布 `@noctylx/ringlet`，提供 `ringlet` 命令。CI 验证实际压缩包，公共 npm 全局安装和中英文上手流程均通过。
- 增加 npm 首发指南和后续版本的 GitHub Actions Trusted Publishing 工作流。
- 在 Linux 上用 Node.js 22 和 24 验证类型、测试、文档、构建和 npm 包。
- 在发布指南中记录 SemVer 兼容性约定、已验证的 Node.js 与平台组合，以及用 npm 压缩包全局安装并验收 README 的步骤。

### CLI

- 新增 `ringlet init`，在新目录生成 Webhook 配置、来源令牌和哈希，保护已有配置和凭据。默认路由覆盖 Agent 完成、失败和通知事件。
- `ringlet send` 可用 `--type`、`--title`、`--body` 直接发送消息，并支持可选的 `--severity` 和可重复的 `--tag`。直接传参与 `--file` 互斥。

### 协议与文档

- 增加 Claude Code、Codex、GitHub Actions 和 cron + curl 集成示例。
- 增加飞书、钉钉、企业微信、Telegram、Discord 和 ntfy 的声明式 HTTP 预设与字段限制。
- 内置飞书和 Lark 自定义机器人直连，普通消息可投递纯文本。Webhook URL 和签名密钥从凭据文件读取，签名按发送时间计算。
- 声明式通道的凭据 schema 接受空对象时允许省略 `credential_file`，可直接使用无认证 ntfy 示例。
- 新增英文 README，中英文版在顶部互相链接，并显示主分支的 CI 状态。
- 发布可重现生成的 OpenAPI 3.1、响应 JSON Schema；增加消息提交/状态/错误/健康响应的契约测试。
- 增加配置、通道、接入与部署指南，明确至少一次尝试、期限、异步供应商确认与客户端重试。
- 统一服务端请求 ID、X-Request-ID、Cache-Control: no-store、404 错误信封与 Bearer challenge；Bearer scheme 大小写不敏感。
- 429 Retry-After 改为真实额度补充时间；410 附加 error.message_id。
- 仅接受 application/json 提交（可带 charset），text/plain 返回 415。
- 声明式通道必需的非秘密字段缺失时在入队前拒绝；重复响应条件、非法响应路径和非 2xx 接受条件在启动时拒绝。
- 新目标指纹使用稳定键序；兼容旧版本持久化的 JSON 键序指纹。

### 升级注意

- **新 Webhook 任务不再默认转发 metadata。** metadata/extensions 均默认空对象；需要时设置 options.export.metadata_keys/extension_namespaces。标准字段仍转发。
- 已入队任务继续使用原快照，不会自动应用新导出规则。升级前检查/排空队列；更改目标 options 将使旧身份任务失败，不能视为静默更新。
- 数据库版本与消息 v1 默认值不变，无数据迁移；消费者应忽略新增可选响应字段。

### 基础功能

- 初始 HTTP 接收、来源认证、路由、持久队列和跨重启独立重试。
- 内置 Bark、Server酱、Webhook，以及 YAML 声明式 HTTP 执行器。
- 基础 CLI、单实例锁、健康检查、systemd 示例与 35 项初始验证。
