# 立项 · P0-#2 任务归属键迁移（creator_name → creator_user_id）

> **创建**：2026-06-14（Claude Code / Opus 4.8）
> **状态**：✅ 已执行完成（2026-06-14，Opus 4.8）。负责人确认"无生产数据"，跳过 dry-run 闸直接全量执行 4 步。四件套全绿：tsc 0 + 测试 **356/0/2**（S48 新增 8）+ UI 冒烟 0/0 双语 + i18n 无新增。执行摘要见文末「执行记录」。
> **前置**：安全整改批次一已用 `creator_name`（=display_name）做 operator 归属过滤与 `assertTaskAccess`（见 PLAN.md 批次一）。本项把归属键从可变、非唯一的 `display_name` 升级为稳定主键 `users.id`，根治同名碰撞 / 改名失主。

---

## 1. 背景与问题

当前任务归属（operator 仅能访问自己的任务）以 `analysis_tasks.creator_name` 为键，而 `creator_name` 存的是 `users.display_name`：

- **同名碰撞**：两个 operator 显示名相同 → 互相可见、可改、可删对方任务（越权未根治）。
- **改名失主**：管理员在「用户管理」改了某用户 display_name → 其历史任务 `creator_name` 不变，归属校验 `creator_name === display_name` 永远不匹配 → 该用户**永久看不到自己的旧任务**。
- **写入口径不一致（现存事实，已核查）**：
  - `ipc/task.ts task:create` / `page-task-center.js` → 写 `display_name`（`currentOperatorName`）。
  - `ipc/events.ts` 事件归属校验 → 比对 `analysis_tasks.creator_name === cu.display_name`。
  - `page-data-gateway.js`（历史导入建任务）→ 写 **`username`**（≠ display_name）。
  - `ipc/historian.ts createDraftTask` → 写渲染进程传入的 `creator_name`，缺省 `'system'`。
  - 即同一套"归属键"里混入了 display_name / username / 'system' 三种值 → 归属判断本就不可靠。

**结论**：`creator_name` 不适合做权限主键。引入 `creator_user_id INTEGER`（指向 `users.id`，稳定唯一），`creator_name` 降级为**仅展示用**的冗余标签（即便用户被停用/改名仍可显示"由谁创建"）。

---

## 2. 目标 / 非目标

**目标**
- `analysis_tasks` 与 `analysis_tasks_archive` 增 `creator_user_id INTEGER`（概念外键 → `users.id`）。
- 所有**归属判定**（`assertTaskAccess`、operator 列表过滤、events 归属）改用 `creator_user_id`。
- `creator_name` 保留为展示标签，建任务时同时写入（取当前用户 display_name 快照）。
- 存量数据回填：`creator_name → users.id`（按 display_name 唯一匹配），不可判定者置 NULL。
- **NULL = 无主 = 仅 admin 可见/可操作**（fail-closed，operator 不能认领无主任务）。

**非目标（本项不做）**
- 不改 `users` 表结构。
- 不动 ml.ts 哨兵的 `creator_name` 分组（那是归档分析/污染检测的展示用途，非权限）。
- 不引入 SQLite 外键强约束（项目未启用 `PRAGMA foreign_keys`；用应用层完整性，用户仅停用不删除，无需级联）。
- 不做"无主任务认领 UI"（列为后续可选增强，见 §8 遗留）。

---

## 3. 现状触点盘点（迁移必须覆盖）

