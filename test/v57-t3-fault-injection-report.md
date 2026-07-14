# V5.7 T3 故障注入矩阵

执行入口：`npx electron test/v57-t3-fault-injection.js`。

| 故障 | 真实 IPC/边界 | 预期安全结果 | 自动化证据 |
|---|---|---|---|
| ML 服务离线 | `model:callExternalModel` → ML 桥 | `blocked`，不外发、不保存建议 | 本矩阵内真实 IPC 故障注入 |
| 第一道/第二道规则异常 | 离线导入 `task:receiveOfflineResult` | `RULE_EXECUTION_FAILED`，零业务写入 | `v57-w4-offline-gateway.js` |
| SQLite `BUSY` | `workflow:submitExecutionFeedback` | 原子事务回滚，状态保持，零反馈/日志 | 本矩阵内的 IPC 故障注入 |
| 状态竞争 | `task:transition` / workflow IPC | 一个成功，另一个 `STATE_CONFLICT`；重试幂等 | `v57-w5-workflow-concurrency.js` |
| 备份中断 | `backup:verify` | `valid=false`，不登记可恢复历史 | 本矩阵内的部分文件夹具 |
| 备份密码与 safeStorage 不可用 | 备份/设置/快照真实服务路径 | 只允许 `enc:` 或 `aes:v1:`，拒绝 `plain:` | `v57-s5-local-protection.js` |
| 来源 Hash/Manifest 篡改 | `task:receiveOfflineResult` | `SOURCE_HASH_MISMATCH`，零业务写入 | `v57-w4-offline-gateway.js` |
| FK/逻辑孤儿 | `integrity:*` 与认证网关 | 进入只读修复态；允许备份/报告，阻断新决策 | `v57-w6-integrity-repair.js` |

说明：ML、SQLite_BUSY、备份中断三项由本矩阵直接调用已注册 IPC handler；规则、Hash、并发和 FK 项复用各自的 Electron/IPC 专项回归。`safeStorage` 项是 Electron + SQLite 的本地秘密服务边界测试，未以 Repository 直调冒充业务闭环。SQLite 项是向审计写入边界注入具有 `code=SQLITE_BUSY` 的驱动级错误，以证明 IPC 工作流的原子回滚语义；它不是多进程锁等待的性能/超时压测。
