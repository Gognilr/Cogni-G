# P1 历史盲测与 Offline Shadow 报告规格

> 版本：v1.0（2026-07-27）  
> 对应：P-01～P-05、TC-PILOT-001～003  
> 边界：本规格定义工程工装和报告证据格式，不声称当前仓库已有真实批次、30 批、连续 3 个月、模型资格、收益兑现或外部试点证据。

## 一、不可变裁定

1. 全程断网离线，不连接 DCS/Historian、LIMS、MES、ERP，不回写生产系统。
2. 输入、预测和结果是三份独立工件。`prepare` 和 `import` 阶段不得接触结果文件路径或结果值。
3. 每批必须经历 `PLANNED → IMPORTED → PREDICTION_FROZEN → RESULT_UNLOCKED`，不得跳态、回退或覆盖。
4. Offline Shadow 必须按 `production_at` 严格递增，前批未解锁比对时后批不能导入。
5. 预测冻结后只能用用户再次主动选择的独立结果文件解锁；`observed_at` 必须晚于 `predicted_at`。
6. 输入工件发现 `actual_value`、`final_result`、`y_true` 等结果型键即阻断；未登记文件、文件缺失、哈希变化、审计链断裂均阻断。
7. `30 个独立批次`、`连续 3 个月`只是规划下限参考，不是自动通过条件。原料范围、主要工况、时间外区间、目标标签和 OOD 边界缺任一项，证据账保持 `EVIDENCE_INCOMPLETE`。
8. 工程账与证据账分开：软件工装可记 `TOOLING_READY`；真实生产证据只能由现场独立数据与评审形成。

## 二、冻结方案

`plan.json` 是试点开始前的代表性方案，必须含：

- `pilot_id`、模式、冻结人和冻结时间；
- 工艺码；
- 预声明原料范围、工况范围、时间外定义、目标字段、预期 OOD 边界；
- 计划独立批次数和计划日历跨度；
- 每批唯一标识、生产时间、原料范围、工况、是否时间外；
- 可选的输入工件预期 SHA-256。

批次时间必须严格递增。冻结后修改方案会导致 `plan_sha256` 不一致，工作区 fail-closed。

## 三、三类工件

### 3.1 输入工件

只保存已由现有导入流水线生成的离线事实回执摘要：

- 批次标识、主动导入时间；
- 每个源文件的导入回执、SHA-256、来源声明人；
- 六层特征快照 SHA-256；
- 数据质量等级。

输入工件不复制最终产品结果。真实原始文件仍由现有 Historian/LIMS/MES/ERP 离线导入入口管理。

### 3.2 冻结预测工件

必须包含：

- 注册模型 ID、模型版本、预测时间；
- 数据门是否通过、OOD 状态、证据门状态、Blocked 原因；
- 冻结方案要求的全部目标预测及可选区间；
- 候选建议字段和值；无建议时使用空数组。

冻结动作只记录系统已产生的预测，不代替模型资格服务，也不把 `Experimental` 或 `Blocked` 包装成正式建议。

### 3.3 独立结果工件

必须包含：

- 独立结果文件 SHA-256、来源声明人、观察时间；
- 冻结方案要求的全部目标实际值；
- 每个实际值的血缘标识和可选单位。

结果缺字段、重复字段、非有限数值、无血缘、时间不晚于预测，均拒绝解锁。

## 四、状态、完整性和防泄漏

工作区保存冻结方案、状态账、逐批工件和自动报告。每个工件按原始文件字节计算 SHA-256，状态账使用前向哈希审计链。

每次操作前必须重新验证：

- 方案哈希；
- 审计链序号、前向哈希和条目哈希；
- 已登记工件存在且字节哈希一致；
- 未登记阶段不存在旁路写入的结果/预测/比对文件；
- Offline Shadow 不存在越序批次。

该机制提供本地完整性检测和错误阻断，不宣称能抵抗拥有文件系统完全控制权的恶意重写；正式证据仍须结合平台审计日志、源文件保全和独立复核。

## 五、自动比较和报告字段

逐目标计算：

- 误差 `actual - predicted`；
- 绝对误差；
- 实际值非零时的绝对百分比误差；
- 同时有上下界时的区间命中。

汇总报告必须包含：

1. 计划/已主动导入/已解锁批次数和日历跨度；
2. 数据通过率、OOD 率；
3. MAE、RMSE、可计算样本上的 MAPE、预测区间覆盖率；
4. 同字段连续建议的平均绝对步长，作为“建议稳定性”的可复算描述量，不替代业务稳定性评审；
5. Blocked 原因计数；
6. 原料、工况、时间外、独立批次和日历跨度覆盖缺项；
7. 冻结方案哈希、审计链头、逐批工件哈希；
8. 固定免责声明。

缺样本的统计项写“不可计算”，不得填 0。报告不得只给“通过/失败”，必须保留缺项。

## 六、报告结论枚举

- `TOOLING_READY`：仅表示工装可运行。
- `EVIDENCE_INCOMPLETE`：批次尚未全部完成或就绪度覆盖缺失。
- `PLAN_COVERAGE_COMPLETE_REQUIRES_INDEPENDENT_REVIEW`：冻结方案覆盖项在工装账面齐全，仍需独立评审；不等于模型 Qualified 或试点成功。

报告永远附：

> 本报告仅汇总已导入并完成盲测的工件；不证明真实试点、模型资格、收益兑现或外部试点已经完成。

## 七、CLI 操作

编译后运行：

```powershell
node dist/tools/pilot/cli.js prepare --plan plan.json --workspace pilot-workspace
node dist/tools/pilot/cli.js import --workspace pilot-workspace --batch B001 --input B001-input.json
node dist/tools/pilot/cli.js freeze --workspace pilot-workspace --batch B001 --prediction B001-prediction.json
node dist/tools/pilot/cli.js unlock --workspace pilot-workspace --batch B001 --result B001-result.json
node dist/tools/pilot/cli.js verify --workspace pilot-workspace
node dist/tools/pilot/cli.js report --workspace pilot-workspace
```

Offline Shadow 的每个批次都必须由用户重复执行 `import → freeze → unlock`，没有批量静默推进命令。

## 八、与 TC-PILOT 的映射

| 验收 | 工装证据 |
|---|---|
| TC-PILOT-001 | 输入无结果型字段；预测独立冻结；结果独立解锁；自动生成 JSON + Markdown 正式报告 |
| TC-PILOT-002 | 冻结代表性方案；严格时间顺序；逐批主动导入；统计五类指标；覆盖缺项不通过 |
| TC-PILOT-003 | 本工装只承接候选建议与结果工件；采纳、原因、批准值、执行值继续由 M2 五值闭环和人工审批记录承担 |

## 九、最终证据门

《生产级验收测试用例》十五项最终门仍全部有效。特别是当前没有历史生产数据，Data Readiness Gate 不具备通过条件。因此 P1 交付只能关闭工程缺口，证据账必须继续列出：

- 真实关键数据血缘与语义覆盖；
- 独立批次、时间跨度、原料/工况、目标标签和 OOD 覆盖；
- Offline Advisory 的人工审批与系统外执行记录；
- 真实预测误差、区间覆盖、Blocked 原因和建议稳定性；
- 实际经济和副作用的回录与独立复核。
