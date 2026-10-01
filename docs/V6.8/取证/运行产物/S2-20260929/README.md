# S2 批（入口与视图）收尾 + 2026-09-30 裁定落地 · 验证收据

日期：2026-09-30（云端会话）。执行：云端 Claude（Opus 档）。基线：S1 收据的展开链结果（`../S1-20260929/chain-results.jsonl`）。
执行环境、依赖安装偏差与「完整 `npm run verify` 在本环境不可能字面 exit 0」的原因同 [S0 收据](../S0-20260929/README.md)：云端 Linux 容器（Node 24.14.1 / npm 11.11.0 / Electron 43.2.0 + Xvfb，root 运行），**不是负责人 Windows 本机**。本收据只落仓库实现 / 测试轴，不外推现场、发布，也不能替代 Windows 本机完整门。

## 覆盖的改动

- S2-1…S2-4（2026-09-29 提交，当时未收口）；
- R27：首启向导去掉配置大模型一步；
- 第三轮复核发现 RV-1（本地 provider 端点限回环 / 内网）、RV-2（授权侧档位读取 fail-closed）；
- 负责人逐条裁定：S0-3 ⑤（CdpGateway 入出站白名单门）、S1（删除三个退役 handler）、S2 ①（放大推演打包版正式模式无证隐藏）、S2 ②（沙盘培训页文案）、S2 ③（研究页签渲染代码与 42 个动作注册删除、28 个 preload 出口撤下）。

细节见 `docs/V6.8/list.md` §8「云端 · S2 收尾、第三轮复核与待裁定落地」与 [`复核-第三轮-Claude-20260930.md`](../../../复核-第三轮-Claude-20260930.md)。

## 门禁结果

| 门 | 结果 | 日志 |
|---|---|---|
| `npm run build` | exit 0 | — |
| 完整 verify 展开链·第一轮（R27 之后、其余改动之前，456 步） | PASS 428 / FAIL 27 / SKIP 1；相对 S1 新增失败 1：`test:v64-o64-4-page-split`（S2-3 遗留：仍点研究页签） | `chain-results-round1.jsonl`、`baseline-compare-round1.txt` |
| 完整 verify 展开链·第二轮（全部改动之后，459 步，+3 道新门） | PASS 430 / FAIL 28 / SKIP 1；相对 S1 新增失败 2：`test:v68-z1-renderer-class-coverage`（基线里 `ml-adv-inline` 已不再使用）、`test/v61-m2-batch-aware-training.js`（守已删的指标 Schema UI）——**均为本批删除研究代码的连带，已修复并单独复跑 exit 0**；第一轮的 `v64-o64-4-page-split` 本轮通过 | `chain-results.jsonl`、`baseline-compare.txt`、`chain-failed-steps/` |
| `electron test/run-tests.js` 失败条目 | 第二轮链内 11 项，多出的 2 项（`S1-2 demo 安装链路`、`V59-UX02-4`）为本批连带，已按「升级不刷掉」改断言；**修复后复跑 9 项，与 S1 基线逐条一致**（SQ6/SQW1/SI1：root 运行与缺 Python 环境） | `gates/run-tests-final.txt`、`run-tests-failed-items-final.txt`、`run-tests-failed-items-s1-baseline.txt` |
| `npm run test:ui` | exit 0，163.0 s，失败 0、警告 0 | `gates/test_ui.txt` |
| 新门 | `v68-rv1-local-endpoint` 8/8、`v68-s2-scaleup-strict` 5/5、`v68-s2-sandbox-entry-copy` 3/3、`v68-s0-outbound-callsite-whitelist` 6/6、`v68-single-user-duty` 8/8、`v68-s2-ml-research-entry` 8/8、S2 四道原门均 exit 0 | 链内对应步骤 |
| `test:docs-truth` / `test:doc-links` | docs-truth exit 0；doc-links exit 1，32 条断链与 S1 逐条一致（V6.7 取证目录未入库），本批新增文档链接全部有效 | `gates/npm_run_test_docs-truth.txt`、`gates/npm_run_test_doc-links.txt` |
| `i18n:check` / `human:label-check` / `lint:empty-catch` / 键盘可达 / `ipc-contract-check` / `rc-preload-governance` / `ipc:new-handler-gate` | 均通过 | — |

链内其余 26 项失败与 S1 基线逐项一致（`electron.exe` 路径、Windows 虚拟环境 Python、`design-lint` 反斜杠基线、`windows-reparse-gate`、`test:doc-links` 缺 V6.7 取证目录、CdpGateway 依赖等环境性原因）。

## 本环境跑不了、须在 Windows 本机实跑

`test:v68-z1-ml-button-census`、`test:v65-r7-r10-ui`（需 ML 虚拟环境；已按新页签集合改写）、`test:v60-c1r-risk-return` 的 Python 段；以及完整 `npm run verify` 与 `npm run test:ui` 的字面 exit 0。

## 反例（证明新门不是恒真）

`counterexamples/`：在 `dist` 或源码上临时改、跑门、逐字节还原（文件首尾记 sha256 与 `restored_identical=yes`）。

- R27：`cx-r27-A`（向导换回含大模型一步）、`cx-r27-B`（开工清单删大模型项）；
- S2-1 / S2-2（S2 当时未落盘）：`cx-s2-1-A`（流程条按角色过滤加回）、`cx-s2-2-A`（入口改回高级页）、`cx-s2-2-B`（已在视图时不再打开选文件）；
- 复核抽查：`rv-S1-4-no-max`、`rv-S1-4-keep-old-timer`、`rv-S0-3-allow-cloud`、`rv-S0-1-implicit-any-role`、`rv-S1-9-overwrite-custom`；
- RV-1：`rv-1-A`（撤保存校验）、`rv-1-B`（撤 DPO 校验）、`rv-1-C`（判定放行任意主机）；RV-2：`rv-2-fail-open-back`；
- S0-3 ⑤：`cx-s0-3-5-cdp-stray-fetch`；S2 ①：`cx-s2-1q-A`（服务层恢复演示态放行）、`cx-s2-1q-B`（渲染层清单置空）；
- S2-3 / S2-4 的原有反例（`cx-s2-3-*`、`cx-s2-4-*`）保留。

全部转红，且还原后逐字节一致。
