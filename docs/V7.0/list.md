# V7.0 · 全仓审计清零、专业引擎后台复活与装机收口 任务清单

> 文档状态：**已激活**（2026-11-18，负责人审阅全仓对账规划，拍板 D1–D6 并确立「界面不露专业接口、后台能调尽调」新方针后启用）。
>
> **本文件是唯一任务状态源**（见 [`../CURRENT_BASELINE.md`](../CURRENT_BASELINE.md) 的 `current-baseline:active-status` 机器标记）。V6.9 新机器全新装机测试与导入格式兼容战线已归档，[`../V6.9/list.md`](../V6.9/list.md) 仅作历史实现与外部待证边界来源、不再领项；其仍开着的行按本清单第 5 节承接。
>
> 事实与对账底账：[`../../audit_reports/04_问题台账.md`](../../audit_reports/04_问题台账.md)（十三轮全仓源码审查 `Q-001`～`Q-240`）、[`../../audit_reports/06_对账汇总与修复规划.md`](../../audit_reports/06_对账汇总与修复规划.md)（三方对账、12 根因簇与六波次规划）、[`../../audit_reports/01_覆盖矩阵.md`](../../audit_reports/01_覆盖矩阵.md)。本清单只登记任务、文件所有权与完成门；源码证据以台账和当前代码为准。
>
> 实施遵守 [`../AI_ENGINEERING_CONTRACT.md`](../AI_ENGINEERING_CONTRACT.md)。本清单明确当前尚不满足生产级发布条件；不预占迁移号、不虚构测试数量、不自动提交或推送。
>
> 动态版本、迁移 head、门禁计数和耗时的当前值只维护在 [`../CURRENT_BASELINE.md`](../CURRENT_BASELINE.md)；本清单完成记录中的数值是不可变证据摘录，不是当前基线。
>
> **编号**：`W1`～`W6` 按六大修复波次编组（233 条有效问题 100% 活跃清零，零休眠挂起） / `V69-*` 承接 V6.9 未完成装机与外部待证项。

---

## 1. 为什么需要 V7.0

1. **全仓深审揭示跨模块连环锁**：`audit_reports/` 十三轮逐模块源码审查（登记 `Q-001`～`Q-240`，剔除已下线经济模块后共 **233 条有效问题**：P1 共 39 条、P2 共 129 条、P3 共 65 条）与首轮独立盲审对账后，定位出四条严禁拆散单修的「上下游连环锁」（模型上岗回测链、决策多点比选链、驾驶舱图谱就绪链、生产证据安全红线链），以及发版源码包、外发脱敏白名单、异机备份密钥环等关键阻断项。
2. **「前台极简傻瓜化、后台专业全复活」方针升级**：此前多个高价值化工与机器学习引擎（物料衡算与粗差协调、目标反推优化、局部增益与多点参数推演、GP-BO 样本稀疏区探测、PC 算法因果发现、BBN 异常根因反向诊断与相似工况检索）因界面表单过于专业、操作工难以手动配置而被隐藏或休眠，部分甚至出现「分析端在读缓存、后台却无人触发写入」的断头路。本轮确立新方针：**界面继续不向操作工暴露专业配置接口，但凡能在后台静默运行的算法一律修通复活，由系统编排器或任务上下文构建器自动调用**。

---

## 2. 四轴状态规则（沿用 V6.8 / V6.9）

| 状态轴 | 含义 | 可用证据 | 不可替代它的证据 | 当前全局状态 |
|---|---|---|---|---|
| 仓库实现/测试 | 源码、迁移、测试、文档门通过 | exit 0、源码 diff、测试收据 | 方案文字、service 存在、夹具字段名 | 逐项推进（负责人 2026-11-26 授权复核并续做） |
| 运行时可达 | Electron 真实编排且页面可完成旅程 | 安装态真机取证、`pageerror=[]` | 静态扫描、源码推导 | 逐项推进 |
| 现场验收 | 真实生产环境、真实批次、独立签字 | 现场证据、负责人签字 | `SYNTHETIC_DEMO`/`TEST_SEED` | `NO_FIELD_CONCLUSION` |
| 发布批准 | 签名产物、SBOM/provenance、完整发布门 | release evidence、Authenticode | 本地 build、未签名包 | No-Go |

`✅` 不自动改变其他三个状态轴：仓库门通过只落第一轴，**不得**据此宣称现场可用或可以发布。第三轴与第四轴的结论原样继承，本轮不外推。新机器装机测试用的是合成或演示脱敏材料，只能落第二轴，不是现场验收。

**状态图例**：⬜ 待领 ｜ 🔄 进行中（写明执行模型、推理强度、文件所有权）｜ ✅ 完成 ｜ ⏸ 挂起（写明原因）

---

## 3. 裁定

V6.8 的 R1–R29（见 [`../V6.8/业务调整决策与解决方案.md`](../V6.8/业务调整决策与解决方案.md)）与 V6.9 的 R30–R47（见 [`../V6.9/list.md`](../V6.9/list.md) 第 3 节）继续有效。

2026-11-18 负责人拍板 D1–D6 及休眠专业功能复活方针，登记为 **R48–R54**；2026-11-28 负责人按 Opus 方案建议拍板四点，登记为 **R55–R58**：

| # | 对应事项 | 裁定内容（2026-11-18 拍板） |
|---|---|---|
| R48 | D1 · 决策流水线面板（`Q-159, Q-051~053, Q-066, Q-067, Q-091`） | **前台免填表、后台自动多点比选**：① 生成 `decision_run_manifests` 时自动绑定任务冻结的 `evidence_snapshot_id`（`Q-159`）；② 本工艺无合格上岗（`QUALIFIED` + `active`）本地模型时整块静默隐藏（遵守 R1）；③ 有合格本地模型时取消手工填表与同预测必拒（`Q-051, Q-091`），后台自动将 AI 建议区间展开为「下限保守 / 中点居中 / 上限激进 / 维持现状」四组候选，调用真实本地模型区间、适用域与安全裕度生成只读比选卡（`Q-053, Q-066, Q-067`），移除空壳影子步骤（`Q-052`） |
| R49 | D2 + 新方针 · 专业休眠能力全面后台复活（`Q-008~010, Q-022, Q-023, Q-025, Q-026, Q-061~065, Q-222, Q-225` 等） | **界面零专业配置入口，后台能调尽调（233 条有效问题 0 挂起）**：<br>① **图谱自动物料衡算与粗差协调（`W3-4`）**：修完 `Q-008~011`，不要求操作工手写平衡矩阵，后台直接从工艺图谱同量纲进出料拓扑自动派生并由 `系统·数据引擎` 核准守恒模型，在训练准入与建任务时静默执行 WLS 粗差扫描；<br>② **目标反推 SLSQP（`W4-4`）**：修完 `Q-022, Q-023, Q-025, Q-026, Q-225`，在反推/目标类任务且有合格本地模型时后台自动算出安全合规的参数参考区间注入上下文；<br>③ **局部增益矩阵与 What-if 推演（`W4-4` + `W5-3`）**：修完 `Q-222`，界面不设专业滑块页签，分析前后台自动算可调变量局部灵敏度，分析后后台自动对建议区间跑 `whatIfPoint/Sweep` 喂入多方案比选卡；<br>④ **GP-BO 样本盲区探测（`W4-4`）**：修完 `Q-061~065`，由 `mlEngineOrchestrator` 在数据积累期或高不确定度时后台算出工况稀疏区间，转成一句人话提示写入驾驶舱引擎卡与 L3 证据；<br>⑤ **PC 因果发现、BBN 异常根因反向诊断、相似批次检索与 RAG（`W4-4` + `W5-4`）**：补齐 `mlEngineOrchestrator` 训练后自动更新按工艺隔离的 `dag_cached_topology`，在复盘诊断/异常任务中后台自动调用 `diagnosisService` + `similar_batches` 与本地知识库检索。<br>*注：仅无价格真相源的「经济模块」（`COGNIG_ECONOMICS`）、易出伪公式的 SINDy 自由回归及双倍计费的 DPO 云端裁判维持不自动运行* |
| R50 | D3 · 离线模式计量门与新鲜度（`Q-144, Q-157, Q-158, Q-205`） | **贴合单机离线导入收窄判据**：在工艺组态测点语义弹窗补齐「确认映射」（`mapping_status='APPROVED'`）开关，随包 `.cgpack` 预置字段导入默认置为已确认；将面向实时流的「双倍采样周期实时新鲜度警告」移出离线文件导入模式的基础图谱就绪门，打通驾驶舱「图谱可用于分析」就绪灯 |
| R51 | D4 · 数据网关半成品桩与旧双轨页签（`Q-196, Q-197, Q-131~133`） | **下架半成品入口与失效旧页签**：隐藏无入库实现的 MES/ERP 预览按钮（`Q-197`）；受控交接模板导出仅保留已闭环的 6 套（`01/02/03/05/06/07`），下架无导入实现的 `04/08/09`（及经济 `10`），并在位号与化验导入中统一跳过示例行（`Q-196`）；收起失效旧「位号映射」与残缺旧「化验报告」页签（`Q-131~133`） |
| R52 | D5 · 案例复盘 SOP 生成与经济解耦（`Q-153, Q-192`） | **解耦恢复**：在案例复盘操作区恢复独立于经济模块的「生成 SOP 草稿」按钮；当 `COGNIG_ECONOMICS` 未启用时跳过经济核算完整性校验，仅提取经验证的工艺参数包络生成 SOP 草稿 |
| R53 | D6 · 受控档（`controlled`）切换入口（`Q-173`） | **开放管理员切换开关**：在「系统设置 → 安全」增加运行档位切换开关（`single_user` 单机档 ↔ `controlled` 受控档，带二次密码验证与审计留痕），切换后实时联动侧栏「模型治理」与用户管理「职责授权」显示 |
| R54 | 后台复活能力的安全与证据纪律 | **两条铁律**：① 凡依赖本地 ML 权重的后台能力（反推、增益、What-if、GP-BO）**严格遵守 R1/R4**——仅在本工艺存在合格上岗（`QUALIFIED` + `active`）本厂模型时运行，缺席或超域时静默跳过、绝不阻断核心分析链、绝不拿随包合成模型充数、绝不恢复虚假「本地佐证」因果章；② 凡后台生成并拼入云端大模型请求的新增上下文块（物料平衡、反推区间、灵敏度、因果边、根因链），**必须 100% 经过 Wave 2 同源白名单脱敏投影与 C2 外发预览逐项展示**，严禁携带任何未脱敏真实数值或位号出境 |
| R55 | W3-4 · 后台衡算测点精度 | 字典未配精度的流量、称重测点，后台衡算可按仪表类别取默认精度（由 `W3-3` 写入行业包）；结论旁标注「部分测点按默认精度」，此类结论只作提示证据，**不计入**训练样本准入降级 |
| R56 | W4-2 · 区间与拒答口径的行为变化 | 接受三处行为变化：去掉叠加的点预测残差裕度后区间变窄；「近边界」改为三个检测器中至少两个越线才判；缺特征改按重要度加权判定。模型元数据契约升版，旧模型一律重训，不写兼容读取 |
| R57 | W4-4 · 后台引擎证据的出境口径 | 局部灵敏度只以「高 / 中 / 低」等级加正负号出境，样本稀疏只以定性句出境，均不发原始数值；反推参考区间端点经字段已批准主变换后出境，取不到变换整条丢弃。比 R54「白名单投影」更保守，以本条为准 |
| R58 | W5-3 · 比选卡步骤 | 压力测试与空壳影子步骤一并从比选卡撤下，内部证据链与来源标记保留；卡片结论如实写「仅供参考：本系统不下发控制指令」，不显示英文状态码 |

