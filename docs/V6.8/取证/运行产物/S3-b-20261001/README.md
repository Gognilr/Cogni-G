# V6.8 S3-b 取证收据（2026-10-01）

范围：S3-2 的「系统身份 + 门槛预注册 + 抽出归档训练服务」（迁移 v109）。任务记录见 [`list.md`](../../../list.md) §8「S3-b」。

| 文件 | 内容 |
|---|---|
| `counterexample-runner.js.txt` | 变异反例执行器（改源码 → `tsc` → 跑门 → 记录红在哪条 → 逐字节还原并重新编译） |
| `counterexamples/cx-s3-b-01…19-*.txt` | 19 个反例各一份：改前 / 改后、门退出码、门输出（红在哪条）、源文件与 dist 的 sha256 前后值、`restored_identical=yes` |
| `gates/verify-final-exit.txt` | 完整 `npm run verify` 的退出码（取自单独落盘的退出码文件：`0`） |
| `gates/verify-final-tail.txt`、`gates/verify-final-s3b-gate-lines.txt` | 完整 verify 日志尾部与新门通过行（`v68-s3-2-identity-preregistration: 22 通过，0 失败`） |
| `gates/test-ui-tail.txt` | `npm run test:ui` 尾部（exit 0，失败 0 / 警告 0） |
| `gates/chain-first-round-results.jsonl` | 展开链（`verify:body` 逐步、遇红继续，462 步）首轮结果：仅 1 步 FAIL |
| `gates/chain-first-round-FAIL-v63-r2-reachability.txt` | 那一步的失败输出：UI 建的首位管理员不再恒为 id=1（系统账号占用了自增起点），测试已改为按用户名取 id |
| `gates/verify-first-attempt-FAIL-rb-auth-navigation-tail.txt` | 首次完整 verify 的失败尾部：`rb-auth-navigation` 反演 v58 前没有摘掉 v109 产物，系统账号行被当成「真人占用系统账号用户名」；测试已补 `V109_REVERSE_SQL`，不是产品缺陷 |

反例执行器用法：`node counterexample-runner.js.txt <仓库根> <输出目录> [变异 id 前缀…]`。执行器运行期间不得改仓库源文件（它会改写并还原被变异的文件）。
