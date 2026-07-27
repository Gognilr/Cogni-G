# V6.0 · ChatGPT 外部代码审查报告（批次 1）

> 审查日期：2026-07-27  
> 审查提交：`f90de1c5d9e2536304d1747ef9279c3f5e86608d`  
> 审查范围：`src/main/db-migrations.ts`、`src/main/database.ts`、`src/main/db-schema.ts`  
> 覆盖率：3/3 文件，6037/6037 行，100%  
> 说明：提示词正文仍写“v42–v52”，但当前 `HEAD` 的注册表实际已到 v54；本轮按当前源码审到了 v54。

## 总体判断

本批最集中的系统性问题是“迁移版本已推进”与“目标结构/数据约束真实成立”并不等价：legacy 基线和 v53/v54 可在结构漂移时留下假成功，迁移后外键校验又允许带孤儿启动。另有两处明确违反硬规则的数据破坏面：重复 `field_code` 只告警、图谱重置会删除未分类用户节点。

## 缺陷清单

| 编号 | 严重级 | 文件:行 | 问题 | 触发条件（具体输入/状态） | 代码证据 | 修复建议 |
|---|---|---|---|---|---|---|
| B1-01 | P0 | `src/main/database.ts:860` | “重置内置图谱”会把所有 `process_code IS NULL` 的用户自建/历史节点当成针状焦范围删除，属于不可逆业务数据破坏。 | 用户库存在尚未归属工艺的自建节点，管理员执行内置图谱重置。独立临时库复现：插入 `user-null-node` 后调用本函数，节点由存在变为不存在。 | `SCOPE = "(process_code = 'needle_coke' OR process_code IS NULL)"`（867），随后直接 `DELETE FROM cp_graph_nodes WHERE ${SCOPE}`（881），再只补播内置 `nc-*` 拓扑（887）。 | 重置范围只能由可证明的内置身份确定，例如 `pack_id=BUILTIN_PACK_ID` 或稳定的内置节点清单；不得用 `NULL` 表示“可删除”。删除前生成清单并阻断任何非内置节点；事务提交前恢复 FK 后执行 `foreign_key_check=0`。 |
| B1-02 | P0 | `src/main/db-migrations.ts:55` | `field_code` 跨节点重复时 v3 只告警并永久推进版本，明确违反 R5“冲突必须阻断，不允许仅警告”。 | v2 存量库已有同一 `field_code` 绑定多个节点。 | 查询到重复后写 `log.warn`（63–69）、设置 advisory 标记并 `return`（70–72）；外层仍写 `user_version=m.version`（2772–2776）。后续校验也仅再次告警（2674–2685）。 | v3 发现重复必须抛 `MigrationError`，保持 user_version 不前进；错误中列出冲突节点，提供独立、显式的数据修复工具。不要把唯一约束降级成运维建议。 |
| B1-03 | P1 | `src/main/db-migrations.ts:4079` | legacy 基线会吞掉非幂等、非缺表错误，第二遍仍 stamp v1，之后再也不会补该结构，形成“版本最新、schema 残缺”的静默假成功。 | v0 库已有同名但畸形的 legacy 表。独立临时库复现：预建只有 `id` 的 `property_correlations`；索引创建报 `no such column: fluid`，但最终 `user_version=54`，该表仍无 `fluid` 列。 | 逐语句 `catch` 对非预期错误只 `log.warn` 后继续（4079–4100）；随后无条件写 `user_version=1`（2745–2750）。`POST_MIGRATION_SENTINEL_TABLES` 也不含该表（2632–2641）。 | legacy 基线只豁免经过精确错误码/结构核验的“已存在”；其余异常必须抛出并回滚，不得 stamp。基线结束前用目标 schema 清单核对列、索引、外键，而非只查少量哨兵表。 |
| B1-04 | P1 | `src/main/db-migrations.ts:2085` | v53/v54 使用 `CREATE TABLE IF NOT EXISTS`，却没有任何列、CHECK、FK 结构核验；同名畸形表会被当作迁移成功并推进到 v54。 | v52 库已存在同名残表（例如旧开发版/失败脚本预建表），且保留了建索引所需的少量列。独立临时库复现：预建仅含 `recommendation_id/task_id/updated_at` 的表，重启后版本升到 54，列仍只有这 3 个。 | v53 是一行 `CREATE TABLE IF NOT EXISTS recommendation_effectiveness`（2085），v54 同型（2086–2089），均无 `run` 校验；框架随后无条件 stamp（2772–2776）。 | 为 v53/v54 增加与 v52 `requireColumns` 同等级的完整列序、CHECK、FK、索引断言；发现同名畸形表必须整包回滚停在旧版本，禁止静默接受。 |
| B1-05 | P1 | `src/main/db-migrations.ts:2687` | 已到最新版本的库启动时完全跳过 `foreign_key_check`；即使本次迁移执行了，发现孤儿也只告警不阻断，事实链可带损坏继续运行。 | 备份恢复、旧版本 bug、人工维护或曾关闭 FK 的连接留下孤儿；数据库 `user_version` 已是最新，或迁移后仍有孤儿。 | `if (!appliedAny) return` 位于 FK 检查之前（2687）；有迁移时命中孤儿只 `log.warn`（2696–2707）。主连接虽在启动时开启 FK（`database.ts:238`），它只能阻止后续新违例，不能修复已有孤儿。 | 每次启动至少执行 `foreign_key_check`；对 V6.0 正式事实链表命中必须 fail-closed。若需兼容历史孤儿，应使用明确白名单和隔离/修复流程，不能按总数统一放行。 |
| B1-06 | P1 | `src/main/db-migrations.ts:2049` | `batch_economic_results` 的批次和三账运行指针没有任何外键或账型一致性约束，可持久化不存在的 run，或把 ESTIMATED run 填入 `actual_run_id`，导致三账串账。 | 任一写路径传入过期/错误 run id，或删除/回退经济运行后留下结果头。SQLite 在 `foreign_keys=ON` 下仍会接受。 | 表只声明 7 个普通列（2049–2057），没有 `FOREIGN KEY`；v52 收尾只验证另外两张表的 FK（2069–2078），完全不检查 `batch_economic_results`。 | 为 `batch_id` 和三个 run id 建真实 FK；用触发器或写入事务断言 run 的 `batch_id` 与 `calculation_type` 分别匹配 ACTUAL/ESTIMATED/SCENARIO。迁移前先阻断并列出存量孤儿/串账行。 |

