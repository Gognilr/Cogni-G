# V5.6 · 全系统可信整改与工艺实验闭环 — 任务清单（唯一状态源）

> **正式产品版本**：**V1.1.5.6（5.6）**。npm/Electron 技术包版本继续保持三段 SemVer `1.1.5`；用户可见版本、许可证和报告统一采用本正式产品口径。
> **预立项基线**：2026-07-13，git `main@7309621`，worktree clean；TypeScript 零错误，`npm run verify` **852/0/17**（17 项均为 ml_server 离线跳过），`npm run test:ui` 中英文各 16 页全绿；数据库迁移当前至 **v23**，本战线下一迁移从 **v24** 开始。
> **状态图例**：⬜ 待领 / 🔄 进行中 / ✅ 已完成 / ⏸ 暂缓 / ⚠ 需高阶复核 / 🔴 安全、数据或算法关键项。
> **本文件是 V5.6 唯一任务状态源**：开工前先将对应项由 ⬜ 改为 🔄 并写明主责/日期；完工后改为 ✅，并在 [PLAN-实现规格.md](PLAN-实现规格.md) 文末追加完成记录。
> **版本定位**：V5.6 不继续横向堆新中心，主攻全系统审计确认的真实缺陷、单机专家工作流、科学口径、不可变证据和现有模块产品化。

---

## 一、零号原则：单机专家版，不建设重型多账号审批

1. 默认采用“专家登录一次、全程完成录入—推演—自检—确认”的单会话工作方式，普通业务操作不得要求来回切换账号。
2. 同一专家确认必须如实记录为 `self_check`（自复核），不得伪装成独立复核；`independent_review` 仅作为客户可选合规模式。
3. 备份恢复、全局规则/单位/模型激活、历史删除等高风险动作使用同一账号的短时二次确认，不以切换管理员账号作为默认交互。
4. 权限整改重点是防误操作、阻断越界 IPC、保证操作者来源可信和保全历史证据，不建设部门树、复杂岗位流或服务端多租户 RBAC。
5. 保持“单机、非实时、专家辅助决策”边界；不建设完整 LIMS/MES/DCS、自动控制、数字孪生或法定 CA 电子签章。

---

## 二、执行顺序与共享文件纪律

```text
波次 F（先保真）  F1 → F2/F3 → F4 → F5/F6 → F7
                              ↓
波次 P（推演闭环）P1 → P4 → P2/P3 → P5 → P6/P7/P8
                              ↓
波次 R（复现报告）R1 → R2 → R3/R4
                              ↓
波次 A（科学口径）A1 → A2/A3/A4/A5
                              ↓
波次 G（架构体验）G1 → G2/G3/G4
                              ↓
波次 I（工艺包固化）I1 → I2 → I3 → I4
                              ↓
发布收口          Q1 → Q2
```

- **迁移串行**：当前最新为 v23。F/R 所需证据结构先合入 v24；P 波实验/DOE 结构合入 v25；报告/主数据若确需新表再使用 v26。不得并行创建同一版本号。
- **共享文件互斥**：`src/main/db-migrations.ts`、`src/main/preload.ts`、`src/main/ipc/index.ts`、`test/run-tests.js` 尾部同一时间只允许一个任务修改。
- **结论诚实优先**：P1、P2、P4、A1 未完成前，不得新增更醒目的“推荐推进”“失败概率”“可复现”“PSI”等展示。
- **状态文档同步**：每个任务完成后同时更新本文件状态和 `PLAN-实现规格.md` 完成记录；用户自行手动推 Git，Codex 不代推。

---

## 三、任务总表（30 项，约 58–72 人天）

### 波次 F · 单机安全、数据保全与确定性错误

