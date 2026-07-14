# 平台表消费审计 · 2026-07-14

> 由 `node scripts/platform-table-usage.js` 生成。静态扫描仅识别 `FROM/JOIN` 读取和 `INSERT/UPDATE/DELETE` 写入 SQL 上下文；用于发现“表建了没人接”的漂移，不替代业务语义评审，也不阻断构建。

## 总览

| 平台表 | 读取 | 写入（非种子） | 种子点 | 建表点 | 消费状态 |
| --- | ---: | ---: | ---: | ---: | --- |
| unit_conversions | 11 | 4 | 3 | 1 | 已消费 |
| field_type_dimensions | 4 | 0 | 2 | 1 | 已消费 |
| substance_safety_props | 5 | 0 | 2 | 1 | 已消费 |
| substance_molar_mass | 0 | 0 | 2 | 1 | 🔴 零消费 |

## 分层读取计数

| 平台表 | main | services | repositories | renderer |
| --- | ---: | ---: | ---: | ---: |
| unit_conversions | 2 | 9 | 0 | 0 |
| field_type_dimensions | 0 | 2 | 2 | 0 |
| substance_safety_props | 0 | 5 | 0 | 0 |
| substance_molar_mass | 0 | 0 | 0 | 0 |

## 表级明细

### unit_conversions

> 已识别 11 个读取调用点、4 个非种子写入点；下列为读取消费者。

读取调用点（file:line）：
- `src/main/ipc/unit.ts:98`（main）
- `src/main/ipc/unit.ts:146`（main）
- `src/services/carbon-accounting-service.ts:175`（services）
- `src/services/carbon-accounting-service.ts:176`（services）
- `src/services/economic-calc-service.ts:854`（services）
- `src/services/industry-pack-service.ts:568`（services）
- `src/services/industry-pack-service.ts:570`（services）
- `src/services/industry-pack-service.ts:833`（services）
- `src/services/llm-tool-registry.ts:81`（services）
- `src/services/mechanism-correlation-service.ts:127`（services）
- `src/services/scaleup-service.ts:2194`（services）

非种子写入点（file:line）：
- `src/main/ipc/unit.ts:148`（main）
- `src/main/ipc/unit.ts:172`（main）
- `src/services/industry-pack-service.ts:572`（services）
- `src/services/industry-pack-service.ts:575`（services）

种子点（db-seeds-platform.ts）：
- `src/main/db-seeds-platform.ts:109`（main）
- `src/main/db-seeds-platform.ts:112`（main）
- `src/main/db-seeds-platform.ts:172`（main）

### field_type_dimensions

> 已识别 4 个读取调用点、0 个非种子写入点；下列为读取消费者。

读取调用点（file:line）：
- `src/repositories/dimension-registry-repository.ts:30`（repositories）
- `src/repositories/dimension-registry-repository.ts:64`（repositories）
- `src/services/mechanism-correlation-service.ts:140`（services）
- `src/services/scaleup-service.ts:2051`（services）

非种子写入点（file:line）：
- 无

种子点（db-seeds-platform.ts）：
- `src/main/db-seeds-platform.ts:265`（main）
- `src/main/db-seeds-platform.ts:268`（main）

### substance_safety_props

> 已识别 5 个读取调用点、0 个非种子写入点；下列为读取消费者。

读取调用点（file:line）：
- `src/services/hazop-service.ts:174`（services）
- `src/services/local-context-builder.ts:261`（services）
- `src/services/moc-service.ts:326`（services）
- `src/services/rule-engine-service.ts:343`（services）
- `src/services/scaleup-service.ts:2129`（services）

非种子写入点（file:line）：
- 无

种子点（db-seeds-platform.ts）：
- `src/main/db-seeds-platform.ts:61`（main）
- `src/main/db-seeds-platform.ts:64`（main）

### substance_molar_mass

> 🔴 **零消费表**：除种子/建表外未识别到读取调用点，应在新增业务接入前明确责任人和验证路径。

读取调用点（file:line）：
- 无

非种子写入点（file:line）：
- 无

种子点（db-seeds-platform.ts）：
- `src/main/db-seeds-platform.ts:209`（main）
- `src/main/db-seeds-platform.ts:212`（main）

## 结论与建议接入点

- `unit_conversions`：当前消费面：11 个读取点，主要位于 main 2、services 9。建议接入 V5.3 T3「设备越限筛查局部化 + 单位归一」；该项已立项，勿重复领。
- `field_type_dimensions`：当前消费面：4 个读取点，主要位于 services 2、repositories 2。建议保持放大 π 相似校核对该表的覆盖，并把种子完整性作为后续回归核查项。
- `substance_safety_props`：当前消费面：5 个读取点，主要位于 services 5。建议继续作为 HAZOP、规则拦截与本地上下文的统一物性安全来源，新增安全场景不得自建平行常量表。
- `substance_molar_mass`：当前消费面：🔴 未识别到业务读取（仅种子/建表）。建议在出现摩尔↔质量跨单位计算的服务入口接入；当前未识别到业务读取，需先明确口径再立项。
