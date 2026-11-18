# 模块边界

实际文件布局见 [架构](../architecture.md)。当前采用 src 下的扁平模块，以下为需要保持的职责约束。

## 提交与存储

hub 统一来源权限、规范化、幂等与路由；app 处理 HTTP 格式，不自行实现投递。store 提供事务级操作，不能让调用方分别写入消息和目标造成部分提交。

- replay：来源范围内查找哈希，区分相同、冲突与已清理。
- insert：同事务复查幂等/容量、写入消息、全部任务与幂等记录。
- claim：领取与 started attempt 原子提交。
- complete：验证 lease token，原子结束 attempt 和任务。
- maintain：恢复失效租约、终结到期任务。
- prune：清理历史与过期幂等记录，保留窗口内墓碑。

SQLite 事务里不进行网络或异步等待。测试允许注入时钟、抖动随机源与发送函数。

## 通道边界

prepareDelivery 接收规范化消息、稳定消息/投递 ID、目标配置与展示参数，产出无密钥快照。sendDelivery 只执行一次请求，返回安全结果，不写队列、不 sleep、不自行重试。

```ts
type SendResult =
  | { kind: 'accepted'; providerMessageId?: string; httpStatus?: number }
  | { kind: 'retryable'; code: string; httpStatus?: number; retryAfterMs?: number }
  | { kind: 'permanent_failure'; code: string; httpStatus?: number };
```

供应商响应原文、含凭据 URL 和文件读取错误不出操作日志。秘密文件只在配置检查与实际发送读取。未来回执需要单独的结果模型，不能改变已知 accepted 或触发默认重发。

## 契约

输入以 schemas/message-v1.schema.json 校验，响应以 schemas/responses-v1.schema.json 定义；OpenAPI 从两者生成。TypeScript 内部类型不作为唯一信任边界。snake_case 用于公开 JSON 字段，内部 helper 可用 camelCase，不额外承诺对象命名映射层。

未知字段/映射指令、危险键、非法引用与静态越权应提前失败。来源身份只由认证产生，扩展数据不覆盖配置。错误只返回安全码和 request_id；410 额外返回原消息 ID。
