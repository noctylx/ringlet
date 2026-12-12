# 数据模型与事务

当前运行迁移位于 src/migration.ts，design/database.sql 为结构对照。启动时按版本顺序在单个事务中迁移到 `user_version=2`。v1 消息的 `record_only` 默认为 0，既有任务、尝试和幂等哈希继续沿用。SQLite 使用 WAL、外键、FULL 同步、250ms busy timeout，时间保存为 UTC 毫秒。

## 表

| 表 | 当前用途 |
|---|---|
| messages | 规范化消息、来源、内容哈希、规则修订、期限和终态时间 |
| idempotency | 来源 + 键哈希唯一，保存原 ID、内容哈希与保留期；故意无消息外键 |
| deliveries | 每消息/目标唯一，保存内容/传输/重试快照、状态、期限、租约与结果 |
| attempts | 每投递尝试序号，started/accepted/retryable/permanent_failure/unknown |
| schema_migrations | 当前初始化版本记录 |
| admin_actions | 本机重试的操作 ID、投递 ID、时间、原因、操作前后状态和轮次 |
| receipt_tasks | 为后续回执功能预留 |

清理消息级联删除投递与尝试，幂等墓碑可继续阻止重发。推送消息终态时间由全部目标终结后确定。仅记录消息写入 `record_only=1` 和 `terminal_at=created_at`，省略投递行。两者都从终态时间计算历史保留期。

## 原子操作

接收用 BEGIN IMMEDIATE 复查幂等和队列容量，然后写消息、全部目标和幂等记录。任一步失败回滚；不能部分接受。事务中不联网、不读取凭据、不 await。

仅记录消息在同一事务内按 `messages_recorded` 部分索引检查独立容量。`max_recorded_messages` 约束保留中的仅记录历史，`max_pending_deliveries` 约束活动投递数。幂等重放优先于两种容量检查。

连接仍打开且事务已结束时，接收阶段的 `SQLITE_BUSY` 及其扩展码按临时争用处理。服务返回 `503 queue_unavailable`，退还本次已扣的来源配额。发送端应使用原键和原内容退避重试。维护或领取遇到同类争用时，调度器等待下次唤醒。其他存储异常会让服务停止领取并收尾退出。

领取仅限 pending/retrying、next_attempt_at 已到且 deadline 未到的任务；按 next_attempt_at/created_at/id 排序。调度器提供有槽位的目标。领取时增加尝试次数、设租约并插入 started attempt，提交后执行网络。

完成匹配 ID + sending + lease_token，旧租约写回无效。accepted 保存时间；永久错误/预算耗尽为 failed；可重试且下次时间早于期限为 retrying，否则 expired。完成 attempt 与任务状态在同一事务内。

租约到期且非 active 的任务，其 started attempt 标 unknown，再按预算/期限处理。unknown 仍占预算，无法证明远端未接收。重启等待 lease_until，不直接重发所有 sending。

离线 `retry` 与 `serve` 使用同一个独占锁。它只打开已有的 v1 或 v2 库，版本迁移由 `serve` 负责。在 `BEGIN IMMEDIATE` 内校验状态、期限、快照版本、当前目标身份、来源授权、历史结果和剩余容量，再重置指定任务的本轮计数、清空消息终态时间并写入 `admin_actions`。写入失败时整体回滚。操作记录跟随消息级联清理。

## 清理与恢复

prune 删除超过 history_retention_days 的终态消息，并独立删除到 retain_until 的幂等记录；当前未分批限制删除数量，大积压下需测量事件循环影响。默认 7 天历史与 30 天幂等窗口；窗口结束后同键可能成为新事件。

结果落库失败令调度停止新领取并收尾其他任务。失败的任务仍可能留在 sending，重启通过租约恢复，有重复风险。

备份须使用 SQLite 一致快照或停机复制数据库文件组，不能在线只复制主文件而忽略 WAL。回滚可能重放已发事件，须同时考虑代码/配置/数据库时间点。详见 [部署](../deployment.md)。
