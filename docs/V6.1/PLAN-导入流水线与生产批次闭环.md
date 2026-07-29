# V6.1 · 导入流水线与生产批次闭环实施方案

> 对应唯一状态源：[list.md](list.md)  
> 编制日期：2026-07-29  
> 编制模型：GPT-5.6 Sol（高推理）  
> 本文是施工规格，不是完成证明；实际状态只认 `list.md`。

---

## 一、结论先行

V6.1 不应继续把“导入流水线”做成多个专家页签的导航器。目标产品形态是：

- 普通用户始终停留在一个流水线工作台；
- 所有主流程操作在当前步骤内完成；
- 例外通过右侧抽屉处理；
- 文件导入回执与生产批次明确区分；
- 本地文件事实先形成可追溯批次草稿，再由人工确认成生产批次；
- 只有已确认生产批次能够在 PRODUCTION 模式创建任务；
- 专家工具只对管理员开放，承担跨批次诊断而不是日常主流程。

当前问题不是单纯页面体验，而是“导入回执→生产批次→任务”业务链缺少正式事实写入和组装入口。因此实施顺序必须先补事实链，再隐藏专家菜单。

对普通操作员的最终产品承诺应是：**后台保留完整的数据治理复杂度，前台收敛为“选文件→查看系统处理摘要并只解决例外→确认生产批次并生成任务”**。完全未知的新来源不能在无证据条件下盲猜，但只应由管理员首配一次；同一来源发布配置后，操作员后续导入不再逐字段绑定。

## 二、现状对象模型

### 2.1 文件导入回执

权威表：`historian_import_batches`

用途：

- 证明哪个本地文件何时被谁导入；
- 保存 SHA-256、行数、时间范围、模板和来源声明；
- 关联 `historian_samples`、未映射暂存和聚合级血缘。

它不是工厂业务批次。UI 统一显示为“文件导入回执”，编号显示为 `回执 #N`。

### 2.2 生产批次

权威表：

- `production_batches`
- `material_lots`
- `batch_material_links`
- `batch_process_windows`

用途：

- 表达真实业务批号；
- 连接原料批、过程时间窗、化验血缘、产品批和质量结论；
- 作为 `analysis_tasks.production_batch_id` 的生产证据锚点。

UI 统一显示为“生产批次”，优先显示 `batch_no`，内部 `id` 只在证据抽屉展示。

### 2.3 分析任务

权威表：`analysis_tasks`

关键字段：

- `production_batch_id`
- `process_code`
- `runtime_mode`
- `evidence_status`
- `data_quality_grade`

PRODUCTION 模式必须绑定已确认生产批次；DEVELOPMENT 模式允许未绑定任务，但必须显示降级徽标。

### 2.4 当前字段映射能力边界

当前代码不是“完全没有自动化”，而是已有能力未接成普通用户闭环：

| 已有能力 | 当前真实行为 | 仍缺什么 |
|---|---|---|
| `historian_tag_mappings` | 完全一致的 `tag_name` 后续会自动复用 field/scale/offset | 来源/工艺作用域、版本和跨来源同名保护 |
| `field_dictionary.aliases_json` | 字段字典可保存别名 | historian 导入没有使用别名生成候选 |
| `historian_mapping_templates` | 可保存表头签名和映射 JSON | 正式导入不调用模板命中；命中后只显示文字 |
| 交接模板包 | 10 张模板可生成，严格表头可识别 | 识别结果没有驱动领域导入；列下标契约需修正 |
| 未映射暂存/回灌 | 新建 exact 映射后可把暂存行二次入库 | 冲突会被 `INSERT OR IGNORE` 静默处理；缺异常分类 |
| DCS 映射 CSV | 管理员可一次批量导入 | 仍需人工准备 field_code/scale/offset，不是操作员自动识别 |
| LIMS 会话映射 | 本次预览可人工选择字段 | 不沉淀，后续相同来源仍重复处理 |

因此当前只能认定：“已经见过且位号原文完全相同的 DCS 来源可低干预复用”；不能认定“无经验人员已能轻松导入任意现场数据”。

## 三、目标信息架构

```text
数据接入
└─ 导入流水线
   ├─ 1 选择文件
   ├─ 2 系统处理摘要
   │  ├─ 已自动处理
   │  ├─ 需要确认
   │  └─ 已阻断/提交管理员
   ├─ 3 确认生产批次并生成任务
   ├─ 回执/批次继续处理
   └─ 例外抽屉

管理员附加入口
└─ 高级数据工具
   ├─ 数据源首次接入配置
   ├─ 映射候选批量审批与版本发布
   ├─ 跨回执位号映射管理
   ├─ 历史数据浏览
   ├─ 质量诊断看板
   ├─ 稳态窗管理
   ├─ 越限回放
   └─ 化验与时滞诊断
```

普通用户不显示“专家工具”按钮，也不显示 import/mapping/browse/quality/steady/violation/lab/pairing 页签。

前端只显示三步，但后台仍依次执行“来源识别→模板/布局→字段映射→质量→稳态/对齐→批次组装”。复杂阶段以摘要和阻断原因呈现，不把内部算法步骤直接变成操作员必须理解的菜单。

## 四、流水线交互规格

### 4.1 顶部回执选择器

显示：

- 文件名；
- 回执号；
- 来源声明人；
- 导入时间；
- 工艺范围；
- 时间范围；
- 当前完成度；
- 未解决例外数。

默认选择最近一个未完成回执；如果全部完成，则选择最近回执。切换回执时，所有步骤状态从数据库重新聚合。

### 4.2 步骤状态

每步只有四种人语状态：

- 未开始；
- 处理中；
- 需处理；
- 已完成。

状态不得只依赖 `_dgPipelineAlignmentResult` 等页面变量，必须由以下事实派生：

| 步骤 | 事实来源 |
|---|---|
| 文件与来源 | `historian_import_batches` 回执存在且来源声明完整 |
| 识别与模板 | `template_id/template_name`、适配器预览/模板识别结果 |
| 位号映射 | 该回执 `historian_unmapped_rows` 剩余数量 |
| 质量检查 | 最新质量评估与未解决 `data_quality_events` |
| 稳态与对齐 | 候选/确认 `steady_state_windows`、可重算对齐建议 |
| 批次组装 | 与该回执来源关联的 draft/confirmed `production_batches` |

### 4.3 原地操作

点击步骤后在传送带下方展开对应面板。每次只展开一个主步骤，但顶部传送带始终可见。

- 不调用 `dg.switchTab()` 完成普通流程；
- 保存成功后刷新聚合状态；
- 若无阻断例外，自动展开下一步；
- 若有例外，自动打开抽屉并聚焦第一项；
- 关闭抽屉恢复步骤、回执和滚动位置。

