# 工智策 · Claude Code 工作交接文档

> **创建时间**：2026-06-04（V3 版本）  
> **继承自**：V2.0_PLAN.md（Phase 1-8 全部完成 + 追加功能 G1-G8 + DR-1-10）  
> **测试状态**：403/0/3 ✅（3 跳过=ml_server 离线；i18n 批量补译后回归全绿）  
> **TypeScript 编译**：零错误  
> **当前版本**：V2.3.1

---

## 永久规则（不得违反）

1. **编译/测试/运行阶段**：允许 `npm run build` / `tsc` / `npm install` / `npm start` / `electron .` / 运行测试。
2. **遵守设计结构**：以已实现功能为主，不随便扩大功能范围，严格按计划开发。
3. 后端用 TypeScript 严格模式，前端用 Vanilla JavaScript，**不引入 React/Vue/Angular**。
4. 所有数值输入使用 `parseFloat` / `parseInt`，不隐式转换。
5. 所有用户输入展示到 HTML 前必须经过 `escapeHtml()`。
6. AntV X6（无 React 依赖）已批准引入；联邦学习/同态加密/完整数字孪生**永久禁止**。
7. **开始新功能前必做**：读此文件确认当前状态和下一任务；完成后在 [docs/V3.0/PLAN.md](docs/V3.0/PLAN.md) 追加完成记录并更新时间戳。
8. **field_code 全局唯一性**：`cp_graph_node_metrics.field_code` 必须在整个系统中保持全局唯一，任何绑定冲突必须**阻断式报错**（不允许仅警告）。
   > **#38-A Layer 2（2026-06-18）澄清**：本条铁律**不变**。「两个工艺各有同名字段」的需求由**命名空间前缀**满足（方案 B，非复合主键）：`graph-repository.ts:upsertField` 在 raw `field_code` 已被**另一具体工艺**占用时，自动落 `${process_code}__${raw}` 命名空间码（复用 `pc__` 双下划线约定）。因此存储层 `field_code` 始终全局唯一、卫星表（field_classification/industrial_limits/historian/…）无须 process_code、本条阻断闸继续有效。若你在库里看到 `fcc__xxx` 这类带 `pc__` 前缀的码，它就是某工艺为避免跨工艺撞码而命名空间化的字段，**不是规则被破坏**。
9. **i18n 即时翻译策略（2026-06-22 起，取代旧延迟策略）**：改动量已变小，**不再用「待 i18n 追踪表」批量补译**——每次新增 UI 文案当场做完 i18n：新文案用 `t('中文')` 包裹，并**同步把「中文 key → 英文值」补进 [src/renderer/locales/en.js](src/renderer/locales/en.js)**（gettext 风格，中文原文即 key），完工即译完、不留尾巴。**两条铁律仍生效**：①查不到 key 在 en 模式优雅回退中文原文，绝不暴露 key；②有 `forEach(function(t))`/`var t=xxx` 等 **t 遮蔽风险**的函数体内若要翻译，必须用 `window.t()`。⚠ 勿用 `\n` 做 key（extract 捕获字面 `\n`、运行期为真换行→不匹配回退中文），多行拆句。下方「待 i18n 追踪表」已停用。
10. **测试延迟策略（2026-06-11 起）**：新功能不再随功能写专属测试段（S33/S35 那种），完工后仅在下方「待测试追踪表」记录。**但以下两项必须保留**：①每次完工前必须跑一遍现有测试套件 `npx electron test/run-tests.js`（~2 分钟），**全绿才算完工**——这是回归防线，不可省略；②tsc 零错误必须保持。`test:ui` 冒烟改为可选（t 遮蔽风险场景或重大重构时才跑）。
11. **任务协作规则（2026-06-11 起，多模型接力必守）**：**[docs/V3.0/list.md](docs/V3.0/list.md) 是唯一任务状态源**——开工前必读，确认状态再领任务；**领到即占位**（⬜ → 🔄），防止多人重复开发同一项；完工即更新（🔄 → ✅）并同步此处完成记录。⚠/🔴 标记的项必须核查当前模型是否匹配再开工，错配引入的静默 bug 代价高于重开会话。
12、回答问题全程中文
---

