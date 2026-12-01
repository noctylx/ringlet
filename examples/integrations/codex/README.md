# Codex Stop hook

将 [配置示例](hooks.example.json) 的 `hooks` 合并到受信任项目的 `.codex/hooks.json`，在 Codex 中审阅并信任该 hook。从已设置 [本机环境变量](../README.md) 的终端在仓库根目录启动 Codex，保留父目录的 [发送函数](../notify.mjs)。

`Stop` 针对每个 `session_id` 和 `turn_id` 发送 `agent.run.completed`。脚本在 `stop_hook_active` 或缺少轮次 ID 时退出。本机发送错误会写简短诊断。脚本向 Codex 返回空 JSON 对象 `{}`，让本轮按默认行为结束。消息只含固定内容。

在仓库根目录模拟一轮完成。

```sh
printf '%s\n' '{"hook_event_name":"Stop","session_id":"sample-session","turn_id":"sample-turn"}' | node examples/integrations/codex/hook.mjs
```

重复运行会复用原幂等键，在 Compose 的 mock 日志里可查看投递 ID。 [Codex hooks 文档](https://developers.openai.com/codex/hooks)