### 4.4 中断恢复

业务进度以数据库事实为准，不新增“前端完成标记”。

- 刷新页面：重新聚合；
- 切换页面后回来：重新选择最近未完成回执；
- 应用重启：从回执和批次草稿恢复；
- 会话态对齐建议丢失：允许确定性重算，不得假装已确认；
- 已生成的批次草稿保留，用户可继续补正。

### 4.5 操作员与管理员双层模式

普通操作员看到：

- 系统识别出的来源、工艺、文件类型和时间范围；
- “自动处理 N 项、需确认 N 项、已阻断 N 项”；
- 人语字段名称、单位、样例值和推荐原因；
- 最多三个候选的单选确认，或“交给管理员”；
- 生产批次事实摘要和“生成任务”。

普通操作员不看到：

- `field_code`、source profile ID、图节点 ID；
- scale/offset 数字编辑器和表头 SHA；
- 稳态算法阈值、内部质量阶段码；
- 新建字段字典、发布单位换算、跨工艺绑定和映射版本覆盖。

管理员配置台负责首次未知来源接入、字段真相创建、单位/量纲核验、图谱绑定、映射审批发布、影响预览和版本回滚。这样把“每次导入都要懂系统”改成“管理员一次配置，操作员长期复用”。

## 五、模板与受控事实导入

### 5.1 模板出口

流水线第一步提供“下载数据模板包”：

- 调用既有 `window.api.handoverTemplate.exportAll()`；
- 导出10张 Excel；
- 完成后显示保存目录、文件数和动态字段参考数量；
- 不复制第二套模板生成实现。

### 5.2 文件分类

| 文件 | 入口 | 落点 |
|---|---|---|
| DCS/PLC 时序 CSV/XLSX/JSON | 文件导入 | 回执、样本、未映射行、聚合血缘 |
| LIMS 原生导出或模板03/07 | 化验导入 | 回执、逐值血缘、质量信息 |
| 模板02 原料采购批次 | 模板事实导入 | `material_lots` |
| 模板05 生产周期 | 模板事实导入 | 周期事实、批次过程时间窗候选 |
| 模板06 批号对应表 | 模板事实导入 | 生产批次草稿、父子批次关系 |
| 模板08/09/10 | 对应经济/产量入口 | 不得在批次服务中越权写经济正式账 |

### 5.3 写入流程

```text
选择文件
→ 计算 SHA
→ 严格识别模板
→ 预览标准化行
→ 必填/类型/时间/业务键校验
→ 展示新增/更新/冲突计划
→ 用户确认并取得能力令牌
→ 单事务写回执和领域事实
→ 写审计与血缘
```

任何坏行都必须计数和展示；P0 批次事实文件默认整文件失败，不允许跳过坏行后形成不完整批次。

### 5.4 幂等与原子性

- `historian_import_batches.file_sha256` 继续作为文件级幂等凭证；
- `production_batches.batch_no` 继续作为生产批号唯一业务键；
- 物料批使用受控业务键生成稳定 `id`，禁止重复导入制造两条同一物料批；
- 同 SHA 重复导入直接返回已有回执；
- 同批号不同事实产生冲突时阻断，要求人工选择“沿用原事实”或经受控变更流程处理；
- 回执写入、领域事实、血缘和审计同一事务或采用明确补偿；不得留下“有回执无事实”的半成品；
- 已确认批次 `locked_at` 非空后禁止导入覆盖。

如果现有唯一约束不足以保证上述契约，实施时才新增 head+1 迁移；不得在规划阶段预占版本号。

### 5.5 大批次摄入与本地存储

当前单文件上限是 500,000 个数据行，安全 XLSX 另有 25MB 文件、2,000,000 单元格、100MB 解压体积和 12 秒解析超时。生产批次又可能绑定多个文件回执，因此这些只是“单文件安全线”，不是“一个生产批次的数据总量上限”。

实现要求：

- 文件解析、字段映射、质量统计和 SQLite 写入使用有界分块/流式管线，不在 Electron 主进程保留全部样本对象；
- 每块写入仍属于同一导入作业的可回滚语义，失败时不得留下可见半回执；
- 生产批次聚合查询必须先限定允许的 import receipt/steady window/field process，再按时间查询；
- 根据真实查询形态建立覆盖索引，不能只依赖 `(field_code,sampled_at)` 服务“仅按时间范围”的全字段聚合；
- 用 `EXPLAIN QUERY PLAN` 固化“不得全表扫描无关回执”的测试；
- 固定运行 50 万行、200 万单元格和多个回执合计百万测点的导入、聚合、重启恢复与内存基线；
- UI 展示处理进度、已处理/总行数、坏行数、重复/冲突数和可取消状态，不让用户把长耗时误认为卡死。

### 5.6 来源档案（Source Profile）

新增的来源档案是自动化入口，不是第二套字段真相源。它只描述“这类文件从哪里来、如何解释”，字段含义仍以 `field_dictionary` 和图谱为准。

建议最小契约：

- 来源系统、厂区/装置、工艺、设备或导出报表标识；
- 文件名/工作表识别规则、adapter、layout、header row；
- 默认时区、质量码、单位行/单位约定；
- 当前已发布模板版本和映射 revision；
- 状态 `draft/approved/disabled`、创建/审批人和时间；
- 适用范围、首次/最近使用、命中次数和失败原因。

选择文件后系统先依据受控文件元数据、表头强指纹和当前工艺匹配来源档案。唯一确定时自动带出所有默认值；多候选或无候选时只要求选择来源/提交管理员，不允许用文件名相似就静默决定。

现有全局 `historian_tag_mappings` 迁移为兼容规则：只有能证明适用来源和工艺的记录才能发布到 profile 作用域；无法证明的旧记录标记为“待归属”，不得覆盖不同来源的同名位号。

### 5.7 自动映射决策级联

服务端一次返回整份文件的映射计划，不让 renderer 自行猜测：

```text
已审批 profile 精确映射
→ 已审批受控模板
→ 规范化位号精确匹配
→ field_name / aliases_json 候选
→ 单位与量纲校验
→ process_code 与图节点上下文校验
→ 形成自动应用 / 需确认 / 阻断三类结果
```

决策原则：

