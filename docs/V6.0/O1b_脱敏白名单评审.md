# O1b · 外发路径带来源 + 脱敏白名单评审

> 类型：**纯安全评审 / 设计裁定文档**（不含实现代码）
> 战线：V6.0 Wave 4 · O1b（2026-07-25 老板裁定新立，B3 遗留）
> 定位：新泄漏面评审——`provenance` 若随外发出境，`source_tag`（真实位号）与 `source_system`（真实 LIMS/DCS 系统名）会直接落到大模型侧
> 评审依据：CLAUDE.md 永久规则 #5/#8、三层披露公约 #16；O1「LLM 输出四分类 + 自造数值检测 + restore 白名单为底座」完成记录
> 裁定口径：**以源码为准，保守裁定**（新泄漏面一律从严）

---

## 0. 源码事实底座（当日 grep 核验）

| 事实 | 位置 | 结论 |
|------|------|------|
| **外发实际取用 `build(taskDetail)`** | `external-model-call-service.ts:346` `const contextPackage = taskContextBuilder.build(taskDetail);` | 外发链路事实入口 = `build()`，**非** `buildSixLayerPack()` |
| `build(taskDetail)` **当前不挂 provenance** | `task-context-builder.ts:193-239`，metric 对象键集 = `{field_code, field_name, value, unit, is_external_send, metrology_note}` | 现状零泄漏；O1b 是"要不要接线、以何形态接"的**前瞻裁定**，不是修既有泄漏 |
| `buildSixLayerPack()` 挂**完整** `FieldProvenance`（含 `source_system` + `source_tag`） | `task-context-builder.ts:1048-1292`，`prov()` 于 1061 行注入 | 全量画像只用于**内部**拓扑骨架/血缘抽屉，**不得原样复制进 `build()` 外发路径** |
| `FieldProvenance` 全字段 | `task-context-builder.ts:77-97` | 见 §1 逐项清单 |
| 外发前脱敏 = **深拷贝 + 只改已知键** | `desensitization-pipeline.ts:469` `JSON.parse(JSON.stringify(contextPkg))`；`processLayer2/3/4/5` 仅 mutate `value`/`field_code` 等已知键 | **关键风险：`provenance` 作为未知兄弟键会被深拷贝原样保留、脱敏管线不触碰、直穿到 LLM**（见 §3 泄漏机理） |
| C 类强制外发阻断只认 `is_external_send` / `field_classification.external_send_allowed`，**逐字段的 value** | `desensitization-pipeline.ts:531-550, 899, 1101` | 现有 `external_send_allowed=0` 门**只护字段值，不护 provenance 兄弟块**——位号藏在 provenance 里，绕过该门 |
| `field_classification` schema | `db-migrations.ts:2897-2907` | `field_code / classification(A/B/C) / restore_whitelist / external_send_allowed(C=0) / pack_id` |
| 四正交维度枚举 | `industrial-data-point.ts:21-31` | `ValueKind` / `AcquisitionSource` / `VerificationStatus` / `QualityGrade`（见 §2） |

**核心结论先行**：`provenance` 是脱敏管线当前**完全不认识**的兄弟键。一旦在 `build()` 外发路径挂上全量 `FieldProvenance`，`source_tag`（位号）与 `source_system`（系统名）会**绕过全部现有脱敏门直穿大模型**。因此白名单必须**在 `build()` 构造侧就只产出脱敏形态**，绝不能指望下游 `desensitize()` 去过滤一个它不解析的嵌套块。

---

## 1. 泄漏面清单：`FieldProvenance` 逐字段风险定级

`buildSixLayerPack` 注入的 `FieldProvenance`（`task-context-builder.ts:77-97`）全字段逐项评估，若原样进入外发路径：

