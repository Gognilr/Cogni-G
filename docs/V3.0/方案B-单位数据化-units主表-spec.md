# 方案 B 彻底数据化 Spec — `units` 录入主表 + `unit_conversions` 换算子表

> 创建：2026-06-26 ｜ 作者：Opus ｜ 母文档：[UI审查-28项整改方案-任务文档.md](UI审查-28项整改方案-任务文档.md) §D / [W3 spec §D](W3-架构spec-数据导入中心+功能解锁+禁用启用+单位.md)
> 触发决策：产品**会走多行业** → "行业包自带单位族"成为真实需求，只有彻底数据化能解锁 → 上彻底版。
> 核心纪律：**不污染换算表**。新建 `units` 录入主表（全部录入单位含无量纲的），`unit_conversions` 保持纯净（仅可线性换算的子集）。

---

## 1. 现状与冲突（已核实）

| | `UNIT_OPTIONS`（[app.js:2058](../../src/renderer/app.js)，前端常量） | `unit_conversions`（[database.ts:2231](../../src/main/database.ts)，DB） |
|--|--|--|
| 目的 | 录入下拉枚举（人选） | 换算因子（G7 [unit_convert](../../src/services/llm-tool-registry.ts) 算） |
| 单位表示 | 显示符 `MPa`/`℃`/`m³`/`%` | 归一码 `mpa`/`c`/`m3`（`normUnit`：小写+去°+³→3） |
| 覆盖 | 15 组 ~70 个（含 %/ppm/pH/rpm 等**无换算关系**） | 6 量纲 ~22 行（pressure/flow/mass/length/volume/temperature） |
| 分组键 | `group` 中文 | `dimension` 英文 |

**两集互有出入**（关键）：`psi`/`g/s`/`km` 只在换算表无录入项；`mmHg`/`μm`/`nm`/`L/min`/`Nm³/h` 在录入表但无换算行。→ 单位是否可换算**不能按 group 推**，必须看 `unit_conversions` 是否有行。

---

## 2. 目标架构

```
units（录入下拉单一事实源；全部录入单位含无量纲；行业包可追加）
  unit_code     TEXT  归一码 normUnit(display)，如 'mpa' 'c' 'm3' '%' 'ph'
  display_label TEXT  显示符，如 'MPa' '℃' 'm³' '%' 'pH'
  group_label   TEXT  录入归类（中文，做 i18n key），如 '压力' '温度' '其他'
  dimension     TEXT  量纲族（可空），可换算者填 'pressure'…，无换算关系者 NULL
  convertible   INT   1=有 unit_conversions 行参与换算；0=仅录入（%/pH/…）
  sort_order    INT
  pack_id       TEXT  'builtin' / 'needle_coke' / 'metallurgy' …
  UNIQUE(unit_code, pack_id)

unit_conversions（换算因子，**保持现状不动**，仅可换算单位）
  from_unit → to_unit(base), factor, offset, dimension, pack_id
```

### 一致性契约（启动断言 + 测试守卫，防漂移）
- **正向（强制）**：每个 `unit_conversions.from_unit`（builtin）必有 `units` 行，`unit_code` 匹配且 `convertible=1`、`dimension` 一致。**不允许孤儿换算行**。
- **反向（不强制）**：`units` 可含 `convertible=0`、`dimension=NULL` 的行且无换算行（%/ppm/pH/μm…）——这是本设计的核心，无量纲单位只录入不换算。

---

## 3. 实施分解

### 🅞 Opus（高风险，触达换算链 / 包机制）

**3.1 DB 迁移**（`database.ts` SQL_MIGRATIONS 末尾，幂等）
```sql
CREATE TABLE IF NOT EXISTS units (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  unit_code TEXT NOT NULL,
  display_label TEXT NOT NULL,
  group_label TEXT NOT NULL,
  dimension TEXT,
  convertible INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  pack_id TEXT DEFAULT 'builtin',
  UNIQUE(unit_code, pack_id)
);
CREATE INDEX IF NOT EXISTS idx_units_group ON units(group_label, sort_order);
```

