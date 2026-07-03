# V4.0 功能升级任务清单（A/B/C/D · 20 项）

> 对应 [工智策_软件功能说明书_v4.0.0.md](工智策_软件功能说明书_v4.0.0.md)（需求源）/ [PLAN.md](PLAN.md)（战略规划）/ **[PLAN-实现规格.md](PLAN-实现规格.md)（施工图：每项 DDL/签名/前端/算法/验收/测试，拿到即可写代码）** / [V4.0升级合理性评审与详细实施方案-源码复核版.md](V4.0升级合理性评审与详细实施方案-源码复核版.md)（2026-07-02 源码复核 + 勘误，冲突以其 §三勘误为准）。
> **状态图例**：⬜ 待领 / 🔄 进行中 / ✅ 已完成 / ⏸ 待决策
> **模型分工图例（2026-07-02 标注）**：🔴 **Fable 5**（错配引入静默 bug 的代价高于重开会话，勿降配）/ ⚠ **Opus 4.8 及以上**（Fable 5 亦可）/ 无标 = **Sonnet 4.6 可承接**（Opus/Fable 亦可）。分工原则：Fable 5 = 公共底座契约、ML 目标函数、不确定性设计、Python 半盲区兜底；Opus 4.8 = ML 契约实施、安全敏感配置、大文件拆分（有测试网）；Sonnet 4.6 = 规格明确的 CRUD/UI/配置化/编排复用。
> **协作规则**：[PLAN.md](PLAN.md) 是设计源、本文件是状态源；领项即占位（⬜→🔄），完工即更新（🔄→✅）并同步 PLAN.md 完成记录；改完必须 `npm run verify` 全绿（= tsc 零错误 + `npx electron test/run-tests.js` 全绿 + `npm run i18n:check` 0 缺失 + design:lint，2026-07-02 起已配好门禁与 pre-push 钩子，基线 457/0/7）。
> **实施波次**见 [PLAN.md](PLAN.md) 第四节。底座核查：A6/A7（DE+Pareto）、B2（SINDy）引擎已存在；`field_economics`/黄金批次/沙箱/行业包/设备健康底座均已就位——详见 PLAN.md 第一节可行性核查。
>
> **另**：此前已完成的「ML / 数据导入 / 工艺隔离」9 项修复清单已拆分至 [list-修复-ML与导入与工艺隔离.md](list-修复-ML与导入与工艺隔离.md)。
> **工程健康度治理**（与本功能路线正交）：技术债与整改计划（含逐项模型分工标注）见 **[工程健康度审查与技术债治理计划.md](工程健康度审查与技术债治理计划.md)**——W0 已收口（git + 门禁就绪），仅剩 W0-3 核对项。

---

## 第一阶段 · 经济核算地基

| ID | 功能 | 模块 | 状态 | 模型 | 落点(建议) |
|----|------|------|------|------|------|
| A3 | 经济数据字典与价格账套管理 | A 新增 | ✅ | Opus 4.8（承接 Sonnet 项） | econ IPC 12 handler（读免 token / 写 econ.edit）+ preload econ.* 扩展 + page-economics-center（价格账套 / 条目与绑定两 Tab）已落（2026-07-02）；S70 5 例全绿。**遗留（建议项，非阻塞）**：CSV/Excel 导入 + 演示账套种子未做 |
| A2 | 能耗成本核算（分装置分项） | A 新增 | ✅ | 🔴 Fable 5 | economic-calc-service 公共底座 + econ:calcTask/energyByArea IPC 已落（2026-07-02 Fable 5，EconCalcResult 接口已冻结）；**遗留：分项 UI**（page-economics-center Tab「能耗成本」，随 A3/A1 页面落地，Sonnet 4.6 可承接） |
| A1 | 经济效益核算总览（毛利） | A 新增 | ✅ | ⚠ Opus 4.8 | econ_calc_snapshots v2 迁移 + economic-calc-service snapshot/listSnapshots + econ:snapshot/listSnapshots + page-economics-center 默认「核算总览」/「能耗成本」Tab + S72 3 例全绿（2026-07-02） |
| C1 | 经济字段脱敏与本地核算 | 保密与审计 | ✅ | ⚠ Opus 4.8 | auditRepository 一键标 C + enabled=1 防陷阱 + 服务端阻断经济字段禁用；outbound-canary 扩种激活账套价格/最近 5 条快照分量；审计中心锁形徽标与批量按钮；S73 3 例全绿（2026-07-03） |
| C2 | 价值优化任务类型 | 分析任务 | ✅ | Opus 4.8（承接 Sonnet 项） | TaskType 枚举增 profit_max/energy_min/cost_min（VALID_ACTIVATION_TASK_TYPES 随枚举自动扩、迁移白名单同口径扩为 8 类）+ 任务向导下拉/引导 + taskTypeLabels + 三类经济领域提示词 seed（不喂价格）；S74 3 例全绿（2026-07-02，零 schema 改） |

