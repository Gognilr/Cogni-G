# V5.2 架构治理专项 · 任务状态源（list.md）

> **立项**：2026-07-10（基于《Cogni-G 架构审查建议》）
> **定位**：**架构质量冻结波次**——不新增业务功能，优先降低“模块越来越多、没人敢改”的长期风险。V5.1 已完成产品化增强后，本波次把工作重心从“继续加功能”转向“可维护、可升级、可发布、可验证”。
> **状态图例**：⬜ 待领 / 🔄 进行中 / ✅ 已完成 / ⏸ 暂缓 / ⚠ 需复核
> **协作规则**：本文件是 V5.2 唯一任务状态源；领项即占位（⬜→🔄），完工即更新（🔄→✅）并在文末追加完成记录。完工门默认 `npm run verify`；纯文档/审计项至少给出源码证据、命令输出或可复核清单。

---

## 〇、总计划

V5.2 不做“大爆炸重构”，采用“先量化、再切片、每刀可回归”的治理方式。

| 阶段 | 目标 | 输出物 | 完工判断 |
|------|------|--------|----------|
| Phase 0 | 建立事实底座 | 架构审计表、代码指标快照、风险排序 | 每个结论能指到源码/脚本/测试 |
| Phase 1 | 收口协作冲突最高区域 | Renderer 拆分计划与首批拆分、IPC 责任边界 | 单次拆分可独立验证，不破坏现有页面 |
| Phase 2 | 固化后端边界 | Service/Repository 业务逻辑边界、Capability 闭环 | 写权限与业务规则不再散落多层 |
| Phase 3 | 强化升级与发布质量 | Migration 备份/验证/回滚策略、Release Checklist | 客户库升级失败可诊断、可恢复 |
| Phase 4 | 建立长期工程仪表盘 | 性能基线、场景测试、代码指标仪表 | 后续版本能用数字判断退化 |

**优先级原则**：
1. 先做审计和指标，不凭感觉重构。
2. 先切高频变更的大文件，不碰低收益稳定文件。
3. 先补边界和测试，再扩大拆分范围。
4. 所有架构治理不得引入 React/Vue/Angular，不改变既有 Electron + Vanilla JS 路线。

> **执行顺序修订（2026-07-10 Fable 复核）**：波次执行顺序调整为 **A → M → C → I → B → R → P/S → Q**。理由：Migration 无升级前备份/迁移后校验（M）与 License 服务层可绕过（C2）是直接面向客户的商业风险，优先级高于 Renderer 拆分（开发体验问题）。另：**A1 与 Q1 落点与产出重叠，合并为一项执行**（一个 `scripts/arch-metrics.js` 同时服务审计快照与后续趋势对比），Q2 直接复用该脚本；S3 验收线定为 10 万级，100 万级仅探边记录上限。同一时间最多两条线并行（一条审计/文档线 + 一条代码线）。

---

## 一、模型分工与红线

| 模型 | 职责边界 | 红线 |
|------|----------|------|
| **Fable 5** | 架构审查、任务拆解、验收标准、状态源维护 | 不直接替代源码证据；审计结论必须可复核 |
| **GPT5.5** | 后端边界、IPC 拆分、Migration、指标脚本、只读聚合 | 默认不碰 `src/renderer/**` |
| **Opus 4.8** | 安全/授权/迁移/跨层契约/高风险重构 | Capability、License、Migration 改动必须带回归 |
| **Sonnet 4.6** | Renderer 拆分、页面模块化、UI 冒烟、场景测试脚本 | 不自造框架；继续使用现有 gw 组件和 i18n 规则 |
| **Codex** | 源码事实复核、跨层缺陷闭环、专项回归与交付文档冻结 | 高风险项逐个闭环；不得以门禁全绿替代真实语义核验 |

---

## 波次 A · Architecture Review 事实底座（先做）

| ID | 任务 | 落点 | 模型 | 状态 | 人天 |
|----|------|------|------|:--:|:--:|
| A1 | **架构现状审计**（已并入 Q1 的指标生成器）：重新统计 Renderer、IPC、Service、Repository、ML、测试文件规模；列出最大文件、最大函数、IPC handler 数、Repository SQL 热点、内联事件/XSS 残量、design-lint 残量。输出“当前复杂度快照”，作为 V5.2 后续治理基线 | scripts/arch-metrics.* + docs/V5.2/架构审计快照.md | 🔴 Fable + ⚙GPT | ✅ Fable 07-10 | 1 |
| A2 | **模块依赖图审计**：绘制 Renderer 页面依赖、主进程 IPC 注册、Service/Repository 依赖方向；标出循环依赖、跨层直连、重复工具函数。允许用脚本生成 JSON/Markdown，不要求做 UI 仪表盘 | src/main / src/services / src/renderer/pages | 🔴 Fable + ⚙GPT | ✅ GPT 07-10 | 1.5 |
| A3 | **可维护性评分规则**：定义本项目自己的阈值：最大 JS 文件、单函数行数、圈复杂度、IPC handler/文件、Repository SQL 长度、页面 DOM 规模、内联事件残量。先报告不阻断，后续再转门禁 | scripts/design-lint.js / 新 metrics 脚本 | 🔴 Fable | ✅ GPT 07-10 → [可维护性评分规则.md](可维护性评分规则.md) | 0.8 |

---

## 波次 R · Renderer 解耦专项

