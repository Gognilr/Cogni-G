# V5.2 M1 · Migration 能力审计（2026-07-10）

> **模型**：Opus 4.8　**波次**：M（数据升级可靠性，执行顺序 A→**M**→C→I→B→R→P/S→Q 的首个代码波次）
> **对象**：`src/main/db-migrations.ts`、`src/main/database.ts`、`src/services/backup-service.ts`
> **定位**：**只审计不改代码**。本文列出现状机制 + 缺口清单（备份/verify/retry/rollback/dry-run），为 M2/M3/M4 定实现边界与优先级。所有结论附源码行号，可复核。
> **上游依据**：[架构审计快照](架构审计快照.md) 风险排序 #1「客户库升级无备份/无迁移后校验」。本审计**修正**该快照口径——见下方「口径澄清」。

---

## 〇、口径澄清（先纠一处）

架构审计快照说「`db-migrations.ts` 全文无 backup/integrity 逻辑（grep 0 命中）」——**该句仅对 `db-migrations.ts` 单文件成立**。系统实际在 `database.ts` 另有一套 **DB-Guard 滚动快照 + 损坏自愈**机制（[database.ts:95-177](../../src/main/database.ts)）。因此风险 #1 的准确表述应为：

> **存在**通用滚动快照与损坏回滚，但它**不是迁移感知的**——不按"升级前"打标、只保留最近 5 份、且只在下次启动 `quick_check` 判损时才回滚；迁移失败本身**不触发**它，反而会掉进 fallback 空库路径（见缺口 R-1，最高危）。

---

## 一、现状机制（已具备的能力）

### 1.1 两段式版本化迁移框架（W1-1，2026-07-02 重构）

| 阶段 | 入口 | 时机 | 行为 |
|------|------|------|------|
| 基线第一遍 | `migrateOldTables` [db-migrations.ts:394](../../src/main/db-migrations.ts) | 主 schema CREATE **之前** | 全新库判定；`user_version<1` 时在事务内跑 `runLegacyBaseline`（**不** stamp）；跑模板种子 |
| 主 schema | `createCoreSchema` | 中间 | — |
| 基线第二遍 + 版本化 | `finalizeMigrationBaseline` [db-migrations.ts:419](../../src/main/db-migrations.ts) | 主 CREATE **之后** | 补齐基线 ALTER → stamp v1 → 逐包跑 `VERSIONED_MIGRATIONS`（当前 v2→v16） |

- **legacy 基线**（v0→v1）：`runLegacyBaseline` 内 1309 行幂等数组，已冻结，整包一个事务。
- **版本化注册表**（v1→vN）：`VERSIONED_MIGRATIONS`，当前最大 **v16**。每包 = `statements[]` +可选 `run(db)`。

### 1.2 已具备的可靠性要素（✅）

| 能力 | 证据 | 评价 |
|------|------|------|
| **每包独立事务** | [db-migrations.ts:438-442](../../src/main/db-migrations.ts) `database.transaction(() => { exec; run; pragma user_version })()` | ✅ 失败整包回滚，`user_version` 不前进 |
| **失败不吞错、直接抛** | 同上，事务体无 try/catch；异常上抛阻止半迁移库继续跑 | ✅ 符合"不静默"原则 |
| **版本连续性守卫** | [db-migrations.ts:432-436](../../src/main/db-migrations.ts) `if (m.version !== currentVersion+1) throw` | ✅ 防跳版/漏包 |
| **stamp 原子性** | `pragma user_version = N` 在事务内、statements 之后 | ✅ 崩在中途不会误 stamp |
| **单调幂等 stamp** | `if (m.version <= currentVersion) continue` | ✅ 已迁移库不重跑 |
| **DB-Guard 滚动快照** | [database.ts:111-132](../../src/main/database.ts) 开库前 `quick_check` 健康则 `VACUUM INTO` 快照（保留 5 份） | ⚠ 非迁移感知，见缺口 B-1 |
| **DB-Guard 损坏自愈** | [database.ts:133-156](../../src/main/database.ts) `quick_check` 判损→回滚最近快照，损坏库改名 `*.corrupt-ts` 封存 | ⚠ 只对物理损坏，不覆盖迁移失败，见缺口 R-1 |
| **备份/恢复的 integrity_check** | [backup-service.ts:354-371](../../src/services/backup-service.ts) 恢复后 `integrity_check`，失败回滚 pre_restore | ✅ 但仅在**手动恢复**路径，不在迁移路径 |

---

## 二、缺口清单（M1 交付核心）

按 M2/M3/M4 归口 + 严重度排序。严重度：🔴阻断级 / 🟠高 / 🟡中 / ⚪低或非缺口。

