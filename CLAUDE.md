# 工智策 · Claude Code 工作交接文档

> **最后瘦身**：2026-07-02（第二轮；历史段落见文末「归档索引」，按需再读，勿默认加载）
> **当前基线**：git `main`，tsc 零错误，测试 **852/0/17**（2026-07-12 V5.4 全线收官后；跳过均为 ml_server 离线），门禁已配（`npm run verify` + pre-push 钩子）；DB 迁移已用至 **v22**（新迁移从 v23 起）
> **当前活跃战线**：**V6.0「生产级落地改造」已立项（2026-07-22）**——唯一任务状态源 [docs/V6.0/list.md](docs/V6.0/list.md)（六 Wave + 横切，~110 人天；规格源=同目录四份 V6.0 方案文档 + 跃迁建议书；开工必读 list.md 头部「全局裁定」八条）。**已收官战线**：V5.4（2026-07-12 当日收官，[docs/V5.4/list.md](docs/V5.4/list.md)）。**已收官战线**：V3.0 全量（含「七」「八」）、V4.0 功能 20 项、技术债 W0-W4、V5.0 功能池 9 项、V5.1 产品化、V5.2 架构治理、V5.3 推演闭环 16 项（各 list.md 为准）。新增能力速查（V5.3+V5.4）：表达式规则 2.0（expression_rules + expr-free-text-parser，函数白名单 pow/exp/ln/sqrt/abs/min/max + `^`）、**机理关联式库**（mechanism_correlations，$占位符绑定 + 7 条内置预设 + 推演双上下文校核 + 可行性报告第八章，写走 scaleup.edit）、放大推演闭环（实测回录/命中率/报告导出/**族聚合 family_tag + 驾驶舱族速览卡**）、**语料质量评分**（corpus_quality_weights 可配权重 + SFT/DPO 导出 minScore 过滤 + 飞轮健康四卡）、Sobol 受限敏感度、HAZOP 七引导词、诊断字段对齐（causal_edges.field_code）；design-lint 新增 gw-tag 短类名零容忍 + rgba() 文件基线两条防回潮规则

---
## Claude Fable：令牌节俭

在以 Fable、Opus4.8 模式运行时，进行规划和审查；将实现任务委托给子代理（代码使用 `model: sonnet4.6`，机械编辑/搜索使用 `haiku`），每个子代理一个任务。琐碎的单文件编辑可以直接进行。
## 永久规则（不得违反）

1. **编译/测试/运行阶段**：允许 `npm run build` / `tsc` / `npm install` / `npm start` / `electron .` / 运行测试。
2. **遵守设计结构**：以已实现功能为主，不随便扩大功能范围，严格按计划开发。
3. 后端用 TypeScript 严格模式，前端用 Vanilla JavaScript，**不引入 React/Vue/Angular**。
4. 所有数值输入使用 `parseFloat` / `parseInt`，不隐式转换。
5. 所有用户输入展示到 HTML 前必须经过 `escapeHtml()`。
6. AntV X6（无 React 依赖）已批准引入；联邦学习/同态加密/完整数字孪生**永久禁止**。
7. **开始新功能前必做**：读此文件 + 对应任务清单确认状态；完工后在对应 PLAN 追加完成记录（V4.0 功能 → [docs/V4.0/PLAN.md](docs/V4.0/PLAN.md)；技术债 → 治理计划文末；V3.0 遗留 → [docs/V3.0/PLAN.md](docs/V3.0/PLAN.md)）。
8. **field_code 全局唯一性**：`cp_graph_node_metrics.field_code` 全系统全局唯一，绑定冲突必须**阻断式报错**（不允许仅警告）。跨工艺同名字段由**命名空间前缀**解决：`graph-repository.ts:upsertField` 在撞码时自动落 `${process_code}__${raw}`（`pc__` 双下划线约定）——库里看到 `fcc__xxx` 是命名空间化字段，**不是规则被破坏**，勿"修复"。
9. **i18n 即时翻译（2026-06-22 起）**：新增 UI 文案当场做完——`t('中文')` 包裹 + 同步「中文 key → 英文值」入 [en.js](src/renderer/locales/en.js)（中文原文即 key）。三条铁律：①查不到 key 时 en 模式回退中文原文，绝不暴露 key；②`forEach(function(t))`/`var t=` 等 **t 遮蔽作用域**内必须用 `window.t()`；③**禁用 `\n` 作 key**（运行期不匹配→回退中文），多行拆句。
10. **完工门（2026-07-02 起由门禁强制）**：每次完工前必过 `npm run verify`（= tsc 零错误 + `npm test` 回归全绿 + i18n:check 0 缺失 + design:lint），pre-push 钩子会自动拦截（重克隆后 `npm run hooks:install` 恢复钩子）。新功能专属测试段可延迟，登记到 [docs/V3.0/待测试追踪表.md](docs/V3.0/待测试追踪表.md)；`test:ui` 冒烟可选。
11. **任务协作（多模型接力必守）**：对应战线的 **list.md 是唯一任务状态源**——开工前必读，**领到即占位**（⬜→🔄），完工即更新（🔄→✅）并同步 PLAN 完成记录。⚠/🔴 标记项必须核查当前模型是否匹配再开工（🔴=Fable 5 / ⚠=Opus 4.8 及以上 / 无标=Sonnet 4.6 可承接），错配引入的静默 bug 代价高于重开会话。
12. 回答问题全程中文。
13.每次完成后我会自己手动推git
14. **渲染层 UX 五公约（2026-07-09 起）**：①人语优先——编码上屏必须显中文名（field_name/字典回退），编码只作次要标注；②选择不输入——工艺/字段/单位/枚举一律下拉或字典带出，禁手打编码；③禁止裸 JSON 输入框面向业务用户，改结构化行编辑；④内容区必须有 gw-card/data-panel 边框容器；⑤label 禁直写英文变量名，必须 `t('中文')`。历史上多次纠正又复犯，违反即返工。
15. **经济能力三层边界（2026-07-22 裁定）**：①决策边际经济（建议收益/风险区间/兑现率）=核心；②批次经济核算仅作决策证据——最小科目（主原料成本+主要能耗+主产品收入，够复算边际贡献即止），缺项显式声明不阻断；③企业成本会计**永久禁止**——不做结算、财务对账、库存计价、摊销折旧、多币种账务，系统消费价格（账套=价格快照）但绝不充当财务真相源（那是 ERP 的领地）。UI 原则：经济信息长在决策上（建议卡/反馈页），经济中心页只作配置入口+证据下钻。详见 [docs/V6.0/V6.0技术跃迁建议书.md](docs/V6.0/V6.0技术跃迁建议书.md) §C5。
16. **三层披露公约（2026-07-22 起）**：系统内任何"结论"类展示只有三层——L1 一句话结论；L2 六格证据卡（数据等级/模型资格/OOD/规则/区间/风险）；L3 技术全文（右侧抽屉，一次点击可达，绝不主动打扰）。默认展示 L1+L2。禁止把 L3 细节糊在首屏（复杂感来源），也禁止只给 L1 无证据锚点（不可信感来源）。
17. **数字呈现计量学规则（2026-07-22 起）**：数值上屏的有效位数由 `field_dictionary.precision_abs`（仪表精度/方法再现性）决定，不由浮点计算结果决定；协调/推算值须带 ±不确定度；新代码禁止硬编码 `toFixed(n)` 冒充精度，统一走 `formatQuantity(field_code, value)`（该工具函数建成前，新增数值展示先按字段 precision_abs 手工对齐位数并留 TODO 标记）。

---

## 架构速查

```
主进程：TypeScript 严格模式 + Electron（nodeIntegration:false + contextIsolation + sandbox）
渲染进程：Vanilla JS + HTML/CSS（无框架）
数据库：SQLite（better-sqlite3），WAL + busy_timeout=5000，主库 + archive.db
ML 服务：Python HTTP（127.0.0.1:17765，X-ML-Token 鉴权），XGBoost + SHAP + IsolationForest + SINDy + DE/Pareto
加密：Electron safeStorage（AES-256-GCM）+ Ed25519 许可证体系（生产密钥已就绪，勿动）
```

**关键文件**：

| 文件 | 作用 |
|------|------|
| `src/main/index.ts` | Electron 主进程，IPC 已全部拆分至 `src/main/ipc/`（36 模块，528 个 handle），此文件现仅管窗口/托盘/单实例锁 |
| `src/main/preload.ts` | contextBridge 暴露 `window.api` |
| `src/main/database.ts` | 建表编排（1115 行；DDL 已拆 `db-schema.ts`，迁移已拆 `db-migrations.ts`） |
| `src/main/db-schema.ts` | 建表 DDL（707 行，全部 CREATE TABLE IF NOT EXISTS） |
| `src/main/db-migrations.ts` | W1-1 迁移框架：`user_version` 版本化，legacy 基线（v1，已冻结勿追加）+ `VERSIONED_MIGRATIONS` 注册表（**新迁移唯一入口**，v2 起连续递增，每包独立事务） |
| `src/main/ipc-capabilities.ts` | Capability Token（HIGH_RISK_OPS + OP_TTL_OVERRIDES） |
| `src/main/sandbox-mode.ts` | H6 训练沙箱（userData 整体重定向 + 重启，非热切换） |
| `src/services/task-context-builder.ts` | 六层包构建器（buildSixLayerPack 图谱驱动） |
| `src/services/desensitization-pipeline.ts` | 四级脱敏 P0/P1/P2/P3 + restore() |
| `src/services/external-model-call-service.ts` | 外发调用 + 脱敏 + DP 预算 + 三模式路由 |
| `src/services/ml-bridge-service.ts` | ML 桥（predict/predictEphemeral/reverseInfer 三件套） |
| `src/services/industry-pack-service.ts` | G0 行业包（.cgpack 序列化/SHA256/pack_id 溯源；**无 industry_pack_* 表**） |
| `src/renderer/app.js` | 路由/认证/主题（前端只改 pages/，勿动此层除非加路由） |
| `src/renderer/pages/` | 独立页面模块（每页一文件） |
| `ml/server.py` + `ml/engines/` | Python ML 引擎（W2-2 已拆：server.py=路由/注册表 721 行，引擎实现在 engines/ 11 模块）。**本机可自测**：`ml/.venv/Scripts/python.exe ml/server.py` 启动（17765，空 token 免鉴权）→ 13 个 ML 在线测试段激活（在线基线 483/1/1，S78-2 既有失败）；pyflakes 已在 venv | 

---

## 三轨闭环（核心业务流程）

```
原始生产数据
    ↓
TaskContextBuilder（六层数据包）
    ↓
DesensitizationPipeline（P0屏蔽 / P1扰动 / P2裁剪 / P3直传）
    ↓
MLBridgeService → XGBoost 预测 + OOD 检测 + 不确定性分解   ← 轨道1
    ↓
RuleEngineService → 第一道拦截（预测值违规检查）           ← 轨道2
    ↓
ExternalModelCallService → 大模型分析（三模式路由）
    ↓
DesensitizationPipeline.restore() → 逆向还原（字段分级白名单）
    ↓
RuleEngineService → 第二道拦截（还原值违规检查）           ← 轨道2
    ↓
RecommendationRepository → 保存建议
    ↓
专家驳回（结构化标签 Drawer）→ BBN CPT 增量更新
    ↓
执行反馈 → 样本权重分层（A/B/C） → ML 再训练飞轮         ← 轨道3
```

**三模式路由**：`cloud_only` / `local_only` / `hybrid`（本地优先 + TrustScore 升级）
**反哺飞轮**：云端调用 → `distillation_corpus` → 人工验证 → 导出 SFT/DPO → 本地模型迭代

---

## CogniGraph 工艺图谱（Builder Phase 0-6 全部完成）

图存储 = SQLite `cp_graph_nodes/edges/node_metrics` 三表；子图遍历 = `WITH RECURSIVE` CTE（BFS）；可视化 = AntV X6。数据导入走"图谱子图 → 任务实例"（旧四层模板体系已彻底移除，详见归档）。

**4 条不可逾越的设计纪律**：
1. **UI 一致性**：只用 `styles.css` CSS 变量，不写死颜色/字号；图标走 `window.icon()`，无 emoji。
2. **field metadata 解耦**：元数据查询优先 `field_dictionary`，回退各层表。
3. **field_code 全局唯一**（= 永久规则 #8）。
4. **安全门**：高危写操作必须 Capability Token 二次确认。

---

## 数据库表清单（关键表）

| 表名 | 用途 |
|------|------|
| `analysis_tasks` | 任务主表，12 状态机（task_type 自由 TEXT） |
| `recommendations` | 建议表（confidence_score/rejection_tags_json/block_reason/physics_check_passed） |
| `execution_feedbacks` | 执行反馈（sample_class/sample_weight） |
| `desensitization_rules` / `desensitization_strategy_templates` / `strategy_template_activations` | 脱敏规则/模板/按任务类型激活 |
| `field_classification` | 字段分级 A/B/C（**external_send_allowed 在此表**；仅 enabled=1 行生效——禁用 C 类行=放行外发，慎动） |
| `field_dictionary` | 字段元数据字典（CogniGraph 核心，PK=field_code） |
| `desens_uuid_map` | FPE 格式保留加密跨任务持久映射 |
| `industrial_limits` | 绝对物理极值（主键 param_code=field_code） |
| `field_economics` | 字段级边际经济系数（H4；value=C 级永不出境） |
| `golden_batches` | 黄金批次（经济值动态算，不加列） |
| `distillation_corpus` | 反哺语料超集（RAG/SFT/DPO/Few-Shot） |
| `raw_material_catalog` / `raw_material_catalog_metrics` | 原料目录/检验字段定义 |
| `causal_edges` | 贝叶斯因果边（BBN CPT 增量更新） |
| `cp_graph_nodes` / `cp_graph_edges` / `cp_graph_node_metrics` | 工艺图谱三表（设计压力/温度/medium 在**边**上；节点约束在 physical_constraints_json） |
| `cycle_type_defs` | G0 周期类型枚举（行业包提供） |
| `decision_snapshots` | 分析快照（SHA256 防篡改） |
| `restore_audit_logs` | 逐字段恢复审计 |
| `ai_routing_config` | 三模式路由配置 |
| `archived_context_snapshots` | 归档六层 JSON（archive.db） |
| `substance_safety_props` | 平台级物质燃爆/毒性属性（LEL/UEL/闪点等，pack_id='builtin'，按边介质匹配） |
| `unit_conversions` | 平台级单位换算（`base=from×factor+offset`，只到 base 单位，跨量纲报错） |
| `substance_molar_mass` | 平台级分子量表（摩尔↔质量换算） |
| `field_type_dimensions` | 平台级量纲注册（M/L/T/Θ 指数，支撑 Buckingham π） |

> ⚠ 三张任务值表的**值列名各不相同**：`task_process_metric_values.actual_value` / `task_raw_material_metric_values.value_number` / `task_product_result_values.actual_value_number`（历史 BUG-1 教训）。逐列 schema 权威 = [docs/V4.0/系统架构书-源码核验版.md](docs/V4.0/系统架构书-源码核验版.md)。

---

## window.api 命名空间速查

```javascript
window.api.task.*        // 任务 CRUD、状态流转、离线结果导入
window.api.process.*     // 工艺数据、指标读写、原料目录、检验字段
window.api.model.*       // AI 模型 Provider 配置
window.api.ml.*          // ML 训练/预测/漂移/DAG/BBN/反算三件套
window.api.backup.*      // 备份创建/恢复/历史（文件级整库）
window.api.setting.*     // 系统设置读写
window.api.report.*      // PDF/Word 报告导出
window.api.cdp.*         // CDP 数据包导出/离线结果
window.api.audit.*       // 审计日志、脱敏规则、k-匿名、模板激活
window.api.rule.*        // 规则与约束、专家经验、案例复盘
window.api.routing.*     // 三模式路由配置
window.api.knowledge.*   // 本地知识库
window.api.corpus.*      // 反哺语料（RAG/SFT/DPO）
window.api.dpo.*         // DPO 偏好对
window.api.license.*     // 许可证（import/revoke/status）
window.api.graph.*       // 图谱读写（写需 graph.edit token）
window.api.dict.*        // 字段字典（写需 token）
window.api.field.*       // 字段分级矩阵
window.api.industrialLimits.*  // 物理极值
window.api.economics.*   // H4 字段边际系数（写=graph.edit，调用点全在工艺组态中心页，勿迁移）
window.api.pack.*        // 行业包导入导出（import 需 pack.import token，admin）
window.api.window.*      // 窗口控制
window.api.econ.* / scaleup.* / training.* / doe.* / hazop.* / moc.* / diag.* / …  // V4.0/V5.x 已全部交付（econ.edit / scaleup.edit 等 op 现行生效）
// ⚠ 本表是常用速查非全集：preload 实际暴露 57 个命名空间，**完整清单以 src/main/preload.ts 为唯一事实源**（2026-07-12 R2 审查口径）
```

---

## 测试与完工

- **命令**：`npm test`（回归套件，~2 分钟）/ `npm run verify`（完工门四连）。
- **当前基线**：468/0/13（2026-07-02；跳过均为 ml_server 离线，ML 在线段离线自动 skip 不 fail）。
- **补测流程**：读 [docs/V3.0/待测试追踪表.md](docs/V3.0/待测试追踪表.md) → 在 `test/run-tests.js` 末尾追加 `section('S...')`（V4.0 新段建议拆独立文件 require 进来）→ 完工后从归档表划掉。

## 开发建议

1. 开工前 `npm run build` 确认零错误起点；完工过 `npm run verify`。
2. **核实优先**：先读源码再写代码，避免重复实现（文档行号会漂移，以当日 grep 为准）。
3. **前端只改 `pages/*.js`**，勿动 app.js 路由核心层（加新页面路由除外）。
4. **DB 迁移（2026-07-02 W1-1 重构后）**：新迁移只进 `src/main/db-migrations.ts` 的 `VERSIONED_MIGRATIONS`（版本从当前最大值 +1 连续递增，每包独立事务、错误直接抛、成功 stamp `user_version`）；**legacy 基线数组已冻结，勿再追加**（已 stamp 的库不会重跑该数组，追加 = 升级库上静默丢失）。ALTER 既有表现已安全（失败整包回滚并报错）。
5. **写 IPC 必鉴权**：graph/dict/econ/scaleup 等写操作必须传递并校验 Capability Token。
6. **ML 调用契约**：predict 入参=原始六层包（非脱敏包）；What-if 覆盖改嵌套 `layer3...metrics[].actual_value`（改扁平数组=静默空转）；临时预测用 `predictEphemeral`；反推 payload 必带 `process_code`；feature/target 键=真实 field_code。完整六条见 [V4.0 实现规格 §0-E](docs/V4.0/PLAN-实现规格.md)。

---

## 文档索引

### 当前活跃（开工必读）

| 文档 | 用途 |
|------|------|
| [docs/V6.0/list.md](docs/V6.0/list.md) | **V6.0 唯一任务状态源**（六 Wave 分解 + 模型分工 + 迁移阶梯 v42-v49 + 全局裁定八条；领项占位于此） |
| [docs/V6.0/V6.0技术跃迁建议书.md](docs/V6.0/V6.0技术跃迁建议书.md) | V6.0 跃迁项实现思路（§A-G，list.md 中 T 系任务的规格源） |
| [docs/V4.0/list.md](docs/V4.0/list.md) | V4.0 功能 20 项状态源（已收官，含模型分工标注） |
| [docs/V4.0/PLAN.md](docs/V4.0/PLAN.md) | V4.0 战略规划（可行性核查 + 四阶段波次 + 完成记录追加处） |
| [docs/V4.0/PLAN-实现规格.md](docs/V4.0/PLAN-实现规格.md) | **V4.0 施工图**（逐功能 DDL/签名/前端/算法/验收/测试段，拿到即可写代码） |
| [docs/V4.0/V4.0升级合理性评审与详细实施方案-源码复核版.md](docs/V4.0/V4.0升级合理性评审与详细实施方案-源码复核版.md) | 2026-07-02 源码复核 + **勘误**（与其他文档冲突以其 §三为准）+ 冷启动接手指南 |
| [docs/V4.0/系统架构书-源码核验版.md](docs/V4.0/系统架构书-源码核验版.md) | **schema/契约权威事实底座**（逐表逐列源码核验） |
| [docs/V4.0/工程健康度审查与技术债治理计划.md](docs/V4.0/工程健康度审查与技术债治理计划.md) | 技术债状态源（W0–W4 波次 + 模型分工 + 完成记录） |
| [docs/V3.0/待测试追踪表.md](docs/V3.0/待测试追踪表.md) | 待补测试段登记表（补测/新登记都在此） |
| [docs/V3.0/list.md](docs/V3.0/list.md) | V3.0 遗留可领项（视觉精装修「七」+ 行业标杆「八」，守"单机·非实时"红线） |
| [docs/V5.0/list.md](docs/V5.0/list.md) + [docs/V5.0/PLAN-实现规格.md](docs/V5.0/PLAN-实现规格.md) | **V5.0 功能池状态源 + 施工图**（HAZOP/MOC/DOE/谱系/SOP/诊断/合规报告/映射模板/协作包 9 项，2026-07-02 立项，ML 端零改动） |

### 历史参考（按需读，勿默认加载）

| 文档 | 内容 |
|------|------|
| [docs/V4.0/CLAUDE_瘦身归档_2026-07-02.md](docs/V4.0/CLAUDE_瘦身归档_2026-07-02.md) | 本文件第二轮瘦身抽出：已完成功能全景 / V3.0 Phase 8-11 / Code Review 修复 / 版本迭代说明 / i18n 收口记录 |
| [docs/V3.0/CLAUDE_完成记录_归档.md](docs/V3.0/CLAUDE_完成记录_归档.md) | 第一轮瘦身抽出的 168 条历史完成记录（2026-06-14 前） |
| [docs/V2.0/PLAN.md](docs/V2.0/PLAN.md) | V2.0 Phase 1-8 + G/DR 系列完整记录 |
| [docs/V3.0/PLAN.md](docs/V3.0/PLAN.md) | V3.0 CogniGraph Builder + 修复记录 |
| [docs/V3.0/i18n工程归档.md](docs/V3.0/i18n工程归档.md) | i18n 工程最终状态 + 批量补译流程 + 地雷教训 |
| [docs/V3.0/CODE_AUDIT_REPORT.md](docs/V3.0/CODE_AUDIT_REPORT.md) | 全代码审查报告（安全链路清单） |
| [docs/V3.0/G7_P4-1_安全评审清单.md](docs/V3.0/G7_P4-1_安全评审清单.md) | 🔴 安全关键 diff 人工评审清单（评审安全链路改动时用） |
| [docs/V3.0/视觉精装修-分阶段施工清单.md](docs/V3.0/视觉精装修-分阶段施工清单.md) + [接手提示词](docs/V3.0/视觉精装修-接手提示词.md) | 视觉精装修施工清单 + 冷接手提示词（领「七」「八」项时读） |
| [docs/reference/TECHNICAL_SPEC.md](docs/reference/TECHNICAL_SPEC.md) / [FINETUNE_RUNBOOK.md](docs/reference/FINETUNE_RUNBOOK.md) | 对外技术说明书 / 微调手册 |

---

## 🌐 i18n 状态

工程已收尾（2026-06-15，en.js 5000+ 条 / 0 空 / 0 缺失，全页面双语 + 报告/错误消息跟随语言）。日常按永久规则 #9 **即时翻译**；批量补译流程与历史收口记录见 [i18n工程归档.md](docs/V3.0/i18n工程归档.md) 与 [瘦身归档](docs/V4.0/CLAUDE_瘦身归档_2026-07-02.md)。