---

## 4. 任务总表（Wave 1 ～ Wave 6，共 23 个实施单元）

> **开工纪律**：负责人 2026-11-26 授权复核现有工作并续做。实施先占位，依赖项按完成门交接。严守四组连环锁顺序：
> - **连环锁 A（模型上岗链）**：必须先完成 `W4-2`（特征契约、校准、原始空间新颖度、小样本适用域），再执行 `W4-3` 解封 `Q-209` 上岗门，随后在 `W4-4` 接通依赖合格模型的后台专业引擎；
> - **连环锁 B（决策比选链）**：`W5-3` 须将 `Q-159` 快照绑定与 `Q-051~053, Q-066, Q-067, Q-091` 一次性整串同修；
> - **连环锁 C（图谱就绪链）**：`W3-3` 须将 `Q-144, Q-157, Q-158, Q-205` 同批闭环；
> - **连环锁 D（证据安全红线链）**：`W5-1` 解封 `Q-202①` 时必须同提交落地 `Q-202②`（`safety === 'EXCEEDED'` 单调守卫）与 `Q-203`（`STALE` 失效传播）。
>
> **验证纪律（2026-11-28 负责人裁定，取代此前逐项、逐批验证）**：前期大部分工时耗在反复跑门上，自本日起**先把代码全部修完，最后统一测一次**。
> 1. **实施期每项只做两件事**：`npm run build`（类型检查即可，不跑测试链）＋ 本项「完成门与回退反例」列点名的新增/改动测试文件，**各跑一次**，通过即交接下一项。Python 引擎改动只跑被改引擎对应的单个 pytest 文件。
> 2. **实施期禁止**：`npm run verify`、`npm test` 全量、`npm run test:ui`、桌面冒烟与截图、性能/规模基准（百万行、五十万行这类）、为“再确认一下”重跑已通过的专项。回退反例照写，反例执行器与变异点落盘，**不逐项跑**，留到统一门批量跑。
> 3. **依赖列改按“代码已落地”交接**：上游项代码合入工作区且本项点名测试通过即视为可接，不再等上游的完整门收据。连环锁 A–D 的**同提交/先后顺序**约束不变。
> 4. **数据库、安全、鉴权、跨模块须跑完整门的契约要求，统一由 `W6-3` 那一次完整门满足**，不在各项重复执行。
> 5. **统一门出红时**：先用展开链（遇红继续）一次看全所有红点 → 按根因批量修 → 只复跑红过的测试文件 → 最后只再跑一次完整 `verify` + `test:ui`。不得每修一个红就重跑整条 `verify`。
> 6. 状态写法：代码与点名测试完成、尚待统一门的项标 `🔄 代码完成·待统一门`，统一门数字 `exit 0` 后一并改 `✅`。
>
> **剩余执行顺序（按代码依赖整合为五批，批内可并行，批间串行）**：
>
> | 批次 | 任务 | 说明 |
> |---|---|---|
> | 甲 · 数据与图谱 | `W3-2` 余项 → `W3-3` → `W3-4` | `W3-3` 是连环锁 C，`W4-1/W4-5/W5-1` 都等它 |
> | 乙 · 规则与模型上岗 | `W4-1` ‖ `W4-2` → `W4-3`；`W5-2` 可同批并行 | `W4-2 → W4-3` 为连环锁 A 强顺序；`W5-2` 只依赖已落地的 `W2-1` |
> | 丙 · 后台引擎复活 | `W4-4` ‖ `W4-5` ‖ `W5-1` ‖ `W5-4` | 互不改同一文件；`W5-1` 为连环锁 D 同提交 |
> | 丁 · 决策与壳层 | `W5-3` → `W6-1` → `W6-2` | `W5-3` 为连环锁 B，须等 `W4-4` 与 `W5-1` |
> | 戊 · 唯一统一门 | `W6-3` | 全部反例批量跑 → 治理链 → 完整 `verify` / `test:ui` / `verify:release` / `ipc:contract` / `test:docs-truth`，按第 5 条处理红点，全绿后统一标 `✅` 并出包 |
>
> **Opus 方案**：`W3-4`、`W4-2`、`W4-4`、`W5-3` 的设计决定、子项拆分、点名测试与待拍板点见 [`Opus方案-W3-4-W4-2-W4-4-W5-3.md`](Opus方案-W3-4-W4-2-W4-4-W5-3.md)；四项共用「后台增强证据先算好落库、构建时只读」底座，由 `W3-4` 首建。

### 4.1 Wave 1 · 发布阻断清零、许可证履约、迁盘卸载与异机恢复底座（16 条 `Q` + `S-06③`）

| ID | 状态 | 优先级 | 模型 | 任务内容与绑定台账 | 文件所有权边界 | 依赖 | 完成门与回退反例 |
|---|---|---|---|---|---|---|---|
| W1-1 | ✅ | P0 | —（已完成） | **发版源码包、IPC 契约治理与构建编排提速**（`Q-231, Q-236, Q-237, Q-240` + `S-06③`）：清退 Git 跟踪的 `scripts/license-tool.exe` 与根目录杂物，处理 `build/installer.nsh` 使真实仓库 `source:package` 通过；对改为纯主进程后台内部调用而无需 IPC 外壳的旧通道收口清理、核销 136 条过期豁免并移除 `test/v57-w1-w2-ipc-contract.js` 的 `'2026-07-14'` 冻结日期；调整 `release-windows.yml` 先对 `ml_server.exe` 签名再生成 `ml-artifact-manifest.json`、超时调至 180 分钟，补齐 `package-lock.json` `integrity`；将 `verify:body` 改为单次构建 Node 编排器，清理确认无引用的死文件与 `AGENT_REPO_GUIDE.md` 漂移，移除 `v64-o64-4` 反激励断言 | `scripts/create-source-package.js`, `scripts/ipc-contract-check.js`, `.github/workflows/release-windows.yml`, `package.json`, `package-lock.json`, `test/p1-source-package.js`, `test/v57-w1-w2-ipc-contract.js`, `test/v64-o64-4-page-split.js`, `docs/reference/AGENT_REPO_GUIDE.md` | — | 真实仓库 `ROOT` 执行 `source:package` exit 0；无冻结日期下 `npm run ipc:contract` exit 0；升级门禁反例转红 |
| W1-2 | 🔄 代码完成·待统一门（Codex / GPT-6；专项已过，不再单独复跑） | P1 | Codex 已写 · 统一门前 Opus 复核 | **许可证三档特性履约与首启激活向导收口**（`Q-230, Q-235`）：抽取注册机与主程序共享的三档 `TIER_FEATURES` 常量，补齐企业版缺失的 `cognigraph.edit / dxf.import / causal.dag / graphrag.inference` 4 键；修复硬过期状态卡仍显示绿勾「已激活」及 16 个行业包英文编码直接上屏；首启向导改为完成或显式跳过时才写完成标记，Windows 机器码改读注册表 `MachineGuid` 且 `'unknown'` 禁入持久缓存 | `scripts/license-issuer.js`, `src/services/license-service.ts`, `src/shared/license-tier-features.json`, `src/renderer/pages/page-license-center.js`, `src/renderer/pages/onboarding-wizard.js` 与关联授权 IPC、导入页 | — | 三档签发与前端特性集逐键相等；硬过期显示红色已过期；首启中途关闭重开仍进向导 |
| W1-3 | 🔄 代码完成·待统一门（Codex / GPT-6；专项已过，不再单独复跑） | P1 | Codex 已写 · 统一门前 Opus 复核 | **Windows 在线迁盘、NSIS 中文卸载、清库真备份与存量迁移对齐**（`Q-160, Q-161, Q-232, Q-238`）：`logger.ts` 增加 `closeLogStream()` 修复 Windows 在线迁移数据目录 `EBUSY`；NSIS `installer.nsh` 卸载提示文件改用带 BOM 的 `UTF-16LE` + `FileReadUTF16LE` 并加 `chemical-decision.db` 特征文件护栏；一键清库接入真实无弹窗加密快照与动态外键拓扑，为 `task-cascade-policy.ts` 补齐 4 张软外键引用表；新增迁移补齐存量库缺失的 `idx_op_cycles_node` 索引并加固 `v049` `try/finally` | `src/main/logger.ts`, `src/main/ipc/data-location.ts`, `src/main/ipc/system.ts`, `src/services/task-cascade-policy.ts`, `src/main/db-migrations.ts`, `src/main/migrations/*`, `build/installer.nsh`, `test/v66-r66-uninstall-wipe.js` | — | 在线迁盘流关闭重开无 `EBUSY`；中文目录卸载护栏单测通过（反例退回 ANSI 转红）；迁移新库/升级/回滚/反向脚本门通过 |
| W1-4 | 🔄 代码完成·待统一门（Codex / GPT-6；专项已过，不再单独复跑） | P1 | Codex 已写 · 统一门前 Opus 复核 | **异机备份密钥环恢复、离线协作包完整度与 90 天双库审计自愈**（`Q-165, Q-166, Q-167, Q-172, Q-229, Q-234`）：备份三件套附带受备份主密码保护的密钥环信封，解决异机/重装恢复后 `protectedSettingsSecretService` 死锁与备份验证失败；补齐 `.cgxpack` 的 `binding_form/binding_json` 列与前端验签状态提示；为 `archive.db` 增加 `audit_archive_anchors` 启动对账自愈与跨 90 天联合查询；修复重识别风险去重算式、审计页 200 条上限与配置变更集回退文案 | `src/services/backup-service.ts`, `src/services/protected-settings-secret-service.ts`, `src/services/archive-maintenance-service.ts`, `src/repositories/audit-repository.ts`, `src/services/collab-pack-service.ts`, `src/renderer/pages/page-audit-center.js`, `src/renderer/pages/page-config-changeset.js` | W1-3 | 模拟清空 DPAPI 密钥环后用备份主密码恢复成功；半归档崩溃自愈与锚点防删库断言通过（撤回信封或自愈逻辑转红） |