| 字段 | 语义 | 是否敏感标识 | 泄漏内容 | 风险定级 |
|------|------|------|------|------|
| `source_tag` | **真实位号**（如 `TI-2103A`/`FIC-401`） | ✅ **强标识** | 直接暴露现场仪表位号 → 可反推工艺布局、装置规模、控制方案 | 🔴 **P0 禁出** |
| `source_system` | **真实系统名**（如 `LIMS-Sinopec-QD` / `PHD-Historian`） | ✅ **强标识** | 暴露企业身份、厂区、供应商体系、IT 资产指纹 | 🔴 **P0 禁出** |
| `lineage_id` | `data_lineage_records.id` 主键 | ⚠ 内部标识 | 本身是自增 ID，但为内部血缘游标，出境无业务价值、徒增关联面 | 🟠 P1 禁出（无出境理由） |
| `timestamp` | 血缘行数据时间 | ⚠ 准标识 | 精确到秒的时间戳可做批次/班次指纹、跨源关联（去匿名侧信道） | 🟠 P1 脱敏泛化（至多到日粒度或整体剔除） |
| `transformation_history` | 原值→现值每一步变换 | ⚠ 可能含绝对值 | 变换步骤可能内嵌原始数值 / ref 基准 / 中间量 → 潜在数值反推面 | 🟠 P1 禁出（不确定即从严剔除） |
| `value_kind` | 值性质（OBSERVED/CALCULATED/…） | ❌ 类别枚举 | 仅 6 值封闭枚举，无个体标识；对 LLM 判断证据强度有用 | 🟢 **可出境** |
| `verification_status` | 核验状态（UNVERIFIED/VERIFIED/APPROVED） | ❌ 类别枚举 | 3 值封闭枚举，无标识；证据强度维度 | 🟢 **可出境** |
| `quality_grade` | 质量等级（A/B/C/BLOCKED） | ❌ 类别枚举 | 4 值封闭枚举，无标识；数据等级维度（呼应披露公约 L2 六格） | 🟢 **可出境** |
| `acquisition_source` | 采集来源（FILE/MANUAL/INTERNAL） | ⚠ 弱类别 | 3 值枚举本身无标识，但**方向上等价于"来源类别"**——可作为脱敏后来源类别的原料（见 §2） | 🟡 泛化后可出 |
| `is_unknown` | 占位画像标记 | ❌ 布尔 | 无标识；表明"查不到血缘"，对 LLM 判可信度有用 | 🟢 可出境 |

**逐字段禁出小结（核心裁定）**：**`source_tag`、`source_system`、`lineage_id`、`transformation_history` 四项最终禁止出境**；`timestamp` 禁精确值（如需保留仅日粒度）；`acquisition_source` 仅以泛化"来源类别"出境，原始枚举不单独外发。

---

## 2. 白名单裁定：可出境维度与粒度

**采纳任务建议基线并按源码可行性确认**：外发 provenance 只带**决策证据三维 + 一个脱敏后来源类别**，其余全部禁出。三维直接对齐披露公约 #16 的 L2 六格证据卡（数据等级 / 模型资格 / OOD / 规则 / 区间 / 风险中的"数据等级"锚点）。

### 2.1 出境白名单（`OutboundProvenance` 目标形态）

| 出境维度 | 取值来源 | 粒度 | 挡位 |
|------|------|------|------|
| `quality_grade` | 原 `quality_grade` | 封闭枚举 A/B/C/BLOCKED 原样 | ✅ 允许出境 |
| `value_kind` | 原 `value_kind` | 封闭枚举 6 值原样 | ✅ 允许出境 |
| `verification_status` | 原 `verification_status` | 封闭枚举 3 值原样 | ✅ 允许出境 |
| `source_class` | **由 `acquisition_source` + `source_system` 泛化映射**得出的**类别常量** | 仅泛化类别串，见 §2.2 | 🟡 脱敏泛化后出境 |
| `is_unknown` | 原 `is_unknown` | 布尔 | ✅ 允许出境 |

### 2.2 `source_class` 泛化映射（禁带真实系统名的关键）

`source_class` 是一个**封闭的泛化类别枚举**，由 `acquisition_source`（主）+ `source_system` 的粗分类（辅）映射得到，**映射后彻底丢弃 `source_system` 原串**：

| 泛化类别（出境常量） | 触发条件（示例，实现时以映射表为准） |
|------|------|
| `DCS_HISTORIAN`（DCS/历史库） | `acquisition_source=INTERNAL` 且系统属实时/历史库类 |
| `LAB_LIMS`（化验/LIMS） | 系统属实验室/化验类 |
| `FILE_IMPORT`（文件导入） | `acquisition_source=FILE` |
| `MANUAL_ENTRY`（人工录入） | `acquisition_source=MANUAL` |
| `UNKNOWN_SOURCE`（未知来源） | `is_unknown=true` 或无法归类 |

> ⚠ 映射表为**白名单式**（只列已知类别→输出类别常量），任何**未列入的 `source_system` 一律落 `UNKNOWN_SOURCE`**，绝不把未知系统名透传。类别常量是系统内固定串，**不含任何厂区/供应商/位号信息**。