## 【待核实假设】

无。本表仅收录了可由当前代码直接证明或已用独立临时库复现的问题；未把服务层可能兜底、IPC 鉴权是否完整等第二批范围的推测混入缺陷清单。

## 【本轮实际读取文件清单】

| 文件 | 实际行数 | 读取结果 |
|---|---:|---|
| `src/main/db-migrations.ts` | 4179 | 已完整读取；核对 v2–v54 注册表、v42–v54 迁移、legacy 基线、事务包装、版本推进和迁移后校验 |
| `src/main/database.ts` | 1151 | 已完整读取；核对初始化顺序、PRAGMA、备份恢复、seed/回填、图谱重置和审计链回填 |
| `src/main/db-schema.ts` | 707 | 已完整读取；逐表核对新库 core schema 和三张任务值表真实列名 |
| **合计** | **6037** | **覆盖率 100%** |

补充验证：`npm run build` 退出码 0。独立复现使用系统临时目录数据库，临时审查脚本已删除，未作为仓库文件交付。

## 【未覆盖范围】

本轮指定的 3 个文件无未覆盖项。IPC handler、service、preload、渲染层及测试断言属于后续批次，本轮没有据此推断“已有/缺少校验”。

## 如果只修 5 个问题

1. **B1-01**：直接删除用户节点，破坏性最高且恢复依赖备份。
2. **B1-02**：违反 `field_code` 全局唯一硬规则，会让图谱绑定与字段解释从根上不确定。
3. **B1-03**：legacy 基线可制造“版本最新但结构残缺”，会让大量后续问题被错误归因到业务层。
4. **B1-04**：v53/v54 的假成功直接覆盖当前 V6.0 最新事实表，修复成本低、收益高。
5. **B1-05**：迁移框架必须拒绝带外键孤儿运行，否则所有“事实链已闭环”的上层保证都不可靠。

B1-06 排第六：它应紧随迁移框架收口修复，避免经济三账在数据库层失去可复核性。

---

## 修复复验记录（2026-07-27）

本批 6 项已全部修复，状态为 **6/6 已关闭**。

| 编号 | 状态 | 修复结果 |
|---|---|---|
| B1-01 | ✅ | 内置图谱重置改为稳定内置节点清单定界，不再把 `process_code IS NULL` 当可删除凭据；事务内复核外键。 |
| B1-02 | ✅ | v3 发现 `field_code` 跨节点重复时抛 `MigrationError`，版本不再前进。 |
| B1-03 | ✅ | legacy 基线只豁免可结构化证明的幂等情形，其他 DDL/索引错误整包回滚且不 stamp。 |
| B1-04 | ✅ | v53/v54 增加列、约束、外键与索引结构核验，畸形同名表 fail-closed。 |
| B1-05 | ✅ | 启动时无论是否执行新迁移都运行 `foreign_key_check`；V6 正式事实链孤儿阻断，历史豁免改为具名白名单。 |
| B1-06 | ✅ | 新增连续迁移 v55：补批次/三账 FK、批次与账型一致性触发器、存量孤儿/串账预检及反向迁移。 |

复验证据：迁移四路径、畸形表、孤儿、串账、版本回滚与内置图谱哨兵均进入 `test/run-tests.js`；完整 `npm run verify` 退出码 0，主回归 **1221/0/29**。
