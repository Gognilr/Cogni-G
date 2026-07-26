# G3c · 配置变更集（Configuration Change Set）模型设计（Fable 设计产物）

> 作者：Fable（Opus 4.8）｜ 状态：**设计已定稿，待 ⚠ 实现者（Opus 4.8 及以上）承接**
> 对应任务：[list.md](list.md) Wave 4 · G3c（🔴 设计 + ⚠ 实现）｜ 依赖 K1（已交付，实际迁移 v50）
> 规格源：跃迁书 §G3 + list.md G3c 行 + CLAUDE.md 规则 #8/#14/#15/#16/#17、裁定 5「不建平行真相源」
> 实现前必读：本文件 + `src/main/db-migrations.ts` v50 段（1791–1933 行）+ `src/main/ipc-capabilities.ts`

---

## 0. 一句话与三条裁定（实现以本节为准）

**要解决的病灶**：规则/极值/分级/账套改动直接落库即生效；Capability Token 只挡「未授权改」，挡不住「授权改错」；无法回答「历史某条建议是在哪个配置版本下生成的」。

- **裁定 A（表够用，几乎零补迁）**：K1（v50）已建 `configuration_change_sets`（头）+ `configuration_change_items`（明细）两表，列覆盖完整生命周期、双人复核锚点（`requested_by`/`reviewed_by`/`applied_by`）、影响面缓存（`impact_preview_json`）、版本号（`configuration_version`）与四域枚举。**变更集本体无需任何补迁**。唯一候选补迁见裁定 C（且可回避）。
- **裁定 B（不造平行真相源）**：变更集**不复制**规则/极值/分级/账套的真相数据。真相仍在 `industrial_limits` / `field_classification` / 规则表 / `field_economics`（账套=价格快照）。变更集只做「意图 + 前后快照 + 影响面 + 版本」的工作流外壳；APPLIED 时把 `after_json` 写回各真相表，`before_json`/`after_json` 仅作 diff/回滚证据（CLAUDE.md 裁定 5、规则 #8 的 field_code 唯一性由真相表继续保证）。
- **裁定 C（闭环靠既有 sha256 + 一列可选）**：`decision_run_manifests` 已固化 `rule_set_sha256`/`unit_set_sha256`，内容级可回溯。为满足「记录配置版本」的**人类可读追溯**，推荐**新增一列** `config_version INTEGER`（nullable）到 `decision_run_manifests`——这是全设计**唯一**的补迁，且可用「写进已存在的 `settings_json`」回避（见 §5.3）。实现者二选一，勿新建平行清单表。

---

## 1. 变更集生命周期状态机

K1 头表 `status` 枚举已定为 6 态：`DRAFT / PENDING_REVIEW / APPROVED / APPLIED / REJECTED / CANCELLED`。list.md 的口语流「草稿→diff→影响面预览→生效」映射如下（diff 与影响面预览**不是独立状态**，是 DRAFT 态内的两个只读计算步骤，结果缓存进 `impact_preview_json`）：

```
          ┌──────── 编辑明细（增删改 change_item，仅 DRAFT 可写）
          ▼
    ┌──────────┐  computeDiff()+previewImpact()（DRAFT 内，可重复算，写 impact_preview_json）
    │  DRAFT   │──────────────────────────┐
    └──────────┘                          │ submitForReview()（明细非空 + 影响面已算）
          │ cancel()                      ▼
          ▼                        ┌───────────────┐
    ┌───────────┐                  │ PENDING_REVIEW │
    │ CANCELLED │                  └───────────────┘
    └───────────┘                    │ reject()        │ approve()  ← 双人复核门（§3）
                                     ▼                 ▼
                              ┌──────────┐       ┌──────────┐
                              │ REJECTED │       │ APPROVED │
                              └──────────┘       └──────────┘
                                                       │ apply()（消费 step-up token，原子写回+打版本）
                                                       ▼
                                                 ┌──────────┐
                                                 │ APPLIED  │（终态，不可再改）
                                                 └──────────┘
```

