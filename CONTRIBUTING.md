# 参与开发

Ringlet 当前是单 package TypeScript 项目。优先配置扩展，不引入动态插件平台、额外 SDK 或常驻基础设施。

## 本地检查

```bash
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm build
pnpm docs:check
```

测试会绑定本机临时端口并创建子进程，需要允许 loopback 网络。测试仅使用临时 SQLite 与虚构凭据，不依赖真实 Bark/Server酱账号。

维护者可按 [npm 发布指南](docs/releasing.md) 打包、验证和发布 CLI。

## TDD 与契约变更

先用失败测试描述行为，再实现和重构。优先验证身份/原子性/恢复/超时等业务边界，避免只复述实现的测试。

消息结构在 schemas/message-v1.schema.json 维护；响应结构在 schemas/responses-v1.schema.json 维护。修改后执行 `pnpm docs:generate`，提交 docs/openapi.json。契约测试用同一响应 schema 验证真实 HTTP 输出；OpenAPI 不单独手写复制消息字段。

增加错误码或状态时同步 schema、API 文档与测试；评估旧发送者和已有幂等哈希。变更数据库必须使用版本迁移，不能仅改设计 SQL。design 文档为完整目标，实际能力写入 docs/implementation.md。

声明式配置应校验字段、引用和类型。供应商原始响应、请求凭据、URL、消息正文不得写入操作日志/错误；测试中用虚构值与本机接收端。真实账号验收需另行明确授权，不混入默认测试。

PR 说明具体触发条件、最终行为、兼容性影响与验证结果。公开前检查代码/文档/历史，无真实部署地址、密钥、数据库或通知内容。

本项目采用 [MIT 许可证](LICENSE)。除非另有明确说明，你提交的贡献也按 MIT 许可证授权。