## 架构速查

```
主进程：TypeScript 严格模式 + Electron
渲染进程：Vanilla JS + HTML/CSS（无框架）
数据库：SQLite（better-sqlite3），WAL 模式，主库 + archive.db
ML 服务：Python 3.10 HTTP（端口 8765），XGBoost + SHAP + IsolationForest
加密：Electron safeStorage（AES-256-GCM）+ Ed25519 许可证体系
```

**关键文件**：

| 文件 | 作用 |
|------|------|
| `src/main/index.ts` | Electron 主进程，IPC 注册（160+ handle） |
| `src/main/preload.ts` | contextBridge 暴露 `window.api`（约 200 行） |
| `src/main/ipc/graph.ts` | CogniGraph 工艺图谱 IPC handlers（Phase 5 核心） |
| `src/services/task-context-builder.ts` | 六层包构建器（含 buildSixLayerPack 图谱驱动方法） |
| `src/services/industry-pack-service.ts` | **G0 行业包机制**（BUILTIN_NEEDLE_COKE_PACK 单一事实来源 + importPack/exportPack + .cgpack 序列化/SHA256 校验） |
| `src/renderer/app.js` | 路由/认证/主题/全局工具（约 643 行） |
| `src/renderer/pages/` | 18 个独立页面模块 |
| `src/renderer/index.html` | 页面骨架（18 个页面 div） |
| `src/services/desensitization-pipeline.ts` | 四级脱敏 P0/P1/P2/P3 + restore() |
| `src/services/external-model-call-service.ts` | 外发调用 + 脱敏 + DP 预算 + 三模式路由 |
| `ml/server.py` | Python ML：XGBoost/OOD/SHAP/Pareto/DAG/BBN |
| `V2.0_PLAN.md` | 历史完整记录（Phase 1-8 + G/DR 系列） |
| `docs/V3.0/PLAN.md` | 最新开发记录（CogniGraph Builder Phase 0-5 + Code Review 修复） |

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

**三模式路由**：`cloud_only`（纯云端）/ `local_only`（纯本地）/ `hybrid`（本地优先 + TrustScore 升级）  
**反哺飞轮**：云端调用 → 采集 `distillation_corpus` → 人工验证 → 导出 SFT/DPO 微调集 → 本地模型迭代

---

## CogniGraph 工艺图谱架构（CogniGraph Builder Phase 0-5）

**架构决议**：2026-05-28 正式批准 CogniGraph 工艺图谱重构  
**目标**：引入图数据库范式（节点 + 有向边），使 GraphRAG 成为可能

### 技术选型
- **图存储**：SQLite + `cp_graph_nodes` / `cp_graph_edges` 两张表（零新硬件，纯离线）
- **子图遍历**：SQLite `WITH RECURSIVE` CTE（BFS，无需 Neo4j 等图数据库）
- **图可视化**：AntV X6（框架无关，纯 Canvas/SVG，无 React 依赖）
- **旧表策略**：Phase 5.5 触发归档后主库六层表停止写入（但保留读取兼容）

### 已完成功能
| 阶段 | 状态 | 说明 |
|------|------|------|
| Phase 0 | ✅ | 双轨 DB 迁移 + GraphRepository |
| Phase 1 | ✅ | AntV X6 只读画布（P&ID 可视化） |
| Phase 2 | ✅ | 可编辑画布（P&ID 拖拽创作）+ Capability Token 守卫 |
| Phase 3 | ✅ | GraphRAG 子图提取 + 物理验证器（质量守恒 + 液压头） |
| Phase 4 | ✅ | 旧表退役（条件触发，归档到 archive.db） |
| Phase 5 | ✅ | **上下文构建器一刀切换**（字段字典换源 + buildSixLayerPack） |
| Phase 6 | ✅ | **任务中心导入**（图谱子图→任务实例一事务导入） |

### 4条不可逾越的设计纪律
1. **UI 一致性**：所有页面必须使用 `styles.css` 中的 CSS 变量，不得写死颜色/字号
2. **field metadata 解耦**：元数据查询优先 `field_dictionary`，回退到各层表
3. **field_code 全局唯一性**：`cp_graph_node_metrics.field_code` 全局唯一，冲突必须**阻断式报错**
4. **安全门**：高危操作必须经过 Capability Token 二次确认

