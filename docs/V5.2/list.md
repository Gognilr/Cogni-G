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

---

## 一、模型分工与红线

| 模型 | 职责边界 | 红线 |
|------|----------|------|
| **Fable 5** | 架构审查、任务拆解、验收标准、状态源维护 | 不直接替代源码证据；审计结论必须可复核 |
| **GPT5.5** | 后端边界、IPC 拆分、Migration、指标脚本、只读聚合 | 默认不碰 `src/renderer/**` |
| **Opus 4.8** | 安全/授权/迁移/跨层契约/高风险重构 | Capability、License、Migration 改动必须带回归 |
| **Sonnet 4.6** | Renderer 拆分、页面模块化、UI 冒烟、场景测试脚本 | 不自造框架；继续使用现有 gw 组件和 i18n 规则 |

---

## 波次 A · Architecture Review 事实底座（先做）

| ID | 任务 | 落点 | 模型 | 状态 | 人天 |
|----|------|------|------|:--:|:--:|
| A1 | **架构现状审计**：重新统计 Renderer、IPC、Service、Repository、ML、测试文件规模；列出最大文件、最大函数、IPC handler 数、Repository SQL 热点、内联事件/XSS 残量、design-lint 残量。输出“当前复杂度快照”，作为 V5.2 后续治理基线 | scripts/arch-metrics.* + docs/V5.2/架构审计快照.md | 🔴 Fable + ⚙GPT | ⬜ | 1 |
| A2 | **模块依赖图审计**：绘制 Renderer 页面依赖、主进程 IPC 注册、Service/Repository 依赖方向；标出循环依赖、跨层直连、重复工具函数。允许用脚本生成 JSON/Markdown，不要求做 UI 仪表盘 | src/main / src/services / src/renderer/pages | 🔴 Fable + ⚙GPT | ⬜ | 1.5 |
| A3 | **可维护性评分规则**：定义本项目自己的阈值：最大 JS 文件、单函数行数、圈复杂度、IPC handler/文件、Repository SQL 长度、页面 DOM 规模、内联事件残量。先报告不阻断，后续再转门禁 | scripts/design-lint.js / 新 metrics 脚本 | 🔴 Fable | ⬜ | 0.8 |

---

## 波次 R · Renderer 解耦专项