| ID | 状态 | 任务 | 主要落点 | 优先级 | 估算 |
|---|---|---|---|---|---:|
| F1 | ✅ 2026-07-13 · Codex | 🔴 **单机专家会话与复核语义统一**：默认不切账号；普通确认记 `self_check`，可选独立签名记 `independent_review`；页面、日志和报告不得把自复核描述成独立复核 | workflow/experiment/MOC/SOP 服务、设置页、报告 | P0 | 2 |
| F2 | ✅ 2026-07-13 · Codex | 🔴 **高风险操作矩阵与同账号二次确认**：统一 backup restore、全局 setting/rule/prompt/model/unit、行业包、历史删除的 step-up 规则；普通录入不加闸 | `ipc-capabilities.ts` / auth/system/rule/model IPC | P0 | 3 |
| F3 | ✅ 2026-07-13 · Codex | 🔴 **可信操作者与实体绑定**：审计操作者只能取 `ctx.currentUser()`；忽略 renderer 传入 operatorName；对 task/project/experiment 做实体存在性和关联一致性检查，目标是防错绑而非重型多租户 | IPC context / system/model/audit/econ/rule | P0 | 2.5 |
| F4 | ✅ 2026-07-13 · Codex | 🔴 **审计归档 Hash 链修复**：归档库保留完整链字段和跨库锚点；校验覆盖 archive→main；旧归档生成可核验迁移报告，不伪造历史 | database/archive maintenance/audit repository | P0 | 3 |
| F5 | ✅ 2026-07-13 · Codex | 🔴 **数据库启动 fail-closed**：主库损坏且无健康快照时停止业务启动；移除 cwd fallback；高于支持的 user_version 阻断；保留只读诊断与恢复入口 | `database.ts` / `db-migrations.ts` / 启动错误页 | P0 | 3 |
| F6 | ✅ 2026-07-13 · Codex | 🔴 **整库备份恢复原子化**：主库、archive.db、ML 资产先全部校验和预恢复，统一 commit/swap；任一失败回滚并返回失败，禁止“主库成功但整体成功” | backup service/system IPC | P0 | 3 |
| F7 | ✅ 2026-07-13 · Codex | 🔴 **不可变证据与删除治理**：有 run/manifest/实验/已签发报告的对象禁止物理删除；改为完成、归档或逻辑作废；清理现有孤儿 manifest | scaleup/DOE/experiment/manifest services + UI | P0 | 2.5 |
| F8 | ✅ 2026-07-15 · Codex | 🔴 **外发提示词与响应契约收口**：修复复盘诊断“禁止建议”与零建议失败的冲突；将可信策略置入 system 消息、把任务/知识/历史数据标为不可信；统一 V2 输出 Schema（证据字段、知识引用、自检）并消除“自动截断”误述 | prompt rendering / external-model call / V2 adapter / decision UI / tests | P0 | 2 |

### 波次 P · 工艺推演、DOE 与实验真实闭环

| ID | 状态 | 任务 | 主要落点 | 优先级 | 估算 |
|---|---|---|---|---|---:|
| P1 | ✅ 2026-07-13 · Codex | 🔴 **放大驾驶舱前后端契约修复**：统一 `level_completion` 和 `latest_run.risk/econ` 消费结构；三级绑定、综合结论和 ROI 必须有跨层契约测试 | scaleup service/page + consumer contract test | P0 | 1.5 |
| P2 | ✅ 2026-07-13 · Codex | 🔴 **放大风险与介质安全纠偏**：`failure_probability` 改为未校准风险指数；退出概率型收益公式；温度统一到 °C 后再比较闪点/自燃点；介质限定到设备关联边 | scaleup service/page/report/i18n | P0 | 3 |
| P3 | ✅ 2026-07-13 · Codex | **放大档案、基准任务与历史报告稳定化**：编辑预填旧值；基准任务必须同工艺且达到数据完整状态；报告读取 run 固化快照而非当前图谱/档案 | scaleup service/page/report | P1 | 3 |
| P4 | ✅ 2026-07-13 · Codex | 🔴 **DOE 目标硬阻断与轮次语义修复**：objective 不在训练目标时阻断；排除历史已建议/已完成点；增加 cancel；收敛依据只消费合法 EI，完成后 stop hint 不消失 | DOE service/GPBO/IPC/UI/tests | P0 | 3 |
| P5 | ✅ 2026-07-14 · Codex | **DOE 战役级因子设计**：允许选择连续/离散/分类因子、冻结范围/单位/约束；支持随机 LHS、重复/中心点/随机运行顺序；不再默认把全部 process 字段当因子 | v25 / DOE service/page | P1 | 5 |
| P6 | ✅ 2026-07-13 · Codex | 🔴 **实验结果到模型的显式学习链**：已复核 measurement → 校准候选 → 专家确认 → staging pool → 显式训练 → 新模型版本；严禁回录即自动训练 | experiment/closed-loop/training/ML | P0 | 5 |
| P7 | ✅ 2026-07-13 · Codex | **实验复核、候选和工作流 UI 闭环**：开放已有 review/candidate/workflow 能力；自复核与独立复核分开展示；DOE/scaleup 实测必须选择真实 measurement 或标记人工录入来源 | experiment service/IPC/preload/DOE/scaleup page | P1 | 4 |
| P8 | ✅ 2026-07-14 · Codex | **轻量受控实验与样品流转**：方案正文快照、接受标准、偏差、方法版本、仪器校准状态、试剂批号、样品数量/位置/分样/合样/作废事件；不扩成完整 LIMS | v25 / experiment services/shared Drawer | P1 | 5 |

