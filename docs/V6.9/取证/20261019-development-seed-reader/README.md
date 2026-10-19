# 开发演示历史读写迁移专项取证

本目录记录 `scripts/seed-current-development-demo.js` 的原值层/规范读口迁移专项。门只加载种子脚本导出的目标函数，不执行脚本 `main()`，不访问默认 APPDATA 数据库。

## 结果

- 基线 Electron 子进程：实际进程退出码 `0`，独立 `child.exit` 收据为 `0`；4 个业务场景通过。详见 `gate-baseline-45592.log` 和对应的 `.process.exit`、`.child.exit`、`.receipt.json`。
- 退休 SQL 变异 Electron 子进程：在 needle-coke 工艺包及 DEVELOPMENT 数据库 fixture 就绪后，内存变异恢复 `historian_samples` 插入。具名断言 `DEV_SEED_REVIEW_RETIRED_SAMPLE_SQL_ROLLBACK_CONTROL` 因 `no such table: historian_samples` 真实失败；实际进程退出码 `1`，独立 `child.exit` 收据为 `1`。详见 `gate-retired-sql-mutation-45592.log` 和对应收据。
- 父 runner 验证两种子进程退出值、退出收据和变异日志锚后整体退出码为 `0`。见 `gate-45592.log` 与 `gate-45592.exit`。
- 测试语法检查退出码为 `0`，见 `final-evidence.json` 与 `node-check-final.exit`。
- `SHA256-copy-verification.json` 记录 scratch 原件与归档副本的逐文件 SHA-256 比对；归档副本均应为 `matches: true`。

## 旧无效红日志

`gate-run.log`、`gate-11732.log`、`gate-12392.log`、`gate-19436.log` 原样保留作历史记录，但**不计为有效负向证据**。它们在同一子进程内用 `assert.throws` 捕获了退休表异常，之后仍写出 `child.exit=0` 并正常退出；日志中虽然打印过 `EXPECTED_RED`，却没有真实退出码 `1`。具体说明见 `prior-expected-red-invalid.txt`。

## 复跑

在仓库根目录运行：

```powershell
$scratch = 'E:\CogniG-scratch\v69-development-seed-reader-20261019'
$env:TEMP = $scratch
$env:TMP = $scratch
Remove-Item Env:NODE_ENV -ErrorAction SilentlyContinue
node --check test/v69-review-development-seed-reader.js
node test/v69-review-development-seed-reader.js
```

父 runner 会分别启动 baseline 与 mutation 两个 Electron 子进程，并把各自临时目录放在 scratch 下。预期最终门退出码为 `0`；日志应报告 baseline `process_exit=0 child_exit_receipt=0 scenarios=4`、变异 `process_exit=1 child_exit_receipt=1`，以及整体成功。package 接线可使用：

```json
"test:v69-review-development-seed-reader": "node test/v69-review-development-seed-reader.js"
```