### 4.2 Wave 2 · 外发脱敏保密红线、逆向还原算术与离线双机同源收口（13 条 `Q` + `S-01, S-04`）

| ID | 状态 | 优先级 | 模型 | 任务内容与绑定台账 | 文件所有权边界 | 依赖 | 完成门与回退反例 |
|---|---|---|---|---|---|---|---|
| W2-1 | 🔄 代码完成·待统一门（Codex / GPT-6；专项与桌面 UI 已过，不再单独复跑） | P0 | Codex 已写 · 🔴 Opus 独立复核 | **🔴 六层白名单脱敏与在线/离线/预览三方同源出境门**（`Q-107, Q-174, Q-175, Q-210, Q-213` + `S-01, S-04`）：将第 3/4/5 层脱敏改为白名单投影（彻底剥离 `deviation_value / target_deviation_ratio` 及第 3 层残留 `setpoint/avg/min/max`，防联立反解 C 类真值），纳管 `cycle_context`、`computed_fields` 及后续后台复活证据块（R54）并在 C5 门识别 `result_code`，登记用户名纳入身份投影，禁止云端拼入本地 `plant_doc`；抽取在线直连与 `cdp:export` 100% 共用的 `prepareAuthorizedOutboundEnvelope()`；`desensitization:previewFull` 复用云端请求预构建与任务类型激活模板，解除普通账号遇未覆盖字段弹回死锁；`audit:deleteDesensitizationRule` 补 `requireAdmin()`，`model:enqueue` 纳入 `ALWAYS_STEP_UP_OPS`，`CdpGateway` 回传配置遮罩 `apiKey` | `src/services/desensitization-pipeline.ts`, `src/services/task-context-builder.ts`, `src/services/outbound/*.ts`, `src/services/cdp-export-service.ts`, `src/main/ipc/audit.ts`, `src/main/ipc-capabilities.ts`, `src/renderer/modules/desens-preview-modal.js`, `CdpGateway/src/main/index.ts` | W1-1 | 外发载荷零 C 类真值与可反解偏差比；预览/直连/`.cdp` 三路门禁与请求体同源断言通过；任一越界字段混入或旁路门禁立即转红 |
| W2-2 | 🔄 代码完成·待统一门（Codex / GPT-6；专项已过，不再单独复跑） | P1 | Codex 已写 · 🔴 Opus 独立复核 | **🔴 逆向还原算术修正与离线多包盐/伪名词表快照固化**（`Q-211, Q-212`）：统一 `P1_DEVIATION` 提示词与逆变换的百分数比例口径及负目标值上下界翻转；`filterValidRecommendations` 保留单边 `null` 不填 `0`；负值仿射与裁剪改用 `Math.abs(value) * 0.2` 有序区间；统一扰动随机种子；废除全库产品混排 `legacyMaterialAliases`，将每次导出 `.cdp` 的字段映射盐与 `{ alias -> canonical }` 词表快照随 `cdp_export_contexts` 按 `(task_id, input_manifest_sha256)` 落库，补全经验草稿 `assertNoOutboundAliases` 正则 | `src/services/desensitization-service.ts`, `src/services/outbound/outbound-identity-projection.ts`, `src/services/cdp-export-service.ts`, `src/services/experience-draft-service.ts`, `src/main/db-migrations.ts`（如需扩列） | W2-1 | `P1_DEVIATION` 正负目标值往返误差 `< 1e-9`、单边 `null` 保持 `null`；连续导出两份 `.cdp` 先导入旧回包仍精确匹配原盐与原词表（撤回快照转红） |
| W2-3 | 🔄 代码完成·待统一门（Codex / GPT-6；专项已过，不再单独复跑） | P1 | Codex 已写 · 统一门前 Opus 复核 | **`CdpGateway` 非流式 JSON 兼容、工具回路伪名反查、流式心跳看门狗与截断落库**（`Q-214, Q-215, Q-216, Q-217, Q-218, Q-219`）：`CdpGateway/src/main/chat-stream.ts` 按 `Content-Type` 兼容带换行的非流式 `application/json` 响应；修复网关脱敏预览字段路径、新增模型列表刷新、出网台账事件区分与 `.cdpr` 批量导出命名；工具回路反查 `F_<20hex>` 伪名并限制复盘纯文本兜底；`calling_model` 看门狗改按流式心跳与提供商真实超时回收并识别 `'MODEL_CALL_STALLED'`；截断标记结构化落入任务分析快照与建议行 | `CdpGateway/src/main/chat-stream.ts`, `CdpGateway/src/renderer/*`, `src/services/external-model-call-service.ts`, `src/services/calling-model-watchdog.ts`, `src/services/local-report-service.ts`, `src/renderer/pages/page-decision-center.js` | W2-1 | 带换行非流式 JSON 解析通过；离线回包/归档后截断横幅仍可见；长推理有心跳不被看门狗误杀 |

### 4.3 Wave 3 · 数据摄入、多单位换算、组态就绪、19 个行业包与后台自动物料衡算（61 条 `Q` + `S-05①, S-06①②`）

| ID | 状态 | 优先级 | 模型 | 任务内容与绑定台账 | 文件所有权边界 | 依赖 | 完成门与回退反例 |
|---|---|---|---|---|---|---|---|
| W3-1 | 🔄 代码完成·待统一门（Codex / GPT-6；专项与 B5 规模门已过，不再单独复跑） | P1 | Codex 已写 · 统一门前 Opus 复核 | **文件解析边界、LIMS 多单位治理、冲突重算时序与历史读口批量化**（`Q-076, Q-194, Q-195, Q-196, Q-197, Q-198, Q-199, Q-200, Q-201, Q-233` + `S-06①②`）：LIMS 三步导入拦截或按 `(项目名, 单位)` 拆分同名多单位行，并在 `skip: true` 时跳过原始层单单位预检解锁更正；`csvRows` 补 `pendingQuote`、`inferLayout` 整串数值判断修复 `100-TI-1001` 长表误判、`excel-adapter` 接 `locateHeaderRow`；按 R51 下架未实现导入的 `04/08/09` 受控模板与 MES 空壳预览按钮，并在位号与化验导入中统一跳过受控模板示例行；修复 `RESOLVED_REPLACE` 双向判重、`publishMappingRevision` 同事务先写选择后入队重算及待重评持久化、位号台账换算系数冲突检测与增量合并；`HistorianFieldReadSqliteAdapter` 单页同步 SQL 批量化；异单位换算加 `1e-9` 容差，更正窗仅阻塞被改回执 | `src/services/file-adapters/*.ts`, `src/services/lims-operator-import-service.ts`, `src/services/lims-import-service.ts`, `src/services/handover-template-service.ts`, `src/services/historian-compact-observation-writer.ts`, `src/services/operator-mapping-confirmation-service.ts`, `src/services/tag-list-service.ts`, `src/services/automatic-mapping-decision-service.ts`, `src/services/historian-field-read-compact-adapter.ts` | W1-1 | 64KiB 跨块引号、`100-TI-1001` 长表、LIMS 多单位、`RESOLVED_REPLACE` 重算不重生、改映射重算立即读新选择全部单测通过；单页读口 SQL 次数 `< 15` |
| W3-2 | 🔄 代码完成·待统一门（Sonnet 子代理，2026-11-28；Q-127 第 7 点「三入口门槛不一」待业务裁定，其余已修；专项 test/v70-w3-2-remainder.js 7/7） | P2 | Sonnet | **稳态检测抗台阶优化与数据网关各面板交互收口**（`Q-001~007, Q-077, Q-083~085, Q-100, Q-101, Q-105, Q-106, Q-122~134, Q-189` + `S-05①`）：稳态检测采用抗离群差分自相关估计防单点台阶放宽阈值、修正短窗最小点数判据、PELT 前缀和中心化防大基数浮点相消并移入后台 Worker；按 R51 收起失效旧「位号映射」与残缺旧「化验报告」页签；修复越限回放曲线 UTC 8 小时左偏与越限建任务丢工艺/创建人、来源档案建档丢输入、停用不可恢复、跨工艺全选越界及网关其余列表/提示缺陷 | `src/services/steady-state-detector.ts`, `src/renderer/pages/page-data-gateway.js`, `src/renderer/modules/data-gateway/*.js`, `src/renderer/modules/operator-import-panel.js`, `src/main/ipc/historian.ts` | W3-1 | 台阶与短窗反例不再误判稳态；大基数低噪声序列 PELT 无负方差假变点；网关页签与越限回放交互闭环 |
| W3-3 | 🔄 部分完成（2026-11-28 · Sonnet 子代理第一轮已交 R50/R55 与主体修复；**补做轮因额度中断，现状未核**：Q-012、Q-087~089、Q-146/149/150、Q-186 第 2/3 点、Q-205 第 4 点、Q-206 两点、两个 .cgpack 生成器并入后处理逻辑仍待做；Opus 行业包量纲复核待做） | P1 | Sonnet 写 · Opus 复核（行业包量纲逐条判） | **【连环锁 C】公共量纲换算、组态计量就绪门与 19 个 `.cgpack` 资产重整**（`Q-011~013, Q-087~089, Q-104, Q-144~150, Q-157, Q-158, Q-186, Q-205, Q-206`）：修正静态体积 `L→m³` 1000 倍换算与自定义单位缓存失效；按 **R50** 打通新建/行业包字段绑节点、在测点语义弹窗补「确认映射」开关（`.cgpack` 预置默认已确认）、将实时双倍周期新鲜度移出离线文件模式基础图谱就绪门；修复标定有效期早 8 小时、删节点清绑定、组态检查按当前工艺同单位守恒、字典抽屉保存区域/工段带 `process_code` 及支持设备单边物理约束；补齐 `needle-coke-demo.cgpack` 6 条外发分级、修正 6 个包 C 类 `is_external_send=0` 与 17 个包跨量纲荒谬表达式，补全 `.cgpack` 导出再导入全列保真 | `src/services/industrial-quantity-service.ts`, `src/services/measurement-state-service.ts`, `src/services/graph-readiness-service.ts`, `src/services/industry-pack-service.ts`, `resources/industry-packs/*.cgpack`, `src/renderer/pages/page-process-graph.js`, `src/renderer/modules/process-graph/*.js` | W1-1 | 空库导入任意 19 个 `.cgpack` 后驾驶舱「图谱可用于分析」就绪门在离线文件导入后亮绿；19 包零跨量纲表达式、零漏分级、导出再导入无损保真 |
| W3-4 | 🔄 部分完成（2026-11-28 · 共用底座 Opus 已交 v122 + enrichment 服务 + 顶层键白名单；**其余子项（派生纯函数、runV2 多式与自批、编排器自动核准、提供者与投影、两方程 pytest）Sonnet 子代理因额度中断，尚未产出代码**） | P1 | Opus 方案 → Sonnet 写 · Opus 复核 | **【后台复活①】图谱拓扑自动物料衡算与 WLS 粗差协调静默接入**（`Q-008, Q-009, Q-010` + R49①/R54）：修复 `reconciliation.py` WLS 加权残差方差矩阵（`Q-008`）、单机模式自批死锁 `BAL_MODEL_NOT_APPROVED`（`Q-009`）与边界流股方向符号（`Q-010`）；界面零配置表单——后台直接从当前工艺图谱进出料节点同量纲流量/用量字段自动派生系统守恒模型并由 `系统·数据引擎` 核准，在训练样本准入（`archive-training-service`）与任务构建（`task-context-builder`）中自动运行静默平衡校验，将相对不平衡率与疑似粗差测点经脱敏白名单后注入分析证据（缺测点时静默跳过不阻断） | `src/services/reconciliation-service.ts`, `ml/engines/reconciliation.py`, `src/services/archive-training-service.ts`, `src/services/task-context-builder.ts` | W2-1, W3-3 | 进出料齐备且存在人为 25% 单表漂移粗差时，后台自动识别粗差测点并写入脱敏上下文证据；缺测点时零报错跳过 |

