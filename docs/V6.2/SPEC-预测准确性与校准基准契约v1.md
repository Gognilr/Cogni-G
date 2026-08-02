# 预测准确性与校准基准契约 v1

## 目的

统一 V6.2 预测评估的切分、指标和结论边界，避免用平均精度掩盖批次、工况、极端、OOD 或拒答风险。

## 契约

- `contract = accuracy_benchmark.v1`。
- 固定记录训练基线、时间留出、批次留出、工况留出和极端留出；同一记录只能进入一个切分。
- 必须记录 MAE、RMSE、区间覆盖、OOD 计数/召回、拒答率、规则命中率和缺失率，并保留批次、时间、工况与证据来源。
- 数据不是真实 production batch、批次数不足或未完成独立签字时，结论必须是 `NO_FIELD_CONCLUSION`，不得宣称现场准确率或收益。

## 证据

实现位于 `src/shared/contracts/accuracy-benchmark.ts`、`src/services/accuracy-benchmark-service.ts` 与 `test/v62-v3-accuracy.js`，门禁为 `npm run test:v62-v3-accuracy`。
