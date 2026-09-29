# S0 批（S0-1 合入 R15/R16、S0-3 封堵出境旁路）验证收据

日期：2026-09-29。执行：Claude Sonnet 5.5（推理强度低）。基线：main `a204db8` + 方案分支两个纯文档提交（S 组方案与 list §4.7）。

## 执行环境（如实）

- **不是负责人的 Windows 本机**：云端 Linux 容器（Linux 6.18，x64，root），Node 24.14.1 / npm 11.11.0（按仓库精确锁定装入会话临时目录，仓库文件未动），Electron 43.2.0（linux-x64，官方固定 checksum 安装），Xvfb 虚拟屏。
- 依赖安装偏差：容器出站策略拒绝 `registry.npmmirror.com`（锁文件里 57 个包的 resolved 主机）与 `cdn.sheetjs.com`，原样 `npm ci` 无法完成。做法：在会话临时目录用仓库 `package.json`/锁文件的**副本**安装（`--replace-registry-host=always --ignore-scripts`，完整性哈希照常校验），`xlsx` 因锁定的 0.20.3 只在被封的 sheetjs 站点，临时以 npmjs 的 **0.18.5** 代替；`better-sqlite3` 13.0.1 使用其自带的 N-API 预编译（`prebuilds/linux-x64.node`），在 Electron 43.2.0 下已验证可加载。仓库内 `package.json`、`package-lock.json` 未被修改。
- 因此下列结论只落**仓库实现/测试轴**；不外推现场、发布，也不能替代负责人 Windows 本机的 `npm run verify`。

## 完整 `npm run verify` 在本环境不可能 exit 0（干净 HEAD 同样如此）

字面运行 `npm run verify`（`gates/s0-verify-literal.txt`）在第 2 步 `test:p0d-electron-policy` 即 exit 1：该门检查 `node_modules/electron/dist/electron.exe`（Windows 可执行文件名）。`verify:body` 是 198 步 `&&` 链，`design-lint`（基线文件以 Windows 反斜杠路径为键）、`test:doc-links`（V6.7 取证目录未入库）、`windows-reparse-gate`、`.\ml\.venv\Scripts\python.exe …` 等步骤在 Linux 上同样必红。

替代做法：把 `verify:body` 展开为 **443 个原子步骤逐步执行、遇失败不停**（`chain-steps.json` / `chain-results.jsonl`），失败的每一步在**干净 HEAD 工作树**（本批改动之前）上用同一命令复跑对照（`baseline-compare.txt`）：

- 443 步：416 通过、26 失败（含 1 项仅限 verify-runner 内运行而跳过）；
- 26 项失败在干净 HEAD 上**逐项同样失败且退出码一致**（`baseline-compare.txt` 全部为 `SAME`）；
- `electron --no-sandbox test/run-tests.js` 是大套件，退出码相同可能掩盖新增失败，所以另比较失败条目：本批改动引入过 1 个新失败（`S42-5 验收③`，旧测试把「无量纲化缺基准 → 降级统计扰动」当契约，被 R15 改掉），已升级断言（守新行为，未删）并复跑，剩余 9 个失败条目与干净 HEAD 逐条一致（`run-tests-failed-items-*.txt`；SQ6/SI1 等由容器以 root 运行、缺 Python 环境引起）。
- `chain-results.jsonl` 里 step 8 的记录早于 `S42-5` 断言升级；最终状态以 `gates/s01-run-tests.txt` 为准。

`npm run test:ui`（`gates/s0-ui-mine.txt`）：exit 0，160.3 s，失败 0、警告 0。

## 反例（证明新门不是恒真）

在 `dist` 上临时改、跑门、逐字节还原（sha256 记在各文件首行，`restored_identical=yes`）；`src` 上的临时探针文件与追加行同样已还原/删除。见 `counterexamples/`。
