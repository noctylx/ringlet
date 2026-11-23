# npm 打包与发布

公开包名为 `@noctylx/ringlet`，安装后命令为 `ringlet`。包内包含编译后的 JavaScript、运行所需的消息 Schema、README 和 MIT 许可证。

## 构建和验证

```bash
pnpm install --frozen-lockfile
pnpm typecheck
pnpm docs:check
pnpm test
pnpm package:check dist/npm
```

`package:check` 用 `npm pack` 触发构建，检查文件清单，在临时目录安装实际压缩包，并通过安装后的 `ringlet` 命令验证初始化、配置、接收、投递和重启恢复。测试会安装运行依赖并使用本机临时端口。通过后，压缩包保存在 `dist/npm/`。

## 首次发布

使用有权发布 `@noctylx` scope 的 npm 账号登录。将下面的文件名换成验证步骤输出的确切路径，先检查发布预览，再发布同一个文件。

```bash
npm login --registry https://registry.npmjs.org/
npm publish ./dist/npm/noctylx-ringlet-0.1.0.tgz --access public --dry-run
npm publish ./dist/npm/noctylx-ringlet-0.1.0.tgz --access public
npm view @noctylx/ringlet@0.1.0 version --registry https://registry.npmjs.org/
```

发布可按 npm 账号设置要求进行双重验证。同一包名和版本只能发布一次。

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