### 波次 R · 复现、报告与知识证据

| ID | 状态 | 任务 | 主要落点 | 优先级 | 估算 |
|---|---|---|---|---|---:|
| R1 | ✅ 2026-07-13 · Codex | 🔴 **Run Manifest 从 Hash 收据升级为内容快照**：保存规范化 input/context/model/graph/rule/unit/settings payload 与内容 Hash；敏感原值按现有本地加密策略保护 | v24 / run-manifest service | P0 | 4 |
| R2 | ✅ 2026-07-13 · Codex | **派生重放与差异比较**：历史 run 只读；“复制为新草稿”写 `source_manifest_id`；支持 payload 差异、模型/规则/图谱版本差异，不覆盖历史 | manifest IPC/preload + DOE/scaleup/What-if UI | P1 | 3 |
| R3 | ✅ 2026-07-14 · Codex | **统一报告注册表与安全导出**：登记报告类型、实体、manifest、生成者、内容 Hash、状态；PDF/Word 禁止任意外部资源和任意导航；Word 逐步退出 HTML `.doc` | v26 / report service/system IPC | P1 | 4 |
| R4 | ✅ 2026-07-14 · Codex | **SOP 修订、MOC 经济影响与谱系事件补齐**：开放 SOP 编辑/派生版本 UI；MOC 计算真实经济影响；批次谱系增加成品、返工、拆分、合并、包装和报废事件 | SOP/MOC/genealogy services/pages | P1 | 4 |

### 波次 A · 算法、业务口径与上下文正确性

| ID | 状态 | 任务 | 主要落点 | 优先级 | 估算 |
|---|---|---|---|---|---:|
| A1 | ✅ 2026-07-13 · Codex | 🔴 **漂移与可信度科学命名**：单点 z 距离不得称 PSI；实现窗口 PSI 或明确“标准化新颖度”；D4 不再称物理一致性，D5 不再称局部反馈密度，除非按定义重做 | ML predict/training/monitor/i18n | P0 | 3 |
| A2 | ✅ 2026-07-13 · Codex | **Buckingham π 语义纠偏**：现有 `(x-mean)/scale` 改名为标准化无量纲脱敏；若保留 Buckingham 名称，必须用量纲矩阵零空间生成 π 群并验证维度 | desensitization/scaleup/unit dimension | P1 | 3 |
| A3 | ✅ 2026-07-14 · Codex | **经济计算完整性硬门**：核心价格、货币、单位或换算缺失时不得输出正式毛利；草稿估算显著标注缺项；advanced license 在主进程强制 | economic service/econ IPC/page/report | P1 | 2.5 |
| A4 | ✅ 2026-07-14 · Codex | **工艺上下文隔离**：因果拓扑按 process_code 过滤；禁用 lag 配置不进入六层包；What-if coefficient fallback 的 OOD 状态改为 unknown | task-context builder/repository/whatif | P1 | 2.5 |
| A5 | ✅ 2026-07-14 · Codex | **启发式模块口径统一**：HAZOP 风险排序、诊断相对怀疑度、局部 Morris/Sobol 和机理检查统一标明适用范围、证据等级和不可替代人工结论 | HAZOP/diagnosis/scaleup/UI/report | P1 | 3 |

### 波次 G · IPC、前端架构与产品体验