1. 只有“来源作用域内已审批精确映射”或“已审批模板精确命中”可以自动应用；
2. 名称/别名近似只是候选证据，不能单独自动落库；
3. 单位不兼容、量纲不一致、跨工艺、目标字段未绑图或一对多时直接阻断；
4. 每个候选返回字段人语名称、单位、所属设备/工艺、样例值、推荐原因和冲突原因；
5. 敏感位号和图谱上下文只在本地计算，不调用外部大模型；
6. 不在导入路径自动创建 `field_dictionary` 或 `cp_graph_node_metrics`；未知系统真相提交管理员配置。

不用把不稳定的相似度分数直接显示给操作员。UI 只显示“系统已确认”“请确认”“管理员处理”；原始评分和规则证据保留在审计/高级工具中。

### 5.8 模板命中必须真正接入导入

修复当前“页面提示已套用、正式导入实际未使用”的断点：

- `previewFile()` 返回的 header/adapter/sheet/layout/SHA 必须完整保留；
- 预览后自动计算强指纹并调用服务端匹配，不再要求人工粘贴表头；
- 模板需保存来源档案、scale/offset 或受控单位换算引用、工艺和版本；
- 相同 profile+process+强指纹只能有一个已发布版本；
- 列顺序变化时按实际 `parsed.header` 重新计算 source index，不能使用模板定义顺序；
- 轻微表头漂移只生成 `TEMPLATE_DRIFT` 例外，未经审批不得沿用旧模板；
- DCS 与 LIMS 的人工确认都能形成待审批规则；审批发布后同来源后续自动复用。

### 5.9 映射版本、例外与安全回灌

每次导入回执冻结：

- source profile/version；
- template/version；
- mapping revision 集合或映射快照 hash；
- 自动应用、人工确认、阻断数量；
- 规则审批人和本次操作员。

统一例外类型至少包括：

- `UNMAPPED_TAG`
- `AMBIGUOUS_MATCH`
- `UNIT_CONFLICT`
- `PROCESS_CONFLICT`
- `UNBOUND_FIELD`
- `TEMPLATE_DRIFT`
- `DUPLICATE_CONFLICT`

例外有状态、负责人、处理意见、候选和审计。规则发布后只回灌用户明确选择的回执；插入冲突必须保留冲突事实并返回逐类计数，禁止命中后无条件删除 `historian_unmapped_rows`。

## 六、生产批次草稿与组装

### 6.1 草稿来源

生产批次草稿只能来自：

- 已识别的批号对应/周期文件；
- 用户从 G4 对齐建议显式点击“生成批次草稿”；
- 管理员在受控表单中明确录入业务批号和来源。

不得在“导入 DCS 文件”后自动猜一个生产批次。

### 6.2 草稿状态

复用 `production_batches.status`：

- `draft`：事实尚不完整；
- `ready_for_confirmation`：必要事实齐全、等待人工确认；
- `confirmed`：人工确认并锁定。

不增加平行状态表。状态流转由服务端校验，不允许渲染进程直接更新。

### 6.3 确认前必要事实

- 生产批号和工艺；
- 至少一个原料批；
- 至少一个属于同批次、同工艺的过程时间窗；
- 时间窗内存在可用历史样本；
- 对齐置信度和方法；
- 质量门结论；
- 所有阻断级例外已解决；
- 若提供产品批/化验血缘，必须未绑定其他生产批次。

缺少任一项时返回结构化阻断清单：

```ts
{
  code: 'BATCH_CONFIRM_BLOCKED',
  missing: [{ field: 'process_window', reason: '缺少已确认过程时间窗', action: '返回步骤5确认稳态窗' }]
}
```

### 6.4 批次组装面板

面板分六区：

1. 批号、工艺、起止时间；
2. 原料批；
3. 过程时间窗；
4. 化验与产品批；
5. 质量等级、对齐置信度和例外；
6. 来源与审计证据。

“确认生产批次”是高风险操作，要求能力令牌。确认成功后锁定，面板切换只读状态。

## 七、任务创建

### 7.1 流水线一键创建

复用 `task:createFromProductionBatch` 与 `productionBatchTaskService.create()`，不重写上下文灌入算法。

创建前显示：

- 生产批号；
- 工艺；
- 数据质量等级；
- 选中的过程时间窗；
- 将灌入的字段数；
- 来源文件回执数；
- 默认任务名称和目标摘要，可在长度限制内编辑。

成功后在原地显示任务编号，并提供：

- 打开任务；
- 留在流水线；
- 查看批次卡。

### 7.2 任务中心普通新建

DEVELOPMENT：

- 可选择“从生产批次创建”或“创建研发任务”；
- 研发任务未绑定批次时显示“非生产证据”提示。

PRODUCTION：

- 默认要求选择已确认生产批次；
- 没有可用批次时显示“前往导入流水线”，不展示可提交的空表单；
- 不再允许前端先提交、后端再以“必须绑定批次”报错。

### 7.3 数据编辑器角色

批次任务进入数据编辑器后默认是“核对与例外修正”：

- 自动灌入值只读展示来源、等级和时间窗；
- 人工修正必须写 MANUAL 来源、核验状态、理由和审计；
- 不允许无痕覆盖批次实测值。

## 八、批次感知的 ML 与证据口径

### 8.1 核心裁定

引入生产批次后，不能把所有能力统一从“任务数”改成“原始数据点数”。两者都不是可靠的工业独立样本：

- 一个任务可能绑定一个包含数万高频点的生产批次；
- 同一生产批次可以被重复建任务，任务数会虚增；
- 同批一分钟内的十万点高度自相关，不能视为十万个独立训练样本；
- DAG、TrustScore、SOP 包络和反哺语料各自依赖不同类型的闭环证据，不能共用一个总闸。

统一定义“有效训练样本”为：来源已声明、字段已映射、单位/时区已核验、质量门准入，经过去重和时间对齐，并由一个已确认稳态窗/标签事件或已闭环任务形成的一行训练证据。每行必须保留：

```text
production_batch_id
import_receipt_id / lineage_ids
steady_state_window_id
sampled_at / window_start / window_end
process_code
quality_grade
label_verification_status
source_kind
```

原始测点数只用于说明数据密度和覆盖，不直接作为模型正式解锁数量。

### 8.2 各能力的正确门槛

