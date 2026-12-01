# GitHub Actions

将 [工作流示例](workflow.example.yml) 复制到 `.github/workflows/ringlet-example.yml`，手动运行。工作流在同一个 runner 内启动 Ringlet 和 mock，再用公开测试令牌提交一个完成事件。只授予 `contents: read`。工作流结束时清理自己的 Compose 容器和数据卷。

在本机启动 [Compose 演示](../../../docs/deployment.md#docker-compose)，按 [环境变量指引](../README.md) 设置令牌文件，也可以直接运行工作流中的发送步骤。

```sh
GITHUB_RUN_ID=123 sh examples/integrations/github-actions/notify.sh
```

同一个 workflow run 的重新运行保留相同的键与内容。若需要为每次尝试独立通知，可自行把 `GITHUB_RUN_ATTEMPT` 加入键。在实际工作流中，按成功或失败条件设置通知步骤，用运行器的秘密存储给受限的令牌文件赋值。 [发送脚本](notify.sh)
