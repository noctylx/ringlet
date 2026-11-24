# npm 打包与发布

公开包名为 `@noctylx/ringlet`，安装后命令为 `ringlet`。包内包含编译后的 JavaScript、运行所需的消息 Schema、README 和 MIT 许可证。

## 版本策略

Ringlet 使用 SemVer 的 `MAJOR.MINOR.PATCH` 格式。兼容性约定覆盖已公开的 HTTP API、消息与配置格式、CLI，以及已有 SQLite 数据的升级路径。

- `PATCH` 用于向后兼容的修复。安全修复也按实际兼容性影响确定版本。
- `MINOR` 用于向后兼容的新功能。`0.x` 阶段的破坏性变更也必须提升 `MINOR`，并在变更记录中说明影响、迁移方法和数据处理方式。
- 自 `1.0.0` 起，破坏性变更必须提升 `MAJOR`。从支持矩阵移除已有 Node.js 或平台组合也按破坏性变更处理。

`latest` 用于稳定版。发布工作流只接受与 `package.json` 一致的 `vMAJOR.MINOR.PATCH` 标签。已发布版本的内容固定，修正后用新版本发布。

## 支持矩阵

| 平台 | Node.js | 验证记录 |
|---|---|---|
| Ubuntu Linux x64 | 22.x | [主分支 CI 的 Node.js 22 任务](https://github.com/noctylx/ringlet/actions/runs/45466324443/job/138702085237) |
| Ubuntu Linux x64 | 24.x | [主分支 CI 的 Node.js 24 任务](https://github.com/noctylx/ringlet/actions/runs/45466324443/job/138702085613) |
| macOS arm64（27.2.1） | 22.22.0 | 本地四项必跑检查和 `package:check` |
| macOS arm64（27.2.1） | 24.22.3 | 本地四项必跑检查和 `package:check` |

Linux 行使用 `ubuntu-latest` 的 x64 runner，每次 CI 选择对应主版本的最新补丁。所有组合均受 `package.json` 的最低版本 `engines.node >=22.12` 约束。支持范围以表中的验证记录为准。生产部署用对应版本的最新安全补丁。

## 构建和验证

```bash
pnpm install --frozen-lockfile
pnpm typecheck && pnpm test && pnpm docs:check && pnpm build
pnpm package:check dist/npm
```

`package:check` 用 `npm pack` 触发构建，检查文件清单，在临时目录安装实际压缩包，并通过安装后的 `ringlet` 命令验证初始化、配置、接收、投递和重启恢复。测试会安装运行依赖并使用本机临时端口。通过后，压缩包保存在 `dist/npm/`。

发布前，从仓库根目录把同一个压缩包装到临时全局前缀。然后在空的 `sandbox` 目录执行 [README 三分钟上手](../README.md#三分钟上手) 中的初始化、启动、发送、查询和同键重放步骤。

```bash
archive="$PWD/dist/npm/noctylx-ringlet-0.1.0.tgz"
smoke_dir="$(mktemp -d)"
mkdir "$smoke_dir/sandbox"
npm install -g --prefix "$smoke_dir/npm" "$archive"
export PATH="$smoke_dir/npm/bin:$PATH"
cd "$smoke_dir/sandbox"
```

其他终端也使用同一个临时 `PATH` 和工作目录，以便运行刚安装的命令，并让 `inspect` 找到生成的配置。预期 `inspect` 显示 `accepted`，相同消息与幂等键再次提交会返回同一个 ID 和 `duplicate=true`。示例只连接本机模拟接收端。

## 首次发布

使用有权发布 `@noctylx` scope 的 npm 账号登录。将下面的文件名换成验证步骤输出的确切路径，先检查发布预览，再发布同一个文件。

```bash
npm login --registry https://registry.npmjs.org/
npm publish ./dist/npm/noctylx-ringlet-0.1.0.tgz --access public --dry-run
npm publish ./dist/npm/noctylx-ringlet-0.1.0.tgz --access public
npm view @noctylx/ringlet@0.1.0 version --registry https://registry.npmjs.org/
```

发布可按 npm 账号设置要求进行双重验证。从新目录用 `npm install -g @noctylx/ringlet` 安装公开版本，并按 README 再跑一次上手流程。确认发布记录和冒烟结果后，勾选 [发布条件](roadmap.md)。

## 后续版本

1. 把 [发布工作流](../.github/workflows/publish.yml) 合入 `main`。在 npm 包设置的 Trusted Publisher 中选择 GitHub Actions，填写 owner `noctylx`、repository `ringlet`、workflow `publish.yml`，允许 `npm publish`，环境名称留空。
2. 更新 `package.json` 的稳定版本和 `CHANGELOG.md`，检查通过后合入 `main`。
3. 在该提交上创建并推送与 `package.json` 一致的 `v<版本>` 标签。以下以 `0.1.1` 为例。

   ```bash
   git tag v0.1.1
   git push origin v0.1.1
   ```

4. GitHub Actions 核对标签版本，运行检查并验证安装，再通过 OIDC 发布验证过的同一个压缩包。发布成功后，使用 `npm view @noctylx/ringlet@0.1.1 version` 确认版本可见。

Trusted Publishing 使用工作流身份认证，GitHub 仓库无需配置 npm 写入令牌。参考 [npm Trusted Publishing 文档](https://docs.npmjs.com/trusted-publishers/)。
