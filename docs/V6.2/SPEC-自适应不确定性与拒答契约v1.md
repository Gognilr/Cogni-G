# V6.2 H5：自适应不确定性与拒答契约 v1

## 目的

H5 将模型输出统一为四档运行模式，并把区间校准、应用域、输入质量、模型分歧和机理残差收敛到同一份可审计证据中。缺失证据不得被中位数填充或旧信任分数掩盖。

## 输出契约

Python `ml/engines/uncertainty.py` 输出 `adaptive_uq.v1`：

- `PREDICT`：应用域内、区间有效且证据充分；允许展示预测和建议候选。
- `DEGRADED`：应用域边界、区间偏宽或仅机理基线可用；展示保守结果并限制动作。
- `CHECK_ONLY`：模型分歧、窗口契约显式降级或少量关键特征缺失；只展示核查项和根因线索。
- `ABSTAIN`：OOD/应用域证据不可用、区间失效、数据质量 D、硬约束冲突、关键特征大面积缺失或机理组合阻断；不向下游提供可用预测，并返回 `reason_codes` 与 `supplement_evidence`。

`src/services/ml-bridge-service.ts` 对 `ABSTAIN` 抛出 `ML_UQ_ABSTAIN`，避免空数组被误当成“模型通过”后落库或进入反事实优化。

## 校准规则

- 区间使用独立 OOF 残差，按 `process_code`、`product_code`、`condition_code`、`load_code`、`regime_index`、`cycle_bucket`、UTC 日 `time_bucket` 选择最具体的可用 margin。
- 分组样本低于 10 时标记 `INSUFFICIENT_SCOPE_CALIBRATION`，不伪装成分组覆盖率；只有真实 global OOF margin 可用时才允许 global fallback。
- `conf_lo/conf_hi` 必须有限、顺序正确且 `interval_calibration.status=available`；否则 `ABSTAIN`。
- 应用域的 SIMCA、杠杆和 kNN 证据分别保留；单个稀疏 kNN 异常只进入 `NEAR_BOUNDARY`，至少两个独立检测器越界才进入 `OUT_OF_DOMAIN`。
- Legacy `trust_score` 由 UQ 决策封顶：`PREDICT=1.0`、`DEGRADED=0.75`、`CHECK_ONLY=0.45`、`ABSTAIN=0.15`，并在 breakdown 写入模式和原因。

## 可复核门

`npm run test:v62-h5-uq` 覆盖：OOF 分组校准、四档决策、OOD/数据 D/区间失败拒答、信任分数封顶，以及隔离 ML 服务对域内/域外/缺特征输入的真实响应。
