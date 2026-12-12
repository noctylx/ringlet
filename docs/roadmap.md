# 路线图

## 定位

Ringlet 是轻量、自托管的通用通知收集与分发平台。个人和团队可以把 AI Agent、自动化脚本、自托管服务、CI/CD 和监控告警接到同一个 HTTP 入口，用规则决定哪些消息发到哪里，用本机 CLI 查询记录和排查失败。

部署保持一个 Node.js 进程和一个本地 SQLite 数据目录。管理员通过 CLI 和 YAML 管理来源、授权与通道。各类来源共用一套消息契约、幂等机制和投递队列。

| 优先级 | 里程碑 | 用户能完成的事 |
| --- | --- | --- |
| P0 | v0.1.1 | 慢通道仍在等待时，其他通道可以接收新任务。短暂写入冲突解除后可以继续提交。 |
| P1 | v0.2 | 接入不同来源，验证真实收件，从本机查到最近的通知并解释路由。 |
| P1 | v0.3 | 发现积压，定位失败原因，修复后仅补发失败的那一路。 |
| P2 | 按需求评估 | 通过外部适配器或可选策略处理摘要、静默、备用通道和回执。 |

## v0.1.0 已发布

当前可用命令和协议以[实现状态](implementation.md)为准。下文未勾选的项目用于规划。