| ID | 任务 | 落点 | 模型 | 状态 | 人天 |
|----|------|------|------|:--:|:--:|
| R1 | **Renderer 拆分设计**：以 `page-process-graph.js`、`page-ml-monitor.js`、`page-task-data-editor.js`、`app.js` 为对象，按“状态管理 / 数据加载 / 渲染片段 / 事件绑定 / 工具函数”拆出首批边界图；明确每个文件首刀只切哪一块 | docs/V5.2/Renderer拆分方案.md | 🔴 Fable + 🎨Sonnet | ✅ Codex 07-10 → [Renderer拆分方案.md](Renderer拆分方案.md) | 1 |
| R2 | **page-process-graph 首刀**：优先抽出低耦合工具或只读渲染片段，保留全局 API 兼容；不得改动 field_code 全局唯一规则，不重写 X6 主逻辑 | src/renderer/pages/page-process-graph.js + 新模块 | 🎨Sonnet | ✅ Sonnet 07-10 → [pg-node-types.js](../../src/renderer/pages/pg-node-types.js) | 2 |
| R3 | **Renderer 事件绑定规范化**：延续 H4 的 `gwOnArg` 增量门，逐页把高风险内联事件迁到 data-* + 事件委托；每页迁移后残量只降不升 | src/renderer/pages/*.js / scripts/design-lint.js | 🛡Opus + 🎨Sonnet | ✅ Opus 07-10 安全半边；Sonnet 07-10 逐页迁移全量完成 → [R3-事件绑定安全评审.md](R3-事件绑定安全评审.md) | 3 |
| R4 | **页面懒加载评估**：评估按路由懒加载 pages 是否值得做；若收益明确，先做一个低风险页面试点；若收益不明显，仅输出否决依据 | app.js / index.html / docs/V5.2 | ⚙GPT + 🎨Sonnet | ✅ GPT 07-10 → [页面懒加载评估.md](页面懒加载评估.md) | 1.5 |

---

## 波次 I · IPC 边界与主进程瘦身

| ID | 任务 | 落点 | 模型 | 状态 | 人天 |
|----|------|------|------|:--:|:--:|
| I1 | **IPC 清点与分层规则**：统计各 `src/main/ipc/*.ts` handler 数、写操作、token op、调用 Service/Repository 情况；形成“只做参数校验/鉴权/调用服务”的 IPC 纪律 | src/main/ipc / docs/V5.2/IPC边界审计.md | ⚙GPT | ✅ GPT 07-10 → [IPC边界审计.md](IPC边界审计.md) | 1 |
| I2 | **胖 IPC 首刀**：选择一个 handler 密集且风险较低的 IPC 文件，把业务逻辑下沉到 service/read-model，IPC 保留鉴权与参数校验；新增或调整回归测试 | src/main/ipc/*.ts / src/services | ⚙GPT | ✅ GPT 07-10 | 2 |
| I3 | **Capability 覆盖审计**：核对所有写 IPC 是否具备 admin/role/capability token 防线；区分“UI 显隐”和“硬安全边界”；补齐遗漏项并更新测试 | ipc-capabilities.ts / src/main/ipc | 🛡Opus | ✅ Opus 07-10 → [Capability覆盖审计.md](Capability覆盖审计.md) | 2 |

---

## 波次 B · Business Logic Audit（Service / Repository 纯化）

| ID | 任务 | 落点 | 模型 | 状态 | 人天 |
|----|------|------|------|:--:|:--:|
| B1 | **Repository 业务逻辑审计**：查找 Repository 中的计算、默认值、验证、派生、权限判断；按“可保留 SQL 组装 / 应上移 Service / 应下沉 DB 约束”分类 | src/repositories / src/services | 🔴 Fable + ⚙GPT | ✅ GPT 07-10 → [Repository业务逻辑审计.md](Repository业务逻辑审计.md) | 1.5 |
| B2 | **Service 边界审计**：查找 Service 直接操作 UI 契约、重复参数清洗、跨服务耦合过深的问题；给出首批低风险抽离项 | src/services | 🔴 Fable + ⚙GPT | ✅ GPT 07-10 → [Service边界审计.md](Service边界审计.md) | 1.5 |
| B3 | **首个 Repository 纯化闭环**：挑一个低风险 Repository，把业务派生迁到 Service，Repository 只保留数据访问；补对应测试 | src/repositories / src/services / test | ⚙GPT | ✅ GPT 07-10 | 2 |

---

## 波次 M · Migration / 数据升级可靠性

| ID | 任务 | 落点 | 模型 | 状态 | 人天 |
|----|------|------|------|:--:|:--:|
| M1 | **Migration 能力审计**：核对当前 `db-migrations.ts` 的 versioned migration、事务、stamp、失败行为、存量库路径；列出缺口：备份、verify、retry、rollback、dry-run | src/main/db-migrations.ts / src/main/database.ts | 🛡Opus | ✅ Opus 07-10 → [Migration能力审计.md](Migration能力审计.md) | 1 |
| M2 | **升级前自动备份策略**：在版本迁移前创建可识别的升级前快照；失败时保留现场日志和备份路径，不自动吞错 | src/main/database.ts / backup-service | 🛡Opus + ⚙GPT | ✅ Opus 07-10 | 2 |
| M3 | **Migration Verify**：迁移后运行轻量 schema/integrity 验证（`PRAGMA integrity_check`、关键表/索引存在性、`user_version` 连续性）；失败给出明确错误 | src/main/db-migrations.ts / test | 🛡Opus | ✅ Opus 07-10 | 2 |
| M4 | **存量库升级演练**：准备一份匿名/最小化 fixture 库，覆盖 v1→当前、缺索引、脏数据、重复 field_code 等路径；形成升级演练脚本 | test/fixtures / scripts | ⚙GPT | ✅ GPT 07-10 | 2 |

---

## 波次 C · Capability / License 深化

| ID | 任务 | 落点 | 模型 | 状态 | 人天 |
|----|------|------|------|:--:|:--:|
| C1 | **License 到 Capability 的边界设计**：明确哪些是“功能可见性”，哪些必须是“服务层硬阻断”；给出 Feature → Capability → IPC op 映射表 | docs/V5.2/授权能力矩阵.md | 🛡Opus + 🔴 Fable | ✅ Opus 07-10 → [授权能力矩阵.md](授权能力矩阵.md) | 1 |
| C2 | **服务层授权首刀**：选择一个已由 UI 隐藏但服务层仍可访问的功能，增加服务层/IPC 层硬校验；确保破解 UI 无法绕过 | src/main/ipc / src/services / test | 🛡Opus | ✅ Opus 07-10 | 2 |
| C3 | **授权场景测试**：标准版/企业版/旗舰版三态：菜单、直达页、IPC 写操作、刷新、重启后状态一致 | test/ui-smoke.js / test/run-tests.js | 🛡Opus + 🎨Sonnet | ✅ GPT 07-10 | 2 |

---

## 波次 P · Performance Benchmark

| ID | 任务 | 落点 | 模型 | 状态 | 人天 |
|----|------|------|------|:--:|:--:|
| P1 | **性能基线脚本**：采集启动时间、首次打开首页、首次进图谱、首次 ML 监控、经济中心核算、DOE 列表、放大项目页的耗时；先本机报告，不进阻断门 | scripts/perf-baseline.* / docs/V5.2/perf-baseline.md | ⚙GPT + 🎨Sonnet | ✅ GPT 07-10 → [perf-baseline.md](perf-baseline.md) | 2 |
| P2 | **SQLite 慢查询采样**：对关键路径加轻量耗时日志或测试侧计时，找出图谱、经济核算、任务列表的慢 SQL；不改变业务逻辑 | src/main / src/services / scripts | ⚙GPT | ✅ Opus 07-10（代 GPT）→ [metrics/perf-slowquery-2026-07-10.md](metrics/perf-slowquery-2026-07-10.md) | 1.5 |
| P3 | **Renderer DOM/FPS 冒烟**：对大页面统计主要容器 DOM 节点数、渲染耗时、滚动卡顿风险；输出热点，不急于优化 | test/ui-smoke.js / docs/V5.2 | 🎨Sonnet | ✅ Sonnet 07-10 → [scripts/dom-perf.js](../../scripts/dom-perf.js) / `npm run perf:dom` | 1.5 |

---

## 波次 S · Scenario Test（工业业务链测试）

| ID | 任务 | 落点 | 模型 | 状态 | 人天 |
|----|------|------|------|:--:|:--:|
| S1 | **首次安装完整链路**：空库 → 首启向导 → 导入 demo → 建任务 → ML/规则/经济分析 → 反馈 → 报告 → 关闭重开 → 数据一致性检查 | test/ui-smoke.js / test/run-tests.js | 🎨Sonnet + ⚙GPT | ✅ GPT 07-10 | 3 |
| S2 | **License 升降级链路**：无证/标准/企业/旗舰切换，验证菜单、页面直达、场景卡、写 IPC、重启后状态一致 | test/ui-smoke.js | 🛡Opus + 🎨Sonnet | ✅ Sonnet 07-10（DOM 半边完成）→ ui-smoke.js `runV52S2DomChecks` | 2 |
| S3 | **大数据量压力样本**：构造 10万/100万级关键表样本（可分级），验证 Process Graph、任务列表、经济核算是否可打开并给出性能数字；若 100万不现实，记录机器配置与上限 | scripts/seed-large-data.* / docs/V5.2 | ⚙GPT | ✅ Opus 07-10（代 GPT）→ [大数据压力样本.md](大数据压力样本.md) | 3 |
| S4 | **发布前冒烟清单**：把安装、启动、ML 服务、许可证、备份、导入导出、报告、核心页面打开、语言切换整理为 Release Checklist | docs/V5.2/ReleaseChecklist.md | 🔴 Fable | ✅ Codex 07-10 → [ReleaseChecklist.md](ReleaseChecklist.md) | 1 |

---

## 波次 Q · Code Metric Dashboard（先报告，后门禁）

| ID | 任务 | 落点 | 模型 | 状态 | 人天 |
|----|------|------|------|:--:|:--:|
| Q1 | **代码指标生成器**（已并入 A1 执行，勿重复领）：生成 Markdown/JSON：文件行数 TopN、函数长度 TopN、IPC handler 数、内联事件残量、裸 innerHTML 热点、硬编码样式增量 | scripts/arch-metrics.* | ⚙GPT | ✅ 并入A1 07-10 | 1.5 |
| Q2 | **指标趋势快照**：每次 V5.2 完工后保存一次 `docs/V5.2/metrics/YYYY-MM-DD.md`，用于判断治理是否真的变好 | docs/V5.2/metrics | 🔴 Fable + ⚙GPT | ✅ GPT 07-10 → [metrics/2026-07-10.md](metrics/2026-07-10.md) | 0.5 |
| Q3 | **门禁候选项评估**：从报告项中挑“低误报、低扰动”的指标转为 verify 阻断；高误报项继续报告模式 | package.json / scripts | 🛡Opus + ⚙GPT | ✅ GPT 07-10 → [门禁候选项评估.md](门禁候选项评估.md) | 1 |

---

## 波次 F · Final Source Audit Remediation（交付文档冻结前整改）

> 来源：2026-07-10/11 最终源码审查。此波次不扩业务功能，只修复会导致交付文档失真、数据不完整、安全边界绕过或“门禁通过但语义错误”的已证实问题。F1–F5 由 Codex 顺序执行，禁止并行修改同一安全链路。

| ID | 任务 | 落点 | 模型 | 状态 | 验收 |
|----|------|------|------|:--:|------|
| F1 | **R3 语义补漏**：移除采样任务备注遗留 URL 解码；禁止审计段控动态函数名；核查 `safeId`/`gwOnArg` 语义；扩展门禁与恶意字符回归。明确 H4=0 不等于全量内联事件清零 | `page-ml-monitor.js` / `page-audit-center.js` / `page-process-graph.js` / `design-lint.js` / test | 🛡Codex | ✅ Codex 07-11 | 专项测试 + design-lint + UI 冒烟 |
| F2 | **数据正确性闭环**：修复任务硬删除/级联删除错误表名与遗漏关联；修复清库表名和删除顺序；修复 settings 错误 schema 查询与 CDP ML 结果错误表名 | repositories / services / `ipc/system.ts` / test | ⚙Codex | ✅ Codex 07-11 | FK 场景、真实表名、清库与导出回归 |
| F3 | **认证与启动安全边界**：迁移失败必须阻断窗口和 IPC 启动；收窄登录前 `auth:`/`setting:` 白名单；许可证写操作与 Capability/角色语义对齐；修复旧密码迁移不可登录路径 | `bootstrap.ts` / `index.ts` / `ipc-auth-gate.ts` / `ipc/auth.ts` / test | 🛡Codex | ✅ Codex 07-11 | 未登录/角色/迁移失败场景回归 |
| F4 | **备份与离线更新真实性**：备份覆盖归档库并使用真实版本；离线更新不得把“仅解压/手工回滚”报告为已完成；处理缺失 `adm-zip` 依赖或改用已安装实现 | backup/update services / package / test | 🛡Codex | ✅ Codex 07-11 | 创建/校验/恢复/降级语义回归 |
| F5 | **工程契约收口**：核对 preload/handler 差异、废弃 IPC、可选 ML 依赖、端口注释、开发启动脚本和可安全修正的元数据漂移；不擅自删除未知文件 | preload / IPC / requirements / bootstrap / scripts / docs | ⚙Codex | ✅ Codex 07-11 | 静态契约检查 + verify |
| F6 | **发布凭据治理与用户侧确认**：发布包已移除云端密钥与随包旗舰许可证，并以 `secret-scan` 纳入 verify；仍需在供应商控制台轮换/吊销历史密钥，并确认正式版本号/产品命名、许可证分发口径、根目录历史资产是否删除 | `resources/auto-config.json` / `scripts/secret-scan.js` / 外部控制台 / 产品决策 / 仓库治理 | ⚙Codex + 用户 | ✅ 2026-07-11 用户口径收口 | `verify` 密钥扫描通过；云端历史密钥由用户自行在供应商控制台处置（系统侧不再跟进）；正式版本号确认 **1.1.5**（package.json 已一致）；许可证分发口径与根目录历史资产维持现状 |

| G1 | **渲染层存量治理清零**：动态完整 handler、裸 `px` 字号、硬编码颜色、HTML 未转义插值全部清零；对内部枚举/组件 HTML/SVG 片段建立精确安全白名单，不使用按属性名泛化豁免 | renderer pages / `styles.css` / `design-lint.js` / baseline / test | 🛡Codex | ✅ Codex 07-11 | lint 四类均为 0；`verify` + UI 冒烟通过 |

---

## 波次 U · 工艺推演中心审查整改（2026-07-11 专业审查，bug/语义修正，不扩功能面）

> 来源：[工艺推演中心与全系统专业审查报告_2026-07-11.md](工艺推演中心与全系统专业审查报告_2026-07-11.md)。本波次只修已证实的语义缺陷与体验缺陷（属 bug fix，不违 V5.2 治理红线）；报告波次二（实测回录/溯源列/字段映射/报告导出/DOE 接力，共 4 件闭环功能）**已立项 → [docs/V5.3/list.md](../V5.3/list.md)**（波次 T/E/X 共 13 项），勿在本波次实施。

| ID | 任务 | 落点 | 模型 | 状态 | 验收 |
|----|------|------|------|:--:|------|
| U1 | **π 相似性语义修正**：有量纲规模量（volume/throughput/batch）只展示比率、不参与守恒判定；仅无量纲键计入 conserved/violated；conclusion 口径同步；清理前端 `piInsufficient` 恒假死代码（page-scaleup-center.js:167） | scaleup-service.ts `assessPiSimilarity` / page-scaleup-center.js / test | 🔴 Fable 方案 + 🎨Sonnet(子代理) | ✅ | 真实放大项目（volume 100×）不再必然 warn；回归段覆盖有量纲/无量纲两类键；verify 全绿 |
| U2 | **calcWithOverrides 静默跳过收声**：override 字段未命中 econ_field_links 时推 warning（B4 跨级 field_code 失配可见化）；B4/What-if 消费链路自然透出 | economic-calc-service.ts / test | 🎨Sonnet(子代理) | ✅ | 伪字段 override 产生明确 warning；既有测试不回退 |
| U3 | **推演记录人语化 + 长任务反馈**：runs Tab 裸 field_code 改 `gwFieldLabel`（UX 公约①复犯点）；推演/评估风险/经济性/拓扑对比四按钮加 loading 态防重复点击；敏感度勾选时提示预计 ML 调用次数 | page-scaleup-center.js | 🎨Sonnet(子代理) | ✅ | 公约①达标；按钮 await 期间禁用；i18n 0 缺失；design-lint 不上升 |
| U4 | **风险阈值/权重 settings 化**：`scaleup_ood_weight`(0.3)/`scaleup_ci_weight`(0.5) 进 assessRisk；verdict 阈值 `scaleup_verdict_caution_fp`(0.1)/`scaleup_verdict_hold_fp`(0.3) 经 projectSummary 下发，前端两处（驾驶舱/经济性）改统一 helper 消费 | scaleup-service.ts / page-scaleup-center.js / test | 🎨Sonnet(子代理) | ✅ | settings 覆盖生效可测；两页阈值单点维护；verify 全绿 |

> 登记不修（P3 backlog）：mean≈0 目标 CI 塌缩为二值尾概率；operator 写权限仅 UI 显隐（与 I3「刻意非缺口」口径一致）；to_level 下拉未随 from 动态过滤。

---

## 波次 T · Theme 亮主题视觉舒适度

| ID | 任务 | 落点 | 模型 | 状态 | 验收 |
|----|------|------|------|:--:|------|
| T1 | **亮主题暖灰降白**：借鉴暖灰象牙白 `#F5F3EE` 与暖炭黑 `#1D1B16`，重建 base/surface/elevated/hover/border/text 色阶；保留现有字体、工业蓝主交互色与安全状态色；同步冷启动原生底色、侧栏、登录卡片、骨架屏和 Toast，避免大面积纯白刺眼 | `src/renderer/styles.css` / `src/main/index.ts` | 🎨Codex | ✅ Codex 07-11 | 亮主题无大面积纯白；层级与文字对比清晰；暗色/护眼主题不变；`verify` + UI 冒烟通过 |

---

## 暂不纳入 V5.2 的事项

| 事项 | 原因 |
|------|------|
| 新业务功能 | V5.2 是治理波次，不扩功能面 |
| React/Vue/Angular 重构 | 违反项目永久规则，且会放大迁移风险 |
| 完整数字孪生 / 实时轮询 | 违反项目边界，性能与安全风险高 |
| 一次性重写 Renderer | 风险过高，必须按页面/模块切片 |
| 一次性替换测试框架 | 可作为长期方向，但 V5.2 先补场景测试与指标 |

---

## 完成记录

> 格式：`- YYYY-MM-DD · ID · 模型 · 摘要 · 验证`

- 2026-07-11 · T1 · Codex · 亮主题由冷蓝近白调整为暖灰象牙色阶：base `#EFECE6`、surface/card `#F5F3EE`、elevated `#FBFAF7`、primary ink `#1D1B16`；同步冷启动原生底色、暖灰侧栏、登录卡片、骨架屏与 Toast，字体、工业蓝主交互色、成功/警告/危险状态色及暗色/护眼主题保持不变。实际 Electron 设置页与驾驶舱目视通过；文字对比度 primary/regular/muted 分别为 15.51:1、7.92:1、4.97:1 · 验证：`npm run design:lint` 五类 0；`npm run verify` 719/0/17；`npm run test:ui` 中英文 16 页遍历，0 failed / 0 warning。

- 2026-07-11 · U1b · Fable 5 · `db-seeds-platform.ts` 量纲注册种子补齐 `volume`(L³)/`area`(L²)/`time`(T)/`ratio`(无量纲) 四行（幂等安全网，存量库启动即补，无需迁移）。缺此四行时 scaleup 规模基准 UI 标准键（volume_m3/geom_ratio 等）经 `inferStandardTypeFromBasisKey` 推断的 standard type 查不到量纲行，U1 修正后的 π 相似校核会恒判「数据不足」· 验证：随波次 U 终验 `npm run verify` 全绿（tsc 0 / 测试 719·0·17 / i18n 0 缺失 / design-lint 四类 0 且基线未上升 / secret-scan 通过）。
- 2026-07-11 · U1 · Sonnet(子代理) · `scaleup-service.ts` `PiSimilarityEntry` 新增 `judged` 字段：`assessPiSimilarity` 中只有 `dimensionKeyForBasis` 解析出 `dimensionless` 的键才 `judged=true` 并参与守恒判定，有量纲键（如 volume/throughput）`judged=false`、仅展示放大比率不计入 `conserved_count`/`violated_count`；`conclusion` 改为按 judged 条目数判 `insufficient`/`pass`/`warn`；存在 judged=false 条目时追加中文 warning。`page-scaleup-center.js`：`renderPiSimilarityCard` 违例/守恒列表只取 judged 条目，新增「规模比率（不参与守恒判定）」折叠展示区（中性色，CSS 变量）；`_scaleupCalcVerdict` 删除恒假死代码 `piInsufficient` 及其在 hold 分支的使用，`piWarn→caution` 逻辑保留。同步修正 en.js 文案 key（去掉旧「或 π 相似性不足」措辞）+ 新增「规模比率（{n}，不参与守恒判定）」译文；修正 S107-1 既有测试断言（该用例注入的 'volume' 本是有量纲类型，旧断言"应守恒"正是本次修的缺陷，改为断言 judged=false/insufficient）；新增 SMU1 段 3 例（pass：无量纲 purity 守恒 + 有量纲 pressure 仅展示；warn：purity 比值超容差；insufficient：只有有量纲键） · 验证：`npm run build` 零错误，`npm run i18n:check` 0 缺失，`node scripts/design-lint.js` 违例 0（不上升），`npm test` 711/0/17（较基线净增 3 例 SMU1，无回归）。
- 2026-07-11 · U2 · Sonnet(子代理) · `economic-calc-service.ts:calcWithOverrides` 收集所有未命中 `econ_field_links` 的 override 字段码，循环结束后汇总为一条中文 warning（`以下覆盖字段未配置经济条目绑定（econ_field_links），未参与经济核算：...`，最多列 10 个字段，超出以「等 N 项」收尾），避免逐字段刷屏；消费链路（scaleup B4 assessEcon / What-if）无需改动，自然透出 · 验证：新增 `test/run-tests.js` SMU2 段 2 例（单字段 warning 含字段码；12 伪字段只出一条 warning 且含「等 2 项」），`npm run build` 零错误，`npm test` 708/0/17（较基线 686/0/17 净增无回归）。
- 2026-07-11 · U4 · Sonnet(子代理) · `scaleup-service.ts:assessRisk` 失败概率合成的 OOD 分量与 CI 半权改走 `settingNum('scaleup_ood_weight', 0.3)` / `settingNum('scaleup_ci_weight', 0.5)`（均 `Math.min(1, ...)` 夹紧）；`getProjectSummary` 返回体新增 `verdict_thresholds: {caution, hold}`（`scaleup_verdict_caution_fp`(0.1)/`scaleup_verdict_hold_fp`(0.3)，非法序 caution>=hold 整对回退默认），文件头「可调设置键」注释登记 4 个新键。`page-scaleup-center.js` 新增 `_scaleupRiskThresholds(summaryData)`/`_scaleupFpLevel(fp, th)` 两个 helper，`_scaleupCalcVerdict`/`_scaleupRenderVerdictCard`/`_scaleupFpGauge`/`scaleupRenderRiskResult`/`scaleupRenderEconResult` 五处散落的 0.1/0.3 字面量全部改经此 helper 判定；`scaleupRenderEconomyBox` 的取数改 `Promise.all` 三路并发（新增 `window.api.scaleup.projectSummary`），阈值下发给经济性 Tab 的 verdict 与风险调整收益分级 · 验证：新增 `test/run-tests.js` SMU4 段 2 例（U4-1 直接 INSERT scaleup_projects/scaleup_runs 后调 `assessRisk`，调高 `scaleup_ood_weight` 前后失败概率对比上升；U4-2 `getProjectSummary` 阈值随 settings 变化，非法序回退默认），`npm run build` 零错误，`npm test` 713/0/17（较基线净增 2 例 SMU4，无回归），`npm run i18n:check` 0 缺失，`node scripts/design-lint.js` 违例 0（不上升）。
- 2026-07-11 · U3 · Sonnet(子代理) · `page-scaleup-center.js`：①`scaleupRenderRunsBox` 取数前补 `await window.gwFieldLabelInit()`，推演记录卡片逐字段展示由裸 `escapeHtml(fc)` 改 `escapeHtml(window.gwFieldLabel(fc))`，原 field_code 降级为 `title` 次要标注（对齐风险 Tab 既有写法）；②`scaleupRun`/`scaleupAssessRisk`/`scaleupAssessEcon`/`scaleupRunDiff` 四个 window 函数各自绑定触发按钮 id（`suRunBtn`/`suAssessRiskBtn`/`suAssessEconBtn`/`suDiffBtn`），`await window.api...` 期间置 `disabled=true` + 文案换 `t('推演中…')`/`t('评估中…')`/`t('对比中…')`，`try/finally` 恢复（含 token 获取失败的提前 return 路径，均在 finally 覆盖范围内）；③风险 Tab 敏感度勾选区新增 `#suSensHint` 提示行，容器 `#suSensFcBox` 用 `addEventListener('change', ...)` 事件委托（未新增内联事件字符串插值），新增 `scaleupUpdateSensHint()` 按勾选数计算「预计 N 次 ML 调用」（N=勾选数×2+1）。新增 en.js 4 条译文（`推演中…`/`评估中…`/`对比中…`/`预计 {n} 次 ML 调用`）。新增 `test/run-tests.js` SMU3 段 6 例（U3-1 gwFieldLabel 接线；U3-2×4 四函数 disabled+finally 静态断言；U3-3 敏感度提示接线 + 不新增插值内联事件） · 验证：`npm run build` 零错误，`npm test` 719/0/17（较基线 713/0/17 净增 6 例 SMU3，无回归），`npm run i18n:check` 0 缺失，`node scripts/design-lint.js` 违例 0（不上升）。
- 2026-07-11 · U-INIT · Fable 5 · 交付 [工艺推演中心与全系统专业审查报告_2026-07-11.md](工艺推演中心与全系统专业审查报告_2026-07-11.md)（放大推演中心九维深评 + 全系统 G-1~G-7 清单），立项波次 U（U1 π 语义修正 / U2 calcWithOverrides 收声 / U3 人语化+loading / U4 阈值 settings 化），报告波次二 4 件闭环功能暂缓待 V5.3 · 审查文档项，结论全部附 file:line 可复核。
- 2026-07-10 · INIT · Fable 5 · 新建 V5.2 架构治理专项状态源，收敛 Architecture Review / Renderer 解耦 / IPC 边界 / Repository 纯化 / Migration / Capability / Performance / Scenario Test / Code Metric Dashboard 九类任务 · 文档项，未运行代码验证。
- 2026-07-10 · A3 · GPT5.5 · 交付 `scripts/maintainability-score.js` + [可维护性评分规则.md](可维护性评分规则.md) + [metrics/maintainability-score-2026-07-10.json](metrics/maintainability-score-2026-07-10.json)。定义 8 维项目内阈值：单文件行数、单函数行数、估算圈复杂度、IPC handler/文件、Repository prepare 调用、最长 SQL 字面量、Renderer 页面 DOM 构造信号、内联事件残量；采用加权评分并明确报告模式不阻断。当前基线 35/100（E）：critical 热点集中在 `test/run-tests.js`、`src/main/ipc/ml.ts`、`src/main/ipc/audit.ts`、`src/repositories/task-repository.ts`、`src/renderer/pages/page-ml-monitor.js`、`page-process-graph.js`；SQL 字面量维度为 yellow。门禁建议：先转增量门（内联事件新增=0、不得新增 critical 文件/IPC/Repository），函数/圈复杂度/DOM 信号先作排序依据 · 验证：`node --check scripts/maintainability-score.js`、`node scripts/maintainability-score.js` 正常产出，`npm run verify` 全绿。
- 2026-07-10 · I2 · GPT5.5 · 胖 IPC 首刀选择低风险 `src/main/ipc/prompt.ts`。新增 `src/services/prompt-management-service.ts`，把 prompt template 查询/版本操作、renderPreview/renderTemplate、工艺领域提示词块 SQL+审计、`context:build` 业务构建下沉到 service；`ipc/prompt.ts` 保留通道注册、admin 校验、参数校验、IpcResult 映射和 service 调用，不再直连 Repository/DB/渲染构建器。`test/run-tests.js` 新增 SMI2 3 项静态回归：prompt IPC 无 repository/db 直连、18 个通道契约不收缩、service 承接领域块 SQL/审计/context build · 验证：`npm run build`、`npm test` 全绿（663/0/17），最终 `npm run verify` 全绿。
- 2026-07-10 · B1 · GPT5.5 · 交付 `scripts/repository-boundary-audit.js` + [Repository业务逻辑审计.md](Repository业务逻辑审计.md) + [metrics/repository-boundary-audit-2026-07-10.json](metrics/repository-boundary-audit-2026-07-10.json)。审计 21 个 Repository / 6796 行 / 451 个 `.prepare()` / 25 个事务块；启发式识别应上移 Service 信号 306、应下沉约束信号 106、安全语义信号 167。热点排序：`task-repository.ts`、`audit-repository.ts`、`graph-repository.ts`、`distillation-corpus-repository.ts`、`outbound-security-repository.ts`；结论区明确 task/audit 收益高但风险大，B3 首刀宜选 golden-batch/prompt-template 这类窄面 repository · 验证：`node --check scripts/repository-boundary-audit.js`、`node scripts/repository-boundary-audit.js` 正常产出。
- 2026-07-10 · B2 · GPT5.5 · 交付 `scripts/service-boundary-audit.js` + [Service边界审计.md](Service边界审计.md) + [metrics/service-boundary-audit-2026-07-10.json](metrics/service-boundary-audit-2026-07-10.json)。静态扫描 69 个 Service / 30779 行：UI/IPC 契约信号 0，重复参数清洗/校验信号 1169，跨 Service 耦合信号 89，Service 直连 DB 信号 1053，Repository 编排信号 98，外部 IO/副作用信号 35；热点排序为 `desensitization-pipeline.ts`、`scaleup-service.ts`、`historian-import-service.ts`、`external-model-call-service.ts`、`collab-pack-service.ts`。结论：首批低风险抽离项应从输入归一化助手、报告 HTML 模板隔离、DB 直连登记开始，外部模型调用端口属于中风险后续项 · 验证：`node --check scripts/service-boundary-audit.js`、`node scripts/service-boundary-audit.js`、`npm run verify` 全绿（测试 666/0/17，i18n 0 缺失，design-lint 增量门通过）。
- 2026-07-10 · R4 · GPT5.5 · 交付 `scripts/page-lazyload-audit.js` + [页面懒加载评估.md](页面懒加载评估.md) + [metrics/page-lazyload-audit-2026-07-10.json](metrics/page-lazyload-audit-2026-07-10.json)。审计 `index.html`、`app.js` 与 32 个 pages 脚本：当前同步 script 39 个 / 3506 KB，pages 脚本 2367 KB，X6+PID+process graph 栈 906 KB，理论可延后页面脚本 2197 KB；但 `renderCurrentPage()` 仍直接调用全局 render 函数，页面仍有大量 window 暴露与内联事件字符串。结论：懒加载收益存在，但 R4 不直接试点；应先完成 R1/R2/R3 降低全局依赖，再拿 `page-process-graph` 或 `page-ml-monitor` 做真正高收益试点 · 验证：`node --check scripts/page-lazyload-audit.js`、`node scripts/page-lazyload-audit.js`、`npm run verify` 全绿（测试 666/0/17，i18n 0 缺失，design-lint 增量门通过）。
- 2026-07-10 · P1 · GPT5.5 · 交付 `scripts/perf-baseline.js` + package 入口 `npm run perf:baseline` + [perf-baseline.md](perf-baseline.md) + [metrics/perf-baseline-2026-07-10.json](metrics/perf-baseline-2026-07-10.json)。脚本使用 Playwright Electron 隔离 `userData`，smoke 模式跳过 ML 服务自启动，并临时注入旗舰授权状态以测 DOE/scaleup 页面本身；经济核算使用隔离库临时任务，不污染真实库。本机基线：launch→firstWindow 859ms，launch→主界面可用 5896ms；首次首页/图谱/ML监控/经济中心/DOE/放大页分别 31/731/41/19/34/29ms；经济核算 API 4ms，DOE 列表 API 2ms，放大项目列表/摘要 API 2ms。该脚本只做趋势记录，不加入 verify 阻断门 · 验证：`node --check scripts/perf-baseline.js`、`npm run perf:baseline` 全场景 ok、`npm run verify` 全绿（测试 670/0/17，i18n 0 缺失，design-lint 增量门通过）。
- 2026-07-10 · B3 · GPT5.5 · Repository 纯化首刀落 `golden-batch` 对照派生。新增 `src/services/golden-batch-comparison-service.ts`，把黄金批次差值、IQR 归一、排序、展示文案、`_delta_meta` 结构化元数据派生从 `task-context-builder` 下沉为 service；`golden-batch-repository.ts` 保持只读三表数值与字段名。`task-context-builder` 改为调用 `goldenBatchComparisonService.buildDeltaBlock()`。`test/run-tests.js` 新增 SMB3 3 项回归：Builder 不直连 goldenBatchRepository、Repository 不含对比派生/IQR 文案、真实数据能生成黄金批次对照块与 delta meta · 验证：`npm run build`、`npm test` 全绿（666/0/17），最终 `npm run verify` 全绿。
- 2026-07-10 · Q2 · GPT5.5 · 复用 `scripts/arch-metrics.js` 刷新当天趋势快照 [metrics/2026-07-10.md](metrics/2026-07-10.md) + [metrics/2026-07-10.json](metrics/2026-07-10.json)，当前快照反映 A3/I2/B3 后状态：Services 69 文件/30779 行，Test 22 文件/11865 行，最大文件 `test/run-tests.js` 8279 行，IPC handler 仍 532，Renderer 内联事件/innerHTML/#hex census 仍 1186/592/864 · 验证：`node --check scripts/arch-metrics.js`、`node scripts/arch-metrics.js` 正常产出。
- 2026-07-10 · Q3 · GPT5.5 · 交付 `scripts/gate-candidates.js` + [门禁候选项评估.md](门禁候选项评估.md) + [metrics/gate-candidates-2026-07-10.json](metrics/gate-candidates-2026-07-10.json)，并新增 package 入口 `npm run gate:candidates`。结论：现有 verify 已阻断 tsc/test/i18n 缺失/design-lint 增量；建议下一步转增量门的是“可维护性 critical 新增数”“Q2 指标快照存在且可生成”“IPC 首刀专项回归”“Repository 纯化专项回归”；函数复杂度、Renderer DOM/XSS census、Repository 业务信号总量继续报告模式 · 验证：`node --check scripts/gate-candidates.js`、`npm run gate:candidates` 正常产出。
- 2026-07-10 · C2+ · Opus 4.8 · **scaleup 同型硬阻断收口**（C 波次服务层硬阻断缺口收全）。`ipc/scaleup.ts` 13 个 handler（读+写）入口统一过 `requireScaleupLicense()`（复用 C2 的 `requireFeatureIfLicensed('scaleup')`：演示态放行/持证按白名单挡），持标准/企业证破解 UI 无法白嫖旗舰放大中心。SMC2 追加 5 项回归（scaleup 三态 + doe/scaleup 接线断言各 handler 全接门）· 验证：`npm run verify` 全绿（tsc 0 / 测试 653·0·17 / i18n 0 / design-lint 未上升）。至此 scaleup/doe 两大整页级 UI-only 缺口均已服务层硬阻断；`econ.advanced` 按 V5.1 G1 有意保持软。C 波次仅剩 C3 授权三态场景测试。
- 2026-07-10 · C3 · GPT5.5 · 授权三态场景测试收口。`test/run-tests.js` 新增 SMC3 7 项必跑回归：标准/企业/旗舰菜单显隐矩阵、直达受限页阻断、刷新后降级离开受限页/升级恢复菜单、启动读取同一 status 与刷新状态一致、DOE/scaleup 写 IPC 编译产物均先 license 后 capability token、`PAGE_FEATURE_KEYS` 与 DOM `data-feature` 成对存在。`test/ui-smoke.js` 新增真实 DOM 冒烟：标准版隐藏旗舰菜单并阻断直达 scaleup，旗舰版恢复 scaleup/doe 菜单并允许直达页，随后恢复演示态不污染全页遍历 · 验证：`node --check test/run-tests.js`、`node --check test/ui-smoke.js`、`npm test` 全绿（测试 660·0·17）、`npm run test:ui` 全绿（0 失败 / 0 警告）。
- 2026-07-10 · I1 · GPT5.5 · 交付 `scripts/ipc-audit.js` + [IPC边界审计.md](IPC边界审计.md) + [metrics/ipc-audit-2026-07-10.json](metrics/ipc-audit-2026-07-10.json)。脚本静态扫描 `src/main/ipc/*.ts`，统计 handler 数、写操作候选、capability token op、license/admin/auth gate、Service/Repository import 与 handler 调用、SQL 字面量，并输出可复跑 JSON 明细。关键数字：37 个 IPC 文件 / 532 handler / 214 写候选 / capability 覆盖 70 handler / license 覆盖 29 handler / Service handler 241 / Repository handler 267 / SQL handler 63；写候选中未见 admin/capability/license 硬门 153 个（启发式，供 I3 逐项复核），写候选且直连 Repository 127 个。文档沉淀 IPC 分层纪律：handler 只做参数解析、硬鉴权、调用 service/read-model、异常映射；I2 首刀建议 `src/main/ipc/prompt.ts`，`audit.ts` 作为收益更高的第二刀 · 验证：`node --check scripts/ipc-audit.js`、`node scripts/ipc-audit.js`、`npm run verify` 全绿（测试 653·0·17 / i18n 0 缺失 / design-lint 增量门通过）。
- 2026-07-10 · C2 · Opus 4.8 · DOE 服务层授权硬阻断首刀。`license-service.ts` 新增 `requireFeatureIfLicensed(feature)`——**演示态放行 / 持证按白名单挡**（区别于 `requireFeature` 无证即挡），把 V5.1 G1 的 renderer 显隐语义下沉为服务层硬边界。`ipc/doe.ts` 6 个 handler（读+写）入口统一先过 `requireDoeLicense()` 门（返回 `LICENSE_REQUIRED`），再走既有 doe.edit 令牌与参数校验。效果：持标准/企业证的用户破解 UI/直调 `doe:*` IPC **无法白嫖旗舰 DOE**；无证演示态仍全放行（不破 V5.1 全显、且删证跑演示会连带失去 ml.train 等硬功能无套利空间）。SMC2 新增 7 项回归（演示态放行 vs 严格 requireFeature 相反 + 标准证挡 + 旗舰证放行 + 宽限期含/不含键 + 接线断言 doe.js 6 handler 全接门）· 验证：`npm run verify` 全绿（tsc 0 / 测试 649·0·17 / i18n 0 / design-lint 未上升）。scaleup 同类缺口可循此范式后续补；C3 授权三态场景测试待做。
- 2026-07-10 · C1 · Opus 4.8 · 交付 [授权能力矩阵.md](授权能力矩阵.md)。厘清**两条正交授权轴**（License Feature 版本档位 vs Capability Token 高危写二次确认，C 波次补的是前者、非后者）。逐 13 项 LicenseFeature 核验服务层强制点：**10 项已硬阻断**（ml.train/causal.dag/active.sampling/multi.model.dispatch/offline.cdp/cognigraph.edit/graphrag.inference/dxf.import/graph.retire + requirePack 工艺包授权，全附 file:line）；`econ.advanced` 有意软显隐（V5.1 G1 契约，登记已知不动）；**`scaleup`(13 handler)/`doe`(6 handler) 真缺口**——整页仅 renderer data-feature 隐藏 + 写操作 *.edit 密码门，破解渲染层/直调 IPC 即绕过版本档位（风险#2 实锤）。关键语义澄清：`requireFeature` 无证即挡 vs renderer 无证全显是**刻意相反且自洽**（UI 广告能力、服务层按持证 features[] 放行），故给 doe/scaleup 补门不破 V5.1 全显。**C2 首刀推荐 doe**（单文件 ipc/doe.ts、写已走 doe.edit、旗舰卖点、IPC 层加门不破 run-tests 基线），落地照抄 ml.ts:433 范式 · 验证：纯设计文档，全强制点/缺口附 file:line 可 grep 复核，无代码改动。
- 2026-07-10 · M3 · Opus 4.8 · 迁移后校验落地。`db-migrations.ts` 新增 `verifyPostMigration(db, appliedAny)`，在 `finalizeMigrationBaseline` 全部迁移应用后调用：①版本终检（user_version<LATEST 硬停、>LATEST 仅告警降级）②哨兵表存在性（core + moc_requests/doe_campaigns 证版本化迁移落地，缺失硬停）③仅当本次有迁移应用才跑 `integrity_check`（!=ok 硬停）+ `foreign_key_check`（**仅告警不阻断**，避免存量孤儿数据 brick 现装机）。硬停均抛 `MigrationError` 复用 M2 硬停链路。V-2：v3 全局唯一索引因脏数据跳过时，从一次性 log.warn 升级为 `app_settings` 持久化标记（建索引成功即清除），verify 见标记则告警。SM3 新增 7 项回归（健康库双模式通过 + 唯一索引 happy path + 哨兵缺失/低版本硬停 + 高版本仅告警 + FK 孤儿仅告警）· 验证：`npm run verify` 全绿（tsc 0 / 测试 638·0·17 / i18n 0 / design-lint 未上升）。**M 波次仅剩 M4（⚙GPT，fixture 演练）**。
- 2026-07-10 · M4 · GPT5.5 · 交付 `scripts/migration-drill.js` + [Migration升级演练.md](Migration升级演练.md) + [metrics/migration-drill-2026-07-10.json](metrics/migration-drill-2026-07-10.json) + [test/fixtures/migration-drill/README.md](../../test/fixtures/migration-drill/README.md)。演练脚本运行时生成最小化 SQLite fixture，不提交二进制库；覆盖 clean v1→v16、v2 缺 `idx_node_metrics_field` 自动补唯一索引、v2 重复 `field_code` 优雅降级并写 `migration_pending__unique_idx_node_metrics_field`、`getMigrationPlan` dry-run 不推进 `user_version` 四类路径。SM4 已接入全量回归 4 项 · 验证：`npm run build`、`node --check scripts/migration-drill.js`、`npx electron scripts/migration-drill.js`、`npm run verify` 全绿（测试 642·0·17 / i18n 0 缺失 / design-lint 未上升）。
- 2026-07-10 · M2 · Opus 4.8 · 落地升级前备份 + 堵 R-1。`db-migrations.ts` 新增 `MigrationError`/`LATEST_MIGRATION_VERSION`/`getMigrationPlan`（D-1 dry-run 预览最小实现），执行器把 legacy stamp 与每包事务失败一律包成 `MigrationError` 上抛；`database.ts` `initDatabase` 在存量库（user_version≥1 且有待迁移包）执行迁移**前**落带版本标签、独立不轮转的 `pre-upgrade-v{from}-to-v{to}-{ts}.db`（VACUUM INTO，失败抛 MigrationError 拒绝无备份升级），catch 里 `err instanceof MigrationError` 直接 rethrow——**迁移失败不再掉进 `process.cwd()/chemical-decision.db` fallback 空库**。SM2 新增 11 项回归（纯函数 dry-run/版本常量/错误类型 + 场景1 升级前快照生成且重迁至 LATEST + 场景2 R-1 硬停抛 MigrationError 且 fixture user_version 未前进）· 验证：`npm run verify` 全绿（tsc 0 / 测试 631·0·17 / i18n 0 缺失 / design-lint 未上升）。剩 M3（迁移后 integrity_check/foreign_key_check/版本终检）+ M4（fixture 演练）。
- 2026-07-10 · M1 · Opus 4.8 · 交付 [Migration能力审计.md](Migration能力审计.md)：核清两段式迁移框架现状（每包独立事务/失败上抛/版本连续性守卫/stamp 原子性均✅），列 13 项缺口按 M2/M3/M4 归口。**最高危发现 R-1（🔴）**：迁移失败会掉进 `initDatabase` catch 的 fallback 空库（`process.cwd()/chemical-decision.db`），静默掩盖故障、孤儿化真实库——M2 首刀须先堵。**修正上游口径**：系统实有 DB-Guard 滚动快照（database.ts），但非迁移感知（不打升级前标签/只留5份/迁移失败不触发）。retry 评估为有意不做。归档库无迁移治理（X-1）登记为已知项 · 验证：纯审计文档，全结论附源码行号可复核，无代码改动。
- 2026-07-10 · A1+Q1 · Fable 5 · 交付 `scripts/arch-metrics.js`（九维指标生成器，Markdown+JSON 双输出，Q2 趋势复用同一脚本）+ 首份 [metrics/2026-07-10.md](metrics/2026-07-10.md) + [架构审计快照.md](架构审计快照.md)（六项核心发现 + 六级风险排序 + A3 阈值初稿）。关键数字：IPC 532 handler/最长注册函数 1,486 行（ipc/ml.ts）、Renderer 巨石三页确认、run-tests.js 7,867 行为全仓最大文件、db-migrations 无备份/integrity 逻辑（M 波次优先依据）。I2 首刀建议 audit.ts/prompt.ts，B3 首刀建议 golden-batch/industrial-limits repository · 验证：`node scripts/arch-metrics.js` 正常产出 + `npm run verify` 全绿（tsc 0 / 测试全绿 / i18n 0 缺失 / design-lint 增量门通过）。
- 2026-07-10 · I3 · Opus 4.8 · 交付 [Capability覆盖审计.md](Capability覆盖审计.md) + audit.ts 安全边界配置写 IPC 补 `requireAdmin` 硬门 + SMI3 回归。**厘清真实五层纵深防御**（L1 全局登录闸 withAuthGate / L2 assertTaskAccess 行级归属 / L3 requireAdmin / L4 Capability Token / L5 License Feature），据此重分类 I1「153 无硬门」——绝大多数是启发式漏计（graph 写经 helper 挂 cognigraph.edit+graph.edit、process 写经 assertTaskAccess、各 *.edit 会话级 token、pack/collab/auth 已 requireAdmin）。**真缺口**：审计中心/字段分级 18 个「数据外发/安全约束边界配置」写 handler（脱敏规则、upsertRuleForField 置 allowExternalSend、字段分级 A/B/C 驱动 external_send_allowed、物理极值、DP 预算、策略模板）仅登录基线，UI 已 admin-only 隐藏但服务层无角色门——operator/破解 UI/XSS 可放行机密外发（I1 风险#2 在角色边界上的实例）。已补 requireAdmin（activate/deactivate 由 requireAuth 升级），零合法用户行为变化。**刻意非缺口并锁定**：outbound:approve/reject、routing:setConfig 是有意的操作员级 requireAuth（SMI3-3 断言不得被误升级为 admin）。**残余候选排序**：ml:setPythonPath（RCE 面）、model provider 配置写为下一刀明确对象，cycles/golden-batch 已评估 · 验证：`npm run verify` 全绿（tsc 0 / 测试 669·0·17 / i18n 0 缺失 / design-lint 增量门未上升，exit 0）。
- 2026-07-10 · S2（Opus 半边）· Opus 4.8 · License 升降级链路服务/状态半边落地。`run-tests.js` 新增 **SMS2** 7 项：四态（无证/标准/企业/旗舰）服务层硬阻断矩阵（`requireFeatureIfLicensed` doe+scaleup：无证放行/标准·企业挡/旗舰放行）、渲染层 `featureVisible` 四态 nav 显隐、**无证=显+放行 vs 标准=隐+挡的语义反转自洽**、升级链 none→standard→enterprise→flagship 与降级链反向、重启/刷新同 status 两次求值一致、写 IPC 编译产物恒过 license 门（降级后不留写窗口）。tier/features 解耦建模，复用 SMC2 的 getLicenseStatus stub 手法并 finally 复原防污染。**剩 Sonnet 半边**：`test/ui-smoke.js` 真实 DOM 走查补无证(演示态)/企业态菜单显隐+直达阻断（C3 已覆盖标准↔旗舰 DOM，S2 增量为无证/企业两态）· 验证：`npm run verify` 全绿（tsc 0 / 测试 677·0·17 / i18n 0 / design-lint 未上升，exit 0）。
- 2026-07-10 · S3+P2 · Opus 4.8（代 GPT，GPT 休息）· 交付 `scripts/seed-large-data.js`（S3 分级造数）+ `scripts/slow-query-sample.js`（P2 慢查询采样）+ [大数据压力样本.md](大数据压力样本.md) + [metrics/perf-slowquery-2026-07-10.md](metrics/perf-slowquery-2026-07-10.md)/.json + npm 入口 `perf:seed`/`perf:slowquery`。两脚本均在独立 scratch 库运行（不碰主库/不提交二进制），造数覆盖 analysis_tasks/cp_graph_nodes+edges/task_process_metric_values/field_dictionary，采样镜像 task-repository.listTasks、graph-repository.getSubgraph（WITH RECURSIVE CTE）、任务数据加载、经济 GROUP BY 聚合等真实热路径，median-of-7 + EXPLAIN QUERY PLAN 判定。**关键数字（i5-13400/32G）**：点查路径（按 task_id 取测点/字典 join/任务列表首页）在 100 万级测点仍 <6ms（索引覆盖良好）；扫描/聚合型随规模退化——经济核算全表 GROUP BY 30ms→**1.02s**（10万→100万）、任务列表 COUNT 0.5→9.7ms、深翻页 OFFSET 1.3→23.8ms；工艺图谱 BFS/全量加载随"图规模"增长（合成 2 万节点/6 万边达 158–315ms，远超真实数百节点量级，属探边）。**结论**：100 万级可行、无不可行上限，唯一秒级热点是经济全表聚合，建议 keyset 分页/增量物化（先报告不阻断，交 P 波次后续）· 验证：`node --check` 双脚本通过，10万/100万两轮实跑产出报告，`npm run verify` 全绿。
- 2026-07-10 · I3+ · Opus 4.8 · **I3 残余缺口第二刀收口**。`ml:setPythonPath`（ml.ts，设置 Python exe 路径=任意代码执行面）+ `model:setConfig/saveProvider/deleteProvider/setDefaultProvider/resetProviders/upsertConfig/deleteConfig`（model.ts，AI Provider 端点/密钥=egress 重定向/凭据面）补 `requireAdmin`——调用点全在 ML 监控/模型配置/系统设置 admin-only 页，零合法用户行为变化；`model:callExternalModel`/`enqueue` 刻意保持操作员级（L4 capability token 把关）。SMI3 追加 I3-4（编译产物断言 7 个 model 写 + ml:setPythonPath 含 requireAdmin，callExternalModel 不含）。至此外发/安全约束/egress/任意-exe 四类角色缺口两刀全闭合 · 验证：`npm run verify` 全绿（tsc 0 / 测试 670·0·17 / i18n 0 / design-lint 未上升，exit 0）。
- 2026-07-10 · A2 · GPT5.5 · 交付 `scripts/module-deps.js`（静态依赖审计生成器）+ [模块依赖图审计.md](模块依赖图审计.md) + [metrics/module-deps-2026-07-10.json](metrics/module-deps-2026-07-10.json)。关键数字：扫描 176 文件 / 620 条本地依赖边 / 1 个循环依赖候选 / 67 处跨层直连候选（P1=3，P2=64）/ IPC 532 handler / preload invoke 通道 529；Renderer 页面间本地 ES module 依赖为 0，拆分风险主要在单页内部状态和 `window.api` 调用面 · 验证：`node scripts/module-deps.js` 正常产出，`node --check scripts/module-deps.js` 通过，`npm run verify` 全绿（测试 641/0/1，i18n 0 缺失，design-lint 增量门通过）。
- 2026-07-10 · R1 · Codex · 交付 [Renderer拆分方案.md](Renderer拆分方案.md)。以 `page-process-graph.js`、`page-ml-monitor.js`、`page-task-data-editor.js` 与 `app.js` 的现有路由、生命周期、全局状态、`window.*` 回调和同步脚本约束为事实底座，定义“页面状态/IPC/事件仍在原页，首刀仅切纯视图 builder”的边界；逐对象明确首刀、新模块命名、禁止触碰的安全/业务红线和页面回归矩阵。R2 从图谱纯 X6 配置 builder 开始，不能触碰 field_code、Capability 或 X6 生命周期；R3 才迁移内联事件。· 验证：`npm run verify` 全绿（678/0/17；i18n 0 缺失；design-lint 增量门通过）。
- 2026-07-10 · S4 · Codex · 交付 [ReleaseChecklist.md](ReleaseChecklist.md)。形成可填版本、SHA256、环境与证据的发布前冒烟清单，覆盖构建/安装、首启和演示数据、ML 服务、许可证四态与服务层硬阻断、备份恢复、导入导出报告、核心跨页业务流、语言与显示；逐项标注阻断或条件放行规则及源码依据。· 验证：`npm run verify` 全绿（678/0/17；i18n 0 缺失；design-lint 增量门通过）。
- 2026-07-10 · S1 · GPT5.5 · 首次安装完整链路场景测试收口。`test/ui-smoke.js` 新增 `runV52S1FirstInstallChecks`，在隔离空 `userData` 初始化管理员后验证首启向导可打开、`demo:status` 只读探测、建任务并按 id 读回、ML 健康契约、规则列表、经济核算、反馈/报告 API 暴露，以及任务/ML/规则/经济/反馈五个核心页直达非空；不触发报告保存对话框。`test/run-tests.js` 新增 SMS1 4 项回归：ui-smoke 接线、首启向导 pack.import/demo.manage/econ.edit token 契约、真实后端数据闭环（任务→建议→规则→反馈→经济边际）并用新 SQLite 连接验证重开一致、报告导出取消语义契约。· 验证：`node --check test/ui-smoke.js`、`node --check test/run-tests.js`、`npm test` 全绿（686/0/17）、`npm run test:ui` 全绿（0 失败 / 0 警告）。
- 2026-07-10 · S2（Sonnet 半边）· Sonnet 4.6 · `test/ui-smoke.js` 新增 `runV52S2DomChecks()` 函数，补全 C3 缺失的**无证(演示态)**与**企业态** DOM 走查：演示态断言 scaleup/doe 菜单可见+直达放行；企业态断言菜单隐藏+直达阻断并显示功能未授权文本；测后恢复演示态防污染后续遍历。`run-tests.js` SMS2 段追加 S2-DOM 静态接线断言（函数存在且被调用、两类断言点名存在）。至此 S2 四态 DOM 走查（无证/标准/企业/旗舰）全覆盖 · 验证：`npm run verify` 全绿（tsc 0 / 测试 682·0·17 / i18n 0 / design-lint 未上升）。
- 2026-07-10 · R2 · Sonnet 4.6 · page-process-graph.js 节点类型常量首刀抽取。新建 `src/renderer/pages/pg-node-types.js`（179 行），移入六个纯数据常量：`_PG_NODE_SHAPES`、`_PG_NODE_TYPE_LABELS`、`_PG_NODE_TYPE_COLORS`、`_PG_CYCLE_CAPABLE_TYPES`、`_PG_STENCIL_GROUPS`（依赖 `t()`，load 时已就绪）、`_PG_EDGE_COLORS`；`page-process-graph.js` 从 6653 行降至 6458 行（减 195 行）；`index.html` 在 `pid-symbols.js` 后、`page-process-graph.js` 前插入新标签；全部 `window.pg*` 全局 API 保留原位兼容；`run-tests.js` 新增 SMR2 4 项回归（六常量在新文件/均已从原文件移除/index.html 加载顺序/window.pg* API 兼容性）· 验证：`npm run verify` 全绿（tsc 0 / 测试 682·0·17 / i18n 0 / design-lint 未上升）。
- 2026-07-10 · P3 · Sonnet 4.6 · 交付 `scripts/dom-perf.js` + `npm run perf:dom` 入口。脚本以 Playwright Electron 隔离 userData 启动，对 7 个页面（工艺图谱/ML监控/任务数据编辑/任务中心/审计中心/经济中心/提示词中心）采集全文档 DOM 节点数、主内容区节点数、内联事件元素数（8 类 on* 属性）、长列表热点（单容器子项 >50 Top5）；settle 1200ms 后读数；结果输出至 `docs/V5.2/metrics/perf-dom-YYYY-MM-DD.md` + `.json`；不修改业务逻辑，不加入 verify 阻断门 · 验证：`node --check scripts/dom-perf.js` 通过，`npm run verify` 全绿（682·0·17）。
- 2026-07-10 · R3（Opus 安全半边）· Codex · 交付 [R3-事件绑定安全评审.md](R3-事件绑定安全评审.md)，并将 `scripts/design-lint.js` 的 H4 `gwOnArg` 增量门从全仓总量升级为**按文件只降不升**：`inlineEventInterpByFile` 为 14 个现存命中文件建立起点（合计 132），新增 renderer 文件基线为 0，故跨页面搬运或用另一页下降抵消新增均会失败；白名单收紧为 `gwOnArg` 与显式数值化，不再把 `_esc` 视作内联 JS 字符串编码器。安全评审明确双层解析风险、`escapeHtml`/`gwJsEsc`/`JSON.stringify` 在双引号 onclick 中不可替代、data-* 委托优先、以及迁移不得改变 IPC/Capability/License 边界。Sonnet 尚待逐页迁移，R3 保持进行中。· 验证：`node --check scripts/design-lint.js`、`node scripts/design-lint.js`、`npm run verify` 通过（686/0/17，i18n 0 缺失，design-lint 增量门通过）。
- 2026-07-11 · F1–F5 · Codex · 完成最终源码审查整改：F1 清除采样备注二次 URL 解码、审计中心段控改稳定 data-* 委托、修复图谱 `safeId` 误作事件参数并新增动态内联处理器增量门；F2 以真实 schema 重建任务级联删除与清库顺序，修正 settings/CDP/工艺查询；F3 收窄登录前 IPC、迁移失败阻断启动、许可证/高危能力限定管理员、旧密码迁移改为可重置路径；F4 备份纳入 archive.db 与真实版本，离线更新明确仅暂存/人工回滚；F5 清除无实现 IPC 映射与废弃 handler，修正端口注释及启动脚本误杀 Electron 行为。F6（云端密钥轮换、正式版本与许可证口径、未知根目录文件清理）仍需用户侧处置。· 验证：`npm run verify` 通过；`npm run test:ui` 通过（0 failed / 0 warning）。
- 2026-07-11 · F6-1 · Codex · 发布包凭据治理收口：`resources/auto-config.json` 删除随包旗舰许可证和 DeepSeek 云端 API Key，仅保留无凭据本地模型预设；启动注释明确许可证与云端密钥由管理员部署后导入/录入；新增 `scripts/secret-scan.js` 并接入 `npm run verify`，阻断发布配置中的许可证载荷或非空 API Key；本地私有配置文件加入忽略规则。根目录文件均为已跟踪历史资产，本轮不做不可逆删除。· 验证：`npm run verify` 通过（706/0/17）；`npm run test:ui` 通过（0 failed / 0 warning）。
- 2026-07-11 · G1 · Codex · 渲染层存量治理清零：动态完整 handler 9→0；裸 `font-size:px` 46→0；硬编码颜色 233→0（统一转 CSS 色彩令牌）；HTML 未转义插值候选 157→0。外部/数据库文本均显式 `escapeHtml()`；数值 ID 显式数值化；剩余内部展示片段（固定枚举、组件 HTML builder、SVG path）以 `SAFE_INTERNAL_PRESENTATION` 精确白名单登记，未使用按属性名的宽泛豁免。· 验证：`npm run verify` 通过（706/0/17，i18n 0 缺失，design-lint 四类均 0）；`npm run test:ui` 通过（0 failed / 0 warning）。
- 2026-07-10 · R3（Sonnet 逐页迁移）· Sonnet 4.6 · **全量 132 处 H4 内联事件字符串参数迁移完成，按文件基线全部降至 0。** 迁移策略：`escapeHtml(x)` / `x.replace(/'/g,"\\'")`  → `gwOnArg(x)` 直接内联；`JSON.stringify(token).replace(/'/g,"\\'")`  → `gwOnArg(JSON.stringify(token))`（HTML属性层 `&quot;` 解码为 `"` 后在单引号 JS 字符串中合法）；多参数同行一次性全换；`safeId`（预计算 escapeHtml 变量）在 onclick 位置替换为调用点原始变量的 `gwOnArg(nd.node_id||'')`/`gwOnArg(nodeId)` 内联形式（lint 要求操作数以 `gwOnArg` 开头）。修改文件 14 个，`design-lint-baseline.json` 将 `inlineEventInterp` 总量从 132 更新为 0、14 个文件各自降至 0。· 验证：自定义 H4 命中脚本输出空（0 hits）；`npm run verify` 全绿（tsc 0 / 测试 686·0·17 / i18n 0 缺失 / design-lint H4 0 处）。
