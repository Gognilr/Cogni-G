# ChatGPT 外部源码审查报告（批次 4：质量门 / 数据协调 / 量纲 / 稳态 / 训练准入）

> 审查日期：2026-07-27  
> 审查方式：只读；覆盖提示词指定 6 个文件，并对纯函数执行不写盘安全探针。  
> 对照规格：`docs/V6.0/I1_数据协调数学规格.md`、`docs/V6.0/E1_量纲内核类型设计.md`。

## 总体判断

数学引擎外围存在可直接制造“假绿”的边界错误：空数据与全非法时间戳可获 A/PASS；协调入口未执行 Quantity/base 单位归一，`null` 又会变成实测零；量纲内核还允许跨单位族注入和不同 baseUnit 混算。训练准入会忠实消费这些错误证据，故不能视为生产级闭环。

## 发现清单

| 编号 | 严重级 | 文件:行 | 问题 | 触发条件 | 代码证据 | 修复建议 |
|---|---|---|---|---|---|---|
| B4-01 | P0 | `src/services/reconciliation-service.ts:20-24,144-180`；`docs/V6.0/I1_数据协调数学规格.md:15,84`；`docs/V6.0/E1_量纲内核类型设计.md:37,64` | 数据协调入口直接接收裸 `number`，没有字段单位、`Quantity` 构造或 base 单位归一；这与 I1“所有量进入前已由 E1 归一”、E1“I1 入参全部收 Quantity”的硬契约相反。不同单位的流量可在同一平衡式中直接相加减并产出 χ² 结论。 | 调用方提交同量纲但单位不同的原始值，或把 ℃/kPa 等错误单位的数字填进字段。 | `ReconciliationRunInput.values` 是 `Record<string,number|null|undefined>`；`run()` 将数字原样放入 `y` 并送 `mlBridgeService.reconcile`，全程未调用 `industrialQuantityService.fromField`，payload 也没有单位信息，服务无法证明输入已归一。 | 协调服务必须从绑定批次的权威测点表读取“值+单位”，逐字段用 E1 构造 Quantity 并验证同一约束的量纲齐性；若仍允许外部传值，则 payload 必须携带单位和来源证据，服务层重新归一，禁止信任调用方声明。 |
| B4-02 | P0 | `src/services/industrial-quantity-service.ts:193-223`；`src/services/industrial-quantity.ts:215-254,336-342` | 动态量纲边界未阻断单位族错配：`fromField` 已知字段量纲后，`convertToBase` 只按单位码查换算，不核对换算行 `dimension` 与字段 `dim`；未知单位更被当成“自身即 base”。纯运算随后只比较 `dim`，不比较 `baseUnit`。 | 质量字段传入 `c`、流量字段传入未知/拼错单位，或构造两个 `dim` 相同但 `baseUnit` 不同的 Quantity。 | `convertToBase` 找到换算行即返回其 `to_unit`，没检查 `conv.dimension`；找不到则原值返回。`sameDimOrThrow` 只比较 `a.dim!==b.dim`。安全探针证实 `1 kg + 1 lb` 返回 `{value:2,baseUnit:"kg",dim:"M1"}`，两者 `cmp` 返回 0。 | 入口必须验证 `dimensionOfUnit(rawUnit)===field dim`；未知单位仅对明确登记的“不可换算自基准单位”放行，不能默认自证。`Quantity` 构造及 `add/sub/cmp` 均校验规范 baseUnit 一致；为温度/温差和未知单位补性质测试。 |
| B4-03 | P0 | `src/services/data-quality-gate-service.ts:223-247,264-266,479-503` | 空序列和全非法时间戳序列会得到 A/PASS：空集合完整率、时间分均为 1；非法时间戳被过滤出时间分析，但其数值仍计为有效值，且不会产生事件。该结果可被训练准入作为 A 级证据消费。 | `points=[]`；或点有数值但所有 `ts` 均无法被 `Date.parse` 解析。 | 空序列令 `totalExpected=0` 后 `completeness=1`；非法 `ms` 从 `msSeq/deltas` 消失，`timingScore` 保持 1；评级只看事件数。探针实际得到：空序列 A/PASS、overall=1、0 events；两个非法时间戳的有效数值同样 A/PASS、overall=1、0 events。 | 增加 `UNASSESSED`/`NO_DATA` 结论；零点、低于最小样本数、无任何有效时间戳必须 fail-closed，不能进入 A/B。非法时间戳计 critical/major 完整性事件并从有效读数中剔除；持久化前校验 `valid_time_count` 与覆盖跨度。 |
| B4-04 | P1 | `src/services/reconciliation-service.ts:158-168,180-186` | 缺失测量 `null` 被 `Number(null)` 转成 0；只要字段登记了正 `precision_abs`，它就被标为“已测零值”，而非未测变量。协调值、残差、χ² 与落库原始值都会被静默污染。 | `values[fieldCode]=null` 且该字段存在正精度。IPC 当前 schema 明确允许 `nullable()`。 | `const number = typeof val==='number' ? val : Number(val)`；`Number(null)===0`，随后 `isMeasured=true`，`y.push(0)`。探针确认 JavaScript 转换结果为 0。 | 先显式判断 `val===null||val===undefined`，缺失只能进入 `measured_mask=false`；字符串等非 number 在服务层拒绝。落库中缺失值保留 `null`，不要用 0 充当占位，并补 null/undefined/0 三分测试。 |
| B4-05 | P1 | `src/services/reconciliation-service.ts:87-112,144-186` | 协调运行未校验 `batch_id` 是否存在、是否属于模型的 `process_code`；训练资格查询又仅用“模型 id + 传入批次 id”认定最新运行，可能把跨工艺手工运行当成该批次的平衡证据。 | 用户以工艺 A 的 active 模型、工艺 B 的批次 id 和自填 values 执行协调。 | `run()` 只读取 model/status，不查询 `production_batches`，然后原样把任意 `input.batch_id` 写入运行；`assessBatchTrainingEligibility` 以同一对键查最新状态，没有再核对批次工艺。 | 在同一事务内查询批次，强制 `batch.process_code===model.process_code`；协调值从该批次权威事实读取，不接受任意替代。运行证据记录批次/模型/输入快照哈希，资格门复核三者绑定。 |
| B4-06 | P1 | `src/services/industrial-quantity-service.ts:60-72,79-89,94-116,168-181`；`src/services/industry-pack-service.ts:631-662` | 量纲/字典/换算缓存不区分数据库实例，且行业包运行期写入单位换算后未失效缓存。此前缓存的 `null` 或旧换算可跨测试库、沙箱切库或同进程行业包导入继续生效。 | 先查询某字段/单位形成缓存，再导入包含该元数据的行业包；或同一 singleton 依次传入两个数据库。 | 三个 Map 的 key 只有 fieldCode/type/unit；注释明确 pack.import 等写路径应 `clearCache()`，但当前调用仅见 graph 字典写路径，行业包 631-662 行写 `unit_conversions` 后无失效调用。 | 缓存按数据库身份/生命周期隔离；数据库打开、关闭、沙箱切换和行业包事务提交后统一失效。更稳妥是把缓存封装进数据库 session，并为“先 miss、后导包”补回归测试。 |
| B4-07 | P2 | `src/services/steady-state-detector.ts:230-274` | `isSteadySeries([])` 与全 NaN 序列返回 `steady:true`。当前 historian 主调用点有最小窗点数守卫，降低了现实可达性，但导出的纯函数本身仍把“判不了”编码成“稳态”。 | 新调用方直接调用空/非有限数组，或上游过滤后留下空窗。 | 无可用 R 值时 `verdictFromR` 以 `infCount===0` 返回 steady；退化分支又无条件 steady。探针得到空数组 `steady:true,n_used:0`，全 NaN 同样 `steady:true,n_used:0`。 | 新增 `INSUFFICIENT_DATA/INVALID_INPUT` 三态或抛稳定错误；入口要求有限值和最小样本数。只有“样本数充足且全部为同一有限常数”的序列才可走退化稳态。 |
| B4-08 | P2 | `src/services/training-admission-service.ts:634-641` | 源文件把真实 NUL 字节嵌入批次空值 Map 哨兵字符串，导致 `rg` 等文本审查工具把整个文件视为 binary 并只报 “binary file matches”，可让文本门禁和人工检索漏掉该服务。 | 使用默认文本 grep/rg、基于文本的规则扫描或差异审查。 | 字节探针定位唯一 NUL 在 offset 30705，对应 `const key = r.batchId ?? '<NUL>null'`；本轮 `rg` 对该文件确实转为 binary 提示。运行语义虽可用，但源码可审计性下降。 | 改为源码转义字面量 `'\u0000null'`，或使用独立 Symbol/结构化 key；增加“源文件不得含 NUL”仓库门禁。 |