---

## 已完成功能全景（截至 2026-06-04）

### Phase 1-3（安全底座 + 预测可信度 + 商业化）✅
- Argon2id 密码、AJV Schema 校验、IpcResult 统一格式、Capability Token 二次验证
- 字段分级矩阵（A/B/C）、HMAC 稳定伪名、结构化 restore、逐字段恢复审计
- ML 本地鉴权、OOD 检测、综合可信度评分、物理约束 SLSQP、Pareto 多目标反推
- 相似案例 CBR 检索、分析快照、结构化驳回 Drawer、Few-Shot 注入、样本权重分层
- SQLite 冷热分离、渲染进程状态总线（eventBus + store）
- Ed25519 许可证体系（standard/enterprise/flagship）、工业级配色、可信度看板 UI

### Phase 4-7（DR/G 系列追加功能）✅
- FPE 格式保留加密（`desens_uuid_map` 跨任务持久映射）
- `industrial_limits` 绝对物理极值表（与工艺设计值分离）
- 本地抗疲劳字体包（Inter + JetBrains Mono woff2）
- IPC Token Bucket 限流（30 req/min）
- CSS 永久设计令牌修正、Buckingham π 公式修正
- 贝叶斯 BBN 条件概率增量更新（驳回 → CPT 更新 → causal_edges）
- 差分隐私预算追踪（每日调用限额 + 进度条 UI）
- 组合重识别风险评分（k-匿名 Combo 版）
- 认知/偶然不确定性分解（Aleatoric vs Epistemic）
- 贝叶斯 DAG 因果推断（PC 算法，数据门控版，200+ 样本解锁）

### Phase 8（三模式架构 + 反哺飞轮 + 微调热插拔）✅
- GD-3 混合路由（RoutingPolicyRepository + TrustScore 自动升级）
- LocalContextPack（LocalContextBuilder + 本地证据块注入）
- DPO 云端裁判（dpo-judge-service + 自动偏好标注）
- 反哺语料超集（distillation_corpus，RAG/Few-Shot/SFT/DPO 四用途）
- Few-Shot 银行（few-shot-bank-service + `{{few_shot_examples}}`）
- 语料导出脚本 + FINETUNE_RUNBOOK.md
- 本地模型热插拔验证（ModelProviderConfig + `verifyHotswap()`）

### CogniGraph Builder Phase 0-5 ✅
- **Phase 0**：双轨 DB 迁移 + GraphRepository
- **Phase 1**：AntV X6 只读画布
- **Phase 2**：可编辑画布 + P&ID 拖拽创作
- **Phase 3**：GraphRAG 子图提取 + 物理验证器
- **Phase 4**：旧表退役（条件触发，归档到 archive.db）
- **Phase 5**：上下文构建器一刀切换（字段字典换源 + buildSixLayerPack）
- **Phase 6**：任务中心导入（图谱子图→任务实例一事务导入）

### 缺陷修复 + 功能补全（2026-06-03）✅
- **B1-B9**：经验编码 NULL/SQLite boolean/工艺图谱二次点击/反馈多次点击/页面刷新/ML Tab/路由保存/许可证导入
- **F1**：本地知识库文档预览（`_kdDocCache` + Modal）
- **F3**：反哺语料查看详情（`_corpusEntryCache` + 分区块 Modal）
- **F4**：脱敏规则状态直接切换（`toggleDesenRuleEnabled`）
- **F6**：策略模板按任务类型激活（`strategy_template_activations` 表 + 激活面板 + 脱敏管道接入）
- **F9**：水印日期格式选择器（5 种格式，`watermark_date_format` 设置键）
- **F10①**：原料目录编辑按钮（`pmEditRaw` / `pmSaveRawEdit`）
- **F10②**：原料检验指标管理全栈（DB 迁移 + Repository + IPC + 前端展开子表）

---

## V3.0 升级（Phase 8-11）

> **V3.0 升级时间线**：2026-05-28 ~ 2026-05-29

### Phase 8：图谱 Schema 精化 + 四维时空数据引擎 ✅

