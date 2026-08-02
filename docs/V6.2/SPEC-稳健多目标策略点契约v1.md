# V6.2 O3：稳健多目标策略点契约 v1

## 约束

O3 只筛选 O2 已产生的候选，不新造 DE/GPBO。现有反算接口的
`conservative/balanced/aggressive` 是不同偏差权重的三个解，未经过真实非支配关系证明，
因此在 O3 前不得称为 Pareto 前沿。

## 筛选口径

- 每个目标显式声明 `maximize` 或 `minimize`。
- 有区间时，最大化目标使用区间下界、最小化目标使用区间上界作为 worst-case 值；
  无区间只保留点值并附 `OBJECTIVE_INTERVAL_UNAVAILABLE` warning。
- 候选出现严格支配者即从展示集剔除，但完整淘汰记录保留 `DOMINATED_CANDIDATE`。
- O2 `REJECTED`、非有限目标、重复候选和非法不确定性/安全裕度不能进入筛选。
- 在非支配集上以目标、设备安全裕度、输入不确定性和 CVaR 安全分数组合选择
  `CONSERVATIVE`、`BALANCED`、`AGGRESSIVE`；候选不足时返回缺失标签，不复制同一候选冒充三点。

## 风险边界

没有校准 CVaR 时保留候选但标 `UNAVAILABLE` 并在结果 warning 中返回
`RISK_UNAVAILABLE`；这不等于风险通过，也不产生现场执行许可。O3 输出仍须经过 O5
影子运行、安全盾和人工批准。

经济寻优的 `field_economics` 只通过 `field_dictionary.process_code` 读取当前工艺或显式
全局字段，带其他工艺作用域的系数被排除，避免 W-8 的跨工艺污染。