## 待核实假设

1. I1/E1 规格文字是本轮明确要求的对照契约；若产品另有“调用方保证 values 已为 base”的契约，当前 payload 仍缺单位/来源证明，服务无法校验，不能据此降级 B4-01。
2. `production_batches.id` 与 `reconciliation_runs.batch_id` 的数据库外键只能证明批次存在，不能证明该批次与模型同工艺；B4-05 需要服务层关系校验。
3. historian 当前在调用 `isSteadySeries` 前检查 `MIN_WINDOW_POINTS`，所以 B4-07 定为 P2；若其他运行期入口直接暴露该函数，应提升严重级。
4. 训练准入的最差等级和“未评估不得正式训练”规则本身是 fail-closed；问题是它信任最新 H1 评估，故 B4-03 的 A 级假绿会绕过准入而非被修正。

## 安全探针结果

探针仅调用编译后的纯函数，没有写数据库或文件：

```text
dq-empty        = grade A, gateStatus PASS, overall 1, events 0
dq-invalid-ts   = grade A, gateStatus PASS, overall 1, events 0
steady-empty    = steady true, n_used 0, degenerate true
steady-all-NaN  = steady true, n_used 0, degenerate true
1 kg + 1 lb     = 2 kg
cmp(1 kg,1 lb)  = 0
Number(null)    = 0
training-admission-service.ts NUL = 1 byte at offset 30705
```