## 第二阶段 · AI 与推演经济化

| ID | 功能 | 模块 | 状态 | 模型 | 落点(建议) |
|----|------|------|------|------|------|
| C3 | AI 建议经济影响评估 | 决策分析 | ✅ | Sonnet 4.6 | economic-calc-service marginalImpact + econ:marginalImpact 只读 IPC + 决策中心建议卡预计收益/成本变化/风险等级本地展示；S75 2 例全绿（2026-07-03） |
| A4 | What-if 利润推演 | A 新增 | ✅ | ⚠ Opus 4.8 | whatif-service + page-economics-center（**ML 契约敏感：嵌套覆盖路径，严格按实现规格 §0-E**） |
| A5 | 原料替代经济评估 | A 新增 | ✅ | Sonnet 4.6 | material-substitution-service + econ_material_alternatives v4 迁移 + econ:* 候选 CRUD/evaluate + page-economics-center「原料替代」Tab；S77 2 例全绿（2026-07-03） |
| C4 | 黄金批次库经济增强 | 黄金批次/案例复盘 | ✅ | Sonnet 4.6 | economic-calc-service.goldenEconRows + econ:goldenEconRows 只读 IPC + page-case-review 黄金批次经济列/排序/筛选；S85 2 例全绿（2026-07-03，不改 golden_batches 表结构） |

## 第三阶段 · 研发放大推演中心

| ID | 功能 | 模块 | 状态 | 模型 | 落点(建议) |
|----|------|------|------|------|------|
| B1 | 小试→中试→生产三级数据管理 | B 新增 | ✅ | Sonnet 4.6 | scaleup-service 项目/三级档案 CRUD + scaleup:* IPC/preload + page-scaleup-center（项目列表、三级卡片、B2 推演记录薄 UI）+ S80 3 例全绿（2026-07-03） |
| B2 | 放大推演引擎 | B 新增 | ✅ | 🔴 Fable 5 | scaleup-service.runScaleup（CI 放大/OOD/外推判定）+ scaleup:run IPC + scaleup.edit op + renderCIBadge/renderOODBanner 公共组件已落（2026-07-02 Fable 5）；**遗留：推演 Tab UI**（随 B1 建 page-scaleup-center 后加薄层，消费 scaleup.run + 公共组件即可） |
| B3 | 放大风险量化评估 | B 新增 | ✅ | ⚠ Opus 4.8 | scaleup-service.assessRisk（失败概率=越界尾概率⊕CI宽度⊕OOD 合成 / 参数敏感度±5%限流≤20需ML在线 / 设备越限读边design_pressure,temperature+节点约束+介质物质安全 / 预期损失=失败概率×试验成本）+ scaleup:assessRisk IPC/preload（写 risk_json，scaleup.edit）+ v7 迁移落 operating_point_json + page-scaleup-center「风险」Tab；S82 2 例全绿（离线，2026-07-03） |
| B4 | 放大经济性评估 | B 新增 | ✅ | Sonnet 4.6 | scaleup-service.assessEcon + scaleup:assessEcon IPC/preload + page-scaleup-center「经济性」Tab；预测均值覆盖 economic-calc、同工艺黄金批次现产对照、ROI/回收期写回 econ_json；S83 2 例全绿（2026-07-03） |
| B5 | 三级图谱拓扑差异对比 | 工艺图谱 | ✅ | ⚠ Opus 4.8 | scaleup-service.diffTopology（节点按 node_code 差集 + node_type/equipment_class/physical_constraints/class_attrs 变化；边按 from_code→to_code·medium 差集 + design_pressure/temperature/flow_quantity 变化；无位号节点排除+告警）+ scaleup:diffTopology 只读 IPC/preload + page-scaleup-center「拓扑差异」Tab（新增绿/缺失红/变化黄色标清单）；S84 2 例全绿（纯 DB，2026-07-03）。**遗留：X6 双画布可视化随 page-process-graph.js 392KB 拆分（W2-4）单列，本轮以色标差异清单达 DoD（差集正确+变化逐项）** |

## 第四阶段 · 寻优与绿色

