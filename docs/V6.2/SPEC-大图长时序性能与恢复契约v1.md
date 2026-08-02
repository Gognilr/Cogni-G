# 大图长时序性能与恢复契约 v1

## 目的

确保单机 Electron + better-sqlite3 的长时序读取不冻结主线程，并为后续现场硬件性能与恢复验收保留明确边界。

## 契约

- 超过十万行的 historian 读取必须走只读工作线程或分页；返回窗口聚合，不把原始点批量回传渲染层。
- 聚合桶数有界，非法参数、线程异常、取消或超时必须 fail-closed；主线程需要保持可观测心跳。
- 本地夹具只证明代码路径和边界行为，不等价于百万点、1k/10k 图节点、固定硬件 P95、崩溃恢复或现场签字。
- 现场性能阈值必须在目标硬件上冻结后才能形成产品声明。

## 证据

实现位于 `src/main/db-read-worker.ts`、`src/main/db-read-worker-service.ts` 与 `test/v62-v5-performance.js`，门禁为 `npm run test:v62-v5-performance`。
