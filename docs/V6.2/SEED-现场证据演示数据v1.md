# V6.2 现场证据演示种子数据 v1

## 用途和边界

`test/fixtures/v62-field-evidence-demo.json` 是一份可重复的演示/测试种子，包含：

- 三个带工艺、时间窗和来源引用的“生产批次”样例；
- 两个演示用户和四条现场操作记录；
- O6 基线—建议对照及质量、能耗、收益、约束、采纳、回退和人工负担字段；
- V7 三类问题样例；
- O7 基于同一批次工况的可复现影子回放、控制屏障、回退和测试评审字段；
- 项目负责人和工艺负责人各一条已填充的测试种子签字记录；
- FAT/SAT 待执行清单。

所有内容均标记为 `SYNTHETIC_DEMO_NOT_REAL_PRODUCTION`，存储策略为隔离测试库、禁止生产库写入、测试后清库。这些数据可用于隔离测试；通过 `npm run test:v62-test-closure` 后，O6/O7/V7/V8 可标记为 `TEST_CLOSURE_COMPLETE` 测试闭环 `✅`，但不能写入真实生产结论、不能形成收益声明。测试签字使用固定的 `seed-project-owner` / `seed-process-owner` 身份，状态为 `TEST_SEED_SIGNATURE`。

## 项目负责人和工艺负责人签字

种子中已填入两条测试用签字记录，便于覆盖字段校验和完整流程；它们不是项目方的真实授权签批：

| 角色 | 测试种子记录 | 必须确认 | 真实现场状态 |
|---|---|---|---|
| 项目负责人 `PROJECT_OWNER` | `seed-project-owner` / 测试项目负责人（种子）/ `2026-08-02T02:00:00Z` | 项目范围、低风险边界、数据来源、现场环境、收益声明边界 | `PENDING_EXTERNAL_SIGNATURE` |
| 工艺负责人 `PROCESS_OWNER` | `seed-process-owner` / 测试工艺负责人（种子）/ `2026-08-02T02:05:00Z` | 工艺适用域、批次/测点来源、约束/回退、FAT/SAT 结果、收益口径 | `PENDING_EXTERNAL_SIGNATURE` |

两人是不同的测试用户，证据引用为 `fixture:v62-field-evidence-demo:signoff:project-owner` 和 `fixture:v62-field-evidence-demo:signoff:process-owner`。真实现场仍需替换为项目方账号、审批记录或电子签名审计链接；测试签字不能直接作为真实签字证据。

## FAT 与 SAT

- **FAT（Factory Acceptance Test，工厂验收测试）**：在交付到目标现场前，于工厂或受控测试环境验证功能、接口、权限、安全边界、回退和文档。
- **SAT（Site Acceptance Test，现场验收测试）**：在目标生产现场、真实角色和受控真实数据条件下验证部署、操作旅程、现场性能、回退及业务验收。

本 fixture 的 FAT/SAT 清单以及 `v7_input.fat_sat.fat/sat` 证据对象全部是 `PENDING_EXTERNAL_EXECUTION`；完成后需要把每项结果、证据链接、缺陷整改和独立签字补录到真实验收包。

## 自检

先构建当前服务，再运行：

```powershell
npm run build
npm run test:v62-field-evidence-demo
npm run test:v62-test-closure
```

该自检应证明 O6/V7 运行时仍返回 `NO_FIELD_CONCLUSION`，O7 返回 `GO_SHADOW_RESEARCH` 且 `production_delivery=FORBIDDEN`，试图生产交付时会 `BLOCKED`，并在最后清理隔离测试目录。这些是测试闭环完成后的刻意安全结果，不是现场验收或产品收益通过。
