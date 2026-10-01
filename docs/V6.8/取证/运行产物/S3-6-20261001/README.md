# S3-6 · 拉取 99c7263 本机基线 + 末段稳态证据时段 · 验证收据

日期：2026-10-01。执行：Claude Opus 5.5（负责人 Windows 本机会话）。环境：Windows 11 Pro，Node 24.14.1 / npm 11.11.0 / Electron 43.2.0。

> ⚠ 本机系统级环境变量 `NODE_ENV=production`（Machine 作用域），会让 `npm ci` 省略 devDependencies（electron 缺失 → postinstall 失败）。本收据所有命令均以 `env -u NODE_ENV` 执行，系统设置未改动。产品代码不读 `NODE_ENV=production`，测试按需自设 `NODE_ENV=test`。

## 一、拉取后的 main 基线（未改动代码）

| 门 | 结果 | 收据 |
|---|---|---|
| `npm ci` | 首次 exit 1（31 s，`NODE_ENV=production` 致 electron 未装）；去掉后 exit 0（96 s） | — |
| `npm run build` | exit 0（9 s） | — |
| `npm run verify` | **exit 1**（109 s），首红即停在 `test:v60-c2b-constrained-bo` | `gates/verify-main-baseline-tail.txt` |
| 展开链（verify:body 逐步、遇红继续，460 步） | PASS 456 / FAIL 4 / 超时 0（1493 s） | `chain-base-results.jsonl`、`chain-base-failed-steps/` |
| `npm run test:ui` | exit 0（163 s，失败 0、警告 0） | `gates/test-ui-main-baseline-tail.txt` |

基线四条失败（均为代码问题，非环境）：

- `014` `test:v60-c2b-constrained-bo`：S2-3 撤下 `ml.suggestSampling` 出口后，源码文本断言恒红（云端 S2 收据同一报错被归为环境）。
- `019` `test:v68-z1-ml-button-census`：S2-3 删 42 个动作注册后只剩 45 个，扫描口径下限仍 ≥60，ML 未启动即退出。
- `195` `test:v67-j70-dashboard-data-consumed`：S3-7 的 `graphReady` 未按约定解构。
- `451` `test:v68-s2-customer-formal-mode`：测试未隔离 userData，读到本机 `%APPDATA%\Electron\` 遗留库（环境触发、测试缺陷）。

## 二、云端未实跑的三项

| 项 | 结果 |
|---|---|
| `test:v68-z1-ml-button-census` | main 上 exit 1（同上 019）；修下限后实跑 exit 0：声明 45 · 触发 34 · 排除 11 · 未覆盖 0（`gates/ml-button-census-fixed.txt`） |
| `v65-r7-r10-ui`（无 npm 脚本，绿态由 `test:v65-r6-field-artifact` 按路径调起） | r6 两层阻断（见下）；直接以 r6 生成的交付库跑绿态：先因 `READINESS_CARD_COUNT` 在页面上下文未定义失败（S2 `d0ec470` 引入），修后 exit 0（`gates/r7-r10-green-fixed.txt`） |
| `v60-c1r-risk-return`（无 npm 脚本，`node test/v60-c1r-risk-return.js`） | exit 0，Python CVaR 段无条件执行并通过 |

`test:v65-r6-field-artifact`：① 不开 `COGNIG_ECONOMICS` → seed-factory R23「没有 ACTUAL 经济任务」；② 打开后 → R26 退化面扫描 RED（`gates/r6-econ-on-r26-red.txt`、`gates/r26-degeneracy-scan.red-excerpt.json`）。未处理，待裁定。

## 三、首启升级 v107 → v108

活动库 `%APPDATA%\工智策\chemical-decision.db`：启动前 `user_version=107`；启动后 `108`、`field_dictionary.repeatability_r` 列存在；升级前快照 `db-snapshots\pre-upgrade-v107-to-v108-2026-10-01T05-39-40-667Z.db`（12.2 MB，`user_version=107`）；启动日志无 ERROR。

## 四、S3-6 与连带修复

改动、偏离方案与观察项见 `docs/V6.8/list.md` §8「S3-6」。

- 新门 `test:v68-s3-6-tail-steady-window` 18/18。
- 反例 `counterexamples/`（执行器 `counterexample-runner.js.txt`）：4 个全部在预期断言转红，源文件与 dist 产物 sha256 均逐字节还原。
- 展开链（含本批全部改动，461 步）：PASS 461 / FAIL 0（1581 s），`chain-s36-results.jsonl`。
- 首轮完整 verify 抓到本批自身问题（`v61-p6` 禁露 `field_code` / 未转义插值），已修：`gates/verify-round1-tail.txt`。
- 最终完整 `npm run verify`：**exit 0**（1628 s）；`npm run test:ui`：**exit 0**（162.5 s，失败 0、警告 0）。`gates/verify-final-tail.txt`、`gates/test-ui-final-tail.txt`。

展开链执行器：`chain-runner.js.txt`（把 `verify:body` 的 `&&` 链展开到叶子 npm 脚本、跳过 `--assert-lock`、逐步执行并落盘）。