| ID | 状态 | 任务 | 主要落点 | 优先级 | 估算 |
|---|---|---|---|---|---:|
| G1 | ✅ Codex | **声明式 IPC 策略与统一校验**：为高风险/实体写操作声明 auth、step-up、license、entity guard 和 audit；统一 Zod 输入与 `ipcOk/ipcErr` 输出 | IPC policy/context/registrars | P1 | 4 |
| G2 | ✅ Codex | **巨石页面拆分第二刀**：优先拆 scaleup、DOE、process-graph、task-data-editor 的 API adapter/view/state；保持 Vanilla JS 和现有路由 | renderer pages/shared modules | P1 | 5 |
| G3 | ✅ 2026-07-14 · Codex | **事件委托与 CSP 收紧**：继续移除内联事件/拼接参数；动态内容统一 escapeHtml/gwOnArg；收紧 `unsafe-inline`，补 report hidden window CSP/navigation | renderer/index/report window/design lint | P1 | 4 |
| G4 | ✅ 2026-07-14 · Codex | **加载与计算性能治理**：页面脚本按路由延迟初始化；重计算移入 worker/ML 侧车；建立大数据 seed、慢查询、DOM 和内存基线 | app/page loaders/services/perf scripts | P2 | 3 |

### 波次 I · 工艺包驱动的经济与推演开箱配置（2026-07-15 追加）

> **目标**：把行业共性知识固化为可分发、可升级的 `.cgpack`，把企业价格、项目实测和人工判断留在本机；干净安装导入工艺包后，用户只需录入 5 个价格即可进入“估算口径”的经济核算与工艺推演。
>
> **红线**：`econ_prices` / `econ_price_books`、真实成本/毛利、客户任务/项目/模型和人工专家结论绝不进入行业包；不得伪造行业价格或产率。现有 V5.7 迁移已至 v35，I1 如需迁移从 **v36** 连续追加。

| ID | 状态 | 任务 | 主要落点 | 优先级 | 估算 |
|---|---|---|---|---|---:|
| I1 | ✅ 2026-07-15 · Codex | ⚠ **工艺包经济/推演契约与工艺级持久化**：`economics` 保留条目、字段绑定、公开碳因子和估算口径；`scaleup_template` 从全局 `app_settings` 迁为按 `process_code + pack_id` 隔离的持久结构；导入、导出、改名副本和删除均不串工艺，并提供旧全局模板兼容迁移 | `industry-pack-service` / v36 / pack IPC / 定向测试 | P0 | 3 |
| I2 | ✅ 2026-07-15 · Codex | **19 套预制包补齐开箱模板**：为每包补经济条目/字段绑定、公开碳因子、三级推演模板与建议字段；只固化行业结构、单位和口径，不写真实价格、产率或客户参数；由生成脚本作单一事实来源并校验所有包完整度 | `scripts/build-industry-packs.js` / `resources/industry-packs` / 测试 | P1 | 4 |
| I3 | ⬜ | **导入即建快速估算骨架**：导入包后按该工艺创建或更新未激活的本地“快速账套（估算）”骨架；经济中心默认只收产品/主原料/电/蒸汽/燃料气 5 价，明确缺口与估算水印，完整账套移入专家模式 | econ service/IPC/page-economics-center/preload/i18n | P1 | 3 |
| I4 | ⬜ | **包完整度、版本升级与实施可见性**：设置页展示工艺、经济、推演三类就绪度及缺口；包升级采用版本/来源追踪和显式预览，不静默覆盖本厂本地数据；首启向导按就绪度引导下一步 | pack status/import preview/settings/onboarding/tests | P1 | 3 |

### 波次 Q · 验收与正式版本发布

| ID | 状态 | 任务 | 主要落点 | 优先级 | 估算 |
|---|---|---|---|---|---:|
| Q1 | ✅ 2026-07-14 · Codex | 🔴 **V5.6 全链验收**：新库、v23→最新迁移、损坏库/高版本库、审计跨归档、备份回滚、单专家会话、ML 在线/离线、DOE→实验→训练、双语 UI | 独立测试 + verify + test:ui | P0 | 4 |
| Q2 | ✅ 2026-07-14 · Codex | **V1.1.5.6 发布收口**：仅在 Q1 全绿后更新用户可见版本、许可证功能位、报告页脚和发布清单；npm 三段版本按构建约束单独处理 | product version/build/docs/release checklist | P1 | 1.5 |