| 任务 | 状态 | 说明 |
|------|------|------|
| T1 图谱 Schema 补全 | ✅ | `node_code`/`parent_area_code` + `medium`/`design_pressure`/`design_temperature` |
| T2 四维时序列扩展 | ✅ | `task_process_metric_values` 新增 T-2/T-1/T₀ 三列 |
| T3 微积分中间件 | ✅ | `temporal-calculator.ts`（computeTemporalDerivatives） |
| T4 前端时间轴矩阵 UI | ✅ | 节点属性面板 + 任务数据编辑页时序展开 |

### Phase 9：图拓扑感知脱敏网关 ✅

| 任务 | 状态 | 说明 |
|------|------|------|
| T1 ObfuscationEngine | ✅ | `src/services/obfuscation-engine.ts`（节点换皮/介质洗稿/数值归一化） |
| T2 LLM Gateway YAML 蜕变 | ✅ | `src/services/llm-gateway.ts`（四段 YAML Prompt） |
| T3 Zod + DecryptionEngine | ✅ | `src/services/decryption-engine.ts`（Schema 校验 + 逆向还原） |
| T4 接入调用链 | ✅ | `external-model-call-service.ts` 注入图谱感知路径 |

### Phase 10：CAD/P&ID 图纸导入 ✅

| 任务 | 状态 | 说明 |
|------|------|------|
| T1 DXF 解析服务 | ✅ | `src/services/dxf-parser.ts` + `npm install dxf-parser` |
| T2 主进程 IPC | ✅ | `blueprint:parseDxf` / `blueprint:commitDxfImport` |
| T3 人工确认环 UI | ✅ | AntV X6 候选节点渲染 + 确认横幅 |

### Phase 11：ISA-101 工业级 HMI 完善 ✅

| 任务 | 状态 | 说明 |
|------|------|------|
| T1 等宽数字 + Crosshair | ✅ | `.data-table` tabular-nums + `tr:hover` 消光蓝 |
| T2 P1/P4 双模态告警卡 | ✅ | 决策中心红色拦截卡 + 蓝色通过卡 |
| T3 拦截字段落库 | ✅ | `recommendations.block_reason` + `physics_check_passed` |

---

### Code Review 修复（2026-06-04）✅
- **问题 1**：运行时过渡开关 `is_graph_mode` 清理（Clean-cut 原则）
- **问题 2**：`field_code` 全局唯一性改为阻断式报错
- **问题 3**：图谱写操作 IPC 鉴权（11 个 IPC 全部增加 Capability Token 检查）
- **问题 5**：六层包设计意图文档澄清（buildSixLayerPack 注释增强）

---

## 当前数据库表清单（关键表）