### 备份（Backup）→ 归 M2

| # | 缺口 | 证据 | 严重度 |
|---|------|------|:--:|
| **B-1** | **无"升级前"专属快照**。DB-Guard 快照确实在 `createAllTables`（含迁移）**之前**触发（[database.ts:186](../../src/main/database.ts) 先于 :195），但：①每次启动都拍、只留 5 份→升级前快照最多 5 次正常重启后被轮转掉；②不带 from→to 版本标签，运维无法定位"就是那次 v5→v16 升级前的库"；③只在 `quick_check=ok` 时拍，逻辑性隐患不保证被捕获 | [database.ts:111-132,157-177](../../src/main/database.ts) | 🟠 |
| **B-2** | **加密 .cdbenc 备份不参与迁移**。`BackupService` 有完整加密备份/自动备份，但需口令且**从不在迁移前自动调用** | [backup-service.ts:89,245](../../src/services/backup-service.ts) | 🟡 |
| **B-3** | **VACUUM INTO 每次启动全库复制**，10万/100万级库（S3）会加显著启动延迟与磁盘占用；且无"仅当有待迁移包时才拍升级前快照"的优化 | [database.ts:120](../../src/main/database.ts) | 🟡 |

### 验证（Verify）→ 归 M3

| # | 缺口 | 证据 | 严重度 |
|---|------|------|:--:|
| **V-1** | **迁移后无任何完整性校验**。`integrity_check`/`foreign_key_check` 均不在迁移路径跑；`quick_check` 只在开库前（=迁移**前**状态）。schema 合法但逻辑破坏的迁移结果无法被发现 | [db-migrations.ts:419-446](../../src/main/db-migrations.ts) 全函数无 integrity/pragma check | 🟠 |
| **V-2** | **无关键表/索引存在性断言**。迁移跑完不验证"该建的表/唯一索引确实在"（如 v3 的降级分支跳过唯一索引后，无任何标记/告警持久化，仅一条 `log.warn`） | [db-migrations.ts:62-70](../../src/main/db-migrations.ts) | 🟡 |
| **V-3** | 版本连续性有前向守卫，但**无"迁移后 user_version 应等于注册表最大版本"的终检**（跑到一半失败上抛后，无人断言最终版本达标） | [db-migrations.ts:430-445](../../src/main/db-migrations.ts) | 🟡 |

### 回滚（Rollback）→ 归 M2/M3 交界

| # | 缺口 | 证据 | 严重度 |
|---|------|------|:--:|
| **R-1** | 🔴 **迁移失败会掉进 fallback 空库、静默掩盖故障**。迁移抛错 → `finalizeMigrationBaseline` → `createAllTables` → `initDatabase` 的 catch [database.ts:197-210](../../src/main/database.ts) → 在 `process.cwd()/chemical-decision.db` **另起一个全新空库**并 `createAllTables` 之。用户看到空应用，真实 userData 库停在旧版本被"孤儿化"，**无任何弹窗/硬停**。这是升级可靠性的**最大单点风险** | [database.ts:197-210](../../src/main/database.ts) | 🔴 |
| **R-2** | **迁移失败不触发 DB-Guard 回滚**。DB-Guard 只在**下次启动** `quick_check` 判损时才回滚；迁移失败当次不调用 `_restoreFromSnapshot`，也无"迁移失败→自动还原升级前快照"链路 | [database.ts:158-177](../../src/main/database.ts) | 🟠 |
| **R-3** | **无 down-migration**。前向-only（SQLite 语境下可接受），应作为**明示设计约定**而非隐性缺口——回滚策略只能靠"还原升级前快照"，故 R-1/R-2/B-1 必须先补 | 设计现状 | ⚪ 设计约定 |

### 重试（Retry）→ 评估结论：**非缺口，不建议做**

| # | 判断 | 理由 |
|---|------|------|
| **T-1** | ⚪ **无 retry，且不建议加盲重试** | DDL 迁移是确定性的：语法错重试仍错；数据相关失败（如 v3 重复 field_code 撞唯一索引）重试也不自愈。盲重试只会掩盖问题。正解是 R-1/R-2（失败硬停 + 还原快照 + 明确报错），非 retry。M2/M3 落地时**在文档中明确记为"有意不做"** |

### 演练/预览（Dry-run）→ 归 M4

| # | 缺口 | 证据 | 严重度 |
|---|------|------|:--:|
| **D-1** | **无 dry-run/预览**。无法在不执行的前提下列出"从 vN 到 vM 会跑哪些包"、无法把迁移在库副本上试跑校验 | 无对应导出/CLI | 🟡 |
| **D-2** | **无存量库 fixture 演练**（M4 本体）。无覆盖 v1→当前、缺索引、脏数据、重复 field_code 的最小化 fixture 库与演练脚本 | test/fixtures 无迁移 fixture | 🟡 |