**每态允许操作与流转门**：

| 态 | 允许操作 | 出口流转门（守卫） |
|----|----------|--------------------|
| DRAFT | 增删改 change_item；`computeDiff`；`previewImpact`；`submitForReview`；`cancel` | → PENDING_REVIEW：明细 ≥1 条 **且** `impact_preview_json` 已算（时间戳新于最后一次明细改动，防「改完没重算就提交」）｜ → CANCELLED：任意时刻 |
| PENDING_REVIEW | `approve`；`reject`；`cancel`（限发起人） | → APPROVED：见 §3 双人复核门 ｜ → REJECTED：复核人给 `review_note` ｜ → CANCELLED：仅发起人撤回 |
| APPROVED | `apply`；`reject`（复核后仍可否决，回 REJECTED） | → APPLIED：消费 `config.changeset.apply` 一次性 token + 真相表原子写回 + 分配 `configuration_version`（§5） |
| APPLIED / REJECTED / CANCELLED | 只读 | 终态。需再改 → 复制为新 DRAFT（`cloneAsDraft`），旧集不可变（审计留痕） |

**并发纪律**：同一 `target_key` 同时只允许一个未终结（DRAFT/PENDING_REVIEW/APPROVED）变更集持有，`submitForReview`/`apply` 前查冲突，命中则阻断式报错（避免两个变更集对同一极值背靠背改写产生「后写覆盖前写、影响面失真」）。

---

## 2. 数据模型（核实 K1 v50 实际结构，标注是否够用）

### 2.1 头表 `configuration_change_sets`（v50 已建，够用）

| 列 | 类型 | 用途 | 设计说明 |
|----|------|------|----------|
| `id` | TEXT PK | uuid v4 | |
| `title` | TEXT NOT NULL | 变更集标题（人语，如「一号反应器超温极值收紧」） | UX 直接展示，非编码 |
| `status` | TEXT CHECK(6 态) | 生命周期（§1） | |
| `requires_four_eyes` | INTEGER 0/1 | 是否强制双人复核 | 服务层按明细域**自动置位**（§3），非人工勾选 |
| `impact_preview_json` | TEXT | 影响面预览缓存（§4 结构） | DRAFT 内计算写入 |
| `configuration_version` | INTEGER | 生效时分配的全局配置版本号 | APPLIED 前为 NULL；APPLIED 时 = MAX+1（§5.1） |
| `requested_by` | TEXT NOT NULL | 发起人（当前登录用户名） | |
| `reviewed_by` / `reviewed_at` / `review_note` | TEXT | 复核人/时间/意见 | 双人复核锚点 |
| `applied_by` / `applied_at` | TEXT | 生效执行人/时间 | |
| `created_at` / `updated_at` | TEXT NOT NULL | | |

> 结论：头表列**完整覆盖**发起/复核/生效三段身份、影响面、版本、四眼开关。**无需补列**。

### 2.2 明细表 `configuration_change_items`（v50 已建，够用）

| 列 | 类型 | 用途 |
|----|------|------|
| `id` | TEXT PK | uuid v4 |
| `change_set_id` | TEXT NOT NULL FK→头表 | |
| `configuration_domain` | TEXT CHECK(`RULE`/`INDUSTRIAL_LIMIT`/`FIELD_CLASSIFICATION`/`ECONOMIC_PRICE_BOOK`) | 受管四域 |
| `target_key` | TEXT NOT NULL | 目标主键（见下映射） |
| `before_json` | TEXT | 编辑前该行完整快照（新增项为 NULL） |
| `after_json` | TEXT NOT NULL | 编辑后目标状态（删除项：约定 `{"__deleted__":true}`） |
| `created_at` | TEXT NOT NULL | |

**`target_key` 与真相表主键映射**（实现者按此拼装写回 SQL）：