- [x] npm 首发和公开安装验收，提供 `init`、`serve`、`config check`、`send`、`inspect`、`stats` 和 systemd 示例。[发布条件](#发布条件)
- [x] 来源隔离、规则匹配、幂等接收、原子容量检查、持久队列、逐路重试、租约恢复与结果查询。[架构](architecture.md)
- [x] 内置 Bark、Server酱、Webhook、飞书和 Lark 自定义机器人，支持声明式 HTTP 通道。[通道参考](providers.md)
- [x] [Docker 镜像与 Compose 示例](deployment.md#docker-compose)，CI 构建并测试 amd64 和 arm64。
- [x] [集成示例](../examples/integrations/README.md)覆盖 Claude Code、Codex、GitHub Actions、cron + curl。[HTTP 通道预设](../examples/providers/README.md)覆盖飞书、钉钉、企业微信、Telegram、Discord 和 ntfy。

## v0.1.1 · P0 可靠性修复（未发布）

- [x] **隔离慢通道。** 一个目标的请求仍在等待时，只要全局和另一目标都有空闲并发位，调度器就能领取后来入队或到达重试时间的任务。回归测试覆盖短有效期、重复唤醒、并发上限和停机。[调度逻辑](../src/hub.ts) · [调度测试](../tests/core.test.ts)
- [x] **恢复短暂写入冲突。** SQLite 写锁争用时，已回滚的提交返回 `503` 并退还本次配额。释放锁后，同键同内容重试只产生一份消息。遇到无法安全继续的存储故障，服务停止领取、收尾在途任务并以非零状态退出。[锁争用测试](../tests/runtime.test.ts) · [结果写回测试](../tests/failure.test.ts)

## v0.2 · P1 通用接入与通知查询（开发版）

- [x] **接入和试发。** `init` 提供通用来源和五种内置通道模板，保留默认 Agent 路由。`test` 经过服务的认证、路由和队列，输出消息 ID 及各路结果。[初始化与试发](configuration.md#初始化与试发)
- [x] **按来源查历史。** `list` 按接收时间、来源、类型、目标、聚合状态和逐路状态筛选。JSON 结果含可用于 `inspect` 的 ID 和安全错误码。[历史查询](design/operations.md#查找历史通知)
- [x] **解释路由。** `route explain` 预览条件、合并目标、展示规则、字段过滤和超限原因，复用正式预处理逻辑。[路由预览](design/operations.md#预览一条消息)
- [x] **仅记录。** `record_only: true` 让普通事件留档，异常事件可同时命中推送规则。`recorded` 状态可查询、可重放，使用独立历史容量。[留档规则](configuration.md#仅记录与异常推送)
- [x] **覆盖三类来源。** 使用同一消息契约验证 Agent、备份服务和 CI 的分发、重放、部分失败和按来源查询。[CLI 验收](../tests/cli.test.ts) · [集成示例](../examples/integrations/README.md)
- [ ] **真实收件验收。** 备好凭据后，从空目录开始计时，目标是三分钟内在设备或群里看到首条测试通知，并用 `inspect` 核对每一路结果。目前试发验收使用本机模拟接收端。

### 建议的提醒策略

以下是接入模板的推荐值。由来源识别业务事件并提交明确的类型或标签，管理员用 YAML 选择目标。`severity` 用于规则匹配，调度器根据下次尝试时间和可用并发位领取任务。

| 事件 | 建议行为 | 判断依据 |
| --- | --- | --- |
| 等待授权、输入或人工处理 | 优先提醒能处理的人 | 来源明确发出等待事件 |
| 任务失败、备份异常、构建失败或服务告警 | 立即通知对应个人或群组 | 来源提供明确失败状态或告警级别 |
| 长任务完成 | 按需提醒 | 发送端按配置的时长阈值打标签 |
| 每轮结束、普通成功 | 用户按需开启逐条推送 | Agent 的 `Stop` 只说明本轮结束，任务结果由来源报告 |
| 每日摘要 | 优先用外部定时脚本汇总 | 复用本机列表的 JSON 输出和标准提交接口 |

## v0.3 · P1 运行与恢复（开发版）

- [x] **诊断积压。** `stats` 显示待调度、退避、在途、过期未清理、最老等待和终态失败原因。可选的 `/metrics` 通过独立令牌提供队列、事件循环、进程与尝试结果指标。[队列统计](design/operations.md#判断队列是否积压) · [监控采集](configuration.md#监控采集)
- [x] **单路重试。** 离线 `retry` 取得实例锁，在原期限内复用快照、检查目标身份与当前授权。过期任务拒绝重试，未知结果需显式确认重复风险。[操作说明](design/operations.md#仅重试失败目标)
- [x] **部分失败恢复。** 双路 Webhook 测试验证修复后只补发失败目标。`inspect` 展示原始尝试、轮次与管理操作，审计写入失败时整笔回滚。[CLI 测试](../tests/cli.test.ts) · [事务测试](../tests/core.test.ts)
- [x] **积压验收。** CI 在 Node.js 22、24 和 Linux amd64、arm64 容器中执行 100 条突发测试，检查原生依赖、资源指标、满队列重放和排空恢复。[验证方法](design/verification.md#队列突发与恢复)

## 轻量扩展方式

| 需求 | 优先使用的接口 |
| --- | --- |
| 新来源或第三方 Webhook 格式 | 外部脚本或适配器转换成统一消息，通过 `POST /v1/messages` 或 `ringlet send` 提交，按来源管理令牌和幂等键。[接入指南](integration.md) |
| 新增 HTTP 通道 | YAML 配置请求字段、凭据引用与响应判断。[通道参考](providers.md) |
| 复杂签名、私有协议或其他系统集成 | 通过内置 Webhook 将已授权的字段交给外部服务，以 `delivery_id` 去重。[Webhook 协议](providers.md#webhook-出站协议-v1) |
| 汇总、报表或自定义界面 | 复用 `list`、`inspect` 和 `stats` 的只读 JSON 输出，独立部署可选工具。 |

当多个集成都需要同一种能力时，再评估版本化的插件接口。核心负责认证、路由、持久化、重试和查询，外部适配器负责各系统的格式与业务语义。[扩展设计](design/plugins.md)

## 持续验证

- 磁盘满、只读目录、时钟跳变、请求取消和长时间退化故障注入。
- 在小型 Linux VPS 上测量长期积压、历史清理和持续高负载时的资源占用。
- 数据库版本升级工具、备份/恢复演练、历史 payload 兼容检查。

## 按需求评估

以下功能需先单独定义行为，再根据真实使用反馈决定是否实现：

- 备用通道（主通道失败后切换）。
- 静默时段与内置摘要合并。
- 供应商回执查询，独立于 accepted，不因未知回执自动重发。
- 根据真实公共接入需求补充内部适配器，保持简单 HTTP 配置优先。

## 不在范围内

内置管理 UI、多租户、插件市场、进程内动态脚本执行、多副本调度、NFS 或网络盘上的 SQLite。

## 发布条件

- [x] 采用 [MIT 许可证](../LICENSE)。
- [x] Linux 主分支 CI 的 Node.js 22 和 24 均通过，README 徽章指向主分支 CI。 [运行记录](https://github.com/noctylx/ringlet/actions/runs/45466324443)
- [x] 中英文 README 提供相同的安装、上手及文档入口，`pnpm docs:check` 通过。 [中文 README](../README.md) · [英文 README](../README.en.md)
- [x] 明确 SemVer 规则、破坏性变更处理和已验证的 Node.js／平台组合。 [发布指南](releasing.md)
- [x] `pnpm package:check` 通过。在干净目录中全局安装 `npm pack` 产物，按两份 README 初始化、发送、查询并验证同键重放。 [包体验收步骤](releasing.md#构建和验证)
- [x] 模拟其中一路暂时失败，验证重启后仅重试失败目标。 [重试测试](../tests/core.test.ts)
- [x] `@noctylx/ringlet@0.1.0` 已在公共 npm 发布并标记为 `latest`。 [npm 版本页](https://www.npmjs.com/package/@noctylx/ringlet/v/0.1.0)
- [x] 用空缓存和临时全局前缀运行 `npm install -g @noctylx/ringlet`，按两份 README 跑通上手流程。 [中文 README](../README.md) · [英文 README](../README.en.md)