### 附加发现（超出五问，但属"数据升级可靠性"）

| # | 缺口 | 证据 | 严重度 |
|---|------|------|:--:|
| **X-1** | **归档库完全无迁移治理**。`chemical-decision-archive.db` 由 `getArchiveDatabase()` 内联 `CREATE IF NOT EXISTS` 即席建表，**无 user_version、无 DB-Guard 快照、无 integrity_check**。将来归档表加列时无迁移框架可用 | [database.ts:46-85](../../src/main/database.ts) | 🟡 |
| **X-2** | 迁移后的 seed/backfill 大量函数（`backfillNeedleCoke*`/`backfillAuditChain` 等）**每次启动都跑**、不受版本 stamp 门控（设计为幂等）。非缺口，但迁移失败半途时这些函数是否在残缺 schema 上安全运行，**未被 V-1 的完整性校验覆盖** | [database.ts:243-298](../../src/main/database.ts) | ⚪ 记录 |

---

## 三、给 M2/M3/M4 的实现边界建议

> 遵守 CLAUDE.md：legacy 基线数组冻结勿碰（发现 4）；改动只围绕 `VERSIONED_MIGRATIONS` 执行器（`finalizeMigrationBaseline`）与 `database.ts` 入口；Opus 承接须带回归。

### M2（升级前自动备份）优先补 R-1 与 B-1
1. **先堵 R-1（🔴）**：`initDatabase` 的 catch fallback 必须区分"迁移失败"与"库文件打不开"。迁移类异常应**硬停 + 明确报错 + 保留原库不动**，禁止落 fallback 空库。建议迁移异常包一个 `MigrationError` 类型，catch 里 `instanceof MigrationError` 直接 rethrow（不进 fallback）。
2. **升级前专属快照（B-1）**：在 `finalizeMigrationBaseline` 检测到"有待迁移包（`maxVersion>currentVersion`）"时，先落一份**带 `from→to` 版本标签、独立于滚动池、不被 5 份轮转清掉**的 `pre-upgrade-v{from}-to-{to}-{ts}.db`（`VACUUM INTO`）。失败时日志留备份路径，不吞错（对应 M2 验收"失败时保留现场日志和备份路径"）。
3. B-2/B-3 作为增强：可选在迁移前触发一次 .cdbenc（若已设口令）；升级前快照只在"确有待迁移包"时拍，避免 B-3 的每启动全库复制。

### M3（Migration Verify）补 V-1/V-2/V-3
- 迁移全部应用后，在 `finalizeMigrationBaseline` 末尾跑轻量校验：`PRAGMA integrity_check`（或大库用 `quick_check`）+ `PRAGMA foreign_key_check` + 断言 `user_version === maxRegisteredVersion` + 关键表/唯一索引存在性抽检。任一失败 → 抛 `MigrationError`（触发 M2 的硬停+还原），给出明确表名/索引名。
- V-2 的 v3 降级分支：把"跳过唯一索引"从一次性 `log.warn` 升级为**持久化标记**（如写 app_settings 一条 `pending_unique_index:cp_graph_node_metrics`），让 verify 与运维可见。

### M4（存量库升级演练）补 D-1/D-2
- 造最小化 fixture：`v1 基线库` / `缺 idx 库` / `重复 field_code 脏库`。演练脚本跑 `finalizeMigrationBaseline` 到当前版本，断言无抛错且 verify 通过；重复 field_code 库应验证 v3 优雅降级路径。
- dry-run（D-1）：导出一个纯函数 `planMigrations(currentVersion): {version,label}[]`（不执行），供 CLI/测试预览。

### 明示约定（写入 M2/M3 完成记录）
- **T-1**：retry 有意不做。
- **R-3**：前向-only、无 down-migration；回滚 = 还原升级前快照。
- **X-1**：归档库暂不纳入版本框架（本波次不扩面），仅登记为已知项。

---

## 四、复核指引

- 现状证据全部落到行号，可 `Read` 对应文件核对。
- 关键复现：把一条会失败的迁移（如故意让 v17 `ALTER` 一个不存在的表）塞进 `VERSIONED_MIGRATIONS`，本机 `electron .` 启动，观察是否落 `process.cwd()/chemical-decision.db` 空库（验证 R-1）。**审计阶段勿真跑**，留给 M2 做回归。
- 本文为纯审计文档，无代码改动，完工门=源码证据 + 本清单（符合 list.md 协作规则对文档/审计项的要求）。