| 文件 | 位置 / 用途 | 迁移动作 |
|------|------------|---------|
| `src/main/database.ts` | `analysis_tasks` CREATE TABLE（L136 creator_name） | 加 `creator_user_id INTEGER` 列 + 索引 |
| `src/main/database.ts` | `analysis_tasks_archive` CREATE TABLE（L764） | 同上 |
| `src/main/database.ts` | `SQL_MIGRATIONS` | 追加幂等 `ALTER TABLE ADD COLUMN` ×2 + 索引 + **回填语句** |
| `src/repositories/task-repository.ts` | `createTask`（写入列） | 写 `creator_user_id` |
| `src/repositories/task-repository.ts` | `getTaskCreatorName`（批次一新增） | 新增 `getTaskCreatorUserId(taskId)` |
| `src/repositories/task-repository.ts` | `listTasks`/`listArchivedTasks`/`listSoftArchivedTasks` | 过滤参数 `creator_name?` → `creator_user_id?`（条件改 `creator_user_id = ?`） |
| `src/repositories/task-repository.ts` | `mapRowToTask` | 映射 `creator_user_id` |
| `src/repositories/task-repository.ts` | `cloneTask` | 透传 `creator_user_id`（新归属=克隆者） |
| `src/repositories/task-repository.ts` | `archiveTask`（INSERT archive） | 复制 `creator_user_id` 到归档表 |
| `src/main/ipc-context.ts` | `assertTaskAccess` | 比对 `creator_user_id === currentUser.id`；NULL → 仅 admin |
| `src/main/ipc/task.ts` | `task:create` | 服务端填 `creator_user_id = currentUser.id` |
| `src/main/ipc/task.ts` | `task:list`/`listArchived`/`listSoftArchived` | operator 传 `creator_user_id = cu.id`（替换 creator_name） |
| `src/main/ipc/task.ts` | `task:clone` | 新任务归属 = 当前用户 id |
| `src/main/ipc/events.ts` | L92-94 / L123-125 归属校验 | 改比对 `creator_user_id === cu.id` |
| `src/main/ipc/historian.ts` | `createDraftTask` | 服务端填 `creator_user_id = currentUser.id` |
| `src/shared/types/task.ts` | `AnalysisTask` 类型 | 加 `creator_user_id: number \| null` |
| `src/renderer/pages/page-task-center.js` | createTask 传 creator_name（展示） | 不变（展示用）；归属由服务端 user_id 决定 |
| `src/renderer/pages/page-data-gateway.js` | 传 `username` 作 creator_name | 可保留（展示）；归属由服务端补 user_id 覆盖 |

> **关键设计点**：所有"建任务"入口的 `creator_user_id` 一律**服务端从 `ctx.currentUser().id` 填**（绝不信任渲染进程传参），与批次四 P0-#4 同口径。`creator_name` 仍可由渲染进程传（仅展示），但建议服务端同步用 currentUser.display_name 覆盖以保持一致。

---

## 4. 数据库迁移设计

### 4.1 Schema（CREATE TABLE 双写 + 迁移 ALTER，幂等）
两张表各加：
```sql
creator_user_id INTEGER   -- 概念外键 → users.id；NULL = 无主（仅 admin 可见）
```
索引：
```sql
CREATE INDEX IF NOT EXISTS idx_tasks_creator_uid ON analysis_tasks(creator_user_id);
CREATE INDEX IF NOT EXISTS idx_archive_creator_uid ON analysis_tasks_archive(creator_user_id);
```

`SQL_MIGRATIONS` 末尾追加（`ALTER TABLE ... ADD COLUMN` 在列已存在时静默失败，幂等）。

### 4.2 回填（核心风险点）
按 `creator_name` 唯一匹配 `users.display_name` 回填 `creator_user_id`：
```sql
-- 仅当 display_name 在 users 中唯一时回填（多义/无匹配 → 保持 NULL）
UPDATE analysis_tasks
SET creator_user_id = (
  SELECT u.id FROM users u
  WHERE u.display_name = analysis_tasks.creator_name
)
WHERE creator_user_id IS NULL
  AND (SELECT COUNT(*) FROM users u2 WHERE u2.display_name = analysis_tasks.creator_name) = 1;
-- archive 表同构回填（用 creator_name 匹配）
```
**回填后果（须知会负责人）**：
- 无匹配（如污染数据 `creator_name='针状焦种子'`、历史 `'system'`）→ `creator_user_id=NULL` → 这些任务变为**仅 admin 可见**。原本 operator 凭同名能看到的"脏可见性"被收紧（这是预期的安全收益，但会改变现有可见集合）。
- 多义匹配（两个 user 同 display_name）→ 保持 NULL → 涉事 operator 暂时看不到 → 需 admin 介入认领（见 §8）。

### 4.3 回填报告（执行期）
迁移执行后打印/审计：①回填成功条数 ②NULL（无主）条数 ③多义碰撞 display_name 列表。写一条审计 `OWNERSHIP_BACKFILL_DONE` 供追溯。

