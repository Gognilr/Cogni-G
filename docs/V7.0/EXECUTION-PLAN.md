# V7.0 执行计划：从恢复分支到可验收安装包

**交付对象**：离线工艺辅助决策软件，不下发控制指令。覆盖核算基线为 `5a9ecf1259e78e7b1636689136b78ba4d630091f`；G0 最新观测单列。本文是拆工与验收说明，**不是第二本状态账**；领项、完成、门禁收据统一写回 [list.md](list.md)。原始 [audit_reports](../../audit_reports/) 只读，不把旧版本的初步假设当新事实。分支后续提交优先于本文列出的历史状态。

## 1. 先盘清问题，再动代码

|对象|计数|如何使用|
|---|---:|---|
|原台账 Q|240|233 项在范围，P1 39、P2 129、P3 65。每项有且仅有一张主卡；另 7 项有明确延期原因。W6-3 负责验全，不重复认领。|
|盲审补丁 S|6|S-01/04→W2-1，S-02→W5-2，S-03与S-05②③→W4-2，S-05①→W3-2，S-06①②→W3-1，S-06③→W1-1。S-05 按原义：①PELT、②BBN、③DAG。|
|卡与测试|23|22 张承担 Q，最后一张统一验收；45 为轻量常驻**测试点**，不是缺陷数、卡数或已通过数。|
|核销证据|42＋18＋94＋79＋7＝240|42 个独立＋18 个复用常驻断言的 Q；94 个一次性证明；79 个不新增自动化但需处置依据；7 个经济范围外。|

逐项派工从[246行主责矩阵](audit-coverage/工智策V7.0_问题到任务卡全量矩阵.csv)筛主卡，读每一行原始判据、复核补充、处置类别，再按下面子包实现；同卡列举的典型用例**不代替**其余行。跨卡补充认领子断言而不改 Q 主责。[146行来源索引](audit-coverage/工智策V7.0_来源与补充线索.csv)和[审计结论](audit-coverage/工智策V7.0_23卡审计覆盖核查.md)补足无编号线索。旧盲审“39项”只有汇总及联合表；不能补造39张通过回执。若获得原始明细再追加 P→Q/S/可选交叉索引。

**决策护栏。** D1/R48、R58：四点后台比选而非恢复人工流水线；无合格模型不显示。D2/R49、R54、R55、R57：专业能力由本地后台自动取用，没条件写明跳过，不新增专业操作台；默认仪表精度仅提示、无原始敏感数值出境。D3/R50 仅放宽**离线**模式的实时新鲜度，不放宽其他计量或在线门。D4/R51 不复活无入库 MES/空模板。D5/R52 经济关闭仍可出工艺包络 SOP 草稿。D6/R53 受控档由授权管理员切换，职责分离。R56 旧模型显式重训，不伪装兼容。R59 三入口同预览和授权审批，普通人可提议；受控档不能沿用单机本人批准权限。已裁定的产品选择不重新投票。

## 2. 排程、模型和写边界

**优先走关键路径**：G0 → 甲（W3-2 余项 → W3-3 → W3-4）→ 乙（W4-1 ∥ W4-2 → W4-3；W5-2 可并行）→ 丙（W4-4 ∥ W4-5 ∥ W5-1 ∥ W5-4）→ 丁（W5-3 → W6-1 → W6-2）→ 戊（W6-3）→ 独立安装与现场验收。已落地的 W1、W2、W3-1 不从头重写。并行限于**互不写同一文件**，默认不同时展开超过两条实现线；可另设一名只读评审，空闲时间先设计样例而非提前解除上游门。硬依赖和数据契约见各卡。

- Astra＝GPT-6.2 Astra；Sol＝GPT-6.2 Sol。Astra ultra 负责安全/脱敏、ML 统计、核心架构、权限及危险状态机的决策或独立门；Astra high 可主写明确的严谨领域逻辑。Sol high 主写已定契约的跨层适配；Sol medium 负责独立界面、纯转换、夹具或证据整理。**以下是分派，不是已启动/已通过的证明。**
- 每张卡先以计划基线核对相关 diff 与测试收据，再在 list 登记主责、文件锁、SHA、被改路径、点名测试名。共享 `task-context-builder`、脱敏投影、`ml/server.py`、`ml-engine-orchestrator`、`page-decision-center`、`app.js`、迁移登记、`package.json` 由当前卡**一名**整合人修改；其他人只提交新纯模块、接口契约/fixture 或回复补丁。迁移跟随合入时真实 head，不预占号。分支推进不重置他人改动；根分支仅由整合人更新。
- 领项输出：原 Q/S 清单 → 更改入口/持久层/消费者 → 正常样例 + 不应通过的反例 → 同一提交或同一整合点 → 一次专项的命令、数值退出码、提交 SHA；存在依赖或现场不足应写明，不能把编译成功当运行可达。
- 每卡只跑一次 `npm run build` 与本卡点名的改动专项；Python 只跑被改引擎对应单文件。反例执行器保存到仓库，变异留统一门。成功专项不因换人重复跑。无整仓 `npm test`、全量 UI、额外桌面截图或规模跑分。高风险补丁若专项失败，修根因后只复验失败专项；没有可靠样本则明确举证条件，不放宽规则。
- 验收状态分四轴：仓库代码/测试、真实入口可达、外部现场、正式发布。任何跨轴迁移必须另有证据。测试运行只用合成、隔离样本，不接厂控、客户原文件、真实模型凭据、生产外发或发布密钥。