**3.2 seedUnits()**（`database.ts`，幂等，紧随 seedUnitConversions 调用后）
- 把 `UNIT_OPTIONS` 的 15 组 70 单位写入 `units`：`unit_code=normUnit(display)`、`display_label=原符`、`group_label=组中文`、`sort_order` 递增。
- 写入后 `UPDATE units SET convertible=1, dimension=(SELECT dimension FROM unit_conversions WHERE from_unit=units.unit_code AND pack_id='builtin') WHERE unit_code IN (SELECT from_unit FROM unit_conversions WHERE pack_id='builtin')`。
- 补齐换算表里有、录入组没有的单位（满足正向契约）：`psi`→压力、`g/s`→流量、`km`→长度/尺寸（display=psi/g/s/km，convertible=1，dimension 取换算行）。
- `normUnit` 逻辑在 seed 内联（小写 / 去 `°` / `³`→`3`），与 [llm-tool-registry.ts:60](../../src/services/llm-tool-registry.ts) 保持一致。

**3.3 一致性断言**：seed 末尾对正向契约做一次 `SELECT` 校验，违例 `console.warn`（不阻断启动，测试段做硬断言）。

**3.4 `.cgpack` 行业包接入**（`industry-pack-service.ts`）
- `PackPayload` 加 `units?: PackUnit[]`（`PackUnit = {unit_code?, display_label, group_label, dimension?, convertible?, sort_order?, factor?, offset?}`；`unit_code` 缺省由 display 归一）。
- `importPack`：写 `units` 行（`pack_id`=包）；若 `factor` 提供则同步写 `unit_conversions` 行（`from_unit=unit_code`、`to_unit`=该 dimension 的 base、`dimension`、`pack_id`）→ 包带换算单位即同时进 G7。复用 `skip/overwrite/onlyIfEmpty` 策略。
- `exportPack`：`SELECT … FROM units WHERE pack_id=?`（按工艺导出时 pack_id 过滤；builtin 不导出，避免重复内置）。带换算的回带 factor/offset（LEFT JOIN unit_conversions）。

### 🅢 Sonnet（低风险）

**3.5 只读 IPC** `unit:listForSelect`（免 token，[ipc/property.ts](../../src/main/ipc/property.ts) 或 system.ts 同构）
返回按 group 分组：`[{ group_label, units:[{unit_code, display_label, dimension, convertible}] }]`，按 `sort_order`。builtin + 所有已导入包合并去重（同 unit_code 取 builtin 优先）。

**3.6 preload** `window.api.unit.listForSelect()`（+ 可选 `unit.add` 管理员，Capability Token）。

**3.7 前端换源**（`app.js`）
- 保留硬编码 `UNIT_OPTIONS` 作为**离线 fallback**（零回归 + 韧性）。
- 登录后水合点 [app.js:1846](../../src/renderer/app.js)（`renderCurrentPage()` 前）加 `await _hydrateUnitOptions()`：调 `unit:listForSelect`，成功则覆盖 `window.UNIT_OPTIONS`（group→units 结构），失败保留硬编码。
- `unitSelectHtml` 保持同步读 `window.UNIT_OPTIONS`，无需改签名（7 处调用零改）。
- 管理员"新增单位"入口（可选，工艺组态字典管理处）：插 `units` 行（+ 可选换算因子）→ 刷新缓存。

**3.8 i18n**：`group_label` 中文已是 gettext key（温度/压力…已在 en.js）；仅新增"新增单位"入口文案补 en.js。

---

## 4. 回归与验收

- **S58 全绿**（unit_convert 往返 + 跨族报错不回归——换算表未动）。
- **新增 S60**：
  1. `units` 种子完整（≥70 行，15 组齐全）；
  2. **正向契约**：每个 `unit_conversions.from_unit` 在 `units` 有 `convertible=1` 且 dimension 一致的行（硬断言）；
  3. `seedUnits` 幂等（再跑行数不增）；
  4. 行业包 `units` 段 import→export 往返（含带 factor 的单位同步进 unit_conversions）；
  5. `unit:listForSelect` 返回结构正确、builtin+包合并去重。
- tsc 零错误；`unitSelectHtml` 7 处调用渲染不回归（test:ui 冒烟可选）。

## 5. 不做（边界）
- 不改 `unit_conversions` 表结构与既有行（仅可能由 seed 补 psi/g/s/km/mmHg 等少量换算行以满足契约——属数据补齐非结构改）。
- 不强制无量纲单位进换算表。
- 量纲齐性录入提示（基于 dimension）属独立功能，本期不做。