### 2.3 逐字段三挡总表

| 字段 | 裁定 |
|------|------|
| `source_tag` | 🔴 **禁止**（永不出境，构造侧不写入外发形态） |
| `source_system` | 🔴 **禁止**（仅作 `source_class` 泛化的内部输入，映射后丢弃） |
| `lineage_id` | 🔴 **禁止** |
| `transformation_history` | 🔴 **禁止**（潜在数值反推面，从严剔除） |
| `timestamp` | 🔴 **禁止**（如未来确有需要，仅允许日粒度；本期从严禁出） |
| `acquisition_source` | 🟡 **脱敏泛化**（并入 `source_class`，不单独出境原始枚举） |
| `quality_grade` | 🟢 允许出境 |
| `value_kind` | 🟢 允许出境 |
| `verification_status` | 🟢 允许出境 |
| `is_unknown` | 🟢 允许出境 |

---

## 3. 接线方案

### 3.1 泄漏机理（为何不能靠下游脱敏过滤）

`desensitize()`（`desensitization-pipeline.ts:450`）第一步 `JSON.parse(JSON.stringify(contextPkg))` 深拷贝**保留一切键**，随后 `processLayerN` 只按已知键名（`value`/`field_code`/…）改写。`provenance` 是这些方法**从不遍历的兄弟键**，故会**原样直穿**至 LLM 载荷。现有 `external_send_allowed=0` 强制阻断（531-550 行）也只作用于逐字段 `value`，护不到 provenance 内的位号。

**结论**：白名单必须**在 `build()` 构造侧施加**（"出厂即脱敏形态"），不能新增下游 provenance 遍历逻辑去追着过滤——那等于给脱敏管线再开一个需要维护的深遍历面，违背保守原则。

### 3.2 `build(taskDetail)` 携带来源的最终形态

`build()` 的每个 metric 对象在既有键集旁，**只挂 `OutboundProvenance` 兄弟块**（对齐 B3 "兄弟键不改既有形状"契约，全局裁定 8；ML 只读 `layerN` 数值键，不受影响）：

```
metric = {
  field_code, field_name, value, unit, is_external_send, metrology_note,   // 既有键（不动）
  provenance: {                          // ← O1b 新增，外发白名单形态（非全量 FieldProvenance）
    quality_grade,            // A|B|C|BLOCKED
    value_kind,              // OBSERVED|CALCULATED|PREDICTED|SIMULATED|RECOMMENDED|ASSUMED
    verification_status,     // UNVERIFIED|VERIFIED|APPROVED
    source_class,            // DCS_HISTORIAN|LAB_LIMS|FILE_IMPORT|MANUAL_ENTRY|UNKNOWN_SOURCE
    is_unknown               // boolean
    // ⛔ 无 source_tag / source_system / lineage_id / transformation_history / timestamp
  }
}
```

顶层 `provenance_summary` 若也随 `build()` 外发，**同样只出白名单形态**：保留 `runtime_mode / total_slots / with_provenance / unknown_slots / blocked`，但 **`unknown_fields` 字段清单禁出**（那是真实 field_code 列表，属内部治理信息，不外发）。

### 3.3 脱敏管线在哪一环配合

1. **构造侧（build，主闸）**：`build()` 直接产出 §3.2 白名单形态。真实 `source_tag/source_system` **永不进入外发对象**——这是唯一必须落地的过滤点。
2. **脱敏管线（desensitize，防御纵深）**：新增一条**兜底断言**——在深拷贝后遍历所有 metric，**若发现 `provenance.source_tag` 或 `provenance.source_system` 存在则整个 provenance 块剔除并告警**（保守：宁可丢证据不可漏位号）。此为第二道防线，防止未来有人误把全量画像塞进外发路径。
3. **restore 白名单配合**：provenance 是**单向出境的证据元数据，不参与 restore 回填**。restore（`restore()`）按 `field_classification.restore_whitelist` 还原字段**值**，与 provenance 块解耦——LLM 返回内容里即便出现 provenance 相关字符串也不应被当作可还原字段（呼应 O1"自造数值不入事实层"）。

---

## 4. 外发契约测试段（与 O1 共用）

在 O1 已建的**外发契约测试段**内追加 provenance 白名单断言（同一测试段，避免另起门面）。断言点：