### G0：恢复分支的整合准备门，不是发布门

固定原始恢复头 `b24d499d`、当时 main `5e7fb29a`；先保留真实 DXF 改名/剔除功能，原 census 不应再把新动作一概当非法。通过用户界面触发两按钮；验证只改内存候选/取消不改图谱、只在显式应用时进入持久化；保留旧只读场景及 census 豁免边界。必须正常处理主程序工作树和恢复分支的非快进情况，由整合人防止覆盖他人提交、跳钩子、伪造绿灯。
- [Windows 初次定向与展开链](https://github.com/Gognilr/Cogni-G/actions/runs/48263912904)（`c6d5d4e7`）：build 和真实 `test:v68-z1-pg-button-census` 已通过，123 声明/120 触发/3 排除/0 漏。主回归 1176/0/37 并不代表全链通过：随后测试接线门拦下孤立的 enrichment 专项，UI 未运行。[前一版 ci:pr](https://github.com/Gognilr/Cogni-G/actions/runs/48265246734) 只对 `3267cf25` 有效。
- `488c723f` 已把 `test:v70-w34-enrichment` 接入链并去掉固定盘符。整合人登记在提交时适用的最终 G0 收据：`npm run build`、`npm run test:v68-z1-test-script-wiring`、`npm run test:v70-w34-enrichment` 及 PR 快门的实际退出码；DXF 已绿且无相关变化可引用原 SHA，对有变化的测试/入口另验。若候选树或门的输入再变，标清沿用与需重验边界。G0 通过只允许交接候选，不是 W6-3/正式版获准。

## 3. 23 张卡的实施包

“状态”记录计划起草时的状态，不替代 list.md。这里的点名样例是定义测试的责任，不是声称已经运行。每张卡继承相应矩阵行的完整判据。

### W1-1 · 发版源码包、IPC 契约治理与构建编排提速

- **基线与分派**：正式标记完成；保留收据，不重跑原专项。构建整合 Sol high；签发顺序 Astra high 独审。
- **追溯与先决**：`Q-231, Q-236, Q-237, Q-240` + `S-06③`；无上游卡。
- **本卡写边界**：`scripts/create-source-package.js`, `scripts/ipc-contract-check.js`, `.github/workflows/release-windows.yml`, `package.json`, `package-lock.json`, `test/p1-source-package.js`, `test/v57-w1-w2-ipc-contract.js`, `test/v64-o64-4-page-split.js`, `docs/reference/AGENT_REPO_GUIDE.md`。
- **实现顺序**：核对真实仓库源码包、IPC 豁免到期、新鲜 lock 完整性与签名→摘要顺序；构建编排共享一次产物。不要重新把签发工具二进制塞入产品。
- **点名验收与反例**：在 W6-3 用真实 ROOT 出源码包并查清单；治理脚本使用当天日期能发现新漂移，Q-237 的成品签名留有授权的发布批次。

### W1-2 · 许可证三档特性履约与首启激活向导收口

- **基线与分派**：代码完成待统一门。许可契约 Astra high；可视层 Sol medium。
- **追溯与先决**：`Q-230, Q-235`；依赖 无上游卡。
- **本卡写边界**：`scripts/license-issuer.js`, `src/services/license-service.ts`, `src/shared/license-tier-features.json`, `src/renderer/pages/page-license-center.js`, `src/renderer/pages/onboarding-wizard.js` 与关联授权 IPC、导入页。
- **实现顺序**：以共享三档特性清单定义签发器和消费端，逐键对齐版本权益。硬过期独立于已激活展示，错误机器识别不写缓存；向导仅完成／明确跳过才标记。
- **点名验收与反例**：构造三档合法样张逐键读回权益；过期/未完成向导重启/机器信息暂不可用分别断言，离线常用情形不误拒。无需真实商业许可。

### W1-3 · Windows 在线迁盘、NSIS 中文卸载、清库真备份与存量迁移对齐

- **基线与分派**：代码完成待统一门。存量数据库与清理边界 Astra high；Windows 夹具 Sol high。
- **追溯与先决**：`Q-160, Q-161, Q-232, Q-238`；依赖 无上游卡。
- **本卡写边界**：`src/main/logger.ts`, `src/main/ipc/data-location.ts`, `src/main/ipc/system.ts`, `src/services/task-cascade-policy.ts`, `src/main/db-migrations.ts`, `src/main/migrations/*`, `build/installer.nsh`, `test/v66-r66-uninstall-wipe.js`。
- **实现顺序**：迁盘前显式关闭流，失败能续开原位置；卸载先判产品特征与中文路径，清库前生成可恢复加密快照。迁移补索引、按引用拓扑删除，用异常安全的事务边界。
- **点名验收与反例**：临时用户目录、虚构库走新建/升级/回退与清库失败，不操作用户磁盘；中文路径无产品标记拒绝；逆迁移后重上不重复索引。

### W1-4 · 异机备份密钥环恢复、离线协作包完整度与 90 天双库审计自愈

- **基线与分派**：代码完成待统一门。恢复密钥/审计一致性 Astra ultra；显示修正 Sol medium。
- **追溯与先决**：`Q-165, Q-166, Q-167, Q-172, Q-229, Q-234`；依赖 W1-3。
- **本卡写边界**：`src/services/backup-service.ts`, `src/services/protected-settings-secret-service.ts`, `src/services/archive-maintenance-service.ts`, `src/repositories/audit-repository.ts`, `src/services/collab-pack-service.ts`, `src/renderer/pages/page-audit-center.js`, `src/renderer/pages/page-config-changeset.js`。
- **实现顺序**：备份主密码保护恢复信封，恢复成功后在新运行环境重新封装，不沿用原机状态。归档动作以锚点跨库对账；协作包保存绑定表达与签验状态，查询跨90日、分页去重。
- **点名验收与反例**：隔离空密钥环恢复；错口令拒绝且不留下半恢复。模拟写一半重启、锚点丢失、跨库边界查询；对照导出导入规则字段与状态。实机异机验收另外签。

### W2-1 · 六层白名单脱敏与在线/离线/预览三方同源出境门

- **基线与分派**：代码完成待统一门。脱敏契约 Astra ultra 独立复核；Sol high 只做夹具与界面。
- **追溯与先决**：`Q-107, Q-174, Q-175, Q-210, Q-213` + `S-01, S-04`；依赖 W1-1。
- **本卡写边界**：`src/services/desensitization-pipeline.ts`, `src/services/task-context-builder.ts`, `src/services/outbound/*.ts`, `src/services/cdp-export-service.ts`, `src/main/ipc/audit.ts`, `src/main/ipc-capabilities.ts`, `src/renderer/modules/desens-preview-modal.js`, `CdpGateway/src/main/index.ts`。
- **实现顺序**：三条路径只消费同一份授权、分层白名单后的信封，不让预览或离线导出绕开投影；新增后台块采用未知字段默认拒绝，身份、资格、机密分级纳入统一判定。
- **点名验收与反例**：以虚构机密标记比预览、直连捕获和离线包三处等价；禁出真值/身份、派生字段/未登记块也不出；无网 stub、事务不写真实网关密钥。

### W2-2 · 逆向还原算术修正与离线多包盐/伪名词表快照固化

- **基线与分派**：代码完成待统一门。负值/单边运算与导出绑定 Astra high；Sol high 编表驱动样例。
- **追溯与先决**：`Q-211, Q-212`；依赖 W2-1。
- **本卡写边界**：`src/services/desensitization-service.ts`, `src/services/outbound/outbound-identity-projection.ts`, `src/services/cdp-export-service.ts`, `src/services/experience-draft-service.ts`, `src/main/db-migrations.ts`（如需扩列）。
- **实现顺序**：百分比正逆变换保持同量纲、负目标有序、单侧 null 不补零；同一登记种子复现，同义名/盐固定到原任务+导出指纹，拒绝错包错工艺。Q-002 种子补证归此卡而非靠稳态门。
- **点名验收与反例**：正负目标往返误差 <1e-9，单边界不凭空生成零；同任务连续导两包，先导回旧包仍精确对应。保留跨批/不同工艺样例。

### W2-3 · `CdpGateway` 非流式 JSON 兼容、工具回路伪名反查、流式心跳看门狗与截断落库

- **基线与分派**：代码完成待统一门。传输/追踪 Sol high；身份边界 Astra high。
- **追溯与先决**：`Q-214, Q-215, Q-216, Q-217, Q-218, Q-219`；依赖 W2-1。
- **本卡写边界**：`CdpGateway/src/main/chat-stream.ts`, `CdpGateway/src/renderer/*`, `src/services/external-model-call-service.ts`, `src/services/calling-model-watchdog.ts`, `src/services/local-report-service.ts`, `src/renderer/pages/page-decision-center.js`。
- **实现顺序**：按内容类型解析流/非流响应，不以换行作为协议判断；心跳、真实超时与终态分离；回包与归档携截断标记，工具只反查当前上下文签发的别名。
- **点名验收与反例**：用受控内存响应覆盖换行 JSON、长推理持续心跳和真正停滞，区分事件；批量导出不互相覆盖，已归档历史显示原截断原因。

### W3-1 · 文件解析边界、LIMS 多单位治理、冲突重算时序与历史读口批量化

- **基线与分派**：代码完成待统一门。解析/SQL Sol high；写入事务与工艺隔离 Astra high。
- **追溯与先决**：`Q-076, Q-194, Q-195, Q-196, Q-197, Q-198, Q-199, Q-200, Q-201, Q-233` + `S-06①②`；依赖 W1-1。
- **本卡写边界**：`src/services/file-adapters/*.ts`, `src/services/lims-operator-import-service.ts`, `src/services/lims-import-service.ts`, `src/services/handover-template-service.ts`, `src/services/historian-compact-observation-writer.ts`, `src/services/operator-mapping-confirmation-service.ts`, `src/services/tag-list-service.ts`, `src/services/automatic-mapping-decision-service.ts`, `src/services/historian-field-read-compact-adapter.ts`。
- **实现顺序**：按流式边界处理跨块引号，定位表头并跳模板样例；同名多单位分组或拒绝；冲突按两方向判重，映射选择与入队顺序在同事务内；批量取读口避免逐行查。
- **点名验收与反例**：64KiB跨块、长表标签、空列表头、LIMS跳过/改映射后重算；双向重复冲突不重生；存量 B5 收据保留，按名验证单页 SQL<15，不额外启动百万行基准。

### W3-2 · 稳态检测抗台阶优化与数据网关各面板交互收口

- **基线与分派**：代码主体有旧专项；R59 仅已裁定，本批必须实施。R59 主进程鉴权 Astra ultra；三入口适配 Sol high；错误/空态 Sol medium。
- **追溯与先决**：`Q-001~007, Q-077, Q-083~085, Q-100, Q-101, Q-105, Q-106, Q-122~134, Q-189` + `S-05①`；依赖 W3-1。
- **本卡写边界**：`src/services/steady-state-detector.ts`, `src/renderer/pages/page-data-gateway.js`, `src/renderer/modules/data-gateway/*.js`, `src/renderer/modules/operator-import-panel.js`, `src/main/ipc/historian.ts`。
- **实现顺序**：先列三入口对应服务操作；复用单一无副作用预览及提议→审批→应用状态机。单机本人显式确认；受控档服务端重新判权，拒绝/取消不排重算，历史行为可追。稳态检测保持台阶、短窗、PELT 边界；Q106 导入、审计、培训、待办、驾驶舱分开读失败与真空。 提议固定具体目标、单位/换算及忽略/推迟选择和作用域；与扫描范围摘要分开，审批时再核变更/权限。审批与发布、审计、入队同一事务且至多一次，后续历史按回执处理并可恢复。
- **点名验收与反例**：同一虚构变更从三个产品入口得到同影响集合；提议不改映射，重复批准不重复重算，未经授权拒绝，审计能还原结果。旧专项7/7非R59证据；补首末稳态与跨页失败同时可重试。 覆盖三入口×两档、旧接口不可直接生效、越权/撤权、重复/陈旧预览、异常回滚、撤回/拒绝不写下游。实际受影响数与扫描数分列，明细按权过滤。

- **2026-12-09 跨卡读错误追溯**：Q106（以 9155346f 固定源码复核，非新自动测试清单）：W3-2 的例外队列/回执、审计、培训、待办和驾驶舱要分别区分“真空、数据未知、可重试”。检验顶部角标不能把读取失败显示成 0。旧来源映射工作台已存在明确错误态，R59 改造须保留；Q132 兼容页签的化验模板（page-data-gateway.js L2345–2357/2494）和写草稿任务（L2934–2957）仍需决定按已下线边界隔离或消除伪空。下列为挂回原卡的交叉验收，不是加新功能卡、不是已测试：W3-3 图谱 inspector/picker/计量消费（page-process-graph.js L3791–3806/4462–4473/3931–3965），W4-3 ML 验证字段（page-ml-monitor.js L1914–1923），W4-5 放大项目/基准/推演（page-scaleup-center.js L194–231/648–675/750–759），W5-2 回收站（page-recycle-bin.js L31–46/66–67），W5-3 经验/案例/SOP（page-experience-center.js L23–36/84；page-case-review.js L169–172/208/322/365–368）。验收均保留合法空态，读取异常不显示“零/正常/无风险”，提供可用重试。

### W3-3 · 【连环锁 C】公共量纲换算、组态计量就绪门与 19 个 `.cgpack` 资产重整

- **基线与分派**：部分完成；先核旧补做轮实有代码，不重做已落地的19包动作。公共量纲和行业包隔离 Astra high；表单/生成器 Sol high；包内差异审阅 Astra high。
- **追溯与先决**：`Q-011~013, Q-087~089, Q-104, Q-144~150, Q-157, Q-158, Q-186, Q-205, Q-206`；依赖 W1-1。
- **本卡写边界**：`src/services/industrial-quantity-service.ts`, `src/services/measurement-state-service.ts`, `src/services/graph-readiness-service.ts`, `src/services/industry-pack-service.ts`, `resources/industry-packs/*.cgpack`, `src/renderer/pages/page-process-graph.js`, `src/renderer/modules/process-graph/*.js`。
- **实现顺序**：逐项清点 Q012、087–089、146/149/150、186②③、205④、206 与两套生成器。字典改单位时换算 repeatability_r 或使旧值失效；单边约束不变双边，跨工艺保存字典不污染；图上绑定、撤销及删点一致。R50 离线移除实时新鲜度但保留确认/计量，在线不退化；两套生成器修源再重建19包。
- **点名验收与反例**：空库逐包检查分级、量纲、映射、状态，导出回导逐列比对；单侧约束与W4-1共享样例，离线已确认可就绪/未确认不放行，在线过期不误绿。锁C Q144/157/158/205 同批闭环。

### W3-4 · 【后台复活①】图谱拓扑自动物料衡算与 WLS 粗差协调静默接入

- **基线与分派**：只有 v122/ensure/顶层白名单等底座有记录；新增接线不等于 provider 已可用。编排授权、WLS可观测性 Astra ultra；派生纯函数/注册适配 Sol high；两式 fixture Sol medium。
- **追溯与先决**：`Q-008, Q-009, Q-010` + R49①/R54；依赖 W2-1, W3-3。
- **本卡写边界**：`src/services/reconciliation-service.ts`, `ml/engines/reconciliation.py`, `src/services/archive-training-service.ts`, `src/services/task-context-builder.ts`。
- **实现顺序**：不重写探针已证明正确的 Python WLS。按工艺有效物料边、内部非储罐节点派生多式，明确未测/跨量纲；runV2 展开独立方程，旧手工 v1 兼容。仅正式生产 single_user 下由受限编排器对系统派生模型核准，不给人工草案自动背书；应用启动注册 provider，训练准入和任务证据真实消费。已有缓存若只看任务值，会把旧模型/图谱或缺条件 SKIPPED 永远复用：纳入相关依赖指纹或可验证失效机制。
- **点名验收与反例**：合成两独立方程与单表25%漂移，经实际启动路径能定位；缺测显式SKIPPED、不阻任务；默认精度只提示不减训练等级；改边/补配测点重新生成；同输入无变化不重复调用。外发仅允许已批准的无量纲证据/代号，无绝对流量。

### W4-1 · 在线图谱二道规则拦截、结构化约束校核与机理温标折算

- **基线与分派**：未领。规则边界/单位 Astra high；显示和作用域控件 Sol medium。
- **追溯与先决**：`Q-042~050, Q-071, Q-094, Q-102, Q-118~121, Q-187, Q-220, Q-221`；依赖 W3-3。
- **本卡写边界**：`src/services/rule-engine-service.ts`, `src/services/constraint-rule-binding.ts`, `src/services/constraint-compiler-service.ts`, `src/services/expression-rule-service.ts`, `src/services/mechanism-correlation-service.ts`, `src/services/external-model-call-service.ts`, `src/renderer/pages/page-rules-center.js`。
- **实现顺序**：先编译带工艺和单位的结构化约束，在线还原后的建议落库前必须过相同二道门；拦禁调且无区间的建议，硬跨字段缺数判未定。区分倍率、物理量、软硬限值，机理式用目标温标。Q048 的早期空值解释已由Q087复核，先查真实路径。
- **点名验收与反例**：离线/在线/仅本地三条消费同约束；合法建议可出、硬越限/禁调建议不过、缺数不假绿；350℃入公式为623.15 K，单侧样例与W3-3同值。

### W4-2 · 【连环锁 A 前置】ML 特征契约统一、折内无泄漏训练、原始空间新颖度与小样本适用域

- **基线与分派**：未领；锁A起点，须先固化契约。训练/校准、并发发布与侧车边界 Astra ultra；配置仓储适配及可重复 fixture Sol high。
- **追溯与先决**：`Q-014~016, Q-054~058, Q-060, Q-074, Q-075, Q-078~082, Q-223, Q-224, Q-227, Q-228` + `S-03, S-05②③`；依赖 W3-1。
- **本卡写边界**：`ml/server.py`, `ml/engines/training.py`, `ml/engines/predict.py`, `ml/engines/ood.py`, `ml/engines/applicability_domain.py`, `ml/engines/uncertainty.py`, `ml/engines/bbn.py`, `ml/engines/dag.py`, `src/main/ipc/ml.ts`, `src/main/ipc/ml-training.ts`。
- **实现顺序**：每工艺一份持久特征/标签配置，三入池路径只在缺配置时初始化，训练与推理共用特征行。CV每折拟合缩放、聚类和灰箱基线；原空间参照与目标尺度、一层CQR、有限小样本域和缺特征加权。不可变模型 bundle 原子切换，模板导出只读，缩小目标删旧产物；旧模型按R56重训。补BBN/DAG有据可算/数据不足分支。
- **点名验收与反例**：独立留出段不能影响折内拟合；训练中心点新颖度近零，n<d 不产生无穷值，D级拒答、旧格式拒绝并提示重训；并发读不混代，重启后schema/工艺相同，删目标后新模型清单无旧文件。S03、S05②③独立子断言。

### W4-3 · 【连环锁 A 收口】生产回测资格门解锁与模型治理/编排器收口

- **基线与分派**：未领；须 W4-2 专项通过后才解资格门。上岗门 Astra high 主审；编排、监控 Sol high。
- **追溯与先决**：`Q-072, Q-090, Q-103, Q-139~143, Q-204, Q-209`；依赖 W4-2（强前置）。
- **本卡写边界**：`src/services/formal-training-run-service.ts`, `src/services/ml-production-backtest.ts`, `src/services/champion-challenger-service.ts`, `src/services/prediction-observation-service.ts`, `src/services/ml-service.ts`, `src/renderer/pages/page-ml-monitor.js`。
- **实现顺序**：预注册、训练、回测、影子和资格按现有顺序消费真实指标；修正区间校准和验证枚举的序列化，不手动写 QUALIFIED。侧车恢复后恢复编排而不重复发起训练；缺样本/失败留可读原因。
- **点名验收与反例**：用达门槛与不达样例分别走普通生产编排；合格自动上岗，不合格仍拒绝，上岗后换模型/重启能恢复观察；不把单测手置资格视作实际闭环。

### W4-4 · 【后台复活②】反推 SLSQP、局部增益/What-if、GP-BO 盲区诊断、PC 因果与根因/相似批次静默编排

- **基线与分派**：未领；锁A后段，依赖 W4-3 真实模型资格。引擎/隔离与R57 Astra ultra；已确定提供者接口、展示句与fixture Sol high。
- **追溯与先决**：`Q-022, Q-023, Q-025, Q-026, Q-061~065, Q-222, Q-225` + R49②–⑤/R54；依赖 W2-1, W4-3（强前置）。
- **本卡写边界**：`ml/engines/reverse.py`, `ml/engines/gpbo.py`, `ml/engines/similar_batches.py`, `src/services/ml-engine-orchestrator.ts`, `src/services/task-context-builder.ts`, `src/services/diagnosis-service.ts`, `src/services/desensitization-pipeline.ts`。
- **实现顺序**：五路 provider 依不同先决条件编排：反推仅合法可调变量及适用域；what-if/局部增益绑定当前目标与工况；GP-BO排除非操作列并尊重安全框；训练后刷新每工艺因果缓存；复盘/越限关联相似批次与根因。注册在真实启动路径，构建只读预计算证据。明确无模型/无历史/缺图谱的降级，补相关资格、版本、图谱变更的缓存失效。
- **点名验收与反例**：用两工艺、不合格→新合格→换模型三时点证明无串用、旧SKIPPED能恢复；空条件不伪造数值。外发敏感度只高/中/低与正负，稀疏只定性，反推端点无授权变换则整条丢；预览与导出同源。Q022经济子支不在本版。

### W4-5 · 工艺放大推演量纲、相似准则、单边风险尾概率与真敏感度校准

- **基线与分派**：未领。放大物理与尾概率/敏感度 Astra high；页面、报告适配 Sol high。
- **追溯与先决**：`Q-017~021, Q-069, Q-151, Q-152, Q-177, Q-178`；依赖 W3-3, W4-3。
- **本卡写边界**：`src/services/scaleup-service.ts`, `src/services/scaleup-deduction-service.ts`, `src/services/scaleup-deduction-report.ts`, `src/renderer/pages/page-scaleup-center.js`, `src/main/ipc/dashboard.ts`。
- **实现顺序**：只允许同量纲放大，转换至目标标度后比较，相似准则写明适用条件；未设的一端始终 null，不当作零。Morris按合格模型、给定任务目标、run_id出结果；没有真实模型则清楚标识不能给出真实敏感度。
- **点名验收与反例**：合成等量换单位可比、不同量纲拒绝；仅上限常态不误报100%；两个目标的曲线独立，两个run互不覆盖，报告和主视图读取同一新任务。工厂物理有效性另验。

### W5-1 · 【连环锁 D】生产证据门安全越限单调守卫、配置变更失效传播与快照报告核验

- **基线与分派**：未领；锁D必须同提交。证据安全不变量与冻结契约 Astra ultra；报告显示 Sol high。
- **追溯与先决**：`Q-098, Q-110, Q-112, Q-193, Q-202, Q-203, Q-207, Q-208`；依赖 W3-3, W4-1。
- **本卡写边界**：`src/services/production-evidence-gate-service.ts`, `src/services/artifact-version-service.ts`, `src/services/audit-pdf-service.ts`, `src/services/local-report-service.ts`, `src/services/report-evidence-service.ts`, `src/renderer/pages/page-decision-center.js`。
- **实现顺序**：同时改批次/建议证据责任、EXCEEDED单调保护与依赖配置变动STALE传播，不将三者拆成独立可发布状态。冻结证据后报告读当时快照、核来源与时间、登记生成结果，HTTP非成功不可显示成功。
- **点名验收与反例**：交换越限和无限字段顺序，任何排列都保留EXCEEDED；改规则/单位后旧快照为STALE、已导出冻结内容不漂；报告附录、决策与历史审计指同一快照。

### W5-2 · 任务结案数据冻结、任务编辑器工况图/资料注入与删除弹窗收口

- **基线与分派**：未领；可在乙批与ML并行。主进程写权限、父子归属和归档 Astra high；编辑器图/资料/弹窗 Sol high。
- **追溯与先决**：`Q-029, Q-036~038, Q-086, Q-097, Q-099, Q-108, Q-109, Q-111, Q-135~138, Q-184, Q-185, Q-191` + `S-02`；依赖 W2-1。
- **本卡写边界**：`src/main/ipc/task.ts`, `src/main/ipc/process.ts`, `src/repositories/task-repository.ts`, `src/renderer/pages/page-task-center.js`, `src/renderer/pages/page-task-data-editor.js`。
- **实现顺序**：统一保护三张输入值表和化验回写，已决策/归档只许克隆或显式重开并使旧结论失效；正常录入保正确单位，正整数键、子项所属任务服务端判定。本地补料只供允许的本地模型，编辑器事件、删除与取消都有明确终态。
- **点名验收与反例**：分别从普通编辑和化验IPC提交归档写入均拒绝；合法新任务和显式重开可继续，校验错父任务不改。合成附件文字可到本地模型、禁止通道无载荷，弹窗正常回到页面。

### W5-3 · 【连环锁 B + R48/R52】决策详情只读化、后台自动多方案比选卡、驳回因果闭环与独立 SOP 生成

- **基线与分派**：未领；W4-4、W5-1 已交接后开启锁B。决策证据链与数值校验 Astra ultra；四点只读显示、SOP草案界面 Sol high。
- **追溯与先决**：`Q-027, Q-028, Q-039~041, Q-051~053, Q-066~068, Q-070, Q-073, Q-091, Q-092, Q-095, Q-096, Q-113~117, Q-153~155, Q-159, Q-188, Q-190, Q-192`；依赖 W4-4, W5-1。
- **本卡写边界**：`src/services/decision-pipeline-orchestrator.ts`, `src/main/ipc/pipeline.ts`, `src/main/ipc/rule.ts`, `src/services/experience-draft-service.ts`, `src/services/sop-service.ts`, `src/renderer/pages/page-decision-center.js`, `src/renderer/pages/page-feedback-center.js`, `src/renderer/pages/page-case-review.js`。
- **实现顺序**：Q159快照绑定与Q051–053/066/067/091同批：保守/居中/激进/维持现状四点只读，真正调用当前模型并带适用域和安全裕度；无资格整卡隐藏。取消压力/影子步骤，不把比选当控制指令。驳回标签写历史、因果与经验；权重来自样本质量而非驳回率；经济关闭仍生成工艺包络SOP草稿。
- **点名验收与反例**：单/批采纳服务端同一批准值边界；两工艺同名指标不串用；打开旧详情不重写审计。第501项仍可关联/统计；正式报告显示运行、规则、字段指纹，英文附录不混中文；不合格模型/经济关闭各走正确分支。

### W5-4 · 沙盘培训解锁、语料定稿自动验证、知识库 RAG 后台检索与受控档切换开关

- **基线与分派**：未领。受控档切换、语料验证/知识出域 Astra high；沙盘/设置 Sol high。
- **追溯与先决**：`Q-162~164, Q-168~171, Q-173, Q-226` + R49⑤/R53；依赖 W4-2。
- **本卡写边界**：`src/services/distillation-corpus-repository.ts`, `src/repositories/local-knowledge-repository.ts`, `ml/engines/rag.py`, `src/main/sandbox-mode.ts`, `src/services/training-service.ts`, `src/services/settings-control-service.ts`, `src/renderer/pages/page-settings.js`, `src/renderer/pages/page-model-config.js`, `src/renderer/pages/page-prompt-center.js`。
- **实现顺序**：设置变更由主进程核管理员，切档后同步导航与实际授权；沙盘培训非零分辨识、采纳定稿/反馈双条件方能入可用语料。RAG本地持久索引，重启可查、工艺隔离；只在允许的本地/规程场景取文，不给云端拼入厂内文档。
- **点名验收与反例**：非管理者不能切档，单机→受控后原会话不能沿用旧权限；沙盘零有效行动不满分；未定稿/不达标不入语料；重启检索命中本工艺，云端合成请求无原文。

### W6-1 · 共享 X6 按需加载、弹窗 `onClose` 结算防挂死与前端四套字典缓存统一

- **基线与分派**：未领。共享状态与跨视图生命周期 Sol high；权限取消行为 Astra high复核。
- **追溯与先决**：`Q-176, Q-179, Q-180`；依赖 W5-2, W5-3。
- **本卡写边界**：`src/renderer/app.js`, `src/renderer/ui-components.js`, `src/renderer/modules/format-quantity.js`, `src/renderer/pages/page-decision-center.js`, `src/renderer/pages/page-task-data-editor.js`。
- **实现顺序**：抽取共享X6按需加载；弹窗关闭、Esc、遮罩、取消共用一次结算且可重开，字段缓存统一失效，数值解析拒绝非有限和截断。不改变主进程权限判定。
- **点名验收与反例**：普通用户从决策首入无配置权限也可看图；所有取消路径resolve取消一次，没有悬挂Promise。第二窗口/页面读改后的精度；千位/Infinity不误判合法。

### W6-2 · 路由 `navSeq` 防串页、全站跳决策统一辅助与驾驶舱/待办/命令面板收口

- **基线与分派**：未领。路由并发 Sol high；导航、文案、键盘/输入法小项 Sol medium。
- **追溯与先决**：`Q-059, Q-093, Q-156, Q-181, Q-182, Q-183, Q-239`；依赖 W6-1。
- **本卡写边界**：`src/renderer/app.js`, `src/renderer/modules/command-palette.js`, `src/renderer/pages/page-dashboard.js`, `src/renderer/pages/page-attention-center.js`。
- **实现顺序**：用单调导航序号在挂载和异步回写处校验，过时结果不可覆盖新页；五处跳决策共用任务ID入口，按权限/运行档过滤命令。待办计数与过滤一致，中文输入法组合期不截断。
- **点名验收与反例**：快速A→B→A与延迟加载不串页/双挂；五个入口逐个验证目标任务ID；Ctrl+K只列合法页面、输入法确认后再搜，卡片只读不误显为操作。

### W6-3 · 45 项轻量常驻回归套件合入、全量门禁总收口与新机器测试出包

- **基线与分派**：未领；唯一全量收口。Astra ultra 对根因、权限与最终证据签核；Sol high 接线、归档、出测试包。
- **追溯与先决**：全卡证据；不重复占用活跃 Q；依赖 W1-1 ～ W6-2 全部完成。
- **本卡写边界**：`test/audit-*.test.js`, `package.json`。
- **实现顺序**：将前22卡专项对应到五组轻量常驻＋三份就地脚本，保留反例执行器；列出精确命令、分组、稳定夹具、输入提交与退出码。先批量跑反例再展开看全部红项；按根因修，只重跑红过文件，然后一次完整门。主程序与外发网关分包、清单摘要、隔离首启，正式签发另授权。
- **点名验收与反例**：45点每项有命名断言/关联Q/S/执行收据；四类Q按证据等级核销。五项正式命令都要数字exit 0，未执行/取消/工作流绿但缺步骤均不算；剩余现场签收分开列。

## 4. 各阶段怎么交接

|阶段|可以开始的工作|必须留下的 exit 证据；不满足的处理|
|---|---|---|
|G0 恢复/整合|保留用户的 DXF 功能和新普查覆盖，接好孤立测试|录清候选 SHA、树、DXF census、定向接线与 PR 快门收据。若再有孤儿或候选 SHA 漂移，先定位差异；不要给 W6-3 打勾。|
|甲 数据与图谱|R59、计量语义/19包、WLS后端注册|三入口同预览无副作用；W3-3 锁 C 的离线正反同过；W3-4 实际启动提供者、默认精度不作降级。发布支持给下游的单位/图谱/证据契约及fixture。|
|乙 安全规则与模型契约|W4-1 与 W4-2可并行；W5-2与它们独立；W4-3只在W4-2后|保留二道校核过与拒；训练/推理一致、不可泄漏/不跨工艺，资格真实可得但不得放宽阈值；已结案任务不静默覆写。没有上岗证据时可准备夹具，不可宣称模型引擎已闭环。|
|丙 后台引擎与生产证据|分别领 W4-4、W4-5、W5-1、W5-4 互不重叠文件域|有/无合格模型两条路径、R57合规证据、适用域/尾概率、锁 D 同提交、RAG持久与切档鉴权。共享 `ml-engine-orchestrator` 和脱敏投影只由一名整合人接线。|
|丁 决策与壳层|W5-3→W6-1→W6-2|锁 B 同批产生四点比选/快照、无资格不显示；SOP/反馈可追。UI跨页状态、弹窗、路由及权限正反专项落盘。所有22张主责卡须为已完成或代码完成待统一门；部分完成、未取证的问题仍列红。|
|戊 统一门与测试包|45项轻量常驻+一次性/无需新增证明，最后一次完整门|每个实际 Q/S 写主卡、修复/替代/延期、证据文件/断言或人工记录、SHA、运行环境、退出码/结论；通过项才由 list 状态源核销。保留红项、skip 原因和现场待验；一个失败不得标整版可发布。|

### W6-3 执行顺序与验收记录

1. **先做证据盘点**。从 04 原台账的13轮处置和 06 第五节核对数量：233个活跃Q全有主卡；60个常驻关联Q的并集与聚合清单一致。按原测试点建一张45行索引（字段：来源测试点、主断言名、关联Q/S、证据路径、提交、执行结果），保留复用关系，不补造“每个Q一套集成测试”。若原测试点拆并，须有来源到最终断言的一对多/多对一解释与审查人，不能只凑总数。94项一次性在原卡专项/人工说明留证；79项不新增只免新增测试，不免核实；7项另记重开条件。
2. **轻量聚合**。五个计划内入口：`audit-outbound-desens-restore`（出境/还原）、`audit-ingestion-units-packs`（接入/量纲/行业包）、`audit-rules-scaleup-evidence`（规则/推演/冻结证据）、`audit-ml-governance-python`（ML/上岗）、`audit-delivery-backup-license`（交付/恢复/许可），名称与挂接以最终 diff 为准。就地修的三处：`test/p1-source-package.js`、`test/v66-r66-uninstall-wipe.js`、`test/v57-w1-w2-ipc-contract.js`。严禁孤儿测试、空命令、关断言或把重型UI混入毫秒级预算；记录实测时长与环境，不用目标耗时代替测量。
3. **先反例、后整链**。集中跑已落盘的反例执行器，记录正常变体预期通过、关键修复撤回后对应命名断言确实转红；不在工作发布树留变异。然后对同一候选（如有修复则换新SHA）保留 `npm run verify`、`npm run ipc:contract`、`npm run test:docs-truth`、`npm run test:ui`、`npm run verify:release` 各自数值退出码及相应作业链接；若脚本被上层调用，记录同树子步骤的可识别退出码即可，不为截图重复跑。出红先展开收齐全链红点→按根因修→只复跑受影响/失败文件→保留最终同树要求的完整回归与UI。CI外部依赖/权限失败算未验证，不算通过。
4. **隔离交付**。记录 Node/Python/OS、测试总数和合理跳过、主程序/网关安装包名、版本、SHA-256；隔离用户目录的首启/激活/导入/分析/恢复与成品文件清单对照。把测试用签名/无签测试包与正式企业签发分开标识，不使用真实证书填补演示。新机器结果引用对应安装包哈希。

## 5. 哪些不能由代码门代签

- **V6.9继承现场项**：V69-N3（新双包、隔离本机首装）先于 N1（全新机器空库/授权/导入/决策/恢复）、N2（真实 Excel 另存 GBK 且中文列名）、I5（陌生经办从资料走至首次分析，记录实际提问/返工）；N4（真实本地模型，仅本地任务全链）；H1（旧版安装态外发、交付库、预算及五角色收据，跟随新包复测）。CI或模拟模型不得冒充现场。旧F7特殊分隔/编码等按R37待真实格式触发再开。
- **产品走查**：按原审计的双主题、1280/1440、中文/英文、键盘/焦点与五岗位实际场景，给环境、截图/人工记录；不能把 `test:ui` 的单一通过等同于这些组合全覆盖。
- **现场工艺验证**：合成数据测试能证明程序如何推导/拒答，不能认证真实工艺参数、测量不确定性、采样代表性、设备运行边界或放大结论。由现场授权人员提供脱敏样本、确认工况与适用范围后另签；不得将参考建议或SOP草稿用于自动控制。
- **经济范围外**：Q024、Q030–035（7项）与Q022的经济子支；复开条件为价格真相源和负责人新授权，不删除历史、不纳已修。其他休眠/不自动运行能力以 R49明示边界为准，不借修复扩大产品范围。
- **五项可选纵深，无批准不并入功能总数**：健康检查目标资源上限、表格读取的隔离/网络路径策略、弹窗标题安全呈现、离线回包真实性签验、锁屏私有内容清退。若获授权，另建风险-成本记录、负责人、负例与发布影响；不为凑全覆盖打勾。
- **正式发布**：版本签名、现场核准、生产分发单独授权；当前方案只覆盖到可评审软件与明确的现场清单。合成样例、旧CI与仓库结构覆盖不能为外部签字。
