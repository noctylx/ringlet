# 部署与运维

Ringlet 是常驻 Node.js 服务加本地 SQLite，不需要 Redis。生产部署使用受支持的 Node.js 版本、本机存储和单实例。从源码构建时使用 pnpm 10。Linux 小 VPS 的 CPU/RSS、架构性能和满盘验收仍待补充。

## npm 安装

使用 Node.js 22.12 或更新版本，查看已验证的平台和版本组合。 [支持矩阵](releasing.md#支持矩阵)

```bash
npm install -g @noctylx/ringlet
ringlet --help
```

默认安装 npm 的 `latest` 版本。部署时可用 `npm install -g @noctylx/ringlet@0.1.0` 固定版本。全局安装完成后，在准备存放配置与 SQLite 数据的目录执行初始化。 [npm 包](https://www.npmjs.com/package/@noctylx/ringlet) · [三分钟上手](../README.md#三分钟上手)

如果 npm 跳过了 `better-sqlite3` 的安装脚本，支持 `--allow-scripts` 的 npm 版本可用下方命令重装。若平台缺少预编译包，安装脚本需要 Python 3 和符合 `node-gyp` 要求的 C/C++ 构建工具。

```bash
npm install -g --allow-scripts=better-sqlite3 @noctylx/ringlet
```

## Docker Compose

从仓库根目录用 Docker Engine 和 Compose v2 启动本机演示。

```sh
docker compose -f docker-compose.example.yml up --build --wait
```

在另一个终端发送示例消息并查询状态。需要 `curl` 和 `jq`。

```sh
TOKEN=$(cat examples/docker/source-token.fixture)
ID=$(curl --fail --silent --show-error http://127.0.0.1:8787/v1/messages \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: compose:readme-sample' --data-binary @examples/message.minimal.json | jq -er .id)
curl --fail --silent --show-error "http://127.0.0.1:8787/v1/messages/$ID" \
  -H "Authorization: Bearer $TOKEN"
docker compose -f docker-compose.example.yml logs mock
```

投递是异步的。如果状态仍为 `pending` 或 `sending`，稍后重复查询，直到看到 `accepted`。mock 日志会记录消息和投递 ID。用 `docker compose -f docker-compose.example.yml down` 停止，命名卷会保留队列。另有 [Compose 冒烟检查](../scripts/check-compose.sh) 验证容器用户、收发和重建后重放。

镜像按目标架构安装 `better-sqlite3`。依赖构建阶段含编译工具，运行阶段以 `node`（UID/GID 1000）启动。演示仅在宿主机回环地址发布 HTTP 端口，容器内使用 Compose 网络访问 mock。示例令牌是公开测试值。部署时换成自己的只读配置和凭据，保证 UID 1000 有读权限，且让 `storage.path` 落在挂载于 `/var/lib/ringlet` 的本机卷上。

**SQLite 数据及 `-wal`、`-shm` 和 `.lock` 文件必须放在同一块本机存储。** 命名卷必须由本机文件系统提供，不能指向 NFS、SMB 或其他共享网络盘。每个队列仅运行一个 Ringlet 实例。

## Linux / systemd

1. 在 Linux 目标环境拉取代码并安装依赖，不能复制 macOS 的 node_modules。
2. 以部署用户执行以下构建检查，再把代码放到 `/opt/ringlet`。不要用服务进程自动拉包或编译。

```bash
pnpm install --frozen-lockfile
pnpm typecheck
pnpm docs:check
pnpm test
pnpm build
```

3. 创建无登录权限的专用系统用户 ringlet；创建 `/etc/ringlet/secrets`，仅允许该用户/管理员读取。配置权限 640，凭据文件 600；不要提交运行配置和密钥。
4. 将 [完整配置](../examples/config.example.yaml) 改为实际来源/通道，storage.path 设为 `/var/lib/ringlet/notify.sqlite`。systemd 的 StateDirectory 自动创建数据目录并赋权服务用户。
5. 以服务用户执行配置检查，确保它能读到所有凭据文件：

```bash
sudo -u ringlet /usr/bin/node /opt/ringlet/dist/src/cli.js config check --config /etc/ringlet/config.yaml
```

6. 安装 [ringlet.service](../deploy/ringlet.service) 至 `/etc/systemd/system/ringlet.service`；按实际 Node 路径调整 ExecStart。若 Node 来自用户主目录的版本管理器，应安装到专用共享路径，避免与 ProtectHome 冲突。

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now ringlet
sudo systemctl status ringlet
sudo journalctl -u ringlet -n 50 --no-pager
curl --fail http://127.0.0.1:8787/health/ready
```

首次接通真实通道时使用明确标注的测试事件，并核实设备收到了通知。仅看到 accepted 不能证明端到端到达。

## 远程调用与 HTTPS

默认保持 `server.host: 127.0.0.1`，让 Caddy/Nginx 转发 HTTPS。示例 Caddyfile（将域名替换为自己控制的域名）：

```caddyfile
notify.example.com {
    reverse_proxy 127.0.0.1:8787
}
```

在云安全组/主机防火墙仅开放所需入口。代理可进一步限制请求数、连接数和请求体；不要记录 Authorization 或请求正文。Ringlet 不信任代理头来识别来源，来源由 Bearer 决定；没有 CORS 浏览器接入和公网管理 API。直接将 host 改为 0.0.0.0 会提供明文 HTTP，TLS 仍须由部署层处理。

出站目标是受信任管理员配置，当前不阻止私网/DNS 重绑定目标；只允许可信用户修改配置。内置 Webhook 无认证，跨公网应优先使用带认证的声明式 HTTP。

## 状态与故障定位

```bash
node dist/src/cli.js stats --config /etc/ringlet/config.yaml
node dist/src/cli.js list --since 1h --delivery-status failed --config /etc/ringlet/config.yaml
node dist/src/cli.js inspect msg_REPLACE_WITH_ID --config /etc/ringlet/config.yaml
```

这些命令只读本地库。`stats` 汇总活动队列、等待时间和失败原因。`list` 返回可供 `inspect` 查询的消息 ID，`inspect` 显示每路投递 ID、状态、尝试和管理操作。更多筛选见[运行说明](design/operations.md#查找历史通知)。

若目标已修复并且任务仍在期限内，可在停止服务后[只重试失败的那一路](design/operations.md#仅重试失败目标)。使用 systemd 时，按服务用户身份操作同一个数据目录。

```bash
sudo systemctl stop ringlet
sudo -u ringlet node /opt/ringlet/dist/src/cli.js retry DELIVERY_ID \
  --config /etc/ringlet/config.yaml --reason "接收端已恢复"
sudo systemctl start ringlet
```

重新启动后核对 `inspect` 中该目标的 `round` 和 `attempts`。`retry` 失败时也要恢复服务，按返回的错误码排查。

| 现象 | 检查方向 |
|---|---|
| 启动 instance_locked | 同库已有服务，检查 systemd/手工进程；禁止删除正在使用的 .lock 文件 |
| config check 失败 | YAML 类型、引用、文件权限、哈希格式、目标授权、provider schema |
| POST 401 | 原始令牌是否与来源哈希对应，是否误用哈希作为 Bearer |
| POST 422/no_route | 用 `route explain` 检查来源、type、severity、tags 与 metadata 匹配 |
| POST 429 | 使用 Retry-After，同键重放不消耗额度 |
| POST 503 | 检查队列或仅记录历史容量、SQLite 写锁争用、磁盘空间、目录权限和服务退出状态。使用原键和原内容退避重试 |
| accepted 但没收到 | accepted 仅表示供应商确认，检查供应商/手机；当前无异步回执 |
| destination_changed | 目标删除、options 或 identity_version 改变；不能靠改路由重建旧任务 |
| credential_unavailable | 密钥文件读取/格式或 JSON schema 不满足；原始异常不会写日志 |
| lease_expired | 上次进程退出时请求结果未知；恢复可能重复投递 |

health/live 只说明进程活着；ready 检查数据库、调度和停机状态。队列满不自动让 readiness 失败，避免重启仍在排空的服务。当前没有独立 watchdog 检测事件循环卡死，不能把健康响应作为严格实时承诺。

## 备份、升级与回滚

v0.2 开发版的 `serve` 在首次启动时将 Ringlet v1 数据库自动升级到 `user_version=2`，为历史查询添加索引并为仅记录消息添加标记。升级在一个事务内完成，失败会回滚。已有消息、幂等键和投递快照原样保留。`list`、`inspect` 和 `stats` 也可以只读查询升级前的 v1 数据库。

简单可靠的备份流程：停止服务并确认退出，复制 SQLite 文件及仍存在的 `-wal`/`-shm` 到同一个受限备份目录；服务停止且无其他写者时，将这一组文件视作一个备份快照。也可使用 SQLite 原生 backup API/`.backup` 创建一致在线快照，不要在服务运行时只复制主 sqlite 文件。备份含消息正文与任务协议，应按敏感运行数据保护。

升级前保存代码版本、配置/凭据和数据库快照。先安装依赖、运行检查及构建；停止旧进程，再替换代码/配置后启动。SIGTERM 最多等待 20 秒，systemd TimeoutStopSec 为 30 秒；超时/强杀后的在途任务以租约恢复。不要使用多个调度实例共享队列。

v0.1 程序会拒绝打开 v2 数据库。回滚时停服务，再按同一时间点恢复代码、配置和数据库。恢复更早的数据库会丢失新消息并可能重复已发通知，必须先确认待处理任务。

## 占用测量

启用[监控采集](configuration.md#监控采集)后，在空载、正常流量和供应商超时积压时观察进程 RSS、CPU、事件循环 p99、队列占用和调度等待。也可在构建后运行[本机积压验收](design/verification.md#队列突发与恢复)。SQLite 包含正文、任务快照与 attempts，保留时长和失败次数都会增加磁盘占用。清理会删除历史，但文件不会自动缩至最小。备份后可在停机维护窗口用 SQLite 工具处理。
