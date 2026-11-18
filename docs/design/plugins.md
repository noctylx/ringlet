# 配置优先的投递扩展

对使用者可用能力见 [通道参考](../providers.md)。当前没有独立 SDK、动态包加载、插件市场或多包 workspace。

## 分层

- providers：可选 HTTP 协议定义，描述固定端点、映射与响应判断。
- destinations：具体接收目标，绑定 provider、identity_version、选项与凭据文件。
- routes：选择已授权目标，不管理供应商秘密。

内置 Bark、Server酱、Webhook 直接引用，不用额外启用列表。简单 HTTP 协议只需配置，复杂签名/认证刷新/回执流程应实现代码适配器，保持核心存储与路由不变。

## 执行边界

prepare 同步选择允许导出的消息字段，绑定非秘密选项并保存快照。send 用当前同身份目标的凭据注入 secret 引用，执行单次请求。任务与 attempts 不保存请求秘密、供应商原文或回执秘密。

固定 URL 禁止消息提供 endpoint。映射只有 field/option/secret/literal，不执行 JS、表达式、循环或字符串内插。允许显式导出整个扩展命名空间，不支持随意深层对象访问。Header 和 form 约束、响应优先级见 [配置协议](../providers.md)。

受控 HTTP 统一超时、响应上限、拒绝重定向。当前允许管理员配置内网 URL，没有额外 DNS/私网策略；配置文件是受信任管理边界，不开放给发送者。

## 版本与历史

每任务保存 payload_version、build version、目标指纹、无密钥协议与内容快照。修改 provider 定义只影响新任务，不重新渲染历史内容。当前只支持 payload v1；跨版本格式检查与迁移工具仍需补充。

凭据轮换读取新文件内容；更换实际接收人要提升 identity_version 或创建新目标。改变目标 options 会使旧身份任务失败，来源路由变更不会改变已有目标。

## 验收

使用本机 HTTP 接收端验证 JSON 标量类型、form、显式字段导出、秘密延迟注入、缺失值、响应业务码与 Retry-After。预处理失败时整条消息不入队，适配器不得自己持久化或重试。增加 provider 不需要改数据库枚举。
