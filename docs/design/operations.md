# 运行边界

实际配置见 [配置参考](../configuration.md)，部署步骤见 [部署指南](../deployment.md)。

## 配置与身份

配置启动时校验/冻结，不热更新。来源令牌加载为 SHA-256 哈希，固定长度比较；任务只保存无密钥目标与协议快照。发送时读取当前凭据。更换接收人须提升 identity_version 或新建目标；修改目标 options 也使旧指纹任务失败。

消息固定默认期限为 1800 秒，来源可设置更低上限，但此时客户端必须显式填期限。端口、并发、授权和引用在启动时校验。每消息最多 32 个目标。

## 单实例与工具

serve 在同目录 SQLite 辅助 .lock 文件上持有 OS 独占事务，崩溃自动释放。不得删除运行中的锁文件，不支持网络盘或多实例。list、inspect 和 stats 以只读事务查询，不显示正文与秘密。

| 当前命令 | 行为 |
|---|---|
| init | [初始化来源、令牌和目标模板](../configuration.md#初始化与试发) |
| config check | 读取配置/凭据并检查，不写库或发通知 |
| route explain | 使用本机配置预览规则、目标合并和通道限制 |
| serve | 持锁打开数据库并监听 HTTP，调度持久任务 |
| send | 一次 HTTP 调用，来源认证与幂等 |
| test | 实际提交一条测试通知并轮询逐路结果 |
| list | 按来源、类型、时间、目标与状态查询本机历史 |
| inspect / stats | 只读本地状态与尝试摘要 |

人工 retry、migrate、backup/restore CLI 均未实现。外部 SQLite 备份流程见部署文档。

## 预览一条消息

```bash
ringlet route explain --source agent_runner --file message.json --config config.local.yaml
```

只有一个来源时可省略 `--source`。预览以当前配置和输入文件模拟**新消息**，读取配置和凭据，跳过队列、配额、幂等重放及网络请求。文件大小、消息格式、来源期限上限、路由条件和目标渲染与实际提交共用校验逻辑。

`rules[].checks` 逐项给出布尔结果。每个目标列出命中的规则 `rules` 和决定展示的首条 `presentation_rule`。`warnings` 提示字段过滤、忽略或截断，`reason` 标识具体预处理失败原因。输出只包含标识和诊断，不含字段值、凭据和渲染结果。无路由或存在无法预处理的目标时，命令输出 `rejected` 和错误码，以 1 退出。正式提交仍会对整条消息执行原子检查。

## 查找历史通知

```bash
ringlet list --source nas --type backup.failed --since 24h --limit 50
ringlet list --status partial --destination team --delivery-status failed
ringlet inspect MESSAGE_ID
```

`list` 输出 JSON 的 `messages` 数组，按接收时间和 ID 降序排列，默认 20 条，`--limit` 可取 1–500。`--since` 含起点，`--until` 不含终点。两者接受带时区的时间戳或相对当前时间的整数时长，如 `30s`、`15m`、`2h`、`7d`。时间以 Ringlet 接收消息为准。

`--status` 匹配消息聚合状态。`--destination` 与 `--delivery-status` 同时使用时必须命中同一路，结果仍包含该消息的全部目标和最近的安全错误码。可以用 `id` 继续查看投递尝试。历史查询使用本机文件权限，可跨来源查询，包括已从 YAML 删除的来源。

## 判断队列是否积压

运行 `ringlet stats` 读取同一时刻的 SQLite 快照。`messages` 和 `deliveries` 统计保留期内的消息和各状态投递。`queue` 按投递任务计数，一条消息发往三个目标占三个名额。

| 字段 | 含义 |
| --- | --- |
| `active` | 占用队列容量的任务总数，等于下面四项之和 |
| `ready` | 到达发送时间且仍在期限内，等待调度 |
| `scheduled` | 尚未到下次发送时间，通常处于重试退避期 |
| `sending` | 已领取，正在发送或等待租约恢复 |
| `past_deadline` | 待发送任务已超过期限，等待维护扫描清理 |
| `oldest_wait_seconds` | `ready` 和 `scheduled` 中最早创建的任务距今秒数 |
| `oldest_due_seconds` | `ready` 中最早到达计划发送时间的任务已等待的秒数 |

没有符合条件的任务时，等待时间为零。若 `ready` 与 `oldest_due_seconds` 持续增长，用 `ringlet list --delivery-status pending` 和 `ringlet list --delivery-status retrying` 定位目标。`scheduled` 增长时可检查通道限流与退避时间。

`failures` 按终态 `failed`、`expired` 和最后一个安全错误码汇总，按数量降序排列。每路只计一次，部分失败消息中成功的目标单独计入 `accepted`。历史清理后计数随之减少。

## 健康与生命周期

live 只表明存活；ready 检查数据库、调度年龄/活动、存储故障和停机状态。队列满不单独令 ready 失败，供应商失败也不代表入站不可用。没有独立 watchdog、事件循环指标或自动告警。

CLI 默认只输出生命周期事件和安全错误码，不记录访问请求、正文、URL、凭据或供应商原文。HTTP 错误用服务端 request_id 追踪。

SIGTERM 后停接收/领取，等待在途完成；20 秒超时强制退出，后续租约恢复。systemd 给 30 秒。落库失败暂停领取并收尾其他请求后退出；当前不在内存中反复重试同一结果保存。
