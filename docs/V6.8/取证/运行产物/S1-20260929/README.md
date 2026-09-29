# S1 批（单机傻瓜化 · 交接与首启，S1-1…S1-9）验证收据

日期：2026-09-29。执行：Claude Sonnet 5.5（推理强度低）。基线：S0 批提交 `81df9b2`。执行环境、依赖安装偏差与「完整 `npm run verify` 在本环境不可能字面 exit 0」的原因与 [S0 收据](../S0-20260929/README.md) 相同（云端 Linux 容器，非负责人 Windows 本机）；本收据只落仓库实现/测试轴，不外推现场、发布，也不能替代 Windows 本机完整门。

## 门禁结果

| 门 | 结果 | 日志 |
|---|---|---|
| `npm run build` | exit 0 | `gates/npm_run_build.txt` |
| 九道新门 `test:v68-s1-*` + 升级门（已接入 `test:quality-gates`） | 全部 exit 0 | `chain-results.jsonl`（各 `test:v68-s1-*` 步骤，含末 3 步） |
| `i18n:check` / `human:label-check` / `test:docs-truth` | exit 0 | `gates/npm_run_i18n_check.txt` 等 |
| `test:doc-links` | exit 1，失败链接集与干净 HEAD（S0）逐条一致（V6.7 取证目录未入库） | `gates/npm_run_test_doc-links.txt` |
| `electron --no-sandbox test/run-tests.js` | exit 1，失败条目 9 项，与干净 HEAD 逐条一致 | `gates/s1-run-tests.txt`、`run-tests-failed-items-mine.txt` |
| `npm run test:ui` | exit 0，160.0 s，失败 0、警告 0 | `gates/test_ui.txt` |
| 完整 verify 展开链（443 步 + 3 步 S1 新门） | PASS 425 / FAIL 26 / SKIP 1；**相对 S0 基线新增失败 0** | `chain-results.jsonl`、`baseline-compare.txt`、`chain-failed-steps/` |

## 过程中发现并已修的回归

首轮展开链（容器重启后续跑）暴露 3 个新增失败步骤：`keyboard-reachability-census`（83>81）、`empty-catch-census`（page-task-center 7>6）、`test:v63-m1-maintainability`（audit.ts handler 49→50）；`run-tests.js` 另有 2 个新增失败条目（`I2-2`、`S1-2 首启向导/demo 安装链路`，旧测试把旧行为当契约）。均已修复并整链重跑，最终新增失败为 0。细节见 `docs/V6.8/list.md` §8「S1」。链步骤 8 的记录早于两条旧断言的升级，最终以 `gates/s1-run-tests.txt` 为准。

## 反例

`counterexamples/`：S1-4（E1 保留旧计时器 / E2 无累计上限 / E3 任意发送方可延长）、S1-2（F 历史不按工艺）、S1-7（G 许可话术）、S1-9（H 覆盖客户自建版本 / I 出厂模板改回旧文风 / J 不出提示或不落确认），以及 S1-2、S1-6 的行为断言日志。S1-1/3/5/8 的「该挡的仍挡」为行为断言，未做变异转红证明（如实）。
