# 路线图

此页区分当前能力与待完成事项；以 [实现状态](implementation.md) 为运行边界。排序原则：先降低接入摩擦，再扩大适用场景，最后补运维深度。

## 定位

Ringlet 是给 AI Agent、自动化脚本和自托管服务用的通知发件箱：一次 HTTP 提交，按规则分发到用户已在使用的通道（Bark、Server酱、Webhook、配置化 HTTP），每一路独立重试并保留投递记录。

与推送服务器不同，Ringlet 不要求安装专用客户端；与无状态通知库不同，它提供幂等、持久队列、重启恢复和逐路结果查询。部署保持为一个 Node.js 进程加一个本地 SQLite 数据目录。

## 已有基线

- 单 package TypeScript、Fastify HTTP、SQLite 持久队列。
- 来源隔离、消息契约、规则、幂等与原子容量。
- 内置 Bark、Server酱、Webhook、飞书和 Lark 自定义机器人，以及声明式 HTTP、独立重试、租约与重启恢复。
- 本机 CLI（含 `init` 和 `send` 直接传参）、systemd 示例、OpenAPI 与协议/故障测试。
- 独立虚构的 Agent 示例，以及接入、配置、部署文档。

## v0.1：首次发布

- [x] npm 首发和公开安装验收。 [发布条件](#发布条件)
- 简短演示：Agent 任务结束 → 手机收到推送 → `ringlet inspect` 查看每一路结果。

## v0.2：降低接入摩擦

- [x] [Docker 镜像与 Compose 示例](deployment.md#docker-compose)，CI 构建并测试 amd64 和 arm64。
- [x] [Agent 与自动化集成示例](../examples/integrations/README.md)，含 Claude Code hooks、Codex、GitHub Actions、cron + curl。
- [x] [声明式 HTTP 通道预设](../examples/providers/README.md)，含飞书、钉钉、企业微信、Telegram、Discord 和 ntfy。
- 通道格式降级与 warnings，清楚标注截断和不支持字段。

## v0.3：可运维

- route explain：说明一条消息为什么命中这些目标。
- 人工重试/延期及审计；修改队列的工具须取得同一实例锁。
- 消息与投递列表查询。
- 事件循环监测、低基数指标、可操作的故障告警。
- 在 Linux amd64/arm64 与受支持的 Node LTS 验证原生依赖、占用和积压行为。

## 稳定性加固（持续进行）

- 磁盘满、只读目录、时钟跳变、请求取消和长时间退化故障注入。
- 数据库版本升级工具、备份/恢复演练、历史 payload 兼容检查。

## 按需求评估

以下功能需先单独定义行为，再根据真实使用反馈决定是否实现：

- 备用通道（主通道失败后切换）。
- 静默时段与摘要合并。
- 供应商回执查询，独立于 accepted，不因未知回执自动重发。
- 根据真实公共接入需求补充内部适配器，保持简单 HTTP 配置优先。
- 管理 UI。

## 不在范围内

多租户、插件市场、动态脚本执行、多副本调度、NFS 或网络盘上的 SQLite。

## 发布条件

- [x] 采用 [MIT 许可证](../LICENSE)。
- [x] Linux 主分支 CI 的 Node.js 22 和 24 均通过，README 徽章指向主分支 CI。 [运行记录](https://github.com/noctylx/ringlet/actions/runs/45466324443)
- [x] 中英文 README 提供相同的安装、上手及文档入口，`pnpm docs:check` 通过。 [中文 README](../README.md) · [英文 README](../README.en.md)
- [x] 明确 SemVer 规则、破坏性变更处理和已验证的 Node.js／平台组合。 [发布指南](releasing.md)
- [x] `pnpm package:check` 通过。在干净目录中全局安装 `npm pack` 产物，按两份 README 初始化、发送、查询并验证同键重放。 [包体验收步骤](releasing.md#构建和验证)
- [x] 模拟其中一路暂时失败，验证重启后仅重试失败目标。 [重试测试](../tests/core.test.ts)
- [x] `@noctylx/ringlet@0.1.0` 已在公共 npm 发布并标记为 `latest`。 [npm 版本页](https://www.npmjs.com/package/@noctylx/ringlet/v/0.1.0)
- [x] 用空缓存和临时全局前缀运行 `npm install -g @noctylx/ringlet`，按两份 README 跑通上手流程。 [中文 README](../README.md) · [英文 README](../README.en.md)
