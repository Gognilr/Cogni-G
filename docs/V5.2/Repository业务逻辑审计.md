# Repository 业务逻辑审计

生成时间：2026-07-10T07:36:12.651Z

## 一、审计口径

本轮只审计 `src/repositories/*.ts`。Repository 允许保留 SQL 组装、事务边界、行到对象的轻量映射；不应长期承载业务计算、状态机、派生特征、权限语义和跨表规则决策。

| 分类 |判定 |处置 |
| --- |--- |--- |
| 可保留 SQL 组装 |`conditions.push` / `placeholders` / `prepare()` / 分页排序 / 事务 |可留在 Repository，但动态列名必须继续白名单 |
| 应上移 Service |`Math.*`、相似度、派生特征、归档/克隆状态语义、UUID/业务单号生成、JSON 快照拼装 |迁到 Service 或 read-model，Repository 只收已经确定的数据 |
| 应下沉 DB 约束或显式服务规则 |`throw new Error`、枚举合法性、重复/冲突探测、`ON CONFLICT` 业务语义 |稳定唯一性进 DB；复杂规则进 Service，Repository 返回约束错误 |
| 疑似权限/安全语义 |`role`、`admin`、`external_send_allowed`、hash 链、防篡改等 |安全边界不能只靠 Repository；需 IPC/Service 双层明确 |

## 二、全局数字

| 指标 |数量 |
| --- |--- |
| Repository 文件 |21 |
| 总行数 |6796 |
| `.prepare()` 调用 |451 |
| 事务块 |25 |
| 应上移 Service 信号 |306 |
| 应下沉约束信号 |106 |
| 安全语义信号 |167 |
| 跨层 import 命中 |23 |

## 三、热点文件排序

| 文件 |行数 |prepare |Service 信号 |约束信号 |安全信号 |加权风险 |
| --- |--- |--- |--- |--- |--- |--- |
| `src/repositories/task-repository.ts` |939 |86 |84 |11 |26 |352 |
| `src/repositories/audit-repository.ts` |832 |64 |39 |33 |54 |345 |
| `src/repositories/graph-repository.ts` |1098 |53 |8 |7 |33 |137 |
| `src/repositories/distillation-corpus-repository.ts` |429 |14 |41 |2 |0 |127 |
| `src/repositories/outbound-security-repository.ts` |247 |9 |21 |4 |6 |89 |
| `src/repositories/recommendation-repository.ts` |345 |18 |25 |3 |0 |81 |
| `src/repositories/rule-repository.ts` |260 |30 |14 |7 |7 |77 |
| `src/repositories/process-repository.ts` |896 |78 |15 |8 |3 |70 |
| `src/repositories/prompt-template-repository.ts` |259 |17 |10 |0 |11 |63 |
| `src/repositories/local-knowledge-repository.ts` |159 |8 |20 |0 |0 |60 |
| `src/repositories/user-repository.ts` |98 |10 |0 |0 |18 |54 |
| `src/repositories/desens-uuid-map-repository.ts` |88 |5 |16 |1 |0 |50 |

## 四、方法级首批候选

| 优先级 |文件 |方法 |起始行 |Service |约束 |安全 |样例 |
| --- |--- |--- |--- |--- |--- |--- |--- |
| 1 |`src/repositories/audit-repository.ts` |`writeAuditLog` |17 |7 |0 |12 |L17: `action_target_uuid?: string \| null;` |
| 2 |`src/repositories/task-repository.ts` |`archiveTask` |680 |11 |1 |2 |L680: `archiveTask(taskId: number, archivedBy: string): { success: boolean; error?: string } {` |
| 3 |`src/repositories/audit-repository.ts` |`verifyChain` |58 |2 |0 |8 |L59: `'SELECT id, action_code, action_target_type, action_target_id, action_target_uuid, operator_name, detail_json, created_at, prev_hash, entry_hash FROM audit_logs ORDER BY id ASC'` |
| 4 |`src/repositories/outbound-security-repository.ts` |`createApproval` |100 |6 |0 |4 |L100: `const uuid = crypto.randomUUID();` |
| 5 |`src/repositories/task-repository.ts` |`updateTaskStatus` |288 |10 |0 |0 |L288: `// RESULT_GENERATED 是在线主链路的正常落点；但离线结果导入（task:receiveOfflineResult）` |
| 6 |`src/repositories/distillation-corpus-repository.ts` |`listFewShotWithVectors` |274 |9 |1 |0 |L274: `corpus_uuid: string;` |
| 7 |`src/repositories/task-repository.ts` |`createTask` |72 |2 |4 |5 |L72: `confidentiality_level: ConfidentialityLevel;` |
| 8 |`src/repositories/audit-repository.ts` |`upsertFieldClassification` |551 |1 |6 |4 |L551: `// A: 必须可还原，可外发 \| B: 仅标签，可外发 \| C: 绝不外发` |
| 9 |`src/repositories/distillation-corpus-repository.ts` |`create` |137 |9 |0 |0 |L137: `const uuid = crypto.randomUUID();` |
| 10 |`src/repositories/task-repository.ts` |`findSimilarArchivedTasks` |828 |9 |0 |0 |L828: `distance: number;` |
| 11 |`src/repositories/audit-repository.ts` |`batchUpsertFieldClassifications` |579 |1 |5 |4 |L580: `INSERT INTO field_classification (field_code, field_category, classification, restore_whitelist, external_send_allowed, notes, updated_at, enabled)` |
| 12 |`src/repositories/audit-repository.ts` |`listBackupHistory` |114 |8 |0 |0 |L119: `const d = JSON.parse(r.detail_json \|\| '{}');` |
| 13 |`src/repositories/rule-repository.ts` |`checkAndSeedRejectionDrafts` |203 |4 |3 |2 |L203: `const fp = this._rejectionFingerprint(pat.action_target_code, pat.action_direction);` |
| 14 |`src/repositories/task-repository.ts` |`listTasks` |174 |3 |0 |5 |L174: `/** 多状态过滤（IN 查询），与 task_status 互斥，task_status 优先 */` |
| 15 |`src/repositories/audit-repository.ts` |`createExternalCallAudit` |146 |1 |0 |6 |L146: `request_payload_hash: string;` |

## 五、结论与 B3 建议

1. `task-repository.ts` 是业务逻辑最重的 Repository：任务编号、状态时间戳、归档快照、级联删除、相似历史案例、训练特征组装都在同一文件内。收益最大，但一次性迁移风险偏高。
2. `audit-repository.ts` 同时承担 hash 链、防篡改校验、字段分级经济机密阻断、策略模板激活规则。这里有安全语义，后续要与 I3/C 波次一起复核，不能作为低风险首刀。
3. `rule-repository.ts` 的自动规则生成、fingerprint 去重、案例复盘默认值属于明显业务派生，适合后续迁到 `rule-service`。
4. B3 首刀建议选 `golden-batch-repository.ts` 或 `prompt-template-repository.ts`。两者文件小、通道窄、可测性强；其中 `golden-batch` 的字段展示/差值派生更像 read-model，适合把派生部分迁到 service，Repository 保留三表取值。

## 六、产物

- JSON 明细：`metrics/repository-boundary-audit-2026-07-10.json`
- 生成脚本：`../../scripts/repository-boundary-audit.js`