| ID | 任务 | 落点 | 模型 | 状态 | 人天 |
|----|------|------|------|:--:|:--:|
| R1 | **Renderer 拆分设计**：以 `page-process-graph.js`、`page-ml-monitor.js`、`page-task-data-editor.js`、`app.js` 为对象，按“状态管理 / 数据加载 / 渲染片段 / 事件绑定 / 工具函数”拆出首批边界图；明确每个文件首刀只切哪一块 | docs/V5.2/Renderer拆分方案.md | 🔴 Fable + 🎨Sonnet | ⬜ | 1 |
| R2 | **page-process-graph 首刀**：优先抽出低耦合工具或只读渲染片段，保留全局 API 兼容；不得改动 field_code 全局唯一规则，不重写 X6 主逻辑 | src/renderer/pages/page-process-graph.js + 新模块 | 🎨Sonnet | ⬜ | 2 |
| R3 | **Renderer 事件绑定规范化**：延续 H4 的 `gwOnArg` 增量门，逐页把高风险内联事件迁到 data-* + 事件委托；每页迁移后残量只降不升 | src/renderer/pages/*.js / scripts/design-lint.js | 🛡Opus + 🎨Sonnet | ⬜ | 3 |
| R4 | **页面懒加载评估**：评估按路由懒加载 pages 是否值得做；若收益明确，先做一个低风险页面试点；若收益不明显，仅输出否决依据 | app.js / index.html / docs/V5.2 | ⚙GPT + 🎨Sonnet | ⬜ | 1.5 |

---

## 波次 I · IPC 边界与主进程瘦身

| ID | 任务 | 落点 | 模型 | 状态 | 人天 |
|----|------|------|------|:--:|:--:|
| I1 | **IPC 清点与分层规则**：统计各 `src/main/ipc/*.ts` handler 数、写操作、token op、调用 Service/Repository 情况；形成“只做参数校验/鉴权/调用服务”的 IPC 纪律 | src/main/ipc / docs/V5.2/IPC边界审计.md | ⚙GPT | ⬜ | 1 |
| I2 | **胖 IPC 首刀**：选择一个 handler 密集且风险较低的 IPC 文件，把业务逻辑下沉到 service/read-model，IPC 保留鉴权与参数校验；新增或调整回归测试 | src/main/ipc/*.ts / src/services | ⚙GPT | ⬜ | 2 |
| I3 | **Capability 覆盖审计**：核对所有写 IPC 是否具备 admin/role/capability token 防线；区分“UI 显隐”和“硬安全边界”；补齐遗漏项并更新测试 | ipc-capabilities.ts / src/main/ipc | 🛡Opus | ⬜ | 2 |

---

## 波次 B · Business Logic Audit（Service / Repository 纯化）

| ID | 任务 | 落点 | 模型 | 状态 | 人天 |
|----|------|------|------|:--:|:--:|
| B1 | **Repository 业务逻辑审计**：查找 Repository 中的计算、默认值、验证、派生、权限判断；按“可保留 SQL 组装 / 应上移 Service / 应下沉 DB 约束”分类 | src/repositories / src/services | 🔴 Fable + ⚙GPT | ⬜ | 1.5 |
| B2 | **Service 边界审计**：查找 Service 直接操作 UI 契约、重复参数清洗、跨服务耦合过深的问题；给出首批低风险抽离项 | src/services | 🔴 Fable + ⚙GPT | ⬜ | 1.5 |
| B3 | **首个 Repository 纯化闭环**：挑一个低风险 Repository，把业务派生迁到 Service，Repository 只保留数据访问；补对应测试 | src/repositories / src/services / test | ⚙GPT | ⬜ | 2 |

---

## 波次 M · Migration / 数据升级可靠性

| ID | 任务 | 落点 | 模型 | 状态 | 人天 |
|----|------|------|------|:--:|:--:|
| M1 | **Migration 能力审计**：核对当前 `db-migrations.ts` 的 versioned migration、事务、stamp、失败行为、存量库路径；列出缺口：备份、verify、retry、rollback、dry-run | src/main/db-migrations.ts / src/main/database.ts | 🛡Opus | ⬜ | 1 |
| M2 | **升级前自动备份策略**：在版本迁移前创建可识别的升级前快照；失败时保留现场日志和备份路径，不自动吞错 | src/main/database.ts / backup-service | 🛡Opus + ⚙GPT | ⬜ | 2 |
| M3 | **Migration Verify**：迁移后运行轻量 schema/integrity 验证（`PRAGMA integrity_check`、关键表/索引存在性、`user_version` 连续性）；失败给出明确错误 | src/main/db-migrations.ts / test | 🛡Opus | ⬜ | 2 |
| M4 | **存量库升级演练**：准备一份匿名/最小化 fixture 库，覆盖 v1→当前、缺索引、脏数据、重复 field_code 等路径；形成升级演练脚本 | test/fixtures / scripts | ⚙GPT | ⬜ | 2 |

---

## 波次 C · Capability / License 深化

| ID | 任务 | 落点 | 模型 | 状态 | 人天 |
|----|------|------|------|:--:|:--:|
| C1 | **License 到 Capability 的边界设计**：明确哪些是“功能可见性”，哪些必须是“服务层硬阻断”；给出 Feature → Capability → IPC op 映射表 | docs/V5.2/授权能力矩阵.md | 🛡Opus + 🔴 Fable | ⬜ | 1 |
| C2 | **服务层授权首刀**：选择一个已由 UI 隐藏但服务层仍可访问的功能，增加服务层/IPC 层硬校验；确保破解 UI 无法绕过 | src/main/ipc / src/services / test | 🛡Opus | ⬜ | 2 |
| C3 | **授权场景测试**：标准版/企业版/旗舰版三态：菜单、直达页、IPC 写操作、刷新、重启后状态一致 | test/ui-smoke.js / test/run-tests.js | 🛡Opus + 🎨Sonnet | ⬜ | 2 |

---

## 波次 P · Performance Benchmark

| ID | 任务 | 落点 | 模型 | 状态 | 人天 |
|----|------|------|------|:--:|:--:|
| P1 | **性能基线脚本**：采集启动时间、首次打开首页、首次进图谱、首次 ML 监控、经济中心核算、DOE 列表、放大项目页的耗时；先本机报告，不进阻断门 | scripts/perf-baseline.* / docs/V5.2/perf-baseline.md | ⚙GPT + 🎨Sonnet | ⬜ | 2 |
| P2 | **SQLite 慢查询采样**：对关键路径加轻量耗时日志或测试侧计时，找出图谱、经济核算、任务列表的慢 SQL；不改变业务逻辑 | src/main / src/services / scripts | ⚙GPT | ⬜ | 1.5 |
| P3 | **Renderer DOM/FPS 冒烟**：对大页面统计主要容器 DOM 节点数、渲染耗时、滚动卡顿风险；输出热点，不急于优化 | test/ui-smoke.js / docs/V5.2 | 🎨Sonnet | ⬜ | 1.5 |

---

## 波次 S · Scenario Test（工业业务链测试）

| ID | 任务 | 落点 | 模型 | 状态 | 人天 |
|----|------|------|------|:--:|:--:|
| S1 | **首次安装完整链路**：空库 → 首启向导 → 导入 demo → 建任务 → ML/规则/经济分析 → 反馈 → 报告 → 关闭重开 → 数据一致性检查 | test/ui-smoke.js / test/run-tests.js | 🎨Sonnet + ⚙GPT | ⬜ | 3 |
| S2 | **License 升降级链路**：无证/标准/企业/旗舰切换，验证菜单、页面直达、场景卡、写 IPC、重启后状态一致 | test/ui-smoke.js | 🛡Opus + 🎨Sonnet | ⬜ | 2 |
| S3 | **大数据量压力样本**：构造 10万/100万级关键表样本（可分级），验证 Process Graph、任务列表、经济核算是否可打开并给出性能数字；若 100万不现实，记录机器配置与上限 | scripts/seed-large-data.* / docs/V5.2 | ⚙GPT | ⬜ | 3 |
| S4 | **发布前冒烟清单**：把安装、启动、ML 服务、许可证、备份、导入导出、报告、核心页面打开、语言切换整理为 Release Checklist | docs/V5.2/ReleaseChecklist.md | 🔴 Fable | ⬜ | 1 |

---

## 波次 Q · Code Metric Dashboard（先报告，后门禁）

| ID | 任务 | 落点 | 模型 | 状态 | 人天 |
|----|------|------|------|:--:|:--:|
| Q1 | **代码指标生成器**：生成 Markdown/JSON：文件行数 TopN、函数长度 TopN、IPC handler 数、内联事件残量、裸 innerHTML 热点、硬编码样式增量 | scripts/arch-metrics.* | ⚙GPT | ⬜ | 1.5 |
| Q2 | **指标趋势快照**：每次 V5.2 完工后保存一次 `docs/V5.2/metrics/YYYY-MM-DD.md`，用于判断治理是否真的变好 | docs/V5.2/metrics | 🔴 Fable + ⚙GPT | ⬜ | 0.5 |
| Q3 | **门禁候选项评估**：从报告项中挑“低误报、低扰动”的指标转为 verify 阻断；高误报项继续报告模式 | package.json / scripts | 🛡Opus + ⚙GPT | ⬜ | 1 |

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

- 2026-07-10 · INIT · Fable 5 · 新建 V5.2 架构治理专项状态源，收敛 Architecture Review / Renderer 解耦 / IPC 边界 / Repository 纯化 / Migration / Capability / Performance / Scenario Test / Code Metric Dashboard 九类任务 · 文档项，未运行代码验证。
