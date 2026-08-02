# V6.2 O2：统一候选信封与准入契约 v1

## 目的

What-if、反算、GPBO 和 DE 策略点不得各自声明“可执行”。它们必须先输出同一份
`decision_candidate_envelope.v1`，再由主进程的 `CandidateAdmissionService` 按固定顺序
复核并把每个候选追加到 `decision_candidate_admissions`。

候选信封必须绑定：生产证据 `snapshot_id`、工艺、模型注册 ID、特征 schema hash、
O1 `constraint_set.v2` hash、MV 变化、预测区间、OOD、CVaR 状态、目标值和随机种子。
renderer 传入的预测点不能替代主进程调用 `mlBridgeService.predictEphemeral` 得到的独立复核。

## 固定准入顺序

1. `SCHEMA_FINITE`：契约、作用域、hash、有限数、区间和目标值。
2. `MV_WHITELIST`：只能调整 O1 编译出的 MV。
3. `UNIT_DIMENSION`：字段单位、量纲和候选单位一致。
4. `STEP_RATE`：单步、斜率和当前值基准。
5. `INDUSTRIAL_WORKSPACE`：工业极值、字段安全范围和设备工作区。
6. `PHYSICAL_MECHANISM`：表达式、单调性、联锁、守恒和机理域。
7. `PREDICT_EPHEMERAL`：主进程独立反事实预测与信封预测点一致。
8. `OOD`：域外拒绝，边界或未知降级。
9. `CONFORMAL_INTERVAL`：缺校准区间只能降级，不能伪造覆盖率。
10. `CVAR`：尾部风险未校准返回 `RISK_UNAVAILABLE` 并降级。
11. `PRODUCTION_EVIDENCE`：复用生产证据七维门；`BLOCKED` 候选拒绝。
12. `DUPLICATE`：同一 manifest 内候选 ID 不得重复复用不同信封。
13. `NON_DOMINATED`：有同批候选时剔除被支配点；完整策略集筛选由 O3 扩展。

任一步 `FAIL` 得到 `REJECTED`；没有失败但有条件得到 `CONDITIONAL`；全部通过才是
`ACCEPTED`。所有检查保存稳定机读码和证据引用；全部拒绝是合法结果，返回
`no_feasible_reason_codes`，不得伪造推荐。

## 持久化与入口

- v82 新增追加式 `decision_candidate_admissions`，正文、状态、检查、信封和哈希不可更新/删除。
- 相同 `manifest_id + candidate_id + envelope_sha256` 幂等；同候选 ID 换信封返回 `CANDIDATE_ID_REUSE`。
- `ml:admitCandidates` 只接受候选信封和 manifest ID；约束集由主进程按 manifest 工艺编译，
  独立预测由主进程调用 `predictEphemeral`，renderer 不能提交通过证据。
- O2 仍不等于人工批准或自动执行许可；观察期、安全盾和建议显示由 O5 收口。