---

## 四、发布阻断条件

以下任一项未完成，不得把 V1.1.5.6 标记为正式发布：

1. P1 放大驾驶舱仍存在 consumer contract 漂移。
2. P2 仍以“失败概率”展示未经历史校准的启发式分数，或继续用于概率型收益公式。
3. P4 DOE 仍可静默选择与 campaign objective 不同的模型目标。
4. F4 审计日志跨 archive/main 无法连续校验。
5. F5 主库损坏或版本过高时仍可能静默创建/打开其他业务库。
6. F6 备份恢复可能出现主库成功、其他资产失败但整体返回成功。
7. R1 仍只有 Hash 摘要而无可读取、可比对的规范化内容快照，却对外声称可复现。
8. P6 已批准校准候选仍没有明确 staging→训练→新模型版本消费路径。
9. Q1 未同时覆盖 ML 在线和离线、中文和英文、正常库和异常库场景。

---

## 五、统一验收规则

- 普通专家操作不要求切换账号；高风险动作只做当前会话二次确认。
- 任何“独立复核”必须有不同 actor；同一 actor 只能记为“自复核”。
- 所有用户输入数值显式 `parseFloat`/`parseInt` 并验证有限数；动态内容上屏经过 `escapeHtml()`。
- 写 IPC 必须匹配其声明的 auth/entity/license/step-up/audit 策略；renderer 显隐不算安全边界。
- 状态迁移与工作流留痕在同一事务；已完成、已签封、已归档事实不允许原地覆盖。
- 算法名称必须与实现一致；概率、置信度、PSI、物理一致性等术语必须有可复核定义和测试证据。
- 后端服务测试必须增加 consumer contract 或真实页面流程测试，不能只断言“字段存在”。
- 每项完成运行定向测试；每波完成运行 `npm run verify`；Q1 额外运行 `npm run test:ui` 和 ML 在线矩阵。

---

## 六、预立项完成记录

> 格式：`- YYYY-MM-DD · ID · 主责 · 改动摘要 · 验证证据`

