# V6.2 · 工业语义规范 v1（`IndustrialFieldSemanticV1`）

> 冻结日期：2026-08-01（G2/I3 完成，门 TC62-SEM、TC62-MEASURE 通过）。
> 权威实现：`src/shared/types/industrial-semantics.ts`（术语与纯判定）、`src/services/industrial-semantic-service.ts`（读写与消费门）、`src/services/measurement-state-service.ts`（测点状态与观测选择）、迁移 `v70 + v75`（存储）。
> 本文件与源码不一致时**以源码为准**，并按共同契约回来修本文件；`npm run test:v62-g2-semantics` 是两者一致性的机器证据。
> 上游裁定：[PLAN §4.1](PLAN-图谱中心工业决策图与可信优化.md)。任务状态：[list.md](list.md) G2。

---

## 一、这份规范解决什么

V6.1 之前，一个字段在系统里只有 `field_code`、`field_name`、`unit` 和一个决策角色。这不足以回答四个每天都要回答的问题：

1. 这两个数**能不能加在一起**？（G1 冻结的 W-1：温度 120 °C 与压力 300 kPa 被直接平均成 210）
2. 这个数**能不能进衡算**？（G1 冻结的 W-5/W-6：他工艺节点进入本工艺守恒式）
3. 这个位号**到底是谁的**？（同一个 `FI-100` 可能属于两个来源档案、两个工艺）
4. 这个映射**可不可信**？（自动映射命中多候选时，此前没有"不可信"这个状态可表达）

规范 v1 为每个字段建立一份**语义身份**，让上述四问都有机器可判的答案，且答案带稳定错误码可进审计与界面。

**本规范不做的事**：不自动猜测现场语义。识别不出就是 `UNKNOWN` 并阻断下游。猜错的代价——让不该进衡算的字段进衡算——远大于留空。

---

## 二、十二类术语

### 2.1 资产层级 `AssetLevel`

`SITE → PLANT → UNIT → EQUIPMENT → PORT → MEASUREMENT_POINT`

自顶向下。上级缺失时不得凭空补齐，只能标 `UNKNOWN` 并阻断依赖该层级的聚合。

### 2.2 量类 `QuantityKind`

`TEMPERATURE`｜`PRESSURE`｜`MASS_FLOW`｜`MOLAR_FLOW`｜`VOLUME_FLOW`｜`MASS`｜`VOLUME`｜`LEVEL`｜`COMPOSITION`｜`DENSITY`｜`VISCOSITY`｜`ENERGY`｜`POWER`｜`DURATION`｜`RATIO`｜`COUNT`｜`CURRENCY`｜`DIMENSIONLESS`｜`UNKNOWN`

**可比性铁律**：只有 `quantity_kind` 与 `canonical_unit` **都相同**的值可以相加或求均值。这是 I1 消灭"跨字段节点均值"的机器判据（TC62-SEM-010/011）。

**可守恒子集** `CONSERVABLE_QUANTITY_KINDS`：`MASS_FLOW`、`MOLAR_FLOW`、`VOLUME_FLOW`、`MASS`、`VOLUME`、`ENERGY`、`POWER`。其余量类进入守恒式一律拒绝并报 `SEM_NOT_CONSERVABLE`——温度不守恒，把温度放进进出相消是量纲错误而非精度问题。

### 2.3 值语义 `ValueSemantics`

| 取值 | 含义 | 时间聚合方式 | 可算术聚合 |
|---|---|---|---|
| `INSTANT` | 瞬时值 | 可取时间均值 | ✅ |
| `RATE` | 速率 | 需按时长加权 | ✅ |
| `TOTAL` | 累积量 | **不可再求和**（会重复计数） | ❌ |
| `LAB_RESULT` | 化验结果 | 带取样时刻与完成时刻两个时间 | ✅ |
| `STATE` | 离散状态 | 不适用 | ❌ |
| `SETPOINT` | 设定意图 | 不适用 | ❌ |

`STATE` 与 `SETPOINT` 任何情况下都不参与数值衡算——设定值不是实测事实。

### 2.4 测点角色：两个独立维度

此前 `field_dictionary.variable_role` 把仪表角色与决策角色压在一维里。v1 拆开：

- **仪表角色** `InstrumentRole`：`PV`｜`SP`｜`OP`｜`MODE`｜`NONE`
- **决策角色** `DecisionRole`：`MV`｜`CV`｜`QV`｜`DV`｜`STATE`｜`DERIVED`｜`UNKNOWN`