### 4.4 Wave 4 · 机理/规则、ML 特征/校准/上岗、五大休眠引擎后台复活与放大校准（70 条 `Q` + `S-03, S-05②③`）

| ID | 状态 | 优先级 | 模型 | 任务内容与绑定台账 | 文件所有权边界 | 依赖 | 完成门与回退反例 |
|---|---|---|---|---|---|---|---|
| W4-1 | ⬜ | P1 | Sonnet | **在线图谱二道规则拦截、结构化约束校核与机理温标折算**（`Q-042~050, Q-071, Q-094, Q-102, Q-118~121, Q-187, Q-220, Q-221`）：在线图谱两段式分支落库前接入 `checkRestoredRecommendations` 与硬违规剔除重验，补齐 `local_only` 任务、原料/产品及 `industrial_limits` 约束加载；带有效 `target_field_code` 的无区间建议纳入 `forbidden` 禁调拦截；修 `rule-engine-service.ts` G4 物料平衡列名 `from_node/to_node` 并限定当前工艺；修正燃爆裕度物理量比对、软约束按量程百分比计算、硬跨字段缺值标 `undetermined`；机理关联占位符绑定目标单位 `'K'` 修复 Arrhenius 公式温标错算；规则编辑弹窗补 `'global'` 作用域并联动表达式文本 | `src/services/rule-engine-service.ts`, `src/services/constraint-rule-binding.ts`, `src/services/constraint-compiler-service.ts`, `src/services/expression-rule-service.ts`, `src/services/mechanism-correlation-service.ts`, `src/services/external-model-call-service.ts`, `src/renderer/pages/page-rules-center.js` | W3-3 | 在线图谱硬违规建议被二道门拦截、无区间禁调字段被拦、Arrhenius 350℃ 按 `623.15 K` 精确计算（撤回任一转红） |
| W4-2 | ⬜ | P1 | Opus 主写（方案拆出的机械子项可交 Sonnet） | **【连环锁 A 前置】ML 特征契约统一、折内无泄漏训练、原始空间新颖度与小样本适用域**（`Q-014~016, Q-054~058, Q-060, Q-074, Q-075, Q-078~082, Q-223, Q-224, Q-227, Q-228` + `S-03, S-05②③`）：按工艺持久化统一输入特征列与训练配置（消除三条入池路径互相覆盖与重置），对齐任务训练与推理特征提取；将 `StandardScaler`、`KMeans` 与灰箱 OLS 基线全部移入 CV 折内拟合并补全主干特征归因；移除覆盖 CQR 的双重残差裕度，`CHECK_ONLY` 空预测标 `undetermined`，对齐 D 级数据质量拒答键；`psi_ref_stats` 改在原始物理空间统计并补 `target_ref_stats` 修复新颖度与 TrustScore D4；高维小样本约束 `max_k = min(d-1, n-2)` 并开启 `allow_nan=False` 杜绝 `Infinity` 永久拒答；封装不可变 `LoadedModelBundle` 原子切换与 `.pkl` `os.replace`；`ml:clearData` 补鉴权与侧车 `process_code` 校验，修 `bbn.py` 与 `dag.py` | `ml/server.py`, `ml/engines/training.py`, `ml/engines/predict.py`, `ml/engines/ood.py`, `ml/engines/applicability_domain.py`, `ml/engines/uncertainty.py`, `ml/engines/bbn.py`, `ml/engines/dag.py`, `src/main/ipc/ml.ts`, `src/main/ipc/ml-training.ts` | W3-1 | 特征列跨入口不覆盖、折内零泄漏、训练中心点预测新颖度接近 0、高维小样本 `n < d` 控制限有限不抛异常、训练推理并发无撕裂读 |
| W4-3 | ⬜ | P1 | Sonnet 写 · Opus 复核（上岗门不放水） | **【连环锁 A 收口】生产回测资格门解锁与模型治理/编排器收口**（`Q-072, Q-090, Q-103, Q-139~143, Q-204, Q-209`）：**必须在 `W4-2` 通过后执行**——补齐 `registrableMetrics` 的 `interval_calibration` 并对齐验证模式枚举（`group_batch / time_rolling / time_rolling_batch`）解开 `Q-209` 生产模型上岗死锁；手动重启侧车同步恢复 `mlEngineOrchestrator`；收口冠军挑战者评估、预测观测覆盖率与监控治理页缺陷 | `src/services/formal-training-run-service.ts`, `src/services/ml-production-backtest.ts`, `src/services/champion-challenger-service.ts`, `src/services/prediction-observation-service.ts`, `src/services/ml-service.ts`, `src/renderer/pages/page-ml-monitor.js` | **W4-2（强前置）** | 达标模型在正式模式走通预注册 → 训练 → 回测 → 影子期 → `QUALIFIED` 自动上岗全链；重启侧车后编排器继续运行 |
| W4-4 | ⬜ | P1 | Opus 方案 → Sonnet 分引擎写 · Opus 复核外发边界 | **【后台复活②】反推 SLSQP、局部增益/What-if、GP-BO 盲区诊断、PC 因果与根因/相似批次静默编排**（`Q-022, Q-023, Q-025, Q-026, Q-061~065, Q-222, Q-225` + R49②–⑤/R54）：**界面不设任何研究页签或手工配置表单**——① 修完 `reverse.py`（补灰箱基线、适用域校核、仅搜 `MV` 可调变量、最小改动正则、异步 `process_code` 校验），在反推/目标类任务且有合格本地模型时自动计算合规参考区间；② 修完 `whatIfSweep/Point` 与 `computeGainMatrix` 解析，在合格模型下自动为分析任务注入可调变量局部灵敏度及所属工况簇（`clusterInfo`）；③ 修完 `gpbo.py`（剔除 `__std` 列、限定 `MV` 安全框、修正 EI 与工艺隔离），接入 `mlEngineOrchestrator` 自动生成样本稀疏区人话提示写入引擎卡与 L3；④ 训练达标后自动运行按工艺隔离的 `dagAnalysis` 刷入 `dag_cached_topology:<process_code>` 接通 `task-context-builder` 因果块；⑤ 在 `REVIEW_DIAGNOSIS` 与越限任务中后台自动调用 `diagnosisService` + `similar_batches` 注入历史根因链与相似批次摘要；全部新增出境块接入 W2-1 脱敏白名单与 C2 预览 | `ml/engines/reverse.py`, `ml/engines/gpbo.py`, `ml/engines/similar_batches.py`, `src/services/ml-engine-orchestrator.ts`, `src/services/task-context-builder.ts`, `src/services/diagnosis-service.ts`, `src/services/desensitization-pipeline.ts` | **W2-1, W4-3（强前置）** | 有合格本厂模型时反推、灵敏度、GP-BO 提示、因果缓存全部后台自动产出且通过脱敏白名单断言；无合格模型时 ML 相关项 100% 静默跳过不阻断 |
| W4-5 | ⬜ | P2 | Sonnet 写 · Opus 复核 | **工艺放大推演量纲、相似准则、单边风险尾概率与真敏感度校准**（`Q-017~021, Q-069, Q-151, Q-152, Q-177, Q-178`）：限制同物理量纲计算放大倍数，修正相似准则目标级参数折算，修复 `assessRisk` 单边极值 `null` 转 `0` 致尾概率冲顶 100%，在有合格模型时后台自动接通真 Morris 全局敏感度并按 `run_id` 隔离，统一读取新放大推演任务表并清理死接口 | `src/services/scaleup-service.ts`, `src/services/scaleup-deduction-service.ts`, `src/services/scaleup-deduction-report.ts`, `src/renderer/pages/page-scaleup-center.js`, `src/main/ipc/dashboard.ts` | W3-3, W4-3 | 跨量纲放大被拒绝；仅设上限（`min=null`）正常工况尾概率不误报 100%；多目标敏感度各取真实目标曲线 |

### 4.5 Wave 5 · 生产证据门、任务生命周期冻结、自动多方案比选/反馈/SOP 与语料沙盘（63 条 `Q` + `S-02`）