| 能力 | 主计数口径 | 还必须满足 | 明确禁止 |
|---|---|---|---|
| 本地监督训练 | 质量准入后的有效训练行 | 独立生产批次、每目标已核验标签、时间/原料/工况覆盖 | 只看任务数或原始点总数 |
| K-Means 工况聚类 | 去重/降采样后的有效窗口或样本行 | 至少多个独立批次、特征变异度、缺失率 | 同批高频点堆量解锁 |
| SINDy 机理发现 | 时间有序、等间隔且质量合格的有效序列点 | 足够时间跨度、导数稳定性、多个工况段 | 把任务条数当序列长度 |
| DAG 因果拓扑 | 结构化驳回/因果证据事件 | 独立批次、变量覆盖、事件去重 | 改成 historian 原始点数 |
| TrustScore 事实报告 | 有预测区间和实绩回录的闭环事件 | 独立批次与时间覆盖、分箱最小数 | 重复分析同一批次充数 |
| SOP 工艺包络 | A 类执行反馈中的有效字段事实 | 按生产批次去重、过程/原料域覆盖 | 同批多个任务重复加权 |
| 模型正式资格 | 既有 Data Readiness 六门 | 证据由不可变快照自动派生并可复核 | 管理员手填数字即视为证据 |
| 反哺语料导出 | 审核通过的独立语料/偏好事件 | 来源批次/任务去重、脱敏与用途授权 | 仅按语料行数解锁 |

阈值必须按 `process_code + model/schema/version + capability` 配置和版本化；V6.1 不在文档中凭空写死所有工艺共用的生产阈值。现有 Python 算法最低运行数仍可作为“技术可运行下限”，但不能冒充“工业证据充分线”。

### 8.3 当前源码需修正的链路

1. `dashboard:getCapabilityProgress` 不再用默认工艺一个 `sample_count` 驱动训练、SINDy 和聚类三张卡；返回按工艺、按能力的 `current/required/blockers/evidence/gotoPage`。
2. `ml:trainFromArchived` 和 `pairLabelsWithFeatures()` 装配的每行样本补齐真实生产批次、窗口、时间、血缘和质量元数据；这些元数据不得误进模型特征列。
3. 同一生产批次存在多个任务时，默认按批次去重或归一化权重；业务允许多任务时必须区分任务目的，不能让重复点击扩大样本权重。
4. `group_batch` 的分组字段固定从样本真实元数据选择；任何批次为空、有效批次少于两组或同批跨训练/验证集时 fail-closed。
5. `ml:trainSentinelCheck` 改为“来源/重复任务异常预检”，不再把同秒创建任务组称作生产批次。
6. `computeReidentificationRisk()`、SOP 包络、TrustScore 和 DAG 保留各自事件语义，并增加 `COUNT(DISTINCT production_batch_id)`、时间覆盖和重复事件检查。
7. 模型资格的 `readiness_evidence` 由数据快照服务计算；人工只选择规则版本和确认例外，不能自由填一个独立批次数就通过。
8. ML 当前工艺选择与训练范围统一：要么明确“训练全部工艺”并展示逐工艺结果，要么 IPC 接收并服务端筛选 `process_code`；禁止界面显示一个工艺却静默训练全部工艺。
9. 任务、Excel、稳态窗、标签配对四类来源不再直接写生产 ML 池：先生成不可变 candidate 和实体/批次/窗口/标签清单，正式训练统一执行 `evaluateCandidateAdmission(FORMAL)`。
10. candidate 消费、`model_training_runs` 收据、审计/outbox 和 ML 调用请求必须有同一 `training_run_id`；C/D/UNASSESSED、未批准 B 级或哈希漂移一律阻断。
11. historian 导入完成后接 H1 八维质量评估，适配器“映射覆盖率/行有效率”仅称为解析质量；没有正式质量等级的数据不能进入生产批次确认或正式训练。
12. 每个工艺登记必需稳态键；缺任一必需键、点数不足或时间不连续时状态为 `INSUFFICIENT_DATA`，不得生成 candidate 稳态窗。
13. `historian_samples` 从“回执拥有观测”改为“canonical observation + 多来源关系 + 冲突版本”：同键同值复用并追加来源，同键异值必须人工裁决，不再静默 `INSERT OR IGNORE`。
14. 因果收益对照池与图谱数据叠加同样按生产批次取权威证据快照，禁止用同批多个任务或“最新任务”猜测独立观测。

### 8.4 解锁返回契约

建议增加只读聚合：

```ts
mlReadiness:get({
  process_code,
  capability,
  model_registry_id?
}) => {
  runnable: boolean;          // 是否达到算法技术下限
  production_ready: boolean;  // 是否达到工业证据门
  effective_sample_count: number;
  independent_batch_count: number;
  verified_labels_by_target: Record<string, number>;
  time_span_days: number;
  raw_material_domain_count: number;
  operating_domain_count: number;
  quality_blockers: Array<{ code: string; count: number }>;
  evidence_snapshot_id: string | null;
  next_actions: Array<{ code: string; page: string; label: string }>;
}
```

“可运行”和“可用于生产”必须分列，避免 5 行数据能启动算法就被界面显示为模型已具备工业能力。

### 8.5 数据泄漏、失效和重算

- 训练/验证/测试按 `production_batch_id` 分组切分；时间滚动验证再叠加时间边界；
- 训练快照记录实际批次集合、回执集合、标签集合、质量规则版本和代码/模型 schema 版本；
- 上游回执不可删除时给出具体消费对象；允许删除时必须证明没有有效消费；
- 批次撤销、质量降级、标签修正或血缘失效时，将关联训练样本/运行/资格标为 `stale` 或 `revoked`，禁止继续作为 Champion 证据；
- 重建数据池从 SQLite 事实和快照执行，不把 Python `data_pool.json` 当唯一真相源。

### 8.6 大批次与大模型外发信封

当前导入端允许单文件最多 500,000 个数据行；安全 Excel 解析另有 25MB 文件、2,000,000 单元格和 100MB 解压后体积上限。宽表的一行可含多个位号，因此一个生产批次对应的测点数可能远大于 500,000。

正确边界是：

```text
原始 historian 测点（本地）
→ 批次/工艺/时间窗限定
→ 去重、质量门、稳态/事件聚合
→ 每字段统计与少量必要证据
→ 外发白名单
→ 脱敏
→ Token + UTF-8 字节双预算
→ 云端模型
```

禁止把 raw historian rows、完整时间序列或整份导入文件直接放入 LLM Prompt。需要模型理解趋势时只发送受控统计、异常片段摘要或固定上限的代表点，并在本地保存完整证据引用。

当前 `pruneContextForTokenBudget()` 的 full→external-only→core-only 三级策略保留，但必须补齐：

