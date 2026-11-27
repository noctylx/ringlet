# Agent 和自动化集成示例

| 场景 | 入口 |
|---|---|
| Claude Code 的 Stop 和 Notification | [Claude Code](claude-code/README.md) |
| Codex 的 Stop | [Codex](codex/README.md) |
| GitHub Actions 工作流 | [GitHub Actions](github-actions/README.md) |
| 每日定时任务 | [cron + curl](cron/README.md) |

每个示例使用固定的虚构消息和本机端点。要和完整 Ringlet 一起试跑，从仓库根目录启动 [Compose 演示](../../docs/deployment.md#docker-compose)，然后在发送端终端设置以下环境变量。

```sh
export RINGLET_URL=http://127.0.0.1:8787
export RINGLET_TOKEN_FILE="$PWD/examples/docker/source-token.fixture"
```

演示令牌是公开测试值，只用于本机。实际部署从受限文件读取来源令牌，并给来源配置对应的事件路由。新运行 `ringlet init` 生成的配置包含 `agent.run.completed`、`agent.run.failed` 和 `agent.notification` 三条路由。Compose 演示也接受这三种事件。`init` 会保留已有文件。若旧版配置只有完成路由，可把下列条目加到现有 `routes` 下，保留已有规则，并按需将 `local-hook` 改成来源已授权的目标。

```yaml
  - id: agent-failed
    match: { source: agent_runner, type: agent.run.failed }
    send_to: [local-hook]
  - id: agent-notification
    match: { source: agent_runner, type: agent.notification }
    send_to: [local-hook]
```

用 `pnpm test tests/deployment-examples.test.ts` 运行自动化冒烟测试。测试将合成 hook JSON 或调度标识传给脚本，通过本机 HTTP mock 核对 payload、来源鉴权、幂等键和内容隔离。测试无需调用 Agent 模型、GitHub API 或远程通知服务。
