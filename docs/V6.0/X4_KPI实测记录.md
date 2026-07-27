# V6.0 X4 · KPI 实测记录

> 记录日期：2026-07-27 ｜ 口径版本：1 ｜ 状态：**自动化工程闭环已实测；人工 KPI 与现场证据待补**

## 口径与禁止推导

- 本记录的自动化耗时从数据工厂 `generate()` 开始，到 `manifest`、`TruthLedger` 和守恒断言完成为止。
- `automation_assistance_events=0` 只表示脚本全程未请求人工输入、确认或介入；它**不是**人工求助次数为 0 的证据。
- 人工完成一次闭环的分钟数、人工求助次数必须由受控人工验收现场独立计时，当前一律记为 `null`。不得从自动化毫秒数换算、推断或宣传人工体验。
- 合成数据只证明软件工程可靠性，不能证明生产级证据、模型资格、收益兑现或外部试点已完成。

## 可复跑工装

```powershell
npm run build
npm run test:v60-x4-kpi
node scripts/v60-x4-kpi-measure.js --out-dir docs/V6.0/evidence/x4-kpi-YYYY-MM-DD
```

`test:v60-x4-kpi` 已进入 `npm run verify`。它会真实生成数据工厂标准场景，校验每条可测记录的 JSON schema、真值账、守恒闭合及“不填人工 KPI”边界。

## 本次实测（自动化工程闭环）

环境：Windows 10 x64；Node v24.14.1；4 × Intel i5-7400；16 GB RAM。原始可审计记录见 [x4-kpi-automation.json](evidence/x4-kpi-2026-07-27/x4-kpi-automation.json)。

| Wave | 标准场景与工程闭环 | 自动化耗时 | 自动化求助 | 人工分钟/求助 | 结论 |
|---|---|---:|---:|---|---|
| Wave 0 | 无同义数据工厂标准场景 | — | — | null / null | 证据缺口，未编造 |
| Wave 1 | minimal-3node：生成→manifest/TruthLedger/守恒 | 176 ms | 0 | null / null | 仅自动化实测 |
| Wave 2 | needle-coke：标准离线文件→批次血缘/守恒 | 287 ms | 0 | null / null | 仅自动化实测 |
| Wave 3 | needle-coke：可复算输入→文件指纹/真值账 | 661 ms | 0 | null / null | 仅自动化实测 |
| Wave 4 | defects-showcase：病理注入→真值账/守恒 | 484 ms | 0 | null / null | 仅自动化实测 |
| Wave 5 | 人工审批、系统外执行、真实结果回录 | — | — | null / null | 证据缺口，不能由 P1 回归替代 |

Wave 1–4 的 `dataset_sha256` 与逐项残差、周期数均写入 JSON；本次四项的 `max_abs_mass_balance_residual=0`。同一数据集重复出现在不同 Wave 是有意的：它们分别锚定不同工程闭环，不代表不同生产样本。

## 人工验收补录格式

每次人工 Wave 验收新增一条，必须保留原始观察而非事后估算：

```text
日期 / Wave / 操作者角色 / 标准场景 dataset_sha256 / 起始时刻 / 结束时刻 /
人工闭环分钟数 / 人工主动求助次数 / 求助对象与原因（无则明确“无”） /
导入与例外处置结果 / 审批或系统外执行边界 / 原始截图或审计记录位置 /
验收人 / 未覆盖步骤与原因
```

只有该人工记录可填报老板裁定的“完成一次闭环所需分钟数 + 求助次数”。Wave 5 还须满足 P1 的冻结、隐藏结果、独立结果文件解锁及人工审批记录要求。

## 最终证据边界

本记录不改变《生产级验收测试用例》第二十六章的最终门槛。当前尤其缺少真实批次、时间跨度、原料/工况及目标标签的 Data Readiness Gate，因此 X4 保持 `🔄`；不得把本页的工程毫秒数写成现场人工分钟数或“生产级/试点已通过”的结论。