同一回路的 `PV` 在决策上通常是 `CV`，`OP` 通常是 `MV`——两者不是同义词。**只有 `MV` 可被优化器操纵**；`CV`/`QV` 是被优化的结果，`DV` 是不可控扰动（TC62-SEM-016）。

### 2.5 介质与相态

`medium` 为自由文本（介质名）；`phase` ∈ `GAS`｜`LIQUID`｜`SOLID`｜`MULTIPHASE`｜`UNKNOWN`。

### 2.6 单位基准 `MeasurementBasis`

三对基准，任一未声明则涉及该字段的守恒式必须阻断：

| 基准 | 取值 | 未声明的后果 |
|---|---|---|
| 质量基 / 摩尔基 | `MASS`｜`MOLAR` | 缺分子量时 kg/h 与 kmol/h 不可互换 → `SEM_MISSING_BASIS` |
| 干基 / 湿基 | `DRY`｜`WET` | 缺含水率时不可互换 |
| 实际 / 标准状态 | `ACTUAL`｜`STANDARD` | 气体体积流量缺标准状态时 Nm³/h 与 m³/h 不可比 → `SEM_MISSING_BASIS` |

声明 `STANDARD` 时**必须同时**给出 `reference_temperature_c` 与 `reference_pressure_kpa`，否则在**写入期**就被拒（`SEM_STANDARD_STATE_INCOMPLETE`，TC62-SEM-015）——不允许先写进去再说。

### 2.7 映射状态机 `MappingStatus`

```text
DRAFT ──人工批准──▶ APPROVED ──撤销──▶ REVOKED
  ▲                                      │
  └──────────── 重新起草 ◀───────────────┘

自动映射多候选或置信度 < 0.8 ──▶ AMBIGUOUS ──人工裁决──▶ DRAFT
```

- 只有 `APPROVED` 且 `mapping_confidence ≥ 0.8`（`MAPPING_CONFIDENCE_FLOOR`）的字段可进衡算与模型输入。
- `AMBIGUOUS`/`REVOKED` **不得**由 LLM 或 renderer 猜测补齐，必须进例外队列由人处理。
- `deriveMappingStatus(confidence, candidateCount)` 的判定：多候选 → `AMBIGUOUS`；零候选 → `AMBIGUOUS`；置信度不足 → `AMBIGUOUS`；单候选高分 → 只到 `DRAFT`，**仍需人工批准**才能到 `APPROVED`（TC62-SEM-007）。

### 2.8 控制关系 `ControlRelation`

`CASCADE_PRIMARY`｜`CASCADE_SECONDARY`｜`RATIO`｜`FEEDFORWARD`｜`SPLIT_RANGE`｜`OVERRIDE`｜`NONE`

### 2.9 事件族 `EventFamily`

`STARTUP`｜`SHUTDOWN`｜`FEED_SWITCH`｜`GRADE_CHANGE`｜`TRAIN_SWITCH`｜`INSTRUMENT_FAULT`｜`MAINTENANCE`｜`UPSET`｜`NORMAL`

除 `NORMAL` 外全部属 `CONTAMINATING_EVENT_FAMILIES`：与稳态窗重叠时判稳必须失败，样本不得进训练（I4 消费）。

### 2.10 周期相位 `CyclePhase`

`FRESH`｜`STEADY`｜`AGING`｜`END_OF_RUN`｜`REGENERATION`｜`UNKNOWN`

### 2.11 证据等级 `EvidenceGrade`

按**可对质程度**排序，不是按精度：

`MEASURED`（有血缘的实测）→ `RECONCILED`（经已批准协调模型）→ `DERIVED`（经已审批公式）→ `MANUAL`（人工核验）→ `ABSENT`（缺失）

对应 PLAN §6.3 的消费顺序。**`ABSENT` 绝不允许静默取零或取默认值。**

### 2.12 语义修订 `semantic_revision`

单调递增，只增不改。每次修订在 `field_semantic_revisions` 留一行：整份语义的规范化 JSON、内容 SHA-256、原因、操作者、时刻。

---

## 三、身份：`semantic_id` 与 `field_code` 的分工

| | `field_code` | `semantic_id` |
|---|---|---|
| 性质 | 人可读的业务主键 | 不可读的不可变身份 |
| 唯一性 | 全局唯一（既有铁律不变） | 全局唯一 |
| 何时变 | 重命名、加工艺命名空间前缀时会变 | **永不变** |
| 用途 | 查询、配置、人机交互 | 跨改名/改别名追溯同一物理测点 |