| ID | 状态 | 优先级 | 模型 | 任务内容与绑定台账 | 文件所有权边界 | 依赖 | 完成门与回退反例 |
|---|---|---|---|---|---|---|---|
| W5-1 | ⬜ | P1 | Sonnet 写 · 🔴 Opus 独立复核 | **【连环锁 D】生产证据门安全越限单调守卫、配置变更失效传播与快照报告核验**（`Q-098, Q-110, Q-112, Q-193, Q-202, Q-203, Q-207, Q-208`）：解耦批次级输入证据快照与建议级 `MV` 可操作性，同提交在 `production-evidence-gate-service.ts` 增加 `safety === 'EXCEEDED'` 单调守卫严防被无安全限字段覆盖降级，并在图谱/规则/单位变更时触发 `artifactVersionService.propagate(..., 'STALE')`；决策页与报告附录对齐 C1 v2 与 B2 文件快照结构；任务报告读取分析冻结快照而非现值、统一转换 UTC 时间、补查 `'task'` 审计并将审计/合规/放大报告统一登记 `report_registry`；`localReportService` 校验 HTTP 2xx 状态码 | `src/services/production-evidence-gate-service.ts`, `src/services/artifact-version-service.ts`, `src/services/audit-pdf-service.ts`, `src/services/local-report-service.ts`, `src/services/report-evidence-service.ts`, `src/renderer/pages/page-decision-center.js` | W3-3, W4-1 | 含越安全限字段 + 后续无安全限字段时快照恒判 `EXCEEDED`（撤回守卫转红）；改规则后旧快照标 `STALE`；导出报告读冻结值不随改库漂移 |
| W5-2 | ⬜ | P1 | Sonnet | **任务结案数据冻结、任务编辑器工况图/资料注入与删除弹窗收口**（`Q-029, Q-036~038, Q-086, Q-097, Q-099, Q-108, Q-109, Q-111, Q-135~138, Q-184, Q-185, Q-191` + `S-02`）：对已出结果/已决策/已归档任务禁止静默覆写三张输入值表（修改须克隆新任务或显式重开失效），对齐复盘任务必填校验；补齐编辑器本地补充资料对本地模型的注入、解包工况事件节点并补齐五处删除确认 `closeModal()`；`assertOwnsSubRecord` 改用 `assertPositiveInt` 拦截字符串 ID 绕过 | `src/main/ipc/task.ts`, `src/main/ipc/process.ts`, `src/repositories/task-repository.ts`, `src/renderer/pages/page-task-center.js`, `src/renderer/pages/page-task-data-editor.js` | W2-1 | 已决策/归档任务调用写值 IPC 被拒绝（反例放行转红）；本地模型收到补充资料文本；编辑器事件图与删除弹窗正常闭合 |
| W5-3 | ⬜ | P1 | Opus 方案与整合 · Sonnet 写界面 | **【连环锁 B + R48/R52】决策详情只读化、后台自动多方案比选卡、驳回因果闭环与独立 SOP 生成**（`Q-027, Q-028, Q-039~041, Q-051~053, Q-066~068, Q-070, Q-073, Q-091, Q-092, Q-095, Q-096, Q-113~117, Q-153~155, Q-159, Q-188, Q-190, Q-192`）：打开决策详情只读历史规则快照不再重复写审计日志；按 **R48/R49③** 将决策流水线改造为免手工填表的后台自动比选卡——绑定 `evidence_snapshot_id`、无合格本地模型时整块静默隐藏、有合格本地模型时后台自动对 AI 建议区间的保守/居中/激进/维持现状四点调用 `whatIfPoint` 预测区间、适用域与安全裕度生成只读比选证据、移除空壳影子步骤；前端发送完整驳回标签结构打通 BBN 因果边与经验草稿，修正含驳回任务的复盘结论；按 **R52** 恢复独立于经济模块的「生成 SOP 草稿」按钮 | `src/services/decision-pipeline-orchestrator.ts`, `src/main/ipc/pipeline.ts`, `src/main/ipc/rule.ts`, `src/services/experience-draft-service.ts`, `src/services/sop-service.ts`, `src/renderer/pages/page-decision-center.js`, `src/renderer/pages/page-feedback-center.js`, `src/renderer/pages/page-case-review.js` | W4-4, W5-1 | 有合格模型时自动产出四点真实区间比选卡且绑定快照 ID、无合格模型时零渲染；驳回建议后 `causal_edges` 与经验草稿同步生成；经济关闭时可生成工艺包络 SOP |
| W5-4 | ⬜ | P2 | Sonnet（受控档开关 Opus 复核） | **沙盘培训解锁、语料定稿自动验证、知识库 RAG 后台检索与受控档切换开关**（`Q-162~164, Q-168~171, Q-173, Q-226` + R49⑤/R53）：`window._sandboxActive === true` 时放行进入沙盘培训页，修正培训评分 0 动作满分与收率提升反扣分；任务采纳定稿且反馈达标时后台自动置蒸馏语料 `validated = 1` 打通 SFT/DPO 导出与 Few-Shot 注入；打通本地知识库详情预览、新增文档后台自动嵌入与 `rag.py` TF-IDF 持久化，并在本地模型/已核准规程场景自动检索注入上下文；按 **R53** 在「系统设置 → 安全」增加管理员切换单机档/受控档开关并实时联动侧栏与职责授权；修正系统设置日期/水印枚举、通知开关与锁屏时长，支持模型配置新建 `local` 端点，修复内嵌提示词页切换栏与局部刷新 | `src/services/distillation-corpus-repository.ts`, `src/repositories/local-knowledge-repository.ts`, `ml/engines/rag.py`, `src/main/sandbox-mode.ts`, `src/services/training-service.ts`, `src/services/settings-control-service.ts`, `src/renderer/pages/page-settings.js`, `src/renderer/pages/page-model-config.js`, `src/renderer/pages/page-prompt-center.js` | W4-2 | 侧车重启后 `rag.py` 检索仍命中持久索引；采纳反馈达标后导出语料非空；受控档开关切换后侧栏「模型治理」即时显隐 |

### 4.6 Wave 6 · 渲染壳层公共基础设施、轻量常驻回归套件与整仓总门禁收口（10 条 `Q`）

| ID | 状态 | 优先级 | 模型 | 任务内容与绑定台账 | 文件所有权边界 | 依赖 | 完成门与回退反例 |
|---|---|---|---|---|---|---|---|
| W6-1 | ⬜ | P1 | Sonnet | **共享 X6 按需加载、弹窗 `onClose` 结算防挂死与前端四套字典缓存统一**（`Q-176, Q-179, Q-180`）：在 `app.js` 抽取共享 `ensureX6Runtime()` 恢复操作员在决策页结论上图与任务编辑器工况图的 P&ID 渲染；为 `showModal` 补 `onClose` 结算钩子根治 `Esc`/遮罩/`×` 导致二次验证与冲突选择 `await` 永久挂死，取消自定义单位恢复原值；合并四套前端字典缓存至 `invalidateAllFieldCaches()`，收紧 `safeParseFloat` 拒绝 `Infinity` 与千分位截断 | `src/renderer/app.js`, `src/renderer/ui-components.js`, `src/renderer/modules/format-quantity.js`, `src/renderer/pages/page-decision-center.js`, `src/renderer/pages/page-task-data-editor.js` | W5-2, W5-3 | 普通账号首屏直进决策页 P&ID 正常渲染；弹窗按 `Esc` 关闭后二次密码/冲突选择 Promise 立即以取消结算不挂死；改字段精度后跨页立即刷新 |
| W6-2 | ⬜ | P2 | Sonnet | **路由 `navSeq` 防串页、全站跳决策统一辅助与驾驶舱/待办/命令面板收口**（`Q-059, Q-093, Q-156, Q-181, Q-182, Q-183, Q-239`）：引入递增路由序号 `navSeq` 串行化脚本懒加载、状态恢复与单次渲染；提供 `openDecisionForTask(taskId)` 打通全站五处跳决策详情；修复驾驶舱预注册门槛按需加载、待办中心筛选计数、搜索框中文输入法 `compositionend` 保护与 `Ctrl+K` 命令面板可见性过滤 | `src/renderer/app.js`, `src/renderer/modules/command-palette.js`, `src/renderer/pages/page-dashboard.js`, `src/renderer/pages/page-attention-center.js` | W6-1 | 快速连续切页无旧页内容串入或双次挂载；五处入口点击均直达对应任务决策详情；单机档 `Ctrl+K` 不列出隐藏页面 |
| W6-3 | ⬜ | P0 | 跑门不限 · 红点归因 Opus | **45 项轻量常驻回归套件合入、全量门禁总收口与新机器测试出包**（全波次收口；**本战线唯一一次完整门**，按第 4 节验证纪律第 4、5 条执行：先批量跑全部已落盘反例，再展开链一次看全红点、按根因批量修、只复跑红过的文件，最后一次完整门）：核对 5 个毫秒级纯 Node / `:memory:` SQLite / Python 聚合测试文件（`audit-outbound-desens-restore`、`audit-ingestion-units-packs`、`audit-rules-scaleup-evidence`、`audit-ml-governance-python`、`audit-delivery-backup-license`）与 3 个就地升级门禁脚本全部接入 `npm test` 且撤回关键修复转红；完整跑通 `npm run verify`、`npm run ipc:contract`、`npm run test:docs-truth`、`npm run test:ui` 与 `npm run verify:release` 全部取得数字 `exit 0`；重新构建主程序与外发网关功能测试包供第 5 节装机验收 | `test/audit-*.test.js`, `package.json` | W1-1 ～ W6-2 全部完成 | 完整 `verify`、`ipc:contract`、`test:docs-truth`、`test:ui`、`verify:release` 全部数字 `exit 0`；新安装包哈希、运行文件与隔离首启核验通过 |

---

## 5. 承接 V6.9 未完成项

### 5.1 V6.9 已落地代码项的独立源码审查结论与残余并入映射

V6.9 中处于 `🔄 待独立复核 / 待统一完整门` 的代码实现项（`F0–F6, F8`、`G1–G12`、`I0–I4`、`U1–U7, U9`、`T1–T25`）已由十三轮全仓源码深审与首轮独立盲审完成逐文件非实现者复核；其中检出的全部残余边界缺陷已具名并入本清单第 4 节对应波次（待 `W6-3` 统一完整门通过后一并收口仓库第一轴）：