1. 按六层嵌套 DTO 递归到 `metrics[]` 过滤 `is_external_send`；不得继续使用只过滤顶层数组成员的实现；
2. `core_only` 使用当前真实键 `layer2_raw_material/layer3_process_dynamic/layer5_product_quality`，结果再次估算；仍超预算即 fail-closed，不能继续发送；
3. 最终 `apiBody` 同时检查 provider `input_token_limit` 和本地 `max_request_bytes`；
4. 预算按整个会话累计，包含两段式诊断、工具轮和最终开方，而不是只看单次消息；
5. 裁剪顺序确定且可解释：先移除空值/非外发字段，再压缩低优先级证据，核心约束、目标、单位、质量警告和血缘引用不得静默丢失；
6. 外发审批写入 `payload_token_estimate`、`payload_cost_estimate`、裁剪前后字段数、裁剪原因、最终字节数和 payload hash；
7. UI 在调用前显示估算 Token、费用等级、将发送字段数和被裁剪证据；超限时引导缩小批次窗口、目标或字段，而不是让供应商返回 400/413。

### 8.7 稳态窗生成任务的数据压缩契约

当前“历史稳态窗→任务”是统计压缩，不是把原始时序完整复制进任务：

```text
窗内原始点
→ 按 field_code 分组
→ 至少 2 个有效点的字段
→ mean/std/slope/n 窗统计
→ 任务中每字段 1 条值
```

`fillTaskFromWindowStats()` 当前只把：

- `mean` 写到 process 的 actual/current/average，或原料/中间/产品当前值；
- `std` 只写到普通过程字段 `fluctuation_value`；
- `slope/n/r_stat/r_steady` 留在 `steady_state_windows.stats_json`；
- 不写原始逐点序列、T-1/T-2、采样间隔、趋势标签和 setpoint；
- source/sink/sample 路由时连 std 也没有进入相应任务值表。

2026-07-29 现场只读快照：

- 任务 `#353 / AT-20260729-26C5F6F1`；
- 稳态窗 `#10`，2026-06-27 08:30～12:00；
- 9 个字段，每字段 22 点，原始合计 198 点；
- 任务落库为 9 条过程参数，原料/中间/产品均为 0；
- 9 条过程参数都为 `is_external_send=1`，字段分级均为启用 A 类且允许外发；
- 任务仍为 DEVELOPMENT，`production_batch_id/evidence_status/data_quality_grade` 为空。

因此这次任务若继续发起模型分析，**最多是 9 个字段的统计快照具备外发资格，不是 198 个原始点外发**；是否实际发送还取决于用户是否发起调用、模型路由、脱敏、审批和最终预算门。

流水线 UI 必须展示数据漏斗：

```text
原始 198 点
→ 9 个有效字段
→ 9 个任务特征
→ 9 个具备外发资格
→ 实际发送 N 个（调用后以审计为准）
```

不得用“导入了 198 点”让用户误认为任务或大模型得到了 198 个独立训练样本。

### 8.8 训练、预测和六层包特征必须一致

现状：

- 本地 ML 预测从 layer2/3 读取 value/actual；
- 只有任务存在 T-2/T-1/current/sample interval/setpoint 时才派生 rate/accel/dev；
- 稳态窗任务没有填这些列；
- `fluctuation_value=std` 虽进入六层包，但预测特征提取没有消费；
- historian 标签配对训练可生成 `field__std`，预测侧却缺该列。

整改后建立版本化 `window_feature_schema`，逐项声明：

- 是否采用 mean/std/min/max/slope/n；
- 是否采用 T-2/T-1/T0 和采样间隔；
- setpoint deviation 与周期特征算法；
- 缺失条件、单位、变换和模型 schema；
- task values、训练 candidate、预测 payload 和模型注册时的 schema hash。

模型要求某特征但任务缺失时必须返回结构化 blocker 或明确的缺失率，不能静默用中位数补齐后仍把结果称作等价预测。

### 8.9 “自动导入是否更准”的验证方法

正确结论不是“数据越多越准”，而是：

- 对静态稳态预测，质量合格的窗口 mean 往往比人工单点更抗偶然噪声；
- 对动态异常、趋势和偏差演化，当前自动任务丢失 T-2/T-1、真实 slope、min/max 和事件对齐，可能反而不如录入完整的手工任务；
- 错工艺、错批次、重复点、无标签或模型 schema 未使用的字段，增加数量不会提高准确率；
- 字段过多还可能触发 Token 裁剪；当前裁剪 DTO 漂移甚至可能静默丢掉整个工艺层。

必须按真实 `production_batch_id` 分组留出，至少对比：

1. 手工单点快照；
2. 当前稳态窗 mean；
3. mean + std/min/max/slope；
4. T-2/T-1/T0 或经过验证的无量纲轨迹特征。

统一记录 MAE/RMSE、预测区间覆盖率、OOD、规则命中、字段缺失率、跨批稳定性和最终决策接受率。只有同一批次、同一标签、同一模型版本下的对照结果显著改善，产品才允许显示“自动数据提升了准确性”。

历史证据时间轴同时改为 `evidence_window_start/end`：事件、质量、LIMS、维护和趋势均围绕真实生产窗查询，不再围绕任务创建时间查询。

时序外发安全要求：

- actual/current/T-1/T-2/setpoint/average/min/max/fluctuation 使用同一字段坐标和同一分级策略；
- C 类、delete 和 `is_external_send=false` 分支必须清理全部时序兄弟字段；
- rate/accel 只能从安全变换后的无量纲坐标计算，禁止把原始量纲差分标成 dimensionless；
- 最终 HTTP body 增加原始时序值不可出现的断言测试。

## 九、DXF 导入必须属于编辑模式

### 9.1 入口与交互

当前 `导入 DXF` 位于 `pgReadTools`，这是错误的操作分层。整改后：

1. 只读模式不显示 DXF 导入；
2. 用户进入“编辑图谱”，完成二次验证后，在 `pgEditTools` 看到“导入 DXF”；
3. 若已有未保存节点/边变更，导入前要求“先保存 / 放弃现有变更 / 取消导入”，不得直接清空画布；
4. DXF 解析只产生临时候选，可拖动、重命名、删除、补连线；
5. “取消”完整恢复导入前画布与待编辑状态；
6. “确认并保存”走一次原子提交，成功后才切换回正式图谱。

### 9.2 服务端安全与事务

`blueprint:commitDxfImport` 必须：

- 使用 zod 校验节点/边数量、字符串长度、有限坐标、枚举和临时 ID 引用；
- 校验管理员角色、`dxf.import` 许可证和可复用 `graph.edit` Capability Token；
- 由服务端当前会话写真实 `operator_name/user_id`，不得固定为“系统”；
- 将文件 SHA-256、节点/边数量、工艺范围和结果 ID 写入审计；
- 一次接收节点与基于 `temp_id` 的边，由后端完成映射；
- 在 `graphRepository.batchCommitDxf()` 一个 SQLite 事务内提交，任一步失败整体回滚；
- 使用请求幂等键或文件哈希+确认版本防止超时重试重复插入。
- 强制携带当前 `process_code`，验证工艺存在和调用者的编辑范围，所有新增节点/边归入该工艺；
- parse/commit 都只接受 picker 返回的一次性文件句柄或受控 nonce，renderer 不能把任意本机路径直接提升为可提交来源。