**强断言（禁出，任一命中即 FAIL）**——对 `build(taskDetail)` 产物**及** `desensitize()` 产物**递归全遍历**：
1. 任何 metric 的 `provenance` 中**不得出现** `source_tag` 键，且序列化全文**不得含**任一真实位号样本串。
2. 任何 metric 的 `provenance` 中**不得出现** `source_system` 键，且全文**不得含**任一真实系统名样本串（如注入 `LIMS-XXX`/`PHD-Historian` 探针后断言其不在外发 JSON 中）。
3. `provenance` 中**不得出现** `lineage_id` / `transformation_history` / `timestamp` 键。
4. 顶层 `provenance_summary` **不得含** `unknown_fields` 数组。
5. **注入探针法**：构造血缘行含哨兵 `source_tag='SENTINEL_TAG_9F'` 与 `source_system='SENTINEL_SYS_9F'`，走完整 build→desensitize，断言最终外发 JSON 全文 `.includes('SENTINEL_')===false`。

**正向断言（三维可出）**：
6. 白名单三维 `quality_grade` / `value_kind` / `verification_status` 在外发 provenance 中**存在且取值属各自封闭枚举**。
7. `source_class` 存在且**仅取** `{DCS_HISTORIAN, LAB_LIMS, FILE_IMPORT, MANUAL_ENTRY, UNKNOWN_SOURCE}` 之一；喂入未知系统名时断言输出 `UNKNOWN_SOURCE`。

**契约不回退断言（沿用 B3 SB3 精神）**：
8. 剥掉 metric 的 `provenance` 键后，键集与改造前逐键一致（ML predict 载荷形状不变，全局裁定 8）。

> 测试段登记：并入 O1 外发契约段，同时在 `docs/V3.0/待测试追踪表.md` 登记 O1b 补测项。

---

## 5. 实现分工提示（交 Opus 实现者）

1. **只碰构造侧，别改脱敏遍历主逻辑**：主过滤在 `task-context-builder.ts` 的 `build()`；脱敏侧只加一条"发现 `source_tag/source_system` 即剔除 provenance 块"的**兜底断言**（防御纵深，非主闸）。
2. **复用 B3 已有解析器**：`loadLatestProvenanceByField()` 已能取全量画像；O1b 在 `build()` 内取到全量后**立即经白名单投影函数**降为 `OutboundProvenance`，全量画像**不落外发对象**。投影函数是唯一新增纯函数（`FieldProvenance → OutboundProvenance`），无副作用、易测。
3. **`source_class` 映射表白名单式**：只列已知系统类别→输出常量，未列入一律 `UNKNOWN_SOURCE`；映射表禁止把 `source_system` 原串拼进输出。
4. **与 `field_classification.external_send_allowed` 的衔接**：
   - 现机制护的是**字段值**（C 类 `external_send_allowed=0` → 值 `[REDACTED]`）。O1b 护的是**provenance 元数据块**，两者正交、叠加生效。
   - **裁定**：某字段 `external_send_allowed=0`（C 类核心机密）时，其 provenance **一并不外发**（值都不出，来源画像更不该出）——实现时在投影函数入口即判：`external_send_allowed===0 → provenance 整块置 null / 不挂`。这样把 provenance 门与既有分级门统一到同一开关，管理员改分级即同时管住来源。
   - 未分级字段（`external_send_allowed=-1`）按 §2 白名单三维 + `source_class` 正常投影出境（三维本身无标识，安全）。
5. **枚举全部复用**，禁另造：`ValueKind/AcquisitionSource/VerificationStatus/QualityGrade` 来自 `industrial-data-point.ts`（全局裁定 5）。
6. **i18n**：`source_class` 五类别常量上屏需中文名（DCS/历史库、化验/LIMS、文件导入、人工录入、未知来源），按规则 #9 即时翻译 + 规则 #14 人语优先（编码只作次要标注）。
7. **完工门**：`npm run verify` 四连全绿；外发契约段（含 §4 哨兵注入）纳入回归。

---

## 附：核心裁定一句话

**外发 provenance 只带「质量等级 + 值性质 + 核验状态」三维 + 脱敏后的来源类别 `source_class`；`source_tag`（真实位号）、`source_system`（真实系统名）、`lineage_id`、`transformation_history`、`timestamp` 五项一律禁止出境，且过滤必须在 `build()` 构造侧完成（脱敏管线深拷贝会原样直穿未知兄弟键，护不住 provenance）。**
