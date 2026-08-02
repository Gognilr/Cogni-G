# 外发安全与证据门契约 v1

## 目的

固定 C5/O5 的外发最小化、证据完整性、prompt-as-data 和影子隔离边界。

## 契约

- 云端 payload 不得包含原始 historian 值、位号、文件路径、来源系统、机密字段或未授权批次数据。
- prompt 中的用户/模型文本只能作为数据；响应必须满足单一 canonical graph block、成本审计一致和服务端证据引用校验。
- 影子运行必须来自主进程只读范围，结果带哈希，不能写 recommendation、DCS、MES 或其他控制通道；renderer 自报收据无效。
- 伪造证据、越权批次、重复 canonical block、审计缺失和不安全响应均 fail-closed。

## 证据

实现复用 `src/services/outbound/c5-outbound-gate.ts`、`src/services/safety-shield-service.ts`，V4 回归为 `test/v62-v4-security.js`，门禁为 `npm run test:v62-v4-security`。