---

## 5. 归属判定新语义（ipc-context.assertTaskAccess）

```
admin            → 放行
operator:
  creator_user_id == currentUser.id → 放行
  creator_user_id == NULL           → 拒绝（无主任务仅 admin）
  creator_user_id != currentUser.id → 拒绝（他人任务）
  任务不存在                         → 放行（下游返回 not-found，不泄露存在性）
```
listTasks 等列表：operator 注入 `creator_user_id = cu.id`（NULL 任务天然不出现在 operator 列表）。

---

## 6. 风险分析与缓解

| 风险 | 等级 | 缓解 |
|------|------|------|
| 回填把 operator 旧任务判为无主（同名多义/历史脏值）→ operator "丢失"可见性 | 高 | 回填报告 + admin 认领工具（§8）；执行前在生产库副本上 dry-run 统计 NULL 比例，负责人确认可接受再上线 |
| CREATE TABLE 漏改（仅加 migration）→ 全新库/测试库无该列 → createTask 报 no such column（批次二曾踩同款） | 中 | **CREATE TABLE 与 ALTER 双写**（强制纪律）；run-tests 用全新临时库会立即暴露 |
| 渲染进程仍传 creator_name 作归属 | 中 | 归属一律服务端 user_id；creator_name 仅展示 |
| 事务/索引在大表上回填慢 | 低 | 回填是一次性启动迁移；有索引；任务量级（百~千）可忽略 |
| 回滚需求 | 中 | 见 §7（列可保留，逻辑回退即可） |

---

## 7. 回滚方案
- **代码回滚**：归属判定 helper 集中在 `assertTaskAccess` + 三个 list 过滤 + events 两处。回退到比对 `creator_name`（批次一状态）即可，`creator_user_id` 列留空无害。
- **数据回滚**：迁移只新增列与回填，不删除/改写 `creator_name`，故无需数据回滚；最坏情况把 `creator_user_id` 列置空、逻辑切回 creator_name。
- 列保留不删（删列在 SQLite 需重建表，风险更高）。

---

## 8. 遗留 / 后续可选增强
- **无主任务认领工具**（admin）：系统设置/任务中心提供"把某任务归属改派给某 user"的 admin 操作（写 `creator_user_id`，需 Capability Token + 审计）。解决多义/NULL 任务的可见性。
- 其余命名空间（graph/rule/historian 子记录）的任务级归属仍由认证网关兜底，未逐一接入 user_id（本项聚焦 task/process/events 主归属面）。

---

## 9. 测试方案（待测试追踪，Rule 10）
执行后建议补 `S48 归属键迁移`：
1. 唯一 display_name → 回填 `creator_user_id` 正确；多义 display_name → NULL；无匹配 → NULL。
2. `assertTaskAccess`：operator 命中自己 id 放行；他人 id 拒绝；NULL 任务 operator 拒绝、admin 放行。
3. operator `listTasks`/`listArchived`/`listSoftArchived` 仅返回 `creator_user_id = 自己`；NULL 任务不出现。
4. `task:create`/`historian:createDraftTask` 服务端写入的 `creator_user_id == currentUser.id`（忽略渲染进程传值）。
5. `cloneTask` 新任务归属 = 克隆者 id。
6. `archiveTask` 复制 `creator_user_id`；operator 仅见自己的归档任务。
7. 改名场景：建任务 → 改该用户 display_name → 该 user 仍能通过 `listTasks` 看到（证明 id 键不受改名影响）。
8. CREATE TABLE 双写：全新临时库 createTask 写入 `creator_user_id` 无 "no such column"。

---

## 10. 验收标准（四件套，与项目纪律一致）
- `tsc --noEmit` EXIT 0
- `npx electron test/run-tests.js` 全绿（+ S48 新增段，若补）
- `npm run test:ui` 双语 0 失败 0 警告（登录/任务中心遍历）
- i18n：无新增 UI 文案（本项主进程/服务层为主；若新增 admin 认领 UI 再走 Rule 9）

---