| domain | 真相表 | target_key = | before/after_json 载荷 |
|--------|--------|--------------|------------------------|
| `INDUSTRIAL_LIMIT` | `industrial_limits` | `param_code`（=field_code） | `{param_code,param_name,min_value,max_value,unit,enabled}` |
| `FIELD_CLASSIFICATION` | `field_classification` | `field_code` | `{field_code,classification,restore_whitelist,external_send_allowed,notes}` |
| `RULE` | 规则表（`rule.saveExpressionRule` 现役写入的表） | 规则主键/rule_code | 规则完整定义 JSON（表达式/阈值/启用态） |
| `ECONOMIC_PRICE_BOOK` | `field_economics`（账套=价格快照） | `field_code`（+ 账套维度键，如有） | 单价/系数快照 |

> 结论：明细表**通用四域够用**，`target_key`+`before/after_json` 足以承载任意行级 diff 与写回，**无需为各域另建平行明细表**（符合 v50 注释「避免为规则/极值/分级/账套各造一套平行表」）。

### 2.3 缺口体检（结论：本体零补迁）

- ✅ 头/明细两表覆盖生命周期、双人身份、影响面、版本、四域。
- ✅ 原子生效：单事务写回所有明细 + stamp `status='APPLIED'` + `configuration_version`，无需 per-item 状态列（集级原子）。
- ⚠ 唯一潜在补迁在**闭环侧**（`decision_run_manifests`），见 §5.3，且可回避。

---

## 3. 双人复核（发起≠批准，GMP four-eyes）

### 3.1 哪些域强制双人复核（裁定）

| domain | 双人复核 | 理由 |
|--------|----------|------|
| `INDUSTRIAL_LIMIT` | **强制** | 极值=绝对物理安全边界，改错→放行危险工况 |
| `FIELD_CLASSIFICATION` | **强制** | 分级控制外发白名单（`external_send_allowed`/`restore_whitelist`）；松绑=数据泄漏面，安全关键 |
| `RULE` | 不强制（Capability Token 二次确认即可） | 规则改错的后果是拦截过松/过严，可由影响面预览+单人审慎覆盖；避免过度流程摩擦（CLAUDE.md 规则 #15「克制」精神） |
| `ECONOMIC_PRICE_BOOK` | 不强制 | 账套=价格快照，非财务真相源（规则 #15）；历史经济快照已封签不漂移（J5），改错仅影响未来复算，可单人 |

**自动置位规则**：`submitForReview` 时服务层扫描明细，若**任一** item 的 domain ∈ {`INDUSTRIAL_LIMIT`,`FIELD_CLASSIFICATION`} → `requires_four_eyes=1`；否则 0。**人工不可下调**（防绕过）。

### 3.2 发起≠批准的硬约束

- `requires_four_eyes=1` 时，`approve()` 守卫：`reviewed_by !== requested_by` **否则阻断式报错**（不是警告，对齐规则 #8 的阻断哲学）。同一自然人不能自审自批。
- `requires_four_eyes=0` 时，允许发起人自审通过（单人流程），但 `apply()` 仍需消费一次性 Capability Token（授权确认，非双人）。
- 角色接线：复用现有登录用户体系 + N1 依赖的角色（D1 角色）。若已有「审批者/管理员」角色，`approve` 限该角色；无角色分层时至少落「≠发起人」的人名约束（单机现实：两名操作员同机分别登录复核）。

### 3.3 Capability Token 接线方案

在 `src/main/ipc-capabilities.ts` 的 `IPC_POLICIES` 新增（复用现役 single_use 模式，参照 `industrialLimits:upsert`）：

```
'config:submitChangeSet' : { auth:'login', stepUp:'single_use', capabilityOp:'config.changeset.submit', entity:'system', audit:'CONFIG_CHANGESET_SUBMITTED' }
'config:approveChangeSet': { auth:'login', stepUp:'single_use', capabilityOp:'config.changeset.approve', entity:'system', audit:'CONFIG_CHANGESET_APPROVED' }
'config:applyChangeSet'  : { auth:'login', stepUp:'single_use', capabilityOp:'config.changeset.apply',   entity:'system', audit:'CONFIG_CHANGESET_APPLIED' }
```