**为什么不由 `field_code` 派生**：派生身份会随 `field_code` 一起变，那就不是不可变身份。v1 用 `randomblob(16)` 一次性分配。

**保证级别**：身份的分配与不可变性由**数据库触发器**保证，不靠调用点自觉。

- `trg_field_dict_assign_semantic_id`（AFTER INSERT）：任何写入路径插入的新字段自动获得身份。`field_dictionary` 现有四条写入路径（`graph-repository.upsertField`、`database.ts` 种子、`collab-pack-service`、`industry-pack-service`），逐个改既侵入又必然漏掉未来新增的路径，而身份一旦漏一次就不再是身份。
- `trg_field_dict_semantic_id_immutable`（BEFORE UPDATE OF）：改写已分配的身份直接 `RAISE(ABORT)`。

两条都有直接对数据库的断言（TC62-SEM-023/024），包括绕过服务层的裸 `INSERT`。

**别名不触发语义修订**：现场别名存在 `field_dictionary.aliases_json`，不经语义修订路径。所以"别名往返 → `semantic_id` 不变且 `semantic_revision` 不虚增"是结构性成立的，不是靠约定（TC62-SEM-001/002）。

---

## 四、与现有表的兼容映射

### 4.1 `field_dictionary` 新增列（迁移 v70 + v75）

| v1 契约字段 | 数据库列 | 兼容来源 | 回填策略 |
|---|---|---|---|
| `semantic_id` | `semantic_id` | 无 | `randomblob(16)` 一次性分配；触发器保证新行自动获得 |
| `quantity_kind` | `quantity_kind` | 无 | **不回填**，一律 `UNKNOWN` 待人工声明 |
| `canonical_unit` | `canonical_unit` | `unit`（自由文本） | **不回填**——`unit` 是展示文本不是规范单位，自动搬运等于把未校验字符串当契约 |
| `value_semantics` | `value_semantics` | 无 | 默认 `INSTANT` |
| `instrument_role` | `instrument_role` | 无 | 默认 `NONE` |
| `decision_role` | `decision_role` | `variable_role` | **无损回填**：`MV`/`CV`/`QV`/`DV`/`DERIVED` 逐值对应，其余留 `UNKNOWN` |
| `phase` | `phase` | `phase_hint`（`'liquid'`/`'vapor'`） | **无损回填**：`liquid→LIQUID`，`vapor`/`gas→GAS` |
| `basis.*` | `basis_mass_or_molar`、`basis_dry_or_wet`、`basis_actual_or_standard`、`basis_ref_temperature_c`、`basis_ref_pressure_kpa` | 无 | 全空待声明 |
| `sampling_period_s` | `sampling_period_s` | 无 | 空 |
| `expected_lag_s` | `expected_lag_min_s`、`expected_lag_max_s` | `lag_minutes` | **刻意不回填**：`lag_minutes` 是化验标签相对工艺数据的配对偏移（P0-D3），`expected_lag_s` 是物料停留时滞区间。语义不同，自动搬运会制造假精确 |
| `installation_position` | `installation_position` | 无 | 空，必须由现场/工艺侧声明 |
| `instrument_range_min` / `instrument_range_max` | 同名列 | 无 | 空，禁止从历史值猜量程 |
| `calibration_valid_from` / `calibration_valid_until` | 同名列 | 无 | 空，标定有效期未配置时消费门拒绝 |
| `measurement_status` | `measurement_status` | 无 | 默认 `UNKNOWN`；只有 `ACTIVE` 可通过计量状态门 |
| `control_relation` | `control_relation` | 无 | 默认 `NONE` |
| `mapping_status` | `mapping_status` | 无 | 默认 `DRAFT`——存量字段一律视为未批准，不假定既有配置已被审过 |
| `mapping_confidence` | `mapping_confidence` | 无 | 默认 `0` |
| `semantic_revision` | `semantic_revision` | 无 | 默认 `1` |
| `source_profile_id` / `source_tag` / `asset_id` | 同名列 | 无 | 空 |

**回填纪律**：只做**逐值可逆**的对应。`quantity_kind` 与 `canonical_unit` 一律不猜——`TC62-SEM-019` 断言"未经修订的字段必须仍是 `UNKNOWN`"，防止未来有人加"聪明的"启发式回填。