| 表名 | 用途 |
|------|------|
| `analysis_tasks` | 任务主表，12 状态机 |
| `recommendations` | 建议表（含 `confidence_score`/`rejection_tags_json`） |
| `execution_feedbacks` | 执行反馈（含 `sample_class`/`sample_weight`） |
| `desensitization_rules` | 脱敏规则（多级匹配模式） |
| `desensitization_strategy_templates` | 脱敏策略模板 |
| `strategy_template_activations` | 模板按任务类型激活映射 |
| `field_classification` | 字段分级矩阵（A/B/C） |
| `field_dictionary` | **字段元数据字典**（CogniGraph 核心） |
| `desens_uuid_map` | FPE 格式保留加密跨任务持久映射 |
| `industrial_limits` | 绝对物理极值（与工艺设计值分离） |
| `distillation_corpus` | 反哺语料超集（RAG/SFT/DPO/Few-Shot） |
| `raw_material_catalog` | 原料目录（类型枚举） |
| `raw_material_catalog_metrics` | 原料检验字段定义（含 `enabled`） |
| `causal_edges` | 贝叶斯因果边（BBN CPT 增量更新） |
| `cp_graph_nodes` | **工艺拓扑图谱节点**（CogniGraph 核心） |
| `cp_graph_edges` | **工艺拓扑图谱边**（CogniGraph 核心） |
| `cp_graph_node_metrics` | **节点-测点绑定**（CogniGraph 核心，含 field_code） |
| `cycle_type_defs` | **G0 周期类型枚举**（行业包提供，cycle_type 通用化；连续=campaign/间歇=batch/焦化=coking/decoking） |
| `decision_snapshots` | 分析快照（可追溯，含 SHA256 防篡改） |
| `restore_audit_logs` | 逐字段恢复审计 |
| `ai_routing_config` | 三模式路由配置 |
| `archived_context_snapshots` | 归档的六层 JSON 上下文（archive.db） |
| `substance_safety_props` | **平台级物质燃爆/毒性安全属性库**（LEL/UEL/闪点/自燃点/TLV/IDLH，装置无关恒真物性，`pack_id='builtin'`；驱动 `GLOBAL-FLAMMABILITY-MARGIN` 燃爆裕度元规则，按图谱边介质归一匹配） |
| `unit_conversions` | **平台级单位换算因子表**（同族线性 `from_unit→base` 的 factor/offset，温度族含偏移；`pack_id='builtin'`，单一事实来源；G7 `unit_convert` 工具从此表取因子，跨量纲报错） |
| `substance_molar_mass` | **平台级物质分子量表**（fluid/molar_mass_g_mol，与 substance_safety_props/property_correlations 的 fluid 对齐；摩尔↔质量换算基础数据，`pack_id='builtin'`） |
| `field_type_dimensions` | **平台级量纲注册表**（standard_field_type → M/L/T/Θ 维度指数 + dimensionless 标志，定义性数据；支撑 Buckingham π 无量纲化量纲齐性判断，`dimension-registry-repository.ts` 访问） |

---

## window.api 命名空间速查

```javascript
window.api.task.*          // 任务 CRUD、状态流转、离线结果导入
window.api.process.*       // 工艺数据、指标读写、原料目录、检验字段
window.api.model.*         // AI 模型 Provider 配置
window.api.ml.*            // ML 训练/预测/漂移检测/DAG/BBN
window.api.backup.*        // 备份创建/恢复/历史
window.api.setting.*       // 系统设置读写
window.api.report.*        // PDF/Word 报告导出
window.api.cdp.*           // CDP 数据包导出/离线结果文件选择
window.api.audit.*         // 审计日志、脱敏规则、k-匿名性、模板激活映射
window.api.rule.*          // 规则与约束、专家经验、案例复盘
window.api.routing.*       // 三模式路由配置
window.api.knowledge.*     // 本地知识库文档管理
window.api.corpus.*        // 反哺语料管理（RAG/SFT/DPO）
window.api.dpo.*           // DPO 偏好对管理
window.api.license.*       // 许可证管理（import/revoke/status）
window.api.graph.*         // 工艺图谱节点/边读写（全部需要 Capability Token）
window.api.dict.*          // 字段字典管理（需要 Capability Token）
window.api.field.*         // 字段分级矩阵
window.api.industrialLimits.* // 物理极值管理
window.api.pack.*          // G0 行业包导入导出（管理员；import 需 Capability Token pack.import）
window.api.window.*        // 自定义窗口控制（minimize/maximize/close）
```

---

## 测试套件

**运行命令**：`npx electron test/run-tests.js`

**测试结果**：
- 总用例：247
- 通过：246
- 跳过：1（ml_server 离线，环境性）

**测试段说明**：
| 测试段 | 用例数 | 说明 |
|--------|--------|------|
| S1 数据库初始化 | 22 | 所有核心表存在 |
| S3 任务 CRUD | ~25 | 任务全生命周期 |
| S11 工艺图谱 | 13 | CogniGraph 基础功能 |
| S21 上下文增强 | ~20 | 六层包构建 |
| S28 P0 Builder | 13 | 字段字典、绑定、批量坐标 |
| S29 P3 Builder | 8 | buildSixLayerPack 图谱→六层包 |
| S30 P4 Builder | 6 | importSubgraph 子图导入 |
| S55 ML 隔离 P6 | 5 | 多工艺池隔离端到端（需 ml_server 在线，离线 skip） |

---

## 开发建议