## 11. 分阶段执行建议（一个会话一阶段，降风险）
- **Step 1 schema + 回填**：database.ts 双写 + migration + 回填 + 回填报告审计。先在生产库**副本**上 dry-run 统计 NULL/多义比例，负责人确认。
- **Step 2 repo + 类型**：task-repository（createTask/list×3/mapRow/clone/archive/getTaskCreatorUserId）+ shared/types。
- **Step 3 IPC 归属切换**：ipc-context.assertTaskAccess + ipc/task.ts（create/list×3/clone）+ ipc/events.ts + ipc/historian.ts，从 creator_name 切到 creator_user_id。
- **Step 4 验收 + 测试**：四件套 + S48。
- 每步独立 tsc + run-tests 全绿再进下一步。

> ⚠ 执行前置闸：Step 1 的生产库副本 dry-run（NULL/多义比例）必须经负责人确认可接受，再正式上线回填——这是本项"触碰生产数据归属"的强制人工确认点。

---

## 执行记录（2026-06-14，Opus 4.8）

负责人确认无生产数据，跳过 §11 的生产库副本 dry-run 闸，直接全量执行 4 步。

**Step 1 schema + 回填**（`database.ts`）：
- `analysis_tasks` / `analysis_tasks_archive` CREATE TABLE 双写 `creator_user_id INTEGER` + 索引 `idx_*_creator_uid`；`SQL_MIGRATIONS` 追加两条幂等 ALTER（存量库补列）。
- 新增并导出 `backfillTaskCreatorUserId(db)`，置于 `createAllTables` 末尾（users + 任务表均已建表后）：按 display_name **唯一**匹配回填，多义/无匹配保持 NULL；仅本次有实际回填时写审计 `OWNERSHIP_BACKFILL_DONE`（含 backfilled/remaining_unowned 计数）；失败不阻断启动。
- 关键顺序：`migrateOldTables`（含 ALTER）先于 CREATE TABLE 的 `CREATE INDEX ... creator_user_id` 执行，故存量库索引创建时列已就位；全新库由 CREATE TABLE 直接含列。

**Step 2 repo + 类型**（`task-repository.ts` + `shared/types/task.ts`）：
- `AnalysisTask` 加 `creator_user_id: number|null`；`createTask` 入参 + INSERT 写列（非正整数→NULL）；`mapRowToTask` 映射。
- 新增 `getTaskCreatorUserId(taskId) → {exists, creatorUserId}`（区分"不存在"与"无主"两种 null）。
- `listTasks`/`listArchivedTasks`/`listSoftArchivedTasks` 过滤键 `creator_name?` → `creator_user_id?`。
- `cloneTask(taskId, creatorName, creatorUserId?)` 透传新归属；`archiveTask` INSERT 复制 `creator_user_id` 到归档表。

**Step 3 IPC 归属切换**：
- `ipc-context.assertTaskAccess`：改用 `getTaskCreatorUserId`——不存在→放行；无主(null)或 ≠ currentUser.id → 拒绝；admin 全放行。
- `ipc/task.ts`：`task:create` 服务端填 `creator_user_id=cu.id`（+ display_name 展示）；`task:list`/`listArchived`/`listSoftArchived` operator 传 `creator_user_id=cu.id`；`task:clone` 传 cu.id。
- `ipc/events.ts`：两处事件归属校验 `creator_name===display_name` → `creator_user_id===cu.id`（NULL→operator 拒绝）。
- `ipc/historian.ts`：`createViolationTask` + `confirmWindows` 服务端注入 `creator_user_id`/`operatorUserId`（覆盖渲染进程传入）；`historian-import-service.confirmWindows` 透传 `operatorUserId` 到 createTask。

**Step 4 验收 + S48**（`test/run-tests.js`）：新增 S48 段 8 用例（写入/getTaskCreatorUserId 三态/list 过滤/assertTaskAccess 五分支/clone 归属/archive 复制/回填唯一-多义/**改名不失主**），全过。

**结论**：归属键已从可变非唯一的 display_name 升级为稳定主键 user_id。无主任务（回填不可判定 + 历史 'system'/污染数据）对 operator fail-closed（仅 admin 可见）。`creator_name` 保留为展示标签。**遗留增强**（admin 无主任务认领工具）未做，列为可选后续。
