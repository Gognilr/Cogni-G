# V6.8 · 回到本义：导入减负、ML 解绑与脱敏逐项可见 任务清单

> 文档状态：**已激活**（2026-09-23，负责人「启用新的 V6.8」，并对三处推翻既有裁定的决策拍板）。
>
> **本文件是唯一任务状态源**（见 [`../CURRENT_BASELINE.md`](../CURRENT_BASELINE.md) 的 `current-baseline:active-status` 机器标记）。V6.7 界面一致性与首客全链验收已归档；[`../V6.7/list.md`](../V6.7/list.md) 仅作历史实现与外部待证边界来源，不再领项，仍有效的遗留账按 §5 承接。
>
> 方案与事实底账：[`业务调整决策与解决方案.md`](业务调整决策与解决方案.md)。本清单只登记任务与完成门；事实、裁定理由和风险写在方案里，两边冲突时以方案中的源码/实测证据为准。
>
> 实施遵守 [`../AI_ENGINEERING_CONTRACT.md`](../AI_ENGINEERING_CONTRACT.md)。本清单不预占迁移号、不虚构测试数量、不自动提交或推送。
>
> 动态版本、迁移 head、门禁计数和耗时的当前值只维护在 [`../CURRENT_BASELINE.md`](../CURRENT_BASELINE.md)；本清单完成记录中的数值是不可变证据摘录，不是当前基线。
>
> **编号**：新任务按组编号——A 核心链解绑 ML / B 导入回本义 / C 脱敏逐项可见 / D 模型凭证据上岗 / E 即办缺陷 / H 承接 V6.7 遗留 / Z 收口。承接项保留原 J 编号作交叉引用。

---

## 1. 为什么需要 V6.8

负责人 2026-09-23 提出三个问题：导入"本来就是代替手工填数，现在反而更复杂"；ML"看着专业，但效率和准确性有依据吗"；脱敏预览"不能简化，必须让操作者知道哪些数据脱敏了"。

核实后的结论是：**导入复杂和 ML 没依据是同一个问题的两面**。正式模式要求任务必须绑定已确认生产批次，而批次确认的前置（原料批、质量评估、稳态窗、对齐）服务的是 ML 训练样本配对，不是分析本身；与此同时，ML 的全部准确率数字都来自合成数据，操作变量在训练数据里对质量几乎没有信号。2026-09-22 安装态上，负责人配好的付费大模型两次都被本地 ML 门挡住，一次都没被调用到。

所以本轮不是界面收敛，而是**把核心链从 ML 身上解下来、把导入还给"填数"这个本义、把出境内容逐项摆到操作者眼前**。事实底账见方案第 2 节。

---

## 2. 四轴状态规则（沿用 V6.7）

| 状态轴 | 含义 | 可用证据 | 不可替代它的证据 | 当前全局状态 |
|---|---|---|---|---|
| 仓库实现/测试 | 源码、迁移、测试、文档门通过 | exit 0、源码 diff、测试收据 | 方案文字、service 存在、夹具字段名 | 逐项推进 |
| 运行时可达 | Electron 真实编排且页面可完成旅程 | 安装态真机取证、`pageerror=[]` | 静态扫描、源码推导 | 逐项推进 |
| 现场验收 | 真实生产环境、真实批次、独立签字 | 现场证据、负责人签字 | `SYNTHETIC_DEMO`/`TEST_SEED` | `NO_FIELD_CONCLUSION` |
| 发布批准 | 签名产物、SBOM/provenance、完整发布门 | release evidence、Authenticode | 本地 build、未签名包 | No-Go |

`✅` 不自动改变其他三个状态轴：仓库门通过只落第一轴，**不得**据此宣称现场可用或可以发布。第三轴与第四轴的结论自 V6.3 起原样继承，本轮不外推。

**本轮特别强调**：凡涉及"不阻断""不再要求"的改动，完成门必须同时证明**仍然被挡住的东西还被挡住**（安全约束、权限、超域、出境泄露）。只证明"放行了"的收据不算数。

**状态图例**：⬜ 待领 ｜ 🔄 进行中（写明执行模型、推理强度、文件所有权）｜ ✅ 完成 ｜ ⏸ 挂起（写明原因）

---

## 3. 已拍板的裁定（2026-09-23）

| # | 裁定 | 推翻/收窄的原裁定 |
|---|---|---|
| R1 | 核心链不再依赖 ML；ML 只在该工艺有已上岗模型时调用，失败不阻断、如实标"未使用" | 在线链 ML 硬依赖（V5.7 M5 起的"ML 失败阻断外发与建议写入"） |
| R2 | 正式模式建任务不再以已确认生产批次为前置；批次事后关联，证据等级标在任务上 | **V6.0 F3** |
| R3 | 表头对应关系允许操作员点选确认、版本化、事后治理；字段定义、换算公式、安全限值仍只归管理员 | **V6.7 J7 的一部分**（裁定 23/27） |
| R4 | 「本地佐证」章与"复算建议效果"停用，直到本厂有干预数据并验证过方法；TrustScore、SHAP 可疑引用在无已上岗模型时不写不显 | **P2-2 本地裁判** |
| R5 | 脱敏预览逐项展示全部出境内容、默认展开；已批准策略覆盖项不要求逐项操作；预览与出境指纹绑定 | — （负责人新裁定） |
| R6 | ML 上岗必须凭本厂数据的按时间切分回测、赢过朴素基准；门槛数值待首批真实数据后由负责人拍板 | 随机 k 折指标不再作为上岗证据 |
| R7 | （2026-09-24）一次分析的外发确认合并成一次：首次发请求时展示完整出境清单并确认；后续各段请求若无新增本地标识/字段且策略未变，自动沿用该次确认，出现新增内容才再确认 | 收窄 C2 的"每次 HTTP 请求各确认一次" |
| R8 | （2026-09-24）ML 上岗资格门只在正式模式生效；研发模式放开，可调用已加载的任意模型（含随包合成模型）用于演示，但结果必须标明"研发/演示模型参考，未经本厂回测"，不得出现"已验证/已上岗"字样 | 收窄 A1 在研发模式下的资格门 |
| R9 | （2026-09-24）工艺包导入**不属于许可特性**：无许可证时不拦截导入。现行 `license-service.ts` 的 `isPackAuthorized()` 已按此执行（无有效许可证即放行）；许可证有效且列出 `authorized_packs` 时按清单限定范围，属授权范围管理，不是"无证即拦" | H2 待裁定项 |
| R10 | （2026-09-24，负责人授权按 Claude 推荐）D1 上岗门槛，在首个真实本厂模型的资格冻结入口一次性冻结，冻结前 fail-closed：`min_interval_coverage=0.75`（q10–q90 名义 80%，留 5 个百分点）；两个朴素基准（历史均值、上一实测值）技能分须 >0（代码已硬性要求）；`min_verified_labels_per_target=30`；`min_independent_batches=6`；`min_time_span_days=30`；`min_raw_material_domains=2`；`min_operating_domains=2`；`max_ood_rate=0.10`；`engineering_tolerance_by_target` 逐目标取该指标化验方法的重复性限 r，由工艺/化验负责人填报，**不预设数值** | D1 数值待定 |
| R11 | （2026-09-24，负责人授权按 Claude 推荐）Z1 真实外发边界：provider 限已配置的 DeepSeek-V4-Pro；最多 6 次分析，全程云端 HTTP 请求合计不超过 20 次；费用上限 50 元人民币（以供应商账单为准，接近即停）；只发送已批准策略全覆盖的内容，出现 C3 未覆盖项即不发；每次分析按 R7 逐项查看完整出境清单后确认；数据为 V6.7 FCC 验收用的合成报表，**Z1 结论只落运行时可达轴，不构成现场证据** | Z1 外发边界待定 |
| R12 | （2026-09-26，负责人裁定）**单机产品不设第二审批人**：工智策是单机软件，不论几人登录都不影响正常业务。撤除 S6 双人审批闸（`routing_config.require_outbound_approval`，审批人≠发起人，静默轮询 60 分钟）及 `outbound:approve/reject/getPending/listPending/listAudits` 通道、设置页「出站人工审批」开关与「外发人工审批」卡片。外发唯一一次人工确认是发送前 C2 逐请求完整预览（拒绝即零发送）；`outbound_security_audits` 仍作外发台账写入，批准人记 `system:auto-policy`、`approval_mode=operator_preview`。推翻 C2 行「四眼审批保持不变」 | 单人装机在线外发永久不可达（Z1 实测） |
| R13 | （2026-09-28，负责人裁定）**R12 推广到模型治理**：单机产品不设第二审批人——模型链上训练者本人可验证、评估资格、冻结门槛、登记验证记录、批准、激活，也可给自己授予模型验证类职责；每一步照样留审计并如实标「本人复核（单机，未经第二人）」，客观质量门（数据资格、时间外/批次外验证、OOD、工程精度、Shadow、区间覆盖率）不变。配置变更集与正式衡算模型的处置见 R14 | 单人装机模型永远停在候选、上岗链不可达（Z1 ML 普查实测） |
| R14 | （2026-09-29，负责人裁定）**配置变更集下线、只留修改记录；正式衡算按 R13 放开；随包不带模型**：① 配置变更集的起草 / 影响预览 / 提交 / 第二人批准 / 生效整套审核流程下线（单机第二人审核无意义）；直接编辑时同事务自动补记的修改记录（改前改后、谁、何时、递增配置版本号）保留——它是运行清单的配置版本锚、审计 90 天归档后唯一的长期修改史、图谱就绪度「修订历史」的计数源；原页面改为只读「配置修改记录」。② 正式衡算模型发起人本人可批准，如实标「本人复核（单机，未经第二人）」。③ 安装包不带随包模型与合成数据池（它们来自种子合成数据，按 R6/R1 永不上岗且契约已停用），装机即诚实零数据态。④ 资格评估改逐项表单。⑤ 机理发现只列当前工艺数据池内有数据的目标 / 输入并标样本数 | 变更集提交在单机永远卡「待复核」；正式衡算永不生效；随包合成模型被当成历史数据喂给机理发现（Z1 ML 普查） |
| R15 | （2026-09-29，负责人裁定「按建议」，见 [`简化与上手复审-Claude-20260929.md`](简化与上手复审-Claude-20260929.md) F2）**统计扰动不用于工艺参数，扰动字段的建议值按调整量还原**：工艺参数（layer3）命中统计扰动规则或无量纲化缺基准时回落可精确还原的默认仿射并记 `p1_refused`；原料/结果/产品层统计扰动按已记账的实际偏移还原（= 真实当前值 + 模型给出的调整量），旧行只有 `noise_sample` 的不还原；界面对工艺参数置灰 P1。出境量类边界（复审 F3）另待裁定 | 统计扰动字段的建议值留在扰动坐标、按 \|值\|×10% 加噪（502.9 ℃ 尺度约 25 ℃），且界面把 P1 推荐给温度/压力 |
| R16 | （2026-09-29，负责人裁定「全部改成单机版单人模式，不再使用多人审核机制，包括新建任务业务链」）**单机档管理员隐式具备全部业务职责**：`single_user` 档（默认）下管理员无需逐资源给自己授权，授权结果标 `single_user:implicit-admin` 随调用方审计落账；身份取库里真实角色，操作员、停用账号、策略表不允许的动作照旧拒绝；`controlled` 档保持逐项授权。任务链「提交审核 / 待审核 / 待审查」统一为「提交分析 / 待分析」 | R13/R14 撤了第二审批人，但唯一的管理员仍要为每个模型、每个批次手工给自己授职责、手打 `training:<收据号>` |
| R27 | （2026-09-30，负责人裁定「首次安装模型 API 不需要设置」）**首启向导不再配置大模型**：向导改为三步「许可证 → 工艺包 → 导入第一份数据」，全程不读、不写、不测任何大模型配置；大模型改为用时再配——开始分析时没有已启用模型，「选择发送方式」里在线直发不可选并给「前往模型配置」入口，也可离线导出；驾驶舱开工清单保留「配置大模型」一项 | S1-6 的「许可证→工艺包→大模型→导入」四步 |
| R28 | （2026-09-30，负责人「R22 两条同意，Q1–Q6 按你建议，开始 S3」）**S3 开工裁定**：① B 级训练准入由系统自动准入并审计；② 批次 / 稳态窗 / 化验配对有歧义的样本直接不进训练、不进待办；③ 按 [`S3-实现方案-20260930.md`](S3-实现方案-20260930.md) §9 建议：Q1 仓库门用参考值并标「参考值，未经化验室确认」、装机以化验室确认值为准；Q2 工程精度门沿用现有 ENGINEERING_TOLERANCE 判据形式、容差取 r；Q3 影子期每目标 ≥10 条且跨 ≥2 批次；Q4 自动退回 = 最近 10 条观测区间覆盖率 < 冻结门槛；Q5 数据接入三页只删前端写入口、IPC 留到 S5；Q6 受控档不跑编排器。方案由起草者（云端 Claude Opus 档）自审，负责人放行视同复核同意；S2 Windows 本机完整门仍欠 | R22 两条推论待过目、方案 §9 待裁定 |
| R29 | （2026-10-01，负责人「全部都按你建议来，你是这个系统的开发者，都按你的建议执行」）**按 Opus 建议执行并统一裁定**：① S4 方案 §9：Q1、Q2、Q4–Q9 按方案建议选项；**Q3 不推迟**——「建议区间只校一端」作为全类型安全缺陷立 H5 先修，S4 直接复用两端校验；② S3-b 两处偏离（系统账号 `role='operator'`、固定 id 900000001）接受；③ 新立 H5–H8（§5）；`test:v65-r6-field-artifact` 两层阻断归 H7；④ 执行分工：Sonnet 子代理实现、Claude Opus 复核，🔴 独立复核不得由实现者本人做；同一时刻只一个代理在仓库内改码或跑门（避免 73/74）；⑤ 所有工作在 main 上，Claude 可提交、不推送（推送由负责人）；仓库外临时产物放 `E:\CogniG-scratch\`；⑥ 仍须负责人 / 真人完成、Claude 不能替代：Z1 安装态全链、Z2 真人实测、C2 安装态截图、S1-9 真实大模型同题对比（需负责人的模型密钥与额度） | — |
| 保留 | A-01 L1 超域禁令保留，但只对已上岗模型生效；工艺为空不调 ML 保留 | 收窄，不推翻 |

---

## 4. 任务表

### 4.1 A 组 · 核心链解绑 ML（R1、R4）

| ID | 状态 | 优先级 | 任务 | 依赖 | 完成门 | 模型建议 |
|---|---|---:|---|---|---|---|
| **A1** | ✅ **第二轮复核通过**（2026-09-24 Claude Opus：RV1 全局约束恢复不阻断、RV4 契约漂移改 not_used 加管理员告警、RV5 研发模式放开并标演示；独立复跑完整 verify 落盘 exit 0；见 [`复核-第二轮-Claude-20260924.md`](复核-第二轮-Claude-20260924.md)）。原记录：Codex / GPT-6；文件所有权：在线外发服务、M5/J68 回归、标签注册与 V6.8 清单 | **P0** | **在线链 ML 解绑**。`external-model-call-service.ts:540` 起：只在工艺有已上岗模型时调用 `mlBridgeService.predict`（过渡口径：已激活且资格证据完成的注册模型，D1 落地后换成上岗口径）；无模型 / 超时 / 服务不可用 / 非 OOD 拒答（`ML_PREDICT_UNAVAILABLE`、`ML_PREDICT_TIMEOUT`、`ML_UQ_ABSTAIN`）一律不再 `stopForMissingDecisionEvidence`，证据 `ml_status=not_used` 并带原因码；第一道规则 `checkMLOutput` 在不用 ML 时记"不适用"而非"通过"；`:1060` 的 `_degradations` 不得因"未使用 ML"加项，否则 `:1147` 仍会 `PRODUCTION_PIPELINE_DEGRADED`。**保留**：工艺为空不调 ML；已上岗模型判 OOD 仍走 A-01 L1；输入/图谱全局规则违规并入分析证据并驱动 hybrid 升级，不单独阻断 provider；全局规则不确定或执行异常仍 fail-closed；第二道建议值安全规则继续 fail-closed | — | 新门：①正式模式、该工艺无已上岗模型 → 进入外发审批，证据 `not_used`；②已上岗模型超时/非 OOD 拒答 → 不阻断、带原因；③已上岗模型 OOD → 仍 `PRODUCTION_OOD_RECOMMENDATION_BLOCKED`；④全局规则 warn/block 违规都进入决策证据并抵达 provider；`determinate=false` / 执行异常仍在 HTTP 前阻断；⑤工艺为空不调用 ML；⑥第二道建议值规则违规或执行异常均不得保存建议。反例：把 `not_used` 写成 `passed` → 红；恢复无模型分支的 stop → 红；恢复全局违规即阻断 → M5 warn-provider 断言红。`test/v57-m5-decision-evidence.js` 等守旧行为断言升级为守新能力，不删。RV1/RV3/RV5/RV4 定向回归及复核修正后的完整门均已 exit 0（见§8） | Codex 自审 |
| **A2** | ✅（Codex / GPT-6；推理强度本会话未暴露；负责人明确授权跳过 Opus 复核；已由 Codex 自审；文件所有权：CDP 导出 ML 可选语义、离线接收证据契约、直连/离线 parity 回归、本清单） | **P0** | **离线链同口径 + 证据标签如实**。`src/main/ipc/task.ts`：佐证器停用后不再参与放行；离线原因码只说明实际通过的 Hash 与规则门；`cdp-export-service` 对缺省 ML 的处理与 A1 一致，且输入全局规则违规与直连同样作为分析证据、不单独阻断 | A1、A4 | 同一任务走直连与离线，证据状态、原因码、可否进专家决策逐字段一致（对齐 V6.7 J58 的"结果须与直连一致"）；反例：离线证据里出现 `CORROBORATED` 而佐证器未运行 → 红；完整 `npm run verify` exit 0 | Opus ⚠ |
| **A3** | ✅（Codex / GPT-6；推理强度本会话未暴露；负责人明确授权跳过 Opus 复核；已完成自审；文件所有权：N1 联判服务、候选准入回归、三层披露模型标签、N1 规格） | **P1** | **生产证据门的模型维**。`production-evidence-gate-service.ts`（N1 七维联判）：无历史模型引用明确落为 `NOT_USED`，不作为模型未通过而阻断；`MODEL_NOT_USED` 封顶 `CONDITIONAL`，决策页显示「本次未使用历史模型参考」，原因留在 L3；`N1-v2` 标记新语义 | A1 | N1 全绿夹具仍最多 `CONDITIONAL`，候选可进入专家决策；`SUSPENDED/RETIRED` 仍短路 `BLOCKED`；正式快照无引用写 `NOT_USED`；完整 verify exit 0 | Opus ⚠ |
| **A4** | ✅（Codex / GPT-6；推理强度本会话未暴露；负责人明确授权自行复核并跳过 Opus；已完成自审；文件所有权：直连/离线佐证调用、决策中心佐证徽章与 TrustScore/SHAP 写入及聚合、A4 回归、本清单） | **P1** | **撤「本地佐证」章与无据权威信号**。停用 `recommendation-verifier` 反事实复算（直连 `external-model-call-service.ts`、离线 `task.ts`）；决策中心移除佐证章及 SHAP/验证提示；无 ML 预测时不写 TrustScore、SHAP 可疑引用或聚合分值；核实 `verdictToScore` 的下游聚合不把"未运行"当任何分值 | — | 通过：直连/离线回归将 verifier 桩成调用即抛错并断言 0 次调用；无 ML 任务不产生 verdict、TrustScore、SHAP、聚合写入；合格 ML 任务仍保留模型自身证据，verdict 未运行不计分；决策中心不再引用佐证/SHAP/verdict 字段；完整 `npm run verify` exit 0 | Sonnet ⚠（负责人已授权 Codex 自审） |
| **A5** | ✅（Codex / GPT-6；推理强度本会话未暴露；依赖 A1 已完成；负责人本轮明确授权自审并跳过 Opus；已由 Codex 自审；文件所有权：共享三层披露组件、决策中心/任务中心/复盘页、ML 原因标签与英文词条、A5 回归和三页截图、本清单） | **P1** | **结果如实表达**。分析结果 L1/L2 写明"本次未使用历史模型参考（原因：…）"，原因码只进 L3；决策中心、任务中心、复盘页同口径；i18n 同步 | A1 | 三页取证截图 + 文案扫描；契约 §一.8 三层披露不破 | Sonnet |

### 4.2 B 组 · 导入回本义（R2、R3）

| ID | 状态 | 优先级 | 任务 | 依赖 | 完成门 | 模型建议 |
|---|---|---:|---|---|---|---|
| **B1** | ✅ **第二轮复核通过**（2026-09-24：证据依据按实际值现算；入口改名「新建任务（导入或录入数据）」）。原记录：Codex / GPT-6；无数据库迁移；文件所有权：`task-repository.ts`、`ipc/task.ts`、`page-task-center.js`、任务创建回归与本清单 | **P0** | **正式模式建任务不再以批次为前置**。`task-repository.ts` 的"PRODUCTION 必须绑定已确认批次"改为：任务必须有工艺；证据依据按当前非空值血缘现算（文件来源 / 批次确认 / 手工录入 / 混合；保留 `analysis_tasks.evidence_status` 供 B4 内部批次对齐，不将其当 UI 来源事实）；`page-task-center.js` 的死胡同提示换成"从文件建任务"入口；复核 J85 的 `confirmWindows('task')` 无批次 fail-closed 是否仍成立 | — | 不需迁移：保留既有 nullable `analysis_tasks.evidence_status`；正式模式无批次、有授权且已登记的工艺可建；详情按当前非空值血缘展示文件/批次/手工/混合，无值时显示暂无来源；无工艺/无授权/未登记工艺 → 拒；批次路径行为不变；J85 无唯一已确认批次仍拒绝 | Opus 🔴 |
| **B2** | ✅ **第二轮复核通过并补齐**（2026-09-24：Codex 完成手工血缘与当前值比对；Claude Opus 补齐化验写任务、历史库回填两条写值路径的来源血缘，见 §8「RV2 补」）。原记录：Codex / GPT-6；文件所有权：文件导入与时序窗任务服务、快照发布、任务值编辑器与证据抽屉、v101、B2 回归和本清单 | **P0** | **从文件建任务 / 在任务内导入文件，逐值留血缘**。时序文件：以文件时间范围（或人选范围）为窗，复用 `historianImportService.fillTaskFromWindowStats` 与其派生血缘回调；报表文件：`template:importTaskData`（`system.ts:417`）写值时补血缘（文件哈希、工作表/行/列、导入人、时间、单位换算）；`autopublishEvidenceSnapshot` 目前要求 `batch_id`（`evidence-snapshot-autopublish.ts:47`），补文件来源锚点并保持同事务发布；三张任务值表列名不同（契约 §三.5） | B1 | 文件来源任务的每个值都能下钻到文件与位置；证据快照同事务发布；反例：删掉血缘写入 → 快照阻断并指名字段；`template:importTaskData` 不再存在无血缘写值路径 | Opus ⚠ |
| **B3** | ✅ **装机复验发现缺陷后补齐**（2026-09-25 Claude Opus：真实位号表头 31 列全阻断→按工艺字段排序候选 + 不导入此列 + 未登记单位原样导入 + 切页保留进度；v105；见 §8「B3 补」）。原记录：（Codex / GPT-6；推理强度本会话未暴露；负责人明确授权 Codex 自审、跳过 Opus；自审及回归通过；文件所有权：自动映射决策与单位候选、操作员导入面板、操作员专用映射服务与 IPC/preload、管理员映射撤销和来源治理高级面板、v102、B3 回归与本清单） | **P1** | **表头对应"一次确认、自动复用"**。首次出现的表头：`automatic-mapping-decision-service` 给候选，操作员逐列点选；确认时同事务写来源档案 + 映射修订（`source-profile-service`、`mapping-revision-service`），署名操作员、全量审计；同指纹下一份零询问，指纹变化只问变化列；量纲与字段字典规范单位不一致 → 必须选换算或停下；管理员可在高级工具撤销，撤销标记受影响回执与任务。**操作员仍不能**新建字段定义、改换算公式、改安全限值（服务端 ACL） | — | 首份文件：只问表头与单位，无"登记来源档案/发布映射"步骤；第二份同格式：零询问；反例：操作员调用新建字段 IPC → 服务端拒；撤掉自动复用 → 红在"第二份零询问" | Opus 🔴（权限边界变更） |
| **B4** | ✅（Codex / GPT-6；推理强度本会话未暴露；负责人明确授权 Codex 自审、跳过 Opus；自审及回归通过；文件所有权：时序文件任务创建后的批次对齐服务、稳态窗/任务批次关联审计与异常待办、服务端只读 IPC/preload 与数据网关待办展示、v103、B4 回归与本清单） | **P1** | **生产批次事后关联**。文件来源任务建好后，后台按时间窗/原料批尝试关联批次（`task-batch-alignment-service`，不复用仅负责化验时滞建议的 `batch-alignment-service`）；唯一且置信 → 关联并升级证据依据；歧义 → 进数据工程待办，不打断操作员、不静默选最近一个；批次装配链整体保留，服务 ML 训练配对 | B1、B2 | 唯一候选自动关联并审计；多候选不自动选；无候选任务照常可分析 | Sonnet ⚠ |
| **B5** | ✅（Codex / GPT-6；推理强度本会话未暴露；负责人明确授权 Codex 自审、跳过 Opus；自审及回归通过；文件所有权：导入完成页恢复与任务入口、导入回执到任务的服务端幂等关联、普通时序区间任务血缘/快照、preload/IPC、B5 回归与本清单） | **P1** | **导入完成直接进任务**。操作员导入面板完成页（`operator-import-panel.js:687` `_confirmImport`、`:726` `_confirmFacts`）提供"用这份数据建任务 / 补进已有任务"，任务名、工艺、默认负责人自动带入，只问分析目的；兑现 E1 的按钮承诺 | B2、E1 | 导入到建任务同一页完成、零跳转；退出重进可续；重复点击幂等 | Sonnet |
| **B6** | ✅（Codex / GPT-6；推理强度本会话未暴露；负责人明确授权 Codex 自审、跳过 Opus；自审及回归通过；文件所有权：`recommendation-effectiveness-service.ts`、反馈 IPC/preload、反馈中心预填交互、B6 回归与本清单） | **P2** | **反馈由后续数据预填**。决策执行后，后续导入的时序/化验按时间窗回填反馈草稿的实际执行值与观察值（`recommendation-effectiveness-service.ts`、`page-feedback-center.js`）；缺化验保持待补；**预测值绝不写进观察值** | B2 | 晚到化验可补全；反例：用预测值填观察值 → 红 | Sonnet ⚠ |

### 4.3 C 组 · 脱敏逐项可见、出境一致（R5）

| ID | 状态 | 优先级 | 任务 | 依赖 | 完成门 | 模型建议 |
|---|---|---:|---|---|---|---|
| **C1** | ✅ **仓库轴**（2026-10-02，R29 批量收口：负责人授权 Codex 自审（R 原授权）；仓库实现与反例门完成，本机完整门已满足；X7 安装态复验并入 Z1；运行时 / 现场 / 发布轴不外推）；原记录：Codex / GPT-6；负责人授权自行定方案、自审并跳过 Opus；仓库实现与反例门已完成，模拟轮直连/CDP 泄漏反例通过；当前包 X7 安装态复验待现场；文件所有权：共享出境标识投影、直连/CDP 最终载荷门、C1 泄漏反例回归与本清单 | **P0** | **堵出境残留泄露**。安装态 X7 两条失败（V6.7 收据 `12-gate8-x7-x8-cdp-payload.json`）：`.cdp` 包内设备/区域/工段标识明文 28 个、字段码非 `F_` 代号 26 个；同时**逐项核实直连出境内容**是否同样泄露（J58 对齐后两条路同管线，须证明而不是推断） | — | 新门：枚举本地全部标识（区域/工段/设备/物料/产品的编码与名称、字段码、位号），断言直连与离线出境内容零命中；反例：恢复任一明文 → 红并指名该条；安装态复跑 X7 两条通过 | Codex 自审（负责人授权） |
| **C2** | 🔄 **RV3 复核通过，仅待安装态截图**（2026-09-24：R7 一次操作员确认，后续请求按地址/策略/出境清单自动沿用并审计，策略中途变化阻断；仓库轴成立，安装态截图随 Z1）。原记录：Codex / GPT-6；文件所有权：外发预览构建/IPC/preload、发送指纹核验、`page-task-center.js` 完整清单 UI、分析内确认绑定、C2/C4 回归与本清单 | **P0** | **预览所见即出境所得 + 一次确认**。模型/路由为选择项，不弹单独字段级预览确认；系统构造首个真实云端请求后才显示完整实际出境请求，默认展开正文、标识/字段映射、策略、请求头与本地上下文；操作员确认一次后，后续云端请求每次重做泄漏扫描和策略覆盖检查，仅在目的地址、策略版本一致且所有标识/字段别名已批准时自动沿用并写 `OUTBOUND_PREVIEW_AUTO_BOUND`。新增别名须重新预览并单独标出；策略中途变化阻断；目的地址变化重新预览；拒绝零发送。四眼审批已按 R12 撤除（单机产品不设第二审批人），本地 provider 不变 | C1 | 两段式/工具轮：首个云请求确认一次，其余合规请求均有自动沿用审计；新增字段别名 → 二次预览标出、拒绝零发送；策略变化阻断；地址变化重新预览；完整出境清单默认展开；C2/C4 定向门通过，当前包安装态截图待 Z1 | Codex 自审（负责人授权） |
| **C3** | ✅（Codex / GPT-6；仓库策略覆盖/未覆盖分支及发送 fail-closed 回归通过；安装态纳入 Z1） | **P1** | **策略覆盖项不要求逐项操作**。已批准策略覆盖的项目只展示不要求点选；策略未覆盖的项目（新字段、未分级标识）停下并写明由哪个岗位处理，处理前不能发送 | C2 | 全覆盖任务：操作员零逐项点选即可确认；有未覆盖项：发送按钮不可用且指名处理岗位 | Sonnet ⚠ |
| **C4** | ✅（Codex / GPT-6；负责人授权自审并跳过 Opus；历史审批仅在正文/路由/请求头/策略四类指纹完全相同时显示一致，变化始终重新预览；反例门通过） | **P2** | **重试与重发也看得到**。`retryCallModelDirect`（`page-task-center.js:1249`）：策略版本或内容指纹变过 → 重新预览；未变 → 显示"与上次确认的预览一致"并可一键展开 | C2 | 反例：两次发送之间改脱敏策略 → 重试必须重新预览 | Sonnet |

### 4.4 D 组 · 模型凭本厂证据上岗（R6）

| ID | 状态 | 优先级 | 任务 | 依赖 | 完成门 | 模型建议 |
|---|---|---:|---|---|---|---|
| **D1** | ✅ **仓库轴**（2026-10-02，R29 批量收口：负责人授权自审；仓库实现与完整验证已过。「负责人冻结的上岗数值」按 R29 由 Opus 定为 R10 默认门槛（已由 S3-b 登记于 ml_engine_threshold_registrations 的默认值：覆盖率 0.75、每目标已核验标签 30、独立批次 6、跨度 30 天、原料域 2、工况域 2、OOD ≤0.10）；真实本厂基线属现场轴；运行时 / 现场 / 发布轴不外推）；原记录：Codex / GPT-6；负责人明确授权自审并跳过 Opus；时间/批次隔离回测、历史均值与上一值双基准、冻结区间覆盖门及资格接线已实现且完整验证通过；本轮合成回测 7/7；真实本厂基线与负责人冻结的上岗数值待证；文件所有权：ML 训练引擎、资格评估与模型卡、D1 回归、A1 生产资格接线、本清单 | **P1** | **上岗口径**。模型参与任务的前提：本厂真实来源数据训练（非证据来源一律排除，口径与 `model-qualification-service.ts:305` 一致）；**按时间切分回测**（前段训练、后段预测，适用时按批次分组）；赢过朴素基准（历史均值、上一值）；区间覆盖率达标；回测结果进资格证据并可在界面查看。随机 k 折只作工程参考，不作上岗证据。门槛数值**不预设**，首批真实数据出基线后由负责人拍板 | H1 | 反例：合成来源数据训练的模型 → 不可上岗；随机 k 折高分、时间切分输给基准 → 不可上岗；A1 过渡口径切换为本口径 | Opus ⚠ |
| **D2** | ✅ **仓库轴**（2026-10-02，R29 批量收口：负责人授权自审；完整 verify 已过；P0-1b 干净安装态复验并入 Z1；运行时 / 现场 / 发布轴不外推）；原记录：Codex / GPT-6；负责人授权自行定方案、自审并跳过 Opus；仓库资格门、predict 双底层门及合成来源披露回归已通过，仿真轮 6/6；完整 `npm run verify` exit 0（日志见 §8）；P0-1b 干净安装态复验待现场；文件所有权：统一 ML 资格过滤、`mlBridgeService.predict` 底层阻断、合成来源披露与孤儿模型反例门、本清单 | **P1** | **随包模型不得对真实客户上岗**。随包模型训练数据为合成（方案 2.1）；V6.7 J81 只在 `ml:trainStatus` 一处压制显示，服务层 `predict` 路径未设防。在信任清单标明合成来源；A1 的"只调已上岗模型"须对随包模型结构性生效；补 V6.7 验收欠账 P0-1b（孤儿模型场景） | A1 | 装机：空库、真实针状焦工艺、随包模型在场、本机零训练 → 任务分析不调用 `predict`；信任清单可读出来源标记 | Opus ⚠ |
| **D3** | ✅ **仓库轴**（2026-10-02，R29 批量收口：仓库实现与完整 verify 已过；三态截图与安装态数据对照并入 Z1；运行时 / 现场 / 发布轴不外推）；原记录：Codex / GPT-6；状态 IPC、ML 状态区及三态数据契约已实现，隔离库三态仿真通过；本轮 UI 冒烟覆盖双语 26 页但未生成三态截图；D1 门槛未冻结时如实显示未定；完整 `npm run verify` exit 0（日志见 §8）；安装态截图及数据侧对照待现场；文件所有权：readiness service/IPC/preload、ML 监控页、i18n、D3 回归与本清单 | **P1** | **冷启动期如实告知**。ML 状态区显示"本厂数据积累中：已有 N 条真实'工况＋化验'配对；上岗回测至少需要 M 条、覆盖 K 个批次；在此之前分析依据是规则和工艺知识"。N 取 `ml-readiness-service` 现有计数，M/K 取 D1 冻结门槛 | D1 | 三种状态（零数据 / 积累中 / 已上岗）各有截图与数据侧对照 | Sonnet |
| **D4** | ✅（Codex / GPT-6；负责人授权自审并跳过 Opus；重启准入规格已落档，直连/离线退役调用与 renderer 复活反例门通过） | **P2** | **"复算建议效果"的重新启用条件**。写成规格：需要本厂真实的"调整前后"记录（来自执行反馈）、可比工况、方法在这批数据上的验证结果；未满足时保持 A4 停用，并立门防止被悄悄恢复 | D1 | 规格落档 + 门：停用状态下调用即红 | Opus |
| **D5** | ✅（Codex / GPT-6；已新增可复跑安装包侧车测量脚本，并在本机已安装 1.1.5 包实测；原始收据、哈希、机器参数与限制已记入 `CURRENT_BASELINE.md` 和 `取证/D5-ML效率-2026-09-23T17-19-36-192Z.json`） | **P2** | **ML 效率首次实测**。在安装态上测预测时延（p50/p95）、训练耗时、侧车内存，记入 `CURRENT_BASELINE`；负责人问的"效率"此前从未测过 | — | 测量脚本 + 安装态收据；只陈述测得值，不外推 | Sonnet |

### 4.5 E 组 · 即办缺陷（与方向无关，可立即并行）

| ID | 状态 | 优先级 | 任务 | 依赖 | 完成门 | 模型建议 |
|---|---|---:|---|---|---|---|
| **E1** | ✅ | **P1** | **「确认生成任务」按钮不建任务**。`operator-import-panel.js:472`、`:473`、`:490`、`:521` 写"确认生成任务"，`_confirmImport()`（`:687`）与 `_confirmFacts()`（`:726`）只导入不建任务。先把文案改成兑现得了的「确认导入」，B5 接通后再换成真实建任务 | — | 文案扫描：导入面板不再出现未兑现的"生成任务"；i18n 同步 | Haiku |
| **E2** | ✅（Codex / GPT-6；推理强度本会话未暴露；由 Codex 自验；文件所有权：首启向导工艺包发现/选择/导入、配套演示数据适配、E2 回归、本清单） | **P1** | **首启向导硬编码 `needle_coke`**。`onboarding-wizard.js` 只找单一工艺码，找不到时静默；装 FCC 等其他工艺包的客户向导整体失效。改为列出随包工艺包由人选择，找不到时明确提示 | — | 只有 FCC 包的装机 → 向导显示 FCC；源码扫描：向导不含工艺编码字面量 | Sonnet |
| **E3** | ✅（Codex / GPT-6；推理强度本会话未暴露；由 Codex 自验；文件所有权：决策中心与反馈中心值口径文案、i18n、E3 文案回归、本清单） | **P3** | **值口径文案统一**。决策中心审核输入显示“拟批准值”，批准后的任务/建议详情显示“批准值”；执行反馈区分“实际执行值”和“观察结果” | — | 文案扫描 + i18n | Haiku |
| **E4** | ✅（Codex / GPT-6；推理强度本会话未暴露；负责人明确授权 Codex 自验、跳过 Opus 复核；已完成自审；文件所有权：graph readiness 合同与服务、图谱页面/i18n、W4 就绪度回归、本清单） | **P2** | **图谱就绪总状态展示口径**。总状态拆为"基础就绪"（拓扑/测点/质量/外发）与"高级能力成熟度"（模型覆盖/衡算/版本历史）；不得因没有模型就把基础就绪显示为阻断 | — | 无模型夹具：基础就绪不因模型覆盖显示阻断 | Sonnet |

### 4.6 Z 组 · 立项与收口

| ID | 状态 | 优先级 | 任务 | 依赖 | 完成门 | 模型建议 |
|---|---|---:|---|---|---|---|
| **Z0** | ✅ | P0 | **V6.8 立项与切线**：新建本清单与方案；`CURRENT_BASELINE` 活跃状态源、`CLAUDE.md`、`AGENTS.md` 切到 V6.8；9-22 评审文件注明被取代的判断 | — | `test:docs-truth`、`test:doc-links` 落盘 exit 0（见 §7） | Opus |
| **Z1** | 🔄（Codex / GPT-6；已完成测试夹具组合仿真及同 profile Electron 重启草稿保留仿真；真实安装包、报表与 provider 证据仍待；文件所有权：仿真收据与本清单） | **P0** | **安装态全链复验（新口径）**。正式模式空库 → 工艺包 → 首份真实常用报表 → 建任务 → 逐项出境清单确认 → 真实大模型调用（**须负责人事先确认出境清单、调用次数与费用上限**）→ 专家决策 → 执行反馈。按方案第 9 节**实测记录**判断次数（三类）、跳转次数、重复填写次数、操作耗时（与模型等待分开） | A1–A5、B1–B5、C1–C3、E1、E2 | 方案第 9 节六条功能判据逐条三侧证据；实测数据交负责人定门槛；只落第二轴 | Opus |
| **Z2** | 🔄（Codex / GPT-6；五类脚本化角色情景按隔离回归作仿真映射，非真人实测；文件所有权：仿真收据与本清单） | **P1** | **未参与开发人员实测**。至少五名目标岗位人员，同一套已确认配置，独立完成正常导入、异常补齐、中断恢复、理解结果、执行反馈；记录独立完成率、需要解释的概念、返工、误把建议当指令的次数 | Z1 | 负责人组织；记录落档；不据此外推现场结论 | 负责人 + Opus 记录 |


---

### 4.7 S 组 · 单机傻瓜化（2026-09-29 立项；方案 [`单机傻瓜化改造方案-20260929.md`](单机傻瓜化改造方案-20260929.md)）

> **S3 实现方案草案已交**（2026-09-30）：[`S3-实现方案-20260930.md`](S3-实现方案-20260930.md)。S3-1…S3-7 仍为 ⬜：动代码前须负责人过目 R22 两条推论与方案 §9 待裁定、方案经 Opus 复核同意、S2 在 Windows 本机补齐完整门。

负责人 2026-09-29 裁定 R17–R26 见方案 §1（R17 无本厂数据一句话；R18 研究功能不设前端入口；R19 客户只有正式模式；R20 许可证必需、提示用人话；R21 工程容差由工艺包预置；R22 数据引擎全自动；R23 提示词保留编辑入口并版本化出厂模板；R24 放大推演以大模型＋机理校核为主；R25 功能清单分类生效；R26 规则与边界按参数合并展示、数据不迁移）。执行分工：Opus 定方案与复核，Sonnet 实现；🔴 项须先交实现方案经 Opus 复核同意后再实施。顺序 S0→S1→S2→S3→S4→S5→S6，每批结束停下汇报，负责人提交合并后再开下一批。风险对策见方案 §10。

| ID | 状态 | 优先级 | 任务 | 依赖 | 完成门 | 模型建议 |
|---|---|---:|---|---|---|---|
| **S0-1** | ✅ **仓库轴收口**（2026-10-01，R29）：云端第三轮 Opus 复核通过（仓库轴，见 [`复核-第三轮-Claude-20260930.md`](复核-第三轮-Claude-20260930.md)）＋ 负责人 Windows 本机完整 `npm run verify` exit 0（1658 s）与 `npm run test:ui` exit 0（见 §8「S3-6 复核修复」收据）；只落第一轴，运行时 / 现场 / 发布轴不外推；原记录：**2026-09-30 云端第三轮 Opus 复核通过（仓库轴），见 [`复核-第三轮-Claude-20260930.md`](复核-第三轮-Claude-20260930.md)；仍待 Windows 本机完整 verify + test:ui exit 0 方可 ✅**。原记录：Claude Sonnet 5.5，推理强度低；2026-09-29；文件所有权：补丁 0002 涉及的全部源码/测试/`package.json`/`en.js`、`docs/V6.8/list.md`、复审文档、`test/domains/two-stage-dimensionless.js`、删除补丁中转件；实施完毕，定向门/反例/test:ui 已 exit 0，完整 `npm run verify` 因容器环境不可能 exit 0，待负责人 Windows 本机补跑；待 Opus 复核，记录见 §8「S0-1」 | **P0** | **合入 R15/R16**：`git am` 补丁 0001/0002，清理补丁中转件，改写云端记录为本地实测 | — | 方案 §3 S0-1；完整 verify + test:ui exit 0 | Sonnet ⚠ |
| **S0-2** | ✅（2026-09-29 云端 Claude，本方案分支；A 级文档） | **P0** | **云端分支协作规则**：CLAUDE.md / AGENTS.md / 契约 §四.6 加「云端只推 `claude/` 分支、main 由负责人合并、须经本地完整门」 | — | `test:docs-truth` exit 0 | Opus |
| **S0-3** | ✅ **仓库轴收口**（2026-10-01，R29）：云端第三轮 Opus 复核通过（仓库轴，见 [`复核-第三轮-Claude-20260930.md`](复核-第三轮-Claude-20260930.md)）＋ 负责人 Windows 本机完整 `npm run verify` exit 0（1658 s）与 `npm run test:ui` exit 0（见 §8「S3-6 复核修复」收据）；只落第一轴，运行时 / 现场 / 发布轴不外推；原记录：**2026-09-30 云端第三轮 Opus 复核通过（仓库轴），见 [`复核-第三轮-Claude-20260930.md`](复核-第三轮-Claude-20260930.md)；仍待 Windows 本机完整 verify + test:ui exit 0 方可 ✅**。原记录：Claude Sonnet 5.5，推理强度低；2026-09-29；文件所有权：`src/services/dpo-judge-service.ts`、`src/services/llm-extract-service.ts`、`src/main/ipc/llm-extract.ts`、`page-task-data-editor.js` 粘贴日志段、`en.js`、新增两道门与 `package.json` 接线、`docs/V6.8/list.md`；实施完毕，新门/反例/test:ui 已 exit 0，完整 verify 同上待 Windows 本机；待 Opus 复核，记录见 §8「S0-3」，含待裁定 ③④⑤ 三项 | **P0** | **封堵两条出境旁路**：DPO 评判与日志抽取的云端路径服务端拒绝，只留本地模型；出站调用点白名单门 | — | 方案 §3 S0-3 | Sonnet ⚠ |
| **S1-1** | ✅ **仓库轴**（2026-10-02，R29 批量收口：无 ⚠/🔴 门槛，按完成门自验；欠项「Windows 本机完整门」已由本机完整 verify / test:ui exit 0 满足；运行时 / 现场 / 发布轴不外推）；原记录：Claude Sonnet 5.5，推理强度低；2026-09-29；文件所有权与改动见 §8「S1」；实施完毕，本批门已 exit 0，完整 verify 待 Windows 本机 | **P1** | **导入确认页只显示一份确认表**；唯一单位自动选中（复审 F10） | S0-1 | 方案 §4 S1-1 | Sonnet |
| **S1-2** | ✅ **仓库轴收口**（2026-10-01，R29）：云端第三轮 Opus 复核通过（仓库轴，见 [`复核-第三轮-Claude-20260930.md`](复核-第三轮-Claude-20260930.md)）＋ 负责人 Windows 本机完整 `npm run verify` exit 0（1658 s）与 `npm run test:ui` exit 0（见 §8「S3-6 复核修复」收据）；只落第一轴，运行时 / 现场 / 发布轴不外推；原记录：**2026-09-30 云端第三轮 Opus 复核通过（仓库轴），见 [`复核-第三轮-Claude-20260930.md`](复核-第三轮-Claude-20260930.md)；仍待 Windows 本机完整 verify + test:ui exit 0 方可 ✅**。原记录：Claude Sonnet 5.5，推理强度低；2026-09-29；文件所有权与改动见 §8「S1」；实施完毕，本批门已 exit 0，完整 verify 待 Windows 本机；⚠ 待 Opus 复核设计取舍与反例 | **P0** | **「开始分析」统一入口**：交接结果卡、任务列表、编辑器共用；策略预览仅在未覆盖/首次/主动时出现；C2 仍是唯一必经确认（复审 F6） | S0-1 | 方案 §4 S1-2 四条 + 反例 | Sonnet ⚠ |
| **S1-3** | ✅ **仓库轴**（2026-10-02，R29 批量收口：同上；运行时 / 现场 / 发布轴不外推）；原记录：Claude Sonnet 5.5，推理强度低；2026-09-29；文件所有权与改动见 §8「S1」；实施完毕，本批门已 exit 0，完整 verify 待 Windows 本机 | **P1** | **多模型默认只勾默认模型** | S0-1 | 方案 §4 S1-3 | Sonnet |
| **S1-4** | ✅ **仓库轴收口**（2026-10-01，R29）：云端第三轮 Opus 复核通过（仓库轴，见 [`复核-第三轮-Claude-20260930.md`](复核-第三轮-Claude-20260930.md)）＋ 负责人 Windows 本机完整 `npm run verify` exit 0（1658 s）与 `npm run test:ui` exit 0（见 §8「S3-6 复核修复」收据）；只落第一轴，运行时 / 现场 / 发布轴不外推；原记录：**2026-09-30 云端第三轮 Opus 复核通过（仓库轴），见 [`复核-第三轮-Claude-20260930.md`](复核-第三轮-Claude-20260930.md)；仍待 Windows 本机完整 verify + test:ui exit 0 方可 ✅**。原记录：Claude Sonnet 5.5，推理强度低；2026-09-29；文件所有权与改动见 §8「S1」；实施完毕，本批门已 exit 0，完整 verify 待 Windows 本机；⚠ 待 Opus 复核设计取舍与反例 | **P1** | **C2 外发预览倒计时与延长**（+10 分钟、累计 ≤60 分钟、超时零发送） | S0-1 | 方案 §4 S1-4 | Sonnet ⚠ |
| **S1-5** | ✅ **仓库轴**（2026-10-02，R29 批量收口：同上；运行时 / 现场 / 发布轴不外推）；原记录：Claude Sonnet 5.5，推理强度低；2026-09-29；文件所有权与改动见 §8「S1」；实施完毕，本批门已 exit 0，完整 verify 待 Windows 本机 | **P2** | **任务中心「全部阶段」+ 所在页跳转；决策阶段可克隆**（复审 F12） | S0-1 | 方案 §4 S1-5 | Sonnet |
| **S1-6** | ✅ **仓库轴**（2026-10-02，R29 批量收口：同上（含 R27 三步向导）；运行时 / 现场 / 发布轴不外推）；原记录：**R27 修订（2026-09-30 云端）：向导改三步、去掉大模型一步，见 §8「R27」**。原记录：Claude Sonnet 5.5，推理强度低；2026-09-29；文件所有权与改动见 §8「S1」；实施完毕，本批门已 exit 0，完整 verify 待 Windows 本机 | **P1** | **首启向导「许可证→工艺包→大模型→导入」+ 驾驶舱开工清单**（R19/R20，复审 F13） | S0-1 | 方案 §4 S1-6 | Sonnet |
| **S1-7** | ✅ **仓库轴**（2026-10-02，R29 批量收口：同上；运行时 / 现场 / 发布轴不外推）；原记录：Claude Sonnet 5.5，推理强度低；2026-09-29；文件所有权与改动见 §8「S1」；实施完毕，本批门已 exit 0，完整 verify 待 Windows 本机 | **P1** | **图谱人话与减负**：许可证提示人话、删退役管理、工厂日历挪设置、加节点改下拉、去 layer/内部码/裸 JSON（R20） | S0-1 | 方案 §4 S1-7 | Sonnet |
| **S1-8** | ✅ **仓库轴**（2026-10-02，R29 批量收口：同上；运行时 / 现场 / 发布轴不外推）；原记录：Claude Sonnet 5.5，推理强度低；2026-09-29；文件所有权与改动见 §8「S1」；实施完毕，本批门已 exit 0，完整 verify 待 Windows 本机 | **P1** | **「本次无本厂历史数据支撑」**统一披露口径（R17） | S0-1 | 方案 §4 S1-8 | Sonnet |
| **S1-9** | 🔄（**2026-09-30 云端第三轮 Opus 复核通过（仓库轴），见 [`复核-第三轮-Claude-20260930.md`](复核-第三轮-Claude-20260930.md)；仍待 Windows 本机完整 verify + test:ui exit 0 方可 ✅**。原记录：Claude Sonnet 5.5，推理强度低；2026-09-29；文件所有权与改动见 §8「S1」；实施完毕，本批门已 exit 0，完整 verify 待 Windows 本机；⚠ 待 Opus 复核设计取舍与反例） | **P0** | **提示词出厂模板改写（机理为主、ML 有则引用）与版本化升级、恢复出厂**（R23） | S0-1 | 方案 §4 S1-9；负责人真实大模型新旧对比 | Sonnet ⚠ |
| **S2-1** | ✅ **仓库轴**（2026-10-02，R29 批量收口：同上；运行时 / 现场 / 发布轴不外推）；原记录：**2026-09-30 云端收尾：新门复跑通过、变异反例落盘、展开链相对 S1 基线无新增失败（见 §8「S2 收尾」）；仍待 Windows 本机完整 verify + test:ui exit 0**。原记录：Claude Sonnet 5.5，推理强度低；2026-09-29；文件所有权：`app.js` 流程条、`page-task-data-editor.js` 三步向导默认、`onboarding-wizard.js` 说法、`en.js`、新增 `test/v68-s2-*`、本清单 | **P1** | **流程条与三步向导对所有人**，阶段按 V6.8 旅程，覆盖失败/离线态（复审 F4） | S1 | 方案 §5 S2-1 | Sonnet |
| **S2-2** | ✅ **仓库轴**（2026-10-02，R29 批量收口：同上；运行时 / 现场 / 发布轴不外推）；原记录：**2026-09-30 云端收尾：新门复跑通过、变异反例落盘、展开链相对 S1 基线无新增失败（见 §8「S2 收尾」）；仍待 Windows 本机完整 verify + test:ui exit 0**。原记录：Claude Sonnet 5.5，推理强度低；2026-09-29；文件所有权：`page-data-gateway.js`（`dgPipelineStartImport` 与高级文件导入改名）、`en.js`、新增测试、本清单 | **P1** | **管理员导入按钮并入三步导入**（复审 F5 前半） | S1 | 方案 §5 S2-2 | Sonnet |
| **S2-3** | ✅ **仓库轴收口**（2026-10-01，R29）：云端第三轮 Opus 复核通过（仓库轴，见 [`复核-第三轮-Claude-20260930.md`](复核-第三轮-Claude-20260930.md)）＋ 负责人 Windows 本机完整 `npm run verify` exit 0（1658 s）与 `npm run test:ui` exit 0（见 §8「S3-6 复核修复」收据）；只落第一轴，运行时 / 现场 / 发布轴不外推；原记录：**2026-09-30 云端第三轮 Opus 复核通过（仓库轴），见 [`复核-第三轮-Claude-20260930.md`](复核-第三轮-Claude-20260930.md)；仍待 Windows 本机完整 verify + test:ui exit 0 方可 ✅**。原记录：Claude Sonnet 5.5，推理强度低；2026-09-29；文件所有权：`page-ml-monitor.js`、放大推演入口许可显隐、`test/v68-z1-ml-button-census.js`、`en.js`、新增测试；⚠ 待 Opus 复核、本清单 | **P1** | **研究类功能前端入口移除**（R18；模型页只留模型门/服务状态/训练历史至 S3-4） | S1 | 方案 §5 S2-3 | Sonnet ⚠ |
| **S2-4** | ✅ **仓库轴收口**（2026-10-01，R29）：云端第三轮 Opus 复核通过（仓库轴，见 [`复核-第三轮-Claude-20260930.md`](复核-第三轮-Claude-20260930.md)）＋ 负责人 Windows 本机完整 `npm run verify` exit 0（1658 s）与 `npm run test:ui` exit 0（见 §8「S3-6 复核修复」收据）；只落第一轴，运行时 / 现场 / 发布轴不外推；原记录：**2026-09-30 云端第三轮 Opus 复核通过（仓库轴），见 [`复核-第三轮-Claude-20260930.md`](复核-第三轮-Claude-20260930.md)；仍待 Windows 本机完整 verify + test:ui exit 0 方可 ✅**。原记录：Claude Sonnet 5.5，推理强度低；2026-09-29；文件所有权：`src/main/index.ts` 首启模式、`sandbox-mode.ts`、`seed-db-residue.ts` 复用、`isProductionMode()` 各分支核对、新增测试；⚠ 待 Opus 复核；完成门含完整 verify + test:ui、本清单 | **P0** | **客户只有正式模式**：打包版首启不问、固定 PRODUCTION；沙盘固定 DEMO（R19） | S1 | 方案 §5 S2-4；完整 verify + test:ui | Sonnet ⚠ |
| **S3-1** | ✅ **仓库轴**（2026-10-02，R29 批量收口：Claude Opus 5.5 独立复核通过（实现为云端会话）：v108 触发器库层拦非正 / 非数值，toleranceForTargets 逐项 fail-closed（库未升级 / 字典无行 / 无 r 均列缺失），参考值单列未确认；本机完整门已满足。FCC r 值为参考值、待化验室确认属现场轴；运行时 / 现场 / 发布轴不外推）；原记录：云端 Claude Opus 档；2026-09-30 **实现完毕**，定向门 / 大套件 / 迁移可靠性门通过；FCC 重复性为参考值待化验室确认；待 Windows 本机完整门；见 §8「S3-a」 | **P0** | **工艺包预置化验方法与重复性**（新迁移；FCC 先补，化验室确认）（R21） | S2 | 方案 §6 S3-1 | Sonnet 🔴 |
| **S3-2** | ✅ **仓库轴**（2026-10-02，Claude Opus 5.5 复核通过：S3-b 22/22、S3-c 数据引擎 29/29 与自动配对 7/7、S3-c 40 个变异反例复跑全部转红并还原；实现 Claude Sonnet 5.5；见 §8「S3-c」「S3-c 复核」。⚠ 装机包须重冻 ML 侧车后引擎才可能上岗）；原记录：�（**S3-c 实现完毕，待 Opus 复核（2026-10-02，执行者 Claude Sonnet 5.5，推理强度高；仓库轴：verify exit 0、test:ui exit 0、32 个变异反例；记录见 §8「S3-c」；本批 S3-c＝编排器主流程 + 影子台账 v110 + S3-3 自动配对；文件所有权：新 `src/services/ml-engine-orchestrator.ts`、`src/services/ml-engine-sample-service.ts`、`src/main/migrations/v110.ts`、`test/v68-s3-2-data-engine.js`、`test/v68-s3-3-auto-pairing.js`；改 `data-engine-identity.ts`、`prediction-observation-service.ts`、`ml-bridge-service.ts`、`model-registry-service.ts`、`historian-import-service.ts`、`task-batch-alignment-service.ts`、`archive-training-service.ts`、`bootstrap.ts`、`ipc/historian.ts`、`ipc/lims-import.ts`、`ipc/rule.ts`、`external-model-call-service.ts`（仅影子排队一处）、数据接入高级工具三页只读、`package.json` 接线、`CURRENT_BASELINE.md` 迁移 head）**；**S3-b 已经 Opus 复核通过**（2026-10-01，含两处小修，见 §8「S3-b / S4-1 复核」）；S3-c 待开工；执行者 Claude Sonnet 5.5；推理强度低；2026-10-01 **本批只做 S3-b**＝系统身份 + 门槛预注册 + 抽出归档训练服务，不做编排器主流程 / 影子台账 / nudge / bootstrap（S3-c）；文件所有权：新 `src/main/data-engine-identity.ts`、`src/services/ml-engine-threshold-registry.ts`、`src/repositories/ml-engine-run-repository.ts`、`src/services/archive-training-service.ts`、`test/v68-s3-2-identity-preregistration.js`；改 `src/main/migrations/`（v109）与 `db-migrations.ts`、`governance-service.ts`、`ipc/auth.ts`、`ml-readiness-config-service.ts`、`model-qualification-service.ts`、`ipc/ml.ts`（仅抽 `ml:trainFromArchived` 主体）、`package.json` 接线、`CURRENT_BASELINE.md` 迁移 head；不碰 `operator-import-panel.js` / `task-import-handoff-service.ts` / `file-evidence-window.ts` | **P0** | **数据引擎编排器**：系统身份、训练前冻结门槛、自动准入/训练/验证/影子期/上岗/退回（R22） | S3-1 | 方案 §6 S3-2「仍须挡住」全部反例 | Sonnet 🔴 |
| **S3-3** | ✅ **仓库轴**（2026-10-02，Claude Opus 5.5 复核通过：S3-b 22/22、S3-c 数据引擎 29/29 与自动配对 7/7、S3-c 40 个变异反例复跑全部转红并还原；实现 Claude Sonnet 5.5；见 §8「S3-c」「S3-c 复核」。⚠ 装机包须重冻 ML 侧车后引擎才可能上岗）；原记录：�（**S3-c 实现完毕，待 Opus 复核（2026-10-02，执行者 Claude Sonnet 5.5，推理强度高；仓库轴：verify exit 0、test:ui exit 0、32 个变异反例；记录见 §8「S3-c」；本批 S3-c＝编排器主流程 + 影子台账 v110 + S3-3 自动配对；文件所有权：新 `src/services/ml-engine-orchestrator.ts`、`src/services/ml-engine-sample-service.ts`、`src/main/migrations/v110.ts`、`test/v68-s3-2-data-engine.js`、`test/v68-s3-3-auto-pairing.js`；改 `data-engine-identity.ts`、`prediction-observation-service.ts`、`ml-bridge-service.ts`、`model-registry-service.ts`、`historian-import-service.ts`、`task-batch-alignment-service.ts`、`archive-training-service.ts`、`bootstrap.ts`、`ipc/historian.ts`、`ipc/lims-import.ts`、`ipc/rule.ts`、`external-model-call-service.ts`（仅影子排队一处）、数据接入高级工具三页只读、`package.json` 接线、`CURRENT_BASELINE.md` 迁移 head）**； | **P1** | **训练样本自动配对**：稳态窗/时滞/批次唯一即确认，歧义丢弃不进待办（R22） | S3-2 | 方案 §6 S3-3 | Sonnet 🔴 |
| **S3-4** | ✅ **仓库轴**（2026-10-09，Claude Opus 5.5 复核通过：第一轮裁定受控档保留模型治理入口并已修；新门 32/32、45 个变异反例复跑全部转红并还原、完整 verify 与 test:ui exit 0；实现 Claude Sonnet 5.5；见 §8「S3-4」「S3-4 复核第一轮修复」「S3-4 复核」）；原记录：实现完毕，待 Opus 复核（2026-10-08，实现者 Claude Sonnet 5.5，推理强度中；🔴 复核通过前最多标 🔄；记录见 §8「S3-4」；文件所有权：`src/services/ml-engine-status-service.ts`（新）、`src/main/ipc/ml-readiness.ts` 与 `settings-control.ts` 各加一条只读通道、`preload.ts`、`page-dashboard.js` 引擎卡、`index.html` 导航、`app.js` 训练提示条、`styles.css` 驾驶舱网格 1fr 行下限、`page-settings.js` 职责授权显隐、`en.js`、`test/v68-s3-4-engine-card.js`（新）、`test/v68-z1-ml-button-census.js`、`test/v65-r7-r10-ui.js`、`test/domains/shell-navigation-ui.js`、`package.json` 门链、docs/reference IPC 参考、本清单与 §8「S3-4」） | **P1** | **驾驶舱「本厂数据引擎」只读卡；模型治理撤出导航；单机档隐藏职责授权**（R18） | S3-2 | 方案 §6 S3-4 | Sonnet 🔴 |
| **S3-5** | ✅ **仓库轴**（2026-10-02，Claude Opus 5.5 复核通过：两轮复核，第一轮 R1 落层 / R2 台账回填已修；新门 19/19、19 个变异反例复跑全部转红并还原、完整 verify 与 test:ui exit 0；实现 Claude Sonnet 5.5；见 §8「S3-5」「S3-5 复核第一轮修复」「S3-5 复核」）；原记录：实现完毕，待 Opus 复核（2026-10-02，Claude Sonnet 5.5，推理强度低；🔴 复核通过前不标 ✅；文件所有权与改动见 §8「S3-5」） | **P1** | **化验文件纳入三步导入**（复审 F5 后半） | S2-2 | 方案 §6 S3-5 | Sonnet 🔴 |
| **S3-6** | ✅ 仓库轴（独立复核通过，2026-10-02）：非实现者增量复核通过（只落仓库轴，运行时 / 现场 / 发布轴不外推），见 §8「S3-6 增量独立复核」；F1–F5 由实现者在 `93f11a1` 修复，见 §8「S3-6 独立复核问题修复」；留 P3 观察三条（见该节），不阻断；此前：2026-10-02 **独立复核不通过（仓库轴）**：阻断项 F1——1 秒一点、多关键字段的文件，选窗在主进程同步耗时数秒至数十秒（实测 10 个关键字段 × 12 小时 32.5 s），打开建任务卡 / 切换方式 / 提交各算一遍；其余核对通过、7 个反例复跑全红并还原、完整 verify exit 0，见 §8「S3-6 独立复核」；原记录：2026-10-01 **复核 R1–R3 已修，待独立复核**（🔴）：自审发现的大文件崩溃、时段外字段静默丢弃、预览乱序已修并补门与反例，见 §8「S3-6 复核修复」；本机完整 verify / test:ui 见该节；由 **Claude Opus 5.5（Windows 本机会话），推理强度低** 接手；后端选窗（云端 Claude Opus 档 2026-09-30 写，已随 PR #1 进 main `99c7263`）之上补 IPC 预览、建任务卡、新门。文件所有权：`src/main/ipc/task.ts`、`src/main/preload.ts`、`src/services/task-import-handoff-service.ts`、`src/renderer/pages/data-gateway/operator-import-panel.js`、`src/renderer/locales/en.js`、`test/v68-s3-6-tail-steady-window.js`、`package.json`（脚本接线）；见 §8「S3-6」） | **P2** | **文件建任务默认取末段稳态窗**（复审 F11） | S3-3 | 方案 §6 S3-6 | Sonnet 🔴 |
| **S3-7** | ✅ **仓库轴**（2026-10-02，R29 批量收口：同上；运行时 / 现场 / 发布轴不外推）；原记录：云端 Claude Opus 档；2026-09-30 **实现完毕**，定向门通过；待 Windows 本机完整门；见 §8「S3-a」 | **P2** | **驾驶舱一行「图谱可用于分析」** | S2 | 方案 §6 S3-7 | Sonnet |
| **S4-1** | ✅ **仓库轴**（2026-10-02，R29 批量收口：方案经 Opus 复核通过、§9 裁定已登记 R29；S4-2 按方案开工；运行时 / 现场 / 发布轴不外推）；原记录：**方案已经 Opus 复核通过，待负责人裁定 §9 Q1–Q9**（2026-10-01，见 §8「S3-b / S4-1 复核」）；裁定前不得开始 S4-2；2026-10-01，**Claude Sonnet 5.5（Windows 本机会话），推理强度低**；只写方案、不改源码与测试；产出文件 [`S4-实现方案-20261001.md`](S4-实现方案-20261001.md)；文件所有权：该方案文件、本清单 S4-1 行与 §8「S4-1」记录；**复核通过前 S4-2 不得开工**；记录见 §8「S4-1」 | **P1** | **放大推演实现方案**：放大推演任务类型、跨工艺上下文、身份投影与目标装置安全校核、界面 7→3 页签（R24） | S1 | 方案 §7「实现方案必须回答的问题」 | Sonnet 🔴（只写方案） |
| **S4-2** | ✅ **仓库轴**（2026-10-08，S4-2a / S4-2b / S4-2c 三批均经 Claude Opus 5.5 复核通过；九道 S4 门与 171 个变异反例（67 + 45 + 59）全部转红并还原，三批各自的完整 verify 与 test:ui exit 0；实现 Claude Sonnet 5.5；见 §8「S4-2a / S4-2b / S4-2c」及各自复核；运行时 / 现场 / 发布轴不外推，装机取证并入 Z1）；原记录：🔄 **S4-2c 实现完毕，待 Opus 复核（2026-10-08，实现者 Claude Sonnet 5.5，推理强度低；🔴 复核通过前最多标 🔄；记录见 §8「S4-2c」；文件所有权：`src/renderer/pages/page-scaleup-center.js`、`scaleup-api.js`、`scaleup-state.js`、`page-task-data-editor.js` 放大任务只读、`page-decision-center.js` 放大任务实测录入、`src/services/scaleup-deduction-service.ts` 报告与实测、`src/main/ipc/scaleup.ts` / `ipc-capabilities.ts` / `preload.ts` 的 `scaleupDeduction:report` / `exportReport`、`src/repositories/process-repository.ts` / `src/main/ipc/process.ts` 放大任务值行写入守卫、`task-repository.ts` 已归档列表口径、`bias-correction-service.ts` 排除、`locales/en.js`、新门 `test/v68-s4-ui-three-tabs.js` 与 `test/v68-s4-e2e-no-model.js` 及接线 `package.json`、被升级的旧测试、本行与 §8「S4-2c」记录）**；S4-2a、S4-2b 已复核通过（仓库轴）；原：S4-2c 待做**（S4-2b：2026-10-08，Claude Opus 5.5 复核并接手收口；四道新门 12/12/9/9、45 个变异反例全部转红并还原、完整 verify 与 test:ui exit 0；见 §8「S4-2b」「S4-2b 复核」）；原记录：🔄 **S4-2b 进行中（2026-10-08，执行者 Claude Sonnet 5.5，推理强度高；文件所有权：`src/services/outbound/*`（标识清单 `collectScope` 抽取与扩展）、`desensitization-pipeline.ts` `processScaleupContext`、`task-context-builder.ts`、`rule-engine-service.ts` 放大模式、`external-model-call-service.ts` 许可门与先验、`ml-bridge-service.ts` `predictAtOperatingPoint` 抽取、`scaleup-service.ts`/`scaleup-deduction-service.ts` 先验与证据口径、策略模板激活映射、四道新门及接线 `package.json`、本行与 §8「S4-2b」记录）**；**S4-2a 已复核通过（仓库轴，2026-10-08，Claude Opus 5.5：两道新门 21/21、25/25，67 个变异反例复跑全部转红并还原，完整 verify 与 test:ui exit 0；见 §8「S4-2a 复核」）；S4-2b、S4-2c 待做**；原记录：S4-2a 实现完毕，待 Opus 复核（2026-10-03，实现者 Claude Sonnet 5.5，推理强度高；🔴 复核前最多标 🔄；记录见 §8「S4-2a」，迁移 v111，两道门 `test:v68-s4-deduction-task` / `test:v68-s4-train-exclusion`，67 个变异反例全部转红并还原）；S4-2b（出境与安全）、S4-2c（界面）未开工。文件所有权：迁移 v111（`src/main/migrations/v111.ts`、`registry.ts`、`db-migrations.ts`、`test/domains/migration-reliability.js`）、`src/shared/enums/task.ts`、`src/renderer/app.js` 任务类型标签与 `locales/en.js`、新增 `src/services/scaleup-deduction-service.ts`、`task-state-machine.ts` / `renderer/pages/task-readiness.js` 就绪分支、`src/main/ipc/scaleup.ts` / `ipc-capabilities.ts` / `preload.ts` 的 `scaleupDeduction:*` 通道、`seed-data.ts` 出厂模板 r1、§3.6 训练排除普查涉及的各查询点、新增两道门及接线（`package.json`）、`docs/CURRENT_BASELINE.md` 迁移 head、本行与 §8「S4-2a」记录；方案 §6 一句改动 | **P1** | **放大推演实施**（按 Opus 复核通过的 S4-1 方案） | S4-1 复核通过 | 方案 §7.3 完成门 | Sonnet 🔴 |
| **S5-1** | 🔄（**实现完毕，待 Opus 复核；完整 verify 待统一门**，2026-10-09，执行者 Claude Sonnet 5.5，推理强度低；复核前不标 ✅；文件所有权与改动、门、反例、验证见 §8「S5-1」） | **P1** | **驾驶舱收拢**：开工清单 / 待办（合并分析发现）/ 引擎卡 / 图谱就绪，去掉工程指标（R25） | S3 | 方案 §8 | Sonnet |
| **S5-2** | 🔄（**实现完毕，待 Opus 复核；完整 verify 待统一门**，2026-10-09，执行者 Claude Sonnet 5.5，推理强度低；复核前不标 ✅；改动与门见 §8「S5-2」） | **P2** | **系统设置与保密审计分组**；反哺语料页撤下、导出移入设置；危险操作折叠（R25） | S3 | 方案 §8 | Sonnet |
| **S5-3** | ⬜ | **P2** | **其余入口收拢**：上下文预览进证据抽屉 L3、配置修改记录并入审计日志、组件画廊打包隐藏、决策页移除 DPO 与手动经验草稿按钮、命令面板按状态跳转（R25） | S3 | 方案 §8 | Sonnet |
| **S6-1** | ⬜ | **P2** | **参数边界卡**：按参数只读汇总六类边界来源，编辑跳原编辑器，数据不迁移（R26） | S5 | 方案 §9 | Sonnet ⚠ |
| **S6-2** | ⬜ | **P2** | **边界矛盾检查**：五类矛盾提示并进入组态检查（R26） | S6-1 | 方案 §9 | Sonnet ⚠ |

---

## 5. 承接自 V6.7 的遗留账

| ID | 状态 | 优先级 | 任务 | 依赖 | 完成门 | 模型建议 |
|---|---|---:|---|---|---|---|
| **H1** | ✅ **仓库轴**（2026-10-02，R29 批量收口：负责人授权自验；仿真复跑通过；干净安装态复验并入 Z1；运行时 / 现场 / 发布轴不外推）；原记录：Codex / GPT-6；负责人明确授权 Codex 自验、跳过 Opus 复核；LIMS/实验室报表/映射回填来源投影已实现，`test:v67-j14-import-data-origin` 仿真复跑 12/12；干净安装态门待现场复验 | **P1** | **J86 残留：来源标记仍不可靠**（V6.7 阶段 17 Gate 8.2 实测）：LIMS 回执 `6` 的样本来源仍为 `LEGACY_EXISTING`，候选/训练运行落 `MIXED`。**D1 靠来源标记排除非证据数据，此项是它的前提** | — | 正式模式干净装机：经产品通道导入的每一行来源标记正确；训练候选/运行不出现 `MIXED` | Opus ⚠ |
| **H2** | ✅ **负责人裁定 R9**（2026-09-24：工艺包导入不属许可特性；现行代码已一致，无需改动） | **P1** | **无许可证仍可导入内置工艺包**（V6.7 Gate 4 SECURITY GAP，收据 `55b-gate4-no-license-capability-proof-corrected.json`）。先由负责人裁定工艺包导入是否属许可特性，再实施 | 负责人裁定 | 按裁定：属许可 → `requireFeature` 硬挡且许可清单补键；不属 → 在许可文档写明 | Opus |
| **H3** | ✅（Codex / GPT-6；负责人已授权 Codex 自审并跳过 Opus；同文件重放、重叠整文件阻断回归通过；文件所有权：模板 05 重放判定/事实冻结、DCS 时间段重叠整文件阻断、对应导入回归与本清单） | **P2** | **导入幂等两处**（V6.7 Gate 5）：模板 05 重放命中 `FACT_REPLAY_CONFIRMATION_CONFLICT`；重叠时间段的重复回执未整文件阻断。B 组让导入成为主路径，幂等必须先稳 | — | 同一文件重放：零新增；部分重叠：给出明确处理而非静默重复 | Sonnet ⚠ |
| **H4** | ✅（Codex / GPT-6；V6.7 欠账逐项按后续收据/V6.8 裁定完成三选一分类；仍欠项保留在仿真收据，不冒充已通过） | **P3** | **V6.7 验收取证欠账**：G7/G8 字段字典与单位量纲、G11 图谱退役、L9b 错误密钥负例、D4e 线性换算、T8/T10/T15、M9–M14（SHAP/OOD/SINDy/分群/DAG/漂移）。P0-1b 已并入 D2。随 Z1 按需带上，不单独开轮 | Z1 | 每项给出"已取证 / 因 V6.8 裁定不再适用 / 仍欠"三选一结论 | 随 Z1 |
| **H5** | ✅ **仓库轴**（2026-10-02，Claude Opus 5.5 复核通过：新门 19/19、22 个反例复跑全部转红并还原；实现 Claude Sonnet 5.5；见 §8「H5」「H5 复核」）；原记录： **实现完毕，待 Opus 复核**（Claude Sonnet 5.5，推理强度高；2026-10-02；记录见 §8「H5」；文件所有权：`src/services/rule-engine-service.ts`（仅 `checkRestoredRecommendations` 及其新增私有辅助）、`src/shared/types/process.ts`（违规类型加可选 `range_end`）、新门 `test/v68-h5-second-rule-both-ends.js`、受影响既有测试、`package.json` 接线、本清单；复核通过前最多标 🔄 | **P1** | **第二道安全规则校验建议区间两端（全任务类型）**：现只取 `suggested_range_max ?? suggested_range_min` 一端（`rule-engine-service.ts:102`），下端越界、上端合规的区间被放行；建议了任务外字段时静默放行（`:100`）。改为两端都校、任务外字段 fail-closed（须先查清对既有任务类型的影响并按「升级不刷掉」处理） | — | 门：下端越界必拦、点值照旧、任务外字段拦、普通合规区间不误杀；每条配变异反例；完整 verify | Sonnet ⚠ |
| **H6** | ⬜ | **P2** | **新克隆在本机可复现 verify**：`src/renderer/ts/*.ts` 被 autocrlf 检出成 CRLF 使 `v6-renderer.js.map` 与提交不一致（74）；活跃文档链到被忽略的 V6.7 取证目录（干净检出 32 条断链）。定 `.gitattributes` 行尾与生成物确定性，链接改指已入库位置或移出活跃范围 | — | 干净 `git worktree` 检出后完整 verify exit 0 | Sonnet |
| **H7** | ⬜ | **P2** | **`test:v65-r6-field-artifact` 恢复**：① 经济下线后 seed-factory R23 硬要 ACTUAL 经济任务，r6 未开 `COGNIG_ECONOMICS`；② 打开后 R26 退化面扫描 RED（`historian_import_batches.row_count` 恒 24、`label_pairings.window_feature_schema_hash` 恒一值、失效豁免 `evidence-snapshot-model-status`）。先判明是语料真退化（改生成器）还是合理恒值（写豁免理由），不调门 | — | r6 与 r7-r10 绿态 exit 0 | Sonnet |
| **H8** | ⬜ | **P3** | **判稳器 PELT 在白噪声上误报变点**（S3-6 夹具调试发现：纯噪声 6 小时段报 1 个变点，选窗退一档）。先量化误报率再决定是否调惩罚项；判稳器与 `detectSteadyWindows` 共用，改动须过全部稳态相关门 | — | 误报率实测收据；如改须全部稳态门 exit 0 | Sonnet |
| **H9** | ✅ **仓库轴**（2026-10-02，Claude Opus 5.5 复核通过：新门 7/7、14 个反例复跑全部转红并还原，另补 ⑦ 与 cx-h9-15；实现 Claude Sonnet 5.5；见 §8「H9」「H9 复核」）；原记录：**实现完毕，待 Opus 复核**（Claude Sonnet 5.5，推理强度高；2026-10-02；记录见 §8「H9」；文件所有权：`src/services/rule-engine-service.ts`（仅 `checkRestoredRecommendations` 的 G1/表达式中点两段、`evaluateStepChange` 及其新增私有辅助）、新门 `test/v68-h9-step-and-expression-nested.js`、受影响既有测试、`package.json` 接线、本清单；复核通过前最多标 🔄 | **P1** | **G1 单步幅度元规则与表达式中点在在线链上不生效**（H5 实现中发现）：`evaluateStepChange` 与表达式中点叠加只读扁平 `field_code`，在线链 `desensitizationPipeline.restore` 交来的是 V2 嵌套形态（`suggestion_five_part.action.action_target_code` + `magnitude`），整条跳过。复用 H5 的 `extractRecommendationTarget` 与三类还原标记口径（夹边界 / 未还原 / 还原失败）；S4 放大专用模式须在此之上做 | H5 | 门：嵌套形态经真实 restore 后 G1 越幅拦截、表达式中点生效；未还原 / 还原失败条目不参与中点；变异反例；完整 verify | Sonnet ⚠ |
| **H10** | ✅ **仓库轴**（2026-10-02，Claude Opus 5.5 复核通过：新门（Python 单测 + Electron 12/12）exit 0、28 个反例复跑全部转红并还原；实现 Claude Sonnet 5.5；见 §8「H10」「H10 复核」。⚠ 打包前须重冻侧车）；原记录：� **实现完毕，待 Opus 复核**（Claude Sonnet 5.5，推理强度高；2026-10-02；记录见 §8「H10」；文件所有权：`ml/engines/training.py`（版本目录发布 / 版本引擎 / 清理）、`ml/engines/safe_artifact_loader.py`（仅 `write_trust_manifest` 跳过 `versions/` 子树）、`ml/server.py`、`src/services/ml-bridge-service.ts`、`src/services/ml-engine-orchestrator.ts`、`src/services/backup-service.ts`（仅 `writeMlTrustManifests` 版本目录分组）、`scripts/generate-ml-trust-manifests.js`、人语标签 / en 词典新增项、新门 `test/v68-h10-versioned-sidecar.js` 与 Python 单测 `test/v68-h10-versioned-sidecar.py`、受影响既有测试（`v68-s3-2-data-engine`、信任清单相关）、`package.json` 接线、本清单；复核通过前最多标 🔄 | **P1** | **ML 侧车按版本加载**（S3-c 复核发现）：侧车一工艺只加载最近一次训练的模型，候选训练会顶掉上岗模型。S3-c 已以两道 fail-closed 兜住（正式预测核对侧车加载版本 = 上岗模型，否则拒用 ML；已有上岗模型时暂停自动训练，记 `ENGINE_RETRAIN_DEFERRED_SINGLE_SLOT`），但代价是上岗后不再自动迭代、人工训练后分析会失去 ML。根治：侧车按 `training_run_id` 保留并加载多个版本，预测请求指定版本；随后撤掉「暂停训练」 | S3-c | 门：候选训练后上岗模型预测不变；按版本预测；撤掉暂停后影子期与上岗并存；变异反例；完整 verify；**重冻侧车** | Sonnet ⚠ |
| **H11** | ⬜ | **P3** | **`test:v68-z1-pg-button-census` 在完整 verify 中偶发渲染进程崩溃**（2026-10-02 观察）：连续两轮 verify 在该门报 `page.evaluate: Target crashed`（一次在 replay、一次在 restoreBase），同一代码单跑 exit 0（553 s，声明 121 / 触发 118 / 未覆盖 0），第三轮完整 verify exit 0；机器空闲内存 11 GB、无残留 Electron / 侧车进程。日志未记渲染进程退出原因。先给该门加 `render-process-gone` 原因采集，复现后再定根因（资源 / GPU / 页面内存） | — | 采到退出原因并归因；如属代码问题修复，如属环境写明并让门在崩溃时打印原因 | Sonnet |
| **H12** | ⬜ | **P1** | **侧车其余推断端点按版本加载**（H10 复核发现）：H10 只把 `/predict` 版本化；`/drift_status`、`/reverse_infer*`、`/suggest_sampling`、`/discover_correlations`、`/model_card_evidence` 仍用「最近一次训练」，生产模式下候选训练后可能读到未上岗权重（与 H10 前相同，非回归）。生产调用方应传上岗版本并核对侧车回报版本，不可加载即 fail-closed | H10 | 门：候选训练后上述端点按上岗版本出结果；版本不可加载拒绝；变异反例；完整 verify；重冻侧车 | Sonnet ⚠ |
| **H13** | ⬜ | **P2** | **夜间链既有红**：`test:p0-c-ml-cold-start` 与 `test:v57-q1-online`（S64-2/3/4，1193/3/21）在干净 HEAD 上即红，只在 `verify:nightly` 链内、不在日常 verify，故长期未被发现。逐条归因（环境 / 代码 / 过时断言）并修复或按「升级不刷掉」改写 | — | 两门 exit 0 或逐条归因记录 | Sonnet |

**不再承接**：Gate 5 稳态窗采样密度不足、Gate 6 训练有效样本不足、单批次注册不可用——这些在 R2 之后不再挡建任务，转为 D 组"模型何时上岗"的正常积累过程，由 D3 如实告知用户。

---

## 6. 执行顺序与并行

1. **第一批（解开死结，可并行）**：A1 → A3 → A4 同一执行者串行（同改 `external-model-call-service.ts`，不拆给多人）｜C1 独立｜E1–E4 独立｜H1 独立。
2. **第二批（导入回本义）**：B1 → B2 → { B3、B4、B5、B6 }；A2 在 A1、A4 之后；A5 在 A1 之后。
3. **第三批（出境与模型）**：C2 → { C3、C4 }；H1 → D1 → { D3、D4 }；A1 → D2；D5 随时。
4. **收口**：Z1 → Z2。H2 待负责人裁定；H3 在 B5 之前完成；H4 随 Z1。

子代理并行时必须声明文件所有权（契约 §四），主模型负责整合与最终门禁。

**执行分工（负责人 2026-09-23 指定，沿用 V6.5 先例）**：V6.8 实现项交 ChatGPT/Codex 执行，Claude Opus 负责分轮独立复核。据此，任务表"模型建议"列的门槛改读为复核门槛——
- **🔴**：动手写代码前先交实现方案，经 Claude Opus 复核同意后再实施；实施完成后再经复核（查源码、复跑门、复跑反例）通过，才能标 ✅。
- **⚠**：实施完成后经 Claude Opus 复核通过，才能标 ✅；此前最多标到 🔄 并注明"待复核"。
- 其余项：执行方按完成门自验，落盘证据齐全即可标 ✅。
- 🔴/⚠ 项不得再下放给机械编辑类子代理。开工提示词见 [`ChatGPT开工提示词.md`](ChatGPT开工提示词.md)。

---

## 7. 立项完成记录

### Z0 · V6.8 立项与切线（2026-09-23，Claude Opus 5.5）

- 新建 [`业务调整决策与解决方案.md`](业务调整决策与解决方案.md)（事实底账、四项决策、三处推翻裁定、风险、验收口径）与本清单。
- `CURRENT_BASELINE.md` 的 `active-status` 与当前事实表切到本清单；`CLAUDE.md`、`AGENTS.md` 的活跃战线、阅读顺序与工作路由同步；`docs/易用性收敛方案-评审-Claude-20260922.md` 顶部注明两处被取代的判断并更正一处行号。
- 未修改任何业务代码、数据库、迁移、测试或模型配置；V6.7 清单正文未改动（其他执行者在该文件有未提交改动，按契约保留）。
- 门禁（A 级文档改动，按契约 §五只跑文档门）：`npm run test:docs-truth` 落盘 exit 0；`npm run test:doc-links` 落盘 exit 0（活跃范围零断链）；`git diff --check` 对三份已跟踪入口/基线文件 exit 0，新文件无尾随空白。
- 反例（证明真值门确实守着本清单、不是恒真）：临时删去本清单四轴表的"现场验收"一行 → `docs-truth-check` exit 1，红在「V6.8 当前状态缺少四轴轴名：现场验收」「V6.8 当前现场轴没有保持 NO_FIELD_CONCLUSION」；还原后 sha256 与改前逐位一致，复跑 exit 0。
- 未跑 `npm run verify`：本次零代码改动，契约不要求；V6.8 各实现项按其完成门另行验证。
- 更名：初版按口误建为 `docs/V4.8/`，负责人当日更正为 V6.8；目录已整体改名，入口、基线、评审文件中的引用全部替换，仓库内已无指向旧名的链接。改名后上述门禁与反例全部重跑，结论不变（反例红在「V6.8 …」）。
- 行尾：`CURRENT_BASELINE.md` 中其他执行者未提交段落里个别 CRLF 行尾在本次编辑中被统一为 LF，与 HEAD 及提交时的规范化结果一致；`git diff --ignore-cr-at-eol` 的增删统计与"原有未提交改动＋本次改动"逐项吻合，文字内容未动。

## 8. 实施记录

### E1 · 导入面板文案校正（2026-09-23，Codex / GPT-6）

- 推理强度：当前会话未暴露。文件所有权：`src/renderer/pages/data-gateway/operator-import-panel.js`、`src/renderer/locales/en.js`、`test/v61-p6-operator-import.js`。
- 时序文件与受控事实文件两条导入分支的第三步标题和确认按钮均改为「确认导入」；复用英文词条 `确认导入: Confirm import`，删除旧的「确认生成任务」英文词条。更新既有静态契约断言以匹配真实行为。
- 完成门：静态扫描确认导入面板无「确认生成任务」；英文词条存在；`git diff --check` 对本任务跟踪文件 exit 0。未运行自动化测试、构建或 `i18n:check`。

### A1 · 在线链 ML 解绑（2026-09-23，Codex / GPT-6）

- 推理强度：当前会话未暴露。负责人本轮明确授权跳过 Opus 复核，由 Codex 实施并自审。文件所有权：`src/services/external-model-call-service.ts`、`src/renderer/human-labels.js`、`src/renderer/locales/en.js`、M5/J68 回归与本清单。
- 在线外发仅在工艺范围内存在已激活注册模型，且最新资格记录为 `QUALIFIED`、`evidence_complete=true` 时调用 ML。无合格模型、资格不完整、超时、服务不可用和非 OOD 拒答都写入 `ml_status=not_used` 与原因码，继续非 ML 决策链；未使用 ML 时第一道规则为 `not_applicable`，不会把它计入 `_degradations`。空工艺仍不调用 ML；已合格模型的 OOD 仍阻断；输入/图谱全局规则违规并入分析证据并驱动 hybrid 升级，不单独阻断 provider；全局规则不确定或执行异常仍 fail-closed，第二道建议值安全规则继续 fail-closed。
- 成功、失败、外发审批详情及早退路径均携带决策证据。新增 `ML_PREDICTION_NOT_USED` 的审计和诊断中文标签，并同步英文词条，避免标签门将新增码裸露到界面。
- 验证：`npm run build` exit 0；`test:v57-m5-decision-evidence`、`test:v57-t3-fault-injection`、`test:v63-s6-outbound-gate`、`test:v67-j68-abstain-status` 均 exit 0；`npm run human:label-check -- --sync-i18n` exit 0（191 个动作码、431 条英文标签）；第二轮 `npm run verify` exit 0（日志：`C:\Users\Administrator\AppData\Local\Temp\Cogni-G-V6.8-A1-verify-rerun-20260923.log`）。本机 `ml_server` 未启动，在线端到端 S121 按测试规则跳过；M5 覆盖资格、超时、拒答与 OOD 分支，T3 通过真实 IPC 覆盖无模型路径。首轮完整门因缺少新增码中文标签 exit 1，补齐标签后全量复跑通过。
- Windows 文件符号链接夹具因环境返回 `EPERM` 未能创建；目录 junction 夹具通过，重解析点门状态为 `GO`。

### RV1 · 全局输入规则违规口径复正（2026-09-24，Codex / GPT-6）

- Claude Opus 复核承认 A1 完成门“全局约束违规仍阻断”是规格错误；出厂 `warn` 与 `block` 输入/图谱规则命中均应进入分析证据并驱动 hybrid 升级，不阻止异常工况分析。`determinate=false`、规则执行异常仍阻断；对模型建议值执行的第二道规则仍 fail-closed。
- `external-model-call-service.ts` 将全局违规并入首道结果和 `decision_evidence.rule_violations`，补 `GLOBAL_CONSTRAINT_VIOLATION` 与 `rule_status=violated`；保留不可判定/执行异常阻断。`cdp-export-service.ts` 同步输入侧行为，避免 CDP 导出把同样的违规误记成阻断；二者仍由 C1 的出境安全门约束。
- M5 使用真实出厂规则：`GLOBAL-SP-DEVIATION`（`warn`）和 `GLOBAL-SUSTAINED-VIOLATION`（`block`）分别由测试任务数据触发；两类均断言调用 provider 一次且违规可见；不可判定断言 provider 调用为零；直连/CDP 的状态、原因和违规明细 parity。原有第二道规则执行异常断言保留，确认建议不保存。
- 验证：`npm run build`、`npm run test:v57-m5-decision-evidence` 均 exit 0。反例：临时恢复“全局违规即阻断”后，M5 以 `warn 级全局输入违规应抵达 provider` 断言 exit 1；精确恢复源文件后再次 build 与 M5 均 exit 0。复核修正后的完整 `npm run verify` exit 0；收据见§8本轮 V6.8 仓库门收口。

### RV3 · 一次分析一次操作员外发确认（2026-09-24，Codex / GPT-6）

- 操作员入口从独立字段级脱敏预览改为模型/外发方式选择；首个真实云端 HTTP 请求构造后再展示完整出境正文、请求头、标识及字段映射、策略覆盖问题和本地上下文。选择阶段只继续分析，不授权具体正文；本机/本地 provider 无变化。真实内容仍在操作员确认前不发送，四眼审批仍按原策略独立执行。
- 外发包装器对每个云请求重新执行最终标识泄漏扫描、策略覆盖检查、目的地址/策略/别名比较。首个请求确认后，在同地址同策略且身份映射与字段映射签名均已批准时自动沿用并写 `OUTBOUND_PREVIEW_AUTO_BOUND`（包括请求指纹、策略、目标哈希和所引用的上次人工确认指纹）；新别名或新地址须重新预览，新项高亮；策略版本变化阻断。每次人工确认后重扫泄漏、覆盖、映射快照与正文/地址/请求头指纹，审批期间变化即阻断。
- C4 重试会建立新的空批准范围，所以仍需确认其第一个云请求；如果与既有请求正文/地址/头/策略完全相同，预览提示“与上次确认的预览一致”。只有同一次分析后续请求才可能自动沿用。
- 验证：`npm run build`、`npm run test:v68-c2-outbound-preview`、`npm run test:v68-c1-outbound-identity`、`npm run test:v68-c3-outbound-policy-coverage`、`npm run test:v68-c4-outbound-retry-preview`、`npm run human:label-check`、`npm run i18n:check` 均 exit 0。C2 helper 回归覆盖相同地址策略/已批准别名自动沿用、新别名与地址变化重新预览、策略变化阻断；复核修正后的完整 `npm run verify` exit 0；收据见§8本轮 V6.8 仓库门收口。真实 provider 外发未发生；安装态复验并入 Z1。

### RV5 · 研发模式允许未上岗模型作演示参考（2026-09-24，Codex / GPT-6）

- R8 已落到在线链：生产模式仍走生产资格门；研发模式只要工艺对应侧车已加载模型即可调用。未达生产资格的模型走 `predictEphemeral`，不持久化预测，不写 TrustScore、SHAP、聚合可信度或正式模型版本/置信度快照；正式资格模型和正式模式行为保持原门。
- 研发演示预测在决策证据记录 `ML_DEVELOPMENT_UNQUALIFIED_MODEL`，三层披露 L1/L2 明示“研发/演示模型参考，未经本厂回测”，L3 保留原因码；不出现“已验证/已上岗/佐证”。研发 ML 故障仍记 `not_used` 并继续分析。
- 验证：`npm run build`、`npm run test:v57-m5-decision-evidence`、`npm run test:v68-a5-ml-disclosure`（20/20）、`npm run test:v68-d2-bundled-model-eligibility`（6 项）均 exit 0。反例一：临时恢复所有运行模式共用生产资格门并构建后，M5 在 `test/v57-m5-decision-evidence.js:225` 的研发模型 `ml_status=passed` 断言 exit 1（实际为 `not_used`）；恢复源码后 build exit 0。反例二：临时移除 L1/L2 免责声明后，A5 在“研发演示模型的 L1/L2 明示未经本厂回测”断言 exit 1；先将测试 L3 原因码文案与免责声明区分，排除整段 HTML 搜索导致的假阳性。恢复源码后 A5 20/20 通过。

### RV2 · 任务来源按当前值如实呈现（2026-09-24，Codex / GPT-6）

- 四张任务值表的逐格写值 IPC 统一包在 SQLite 事务中：值发生变化时追加 `MANUAL`、`UNVERIFIED` 血缘，记录可信 IPC 会话的录入人/时间、列定位、原值/新值；原文件/批次血缘通过 `manual_correction` 边保留在上游。导入单位换算输出补了精确目标列定位。
- 任务证据依据按四张值表当前非空值及其最新逐格血缘现算，返回文件/批次/手工/未分类计数及 `empty`、单一来源或 `mixed`。`evidence_status` 仍是 B4 使用的内部操作状态，不再冒充 UI 来源摘要。数据编辑徽标与证据抽屉比对实时值；不匹配标红，人工改值明确标注并可追溯原文件行。快照保持原封不动，覆盖值被改时追加 `TASK_FILE_EVIDENCE_DEVIATED` 审计。
- 任务入口改为“新建任务（导入或录入数据）”，空白任务先显示“暂无值来源”；四张表空任务逐格填值后归为手工录入。
- 验证：`npm run build`、`npm run test:v68-b2-file-lineage`、`npm run test:v68-b4-task-alignment`、`npm run test:v68-b5-import-task-handoff`、`npm run test:v67-j14-import-data-origin`、`npm run test:v63-q1-c2-evidence-drawer` 均 exit 0；C1–C4 与 M5 也通过当前定向回归。RV2 反例：B2 回归将 `recordOrigin`/`recordTransformation` 人工修正路径桩成不写血缘，断言该值状态为 `mismatch`；若回退到仍显示文件来源，则 `test/v68-b2-file-source-lineage.js:218` 断言失败。快照原状态和哈希不被覆盖。复核修正后的完整门已 exit 0；收据见§8本轮 V6.8 仓库门收口。

### RV4 · 正式模型特征契约漂移降级并告警（2026-09-24，Codex / GPT-6）

- 生产 ML 抛出 `ML_FEATURE_SCHEMA_DRIFT` 时记录 `ml_status=not_used` 和原原因码，附模型 ID/版本及重训或回滚动作写入 `ML_FEATURE_SCHEMA_DRIFT_ALERT` 管理员审计，随后继续规则分析及 provider 路径；研发模式故障沿用 `not_used` 继续分析。
- 验证：`npm run build`、`npm run test:v57-m5-decision-evidence` exit 0；M5 断言 drift 结果完成、provider 调用一次、原因码存在、管理员告警及 `retrain_or_rollback` 动作存在。
- 反例：临时恢复 `failed` 分类并移除漂移专用降级分支、构建旧行为后，M5 在 `test/v57-m5-decision-evidence.js:409` 的 `productionDrift.success` 断言 exit 1（`false !== true`）；恢复源码后最终 build exit 0。单独恢复 `failed` 分类不足以触发旧阻断，因为专用分支仍会降级；本次反例按完整旧路径验证。

### A2 · 离线链同口径与证据标签如实（2026-09-23，Codex / GPT-6）

- 推理强度：当前会话未暴露。负责人本轮明确授权跳过 Opus 复核，由 Codex 实施、自审。文件所有权：`src/services/ml-model-eligibility.ts`、`src/services/external-model-call-service.ts`、`src/services/cdp-export-service.ts`、`src/main/ipc/task.ts`、ML 人语标签与英文词条、M5/W4/J58 parity 回归、本清单。
- 在线与 CDP 导出共用工艺级资格解析：仅当该工艺存在 active 注册模型，且最新资格为 `QUALIFIED`、`evidence_complete=true` 时使用 ML。CDP 缺工艺、无合格模型、资格不完整、服务不可用、超时或非 OOD 拒答时如实记录 `not_used` 与原因；无当前合格模型时不发起预测，不沿用旧版本预测，第一道 ML 规则记为 `not_applicable`。全局规则仍 fail-closed；OOD、特征契约错误和畸形预测仍拒绝，不会被可选 ML 分支吞掉。
- 离线接收只采信本机导出上下文中的已保存决策证据，不采信网关自报状态；若旧上下文未捕获证据则明确记 `ML_EVIDENCE_NOT_CAPTURED`。离线外层原因码只记本次通过的 Hash 与规则门，嵌套决策证据保留 ML/首道规则状态、是否允许进入专家决策及 ML 原因码；未运行佐证器时不产生 `CORROBORATED` 或佐证字段。
- 反例回归覆盖：直连/CDP 无模型证据逐字段 parity、缺少或过期预测不被复用、合格模型按需临时预测、ML 不可用不阻断且原因一致、全局规则违规与 OOD/契约错误/畸形模型输出仍 fail-closed、离线结果只含真实 Hash/规则通过原因并保留 nested decision evidence。
- 验证：`npm run build`、`npm run human:label-check -- --sync-i18n`、`npm run human:label-check`、`test:v57-m5-decision-evidence`、`test:v57-w4-offline-gateway`、`test:v67-j58-outbound-parity` 均 exit 0；最终 `npm run verify` exit 0（日志：`C:\Users\Administrator\AppData\Local\Temp\Cogni-G-V6.8-A2-verify-rerun-20260923-2.log`）。完整门中 Windows 文件符号链接夹具为 `EPERM`，目录 junction 通过、重解析点门 `GO`；在线 ML sidecar 按门禁定义在未启动时记录跳过，不将跳过记为通过。

### A3 · 生产证据门模型维（2026-09-23，Codex / GPT-6）

- 推理强度：当前会话未暴露。负责人此前明确授权跳过 Opus 复核，由 Codex 实施、自审。文件所有权：`src/services/production-evidence-gate-service.ts`、`src/renderer/pages/page-decision-center.js`、`src/renderer/locales/en.js`、`test/domains/n1-production-evidence.js`、`test/v62-o2-admission.js`、`docs/V6.0/N1_证据门联判规格.md`、本清单。
- 无历史模型引用在 N1 七维中记为 `NOT_USED`；该状态不会产生 `MODEL_NOT_VALIDATED`，但 `MODEL_NOT_USED` 条件把等级封顶为 `CONDITIONAL`。模型格和结论显示「本次未使用历史模型参考」，未使用原因及机读码仅在技术证据中；无 schema 迁移，快照模型状态列为无 CHECK 的可空文本列。`EVIDENCE_GATE_VERSION` 升为 `N1-v2`。
- 回归覆盖全绿无模型只能为 `CONDITIONAL`、`SUSPENDED/RETIRED` 仍 `BLOCKED`、无模型条件候选 `feasible=true` 并进入准入。验证：`npm run build`、`npm run i18n:check`、`npm run test:v62-o2-admission`、`node test/v63-q1-n1-production-evidence-contract.js` 与完整 `npm run verify` 均 exit 0；活跃文档链接门通过。完整门中的离线 ML 用例按规则跳过，Windows symlink 夹具 `EPERM`、directory junction 通过。

### A4 · 停用本地反事实佐证与无据权威信号（2026-09-23，Codex / GPT-6）

- 推理强度：当前会话未暴露。负责人明确授权跳过 Opus 复核，由 Codex 实施并自审。文件所有权：`src/services/external-model-call-service.ts`、`src/main/ipc/task.ts`、`src/renderer/pages/page-decision-center.js`、`test/v57-m5-decision-evidence.js`、`test/v57-w4-offline-gateway.js`、本清单。
- 直连与离线链均移除 `recommendation-verifier` 调用；离线放行仅由 Hash 与规则门决定，证据/Manifest 不再携带 verifier 结果，也不再写入失真的 `OFFLINE_VERIFIER_CORROBORATED`。决策中心移除本地佐证徽章、SHAP 可疑引用和本地验证提示。
- 没有 ML 预测时跳过 TrustScore、SHAP 一致性及聚合值写入；存在合格 ML 预测时只写模型返回的 TrustScore 和 SHAP 证据。聚合的 `verification_score` 固定为 null；无 ML 置信度证据的旧聚合值不在决策中心展示，验证未运行不会被转成任何分值。
- 反例回归将 verifier 替换为“调用即抛错”并断言直连、离线调用次数均为 0；无模型任务不写 verdict/TrustScore/SHAP/聚合值，离线证据只含 Hash 与规则原因码并仍可进入专家决策。合格 ML 回归确认模型 TrustScore/SHAP 保留、单一 ML 置信度 0.9 聚合仍为 0.9；静态断言锁定决策中心不再引用退役信号字段。
- 验证：`npm run build`、`npm run test:v57-m5-decision-evidence`、`npm run test:v57-w4-offline-gateway`、`npm run i18n:check`、`git diff --check` 与完整 `npm run verify` 均 exit 0。完整门中 Windows symlink 夹具返回 `EPERM`，directory junction 夹具通过，reparse 门结果 GO。

### A5 · 无历史模型参考的三层披露（2026-09-23，Codex / GPT-6）

- 推理强度：当前会话未暴露。负责人本轮明确授权跳过 Opus 复核，由 Codex 实施并自审。文件所有权：`src/renderer/pages/three-tier-disclosure.js`、`src/renderer/human-labels.js`、`src/renderer/locales/en.js`、`src/renderer/pages/page-decision-center.js`、`src/renderer/pages/page-task-center.js`、A5 回归与取证、本清单、`package.json`。
- 披露只读取已完成审计动作中实际保存的嵌套决策证据；没有证据或旧格式时不推断未使用状态。L1/L2 显示“本次未使用历史模型参考（原因：…）”和六格摘要，人话原因不暴露机读码；原始 ML/规则状态与原因码只进入技术证据 L3。风险维度保持未知，不将未使用 ML 推成低风险或通过。
- 决策中心详情、任务详情与复盘报告使用同一披露组件；补齐七种 ML 未使用原因的人话标签及英文词条，并补齐 A5 引入 UI 词条的英文翻译。三页 Electron 截图用隔离 userData 和合成审计证据演示夹具，截图明确标记“合成审计证据演示”，不作为现场数据结论：[`A5-决策中心-模型未使用.png`](取证/A5-决策中心-模型未使用.png)、[`A5-任务中心-模型未使用.png`](取证/A5-任务中心-模型未使用.png)、[`A5-复盘报告-模型未使用.png`](取证/A5-复盘报告-模型未使用.png)。
- 回归覆盖最新已存证据读取、旧格式不推断、L1/L2 不泄漏原因码、L3 保留原始码、未知原因不泄漏，以及三页面共享组件集成。`test:v68-a5-ml-disclosure` 已加入 `test:quality-gates`。
- 验证：`npm run build`、`npm run i18n:check`、`npm run human:label-check`、`npm run test:v68-a5-ml-disclosure`（16/16）、`node test/v68-a5-three-page-evidence.js`（3/3 截图）、`npm run test:docs-truth`、`npm run test:doc-links` 与 `git diff --check` 均 exit 0。未运行完整 `npm run verify`；本项属于局部 renderer 与文案变更，未触及数据库、安全、鉴权或发布收口。

### E2 · 首启向导按随包工艺选择（2026-09-23，Codex / GPT-6）

- 推理强度：当前会话未暴露。文件所有权：`src/renderer/pages/onboarding-wizard.js`、`src/services/demo-data-service.ts`、`src/main/db-seeds-demo.ts`、首启工艺选择回归、相关 demo-status 回归、本清单。
- 管理员首启向导改为读取随包工艺清单，由操作者明确选择包后再执行导入；空清单与读取失败分别给出可执行提示，未选择时装配按钮禁用。工艺冲突解决使用所选包 manifest 的实际工艺码与名称，源码不再硬编码任何工艺编码。
- `demo:status` 增加 `supported_process_code`，其值直接复用演示数据种子声明；只在所选包匹配时显示并安装配套演示业务数据。其它工艺跳过针状焦演示安装并得到清晰下一步提示，避免串入跨工艺演示数据。
- 验证：`npm run build`、`npm run i18n:check`、`npm run human:label-check`、`npm run test:v68-e2-onboarding-choice`（11/11）、`npm run test:v67-j3-j2-first-run-provenance`（21 项）、`npm run test:v63-q1-productization-quicksetup`、`npm run test:v63-q1-installation-license-repository` 与 `git diff --check` 均 exit 0。首次以 `node` 直接启动需 Electron 的 `v67-j3-j2` 测试时出现环境入口错误；改用仓库定义的 `npm run` Electron 命令后通过。完整 `npm run verify` 留到 V6.8 集中收口门运行。

### E3 · 审核、执行与观察值口径（2026-09-23，Codex / GPT-6）

- 推理强度：当前会话未暴露。文件所有权：`src/renderer/pages/page-decision-center.js`、`src/renderer/pages/page-task-center.js`、`src/renderer/pages/page-feedback-center.js`、`src/renderer/locales/en.js`、E3 文案回归、本清单。
- 决策审核时输入与部分采纳输入均称“拟批准值”，留空仍表示采纳建议值；决策和任务详情把已审定的 `final_execution_value` 称为“批准值”；反馈效果表保留“实际执行值”，把后续测得字段统一为“观察结果”。对应新增英文词条。
- 验证：`npm run test:v68-e3-value-wording`（13/13）、`npm run test:v63-r2-decision-ui`、`npm run test:v60-m2-effectiveness`、`npm run i18n:check` 与 `npm run build` 均 exit 0；定向文案扫描确认旧“执行值/观察值”标签不再显示。该用语门已加入 `test:quality-gates`。

### E4 · 图谱基础就绪与高级能力成熟度分离（2026-09-23，Codex / GPT-6）

- 推理强度：当前会话未暴露。负责人明确授权 Codex 自验并跳过 Opus 复核。文件所有权：`src/shared/contracts/graph-readiness.ts`、`src/services/graph-readiness-service.ts`、`src/services/index.ts`、`src/renderer/pages/page-process-graph.js`、`src/renderer/locales/en.js`、`test/v62-w4-readiness.js`、本清单。
- 就绪报告新增 `base_readiness_status`/`base_summary` 与 `advanced_maturity_status`/`advanced_summary`。基础组由拓扑、边分类、测点绑定、计量质量、外发治理组成；高级组由衡算与约束、模型覆盖、版本历史组成。原 `overall_status`/`summary` 保留为兼容性的全项聚合，但图谱页面不再将其展示为单一就绪门槛，改为分别显示两组状态、计数和检查项。
- 无模型夹具确认 `MODEL_COVERAGE=BLOCKED`、高级能力成熟度 `BLOCKED`，基础就绪仍为 `READY`；C 类外发泄漏反例确认基础就绪依然 `BLOCKED`，没有放松安全约束。回归还验证基础/高级检查键完整划分并覆盖页面消费。
- 验证：`npm run build`、`npm run test:v62-w4-readiness`（6 组断言）、其 posttest `npm run test:v62-w1-views`（8/8）、`npm run i18n:check`、`npm run design:lint` 均 exit 0。完整 `npm run verify` 留至 V6.8 集中收口执行。

### B1 · 正式模式文件来源建任务（2026-09-23，Codex / GPT-6）

- 推理强度：当前会话未暴露。负责人明确授权跳过 Opus 复核，由 Codex 实施并自审。文件所有权：`src/repositories/task-repository.ts`、`src/main/ipc/task.ts`、`src/renderer/pages/page-task-center.js`、任务创建与 J85 回归、本清单。
- 正式模式下，无批次建任务须提供工艺码；IPC 校验当前用户工艺授权，仓储再校验工艺已登记。成功任务复用既有 `analysis_tasks.evidence_status` 标记 `file_source`；批次受控路径不变并标记 `batch_confirmed`。开发模式不新增来源标记。未加迁移。
- 任务中心正式模式默认显示“从文件建任务”，只列出用户有权访问的工艺，并在无可用批次时仍提供建任务入口。任务详情展示文件来源或批次已确认的证据依据；无权/未登记工艺会被拒绝。
- J85 `confirmWindows('task')` 单独保留已确认批次前置：无批次、未确认批次、歧义或任务与批次不符均 fail-closed，不会因普通文件来源任务的放行而生成无批次稳态聚合任务。
- 验证：`npm run build`、`npm run test:v61-t2-task-center-routing`、`npm run test:v61-t1-batch-task-pipeline`、`npm run test:v67-j85-task-batch-binding`、`npm run test:v61-r4-role-closure`、`npm run test:v61-b8-mapping-revision`、`npm run test:v67-j14-import-data-origin`、`npm run i18n:check`、`npm run human:label-check` 与 `git diff --check` 均 exit 0；完整 `npm run verify` exit 0。文档真值门核验 34 项任务状态与 19 条源码断言；文档链接门检查 298 份 Markdown / 1320 条仓库内链接，活跃范围零断链。Windows 文件符号链接夹具因权限返回 `EPERM`，目录 junction 与重解析点门通过；不据此声称真实安装态或现场验收完成。

### B2 · 文件来源逐值血缘（2026-09-23，Codex / GPT-6）

- 推理强度：当前会话未暴露。负责人明确授权跳过 Opus 复核，由 Codex 实施并自审。文件所有权：`src/services/task-file-import-service.ts`、`src/services/task-file-evidence-snapshot-service.ts`、`src/services/evidence-snapshot-autopublish.ts`、`src/services/historian-import-service.ts`、相关 IPC/renderer、迁移 v101、B2 回归与本清单。
- 模板文件导入覆盖四张任务值表；服务端保留 Excel 物理行号，逐值记录文件 SHA、工作表/行/列、导入人/时间与单位换算。单次导入事务内写值、血缘和消费记录，并发布 `BLOCKED` 文件来源快照；失败整体回滚。时序窗文件新增明确的 `file_task` 路径，复用窗口统计填值并写入同事务血缘与文件快照；原 `task` J85 批次绑定门保持 fail-closed。任务值页同时展示逐值来源及任务字段聚合来源徽标，抽屉结构化显示文件定位信息。
- 迁移 v101 新建 `task_file_evidence_snapshots`，约束文件哈希、定位 JSON、阻断状态及任务/回执外键；模板入口不再保留无血缘写值路径。B2 回归覆盖四表值与物理行定位、异常原子回滚、时序窗来源、语义指纹重算及 C1 权威生产快照隔离。为保持大页面增量维护基线，将复用徽标逻辑提取到独立模块，并同步更新 C2 接入断言。
- 验证：`npm run build`、`npm run test:v68-b2-file-lineage`、`npm run test:v63-m1-maintainability`（任务编辑页基线 4665 行）与完整 `npm run verify` 均 exit 0；完整门 1175 通过、0 失败、37 跳过，日志：`C:\Users\Administrator\AppData\Local\Temp\Cogni-G-V68-B2-verify-final-20260923.log`。验收只记仓库实现/测试轴，不据此宣称安装态或现场验收完成。

### B3—B6、H3 · 导入闭环与回归收口（2026-09-24，Codex / GPT-6）

- 负责人本轮授权 Codex 自行制定方案、自审并跳过 Opus 复核。文件所有权按 B3、B4、B5、B6、H3 行记录。
- **B3**：操作员可逐列确认服务端候选与来源单位；确认事务写来源档案及映射修订，重复表头零询问，变更表头只处理变更列；撤销传播到受影响回执/任务，权限边界仍由服务端执行。修正严格解析器遗漏合法 `source_profile.default_timezone` 的问题。回归覆盖确认、复用、表头变化、事务回滚与撤销。
- **B4**：文件来源任务在创建后按时间和原料尝试批次对齐；唯一候选自动记审计，多候选进入数据工程待办，不自动挑最近批次；无候选不阻断普通分析。
- **B5**：时序/报表导入完成页可创建或关联任务；只在本机保存回执编号及表单草稿以支持退出恢复，不保存原路径或样本内容；服务端关联使用幂等键，重复提交不重复建链。修复该面板使用未定义 `--surface-subtle` 的样式令牌，统一改用已登记的 `--bg-tertiary`。
- **B6**：按决策后的时间窗从 DCS 实测值及 LIMS 文件来源化验预填反馈；已有人工值保持权威，缺失化验继续待补，预测值不作为观察值；来源与导入行血缘写入反馈记录，界面可刷新晚到数据。
- **H3**：模板 05 同文件重放不增加记录；时序区间按含端点区间判断重叠，发现重叠整文件阻断，不写回执或样本。更新过时的相邻端点测试断言并验证独立不重叠区间与同哈希重放。
- 定向验证：`npm run test:v65-s2-seed-entry`、`npm run test:v68-b3-operator-mapping`、`npm run test:v57-a4-industrial-data-contract`、`node scripts/css-var-check.js` 均 exit 0；完整 `npm run verify` exit 0，日志：`C:\Users\Administrator\AppData\Local\Temp\Cogni-G-V68-B6-verify-final-3-20260923.log`。完整门证明仓库实现与回归通过，不代表安装态、真实出境或现场验收完成。

### C2—C4 · 出境预览、策略覆盖与重试（2026-09-24，Codex / GPT-6）

- 负责人授权 Codex 自主定方案、自审并跳过 Opus 复核。文件所有权：`src/main/outbound-preview-approval.ts`、`src/services/external-model-call-service.ts`、`src/services/outbound/outbound-policy-coverage.ts`、`src/main/ipc/model.ts`、`src/main/preload.ts`、`src/renderer/pages/page-task-center.js`、标签/i18n、C2/C3/C4 回归、`package.json`、本清单。
- **C2**：所有云端 HTTP 尝试先对最终序列化正文做标识泄漏扫描，再由本机显示完整请求体、脱敏凭据后的请求头、最终 URL、正文/请求 SHA-256、任务本地上下文、身份映射及字段映射。任务上下文仅发给本机预览窗口，不进 provider body 或确认审计。授权绑定任务及精确请求指纹；确认后重扫泄漏、重算正文/路由/请求头/策略指纹，任何变化均阻断。诊断段、工具轮、两段式及图谱纠正重试均走同一请求门。C2 安装态截图留待 Z1。
- **C3**：检查最终正文中实际出现的字段代号是否有有效分类、明确外发许可及本次受支持策略映射；禁止外发字段要求本次已应用 P0 屏蔽。未覆盖项在本机完整预览中列原因与系统管理员岗位，发送按钮禁用，主进程也拒绝审批。覆盖项整单一次确认，不增加逐字段点击。
- **C4**：重试仍进入外发方式和模型选择；每次真正发送根据正文、目的 URL、请求头与当前策略版本重新请求完整预览。只有历史审计的三类内容指纹全部精确匹配时标明“与上次确认的预览一致”；此时明细可点击展开，首次/变化请求仍默认展开。
- 验证：本轮 `npm run verify` exit 0，日志：`C:\Users\Administrator\AppData\Local\Temp\Cogni-G-V68-D5-verify-final6-20260924.log`；其中包含 build/renderer 门。另确认 `npm run test:v68-c2-outbound-preview`（7 项）、`npm run test:v63-s6-outbound-gate`、`node test/v63-h1-semantic-hash.js`（11 assertions）、`node scripts/ipc-new-handler-gate.js`（751 channels / 205 new compliant）、`npm run table:align-check`（123 paired / 44 unpaired）、`npm run i18n:check`（9784 keys / 0 missing）、`npm run human:label-check`（445 labels）均 exit 0。完整安装态截图与真实 provider 出境仍留 Z1，不据此宣称安装/现场门通过。

### H1 · LIMS 与映射回填继承导入来源（2026-09-24，Codex / GPT-6）

- LIMS 化验导入、实验室报表和映射修订回填写入 `historian_samples` 时，从所属导入回执继承 `data_origin`，避免来源默认成 `LEGACY_EXISTING` 或训练运行聚合成 `MIXED`。
- `npm run test:v67-j14-import-data-origin` exit 0，12/12；覆盖三个文件导入投影与映射回填运行时来源继承。本地受控回归不代替正式模式干净安装态对产品通道逐行复验，H1 继续待现场证据。

### D2 · 随包模型合成来源与生产预测隔离（2026-09-24，Codex / GPT-6）

- 负责人授权 Codex 自主定方案、自审并跳过 Opus 复核。文件所有权：`src/services/bundled-model-provenance.ts`、`src/main/bootstrap.ts`、`src/services/ml-model-eligibility.ts`、`src/services/ml-bridge-service.ts`、ML 状态页/原因标签、J81 与 D2 回归、`package.json`、本清单。
- `.bundled-model-origin.json` 明确记录 `data_origin=SYNTHETIC_DEMO` 与 `customer_prediction_allowed=false`；沿用旧版随包标记时也按已知合成来源解释，ML 状态页可读并披露。生产模式共享资格门重验注册模型训练快照，合成/测试来源即使遗留 `QUALIFIED` 记录也不给资格。`predict` 与 `predictEphemeral` 在健康检查或 `/predict` 前再次执行生产资格门；开发/演示模式不受真实客户上岗限制影响。未新增数据库迁移。
- 验证：`npm run build`、`test:v67-j81-factory-model`（13 项）、`test:v68-d2-bundled-model-eligibility`（6 项）均 exit 0；并经本轮完整 `npm run verify` exit 0，日志见 `C:\Users\Administrator\AppData\Local\Temp\Cogni-G-V68-D5-verify-final6-20260924.log`。安装态 P0-1b（空数据库、生产模式、随包模型在场）待现场复验；本地门证明服务级隔离，不代替装机取证。

### D1 · 时间/批次隔离生产回测及资格门（2026-09-24，Codex / GPT-6）

- 训练与资格服务已接入本厂真实来源筛选、时间顺序及适用时的批次隔离回测；历史均值和上一实测值作为朴素基准；区间覆盖率必须满足预先冻结门槛。随机交叉验证只保留为工程参考，不会单独赋予生产资格。缺负责人门槛、区间证据或目标字段时 fail-closed，不填默认数。
- `test/v68-d1-temporal-backtest.py` 与 `npm run test:v68-d1-production-backtest` 纳入本轮完整 `npm run verify`：时间/批次分离、两基准比较、区间覆盖以及随机折叠绕过负例共 7 项通过；完整日志：`C:\Users\Administrator\AppData\Local\Temp\Cogni-G-V68-D5-verify-final6-20260924.log`。
- 本地夹具通过只证明判据及资格接线，不提供首批真实本厂基线，也不替负责人冻结样本量、批次数、覆盖率等上岗数值。故 D1 保持 🔄；真实基线与负责人裁定待收，H1 安装态来源标记复验也仍未完成。

### D4 · 复算建议效果重新启用门（2026-09-24，Codex / GPT-6）

- 负责人授权 Codex 自主定方案、自审并跳过 Opus 复核。文件所有权：`docs/V6.8/业务调整决策与解决方案.md`、`test/v68-d4-recommendation-reactivation.js`、`package.json`、本清单。
- 规格要求可追溯的真实执行前后观测、同工艺/字段/单位的可比工况、查看结果前冻结的目标/纳排规则/方法/区间和失败判据、时间或批次隔离的留出验证收据及负责人批准；预测、种子、合成或无法追溯旧值均不能冒充观测值。满足证据条件本身也不自动启用，仍需新版本规格与独立复核。
- `test:v68-d4-recommendation-reactivation`（3 项）确认规格关键词、直连/离线零调用且 verifier 抛错桩断言调用数为零、renderer 不恢复佐证或复算入口；验证 exit 0。原 A4 专项行为回归已保留。

### D3 · 冷启动期如实告知（2026-09-24，Codex / GPT-6）

- 在 ML readiness 服务新增冷启动状态：只统计有效生产来源、生产批次已确认且同时有工况/化验的配对样本；分别返回零数据、积累中、已上岗或状态不可用。状态 IPC 受登录态与工艺范围授权保护，preload 提供只读入口，ML 监控区披露 N、D1 冻结的 M/K/覆盖率门槛；门槛尚未冻结时明示未定，并说明当前依据是规则与工艺知识。
- `test:v68-d3-cold-start` 覆盖来源和身份过滤、零数据/积累中/已上岗三态、冻结门槛及 IPC/preload/renderer 接线，隔离数据库回归通过；`npm run build` exit 0。本轮完整 `npm run verify` exit 0，日志见 `C:\Users\Administrator\AppData\Local\Temp\Cogni-G-V68-D5-verify-final6-20260924.log`。D1 门槛尚待真实基线与负责人裁定；三态安装态截图与数据侧对照仍待安装验收，不以合成夹具截图替代。

### D5 · 安装态 ML 效率首次实测（2026-09-24，Codex / GPT-6）

- 新增 `scripts/ml-efficiency-benchmark.js` 与 `npm run perf:ml-efficiency`。脚本从指定安装目录启动已打包 `ml_server.exe`，只绑定回环地址，复制随包模型到本次独占临时 `ML_MODEL_DIR`，使用 80 条合成样本测一次 XGBoost 训练，再对合成基准模型预热 10 次、测 100 次预测 p50/p95，并每 200 ms 采侧车 Working Set/Private Bytes；退出后核验路径边界并清理临时目录。没有云端调用，也不接触活动 userData 模型。
- 本机 CogniG 1.1.5 安装态（Windows_NT 10.0.26200 x64、i5-13400、16 逻辑核、32 GiB RAM）：合成训练 80 条用时 `1215.765 ms`；当前安装侧车训练出的合成模型预测 100 次 p50 `53.609 ms`、p95 `68.614 ms`；侧车峰值 Working Set `209.555 MiB`、Private Bytes `1149.410 MiB`（52 次采样，200 ms 间隔）。训练与预测是明确给定的合成测量夹具，不外推真实数据规模或生产模型性能。
- 原随包模型在隔离副本可加载，但预测被当前侧车以 `window_feature_schema_version_unsupported` 阻断：模型 `winfeat.v1`，侧车运行时 `winfeat.v2`。该阻断单独记入收据；预测 p50/p95 只来自随后训练的合成模型有效 ML 路径，绝不将 blocked 响应当预测时延。完整收据：[`D5-ML效率-2026-09-23T17-19-36-192Z.json`](取证/D5-ML效率-2026-09-23T17-19-36-192Z.json)。
- 验证：安装包测量脚本语法检查 exit 0；`npm run perf:ml-efficiency -- --install-root "C:\Users\Administrator\AppData\Local\Programs\CogniG"` exit 0，收据 `status=measured`、隔离临时目录 `cleanup.completed=true`。安装包自带模型被阻断是测量观察，不据 D5 推断其生产准入结论；D2 干净安装回归仍独立待现场。

### 本轮 V6.8 仓库门收口（2026-09-24）

- 完整 `npm run verify` exit 0；日志：`C:\Users\Administrator\AppData\Local\Temp\Cogni-G-V68-D5-verify-final6-20260924.log`。该门包含本轮 D1 生产回测 7/7、D2 随包模型资格、D3 冷启动披露与 Electron build/renderer 检查。
- 本轮继续定向复核：`npm run test:v68-c1-outbound-identity`（4 项）、`npm run test:v68-c2-outbound-preview`（7 项）、`npm run test:v68-c3-outbound-policy-coverage`（7 项）、`npm run test:v68-c4-outbound-retry-preview`（4 项）、`npm run test:v68-d1-production-backtest`（7/7）、`npm run test:v68-d2-bundled-model-eligibility`（6 项）、`npm run test:v68-d3-cold-start` 和 `npm run test:v67-j14-import-data-origin`（12/12）均 exit 0。
- 清单更新后的 `npm run test:docs-truth` exit 0（34 项任务状态、19 条源码断言、200 表 / 2235 列事实核验）；`npm run test:doc-links` exit 0（活跃范围零断链）。`git diff --check` 和 D5 新脚本空白/结尾换行检查无错误。仓库门只证明源码、自动回归及文档一致性；不替代清单中保留的安装态、真实工厂基线、负责人裁定、真实外发和目标用户实测。

- 复核修正后的最终全量门：`npm run verify` exit 0，外层 PowerShell 收据明确记录 `VERIFY_EXIT_CODE=0`；日志：`C:\Users\Administrator\AppData\Local\Temp\codex-v68-review-verify-final9-20260924.log`。完整序列包含 Electron build/renderer、`test:docs-truth`（34 项任务状态、19 条源码断言、200 表 / 2235 列）、`test:doc-links`（活跃范围零断链）及最终 `test:quality-gates`，其中 `test:v63-r2-reachability`、`test:v64-u234-ui` 和 V6.8 A5/B/C/D 回归均通过。仓库门结果不改变现场边界：A1/B1/B2/C2 仍等负责人复核；安装态/真实现场、D1 首批真实基线与门槛、H2 许可裁定、真实 provider 外发及 Z2 五名目标用户实测仍待，详见下节。

### 模拟验收轮（2026-09-24，Codex / GPT-6；SIMULATION_ONLY）

- 运行编号：V68-SIM-20260924-072722；收据目录：[取证/运行产物/V68-SIM-20260924-072722/](取证/运行产物/V68-SIM-20260924-072722/)。
- npm run build exit 0；18 个定向回归命令 18/18 exit 0；npm run test:ui exit 0（161.4 秒，失败 0、警告 0，隔离临时 userData，中文/英文各遍历 13 页）。
- C1/C2、D1/D2/D3、H1 均取得本轮仿真回归；Z1 用 B2–B6、C1–C4、A5、M5 和 UI 冒烟拼合了导入→任务→映射复用→出境预览→决策/反馈路径。零次 provider 请求，未使用真实工厂报表、当前安装包或活动 userData。
- Z2 建立五类脚本化角色情景并映射到回归门；另以两个隔离 Electron 进程验证 recovery draft 可跨重启保存。未把测试夹具/开发者测试记作目标用户结果；判断次数、跳转数和 Z1 操作耗时未测，UI 冒烟总耗时不能代替这些指标。
- H2 已核对当前无许可证/pack.import 能力闸及旧收据中的两种结果，但产品许可属性仍由负责人裁定；未改许可证逻辑。
- H4 已逐项完成三选一分类；历史仍欠项仍在仿真报告中列为“仍欠”，未从 V6.8 遗留账中抹除。
- 仿真边界与各条判据见 [simulation-report.md](取证/运行产物/V68-SIM-20260924-072722/simulation-report.md)；18 条命令、UI 冒烟和 Electron 重启逐项日志及零外部调用声明见同目录 manifest.json。
### 未完成项的负责人/现场阻塞证据（2026-09-24）

- **当前版本安装态（C1/C2/D2/D3/H1/Z1）**：当前工作树有未提交改动；`scripts/ml-release-build.js` 的正式 `release` 路径通过 `assertCleanRepository()` 要求干净提交。仓库现有 `release/工智策 Setup 1.1.5.exe` 最后修改于 2026-09-22 10:07，早于本轮改动，不能代表当前源码。按仓库协作规则由负责人提交；之后需在一次性 VM/Sandbox 或负责人安排的现场环境用当前包复验，并把安装收据及所需截图归档。本轮未覆盖宿主安装、未运行卸载器、未清理或迁移 userData。
- **D1 真实基线**：仓库内表格/时序文件盘点只找到测试、模板及数据工厂产物；`docs/V6.0/evidence/x4-kpi-2026-07-27/datasets/needle-coke/manifest.json` 标记 `factory_version=df-1.0.0`，对应 X4 记录说明它由数据工厂生成；生成器 `src/tools/data-factory/emitters.ts` 明示输出为合成、非真实生产数据。`test-data/gen_needle_coke_seed.py` 也标注“仅供测试，非真实生产数据”。这些文件不能作为本厂训练基线，仍需负责人提供真实来源数据。
- **负责人裁定（H2/D1/Z1）**：`ChatGPT开工提示词.md` §10 明确规定 H2 许可属性、D1 数值门槛、Z1 出境清单/调用次数/费用上限只能由负责人决定；方案决策四进一步要求 D1 等首批真实本厂数据形成基线后定门槛。本轮回归数据是合成夹具，未用它替负责人确定生产阈值，也未发起真实 provider 请求。Z1 需先准备本厂报表和精确出境预览，取得逐项内容、provider、调用数和费用上限批准后再发起。
- **H2 当前代码口径**：`src/services/license-service.ts` 的 `isPackAuthorized()` 明确在没有有效许可证时放行工艺包；这是保留的兼容行为，不能据代码现状推断产品许可裁定。负责人需先决定内置工艺包导入是否属于许可特性，再按该决定落实服务端守卫或补充许可文档。
- **目标用户实测（Z2）**：任务门要求至少五名未参与开发的目标岗位人员独立完成流程并记录理解、返工和误解次数；需要负责人组织参与者并提供实测记录。H4 的三选一分类已在本轮仿真后逐项归档；脚本化角色情景不计入真人用户实测。

### RV2 补 · 化验写任务与历史库回填的来源血缘（2026-09-24，Claude Opus 5.5）

- 由第二轮复核发现、负责人指示直接处理。文件所有权：`src/services/lab-report-service.ts`、`src/main/ipc/lab-report.ts`、`src/services/task-historian-backfill-service.ts`（新）、`src/services/historian-import-service.ts`（`queryTemporalSamples`）、`src/services/task-value-evidence-service.ts`、`src/main/ipc/process.ts`、`src/main/ipc/historian.ts`、`src/main/preload.ts`、`src/renderer/pages/page-task-data-editor.js`、`test/v68-b2-lab-historian-lineage.js`（新）、`test/domains/security-credibility-regression.js`（SHB 段）、`package.json`、`docs/reference/ipc-ml-reference.*`（重生成）。
- **化验报告写任务**（`labReport:writeToTask`）：原先直接 UPDATE 四张任务值表、不写血缘，证据依据显示「来源未识别」。现改为逐行更新，每个写入格子同事务落 `LAB_RESULT` / `FILE` / `UNVERIFIED` / 等级 B 逐值血缘（口径照同文件 `writeToHistorian`），记真实文件 SHA、单元格坐标、模板与采样时刻，挂在按「文件 SHA × 任务 × 取值口径」建立的导入回执上（回执不带时间范围，不参与时序重叠判定）。服务层不带文件来源的调用不写血缘、不冒充文件来源。
- **从历史库取时序**：原先渲染层查值后逐格调用手工改值接口，历史库来源被记成「手工录入」。现改为新接口 `process:backfillFromHistorian`，服务端按同一套最近邻口径取样本、单事务写值，每格一条派生血缘经 `historian_nearest_sample` 转换边连到样本所属导入回执的 FILE 聚合血缘；样本无上游血缘时如实为「来源未识别」并计入 `unlinked_cells`。`queryTemporal` 改由 `queryTemporalSamples` 派生，最近邻规则仍只有一份实现。
- **偏离审计共用**：从手工路径抽出 `auditFileEvidenceDeviation`，手工、化验、历史库回填三条写值路径改写文件快照覆盖的格子时都落 `TASK_FILE_EVIDENCE_DEVIATED`；手工路径行为与审计键名不变。
- **顺带修掉的隐患**：`window-aggregate-lineage-service.findUpstream` 会把「时间戳落在窗内的任意逐值血缘」当作批次窗口聚合的上游。RV2 手工血缘带了采样时间戳，会被别的批次任务误认成上游。三条路径的任务格子血缘现一律 `timestamp=null`，采样时刻只进定位信息。
- **退役**：渲染层不再需要读值出口，`historian:queryTemporal` 的 preload 桥与 IPC 处理器撤除（`rc-preload-governance` 要求无渲染层调用方的 preload 出口恰为 0，按规矩撤出口而不抬基线）；服务层函数保留。IPC 参考文档重生成（同时补上前两轮新增但未重生成的通道）。
- **SHB 旧断言升级**：`security-credibility-regression.js` 的 SHB 段原守逐格写入的三计数写法；改为在单事务新结构上守同一能力「写库失败不得伪装成历史库无数据」，未删除。
- 新门 `test:v68-b2-lab-historian-lineage` 6/6，已接入 verify 链。反例：①化验路径跳过血缘写入 → 红在「每个写入格子都有 LAB_RESULT/FILE 逐值血缘」与「化验写入应为文件来源」；②历史库回填去掉转换边 → 红在「经转换边连到导入回执的 FILE 血缘」与「历史库回填应为文件来源」；两次补丁后编译产物 sha256 逐位还原，复跑 exit 0。
- 验证：`npm run build`、`test:v67-j53-prediction-ledger-auto`、`test:v68-b2-file-lineage`、`ipc-new-handler-gate`、`ipc:contract`、`i18n:check`、`design-lint`、`empty-catch-census` 均 exit 0。完整 `npm run verify`：第一次落盘 **exit 1**（红在 `rc-preload-governance`，即上文的退役出口；后台通知曾报 exit 0，以落盘为准），修复后重跑落盘 **exit 0**，主回归通过 1177 / 失败 0 / 跳过 37（SHB 由 7 条合并为 6 条，总数 1214），新门在链内 6/6。
- 状态轴：只落仓库实现/测试轴；安装态与现场不外推。

### Z1 准备 · V6.8 功能测试干净包出包与本机清洁安装（2026-09-24，Claude Opus 5.5）

- 源码基准：负责人提交 `7363824`；出包全程未改源码（工作区仅本清单 R9–R11 裁定文字）。
- **ML 侧车重新冻结**：原 `ml/dist/ml_server/ml_server.exe`（09-18）早于 `ml/engines/training.py`（09-24，D1 时间切分回测），按 `ml_server.spec` 用项目 venv（PyInstaller 6.21.0，与 `ml/release-toolchain.json` 锁定一致）重新冻结，落盘 exit 0，新侧车 sha256 前缀 `496da784bff28485`。
- **staging**：`node scripts/prepare-fieldtest-ml-staging.js E:/cg-v68-staging-20260924-180009` exit 0；needle_coke 45 个文件全部登记信任清单；alkylation 无模型资产（随包不可预测）；`source_date_epoch=1790239643`。
- **全量编译**：移走 `tsconfig.tsbuildinfo` / `tsconfig.renderer.tsbuildinfo` 后 `npm run build` exit 0；源码与编译产物逐文件配对 540 对，落后 0。
- **打包**（干净包，不传 `COGNIG_FIELD_TEST_SEED_DB`）：落盘 exit 0。产物 `release\工智策 Setup 1.1.5.exe`，353 084 270 B，SHA-256 `2d1d74e20b602dfeab82b00b9f2add11cda26b3ab7cc5d994790e855c4329994`，`NotSigned`。包内无 `seed-db`；包内侧车与仓内新冻结版哈希一致；`auto-config.json` 不含 `license`；工艺包 19 个。上一版安装包（09-22）移至 `E:\cg-prev-release-20260922\` 留存。
- **本机清洁**：旧 1.1.5 以卸载程序 `/currentuser /S` 静默卸载，退出码 0；安装目录、HKCU/HKLM 卸载项、开始菜单快捷方式均已清除；更新器缓存移至 `E:\cg-prev-release-20260922\updater-cache`；卸载前本机不存在活动 userData（`%APPDATA%\工智策`），`%APPDATA%` 下三个历史备份目录未触碰。
- **新包安装**：`/S` 静默安装退出码 0（70 秒）；装机侧车哈希与包内一致；首启前无 userData。经 `explorer.exe` 打开开始菜单快捷方式首启（零 `COGNIG_*` 环境变量）：主进程启动，日志零 ERROR，停在 J3 首启第一屏等待人选择运行模式（此时尚未建库，符合设计）。
- 状态轴：仅运行时可达轴的装机前置；Z1 业务链与 R11 外发尚未开始。
- **首启核查**（负责人在首屏选择 PRODUCTION 并创建管理员；Claude 未使用管理员口令，以 `.db/-wal/-shm` 三件套副本只读核查）：日志「首启运行模式由用户选定：PRODUCTION」「随包演示语料整段跳过，生产库从空库起步」；迁移至 `user_version=104`，`quick_check=ok`；用户仅 1 个管理员；工艺、字段、样本、回执、任务、生产批次、注册模型均为 0；审计 6 条依次为 `RUNTIME_PRODUCTION_INITIALIZED`、4×`PRODUCTION_DEMO_SEED_BLOCKED`、`INITIAL_ADMIN_CREATED`；`app.log` ERROR 0 条；ML 侧车以装机路径启动，`ml.log` 仅有随包 needle_coke 模型旧序列化格式的 XGBoost WARNING（与 V6.7 P0-8 同一既知现象，不是错误）。

### B3 补 · 真实位号表头的首次导入（2026-09-25，Claude Opus 5.5；装机复验发现）

- **装机实测缺陷**：Z1 在正式模式空库导入 `FCC-历史数据-批次1-低苛刻度.csv`，31 列全部以 `SOURCE_PROFILE_NOT_MATCHED` 阻断、每列候选数 0，界面引导「去登记来源档案」——R3「首次点选确认」对真实报表不可达。根因：B3 只在「表头 = 字段名/别名」时给候选；真实 DCS 表头是位号（TI-1001），原 B3 回归的夹具表头恰好就是字段名，这条路径从未被逼出来（第一轮复核我只核了 B3 的权限边界，也没拿真实位号表头验证可达性）。同时发现：导入面板切到别的页再回来，已选文件与预览全部丢失（`render()` 无条件 `_resetFile()`）。
- **修法**：①操作员确认模式下，表头与字段名/别名无直接对应时给出本工艺全部无冲突字段作为候选，按「位号前缀物理量（T/P/F/L/A/J/C）一致」「样本中位数落在安全范围」打分排序；新原因码 `PROCESS_FIELD_RANKED_CANDIDATE`（待确认）、`NO_CANDIDATE_FIELD`（真正无字段时阻断，解除路径指向工艺组态）。②面板只在第一名分数 ≥3 且严格领先第二名时预选，证据分不开时不猜。③新增「不导入此列」：新判定 `IGNORED`，按「来源档案版本 × 映射 revision」持久化（迁移 **v105** `source_profile_ignored_tags`），同格式再导入不询问；导入时忽略列不产生样本、不进 `historian_unmapped_rows`。④`%`、`g/cm³`、`μg/g`、`kWh`、`Nm³` 等未登记换算关系的单位：提供「按字段规范单位原样导入」唯一选项，同单位按恒等映射不查换算表（此前 13 个字段因此被整体排除）；无单位且无物理量类别的字段按无量纲恒等映射。⑤`render()` 仅在工艺范围变化或无进行中文件时重置。
- **真实报表复验**（装机库副本 + 原 31 列文件）：31 列全部 `NEEDS_CONFIRMATION`、候选覆盖本工艺全部 29 个字段；预选 8 列，与 `位号映射-批量导入.csv` 逐一比对**全部正确、错误预选 0**；其余 23 列为真实并列（如 505℃ 同时落在两个温度字段范围），交人选择。
- 新门 `test:v68-b3-tag-header-ranking` 13/13（用仓库内真实 `fcc.cgpack` + 位号表头），已接入 verify 链。反例：①去掉排序候选 → 红 7 条（含「位号表头首次导入不阻断」）；②去掉原样导入兜底 → 红在「候选覆盖全部字段」「不会错误预选」「kWh 可原样导入」——证明正是该兜底防住了油浆灰分被错选成回炼比；③`render()` 恢复无条件重置 → 红在状态保留断言。补丁后逐字节还原、复跑 exit 0。
- 连带修正：4 个测试把迁移 head 写死为 104，改为「新库安装到 `LATEST_MIGRATION_VERSION`」「最新 head 至少含 v104」；`v67-j7-j10` 门的非阻断白名单加入两个新码，并新增 **C0b**（白名单里的码在服务端绝不经由 `blockedDecision` 发出，防白名单掩盖真阻断码；已验证能抓到现有 6 处阻断调用、注入误用可抓出）；`rb-auth-navigation` 夹具回退 v58 前先摘 v105（与 v104 同因：重建 users 会把外键改指临时表）；`readFields()` 在精简 schema 缺安全范围列时按无范围处理。
- 验证：完整 `npm run verify` 三次——第 1 次落盘 exit 1（`v61-b7-automatic-mapping`，缺列）；第 2 次 exit 1（`rb-auth-navigation`，夹具外键）；第 3 次**落盘 exit 0**，主回归 1177 / 0 / 37，新门在链内 13/13。三次后台通知均报 exit 0，以落盘为准。
- 状态轴：仓库轴成立；装机复验随重出包后的 Z1 继续。

### Z1 准备（二）· B3 补后重出包与保留数据的升级装机（2026-09-25，Claude Opus 5.5）

- 基于 `7363824` + 未提交工作区（B3 补、RV2 补、V6.8 裁定文字等 21 个文件）出干净功能测试包：侧车沿用 09-24 冻结版（Python 源码未变，时间戳仍晚于源码），新 staging `E:/cg-v68-staging-20260925-*` exit 0；移走 tsbuildinfo 后全量编译 exit 0；打包落盘 exit 0。产物 `release工智策 Setup 1.1.5.exe`，353 091 100 B，SHA-256 `985ad7922d300a32db6e41ad4f0f993c8765c3f7ded07f8fdef51463aafe0248`，`NotSigned`；无 `seed-db`、侧车哈希与仓内一致、`auto-config` 无 `license`、asar 内含 `distmainmigrations105.js` 与新服务。上一版（09-24）移至 `E:cg-prev-release-20260924`。
- **保留数据升级**：关闭应用后整目录复制 userData 至 `E:cg-userdata-backup-20260925-z1`（108 个文件字节数一致，`.db/-wal/-shm` 哈希逐一一致）；旧版 `/currentuser /S` 卸载退出码 0，安装目录与快捷方式清除，**userData 被保留**；新版 `/S` 安装退出码 0（53 秒）；经 `explorer.exe` 打开快捷方式启动。日志：先生成升级前快照 `pre-upgrade-v104-to-v105-*.db`，再「已应用 v105」；当日 ERROR 0 条；ML 侧车以装机路径启动。管理员账号与已导入的 FCC 工艺包保留，Z1 从报表导入继续。
- 状态轴：运行时可达轴的装机前置；报表导入与之后的 Z1 链待负责人在界面操作。

### Z1 · 装机界面导入→建任务→脱敏预览（2026-09-25，Claude Opus 5.5 代操作界面；负责人授权）
- 操作：正式模式装机包，数据接入选 `FCC-历史数据-批次1-低苛刻度.csv`。31 列全部为「需确认」、0 阻断；按 `位号映射-批量导入.csv` 逐列点选 29 列，TI-9901、FI-9902 选「不导入此列」→「确认并复用映射」（摘要变为自动处理 29 / 需确认 0 / 已阻断 0，已忽略 2 列）→「确认导入」（入库样本 3478、未映射位号 0）→「用这份数据建任务」（填分析目的）→ 任务 #1 已补入 29 个字段、完成度 100% → 提交审核弹出**逐项**脱敏预览（29 项外发字段：原始值、发往 AI 的值、处理策略三列可见，R5 成立）。
- 库副本核对（WAL 三件套）：来源档案 v1 approved、映射 29 条逐条与映射表一致、忽略表 2 条（revision 1）、回执 #1 imported 120 行、样本 3478 / 29 字段、`historian_unmapped_rows` 空、任务 #1 `evidence_status=file_source` 且 `production_batch_id=NULL`（R2 成立）、handoff create、四张任务值表 7+10+3+9=29、文件证据快照 fact_count 29；审计链 `SOURCE_PROFILE_PUBLISHED → SOURCE_MAPPING_REVISION_PUBLISHED → MAPPING_RECEIPT_FROZEN → HISTORIAN_IMPORT → TASK_IMPORT_RECEIPT_LINKED`。
- 装机实测发现（待定处置）：①确认页上方有一份「仅供参考」的逐列清单，下拉框同样可选，每列带「标记待管理员处理」；下方才是真正的确认表。31 列因此出现两遍，负责人此前在上面那份里操作过（TI-1001 已被标记），容易误以为选错了地方。②有单位的字段在没有安全范围时，即使源单位只有一个选项也不会自动带出（AI-4005、AI-4102、AI-4105）；FI 类单位下拉的第一项是 kg，不是字段规范单位 t。③确认前表里出现两处非预选的错误值（TI-1002 显示为「再生主风用量」、FI-6002 显示为「油浆灰分」），来源无法判定，可能是早先人工操作留下的，也可能是代操作时键入位置偏移；确认前已改正，写库结果逐条正确。④新建任务 `data_origin=LEGACY_EXISTING`，待查是否是列默认值。⑤脱敏策略对全部 29 项使用「统计扰动 P1」，反应温度 502.9→514.5 ℃（+11.6 ℃）。本任务的分析目的恰好是「提高反应温度的影响」，扰动幅度已接近要分析的操作调整量，默认策略对这类问题是否可用需要裁定。
- 外发：状态栏显示「外部模型：待配置」，在线直连不可选；按 R11 与负责人约定，在调用 DeepSeek 前停下，API Key 须由负责人在设置里配置。
- 状态轴：运行时可达轴——导入→建任务→逐项脱敏预览这一段已在装机界面走通；真实外发、决策、反馈待配置模型后继续。
- 外发阶段装机实测（同日续，负责人已在设置里填 API Key）：
  - ⑥ 模型配置：负责人填好 Key 并「设为默认」之后，库里是 `enabled=false, is_default=true`。`setDefaultProvider()` 不校验也不打开「启用」，IPC 的失败文案却写着「不存在或未启用」，还照样写了 `MODEL_PROVIDER_ACTIVATED` 审计。结果选模型弹窗报「暂无已启用的大模型」。已代为勾选「已启用」并保存。
  - ⑦ **在线外发在单人装机环境默认不可达**：`routing_config.require_outbound_approval` 表默认值为 1，调用链在 C2 逐请求预览之前，还有一道 S6「出站人工审批」闸：每 300ms 轮询一次，最长 60 分钟，没有弹窗、没有通知，待批单只出现在设置页的卡片里；同时「审批人不得是发起人」，而单人环境只有一个管理员，所以永远批不了。实测任务 #1 自 06:32:25 起停在 `calling_model`，`outbound_security_audits` 有 1 条待批，`external_call_audits` 为 0（未发出任何请求）。R7「一次分析一次外发确认」只合并了 C2 预览，这道老闸没有纳入。
  - ⑧ 预览与实际出境不一致：提交时的逐项脱敏预览列了 29 个字段（统计扰动，例如 ROT 504.9→516.6）；而审批单 `desens_field_map_json` 只有 17 个字段，取值形态也不同（ROT→40.2455、再生器密相温度→-530.8263，class A/B）。R5「看到的就是出去的」需要核对：两处是不是两套脱敏口径。

### Z1 修复（一）· 预览与出境同口径、无目标结果覆盖、设默认即启用（2026-09-25，Claude Opus 5.5；负责人裁定「按建议改」）
- **⑧ 预览与实际出境不一致（R5）**：根因是 `desensitization:previewFull` 返回的逐项值出自 `previewDesensitizedPayload()` 自带的模拟算法（无规则一律「3% 扰动、固定种子 42」），与真实管线无关：真实管线对原料/工艺指标默认用 `P2_AFFINE`（仿射变换+噪声），对结果/产品默认用 `P1_DEVIATION`（相对目标的偏差率）。修法：新增 `previewFromPipelineRun()`，逐项取本次真实管线运行写下的映射（级别就是实际策略，值就是出境包里的值）；管线没有留下映射的项标为「未覆盖」，并明示发送前会被整单阻断。IPC 不再回退到模拟算法。前端预览表和出境前检查页新增只读档：仿射 / 偏差率 / 伪名 / 未覆盖。
- **⑧-2 无目标值的结果/产品原值留在请求里**：`processLayer4/5` 只在有目标值时做偏差率，否则既不变换也不写映射，原值留在上下文里；发送前的覆盖检查因此整单阻断（装机 12 项全是这种情况）。修法：无目标值时按无量纲化同一口径（设计值→极值中点→历史 P50）转为比值；基准也缺失时降级为 Laplace 扰动（ε=2.0，与无量纲化降级同参数）；非数值一律屏蔽。
- **⑧-3（修复时发现）J60 残留清扫误伤产品层**：`processResidualRawValues` 把产品层已脱敏的主值 `current_value` 当原值又过了一遍 `desensitizeBoundValue`，导致统计扰动值被整条替换成「已剔除」，无量纲比值被再除一次基准（数值悄悄变错）。修法：该字段本次已写下的脱敏输出跳过清扫；原值直传（P3）不在跳过范围内，维持原有剔除行为。
- **⑥ 设为默认不启用**：`setDefaultProvider()` 改为「设为默认即激活」。可用的（本地，或已配 Key 的云端）一并启用；不可用的拒绝，返回 `PROVIDER_NOT_ACTIVATABLE`，提示「未配置 API Key」。
- **④ 已查明**：`task_product_result_values.data_origin` 列默认值即 `LEGACY_EXISTING`，是列默认值带出来的，不是导入逻辑写错；本轮不处理。
- **⑦ 单人环境 S6 人工审批闸：本轮未改**。按负责人裁定改为「无第二审批人时由发送前逐请求预览承担唯一一次确认」时，改动被执行环境的权限策略判定为削弱安全控制而拒绝执行；按规则不绕过，交负责人处置（授权该改动，或由负责人自行修改）。在此之前，单人装机的在线外发仍会在该闸静默等待 60 分钟后超时。
- 新门 `test:v68-z1-preview-parity` 9/9，已接入 verify 链。反例：①去掉无目标默认策略 → 红 7 条；②去掉残留清扫跳过 → 红 3 条（一次比值、误剔除、逐字一致）；③previewFull 退回模拟预览 → 红在「IPC 已不再用它」。`test:v64-b1-model-default` 扩到 15 条（新增：夹具逼出「设默认前未启用」、设默认后已启用、未配 Key 云端被拒且默认不变），反例（撤掉启用逻辑）红 4 条。均已恢复并复跑通过。
- 完整 verify 第 1 次落盘 exit 1：设计 lint `rgbaLiteralByFile page-task-center.js 20 > 基线 19`（新增的未覆盖提示条用了 rgba 字面量），已改为 `color-mix`。第 2 次落盘 exit 1：`v68-b2-file-lineage` 偶发「换算后的旧文件来源仍保留为人工修正的上游」。根因在 RV2 补自己写的 `task-value-evidence-service.ts`：取值格最新血缘时按 `ORDER BY created_at,id` 排序，而 id 是随机 UUID，原文件血缘和换算血缘落在同一毫秒时，会随机取到较早的那条。4 处都改为按 `rowid`（插入顺序）打破平局。测试新增一步，把这两条血缘的时间戳强制压成同一时刻，稳定逼出该路径。反例：dist 退回按 id 排序，6 次中 2 次红（随机）；恢复后稳定通过。两次后台通知都报 exit 0，以落盘为准。
- 完整 verify 第 3 次**落盘 exit 0**（新门 `v68-z1-preview-parity` 9/9、`v64-b1` 15/15 均在链内）。仓库轴成立；出包待 ⑦ 由负责人放行后一并进行。

### Z1 修复（二）· R12 撤除第二审批人（2026-09-26，Claude Opus 5.5；负责人裁定，改动经负责人逐项放行）
- 负责人裁定 R12：工智策是单机软件，不设第二审批人。前一轮提出的「只在无第二审批人时才跳过」这一中间方案作废。
- 外发调用链 `external-model-call-service.ts`：不再读取 `require_outbound_approval`，删除 60 分钟轮询等待；审批单照建，并在同一事务内完成「批准（`system:auto-policy`）+ 消费 + `OUTBOUND_APPROVAL_CONSUMED` 审计」，`approval_mode=operator_preview`。人工确认只在随后的 C2 逐请求完整预览发生，拒绝即零发送。写库失败 fail-closed、台账与审计原子，两条都保持不变。
- 退役：`outbound:approve/reject/getPending/listPending/listAudits` 五个 IPC 通道（`phase8.ts`）、preload `outbound` 命名空间、设置页「出站人工审批」开关与「外发人工审批」待批卡片（含详情、审计轨迹弹窗与动作注册）；IPC 基线删 4 条（595→591），接口参考文档已重新生成。`routing_config.require_outbound_approval` 列保留在库中，但已无读取方。
- 测试：`v63-s6-outbound-gate` 按 R12 重写（库里标志仍为 1 时也不等待、C2 预览恰好一次、预览被拒零外发、写库失败 fail-closed、台账与审计原子、第二审批人通道已退役；保留仓库层状态机不变量：过期不复用、不重复消费）。反例：用上一版「有第二审批人就等待」的编译产物跑，红在 `S6_RED_WAITS_FOR_SECOND_APPROVER`；恢复后通过。`v57-s2b-phase8-access` 与 `service-authorization-ipc` I3-3 改为断言通道已退役。
- 完整 verify：第 1 次落盘 exit 1（`v64-r2-diagnosis` 登录后等启动遮罩 40 s 超时；单独连跑 2 次均通过，属 verify 期间机器负载，与本改动无关）；第 2 次**落盘 exit 0**（S6 重写版、`v68-z1-preview-parity` 9/9、`v64-b1` 15/15 均在链内）。
- 出包（Z1 修复一 + 二）：侧车无需重冻（ml/engines 无更新）；staging `E:/cg-v68-staging-20260926-073948` exit 0；移走 tsbuildinfo 后全量编译，源码与产物配对 541 对、落后 0；干净包落盘 exit 0。产物 353 091 162 B，SHA-256 `4f5c65b4ed7edbc25c68b0c0d1fc628b0f02b177b0c56a22e5269ff1ea715847`。包内核验：audit 预览已走 `previewFromPipelineRun`、phase8 无 `outbound:approve`、调用链有 `operator_preview` 且不再读 `_requireOutboundApproval`、管线含无目标默认与残留清扫跳过、设默认即启用。上一版安装包移至 `E:\cg-prev-release-20260925\`。
- 升级装机：`/S` 退出码 0（64 s），保留 userData；经 `explorer.exe` 打开快捷方式启动，库仍为 v105（本轮无迁移），启动日志零 ERROR，停在登录页。Z1 待负责人登录后从任务 #1 重新发起。
- **Z1 外发实测（2026-09-26，负责人登录后由 Claude 代操作）**：任务 #1「重试 → 重新审核」回到待审核。「上下文预览」这次取的是真实管线：仿射 17 项、无量纲化 12 项、未覆盖 0 项，⑧ 在装机界面成立。「选择模型并分析 → 在线直发 DeepSeek-V4-Pro」后，没有再卡在人工审批（R12 成立），直接弹出 C2 完整外发预览：目的地址 `https://api.deepseek.com/chat/completions`，策略覆盖检查通过。**逐屏核对正文时发现原值泄漏，已点「取消并阻断本次发送」**。库副本核实：`external_call_audits` 1 行，`call_status=cancelled`，「操作者取消……未发送请求」，**零 HTTP**。
  - ⑨ **时空动态段泄漏原值**：`temporal-calculator.ts` 的 `_buildNaturalLanguage()` 把原值拼进文字（「当前值 504.92，无历史时序」），`llm-gateway.ts` 原样写入 `temporal_description`。ROT 504.92、反应温度 502.90、再生器密相温度 689.67、剂油比 5.49 等明文出境；同一字段在字段映射里走的是仿射变换。
  - ⑩ **规则段泄漏字段代码、限值和装置名**：`prompt-rendering-service.ts` 的 rulesText 直接拼 `target_scope_code`（`fcc_riser_outlet_temp` 等原始字段代码）、原始上下限（`[500, 540]`、`[680, 720]`、`[0.8, 1.4]`），描述文字里带真实名称和单元代码（`FCC-RXN-REGEN`）；未经字段代号投影，也未按字段策略变换界值（layer6 的 `desensitizeBoundValue` 没有用在这里）。
  - ⑪ 任务摘要里的来源文件名 `FCC-历史数据-批次1-低苛刻度.csv` 原样出境。
  - C3 策略覆盖检查只核验「出现在正文里的字段代号是否有策略」，对自由文本里的原值、原始字段代码和原始限值不做检查，因此这次整单判为可发送；最后是靠人工逐屏核对 C2 预览才拦下来的。
  - ⑫ 业务口径：12 项无量纲化字段都没有设计值和极值，只能以「历史 P50」为基准，而这个 P50 来自本次导入的同一批数据，比值全部约等于 1.000，AI 从中读不出产品指标的水平；17 项仿射值出现负温度（如再生器 -530.8）等物理上不可能的数，AI 无从做机理推理。
  - ⑬ 台账顺序：审批单在 C2 预览之前就被「批准+消费」标成 `sent`；预览被拒后仍显示 `sent`，而实际零发送。

### Z1 修复（三）· 出境正文原值/原始标识泄漏（⑨–⑬）（2026-09-26，Claude Opus 5.5；负责人裁定「按建议全部修复」）
- ⑨ `llm-gateway.ts` 时空动态段：`temporal_description` 改由新函数 `outboundTemporalDescription()` 生成，只含趋势与发散状态，不含任何数值。`rate/accel_dimensionless` 名字写的是无量纲，实际输出的却是原单位每小时变化量，现改为除以该字段安全范围宽度，拿不到范围就省略。顺带：图谱连线的 `flow_normalized` 此前直接输出原始流量，现与设计参数同一口径，能归一化才输出。
- ⑩ `outbound-identity-projection.ts`：替换与出口扫描共用的标识边界，从 `[A-Za-z0-9_.:/-]` 收窄为 `[A-Za-z0-9_-]`。此前 `fcc_riser_outlet_temp:`、`FCC-RXN-REGEN:` 因为后面紧跟冒号，替换和扫描都漏掉了。`prompt-rendering-service.ts` 规则段在云端路径下，界值按字段策略变换（与 physical_constraints 同一个 transform）；取不到变换（屏蔽、非线性策略、单元阶跃这类作用域不是字段的）就不写界值。
- ⑪ 本地标识清单新增 `source_file`（代号前缀 `SRCFILE`），来源为本任务文件证据快照与导入回执的文件名，以及去掉扩展名后的主干。
- **兜底扫描**：`inspectOutboundPolicyCoverage()` 新增原值扫描。正文里出现本任务任一字段的原始数值（原值本身及 1–4 位小数写法，至少 3 位有效数字，按数字边界匹配），或该字段原始安全范围/规则界值组成的 `[下限, 上限]`，就生成覆盖问题项，C2 预览随之显示原因、发送按钮置灰。本次映射为 P3_PASS 的字段豁免。
- ⑫ 代码部分：无目标值结果/产品的默认比值基准不再用历史 P50（单批导入时 P50 就出自这批数据本身，比值恒约等于 1），只认设计值或极值中点，否则走 Laplace 扰动。`desensitizeBoundValue` 对 P3_PASS 返回原界值。配置部分（操作参数原值直传）在 Z1 发送前于预览中逐项设置并列明。
- ⑬ 台账状态机加入 `consumed`：消费只推进到 `consumed`；首个云端 HTTP 真正发出时（发送守卫的唯一出口）才调 `markSent` 推进为 `sent` 并记 `sent_at`。预览被拒、零 HTTP 时停在 `consumed`。
- 新门 `test:v68-z1-outbound-leak-guard` 8/8，已接入 verify 链。7 组反例（标识边界退回、去掉来源文件名、规则界值不变换、去掉兜底扫描、去掉 P3 界值、恢复 P50 基准、消费即记 sent）各自红在对应条目；恢复后 8/8。`phase8-regression` T3 改为 consumed→markSent→sent；`v63-s6` 场景 B 断言预览被拒后台账停在 consumed。
- 完整 verify 第 1 次即**落盘 exit 0**（`v68-z1-outbound-leak-guard` 8/8、`v68-z1-preview-parity` 9/9、S6 重写版均在链内）。出包：staging `E:/cg-v68-staging-20260926-121659` exit 0；全量编译配对 541 对、落后 0；干净包落盘 exit 0，353 095 008 B，SHA-256 `1f2f508f0ac95cd2e626116401b38b417087366cf33cc6ca0b9f6ce3876160ca`；包内核验 5 处新代码都在。上一版包移至 `E:\cg-prev-release-20260926\`。升级装机：结束托盘中的旧进程后 `/S` 退出码 0（90 s），经快捷方式启动，库仍为 v105，启动日志零 ERROR。
- ⑭ **脱敏规则是死配置**（为⑫配置操作参数直传时发现）：管线的 `buildRuleMaps` 只读「激活模板 `rule_ids` 里列出的规则」，而种子模板的 `rule_ids` 全是 `[]`，所以规则表页「+新增」的规则、预览弹窗里下拉改的规则，一条都不会生效，所有字段一律走默认的仿射/偏差率。另外，规则表单的「工艺参数/中间产物」存为 `process`/`intermediate`，管线却按 `metric`/`result` 查找，即使进了模板也匹配不上。修法：规则表里已启用的规则作为基础策略直接生效；模板若列了规则清单，则以模板为准（同键覆盖）；分类归一（process/process_metric→metric，intermediate→result）。另记一个入口问题：任务退回待审核后，列表只剩「选择模型并分析」，没有入口再打开带逐项下拉的脱敏预览，本次改在「保密与审计 → 脱敏规则」页配置。
- ⑫ 配置（负责人授权，Claude 代操作，2026-09-26）：在「保密与审计 → 脱敏规则」新增 8 条「不处理（原值直传）+ 允许外发」：`fcc_rxn_temp`、`fcc_riser_outlet_temp`、`fcc_regen_dense_temp`、`fcc_feed_preheat_temp`、`fcc_main_frac_top_temp`、`fcc_stab_pressure`、`fcc_cat_to_oil`（工艺参数），`fcc_recycle_ratio`（结果字段）。库副本核实 8 行分类与策略无误。原料和产品质量指标继续按默认策略脱敏。
- 新门扩到 9/9（新增 ⑭：规则表里的 process 类规则在没有模板规则时生效为 P3_PASS）；反例（去掉规则表作基础策略）红在 ⑭，恢复后 9/9。直接调用管线的 7 个既有门（j49/j58/预览一致性/派生证据/O1b/归属隔离/两段式无量纲）均通过。
- 完整 verify（含 ⑭）**落盘 exit 0**。出包：干净包 353 095 500 B，SHA-256 `376ce31e51eabe1daac47651cf8a9ac1e1e5207126d20535a741c01f2984c938`，包内核验 ⑫/⑭ 代码都在；上一版包移至 `E:\cg-prev-release-20260926b\`。升级装机退出码 0，启动日志零 ERROR；8 条直传规则随 userData 保留。
- **Z1 外发实测第 3 轮（2026-09-26）**：上下文预览符合预期：P3 直传 8 项（即 8 个操作参数）、仿射 10 项、扰动 11 项（产品/结果的扰动值保留了量级，不再恒≈1）、未覆盖 0 项，⑫⑭ 在装机界面成立。进入 C2 完整外发预览后，**兜底扫描自动阻断**（发送按钮置灰）：9 个产品指标的全精度原值（RON 87.97150000000002、硫含量 119.61092436974788……）仍在正文里。已取消，零 HTTP。
  - ⑮ 根因：产品层同时带 `current_value` 和 `actual_value`（导入数据两列同值），各策略分支只改了前者；J60 的残留清扫也只清 `current_value`/`value_t_minus_*`，所以 `actual_value` 原样出境。修复（二）的夹具没填 `actual_value_number`，没能照出来。修法：`processLayer5` 处理完后，把与原 `current_value` 相同的 `actual_value` 同步为出境值；与原值不同的 `actual_value` 按字段策略同一变换、取不到则剔除（只在产品层处理：残留清扫若全局加 `actual_value` 会二次变换 layer3 已处理的实测值，被 J60 门红在「已处理的键不得被二次变换」，已撤回）；残留清扫整体跳过 layer6（它已由 `processLayer6` 完整变换，再清扫会二次变换）。
  - `v68-z1-preview-parity` 的产品夹具改为与真实导入一致（`actual_value_number` 等于 `current_value_number`）。反例（撤掉两处 actual_value 处理）红 3 条，其中包括「覆盖检查零问题」，即兜底扫描这次拦截的那条路径；恢复后 9/9。其余 9 个外发/管线门通过。
- 第 2 次完整 verify **落盘 exit 0**。出包：353 096 114 B，SHA-256 `4e88849cbcbf41770f0a5308351f55e6a18e8bfc44b5c89b505b4d4b4387d86b`；包内核验：产品层 actual_value 同步在，残留清扫键未含 actual_value。升级装机退出码 0，启动日志零 ERROR。
- **Z1 首次真实外发成功（2026-09-26，负责人逐屏核对后确认「确定发送」，Claude 代点）**：C2 完整预览逐屏核对通过：时空动态段不含数值；字段、单元、工段、文件名都已换成代号；原值只出现在 8 个直传参数及其界值上；产品层 `actual_value` 与出境值一致；兜底扫描与覆盖检查均零问题。第一次确认前预览被静默取消（见 ⑲），重走一遍后，在同一策略指纹 `78205c767f…` 下确认发送。结果：1 次分析、1 个云端 HTTP 请求（`OUTBOUND_PREVIEW_CONFIRMED` 1 条，无自动沿用），DeepSeek-V4-Pro 返回 HTTP 200，耗时 134.6 s，`MODEL_CALL_SUCCEEDED`，建议 3 条，证据状态 `complete`，还原后规则检查通过，任务进入「待专家决策」。台账 `consumed → sent`，`sent_at=09:59:09`（⑬ 在装机上成立）。R11 计数：分析 1/6，HTTP 1/20，费用待以供应商账单为准。
  - 3 条建议（本地还原后）：①提升管出口温度 ROT 升至 505–508 ℃（当前 504.9，中优先级）；②再生器密相温度维持 686–694 ℃（当前 689.7，中）；③反应温度升至 506–509 ℃（当前 502.9，高优先级，目标：提高汽油收率、控制产品硫，风险：过裂化、干气焦炭增加、硫上升）。置信度均为 55%。方向与低苛刻度批次的机理一致。
  - 核对中新发现（均不阻断，待定处置）：⑯ 仿射字段的窗口标准差也被套上了带偏移的仿射公式（如电耗波动 -6267.96），应当只乘系数；⑰ 原料字段名「VGO 20℃密度」明文出境：标识清单登记时的 NFKC 规范化把 ℃ 改写成了 °C，与正文原文对不上；⑱ C2 预览本机映射表里「本地原文」一栏显示的是密文；⑲ 完整外发预览沿用通用弹窗，点背景遮罩或按 Esc 就关闭，并被当作「操作员拒绝」，静默取消整次分析；⑳ 专家决策页的可调字段、目标字段，以及建议正文里的「约束」「风险」两段仍显示出境代号（`F_…`/`FIELD_…`），没有还原成本地字段名。

### Z1 修复（四）· ⑯–⑳（2026-09-26，Claude Opus 5.5；负责人裁定「一起全部修」）
- ⑯ `desensitization-pipeline.ts`：仿射分支把 `fluctuation_value`（窗口标准差）从 `a·x+b+ε` 列表中拿出，单独按 `|a|·σ` 换算；无量纲分支的标准差按 `|ref|` 缩放。
- ⑰ `outbound-identity-projection.ts`：标识清单的每个标识记录全部字面形式（`surfaces`：NFKC 形式与库里原文），替换与出口扫描对每种形式都做匹配；代号仍按规范化键计算，不变。
- ⑱ `external-model-call-service.ts` 的 `outboundFieldMappings()`：C2 预览「本地原文和值」改用 `decryptFieldValue()` 解密后展示（只在本机预览里出现，不进出境正文）。
- ⑲ `app.js` 的 `showModal` 新增第 5 个参数 `{ dismissible: false }`：点遮罩、按 Esc 均不关闭，也不显示右上角 ×；完整外发预览改用该选项，只能通过「确认并发送」或「取消并阻断」结束。
- ⑳ 新增 `restoreOutboundIdentityPayload()`，在 `outbound-completion-processor` 的数值还原（`desensitizationPipeline.restore`）**之前**调用：整串恰为代号的编码键还原为字段编码，自由文本里夹带的代号还原为可读字段名（本地原文写法）。附带效果：第二道规则校验此前按代号匹配字段，等于一直空转，现在能真正对上字段。
- 新门扩到 14/14（⑯ 出境包里该字段的标准差等于 `|a|·σ`；⑰ 含「℃」的原文写法被替换且被扫描命中；⑱⑲ 源码锁定；⑳ 编码键还原为字段编码、正文还原为原文字段名，且代号还原位于数值还原之前）。反例：⑯（标准差退回套仿射公式）红 1 条；⑰（只登记 NFKC 写法）红 ⑰⑳；⑳（还原函数原样返回）红 ⑳；恢复后 14/14。外发与建议解析相关的 11 个门（S6/C1–C4/预览一致性/M5/O1b/两段式/j58/j60）均通过。
- 完整 verify（⑯–⑳）第 1 次即**落盘 exit 0**。出包：353 098 682 B，SHA-256 `7af72dadc7ce066ffe0cfd5fec0ba67191b2ec30a7f53276553fcede53379aea`；包内核验代号还原接线与不可随手关闭弹窗都在。升级装机退出码 0，启动日志零 ERROR。
- **Z1 第二次分析的准备（2026-09-26）**：任务 #1 已进入决策阶段，「分析任务」列表与阶段筛选里都找不到它，无法克隆。改为同一文件再导入：装机上验证了映射复用（29 列自动处理、需确认 0、已按记录忽略 2 列）。确认导入后被按文件哈希判为重复（提示「该文件已于 … 导入（批次 #1）……」）。改走「创建任务 → 从历史库取时序」，新建任务 #2 时撞上 ㉒。
  - ㉑（待定）同一文件重复导入只给一闪而过的提示，完成卡片上没有「用这份数据建任务 / 补进已有任务」的入口，已导入的回执无法再次建任务。
  - ㉒ **已修**：新建任务时「从工艺图谱导入装置结构」报 `window.pidMiniSymbol is not a function`。根因：`pid-symbols.js` 只在工艺组态懒加载运行时里，而任务中心、任务数据编辑都直接调用 `pidMiniSymbol`，本次启动没进过组态页就报错。修法：`index.html` 首屏常驻加载 `pid-symbols.js`（它加载时不依赖 X6，`registerPidSymbols` 在调用时才检查 X6），并从懒加载清单中移除，避免重复执行重置注册标记。`v56-g4-performance-static` 相应更新：X6 等图谱栈仍须懒加载；新增断言要求 pid-symbols 常驻、先于这两页加载，且不在懒加载清单中。
  - ㉑ **已修**（负责人裁定「一起修完」）：`historian-import-service` 遇到重复文件时，改为抛出 `DuplicateImportError(batchId, importedAt)`；IPC 返回 `IMPORT_DUPLICATE_FILE`，并附带 `duplicateBatchId`/`duplicateImportedAt`。导入面板识别到后，按原回执编号取 `getBatchDetail`，接回那份回执的完成页，标题为「该文件已导入过（回执 #N，时间），以下操作基于这份已有回执」，「用这份数据建任务 / 补进已有任务」照常可用：建任务按 B5 幂等回放到原任务，补进已有任务可挂到新的草稿任务上。`v68-b3-tag-header-ranking` 扩到 14/14（同一文件二次导入抛带原回执编号的错误，面板与 IPC 接线用源码锁定）；反例（改回普通 Error）红在对应条目，恢复后 14/14。
- 完整 verify（含 ㉑㉒）**落盘 exit 0**。出包：353 099 740 B，SHA-256 `dcde3eac78809b0513621e68c6232f2a827ff04cb23571d17ed3bf994835653c`；包内核验 pid-symbols 已常驻、重复导入接回完成页已接线。升级装机退出码 0，启动日志零 ERROR。
- **Z1 第二次真实外发（2026-09-26，负责人确认「确认发送」）**：路径为新建空任务 #3，再在「数据接入」对同一文件走 ㉑ 接回回执 #1，然后「补进已有任务 #3」（29 个字段）。提交审核时，逐项预览显示真实管线口径（直传 8、系统默认仿射 10、扰动 11，保真度 96%）。C2 预览核对：⑯ 仿射字段标准差为正且已缩放（电耗 0.0239）；⑰ 含 ℃ 的字段名已换成代号；⑱ 本机映射表显示明文；⑲ 无 ×、点遮罩不关闭；策略指纹不变（`78205c767f…`），覆盖检查与兜底扫描零问题。第一次预览因超过 10 分钟超时被取消（台账 #6 停在 `consumed`，零 HTTP，⑬ 成立）；重走一遍后发送：HTTP 200，耗时 120.3 s，建议 2 条，台账 #7 为 `sent`。R11 计数：分析 2/6，HTTP 2/20。
  - ⑳ 装机成立：建议的 `action_target_code`/`action_target_name` 为 `fcc_rxn_temp`/反应温度、`fcc_cat_to_oil`/剂油比，决策页「依据字段」显示真实名称；**第二道规则校验首次真正对上字段**：`rule_status=violated`，在 `fcc_regen_dense_temp` 上给出「燃爆裕度」软警告（此前代号不还原，规则校验一直空转「通过」）。
  - ⑳-b（待修）风险文本「需监控单元7密相温度F_1677E283C0682E89EB47不超过720℃」里代号残留：还原正则的前缀允许中文，贪婪匹配把前面的「单元7密相温度」一并吞进匹配，整段在清单里查不到。另有模型把代号截短成「F_69」，这类残片无法还原。
  - 2 条建议（本地还原）：①反应温度升至 506.5–510 ℃（高优先级，目标：提高汽油收率、控制产品硫）；②剂油比升至 6.0–6.2（中，与 ① 协同，风险：焦炭产率升高、再生器负荷增加）。
  - ㉓（待定）登录后若恢复到「任务数据编辑」页但没有选中任务：全屏模式隐藏了侧栏，空白状态又没有返回按钮，操作员被困住（本次借「分析发现汇聚」绕出）。㉔（待定）「补进已有任务」遇到已有结构的任务会整单拒绝，而拒绝原因没有指向正确工具（「从历史库取时序」），下拉框也照样列出这类任务。㉕（待定）「从历史库取时序」只写工艺参数的当前值、T-1、T-2 三列，不写「实际值」，也不管原料和产品，所以「先建结构再回填」填不满任务，提交不了审核。

### Z1 修复（五）· ⑳-b、㉑–㉕（2026-09-26，Claude Opus 5.5；负责人裁定「全部修」）
- ⑳-b `restoreOutboundIdentityPayload`：自由文本改为按清单里已知代号精确子串替换（长的先替），不再用正则猜代号起点（前缀允许中文时贪婪匹配会吞掉前面的中文）。模型自己截短的代号残片（如「F_69」）不在清单里，按原样保留。
- ㉓ 编辑页空状态加「返回分析任务」按钮（复用 `tde.exitEditorFullscreen`）；`_restoreLastPage` 在没有当前任务时，把恢复目标从全屏编辑页改为分析任务页。
- ㉔ 补入冲突的拒绝语追加出路：「若这些字段是从工艺图谱导入的空结构，请到该任务的数据编辑页用『从历史库取时序』回填；也可以新建一个空任务后再补入」（拒绝本身保留：补入会整套新建结构，放行会造成重复）。
- ㉕ `task-historian-backfill-service` 改为按表描述驱动：工艺参数的时序三列沿用原口径，实际值为空时补 T₀；原料 `value_number`、产品 `current_value_number`/`actual_value_number`、中间产物 `current_value_number` 为空时补 T₀，已有的数不覆盖；每个写入格子照旧落派生血缘并经转换边连到导入回执，偏差照旧审计。回填对话框说明同步更新。
- 门：`v68-z1-outbound-leak-guard` 15/15（⑳-b 用例为「代号前紧贴中文」；㉓ 源码锁定）；`v68-b2-lab-historian-lineage` 7/7（实际值补 T₀，每行 4 条血缘；产品与中间产物空格补 T₀，已有当前值 42.5 不被覆盖；未连通格子 4 个）；`v68-b5` 断言冲突拒绝语含正确出路。反例：⑳-b（改回整串匹配）红 ⑳；㉕ 去掉实际值补 T₀ 红 2 条；㉕ 产品改为覆盖红「已有的数不覆盖」；恢复后全绿。
- 完整 verify 第 1 次落盘 exit 1：主回归 1176/1/37，失败项为 `SHB-5`（RV2 补时写的源码形状断言，要求 `cells.length === 0` 后紧跟 no_data 计数）。㉕ 之后，只补空格时，「已有值、无需补」的行也会 cells 为空，这类行不应计为没数据，因此现在只在整行无任何命中时计入 no_data。能力未变（b2 动态断言「无样本字段计入 no_data」通过），据此更新该断言的写法并注明功能口径由 b2 动态守。
- 第 2 次完整 verify **落盘 exit 0**（主回归 1177/0/37）。出包：353 101 603 B，SHA-256 `7f4a905fbf0abb212703f225209460056384544828fef2cfa5bb6915f1283473`；包内核验 ㉕ 的四层回填在。升级装机退出码 0，启动日志零 ERROR。
- 装机实测（2026-09-27）：任务 #2 在数据编辑页重跑「从历史库取时序」（T₀ 2026-06-03 12:00，间隔 120 分钟），原料 7/7、反应-再生区 8/8、主分馏区 1/1、吸收稳定区 1/1、中间产物 3/3、产品质量 9/9 全部补满，完整度 100%，「提交审核」可用 ⇒ ㉕ 装机通过。㉓：本次登录恢复到「决策分析」页，未落到空编辑页，该路径未在装机上触发，仅有源码锁定。⑳-b 待下次分析回包时看。
### Z1 修复（六）· ㉗㉘ 决策弹窗 + ㉙ 经济下线漏网普查（2026-09-27，Claude Opus 5.5；负责人「按你建议继续」）
- 业务决策（负责人授权按建议）：任务 #3 剂油比采纳、反应温度部分采纳 507.5 ℃（软警告，半步走）→ 已完成决策；任务 #1 ROT 采纳、再生器密相温度维持采纳、反应温度部分采纳 506 ℃（与 ROT 同量不叠加），待点「完成决策」。任务 #1 建议里残留 F_ 代号是 ⑳ 修复前的历史数据，不做抢救。
- ㉗ 采纳弹窗/部分采纳的「决策备注」从未随决策提交（`confirmDecideRec` 不读 `#decideNote`，部分采纳内联表单没有备注框），`recommendations.expert_feedback_note` 恒 NULL，而反馈闭环与下次分析的历史上下文都读它。修：`_doDecideRec` 带 `expert_feedback_note`，两条路径都读备注，部分采纳补备注框。门：`v68-z1-outbound-leak-guard` 渲染层行为用例（vm 执行真函数、断言发出的参数），反例（备注写死 null）红在「采纳弹窗的备注没有发出去」。
- ㉘ 采纳弹窗把建议范围标成「物理安全区间」；改为「建议范围」，旧 en 键删除。
- 未复现：任务 #1 再生器那条第一次「确认采纳」静默未落库（无 toast 可查、无审计行、重试成功），只记账不认定缺陷。
- ㉙ 经济下线漏网（负责人现场看到决策卡上的「经济推演」）。根因：E1/E2 普查按「调用经济通道」找依赖、隐藏完整性门只守侧栏与通道，**只 switchPage 过去的按钮**和**经别的服务间接用经济计算/写经济表**都在扫描面之外。本次逐处修：①决策卡「经济推演」按钮 ②任务菜单「经济核算」（两处点了都会被 switchPage fail-closed 弹回驾驶舱）③培训评分直调 What-if 经济层、经济+能耗占总分 30%——关闭态改走预测层、两维 null 不计分、权重在安全/质量上归一、界面不显示 ④配置变更集「账套价格」域——关闭态下拉不出、服务层 addItem/apply/registerAutoApplied 拒收 ⑤驾驶舱聚合关闭态不再读经济表 ⑥审计中心「标记经济字段」按钮 ⑦放大报告导出说明按开关给六章/七章 ⑧演示数据说明去掉「配套价格账套」。
- 门：`v65-e1-econ-offline` 补两条扫描——③-b 渲染层所有指向经济页的入口必须在 `moduleEnabled('economics')` 条件下（驾驶舱经营场景豁免并自检其前提）；④-b 经济模块之外的服务/IPC/仓储若调用经济计算层或写经济表必须看 `isEconomicsEnabled()`（行业包导入按「数据保管」豁免）。两条都带失明自检；反例：回退决策卡红在 `page-decision-center.js:1212`，回退培训服务红在「调用经济计算层却不看总开关」。行为门：`v64-r4-partial` 关闭态断言下拉无该域、服务层拒收、系数不变；`g3c` SG3c-7 关闭态断言拒收且不落库；`v60-review-b2` 与域无关的管理员编辑用例改用极值域；`v68-z1-outbound-leak-guard` 断言关闭态培训评分不含经济维。
- ㉙-b 完整 verify 连带：`v57-s2c-dashboard-access` 默认驾驶舱聚合带经济快照；关闭态改为断言显式下线且不带快照，打开态照旧验 owner 过滤（verify:econ 覆盖）。两条关闭态说明补 en 键（i18n 门）。
- ㉚ `verify:econ` 落盘 exit 1（S11 经济审计）——**既存**：9-24 起完整三年语料生成路径已断，verify:econ 为发版前低频链、此后未跑，夜间链 `test:v65-heavy` 的 s3/s7 同样断。逐层修（每层都是上一层修好才照出来的）：
  1. 导入服务 9-24 起整文件拒收时间重叠回执；开发/演示模式首启植入的内置演示时序（稳态配对示例 + 化验报告示例，`builtin-needle-coke-demo`，2026-06）与工厂语料同工艺同时段 ⇒ 第一片即拒。规则本身正确（回填取样不排除演示样本，放开会把演示值取进真任务），改种子工厂导入前退役这批内置演示时序：只删其回执/样本/稳态窗三类行，被任何外表引用则停下报错不猜级联。
  2. J21「任一回执 C/D ⇒ 整字段全局排除」把四个稳态关键 MV 全部排除，而四个化验标签的滞后配对各只绑其中一个 ⇒ 配对恒空。改两层口径：整体序列不合格才全局排除；回执级 C/D 只让该回执的样本不入选；配对改为「预览→剔除对齐窗或同键样本落在不合格回执上的→提交」（化验时刻在半天切片交界时会对齐到上一份回执的窗）；无序列评估的字段一并排除。
  3. J69（9-19）起能力门槛的逐目标标签/OOD 两维按能力声明，不声明却写值整份 fail-closed；种子仍给 8 项一律写满 ⇒ dag 等 6 项门槛作废。改按 `productionDimensionsOf` 写；`v65-s7-s10` 的 OOD 反例同步只压声明了 OOD 的能力。
  4. 09-14 备注前缀改成人读「演示数据」后，时滞配置的包标记仍按旧 `V65_SYNTHETIC_DEMO%` 匹配 ⇒ 0 行归包。改按实际备注认领。
  5. J53 起预测落库自动登记台账：种子预测不带保形区间 ⇒ 1200 行无区间；种子反馈先于预测（与现场相反）⇒ 化验回录时的自动回填从未触发、实绩全空。改为预测带 `conf_lo/conf_hi`，存完预测后按反馈实测走产品入口 `backfillActualFromTask` 回填。`v65-s3` 该断言补失败现场。
  - 实测：S11（打开态）、s3、s7、s12、r41 单跑全部 exit 0；3 天语料主链门 `v65-s2-seed-entry` 仍 exit 0。
- 收口：完整 `npm run verify` **落盘 exit 0**（主回归 1177/0/37）；`verify:econ` **落盘 exit 0**。出包 353 102 650 B，SHA-256 `dac270f5829c24a2b3d2c13e1985c8bcdfae3c6204eb591f7d6bd48891ad0c38`（staging 20260927-133855，epoch 须用本次 staging 打印的 1790470191，沿用旧 epoch 会被信任清单闸拒绝）；包内核验 ㉗ 备注、决策卡经济入口门控、培训与变更集的开关判断均在。升级装机 exit 0，explorer 启动 `[ML] 已启动`，零 ERROR。夜间链 `test:v65-heavy` 全量复跑见下条。
- 装机（dac270f5 包）：决策卡「经济推演」、任务菜单「经济核算」均已消失；任务 #1 完成决策，两个任务进入反馈列表。
- ㉛ **外发原始值泄漏（覆盖闸在 C2 预览拦下，未发送）**：任务 #2 提交后，完整外发预览报「蒸汽消耗［fcc_energy_steam_amount］正文含原始数值 62.8」——即 `value_t_minus_1`。根因：上下文包里 T-1/T-2 的键名是 `t_minus_1`/`t_minus_2`（task-context-builder 改名），残留清扫 `RESIDUAL_KEYS` 只认库表列名；守它的 `TC67-J60` 夹具恰好写库表列名，真实包里从不出现该键 ⇒ 门恒绿、修复在生产上是死的。㉕ 回填补满 T-1/T-2 后泄漏显形。修：清扫两种键名都认；J60 夹具改用组装器真实键名，普查按组装器源码现取「列→包键」判定（改名即被抓）。反例：退回旧清单 J60 红 2 项。
- ㉜ 预览被拦/未确认后失败弹窗仍给「查 ML / API Key」通用话术：拒绝消息加原因码 `OUTBOUND_POLICY_COVERAGE_BLOCKED`（点名字段与原因）/`OUTBOUND_PREVIEW_NOT_CONFIRMED`，`_BLOCK_REASON_GUIDE` 补两条指引。门：`v68-z1-outbound-leak-guard` 18/18（vm 执行真实 `_blockReasonGuidance`）。
- 夜间链 `test:v65-heavy` 全量复跑落盘 exit 1，逐项：`r56-no-silent-holdout` 的「time_rolling 不声明时间字段」已被训练引擎前移到 set_schema 拒收，不再是「验证不可用」触发方式 ⇒ 移出用例表、新增 S7 断言 schema 拒收，GREEN；链中其后 r57/r58 单跑 exit 0；`v62-g1-characterization-online` 报 3 处偏移，逐键比对全是 09-17 训练输出新增的 `skill_score`/`skill_negative_folds`/`label_std`（既有值零变化），按门的重刷口径更新在线 golden，比对模式复跑 exit 0。
- 收口（㉛㉜ + 夜间链）：完整 `npm run verify` **落盘 exit 0**（1177/0/37）。出包 353 103 315 B，SHA-256 `b0d66f10d0062f131adba5726029ad5a18c764f93bde43a9a869b4e23ab728d6`（staging 20260927-154257，epoch 1790470191）；包内核验 T-1/T-2 清扫键名与外发拒绝原因码均在。升级装机 exit 0，启动零 ERROR。
- 装机（b0d66f10 包）：任务 #2 直接重调，完整外发预览覆盖检查全通过、无原始值（62.8 已消失），负责人确认后发送（R11：分析 3/6、HTTP 3/20）；分析 15:57 完成，2 条建议。⑳-b 装机通过（「剂油比 安全槽位为[5,9]」等紧贴中文的代号已还原）。
- ㉝ 字段名被劈成「单元7密相温度」出境：`scrubOutboundText` 第 2 步把设备名（「再生器」）直接换成「单元N」，嵌在字段名「再生器密相温度」里的设备名一起被换，身份投影再也认不出整个字段名 ⇒ 既不成 FIELD_ 代号、回来也还原不了（建议正文出现「单元6密相温度」）。修：设备名替换前先用占位符保护含设备名的完整字段名，替换后放回交给身份投影整体代号化（字段名不在清单时，设备名本身仍由投影换成 UNIT_ 代号，不泄漏）。反例：撤掉保护 ㉝ 红（19/20）。
- ㉞ 自由文本里回显的脱敏数值被当真值展示：产品硫走 STAT_PERTURB 外发 114.8746，建议风险说明写「产品硫（…，114.8746 μg/g）」，代号已还原而数字仍是扰动坐标。新增 `outbound-value-echo-restore`：结构化还原之后，对本任务非直传、非代号且 ≥3 位有效数字的映射做精确字面回填（两侧不紧挨数字/小数点；同一脱敏串对应多个原值即跳过；模型自算的新数不碰）。
- ㉟ 决策页两处「看不懂」（负责人截图）：①决策流水线在无可执行清单/已上岗模型且从未运行时，整块九个输入框 + 六个「等待主进程权威结果」恒不可达——改为一行可展开说明「决策流水线未启用：…不影响下方逐条采纳、部分采纳或驳回」；可运行时字段旁显示中文名、当前值取 `current_value_at_proposal`（此前读不存在的 current_value 恒空）、未启动的步骤显示「未启动」。②建议卡四格恒「未知」：规则格改用本页已真跑的第二道检验逐字段取结论（已通过/软警告/硬违规）；模型资格与 OOD 在无本地模型参与时显示「本次未使用本地模型」；数据等级由 `recommendation:listByTask` 附带 `input_quality_grade`（该字段本任务输入格血缘最差等级，无记录显示「未评估」）。
- 门：`v68-z1-outbound-leak-guard` 21/21（㉝ 真调清洗；㉞ 回显还原含短数字/歧义/长数字子串/直传四个反例 + 回包接线；㉟ 等级取最差与缺失不冒充）；`v63-r2-decision-ui` 补收起态/就绪态断言；i18n 补 8 键。过程事故：一次反例注入用 `node -e` 往源码写进 2 个 NUL 字节、另一次 heredoc 吃掉正则反斜杠致测试文件语法错误卡住 electron——均已恢复并核验（0 NUL，差异回到 17 行）。
- 收口（㉝㉞㉟）：完整 `npm run verify` **落盘 exit 0**（1177/0/37）。出包 353 107 601 B，SHA-256 `9766d30bbf3c3adbd6dc7ffbf4181fb0f2edd48cb93733995fb90d7153e3f103`（staging 20260927-171004）；包内核验回显还原模块、决策页收起态与四格文案、字段名保护均在。升级装机 exit 0，启动零 ERROR。
- 装机（9766d30b 包）：决策流水线收成一行说明；建议卡四格为「B 级 / 本次未使用本地模型 ×2 / 已通过」，㉟ 装机通过。
- ㊱ 同页「本次模型参考」块（A5 ML 未使用披露）规则格画红色「未通过」、数据等级与风险写「未知」：该规则是分析前的输入侧平台元规则（G2–G5），本次只命中 1 条软警告、照常分析。改为按命中级别分档（软警告→「输入提示 N 项」橙色，硬违规→「输入越限 N 项」红色，原文放悬停），数据等级/风险指向「见各条建议」。门：`v68-a5-ml-not-used-disclosure` 补软警告断言。
- ㊲ **负责人裁定「按建议收窄」，已修**。实查根因两层：①介质匹配按子串包含，CO 的英文别名「co」命中了「轻循环油 LCO」——FCC 图谱里根本没有 CO 边（纯缺陷）；②自燃点兜底对「任意温度测点」判，不看测点是否在该介质流经设备、也不区分燃烧设备。修：新增 `shared/substance-medium-match`（纯字母数字别名按词边界，中文仍子串），规则引擎与本地上下文包安全参考两处同用（后者同样会把 CO 安全参考注入给模型；放大推演那份是精确匹配，无此问题）；自燃点兜底只看该介质边两端设备上绑定的温度测点，未绑定无法定位的不报，`equipment_class`/`node_type` 属燃烧设备（regenerator/furnace/fired_heater/heater/incinerator/combustor/flare/boiler/thermal_oxidizer）的不报。氧含量爆炸区间一支未动。门：`domains/platform-safety-net` 新增 S58-6b（LCO≠CO、真 CO 仍命中）/S58-6c（流经设备报、无关设备/燃烧设备/未绑定不报），领域单跑 27/27；反例：退回规则引擎 2 条红。
- 业务决策（负责人「都按你建议来」）：任务 #2 剂油比采纳、反应温度部分采纳 506.5℃，已完成决策；决策备注两条均落库（㉗ 装机通过），采纳弹窗显示「建议范围：5.3 ~ 5.8」（㉘ 装机通过），部分采纳内联表单带备注框。三个任务均进入「反馈与验证」。
- 反馈环节未提交：反馈表单要的是「按建议执行后」的实际执行情况与结果；手头历史数据只到 2026-06-03（执行前），没有执行后的实测。编造会作为闭环证据进入经验草稿与回测（记忆「测试数据不得计入证据」），待负责人定数据来源。另：无本地 ML 预测时反馈表单只有三个文字框、没有结构化实测值录入区，闭环无法计算建议有效性——记账待议。
- **Z1 本轮收尾（负责人裁定反馈选项 3）**：反馈环节留待有真实执行后实测再走，不提交验收测试反馈（避免假数据进经验草稿与回测证据）；Z1 验收到「专家决策」为止——三个任务（#1/#2/#3）均已完成决策。遗留待议：无本地 ML 预测时反馈表单缺结构化实测录入区，闭环无法算建议有效性（V6.8 R1 解绑后这是常态）。
- 收口（㊱㊲）：完整 verify 第 1 次落盘 exit 1（SG5C-11：三层披露组件新增 5 个键写在 en.js 双引号区，该门只认组件专用单引号区；且门在首个缺失处即停，只报 1 条）→ 移入单引号区；第 2 次主回归 1179/0/37 但链尾 `v64-r2-diagnosis` 40s 等待超时（单跑 exit 0，既往同类环境性超时）；第 3 次 **落盘 exit 0**（1179/0/37）。出包 353 109 079 B，SHA-256 `22cb523c7bc6fe18cdfe887c5f7511852e09f1037df89a4946b9464dcf0a68f7`（staging 20260927-180154）；包内核验介质词边界匹配、燃烧设备排除、披露分档文案均在。升级装机 exit 0，启动零 ERROR。
- ㊳ 克隆任务在正式环境恒失败（负责人要求克隆任务 #2 重跑分析以装机验证 ㉝㉞㊱㊲ 时撞上）：反馈页「⋯ → 克隆任务」报「PRODUCTION 模式创建文件来源任务必须指定工艺」。`taskRepository.cloneTask` 只复制名称/类型/目标等文字字段，没带 `process_code`、`production_batch_id`、`forced_routing_policy`，而 createTask 在 PRODUCTION 下要求文件来源任务必须指定工艺。修：三者随任务定义复制，批次仍由 createTask 按运行模式重新校验，不放宽。门：`v68-z1-outbound-leak-guard` ㊳（22/22），反例：去掉工艺复制即红。注：克隆只复制任务定义，不复制数据树——新任务需再用「从历史库取时序」回填。 收口：完整 verify **落盘 exit 0**（1179/0/37）；出包 353 109 254 B，SHA-256 `d4b943cbf3dffd9a853ebe0c0f1c8d6f8077503105624f7f46c49051a3ad8329`；包内核验工艺复制在；升级装机 exit 0。
- 装机（d4b943cb 包）：反馈页克隆任务 #2 成功（㊳ 装机通过）→ 新任务 #4 从图谱导入结构、历史库回填 T₀ 2026-06-03 12:00 补满 → 提交；完整外发预览覆盖检查通过，但 **㉝ 未修彻底**：layer6 字段名仍为「单元7密相温度」。
- ㉝-b 根因：设备名 → 「单元N」的替换在出境链路上有**两处**——`scrubOutboundText` 第 2 步（上轮已修）与 `stripStructuralIdentifiers` 末尾的整包 JSON 兜底（经 aliasNode 拼出「单元N」，上轮按「'单元' +」字样普查未搜到）。修：抽出 `replaceDisplayNamesKeepingFieldNames` 共用入口，两处都经它做字段名保护。装机库副本实测两条路径均保住「再生器密相温度」、独立设备名照常替换。门：`v68-z1-outbound-leak-guard` ㉝ 补整包兜底断言（22/22）；反例：退回旧 outbound-scrub ㉝ 红。
- 负责人裁定「取消这次、新包一次验完」（省一次真实分析额度）：预览超时自动取消，审计为 `MODEL_CALL_FAILED / cancelled`，错误原因带 `OUTBOUND_PREVIEW_NOT_CONFIRMED`（㉜ 装机通过），未发送。 收口（㉝-b）：完整 verify **落盘 exit 0**（1179/0/37）；出包 353 109 626 B，SHA-256 `04504981b01573aa09dfeaf0b719c86853fb46e87d83799538a08cfeb9de8c94`；包内核验共用字段名保护入口在；升级装机 exit 0。
- 装机（04504981 包）任务 #4 重调：第一次预览在负责人确认时已超 10 分钟自动取消（未发送）；重新生成后复核同口径再发送（请求 `b95e4827…`，额度 4/6，耗时 124 s，2 条建议）。发送前逐字核对请求体（65 KB）：「再生器」「密相」「单元7密相温度」0 次，再生器密相温度整体为 `FIELD_2015AC9…`（含硬约束 [680, 720] 处共 6 次），设备位号 / 图谱节点 / 工段与产品编码 / 原始字段码 / 任务编码 0 次，覆盖检查无阻断——**㉝ 装机通过**。
- **㊱ 装机通过**：模型参考块规则格为绿色「通过」（此前红色「未通过」）。**㊲ 装机通过**：`rule_check_logs` 任务 #4 共 5 次、自燃告警 0 次（原任务 #2 同工况 2 次）。**㉞ 本次未触发**：模型未复述任何 P2 / 扰动数值（21 个扰动值的真值与出境值在建议文本中均 0 次），仍只由 `v68-z1-outbound-leak-guard` 守着，不另耗额度补触发。
- 观察（不修）：建议 risk_notes 出现「再生器温度再生器密相温度」——模型把设备代号与字段代号连写，还原后语义重复；非泄露、还原正确。
- ㊴ 出境代号被数值标记劈开（任务 #4 装机发现）：推理摘要显示「当前F_E9BFE0[待本地证据复核]C5BF8AF1DAFC8为503.6℃」，代号未还原成「反应温度」；同句「采用[待本地证据复核]–[待本地证据复核]℃保守区间」。根因 `llm-output-policy-service` 的数值正则只有「前一字符非字母/下划线」的回看，在 `E03C` 里从 `3`（前一字符是数字 0）起匹配——该步在 restore 之前，十六进制代号里「数字接数字」极常见，劈开后回程认不出，属普遍缺陷。修：正则先整体吞掉标识符形态的词、数字只在词外匹配；每条建议自己的结构化数值（magnitude 区间等）在它自己的推理摘要里复述不算自造（仍过规则复核与专家审批），区间外新数值照旧标记。门：`v60-o1-llm-output-policy` 补一段（代号原样 / 本条区间不标 / 事实值不标 / 只标 520）；反例：退回旧正则 → 红在「代号必须原样保留」、红态文本与装机一字不差；去掉本条数值白名单 → 红在「本条建议自己的区间不得被标记」。**顺带发现 `test:v60-o1-llm-output-policy` 自 V6.0 起从未接进任何链**（package.json 只有定义），已接进 verify:body；粗扫另有 38 条疑似孤儿 test 脚本，另开任务逐条核实。收口：完整 verify 第 1 次落盘 exit 1（`v64-u234-ui` 首启建管理员一步 90 s 超时，单跑 18/18 exit 0，时序抖动），第 2 次 exit 0 但未含 O1，接链后第 3 次落盘 exit 0（1179/0/37，O1 已执行）。出包 353,109,970 B，SHA-256 `c1dafd70cfac557883d62ba6f6a4c8a1e352c3c2672f4ceeaac9e2e5ca71879e`（asar 内已含 IDENTIFIER_RE / ownNumbers）；升级安装 exit 0，explorer 开 lnk 启动至登录页，负责人登录后决策页任务 #4 正常渲染。㊴ 不另耗额度装机复验（装机原文已在门内逐字复现）；任务 #4 的旧摘要为旧包落库，不回改。负责人裁定：任务 #4 为验证用克隆任务，不做采纳/驳回；Z1 决策环节以任务 #1–#3 为准，本轮收尾（额度 4/6、HTTP 4/20）。
- ㊵ 孤儿门普查（㊴ 顺带发现，负责人「按你建议来」）：粗扫 38 条 test 脚本不在任何链里；按「链根 → npm run → 被调用文件 → 文件内调用的测试文件」可达性复核后，经济类由 `verify:econ` 按路径调用、R22–R30 由 R6 交付门 `runSpawnedGate` 调用（`v65-delivery-routing.js` 写明入口仅人工聚焦用），均非孤儿；**真孤儿 18 条**：V6.0 G6a / 外审 B4 / B5，V6.2 G4 / I5 / I6 / I7 / W1 / W2 / W3 / H1 / H2 / H4，V6.4 O64-3，V6.5 R34，V6.7 J84 / J85，V5.7 P16 网关 E2E。交付记录里都写着「npm run … 通过」，从未接链。逐条单跑（退出码落盘，并核对每条的通过行确实跑了断言）：16 绿、2 红——
  - I7 红：`economic-result-service.listForTask` 按 `created_at ASC, id ASC` 排序，`id` 是随机 run_id，同毫秒写入的三层结果顺序随机（产品缺陷）；同类还有盈亏平衡「取最近一条实绩」按随机 id 裁平局、批次核算列表无平局裁定。三处统一改为 `rowid` 裁平局。反例：退回旧排序连跑 6 次全红，修后连跑 5 次全绿。
  - P16 红：测的是已下线的旧网关架构（网关自建 Prompt、自己解析建议），20 条里 14 条红。按现架构（网关只取包内预构建 `request.messages`、原文逐字封回，解析只在主程序）重写：保留解析与防篡改 6 条；作废网关自建 Prompt 与网关侧建议校验（按设计已移到主程序，网关若自建提示词＝未过脱敏与出境门的外发）；新增旧格式包调用前拒绝且 Provider 不被调用、推理预算耗尽（空正文 + finish_reason=length）如实带回。19/19。
  - 接链：17 条进 verify:body，I7 进 verify:econ。新守卫 `v68-z1-test-script-wiring`（进 verify:body）：任一 test 脚本不可达即红；「文件名被提及即可达」只认会拉起子进程的文件，且不读守卫自身（首版因守卫自己提到探针名而反例恒绿，已收紧）。反例：注入未接链的探针脚本 → 报出；从 verify:body 摘掉 I5 → 报出 I5；以 HEAD 的 package.json / verify-econ.js 喂守卫 → 恰好报出本次 18 条。收口：完整 verify 首次 exit 73（负责人同时在跑 verify，锁占用，未执行），待其结束后落盘 exit 0（1179/0/37），日志逐条核到 18 条门与新守卫各自的通过行；`verify:econ` 落盘 exit 0（19 个子门全绿，含 I7）。
- ㊶ 工艺组态按钮普查（负责人「先做自动化普查，高危操作备份后最后测」）：该页约 8.5k 行、133 个 pg.* 交互，此前按钮级测试只点过 6 个、装机只间接用过「从图谱导入结构」。新门 `v68-z1-pg-button-census`（进 verify:body，约 8 分钟）：真实 Electron 窗口经工艺库画廊导入催化裂化、再经「从文件导入」装入针状焦；按四种视图模式 / 选中节点 / 管理菜单 / 编辑 / 右键（节点·连线·空白）/ 子图多选 / 周期设备 / 周期历史（夹具经产品接口建 11 个已结束周期）/ DXF 预览 / 字典各 Tab 普查，触发后新出现的控件（弹层或原地展开）下钻至 3 层；提交类按钮先给同表单空输入填测试值走成功路径；公共二次验证框与输入框代填。断言：无未捕获错误 / 未处理拒绝 / 「未注册 action」/ 把内部错误漏给用户的提示 / 关不掉的遮罩；覆盖率：声明的 pg.* 全部触发或在 NOT_REACHED 写明原因（过期排除项也判红）。结果：声明 127（删死代码后）· 触发 121 · 排除 6（经济下线 2、退役前置不满足 1、需已有任务证据快照 3——后三者由装机流程 ⑤ 覆盖）。夹具边界：图谱写操作的硬许可证门（cognigraph.edit，无证即挡）在主进程桩成放行（签名私钥不进仓库，许可证门由 v67-j5 / FEAT01 守）；文件对话框按扩展名返回 DXF / 工艺包夹具。
  - ㊶-a「保存基础信息」恒报「保存失败：cell.setLabel is not a function」——X6 2.19 节点无 setLabel（只有连线有 setLabels），后端其实已存上、界面却报失败；同病还有右键重命名、撤销重命名。三处改 `attr('label/text', …)`（与数据叠加一致）。
  - ㊶-b DXF 预览里未入库的候选节点（无 node_id）点开后面板照样给出保存属性 / 绑定测点 / 开始周期等写操作，点「开始新周期」报「node_id 不能为空」。改为只提示「尚未写入图谱，请先确认入库」。
  - ㊶-c「区域/工段管理」弹层自 V5.4 收官删掉工具栏入口（改由字典抽屉维护）后成无入口死代码（渲染 + 6 个 action），删除 164 行 + 6 条登记。
  - ㊶-d「恢复默认编号规则」成功后重绘的是 ㊶-c 那个旧弹层的面板，编辑器仍显示旧规则。编辑器根节点加 id，恢复后整块重绘。
  - ㊶-e「版本差异/MOC」对还没建过任务的工艺恒报「未找到指定工艺的 GRAPH_REVISION 基线工件，请先建立版本锚」——基线只在首次建任务（自动发布证据快照）或生成运行清单时登记，界面没有也不该有手动建锚入口。改为人话说明基线何时自动生成，并按提示（info）而非错误显示。
  - 门：显式回归 R1（DXF 候选面板无写操作）、R2（恢复默认后编辑器显示默认规则）。反例：四处同时撤回（setLabel / 候选保护 / 编号规则重绘 / 注销 pg.zoomIn 登记）跑一次，四处各自红在对应断言；恢复后逐字节一致。连跑两次全绿。
  - 记账不修（待裁定）：① 图谱编辑是硬许可证门，而装机现场状态栏为「未激活」——现场机上工艺组态的所有保存都会失败（提示还外露 `cognigraph.edit`），需负责人定：现场机导入测试许可证，还是图谱编辑改「演示态放行」；② 几处提示外露内部编码（绑定测点 `MEASURE_PROCESS_MISMATCH…`、量程 `instrument_range_min/max`、工厂日历 `shifts.0.start`）；③ MOC 弹层正文本身多术语（状态码、GRAPH_REVISION、diff_sha256）。
  - ㊶-f 装机发现 P&ID 图元节点画布上**从不显示名称**（自 2026-07 引入 P&ID 图元起）：自定义 shape 'pid' 的文字选择器叫 label，节点配置却用顶层 `label:` 属性传名——该属性只对内置 rect/ellipse 有 propHook（→ attrs/text/text），对 pid 不生效。连带：㊶-a 首版统一写 `label/text` 对 rect 节点是空写。修：`_pgSetNodeLabel(cell, text)` 按 shape 写到真实选择器（pid→label/text、内置→text/text），首次渲染把名称写进 pid 的 attrs.label.text；数据叠加、重命名、撤销、保存基础信息四处调用统一改走它。实测 fcc 13 节点全部画出「位号 + 名称」。门：普查显式回归 R3（每个节点的画布文字须含其名称；pid 与 rect 各改名一次须刷新）。反例：退回旧写法 → 红在「画布上没画出节点名称：pid:…」；**rect 改名一条在退回后仍绿（无判别力，如实记录，不计为证据）**。
  - ㊶-g（已裁定并交付，见 ㊹）证据叠加 / 时间轴回放 / 从子图建任务只认按生产批次冻结的权威证据快照（production_evidence_snapshots，只在「导入流水线 → 确认批次 → 由批次建任务」生成）；装机库任务 #1–#4 走 V6.8 主路径（历史库回填建任务、批次事后关联 R2），该表 0 行 → 这组图谱分析功能在主路径上对客户**不可达**。建议：回填建任务时同样冻结一份证据快照。普查排除理由已按实情改写（原写「装机流程 ⑤ 覆盖」不成立）。
  - 装机取证：现场机数据库已在线备份至 `E:\cg-device-backup-20260928`（integrity ok，任务 4、节点 13）；许可证导入需系统设置的管理员密码，待负责人回来操作（已核：`scripts/.keys` 现成旗舰版测试许可证，签名对当前内嵌公钥有效、功能键齐、至 2027-09-20、不绑机）。
- ㊷ 界面「还是初始样式」普查（负责人装机截图：工厂日历弹层无样式；要求全面排查同类问题）。根因两类，均已修：
  - 用了样式表里不存在的类：`form-control` 23 处（工厂日历 / 加节点 / 连线 / 下拉选单 / 二次验证框）→ `form-input` / `form-select`；`gw-btn-primary` 50 处（数据接入页主按钮显示成次要按钮）→ 组件规范 `gw-btn primary`（旧测试 v64-u567 断言的正是这个无效类名＝守实现不守能力，已改为认真实生效的写法并核对样式存在）；`gw-btn-secondary` / `btn-secondary` / `gw-textarea` / `btn-ghost` / `btn-mini` → 规范类；补齐 `loading` + `spinner`（60+ 处加载占位此前只剩空白）、`gw-btn-sm/xs`、`form-grid`（反馈页三项只读值此前竖向堆叠）、`alert*`、`table-scroll`、`gw-badge`、`empty-state-title/desc`、`ui-empty-sub`、`p-3`、`skeleton.h-2`、`text-left`。更正：表头本由全局 `th{text-align:left}` 左对齐，`text-left` 缺失并未造成错位（首次汇报说法有误）。
  - 控件没写类名或套错样式：配置变更集页 27 个裸控件补规范类（顺带标签去 field_code、严重级 hard/soft 改中文）；34 个下拉套了输入框样式（form-input / gw-input，无下拉箭头）→ form-select / gw-select；系统设置 `setting-select`、节点检查器、工艺组态工具栏、任务中心脱敏级别、任务编辑图谱导入等原生下拉统一自绘箭头；内联 `background:` 简写会清掉箭头背景图，一律改 `background-color:`；多选列表去掉误继承的箭头。
  - 逐页截图人工复核（亮色主题，21 页 + 15 个主要弹层）另修：工厂日历整体重做（规范表单；时间 / 日期时间选择器替代手敲 HH:mm 与 ISO 串；时区下拉；班次 / 检修期界面先校验、人话提示，不再外露 `shifts.0.start`）；配置变更集页卡片无内边距；许可证页卡片由 .card 迁 .data-panel 后内边距规则失效 + 未激活时半屏空白（改单列限宽）；数据接入「工艺范围」标签折成两行；任务回收站「共 N 条」贴边被截；装置事件弹层四字段挤一行、时间被截；工艺组态工具栏「工艺：」标签与下拉分行。修后重截复核。
  - 门：`v68-z1-renderer-class-coverage`（进 verify:body）——新写未定义类即红（存量钩子 / 动态前缀 / 带完整内联样式的一次性类冻结基线，只减不增、过期即红）、废弃类名回潮即红、裸控件即红、非多选下拉未取规范样式即红、规范下拉内联 background 简写即红；自检注入各类违规须被报出。7/7。
  - 记账不修（小项）：上下文数据预览要手敲任务 ID、加节点弹层要手敲区域与字段编码（违反「选择不输入」）；案例复盘「结果摘要」露出 `SYNTHETIC_…` 种子标记；反馈 / 任务表状态小标签字号偏小、宽表末列需横滚；规则弹层「在区间内 [下限…」下拉偏窄；节点检查器头部露出 `layer2` / `medium`；配置变更集说明仍写「双人复核（发起≠批准）」与 R12 单机不设第二审批人待核对。
- ㊶㊷ 收口：完整 verify 连跑四次——① exit 1：普查登录一步 40s 超时；② exit 1：`i18n-indirect-check` 报配置变更集 3 个经 `_ccsRow` 变量传入的新标签未入 en.js（此前一次静态门我记为通过，与此不符、原因未查清，此后只认单独复核的退出码），已补；③ exit 1：`v64-o64-4-page-split` 同一步 40s 超时；④ **落盘 exit 0（1179/0/37）**，普查、样式覆盖门、u234 18/18、page-split 10/10 日志均有通过行。
- ㊸ 界面测试「首次建管理员并登录」一步在完整 verify 中三次、三个不同测试超时（u234 / 普查 / page-split）。现场：初始化表单可见、authError=「请填写所有字段」＝提交时表单为空。单跑 4.6s、6 实例并发 3 轮 18 次全过（~5s）→ 负载解释不成立；代码中无任何清空这些输入的路径；主进程 `render-process-gone` 时会自动 reload 首页——渲染进程启动期崩溃被自愈重载即会清空刚填的表单（推断，**未证实**：崩溃日志写在测试临时 userData、随之被删）。处置：新增 `test/helpers/ui-first-login.js`（填后核对四字段非空再提交；计数页面加载；失败时把 authError / 输入状态 / main-error.log 追加到仓库外 `E:/cg-ui-login-anomalies.log`；**仅在确认页面被重载时**重填重试一次并大声告警），先接入出过事的三个测试。第④次 verify 未触发（无异常文件），根因待下次出现时凭证据定；其余 10 个用同样写法登录的界面测试待证据后再统一迁移。**9-28 复现（完整 verify r28，普查）**：现场是「填完四字段后只有用户名为空」[16,0,14,14]——只空一个，页面重载解释不成立（重载会四个全空）；源码里没有任何对 initUsername 的写入，它是四个里唯一带 autocomplete="username" 的。按 K15 的取证法给四个输入装证据陷阱（清空写入的调用栈、input/change/reset/focus/blur 事件含 isTrusted、元素是否被替换），出现空字段时整份落盘到异常文件后重填一次并告警、再空即判失败；根因待下一次撞上时凭陷阱证据定。**9-28 r32 第三次**：v63-r2-reachability（自带登录写法、未接助手）同一症状「请填写所有字段」→ 不再是个别测试；其余 10 个自写登录的界面测试一并改用助手的「填表→核对→取证/重填一次→提交」（fillInitFormAndSubmit，各自的等待逻辑不动）。
- 装机（e7325ee8 包，353,113,012 B；asar 内核到 _pgSetNodeLabel / pgCodeRuleEditorRoot / 工厂日历新表单 / 补齐样式）：完整 verify 第④次落盘 exit 0 后出包，升级安装 exit 0，explorer 开 lnk 起到登录页。负责人登录并过管理员密码门后，由我从 `E:\cg-test-license-flagship.json`（`scripts/.keys` 现成旗舰版测试许可证副本）「从文件加载 → 验证并导入」：**旗舰版 · 已激活**，至 2027-09-20，状态栏由「未激活」变旗舰版，审计 LICENSE_IMPORTED。
- 装机验证（只做普查到不了的：真许可证下的真实写入 + 高危操作；已普查过的按钮不重复）：① 节点名称画在画布上（F-01 / E-101 / R-101 …，㊶-f 通过）；② 组态视图工具栏「工艺：」与下拉同行、自绘箭头（㊷ 通过）；③ 新版工厂日历填「早班 08:00」保存 → plant_calendars 落库、审计 PLANT_CALENDAR_UPSERTED（㊷ 通过）；④ 编辑态改 E-101 名为「原料换热器Z1」→ 提示「节点属性已保存」、画布即时刷新、cp_graph_nodes.display_name 落库（㊶-a / ㊶-f 通过），已改回；⑤ 高危「重置健康基准」（R-101 提升管反应器）→ 卡片显示上次重置时刻、health_baseline_at 落库、审计 HEALTH_BASELINE_RESET；⑥「退役管理」前提 ② 关联工艺段调用 0 次 < 5 → 不显示退役按钮（与普查排除理由一致）；⑦「重置为内置图谱」要求输密码且只作用于针状焦内置图谱（现场无该工艺），未执行，点击路径已由普查覆盖。收尾核库：fcc 节点 13、边 14、任务 4、建议 9、integrity ok。二次验证在当前安全档位下自动放行（capability_auto_granted）。
- ㊹（㊶-g 已裁定：做）回填建任务也冻结证据快照，图谱叠加 / 回放 / 子图建任务接受文件来源证据。**不放宽权威判定**：文件来源快照（task_file_evidence_snapshots，恒 BLOCKED）以独立引用 `file:<snapshot_id>` 接入（唯一解析入口 `src/services/file-evidence-snapshot-ref.ts`），结果带 `evidence_kind=FILE_SOURCE` 与「文件来源证据 · 未关联确认生产批次」标注；批次类附加比对（黄金 / 物料平衡校正 / 事件）一律「不适用」，回放状态 PARTIAL 并带诊断 FILE_EVIDENCE_NOT_AUTHORITATIVE。
  - 回填（`task-historian-backfill-service`）：已链接且在字典内的回填格按导入回执分组，事务末以窗 [T₀−最大偏移, T₀] 写任务证据窗（来源 `historian_backfill`）并逐回执冻结 HISTORIAN_FILE_WINDOW 快照；单份失败记入 `evidence_snapshots.failures` 不连坐回填本身；样本缺回执血缘则不冻结并如实提示。
  - 访问控制：文件证据不解析出批次根，改按所属任务 `assertEntityAccess('task', id, 'read')` fail-closed（叠加候选 / 读取 / 回放 / 建任务预览四处）。任务一旦关联确认批次，文件证据即被拒（FILE_EVIDENCE_SUPERSEDED_BY_BATCH）、并退出候选。
  - 子图建任务：契约新增文件来源分支（要求快照 BLOCKED 且不带批次，带批次＝FILE_EVIDENCE_BATCH_CONFLICT）；权威分支原样（缺批次仍 EVIDENCE_BATCH_MISSING，未声明文件来源的 BLOCKED 仍 EVIDENCE_SNAPSHOT_INVALID）。建的是普通任务（当前账号为责任人与执行人，审计 GRAPH_TASK_FROM_FILE_EVIDENCE），页面导入子图后按所选窗（T₀＝窗末、间隔＝窗长一半）回填，冻结新任务自己的快照。
  - 回归：`test/v68-z1-file-evidence-graph.js` 5/5（经 test:quality-gates 接入 verify）；反例两条各只在预期那条转红（去掉「已关联批次拒绝」→ ⑤ 红；契约不识别文件来源 → ④ 红）。`v68-b2-lab-historian-lineage` 新增回填冻结用例 8/8（反例 noPublish / noBackfillRange 均红）。v62-i1 / v62-w2 / v62-w5 / v60-e5a 原样全过；v62-i1-ui-overlay 文案断言随改为「证据快照」。第⑤次完整 verify 落盘 exit 1：人语标签门照出新审计动作码 GRAPH_TASK_FROM_FILE_EVIDENCE 未登记中文名 → 已在 human-labels.js 的 AUDIT 与 EN 表登记（「由图谱子图按文件来源证据创建任务」）。
  - 装机（1a24a9b9 包；完整 verify 第⑥次落盘 exit 0、verify:econ exit 0）实测：工艺组态证据下拉列出任务 1 / 3 的两份文件来源证据，加载叠加与回放均走通（回放 PARTIAL、120 桶、每桶 1 点＝小时级样本，时间口径正确）。当场发现四处并修：
    1. **首次叠加「值与单位」整列显示「…」且永不重绘**（全局缺陷，权威路径同样中招）：`formatQuantity` 在字段字典未就位时返回占位符，而全仓库没有任何地方预热字典、也没有订阅就位事件。证据抽屉同病。修法：叠加与证据抽屉在渲染前 `await ensureQuantityDictLoaded()`。
    2. 叠加 / 回放把 UNKNOWN / OBSERVED / PARTIAL / NOT_APPLICABLE_FILE_EVIDENCE 及诊断码原样上屏（违反禁裸码公约，权威路径同样）：新增 graphRole / overlayValueStatus / replayStatus / replayGoldenStatus 四个人语枚举域；诊断改显示 message。
    3. 黄金差值为空一律写「无观测值」（值其实在）：改为区分「不适用」（文件来源）/「无黄金参照」/「无观测值」。
    4. 文件来源叠加的摘要写「批次 未知」、下拉标签仍叫「权威证据快照」：改为「文件来源证据（未关联确认生产批次）」与「证据快照」。
    - 回归：v62-i1-ui-overlay 新增 009–011（11/11）；010 的状态码清单**从服务源码抽取**（黄金参照状态照出漏登的 COHORT_AVAILABLE，已补）。反例：去掉叠加的字典等待 → 009 红；角色恢复原样拼接 → 010 红。
- ㊺（用户装机反馈）工艺组态展开叠加 / 回放面板后，画布与节点详情被挤成一条窄带，节点详情高度不够。修：画布缩放条加「全屏」，主体行（组件坞 + 画布 + 节点详情 + 字典抽屉）切 `position:fixed; inset:0`，层级 850（低于抽屉 900 / 弹窗 1000，弹层照常在上），画布尺寸由既有 ResizeObserver 跟随；全屏时节点详情加宽到 360px；Esc 退出（有弹窗 / 抽屉时 Esc 先关它们）。回归：普查 R4（真点按钮后主体须铺满窗口、节点详情随之等高，真键盘 Esc 须复原）；反例删 CSS → R4 红。
- ㊻（用户装机反馈）暗色主题下连线标签底色刺眼、字发虚。根因：边标签只配了文字，X6 默认给它垫 `#fff` 底板（与文字等大、无留白），文字再叠一圈深色描边。修：底板改由主题 CSS 取色（画布底色 88% 不透明 + 细边框），文字取次级文字色、去描边、字号 10→11，底板四周留白（refWidth2 / refHeight2）。回归：普查 R5（15 个连线标签逐个取计算样式：暗色主题不得白底、文字无描边、底板比文字宽 ≥6px）；反例删 CSS → R5 红（逐条报出每个标签）。完整 verify 第⑦次照出老断言 V59-UX02-5 锁的是「描边宽 1.1」这个实现（门守实现不守能力）→ 就地升级为守能力：不回潮粗描边 + 标签文字无描边 + 底板取 --color-bg-base；反例删 CSS 即红。第⑧次完整 verify 落盘 exit 0（1179/0/37）。
- ㊼（用户装机反馈）「规则与约束」列表把 energy_balance / rate_spike 原样上屏。根因：RuleType 后补的平台安全网三类（燃爆裕度 / 能量平衡 / 变化率突变）从未登记到 app.js ruleTypeLabels；同表还驱动类型筛选下拉，这三类连筛都筛不出。标签经 t(变量) 取词，静态 i18n 门看不见。修：补中文名与英文（另 11 个规则类型英文已以双引号键存在，未重复）。防复发：新增 `test/v68-z1-enum-label-coverage.js`（3/3，接入 verify）——以 src/shared/enums 为事实源，RuleType / TargetScopeType / ExperienceType / CaseType / TaskType / TaskStatus 每个值都须有中文名（条件赋值也认：经济模块下线时的价值优化任务类型），且中文名都有英文词条；自带反例（删 energy_balance / 删英文词条均指名报出）。
- ㊽（用户拍板「按建议全做」）工艺组态简化。用户反馈：证据快照等功能让页面「很复杂、很乱、很难上手」。核实：默认「运行视图（看现场）」一次摆出约 10 个控件；四视图里 12 个控件四个视图都显示，切视图起不到分流；证据快照 / 叠加 / 工业就绪度 / MOC 等全是内部术语；物理合理性检查与工业就绪度都是「组态做对没有」却分两个按钮。改法（只重排入口与改名，不动数据）：
  - 四视图 → 两视图「查看 / 组态」（process-graph-view.js）；系统实际只有 admin / operator 两种角色（users.role CHECK），其余角色映射是死配置，一并删去。
  - 证据快照下拉 / 加载叠加移出工具栏，改为**从任务进入**：任务详情与数据编辑页「在流程图上查看本任务数据」（全局 openTaskOnGraph；操作员无工艺组态页权限，按钮不渲染）→ 新 IPC `graph:findTaskOverlaySnapshot`（任务读权限 fail-closed，权威快照再过批次权限；无快照返回 null、界面如实说明）→ 出现**任务数据条**（哪次任务 · 数据来源 · 数据明细 / 时间回放按需展开 · 退出查看）。回放不再自动加载、明细默认收起。原 `graph:listDataOverlayCandidates` 与候选下拉代码随之下线（服务层候选投影保留，由服务测试守护）。
  - 物理合理性检查 + 图谱工业就绪度 → 组态视图一个「组态检查」：一次看全，逐项写「缺什么、去哪里补」，去掉原始证据 JSON 与角色名；进阶项（衡算 / 模型 / 版本）折叠。版本差异/MOC 收进「图谱管理」菜单。
  - 根因证据路径只对按确认批次冻结的数据提供；文件来源数据只剩图上结构，挂「根因证据」名下会误导 → 节点详情不渲染该按钮，点到时说清原因。
  - **「从选中子图生成任务」界面入口撤下（用户拍板）**：预览要求字段语义映射已确认（mapping_status），产品内没有任何确认映射的入口，现场 29 个字段全是 DRAFT → 恒停在满是英文码的阻断预览。界面 / 预加载 / IPC 三层一并撤（不半撤），契约 graph-task-generation 保留并由 v62-w5 / v68-z1-file-evidence-graph 守护；同等效果走原路径「建任务 → 数据编辑页从工艺图谱导入 + 从历史库回填」（两步均不要求映射确认，现场任务 #1 / #3 即如此建成）。将来要拿回须先补「确认语义映射」入口。
  - 普查照出并修的两个既有缺陷：① 同页重渲染（在工艺组态页再点一次菜单等）不复位编辑态——_pgEditMode 仍为真而编辑工具条已隐藏，切视图提示「请先退出组态编辑模式」却没有退出按钮，界面卡死；现与离页钩子同口径复位。② 退出任务数据后节点详情残留旧内容（值、根因按钮）→ 退出即收起。另：子图建任务的回放依赖改为按需代为加载。
  - 回归：普查（test/v68-z1-pg-button-census.js）夹具改为真实产品路径（在 fcc 建任务 → 导入回执与文件血缘 → 历史样本 → 历史库回填冻结快照），经真实入口 openTaskOnGraph 普查任务数据条全部按钮；新增 R6（进入后须出现任务数据条且标明任务号）；视图下拉不下钻（两视图后首个状态会吃掉组态视图的路径）、「请先…」前置提示可重试；原三项 NOT_REACHED（叠加 / 回放 / 子图建任务）移出，新增根因路径一项（只对批次数据）。普查 124 声明 · 120 触发 · 4 排除 · 0 未覆盖。v62-w1-views / v62-v6-ux / v64-u1-g2 / v62-i1-ui-overlay / v62-w2-ui / v62-w4-readiness / v62-w5-graph-task 按新结构就地升级为守能力（视图清单改从源码取、不得回潮已删视图、任务入口与数据条、组态检查合并且无原始 JSON、子图建任务三层撤净且契约保留）。v63-r2-preload-classification 照出组态检查经局部别名调用使扫描器认不出 → 改为完整 window.api.graph.* 形态；IPC 参考文档重生成（未消费入口 0）。
- ㊾ ㊽ 装机实测（76e796c3 包；完整 verify r29 落盘 exit 0、verify:econ exit 0）：从「反馈与验证」任务详情点「在流程图上查看本任务数据」→ 自动切到 fcc、出现任务数据条（任务号 · 名称 · 文件来源证据）、首次叠加数值即正常、回放状态全中文；规则类型「能量平衡 / 变化率突变」已中文；组态检查合一可用；全屏铺满。当场发现并修六处：
  1. 从任务进入时出现「← 返回数据编辑」（并非从编辑页来）——该按钮挂在查看视图上，视图刷新会无条件带出（老问题，切视图同样会）；改为须有「从编辑页跳入」标记。
  2. 回放时间直接显示 UTC ISO 串（本地 06-01 00:00 显示成「2026-05-31T15:00:00.000Z」）→ 按本地时间到分钟显示。
  3. 画布尺寸大变（进出全屏、退出任务数据后面板收起）后不重新适应，图缩在一角 → 自动重新适应。
  4. **非编辑态按 Esc 退不出全屏**——Esc 处理挂在只在进入编辑模式时才注册的键盘监听上；改为独立全局监听（有可见弹窗 / 抽屉时先让 Esc 关它们）。普查 R4 此前恒绿是因为恰在编辑态跑。
  5. 组态检查说明夹内部代号（I3 fail-closed / I2 v2 / 特征 schema / OOD / G3 工件 / GRAPH_REVISION / revision / manifest）→ 服务与契约文案改人话，英文同步。
  6. 暗色连线标签文字用次级文字色仍偏淡 → 改主文字色。
  - 回归与反例：普查 R4 改为从查看视图、非编辑态起步（顺带修普查 leaveEdit：有待保存改动时代为确认退出），并要求全屏后内容占画布 ≥85%（或已到最大缩放）；R6 从组态视图进入（装机现场）并断言不出现返回按钮；新增「从数据编辑页进入」状态让返回按钮在合法前提下被普查。一次撤掉三处修复 → R4 适应 / Esc 两条红；撤返回按钮条件 → R6 红。v62-i1-ui-overlay 新增 012（回放本地时间，12/12）；v62-w4 新增 007（组态检查文案不夹代号；旧版文案实测命中 13 条）。
  - ㊾ 第二轮装机（aa862b2f）：返回按钮（从组态视图进入也不再出现）、回放本地时间（证据窗 2026-06-01 00:00 ~ 06-05 23:00）、退出后与全屏后自动适应、组态检查文案均已确认。又查出两处：
    - **暗色连线文字仍偏淡的真因**：styles.css 早有「画布内 text 防黑闪兜底」#pgCanvas svg text:not([fill="#F59E0B"]) { fill:#4B5667 }（特异度 1,1,2），压过我的 #pgCanvas .x6-edge-label text（1,1,1）——连线文字自始至终是兜底灰，换什么主题色都无效（计算样式实测 rgb(75,86,103)）。修：选择器提到 1,2,2。R5 原只查底板 / 描边 / 留白而恒绿，现加「文字色须等于主题主文字色（解析变量后比较）」；反例恢复旧选择器 → R5 逐标签红。
    - 自动适应偶发拿旧尺寸：X6 autoResize 与 ResizeObserver 回调时机不定，只等两帧会偶发用旧尺寸适应（普查一次 R4 报 63%）→ 适应前按当前容器尺寸显式 resize；连跑两轮普查均绿。
    - Esc 退全屏：装机上用自动化工具发的 Esc 连「Esc 关闭弹窗」都不生效＝工具的按键没送进应用，不是软件问题；以开发构建真鼠标点「全屏」+ 真键盘 Esc 复现取证：keydown 到达 document、监听已注册、全屏已退出。装机上请用户手按一次确认。
  - ㊾ 收口装机（50b7ec9c；完整 verify r33 落盘 exit 0、verify:econ exit 0）：暗色主题连线文字已为主文字色、清晰无白底；**用户亲手确认 Esc 可退出全屏**。本轮 ㊹–㊾ 装机验收全部通过。
- ㊿（ML 模块验收·第一轮，2026-09-28）
  - **按钮普查基建**：工艺组态普查的引擎抽成 `test/helpers/ui-action-census.js`（启动 + 对话框桩 + 许可证放行 + 插桩 + 逐状态下钻 + 高危末尾单跑 + 覆盖率记账，页面特有清理经 beforeRestore 注入；新增 skip / answerConfirm / submitRe / destructiveRe 选项，缺省保持工艺组态口径）；工艺组态普查改用它后结果不变（124 声明 · 120 触发 · 0 未覆盖，R1–R6 全绿）。
  - **新增 `test/v68-z1-ml-button-census.js`**：模型治理 14 Tab / 88 个 ml.*。**与已安装应用完全隔离**：自起隔离 ML 服务（仓库 venv、随机端口、模型目录＝随包模型临时副本），经 NODE_ENV=test + COGNIPLANT_TEST_ML_SERVICE_URL 只让测试实例连它；「启动 / 重启 / 停止服务」会在本机起停 ML 进程并按命令行清理同路径进程，列入 NOT_REACHED 且引擎层 skip（首轮曾因外部覆写 fire 无效而真的触发了三键——已核实装机应用 ML 进程未受影响，并改为引擎内过滤）。另普查 ML 离线态（停隔离服务后重扫基础 Tab）：状态栏如实显示「服务离线」。夹具：训练收据**直接写库**（同 v57-t2）只为让模型门按钮渲染，不证明正式训练链可达——那条链留给装机实测。
  - **普查照出并修**：
    1. 模型治理 Tab 切换后**没有任何 Tab 高亮**——按 onclick 文本匹配，而 P1-4 委托迁移后按钮已无 onclick；改读 data-action / data-action-args。
    2. 管理员点「注册为候选模型」只得到「缺少匹配 action、resource 与生产作用域的业务授权」——不说缺哪项职责、去哪授；改为指名职责与动作并指向「系统设置 → 用户管理 → 业务职责」（j38 断言随改）。
    3. **单人装机模型上岗链不可达**：训练者≠验证 / 资格评估 / 定门槛 / 登记验证记录 / 批准 / 激活（服务层 6 处 + 晋级判定把本人验证记录剔除 + 授权层禁止自授验证类职责 + 库层三道触发器）。按 R13：服务层改为放行并如实记录（注册表三步审计写 review_independence，清单返回 self_review_steps，界面标「本人复核（单机，未经第二人）」）；晋级判定只剔除执行人身份缺失的记录（新码 VALIDATION_ACTOR_UNIDENTIFIED）；授权层对 MODEL_VALIDATION 放开自授；**新迁移 v106** 撤除 trg_model_trainer_not_validator / not_activator / trg_governance_conflicting_model_duties（配置变更集触发器保留）。测试就地升级为守能力：j39 守「本人判据比训练收据上的人、不是注册人」（本人验证须记 SELF_REVIEW、第三人记 INDEPENDENT）；s5 本人登记放行且执行人如实落库；g4 重迁 v72 后补放 v106；j40 本人定门槛不被挡。
    4. 「预声明门槛」是裸 JSON 文本框，模板 reason 留空，照填提交即报英文字段名「reason 不合法」（违反禁裸 JSON / 选择不输入）→ **改为逐项表单**（依据必填、目标勾选、各目标工程容差分列、中文说明、默认值可提交），后端契约不变。
    5. **区间覆盖率下限从未到过服务端**：通道 zod schema 没有 min_interval_coverage，未知键被剥掉；而生产模式（装机即生产模式）下服务端要求 model_qualification 必须带它 → 门槛在装机上恒冻不了、资格恒不可达。通道补收（>0、≤1、可空）；j40 新增 ⑥ 走真实 IPC handler 冻结 0.8 并回读（服务层测试直调服务，看不见这层丢值）。
    6. **Python 路径填非法值保存**：通道直接 throw，模型治理页没接住（未捕获错误 + 未处理拒绝，用户无任何提示）；系统设置页 await 后不看结果、把失败当成功。通道改返回 ipcErr（ML_PYTHON_PATH_INVALID，中文举例完整路径），两处调用方按 ok 判定，失败留在弹窗、不重启服务（普查 R2 守）。
    7. **增益矩阵失败提示指错方向**：一律报「ML 服务未就绪或模型未训练」，实测服务就绪、模型也训练过，真因是随包模型特征契约 winfeat.v1、运行时只收 v2（`ml/engines/training.py` 拒绝在漂移契约上预测）。改为按诊断分三类（特征契约已停用→需本厂数据重训 / 服务未就绪 / 预测失败），普查 R3 守。
    8. What-if 空态文案改为「只有该任务在分析时调用过已上岗的 ML 模型…（本页不单独运行预测）」（原文让人以为本页能跑预测）。
  - 普查收口：88 声明 · 66 触发 · 22 排除（逐项写明到不了的原因：起停 ML 进程、经济下线、DAG 未满 200 样本、需预测结果、需合规 Excel 等）· **0 未覆盖**；已接入 verify 链（`test:v68-z1-ml-button-census`，紧随工艺组态普查）。
  - 收口时两处连带：① 共用普查引擎新增「禁用态不占去重位」后，同名多实例（周期历史「‹」「›」）会被第 0 页禁用的「‹」挡掉「›」→ 工艺组态普查漏 `pg.cycleHistoryPage`；改为同键优先取可点实例（触发与回放两处），工艺组态 124/120/4/0 复绿。② 门槛表单使 `page-ml-monitor.js` 行数 5447→5506，被 `test:v63-m1-maintainability` 挡下；未调基线，把 `mlFreezeThresholds`/`mlSubmitThresholds` 原样搬到 `pages/ml-monitor/readiness-thresholds.js`（index.html 登记），主文件降至 5346；9 个按路径读主文件的测试改读「主文件 + ml-monitor/ 目录」。
  - **重大发现（已按 R14 ③ 处置：安装包不带随包模型）**：随包 needle_coke 模型全部是 winfeat.v1 特征契约，当前运行时一律拒绝用它们预测——**随包模型在装机上永远出不了预测**（增益矩阵 / What-if / 预测台账都受影响）。选项：用 v2 契约重训随包模型（仍是合成数据，见「ML零真实依据」）或随包不带模型、明示需本厂数据训练。
  - 普查另见（已按 R14 ⑤ 修复）：机理发现目标下拉列出了无数据的目标，选了只得到空结果。
  - 待续：装机实测 D1–D3（正式训练链可达性、随包模型合成来源披露、冷启动三态）；资格评估表单化与变更集 / 正式衡算的处置见下方 R14 实施。

### Z1 修复（三）· R14 实施（2026-09-29，Claude Opus 5.5；负责人裁定 R14，逐项已放行）
- **① 配置变更集审核流程下线、只留修改记录**：服务收缩为 `registerAutoApplied`（直改同事务补记）+ `listRecords` / `getRecord` / `currentConfigVersion`；10 个流程方法、IPC 写通道（createDraft / addItem / removeItem / previewImpact / submit / approve / reject / apply / cancel / cloneAsDraft）、preload 桥与 4 个一次性令牌 op 一并撤除；`CONFIGURATION_CHANGE_SET` 移出受管资源（授不出）；侧栏页改为只读「配置修改记录」（版本 / 时间 / 操作人 / 类别 / 对象 / 改前改后，禁裸 JSON）；补记备注如实写「未经第二人复核（单机产品，R12/R14）」；图谱 MOC 两处「走变更集四眼」的死指引改为「只做对比、图谱版本建任务时自动登记」；MOC 弹窗此前按 REVIEW 阶段取判定，列出物理 / 规则 / 模型重检与「发布前必须有独立复核」等阻断项并显示英文状态码——单机无从完成、也不存在发布动作，改为按 DRAFT 取差异、只展示差异摘要（契约库与其单测保留）。退役测试 `test/v64-r4-partial.js`、`test/v62-w6-moc-db.js`（守的是已撤除的流程；已摘链并加退役声明，**待负责人 git rm**）；改写 SG3c 领域（流程三层下线 / 补记留痕 / 只读查询只列 APPLIED / 经济下线拒收 / 运行清单版本锚）、g4 005–008、b2、q1 契约、r3、r7（静态门改守「接入 gwApiErr」不守兜底文案，反例模式仍红）、v6-ux、shell-navigation。
- **② 正式衡算按 R13 放开**：服务层去掉发起人≠批准人（审计记 `review_independence`）；自授复核职责白名单加 `RECONCILIATION_MODEL`；**库层 v073 两道契约触发器同样写死该条件**——新增迁移 **v107** 重建两道触发器，只去掉这一条，其余契约（批准人 / 批准时刻 / 定义哈希 / 有效期）原样保留（登记 registry / LATEST_PACK_ARTIFACTS / 基线 head）。i2 衡算测试新增 TC62-BAL-GOV-003（本人持批准职责可批准并记 SELF_REVIEW），并补放 v107（该夹具回退到 v72 手工重放 v73–v75，会重建旧触发器）。**负责人裁定（2026-09-29）：正式衡算为「休眠后端，暂不接入口」**——6 个 IPC 通道从未桥接到 preload、界面无入口；日常物料平衡由任务数据编辑页「衡算检查」（边流量绑定）承担；下游（训练 A 级降级、证据快照衡算引用、图谱叠加 / 回放）均「有才用、没有放行」，不挡任何链；待多人工厂客户确需受治理衡算时再补入口。**同步修死指引**：图谱就绪度「衡算与约束」此前把「没有有效正式衡算模型」判 BLOCKED、把「没有库存项」（只能来自正式模型定义）判 WARNING，修复入口写「衡算模型/约束规则」（不存在）——改为只看流量字段绑定与作用域约束，入口指向「工艺图谱/连接节点、规则与约束」；已存在的正式模型定义失效仍判 BLOCKED。w4 新增 TC62-READY-001b（把判据改回后该用例指名转红，已验）。
- **③ 安装包不带随包模型与数据池**：新增唯一判据 `scripts/bundled-models-policy.js`（staging 的 ml_models 必须存在且为空）；现场测试暂存脚本与打包配置、正式发布构建（撤 `copyTrackedModels` / 信任清单生成与复验）三处都经它判定；工件清单工具去掉「必须有模型内容」（保持通用）；p0-e 第②段改守该判据与三处接线。仓库 `ml/models` 仍留给开发与测试。**已装机器**上首启植入过的合成模型不会随升级消失（开发期约定：现场机卸载重装即可）。
- **④ 资格评估表单化**：新文件 `pages/ml-monitor/qualification-form.js`——数据门只读显示训练数据集，五个验证门各从已登记验证记录中选（默认最新通过的，训练者本人登记的标「本人复核」）；撤 `_mlQualificationTemplate` 裸 JSON；IPC 的 `passed` 与 `readiness_criteria` / `readiness_evidence` 改可选（服务端从不采信）。**顺带修 R13 漏网一处**：资格评估判五个验证门时仍按「执行人 ≠ 训练者」剔除本人验证记录——单人装机永远不通过；改为计入并在门 metrics 记 `self_review`（g4 新增 TC62-GOV-009b；把那行改回后该用例指名转红，已验）。
- **⑤ 机理发现按数据池过滤**：侧车新增只读 `/data_pool_columns`（与机理发现门控同口径的逐列有效条数）；**顺带修**：`ml:discoverCorrelations` 从不传工艺码，侧车一律落到默认工艺的数据池——现补传；两个处理函数拆到 `src/main/ipc/ml-discovery.ts`（`registerMlHandlers` 圈复杂度 582 > 基线 578，拆出后回到基线内，未调基线）。下拉只列当前工艺有数据的目标 / 输入并标条数，不足 100 条置灰、全不足时禁用运行并说明，空池给「前往数据导入中心」。ML 普查 88 / 67 / 21 / 0：`ml.discoverHandle` 首次被真实触发（过期排除项已删）——下拉若再把无数据目标排前面，该按钮会退回未覆盖、普查转红。侧车已重新冻结。

### Z1 装机实测（R14 包，2026-09-29，负责人授权代登录；测试数据一律标「【测试数据】」）
- **已验**：配置修改记录（改字段分级备注 → v1 记录、改前改后、「单机不设第二人复核」）；安装目录与 userData 无随包模型（旧版植入的三个合成目录已移至 `E:\cg-old-seeded-models-*` 留档）；D3 零数据态如实（「本厂数据积累从 0 开始」「尚无通过本厂 D1 回测的已上岗模型」）；机理发现空池提示 + 「前往数据导入中心」；装机库自动迁到 v107、两道衡算触发器已去掉自审条件。
- **修复 ⑥ 单实例锁不拦启动副作用**：`index.ts` 拿不到锁只调 `app.quit()`（异步），`whenReady` 回调无条件注册 ⇒ 第二个实例照样跑完整启动（DB 健康快照、迁移检查、拉起自己的 ML 侧车），把正在用的侧车挤掉——装机实测应用开着时再点快捷方式，模型治理页即「服务离线」（日志：ML exit code 4294967295 紧跟一次完整启动）。修：ready 回调首句 `if (!gotLock) return`；新门 `test:v68-z1-single-instance-guard`（结构判据 + 探针自检，改前红、改后绿，已接 verify 链）。
- **修复 ⑦ D1 第一堵墙：文件导入任务过不了正式训练准入**：训练样本只从「生产批次 → 血缘 → 回执」推来源回执；V6.8 R2 改批次事后关联后，文件导入建 / 挂的任务不带 `production_batch_id`，回执关联在 B5 的 `task_import_handoff_links` ⇒ 样本回执恒空 ⇒ 实体退回 field_series ⇒ 恒「未评估」（装机：「数据尚未过质量门（无评估记录）」，而回执 #1 的 29 个字段早已逐条评估）。修：`importReceiptIdsForTask` 合并交接关联的回执（拆在准入服务里，`registerMlHandlers` 只加一行，圈复杂度不升）；J21 新增 ⑩（去掉交接分支即指名转红，已验）。
- **D1 实测续（新包）**：导入测试批次 2/3/4（回执 #2–#4，任务 #5–#7；3 次外发经负责人授权，首次核对完整预览后按 R7 沿用；任务 7 轮到时要求重新预览、10 分钟无人确认自动取消且未发送，重试后发出）→ 决策 / 测试反馈（「沉淀为专家经验」一律跳过）→ 5 组去重样本。**第二堵墙（非缺陷，产品按设计拦）**：测试数据埋有越物理极值点 ⇒ D 级；在「数据质量 → 处理质量例外」逐条勾选 31 条阻断 / 严重例外、处理结论如实写「测试集故意埋入的异常点，不代表真实复核」⇒ B 级 → 「专家批准进正式训练」→ **正式训练成功（status=validated）**。第二实例修复装机复验：应用运行中再启快捷方式，ML 进程号不变、无启动副作用。
- **修复 ⑧ D1 第三堵墙：从任务训练的收据不可注册**：注册闸第一步查 `training_config_json.feature_field_codes / target_field_codes`；J34 只给数据接入两条入池路径补了，`ml:trainFromArchived` 漏了 ⇒ 模型门收据恒「不可注册：训练配置未声明特征/目标字段」。修：收据写入与送侧车 setSchema 同一份特征 / 目标列；新门 `test:v68-z1-training-receipt-schema`（全仓非研发 openGatedTrainingRun 调用须声明，探针自检；撤掉修复即点名 ml.ts 转红，已验；已接 verify 链）。
- **修复 ⑩ D1 第四堵墙：同一数据集正式训练成功一次后永久不可再训**：候选「原子消费」只认 `ready` ⇒ 上一份收据因缺陷（⑧）注册不了时，缺陷修好后重训被拒「候选 #2 状态为 consumed，不可用于正式训练」，唯一出路是换数据（＝把绕过步骤交给用户）。修：已消费 + 已有 validated 运行 + 无进行中运行（candidate 且未 finished）⇒ 允许有意重训，审计 `retrain_of_consumed_candidate`；双击仍只成功一次（首击同事务已插入进行中收据），已驳回候选不放。M6 新增 004b（把「已有成功运行」条件改为不成立即在重训处指名转红，已验）。
- **装机复验 ⑩**：新包重训同一数据集成功（新收据 run-mum2gk2y，validated）。
- **修复 ⑪ D1 第五堵墙：从任务训练的收据指标形状不对**（与 ⑧ 同一病根）：注册闸要 `training_metrics_json.status`（逐目标指标）+ `version`（版本号与工件清单）；V6.7 J36 只给数据接入两条入池路径用 `registrableMetrics` 摆好，`ml:trainFromArchived` 漏了 ⇒ 恒报「训练收据缺少可验证的目标指标」、工件清单为空。修：同一实现（模块顶层 `taskTrainingReceiptMetrics`，不增 registerMlHandlers 圈复杂度）；`test:v68-z1-training-receipt-schema` 扩为 3 项（有正式训练入口的文件须经 registrableMetrics 成形，撤修复即点名 ml.ts 转红，已验）。
- **D1 第六堵墙（设计冲突）**：该工艺默认验证口径 `group_batch`（按 `_production_batch_id` 留出、须 ≥2 个非空批次、不回退随机）；V6.8 R2 已拍板文件导入任务**不绑生产批次** ⇒ 文件导入这条主路训出的模型**永远拿不到交叉验证指标**，R55 注册闸（要验证出来的 R² / 技能分）永不放行——与样本多少无关。另：交叉验证至少 10 条有效样本（本次 5 条）。可行方向：无生产批次的样本按任务证据时间窗（`evidence_window_*`，来源 `file_import_range`）做时间留出——与 R6「本厂回测」同口径；归入「ML 幕后化 / 操作层简化」合并裁定（后台自动验证）一并设计，不在 D1 途中擅改验证策略。
- **修复 ⑫ 第六堵墙（负责人 2026-09-29 裁定：放宽数据收录门槛，不卡死按生产批次）**：新模块 `src/services/ml-validation-policy.ts`——样本时间按 批次过程窗 → 文件导入证据时间窗（`file_import_range`）→ 任务创建时间 取、来源写 `_sampled_at_source`；配置口径为 group_batch / time_rolling_batch 而样本中有无批次者 ⇒ 本次改用**时间滚动留出**（`_sampled_at`，训练在前验证在后，与 R6 本厂回测同思路），原因与配置口径写进收据（`validation_fallback_reason` / `configured_mode`）。三条正式训练入口同口径：`ml:trainFromArchived`、数据接入稳态窗入池（补 `_sampled_at = win_end`）、化验配对。判据不放宽：交叉验证仍要 ≥10 条有效样本，注册仍要验证出的 R² 与技能分。新门 `test:v68-z1-ml-validation-policy`（4 项；把 setSchema 改回直送配置口径即指名转红，已验）。**真引擎端到端探针**：12 条无批次、只带 `_sampled_at` 的样本按 time_rolling 训练 ⇒ `validation_available=true`、3 折、R² / 技能分有限（技能分 0.37）——Python 侧无需改动、侧车无需重冻。**D1 续走改走「数据接入 → 化验配对」正式训练路**（不经任务与 AI 分析、无需外发；测试 LIMS 文件已在 `E:\cg-testdata-fcc`），凑足 ≥10 条样本。
- **D1 操作量基线（R15 用）**：到「训练收据可注册」为止，使用者需：导入文件（每份 4 次点击）→ 建任务 → 提交审核 → 外发确认 → 专家决策（采纳 + 完成）→ 填反馈（2 段文字）→ 处理质量例外（本次逐条勾 31 条）→ 选候选 → 专家批准 B 级（填理由）→ 训练；其后按现有流程还需注册 → 技术验证 → 给自己授权 → 登记 5 类验证记录（手填指标）→ 冻结门槛 → 资格评估 → 批准 → 激活。撞墙 6 次：缺陷 4（①⑧⑩⑪ 均为「某条路径漏接线、门拿不到信息就拒」）、按设计拦截 1（D 级数据）、设计冲突 1（验证口径 vs 批次事后关联）。
- **修复 ⑨「处理质量例外」抽屉（负责人要求顺带修）**：原抽屉最多列 200 条、无全选、无严重度筛选——降等级只需处理阻断 / 严重，却得在上百条提示 / 轻微里逐条找着勾（实测 31 条散在约 180 行）；**更严重的连带缺陷**：服务端只按时间倒序截前 N 条，未处理例外一多，早先的阻断级被截掉、界面看不见、等级永远降不下来。修：服务端按严重度优先排序；抽屉搬出为 `pages/data-gateway/quality-exceptions-drawer.js`（主页面旧实现删除，只留一份），严重度筛选在服务端生效、默认「阻断 + 严重（影响训练准入）」，表头全选只作用于当前筛选，按钮显示已选条数，处理后列表原地刷新；新门 `test:v68-z1-quality-exceptions-drawer`（真库：210 条新提示 + 早先阻断 / 严重，截 200 时阻断必在前——把排序改回即指名转红，已验；已接 verify 链）。
- **记账（待裁定）**：`ml:trainFromExcel` 把工艺写死为 `needle_coke`（不看页面当前工艺），且按设计恒为研发训练、不产可晋级模型——界面「导出训练模板 → 选择 Excel 训练」对首客是一条出不了正式模型的路，文案未说明；`ml.ts` 注释仍写「训练侧声明 winfeat.v1」（常量实为 v2）。
- 装机顺带发现（记账不修）：图谱工业就绪度弹层「证据」直接显示原始 JSON（违反禁裸 JSON）；许可证页已授权功能列出「经济中心进阶功能」（经济已下线，㉙ 同类残留）；节点检查器「设备类目」显示内部码 `heat_exchanger (已停用)`；节点改名 / 保存基础信息不写审计日志（仅 capability_auto_granted），是否应审计待核。

### S0-1 · 合入 R15/R16（补丁来自 2026-09-29 云端 Claude Opus 5.5 试实施；2026-09-29 Claude Sonnet 5.5 合入并补全验证，推理强度低；⚠ 待 Opus 复核）

- 来源：[`简化与上手复审-Claude-20260929.md`](简化与上手复审-Claude-20260929.md) F1/F2/F6。文件所有权：`src/services/desensitization-pipeline.ts`、`src/services/governance-service.ts`、`src/main/ipc-capabilities.ts`、`src/renderer/app.js`、`page-task-center.js`、`page-task-data-editor.js`、`page-settings.js`、`src/renderer/locales/en.js`、两道新门与 7 个受控档测试、`test/domains/two-stage-dimensionless.js`（本次补）、`package.json`、本清单。无数据库迁移。中转件 `0001/0002` 补丁与交付包 tar.gz 已删除（实施方案 md 保留）。
- **R15**：工艺参数（layer3）命中统计扰动规则、或无量纲化缺基准时，不再加噪，回落可精确还原的默认仿射，映射参数记 `p1_refused`（`rule_statistical_perturbation` / `dimensionless_no_ref`）；原料/结果/产品层的统计扰动按映射里已记账的实际 `noise` 还原（V2 建议区间与扁平 `recommended_value` 扣回偏移，`adjustment_amount` 原样即真实调整量），旧行只有 `noise_sample`（另一次抽样）的保持不还原。界面：预览下拉对工艺参数置灰 P1；策略说明不再把 P1 推荐给温度/压力，删除已失实的「固定随机种子」说法。
- **R16**：`governanceService.assertAccess` 在 `single_user` 档（默认）下，对库里角色为 admin 的在用账号，无显式授权时返回隐式职责（`grant_id=single_user:implicit-admin`，随调用方审计落账）；显式授权仍优先；操作员、冒称 admin、停用账号、策略表不允许的动作照旧拒绝；`controlled` 档保持逐项授权。新增 `currentSecurityProfile()`。设置页「业务职责授权」加一句单机说明。任务链「提交审核 / 待审核 / 待审查」统一为「提交分析 / 待分析」，英文词条同步。
- 旧测试「升级不刷掉」：`v62-g4`、`v63-s3`、`v62-c1`、`v63-s5`、`v62-i2`、`v67-j38`、`v67-j40` 原守「管理员无授权即拒」，改为在测试开头切到 `controlled` 档继续守原能力，断言一条未删。**本次补一处补丁遗漏的**：`test/domains/two-stage-dimensionless.js` 的 `S42-5 验收③` 原守「三源皆缺 → 降级统计扰动 + `degraded_from`」，被 R15 改掉后转红，已升级为守新行为（回落 `P2_AFFINE`、记 `p1_refused=dimensionless_no_ref`、无 `degraded_from`、无 ref 记录、**且不得出现 `STAT_PERTURB` 映射**——「该挡的仍挡」），断言未删。
- 新门：`test:v68-f2-perturb-restore` 8/8、`test:v68-single-user-duty` 7/7，均接入 `test:quality-gates`。反例（dist 上临时改、跑门、逐字节还原，sha256 一致）：①撤掉两处 `STAT_PERTURB` 还原 → 红在「V2 建议区间扣回 noise」「扁平建议扣回 noise」；②layer3 回落改回 `continue` → 红在 ①③；③撤掉单机隐式职责 → 红在单人门 ①。
- **验证与边界（如实）**：本次在云端 Linux 容器（Node 24.14.1 / npm 11.11.0、Electron 43.2.0、Xvfb，真实 Electron 运行）执行，**不是负责人的 Windows 本机**；`package-lock.json` 中的 `registry.npmmirror.com` / `cdn.sheetjs.com` 被容器出站策略封堵，依赖改在临时目录用副本安装（xlsx 临时用 npmjs 的 0.18.5，仓库文件未改）。`npm run build` exit 0；两道新门与 7 个受控档测试、`v68-z1-preview-parity`、`outbound-leak-guard`、`v67-j58/j60`、`v68-c3`、`v57-m5`、`v67-j37/j39`、`v68-z1-test-script-wiring` 均 exit 0；`i18n:check`、`human:label-check`、`test:docs-truth` exit 0；`test:ui` exit 0（160 s，失败 0）。**完整 `npm run verify` 在本环境不可能 exit 0，与本批改动无关**：第 2 步 `test:p0d-electron-policy` 找 `electron.exe`，`design-lint` 基线以 Windows 反斜杠路径为键，`test:doc-links` 缺 V6.7 取证目录，另有 Windows 虚拟环境路径 `.\ml\.venv\Scripts\python.exe`、`windows-reparse-gate`、`CdpGateway` 依赖等。替代做法：把 `verify:body` 展开为 443 个原子步骤逐步执行遇失败不停，416 通过、26 失败，**这 26 项在干净 HEAD 上逐项同样失败且退出码一致**；`run-tests.js` 另比对失败条目（除上述 `S42-5` 已升级外，剩余 9 项与干净 HEAD 逐条一致）。**故 S0-1 只标 🔄：须在负责人 Windows 本机补跑完整 `npm run verify` 与 `test:ui` 取得 exit 0，并经 Opus 复核，方可 ✅。**
- 日志：全部落在 [`取证/运行产物/S0-20260929/`](取证/运行产物/S0-20260929/README.md)（`chain-results.jsonl` 逐步退出码、`baseline-compare.txt` 干净 HEAD 对照、`gates/`、`counterexamples/`）。

### S0-3 · 封堵两条出境旁路（2026-09-29，Claude Sonnet 5.5，推理强度低；⚠ 安全，待 Opus 复核）

- 文件所有权：`src/services/dpo-judge-service.ts`、`src/services/llm-extract-service.ts`、`src/main/ipc/llm-extract.ts`、`src/main/preload.ts`（仅注释）、`page-task-data-editor.js` 粘贴日志段、`page-decision-center.js` 方案优选对比文案、`en.js`、新增 `test/v68-s0-outbound-bypass.js` 与 `test/v68-s0-outbound-callsite-whitelist.js`、`package.json` 接线、本清单。无迁移，未增删 IPC 通道与 preload 出口。
- **DPO 评判**：裁判只取 `provider_type='local'` 且已启用的 provider（`findEnabledProviderByType('local')`，默认本地优先）；云端 provider 一律拒绝，人话原因「方案优选对比需要本地大模型：候选建议含真实参数名与数值，不会交给云端模型评判……」；选出后发请求前再断言一次 `provider_type==='local'`（两层互为冗余）；本地端点按 `normalizeProviderEndpoint` 规整。`preference_judge` 记本次实际裁判模型名。决策页文案由「云端大模型当裁判 / 文本摘要（已脱敏）」改为「本地大模型 / 只交给本机的本地模型评判，不会发往云端」；按钮仍在（随 S5-3 移除），未改成自动调用。
- **日志抽取**：删除云端模型选择与云端调用路径。`allowCloud=true` 在选模型、发请求**之前**即被服务端拒绝（`CLOUD_EXTRACT_NOT_ALLOWED`）；无本地模型 → `NO_MODEL_AVAILABLE`，前台固定人话「粘贴日志识别需要本地模型；也可直接手工录入或导入文件。」；IPC 不再返回 `requireCloudConfirm`；前端删除「云端模型确认」弹窗与 `tde.llmExtractCloudConfirmed` 动作、不再传 `allowCloud`；en.js 删除失去引用的 11 条词条并补新词条。preload 签名不变（旧调用方传 `true` 会得到明确拒绝）。
- **出站调用点白名单静态门** `test:v68-s0-outbound-callsite-whitelist`（5 项，接入 `test:quality-gates`）：扫描 `src`（不含渲染层）的 http/https/http2 引入、`fetch(`、`net.request/fetch/connect`、XHR/WebSocket、常见 HTTP 客户端库；白名单 7 个文件逐条写理由并登记调用点数量（多一处也红）、过期条目也红。**白名单比方案多一个文件**：`local-model-health-service.ts`（只发无正文无密钥的 GET 读模型列表，见待裁定 ③）。
- **运行时门** `test:v68-s0-outbound-bypass`（8 项，桩掉 `http.request`/`https.request`/`fetch` 数调用）：云端 provider 零 HTTP（DPO / 抽取各路）；路由的交互/深度模型指向云端 provider 也不被选中；本地路径照常（各恰好一次、目标为本地端点）；IPC 层拒绝与人话提示；界面与说明源码锁定。
- 反例（见 `counterexamples/SUMMARY.txt`）：DPO 回到旧行为 → 红 ①②③；撤 `allowCloud` 拒绝 → 红 ④⑦；选模型不要求 local → 红 ⑤；`src` 临时新增 `fetch` 探针 → 白名单门红并指名文件；白名单文件里多一处调用 → 红。**如实：DPO 两层本地断言各撤一层仍零 HTTP（有意的纵深防御），两层都撤才转红。**
- 验证：`npm run build`、`i18n:check`、`human:label-check`、`tsc` exit 0；两道新门 exit 0；`v57-s2b-phase8-access`、`v57-s2d1-ingest-access`、`v63-r2-reachability`、`v63-r2-preload-classification`、`rc-preload-governance` exit 0；`test:ui` exit 0；完整 verify 同 S0-1 的环境说明（443 步展开，与干净 HEAD 失败集一致）。**只标 🔄，待 Windows 本机完整门与 Opus 复核。**
- **待裁定与处置**（①②已处理；③④⑤ （2026-09-30 负责人已逐条裁定并落地，见本节末「云端 · S2 收尾、第三轮复核与待裁定落地」））：
  1. ✅ **已裁定（负责人 2026-09-29「按你建议执行」）· 日志抽取选模型口径**：旧代码在遗留表 `model_configs`（无 `provider_type` 列）里按路由 provider id 找 `model_code`，两边 id 通常对不上，且无法证明是本地。现按 `modelConfigService` 的 `provider_type='local'` 选取（与 DPO、`ai-orchestrator` 同口径）；旧表未动，别的功能照常读它。影响：只波及粘贴日志识别；此前几乎必然找不到模型，仅「只在旧表配了本地模型且路由 id 恰等于其代号」的用户会改为提示「需要本地模型」，到「模型接口配置」启用本地 provider 即可（未在真实库验证，属推断）。顺带修：provider 模型名不再按冒号切（Ollama 的 `qwen2.5:14b` 之类）。
  2. ✅ **已修（同批）· 节点匹配查询列名**：`loadNodeEntries` 查 `cp_graph_nodes.node_name`，该表列名是 `display_name`，查询恒抛错并被 `catch` 吞掉，本地模型返回合法 JSON 也被当成「解析失败」。改为 `display_name AS node_name`；`test:v68-s0-outbound-bypass` 增加 ⑥ 的 `parse_ok` 断言与 ⑥b（事件按节点显示名匹配到图谱节点）共 9/9 exit 0；反例：把列名改回旧的 → 红在 ⑥、⑥b（`counterexamples/cx-s0b-C-nodecol.txt`，sha256 逐字节还原）。
  3. **`local:ping` 的探测地址由渲染层传入且未限定回环**（`local-model-health-service.ts`，只发 GET、不带密钥与任务数据，不属出境，但可探测任意主机）；另外「本地 provider」是使用者自己声明的类型，端点并未校验为回环/内网。是否要求本地 provider 端点必须为回环/内网地址？
  4. **DPO 语料标签**：方案优选对比存入 `distillation_corpus` 的候选文本是已还原的真实建议，却写 `desens_state='desensitized'`；而该表可经「反哺语料」导出。本批只堵了发往云端，语料标签与导出边界未动。是否纳入 S5-2 反哺语料导出的评审？
  5. `CdpGateway` 是独立应用，其出站调用未纳入本白名单门（本批只覆盖主应用 `src`）。

### S1 · 单机傻瓜化 · 交接与首启（2026-09-29，Claude Sonnet 5.5，推理强度低；⚠ S1-2 / S1-4 / S1-9 待 Opus 复核）

- 文件所有权（按项）：**S1-1** `operator-import-panel.js`、`test/helpers/renderer-vm.js`（新，vm 沙盘夹具）；**S1-2** 新 `pages/task-readiness.js`（提交就绪度与统一入口 `startTaskAnalysis`）、`page-task-center.js`、`page-task-data-editor.js`（抽走 `_computeSubmissionReadiness`）、`ipc/audit.ts`→最终落在 `ipc/model.ts`（`desensitization:outboundHistory`）、`preload.ts`、`index.html`；**S1-3** `page-task-center.js` 默认模型检查；**S1-4** `outbound-preview-approval.ts`、`ipc/model.ts`（`model:extendOutboundPreview`）、`preload.ts`、`page-task-center.js` 的 C2 弹窗；**S1-5** `page-task-center.js`、`page-decision-center.js`；**S1-6** `onboarding-wizard.js`、`page-dashboard.js`、`ipc/runtime.ts`、`app.js`、`page-settings.js`；**S1-7** `license-service.ts`、`ipc/graph.ts`、`page-process-graph.js`、`page-settings.js`；**S1-8** `three-tier-disclosure.js`、`page-decision-center.js`、`production-evidence-gate-service.ts`；**S1-9** `seed-data.ts`、新 `services/prompt-factory-service.ts`、`prompt-template-repository.ts`、`ipc/prompt.ts`、`preload.ts`、`page-prompt-center.js`；公共：`en.js`、`package.json` 接线、`scripts/ipc-contract-check.js`（BACKEND_ONLY_ALLOWLIST +3）、`test/rc-preload-governance.js`（removed +3）、`scripts/keyboard-reachability-census.js`（基数 81→80）。无迁移（head 仍 v107）、`V2_OUTPUT_SCHEMA` 未动、无新依赖。
- **S1-1**：确认页只留一份「确认表头和来源单位」，删掉只读的「需要逐列确认」列表；「标记待管理员处理」只留给已阻断位号；候选只有一个单位 → 自动选中；有规范单位则排第一；唯一单位与规范单位不一致时只选单位，「换算 / 停止」仍须显式选（确认按钮保持禁用）；多个单位不自动选。`test:v68-s1-import-confirm-once`（6 项）。
- **S1-2 ⚠ 统一「开始分析」入口**（交接结果卡、任务列表行/菜单、编辑器共用 `window.startTaskAnalysis(taskId, opts)`）：状态必须是草稿/待送审 → 就绪度检查（缺项则打开编辑器并 toast 指明缺项）→ 余额确认 → `_continueTaskAnalysis`：仅本地 → 本地分析；云端 → 先判断要不要弹脱敏策略预览，再走 C2；云端模式下只有一个可用模型 → 直接设外发许可并调用，多个 → 选择发送方式。**弹策略预览的条件**（`taskNeedsPolicyPreview`）：`previewFull` 有未覆盖字段（`uncovered_count>0`）、或没有任何字段、或该工艺此前没有人工确认过完整外发（`desensitization:outboundHistory`）、或接口失败（按需要预览处理）、或使用者主动「调整脱敏策略」。**设计取舍**：不为省一次点击而放宽 C2——C2 完整外发预览仍是唯一必经的人工确认，本批只减少「先弹策略预览」这一层；`outboundHistory` 通道要求任务 `execute` 权限，按工艺（`process_code`）关联审计 `OUTBOUND_PREVIEW_CONFIRMED`，工艺为空或查不到一律按「没确认过」。反例：同一工艺以外的确认、别的审计事件、空工艺都不算历史（`test:v68-s1-outbound-history` ①–⑤）；有未覆盖字段/失败/无历史仍强制预览、状态不合法不放行、缺项不放行、C2 门仍在（`test:v68-s1-start-analysis`）。反例见 `counterexamples/cx-s1-F-history-any-process.txt`（历史查询不按工艺 → 红）。
- **S1-3**：多个启用模型时默认只勾默认模型（无默认则只勾第一项）；切换在线直发/离线导出后仍只勾默认；该挡的仍挡：一个都不勾 → 拒绝继续、不写外发授权；手动多勾仍可多模型并行。`test:v68-s1-model-default-check`。
- **S1-4 ⚠ C2 外发预览倒计时与延长**：预览 10 分钟到期；到期前提示「延长 10 分钟」，累计不超过 60 分钟；到期一律按「未确认」处理、**零发送**；界面倒计时剩 ≤2 分钟变色并出现延长按钮。**设计取舍**：计时以主进程为准（`outbound-preview-approval.ts` 的 `armExpiry`），前端倒计时只是展示；到期由主进程定时器与前端各自收起（前端到期时再通知主进程按未确认解析），谁先到都不会发送；延长通道 `model:extendOutboundPreview` 要求主窗口发送方（否则写审计 `IPC_UNAUTHORIZED_SENDER`）、已登录、对该预览所属任务有 `execute` 权限，且只延长仍在等待的预览（不存在 → `NOT_FOUND`，到顶 → `MAX_REACHED`，都不新建审批）。反例（`test:v68-s1-preview-countdown` ②–⑥）：延长后旧定时器被清除；累计到 60 分钟拒绝再延长；超时（含延长后的最终到期）→ 零发送、条目移除；延长不等于批准（仍须带指纹逐请求确认）；任务号不符 / 已结束的预览不能延长；非主窗口来源被拒并写审计。`counterexamples/cx-s1-E1…E3`：保留旧计时器 / 去掉上限 / 任意发送方均转红。
- **S1-5**：任务中心筛选增「全部阶段」，列「所在页面」，点击跳转到该任务所在的页（决策阶段直达决策页、反馈阶段进反馈与验证）；默认视图仍只列分析阶段（该挡的仍挡：防止同一任务两个中心双现）；决策阶段任务可克隆（`dec.cloneTask` 复用任务中心的 `cloneTask(taskId, opts)`，成功后跳任务中心，失败不跳页）。`test:v68-s1-task-center-stages`。
- **S1-6**：首启向导改为四步「许可证 → 工艺包 → 大模型 → 导入」：打包版正式模式无有效许可证时不能跳过第 1 步（含直接调用 `_owGoStep` 也越不过），非打包版（开发/测试）可跳过；「安装演示数据」一步移除；大模型一步密钥只发给 saveProvider 且输入框立刻清空、连接失败不能点下一步；驾驶舱增「开工清单」卡（`dashStartupChecklist`）。`test:v68-s1-onboarding-steps`；升级 `test:v68-e2-onboarding-process-choice`、`test:v67-j3-j2-first-run-provenance`（守新行为，未删）。
- **S1-7**：许可证拒绝提示用人话（`licenseDeniedMessage`，含功能名与「未导入 / 已过期」原因，不外露权限码）；图谱页删除「退役管理」界面，工厂日历移到设置页（新标签 `plant_calendar`），「事件记录」收进「更多 ▾」菜单；「加节点」改下拉，不再要求手输 layer/内部码/JSON。**后端不删**：`graph.getRetirementStatus`/`graph.retireOldTables`/`demo.install` 的 preload 出口按 R12 退役并登记 `BACKEND_ONLY_ALLOWLIST`（到期日与 owner 齐全），IPC 通道未删。`test:v68-s1-graph-humanize`；升级 `test:v68-z1-pg-button-census`。
- **S1-8**：三处披露（三层披露 L1/L2、决策中心、生产证据门）统一为「本次无本厂历史数据支撑」；旧说法不再出现。升级 `test:v68-a5-ml-not-used-disclosure`、`test:v68-a5-three-page-evidence`。
- **S1-9 ⚠ 提示词出厂模板改写与版本化升级**（R23）：五个系统模板改为机理为主、ML 有则引用；`COMMON_DATA_PROMPT` 增 ML 段；`V2_OUTPUT_SCHEMA` 不动。**版本化**：出厂修订号编码在 `prompt_template_versions.version_note` 的「出厂版本 rN」（无迁移）；`ensureFactoryPromptRevisions` 只在**当前激活的是出厂版本**时插入新出厂版本并自动切换（旧出厂版本的角色/任务/推理段原样保留）；激活的是客户自建版本 → 不切换、不改写，界面出现「有新的出厂版本」提示，点「知道了」后不再提示，更高出厂版本号出现时再提示（`prompt:getFactoryNotices` / `prompt:ackFactoryNotices`）；「恢复出厂」（`prompt:restoreFactory`，与激活同一道 `prompt.activate` 令牌门槛）激活最新出厂版本、客户版本全部保留；重复启动幂等。**设计取舍**：出厂升级永不覆盖使用者的定制（该挡的仍挡）。反例：升级时覆盖客户自建版本 → 红（`cx-s1-H-overwrite-custom.txt`）；出厂模板改回旧文风 → 红（`cx-s1-I-old-style-rewrite.txt`）；不出提示 / 点「知道了」不落确认 → 红（`cx-s1-J-no-notice-ack.txt`）。`test:v68-s1-prompt-factory`。**负责人待办：用真实大模型对新旧提示词做同题对比**（本批无付费调用，未做）。
- 验证（收据 `取证/运行产物/S1-20260929/README.md`，环境同 S0：云端 Linux 容器，非 Windows 本机）：`npm run build` exit 0；九道新门（`test:v68-s1-*`，均已接入 `test:quality-gates`）与升级门 exit 0；`i18n:check`、`human:label-check`、`test:docs-truth` exit 0；`test:ui` exit 0（160.0 s，失败 0、警告 0）；`test:doc-links` exit 1 且失败链接集与干净 HEAD 逐条一致（V6.7 取证目录未入库）；完整 verify 展开为 443 步（+3 步 S1 新门 = 446 行结果）：PASS 425 / FAIL 26 / SKIP 1，26 项失败全部在 S0 已逐项对照干净 HEAD 的失败集内，**相对基线新增失败 0**；`electron test/run-tests.js` 失败条目与干净 HEAD 的 9 项一致。**只标 🔄，待 Windows 本机完整门与 Opus 复核。**
- **门禁过程中发现并已修的三处回归（S1 自己引入的）**：① 键盘可达普查 83>81：任务菜单新增的三项补 `tabindex="0" role="menuitem"`，基数按普查提示 81→80；② 空 catch 普查 7>6：预览超时里的 `.catch` 补说明；③ `audit.ts` 的 IPC handler 数超锁定基线（49→50）：把 `desensitization:outboundHistory` 挪到 `model.ts`（同样是外发预览相关），`audit.ts` 保持 49，`test:v68-s1-outbound-history` 改从 `registerModelHandlers` 取通道。另有两处旧测试把旧行为当契约、按「升级不刷掉」改断言：`I2-2`（prompt 通道数 18 → 原 18 个必须全在且只增 3 个）、`S1-2 首启向导/demo 安装链路`（向导不再安装演示数据 → 断言改为不得再调用 `demo.install` / 不得申请 `demo.manage`，`pack.import` 令牌与后端 demo 高危校验断言保留）。链步骤 8 的结果早于该两处升级，最终以 `gates/s1-run-tests.txt` 为准。
- **反例覆盖（如实）**：`counterexamples/` 里有 E1–E3（S1-4）、F（S1-2 历史不按工艺）、G（S1-7 许可话术）、H/I/J（S1-9）以及 S1-2、S1-6 的行为断言日志。S1-1、S1-3、S1-5、S1-8 的「该挡的仍挡」用例是行为断言（见各门 ④⑤⑥），本批**没有**再做「临时改源码转红」的变异证明；如需补，请在复核时指出。
- **偏离方案 / 待裁定**（2026-09-30 负责人已逐条裁定并落地，见本节末「云端 · S2 收尾、第三轮复核与待裁定落地」）：
  1. `desensitization:outboundHistory` 通道放在 `model.ts` 而不是 `audit.ts`（原因见上，属实现位置选择，通道名与语义不变）。
  2. S1-7 移除 `graph.getRetirementStatus`、`graph.retireOldTables`、`demo.install` 三个 preload 出口（对应前端入口已删，R12/R19 退役），登记 `BACKEND_ONLY_ALLOWLIST`，**主进程 IPC handler 保留**；如要连同 handler 一并删除请负责人裁定。
  3. **负责人待办**：S1-9 需用真实大模型对新旧提示词做同题对比（本批无任何付费调用）；Windows 本机完整 `npm run verify` 与 `npm run test:ui` 仍要跑。
  4. S0 遗留 ③④⑤ 未变，仍待裁定（见 S0-3 记录）。

### S2 · 入口与视图（2026-09-29，Claude Sonnet 5.5，推理强度低；⚠ S2-3 / S2-4 待 Opus 复核）

- 文件所有权（按项）：**S2-1** 新 `pages/flow-guide.js`（流程条自 `app.js` 抽出）、`app.js`（仅去掉旧实现并改注释）、`index.html`（加载 flow-guide.js）、`page-task-data-editor.js`（`_isEditorWizardMode` 默认开）；**S2-2** `page-data-gateway.js`（`dgPipelineStartImport`、高级页签改名与引导话术）、`data-gateway/operator-import-panel.js`（导出 `pickFile`）、`en.js`；**S2-3** `page-ml-monitor.js`、`app.js`（仅 `mlMonitorTab` 初值注释）、`test/v68-z1-ml-button-census.js`、`test/smoke-actions.js`、`test/v64-u234-ui.js`、`test/v64-r2-diagnosis.js`、`test/v65-r7-r10-ui.js`；**S2-4** `main/seed-db-residue.ts`（`isCleanCustomerPackage`）、`main/first-run-mode-prompt.ts`（`decideFirstRunMode` 等）、`main/index.ts`、`main/sandbox-mode.ts`、新 `main/sandbox-license-seed.ts`、`main/bootstrap.ts`（沙盘读种子）；公共：`en.js`、`package.json` 接线（4 个新门进 `test:quality-gates`）、`scripts/keyboard-reachability-census.js` 无改动（基数 S1 已降到 80）。无迁移、无新增 IPC 通道、preload 无增删、`V2_OUTPUT_SCHEMA` 未动、无新依赖。
- **S2-1 流程条与三步向导对所有人**：`renderFlowGuide` 不再按角色过滤（管理员一个人用系统时也有引导）；阶段改为「导入或录入数据 → 建任务 → 开始分析 → 查看建议并决策 → 执行反馈」；没有任务 → 第 1 步「导入或录入数据」直达三步导入视图；草稿 → 第 2 步「开始分析」走 S1-2 统一入口 `startTaskAnalysis`；`analysis_failed` → 「查看原因并重试」（既有重试方式选择弹窗）；`awaiting_offline_result` → 「导入离线结果」（既有导入弹窗）；分析中禁用按钮；追踪状态清单补入这两个此前会让流程条消失的状态。三步向导（`_isEditorWizardMode`）默认对所有角色开启，顶栏手动切换保留。`test:v68-s2-flow-guide`（9 项）；反例：把角色过滤加回去 → 7 项转红（`counterexamples/cx-s2-1-*`）。
- **S2-2 管理员导入并入三步导入**：「导入时序文件」切到「导入流水线」页签的三步导入视图并记住选择（不再进高级页），已经在该视图时再点直接打开选文件对话框；高级「文件导入」页改名「批量入库（不建任务）」，页面引导话术与 en.js 同步；「导入 LIMS 化验文件」保持现状（S3-5 之前）。`test:v68-s2-import-entry`（6 项）；反例：入口改回旧行为 → ①② 转红。该挡的仍挡：批量入库页管理员仍可经高级数据工具到达，操作员仍进不去。
- **S2-3 ⚠ 研究类功能前端入口移除**：模型治理页签只留「模型门 / 服务状态 / 训练历史」，移除预测查询、调整收益矩阵、指标 Schema、分析工具、目标反算、因果关系分析、数据来源链路、RAG 向量库、实际效果对照、敏感性分析、异常诊断 11 个页签与「高级分析」开关（含 `ml.toggleAdvanced` 注册），就绪度只剩「ML 模型训练」一张卡（去掉机理发现 / 工况自动分群）。**设计取舍**：只移入口，研究页签的渲染函数、动作注册、后端服务 / IPC / preload 原样保留（S3 后台化要调用，整页由 S3-4 只读卡片取代时再清理）；不可达靠三层：页签条不渲染、`mlSwitchTab` / 页面状态恢复只认三个页签（别的一律回模型门）、`renderMLMonitor` 入口再归一化一次。**反例**（`counterexamples/cx-s2-3-*`）：去掉 `mlSwitchTab` 归一化 → 红 ④；页签条加回「预测查询」→ 红 ①⑤；就绪度加回机理发现 → 红 ③；**如实：只撤「页面状态恢复」一层归一化仍绿（`renderMLMonitor` 兜底，有意的纵深防御），两层都撤才转红**。**与方案的偏离**：方案写「删除 gwRegisterActions 注册」——实际只删了 `ml.toggleAdvanced`。原因：其余动作的渲染代码仍在（要留给 S3-4 一起清理），静态门 `test:v57-p14-action-delegation`「有渲染无注册」会红；约 40 个测试静态读取这些渲染代码（风险回报、增益矩阵、信任分等），整块删除需一并改写。由此 `ml-button-census` 里 42 个不可达动作按「R18 入口已移除」逐一登记进 `NOT_REACHED`（脚本生成的清单，含原因），并新增「研究页签不可达」专项。**放大推演 `data-feature="scaleup"` 无证隐藏——与方案假设不符，见待裁定 1。**
- **S2-4 ⚠ 客户只有正式模式（R19）**：`decideFirstRunMode` 决定表（次序即优先级）：冒烟实例 → 不动；显式 `COGNIG_RUNTIME_MODE` → 不动；主库已存在 → 不动；**沙盘新库 → 自动 DEMO**；**干净客户包（已打包且包内无 `resources/seed-db`，判据 `isCleanCustomerPackage` 与 `planSeedDatabaseAction` 的 `skip_no_corpus` 同源）→ 自动 PRODUCTION，不再弹三选一**；其余（未打包、带随包语料的内部功能测试包）→ 仍询问（V6.7 B7 那类研发 / 正式二元对照要用）。`index.ts` 在询问与建库之前先调 `applyAutomaticFirstRunMode()`，用户关掉询问仍不给默认值（原边界不变）。**沙盘许可证**：沙盘里 `auth:importLicense` 被禁，新库又是空库，正式包会卡在「没有许可证又导不进」——进入沙盘（非克隆）时把生产库当前许可证原文作为一次性种子写进沙盘目录，沙盘首次建库后读走并**删除**种子，交许可证服务照常重新验签导入（验不过就不导入、种子照样删、库里已有许可证不覆盖）；复制生产库的沙盘本来就有。`test:v68-s2-customer-formal-mode`（27 项，含 4 类端到端）。**反例**（`counterexamples/cx-s2-4-*`，改 `dist` 并逐字节还原）：E1 干净包落 DEVELOPMENT → 红 ①④⑤；E2 忽略「库已存在」→ 红；E3 忽略显式环境变量 → 红；E4 沙盘落 PRODUCTION → 红 ①④；E5 冒烟不跳过 → 红；E6 种子不删 → 红；E7 覆盖已有许可证 → 红；E8 不验签就收 → 红（含「用真实许可证服务，伪造种子被拒」）。
- **S2-4 · `isProductionMode()` / PRODUCTION 分支逐条核对（第一次分析不得被卡）**：
  1. `task-repository.createTask` / `ipc/task.ts task:create`：PRODUCTION 要求指定工艺且工艺已注册（文件来源任务，`evidence_status=file_source`）；没有工艺才拒，提示是人话。前置是首启向导第 2 步导入工艺包——空库无工艺时建不了任务是设计（没有工艺就没有可分析的对象），不是被卡。**测试 ⑤**（含未注册工艺仍被拒）。
  2. `external-model-call-service` PRODUCTION 分支：无已上岗合格模型 → `recordMlNotUsed` 后继续分析（披露「未用 ML」），不阻断；ML 输出不可校验才阻断（只在确实用了 ML 时）。**测试 ⑤**（`resolveActiveQualifiedModel` 只返回「不可用」不抛错）+ 既有 `v68-a5-*`、`v68-d2-*`。
  3. `ml-bridge-service.assertProductionModelEligible`：预测入口硬拒未上岗模型，但外发链路先判资格、不合格就不调，所以不会在第一次分析里被踩到。
  4. `task-state-machine.transition(→ready_for_review)` 的 `assertNoAssumedValues`：只挡「假设值 / 已判定不可信」血缘。**测试 ⑤**：同一份任务在 PRODUCTION 与 DEVELOPMENT 下提交结果一致（都放行），再加 ASSUMED 反例 → PRODUCTION 仍挡、DEVELOPMENT 放行（证明「一致」不是模式判断失效）。
  5. `historian-import-service` 稳态窗「确认并建任务」要求唯一已确认批次：这是批次证据专用入口（B1 有意保留），不在文件交接首次分析路径上。
  6. `ml-readiness-config-service`（区间覆盖率下限）、`model-qualification-service`（生产回测）、`economic-traceability-service`（转换公式须 Approved）：属模型资格 / 经济核算，不在第一次分析路径上。
  7. 渲染层 `app.js` 沙盘培训页在 PRODUCTION 置灰、`page-task-center` 的建任务路径与批次选择、`onboarding-wizard` 许可证必需（`_appPackaged && PRODUCTION`）：与本批无冲突；沙盘新库为 DEMO，故沙盘里培训页可用、向导不要求许可证。
- **验证与收据**：见本节末「S2 门禁」条与 `取证/运行产物/S2-20260929/README.md`。
- **⚠ 本批未收口（额度用尽，中途停下交接）**：S2-1…S2-4 代码与 4 个新门已提交，新门与反例已在本环境跑过（`v68-s2-flow-guide` 9/9、`v68-s2-import-entry` 6/6、`v68-s2-ml-research-entry` 8/8、`v68-s2-customer-formal-mode` 27/27，反例见 `取证/运行产物/S2-20260929/counterexamples/`；`v64-u234-ui` 18/18、`v64-r2-diagnosis` exit 0、`i18n:check` / `human:label-check` / 键盘可达 / 空 catch / `ipc-new-handler-gate` / `test:v68-z1-test-script-wiring` 通过）。**尚未做**：① 完整 verify 展开链只跑了开头 19 步，未出结果；② `test:ui`、`test:docs-truth`、`test:doc-links` 未跑；③ `test:v68-z1-ml-button-census`、`test:v65-r7-r10-ui` 依赖 Windows / 本机 ML 环境，本环境无法运行，已按新页签集合改写但**未经实跑**，须在本地跑；④ S2-1 / S2-2 的变异反例日志未落盘（过程中已验证转红）；⑤ 没有写 `S2-20260929/README.md`。**下一步（本地）**：`npm run build` → 四个新门 → 完整 `npm run verify` → `npm run test:ui`，逐项对照 S1 收据里的基线失败集；标 ⚠ 的 S2-3、S2-4 请 Opus 复核。

**待裁定（S2）**（2026-09-30 负责人已逐条裁定并落地，见本节末「云端 · S2 收尾、第三轮复核与待裁定落地」）：
  1. 放大推演 `data-feature="scaleup"`：方案说「确认无证或未授权时隐藏」，源码事实是 `featureVisible` 语义为「无证 = 全显」（防黑屏红线，服务层 `requireFeatureIfLicensed` 也是无证放行，四个既有测试逐字镜像该真值表）。本批**未改**。要不要只对「已打包且正式模式」无证时隐藏 scaleup（服务层是否同步收紧）？
  2. `app.js` 里沙盘培训页在 PRODUCTION 的提示写着「请切换至演示或开发模式后再进入」，而 R19 之后客户没有模式切换入口（沙盘新库固定 DEMO，应引导去「系统设置 → 训练沙盘」）。文案未改，等你裁定。
  3. S2-3 只删了 `ml.toggleAdvanced` 注册，其余 42 个研究动作的渲染与注册暂留（原因见上），随 S3-4 整页替换清理——是否接受这个偏离？

### 云端 · R15 统计扰动还原 + R16 单机单人收口（2026-09-29，Claude Opus 5.5；负责人裁定「按建议」「全部改成单机版单人模式」）

- 来源：[`简化与上手复审-Claude-20260929.md`](简化与上手复审-Claude-20260929.md) F1/F2/F6（第 00 节为对照最新 main `d21a087` 后的逐条状态）。文件所有权：`src/services/desensitization-pipeline.ts`、`src/services/governance-service.ts`、`src/main/ipc-capabilities.ts`、`src/renderer/app.js`、`src/renderer/pages/page-task-center.js`、`page-task-data-editor.js`、`page-settings.js`、`src/renderer/locales/en.js`、两道新门与 7 个受控档测试、`package.json`、本清单。无数据库迁移。
- **R15**：工艺参数（layer3）命中统计扰动规则、或无量纲化缺基准时，不再加噪，回落可精确还原的默认仿射，映射参数记 `p1_refused`（`rule_statistical_perturbation` / `dimensionless_no_ref`）；原料/结果/产品层的统计扰动按映射里已记账的实际 `noise` 还原（V2 建议区间与扁平 `recommended_value` 扣回偏移，`adjustment_amount` 原样即真实调整量），旧行只有 `noise_sample`（另一次抽样）的保持不还原。界面：预览下拉对工艺参数置灰 P1；策略说明不再把 P1 推荐给温度/压力，删除已失实的「固定随机种子」说法。
- **R16**：`governanceService.assertAccess` 在 `single_user` 档（默认）下，对库里角色为 admin 的在用账号，无显式授权时返回隐式职责（`grant_id=single_user:implicit-admin`，随调用方审计落账）；显式授权仍优先；操作员、冒称 admin、停用账号、策略表不允许的动作照旧拒绝；`controlled` 档保持逐项授权。新增 `currentSecurityProfile()`（与 `isStepUpRequired` 同口径）。设置页「业务职责授权」加一句单机说明。任务链「提交审核 / 待审核 / 待审查」统一为「提交分析 / 待分析」，英文词条同步、删除两条失去引用的旧词条。
- 旧测试「升级不刷掉」：`v62-g4`、`v63-s3`、`v62-c1`、`v63-s5`、`v62-i2`、`v67-j38`、`v67-j40` 原本守的是「管理员无授权即拒」，改为在测试开头切到 `controlled` 档继续守原能力，断言一条未删。
- 新门：`test:v68-f2-perturb-restore` 8/8、`test:v68-single-user-duty` 7/7，均接入 `test:quality-gates`（`v68-z1-test-script-wiring` 4/4）。反例：①撤掉扣回偏移 → 红在「V2 建议区间扣回 noise」「扁平建议扣回 noise」；②工艺参数命中 P1 不回落 → 红在 ①③；③撤掉单机隐式职责 → 红在单人门 ①；编译产物还原后 sha256 逐位一致。
- **验证环境与边界（如实）**：云端 Linux 容器，Node 24.14.1。出站策略拒绝 `registry.npmmirror.com`、`cdn.sheetjs.com`、`www.electronjs.org`、`artifacts.electronjs.org`，因此：依赖改走 npmjs 官方源安装（锁文件不变）；xlsx 以 npmjs 的 0.18.5 临时放入本地 node_modules；Electron 原生模块无法按项目脚本重建（仅允许 win32），better-sqlite3 改为按 Node ABI 本地编译；测试以 Node + 仅限本地的 `electron` 最小替身运行（未进仓库）。`npm run build` exit 0；`i18n:check`、`human:label-check`、`test:docs-truth` exit 0；脱敏/任务页相关 68 个测试 62 通过，失败 6 个（`ui-smoke`、`v64-u234-ui`、`v65-r18-r19`、`v65-r7-r10-ui`、`v67-j72-j76-failure-envelope`、`v68-a5-three-page-evidence`）在最新 main 基线上同样失败；治理相关 65 个测试 62 通过，失败 3 个（`v63-r2-reachability`、`v65-r7-r10-ui`、`v68-z1-ml-button-census`）在最新 main 基线上同样失败（需真实 Electron 窗口 / Windows ML 虚拟环境 / 参数）；`design:lint` exit 1 与 main 基线逐行一致（Linux 下文件基线对不上）。**未跑完整 `npm run verify`、`test:ui`，按契约 §五 本项属 D 级，须在负责人 Windows 本机补跑完整门后才能视为收口。**

### 云端 · S2 收尾、第三轮复核与待裁定落地（2026-09-30，云端 Claude Opus 档；负责人「先 A 后 B」「你自己跑，把剩余工作都做完」及逐条裁定）

- **环境**（如实）：云端 Linux 容器，Node 24.14.1 / npm 11.11.0 / Electron 43.2.0 + Xvfb，依赖安装偏差同 S0 收据（xlsx 临时 0.18.5，锁文件未改）。**不是负责人 Windows 本机**，以下只落仓库实现 / 测试轴。收据：[`取证/运行产物/S2-20260929/README.md`](取证/运行产物/S2-20260929/README.md)。
- **R27（负责人 2026-09-30「首次安装模型 API 不需要设置」）**：首启向导去掉「配置大模型」一步，改三步「许可证 → 工艺包 → 导入第一份数据」，向导全程不读、不写、不测大模型配置；大模型用时再配（无已启用模型时「选择发送方式」在线直发不可选并给「前往模型配置」，可离线导出）；驾驶舱开工清单保留「配置大模型」。升级 `v68-s1-onboarding-steps` ⑥、`v68-e2-onboarding-process-choice`（守新行为，未删断言）；删除 11 条失去引用的英文词条。反例 `cx-r27-A`（向导换回含大模型一步的版本 → 红 ①⑥⑦）、`cx-r27-B`（开工清单删掉大模型项 → 红 ⑥⑧）。已于提交 `R27` 推送。
- **第三轮复核**：见 [`复核-第三轮-Claude-20260930.md`](复核-第三轮-Claude-20260930.md)。S0-1、S0-3、S1-2、S1-4、S1-9、S2-3、S2-4 七项仓库轴复核通过；抽做变异反例 5 个全部转红。
- **RV-1（负责人裁定「按建议改，端点限回环和内网」）**：新增 `services/local-endpoint-policy.ts`——只认 `localhost`、127/8、::1、10/8、172.16/12、192.168/16、fc00::/7 与 IPv4 映射地址，其它主机名一律不认（防 DNS 解析到外网 / 重绑定）。收口：保存 provider（提交端点或启用时校验，停用放行以便关掉坏配置）、测试连接 / 负载诊断、**主分析链本地路径**（绑定后、任何 HTTP 前拒绝并写审计 `LOCAL_ENDPOINT_REJECTED`；发送函数 `executeGuardedOutboundAttempt` 内再校验一次）、DPO 评判、日志抽取（IPC 返回 `LOCAL_ENDPOINT_NOT_PRIVATE` 人话）、本地融合报告、`local:ping`。**复核中发现的比待裁定 ③ 更大的面**：主分析链对本地 provider 走明文、不脱敏、不经 C2 的路径，自报「本地」的外网端点会让整份原始数据出境，本条一并封住。新门 `test:v68-rv1-local-endpoint` 8 项；反例 `rv-1-A/B/C`（撤保存校验 / 撤 DPO 校验 / 判定放行任意主机）均转红。
- **RV-2（复核发现，随负责人授权做掉）**：授权侧档位读取失败按受控档处理（`securityProfileForAuthorization`），R16 单机隐式职责不在读档异常时放行；二次验证口径不变。`test:v68-single-user-duty` ⑧；反例 `rv-2-fail-open-back` 转红。
- **S0-3 待裁定 ④（负责人：放到 S5-2 一起评审）**：DPO 语料 `desens_state` 标签与反哺语料导出边界，本批不动，登记到 S5-2。
- **S0-3 待裁定 ⑤（负责人：要补）**：出站调用点白名单门扫描范围扩到 `CdpGateway/src`（含其渲染层）；新增「http/https 模块别名」规则（`const lib = https;` / 三元选择后再 `.request`），因此 `local-report-service`、`dpo-judge-service`、`local-model-health-service` 的登记数各 +1（都是既有的 `transport = … ? https : http` 别名行）；CdpGateway 唯一出站点锁定「先 `assertPublicHttpsDestination`、解析走 `publicOnlyLookup`」。门 6 项；反例 `cx-s0-3-5-cdp-stray-fetch` 转红。
- **S1 待裁定（负责人：一起删）**：删除 `graph:getRetirementStatus`、`graph:retireOldTables`、`demo:install` 三个主进程 handler 与 backend-only 例外；`rc-preload-governance` 改守「整条通道已删除」，`v68-s1-graph-humanize` ④ 改守「handler 已删」。演示数据服务本身保留（种子与测试用）；许可证特性 `graph.retire` 条目未动（已签发证书可能带此键）。
- **S2 待裁定 ①（负责人：打包版加正式模式、无证时隐藏）**：放大推演在「打包版 + 正式模式 + 无有效许可证」时渲染层隐藏、服务层 `requireFeatureIfLicensed('scaleup')` 拒绝（人话）；打包状态 / 模式未取到时渲染层按隐藏处理，取到后重新套用显隐；只收紧 scaleup，`econ.advanced` / `doe` 语义不变；两侧清单同一份。新门 `test:v68-s2-scaleup-strict` 5 项（直接执行 app.js 里的 `featureVisible`，服务层用测试探针模拟打包版正式模式）；反例 `cx-s2-1q-A/B` 转红。既有四个真值表镜像测试在未打包进程里仍成立，只加注释说明例外。
- **S2 待裁定 ②（负责人：文案要改）**：沙盘培训页正式模式拦截提示改为「请到『系统设置 → 训练沙箱』进入沙箱后再使用」，并加「前往训练沙箱」直达按钮（`app.openSandboxSettings`）。新门 `test:v68-s2-sandbox-entry-copy` 3 项（含正式模式 / 非沙箱仍拦截）。
- **S2 待裁定 ③（负责人：不能接受，先处理掉）**：以语法树可达性分析（从三个保留页签、页面入口与其他文件引用出发）确定研究页签专属代码，删除 105 个顶层定义与 42 个动作注册，`page-ml-monitor.js` 5264 → 约 2060 行；`ml-monitor/dag-causal-tab.js`、`diagnosis-tab.js` 整体删除；复查可达性只剩动态调用的离页钩子。失去消费者的 28 个 preload 出口（`ml.*` 21 个、`diag.*` 3 个、`rag.*` 2 个、`settingsControl` 2 个）按 R-C 规矩撤下，通道登记 backend-only 例外（owner `V6.8-S2-3`，复查 2026-12-31），**主进程 handler 与后端服务保留**供 S3 数据引擎调用。design-lint 基线只降不升（模型治理页 toFixed 存量 36 → 2，两个已删模块条目移除）。按「升级不刷掉」改写的旧测试：`v55-m1-m2-validation-ui-static`、`v60-c1r-risk-return`（静态段）、`v64-o64-4-page-split`、`v64-r2-contract`、`v64-r2-diagnosis`、`v66-r53-ui-windowed`、`v68-s2-ml-research-entry`、`v68-z1-ml-button-census`，以及四个领域测试（`collaboration-csv-backlog` S99-4、`dashboard-diagnostics` SMX1-UI-2/3、`page-auth-safety` F1-1、`presentation-safety-regression` V59-UX02-1）——守「研究入口存在」的断言一律改守「R18 已移除」，同一用例里守后端或其他页面的断言保留。**S2 收尾时发现的回归**：展开链第一轮里 `test:v64-o64-4-page-split` 相对 S1 基线新增失败（它仍在点「高级分析 → 因果关系分析 / 异常诊断」），已随本项改写。
- **门禁**：展开链第一轮（R27 后、本批其余改动前）456 步：PASS 428 / FAIL 27 / SKIP 1，相对 S1 基线新增失败 1（即上条 `v64-o64-4-page-split`），`run-tests.js` 失败条目与 S1 的 9 项逐条一致。第二轮（本批全部改动后）见收据 README：459 步：PASS 430 / FAIL 28 / SKIP 1，相对 S1 新增失败 2（`v68-z1-renderer-class-coverage` 基线残留 `ml-adv-inline`、`v61-m2-batch-aware-training` 守已删的指标 Schema UI），均为本批连带、已修复并复跑 exit 0；`run-tests.js` 链内 11 项中多出的 2 项（`S1-2 demo 安装链路`、`V59-UX02-4`）同样已修，复跑回到与 S1 逐条一致的 9 项；`npm run test:ui` exit 0（163.0 s，失败 0、警告 0）。
- **仍须在负责人 Windows 本机完成**：完整 `npm run verify` 与 `npm run test:ui` exit 0；`test:v68-z1-ml-button-census`、`test:v65-r7-r10-ui`、`test:v60-c1r-risk-return`（Python 段）实跑；S1-9 真实大模型新旧提示词同题对比。
- **英文词条**：研究页签删除后，`en.js` 里只被这些页签使用的词条暂未清理（`i18n:check` 不判孤儿词条；逐条确认无动态引用后再删，避免误删共享词条），列为 S5 收拢时的小项。

### S3-a · 化验方法重复性、图谱可用于分析（2026-09-30，云端 Claude Opus 档；负责人 R28「开始 S3」；推理强度中）

- **S3-1（R21 / R28-Q1）**：迁移 **v108** 给 `field_dictionary` 加 `repeatability_r`（与字段同单位）、`repeatability_note`，两道触发器在库层挡住 0 / 负数 / 非数值（登记 registry、`db-migrations` 导出、`CURRENT_BASELINE` head、`migration-reliability` 的 `LATEST_PACK_ARTIFACTS`）。工艺包导入只在包**明确带了**这两个键时写入（旧包按 overwrite 导入不冲掉现场值，老夹具库无此两列时跳过）；导出只给有值的字段写这两个键。FCC 包 11 个化验字段补方法，4 项（RON 0.2、LCO 密度 0.0005、油浆密度 0.0006、VGO 密度 0.0005）给 r 并标「参考值，未经化验室确认」，其余写「待化验室给定」；数据集中在 `scripts/lib/fcc-lab-methods.js`，生成脚本与一次性补丁脚本 `scripts/apply-fcc-lab-methods.js` 共用（仓库 fcc.cgpack 已与生成脚本分叉，不整包重生成），包版本 1.1.0 → 1.2.0。字典编辑界面加「方法重复性 r」「重复性说明」两栏（显式 parseFloat，非正数当场拦下；服务端 `setFieldRepeatability` 同样拒绝、不传不清零）。新服务 `lab-repeatability-service.toleranceForTargets`：有 r 给容差，没有 r 的目标列入 missing 并写人话原因（指向字典管理），不当 0 / 无穷大（fail-closed），参考值标「待化验室确认」——供 S3-2 预注册门槛用。新门 `test:v68-s3-1-repeatability` 7 项（含迁移中途失败回滚、反向脚本、旧包不冲值）。可维护性门曾因仓库层多 2 处 `prepare` 转红，已把写入挪到服务层。
- **S3-7**：驾驶舱在开工清单下加一行「图谱可用于分析」：每个已登记工艺一项，只看基础就绪（拓扑 / 边分类 / 测点 / 计量质量 / 外发治理），就绪显示 ✓，否则「图谱还缺 N 项」按钮——点击直达工艺图谱该工艺的组态检查逐项清单（`_pgConsumePendingConfigCheck`，只消费一次）；只有进阶项（模型覆盖 / 衡算 / 版本）阻断时不显示为还缺（E4 口径）；读不到不显示。新门 `test:v68-s3-7-graph-readiness-line` 5 项。
- **S3-6**：进行中。后端选窗（文件末段 8→4 小时内所有稳态关键字段判稳且无变点的最长一段，找不到 / 不足 4 小时 / 无关键字段退回整份文件并给人话提示；不写稳态窗表）已写，IPC 预览、建任务卡时段与趋势条、门尚未做；负责人要求合并 main 转本地继续时，半成品放在 `claude/` 分支的 WIP 提交 `f29a3e4`。**更正（2026-10-01）**：该 WIP 提交已随 PR #1 合进 main（合并提交 `99c7263`），后端选窗与 `previewEvidenceWindow` 当时即在 main 上；后续接手见 §8「S3-6」。
- **验证**（云端 Linux，非 Windows 本机）：`npm run build`、两道新门、`v68-b5-import-task-handoff`、`v63-m1-maintainability`、`v63-q1-migration-reliability-contract`、`test:docs-truth`、`i18n:check`、`human:label-check`、`lint:empty-catch`、键盘可达、`ipc-contract-check`、`rc-preload-governance` 均通过；`run-tests.js` 9 项失败与 S1 基线逐条一致。**未重跑完整展开链与 `test:ui`**（负责人要求合并后转本地），须在 Windows 本机跑完整 `npm run verify` 与 `npm run test:ui`。
- **按负责人指示合并 main**（2026-09-30「把这些工作合并到 main 拉取到本地」）：与契约 §四.6「云端不得合并 main」冲突，按负责人当场明确指示执行；合并内容仍须本地完整门。

### S3-6 · 文件建任务默认取末段稳态时段（2026-10-01，Claude Opus 5.5，Windows 本机会话，推理强度低；负责人「继续 V6.8 S3-6」）

- **接手前提**：后端选窗（`file-evidence-window.ts`）与交接服务的 `window_mode` / `previewEvidenceWindow` 由云端 2026-09-30 写成，已随 PR #1 进 main（`99c7263`），本批在其上补齐 IPC、建任务卡与门。⚠ 任务表依赖列写的是 S3-3（⬜），本项按负责人当场指示先行，未等 S3-3；S3-6 只用现有稳态判定，不依赖 S3-3 的自动配对。
- **IPC**（`src/main/ipc/task.ts`）：`task:handoffImportedReceipt` 的 schema 加 `window_mode: z.enum(['auto','whole_file']).optional()`；新增只读通道 `task:previewImportWindow {batch_id, process_code, window_mode?}`，`.strict()` 校验，鉴权与交接同口径（`assertImportBatch` + `assertProcessScope`），返回 `ipcOk / ipcErr`。preload 出口 `task.previewImportWindow`，渲染层调用方为建任务卡。`ipc:new-handler-gate`、`ipc:contract`、`rc-preload-governance`、`v63-m1-maintainability`（task.ts 22 → 23 个 handler，红线 45）均 exit 0。
- **服务**（`task-import-handoff-service.ts`）：`previewEvidenceWindow` 补上与 `handoff` 同口径的回执存在性与工艺一致性校验（`B5_RECEIPT_NOT_FOUND` / `B5_PROCESS_MISMATCH`），否则预览时段与提交时可能不是同一份数据。交接主体、证据窗 / 血缘 / 快照一路（`persistTaskEvidenceWindow` → `fillTaskFromWindowStats` → `publishTaskFileEvidenceSnapshot`）未改，按所选时段记录；`evidence_window_source` 仍为 `file_import_range`，不写 `steady_state_windows`。
- **建任务卡**（`operator-import-panel.js`）：时序回执打开即预览；显示「证据时段：起 — 止（约 N 小时）」、服务端人话提示、趋势条（inline SVG，第一个关键测点走势，所选时段以 `--accent-translucent` 底色高亮，折线用 `--accent`，三套主题都有定义）；「末段稳态时段（推荐）/ 整份文件」下拉切换后重新预览；预览进行中禁用提交；提交时带 `window_mode`；完成后显示实际证据时段。原文案「时序数据按整份文件的实际时间范围汇总；不会创建或冒充稳态窗。」替换为「这只是汇总用的证据时段，不会创建或冒充稳态窗。」（保留「不冒充稳态窗」）。受控事实回执（FACTS）不预览、不显示时段、不带 `window_mode`。所选方式随回执草稿保存，重新进页恢复后重新预览。新增 14 条英文词条（含服务端 5 条提示语），删除失去引用的旧词条 1 条。
- **新门** `test:v68-s3-6-tail-steady-window`（18 项，接入 `package.json` 与 `test:quality-gates`）：① 选窗纯函数 8 项（末段稳态选中 8 小时档；8 小时档含台阶退到 6 小时档；末段漂移 / 末段台阶 → NO_TAIL_STEADY；不足 4 小时 → FILE_TOO_SHORT；无关键字段 / 关键字段无样本 → NO_STEADY_KEYS；每小时一点的关键字段 8 小时只有 9 点 → 不判稳；whole_file / 空样本）；② 交接 4 项（任务值 = 所选时段均值且与整份均值差 > 1、证据窗 / 快照 / 逐值定位 / 样本数 / 审计原因与所选时段一致；whole_file 用整份；找不到稳态退回整份；不写 `steady_state_windows`）；③ 3 项（预览前后 `total_changes()` 不变；事实回执预览为 null、工艺不一致 / 回执不存在拒绝；幂等回放返回原任务、改 `window_mode` 不另建、证据窗与任务值不变）；④ 2 项（vm 沙盘加载真实面板：显示时段 / 时长 / 提示 / 趋势条 / 不冒充稳态窗、旧文案已替换、切换后重新预览、提交带 `window_mode`；事实回执不预览不显示）；接线 1 项。
- **反例**（`取证/运行产物/S3-6-20261001/counterexamples/`，改源码 → 重新编译 → 跑门 → 逐字节还原并重新编译，源文件与 dist 产物 sha256 均还原）：`cx-s3-6-1-min-points`（每字段最少点数 10 → 3）红在 ①「点数不足 10」；`cx-s3-6-2-default-whole-file`（交接默认取整份，方案指定反例）红在 ②「末段稳态」及 ③「回放任务值不变」；`cx-s3-6-3-preview-writes`（预览顺手写库）红在 ③「预览只读」；`cx-s3-6-4-submit-drops-mode`（提交丢掉 `window_mode`）红在 ④「时序回执」。
- **偏离方案**：① 方案写「找不到 → 提示码 `WHOLE_FILE_FALLBACK`」，云端实现分成三个原因码 `FILE_TOO_SHORT` / `NO_STEADY_KEYS` / `NO_TAIL_STEADY`（`kind='whole_file'` 即退回整份），本批沿用并按负责人本次指示以三码为准；② 方案写「一键『改为整份文件』」，做成二选一下拉（可以切回末段稳态）；③ 趋势条只画一个关键测点、不标数值、不显示字段编码（`v61-p6` 禁止导入面板露 `field_code`）；④ 幂等回放时 `evidence_window` 仍返回 null（以任务上已落的证据窗为准，回放不改写）。
- **观察项（未改，交复核）**：夹具调试中发现判稳器 PELT 在纯白噪声段上会报假变点（种子 4 的 6 小时纯噪声段报 1 个），导致选窗退一档；选窗逻辑本身正确，判稳器与 `detectSteadyWindows` 共用，不在本项范围。新门对应用例换用不触发误报的种子并在注释写明。
- **连带修复（拉取 `99c7263` 后本机完整门暴露的既有红，均非 S3-6 引入；属本项文件所有权之外，按「完整门 exit 0」要求一并处理）**：
  1. `test/v60-c2b-constrained-bo.js`：S2-3 撤下 `ml.suggestSampling` preload 出口与页面调用后，两条源码文本断言（preload 暴露 / 页面传工艺）恒红。按「升级不刷掉」改守「R18 已撤出」，服务端工艺边界断言与 Python 单测保留（Python 段实跑通过）。云端 S2 收据 `chain-failed-steps/015.txt` 记录的正是这句报错，但只按步名与 S1 基线比对、归成了环境原因。
  2. `test/v68-z1-ml-button-census.js`：S2-3 删除 42 个动作注册后 `ml.*` 只剩 45 个，扫描口径下限仍写 ≥60，普查在启动 ML 前即退出。下限改为 ≥40（只防扫描器失效）并注释原因；修后本机实跑：声明 45 · 触发 34 · 排除 11 · 未覆盖 0，exit 0。
  3. `src/renderer/pages/page-dashboard.js`：S3-7 的 `graphReady` 拉取结果未按文件约定解构就直接 `d.graphReady` 使用，`v67-j70-dashboard-data-consumed` ①-a 判为「拉了没用」。补一行解构，门不改。
  4. `test/v68-s2-customer-formal-mode.js`：③「未打包 → 仍要问」读的是 `app.getPath('userData')` 下有无主库，测试未隔离 userData，本机 `%APPDATA%\Electron\` 有 7 月遗留库即判成「主库已存在 → 跳过」（干净容器恰好没有）。测试改为把 userData 指向临时目录；未删除本机遗留文件。
  5. `test/v65-r7-r10-ui.js`：S2（`d0ec470`）引入的 `READINESS_CARD_COUNT` 在 `page.waitForFunction` 回调（页面上下文）里直接引用，必抛 ReferenceError。改为作为参数传入；修后在干净 main 副本上绿态 exit 0。
  6. `test/v61-p6-operator-import.js`：本批卡片的 SVG 插值按该门约定逐个 `escapeHtml(String(n))`，两个已转义的组合片段 `band` / `detail` 登记进白名单并写明理由（本批自身问题，首轮 verify 抓到）。
- **生成文件**：`npm run ipc:reference` 重生成 `docs/reference/ipc-ml-reference.{md,json}`、`docs/交付文档/IPC接口域清单.md`（自 S1/S2 删除出口后未刷新：preload 601 → 576、handler 735 → 738）。
- **验证**：Windows 本机。`npm run build` exit 0；新门 18/18；`v68-b5-import-task-handoff` 通过；四个反例全部在预期断言转红并逐字节还原；`ipc:new-handler-gate`、`ipc:contract`、`rc-preload-governance`、`v63-m1-maintainability`、`i18n:check`、`design:lint`、`human:label-check`、`lint:empty-catch`、`v68-z1-test-script-wiring`、`test:docs-truth` exit 0；展开链 461 步 PASS 461 / FAIL 0（1581 s）；**完整 `npm run verify` exit 0（1628 s，第二轮；首轮 exit 1 于 878 s 抓到本批 `v61-p6` 两处，已修）**，日志内可 grep 到新门「18 通过，0 失败」与五处连带修复各自的通过行；**`npm run test:ui` exit 0（162.5 s，失败 0、警告 0）**。收据：[`取证/运行产物/S3-6-20261001/`](取证/运行产物/S3-6-20261001/README.md)。
- **未覆盖 / 仍待**：`test:v65-r6-field-artifact` 本机两层阻断，均早于本批：① 不开 `COGNIG_ECONOMICS` 时 seed-factory 在 R23 硬要 ACTUAL 经济任务而失败（经济下线后 r6 未随之打开开关）；② 打开后 R26 退化面扫描 RED：`historian_import_batches.row_count` 恒 24、`label_pairings.window_feature_schema_hash` 恒一值两条未豁免，另有失效豁免 `evidence-snapshot-model-status`。未处理，登记待裁定。🔴 项按 list §6 须交 Claude Opus 复核（查源码、复跑门与反例）后才能标 ✅，本批标 🔄 待复核。

### S3-6 复核（2026-10-01，Claude Opus 5.5，同一会话自审——实现者即复核者，**不能替代 🔴 要求的独立复核**）

- **R1（P1，须修）大文件默认模式崩溃**：`file-evidence-window.ts:69-70` 用 `Math.min(...all.map(...))` / `Math.max(...)` 展开全部样本。实测 13 万点即 `RangeError: Maximum call stack size exceeded`（5 万点正常）；20 测点 × 1 分钟 × 5 天就会撞上。`handoff` 默认 `auto` 走这条路径 ⇒ 大文件**无法建任务**（S3-6 之前整份汇总不受影响，属回归）；`whole_file` / 无关键字段走早返回不受影响。新门夹具只有几百点，此路径恒绿。修法：改单次循环求极值；新门补一条 ≥20 万点的用例，反例为恢复展开写法。
- **R2（P2，须修）所选时段外的字段被静默丢弃**：汇总只取所选时段后，只在文件前段有样本的字段不进任务，结果与界面只显示变少的「已补入 N 个字段」，不说丢了哪些。修法：结果带回 `omitted_fields`（人话名），建任务卡与审计如实列出；新门补用例。
- **R3（P3）建任务卡预览乱序**：连续切换模式时两次预览无序号保护，后发先至会让显示的时段与所选方式不一致（提交值本身正确）。修法：按请求序号丢弃过期结果。
- **R4（记录，不改）**：时段外的外工艺字段不再触发 `B5_FIELD_PROCESS_MISMATCH`（不写入任务，无污染）；预览 / 交接 IPC 的鉴权只有源码文本断言、无真实拒绝用例（与 B5 既有做法同口径）。
- **核对通过的点**：样本时间在导入时统一规范为同一格式，选窗（`Date.parse`）与汇总（字符串比较）口径一致；证据窗 / 快照 / 逐值定位与所选时段一致；不写 `steady_state_windows`；幂等回放不改写；FACTS 不预览。

### S3-6 复核修复（2026-10-01，Claude Opus 5.5，Windows 本机会话，推理强度低）

- **R1**：`file-evidence-window.ts` 文件起止与末段终点改为单次循环求极值，不再 `Math.min(...arr)` 展开（注释写明 12.5 万点上限）。新门 ① 增「22 万点（22 字段 × 1 分钟 × 7 天）不抛错且仍选出 8 小时末段稳态」。
- **R2**：新增纯函数 `fieldsOutsideWindow(series, selection)`（整份文件恒空，时间口径与汇总一致）。交接结果新增 `omitted_field_names`（字典人话名，查不到退回编码），审计 `TASK_IMPORT_RECEIPT_LINKED` 新增 `omitted_fields`（编码）；预览同样返回 `omitted_field_names`。建任务卡提交前提示「以下字段在所选时段内没有数据，不会补入任务：…。如需保留，请改为整份文件。」，提交后列出「未补入（所选时段内没有数据）：…」。新门 ① ② ④ 各增一条。
- **R3**：建任务卡预览按请求序号只认最后一次返回，过期结果直接丢弃。新门 ④ 增「先发的预览后返回不得覆盖最后一次」（可控延迟桩复现乱序）。
- **新门**：`test:v68-s3-6-tail-steady-window` 18 → 23 项，全部通过。顺带修正门内一处恒真风险：`op.submitTaskHandoff` 动作处理器不返回 Promise，断言结果卡前须等提交完成。
- **反例**（7 个，执行器 `counterexample-runner.js.txt`）：原 4 个照旧；新增 `cx-s3-6-5-spread-back`（恢复展开写法）红在 ①「大文件」、`cx-s3-6-6-omitted-silent`（结果不报时段外字段）红在 ②「所选时段内无样本的字段」、`cx-s3-6-7-stale-preview`（去掉序号保护）红在 ④「连续切换」。全部转红，源文件与 dist sha256 逐字节还原。
- **验证**：Windows 本机。`npm run build` exit 0；新门 23/23；7 个反例全部在预期断言转红并逐字节还原；`v68-b5-import-task-handoff`、`v61-p6-operator-import`、`i18n:check`、`design:lint`、`human:label-check`、`v63-m1-maintainability`、`ipc:contract`、`rc-preload-governance`、`lint:empty-catch` exit 0；**完整 `npm run verify` exit 0（1658 s）**，日志内新门「23 通过，0 失败」；**`npm run test:ui` exit 0（163.3 s，失败 0、警告 0）**。收据：`取证/运行产物/S3-6-20261001/gates/verify-r1r3-tail.txt`、`gates/test-ui-r1r3-tail.txt`、`counterexamples/`。
- **仍待**：🔴 独立复核（须另一会话 / 另一执行者，查源码、复跑门与 7 个反例）。

### S4-1 · 放大推演实现方案（2026-10-01，Claude Sonnet 5.5，Windows 本机会话，推理强度低；🔴 只写方案，**待 Opus 复核**）

- **产出**：[`S4-实现方案-20261001.md`](S4-实现方案-20261001.md)。**未改任何源码与测试**；文件所有权仅该方案文件与本清单 S4-1 行、本节。
- **核实结论（§7.1 逐条回到源码）**：核心事实成立；与文档不符三处——①放大页实际页签是 驾驶舱/三级档案/推演记录/π 相似/风险/拓扑差异/机理校核（经济关闭时 7 个，含「三级档案」、不含「总览」）；②生产模式下无已上岗模型时用户看到的是 `[V6.8 D2]` 原因码而非「尚未训练」（`predictEphemeral` 在健康检查前抛）；③基准任务资格要求「已达可分析状态」，刚导入的草稿任务不合格，LLM 路径须放宽。S2-4 的显隐只在渲染层＋创建/读写通道，**任务建出后走通用外发通道不再过许可门**，方案要求在外发入口补一道。
- **方案要点**：新任务类型 `scale_up_deduction`（`task_type` 无 CHECK，不改枚举约束）；`process_code` 取目标级；基准值只经已确认映射落成目标级字段，起始级标识不出境并并入本地标识清单兜底扫描；新增迁移 1 个（`scaleup_deduction_tasks`），不改 `scaleup_runs`；第二道规则放大专用模式（两端校验、拒点值、任务外字段 fail-closed、停用单步幅度）；ML 仅作起始级基准工况的可选先验证据、独立槽位，D4 复算仍关闭；界面 7→3 页签；训练/语料排除普查门。分三批 S4-2a/2b/2c，每门带「仍须挡住」反例与变异反例设计。
- **发现的既有问题（方案内已绕开，未修）**：第二道规则只校建议区间一端（`rule-engine-service.ts:102`）；建议了任务外字段时静默放行（`:100`）；前端就绪判定对未知任务类型走兜底而后端无 default（`task-readiness.js:22-71` vs `task-state-machine.ts:270-319`）。均只在放大任务内处理，是否推广到全部类型见方案 §9 Q3。
- **待裁定**：方案 §9 Q1–Q9（建议选项已列）。
- **验证（A 级文档）**：链接与事实自查已做（每条 `文件:行号` 起草时读取）；`git diff --check` 无空白错误（输出仅有他人未提交文件的 LF/CRLF 提示）；`npm run test:doc-links` exit 0（活跃范围零断链）；`npm run test:docs-truth` **exit 1，原因与本任务无关**：唯一失败项为「CURRENT_BASELINE 迁移 head=108，源码实际=109」——另一执行者在同一工作区做 S3-2 的 S3-b（`src/main/migrations/v109.ts` 未提交，`CURRENT_BASELINE.md` 迁移 head 属其文件所有权，尚未更新）。该门输出里**没有**任何指向 S4 方案文件的失败项。待 S3-b 更新基线后复跑。
- **工作区并行提示**：起草开始时工作区干净；收尾时发现 S3-b 的未提交改动（`db-migrations.ts`、`governance-service.ts`、`ipc/auth.ts`、`ipc/ml.ts` 等）。本任务一律未触碰；S4 迁移号因此顺延（预期 v110/v111，开工时读源码取 head+1）。
- **停点**：按 🔴 规则停在「方案待 Opus 复核」；复核通过前不得开始 S4-2。

### S3-b · 数据引擎系统身份、训练前门槛预注册、归档训练服务抽取（2026-10-01，Claude Sonnet 5.5，推理强度低；负责人 R28「开始 S3」，本批只做 S3-b；🔴 待 Opus 复核，未做 S3-c）

- **改动**
  - 迁移 **v109**（`src/main/migrations/v109.ts`，登记 `registry.ts`、`db-migrations.ts` 导出、`migration-reliability` 的 `LATEST_PACK_ARTIFACTS`、`CURRENT_BASELINE` head 109）：`users.account_kind`（human / system）+ 唯一系统账号行 `system.data-engine`（「系统·数据引擎」，不可登录、非 admin、固定 id 900000001）；四道 users 触发器（非法种类、第二个系统账号、账号种类不可改、系统账号行不可改）；追加式 `ml_engine_threshold_registrations`（触发器挡改 / 删，只许被取代一次；同工艺×能力一行有效的部分唯一索引）；单飞 `ml_engine_runs`（同工艺一条 RUNNING 的部分唯一索引）；`ml_engine_state`。v110（影子台账 `purpose`）属 S3-c，本批未做。
  - 新 `src/main/data-engine-identity.ts`：模块私有执行凭据（AsyncLocalStorage + 私有 Symbol）。唯一入口 `runAsDataEngine`；`isDataEngineContextActive` 供治理层只读检查；`currentDataEngineActor` 只在上下文内给出身份对象。
  - `governance-service.ts`：身份取库里的真实 `account_kind`；系统账号**无凭据一律拒绝**并写 `GOV_SYSTEM_ACTOR_FORBIDDEN` 审计；有凭据也只放行 `MODEL_VALIDATION` 的 READ/CREATE/VALIDATE/REVIEW/APPROVE/ACTIVATE（其余 `GOV_SYSTEM_ACTOR_OUT_OF_SCOPE`），不吃 R16 单机隐式职责；`grantAccess` 拒绝授予系统账号。
  - `ipc/auth.ts`：登录在校验密码**之前**拒绝系统账号（与不存在的用户名同一错误码与同一句话，审计记 `system_account_login_refused`）；改资料 / 重置密码 / 停用拒绝（`FORBIDDEN`）；`system.` 开头的用户名保留。`ipc/access-scope.ts`：作用域授权拒绝系统账号。`user-repository.ts`：`listAll` 不列系统账号、`countAll` 只数真人（否则首次管理员向导会被系统账号挡住）、三个写方法加 `AND account_kind='human'`。
  - 新 `ml-engine-threshold-registry.ts`：R10 默认值（覆盖率 0.75、每目标已核验标签 30、独立批次 6、跨度 30 天、原料域 2、工况域 2、OOD ≤0.10）+ 容差**只经** `lab-repeatability-service.toleranceForTargets` 取（缺重复性的目标不进目标集，全缺则不写预注册行）；`register` 须在数据引擎上下文内；内容变了则旧行被取代、只对之后的训练生效；`registrationInEffectAt` 按训练收据时间取当时有效的那一行。
  - `ml-readiness-config-service.ts` `freeze`：**仅系统账号路径**新增 `assertSystemFreezeMatchesPreRegistration`（预注册早于训练收据、冻结内容与该行逐项一致，否则 `ML_THRESHOLD_PREREGISTRATION_LATE / _MISSING / _NOT_AS_REGISTERED`）；人工路径一字未变。
  - `model-qualification-service.ts`：系统账号的验证记录不要求此刻持有凭据，而要求 `metrics.engine_run_id` 指向一条本模型、本工艺、状态为 RUNNING / SUCCEEDED 的引擎运行（`ml-engine-run-repository.receiptCoversModel`）；无收据 / 他人收据 / 失败收据均不计入。
  - 新 `ml-engine-run-repository.ts`（运行台账与状态读写，单飞，启动时 `markInterruptedRunning`）。
  - 新 `archive-training-service.ts`：`ml:trainFromArchived` 的训练主体**纯移动**出来（与原 IPC 主体逐行 diff 只有一处：`const actor = ctx.actor()` → `params.actor`），IPC 变薄壳，保留来源 / 许可证 / capability / 限流四道入口。
  - 人语标签：`human-labels.js` 新增两个审计动作码（`ML_ENGINE_THRESHOLDS_PREREGISTERED`、`GOV_SYSTEM_ACTOR_FORBIDDEN`）及英文，`human:label-check --sync-i18n` 同步 `en.js`。
- **迁移证据（契约 §三.1/§三.2）**：从源码 `VERSIONED_MIGRATIONS` 读得 head 为 108，新增 v109 连续。**新库**：门 ① 校验 `user_version` = 最新、系统账号恰一行且 `account_kind=system`、非 admin、id 与身份模块常量逐字一致。**旧库升级**：门用旧形态 users 表（带 v58 的 role CHECK）预置真人账号，升级后真人账号 id / 用户名不变、新增恰一个系统账号、重跑幂等。**中途失败回滚**：真人已占用 `system.data-engine` 用户名 → `MigrationError`，`account_kind` 列与引擎表一个不留、同名真人行不被改写；`migration-reliability` 的场景 1（`LATEST_PACK_ARTIFACTS[109]`：删产物 → 回退 user_version → 重迁 → 产物回补）通过。**反向脚本** `V109_REVERSE_SQL`：反向后列、系统账号行、三张引擎表、全部触发器与索引都不在，真人账号保留。
- **门** `test:v68-s3-2-identity-preregistration`（Electron、隔离库，22 项，已接 `package.json` 与 `test:quality-gates`）：① 迁移与库层触发器；② 预注册追加式、运行单飞；③ 预注册晚于训练收据 → freeze 拒（含缺预注册、内容不一致、字典改重复性后旧行仍是训练当时有效的那一行、人工路径不变）；④ 非编排器构造系统身份 → 拒（服务直调：治理 / 注册 / 冻结 / 资格评估；IPC：伪造 role=admin 的系统会话调 `modelRegistry:validate`）、系统账号登录拒、用户管理各写通道拒、`listUsers` 不列、grantAccess 拒、R16 单机档下真人管理员仍走隐式职责而系统账号不走、静态：`runAsDataEngine` 只许编排器文件出现且其它导入方只能取只读 / 受限符号；⑤ 资格评估只认挂着引擎运行收据的系统账号验证记录；⑥ 缺化验方法重复性的目标不进目标集、全缺不写行、上下文外不能预注册；⑦ 归档训练抽取为薄壳（四道入口校验保留、转发带齐 excludeTaskIds / purpose / 发起人、服务可单独运行）。
- **反例（变异，19 个）**（`取证/运行产物/S3-b-20261001/counterexamples/`，执行器 `counterexample-runner.js.txt`：改源码 → `tsc` → 跑门 → 记录红在哪条 → 逐字节还原并重新编译；每个反例的源文件与 dist 产物 sha256 均回到原值，`restored_identical=yes`；19 个全部在预期断言转红，门退出码均为 1）：01 系统路径 freeze 跳过预注册检查 → 红在「③ 预注册晚于训练收据」与「③ 没有预注册…」；02 先后次序恒当作训练前 → 红在「③ 预注册晚于训练收据」与「③ 字典改了重复性…」；03 冻结内容不再与预注册比对 → 红在「③ 没有预注册…」；04 系统账号不再要求执行凭据 → 红在「④ 非编排器构造系统身份」「④ 系统账号放行只限模型链」「④ IPC」；05 有凭据的系统身份不限模型链 → 红在「④ 系统账号放行只限模型链」；06 人工授权不再拒系统账号 → 红在「④ 系统账号不接受人工授权」；07 登录入口不再拒系统账号 → 红在「④ 系统账号登录」；08 重置密码通道不再显式拒绝 → 红在「④ 用户管理各写通道」；09 作用域授权不再拒绝 → 红在「④ 用户管理各写通道」；10 `listAll` 列出系统账号 → 红在「① 真人账号计数与用户列表」与「④ 用户管理各写通道」；11 `countAll` 把系统账号算进去 → 红在「① 真人账号计数与用户列表」与「④ 全新库首次管理员向导」；12 库层不再挡改系统账号 → 红在「① 库层触发器」；13 迁移与身份模块系统账号 id 不一致 → 红在「① 新库恰有一个系统账号」（并连带 12 项）；14 预注册行可删除 → 红在「② 预注册表追加式」；15 单飞索引失效 → 红在「② 引擎运行表单飞」；16 验证记录不再要求运行收据 → 红在「⑤」；17 缺重复性的目标被塞进目标集并给默认容差 1 → 红在「⑥ 缺重复性的目标不进目标集」；18 IPC 薄壳转发丢掉 purpose → 红在「⑦」；19 编排器以外的文件也引用 `runAsDataEngine` → 红在「④ 静态」。
- **偏离方案**：① **`role='operator'` 而非 `role='system'`**：v58 给 `users.role` 加了 `CHECK(role IN ('admin','operator'))`，改约束要重建被大量外键引用的 users 表（RENAME 重解析整份 schema 的已知风险）；系统账号本来就不是 admin，R16 隐式职责（`role==='admin'`）天然不覆盖它，治理层另有显式拒绝兜底，门另测「库层不许把它的 role 改成 admin」。② **系统账号固定 id 900000001**：AUTOINCREMENT 让后续真人账号 id 紧接其后（实测，重置 `sqlite_sequence` 无效），首位真人管理员因此不再是 id=1；这是无业务含义的代价，换来既有夹具里显式写 `id=1..N` 的真人账号不撞主键。唯一一处假定「UI 建的首位管理员 = id 1」的既有测试（`v63-r2-reachability`）已改为按用户名取真实 id。③ **预注册里的 `min_effective_samples`**：R10 没给这一项而 `freeze` 必填，取「该能力的算法可运行下限」与「每目标已核验标签 30」的较大者（`buildThresholdConfig` 注释已写明）。④ **门槛字段 `capability`**：S3-b 只实现并测了 `model_qualification`（唯一需要工程容差的能力）；其它能力键走同一函数，未专测。⑤ **`ADMIN_OVERRIDE`** 仅在表 CHECK 里预留，S3-b 不写入。⑥ **所有权外的连带编辑**（均为不改能力的必要跟随，已逐条核实）：`user-repository.ts`、`ipc/access-scope.ts`、`human-labels.js` / `en.js`（审计码人语）、`test/domains/migration-reliability.js`（登记 v109 产物）、`test/rb-auth-navigation.js`（反演 v58 前先摘 v109 产物，否则被当成「真人占用系统账号用户名」）、`test/p1-state-auth-audit.js`（数真人账号）、`test/v63-r2-reachability.js`（按用户名取管理员 id）、四个读 `ml.ts` 源码文本的训练测试（`v61-m2-batch-aware-training`、`v67-j28-training-outcome-receipt`、`v67-j29-training-schema-declaration`、`v68-z1-ml-validation-policy`：训练主体移位后改读「`ml.ts` + `archive-training-service.ts`」，**断言本身一字未改**；方案 §7 写「原样通过」，但这四个测试按文件路径读源码，抽取必然要跟着改读取位置——这正是「拆文件会打瘫按路径写死的门」那条教训）。⑦ 服务直接 import `ipc/ml-training` 的按工艺验证口径与单调约束（与 IPC 共享进程内同一份配置、保持「纯移动」文本不变）；代价是 `archive-training-service` 依赖 electron 模块，只能在主进程加载。
- **验证**：Windows 本机，所有 npm 命令前 `env -u NODE_ENV`。`npm run build` exit 0；新门 22/22；19 个反例见上；受影响既有门 exit 0：`test:v63-q1-migration-reliability`、`test:v63-m1-maintainability`、`test:v63-m1-maintainability-metric`、`human:label-check`、`i18n:check`、`design:lint`、`lint:empty-catch`、`ipc:contract`、`test:v68-z1-test-script-wiring`、`test:docs-truth`、`test:v61-m2-batch-aware-training`、`test:v67-j28-training-outcome`、`test:v67-j29-training-schema`、`test:v68-z1-ml-validation-policy`、`test:v61-m6-training-admission`、`test:v67-j40/j63/j69`（冻结）、`test:v67-j37/j38`（治理授权 / 注册可达）、`test:v68-single-user-duty`、`test:p1-state-auth-audit`、`test:v64-b4-attention-bulk`、`test:v68-d2-bundled-model-eligibility`、`test:remediation-auth-a11y`、`test:v63-r2-reachability`；展开链（`verify:body` 逐步、遇红继续，462 步）首轮 FAIL 1（`v63-r2-reachability`，上述 id=1 假定，已修，单跑 exit 0）；首次完整 `verify` 在 `rb-auth-navigation` 红（上述 v58 反演未摘 v109，已修）；`npm run test:ui` exit 0（167.5 s，失败 0、警告 0）。**完整 `npm run verify` 落盘退出码文件 `0`**（第二轮；日志内可 grep 到新门「22 通过，0 失败」，无 `SOURCE_POLLUTION`；首轮 exit 1 红在 `rb-auth-navigation`，已修；另曾因另一会话的 verify 持有仓库锁得 73，等其结束后重跑）。收据：[`取证/运行产物/S3-b-20261001/`](取证/运行产物/S3-b-20261001/README.md)。
- **未完成项 / 留给 S3-c**：编排器主流程（冷启动计数 → 预注册 → 自动准入 → 训练 → 验证记录 → 影子期 → 资格评估 → 批准 → 激活 / 退回）、影子台账与 v110（`ml_prediction_observations.purpose`）、`nudge` 触发、`bootstrap` 启动与退出时 `markInterruptedRunning`、编排器文件 `src/services/ml-engine-orchestrator.ts`（静态门已把它作为 `runAsDataEngine` 唯一允许的调用方）。**S3-2 是 🔴**：本批只标 🔄「S3-b 实现完毕，待 Opus 复核」，复核须查源码、复跑新门与 19 个反例；系统账号的两处偏离（`role='operator'`、固定大 id）请复核时特别裁定。

### S3-b / S4-1 复核（2026-10-01，Claude Opus 5.5，Windows 本机会话；独立于两项的执行者 Claude Sonnet 5.5）

- **S3-b 结论：通过。** 复跑：新门 `test:v68-s3-2-identity-preregistration` 22/22；收据里的执行器重跑 19 个变异反例，全部在预期断言转红并逐字节还原（复跑前后工作区一致）。查源码：
  - 治理层身份取库里真实 `account_kind`，不信调用方传入的 name / role；无执行凭据一律拒绝且审计失败也照样拒绝；有凭据只放行 `MODEL_VALIDATION` 的六个动作；`assertResourceAccess` 只转调 `assertAccess`，无旁路。
  - 系统账号的验证记录唯一写入点 `champion-challenger-service.ts` 先过治理层，`executed_by_user_id` 取鉴权过的执行者，人工无法伪造；资格评估另要求挂本模型、本工艺、未失败的引擎运行收据。
  - 冻结的「系统路径」按库里 `account_kind` 判定；预注册与训练收据的先后比较统一换算毫秒（SQLite 空格格式按 UTC），不会被字符串比较坑。
  - 产品代码无删除 users 的路径；系统账号行有改写 / 第二行 / 改种类三道触发器；登录在校验密码前拒绝，对外与「用户名不存在」同一句话。
  - 两处偏离裁定为**可接受**：`role='operator'`（避免重建被大量外键引用的 users 表，治理层另有显式拒绝兜底）；固定 id 900000001（全仓无用户 id 上限或 id=1 假定，唯一一处测试已改）。
- **S3-b 复核中直接修的两处小问题**：① `ipc/auth.ts` 保留用户名正则 `/^system./i` 点号未转义，会误拒 `systemadmin`、`system1` 这类正常用户名，改为 `/^system\./i`；② `governance-service.ts` 新注释块插在旧注释与其常量之间，把「R13/R14 本人复核」说明挪回 `SELF_REVIEW_RESOURCE_TYPES` 上方。修后 `npm run build`、新门 22/22、`p1-state-auth-audit`、`remediation-auth-a11y`、`v68-single-user-duty` exit 0。
- **S3-b 留给 S3-c 的约束（须写进 S3-c 的门）**：① AsyncLocalStorage 上下文会被在其内**新建**的定时器、事件监听器、懒初始化的长寿命资源继承，之后每次回调都带系统凭据——编排器不得在 `runAsDataEngine` 内初始化这类资源，S3-c 门须有反例（在上下文内注册一个 `setInterval` / 监听器，断言回调里 `isDataEngineContextActive()` 为假或被拒）；② 首次管理员向导未做 `system.` 保留前缀检查（`system.data-engine` 已被唯一约束保护，非漏洞，口径不一致）；③ 执行者推理强度记为「低」，与开工提示词建议的「中或高」不符，S3-c 属安全边界，建议用「高」。
- **S4-1 结论：方案通过，待负责人裁定 §9。** 抽查三条源码事实属实：`rule-engine-service.ts` 第二道规则只取 `suggested_range_max ?? suggested_range_min` 一端校验、任务外字段 `continue` 放行；`task_type` 三处均无 CHECK。方案对出境（起始级标识只进本地清单作兜底扫描、绝对放大依据不出境）、许可（已建任务在外发入口再过一次许可门）、ML 先验（不写预测台账、不复算建议，守 D4）的处理与既有边界一致。
- **对 S4-1 待裁定的复核意见**：Q1、Q2、Q4–Q9 同意方案建议；**Q3 不同意推迟**——「建议区间只校一端」对全部任务类型都是现存安全缺口（大模型给出下端越界、上端合规的区间会被放行），建议立即单独立项按全类型两端校验修复，不必等 S4。另：方案 §6「不合并 main」与负责人 2026-10-01「所有工作都在 main 下」冲突，S4-2 开工前改掉这句。

### S3-6 独立复核（2026-10-01～02，Claude Opus 5.5，Windows 本机会话，推理强度低；独立于实现者——实现与自审均为另一 Claude Opus 会话）

- **结论：不通过（仓库轴）。** 正确性、只读、鉴权口径、幂等、FACTS、XSS、乱序均核对通过，7 个反例复跑全部按预期转红；**阻断项一条**：密集采样文件在默认路径上让主进程同步冻结数秒到数十秒（见 F1）。另修一处小问题（F2）、补两条门断言（F3），其余记录交回。
- **复跑（Windows 本机，所有命令前 `env -u NODE_ENV`）**：`npm run build` exit 0；`test:v68-s3-6-tail-steady-window` 改前 23 通过 / 0 失败 exit 0，补断言后 24 通过 / 0 失败 exit 0（新增一个用例，另一条断言并入既有用例）；`test:v68-b5-import-task-handoff` 改前、改后均 exit 0；收据里的执行器复跑 7 个反例两轮（改前、补门入库后），每轮 `cx-s3-6-1`～`cx-s3-6-7` 门退出码均为 1、都红在预期断言、源文件与 dist sha256 逐字节还原（`ALL_COUNTEREXAMPLES_RED_AND_RESTORED`，执行器 exit 0）；补门后 `cx-s3-6-2`（默认整份）多红一条「② 所选时段上界」（红 4 条），符合预期。临时产物：`E:CogniG-scratchs3-6-review-20261001`、`E:CogniG-scratchs3-6-review-cx`。
- **额外变异（同法：改源码 → `tsc` → 跑门 → 逐字节还原并重新编译，sha256 校验 `restored_identical=yes`）**：
  - `rv-1` 预览通道把 `assertImportBatch(actor, batch_id)` 换成只留标识符文本（`void productionBatchAccessService.assertImportBatch;`）→ **门仍 exit 0**。接线断言是源码正则，真实拒绝路径无人看守（实现者自审 R4 已记录，此处坐实为恒真）。未修，见 F4。
  - `rv-2` 汇总去掉所选时段上界（`t > toMs`）→ 改前**门仍 exit 0**：所有夹具的关键字段与其它字段同时结束，上界从未被逼到。已补用例（F3），补后转红在「② 所选时段上界」。
  - `rv-3` 任务备注恢复「完整文件时间范围」旧措辞 → 补断言后转红在「② 末段稳态（默认 auto）」。
- **核对通过的点**：选窗与汇总都用 `Date.parse`，导入经 `normalizeTimestamp` 统一为无时区本地 ISO，口径一致；证据窗 `persistTaskEvidenceWindow`、快照 `evidence_window`、逐值 `locator.window_start/end/sample_count`、审计 `evidence_window/omitted_fields` 都来自同一组 `aggregate.start/end`，与所选时段一致；`evidence_window_source` 仍为 `file_import_range`，全程不写 `steady_state_windows`；预览只有 SELECT（门以 `total_changes()` 前后相等证明，反例 3 转红）；预览与交接 IPC 鉴权同为 `currentUser` → `assertImportBatch` → `assertProcessScope`，服务层预览补了回执存在 / 工艺一致；幂等键与请求指纹不含 `window_mode`，改方式回放返回原任务、证据窗与任务值不变；FACTS 不加载序列、不预览、不带 `window_mode`；22 万点路径无展开；时段外字段在结果 / 预览 / 审计都列出；渲染层所有插值（时段、提示、字段人话名、错误、SVG 数值）均经 `escapeHtml`；预览序号保护与「卡片已换」守卫都在。
- **F1（P2，阻断）密集采样时主进程同步冻结**：`selectEvidenceWindow` 对每个关键字段的每一档窗长跑 `peltChangePoints`，窗内无变点时 PELT 剪枝几乎不生效、近 O(n²)。实测（`dist` 纯函数，本机）：单关键字段 8 小时 × 1 秒一点（28 801 点）PELT 1974 ms（`isSteadySeries` 只 18 ms）；3 个关键字段 × 1 秒 × 24 小时选窗 6.6 s；**10 个关键字段 × 1 秒 × 12 小时选窗 32.5 s**；10 秒一点 × 5 关键字段 × 72 小时只 251 ms。预览与交接都是主进程同步 IPC（better-sqlite3 + 纯 JS），**打开建任务卡、每次切换方式、提交各算一遍**，界面在此期间无响应。S3-6 之前交接只做一次流式汇总，属本项引入的默认路径回归；门夹具最密为 1 分钟一点，此路径恒绿（与自审 R1 同型：大样本没被逼到）。修法须设计取舍、不属小修：例如判稳前把每个关键字段窗内序列按固定时间桶降采样到上限点数（须说明对 R 统计量 / PELT 惩罚的影响并重跑全部稳态门），或把选窗移出主进程并缓存同一回执同一方式的结果；门须补「1 秒一点 × 多关键字段」用例并给耗时上限，反例为去掉降采样。
- **F2（P3，已修）任务备注把所选时段说成「完整文件时间范围」**：交接经 `fillTaskFromWindowStats` 写 `expert_note`，文件来源分支的措辞是「完整文件时间范围 起 ~ 止；未声明为稳态窗」；取末段稳态时这句话是错的，且 `expert_note` 会作为「专家经验」进大模型提示词（`prompt-rendering-service.ts`）。`historian-import-service.ts` 一处措辞改为「证据时间范围」（只此一个调用方走这条分支，无测试按旧文本断言）。
- **F3（已补门）**：新门 ② 首条用例加「备注不得含『完整文件』且含所选起点」；新增「② 所选时段上界」用例（关键字段止于 12 小时、非关键字段延续到 14 小时且之后换水平，任务值必须只取时段内）。两条均以上述变异证明会转红。
- **F4（记录，未修）**：预览 / 交接 IPC 鉴权仍只有源码正则断言（`rv-1` 坐实恒真）；与 B5 既有做法同口径，补真实拒绝用例需搭 IPC 夹具，建议随 F1 一并补。
- **F5（记录，未修，P3）**：① 幂等回放时 `added_field_count` 按本次请求的方式重算，改方式回放会报出与原任务不符的字段数（任务本身不变）；② 时段外的外工艺字段不触发 `B5_FIELD_PROCESS_MISMATCH`，同一文件选「整份文件」则会被拒，两种方式结论不一致（自审 R4 已记）；③ 选窗只认 `is_steady_key`，不含 `detectSteadyWindows` 另并入的对齐档案必需字段、也不看 `is_steady_required`，「与 detectSteadyWindows 一致」只在判稳算法层面成立；④ 关键字段只在文件前段有数据时提示「工况有明显变化」，实际原因是点数不足，提示语不准。
- **改动文件**：`src/services/historian-import-service.ts`（1 行措辞）、`test/v68-s3-6-tail-steady-window.js`（1 条断言 + 1 个用例）——两处已由负责人随提交 `eb591f4`「更新」入库；本清单（S3-6 行与本节）未提交。
- **验证**：补门入库后（HEAD `eb591f4`、工作区干净）完整 `npm run verify` **exit 0（1770 s）**，日志内新门「24 通过，0 失败」，无 `SOURCE_POLLUTION`。此前一轮 exit 74：全链跑到最后一步未见失败，但 verify 期间负责人提交了上述两处改动，前后 git 状态不一致（内容未变），不作通过证据。⚠ 并行冲突记录：本次复核开始时一个 `git push` 的 pre-push 钩子正在跑 verify（锁持有者 2026-10-01 13:36 UTC 起），本复核的反例执行器在其运行期间临时改写过源码并重编译、随后又留下未提交改动，那次 pre-push verify 的结论不可信（推送当时未完成，main 仍 ahead），需负责人重新推送。
- **状态建议**：S3-6 保持 🔄，阻断项为 F1；F1 修好并补密集采样门与反例后，可由非实现者做一次针对 F1 的增量复核再标 ✅（其余部分本次已核对通过，不必重复）。

### S3-6 独立复核问题修复（2026-10-02，Claude Opus 5.5，Windows 本机会话，推理强度低；实现者本人，待非实现者增量复核）

- **F1（阻断）密集采样选窗卡主进程**：`file-evidence-window.ts` 判稳前按等时长分桶取均值，每个关键字段窗内最多 `STEADY_CHECK_MAX_POINTS = 600` 点（台阶与漂移形状保留；点数下限仍按原始点数判；≤600 点时原样不变，现有口径不动）。新门 ①「10 个关键字段 × 1 秒一点 × 12 小时 < 5 秒且仍选出 8 小时末段稳态」（修复前实测约 32 秒）、①「降采样后 1 秒一点的末段台阶仍被识别」。
- **F4 IPC 鉴权只有源码正则**：新门 ③ 用真实 handler（替换 `ipcMain.handle` 收集、`ipc-context` 切会话）验证预览与交接两个通道：未登录拒、无该工艺作用域的操作员拒且不留关联、回执不存在拒、管理员通过。
- **F5**：① 关键字段末段点数不足时原因码改为新增的 `KEY_FIELDS_SPARSE`（人话「数据点太少…无法判断是否稳定」，英文词条同步），不再说成「工况有明显变化」；② 工艺归属检查改按整份回执的全部字段（不只所选时段内），两种方式结论一致；③ 幂等回放返回首次实际补入的字段数（取首次交接审计），不按本次所选方式重算。`is_steady_required` / 对齐档案必需字段并入选窗**未做**（改变选窗口径，属方案外扩展，记观察）。
- **门**：`test:v68-s3-6-tail-steady-window` 24 → 28 项，全部通过。修门途中自查出一条恒真：回放字段数断言最初放在「全部字段都在时段内」的夹具上（两种方式字段数恰好相等），反例 `cx-s3-6-12` 未转红；已改放到「有字段在时段外」的夹具上，复跑转红。
- **反例**（执行器支持按目标文件行尾自适配锚点；收据 `取证/运行产物/S3-6-20261001/counterexamples/`）：原 7 个照旧转红；新增 `cx-s3-6-8-no-downsample`（不降采样）红在 ①「密集采样」、`cx-s3-6-9-sparse-reason-back` 红在 ①「点数不足 10」、`cx-s3-6-10-preview-auth-removed`（删预览通道两行鉴权）红在 ③「真实鉴权」、`cx-s3-6-11-process-check-window-only` 红在 ②「外工艺字段」、`cx-s3-6-12-replay-count-recomputed` 红在 ②「所选时段内无样本的字段」（回放断言所在用例）。12 个全部转红，源文件与 dist sha256 逐字节还原。
- **验证**：`npm run build`、新门 28/28、`v68-b5-import-task-handoff`、`v61-p6-operator-import`、`i18n:check`、`design:lint`、`lint:empty-catch`、`v63-m1-maintainability` exit 0；**完整 `npm run verify` exit 0（1743 s，日志内「28 通过，0 失败」）**；`npm run test:ui` exit 0（162.4 s，失败 0、警告 0）。前一轮完整 verify 落盘 127（1525 s）：日志里 j28 已打印通过，之后既无下一步启动行也无 verify-runner 收尾行，单跑 j28 / j29 均 exit 0、工作区无他人改动——判为进程树被外部终止，**不计为通过证据**，以重跑的 exit 0 为准。

### S3-6 增量独立复核（2026-10-02，Claude Opus 5.5，Windows 本机会话；非实现者，只复核 `93f11a1` 的 F1–F5 修复）

- **结论：通过（仓库轴）。** F1 阻断项已解除；F4 / F5 修复到位；12 个反例全部按预期转红并逐字节还原；本次未改任何源码与测试（只改本清单），故未重跑完整 verify，沿用实现者在 `93f11a1` 上的完整 `npm run verify` exit 0（1743 s）与 `npm run test:ui` exit 0。只落仓库轴，运行时 / 现场 / 发布轴不外推。
- **复跑（Windows 本机，HEAD `93f11a1`、工作区干净，所有命令前 `env -u NODE_ENV`）**：`npm run build` exit 0；`test:v68-s3-6-tail-steady-window` exit 0（28 通过，0 失败）；`test:v68-b5-import-task-handoff` exit 0；收据执行器复跑 12 个反例 `cx-s3-6-1`～`cx-s3-6-12`，门退出码全为 1、全部红在预期断言、源文件与 dist sha256 逐字节还原（`ALL_COUNTEREXAMPLES_RED_AND_RESTORED`，执行器 exit 0）。临时产物：`E:\CogniG-scratch\s3-6-review2-cx`、`E:\CogniG-scratch\s3-6-review2-extra`、`E:\CogniG-scratch\s36r2\`。
- **源码核对**：
  - **分桶降采样**：`bucketMeans` 只在窗内点数 > 600 时生效（≤600 原样，不改既有口径）；桶宽 `(tailEnd − from)/600`，下标 `floor((t − from)/width)` 夹到 `[0, 599]`，`t = from` 落首桶、`t = tailEnd` 落末桶，与选窗过滤的闭区间 `[from, tailEnd]` 一致；空桶跳过。判稳器的噪声尺度、ρ̂、PELT 惩罚都从输入序列自估，桶均值只改变尺度不改变判据结构。点数下限仍按原始点数判。合成探针（`dist` 纯函数）：同一形状在 1 秒 / 10 秒 / 60 秒采样下结论一致——末段 6 小时漂移、0.3σ/h 慢漂移均退回整份文件，白噪声与慢游走 AR(1)（ρ=0.995/秒）均选出 8 小时末段稳态；1 秒采样两字段 12 小时选窗 14～34 ms。
  - **KEY_FIELDS_SPARSE**：只在最短一档（4 小时）有关键字段原始点数 < 10 时置位，结论正确（4 小时不足时更长档必然不足，不会误报）。
  - **工艺归属检查**：改查 `loadReceiptSeries` 的全部字段（整份回执），`whole_file` / `auto` 结论一致；受控事实回执 `aggregate` 为空不进此分支，与改前一致。
  - **回放字段数**：取该任务 `TASK_IMPORT_RECEIPT_LINKED` 审计里 `receipt_id` 等于本回执的首条 `added_field_count`，解析失败或缺失时回退原算法。
  - **新门 ③ 真实 IPC 鉴权**：替换 `ipcMain.handle` 收集真实 handler、经 `ipc-context` 切会话调用；管理员正路径 `ok:true` 证明输入合法、拒绝不是被 schema 挡掉；非恒真，见下。
- **额外变异（同法：改源码 → `tsc` → 跑门 → 逐字节还原并重新编译，sha256 校验 `restored_identical=yes`）**：
  - `rv2-1` 交接通道（非预览）两行鉴权换成只留标识符 → 门 exit 1，**只**红在 ③「真实鉴权」（源码正则那条没红——说明此前的正则断言确实看不住，本次新门才看得住）。
  - `rv2-2` 降采样改为截取窗内前 600 点 → 门 exit 1，红在 ①「降采样后末段台阶仍被识别」。
  - `rv2-3` 稀疏原因码改为任意一档不足即成立 → 门 exit 0。**等价变异**：任一档点数不足 ⇒ 4 小时档必然不足，结论相同，不算漏洞。
  - `rv2-4` 分桶下标整体错位一格（首桶空、末两桶合并）→ 门 exit 0。对判稳无实质影响（只合并一个桶），属良性变异，不要求门看守。
  - `rv2-5` 回放取审计不按回执过滤（取该任务第一条关联审计）→ 门 exit 0。新建模式下任务只关联过一份回执，过滤恒被满足；只有「补进已有任务」后再回放才会取错。代码本身正确，记为门覆盖缺口（见观察 O3）。
- **观察（P3，不阻断，交回实现者 / 后续批次）**：
  - **O1 关键字段覆盖不足 4 小时时原因仍说成工况变化**：关键字段只在文件前 3 小时有数据、其它字段延续到 12 小时时，各档都因 `from < fileStart` 被跳过，结果为 `NO_TAIL_STEADY`「文件内工况有明显变化」（探针实测）。真因是关键字段覆盖时长不足；原 F5④ 的点数稀疏情形已修，这一相邻情形未覆盖。
  - **O2 多个原因同时成立时只报先遇到的那个**：`keys.every` 按字段名排序短路，排在前面的关键字段稀疏、后面的关键字段有台阶时报 `KEY_FIELDS_SPARSE`（探针实测），顺序反过来则报 `NO_TAIL_STEADY`。两者都是真的，但提示只说一个。
  - **O3 回放字段数依赖审计行**：门未覆盖「补进已有任务」后的回放（`rv2-5` 存活）；另审计行会被归档服务移出主库，届时回退为按本次方式重算——与修复前同口径，不更坏。
- **改动文件**：仅本清单（§4.7 S3-6 行、本节）。

### H5 · 第二道安全规则校验建议区间两端（2026-10-02，Claude Sonnet 5.5，推理强度高；🔄 实现完毕，待 Claude Opus 复核，复核前不标 ✅）

**改动**
- `src/services/rule-engine-service.ts`（仅 `checkRestoredRecommendations` 的逐条建议循环 + 新增私有辅助 `loadTaskFieldCodes` / `extractRecommendationTarget` / `crossedLimit`）：
  - 区间**两端各自**过 `checkHardConstraints` / `checkSoftConstraints`；单端建议照单端校；violation 逐端一条，限值是**被越过的那一个**（`crossedLimit`），不再 `max ?? min`。
  - 任务外字段 fail-closed（HARD）；任务内但无约束的字段保持放行，未加 SOFT 提示（避免汇总文案/计数漂移）。**任务字段集口径**＝四张值表字段键并集（过程值/原料/产品 `field_code` + 中间产物 `result_code`），不要求 `is_external_send=1`、不要求字典有行，写在 `loadTaskFieldCodes` 注释里。
  - 还原后下端>上端：选「硬违规拦截」（`range_end='range'`），不静默交换（交换替模型改写含义）；对所有目标为字段的建议生效（含任务内无约束字段）。
  - 端点非有限数值（字符串/NaN/Infinity）→ HARD；null/undefined 才算「这一端没给」（C 类屏蔽后为 null）。
- `src/shared/types/process.ts`：violation 加可选 `range_end?: 'lower'|'upper'|'range'|'field'`（旧消费方无感）。
- 新门 `test/v68-h5-second-rule-both-ends.js`（`npm run test:v68-h5-second-rule-both-ends`，已接入 `test:quality-gates`），14 项 ①–⑭。
- 受影响既有测试升级：`test/domains/economic-expression-rules.js` 的 E1-6（仅 `COGNIG_ECONOMICS=1` 时运行）原夹具字段不在任务内，新规则下 `passed=false` 会被「任务外字段」顶成真（恒真断言）。就地升级：先把 fA/fB 登记进任务，再断言违规里有 `[表达式约束]` 且无 `range_end==='field'`；原断言一条未删。其余既有门（v63-s6、v57-m5、v57-w4）把第二道规则桩掉，行为不变。

**⚠ 需 Opus 特别复核的发现（偏离/扩展）**
1. **在线链上第二道规则原本是空操作**：`desensitizationPipeline.restore` 交给它的是 V2 嵌套建议（`suggestion_five_part.action.action_target_code` + `magnitude.suggested_range_*`），旧代码只读顶层 `field_code`，嵌套建议整条 `continue`；仓库内无任何测试用真实规则引擎覆盖这条路径。若只做「两端」，修复在线链上不生效，故 `extractRecommendationTarget` 同时接受扁平与嵌套形态，嵌套里的脱敏别名（`task_field_mappings.strategy_type='FIELD_ALIAS'`）先还原成真实字段码；`action_target_type` 为 area/stage/unit 的目标不是字段，跳过不判任务外。**这使在线链上的第二道规则首次真正生效，是行为面扩大**，请复核误杀面：B 类（`restore_whitelist=0`）字段数值保持脱敏空间、不反变换，现会拿去与真实限值比较（偏向多拦而非漏拦）；`restoration_failed` 的条目同理。未做特殊豁免。
2. 同一缺陷也存在于 `evaluateStepChange`（G1）与表达式中点叠加：二者仍只读扁平 `field_code`，在线链嵌套形态下仍是空操作。按任务约束未改 G1 语义，**未处理，建议另立项**（S4 放大专用模式落地时必须一并面对）。
3. 嵌套形态的区域/阶段/装置判定只认 `action_target_type`；若模型把非字段码标成 `metric` 会被当任务外字段硬拦（fail-closed，有意）。

**门与变异反例**（收据：`docs/V6.8/取证/运行产物/H5-20261002/`，执行器 `counterexample-runner.js.txt`，每例 改源码→`npx tsc`→跑门→逐字节还原→再编译，源文件与 dist 的 sha256 均回到原值，终态 `ALL_COUNTEREXAMPLES_RED_AND_RESTORED`）：15 个变异全部转红且红在预期条：旧单端行为复现→①；下端跳过→①；上端跳过→②；倒置判据放宽→③；缺端当 0→④（并带红⑭）；任务外放行→⑤；任务内无约束被拦→⑥；中间产物表漏出字段集→⑥；soft 只校上端→⑦；倒置不拦→⑧；只认扁平→⑨（并带红①②⑤⑪）；下端限值报成上限→⑩；别名不还原→⑪；区域/阶段目标被误杀→⑫；非数值端点当没给→⑬。⑭（空条目/无 recommendations 仍 indeterminate）改动未触及，无独立变异。

**验证**（均 `env -u NODE_ENV`；落盘退出码）：`npm run build` 通过；新门单跑 exit 0（14/14）；`npm test` exit 0（1175 通过/0 失败）；`COGNIG_ECONOMICS=1 electron test/run-tests.js` exit 0（1235/0，E1-6 通过）；`test:v63-s6-outbound-gate`、`test:v57-m5-decision-evidence`、`test:v57-w4-offline-gateway`、`test:v63-q1-economic-expression-rules` 均 exit 0；完整 `npm run verify` exit 0（日志含 `[TC68-H5-SECOND-RULE-BOTH-ENDS] 通过 14/14 项`，无失败行）；`npm run test:ui` exit 0（失败 0、警告 0）。无超时。

**未完成/边界**：仓库轴；未做安装态/真实大模型取证；G1 与表达式中点的嵌套形态空操作未处理（见上 2）；未提交。

**复核意见与修复**（Claude Opus 复核 → R29 裁定，同日由 Claude Sonnet 5.5 实现；仍 🔄 待复核）

复核意见：主体认可，但在线嵌套链有三处必须一并修，依据 `desensitization-pipeline.ts` V2 嵌套还原分支：A 类越界端点被物理边界沙箱夹到限值、第二道规则看到的永远是「合规边界值」；B 类（`restore_whitelist=0` 且 `external_send_allowed=1`）数值留在脱敏空间、拿去与真实限值比较结论随机；`restoration_failed` 条目数值语义不明；而 `_physical_overflow_clamped` / `restoration_failed` 全仓库无下游消费方。

修复：
- `desensitization-pipeline.ts`：V2 B 类分支新增显式标记 `item._values_not_restored = true`（与 `_physical_overflow_clamped` 同风格，不靠 `action_target_name` 的「脱敏代号」字样）。
- `rule-engine-service.ts`：条目标记先于一切数值比较处理——① `restoration_failed` → HARD「还原失败，无法核对安全范围」（`range_end='unverifiable'`，字段码在任务字段集内也拦，无字段码也拦）；② `_values_not_restored` → **不做数值比较**，有约束的字段记 SOFT「数值处于脱敏空间、按设计不还原」（`unrestored`），不翻 passed，任务外字段仍硬拦；③ `_physical_overflow_clamped` → HARD「模型建议越过安全范围，还原时已被夹到边界」（`clamped`，夹在限值上则给 actual/limit）。`range_end` 类型随之扩 3 个取值。
- 新门 ⑮–⑱（共 18 项）：⑮ 夹边界硬拦（同数值无标记仍合规，证明拦的是标记）；⑯ B 类脱敏数值落在范围内/范围外/负值三种夹具，结论一致（无 HARD、恰一条 SOFT、passed 不变）；⑰ 还原失败硬拦（含无字段码）；⑱ **端到端**：真实 `desensitizationPipeline.restore`（P2_AFFINE 映射 + A/B 分级）→ 第二道规则，覆盖夹边界硬拦、B 类 [500,900]/[30,60] 均只 SOFT、无映射还原失败硬拦、合规放行零违规。
- 新增 5 个变异反例（共 20 个，全部转红、红在预期条、rule-engine 与 pipeline 的源文件/dist sha256 均还原，终态 `ALL_COUNTEREXAMPLES_RED_AND_RESTORED`）：夹边界分支失效→⑮⑱；未还原仍比较→⑯⑱；还原失败放行→⑰⑱；pipeline 不打未还原标记→⑱；pipeline 不打夹边界标记→⑱。

遗留（不在本批，按裁定另立 H9）：G1（`evaluateStepChange`）与表达式中点叠加在在线嵌套形态下仍是空操作。另发现并如实记账、未改：V2 A 类/未分级条目若逆变换返回 null（`restoredAny=false`，如策略无逆变换或参数缺失），数值同样留在脱敏空间却无标记，第二道规则会照常比较——与 B 类同源风险，是否也打 `_values_not_restored`（P3_PASS 直通字段数值本为真值，打了会产生多余 SOFT）需复核裁定。

验证（`env -u NODE_ENV`，落盘退出码）：build 通过；新门 18/18 exit 0；`npm test` exit 0（1175/0/37）；`COGNIG_ECONOMICS=1` 整轮 exit 0（1235/0/32）；v63-s6、v57-m5、v57-w4、v68-c1、v68-c2、v68-f2 均 exit 0；完整 `npm run verify` exit 0（日志含 `[TC68-H5-SECOND-RULE-BOTH-ENDS] 通过 18/18 项`，无失败行，无超时）；`npm run test:ui` exit 0（失败 0、警告 0）。

**第二轮裁定与修复（A 类/未分级逆变换返回 null，Opus 按 R29 裁定，同日实现）**：按策略区分。`desensitization-pipeline.ts` 新增导出常量 `NUMERIC_TRANSFORM_STRATEGIES`（P2_AFFINE、BUCKINGHAM_PI、P1_DEVIATION、STAT_PERTURB、DIMENSIONLESS），V2 A 类/未分级分支里数值变换类策略任一非空端点逆变换返回 null（含部分成功）⇒ 条目置 `restoration_failed = true`，该端点保持原样、不写成 null；第二道规则已按 HARD fail-closed 处理。非数值变换策略（P3_PASS、P3_ALIAS、FIELD_ALIAS、FPE 等）不打任何标记、数值按真实值照常比较——用显式集合区分，不靠 null 本身推断。新门 ⑲（共 19 项）：P2_AFFINE 缺 a ⇒ 硬拦且原因是还原失败（端点保持原值）、部分端点失败按失败、P3_PASS 越界按真实值硬拦、合规放行零违规。新增 2 个变异反例（共 22 个，全部转红且还原）：删掉标记判定 ⇒ ⑲；改成靠 null 推断 ⇒ ⑲（P3_PASS 被误杀）。验证：新门 19/19 exit 0；`npm test` exit 0（1175/0/37）；`COGNIG_ECONOMICS=1` exit 0（1235/0/32）；v63-s6、v57-m5、v57-w4、v68-c1/c2/f2、v64-p3-prompt-desens 均 exit 0；完整 `npm run verify` exit 0（日志含 `[TC68-H5-SECOND-RULE-BOTH-ENDS] 通过 19/19 项`，无失败行）；`npm run test:ui` exit 0（失败 0、警告 0）。

### H5 复核（2026-10-02，Claude Opus 5.5；实现者为 Claude Sonnet 5.5，非本人）

- **结论：通过（仓库轴）。** 我复跑：`npm run build` exit 0；新门 `test:v68-h5-second-rule-both-ends` 19/19；收据执行器 22 个变异反例全部在预期断言转红，源文件与 dist sha256 还原（`ALL_COUNTEREXAMPLES_RED_AND_RESTORED`）。实现者在最终代码上的完整 `npm run verify` 与 `npm run test:ui` 均 exit 0（日志含新门 19/19）。
- **复核中扩大的范围（均为安全向，已由实现者完成）**：① 实现者发现在线链第二道规则原本对 V2 嵌套建议整条跳过（只读顶层 `field_code`）——修后首次生效；② 我追查还原代码发现三处在线链缺口并裁定：A 类越界端点被「物理边界沙箱」夹到限值、仅打 `_physical_overflow_clamped` 无人消费 → 硬拦；B 类数值按设计不还原、却被拿去与真实限值比较（结论随机，可能放过危险值）→ 新标记 `_values_not_restored`，不做数值比较、只记 SOFT；`restoration_failed` 无人消费 → 硬拦；③ 数值变换类策略（`NUMERIC_TRANSFORM_STRATEGIES` 显式集合）逆变换失败（含部分端点）→ 按还原失败硬拦，非数值变换策略（P3_PASS 等）照常按真值比较。
- **核对**：违规记录逐端一条、限值为被越过的那一个；任务字段集取四张值表键并集（中间产物用 `result_code`）；任务内无约束字段放行不硬拦；min>max 硬拦不交换；非有限端点硬拦。G1 与表达式中点的同源问题另立 **H9**（P1）。


### H9 · G1 单步幅度元规则与表达式中点在在线链上生效（2026-10-02，Claude Sonnet 5.5，推理强度高；🔄 实现完毕，待 Claude Opus 复核，复核前不标 ✅）

**改动**
- `src/services/rule-engine-service.ts`（仅 `checkRestoredRecommendations` 的 G1 调用与表达式中点两段、`evaluateStepChange`、新增私有辅助 `hasUntrustedValues`）：
  - 两段都改为复用 H5 的 `extractRecommendationTarget`（扁平 + V2 嵌套 `suggestion_five_part.action.action_target_code` + `magnitude`、FIELD_ALIAS 还原、area/stage/unit 不当字段），没有写第三套取值逻辑；`evaluateStepChange` 多接收 H5 已算好的任务字段集 `taskFields`；`checkRestoredRecommendations` 入参类型放宽为 `unknown[]`（形态判定统一在提取函数里）。
  - 还原标记口径与 H5 一致：`restoration_failed` / `_values_not_restored` / `_physical_overflow_clamped` 任一为真的条目，**不参与** G1 幅度计算与表达式中点（数值不可信：被夹过、留在脱敏空间或还原失败），也不另起违规（H5 段已对它们计 HARD / SOFT），由 `hasUntrustedValues` 统一判定。
  - **G1 取值口径（保守）**：区间建议**两端各算相对当前值的幅度、取较大者**；单端建议用那一端。理由：旧口径 `max ?? min` 只看上端，「上端合规、下端大幅回调」的区间会被放过；G1 的目的是拦大阶跃，宁可按最大跳变判。每个字段仍只记一条违规（`actual_value` 为幅度较大的那一端、`limit_value` 为当前值）。
  - **表达式中点**：仅当两端均为有限值才覆盖同名字段（单端不足以定一个点，不覆盖，与原口径一致）；嵌套形态现在同样参与。
  - G1 目标提取放在原 `try/catch {}` 之外：别名查询失败会上抛，由调用方置 `determinate=false`，不再静默变成「G1 没跑」。
  - 不改 G1 阈值（`upper_bound` 20%）与语义、不改表达式规则本身。
- 新门 `test/v68-h9-step-and-expression-nested.js`（`npm run test:v68-h9-step-and-expression-nested`，已接入 `test:quality-gates`）6 项 ①–⑥：① 真实 `desensitizationPipeline.restore` 后嵌套越幅按 block ⇒ HARD 拦（含别名还原、area 目标不参与）；② 合规不误拦（恰在 20% 阈值、点值、单端）；③ 区间一端越幅拦（下端大跳 / 上端大跳 / 单端）；④ 嵌套参与表达式中点（违反 hard 规则拦、合规过、单端不覆盖）；⑤ 三类标记条目（真实 restore 产生的还原失败 / B 类未还原 / 夹边界 + 直接标记的扁平与嵌套）不参与 G1 与中点、且违规条数不重复（只剩 H5 的那一条）；⑥ 扁平形态 G1 与中点回归。夹具前置断言 G1 种子规则启用/阻断/阈值 20%，表达式中点用例的当前值本身合规（证明拦的是中点）。
- 无受影响既有测试需升级：既有门（v63-s6、v57-m5、v57-w4）桩掉第二道规则；`test/domains/economic-expression-rules.js` E1-6（扁平中点）行为不变、仍绿；H5 门原先在夹具里关掉了 G1 与表达式规则，隔离仍成立。

**行为面说明（请复核）**
1. **扁平形态的 G1 也收紧了一步**：旧口径 `max ?? min` 只取上端；现在两端各算取大者。对「单端建议」与「两端幅度同向」的区间结果不变；只对「上端幅度小、下端幅度大」的区间新拦——这是有意的安全向变化（扁平路径只有 IPC `rule:checkRestored`、离线导入），不是退化。
2. 在线链上 G1 与表达式中点首次真正生效，**行为面扩大**：此前嵌套建议整条跳过，现在越幅建议会被 G1 硬拦（`hit_action='block'`）、中点违反 hard 表达式规则会翻 `passed=false`。
3. B 类（未还原）、还原失败、夹边界条目不算 G1/中点是刻意选择：它们已由 H5 段硬拦或记 SOFT，重复起违规会放大噪声；风险是这几类条目的**幅度**不被 G1 单独看——但它们要么已被硬拦（失败/夹边界），要么按设计不还原（B 类，数值与真实坐标不在同一空间，算幅度无意义）。
4. S4 放大专用模式落地时直接复用 `extractRecommendationTarget` + `hasUntrustedValues`，不要再各写一份。

**门与变异反例**（收据：`docs/V6.8/取证/运行产物/H9-20261002/`，执行器 `counterexample-runner.js.txt`，输出 `counterexamples/*.txt` 与 `counterexample-run.log`；每例 改源码→`npx tsc`→跑门→逐字节还原→再编译，源文件与 dist 的 sha256 均回到原值，终态 `ALL_COUNTEREXAMPLES_RED_AND_RESTORED`）：14 个变异全部转红且红在预期条：G1 只认扁平→①（并带红③⑤）；G1 只取上端（旧口径）→③；G1 取较小幅度→③（并带红⑥）；阈值 `>` 改 `>=`→②；G1 不排除带标记条目→⑤；区域目标被当字段→①；别名不还原→①；G1 只认嵌套→⑥；中点只认扁平→④（并带红⑤）；中点不排除带标记条目→⑤；单端也覆盖→④（并带红⑥）；`hasUntrustedValues` 分别漏掉夹边界 / 未还原 / 还原失败→均红⑤。

**验证**（均 `env -u NODE_ENV`；落盘退出码）：`npm run build` exit 0；新门单跑 exit 0（6/6）；H5 门 exit 0（19/19）；`test:v63-s6-outbound-gate`、`test:v57-m5-decision-evidence`、`test:v57-w4-offline-gateway`、`test:v57-s2a-access`、`test:v63-q1-economic-expression-rules`、`test:v68-c1-outbound-identity`、`test:v68-c2-outbound-preview`、`test:v68-f2-perturb-restore`、`test:v64-p3-prompt-desens` 均 exit 0；`npm test` exit 0（1175 通过/0 失败/37 跳过）；`COGNIG_ECONOMICS=1 electron test/run-tests.js` exit 0（1235/0/32，E1-6 通过）；完整 `npm run verify` 与 `npm run test:ui` 见下一行。

完整 `npm run verify` exit 0（落盘；日志含 `[TC68-H9-STEP-EXPRESSION-NESTED] 通过 6/6 项`、`[TC68-H5-SECOND-RULE-BOTH-ENDS] 通过 19/19 项`，主回归 1175/0/37，无失败行）；`npm run test:ui` exit 0（失败 0、警告 0）。过程如实记录：第一次 verify 撞 73（仓库已有另一个 verify 持锁，非本次启动）；第二次门体跑完无失败行，但负责人中途提交 b952b46 使 git 前后状态不一致，退出码 74（VERIFY_SOURCE_POLLUTION，非功能失败）；第三次在干净树上 exit 0。

**未完成/边界**：仓库轴；未做安装态/真实大模型取证；未提交。


### S3-c · 编排器主流程、影子台账（迁移 v110）、S3-3 自动配对（2026-10-02，Claude Sonnet 5.5，推理强度高；🔴 实现完毕，待 Claude Opus 复核，复核前不标 ✅）

- **改动**
  - 迁移 **v110**（`migrations/v110.ts`；登记 `registry.ts`、`db-migrations.ts`、`migration-reliability` 的 `LATEST_PACK_ARTIFACTS[110]`、`CURRENT_BASELINE` head 110）：从源码 `VERSIONED_MIGRATIONS` 读得 head 为 109，新增 v110 连续。`prediction_observations` 加 `purpose`（ANALYSIS 默认 / SHADOW）与 `ood_flag`（影子 OOD 判定）两列 + 两道用途校验触发器 + 索引。**表名是 `prediction_observations`**（任务书写作 `ml_prediction_observations`，源码无此名）。
  - `data-engine-identity.ts`：`runAsDataEngine` 在 fn 结束（同步返回 / Promise 落定 / 抛错）**吊销**本次范围；新增 `runOutsideDataEngineContext`（`storage.exit`）。上下文内新建的定时器 / 监听器 / 懒单例此后回调里 `isDataEngineContextActive()` 恒为假。
  - 新 `ml-engine-orchestrator.ts`：`runOnce / nudge / start / stop / queueShadowObservation / drainShadow` + 纯函数 `engineStartDecision`；`runAsDataEngine` 只出现在一个同步封装 `asEngine`，训练 / 配对 / 影子预测的 await 都在凭据外。流程：先「自动退回」检查 → 有影子期候选则推进（影子评估 → OOD 与 SHADOW 验证记录 → `assess` → validate / approve / activate，旧模型被 `activate` 自带逻辑 retired）→ 否则新一轮（稳态窗分类与确认 → 预览配对计数 → 预注册 → 配对提交 + 训练 → 注册候选 → 兑现冻结 → TIME / BATCH / 工程精度三条回测验证记录）。每步失败停在该步，写 `reason_code` + 人话到 `ml_engine_runs` / `ml_engine_state`，不弹窗不进待办。
  - 新 `ml-engine-sample-service.ts`（S3-3）：稳态窗「唯一且置信」判据（来源白名单 / 无 `r_steady=false` / 与同工艺其它窗不重叠 / 恰被一个生产批次包含）；歧义不确认、状态不变、不写待办。确认走既有 `confirmWindows('ml_pool')`，其新增 `trainingApproval`（B 级系统自动准入，A 免批，C/D 照旧被闸门拒）。`pairLabelsWithFeatures` 新增 `admittedDataOrigins`（来源白名单 IMPORTED / REAL_PRODUCTION，预览与提交同口径）、`restrictLabelFields`（只训练有重复性的目标）、返回 `training_runs`（凭它注册，不靠「取最新」）。
  - 影子台账：`mlBridgeService.predictShadow`（只收本厂真实来源、引擎训练、candidate/validated 的模型；核对侧车当前加载的就是该候选；模型自身失败记失败行，ML 不可达照抛）；只写 `prediction_observations`（SHADOW），**不调用 `saveMLPrediction`**、返回值只有计数。`prediction-observation-service`：`recordShadowPrediction / shadowStats / recentCoverage`；`coverage()` 缺省只数分析台账（口径不变）、`summaryForTask` / `listByModel` / J53 去重 / ml-readiness 闭环事件 / 图谱叠加 / C1 证据门都只认 ANALYSIS；实绩回填改为分析行与影子行各回填最近一条（否则晚落的影子行会把分析行挡在回填之外）。新增 `ml-engine-contract.ts`（R28-Q3 每目标 ≥10 条且跨 ≥2 批次、R28-Q4 最近 10 条、来源白名单）。`model-registry-service.retire`（ACTIVATE 治理口径，原因必填，审计 `ML_MODEL_RETIRED`）。
  - 触发与启停：`historian:importFile`、`limsImport:importFile`、`submitExecutionFeedback` 成功后 `nudge`（只排队不等待）；分析链在 PRODUCTION 分支把原始包 `queueShadowObservation`（只排队）；bootstrap 按 `engineStartDecision`（PRODUCTION + 非沙盘 + 非冒烟 + 单机档）启动，`stopMlService`（before-quit 必经点）里 `stop()` 并把 RUNNING 标 INTERRUPTED。
  - S3-3 其余：B4 歧义（6 处）改为结果 `AMBIGUOUS` + 审计 `TASK_BATCH_ALIGNMENT_AMBIGUOUS`，库里记 `NO_MATCH` + 歧义原因码（v103 的 status CHECK 无新值，免新迁移），不再进待办、不自动选；`isTaskExcludedFromTrainingByBatchAmbiguity` 被归档训练样本装配消费；已有 PENDING_REVIEW 行只读保留（歧义复跑不改写它）；后来对齐成功（LINKED）覆盖该行即解除排除；「无候选」不算歧义。数据接入高级工具三页（稳态确认 / 拒绝、提交配对入池、化验模板新建 / 预制 / 编辑 / 删除、写入历史库 / 任务）前端按钮移除，预览入口保留，IPC 保留到 S5（R28-Q5）。人语标签 3 个审计码已同步 en。
- **迁移证据**：新库（门：两列、两触发器、索引在）；旧库升级（旧行默认 ANALYSIS、重跑幂等、非法用途被触发器拒）；中途失败整包回滚（预置畸形同名触发器 → `MigrationError`，不留 `purpose` 列）；反向脚本（去列，旧行保留）；`migration-reliability` 场景 1 的 `LATEST_PACK_ARTIFACTS[110]` 通过。
- **门**：`test:v68-s3-2-data-engine`（23 项，已接 `test:quality-gates`）与 `test:v68-s3-3-auto-pairing`（7 项）。方案 §6 十条逐条：#1 来源白名单 + predictShadow 拒绝矩阵 + 合成模型 approve 被 A-01③ 挡；#2 时间切分输给上一值朴素基准 → 验证记录不通过 → 非 QUALIFIED → 不上岗；#3 freeze 晚于训练收据拒 + 引擎流程里预注册早于收据；#4 伪造系统身份 validate / retire / freeze / assess 全拒；#5 L1 禁令函数与分析链分支仍在、编排器不碰；#6 全缺重复性 FAILED、混合时 noR 不进目标集；#7 ml_prediction_results 恒 0 行、泄漏扫描零命中、`predictShadow` 源码无 `saveMLPrediction`；#8 全部客观门过 → 自动激活 + 旧模型 retired + `resolveActiveQualifiedModel` 指向新模型，漂移 / 覆盖率（9 条不退、10 条退）自动退回；#9 判定矩阵 + bootstrap 静态 + DEVELOPMENT / 受控档运行时不留运行行；#10 三并发 → 1 SUCCEEDED + 2 COALESCED、RUNNING 唯一索引兜底；ALS 三类反例（setInterval / EventEmitter / 懒单例）+ 有效期内 nudge 回调凭据无效 + 静态（`runAsDataEngine` 仅一个同步封装）。
- **反例（变异，32 个）**（`取证/运行产物/S3-c-20261002/counterexamples/`，执行器 `counterexample-runner.js.txt`：改源码 → `tsc` → 跑门 → 记录红在哪条 → 逐字节还原并重新编译；每例源文件与 dist sha256 均回到原值，终态 `ALL_COUNTEREXAMPLES_RED_AND_RESTORED`，运行日志 `run-summary.log`）：01 凭据不吊销 → 红在 ALS 定时器 / 监听器 / 懒单例；02 nudge 不退出上下文 → 红在 ALS nudge；03–06 predictShadow 不核人工训练 / 来源 / 状态 / 侧车加载 → 红在拒绝矩阵；07 影子写 ml_prediction_results → 红在 #7（并带红「影子期全程」）；08 任务汇总含影子行 → 红在 #7；09 训练不带来源白名单 → 红在主流程；10 训练目标含缺重复性者 → 红在主流程；11 未 QUALIFIED 也激活 → 红在 #2；12 影子门槛降到 3 → 红在影子期未满；13 / 14 / 15 漂移 / 覆盖率不退回、窗口降到 3 → 红在 #8；16–20 沙盘 / 非生产 / 受控档 / enabled 忽略环境 / bootstrap 不停 → 红在 #9；21 单飞（进程内 + 唯一索引）双失效 → 红在 #10；22 / 23 去掉 nudge / 影子排队 → 红在触发点；24 重叠不判歧义、25 两批次「选一个」、26 来源不核、27 未判稳放行、28 B4 歧义取第一个（退回「选最近一个」）、29 不排除训练、30 无审计、31 改写旧 PENDING_REVIEW 行、32 归档训练不排除 → 均红在 S3-3 门对应条。**未单独做变异的**：回填分层（分析行 / 影子行各回填）、前端三页按钮移除（静态读源，门里有断言但无变异）、B 级自动准入备注。
- **验证**（`env -u NODE_ENV`，落盘退出码）：`npm run build` 通过；新门 23/23、7/7；`npm test` exit 0（1175 通过 / 0 失败 / 37 跳过）；完整 `npm run verify` **exit 0**（日志含 `v68-s3-2-data-engine: 23 通过，0 失败`、`v68-s3-3-auto-pairing: 7 通过，0 失败`，无失败行；首轮 exit 1 红在 `v68-z1-training-receipt-schema`——静态门按 `openGatedTrainingRun(` 调用点核收据声明特征 / 目标列，我的 `openGateForConfirm` 助手把调用点藏起来了；已把助手改成不含该调用并把门扩到也扫 `openGateForConfirm(`，断言未删）；`npm run test:ui` exit 0（失败 0、警告 0）。受影响既有门：`v68-b4-task-alignment`（升级：歧义断言改为 AMBIGUOUS + 无待办 + 审计，「不自选」断言保留）、`v63-q1-migration-reliability`、`v68-s3-2-identity-preregistration`、`v61-m6-training-admission`、`docs-truth`、`human:label-check`、`i18n:check`、`design:lint`、`ipc:contract`、`lint:empty-catch` 均 exit 0。无超时。
- **偏离方案 / 需 Opus 裁定**
  1. **没有缺口需要放宽治理层白名单**：编排器用到的写操作里，稳态窗确认与训练准入批准走库层（非治理层），只有注册 / 冻结 / 验证记录 / 评估 / 批准 / 激活 / 退回走治理，全在 S3-b 的六个动作之内；`retire` 按 ACTIVATE 口径，未改白名单。
  2. **未用 `model-queue`**：现有 `model-queue` 是大模型外发调用队列（按 taskId），与训练不同类。训练在侧车里跑、主进程只 await，不阻塞界面；用进程内单飞 + 合并补跑，未建第二个全局串行队列（多工艺会并行向同一侧车提交，若要串行请裁定）。
  3. **侧车一工艺只加载最近一次训练的模型**：候选一训练完，分析与影子预测实际用的都是候选权重，而注册表里「上岗」的仍是旧模型（人工重训本来就如此）。`predictShadow` 核对加载的是该候选（对不上就拒），但没解决「候选训练后旧模型的在线预测其实已被换掉」，需要侧车按版本加载才能根治——**请裁定是否另立项**。
  4. **验证记录的数据口径**：TIME / BATCH 记录来自训练收据的 `time_rolling_batch` 回测（`mae`）；工程精度取回测 MAE 对预注册 r（Q2 的「时间外 MAE ≤ r」，字段名沿用 `max_abs_error_by_target` 但值是 MAE，已在 metrics 里标 `error_statistic`）；OOD 与 SHADOW 记录在影子期末才写（验证表按 模型×类型×快照 唯一，只能写一次），OOD 率取影子观测里检测器 `out_of_dist` 的占比；SHADOW 的 `constraint_violation_rate=0`、`recommendations_written=0` 是**按定义**（影子从不产生建议），已在 metrics 注明。
  5. **目标集只含有重复性的目标**：训练只配这些标签字段（`restrictLabelFields`），保证 freeze 的目标集 = 预注册 = 收据声明；没有 r 的标签人工路径照常。代价：随包化验室未给 r 的目标引擎完全不训练。
  6. **R55 / D1 照旧**：任一声明目标的时间滚动技能分 ≤ 0 会在 `registerCandidate` 整体拒绝（FAILED，原因带口径）——不为引擎放宽，也没有「剔掉坏目标重训」。
  7. 冷启动数量门槛取 30（R10 每目标已核验标签）并按「已入池 + 本轮可新增」计；`ml_engine_state.progress_*` 据此显示。受控档判定取 `securityProfileForAuthorization()`。
  8. 第二个 v110 列 `ood_flag` 超出任务书「只有 purpose」的字面，是「OOD 取检测器结果」的落点；`purpose` 用触发器而非列 CHECK（带 CHECK 的列无法 DROP COLUMN，反向脚本会失败，同 v108 取舍）。
- **未完成 / 边界**：仓库轴；未做安装态真机（侧车真训练、真实影子期、真实 B 级准入）取证——门里的训练收据与侧车通信是替身（见门文件头的「夹具说明」，其余全部真实服务）；S3-4 引擎卡、S3-5、S5 清理三页的 IPC 未做；未提交。

**复核意见与修复**（Claude Opus 复核 → R29 裁定，同日由 Claude Sonnet 5.5 实现；仍 🔄 待复核，复核前不标 ✅）

复核结论：不通过，三处阻断 + 一项裁定；接受 §8 偏离第 1、5、6 点（表名 `prediction_observations` / `ood_flag` / `purpose` 用触发器；目标集 = 有重复性的标签、不剔坏目标重训；B4 歧义记 NO_MATCH + 原因码）。修复如下：

- **阻断 A · 正式预测核对侧车实际加载的模型**：`ml-bridge-service.assertLoadedModelIsActive`——生产模式下 `predict` / `predictEphemeral` 在调用 `/predict` 前，用 `trainingVersions` 取该工艺侧车当前加载版本，其 `training_run_id` 必须等于 `resolveActiveQualifiedModel` 给出的上岗模型的 `training_run_id`；不等 / 取不到 / 无上岗模型身份 → 抛 `MlLoadedModelMismatchError`（`ML_LOADED_MODEL_MISMATCH`，「侧车当前加载的不是已上岗模型」）。分析链 `classifyMlFailure` 把它按 `not_used` 降级（与「无已上岗模型」同一条路径：分析照常、R17 披露，不成报错）。门含「人工归档训练了新模型但没上岗、侧车加载被顶成它」「取不到加载版本」「版本列表为空」三种拒用，及一致时放行。
- **阻断 B · 已有上岗模型时暂停自动训练**：编排器在已有 active 模型且无影子期候选时不进训练步，`ml_engine_runs` 记 `ENGINE_RETRAIN_DEFERRED_SINGLE_SLOT`（人话），state 保持 `QUALIFIED`；自动退回（漂移 / 覆盖率）照常先执行，退回后无上岗模型才重新训练（门里有「退回后下一轮提交训练」）。H10 落地前的保护。
- **阻断 C · 工程精度门用绝对误差 P95**：`ml/engines/training.py` 在时间滚动回测里合并各验证折的逐点绝对误差，输出 `status[target].abs_error_p95`（样本 < 20 条为 `None`）与 `abs_error_n`；`test/v68-d1-temporal-backtest.py` 增断言（有限非负、≥ MAE、n ≥ 20，已跑通过）。`champion-challenger-service` 的 `ENGINEERING_TOLERANCE` 形状校验接受 `abs_error_p95_by_target`，保留旧 `max_abs_error_by_target` 兼容人工路径。编排器写 `abs_error_p95_by_target` + `error_statistic='time_rolling_abs_error_p95'`，P95 缺失的目标进 `p95_missing_targets`、该记录 `pass=false` 且 `reason` 明示；所有目标都缺 → 该轮 FAILED（`ML_ENGINE_ABS_ERROR_P95_MISSING`，因为验证表形状不接受空对象，不拿 0 或 MAE 顶替）。资格评估本身只读验证记录的 `pass` 位，判据随上游对齐，无需另改。**⚠ 打包前须重冻侧车**：`ml/dist/ml_server.exe` 未动（按要求不自行改 `ml/dist`），旧侧车不输出 `abs_error_p95`，装机包里引擎会在工程精度门 fail-closed，必须重冻侧车后才能真正上岗。
- **D · 训练全局串行**：`serialTraining`（进程内单条 Promise 链，前一个成败都不挡后一个）包住训练提交（`pairLabelsWithFeatures({commit:true})`），其余步骤各工艺并行；仍不使用 `model-queue`。门：两工艺同时触发，训练调用最大并发 = 1；一个失败不挡后面。
- **补反例**：回填分层（同任务同字段分析行 / 影子行各按自己的预测回填，互不串）；B 级自动准入（真实 `confirmWindows`：不带准入照旧被 `PENDING_APPROVAL` 拦；带系统准入后写 `TRAINING_ADMISSION_APPROVED` 审计、操作者「系统·数据引擎」、备注「R22 系统自动准入（B 级）」；C 级即使带准入也拒）。前端三页按钮移除保留静态断言。
- **门与反例**：`test:v68-s3-2-data-engine` 29/29（新增阻断 A/B/C/D、回填分层、B 级审计各用例，并改了主流程夹具：旧人工模型在激活测试里才上岗，因为已有上岗模型时引擎现在不训练）；变异反例 **40 个**（原 32 + 新增 33 删掉加载版本核对、34 分析链不降级、35 已有上岗模型仍训练、36 P95 缺失放行、37 工程精度又拿 MAE 比、38 训练不串行、39 回填不分层、40 B 级批准不写审计），全部红在预期条、源文件 / dist sha256 逐字节还原，终态 `ALL_COUNTEREXAMPLES_RED_AND_RESTORED`（`counterexamples/run-summary.log` 已更新）。`test/v68-z1-training-receipt-schema.js` 的静态扫描已扩到 `openGateForConfirm(`（上一轮记录）。

### S3-c 复核（2026-10-02，Claude Opus 5.5；实现者 Claude Sonnet 5.5，非本人）

- **首轮不通过，三处阻断（已修）**：A 正式预测只查注册表「有上岗模型」，不核对侧车实际加载的权重——编排器训练候选（或人工归档训练）后正式分析会用未经资格评估的候选出预测；B 侧车一工艺单槽，候选训练顶掉上岗模型；C 工程精度门把 MAE 装进 `max_abs_error_by_target` 与化验重复性 r（两次测量差的 95% 界）比较，口径偏松且字段失实。另裁定 D 训练全局串行（单侧车）；接受实现者第 1、5、6 点；补回填分层与 B 级自动准入审计两组反例。
- **修复核对**：`ml-bridge-service.assertLoadedModelIsActive` 在 predict / predictEphemeral 调 /predict 前取侧车加载版本，`training_run_id` 取不到 / 为空 / 不等一律拒（`ML_LOADED_MODEL_MISMATCH`），分析链按 not_used 降级、R17 披露；编排器已有上岗模型时不训练（`ENGINE_RETRAIN_DEFERRED_SINGLE_SLOT`），自动退回照常；`training.py` 输出时间滚动 `abs_error_p95`（<20 样本为 None），编排器写 `abs_error_p95_by_target` + `error_statistic`，缺失 fail-closed；训练提交单条 Promise 链。凭据：`runAsDataEngine` 结束即吊销，`asEngine` 只包同步治理调用，定时器与 nudge 经 `runOutsideDataEngineContext` 在凭据外启动。
- **复跑**：`npm run build` exit 0；`v68-s3-2-data-engine` 29/29、`v68-s3-3-auto-pairing` 7/7、`v68-s3-2-identity-preregistration` 22/22；收据执行器 40 个变异反例全部在预期断言转红，源文件与 dist sha256 还原（`ALL_COUNTEREXAMPLES_RED_AND_RESTORED`）。实现者在最终代码上完整 verify 与 test:ui exit 0。代码已随负责人提交 `ce19d49`「更新」入库。
- **遗留（已立项 / 已登记）**：H10 侧车按版本加载（根治 A/B 的代价）；**装机包须重冻 `ml/dist/ml_server.exe`**（旧侧车不出 `abs_error_p95`，引擎会在工程精度门 fail-closed）；门内训练收据与侧车通信为替身，未做安装态取证。

### H9 复核（2026-10-02，Claude Opus 5.5；实现者 Claude Sonnet 5.5，非本人）

- **结论：通过（仓库轴）。** 复跑：新门 6/6 → 补 ⑦ 后 7/7；收据执行器 14 个变异反例全部在预期断言转红并还原。核对：G1 与表达式中点复用 H5 的 `extractRecommendationTarget`（扁平 + 嵌套 + 别名还原），三类还原标记条目不参与；G1 区间两端各算幅度取较大（扁平形态因此收紧，属安全向有意变化）。
- **复核补修（本人）**：`evaluateStepChange` 内层 `catch { /* 异常退化为空 */ }` 会把查询异常吞成「G1 无违规」，与外层 GX-10「异常置 determinate=false」约定冲突（既有问题，非 H9 引入）。已去掉内层 try/catch，异常上抛由调用方置 `determinate=false`；新门 ⑦ 以只让 G1 查询抛错的注入验证；反例 `cx-h9-15-g1-catch-swallows`（恢复内层 catch → ⑦ 转红，已逐字节还原）。
- 实现者在负责人提交 b952b46 之后的完整 verify 与 test:ui exit 0；本次补修后完整 `npm run verify` 第三轮 exit 0（1704 s，日志含 H9 7/7、H5 19/19、PG census 通过）；前两轮均在 `v68-z1-pg-button-census` 报渲染进程崩溃、单跑通过，立 H11 观察。

### R29 批量仓库轴收口（2026-10-02，Claude Opus 5.5）

- 依据 list §6：无 ⚠/🔴 门槛的项按完成门自验、证据齐全即可标 ✅；S1-1/3/5/6/7/8、S2-1/2、S3-7 此前唯一欠项为「Windows 本机完整门」，已由 2026-10-01～02 多轮本机完整 `npm run verify` / `npm run test:ui` exit 0 满足（收据见 §8「S3-6 复核修复」「H5」「S3-c」各节）。
- S3-1（🔴）由本会话 Opus 独立复核源码后收口（实现者为云端会话）；S4-1 方案已复核、裁定已登记 R29。
- Codex 线 C1/D1/D2/D3/H1：负责人此前已授权自审，仓库轴证据齐全；所欠均为安装态复验（第二轴），并入 Z1 统一取证。D1 的上岗数值按 R29 定为 R10 默认门槛。
- ✅ 只落第一轴；安装态、现场、发布结论不外推。

### H10 · ML 侧车按版本加载（2026-10-02，Claude Sonnet 5.5，推理强度高；🔄 实现完毕，待 Claude Opus 复核，复核前不标 ✅；⚠ 涉及模型工件信任与上岗模型身份）

- **改动**
  - **版本目录**（`ml/engines/training.py`）：每次带合法 `training_run_id` 的训练，产物先照旧写工艺目录（「最近一次训练」兼容入口），随后逐字节复制到临时目录 → 自写信任清单并自校验 → 原子 rename 为 `<工艺目录>/versions/<training_run_id>/`（只复制本次新训练的工件：meta / 尺度器 / 目标主模型 / 分位数模型 / 簇子模型 / OOD，不拾取工艺目录里可能残留的旧文件）。同一 `training_run_id` 重复训练：落盘前占位检查即拒（训练 FAILED「拒绝覆盖」，旧版本目录与「最近一次训练」入口都不动）；空 / 非法目录名的 `training_run_id`（旧调用方）不建版本目录、行为不变。版本条目 `artifacts` / `artifact_paths` 指向版本目录内的绝对路径（新增 `version_dir`；`model_card_service` 读 `model_meta` 路径因此不再随下一次训练失配）；meta 新增 `support_sample_count`（训练时数据池规模）。`clear_data` 同时删除版本目录。
  - **版本引擎**：`TrainingEngine(process_code, version_run_id=…)` 只读（不迁移、不建目录、不写）；`TrainingEngine.load_version` 先 `verify_ml_artifacts`（版本目录自带清单）再经 `safe_joblib_load`（白名单 + 哈希 + 同一句柄再核验）反序列化，**加载器与白名单零改动**；版本目录不走「隔离后重签」（任何不一致一律 fail-closed）；加载后核对目标模型齐全、`meta.training_run_id == 目录名`。失败抛 `ModelVersionUnavailable`（`VERSION_ID_INVALID / NOT_FOUND / ARTIFACTS_INCOMPLETE / INTEGRITY_FAILED / RUN_ID_MISMATCH / LOAD_FAILED`）。「样本支持度」取训练当时的池规模（`support_sample_count()`），不随之后入池的样本变化。
  - **侧车端点**（`ml/server.py`）：`/predict` 可选 `training_run_id`——给了就加载该版本（缓存：LRU 上限 6、同版本并发加载只做一次、命中时比较目录指纹，加载之后被改动即作废缓存重新校验），不存在 / 工件不全 / 校验失败 / 身份对不上 → HTTP 409 `{code:'ML_VERSION_UNAVAILABLE', reason_code}`，**绝不回退**；缺省或 `null` 保持现行为（最近一次训练）。回应新增 `served_training_run_id`（实际服务的版本）。新增 `/model_version_status`（核对并预热某版本）、`/prune_versions`（清理）。
  - **信任清单**：工艺目录的清单（`write_trust_manifest`）跳过顶层 `versions/`——版本目录是**各自独立的信任根**（目录内相对路径与工艺目录同形，故 loader 白名单 / 路径规则一字未改）；这样旧版本被篡改不会连累「最近一次训练」恢复，也不必每次重签重哈希全部历史版本。`scripts/generate-ml-trust-manifests.js` 同口径：每个版本目录各生成 / 校验一份清单，「条目数 = 该目录文件数」断言成立；版本命名不合法 / 残留 `.tmp-` 目录 / 夹带松散文件 / 无模型资产的版本目录一律拒绝。`backup-service.writeMlTrustManifests` 恢复时按版本目录各写一份清单。`.gitignore` 加 `ml/models/*/versions/`。
  - **主进程**（`ml-bridge-service.ts`）：生产模式 `predict` / `predictEphemeral` 请求上岗模型的 `training_run_id`——`assertLoadedModelIsActive` 现在返回上岗版本号，并经 `/model_version_status` 核对侧车可加载；预测后核对回应的 `served_training_run_id` 等于请求版本。上岗模型无训练身份 / 版本不可加载 / 取不到版本状态 / 回传身份对不上 / 旧侧车不回传 → `ML_LOADED_MODEL_MISMATCH`（口径保留给「版本不可加载」），分析链仍按 `not_used` 降级披露。`predictShadow` 请求候选自己的版本（不再要求候选是最近一次训练）。开发 / 演示模式不带版本、行为不变。
  - **编排器**（`ml-engine-orchestrator.ts`）：撤掉 `ENGINE_RETRAIN_DEFERRED_SINGLE_SLOT`——已有上岗模型时照常训练候选进入影子期，与上岗模型并存；激活后旧版本工件保留。每轮结束（成败皆然）`pruneVersions`：保护集 = 本工艺所有未退役（candidate / validated / approved / active）模型的 `training_run_id` + 最近 `ML_VERSION_KEEP_RECENT = 5` 个版本（含已退役，供审计 / 回退）；侧车端另外永不删「最近一次训练」；有清理即写审计 `ML_MODEL_VERSIONS_PRUNED`（操作者「数据引擎」，详情带被删 / 保留 / 保护的版本号；人语标签与英文词条已登记）。
  - **顺带修的既有竞态**：`_train_worker` 末尾的工艺目录清单重签此前未持 `_artifact_lock`；状态在落盘前已置为完成，调用方立刻提交下一次训练时，其写池 / 重签会与之并发，Windows 下实测报 `WinError 5`（`os.replace` 撞读句柄）或「ML 工件路径不在白名单内: cognig-ml-trust-manifest…tmp」（`os.walk` 撞见对方的清单临时文件）。已把该重签放进 `_artifact_lock`（同 `_persist_json_artifact`）。「状态先于落盘置完成」的既有行为未改，门里用「清单与池一致」等待写盘完成。
- **迁移**：无（不涉及数据库）。
- **门**：新门 `test:v68-h10-versioned-sidecar` = Python 单测 `test/v68-h10-versioned-sidecar.py` + Electron 门 `test/v68-h10-versioned-sidecar.js`（门自己起本机 ML venv 侧车：临时 `ML_MODEL_DIR`、随机端口、结束即杀；bridge / 编排器 / 注册 / 治理 / 影子台账全部真实，唯一替身是 `pairLabelsWithFeatures`——它在**真实侧车**上用合成样本真训练并按真实形状补写训练收据，工件路径取自侧车回传的真实版本条目）；已接入 `test:quality-gates`（`s3-3-auto-pairing` 之后）。Electron 门 12 条：主流程（真实侧车训练 → 版本目录 + 清单条目数 = 文件数 + 工艺目录清单不含 `versions/` + 收据路径在版本目录内）、影子期（影子预测经版本请求、与直连按版本预测逐值一致）、基线、**④** 已有上岗模型时编排器训练候选进入影子期（上岗仍是 V1、两版本目录并存）、**①** 训练候选之后按上岗版本预测的**整份回应**与训练前逐值一致、**②** 按候选版本预测得到不同的候选结果且与影子预测 / 「最近一次训练」入口一致、**⑥** 旧调用方（直连不带版本 / `training_run_id=null` / 开发模式 `predictEphemeral` 不请求版本）取最近一次训练、**③a** 不存在 / 非法版本号 → 409 且不带任何预测，经 bridge 的上岗版本目录被挪走 → `ML_LOADED_MODEL_MISMATCH`、**③b** V1 已加载并缓存之后才篡改 pkl / 删文件 / 删清单 → 409 `VERSION_INTEGRITY_FAILED` 且不回退到最近一次训练，还原后结果与最初逐值一致、**⑤** 填充 7 个版本后一轮结束：上岗 V1 与影子期 V2 仍在（它们比最近 5 个都旧，只靠点名保护留下）、其余超出者被清、审计一条、再跑一轮无清理不写审计，且候选不是最近一次训练时影子预测仍按候选自己的版本、侧车端护栏（`keep_recent=0` 不删最近一次训练 / 点名保护 / 非法参数被拒）、备份恢复版本目录分组。Python 单测覆盖版本目录与清单、artifacts 路径、按版本预测一致（含「样本支持度」取训练当时规模：A=60 条 → 0.6，之后池长到 250 条 → 当前池口径 0.8）、拒绝矩阵（不存在 / 9 种非法版本号 / 篡改 pkl / 篡改 meta / 缺清单 / 清单内文件被删 / 换名复制的版本目录 / 缺 scaler）、重复 run_id、旧调用方（含 `../evil`）、prune、server 缓存 LRU 与加载后篡改即拒、`clear_data`。既有门同步：`v63-s2-release-model-trust` 增第 9 条（版本目录独立清单 + 篡改只拒该版本 + 残留临时目录 / 松散文件拒绝）；`v68-s3-2-data-engine`（仍 29 条）把「阻断 B」换成「H10 · 阻断 B 已撤」、「阻断 A」换成 H10 版（请求上岗版本、版本不可加载 / 服务版本对不上 / 旧侧车不回传 / 取不到版本状态均拒），夹具桩改为按版本。
- **反例（变异，28 个）**（`取证/运行产物/H10-20261002/counterexamples/`，执行器 `counterexample-runner.js.txt`：改源码 → 〔TS 则 `tsc`〕→ 跑相关门 → 记录红在哪条 → 逐字节还原 →〔TS 则再 `tsc`〕；每例源文件与 dist 的 sha256 均回到原值，终态 `ALL_COUNTEREXAMPLES_RED_AND_RESTORED`，日志 `run-summary.log`）：01 重复 run_id 占位检查失效 → 红在 py「不得改写最近一次训练入口」；02 版本目录可覆盖 → 红在 py「重复 run_id 必须训练失败」；03 加载不核对工件身份 → 红在 py「版本目录身份对不上」；04 artifacts 指回工艺目录 → 红在 py + 门「必须指向版本目录内」；05 版本目录不写清单 → 红在 py「信任清单缺失」；06 工艺目录清单遍历 `versions/` → 红在 py + 门（清单含 versions/）；07 样本支持度取当前池 → 红在 py「版本引擎的样本支持度必须取训练当时的数据池规模」；08 缓存命中不比指纹 → 红在 py「缓存命中后才被篡改」+ 门 ③b；09 版本不可用时回退最近一次训练 → 红在 ③a；10 侧车忽略请求版本 → 红在 ①；11 侧车不回传服务版本 → 红在基线；12 / 13 / 14 清理不认点名保护 / 不留最近 N 个 / 删最近一次训练 → 红在 py 与 ⑤ / 侧车端护栏；15 缓存无上限 → 红在 py「LRU 淘汰顺序不对」；16 clear_data 留版本目录 → 红在 py；17 非法 run_id 让旧调用方训练失败 → 红在 py「'../evil'」；18 发布生成器把 `versions/` 并入工艺清单 → 红在 release 信任门；19 发布校验器不校验版本清单 → 红在 release 信任门（Missing expected exception）；20 主进程不核对回传的服务版本 → 红在 S3-c 门「阻断 A（H10 版）」「predictShadow 拒绝」；21 预测前不问侧车版本能否加载 → 红在「阻断 A（H10 版）」；22 predictEphemeral 不请求版本 → 红在 ① 与「H10 · 阻断 B 已撤」；23 恢复「已有上岗模型就暂停训练」→ 红在 ④ 与 S3-c 门；24 清理不点名保护 → 红在 ⑤ 与 S3-c 门；25 清理不写审计 → 红在 ⑤；26 影子预测不请求候选版本 → 红在 ⑤（候选不是最近一次训练时）；27 备份恢复不按版本分组 → 红在备份恢复；28 生产模式不解析上岗版本 → 红在 ① 与「阻断 A（H10 版）」。**未单独做变异的**：版本目录符号链接 / reparse point 拒绝（沿用 loader 既有的 reparse 判定，由 v63-s2 门覆盖；Windows 创建需要特权，本门未造）；`/model_version_status` 超时。
- **验证**（`env -u NODE_ENV`，退出码均为自己落盘的数）：`npm run build` exit 0；新门 `test:v68-h10-versioned-sidecar`（Python 单测 + Electron 门 12/12）exit 0；`v68-s3-2-data-engine` 29/29、`v68-s3-3-auto-pairing` 7/7、`v68-s3-2-identity-preregistration`（S3-b）exit 0；`v63-s2-backup-trust` / `v63-s2-safe-artifact-loader` / `v63-s2-release-model-trust`（9/9）exit 0；ML 单测与门 `v68-d1`、`v61-m2`、`v65-r45/r46`、`v66-r47/r51/r53/r54/r55/r56/r57`、`v67-j49`、`v61-m9`、`v62-h2/h5`、`v63-q1-online-ml-gate` 均 exit 0；`human:label-check`、`i18n:check`、`design:lint`、`lint:empty-catch`、`ipc:contract`、`test:docs-truth`、`test:doc-links` exit 0；`npm test` exit 0（1175 通过 / 0 失败 / 37 跳过）；28 个反例终态 `ALL_COUNTEREXAMPLES_RED_AND_RESTORED`（最终代码上完整重跑）；完整 `npm run verify` **第一轮即 exit 0**（日志含 H10 门 12/12、S3-c 29/29、S3-3 7/7、release 信任 9/9；未出现 `test:v68-z1-pg-button-census` 崩溃，H11 未复现）；`npm run test:ui` exit 0（失败 0、警告 0）。**非本项引入的既有红**：`test:p0-c-ml-cold-start`（契约门切片含 `awaitTrainingOutcome` 的 `while`，HEAD 同红）、`test:v57-q1-online`（S64-2 / 3 / 4，HEAD 干净副本同为 1193 / 3 / 21）；二者在 `verify:nightly` 而非 `verify` 链内。
- **偏离方案 / 需 Opus 裁定**
  1. **每个版本目录是独立信任根，而不是把 `versions/` 并入工艺目录清单**：并入则旧版本被篡改会让「最近一次训练」恢复一并 fail-closed，每次重签要重哈希全部历史，且 `versions/<id>/clusters/…` 需要放宽 loader / 生成器的路径白名单（任务书「不得为加载新目录而放宽 loader」）。代价：改了 `write_trust_manifest`（跳过顶层 `versions/`）、发布生成器与备份恢复各一处分组逻辑——三处都有门与反例。
  2. **同一 `training_run_id` 重复训练 = 训练失败（拒绝覆盖）**，而非静默覆盖或跳过；`training_run_id` 为空 / 不是合法目录名的旧调用方照旧训练、只是不建版本目录。主进程的 run id 带时间戳 + 哈希，不会撞。
  3. **只有 `/predict` 按版本化**。`/drift_status`、`/reverse_infer*`、`/suggest_sampling`、`/discover_correlations`、`/model_card_evidence` 等仍用「最近一次训练」的模型——生产模式下它们可能读到候选权重（与 H10 之前相同，不是回归）。是否也按版本化请裁定（建议另立项，涉及每个端点的参数与调用方）。
  4. **清理只在引擎轮次末尾触发**：非生产模式（引擎不启动）与人工归档训练产生的版本，要等下一次引擎轮次才清理；开发机上版本目录会一直累积（已 `.gitignore`）。保留数 5 为常量，未做成设置项。
  5. **`/model_version_status` 使每次正式预测多一次本机回环**（命中缓存时只做目录指纹比对）；换来的是「版本不可加载」在预测前就明确拒绝，而不是等预测时才失败。
  6. **缓存命中靠目录指纹（相对路径 + 大小 + mtime_ns）发现加载后的改动**，不是每次预测重哈希全部工件；攻击者若能同时伪造大小与 mtime，则缓存内的已加载版本不会被重新校验（与既有「恢复后驻留内存」同级；每次加载仍是全量校验）。如要更严可改成命中时重哈希（单版本几 MB，约几十毫秒）。
- **未完成 / 边界**：仓库轴；**`ml/dist` 未动（冻结的侧车），打包前须重冻侧车**——旧侧车不认 `training_run_id`、没有 `/model_version_status` / `/prune_versions`、不回传 `served_training_run_id`，在生产模式下会被主进程按 fail-closed 拒用 ML（也不出 `abs_error_p95`，同 S3-c 遗留）；未做安装态真机取证；`test:v57-q1-online`（3 项）与 `test:p0-c-ml-cold-start`（契约门切片含 `awaitTrainingOutcome` 的 `while`）在 HEAD 干净副本上同样红，非本项引入（证据：HEAD 副本跑 `v57-q1-isolated-ml-e2e.js` 同为 1193 / 3 / 21，同三条 S64-2 / 3 / 4）；未提交。

### H10 复核（2026-10-02，Claude Opus 5.5；实现者 Claude Sonnet 5.5，非本人）

- **结论：通过（仓库轴）。** 复跑：`npm run build` exit 0；`test:v68-h10-versioned-sidecar`（Python 单测 + Electron 门 12/12）exit 0；收据执行器 28 个变异反例全部在预期断言转红并还原（`ALL_COUNTEREXAMPLES_RED_AND_RESTORED`）。实现者在最终代码上 npm test、完整 verify（首轮 exit 0）、test:ui 均 exit 0。代码随负责人提交 40934b4「更新」入库。
- **核对与裁定**：① 版本目录各自为信任根（自带清单、发布前自校验），loader 白名单未放宽——接受；② 缓存命中按目录指纹（路径 + 大小 + mtime_ns）发现改动，非每次重哈希——单机产品威胁模型下接受（能同时伪造大小与 mtime 的本机写权限者已在信任边界内），每次重新加载仍全量校验；③ 清理保护集 = 未退役模型版本 + 最近 5 个 + 侧车最近一次训练，清理有审计；上岗版本只在退役后落出保留窗才会被清，回滚激活它将 fail-closed 拒用 ML——接受；④ 其余推断端点未版本化 → 立 **H12**（P1）；⑤ 顺带修复的 `_train_worker` 清单重签未持锁竞态——认可；⑥ 夜间链两项既有红 → 立 **H13**。
- **遗留**：打包前须重冻 `ml/dist/ml_server.exe`（旧侧车不认版本参数、不回传 `served_training_run_id`，生产模式会 fail-closed 拒用 ML，也不出 `abs_error_p95`）；未做安装态取证（并入 Z1）。

### S3-5 · 化验文件纳入三步导入（2026-10-02，Claude Sonnet 5.5，推理强度低；🔴 实现完毕，待 Claude Opus 复核，复核前不标 ✅）

- **服务端**：新增 `lims-operator-import-service.ts`（化验项目 → 字段的逐项决策计划、操作员确认、导入）。化验文件的待映射项是**数据行里的化验项目名**，故 `AutomaticMappingPreviewSchema` 增可选 `raw_tag_origin='cell_value'`（仅 lims 适配器允许），表头指纹仍取完整表头，与 `LimsImportService` 的来源档案匹配同口径；确认复用 `OperatorMappingConfirmationService` 原样（来源档案 + 映射版本、同格式零询问、可撤销）。导入时服务端**自己重新解析并重建计划**，仍有待确认 / 已阻断项即拒（`LIMS_OPERATOR_MAPPING_PENDING`）。`LimsImportService.importFile` 改为回执、样本、逐值血缘与（可选）映射冻结**同一事务**（原先血缘在事务外，现在要么整份落库要么零写入），并支持 `ignoredItems`（已确认「不导入」的项目不算未映射）、重复文件错误带回已有回执号。
- **IPC**：新增三个通道 `limsImport:previewOperator` / `confirmOperatorMappings`（沿用严格 schema，字段编码与换算由服务端生成）/ `importOperator`（令牌、工艺范围鉴权；成功后仍 `nudge(…, 'lims_import')`，S3-3 触发保持；原 `importFile` 通道不动）。IPC 参考文档已重新生成。
- **落值**：新增 `lims-lab-handoff.ts`。化验回执（样本带 LIMS_FILE_EXPORT 血缘）在 `taskImportHandoffService.handoff` 里走化验口径，**不套末段稳态选窗**：任务已有证据时段 [S,E] → 取样时刻 ∈ [S+lag_min, E+lag_max] 的化验值（时滞取 `quality_lag_configs`，缺省退字典 `lag_minutes`，再缺省 0；同字段多条互相冲突的时滞策略 → 该字段不写，R28），多条候选取「对应工况时刻最贴近 E」的一条；无证据时段 → 每项取最新一条。写 `task_product_result_values.actual_value_number`（只写这一列，不写 current），不写证据窗 / 稳态窗 / 时序文件快照；取不到的字段如实列入未补入；一条都取不到则整体拒绝（事务回滚）；任务里已有该字段数据则拒（`B5_TASK_FIELD_CONFLICT`，不覆盖）。逐值血缘同 RV2：LAB_RESULT / FILE / LIMS_FILE_EXPORT，locator 带 `origin:'lims_import'`，并经 `lims_lag_alignment` 转换边连回化验值自己的逐值血缘，可下钻到源文件行；任务依据判为文件来源。
- **撤销传播**：`SourceMappingRevocationService.readAffectedTasks` 增加按 `task_import_handoff_links` 找任务（化验回执不发快照，原先只靠快照会漏标）。
- **界面**：`operator-import-panel.js` 增「化验文件」类型（第一步「选择化验文件」；第二步摘要 + 逐项确认；第三步确认导入；完成页同样有「用这份数据建任务 / 补进已有任务」，化验回执不预览证据时段、提交不带 window_mode）；`page-data-gateway.js` 的「导入 LIMS 化验文件」改为进三步导入视图的化验分支（已在该视图则直接开化验文件选择器）；en.js 同步；v61-p6 禁露标识规则下通过。
- **门** `test:v68-s3-5-lims-three-step`（16 条，接入 package.json 与 test:quality-gates）：① 首份询问 / 第二份零询问 / 同格式新增项只问新增；② 产品层落值、时滞、血缘下钻、任务依据；②b 不套选窗；③ 撤销标记回执与任务；④ 渲染层注入被拒、无候选字段只阻断且字典不变、未确认不能导入；⑤ 建任务 / 补进已有任务及拒绝路径；⑥ 入口进化验分支（vm 加载真实页面与面板脚本）；接线（nudge 两处、preload）。
- **反例**（`取证/运行产物/S3-5-20261002/counterexamples/`，执行器 `counterexample-runner.js.txt`）：15 个全部按预期转红并逐字节还原（源文件与 dist sha256 一致）：01 确认写错适配器种类、02 忽略项仍算未映射、03 不冻结映射版本、04 忽略时滞、05 不连血缘转换边、06 化验当时序交接、07 对化验回执给选窗预览、08 补入时覆盖已有值、09 撤销漏标交接任务、10 导入不核对待确认项、11 确认 schema 放松、12 nudge 丢失、13 入口不进化验分支、14 面板化验确认走时序通道、15 化验建任务卡预览证据时段。
- **验证（Windows 本机）**：build exit 0；新门 16/16；受影响既有门 exit 0：v68-b3-operator-mapping、v68-b3-tag-header-ranking、v68-b5、v68-s3-6、v68-s3-3-auto-pairing、v68-s3-2-data-engine、v68-s2-import-entry（⑥ 文案改为「仍在」）、v61-p6、v61-p8、v60-g2-lims（含 v63-q1-g2）、v64-u567、i18n:check、human:label-check、design:lint、ipc:contract、ipc:new-handler-gate、r2-preload、preload-stepup、remediation-main-thread、v63-m1-maintainability、lint:empty-catch、test:docs-truth、v68-z1-test-script-wiring；`npm test` exit 0（通过 1175 / 失败 0 / 跳过 37）。**完整 `env -u NODE_ENV npm run verify` exit 0**（日志内可 grep 到新门「16 通过，0 失败」；首次启动撞上负责人推送钩子占锁 exit 73，等其结束后重跑一次即过）；**`npm run test:ui` exit 0**（162.3 s，失败 0、警告 0）。
- **取舍与待复核点**：① 链接表 `source_kind` 受 v104 CHECK（仅两值），化验回执物理上记 HISTORIAN_TIMESERIES，真实口径写在交接审计（`source_kind=LIMS_LAB_RESULTS`、`lab`）与逐值血缘上，**未另起迁移**；② 化验落值不回填预测台账实绩（RV2 的 J53 路径只在手工化验回录里接了）——若要让化验文件建的任务也回填，需单独定口径；③ 多候选取舍规则（最贴近窗末）与「无证据时段取最新」是本项定的，请复核是否符合业务；④ 表头含空列名时三步导入化验分支阻断（与时序预览同口径）；⑤ 旧的管理员 LIMS 预览会话（`_dgPipelineLimsPreview` 等）入口已不可达，代码暂留未删，可后续清理。

### S3-5 复核第一轮修复（2026-10-02，Claude Sonnet 5.5，推理强度低；R1 / R2，行状态保持 🔄，待 Opus 再复核）

- **R1 落层错（已修）**：化验落值此前一律写产品层。现与时序交接**同一份分层规则**：新增 `task-layer-placement.ts`（字段 → 绑定节点 → 目标层 + 确保父行存在的唯一实现：source → 原料层、sink → 产品层、sample → 中间产物层 `task_stage_result_values`（键 result_code、值 current_value_number）、其余设备 → 工艺层）；`historian-import-service.fillTaskFromWindowStats` 的分层与建父行（装置区 / 工段 / 装置 / 原料 / 采样点工段）改调用它（行为不变，时序相关门全绿），`lims-lab-handoff.ts` 同样调用，不再有第二份规则。化验项目没有图谱绑定时落产品层（操作员三步导入里「未绑定」字段是冲突候选，选不进来，所以这一条只在服务层 `labLayerFor` 守）。冲突检查覆盖四张表（中间产物层按 result_code）：目标层已有值或字段已在任务另一层存在 → 整体拒绝，口径不变；血缘 entityType 取目标表对应类型，locator 的 target_table / value_column 如实。时滞只对化验项目生效，没配时滞按 0。
- **R2 台账实绩回填（已修）**：落值同事务内对每个字段调 `predictionObservationService.backfillActualFromTask`（与 RV2 `recordLedger` 同口径）；取不到具名回录人（`ACTOR_UNKNOWN`）不回填、不顶替；「本来就不是预测目标」不记。返回值与交接审计里带 `lab.ledger.filled / skipped` 与 `lab.tables`（每字段落的表）。
- **门**（`test:v68-s3-5-lims-three-step` 增 3 条，共 19）：⑦ 四类绑定的化验项目分别落中间产物层 / 原料层 / 产品层 / 工艺层，血缘类型与定位如实，未绑定落产品层，任务依据为文件来源；⑧ 同一批字段经时序交接与经化验交接落同一张表（四字段正好覆盖四张值表），且两条路径都调用同一个 `layerForBinding`、化验路径无分层副本；⑨ 任务已有预测台账行时化验落值回填实绩（误差现算、审计留痕），无具名操作员时值照写、台账不回填并列出 ACTOR_UNKNOWN。
- **反例**（收据追加到 `取证/运行产物/S3-5-20261002/counterexamples/`，执行器已更新；改源码 → 编译 → 跑门 → 逐字节还原并重编，src / dist sha256 回到原值）：16 强制产品层 → 红在 ⑦；17 化验路径自带偏离的分层副本 → 红在 ⑧；18 去掉回填 → 红在 ⑨；19 取不到回录人时拿「系统」顶替 → 红在 ⑨。连同原 15 个共 19 个全部按预期转红并还原。
- **验证（Windows 本机）**：build exit 0；新门 19/19；受影响既有门 exit 0（上次整组，外加窗口聚合写任务相关：v61-m9 / m10 / t1 / q3 / b8 / m2、v64-o64-3、v67-j14 / j17 / j30 / j49 / j85、v68-b2、v65-r41、v63-q1-data-factory-mechanism）；`npm test`、完整 verify、test:ui 见本节末行。

### S3-5 复核（2026-10-02，Claude Opus 5.5；实现者 Claude Sonnet 5.5，非本人）

- **结论：通过（仓库轴）。** 第一轮复核提出 R1（化验值一律写产品层：原料类与中间产物类化验项目落错层，与时序交接分层规则不一致）、R2（化验落值未回填预测台账实绩，M8 标签无法经新主入口积累）；实现者抽出 `task-layer-placement.ts` 作为两条路径共用的分层与父行唯一实现（时序路径为等价重构），化验回填走 `predictionObservationService.backfillActualFromTask`，取不到具名回录人不回填。
- **复跑**：`npm run build` exit 0；新门 19/19；收据执行器 19 个变异反例全部在预期断言转红并还原（`ALL_COUNTEREXAMPLES_RED_AND_RESTORED`）；完整 `npm run verify` exit 0（日志含「S3-5 化验文件纳入三步导入：19 通过，0 失败」）；`npm run test:ui` exit 0（163.3 s，失败 0、警告 0）。实现者那轮 verify 的 74 系运行期间负责人自动提交改变 git status 所致，非代码问题；本轮在干净工作区启动。
- **接受的取舍**：① 链接表 `source_kind` 物理记 HISTORIAN_TIMESERIES、真实口径在审计与血缘（不为此加迁移）；② 落值口径（有证据时段按时滞对齐取最贴近窗末，无证据时段取最新一条，时滞冲突不写）；③ **未绑定图谱的字段**：时序路径兜底落工艺层、化验路径兜底落产品层（化验项目未绑定时多为质量指标），同一任务内由四层冲突检查保证不重复；字典 `field_category` 兜底分层留待图谱绑定齐全后再议，不另立项；④ 旧管理员 LIMS 预览会话代码已不可达，未删（随 S5 入口收拢一并清理）。
- **代码入库**：随负责人提交 1ab447d / 554b479 / fa4ff81「更新」入库；核对过自动提交中无残留变异态（工作区与 HEAD 源码一致）。

### S4-2a · 放大推演任务骨架（2026-10-03，Claude Sonnet 5.5，推理强度高；🔴 实现完毕，待 Claude Opus 复核，复核前不标 ✅；只做 S4-2a，S4-2b 出境与安全、S4-2c 界面未开）

- **迁移 v111**（读源码取 head+1：占位时 head=110，故为 v111）：新表 `scaleup_deduction_tasks`（`task_id` 主键引用 `analysis_tasks`、项目 / 起止级 / 起止工艺 / 基准任务 / `scale_ratio` / 外推标记 / 绝对放大依据（只存本地）/ 映射快照 JSON + 哈希 / 未映射个数 / ML 先验预留两列 / 发起人 / 时间；两个索引）。库层 CHECK：倍数须为有限正数（`>0 AND <1e300`）、哈希 64 位、级别三选一；`base_task_id` **故意不加外键**（基准任务被删不连坐放大任务）。**一处踩坑已修**：`task_id INTEGER PRIMARY KEY` 在 `PRAGMA table_info` 里 `notnull=0`，级联删除计划器（按「列是否 NOT NULL」决定删行还是置 NULL）把这条边当「可空 → 置 NULL」，删任务时 `datatype mismatch`——现显式写 `NOT NULL`（变异反例 a25 守住）。已登记 `registry.ts`、`db-migrations.ts`（`migrateV111ForTest` / `V111_REVERSE_SQL`）、`test/domains/migration-reliability.js` 的 `LATEST_PACK_ARTIFACTS`、`task-cascade-policy.ts` 的人语名（`放大推演档案`）、`CURRENT_BASELINE.md`（head 与说明）。**迁移三类证据**在 `test:v68-s4-deduction-task` 内：新库（表 / 列 / 外键 / 索引 / CHECK 逐项）、老库升级（v110 老库带数据升到 head，数据保留、表补出且为空；`migrateV111ForTest` 连跑两次幂等）、中途失败整包回滚（同名畸形表使 v111 失败 → `user_version` 停 110、不残留本包索引）；反向脚本在老库用例里实跑。
- **放大推演服务** `scaleup-deduction-service.ts`：`assess`（只读就绪判定，**缺项一次列全**，人话不含字段码）、`create`（单事务：建任务 → 基准值落行 → 写放大档案 → 审计）。`process_code` 取目标级；基准值只经**已确认映射**换成目标级字段，落在**目标级图谱绑定的层**（沿用 S3-5 的 `task-layer-placement.ts`：source→原料层 / sink→产品层 / sample→中间产物层 / 其余→过程层），值行 `data_source='scaleup_basis'`、外发标记取目标图谱；不写窗口特征契约哈希、不走 `fillTaskFromWindowStats`、不挂稳态窗。不进任务的四类字段分别登记原因：**未映射**（计 `unmapped_count`）、**映射要求人工换算单位**（不自动换算，不阻断其余字段）、**多对一**（多个起始级字段映射到同一目标字段时全部不进，不替人挑一个）、**目标图谱无绑定**。同工艺放大映射恒等。放大依据缺失 / 为零 / 倍数非有限 → 不建，沿用 `scaleBasisMissingError`（「不按 1 倍静默估算」；`scaleBasis` 由此导出）。基准任务草稿也可（Q8），但不得是放大任务本身 / 回收站里的 / 工艺与起始级不符 / 无任何数值。**重放幂等择一：同一请求返回已有任务**（键 = 项目 + 级别对 + 基准任务 + 「映射 + 基准值指纹」哈希 + 倍数；`reused=true`）；基准值变了才是新请求；回收站里的任务不复用。目标摘要由本地模板生成（只出放大倍数，不含项目名 / 字段名 / 工艺码 / 基准任务名）。审计 `SCALEUP_DEDUCTION_TASK_CREATED` 只记个数与哈希，不记绝对放大依据。删项目：已有放大任务 → `getDeletionDisposition` 计入证据，删除请求转归档（`scaleup-service.ts`）。
- **创建授权**：`createTask` 对 `scale_up_deduction` 要求第二参数里的模块私有 Symbol（`SCALEUP_DEDUCTION_CREATE_GRANT`，过不了 IPC 结构化克隆，渲染层拿不到也伪造不了；进程内只有放大推演服务 import）。`task:create`、`task:createFromProductionBatch`（schema 另加 refine）、`updateTask`（放大任务不能改成别的类型、别的任务也不能改成放大类型）、`cloneTask`（经 createTask 被拒）、任务中心「新建任务」下拉（源码里零出现）全部进不去；类型筛选与徽标有中文名「放大推演」（`taskTypeLabels`，en.js 早有词条）。
- **TaskType / 就绪 / 常量表**：枚举 `SCALE_UP_DEDUCTION`（策略模板激活白名单自动生成）；后端 `validateTaskForSubmission` 与前端 `_computeSubmissionReadiness` 各加显式分支，判据同口径（四层里至少一个数值 + 通用「至少一个字段允许外发」）；数据编辑器五张按任务类型的常量表、`context-builders.ts` / `prompt-rendering-service.ts` 两张类型名表补显式条目（原本都有兜底，不会崩，补是为口径明确）。
- **IPC**：`scaleupDeduction:assess` / `create` / `list`（`ipc/scaleup.ts` 内，严格 schema `.strict()`、先过 `requireScaleupLicense` 同口径许可门、项目与基准任务实体归属；`create` 另需 `scaleup.edit` 令牌且发起人取会话）；`IPC_POLICIES` 三条；preload `scaleupDeduction.{assess,create,list}`（建任务透传令牌）。IPC 参考文档与域清单已重新生成。
- **出厂提示词 r1**（`scale_up_deduction`，`factory_revision: 1`，沿用 S1-9 出厂版本机制，不改 `V2_OUTPUT_SCHEMA` 与解析器）：以放大倍数与外推判断为起点、沿物流顺序区分随规模变化与守恒的参数、**每条建议必须给下限与上限两端、不得点值**、写明与目标装置安全边界的余量与依据的放大准则、列出中试必须验证的风险点；有 `scaleup_context` 才引用，没有不得编造模型数值；不含经济词汇。
- **§3.6 训练 / 语料 / 案例排除普查**（按「可见 / 可触发」扫：凡是跨任务取样去学习、建基线、找相似、沉淀案例、做语料、回填台账的查询；方法 = grep `analysis_tasks` 与四张任务值表的全部集合型读取，逐处读源码定性；判据只此一处 `shared/scaleup-deduction-exclusion.ts`，SQL 里统一写字面量 `task_type <> 'scale_up_deduction'`）。**加了排除的 23 个点**（每点一个孪生任务夹具：放大任务满足一切入池条件，普通孪生必须照常出现；门 `test:v68-s4-train-exclusion`，用例号见括号）：
  - 训练候选 / 样本：`listTrainableLiveTasks`（T01）；`buildFeatureContextForTask` 对放大任务返回 null（归档快照与现场构建共用，T02）；`archive-training-service` 样本装配器 `buildSampleFromContext`（上游两层都漏时仍拦住，T03；旧快照带特征时仍拦住，T03b）。
  - 相似案例：`findSimilarArchivedTasks`（CBR；放大任务自己也检索不到同类放大任务，T04）；诊断向导相似案例关键词检索（T20）；建议证据里的案例复盘（T18）。
  - 数据池 / 统计基线：`getHistoricalParamStats`、`getFieldHistoricalPercentiles`、`valueSanityCheck`（T05）；只读 worker 同名口径（T06）；`ml:dagAnalysis` 特征样本（T07）；`ml:suggestSampling` 的「当前值」（T08）；TrustScore 校准报告与预测—实绩看板（T09）；训练哨兵与 DAG 驳回证据（`derived-metric-service`，T10）；ML 就绪度两处任务取样（T19）；SOP 运行包络（T17）；字段经济推导的扰动基线（T20）。
  - 案例 / 规则沉淀：驳回沉淀 `aggregateRejectionPatterns` / `getRejectionEvidence`（会据此生成草稿约束规则，T11）；`updateTaskFeedbackSampleClass` 对放大任务写 NULL，不产生 A/B/C 样本分层（T12）；`createCaseReviewFromTask` 与 `case-auto-sedimentation-service`（T13）；黄金批次 `pin`（T16）；协作包导出的案例与黄金批次（T21）。
  - 蒸馏语料：`distillation-corpus-repository.create` 直接拒绝（`SCALEUP_DEDUCTION_CORPUS_FORBIDDEN`），SFT / DPO / few-shot / 列表读取口径对旁路行再兜一道（T14）。
  - 预测台账回填：`recordPrediction` / `autoRegisterTaskPrediction` / `backfillActualFromTask`（化验落值回填的唯一入口）/ `recordShadowPrediction` 四处都拒绝放大任务（T15）。
  - 批次对齐：`task-batch-alignment-service` 的对齐候选与稳态窗读取（T22）；因果收益未处理对照池（静态扫描，T23：该路径还要完整经济运行证据、经济模块默认下线，夹具成本过高，据实标注为静态）。
  - **外部数据补入口**（来源混了基准值就分不清，也避免化验落值触发台账回填）：`taskImportHandoff` 的「补进已有任务」、`lims-lab-handoff.writeLabValuesToTask`、`lab-report-service.writeToTask`、`task-file-import-service`、`task-historian-backfill-service` 五处对放大任务一律拒绝（`SCALEUP_DEDUCTION_TASK_NO_IMPORT`，门在 deduction-task 内）。
  - **普查结论为「不改」的**：数据引擎样本配对 / 编排器（`ml-engine-sample-service`、`ml-engine-orchestrator`）按**稳态窗**取样、源码里不出现 `analysis_tasks`，放大任务从不挂稳态窗 / 配对行（S01 结构用例）；`fillTaskFromWindowStats` / `confirmWindows` 只建**新的**普通任务，不指向已有放大任务；ML 侧车（`ml/*.py`）不读 `analysis_tasks`；训练准入 / 候选准入 / 生产证据快照 / 决策凭证（`training-admission-service`、`candidate-admission-service`、`production-evidence-gate-service`、`decision-proof-service`、`governance-service`）按**生产批次 + VALID 证据快照**取，放大任务无批次、不发快照，结构上不可达——**⚠ S4-2b 须复查**：放大任务若在走决策链时产生了证据快照 / 决策清单，这几处的取样要同步加排除；按任务 id 取单任务的函数（graph-rag / graph-replay / 叠加层 / 规则引擎 / 经济核算等）是「对这个任务做事」不是「跨任务取样」，不改；任务列表 / 驾驶舱计数 / 流水线状态是展示，放大任务出现在其中是期望；`generateExperienceDrafts` 只产出草稿、须使用者点击才入库，不自动沉淀，不改。
- **普查时顺手发现并修复一处既有缺陷**：`processRepository.valueSanityCheck` 查 `industrial_limits` 用了不存在的列 `field_code`（该表主键叫 `param_code`），历史值凑够 20 个之后每次调用都抛 `no such column`（数据编辑器录入时调用，只在样本量够大的现场暴露）。已改为 `param_code`；T05 的 MAD 罕见值用例需要走到这一路径，才暴露了它。
- **门**：`test:v68-s4-deduction-task`（21 条，迁移 3 + 正向 6 + 反例 8 + 前后端就绪一致 + 注册面 + 提示词 + IPC）；`test:v68-s4-train-exclusion`（25 条，T01–T23 + T03b + S01）；均已接入 `package.json` 与 `test:quality-gates` 链尾。
- **变异反例**（`取证/运行产物/S4-2a-20261003/counterexamples/`，执行器 `counterexample-runner.js.txt`、清单 `mutations.js.txt`；改源码 → 编译 → 跑对应门 → 记录红在哪条 → 逐字节还原并重编，src 与 dist 的 sha256 回到原值）：**67 个全部按预期转红并还原**（`ALL_COUNTEREXAMPLES_RED_AND_RESTORED`）。deduction-task 27 个：需换算字段按原值带入（a01）、删前端就绪分支退回兜底（a02，红在「前后端就绪一致」）、删后端分支（a03）、依据缺失按 1 计（a04）、非有限倍数放行（a05）、无已确认映射仍建（a06）、`createTask` 放行手工创建（a07）、生产批次 schema 放行（a08）、类型锁撤掉（a09）、重放不幂等（a11）、多对一挑一个（a12）、无绑定字段悄悄丢（a13）、IPC schema 不 strict（a14）、建任务通道去许可门（a15）、策略表去令牌（a16）、值行改回 manual 标记（a17）、process_code 取起始级（a18）、一律落过程层（a19）、摘要带项目名（a20）、化验 / 回执补入 / 历史库回填三处守卫各删（a21–a23）、删项目不算放大任务（a24）、迁移 task_id 不 NOT NULL（a25）、迁移去倍数 CHECK（a26）、基准任务误加外键（a27）、提示词允许点值（a28）。train-exclusion 40 个：T01–T23 每个排除点各删一次（含 `process-repository` 三个函数各自一次、语料四个读取口径各自一次、台账四个入口各自一次、`ml.ts` 四处内联查询各自一次）。
- **验证（Windows 本机，命令前均 `env -u NODE_ENV`）**：build exit 0；新门 21/21 与 25/25；受影响既有门 exit 0：迁移类（v63-q1-migration-reliability / f1-v47 / k1-v50 / j1-v52 / v45）、v68-s3-2-data-engine、v68-s3-3-auto-pairing、v68-s3-5-lims-three-step、v68-s3-6、v68-s1-prompt-factory、v64-p1/p2/p3 提示词、v56-f8、v60-g6a / m1、v67-j41 / j53 / j28 / j29 / j39、v65-s3-s5-corpus、v64-q1-scaleup-scope、v63-q1-scaleup-risk-topology / whatif-scaleup-ui、v68-s2-scaleup-strict、v68-h5、v68-z1-outbound-leak-guard、v61-m2 / m6、v63-q1-h2、v62-i5-golden、v63-q1-s65-s66 / quality-sop-diagnosis、v68-d4、v68-z1-enum-label-coverage；i18n:check、human:label-check（补英文词条 1 条）、design:lint、ipc:contract、ipc:new-handler-gate、preload-stepup、test:docs-truth。`npm test`、完整 verify、`test:ui` 见本节末行。
- **取舍与待复核点**：① 放大任务在 PRODUCTION 模式下经 `createTask` 得到 `evidence_status='file_source'`（该值的语义是「文件来源任务」），放大任务其实不是文件来源——S4-2b 出境 / 证据口径落地时请一并裁定；值行无 `data_lineage_records`，任务详情的证据状态显示「来源未识别」（只是显示，不阻断）。② 策略脱敏模板未为 `scale_up_deduction` 预绑激活映射，按「全局兜底」回退 global；S4-2b 视出境口径再定。③ `listArchivedTasks`（任务中心「已归档」列表）仍会列出结案的放大任务（训练不取，列表是展示）。④ 放大任务的值行仍可在数据编辑器里手改（改了不会改 `data_source`）；界面只读化属 S4-2c。⑤ 就绪判定前后端只比对「四层数值 + 外发」（`getTaskDetail` 里看得到的）；创建时更严的判定（映射 / 倍数 / 基准任务资格）在服务层 `assess`，不在提交就绪里重复。⑥ 项目已「完成」或「归档」不能再发起放大推演（`SCALEUP_PROJECT_NOT_ACTIVE`）。⑦ 旧 `scaleup:run` 与 `scaleup_runs` 一字未动；`basisTaskQualification`（旧路径的「已达可分析状态」门）也未动，本流程另有口径（Q8）。⑧ 新增的 3 个 IPC 通道页面暂无调用（S4-2c 接入）；为守住 `rc-preload-governance` 的「preload 暴露而无渲染端消费 = 0」精确基线，先在 `scaleup-api.js` 适配器里加了 `deductionAssess / deductionCreate / deductionList` 三个薄封装（S4-2c 的页签直接用）。⑨ 完整 verify 第一轮红在 `test:remediation-main-thread`：`rc-main-thread-boundary.js` 的最小 analysis_tasks 夹具缺 `task_type` 列（只读 worker 的历史基线查询现在带类型排除），夹具已补列；`rc-preload-governance` 的上述基线即第二处红，已按上法修。
- **整组验证（落盘退出码）**：`npm test` exit 0（通过 1175 / 失败 0 / 跳过 37）；完整 `env -u NODE_ENV npm run verify` exit 0（日志 grep 到「S4-2a 放大推演任务骨架：21 通过」与「放大推演任务不进训练 / 语料 / 案例 / 台账：25 通过」；第一轮曾红在 test:remediation-main-thread，见上 ⑨，修后重跑）；`npm run test:ui` exit 0。

### S4-2a 复核（2026-10-08，Claude Opus 5.5；实现者 Claude Sonnet 5.5，非本人）

- **结论：通过（仓库轴）。** 实现提交 cd84cb6。复跑：`npm run build` exit 0；`test:v68-s4-deduction-task` 21/21、`test:v68-s4-train-exclusion` 25/25；收据执行器 67 个变异反例全部在预期断言转红并还原；在干净工作区启动的完整 `npm run verify` exit 0（日志含两道新门通过行），`npm run test:ui` exit 0（164.1 s，失败 0、警告 0）。
- **核对**：v111 表的库层 CHECK（倍数有限正数、`task_id` 显式 NOT NULL 以配合级联计划器、`base_task_id` 不加外键）；基准任务不得为放大推演任务、须属起始级工艺且不在回收站；排除判据 `task_type <> 'scale_up_deduction'` 不会误排普通任务（`analysis_tasks.task_type` 为 NOT NULL，实机库 0 个空值）；建任务只经模块私有授权，IPC 发起人取会话；基准值按目标图谱绑定经 `task-layer-placement` 分层（与时序 / 化验同一实现）。顺带修复的 `valueSanityCheck` 列名（`industrial_limits` 主键为 `param_code`）属实。
- **移交后续批次**（实现者复核注意点，均非本批缺陷）：① 放大任务 `evidence_status` 口径与值行逐值血缘 → **S4-2b** 与出境 / 证据口径一并定；② 放大任务目前无批次、无证据快照，按快照取样的训练准入 / 决策凭证等结构上不可达——S4-2b 若产生快照须同步加排除；③ 值行仍可在数据编辑器手改 → **S4-2c** 只读化；④ 脱敏策略模板未为该类型预绑，回退 global → **S4-2b**；⑤ 「已归档」列表仍列出结案放大任务（只展示、不进训练）→ **S4-2c** 视界面需要处理。

### S4-2b · 放大推演出境与安全（2026-10-08，实现 Claude Sonnet 5.5，推理强度高；收口由 Claude Opus 5.5 接手）

- **改动**：出境标识清单抽出 `collectScope`（抽取前后清单、投影、扫描、还原经基线比对一致）并新增 `collectScaleupSourceScope`（起始级字段码 / 名、基准任务名、起始级工艺码、项目名，种类 `scaleup_source`，与目标级撞名归目标级）；`src/services/scaleup-deduction-outbound.ts` 构造 `scaleup_context`，`task-context-builder` 放大分支；脱敏管线 `processScaleupContext` 白名单重建，只出放大倍数比值与按目标级映射变换后的先验值，`scale_basis` 绝对值与 `basis_key` 不出境，取不到干净线性映射的先验条目整条剔除；`scaleup_context` 进 envelope 受保护键与 C5 优先级；第二道规则放大模式由规则引擎按任务类型判定（拒点值、停用单步幅度并审计、表达式缺项记未判定并计数、外推软警示，两端校验与任务外字段 fail-closed 沿用 H5）；还原时负斜率变换的区间两端互换（全类型，仅斜率确为负时触发）；直连 `callExternalModel` 与离线包 `buildPayload` 对放大任务再过 `requireFeatureIfLicensed('scaleup')`（`outbound/scaleup-deduction-license-guard.ts`）；ML 先验抽出 `predictAtOperatingPoint`（行为不变），仅已上岗模型、只预测基准工况、不写 `ml_prediction_results`、不复算建议（D4）、离线 / 失败 / OOD 缺省不阻断、研发模式标「研发/演示模型参考」。
- **S4-2a 移交落地**：① `evidence_status=scaleup_basis` 与逐值血缘 `SCALEUP_BASIS`，证据依据显示「放大基准值（非目标装置读数）」；产品层同时写当前值（否则被脱敏整条屏蔽）；② 放大任务在 `createV2` 与 `snapshot` 源头硬拒证据快照（`SCALEUP_DEDUCTION_NO_EVIDENCE_SNAPSHOT`），`test:v68-s4-train-exclusion` 扩展；④ 预绑脱敏策略模板激活映射（工艺优化模板，一次性补种，用户停用后不重播）。
- **门**：`test:v68-s4-outbound-two-process` 12、`test:v68-s4-safety-gate` 12、`test:v68-s4-ml-prior` 9、`test:v68-s4-license-guard` 9（共用夹具 `test/helpers/s4-deduction-world.js`）；扩展 `test:v68-s4-deduction-task` 24、`test:v68-s4-train-exclusion` 26；`test/v68-b2-file-source-lineage.js` 形状断言加 `scaleup_basis`。受影响既有门（实现者逐一 exit 0）：D4 再激活、H5、H9、C1–C4、预览一致、出境泄漏守卫、J58/J60、S0 旁路与调用点白名单、M8 信封、C5、S6 出境门、M5 决策证据、W4 离线网关、放大类（s2-scaleup-strict、q1-scaleup-scope、risk-topology、whatif-scaleup-ui）、提示词类、B2 血缘、S3-5、F2、D2、H10、A5、迁移可靠性、枚举标签、i18n、design lint、ipc 契约、机理治理、经济表达式、安全可信回归、human-label。
- **取舍**：抽取与功能改动同批（不能分提交，等价性靠基线比对）；统计扰动字段的先验按记账 noise 平移、未改共享 `getFieldLinearTransform`；机理校核结论只在有先验时附带；**已知局限**：绝对放大依据原值扫描沿用「带小数点且 ≥3 位有效数字」口径，整数容积（如 5000）扫不到，靠构造保证不出境；`ml_status==='passed'` 的消费方（`ipc/task.ts`、`three-tier-disclosure.js`、`cdp-export-service`）是本地计算，先验不接入。

### S4-2b 复核（2026-10-08，Claude Opus 5.5；实现者 Claude Sonnet 5.5，非本人）

- **结论：通过（仓库轴）。** 实现者在收口前交回（限额中断），由复核方接手：逐条核对 45 个变异反例回执（run1 19 条 + run2 26 条）全部红在预期断言且 `restored=true`，并核对 run1 中断点（s08）源文件无残留变异；`npm run build`、`npm test` exit 0；实现提交 df994ea。
- **复核发现并修复**：四道新门追加进 `test:quality-gates` 后脚本长 8193 字符，超过 Windows 命令行上限，完整 verify 第一轮在该链报 `The command line is too long.` 整段未执行（exit 1）。拆为 `test:quality-gates` → `test:quality-gates-v68`（门集合与顺序逐字一致），并在 `test/coverage-performance-gates.js` 加守卫「任一 npm 脚本 ≤ 8000 字符」（反例：撑长即红）；提交 eff001d。注意 `verify:body` 现为 7564 字符，下次追加将被守卫拦下，届时同法拆分。
- **复跑**：修复后在干净工作区完整 `npm run verify` exit 0（日志含六道 S4 门通过行），`npm run test:ui` exit 0（163.8 s，失败 0、警告 0）。
- **核对**：出境块白名单与先验剔除不回退原值；负斜率两端互换只在斜率为负时触发（反例 s10 / s11 双向守住）；许可门在 ML / 脱敏 / 网络动作之前；先验不写预测表、不复算建议。整数绝对放大依据扫描盲区接受（构造上该块只含比值），记为已知局限。

### S4-2c · 放大推演界面三页签与收口（2026-10-08，实现 Claude Sonnet 5.5，推理强度低；🔴 实现完毕，待 Claude Opus 复核，复核前不标 ✅）

- **界面 7 → 3**（`page-scaleup-center.js`）：页签集合恰为「项目与规模 / 推演 / 报告与实测」。**项目与规模**＝原驾驶舱并入的只读摘要（三级完整度、风险筛查结论、命中率、π 相似度）+ 三级档案 + 「级别间字段对应」入口卡；字段对应弹层改为**先摆有疑问的**（待确认 / 已否决 / 需人工换算），已确认的折叠在 `<details>` 里。**推演**＝「新建放大推演」向导（起始级 / 基准任务 / 目标级三个下拉 + 实时就绪清单，缺项一次列全、不露字段编码、满足才可点「开始推演」→ 取 `scaleup.edit` 令牌 → `scaleupDeduction:create` → 直接走统一入口 `window.startTaskAnalysis(taskId)`；同一请求重放返回已有任务时只打开不重复分析）+ 放大推演任务列表（方向 / 倍数 / 外推 / 状态 / 先验证据 / 查看 / 开始分析）+ 折叠区「历史推演（旧）」（Q9：族速览、旧推演向导、推演记录与风险 / 拓扑差异 / 机理校核四个面板，**默认收起且收起时不渲染不空跑旧接口**，展开可达）。**报告与实测**＝逐任务建议区间对照中试实测（命中 / 高于 / 低于 / 待实测 / 无区间 + 计数）、先验证据（无先验时就是披露句「本次无本厂历史数据支撑」，有先验时列目标级字段人名 + 预测均值 + 放宽区间）、披露语、导出 PDF / Word。经济页签仍只在经济开关开启时才多出一个（本批不动它）；开关关闭时经济渲染函数一次不被调用。
- **旧页签键不可达**：`dashboard / levels / pi / runs / risk / topo / mechanism` 不再是页签；`scaleupSwitchTab` 对任何旧键 / 未知键一律归一化到三个新页签之一（`runs` → 推演），渲染前也把残留状态归一化；`openScaleupProject`（驾驶舱族速览点击的老入口）改为落在推演页并展开折叠区；`scaleup-state.js` 默认页签改 `project`。旧渲染函数一字未删（旧门继续守「旧路径一字不动」），只是只能从折叠区进入。
- **报告与实测**（S4 方案 §3.8）：新增 `src/services/scaleup-deduction-report.ts`（`getDeductionReport` / `listDeductionReports` / `buildDeductionReport` / `judgeVerdict`，只读、不写表）+ 三个 IPC `scaleupDeduction:report`（按项目取列表或按任务取单个，二选一）/ `exportReport` / `basisTasks`（preload、能力表、IPC 三处同登记；都过许可门 + 严格 schema + 实体访问；渲染适配器暴露）。**实测值的键核实结论**：`execution_feedbacks.actual_values_json` 的键 = 本任务建议条目的 `action_target_code`，即**目标级真实字段码**（放大任务 `process_code` 取目标级，建议落库前已还原）；反馈弹窗在放大任务（无 ML 预测）里按建议条目生成「中试实测值」输入框，键由条目带出、使用者不手打编码；实测回录不新建表，走既有 `workflow.submitExecutionFeedback`。放大任务的实测**不进偏置校正的最近窗口**（`bias-correction-service` 查询补排除；否则 5 条放大任务反馈就能把真实任务的反馈挤出窗口）。**取舍**：任务详情弹窗里没有新增「先验」专格（先验证据放在「报告与实测」与推演列表里，口径同一份 `scaleup_deduction_tasks.ml_prior_json`）；`buildDeductionReport` 导出走既有 `report:exportPdf / exportDoc`。
- **S4-2a 复核移交落地**：③ **放大任务值行只读**——服务端：`process-repository` 的十三个仓储写入口（四类值行的改 / 删 / 区块清空 / 批量新增 + 原料与装置区结构删除）经 `shared/scaleup-deduction-exclusion.ts` 的 `assertTaskValuesWritable` / `assertValueRowWritable` 一律拒（另 `process:importSubgraph` IPC 也拒；模板文件导入、化验、历史库回填沿用 S4-2a 的各自守卫）（错误码 `SCALEUP_DEDUCTION_VALUES_READONLY`，原话「放大基准值来自基准任务，如需调整请改基准任务后重新发起」），手工修订血缘事务（`updateTaskValueWithManualLineage`）里 `update()` 抛出即整体回滚、不留血缘；**放行**只有「是否外发 / 专家备注」两类不改数值的编辑，普通任务不受影响；前端：数据编辑器对放大任务只留外发开关，其余输入 / 按钮禁用、导入 / OCR / LLM / 历史库回填 / 清空 / 保存全部隐藏，顶部同一句提示，且不再自动弹导入抽屉。⑤ **「已归档」列表口径**：`listArchivedTasks` 照旧列出结案的放大任务（展示用；行带 `task_type=scale_up_deduction` 可识别、可按类型过滤，渲染层 `taskTypeLabels` 已有人话「放大推演」），归档快照 `feature_context` 为 `null`，不会成为训练样本；本仓库渲染层并无该列表的调用方（仅 `archive-training-service` 取训练源），故不另改查询。
- **门**：新增三道（接 `test:quality-gates-v68` 链尾，`package.json` 脚本均 ≤ 8000 字符）——`test:v68-s4-ui-three-tabs` 12（纯 node，vm 沙箱加载**真实**渲染层源码、真实 gwAction 委托、真实渲染 HTML）、`test:v68-s4-report-readonly` 11（值行只读 / 已归档口径 / 基准任务清单 / 偏置窗口 / 判定 / 三处接线）、`test:v68-s4-e2e` 8（§6.2 收口：无模型 A1–A6 + 有已上岗模型 B1–B2，出站传输桩沿用 `v68-s4-outbound-two-process` / `v63-s6-outbound-gate` 写法，桩回包按真正发出去的出境代号与该任务的仿射映射现编，经真实解析 → 还原 → 第二道规则 → 落库；断言：零 ML 调用、披露「本次无本厂历史数据支撑」、区间建议还原到目标级真实字段与量纲并落库、下端越界上端合法 / 两端越界 / 点值都不落库且留越界审计、旧项目与旧推演记录可读且不被混入、实测经真实执行反馈回录后逐条命中 / 偏离、有已上岗模型时先验只预测基准任务、不走 `predict`、不写 `ml_prediction_results`、报告里先验有条目）。
- **变异反例**（`取证/运行产物/S4-2c-20261008/counterexamples/`，执行器 `counterexample-runner.js.txt`、清单 `mutations.js.txt`；改源码 → 〈TS 则编译〉→ 跑对应门 → 记录红在哪条 → 逐字节还原并重编，src 与 dist 的 sha256 回到原值）：**59 个全部按预期转红并还原**（`ALL_COUNTEREXAMPLES_RED_AND_RESTORED`；ui-three-tabs 28 条、report-readonly 22 条、e2e 9 条；59 份逐条收据 + `counterexample-results.jsonl`，每份记录红在哪条断言、改前 / 还原后 sha256 一致）。**过程中抓到并修掉三处「恒真」断言**：① 删掉基准任务清单里「排除放大任务」的判据仍绿——夹具里的放大任务处在目标级工艺，本来就不在起始级清单里，补「与起始级同工艺的放大任务」（Q7 同工艺放大会产生）夹具后才转红；② 删掉报告通道的许可门仍绿——接线断言取了 1400 字符窗口，吃到了相邻通道的 `licenseGuard`，改为只看本通道自己的块；③ 一条变异初稿（过滤函数直接 `return`）让 tsc 因后续代码不可达而编译失败，不是门红，改写成 `>= 0` 条件。另追加 r21（导出按 export 口径过实体访问）、r22（导入图谱子图 IPC 的守卫，gate 因此从 10 条增至 11 条）；R 组 22 条在最终版门上整组重跑。
- **亮色截图**（`取证/运行产物/S4-2c-20261008/screenshots/`，Playwright + Electron、隔离库、`setTheme('light')`）：01 项目与规模、02 推演、03 推演（历史推演展开）、04 报告与实测、05 放大任务数据编辑器只读、06 录入中试实测弹窗。
- **受影响既有门**（逐一 exit 0）：放大类（`v63-q1-whatif-scaleup-ui`、`v63-q1-scaleup-risk-topology`、`v64-q1-scaleup-scope`、`v64-u567-ui`、`v68-s2-scaleup-strict`、`v57-s2e-access`、`v55-w5-scaleup-lifecycle`）、S4 全部六道（deduction-task 24、train-exclusion 26、outbound-two-process 12、safety-gate 12、ml-prior 9、license-guard 9）、页面拆分 / 可维护性 / UI 治理静态 / 可达性 / preload 分类 / step-up、i18n、design:lint、human:label-check、empty-catch、css:var-check、table:align-check、ipc:contract、ipc:new-handler-gate、docs-truth。旧测试**没有一条需要改断言**：旧渲染函数与旧 action 都原样保留，「不可达」的负断言放在新门 ⑥；`test/v55-e3-scaleup-experiment-static.js` 在改动前就失败（断言已退役的实验记录入口、未接入任何链），非本批引入。
- **整组验证（落盘退出码）**：`npm test` exit 0（通过 1175 / 失败 0 / 跳过 37）；完整 `env -u NODE_ENV npm run verify` **第二轮** exit 0（日志含三道新门通过行：三页签 12、值行只读 / 已归档口径 / 报告 11、端到端 8）；`npm run test:ui` exit 0（失败 0、警告 1 条 init-admin 环境性 console.error）。**第一轮 verify exit 1**：红在 `test:v68-z1-pg-button-census` 的「R4 全屏后没有重新适应视图（内容占画布 63%）」，与本批无关（工艺图谱视图适配的时序断言），该门单独复跑 exit 0（声明 121 · 触发 118 · 未覆盖 0），工作区未改动下整链重跑得 exit 0；第一轮同次 test:ui 亦 exit 0。

### S4-2c 复核（2026-10-08，Claude Opus 5.5；实现者 Claude Sonnet 5.5，非本人）

- **结论：通过（仓库轴）；S4-2 整项收口。** 实现提交 18f6c40。复跑：`npm run build` exit 0；`test:v68-s4-ui-three-tabs` 12/12、`test:v68-s4-report-readonly` 11/11、`test:v68-s4-e2e` 8/8；59 个变异反例全部在预期断言转红并还原；在干净工作区完整 `npm run verify` exit 0（日志含三道新门通过行），`npm run test:ui` exit 0（195.9 s，失败 0，警告 1 = init-admin 环境性 console.error，实现者轮次同样出现，非本批引入）。
- **核对**：值行只读覆盖面——对四张任务值表的全部写入方逐一 grep：仓储写入口与 `process:importSubgraph` 已加 `assertTaskValuesWritable`；未加守卫的只剩脱敏服务改 `is_external_send`（允许项）与 `fillTaskFromWindowStats`（只建新的普通任务），化验 / 模板 / 回填等补入口已由 S4-2a 守卫；六张亮色截图人工过目（三页签、就绪缺项、外推警示、中试实测对比、先验披露，未见字段编码外露）。
- **记账**：`test/v55-e3-scaleup-experiment-static.js` 在本批前即红（断言已退役的实验记录入口，未接入任何链），留待清理；任务详情未加「先验」专格，先验在「报告与实测」与推演列表展示，同源 `ml_prior_json`——接受。

### S3-4 · 驾驶舱「本厂数据引擎」只读卡；模型治理撤出导航；单机档隐藏职责授权（2026-10-08，Claude Sonnet 5.5，推理强度中；🔴 实现完毕，待 Claude Opus 复核，复核前不标 ✅）

- **改动**
  - **状态源**：新 `src/services/ml-engine-status-service.ts`（只读，不写库）把 `ml_engine_state` / `ml_engine_runs` / 注册表在岗模型 / 既有冷启动计数合成按工艺的状态。phase 判定顺序：该工艺有 RUNNING 运行 → `TRAINING`；注册表有 active 模型 → `QUALIFIED`（另有候选在影子期则 `candidate_in_shadow`）；否则取状态行（`ACCUMULATING` / `SHADOW` / `FAILED` / `RETIRED`；状态行写 QUALIFIED 但在岗模型已不在 → 按未开始，不虚报）；都没有 → `NOT_STARTED`。DTO **不带引擎自己的 `reason_text`**（里面有窗口号 / 字段编码，属审计口径），只带原因码、进度、在岗版本、上一轮结果、`engine_enabled`。新只读通道 `mlEngine:status`（`ipc/ml-readiness.ts`，登录 + `assertProcessScope`，无写通道），preload 暴露 `ml.engineStatus`。
  - **驾驶舱引擎卡**（`page-dashboard.js`）：`_fetchEngineStatus`（每工艺一次）、`window.dashEngineCardModel`（纯函数：phase → 标签 / 文案行）、`_engineCard`。**无按钮、无链接、无委托动作**；文案只按 phase 与原因码映射成人话（`_engineReasonText` 覆盖编排器写得出的全部失败 / 退回原因码，未知码一律说「原因已记入审计日志」而不回显编码）；七态：未开始（引擎会跑 / 本环境不跑引擎两句不同）、积累数据中（已有 N / M 条）、训练中、影子期验证中（已验证 x / y 条＋还差什么）、已上岗（引用哪个版本、几号起生效；有新候选在影子期要说）、已退回、上一轮未通过；另显示已配对样本与批次数、上一轮结果与时间。卡与图谱一行收进同一个网格子项 `#dashTopLines`，并给 `.dash-grid` 的 1fr 行加 72px 下限（`styles.css`）——装机截图实测出过：开工清单 + 图谱一行 + 引擎卡把前两行撑满时，第 3 行（72px 的 KPI 条）被压成 0 高度、盖在管道卡底下。
  - **模型治理撤出导航**：`index.html` 删侧栏项（页面容器、脚本、`app.js` 标题 / 副标题 / 渲染分发三处暂留，服务与 IPC 与 preload 原样保留）；站内其余通往它的入口一并撤掉：`app.js` 右下角训练提示条改回驾驶舱、驾驶舱「AI 引擎健康度」KPI 去跳转、风险行「建议复核近期数据」去链接、能力详情「补齐证据」按钮在目标是模型治理时不再渲染、冻结入口未加载的提示去掉「请切到模型治理页」。**放大推演导航未动。**
  - **单机档隐藏业务职责授权**：新只读通道 `settingsControl:getSecurityProfile`（登录即可读，用 fail-closed 的 `securityProfileForAuthorization`，读不到按受控档），preload 暴露 `settingsControl.getSecurityProfile`；`page-settings.js` 用户列表的「业务职责授权」按钮与生产范围弹层里指向它的指引在 `single_user` 下整块隐藏，`controlled` 仍显示；档位读不到 / 通道报错 / 返回异常 → 按受控档显示（与服务端同口径）。
  - **既有门按新入口集合改写（升级不刷掉）**：`test/domains/shell-navigation-ui.js`（侧栏 14→13 项、模型治理不得有入口、页面容器暂留；分组表与显示名表同步）；`test/v68-z1-ml-button-census.js`（新增在真实应用里断言「侧栏无入口 + 驾驶舱引擎卡渲染出来、卡内可点控件数为 0、不露内部标识」，之后仍经深链进入该页普查其余动作）；`test/v65-r7-r10-ui.js`（深链前先断言侧栏无入口；驾驶舱最终态断言引擎卡存在且无可点控件）；`test/rb-auth-navigation.js`（侧栏导航项下限 15→14，verify 第 1 轮抓到）。
  - 其余：`en.js` 44 条新文案；`package.json` 新 `test:v68-s3-4-engine-card`（接 `test:quality-gates-v68` 链尾，未动 `verify:body`）；`npm run ipc:reference` 重生成 IPC 参考三份。
- **门** `test:v68-s3-4-engine-card`（Electron，隔离库；28 项）：① 状态源七态判定 + 状态源不外带 reason_text；② 卡片文案与状态源一致（进度数字跟状态源走、版本与生效时间、退回 / 未通过的人话原因）；③ 卡片无按钮 / 无内部标识、未知原因码不回显、工艺名转义、**原因码映射表覆盖编排器源码里写得出的全部原因码**（新增原因码而卡片不会说人话 → 红）；④ 只有一条 `mlEngine:status` 读通道、带登录与范围校验、preload 只暴露读、状态服务源码无写库；⑤ 侧栏无模型治理入口 + 渲染层逐行去注释扫描（允许项显式列出，其余任何位置引用即红）+ 驾驶舱 KPI / 风险行 / 能力详情不指向它（反向：指向别页的按钮不受影响）；⑥ 只撤导航不删后端（IPC / preload / 页面渲染入口 / 服务可调用）；⑦ `_loadDashboard` 真把卡渲染进首屏且收进 `dashTopLines`，读不到状态源则整张卡不出现；⑧ 单机档隐藏、受控档两行都显示、读不到档位（抛错 / ok:false / 空数据 / null）一律显示；⑨ 档位通道只读、要求登录、fail-closed。
- **反例（变异，33 个）**（`取证/运行产物/S3-4-20261008/counterexamples/`，执行器 `counterexample-runner.js.txt`：改源码 →（门读 dist 的 TS 变异）编译 → 跑门 → 记录红在哪条 → 逐字节还原并重新编译；每例源文件与 dist sha256 均回到原值，终态 `ALL_COUNTEREXAMPLES_RED_AND_RESTORED`，摘要 `run-summary.log`）：01 不看 RUNNING → 红 ① 训练中；02 不看在岗模型 → ① 已上岗；03 信状态行 QUALIFIED → ① 退回；04 丢进度 → ① 积累中 / 影子期；05 状态源外带 reason_text → ① 不外带；06 无在岗也标新版本影子 → ① 影子期；07 `engine_enabled` 写死 → ① / ② 未开始；08 状态通道不校验范围 / 09 多一条写通道 / 10 preload 通道名对不上 → ④；11 删后端冷启动通道 → ⑥；12 档位通道改用 fail-open 的 `currentSecurityProfile` / 13 档位通道不要求登录 → ⑨；14 卡长按钮 → ③ 七态；15 未知原因码回显 → ③；16 已上岗不说版本 / 17 进度写死 / 18 忽略 `engine_enabled` / 19 退回不说原因 → ②；20 映射表缺一个原因码 → ③ 映射表；21 侧栏又有入口 → ⑤ 侧栏；22 训练提示条跳模型治理 / 23 风险行链接回来 / 24 KPI 指回来 → ⑤ 站内跳转；25 能力详情守卫去掉 → ⑤ 驾驶舱；26 卡不在网格里 / 33 卡不进 `dashTopLines` / 27 不拉状态源 → ⑦；28 单机档仍显示 / 29 受控档也隐藏 / 30 读不到档位按单机隐藏 / 31 弹层指引没隐藏 / 32 按钮没随单机档隐藏 → ⑧。**如实**：05 的首次尝试因变异代码本身类型不合法（TS2353）tsc 失败，执行器 finally 已还原并重编译，修正变异后从 05 续跑（`run-summary.log` 两段）。
- **验证**（`env -u NODE_ENV`）：`npm run build` exit 0；新门 28/28；`npm test` exit 0（1175 通过 / 0 失败 / 37 跳过）；`test:v68-z1-ml-button-census` exit 0（声明 45 · 触发 34 · 排除 11 · 未覆盖 0，含新增的引擎卡与侧栏断言）；`test:v65-r7-r10-ui` exit 0（见下「如实」）；受影响既有门 `test:v63-q1-shell-navigation-ui`、`test:v68-s3-7-graph-readiness-line`、`test:v68-s2-ml-research-entry`、`test:v68-single-user-duty`、`test:v57-p14-action-delegation`、`test:v68-z1-renderer-class-coverage`、`test:v68-z1-test-script-wiring`、`ipc:contract`、`ipc:new-handler-gate`、`i18n:check`、`design:lint`、`human:label-check`、`lint:empty-catch`、`renderer:check`、`test:docs-truth` 均 exit 0。**完整 `npm run verify` exit 0（第 3 轮；日志含 `v68-s3-4-engine-card: 28 通过，0 失败`、`TC68-ML-CENSUS` 通过、主回归 1175 / 0 / 37）；`npm run test:ui` exit 0（失败 0、警告 0，153 s）**（收据 `取证/运行产物/S3-4-20261008/gate-receipts.txt`）。verify 跑了三轮：**第 1 轮 exit 1**——`test/rb-auth-navigation.js` 断言侧栏 nav-item ≥ 15，撤模型治理后恰为 14，是本批漏扫的既有门（先前 grep 只查了 `page-ml-monitor` 与 nav 计数写法 `.length ===`，没查 `>=`），已改为 ≥ 14 并注明由来；**第 2 轮 exit 3**——`test:v63-s3-candidate-governance` 已打印通过后进程在 Electron 退出期崩溃（`PostQueuedCompletionStatus` libuv 句柄错误），与本批无关，原样重跑；**第 3 轮 exit 0**。
- **如实 / 观察**
  1. `test:v65-r7-r10-ui` 无 npm 脚本、需要交付库：`test:v65-r6-field-artifact` 在本机不开 `COGNIG_ECONOMICS` 时 seed-factory 于 R23 失败（既有，S3-6 记录已登记），开启后 R26 退化面扫描 RED（既有）但**交付库已生成**，用它（`E:\CogniG-scratch\s3-4-20261008\r6b-artifact`，用后可删）跑 `test:v65-r7-r10-ui`：**五次里两次在登录表单等待上超时（一次首登、一次二登，均在 60 s 的 `waitForFunction`），三次 exit 0**，超时与本批改动无关（登录发生在引擎卡渲染之前；单独起应用手动走一遍登录正常），已如实记为偶发、未处理；最后一次 exit 0 的截图确认引擎卡与 KPI 条版面正常。
  2. **受控档的人工模型治理现在没有入口**：R28-Q6 写「受控档保留人工模型治理、不启动数据引擎」，而方案 §6 S3-4 要求整页撤出导航（不分档位）。本批照方案撤，结果是受控档下 `controlled` 的人工注册 / 验证 / 激活 / 门槛冻结页没有任何用户入口（页面与后端仍在，`mlFreezeThresholds` 等仍随脚本加载）。是否为受控档保留一个入口（例如仅受控档在设置页挂入口）——**请 Opus 裁定**；本批未自行加。
  3. 驾驶舱 `.dash-grid` 的 `grid-template-rows` 按「四个并列子项」设计，S1-6 开工清单与 S3-7 图谱一行加进来后行模板早已与子项错位；本批只做了两处止血（卡与图谱一行合装一个子项、1fr 行 72px 下限），**整体收拢仍归 S5-1**。
  4. `ml_engine_state.reason_text` 与 `ml_engine_runs.reason_text` 是审计口径（含窗口号 / 字段编码），本批的卡不使用它；将来要在驾驶舱给更细的「还差什么」，应在编排器侧增加结构化字段而不是回显文本。
  5. `test/smoke-actions.js` 里 `page-ml-monitor` 的页签切换冒烟动作随侧栏入口撤出不再被 `test:ui` 的导航遍历扫到（`ui-smoke` 仍有一处经 `switchPage` 深链的可达性检查，通过）；该条目现为死条目，留给后续版本删页时一并清理，未擅自改。
  6. 引擎卡里的「已上岗」判据取注册表 active 行，不要求该模型是引擎训练的——人工上岗的模型同样显示「已上岗」，与「分析按在岗模型引用」的事实一致。
- **未完成 / 边界**：仓库轴；未做装机态真机取证；未提交。

### S3-4 复核第一轮修复（2026-10-09，Claude Sonnet 5.5；行保持 🔄，待 Opus 再复核）

- **复核裁定（登记为 R29 下的复核裁定）**：复核点 1（受控档的模型治理入口）——R28-Q6 规定受控档不跑编排器，模型上岗只能靠人工模型治理，不分档位撤入口会让受控档的 ML 成为死层。裁定：单机档撤出导航（与首版一致）；**受控档保留「模型治理」导航项**；档位读不到按受控档处理（显示），与 page-settings 职责授权同口径 fail-closed；驾驶舱引擎卡在受控档如实说明并给一个跳转按钮，单机档的卡保持无按钮。复核其余各点接受。
- **改动**
  - `index.html`：保留模型治理 nav-item，挂 `data-profile-gate="controlled"`，默认 `display:none`。
  - `app.js`：`window.__securityProfile` 档位缓存（`null`＝读不到）；`isNavItemProfileVisible` 并入 `applyRoleVisibility` 的既有显隐循环（`roleVisible && sandboxVisible && isNavItemProfileVisible(item)`，档位放行不越过角色闸；空分组标题逻辑沿用）；`_refreshLicenseStatus`（登录 / 启动 / 许可变化后统一刷新入口）里先拉 `settingsControl.getSecurityProfile` 再套显隐。右下角训练提示条：单机档回驾驶舱，其余（含读不到）去模型治理。
  - 状态源 / IPC：`EngineStatus` 增 `security_profile`（未传按受控档），`mlEngine:status` 带 `securityProfileForAuthorization()`（fail-closed）。
  - 驾驶舱引擎卡：受控档每个工艺的卡说「受控档不自动训练，模型由管理员在『模型治理』里人工治理」，整张卡**有且只有一个**「打开模型治理」按钮（`dash.openModelGovernance`，委托动作）；单机档的卡零按钮；卡片拿不到档位字段按受控档。
  - **其余跳转恢复与否（一致性判断）**：训练提示条——**恢复**（受控档有入口，点它去模型治理 → 服务状态页签；单机档回驾驶舱）；能力详情「补齐证据」按钮——**恢复**（仅目标是模型治理且非单机档时渲染；这正是受控档补齐证据的去处）；驾驶舱「AI 引擎健康度」KPI 与风险行「建议复核近期数据」——**不恢复**（这两处原本就是装饰性链接，引擎卡上的按钮已是受控档的统一入口）。
  - `en.js` 增 2 条文案。
- **既有门改写（档位断言，不放宽成「≥ 某值」）**：`test/domains/shell-navigation-ui.js`（侧栏恢复 14 项含模型治理，另断言它必须带 `data-profile-gate="controlled"` + 默认隐藏）、`test/rb-auth-navigation.js`（nav 下限还原为 ≥ 15；`applyRoleVisibility` 正则改守新表达式）、`test/v68-z1-ml-button-census.js`（真实应用里实读档位＝单机档，断言单机档模型治理不可见、受控档可见、读不到档位也可见）、`test/v65-r7-r10-ui.js`（单机档默认档下模型治理不可见）。测试实例默认档位先查清：`app_settings.security_profile` 缺行 → 解析器返回 `single_user`；`securityProfileForAuthorization()` 仅在解析器抛错时回落 `controlled`。
- **门**（`test:v68-s3-4-engine-card` 28→32 项）：⑤ 新增三态——单机档侧栏无入口、受控档有入口且可达（操作员仍被角色闸挡住）、档位读不到（抛错 / ok:false / 空数据 / 未知值 / null）一律显示，**跑的是真实 `app.js` 的显隐函数与 `_refreshLicenseStatus` 切片**；③ 新增受控档引擎卡（文案、有且仅有一个按钮且委托动作已注册、已上岗的卡也说明、单机档零按钮、档位缺省按受控档）；④ 状态通道必须带 fail-closed 档位；⑤ 能力详情在受控档照给跳转、单机档不给。
- **反例（变异，45 个，含原 33 个全量重跑）**（`取证/运行产物/S3-4-20261008/counterexamples/`，终态 `ALL_COUNTEREXAMPLES_RED_AND_RESTORED`，源文件与 dist sha256 全部还原）：原 21（侧栏项去掉档位门）/ 22（提示条无条件跳）/ 25（能力详情守卫）按新实现改写锚点；新增 34 能力详情守卫不分档位 → 红 ⑤ 驾驶舱 / 站内跳转；**35 受控档也隐藏 → 红 ⑤ 受控档；36 单机档也显示 → 红 ⑤ 单机档；37 读不到档位时隐藏 → 红 ⑤ 档位读不到**；38 登录后不拉档位 → 红 ⑤ 单机档；39 档位放行压过角色闸 → 红 ⑤ 受控档（操作员）；40 受控档卡无按钮 / 41 单机档卡有按钮 / 42 卡片档位缺省按单机 / 43 状态源缺省按单机 / 45 受控档已上岗卡不说明 → 红 ③；44 状态通道不带档位 → 红 ④。
- **验证**（`env -u NODE_ENV`）：`build` exit 0；新门 32/32；受影响门 `test:v63-q1-shell-navigation-ui`、`test:remediation-auth-a11y`（rb-auth-navigation）、`test:v68-s3-7-graph-readiness-line`、`test:v68-s2-ml-research-entry`、`test:v68-single-user-duty`、`test:v57-p14-action-delegation`、`test:v63-r2-preload-classification`、`test:v64-b1-preload-stepup`、`test:ipc-contract`、`ipc:contract`、`ipc:new-handler-gate`、`i18n:check`、`design:lint`、`human:label-check`、`lint:empty-catch`、`renderer:check`、`test:v68-z1-renderer-class-coverage`、`test:v68-z1-test-script-wiring` exit 0；`npm test` exit 0（1175 / 0 / 37）；census 与 r7-r10 的新档位断言由完整 verify（census）与下面的补跑确认，结果见本节末「补记」。临时交付库 `r6b-artifact` 与 `r6-artifact` 已删除。
- **补记（完整门）**：`npm run verify` **exit 0**（一轮即过；日志含 `v68-s3-4-engine-card: 32 通过，0 失败`、`TC68-ML-CENSUS` 通过，census 含新增的三态档位断言）；`npm run test:ui` **exit 0**（失败 0、警告 0，151.7 s）；`test:v65-r7-r10-ui`（临时交付库）exit 0，单机档默认档下模型治理不可见的新断言通过。启动 verify 时工作区有未提交改动，未被自动提交打断（HEAD 仍为 `2d3e1d2`）。

### S3-4 复核（2026-10-09，Claude Opus 5.5；实现者 Claude Sonnet 5.5，非本人）

- **结论：通过（仓库轴）。** 实现提交 63773d0。
- **第一轮裁定（R29 下的复核裁定）**：方案 §6 S3-4 要求「模型治理」整页撤出导航，但 R28-Q6 规定受控档不跑编排器——受控档的模型上岗只能经人工模型治理，不分档位撤入口会使受控档 ML 成为死层。裁定：单机档撤出导航；受控档保留入口；档位读不到按受控档显示（与职责授权同口径 fail-closed）；引擎卡在受控档说明「不自动训练，由管理员在模型治理里人工治理」并给跳转，单机档卡无按钮。实现以 `data-profile-gate="controlled"` 并入既有 `applyRoleVisibility` 显隐机制。
- **复跑**：`npm run build` exit 0；`test:v68-s3-4-engine-card` 32/32；45 个变异反例（含三态档位 35–45）全部在预期断言转红并还原；干净工作区完整 `npm run verify` exit 0（日志含新门通过行），`npm run test:ui` exit 0（154.5 s，失败 0、警告 0）。
- **记账**：`.dash-grid` 行模板与子项数错位（引擎卡与图谱一行收进 `#dashTopLines` 止血）→ S5-1 驾驶舱收拢时整体处理；`test/smoke-actions.js` 中 `page-ml-monitor` 条目在单机档下成为死条目 → 随后续删页清理；`test:v65-r7-r10-ui` 在临时交付库上偶发登录表单等待超时（5 次 2 次）——既有现象，记入 H11 观察范围。


### S5-1 · 驾驶舱收拢（R25）（2026-10-09，Claude Sonnet 5.5，推理强度低；实现完毕，待 Claude Opus 复核，复核前不标 ✅）

- **改动**（只移除 / 移动前端入口，后端服务、IPC、preload 一个未删）
  - **驾驶舱全局场景只剩四块**（`page-dashboard.js`）：开工清单（S1-6，原样）、**待办**（新块）、本厂数据引擎只读卡（并入能力进度）、图谱一行就绪（S3-7，原样）。四块都是 `.dash-block`，带 `data-dash-block` 身份；`_loadDashboard` 的主拉取表按名取值只剩 9 项（任务 / 待决策 / 待反馈 / 导入例外 / 草稿规则 / 分析发现 / 开工状态 / 图谱就绪 / 引擎状态）。
  - **待办块**：四类各一行，行上带数量与直达按钮——待专家人工决策（任务状态集 `result_generated, awaiting_expert_decision` → 决策中心）、待填报执行反馈（`decision_finalized, awaiting_feedback` → 反馈中心）、**导入例外**（未处理且阻断 / 严重的质量例外，与「处理质量例外」抽屉默认筛选同口径；按钮直接打开该抽屉；只有管理员能处理，操作员视图不出这一行；上限 500，达到上限数字后加「+」）、待确认草稿规则（`rule.countDraftRules` → 规则中心）；读不到的行说「暂不可用」而不是 0。标题行带原指标条留下的「在办任务 N · 本周新建 M」。下方并入原「分析发现汇聚」：三类计数（物理拦截 / 验证存疑 / 待决策）+ 最近几条未处理发现（已确认 / 已静默的不列），每条可「前往决策」「确认」（`attention.setAck`，确认后刷新角标与驾驶舱）。纯函数 `window.dashTodoModel` 给门直接断言。
  - **指标条整条撤出**：ML 健康度、漂移（新颖度）告警、差分隐私预算连同其取数（`ml.health` / `ml.driftStatus` / `audit.getDpBudget` / `lineage.getModeStats`）一并去掉；同时撤出流程管道、工艺一张图（及其 `graph.listNodes / listEdges / econ.equipmentLoss` 取数）、知识底座迷你卡与五行资产抽屉（及 `corpus / sample / graph.getStats / dict / rule` 五次取数）、四域迷你卡与全局场景的 `dashboard.sceneSummary`（场景页签与域场景视图不动）。首屏 IPC 从 17 次降到 9 次，且每一次都有出口。
  - **引擎卡并入能力进度**：卡内多一段「能力进度」（生产就绪 N / 8、技术可运行 M / 8，异步填入 `#dashCapMini`，只显示数字与人话，不露编码）。**单机档只读**（卡内仍零按钮 / 零委托动作）；**受控档**整段可点，打开原「能力就绪度」详情抽屉（「预声明门槛」「补齐证据」是受控档人工治理的入口，所以抽屉仍可达，没有变成死代码）。操作员视图不出能力进度。S3-4 的档位逻辑与「受控档有且只有一个『打开模型治理』按钮」未动。
  - **顶栏角标保留，点击回驾驶舱待办**：`idx.openAttention` → `window.dashOpenTodo`（回全局场景、切到驾驶舱、待办块渲染后定位并聚焦一次，之后的普通刷新不再抢滚动）。原角标弹窗（`openAttentionPopup`、`attn.closeModal / openCenter / popupGoto`）已删；**「分析发现汇聚」页没有任何入口了**（路由表 / 页面容器 / 脚本标签 / 渲染分发暂留，与 S3-4 对模型治理页同一口径：只撤入口、不删页面与后端）。
  - **版面理顺**：`.dash-grid` 不再有按子项数写死的行模板，S3-4 的 `dashTopLines` 合装与 `minmax(72px, 1fr)` 止血已撤；开工清单通栏、待办与引擎卡并排、图谱一行通栏，无跨行块（试过「待办纵跨两行」，右列会被撑出空档，已弃）；引擎卡不出现时待办独占整行（`:has` 兄弟判断）；< 1000px 单列。旧版面样式（指标条 / 管道 / 双栏 / 知识资产行 / 路由条）一并删除。
  - 其余：`en.js` 4 条新文案；`package.json` 新 `test:v68-s5-1-dashboard`（接 `test:quality-gates-v68` 链尾，该脚本 2.1 K 字符，远低于 8000 上限）。
- **既有门按新入口图升级（不刷掉）**
  - `test:v68-s3-4-engine-card`：⑤ 原先靠 `_kpiStrip` / `_riskCard` 断言「不指向模型治理」，两个函数已随首页收拢删除，改守「函数已不存在」+ 能力详情守卫原断言不变；⑦ 原断言「引擎卡须收进 `dashTopLines` 容器」（止血的产物），改守「引擎卡是带 `data-dash-block="engine"` 的并列块、止血容器已撤」。32/32。
  - `test:v67-j70-dashboard-data-consumed`：① 两条能力判据（每项拉取都有出口、渲染函数无空形参）原样保留，解析下限 10→8；② ③ 原守「知识底座五行统计有可达入口」，入口按 R25 撤出后改守「入口、渲染函数、缓存与那五次 IPC 拉取一并撤掉，不留『函数删了拉取还在』」。8/8。
  - 无需改动、复跑通过：`test:v67-j64-capability-card-reachable`（`_capabilityMiniContent` 与 `dash.openCapabilityDetail` 仍在）、`test:v67-j69-capability-freeze-coverage`、`test:v61-m1-capability-gate-contract`、`test:v61-m3-ml-readiness`、`test:v65-e1-econ-offline`、`test:v68-s1-onboarding-steps`、`test:v68-s3-7-graph-readiness-line`、`test:v57-p14-action-delegation`、`test:v64-b4-attention-bulk`、`test:v63-q1-dashboard-diagnostics`、`test:v63-q1-shell-navigation-ui`、`test:v63-q1-presentation-safety-regression`、`test:v68-z1-renderer-class-coverage`、`test:v68-s2-flow-guide`、`test:v67-i1-selected-state`、`test:v67-j38-registration-reach`、`test:v67-j51-drawer-footer`、`test:v68-z1-ml-button-census`（真实应用：单机档引擎卡可点控件数仍为 0）、`test:v68-z1-pg-button-census`、`test:v68-s2-ml-research-entry`、`test:v68-s2-import-entry`、`i18n:check`、`design:lint`（驾驶舱页违规 10→3，各类别未上升）、`human:label-check`、`lint:inline-handler`、`lint:empty-catch`、`test:v68-z1-test-script-wiring`、`test:docs-truth`。`test:v63-r2-reachability` 守的是决策流水线 UI 旅程，不含驾驶舱 / 汇聚页入口，无需升级断言。
- **门** `test:v68-s5-1-dashboard`（Electron，隔离库；22 项）：① 四块齐全且只有四块（网格直接子项逐个核对身份与顺序；开工清单完成 / 操作员视图自隐藏；缺数据的块消失不占位；旧块容器一个都不渲染）；② 待办四类各有夹具计数一致（夹具 3 / 2 / 5 / 4；按钮上的数字与跳转目标；数字来源——任务状态集 / 草稿规则通道 / 质量例外查询参数；**导入例外用真实库对账**：5 条未处理阻断 / 严重 + 已处理 / 轻微 / 提示干扰项，走真实 `listQualityEvents`；操作员无导入例外行；读不到说「暂不可用」；分析发现并入、转义、动作）；③ 被撤的指标与入口不可达（文案、IPC 调用集、函数与动作已删、汇聚页除路由表 / 容器 / 脚本标签外零入口、后端通道仍在）；④ 角标跳转（角标按钮保留、点击回全局场景并定位一次）；⑤ 能力进度并入引擎卡（单机只读 / 受控可点且只有一个按钮 / 操作员不出 / 不露编码）；⑥ 版面（无行模板、无 72px 止血、无跨行块、四块均有版面规则、窄窗单列）；⑦ **门自检**（块解析器对多一块 / 少一块 / 缺身份 / 顺序错给出异常）；⑧ 收据（亮色 PNG、44 份反例收据均红在预期断言并逐字节还原）。
- **反例（变异，44 个）**（`取证/运行产物/S5-1-20261009/counterexamples/`，执行器 `counterexample-runner.js.txt`：改源码 → 跑新门 → 记录红在哪条 → 逐字节还原 → 校验 sha256；本批变异的全是渲染层 / 静态文件 / 门本身，唯一的 TS 变异（preload）不影响 dist，dist sha 同样记录且不变；终态 `ALL_COUNTEREXAMPLES_RED_AND_RESTORED`，摘要 `counterexample-results.jsonl`）：01 复活旧指标条 → 红 ① 首屏 / 无别的块；02–04 待办 / 引擎 / 图谱块缺失 → ① 首屏；05 操作员也出开工清单 → ① 开工清单；06 待办无身份标记 → ① 首屏；07 引擎卡无状态也占位 → ① 缺数据 / ⑤ 原约束；08 待决策用了待反馈的数 → ② 待办四类；09 导入例外把轻微也数进去 / 10 数已处理的 → ② 来源 / ② 真实库对账；11 操作员见导入例外 → ② 操作员；12 读不到画成 0 → ② 读不到；13 草稿规则跳错页 → ② 待办四类；14 待反馈少一个状态 → ② 待办四类 / 来源；15 发现列出已确认已静默 → ② 分析发现；16 任务名不转义 → ② 分析发现；17 确认写成静默 / 18 确认后角标不刷新 / 19 导入例外不开抽屉 / 20 前往决策丢任务定位 → ② 分析发现的动作；21 ML 健康度取数复活 / 22 四域摘要取数复活 / 23 「AI 引擎健康度」文案复活 → ③ 指标条；24 管道函数残留 / 25 指标条动作残留 → ③ 被撤块；26 角标又通往汇聚页 → ③ 独立汇聚页 / ④ 角标；27 弹窗动作复活 → ③ 汇聚页；28 后端 preload 通道改名 → ③ 不删后端（**这条第一次跑没红**：门用 `includes` 子串匹配，`bulkAckX` 仍含 `bulkAck`——恒真断言，已改成按「键名:」精确匹配后重跑转红）；29 角标指向别的动作 / 30 角标刷新函数被删 / 31 角标点击不回全局场景 / 32 定位标记不清除 / 33 角标不切页 → ④；34 单机档能力进度可点 → ⑤ 并入；35 受控档能力进度不可点 → ⑤ 受控档；36 能力进度槽位缺失 / 37 露字段编码 / 39 操作员出能力进度 → ⑤ 并入；38 引擎名不转义 → ⑤ 原约束；40 行模板与 72px 复活 / 41 引擎块无版面规则 / 42 窄窗不单列 / 44 又出现跨行块 → ⑥；43 块解析器数错层级 → ① 首屏与 ⑦ 门自检同时转红。
- **亮色截图**（`取证/运行产物/S5-1-20261009/screenshots/`，脚本 `screenshot-script.js.txt`：Playwright + Electron、隔离 userData、亮色主题、经主进程当前库插入最小夹具——6 个任务、2 条未决策建议、5 条阻断 / 严重质量例外）：`dashboard-light-1440x900.png`、`dashboard-light-1440x1250-full.png`（四块全貌）、`dashboard-light-1000x900.png`（窄窗）、`dashboard-light-after-badge-click.png`（从任务中心点角标回到驾驶舱待办，待办块获得焦点）。人工过目：四块齐全，待办三个数字 3 / 2 / 5 与夹具一致，未见字段编码，无重叠。
- **验证**（`env -u NODE_ENV`，只认自己写盘的退出码）：`npm run build` exit 0；新门 22/22；44 个变异反例全部在预期断言转红并还原（终态 `ALL_COUNTEREXAMPLES_RED_AND_RESTORED`）；受影响既有门（见上列）全部 exit 0（`test:v68-s3-4-engine-card` 32/32、`test:v67-j70-dashboard-data-consumed` 8/8、`test:v67-j64`、`test:v67-j69`、census 两道、`i18n:check`、`design:lint`、`human:label-check`、`test:docs-truth` 等；`test:v67-j51-drawer-footer` 3/3）；`npm test` exit 0（1175 通过 / 0 失败 / 37 跳过；第一次跑抓到 ACT01「同一标签内不得出现多个 gwAction」——待办按钮的三元写法被静态普查计为两个，改成单次调用后复跑通过，反例收据随之重跑）。**按负责人 2026-10-09 调整，本项不跑完整 `npm run verify` 与 `npm run test:ui`，统一放到所有开发项完成后跑一次**（中途启动过一次 verify，已在收到调整后终止，无结论，不计入）。
- **如实 / 观察**
  1. **分析发现汇聚页的批量确认 / 静默 / 认领不再有界面入口**：待办块里只给「前往决策」与逐条「确认」；原页的「一键确认当前筛选 / 仅确认本页 / 静默 / 认领」随页面一起不可达（服务端 `attention:bulkAck` 等通道与页面代码都在）。方案 §8 只要求「保留角标、点击跳驾驶舱待办、汇聚页不再作为入口」，没有说要在待办里重做批量处置，本批没有擅自加；若要保留，请 Opus 裁定（建议只在待办标题行加一个「全部确认」）。
  2. 汇聚页已无入口却仍随包加载（页面脚本约 17 K）——与 S3-4 的模型治理页同口径「暂留」；真要删页留给后续版本，一并清 `test/domains` 与 `page-attention-center` 相关门。
  3. 「导入例外」的统计口径取抽屉默认筛选（阻断 + 严重），不是全部未处理例外——轻微 / 提示不影响训练准入，不进待办；上限 500 条时显示「N+」。
  4. 去掉的指标里，「漂移（新颖度）告警」原本是风险行上唯一的数据质量提示；驾驶舱现在不再给它位置（模型相关状态收口到引擎卡的人话）。如要在待办里保留，需要先确认它对单机档用户有什么可采取的动作（方案 §8 未列入待办四类）。
  5. `test:v65-r7-r10-ui`（无 npm 脚本、需交付库）本批未跑：它对驾驶舱的断言（有主网格、无骨架、引擎卡存在且无可点控件）对图谱插槽 / 能力迷你卡都是判空写法，不受影响，但没有实跑证据，留给复核方有交付库时补跑。
  6. 验证期间工作区有未提交改动（含新增文件）；HEAD 在整个过程中保持 `ce7a415`，未被自动提交打断。
- **未完成 / 边界**：仓库轴；未做装机态真机取证；未提交。

### S5-1 复核（2026-10-09，Claude Opus 5.5；实现者 Claude Sonnet 5.5，非本人）

- **结论：通过，待统一完整门**（2026-10-09 负责人改为全部开发项完成后统一跑反例批量复跑、npm test、完整 verify、test:ui；见 R29 后续约定）。复跑：`npm run build` exit 0、`test:v68-s5-1-dashboard` 22/22；四块全貌亮色截图人工过目（开工清单 / 待办四类与夹具计数一致 / 引擎卡并入能力进度 / 图谱一行），网格止血已撤。
- **裁定**：① 汇聚页撤入口后批量处置（全部确认 / 静默 / 认领）只剩逐条确认——在待办「分析发现」处补「全部确认」（复用既有批量 IPC，带确认弹窗），并入 **S5-3**；② 漂移（新颖度）指标撤出驾驶舱属方案 §8 明文要求，接受，新颖度告警若形成分析发现仍经待办呈现；③ 导入例外口径「未处理且阻断 / 严重、上限 500 显示 N+」接受；④ 汇聚页脚本仍随包加载、`test:v65-r7-r10-ui` 本批未实跑——统一门处理。

### S5-2 · 系统设置与保密审计分组（R25）（2026-10-09，Claude Sonnet 5.5，推理强度低；实现完毕，待 Claude Opus 复核，完整 verify 待统一门，复核前不标 ✅）

- **改动**（只动前端入口，后端服务 / IPC / preload 一个未删）
  - **系统设置六组**（`page-settings.js` `_settingsNavGroups`，页签 key 一个未丢）：许可证与账户（许可证 / 安全与通知 / 外观与语言 / 用户管理[管理员]）、大模型与路由（模型配置 / 混合推理策略 / ML 引擎打包）、数据与备份（存储维护 / 数据备份 / 工厂日历 / 报告水印）、沙盘培训（训练沙箱[管理员] / 演示数据，演示数据安装入口由数据组移入）、数据与支持（语料导出 / 版本与安装 / 系统体检）、危险操作（最底部，仅管理员）。分组内无可见项时整组不显示。
  - **危险操作默认折叠**：页签内只有标题与「展开」按钮，超级开发者密码与一键清库按钮展开后才渲染；每次从别的页签再进入都复位为折叠（`_dangerZoneExpanded`，`switchSettingsTab` 复位）。
  - **语料导出**：新页签「数据与支持 → 语料导出」，单个「导出语料」按钮 → 弹层（最低质量分 + 导出指令微调样本 / 导出优劣偏好对），按钮复用原 `_exportCorpusSFTWithMinScore / DPOWithMinScore` → `corpus.exportSFT / exportDPO`，不另起服务。混合推理策略页里原「查看语料统计」跳转与 `settings.goToCorpusStats` 一并撤掉。
  - **保密与审计两组**（`page-audit-center.js` `AUDIT_TAB_GROUPS`）：「记录」（审计日志、合规报告）、「外发与知识配置」（脱敏规则、字段分级矩阵、隐私与外发治理、策略模板、提示词模板、本地知识库）；原「高级」折叠开关撤销；「反哺语料」页签与渲染分支撤下，旧状态里的 corpus 页签回落到脱敏规则。语料照常后台积累。
  - `en.js` 新增 12 条词条；`package.json` 新 `test:v68-s5-2-settings-groups`（接 `test:quality-gates-v68` 链尾）。
- **门** `test:v68-s5-2-settings-groups`（node + vm 夹具，18 项）：六组归属逐项、演示数据归沙盘、危险操作最底部且默认折叠 / 展开 / 重入复位、非管理员不出管理员项且无空组、每个导航项有渲染分支、审计两组与页签、反哺语料页不可达、后端通道仍在、导出按钮单个可用且点导出最终调 `corpus.exportSFT / exportDPO` 并带阈值、英文词条、收据。
- **反例**：28 个变异（`取证/运行产物/S5-2-20261009/counterexamples/`，执行器 `counterexample-runner.js.txt`），全部在预期断言转红并逐字节还原（终态 `ALL_COUNTEREXAMPLES_RED_AND_RESTORED`；preload 变异同时记录 dist sha 不变）。
- **亮色截图**（`screenshots/`，脚本 `screenshot-script.js.txt`，隔离 userData）：设置六组导航、语料导出页与弹层、危险操作折叠 / 展开、审计两组页签（脱敏规则 / 审计日志）。
- **验证**（`env -u NODE_ENV`）：`npm run build` exit 0；新门 18/18；受影响既有门全部 exit 0：`i18n:check`、`design:lint`、`lint:empty-catch`、`human:label-check`、`lint:inline-handler`、`keyboard:census`、`test:v57-p14-action-delegation`、`test:v67-j38-registration-reach`、`test:v67-j42-batch-dropdown`、`test:v57-a2-audit-slice`、`test:v64-r7-errfield`、`test:v68-s2-sandbox-entry-copy`、`test:v67-a1-token-evidence`、`test:v67-k5-idle-lock`、`test:v67-k6-setting-domain`、`test:v67-j37-governance-grant`、`test:v68-s3-4-engine-card`、`test:v64-a2-data-location`、`test:v68-s1-graph-humanize`、`test:v57-s3-admin`、`test:v68-z1-pg-button-census`、`test:v67-i1-selected-state`（跑完已 git checkout 还原 V6.7 I1 取证文件）。按负责人收口调整，本项未跑 npm test / 完整 verify / test:ui。
- **如实 / 观察**
  1. 方案「保密与审计」两组的清单里没有「隐私与外发治理」（重识别检查、每日外发额度、泄漏哨兵），为不让功能失去入口，归入「外发与知识配置」组——请复核确认。
  2. 设置页其余页签（外观 / 水印 / 版本 / 体检 / 工厂日历）方案未点名，归入：外观→许可证与账户，水印 / 工厂日历→数据与备份，版本 / 体检→数据与支持。
  3. 「危险操作」折叠做在页签内容区（保持最底部的导航组）；`_CLEAR_SECTIONS` 里的「反哺语料」清除项属后端能力，未动。
  4. page-audit-center.js 里反哺语料的统计 / 列表 / 详情等函数已无页面入口，暂留（导出函数仍被复用，且避免牵动 design-lint / 空 catch 基线）；真要删留给后续。
  5. **S0-3 待裁定 ④（DPO 语料 `desens_state` 标签与导出边界）本批未动**，仍待评审；导出弹层只复用原行为。
  6. 本机 `sed -i` 会吞 CRLF，本批改文件一律用 node 脚本；已核对 list.md / page-settings.js / page-audit-center.js / en.js 仍是 CRLF。
- **未完成 / 边界**：仓库轴；完整 verify 与 test:ui 待统一门；未提交。

### S5-2 复核（2026-10-09，Claude Opus 5.5；实现者 Claude Sonnet 5.5，非本人）

- **结论：通过，待统一完整门。** 复跑：`npm run build` exit 0、`test:v68-s5-2-settings-groups` 18/18；七张亮色截图过目（设置六组、危险操作默认折叠、语料导出弹层；审计两组）。
- **裁定**：① 「隐私与外发治理」归入「外发与知识配置」——同意；② 方案未点名页签的归组（外观与语言→许可证与账户；报告水印、工厂日历→数据与备份；版本与安装、系统体检→数据与支持）——同意；③ 危险操作折叠在内容区、导航组置底——同意；④ 反哺语料统计 / 列表 / 详情函数无入口暂留——随后续删页清理；⑤ S0-3 待裁定 ④（DPO 语料 desens_state 与导出边界）仍待评审，不在本项。
- **移交 S5-3**：保密与审计页签条里的分组标题「记录」「外发与知识配置」与页签视觉过近（同字号、同行、仅颜色略浅），易被误认为可点页签——改为明显的分组样式（更小字号 / 分隔线 / 不可聚焦），并入 S5-3。
