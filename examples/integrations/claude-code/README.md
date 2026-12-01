# Claude Code hooks

将 [示例配置](settings.example.json) 中的 `hooks` 合并到项目 `.claude/settings.json`。命令使用 Claude Code 提供的项目目录。保留父目录的 [发送函数](../notify.mjs)，并从已设置 [本机环境变量](../README.md) 的终端启动 Claude Code。

- `Stop` 发送 `agent.run.completed`，遇到 `stop_hook_active` 时跳过重复回调。若有 `turn_id` 则用它区分轮次。在没有轮次 ID 的版本中，可设置每次独立运行的 `RINGLET_RUN_ID`。否则同一会话内重复的最终答复会合并为同一事件。
- `Notification` 发送 `agent.notification`。相同会话、通知类别和内容生成同一幂等键。脚本只发送固定标题和正文，原通知内容只用于在本机计算键。

在仓库根目录用合成数据模拟两个 hook。

```sh
printf '%s\n' '{"hook_event_name":"Stop","session_id":"sample-session","last_assistant_message":"Example output"}' | node examples/integrations/claude-code/hook.mjs
printf '%s\n' '{"hook_event_name":"Notification","session_id":"sample-session","notification_type":"permission_prompt","message":"Example prompt"}' | node examples/integrations/claude-code/hook.mjs
```

成功时 hook 保持安静，在 Compose 的 mock 日志里可看到投递 ID。发送错误只输出简短诊断，允许 Agent 继续完成流程。 [Claude Code hooks 文档](https://code.claude.com/docs/en/hooks)