前端不得再使用“第一次插节点、第二次插边”的两段式提交，也不得忽略第二段返回值。

### 9.3 稳定性

现有同步 `parseDxf()` 在 Electron 主进程解析，20MB 大小限制只能降低风险，不能消除界面冻结。V6.1 应移入 Worker/utility process，设置解析超时、实体数量/嵌套深度/坐标范围上限，并覆盖畸形 DXF、超大块表和取消解析。

## 十、权限设计

| 能力 | operator | admin |
|---|---:|---:|
| 使用连续流水线 | 是 | 是 |
| 处理本人/授权范围例外 | 是 | 是 |
| 查看并确认生产批次 | 按现有能力令牌策略 | 是 |
| 一键创建本人任务 | 是 | 是 |
| 打开高级数据工具 | 否 | 是 |
| 跨批次删除回执/映射 | 否 | 需能力令牌 |
| 修改批次事实 | 受控补正 | 受控补正 |
| 查看能力就绪缺口 | 本人/授权工艺 | 全部工艺 |
| DXF 预览/提交 | 否 | 编辑模式 + 许可证 + `graph.edit` |

隐藏 UI 不是鉴权。所有写 IPC 继续执行服务端用户、角色、输入 schema、Capability Token 和审计检查。

### 10.1 当前角色闭锁必须同时从两端修

现状不是单纯“给 operator 加一个菜单”：

- operator 的可见页面缺少数据网关；
- PRODUCTION 手工建任务又要求生产批次；
- admin 代建时任务所有者固定为 admin；
- operator 任务列表按 `creator_user_id` 过滤。

因此需要同时交付：

1. operator 可进入“授权范围的连续流水线”，但看不到高级数据工具、DXF、字典和跨批管理；
2. 批次建任务支持显式责任人/执行人，服务端验证分派关系；
3. operator 可在本人被分派任务中继续核对、分析和反馈；
4. 无可见批次时给出权限/数据缺口，不让用户进入必失败表单。

### 10.2 生产批次 ACL

`production_batch` 增加为第一等 EntityKind，ID 支持 UUID 字符串。授权主维度为厂区/装置/工艺范围，`created_by_user_id` 只用于审计，不能当唯一所有权。

以下接口统一调用同一批次访问守卫：

```text
batchLineage:list/card/createDraft/updateDraft/confirm/bind*
task:createFromProductionBatch
graph:getDataOverlay
batch report/export/void/supersede
ML readiness/evidence snapshot
```

`list` 使用白名单投影，operator 不返回全局 `source_record_id/locked_by` 等内部字段；绑定质量事件/化验血缘时还要证明来源回执、字段工艺和 assessment/entity 与目标批次相容。

### 10.3 批次纠错与报告

“已确认批次是否允许作废”当前标记为待验证。验证方法：由产品负责人确认现场质量追溯规则，并用一条错批号/错时间窗案例走查。

- 若允许纠错：采用 `void/superseded` 状态、替代批次 ID、原因、审批、影响分析和不可变审计，禁止物理删除；
- 若永久不可作废：UI、手册和服务端必须明确，并提供受控补充更正记录；
- 报告/导出实体支持 `production_batch` 和字符串 ID，按批次 ACL 校验，不得被迫挂到某个任务。

### 10.4 原子审计

批次确认、质量/化验绑定、批次建任务、训练 candidate 消费和 DXF 写入必须与审计处于同一提交语义：同库写入使用同一事务；跨进程调用使用事务内 outbox。故障注入时只能出现“业务与审计都回滚”或“业务成功且 outbox 可重试”，不得出现“业务已成功、接口却返回失败”。

## 十一、前端拆分建议

避免继续扩大单文件 `page-data-gateway.js`，新增 Vanilla JS 模块并由 `index.html` 按顺序加载：

```text
src/renderer/pages/data-gateway/
├─ pipeline-state.js
├─ pipeline-shell.js
├─ pipeline-source-summary.js
├─ pipeline-mapping-exceptions.js
├─ pipeline-exception-drawer.js
├─ pipeline-batch-assembly.js
├─ source-onboarding-studio.js
└─ advanced-data-tools.js
```

要求：

- 统一挂在一个受控命名空间，避免继续增加散乱全局；
- 事件继续经过现有 action registry，不使用内联 `onclick`；
- 页面路由仍由现有 `app.js` 管理，不因拆分修改核心路由协议；
- 所有模块可被静态门扫描，IPC 调用必须在 preload 中登记。

后端建议：

```text
src/services/handover-batch-ingestion-service.ts
src/services/source-profile-service.ts
src/services/field-mapping-decision-service.ts
src/services/mapping-exception-service.ts
src/services/batch-lineage-service.ts        # 扩展 create/update draft 与确认校验
src/services/pipeline-state-service.ts       # 只读聚合，不建第二真相源
src/main/ipc/batch-lineage.ts
src/main/ipc/handover-templates.ts
src/main/preload.ts
```

## 十二、IPC 契约建议

复用：

- `historian:listBatches/getBatchDetail`
- `handoverTemplate:exportAll/recognize`
- `batchAlignment:suggest`
- `batchLineage:list/card/confirm`
- `task:createFromProductionBatch`

新增或扩展：

```ts
pipeline:getState({ import_batch_id })
sourceProfile:matchPreview({ file_handle, expected_sha256, process_code? })
sourceProfile:list({ process_code?, status? })
sourceProfile:saveDraft({ profile, idempotency_key }, token)
sourceProfile:publish({ profile_id, expected_revision }, token)
fieldMapping:plan({ file_handle, expected_sha256, profile_id, process_code? })
fieldMapping:confirmExceptions({ import_batch_id, decisions, expected_plan_hash }, token)
fieldMapping:publishRevision({ profile_id, decisions, impact_ack }, token)
fieldMapping:reprocessReceipts({ revision_id, import_batch_ids, expected_hash }, token)
mappingException:list({ import_batch_id, status?, type? })
mappingException:assignOrResolve({ exception_id, action, expected_revision }, token)
taskContext:getDataFunnel({ task_id })
taskContext:previewEgress({ task_id, provider_id, mode })
windowFeature:getSchema({ process_code, model_schema_version? })
modelAccuracy:compareFeatureSets({ process_code, batch_ids, target_fields, feature_schema_ids })
handoverTemplate:previewFacts({ file_path })
handoverTemplate:commitFacts({ file_path, expected_sha256, accepted_rows }, token)
batchLineage:createDraft({ import_batch_id, suggestion, batch_no }, token)
batchLineage:updateDraft({ batch_id, patch }, token)
batchLineage:list({ process_code?, status?, import_batch_id? })
batchLineage:preflightConfirm({ batch_id })
mlReadiness:get({ process_code, capability, model_registry_id? })
blueprint:commitDxfImport({ expected_file_sha256, nodes, edges, idempotency_key }, graphEditToken)
trainingCandidate:freeze({ source_kind, source_ids, expected_hash })
trainingRun:start({ candidate_id, mode: 'FORMAL' | 'EXPERIMENT' }, token)
```