- 2026-07-13 · INIT · Codex · 基于全系统源码审计预立项 V5.6，目标正式产品版本 V1.1.5.6；创建唯一任务状态源与详细实现规格，明确单机专家单会话、自复核留痕、高风险二次确认、独立复核可选 · 文档规划项，不修改产品版本与业务代码。
- 2026-07-15 · F8 · Codex · 外发调用改为受控 system（稳定安全策略、领域块、模板角色）与 user（任务及全部不可信业务数据）分层；通用 V2 输出 Schema 同步声明 `evidence_fields`、`citations`、`self_check`，复盘诊断改用零建议诊断协议并将结构化发现写入决策快照/决策中心诊断卡；候选槽位统一改为“拒绝或剔除硬违规”，不再承诺自动截断 · `npm run build`、`npm test` 869/0/17、`npm run verify` 全绿（含 F8 契约测试）。
- 2026-07-13 · P1 · Codex · `getProjectSummary()` 固化 `lab/pilot/prod` 键控完整度 DTO（含 0/50/100 completion_pct），新增 renderer/Node 共用 `scaleup-dashboard-contract.js`；驾驶舱统一从 `latest_run.risk.failure_probability` 与 `latest_run.econ.roi` 消费数据，移除错误顶层取值；S115-2 升级为真实 service DTO → consumer adapter 跨层回归 · `npm run build`、`npm test`、`npm run verify` 全绿 852/0/17；`npm run test:ui` 中英文各 16 页，0 失败/0 警告。
- 2026-07-13 · P4 · Codex · GPBO 对显式 DOE target 改为入口即 fail-closed（`TARGET_UNAVAILABLE` + available_targets），服务端再校验返回 target 与 campaign objective 完全一致；建议点按字段和值容差去重，零新点明确失败；新增取消 API/UI/工作流留痕，取消后禁止回录；EI 收敛提示从最新轮次保留，非 EI 轮次不再伪造收敛结论 · Python GPBO 定向回归通过；`npm run verify` 全绿 857/0/17；`npm run test:ui` 中英文各 16 页，0 失败/0 警告。
- 2026-07-13 · F6 · Codex · 备份恢复改为三资产 staging 事务：主库、archive.db、ML bundle 均先解密、checksum/manifest/SQLite integrity 校验，再关闭连接统一改名交换；任一准备、交换或复开验证失败即恢复 rollback set，并返回逐资产状态。新备份即使无模型也写入空 ML manifest，旧缺件备份拒绝部分恢复；移除可绕开整套事务的 ML 直接恢复入口 · `npm run build`、`npm test` 864/0/17 通过。
- 2026-07-13 · F7 · Codex · 放大项目删除改为证据感知：只允许无事实的 `active` 草稿物理删除；存在 run、manifest、关联实验或 workflow log 时，删除请求在同一事务中转 `archived` 并写 `archive_evidence_preserved` 工作流日志，三级档案和 run 均保留。实验既有 `void` 状态机、manifest 既有只读孤儿扫描保持不自动删除；页面改为“归档或删除草稿”并明确行为 · `npm run build`、`npm test` 864/0/17 通过。
- 2026-07-13 · A2 · Codex · 将 `(x-mean)/scale` 外发脱敏明确命名为“标准化无量纲映射”，移除 UI/日志中的 Buckingham π 声称；保留历史 `buckingham_pi` / `BUCKINGHAM_PI` 枚举和旧映射读取，仅作兼容标识，避免误称单变量标准化为 π 群。真正的放大相似性量纲判定仍保留在 `field_type_dimensions` 路径 · 定向源码核查通过，待本波共享改动收口后统一 verify。
- 2026-07-14 · A3 · Codex · 经济核算新增 `complete/draft_incomplete` 与 `missing_inputs` 契约；缺账套、价格或单位换算时仅输出显式草稿估算，正式快照硬阻断，页面醒目标记不可作为正式毛利 · `npm run build`、`npm test` 866/0/17 通过。
- 2026-07-14 · A4 · Codex · 六层包因果拓扑按任务 `process_code` 隔离，禁用 lag 配置不进入包，系数回退明确 `oodState='unknown'`；SQLite 0/1 与 Repository boolean 两种 enabled 表示均兼容 · `npm run build`、`npm test` 866/0/17 通过。
- 2026-07-14 · Q1 · Codex · 离线完整门禁通过 866/0/17，中文/英文 UI 16 页遍历通过；以临时 `ML_MODEL_DIR` 启动初始无模型服务后在线全量矩阵通过 888/0/0，覆盖新库迁移 v32、异常库、跨归档审计、备份回滚、专家会话、DOE-实验-训练链路 · `npm run verify`、`npm run test:ui`、隔离在线 `npm test` 通过。
- 2026-07-14 · Q2（仓库收口）· Codex · 正式显示版本统一为 `V1.1.5.6（5.6）`，保留 `package.json` 三段 SemVer `1.1.5`；状态栏、设置页回退、PDF/Word 页眉页脚均经同一产品版本常量消费，既有许可证功能位保持主进程强制，新增发布清单明确签名和分发仍需持钥发布责任人完成 · 版本静态契约、`npm run verify`（在线 888/0/0）及双语 `npm run test:ui` 通过。
- 2026-07-13 · A1 · Codex · 单点相对训练分布的 z 距离统一改为 `standardized_novelty`，预测、独立监控、驾驶舱、补采样提示和双语 UI 均不再称 PSI；历史预测只读兼容后也按新颖度显示。TrustScore D4 更名为“训练域一致性”，D5 更名为“样本支持度”，并明确当前实现分别是训练分布距离与 OOD/样本量代理，不伪称物理一致性或闭环反馈密度 · `node test/v56-a1-scientific-naming-static.js`、`python -m py_compile ml/engines/predict.py ml/engines/training.py`、`npm run build`、`npm run i18n:check`、`npm run design:lint` 通过。
- 2026-07-13 · R2 · Codex · What-if 重放改为派生式：来源 manifest 必须存在、具备内容快照且 hash 完整，缺 payload 的历史记录明确拒绝“不可完整重放”；重放重新计算并创建新的 `whatif_runs` 与 manifest，写入 `source_manifest_id`，旧运行和签封证据不覆盖。新增受 `econ.edit` token 保护的 IPC/preload 与经济中心入口 · `node test/v56-r2-derived-replay-static.js`、`npm run build`、`git diff --check` 通过。
