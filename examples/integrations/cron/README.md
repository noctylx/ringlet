# cron + curl

[发送脚本](notify.sh) 用 curl 提交一个每日作业完成事件。幂等键按 UTC 日期固定。补跑或重试时显式传入原日期，跨午夜也复用原键。实际使用时把脚本放在作业成功分支，默认轮询周期为每日一次。

启动 [Compose 演示](../../../docs/deployment.md#docker-compose) 并设置 [本机环境变量](../README.md)，然后在仓库根目录运行。

```sh
sh examples/integrations/cron/notify.sh 2026-01-01
```

示例 crontab 的路径应替换成实际绝对路径。cron 的本地时区决定下方的触发时间，事件键仍使用 UTC 日期。

```cron
RINGLET_TOKEN_FILE=/path/to/ringlet/examples/docker/source-token.fixture
0 8 * * * /bin/sh /path/to/ringlet/examples/integrations/cron/notify.sh
```

重试时核对响应里的 `duplicate`，首次提交返回 `false`，重复提交返回 `true`。curl 失败时返回非零状态，便于上游记录并安排有界重试。