1. **开启新功能前**：先用 `npm run build` 确认当前代码无 TS 错误，再开始改动。
2. **核实优先**：P0/P1 任务有几项是"需核实是否已实现"，务必先读源码再写代码，避免重复实现。
3. **前端只改 `.js`**：所有页面模块在 `src/renderer/pages/`，不要修改 `app.js` 核心路由层，除非添加新页面路由。
4. **DB 迁移**：在 `database.ts` 的 `SQL_MIGRATIONS` 数组末尾追加，保证幂等（`IF NOT EXISTS` / `ALTER TABLE ... ADD COLUMN` 失败静默）。
5. **IPC 写操作必须鉴权**：所有 `graph:*` 和 `dict:*` 写操作必须传递并校验 Capability Token。
6. **field_code 唯一性**：任何涉及 `cp_graph_node_metrics.field_code` 的操作必须检查全局唯一性，冲突必须阻断式报错。

---

## 完成记录

> **瘦身（2026-06-14）**：历史 append-only 完成记录（168 条）已抽出归档至
> [docs/V3.0/CLAUDE_完成记录_归档.md](docs/V3.0/CLAUDE_完成记录_归档.md)，本文件不再逐条堆积。
> 最新完成记录请追加到 [docs/V3.0/PLAN.md](docs/V3.0/PLAN.md)（Rule 7 既有口径）；
> CLAUDE.md 仅保留永久规则 / 架构速查 / 表清单 / API 速查 / 活跃追踪表（待 i18n / 待测试）。

---

## 版本迭代说明（工艺建模中心 → 工艺图谱）

> **重要**：本次版本更新完成了核心架构的彻底重构，旧的"工艺建模中心"被"工艺图谱"完全替代。

### 删除的旧功能
| 类型 | 删除内容 | 说明 |
|------|---------|------|
| **页面** | `page-process-modeling.js`（1588 行） | 旧工艺建模中心页面彻底移除 |
| **数据库表** | 6 张四层模板表 | `process_metric_definitions` / `stage_result_definitions` / `process_unit_templates` / `process_stage_templates` / `device_area_templates` / `product_quality_metric_definitions` |
| **IPC Handler** | 13 个四层模板 IPC | `process:listDeviceAreaTemplates` 等 |
| **preload 条目** | 19 条四层模板 API | `window.api.process.listDeviceAreaTemplates` 等 |
| **Repository 方法** | 四层 CRUD 方法 | 替换为 tombstone 空桩 |
| **导入函数** | 4 个旧导入函数 | `importFullTemplate` 等（替换为桩） |

### 新增的替代功能
| 类型 | 新增内容 | 说明 |
|------|---------|------|
| **页面** | `page-process-graph.js` | 新工艺图谱页面（AntV X6 画布） |
| **数据库表** | 3 张图谱表 | `cp_graph_nodes` / `cp_graph_edges` / `cp_graph_node_metrics` |
| **IPC Handler** | 12 个图谱 IPC | `graph:addNode` / `graph:updateNode` 等（需鉴权） |
| **preload 条目** | 12 条图谱 API | `window.api.graph.*` |
| **Repository** | `GraphRepository` | 图谱节点/边 CRUD + BFS 子图提取 |
| **导入方式** | `importSubgraph` | 从工艺图谱导入子图到任务实例 |

### 数据导入方式变更
- **旧方式**：从四层模板表导入 → 已废弃
- **新方式**：从工艺图谱（CogniGraph）导入子图 → 任务数据编辑页第一步

---

## 文档索引