- DRAFT 态明细编辑（增删 item、算 diff/影响面）= 普通登录写，**不弹二次验证**（连续编辑体验，参照 graph.edit 会话语义；可给 `config.changeset.edit` 一个会话级 TTL 或直接免 step-up，实现者按体验裁定）。
- `approve`/`apply` 各消费独立一次性 token（30s TTL，`ipc-capabilities.ts` 默认），二次输入密码——这是「授权改」的确认点。
- **审计**：每次 submit/approve/apply/reject 写审计日志（policy 的 `audit` 字段），操作人、变更集 id、涉及 target_key 全记，满足「历史配置改动可追责」。
- **绕过防线（裁定）**：受管四域的**直接编辑 IPC**（`industrialLimits:upsert/delete/setEnabled`、`rule:saveExpressionRule`、`field_classification` 写、`field_economics` 写）在 G3c 落地后应**收敛为经变更集流程**。实现分两步：①短期——直接编辑仍可用，但每次直接写自动登记一条「单项 auto-applied 退化变更集」（保证任何配置改动都有版本与影响面留痕，无审计黑洞）；②目标态——UI 层把这四域入口统一导向变更集流程，直接写 IPC 仅保留给迁移/种子。**本任务交付 ①**（低摩擦、零回归），②列入后续。

---

## 4. 影响面预览（diff 如何算 + 下游受影响对象）

### 4.1 diff 计算

`computeDiff(changeSetId)`：对每个 item，`before_json`（从真相表**实时读当前行**填充，而非信任草稿创建时的旧值——防「草稿期间他人已改」）vs `after_json`，产出字段级增删改列表。新增项 before=NULL、删除项 after=`__deleted__`。

### 4.2 下游影响面（`previewImpact` → 写 `impact_preview_json`）

按域计算「本改动会翻动哪些历史对象」，这是 G3 病灶的核心解法（跃迁书例：「该极值收紧使 3 个历史批次 A→B」）：

| domain | 影响面算法 | 受影响对象 |
|--------|-----------|-----------|
| `INDUSTRIAL_LIMIT` | 用 after 的 min/max 重判历史批次/建议的 `physics_check_passed`；统计**翻转数**（收紧→原合规变越界、放宽→反之） | `recommendations` / 批次值命中 param_code 的行数（A→B 计数） |
| `FIELD_CLASSIFICATION` | 对比 `external_send_allowed`/`restore_whitelist`/`classification` 变化；**松绑（C→放行、白名单开启）单列高亮为安全敏感影响** | 受影响 field 数、涉及任务数、脱敏外发白名单增减项 |
| `RULE` | 用 after 规则重跑历史建议的拦截判定；统计拦截态翻转数 | `recommendations.block_reason` 会新增/消除的条数 |
| `ECONOMIC_PRICE_BOOK` | 仅标注「影响未来经济复算」；**明确声明历史经济快照已封签不漂移（J5）** | 未来批次核算，历史快照 0 影响 |

`impact_preview_json` 建议结构（供 UX 三层披露直接消费）：

```json
{
  "computed_at": "ISO",
  "summary": { "items": 3, "four_eyes_required": true,
               "flipped_batches": 3, "security_sensitive": false },
  "by_item": [
    { "item_id":"...", "domain":"INDUSTRIAL_LIMIT", "target_key":"temp_react_01",
      "diff": [{"field":"max_value","before":260,"after":250}],
      "downstream": { "flipped_recommendations": 3, "examples":["batch_id..."] } }
  ]
}
```

**性能护栏**：影响面重算走只读查询，不写任何真相表；历史对象量大时限定近 N 批/近 M 条建议采样并在 UX 标注「基于近 N 批评估」，避免全量扫描卡 UI（单机 SQLite 现实）。

---

## 5. 版本化生效 + 快照闭环

### 5.1 版本号分配