**回填不得成为迁移的硬依赖**：`variable_role`、`phase_hint`、`process_code` 都是后期 `ALTER` 追加列，在足够老的历史库上并不存在。v70 实施时曾因直接引用它们而在 `M4 clean-v1-to-current` 整链演练上整包回滚——可选的兼容映射把必需的迁移炸了。现行做法是**回填前先探列**，且索引只建在本包自己新增的列上。`TC62-SEM-027` 在只有最小 `field_dictionary` 结构的库上直接执行 v70，锁死这条自足性。

### 4.2 沿用而不重建的既有能力

| v1 需要 | 沿用 | 说明 |
|---|---|---|
| 来源档案作用域 | `source_profiles`、`source_profile_mappings`（V6.1 B6） | `UNIQUE(profile_id, profile_version, mapping_revision, process_code, raw_tag_normalized)` 已保证同 tag 在不同 profile/process 下互不干扰 |
| 来源质量码约定 | `source_profiles.quality_code_json` | 未配置或未识别的质量码保持 `UNKNOWN`，不得当作 good 放行 |
| 来源权威与替代顺序 | `source_profile_mappings.authority_rank`、`substitution_order`（迁移 v75） | `authority_rank` 越小越权威；`substitution_order=0` 为主来源，正数为已批准替代；不配置策略即拒绝消费 |
| 映射修订与批准 | `source_profile_mapping_revisions` | v1 不另建映射版本表 |
| 例外队列 | `historian_mapping_exceptions`（V6.1 B8/P8） | `AMBIGUOUS`/`REVOKED` 字段由 `listPendingSemanticExceptions()` 供给，不另建第二个队列 |
| 单位换算与量纲 | `unit_conversions`、`field_type_dimensions`、`industrial-quantity-service` | v1 只声明 `canonical_unit`，换算仍走既有服务 |
| 全局唯一与命名空间 | `graph-repository.upsertField` 的 `${process_code}__${raw}` 前缀逻辑 | v1 不改 `field_code` 规则 |

### 4.3 新增表

`field_semantic_revisions`：追加式语义修订历史。

| 列 | 说明 |
|---|---|
| `semantic_id` / `field_code` | 双向可查 |
| `revision` | 与 `field_dictionary.semantic_revision` 同步，`UNIQUE(semantic_id, revision)` |
| `semantic_json` | 整份语义的**规范化** JSON（键排序 + 基准展平） |
| `semantic_sha256` | 内容哈希，供 G3 的失效传播按内容定位受影响快照 |
| `change_reason` / `changed_by` / `changed_at` | 修订必须留原因与操作者，缺任一即拒绝写入 |

**原子性**：当前事实（`field_dictionary`）与修订历史（`field_semantic_revisions`）在同一事务内同成同败。契约校验失败时两者都不动，不留"改了但没留痕"的半成品（TC62-SEM-021）。

### 4.4 I3 测点消费事实

I3 不建立第二套测点事实。`measurement-state-service` 读取已批准的来源档案、映射修订、`historian_observations`、导入回执和既有 `data_lineage_records`，把静态绑定契约与动态观测质量组合成一条可审计选择结果。

- 静态绑定必须同时满足字段/工艺作用域、`mapping_status=APPROVED`、置信度、仪表角色、安装位置、有效量程、采样周期、标定有效期、`measurement_status=ACTIVE` 和来源策略。
- 动态候选按 `substitution_order`、`authority_rank`、采样时间和稳定 ID 排序；质量码缺失/未知、坏质量、开放冲突、过期、未来时间、非有限值和越量程值一律拒绝。
- 实测候选全部不可用时，只接受已批准的计算值或已核验人工值；再无可用证据返回 `ABSENT`，不以零值、最新任务或启发式猜测补齐。

---

## 五、消费门

四道门，输入字段语义，输出 `{ allowed, reasons[] }`。**原因不短路**——一个字段缺三样东西就报三条，用户需要一次看全。

| 门 | 函数 | 额外要求 |
|---|---|---|
| 进衡算 | `canEnterMassBalance` | 量类可守恒 + 基准齐备（标准状态需参比温压） |
| 可聚合 | `canAggregateTogether(a, b)` | 两侧值语义可聚合 + 量类与规范单位都相同 |
| 进模型 | `canEnterModelInput` | 身份与映射齐备即可，量类不限 |
| 可操纵 | `canBeManipulated` | 决策角色必须是 `MV` |

四道门都先过**身份关**（量类已识别、规范单位非空）与**映射关**（状态为 `APPROVED` 且置信度达标）。

### I3 测点计量消费门