| V6.9 原组与行号 | 独立审查发现的残余边界问题 | 本清单承接任务行 | 备注 |
|---|---|---|---|
| `F0–F6, F8` / `I1`（读法层统一与长表） | CSV 64KiB 跨块 `""` 转义崩溃、`100-TI-1001` 数字前缀位号长表误判宽表、Excel 空列表头错位（`Q-198`） | `W3-1` | `F7`（分号/Tab/UTF-16/千分位）按 R37 维持 `⏸`，现场真实遇到再开 |
| `I0` / `I2`（止血、化验部分接收与位号表） | LIMS 同名多单位混排与跳过解锁（`Q-194, Q-195`）、受控模板第 5 行示例行（`Q-196`）、位号表跨已批准档案漏检 `scale/offset` 与全量替换（`Q-201`） | `W3-1` | — |
| `I3` / `G7`（原值层与改对应重算） | `publishMappingRevision` 先入队后写列选择致同步重算读旧状态、崩溃漏跑质量重评（`Q-200`） | `W3-1` | — |
| `I4` / `G8` / `G10` / `G11`（按读数去重与 v119 紧凑存储） | `RESOLVED_REPLACE` 单向查历史重生反向冲突（`Q-199`）、`HistorianFieldReadSqliteAdapter` 单页 5 万次同步 SQL（`Q-233`）、异单位浮点容差与更正窗波及好回执（`S-06①②`） | `W3-1` | — |
| `G1–G6, G9, G12`（两段式降级、引擎重检、手工经验隔离、网关流式等） | 手工经验/字典区域漏存 `process_code`（`Q-186`）、`CdpGateway` 遇含换行非流式 JSON 崩溃（`Q-217`）、136 条过期 IPC 豁免（`Q-236`） | `W1-1, W2-3, W3-3` | — |
| `U1–U7, U9`（设置门卫、放大滚动、人话下拉、首启激活页） | 首启向导挂载即写完成标记、Windows 机器码超时缓存 `'unknown'`（`Q-235`）、前端裸枚举与缓存刷新（`Q-180`） | `W1-2, W6-1` | — |
| `T1–T25`（截断、看门狗、伪名还原、网关发送确认等） | 截断仅存审计表（`Q-216`）、看门狗队列免检与长推理误杀（`Q-215`）、三套内存别名错还原与离线缺词表快照（`Q-212`）、网关预览路径与批量导出覆盖（`Q-218, Q-219`）、侧车手动重启未恢复编排器（`Q-140`） | `W2-2, W2-3, W4-3` | — |

### 5.2 外部装机、真机上手与历史承接项（独立于源码第一轴）

| ID | 状态 | 原行 | 剩余工作 | 依赖 | 完成门 |
|---|---|---|---|---|---|
| V69-N3 | ⬜ | V6.9 N3 | V7.0 全波次修复通过 `W6-3` 后重新构建主程序与外发网关安装包，本机独立用户目录装机复验后交新机器测试 | W6-3 | 包内文件哈希与构建一致；本机隔离装机首启、激活、导入、分析跑通 |
| V69-N1 | ⬜ | V6.9 N1 / H2 | 负责人在新机器按 R47 新装机测试清单执行：正式生产模式、空库、激活、导入、分析到决策、恢复与边界 | V69-N3 | 清单逐项记录通过 / 失败与截图；无未归因阻断 |
| V69-N2 | ⬜ | V6.9 N2 | 陌生格式真机专项：用 Excel「另存为 CSV」（GBK）并改中文列名后在新机器安装包导入 | V69-N3 | 预览、确认、正式导入全通并留存截图与日志 |
| V69-I5 | ⬜ | V6.9 I5 / U8 | 按 R35 验收：未接触过本软件的人员使用安装包 + 授权 + 工厂报表 + 点表从首份导入走到首次分析 | V69-N3 | 如实记录提问次数、屏幕可答性与返工次数，由负责人判定门槛 |
| V69-N4 | ⏸ | V6.9 N4 | 沙箱或任务锁定仅本地时，用真实本地大模型服务走完一次分析 | 本地大模型环境 | 待具备本地大模型推理服务环境后执行 |
| V69-H1 | ⬜ | V6.9 H1 / H4 / H5 / H3 | V6.8 遗留安装态收据核销（C2 连续外发沿用、T5–T6 交付库首启、T7 连续请求首段预算及 Z2 五岗位模拟缺陷复验） | W2-1, W6-3 | 随 `V69-N3` 新包复验核对收口，不冒充生产现场签审 |

---

## 6. 全量台账双向核销索引（`Q-001` ～ `Q-240` + `S-01` ～ `S-06`）

> 总计 `240` 条 `Q` 编号 = **233 条活跃修复项（100% 落入 `W1-1` ～ `W6-2`，0 遗漏、0 挂起）** + **7 条不在范围项（已下线经济模块 `Q-024, Q-030~Q-035`）**；另加 **6 项首轮盲审轻量补丁（`S-01` ～ `S-06`）**。

| 台账区间 | 条数 | 归属任务单元逐号映射 |
|---|---:|---|
| `Q-001` ～ `Q-007` | 7 | 全部归 **`W3-2`**（稳态检测抗台阶、短窗与后台线程） |
| `Q-008` ～ `Q-010` | 3 | 全部归 **`W3-4`**（后台复活①：图谱拓扑自动物料衡算与 WLS 粗差协调） |
| `Q-011` ～ `Q-013` | 3 | 全部归 **`W3-3`**（体积 `L→m³` 换算与自定义单位缓存失效） |
| `Q-014` ～ `Q-016` | 3 | 全部归 **`W4-2`**（ML 训练特征与基础校验） |
| `Q-017` ～ `Q-021` | 5 | 全部归 **`W4-5`**（工艺放大推演量纲、相似准则与敏感度） |
| `Q-022`, `Q-023`, `Q-025`, `Q-026` | 4 | 全部归 **`W4-4`**（后台复活②：目标反推 SLSQP 与局部灵敏度） |
| `Q-024`, `Q-030` ～ `Q-035` | 7 | **不在范围**（随 `COGNIG_ECONOMICS` 暂时下线，保留 `tsc` 编译保鲜，待经济模块重新启用时处理） |
| `Q-027`, `Q-028` | 2 | 全部归 **`W5-3`**（决策与反馈统计） |
| `Q-029`, `Q-036` ～ `Q-038` | 4 | 全部归 **`W5-2`**（任务状态机与结案数据冻结） |
| `Q-039` ～ `Q-041` | 3 | 全部归 **`W5-3`**（驳回因果边、经验闭环） |
| `Q-042` ～ `Q-050` | 9 | 全部归 **`W4-1`**（规则引擎燃爆裕度、软硬约束与表达式） |
| `Q-051` ～ `Q-053` | 3 | 全部归 **`W5-3`**（连环锁 B：多方案自动比选卡改造） |
| `Q-054` ～ `Q-058`, `Q-060` | 6 | 全部归 **`W4-2`**（连环锁 A 前置：特征契约、折内灰箱与归因） |
| `Q-059` | 1 | 归 **`W6-2`**（驾驶舱指标与展示） |
| `Q-061` ～ `Q-065` | 5 | 全部归 **`W4-4`**（后台复活②：GP-BO 样本稀疏区诊断） |
| `Q-066`, `Q-067` | 2 | 全部归 **`W5-3`**（连环锁 B：多方案比选安全裕度与排序） |
| `Q-068`, `Q-070`, `Q-073` | 3 | 全部归 **`W5-3`**（决策、反馈与驳回标签消费） |
| `Q-069` | 1 | 归 **`W4-5`**（放大推演边界） |
| `Q-071` | 1 | 归 **`W4-1`**（规则约束校核） |
| `Q-072` | 1 | 归 **`W4-3`**（模型治理评估） |
| `Q-074`, `Q-075`, `Q-078` ～ `Q-082` | 7 | 全部归 **`W4-2`**（连环锁 A 前置：三路入池特征统一、校准双重裕度与 D 级拒答） |
| `Q-076` | 1 | 归 **`W3-1`**（时序冲突裁决双向判重） |
| `Q-077`, `Q-083` ～ `Q-085` | 4 | 全部归 **`W3-2`**（配对与数据网关展示） |
| `Q-086`, `Q-097`, `Q-099` | 3 | 全部归 **`W5-2`**（任务列表与编辑器校验） |
| `Q-087` ～ `Q-089` | 3 | 全部归 **`W3-3`**（标定有效期时区与组态语义） |
| `Q-090`, `Q-103` | 2 | 全部归 **`W4-3`**（模型监控与治理） |
| `Q-091`, `Q-092`, `Q-095`, `Q-096` | 4 | 全部归 **`W5-3`**（决策比选与反馈复盘） |
| `Q-093` | 1 | 归 **`W6-2`**（待办中心计数与筛选） |
| `Q-094`, `Q-102` | 2 | 全部归 **`W4-1`**（规则中心交互与作用域） |
| `Q-098` | 1 | 归 **`W5-1`**（报告读取冻结快照） |
| `Q-100`, `Q-101`, `Q-105`, `Q-106` | 4 | 全部归 **`W3-2`**（数据网关导入面板） |
| `Q-104` | 1 | 归 **`W3-3`**（工艺组态展示） |
| `Q-107` | 1 | 归 **`W2-1`**（外发脱敏预览与规则） |
| `Q-108`, `Q-109`, `Q-111` | 3 | 全部归 **`W5-2`**（任务中心与数据编辑） |
| `Q-110`, `Q-112` | 2 | 全部归 **`W5-1`**（报告时间与证据呈现） |
| `Q-113` ～ `Q-117` | 5 | 全部归 **`W5-3`**（决策详情只读化与反馈经验） |
| `Q-118` ～ `Q-121` | 4 | 全部归 **`W4-1`**（规则编辑与参数边界） |
| `Q-122` ～ `Q-134` | 13 | 全部归 **`W3-2`**（来源档案、越限回放与旧双轨页签下架） |
| `Q-135` ～ `Q-138` | 4 | 全部归 **`W5-2`**（任务编辑器事件节点与删除弹窗） |
| `Q-139` ～ `Q-143` | 5 | 全部归 **`W4-3`**（模型治理、侧车重启恢复编排器） |
| `Q-144` ～ `Q-150`, `Q-157`, `Q-158` | 9 | 全部归 **`W3-3`**（连环锁 C：测点绑定、映射确认、离线新鲜度、删节点清绑定与单边极值） |
| `Q-151`, `Q-152` | 2 | 全部归 **`W4-5`**（放大推演界面与敏感度隔离） |
| `Q-153` ～ `Q-155`, `Q-159` | 4 | 全部归 **`W5-3`**（独立 SOP 草稿生成、复盘结论与运行清单绑快照） |
| `Q-156` | 1 | 归 **`W6-2`**（驾驶舱只读卡片） |
| `Q-160`, `Q-161` | 2 | 全部归 **`W1-3`**（Windows 在线迁盘 `EBUSY` 与一键清库真备份/级联） |
| `Q-162` ～ `Q-164`, `Q-168` ～ `Q-171`, `Q-173` | 8 | 全部归 **`W5-4`**（语料自动验证、知识库预览嵌入、沙盘解锁评分、系统设置、模型配置与受控档开关） |
| `Q-165` ～ `Q-167`, `Q-172` | 4 | 全部归 **`W1-4`**（90 天双库审计自愈、重识别风险公式、审计分页与变更集文案） |
| `Q-174`, `Q-175` | 2 | 全部归 **`W2-1`**（`previewFull` 同源预构建与普通账号未覆盖字段提示） |
| `Q-176`, `Q-179`, `Q-180` | 3 | 全部归 **`W6-1`**（共享 X6 加载、弹窗 `onClose` 防挂死与四套字典缓存统一） |
| `Q-177`, `Q-178` | 2 | 全部归 **`W4-5`**（放大 `assessRisk` 单边 `null` 尾概率与新表统一读取） |
| `Q-181` ～ `Q-183` | 3 | 全部归 **`W6-2`**（路由 `navSeq` 防串页、五处跳决策详情与待办中心） |
| `Q-184`, `Q-185`, `Q-191` | 3 | 全部归 **`W5-2`**（任务列表与编辑器本地资料注入） |
| `Q-186` | 1 | 归 **`W3-3`**（字典抽屉保存区域/工段带 `process_code`） |
| `Q-187` | 1 | 归 **`W4-1`**（规则编辑 `'global'` 作用域） |
| `Q-188`, `Q-190`, `Q-192` | 3 | 全部归 **`W5-3`**（决策、反馈与案例复盘 SOP 经济解耦） |
| `Q-189` | 1 | 归 **`W3-2`**（数据网关提示与交互） |
| `Q-193`, `Q-202`, `Q-203`, `Q-207`, `Q-208` | 5 | 全部归 **`W5-1`**（连环锁 D：生产证据门单调守卫、`STALE` 传播、报告登记与状态码校验） |
| `Q-194` ～ `Q-201` | 8 | 全部归 **`W3-1`**（LIMS 多单位、模板示例行跳过、MES 桩下架、文件解析边界、双向冲突与改映射重算时序） |
| `Q-204`, `Q-209` | 2 | 全部归 **`W4-3`**（连环锁 A 收口：`registrableMetrics` 透传 `interval_calibration` 解锁生产资格门） |
| `Q-205`, `Q-206` | 2 | 全部归 **`W3-3`**（19 个 `.cgpack` 资产重整与导出再导入全列保真） |
| `Q-210`, `Q-213` | 2 | 全部归 **`W2-1`**（六层白名单防反解与直连/`.cdp` 同源出境门） |
| `Q-211`, `Q-212` | 2 | 全部归 **`W2-2`**（`P1_DEVIATION`/负数/单边 `null` 逆变换与多 `.cdp` 盐/词表快照） |
| `Q-214` ～ `Q-219` | 6 | 全部归 **`W2-3`**（工具回路伪名反查、流式心跳看门狗、截断落库与 `CdpGateway` 非流式 JSON 兼容） |
| `Q-220`, `Q-221` | 2 | 全部归 **`W4-1`**（在线图谱二道拦截、无区间禁调与 Arrhenius `'K'` 温标） |
| `Q-222`, `Q-225` | 2 | 全部归 **`W4-4`**（后台复活②：`whatIfSweep/Point` 解析与异步反推 `process_code` 校验） |
| `Q-223`, `Q-224`, `Q-227`, `Q-228` | 4 | 全部归 **`W4-2`**（原始空间 `psi_ref_stats`、高维小样本 `max_k` 防 `inf` 与不可变模型 Bundle 并发切换） |
| `Q-226` | 1 | 归 **`W5-4`**（`rag.py` TF-IDF 索引持久化与后台检索） |
| `Q-229`, `Q-234` | 2 | 全部归 **`W1-4`**（异机备份主密码密钥环信封与 `.cgxpack` 结构化规则列） |
| `Q-230`, `Q-235` | 2 | 全部归 **`W1-2`**（企业版许可证 4 特性键对齐与首启向导/机器码收口） |
| `Q-231`, `Q-236`, `Q-237`, `Q-240` | 4 | 全部归 **`W1-1`**（源码包门禁、IPC 契约去冻结日期、签名顺序/Lock `integrity` 与单次构建编排器） |
| `Q-232`, `Q-238` | 2 | 全部归 **`W1-3`**（NSIS 中文卸载 `UTF-16LE` 护栏与存量库 `operation_cycles` 索引迁移） |
| `Q-233` | 1 | 归 **`W3-1`**（`HistorianFieldReadSqliteAdapter` 单页 5 万次同步 SQL 批量化） |
| `Q-239` | 1 | 归 **`W6-2`**（命令面板可见性过滤与输入法保护） |
| `S-01` ～ `S-06` | 6 补丁 | `S-01, S-04` → **`W2-1`**；`S-02` → **`W5-2`**；`S-03, S-05②③` → **`W4-2`**；`S-05①` → **`W3-2`**；`S-06①②` → **`W3-1`**；`S-06③` → **`W1-1`** |