## 实际读取文件与行数

提示词登记与当前源码一致：6/6，合计 2680 行。

| 文件 | 行数 |
|---|---:|
| `src/services/training-admission-service.ts` | 677 |
| `src/services/data-quality-gate-service.ts` | 651 |
| `src/services/steady-state-detector.ts` | 501 |
| `src/services/industrial-quantity.ts` | 361 |
| `src/services/industrial-quantity-service.ts` | 292 |
| `src/services/reconciliation-service.ts` | 198 |

补充追踪：I1/E1 两份规格、协调 IPC 的 nullable 输入约束、historian 稳态调用守卫、行业包单位换算写路径。

## 未覆盖

1. 未启动 ML HTTP 服务，没有对 Python 协调引擎的奇异矩阵、条件数和剔除算法重复压测；本批发现集中在 TS 引擎前边界。
2. 未修改数据库构造跨工艺协调运行，避免污染工作库；B4-05 由无关系校验的确定控制流确认。
3. 未 fuzz 量纲指数、极大/极小浮点与温度 offset；未改源码、未补测试。

## 修复优先级 Top 5

1. 让协调输入真正经过 Quantity/base 单位归一，并把单位和事实来源纳入证据。
2. 修复空数据/非法时间戳获得 A/PASS 的质量门假绿。
3. 阻断单位族错配、未知单位自证和不同 baseUnit 混算。
4. 将协调 `null` 保持为未测变量，并绑定模型、批次、工艺与输入快照。
5. 修复量纲缓存生命周期，同时清除源码真实 NUL 和稳态空窗假绿。

---

## 修复复验记录（2026-07-27）

本批 8 项已全部修复，状态为 **8/8 已关闭**。

| 编号 | 状态 | 修复结果 |
|---|---|---|
| B4-01 | ✅ | 协调输入改为结构化“值+单位+来源+来源记录”，逐字段构造 Quantity 并只向引擎发送 base 数值。 |
| B4-02 | ✅ | 字段量纲与单位族不符、未知单位、同量纲不同 baseUnit 的加减比较均阻断。 |
| B4-03 | ✅ | 空序列、低样本和全非法时间戳 fail-closed 为 D/BLOCKED；非法时间戳读数不计有效样本。 |
| B4-04 | ✅ | `null/undefined` 保持未测变量，`measured_mask=false`，证据账保存 `null` 而非 0。 |
| B4-05 | ✅ | 协调运行核验批次存在、已确认且 `batch.process_code===model.process_code`，并保存来源证据哈希。 |
| B4-06 | ✅ | 量纲缓存加入数据库 epoch 隔离；字典/图谱/行业包写入提交后统一失效，负缓存可即时刷新。 |
| B4-07 | ✅ | 空/非有限/样本不足序列不再判稳；仅样本充分的有限常值允许退化稳态。 |
| B4-08 | ✅ | 移除源码真实 NUL，专项测试遍历源码文本并禁止 NUL 回潮。 |

复验证据：`test/v60-external-review-b4.js` 覆盖 Quantity 归一、单位错配、null、跨工艺、缓存跨库/导包、空质量门、空稳态和源码 NUL；完整 `npm run verify` 退出码 0。