`measurementStateService.evaluateBinding()` 返回静态 `{ allowed, reasons[], calibration_status }`；`selectBestObservation()` 只消费通过静态门的候选，并按以下顺序 fail-closed 选择：

1. 有效的主来源实测值；
2. 有效且已批准的替代来源实测值；
3. 已批准的计算值或已核验人工值；
4. 无可用证据时返回 `ABSENT`。

稳定原因码包括 `MEASURE_SOURCE_POLICY_MISSING`、`MEASURE_QUALITY_MISSING`、`MEASURE_QUALITY_BAD`、`MEASURE_SOURCE_CONFLICT_OPEN`、`MEASURE_STALE`、`MEASURE_FUTURE`、`MEASURE_VALUE_OUT_OF_RANGE`、`MEASURE_CALIBRATION_EXPIRED` 和 `MEASURE_ABSENT`。原因不短路，UI/审计可一次显示完整缺口。

### 稳定错误码

| 码 | 含义 |
|---|---|
| `SEM_UNKNOWN_QUANTITY_KIND` | 量类未识别 |
| `SEM_MISSING_CANONICAL_UNIT` | 无规范单位 |
| `SEM_MAPPING_NOT_APPROVED` | 映射未批准（含字段不存在） |
| `SEM_MAPPING_AMBIGUOUS` | 多候选或低分待裁 |
| `SEM_MAPPING_REVOKED` | 映射已撤销 |
| `SEM_LOW_CONFIDENCE` | 置信度低于 0.8 |
| `SEM_NOT_CONSERVABLE` | 量类不可守恒 |
| `SEM_NOT_AGGREGATABLE` | 值语义或量纲不允许聚合 |
| `SEM_MISSING_BASIS` | 缺质量/摩尔基或实际/标准基 |
| `SEM_MISSING_STANDARD_STATE` | 声明标准状态但缺参比温压 |
| `SEM_NOT_MANIPULABLE` | 非 MV，优化器不得操纵 |

**未知字段一律拒绝**，不当作"没有限制"放行（TC62-SEM-016）。

---

## 六、下游任务如何消费

| 任务 | 消费点 | 替代掉的现状 |
|---|---|---|
| I1 图谱叠加 | `aggregationGate` 判定节点绑定字段能否合并展示 | G1 冻结的 W-1 跨量纲均值 |
| I2 衡算引擎 v2 | `massBalanceGate` 作为进守恒式的前置 | G1 冻结的 W-5/W-6 无工艺过滤与固定容差 |
| I3 测点语义 | `measurementStateService.evaluateBinding`、`selectBestObservation`、`listExceptions`，以及管理员 strict-schema IPC 和图谱页证据入口 | 绑定只有 `tag → field_code`，消费不检查质量/冲突/新鲜度 |
| I7 / O1 经济与约束 | `manipulationGate` + `process_code` 作用域取系数 | G1 冻结的 W-8 经济系数不按工艺过滤 |
| G3 版本哈希 | `semantic_sha256` 与 `semantic_revision` 作为失效传播的输入 | 无 |
| C2 四路编译 | 编译期即要求特征语义完备 | G1 冻结的 W-11 缺特征静默填充 |

---

## 七、本规范明确未做的事

1. **G2 本身没有 IPC 出口**。I3 已补充管理员鉴权、Capability Token 与 strict schema 的测点读取、例外、绑定和修订入口，并在图谱页接入测点证据入口；这不等于所有存量兼容调用都已迁移，也不等于现场配置已完成。
2. **没有对存量字段做语义标注**。新库 30 个出厂字段的 `quantity_kind` 全是 `UNKNOWN`、`mapping_status` 全是 `DRAFT`。这意味着**当前没有任何字段能通过衡算门**——这是正确输出，不是缺陷：在工艺侧声明语义之前，系统本来就不该假装知道哪个数能进守恒式。标注工作需要工艺人员参与，属 I3 与现场配置范围。
3. **没有接管单位换算**。`canonical_unit` 只是声明，实际换算仍走 `industrial-quantity-service` 与 `unit_conversions`。
4. **G2/I3 没有改写衡算、经济和根因消费者**。`graph-data-overlay-service`、`graph-rag-service`、`econ-optimizer-service` 的正式消费接入仍分别属 I1/I2/I7；本轮只提供 I3 计量状态与证据选择事实。
5. **完整资产层级、事件族、周期相位、证据等级仍未全部落库**。I3 只落地测点安装位置和计量状态；事件与周期属 I6，证据等级的快照归档属 C1，其余资产层级仍需后续任务与现场配置。
