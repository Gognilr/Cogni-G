# V4.0 功能升级任务清单（A/B/C/D · 20 项）

> 对应 [工智策_软件功能说明书_v4.0.0.md](工智策_软件功能说明书_v4.0.0.md)（需求源）/ [PLAN.md](PLAN.md)（战略规划）/ **[PLAN-实现规格.md](PLAN-实现规格.md)（施工图：每项 DDL/签名/前端/算法/验收/测试，拿到即可写代码）**。
> **状态图例**：⬜ 待领 / 🔄 进行中 / ✅ 已完成 / ⏸ 待决策
> **协作规则**：[PLAN.md](PLAN.md) 是设计源、本文件是状态源；领项即占位（⬜→🔄），完工即更新（🔄→✅）并同步 PLAN.md 完成记录；改完必须 `npm run build` tsc 零错误 + `npx electron test/run-tests.js` 全绿 + `npm run i18n:check` 0 缺失。
> **实施波次**见 [PLAN.md](PLAN.md) 第四节。底座核查：A6/A7（DE+Pareto）、B2（SINDy）引擎已存在；`field_economics`/黄金批次/沙箱/行业包/设备健康底座均已就位——详见 PLAN.md 第一节可行性核查。
>
> **另**：此前已完成的「ML / 数据导入 / 工艺隔离」9 项修复清单已拆分至 [list-修复-ML与导入与工艺隔离.md](list-修复-ML与导入与工艺隔离.md)。
> **工程健康度治理**（与本功能路线正交）：第五轮架构审查发现的技术债与整改计划（P0 交付阻断 / P1 健壮化 / P2 演进，含逐项人天估算）见 **[工程健康度审查与技术债治理计划.md](工程健康度审查与技术债治理计划.md)**——其中 W0 两项（git 版本控制 / 剔除机密库）是"可交付甲方"的硬门槛，建议先做（许可证密钥经密码学核验已用真实生产对，无需替换，仅留一处过时注释待清理）。

---

## 第一阶段 · 经济核算地基

| ID | 功能 | 模块 | 状态 | 落点（建议） |
|----|------|------|------|------|
| A3 | 经济数据字典与价格账套管理 | A 新增 | ⬜ | econ_price_books/items 表 + ipc/econ + 账套管理 UI |
| A2 | 能耗成本核算（分装置分项） | A 新增 | ⬜ | econ_energy_meters 表 + economic-calc-service |
| A1 | 经济效益核算总览（毛利） | A 新增 | ⬜ | economic-calc-service + page-economics-center + econ_calc_snapshots |
| C1 | 经济字段脱敏与本地核算 | 保密与审计 | ⬜ | desensitization-pipeline P0 接入 + 审计中心标识 |
| C2 | 价值优化任务类型 | 分析任务 | ⬜ | analysis_tasks.task_type 增枚举 + 任务向导（零 schema 改） |

## 第二阶段 · AI 与推演经济化

| ID | 功能 | 模块 | 状态 | 落点（建议） |
|----|------|------|------|------|
| C3 | AI 建议经济影响评估 | 决策分析 | ⬜ | page-decision-center + economic-calc（本地 Δ） |
| A4 | What-if 利润推演 | A 新增 | ⬜ | whatif-service + page-economics-center（参数滑杆） |
| A5 | 原料替代经济评估 | A 新增 | ⬜ | material-substitution-service + 对比表 UI |
| C4 | 黄金批次库经济增强 | 黄金批次/案例复盘 | ⬜ | golden_batches 增经济列 + page-case-review 筛选 |

## 第三阶段 · 研发放大推演中心

| ID | 功能 | 模块 | 状态 | 落点（建议） |
|----|------|------|------|------|
| B1 | 小试→中试→生产三级数据管理 | B 新增 | ⬜ | scaleup_projects/levels 表 + page-scaleup-center |
| B2 | 放大推演引擎 | B 新增 | ⬜ | /scaleup_predict + SINDy scale_invariant + scaleup-service（强制置信区间） |
| B3 | 放大风险量化评估 | B 新增 | ⬜ | scaleup-service 风险段（失败概率/敏感度，复用 DE） |
| B4 | 放大经济性评估 | B 新增 | ⬜ | scaleup-service 接 economic-calc + 投资回报 |
| B5 | 三级图谱拓扑差异对比 | 工艺图谱 | ⬜ | graph BFS diff + page-scaleup-center/page-process-graph |

## 第四阶段 · 寻优与绿色

| ID | 功能 | 模块 | 状态 | 落点（建议） |
|----|------|------|------|------|
| A6 | 差分进化经济目标自动寻优 | ML 监控 | ⬜ | econ-optimizer-service + /reverse_infer objective_kind=economic（复用 DE） |
| A7 | Pareto 多目标优化 | ML 监控 | ⬜ | 复用 reverse_infer num_pareto>=2 三方案模式 + 经济目标 |
| C5 | 设备健康经济损失诊断 | 工艺图谱/ML 监控/案例复盘 | ⬜ | equipment-loss-service（equipment-health → 货币化） |
| A8 | 碳排与绿色工厂核算 | A 新增 | ⬜ | econ_carbon_factors 表 + carbon-accounting-service |

## 同步增强 · 复用能力外壳

| ID | 功能 | 模块 | 状态 | 落点（建议） |
|----|------|------|------|------|
| D1 | 操作员虚拟推演培训 | 沙盘培训 | ⬜ | training_sessions 表 + sandbox-mode 外壳 + ipc/training（强制 local_only） |
| D2 | 行业工艺包管理增强 | 行业包 | ⬜ | industry-pack-service 增经济/放大模板段 + .cgpack 序列化 |

---

> **20 项全部 ⬜ 待领。** 开工前先读 PLAN.md 对应阶段设计；A 模块地基（A3→A2→A1）须先于其依赖项；B 模块可与 A 后半段并行。