所有参数使用 zod；文件路径执行安全路径检查；`commitFacts/createDraft/updateDraft/confirm` 必须审计。确认和任务创建返回稳定错误码，前端不得靠解析中文判断流程。

## 十三、验收矩阵

### 13.1 正向链

| 用例 | 验收 |
|---|---|
| TC61-E2E-001 | 导入模板02/05/06 + DCS + LIMS，形成一个完整批次草稿 |
| TC61-E2E-002 | 原地完成映射、质量、稳态、对齐和确认，不发生页签跳转 |
| TC61-E2E-003 | 已确认批次出现在列表，一键创建任务并自动灌入字段 |
| TC61-E2E-004 | 任务绑定正确 `production_batch_id/process_code/quality_grade`，血缘可追溯到文件回执 |
| TC61-E2E-005 | 同批有效窗口/标签形成批次感知训练样本，按生产批次分组验证且无泄漏 |
| TC61-E2E-006 | admin 在编辑模式预览并一次性提交 DXF，节点、边、审计和文件哈希同时落库 |
| TC61-E2E-007 | operator 在授权工艺完成流水线，admin 可分派任务，operator 创建后可见并继续处理 |
| TC61-E2E-008 | candidate→质量准入→原子消费→training run→ML→模型注册/资格证据可按同一 run ID 追溯 |
| TC61-E2E-009 | 50 万行批次只生成受控聚合上下文，外发审计可看到最终 Token、字节、费用估算和裁剪清单 |
| TC61-E2E-010 | 多回执合计百万测点可分块导入并恢复，批次聚合查询命中限定范围和覆盖索引 |
| TC61-E2E-011 | 已发布来源档案的标准文件选中后自动套用来源/模板/映射，operator 不做逐字段绑定即可进入批次确认 |
| TC61-E2E-012 | 未知来源由 admin 首次接入并发布版本；同来源第二次导入自动复用，DCS 与 LIMS 的已审批规则均有效 |
| TC61-E2E-013 | 稳态窗任务展示“原始点→有效字段→任务特征→具备外发资格→实际发送”漏斗，审计数量与最终 HTTP body 一致 |
| TC61-E2E-014 | mean/std/min/max/slope/T-2/T-1/T0 由同一 feature schema 驱动任务、训练和预测，schema hash 可追溯 |
| TC61-E2E-015 | 真实生产批次分组留出可对比手工快照与三类窗特征，输出 MAE/RMSE/覆盖/OOD/缺失率，不把原始点数当准确率 |

### 13.2 反例

| 用例 | 验收 |
|---|---|
| TC61-NEG-001 | 同 SHA 重复文件不重复写入 |
| TC61-NEG-002 | 同批号矛盾事实阻断，不静默覆盖 |
| TC61-NEG-003 | 缺原料批、缺过程窗、空时间窗样本均不能确认 |
| TC61-NEG-004 | 对齐歧义进入抽屉，不能强配 |
| TC61-NEG-005 | 已确认批次不能被模板重导覆盖 |
| TC61-NEG-006 | 事务中途故障不留下半回执、半批次 |
| TC61-NEG-007 | operator 无法打开高级工具，也无法直接调用管理员写 IPC |
| TC61-NEG-008 | PRODUCTION 普通新建任务未选批次时前端阻断、后端继续阻断 |
| TC61-NEG-009 | 十万条同批高频点不能绕过独立批次、标签和覆盖门提前解锁生产资格 |
| TC61-NEG-010 | 同一生产批次重复建任务不增加独立批次数，也不能同时进入训练和验证 |
| TC61-NEG-011 | 删除/撤销上游回执或批次时，存在 ML 消费则阻断并列出影响对象 |
| TC61-NEG-012 | DXF 边校验/写入失败时节点同步回滚，重试不重复插入 |
| TC61-NEG-013 | operator、无 token 或只读模式直接调用 DXF 提交均被服务端拒绝 |
| TC61-NEG-014 | 两用户两工艺不能列出、读取、复制、叠加或导出对方生产批次 |
| TC61-NEG-015 | 两工艺相同时间窗同字段数据不能混入目标批次任务，所有实际来源血缘均完整登记 |
| TC61-NEG-016 | C/D/UNASSESSED 或未批准 B 级 candidate 通过任一正式训练入口均被阻断 |
| TC61-NEG-017 | 同字段同时间异值生成冲突，不覆盖旧值也不静默忽略新值 |
| TC61-NEG-018 | 缺任一工艺必需稳态键不得产生 candidate 窗 |
| TC61-NEG-019 | 同一生产批次多个任务不能重复进入因果对照池或改变图谱叠加来源 |
| TC61-NEG-020 | 审计写入故障不产生“业务成功但接口失败”的可重试重复事实 |
| TC61-NEG-021 | 原始 historian 点、完整导入文件和未白名单时间序列不能进入云端请求 |
| TC61-NEG-022 | core-only 仍超 Token 或字节预算时调用在本地阻断，外部端点收到 0 次请求 |
| TC61-NEG-023 | 两段式/工具轮累计预算超限时阻断后续轮次，已发生外发按真实 Token/次数记审计 |
| TC61-NEG-024 | 大宽表解析/映射期间内存超过预算或 Worker 超时会安全取消，不留下半回执 |
| TC61-NEG-025 | 批次聚合查询计划不得扫描不属于目标回执/窗口的 historian 全表数据 |
| TC61-NEG-026 | 两个来源出现相同 tag 但对应不同字段/换算时必须按 profile 隔离，不能覆盖或错用全局映射 |
| TC61-NEG-027 | 别名近似但单位/工艺冲突时不得自动应用，必须进入带原因和候选的例外队列 |
| TC61-NEG-028 | 未知字段、未知单位换算和未绑图谱字段不能由 operator 导入路径自动创建或静默放行 |
| TC61-NEG-029 | 映射 revision 变更后不得隐式重算历史回执；选定回灌的重复/异值冲突不得被 `INSERT OR IGNORE` 吞掉 |
| TC61-NEG-030 | 表头重排或轻微漂移时不得按模板定义下标错列；漂移未审批不能显示为已套用并正式导入 |
| TC61-NEG-031 | 198 个同窗原始点只能形成 9 个字段特征时，解锁/训练就绪度不得显示为 198 个独立样本 |
| TC61-NEG-032 | 训练 schema 含 `field__std` 而预测 payload 缺该列时必须阻断或明确降级，不能静默中位数补齐后宣称等价 |
| TC61-NEG-033 | 历史稳态窗任务的事件/化验/维护查询不得落到任务创建时间附近，必须以 evidence window 对齐 |
| TC61-NEG-034 | 云端最终 HTTP body 不得出现 current/T-1/T-2 原始绝对值或由原始量纲直接计算却标为 dimensionless 的差分 |
| TC61-NEG-035 | 六层 full 超预算后 external/core 裁剪仍须保留最高优先级工艺 metrics；旧扁平键导致空包时测试必须失败 |