| ID | 功能 | 模块 | 状态 | 模型 | 落点(建议) |
|----|------|------|------|------|------|
| A6 | 差分进化经济目标自动寻优 | ML 监控 | ✅ | 🔴 Fable 5 | 全栈已落（2026-07-02 Fable 5：server.py economic 目标分支 + econ-optimizer-service + econ:optimizeSubmit + ML 监控经济寻优 UI）；2026-07-04 已补跑 ML 在线段 S78-2/3 并修正 method=minimize 经济目标路由，`npm run verify` = 574/0/1 |
| A7 | Pareto 多目标优化 | ML 监控 | ✅ | 🔴 Fable 5 | 与 A6 一并落地（economic 模式复用 num_pareto>=2 三方案框架 + 经济归一尺度使保守/均衡/激进权重有效；方案卡带预期经济价值）；2026-07-04 已随 A6 跑绿 S78-3 |
| C5 | 设备健康经济损失诊断 | 工艺图谱/ML 监控/案例复盘 | ✅ | ⚠ Opus 4.8 | equipment-loss-service（能耗/收率/效率等退化代理量 → field_economics 或激活账套能耗价折算每日损失；缺基线/缺系数返回 null 不臆测）+ econ:equipmentLoss/equipmentLossNode IPC/preload + page-process-graph 节点损失卡 + page-ml-monitor 汇总卡 + page-case-review 详情附损失；S86 2 例全绿（离线，2026-07-03） |
| A8 | 碳排与绿色工厂核算 | A 新增 | ✅ | Sonnet 4.6 | econ_carbon_factors v5 迁移 + carbon-accounting-service + econ:* 碳因子/任务碳排 IPC/preload + page-economics-center「碳排核算」Tab；S79 2 例全绿（2026-07-03） |

## 同步增强 · 复用能力外壳

| ID | 功能 | 模块 | 状态 | 模型 | 落点(建议) |
|----|------|------|------|------|------|
| D1 | 操作员虚拟推演培训 | 沙盘培训 | ✅ | Sonnet 4.6 | training_sessions v6 迁移 + training-service + training:* 沙箱门禁 IPC/preload + page-training-center + 案例复盘/黄金批次沙箱入口；S87 4 例全绿（2026-07-03） |
| D2 | 行业工艺包管理增强 | 行业包 | ✅ | ⚠ Opus 4.8 | industry-pack-service payload 增 economics（items/carbon_factors/field_links）+ scaleup_template 两可选段；exportPack 只查三表**绝不碰 econ_prices/econ_price_books**（红线：价格绝不入包），importPack 事务内 upsert 打 pack_id + 只读三已知子段（注入价格被忽略，纵深防御）；v8 迁移给 econ_items/field_links/carbon_factors 加 pack_id；老 v1.0 包向后兼容；page-process-graph 导入预览列经济/放大条目数 + 「含经济模型/含放大模板」徽标；S88 3 例全绿（离线，含价格排除验证，2026-07-03） |

---

> **进度（2026-07-03）**：✅ **20 项全数收口**（A1–A8 / B1–B5 / C1–C5 / D1–D2），V4.0 功能升级 20 项全部完成。B3 已补齐放大风险量化（失败概率合成/参数敏感度限流/设备越限筛查/预期损失货币化，写回 risk_json）；B5 已补齐三级图谱拓扑差异对比（node_code 节点差集 + from_code→to_code·medium 管线差集 + 变化属性逐项 + 色标清单），B 模块（B1–B5）全数收口；D2 已补齐行业包经济/放大模板段（红线：价格账套绝不入包，导出只查三表 + 导入只读三子段纵深防御）。A3 为经济核算地基第一环，已交付价格账套/条目/字段绑定的 IPC + UI；A1 已补齐核算总览、能耗分项 UI 与快照留痕，page-economics-center 默认进入操作员可用分析视图；C1 已补齐经济字段 P0 屏蔽定级、金丝雀扩种与审计中心标识；C3 已把 AI 建议的本地边际经济影响接入决策中心；A4 已补齐 What-if 本地利润推演、嵌套 layer3 覆盖契约和经济中心页签；A5 已补齐候选原料 CRUD、候选单价内存替换、品质覆盖 What-if 评估和经济中心对比表；C4 已补齐黄金批次经济列动态计算、账套切换变值、排序筛选与案例复盘页展示；C5 已补齐设备健康经济损失诊断（退化代理量→本地每日损失估算，缺数据不臆测）；B1 已补齐研发放大项目/三级档案管理页，并把 B2 推演记录薄层 UI 接入；B4 已补齐放大经济性评估、同工艺黄金批次现产对照与 ROI/回收期本地留痕；A8 已补齐碳排因子表、任务碳排核算和经济中心碳排明细；D1 已补齐沙箱培训会话、参数演练、后果推演、评分报告与非沙箱阻断。开工前先读 PLAN.md 对应阶段设计 + 复核方案 §三勘误；A 模块地基（A3→A2→A1→C1→C2）须先于其依赖项；B 模块可与 A 后半段并行。**🔴/⚠ 项领取前必须核对当前模型是否匹配**（CLAUDE.md Rule 11）；Sonnet 4.6 项若由 Opus/Fable 承接亦可，反向降配需慎重。
