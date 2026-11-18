# 技术选型

## 当前组合

| 层 | 实现 | 约束 |
|---|---|---|
| 运行时 | Node.js 22.12+，ESM | 生产使用受支持的 LTS；CI 配置验证 24/26 |
| 语言 | TypeScript strict | 类型检查不替代入站运行时校验 |
| HTTP | Fastify 5 | 可测试工厂，不记录原始请求日志 |
| 契约 | JSON Schema + Ajv | 单一输入/响应 schema，加语义预算；生成 OpenAPI 3.1 |
| 存储 | SQLite + better-sqlite3 | 本机单实例，WAL/FULL、短同步事务 |
| 配置 | YAML | 启动校验/冻结，密钥文件引用 |
| 出站 | 原生 fetch | 请求总超时、64 KiB 响应限制、禁止跟随重定向 |
| 测试 | Vitest、Fastify inject、临时库与子进程 | 默认仅用本机模拟接收端 |
| 构建 | tsc / 开发期 tsx | 生产执行 dist JavaScript |
| 包管理 | pnpm 单 package + lockfile | 无独立 SDK、workspace 或动态插件安装 |

单进程 SQLite 减少部署依赖，适合低至中等流量的自托管服务。同步驱动使事务逻辑直接，但大查询/长 busy timeout/全量清理会阻塞事件循环，容量要以测量为准。需要多实例或更高吞吐时再评估后台线程、PostgreSQL 与分布式领取，而不是直接共享网络盘。

## 验证边界

原生 SQLite 驱动需在目标 OS/CPU/Node ABI 安装；不能从另一平台复制 node_modules。当前本机执行测试不代表 Linux amd64/arm64 已完成验收，CI 的实际结果应在远程运行后确认。

不预先承诺 RSS 或吞吐。评估应覆盖空载、持续流量、100 条突发、供应商超时/限流、积压、重启恢复与清理，并记录 RSS、CPU、API 延迟、事件循环延迟、队列年龄与数据库增长。

## 后续拆分原则

维护单包内部 prepare/send 边界；简单 HTTP 可通过 YAML 扩展，复杂签名/刷新协议在代码中实现，不把配置变成脚本语言。只有独立第三方发布确有需求时再评估 SDK，所有适配器仍由核心管理重试与持久性。

参考：[Node.js](https://nodejs.org/)、[Fastify](https://fastify.dev/)、[Ajv](https://ajv.js.org/)、[better-sqlite3](https://github.com/WiseLibs/better-sqlite3)。
