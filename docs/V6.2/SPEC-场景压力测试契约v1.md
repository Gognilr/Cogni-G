# V6.2 O4 · 场景与极端工况压力测试契约 v1

## 1. 目标与边界

O4 只验证 O3 已产生的候选/策略点在已声明扰动下是否仍可承受，不运行新的 DE/GPBO，不把合成场景当成现场收益或真实发生频率，也不产生任何 DCS/MES 写入。

压力测试覆盖六类扰动：原料波动、公用工程扰动、仪表偏差、设备衰减、标签延迟和模型失配。每个场景将六类扰动表示为 0–1 的幅度；方向、工程单位和候选响应由独立评估器给出，不能藏在场景向量中。

## 2. 场景矩阵

`StressScenarioService.buildScenarioMatrix()` 固定生成：

- `baseline`：六类幅度均为 0；
- 六个 `single_*_moderate`：分别只激活一种中等扰动；
- `joint_moderate`：六类同时为中等幅度；
- `joint_extreme`：六类同时为极端幅度。

场景 ID、因子顺序和内容哈希必须稳定。若接入现场频率，所有场景必须提供非负 `weight` 且总和大于 0；没有校准频率时只输出 `EMPIRICAL` 经验违例比例，并附 `SCENARIO_WEIGHTS_UNAVAILABLE_EMPIRICAL_ONLY`，不得称为总体概率。

## 3. 独立评估输入

每个候选在每个场景提供：

- 每个 O3 目标的有限 `objective_values`；
- 每个 O1 硬约束的有符号余量，余量 `< 0` 表示越限；
- 可选 `model_mismatch_score`（0–1）和 `label_delay_hours`；
- `EVALUATED/UNAVAILABLE/FAILED` 状态。

缺少场景评估、目标值、约束余量或出现非有限数时按安全失败计入违例，并输出放弃原因；不使用默认值补齐。

## 4. 输出与判定

对每个候选返回：

- 各目标的最坏值：最大化目标取场景最小值，最小化目标取场景最大值；
- 最坏场景、最小硬约束余量、最大模型失配和最大标签延迟；
- 违例场景清单、`violation_probability` 及 `EMPIRICAL/WEIGHTED` 口径；
- `ROBUST`、`CONDITIONAL` 或 `ABANDONED`；
- 明确的 `abandonment_reasons` 与 `condition_codes`。

超过调用方声明的违例概率、模型失配或标签延迟阈值即 `ABANDONED`。在阈值内但存在硬约束违例时只能 `CONDITIONAL`，不得伪造 `ROBUST`。缺评估、候选已被 O2 拒绝或无法验证约束时 fail-closed。O4 结果可作为 O5 安全盾输入，但 O4 本身不授予执行许可。

## 5. 稳定契约

- `stress_scenario.v1`：场景/候选分析结果；
- `STRESS_DIMENSIONS`：`RAW_MATERIAL`、`UTILITY_DISTURBANCE`、`INSTRUMENT_BIAS`、`EQUIPMENT_DECAY`、`LABEL_DELAY`、`MODEL_MISMATCH`；
- `stressScenarioSha256` 对去除自身哈希的结果做 canonical hash；
- 场景和候选均按 ID 排序后计算结果，输入重排不得改变结果哈希；
- O4 只读消费 O3/O2 结果，不覆盖 Champion、不修改候选准入账。
