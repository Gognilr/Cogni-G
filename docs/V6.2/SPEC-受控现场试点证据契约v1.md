# V6.2 O6 · 受控现场试点证据契约 v1

## 1. 目的

测试闭环可以使用隔离种子验证完整链路，但不得把测试收据当作现场收益或生产授权。

O6 把影子运行后的现场试点变成可复核的基线—建议成对证据。它复用现有 `production_evidence_snapshots`、建议/执行反馈和决策收据的引用，不新增平行试点事实表，不新增 DCS/MES 控制通道。契约只负责记录和判定，不把合成夹具、离线报告或模型预测冒充现场收益。

## 2. 最小记录

本契约还支持仓内 `TEST_CLOSURE_COMPLETE` 测试闭环口径：隔离种子必须完成字段链路、同工艺作用域、聚合、确定性重放、拒答边界和清理动作；它不改变服务运行时的现场声明边界。

每组 `comparison` 必须属于同一 `process_code`，并包含：

- 基线生产批次、建议生产批次（影子运行可只保留 `advice_run_id`）、证据快照、建议 ID 和反馈引用；
- 质量、能耗、收益三类至少各一条同单位的 baseline/advice 数值及来源引用；不同单位只分别聚合，不跨量纲求和；
- 约束状态 `PASS/CONDITIONAL/BLOCKED`、违例数和收据引用；
- 采纳/拒绝/覆盖/不适用、回退标记和反馈引用；
- 完成时间、求助次数、人工步骤和来源引用。

试点范围必须显式列出低风险范围、用户、证据快照、建议和反馈引用；服务端拒绝跨工艺、范围外用户、重复比较、缺批次/建议/证据和非有限数值。

`shadow_only`、`direct_control_writes` 和回退/约束标记必须使用明确布尔值；缺失直控边界或类型混淆不得进入 `SIGNED`。任一 `BLOCKED` 约束案例只能返回 `NO_FIELD_CONCLUSION`。

运行时还必须对 `low_risk_scope` 与 `rollback_tested` 做布尔类型校验；类型混淆分别返回 `LOW_RISK_SCOPE_INVALID` / `ROLLBACK_FLAG_INVALID`，不能把错误输入当作正常业务状态继续计算。

## 3. 状态和声明边界

| 条件 | 服务状态 | 声明状态 |
|---|---|---|
| 低风险、无直控、回退已验证、真实生产批次、质量/能耗/收益完整、项目负责人≠工艺负责人且均有签字、约束全 PASS | `SIGNED` | `FIELD_EVIDENCE_READY` |
| 有 `CONDITIONAL` 约束或需人工复核 | `REVIEW_REQUIRED` | `REPORT_ONLY` |
| 任一比较的约束状态为 `BLOCKED` | `NO_FIELD_CONCLUSION` | `NO_FIELD_CONCLUSION` |
| 合成/混合数据、缺真实批次、缺独立双签、回退未验证或来源不完整 | `NO_FIELD_CONCLUSION` | `NO_FIELD_CONCLUSION` |
| 影子运行 | `SHADOW_ONLY` | `NO_FIELD_CONCLUSION` |
| 非低风险范围或任何直控写入企图 | `BLOCKED` | `NO_FIELD_CONCLUSION` |

签字时间必须是显式非空字符串且可解析为时间戳；数字、布尔值等类型混淆返回 `SIGNOFF_TIME_REQUIRED` 或 `SIGNOFF_TIME_INVALID`。`SIGNED` 只表示契约中的现场证据包满足完整性条件；产品宣传、财务确认收益和 V7 现场验收仍需项目负责人/工艺负责人在真实部署环境签字。没有签字不得宣称优化收益、准确率提升或现场可执行。

## 4. 交付与门禁

- 契约：`src/shared/contracts/controlled-pilot.ts`；纯服务：`src/services/controlled-pilot-service.ts`。
- 测试：`test/v62-o6-pilot.js` 使用合成夹具，仅验证 fail-closed、聚合和哈希确定性，不能替代真实现场数据。
- 本 O6 代码门不增加迁移；真实批次、真实用户和双负责人签字仍是 `FIELD_EVIDENCE_READY` 的生产声明附加门。隔离种子通过 `npm run test:v62-test-closure` 后，状态源可将 O6 标为测试闭环 `✅`，但服务结果仍保持 `NO_FIELD_CONCLUSION`。
