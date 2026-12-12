# 架构

Ringlet 是 TypeScript 单 package 模块化服务：一个进程负责 HTTP、调度与维护，一个本地 SQLite 数据库保存持久状态。默认 HTTP 回环监听，TLS 由反向代理终止；同一数据库只允许一个调度实例。

```mermaid
flowchart LR
    Source[Agent / Script / CI] --> API[app.ts]
    API --> Hub[hub.ts]
    Hub --> Message[message.ts / Schema]
    Hub --> Routes[routing.ts]
    Routes --> Providers[providers.ts]
    Hub --> Store[store.ts / SQLite]
    Providers --> HTTP[供应商 HTTP]
    CLI[cli.ts] --> API
    CLI --> Config[config.ts / YAML]
    CLI --> Routes
    CLI --> History[history.ts / SQLite]
```

## 当前模块

| 文件 | 责任 |
|---|---|
| src/cli.ts | 命令行、服务启动与退出 |
| src/app.ts | HTTP、认证、媒体类型、错误与状态查询 |
| src/client.ts | HTTP 提交、试发与状态轮询 |
| src/hub.ts | 提交、来源配额、调度唤醒与并发控制 |
| src/routing.ts | 路由匹配、目标合并、预处理与本机预览 |
| src/history.ts | 消息状态聚合与只读历史查询 |
| src/metrics.ts | 可选指标鉴权、事件循环采样与 Prometheus 文本输出 |
| src/message.ts | 校验、语义预算、规范化与内容哈希 |
| src/config.ts | YAML、凭据引用、schema 与静态授权 |
| src/providers.ts | 无密钥 prepare、单次 send、受限响应读取 |
| src/store.ts | 实例锁、接收、领取、完成、恢复、清理及离线重试事务 |
| src/migration.ts | v1 初始结构与 v2 留档、历史查询迁移 |

这些模块是当前文件结构，无独立 SDK 或动态模块加载。未来规模增长可按职责拆分，接口意图见 [模块边界](design/modules.md)。

## 接收

1. HTTP 认证确定 source，校验 JSON、幂等键与消息。
2. 规范化、计算全部客户端字段的 SHA-256 内容哈希。
3. 查来源范围的幂等记录；相同内容返回原 ID，冲突返回 409，已清理返回 410。
4. 新事件校验来源期限与 token bucket 配额，匹配路由并准备所有目标。
5. SQLite 短事务再次查幂等，校验容量并写消息、幂等记录和全部任务；事务不进行网络、文件读取或 await。
6. 事务提交后，HTTP 返回 `202`。仅记录消息直接进入 `recorded` 终态。推送消息返回 `queued`，调度器异步投递，按下次重试时间唤醒，并保留每秒扫描以恢复持久任务。

重放不消耗来源提交配额、不刷新期限、不因新规则改变目标。一个目标准备失败会让整条消息不入队。HTTP 请求不等待供应商网络。

## 投递

全局默认 4 并发、每目标 1，按 next_attempt_at/created_at/id 领取已到期任务。慢目标不占满其他目标的槽位，退避任务不阻塞新消息；没有严格事件顺序和 severity 抢占。

领取与 started attempt 同事务，完成按租约 token 条件更新。过期租约记 unknown，再决定重试/失败/到期。远端接受后落库前崩溃可能重复，稳定通道标识不能保证所有供应商恰好一次。

状态聚合、HTTP 响应与版本约定见 [接入](integration.md)；事务见 [存储](design/storage.md)，故障边界见 [调度](design/delivery.md)。

## 配置快照

配置不可变；每任务保存内容、协议、超时和重试快照，凭据在发送时注入。来源/路由变更只作用于新事件。目标指纹包含 provider、identity_version 与 options；换接收人需提升版本。历史 JSON 键序指纹仍兼容。

Webhook 对 metadata/extensions 采用显式导出。声明式 HTTP 不执行消息脚本，不能动态改出站地址；复杂协议需改代码。详见 [投递扩展](design/plugins.md)。

## 运行

SQLite 辅助锁上的 OS 独占事务防止多实例；崩溃自动释放。SIGTERM 停止新接收/领取，等待在途任务，20 秒后强制退出；外部守护至少给 30 秒。落结果失败暂停领取并收尾其他请求，重启通过租约恢复。

日志不输出正文、凭据或供应商原始响应。公开健康检查不返回队列内容。部署、备份、升级见 [部署指南](deployment.md)，测试范围见 [验证矩阵](design/verification.md)。