`apply()` 事务内：`configuration_version = (SELECT COALESCE(MAX(configuration_version),0)+1 FROM configuration_change_sets)`——全局单调递增，无需新计数器表（裁定 B）。写入头表并 stamp `status='APPLIED'`、`applied_by`、`applied_at`。

### 5.2 原子写回

单 `database.transaction()` 内：①逐 item 把 `after_json` 写回对应真相表（按 §2.2 映射，UPSERT/DELETE）；②冲突再校验（`before_json` vs 真相表当前行，若他人已改则整包 throw 回滚，报「基线漂移」）；③stamp 头表。任一失败整包回滚，`status` 停在 APPROVED。field_code 唯一性/命名空间由真相表既有约束继续兜底（规则 #8）。

### 5.3 与 `decision_run_manifests` 闭环

现状：`decision_run_manifests` 有 `rule_set_sha256`/`unit_set_sha256`（内容级 hash），但**无人类可读的配置版本指针**。要回答「历史建议在哪个配置版本下生成」，二选一（实现者裁定，皆不建平行表）：

- **方案 A（推荐，唯一补迁）**：新增迁移（当前 head 之后连续编号）给 `decision_run_manifests` 加 `config_version INTEGER`（nullable）。`run-manifest-service.ts` 固化清单时写入「当时最新的 `MAX(configuration_version)`」。查询直接 JOIN，追溯清晰。
- **方案 B（零补迁）**：把 `config_version` 塞进已存在的 `settings_json`（TEXT，已固化于清单）。免迁移，但查询需解析 JSON。

无论 A/B，**内容级真相仍是 `rule_set_sha256`**（防篡改）；`config_version` 是给人看的追溯锚。建议 A（一列、可 JOIN、design 更干净），但若实现者想零补迁则 B 亦达标。

---

## 6. UX（对接规则 #14 五公约 + 规则 #16 三层披露）

- **禁裸 JSON（规则 #14③）**：明细编辑一律**结构化行编辑**——极值给 min/max/unit 数字输入 + 字段下拉；分级给 A/B/C 单选 + 白名单开关；规则走既有表达式行编辑器；账套给单价数字输入。`before/after_json` 是**存储形态**，绝不作为用户输入面暴露。
- **人语优先（规则 #14①②）**：target_key 上屏显 `field_name`（字典回退），编码作次要标注；域名显中文（极值/字段分级/规则/账套价格），不显枚举码。
- **边框容器（规则 #14④）**：变更集列表与 diff 面板套 `gw-card`/`data-panel`。
- **三层披露（规则 #16）**对接变更集详情：
  - **L1**：一句话结论——「本变更集将修改 3 项配置，影响 3 个历史批次判定，需双人复核」。
  - **L2**：六格证据卡口径复用——此处为「影响面卡」六格：变更项数 / 是否需双人 / 翻转批次数 / 安全敏感项 / 当前状态 / 目标配置版本。
  - **L3**：右侧抽屉全文 diff（逐 item before→after 字段级 + 完整影响面清单），一次点击可达，默认不主动展开。
- **状态色（横切 X3）**：变更集 6 态用 design token 状态色 + 图形编码，勿硬编码颜色（规则：只用 styles.css 变量）。
- **计量学（规则 #17）**：极值/账套数值上屏走 `formatQuantity(field_code, value)`（或按 `precision_abs` 手工对齐 + TODO），禁硬编码 `toFixed`。
- **i18n（规则 #9）**：所有新文案 `t('中文')` 即时入 en.js。
- **入口位置（规则 #15 UI 原则）**：变更集是配置管理动作，入口长在**各配置页**（工艺组态/极值/分级/经济中心配置入口），不在决策建议卡上——经济/配置信息不喧宾夺主。

---

## 7. 实现分工提示（给 ⚠ Opus 实现者）

### 7.1 施工要点