---

## 7. 完成记录

- 2026-11-26 · Codex 接手续做。原工作区将 W1-1 标为完成，尚无可复核的完整收据；正式源码包仍受暂存树与 HEAD 不一致阻断，W1-1 重新打开复核。W1-2 原有占位尚无产品代码差异。
- 2026-11-26 · **W1-1 复核**。隔离 Git 全树快照通过生产源码包脚本，NSIS 脚本原字节入包，过程文件与注册机二进制未出包。修复侧车签名命令失败日志泄露证书密码、已封签侧车被重复签名、正式产物中侧车缺失时验签仍通过、Windows 证据脚本不能直接启动 npm.cmd。核销四条无调用方壳，模板编辑通道恢复为受控前端入口。IPC 契约专项通过，剩余后台专用例外仍需逐条核销。正式源码包须由已提交 HEAD 生成，正式证书签名须在发布环境验证。
- 2026-11-26 · **W1-2、W1-3 实现与专项**。签发与许可证中心共用三档特性表，首启按已完成步骤恢复，受绑定旧证可继续使用旧主板指纹或网卡指纹。吊销校验一次性令牌并留审计。迁盘先关闭日志和读库句柄，中文卸载提示及清库前加密三件套已补齐，v120 新库、升级、反向和失败回滚专项均通过。
- 2026-11-26 · **W1-4 实现与专项**。归档冲突时保护主库记录，读取合并两库，归档全清后续接哈希链。新备份加密载荷兼容历史密钥版本并在隔离恢复库重封。协作包复制工艺时同步改码锚点，显示验签结论。重识别度量按同工艺、同脱敏策略、独立批次统计留存字段组合，样本不足时不展示评分。审计中心补模板编辑删除、日期与操作者筛选及 CSV 导出，批量分级写入配置版本。旧备份跨机的历史凭据与映射密文仍须实际判读，工作区保留原密文。
- 2026-11-26 · **W1-1 复核续做**。原 136 条到期 IPC 登记中，66 条无现行调用方的主进程壳已删除，1 条恢复为受控编辑入口，64 条挂接到现行回归文件。四条经济休眠端点按 R50 保留，物料衡算核准端点由 W3-4 接线，均分别登记边界与复核时间。契约门校验回归文件中的实际代码引用，缺文件、无通道引用、过期和无豁免的反例均转红。全仓契约为 695 个主进程处理器、101 个后台专用登记、0 个悬空 preload；原台账列作无引用的精度基准兼容模块仍由现行基准服务导入。
- 2026-11-26 · **W1-3 复核续做**。只读 SQLite Worker 逐个派发，超时仅拒绝正在执行的请求，后续队列在新 Worker 上继续，迁盘等待旧 Worker 退出。现有专项加入两请求并发反例。
- 2026-11-26 · **门禁收据**。第三轮完整门禁跑完测试子链，外层因网关 UI 回归覆写三张 V6.9 历史取证截图以 `exit 74` 拒绝通过。同轮 `test:ui` 落盘 `exit 0`，0 失败、0 警告。截图改入隔离目录，这次产生的三张截图另存并恢复档案原字节。修正后重跑网关测试与工作树比对，以及构建、IPC 契约和反例、鉴权、运行模式、可维护性、只读线程专项均取得 `exit 0`。真实仓库 `source:package` 复跑仍为 `exit 1`，原因是暂存树与已提交 `HEAD` 不一致。证据位置为 `E:/CogniG-scratch/v70-wave1-20261126-135213`。
- 2026-11-26 · **第四轮完整门禁**落盘 `exit 1`，在批次恢复专项发现按行为断言引用的旧批次确认入口。复核同期源级回归，恢复批次确认与历史统计两个入口，并把回归断言绑定到各自通道。批次恢复、线程边界、IPC 契约、作用域、放大鉴权与模型治理专项回读 `exit 0`。证据位于同一目录下 `final` 和 `post-ipc-retention`。
- 2026-11-26 · **第五轮完整门禁**落盘 `exit 1`，停在 V5.7 核查包对已退役 `modelRegistry:releaseGate` 的实时 IPC 断言。历史核查包现核对模型卡服务的 `releaseGate` 方法及原有 M6 回归，文档真实性和链接门已通过。整门证据位于 `verified-wave1`。
- 2026-11-26 · **验证节奏与交接**。按负责人要求，停止重复启动的完整门禁，进程登记中无存活子进程。该轮在工艺图谱普查期间主动中断，无完整门通过收据。后续按改动验证直接受影响的专项，完整门在批次收口时集中执行。W1-2、W1-3、W1-4 已落实清单内的代码和专项，待批次收口。W1-1 暂挂，负责人提交本批改动后在真实仓库重跑 `source:package`，取得 `exit 0` 后按依赖推进 W2-1、W3-1、W3-3。
- 2026-11-26 · **W1-1 完成门**。负责人授权本地提交 Wave 1，提交为 `aa2a94c`。真实仓库 `source:package` 回读 `exit 0`，5253 文件，SHA-256 `b854defee6e4b7034c182cc1129063ff58337344fb1aa5faee7dac6daddc530e`。收据在 `E:/CogniG-scratch/v70-wave1-20261126-135213/source-package-aa2a94c`。W2-1 据此开工。
- 2026-11-26 · **W2-1 实现与专项交接**。在线与离线共用授权预检及最终载荷门。真实直连测试拒绝时零请求，批准后仅发送已确认的请求。图谱与普通离线导出均核对文件正文等于预览，取消时零文件，写盘失败回滚授权和预算。预览映射零持久写入，网关凭据读回仅有状态与引用。构建及 10 项出境、权限和回包专项均回读 `exit 0`，桌面 `test:ui` 回读 `exit 0`（146.2 秒，0 失败、0 警告）。收据在 `E:/CogniG-scratch/v70-wave1-20261126-135213/w2-1-acceptance`。W2-2 据已通过的 W2-1 任务完成门开始开发，W2-1 保留进行中直至批次完整门。
- 2026-11-27 · **W2-2 实现与专项交接**。偏差率按百分数逆变换，负目标交换边界并保留单边空值；有序负值裁剪及仿射误差专项通过。在线和离线共用任务级词表。普通与图谱两种模式均实测连续导出两包后先导入旧包，原区间 295–305 与原物料名精确恢复，移除旧包快照后明确拒绝。收据在 `E:/CogniG-scratch/v70-wave1-20261126-135213/w2-2-final`。W2-3 继续处理网关兼容、调用恢复与截断回写，完整门留到批次收口。
- 2026-11-27 · **W2-3 实现与专项**。网关通过多行 JSON、非流式兼容、同名双模型独立 `.cdpr` 和桌面预览及模型列表刷新。主程序工具以任务的 C5 出境字段代号反查，拒绝纯文本与错误对象，活动流按提供商超时和实际分块心跳巡检，僵死请求回拨并释放活动槽。v121 让截断证据进入建议行和分析快照，普通及图谱离线回包均验证落库，审计缺席的决策页和本地报告仍提示截断。18 份本批专项及构建收据均回读 `exit 0`，见 `E:/CogniG-scratch/v70-wave1-20261126-135213/w2-3-acceptance`。
- 2026-11-27 · **Wave 1–2 集中门首轮**。`verify` 回读 `exit 1`，主回归 1166 通过、10 失败、37 跳过。6 条来自降版旧库重迁的 v121 重复加列，4 条来自仍要求发出旧字段或提前写入外发授权的旧断言。已补列存在性检查并更新断言以覆盖新约定。同期桌面 `test:ui` 回读 `exit 0`（153.5 秒，0 失败、0 警告）。首轮收据在 `E:/CogniG-scratch/v70-wave1-20261126-135213/wave1-2-verify`。
- 2026-11-27 · **Wave 1–2 集中门复跑与 W3-1 开工**。主回归已通过 1176、失败 0、跳过 37。工艺图谱按钮普查期间主动停止本轮，后续 M5 旧夹具仍走已改造的私有导出方法，隔离探针已核验公开导出路径与字段分级修正。复跑收据在 `E:/CogniG-scratch/v70-wave1-20261126-135213/wave1-2-verify-recheck`，无完整门通过收据。W3-1 依已验的 W1-1 开工，已在现有版本复现三项文件解析缺陷。
- 2026-11-27 · **W3-1 实现与专项**。CSV 跨块转义、数字前缀位号与 Excel 空表头三个原版反例均转绿。化验按来源单位拒收同名混排，旧混单位回执支持跳过，五要素不齐的行先行排除，旧直写 IPC 已退役。位号与化验跳过保留的模板示例，导出只提供六张有入库实现的模板。位号补导保留原台账，并在导入与自动匹配两处检查换算系数。先写最新映射选择再入队，同事务保存逐回执待复评标记。规范观测取同位号同秒的文件末值并保留原值，既有裁决双向判重，导入回执显示待裁决读数总数，沿用 R42 的只读提示。历史批量读取在实际 SQLite 正序、倒序分页各执行 6 次 SQL，同窗健康回执仍可提供原规范值。专项收据在 `E:/CogniG-scratch/v70-wave1-20261126-135213/w3-1-acceptance`，等待批次完整门收口。
- 2026-11-28 · **Wave 1–3 集中门回读**。`verify` 落盘 `exit 1`。主回归 1176 通过、0 失败、37 跳过，工艺图谱按钮普查和 50 万行流式摄入已继续执行，停止在 B5 查询规模门。旧夹具仅捕获逐字段查询的固定 `SELECT` 列表，已改为捕获现行查询、检查执行计划，并验证回执过滤发生在分页前。独立百万条观测、多来源、冲突和删除专项 12/12 通过。集中门证据在 `E:/CogniG-scratch/v70-wave1-20261126-135213/wave1-3-consolidated`。
- 2026-11-28 · **W3-1 专项补验**。B5 在百万条观测、五份回执上通过，工艺窗、字段窗、指定回执的 500 点页均走聚簇索引，中位用时分别为 13.8、13.6、35.7 毫秒。独立桌面冒烟复跑退出码为 0，中文与英文遍历 0 失败、0 警告。尚未取得修正后的完整门通过收据。
- 2026-11-28 · **W3-2 当前批次**。稳态反例覆盖台阶、六点爬坡、大基数与四万点性能，PELT 专项 8/8 通过。人工识别与数据引擎使用后台变点线程，重检专项和引擎实际回执专项通过。越限回放查询按墙上时间，复盘草稿由主进程写入登录人和所选工艺，时滞全选只提交已勾选键。收起旧位号映射与化验报告页签，回执映射面板保留例外与更正入口。来源建档保留录入，停用版本可派生新版本。当前批次按负责人要求收口后暂停，W3-2 保留进行中。剩余包括密采样漂移的 R 证据、任务取窗统计、质量抽屉范围和部分批次交互。专项收据在 E:/CogniG-scratch/v70-wave1-20261126-135213/w3-2-acceptance。
- 2026-11-28 · **暂停点验证**。普通主回归 npm test 回读退出码 0，1176 通过、0 失败、37 跳过。真实导入与越限任务专项 22/22，图谱及引擎读口 18/18，来源档案 8/8。IPC 契约、i18n、设计与文档事实检查通过。Wave 2 与 Wave 3 的变更仍在本地工作区，最近本地提交为 aa2a94c。
- 2026-11-28 · **Claude 整合清单与验证纪律**。按负责人要求改为先修代码、最后统一测试：第 4 节新增验证纪律与剩余五批执行顺序，实施期每项只跑构建和本项点名测试各一次，完整门只在 `W6-3` 执行一次。W1-2 至 W3-1 七项改标代码完成·待统一门，不再单独复跑；W3-2 余项写入状态列。无代码改动、未运行门禁。
- 2026-11-28 · **Claude 模型分工与 Opus 方案**。任务总表新增模型列；为 W3-4、W4-2、W4-4、W5-3 出方案（同目录 `Opus方案-W3-4-W4-2-W4-4-W5-3.md`）。方案核实两处事实：W3-4 所列 WLS 公式缺陷与台账不符（台账探针已证引擎正确，真因是单式约束与不可达），因果缓存键 `dag_cached_topology` 现为全局键、跨工艺串用。另有四点待负责人拍板，列于方案第 5 节。无代码改动。
- 2026-11-28 · **负责人拍板 R55–R58**。Opus 方案第 5 节四个待定点全部按建议定：衡算默认精度只作提示、W4-2 三处行为变化与旧模型重训、后台引擎证据定性出境、比选卡撤下压力测试与影子步骤。登记于第 3 节。
- 2026-11-28 · **第一批执行（W3-2 余项 / W3-3 / W3-4 底座）**。按第 4 节验证纪律每项只跑构建与点名测试各一次。W3-2 余项：密采样漂移 R 证据改密度无关判据、任务取窗改时间加权与按时间斜率、质量抽屉按回执批次限范围、批次交互与审批输入保留等；`test/v70-w3-2-remainder.js` 7/7，build、i18n:check exit 0。仅 Q-127 第 7 点（三入口门槛不一）待业务裁定。统一门前须跑 `ipc:reference`（`historian.listUnmappedTags` 新增可选 processCode）并留意 `ipc:contract`；`pipeline:getState` 映射步 blockedCount 由行数改为位号数。
- 2026-11-28 · **W3-3 第一轮**。完成 L→m³ 折算、单位缓存失效、R50（确认映射开关、行业包默认已确认、离线新鲜度与就绪门放宽、`OFFLINE_FILE_RELAXED_REASONS`）、删节点清绑定、同单位守恒检查、19 个 .cgpack 外发分级/C 类/跨量纲表达式修复。R55：`getDefaultInstrumentPrecision(processCode, fieldCode)`（industry-pack-service.ts）流量 ±1%、称重 ±0.5%，19 包均已写入。`test/v70-w3-3-pack-and-quantity.js` 14/14，`test/v68-h16-graph-boundary-editors.js` 32/32（两处断言按「设备约束可只填一端」新契约改写），build exit 0。**补做轮被额度限制中断**，该轮改动是否部分落地未核，恢复后须先核对工作区再续做。注意：19 个包由 scratchpad 后处理脚本修改，现有生成器重生成会冲掉修复；字段语义列为规则推断，无字段设为 MV，待 Opus 复核；**设备单边约束 `constraint-compiler-service.ts` 仍只认成对区间，须由 W4-1 补齐**。
- 2026-11-28 · **W3-4 共用底座（Opus）**。迁移 v122 建 `task_analysis_enrichments`（依赖他人未提交的 v121，v121 变动须同步改号并更新 LATEST_PACK_ARTIFACTS 与基线标记，基线已改 migration-head=122）；`analysis-enrichment-service`（幂等、提供者异常/超时只写 SKIPPED）、`qualifiedLocalModel` 桩、四个异步入口 ensure、出境顶层键白名单（原管线对未知顶层键为放行，现按 `OUTBOUND_TOP_LEVEL_KEYS` 删除；新增顶层块须登记）。输入哈希为新写 `computeTaskInputSha256`（`input_manifest_sha256` 为导出正文哈希，作键会成环）。`test/v70-w34-analysis-enrichment.js` 14/14，build exit 0，并修好 v69-g8 对 user_version 的硬编码。`test:v70-w34-enrichment` 尚未接 verify 链；C2 预览逐项展示未做；预览/发送端到端同源留统一门。
- 2026-11-29 · **本批中断**。Sonnet 子代理因 5 小时额度耗尽中断（W3-3 补做轮、W3-4 其余子项）；W3-4 子项未见新文件产出。恢复后：先 `git status` 核对 W3-3 补做轮落地范围 → 续做 W3-3 余项 → 派 W3-4 子项（按 Opus 方案第 1.3/1.5 节；provider 注册点须落在启动必加载处）。无提交、无推送，完整门未跑。