### 13.3 连续性与体验

- 从第一步到任务创建，普通用户不离开流水线；
- 抽屉关闭后回到原批次、原步骤、原滚动位置；
- 刷新/重启后能够从数据库事实恢复；
- 重复点击导入、确认、建任务只产生一个结果；
- 中文/英文、亮/暗主题、100%/125% 字号、1366×768 与窄窗可用；
- Tab/Enter/Escape 可完成全流程，焦点返回触发抽屉的控件。
- 能力卡区分“算法可运行/生产证据就绪”，逐项显示独立批次、标签、覆盖和阻断原因；
- 多工艺下选择工艺、训练范围、状态监视和结果展示一致；
- DXF 候选取消后恢复原画布，解析过程不冻结主窗口。
- 已知来源正常文件不显示 field_code、scale/offset、表头 SHA 或算法参数，且不要求跳转字段字典/图谱页面；
- operator 只在存在例外时进入处理抽屉；无例外时从选文件直接进入批次事实确认；
- 例外候选以字段名称、单位、设备/工艺、样例值和原因展示；用户可提交管理员并在恢复后继续；
- 同一已审批来源重复导入不产生新的逐字段人工动作，映射计划和实际入库 revision 一致。
- 任务页在模型调用前显示可核对的数据漏斗和将发送字段，不把“原始点数”混称为“模型样本数”；
- 历史任务固定显示 evidence window，并能从任务返回原回执、稳态窗和逐点证据；
- 准确性比较页面明确“当前无结论/有显著提升/无显著提升/退化”，不以字段多、Token 多替代模型指标。

### 13.4 完工门

```text
npm run build
npm test
npm run verify
npm run test:ui
V6.1 专项 E2E
git diff --check
```

涉及迁移时追加：

- 新库全量建；
- v58 存量库升级；
- 中途失败整包回滚；
- 升级前快照恢复；
- `PRAGMA integrity_check=ok`；
- `PRAGMA foreign_key_check=0`。

## 十四、交付与回滚

### 14.1 分阶段交付

1. 先交付模板出口和受控事实写入；
2. 再交付批次草稿/确认服务；
3. 再把全部操作嵌入流水线；
4. 完成普通用户全链 E2E 后才隐藏专家入口；
5. 接入批次感知样本身份、解锁聚合、分组验证和失效传播；
6. 接入统一质量门、正式训练准入和训练运行收据；
7. 收口批次 ACL、operator 责任人分派和批次纠错/报告语义；
8. 收口 DXF 编辑模式、原子提交与安全门；
9. 最后完成任务中心分流和管理员高级工具。

### 14.2 回滚原则

- UI 回滚可恢复旧专家入口，但不得删除已写入的回执、批次和血缘；
- 服务端确认契约回滚不得解锁已确认批次；
- 若新增迁移，反向脚本只摘新增结构，不删除已形成的生产事实；
- 任何回滚后仍需保持已有任务 `production_batch_id` 可解析。
- ML 口径回滚不得把已标记 stale/revoked 的样本或资格重新静默放行；
- DXF 回滚不得删除已合法提交的图谱事实，失败提交不得残留半节点/半边。

## 十五、DoD

V6.1 只有在以下条件全部满足时才能宣布完成：

1. 普通用户全程只使用导入流水线；
2. 文件导入回执与生产批次名称、列表、详情完全区分；
3. 本地文件事实可形成生产批次草稿；
4. 批次确认具有阻断门、审计、血缘和锁定；
5. 已确认批次可以一键创建并自动填充任务；
6. PRODUCTION 模式不存在未绑定批次的创建旁路；
7. operator 看不到专家菜单，admin 高级工具仍可用；
8. 刷新、重启、重复点击和异常注入均不破坏数据一致性；
9. 所有专项测试、`npm run verify` 和 `npm run test:ui` 全绿；
10. 所有 ML 能力门按证据语义区分，训练样本携带生产批次与血缘，跨批验证无泄漏；
11. 上游数据失效可追踪到训练样本、模型资格和派生产物并执行阻断/作废；
12. DXF 只在编辑模式可达，具备角色、许可证、Capability Token、单事务与真实操作者审计；
13. 正式训练不存在绕过 candidate、质量准入和 `model_training_runs` 收据的任务/Excel/historian 旁路；
14. operator 主流程可达，生产批次 ACL 在 list/card/create/overlay/bind/export 全链生效；
15. canonical observation 能保留多来源和冲突修订，不再由首个文件回执垄断观测身份；
16. 原始批次点不直接外发，最终云端请求具备 Token/字节双硬门和可复核成本/裁剪审计；
17. 50 万行/200 万单元格/百万测点基线满足导入、内存、查询计划和恢复性能门；
18. 已发布来源档案的重复导入不要求 operator 手输 field_code、scale/offset 或粘贴表头，只有真实例外需要处理；
19. 自动映射具有来源/工艺作用域、可解释决策、版本审计和安全回灌，DCS/LIMS 规则均可复用；
20. 未知字段、单位/量纲冲突和未绑图谱字段由管理员治理，普通导入路径不自动创造系统真相；
21. 稳态窗任务、训练 candidate、本地预测和外发六层包使用同一版本化 feature schema，原始点/字段/特征/外发数量可解释；
22. current/T-1/T-2/rate/accel 具备完整脱敏与最终消息测试，历史事件按 evidence window 对齐；
23. 只有真实生产批次分组对照通过后才允许宣称自动任务提高准确率；
24. `list.md` 每项状态与真实门禁证据一致。