1. **无需变更集本体补迁**（裁定 A）。仅**闭环侧**按 §5.3 方案 A 需一条极小迁移（`decision_run_manifests` 加 `config_version` nullable），或走方案 B 零补迁。**若选 A，迁移号取 `db-migrations.ts` 当日实际 head +1 连续递增**，单事务、ALTER ADD COLUMN、成功 stamp。
2. 新建 `src/services/configuration-change-set-service.ts`：`createDraft` / `addItem` / `removeItem` / `computeDiff` / `previewImpact` / `submitForReview` / `approve` / `reject` / `apply` / `cancel` / `cloneAsDraft` / `listChangeSets` / `getDetail`。状态流转守卫全在此层（§1 表 + §3.2 硬约束）。
3. 真相表写回映射见 §2.2；`apply` 严格单事务 + 基线漂移再校验（§5.2）。
4. IPC 新增 `src/main/ipc/config-change-set.ts`（参照现役 ipc 拆分风格），policy 三条写入 `ipc-capabilities.ts`（§3.3），preload 暴露 `window.api.configChangeSet.*`（写操作透传并校验 Capability Token，参照 industrialLimits 现役写法）。
5. 影响面重算只读、限采样护栏（§4.2）。
6. 前端新页/面板改 `pages/*.js`（结构化行编辑 + 三层披露抽屉），勿动 app.js 路由核心（加路由除外）。X1 若触碰则用 TS。
7. **绕过防线**先交付退化登记（§3.3 ①），保证任何配置改动都有版本/影响面留痕。

### 7.2 K1 表是否够用（明确结论）

- **变更集头/明细两表：够用，零补迁。** 列覆盖完整生命周期、双人身份、影响面缓存、版本号、四域枚举、通用 target_key + 前后快照。
- **闭环 `decision_run_manifests`：一列可选补迁**（§5.3 方案 A）或零补迁（方案 B）。这是全设计唯一的补迁决策点。

### 7.3 测试段建议（`test/run-tests.js` 追加 `section('SG3c ...')` 或独立文件 require）

- **生命周期**：非法流转被阻断（DRAFT 直接 apply、APPLIED 再改、空明细提交、影响面未算即提交）。
- **双人复核**：含极值/分级 item → `requires_four_eyes` 自动置 1；`approve` 时 `reviewed_by===requested_by` **阻断式报错**；纯规则/账套集允许单人自审。
- **影响面**：极值收紧场景断言翻转批次计数正确；分级松绑标记 `security_sensitive=true`；账套改价断言历史封签快照 0 漂移（联动 J5 golden）。
- **原子生效**：apply 成功后真相表值已变、`configuration_version` = MAX+1、`status=APPLIED`；模拟基线漂移（apply 前偷改真相表）→ 整包回滚、状态停 APPROVED。
- **闭环**：apply 后新建 run manifest 携带正确 `config_version`（或 settings_json 内含）。
- **Token 门**：submit/approve/apply 无有效 token → 拒绝 + 审计；审计条目齐全。
- 纳入 `npm run verify`，退出码 0。

---

## 附：核实到的既有事实（源码为准，2026-07-26）

- K1 v50 段：`src/main/db-migrations.ts:1886–1913`（两表 DDL + 索引 + FK 断言）。
- Capability Token 机制与现役 policy：`src/main/ipc-capabilities.ts:31–78`（single_use / session、TTL override、审计字段）。
- 真相表：`industrial_limits`（PK `param_code`，`min_value/max_value/unit/enabled`，migrations:3007）；`field_classification`（`field_code` UNIQUE，`classification/restore_whitelist/external_send_allowed`，migrations:2897）；`field_economics`（migrations:3582）；规则写入现役经 `rule:saveExpressionRule`（policy op `rule.expression.edit`）。
- `decision_run_manifests`（migrations:647）：有 `rule_set_sha256`/`unit_set_sha256`/`settings_json`/`manifest_sha256`，**无** `config_version` 列 → §5.3 闭环补迁的依据。
- 经济快照封签不漂移由 J5（`econ_calc_snapshots` SHA-256）保证，支撑 §4.2 账套影响面「历史 0 漂移」结论。