| 文档 | 用途 |
|------|------|
| [CLAUDE.md](file:///E:/Cogni-G/docs/CLAUDE.md) | 本文件，工作交接核心文档 |
| [docs/V3.0/CLAUDE_完成记录_归档.md](file:///E:/Cogni-G/docs/V3.0/CLAUDE_完成记录_归档.md) | **CLAUDE.md 瘦身归档**：从本文件抽出的 168 条历史完成记录（逐条改动摘要，2026-06-14 前） |
| [docs/V3.0/待测试追踪表.md](file:///E:/Cogni-G/docs/V3.0/待测试追踪表.md) | **CLAUDE.md 瘦身归档（2026-06-22）**：从本文件抽出的待测试追踪表（30+ 项，含每项 IPC/Service 签名与逐点验收要点）。补测时读此表，新登记也追加于此 |
| [docs/V2.0/PLAN.md](file:///E:/Cogni-G/docs/V2.0/PLAN.md) | V2.0 Phase 1-8 + G/DR 系列完整记录 |
| [docs/V3.0/PLAN.md](file:///E:/Cogni-G/docs/V2.0/V3.0/PLAN.md) | V3.0 CogniGraph Builder Phase 0-5 + 最新修复记录 |
| [docs/V3.0/工艺组态画布-分阶段施工计划.md](file:///E:/Cogni-G/docs/V2.0/V3.0/工艺组态画布-分阶段施工计划.md) | V3.0 原始施工方案 + 4条不可逾越设计纪律 |
| [docs/reference/TECHNICAL_SPEC.md](file:///E:/Cogni-G/docs/reference/TECHNICAL_SPEC.md) | 技术说明书（对外） |
| [docs/reference/FINETUNE_RUNBOOK.md](file:///E:/Cogni-G/docs/reference/FINETUNE_RUNBOOK.md) | 本地模型微调执行手册 |
| [docs/V3.0/CODE_AUDIT_REPORT.md](file:///E:/Cogni-G/docs/V3.0/CODE_AUDIT_REPORT.md) | **全代码审查报告**（四批+阶段二，安全链路清单+最终结论） |
| [docs/V3.0/list.md](file:///E:/Cogni-G/docs/V3.0/list.md) | **全量任务清单**（111 项，✅/🔄/⬜ 状态，含模型胜任度标注与下一步推荐；含「七、视觉精装修专项」9 项 + 「八、行业标杆专项 B1–B9」9 项可领取，B 项守"单机·非实时"红线） |
| [docs/V3.0/核心能力提升-总体开发方案.md](file:///E:/Cogni-G/docs/V3.0/核心能力提升-总体开发方案.md) | **V4.0 候选正式开发计划**（P0-P6 七阶段全量施工设计，每项含 DDL/IPC/服务/前端/算法/验收标准，可由任意开发者接手；PLAN.md 内有速览摘要与实施波次） |
| [docs/V3.0/视觉精装修-分阶段施工清单.md](file:///E:/Cogni-G/docs/V3.0/视觉精装修-分阶段施工清单.md) | **视觉/UI 精装修施工执行清单**（P0–P5 + S1-3：系统设置左树重构 / 公共组件参考实现 / 状态栏 / 铺开 / 令牌回填 / 微 craft + 命令面板·密度模式·报告精装。每项含落点文件 + 逐条验收 + Opus·Sonnet 分工 + §3 公共组件契约 + §5 按钮级精修细则 + §6 行业标杆专项 B1–B9（守"单机·非实时"红线）；配套设计规格=[视觉系统精装修-总体设计方案.md](file:///E:/Cogni-G/docs/V3.0/视觉系统精装修-总体设计方案.md)。已登记入 list.md「七」「八」） |
| [docs/V3.0/视觉精装修-接手提示词.md](file:///E:/Cogni-G/docs/V3.0/视觉精装修-接手提示词.md) | **视觉/布局精装修冷接手提示词**（可直接粘贴给新会话：必读文档序 + 铁律 + 源码核实的现状事实「死模具 page-header/toolbar·死 status-bar·ml-monitor 卡片汤·亮主题已降白·两套按钮待合一」+ 领项流程 + DoD 验收门 + 推荐起点） |
| [docs/V3.0/G7_P4-1_安全评审清单.md](file:///E:/Cogni-G/docs/V3.0/G7_P4-1_安全评审清单.md) | **🔴 安全关键 diff 人工评审清单**（G7 工具回路 + P4-1 无量纲化脱敏；逐点：位置→不变量→怎么核→自动化覆盖→置信度 + 评审结论模板。Opus 兜底 🔴 项的强制评审栓） |
| [docs/V3.0/P0-2_creator_user_id_迁移立项.md](file:///E:/Cogni-G/docs/V3.0/P0-2_creator_user_id_迁移立项.md) | **✅ 已执行完成**（2026-06-14）：任务归属键 `creator_name`→`creator_user_id` 迁移（根治同名碰撞/改名失主）。schema 双写+回填+repo+IPC 全链路切 user_id；无主任务对 operator fail-closed（仅 admin）。四件套全绿（356/0/2，S48 +8）。遗留：admin 无主任务认领工具（可选） |

---

## 🌐 多语言（i18n）

> **i18n 工程已正式收尾（2026-06-15）**：en.js 3841 条 / 0 空 / 0 缺失，全部渲染层页面双语化，
> 大模型输出语言指令 / 后端错误消息 / PDF·Word 报告均已跟随语言。tsc 零错误、test:ui 双语冒烟 0/0。
> 完整最终状态 + 可复用批量补译流程（wrap→extract→dump→fill）+ 地雷教训 + 核心约定见
> **[docs/V3.0/i18n工程归档.md](docs/V3.0/i18n工程归档.md)**。延迟策略见永久规则 #9。

### 待 i18n 追踪表（2026-06-11 起延迟策略）

> 新功能写中文明文（不内联 `t()`），完工后在此登记文件名与粗略条数，批量补译时统一处理（流程见上方归档文件）。
> ⚠ 遮蔽作用域（`forEach(function(t))`/`var t=`）内若必须写翻译，用 `window.t()`。

| 功能 / 文件 | 新增文案估算 | 备注 |
|------------|------------|------|
| *即时翻译策略（2026-06-22 起）已生效，此表停用，不再登记* | | |

> **批量补译收口（2026-06-22）**：Q7 领域提示词 + 任务编辑器（来源面板/工况图视图切换/区块空态/进度轨红点/字段卡删除按钮/向导步骤动态 key）+ 工艺组态中心（P&ID 标题栏/组件坞/设备分组/设备标签）+ 决策中心（分析结论上图图例 3 条动态 key）+ 案例复盘（所属工艺列）全部 wrap + 入 `en.js`（共约 75 条，i18n:check **0 缺失 0 空值**，回归 **427/0/3**），追踪行已清空。
> **批量补译收口（2026-06-20）**：降低门槛三步路线（角色分层/任务向导/工艺库开箱即用）+ 分级批量导入 + 智能推断 + 全流程总向导，以及历史遗留的提交反馈必填校验 / 金丝雀设置，全部 `t()` 文案已批量补译入 `en.js`（72 条，wrap→extract→dump→fill 流程，i18n:check **0 缺失 0 空值**、test:ui 双语冒烟 **0/0**），追踪行已清空。⚠ 注意：新文案勿用 `\n` 做 key（extract 捕获字面量 `\n`、运行期为真换行→不匹配致回退中文），多行用拆句或多元素。
> **批量补译收口（2026-06-19）**：#38 / #7 / 字典抽屉一致性 / 图谱导入防重 / ML 监控（重启锁定按钮 title）的全部 `t()` 文案已批量补译入 `en.js`（53 条，i18n:check 0 缺失、test:ui 双语冒烟 0/0），追踪行已清空。
> 增益矩阵后端错误也已跟随语言：`mlGainMatrixCompute` 改为 `t(r.error, {detail})`（中文原文即 key），`ipc/ml.ts:computeGainMatrix` 的 error 改为可翻译模板 + 独立 `detail` 字段（`{detail}` 由前端插值），相关 3 条后端句已入 `en.js`。

### 待测试追踪表（2026-06-11 起延迟策略）

> **保留回归防线**：每次完工后必须 `npx electron test/run-tests.js` 全绿才算完工（约 2 分钟）。  
> **补测流程**：读下表 → 参考对应功能的 IPC/Service 签名 → 在 `run-tests.js` 末尾追加 `section('S...')` → 完工后划掉此行。

> **📦 表体已抽出归档（2026-06-22 瘦身）**：完整待测试清单（30+ 项，含每项 IPC/Service 签名与逐点验收要点）见
> **[docs/V3.0/待测试追踪表.md](docs/V3.0/待测试追踪表.md)**。补测时读该文件 → 参考签名 → 在 `run-tests.js` 末尾追加 `section('S...')` → 完工后从归档表划掉。
> 新功能完工后的待测试登记**仍追加到归档文件**那张表，不再回堆到 CLAUDE.md。
