# Service 边界审计

生成时间：2026-07-10T07:49:39.870Z

## 一、审计口径

本轮只做静态审计，不改变运行路径。Service 层允许承载领域编排、事务性应用规则、外部模型/文件/报告副作用；但应避免直接夹带 UI/IPC 展示契约、重复散落的参数清洗模板，以及难以验证的跨 Service 深链路。

| 分类 | 启发式信号 | 判定 |
| --- | --- | --- |
| UI/IPC 契约渗入 | `window` / `document` / `innerHTML` / `IpcResult` / toast / page data 属性 | Service 不应依赖渲染层 DOM 或 IPC 结果壳；HTML 报告模板是例外但需隔离到 report service。 |
| 重复参数清洗/校验 | `parseFloat` / `parseInt` / `Number` / `.trim()` / `throw new Error` / “必须、非法、不能为空” | 适合抽公共 input normalizer 或 domain validator，避免 IPC 与 Service 两头各写一遍。 |
| 跨 Service 耦合 | service/builder/pipeline/gateway 等本地 import | 少量编排合理；热点服务应只依赖稳定接口，避免环状业务链。 |
| Service 直连 DB | `getDatabase` / `.prepare()` / `.transaction()` / SQL 字面量 | 历史架构允许，但新代码优先走 Repository/read-model；直连 DB 的 Service 需要更强测试。 |
| Repository 编排面 | `../repositories` import | Service 调 Repository 是正常方向；高数量代表聚合服务，适合拆 read model 或专用应用服务。 |
| 外部 IO/副作用 | fs / child_process / fetch / BrowserWindow / safeStorage | 允许存在，但应集中封装、可测试、错误语义稳定。 |

## 二、全局数字

| 指标 | 数量 |
| --- | --- |
| Service 文件 | 69 |
| 总行数 | 30779 |
| 本地 Service import | 49 |
| Repository import | 73 |
| Database import | 35 |
| `.prepare()` 调用 | 488 |
| 事务块 | 29 |
| 参数清洗基础调用 | 843 |
| `throw new Error` | 199 |
| UI/IPC 契约信号 | 0 |
| 重复参数清洗/校验信号 | 1169 |
| 跨 Service 耦合信号 | 89 |
| 直连 DB 信号 | 1053 |
| Repository 编排信号 | 98 |
| 外部 IO/副作用信号 | 35 |

## 三、热点文件排序

| 文件 | 行数 | UI/IPC | 参数清洗 | 跨 Service | DB | Repo | IO | 加权风险 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `src/services/scaleup-service.ts` | 1609 | 0 | 132 | 3 | 92 | 3 | 0 | 365 |
| `src/services/desensitization-pipeline.ts` | 2274 | 0 | 161 | 1 | 20 | 6 | 5 | 355 |
| `src/services/historian-import-service.ts` | 1804 | 0 | 90 | 2 | 144 | 2 | 1 | 331 |
| `src/services/collab-pack-service.ts` | 779 | 0 | 36 | 1 | 70 | 1 | 1 | 146 |
| `src/services/external-model-call-service.ts` | 2099 | 0 | 36 | 21 | 8 | 16 | 0 | 138 |
| `src/services/industry-pack-service.ts` | 1238 | 0 | 17 | 0 | 101 | 0 | 0 | 135 |
| `src/services/whatif-service.ts` | 420 | 0 | 53 | 3 | 8 | 1 | 0 | 121 |
| `src/services/economic-calc-service.ts` | 845 | 0 | 38 | 0 | 41 | 1 | 0 | 118 |
| `src/services/material-substitution-service.ts` | 314 | 0 | 39 | 2 | 15 | 0 | 0 | 97 |
| `src/services/doe-service.ts` | 313 | 0 | 29 | 2 | 31 | 0 | 0 | 93 |
| `src/services/hazop-service.ts` | 397 | 0 | 23 | 1 | 40 | 0 | 0 | 88 |
| `src/services/moc-service.ts` | 406 | 0 | 27 | 2 | 28 | 1 | 0 | 87 |
| `src/services/task-context-builder.ts` | 1117 | 0 | 29 | 2 | 14 | 7 | 0 | 83 |
| `src/services/backup-service.ts` | 646 | 0 | 29 | 0 | 5 | 2 | 9 | 74 |
| `src/services/training-service.ts` | 318 | 0 | 29 | 1 | 11 | 2 | 0 | 73 |

## 四、方法级候选

| 优先级 | 文件 | 方法/区域 | 起始行 | UI/IPC | 参数 | 跨服务 | DB | 样例 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `src/services/desensitization-pipeline.ts` | `restore` | 722 | 0 | 29 | 1 | 0 | L722: `if (item.field_code && typeof item.field_code === 'string') return item.field_code as string;` |
| 2 | `src/services/collab-pack-service.ts` | `commitImport` | 511 | 0 | 9 | 0 | 33 | L511: `const db = getDatabase();` |
| 3 | `src/services/desensitization-pipeline.ts` | `processLayer3` | 1272 | 0 | 24 | 0 | 0 | L1272: `const origStr = m.actual_value != null ? String(m.actual_value) : '';` |
| 4 | `src/services/industry-pack-service.ts` | `importPack` | 311 | 0 | 2 | 0 | 42 | L311: `const tx = db.transaction(() => {` |
| 5 | `src/services/outbound-canary-service.ts` | `buildInventory` | 105 | 0 | 12 | 0 | 22 | L105: `const db = getDatabase();` |
| 6 | `src/services/index.ts` | `(top-level)` | 2 | 0 | 0 | 22 | 0 | L2: `export { desensitizationService } from './desensitization-service';` |
| 7 | `src/services/desensitization-pipeline.ts` | `computeFidelityScore` | 2033 | 0 | 20 | 0 | 2 | L2033: `return typeof v === 'string' && v.includes('[已屏蔽');` |
| 8 | `src/services/industry-pack-service.ts` | `exportPack` | 755 | 0 | 3 | 0 | 33 | L755: `const q = <T>(sql: string, ...args: unknown[]): T[] => { try { return (args.length ? db.prepare(sql).all(...args) : db.prepare(sql).all()) as T[]; } catch { return []; } };` |
| 9 | `src/services/desensitization-pipeline.ts` | `processLayer2` | 1086 | 0 | 19 | 0 | 0 | L1086: `const origStr = m.value != null ? String(m.value) : '';` |
| 10 | `src/services/external-model-call-service.ts` | `callExternalModel` | 187 | 0 | 9 | 6 | 3 | L187: `const { graphRepository: _grc } = require('../repositories/graph-repository') as typeof import('../repositories/graph-repository');` |
| 11 | `src/services/demo-data-service.ts` | `clearNeedleCokeDemoData` | 70 | 0 | 1 | 0 | 35 | L70: `const db = getDatabase();` |
| 12 | `src/services/scaleup-service.ts` | `assessGlobalSensitivity` | 1421 | 0 | 15 | 0 | 7 | L1421: `const db = getDatabase();` |
| 13 | `src/services/whatif-service.ts` | `listAdjustableFields` | 87 | 0 | 16 | 0 | 5 | L87: `const taskId = parseInt(String(taskIdRaw), 10);` |
| 14 | `src/services/desensitization-pipeline.ts` | `processLayer4` | 1488 | 0 | 18 | 0 | 0 | L1488: `const origStr = r.current_value != null ? String(r.current_value) : '';` |
| 15 | `src/services/desensitization-pipeline.ts` | `processLayer5` | 1643 | 0 | 18 | 0 | 0 | L1643: `const origStr = p.current_value != null ? String(p.current_value) : '';` |
| 16 | `src/services/historian-import-service.ts` | `importFile` | 436 | 0 | 14 | 0 | 8 | L436: `if (!fs.existsSync(filePath)) throw new Error(`文件不存在: ${filePath}`);` |
| 17 | `src/services/historian-import-service.ts` | `detectSteadyWindows` | 719 | 0 | 12 | 0 | 12 | L719: `const db = getDatabase();` |
| 18 | `src/services/compliance-report-service.ts` | `stats` | 43 | 0 | 12 | 0 | 9 | L43: `const db = getDatabase();` |

## 五、结论

1. **未发现 Service 直接操作浏览器 DOM 或返回 IPC 结果壳的源码证据**。本轮排除注释行后，UI/IPC 契约信号为 0；报告类 Service 虽会生成 HTML/PDF 内容，但没有依赖渲染层页面状态。
2. **重复参数清洗是首要低风险治理点**。`training-service.ts`、`whatif-service.ts`、`scaleup-service.ts`、`carbon-accounting-service.ts` 等文件存在多处 `Number/parse/trim/throw` 组合，可先抽 `src/services/input-normalizers.ts` 或按领域抽 validator，不改业务结果。
3. **跨 Service 耦合集中在编排型服务**。`external-model-call-service.ts`、`task-context-builder.ts`、`prompt-management-service.ts`、`ai-orchestrator-service.ts` 这类文件天然编排多层能力，短期不建议硬拆；后续应以接口稳定性和专项测试覆盖为准。
4. **Service 直连 DB 是历史现实，不宜一次性纯化**。直连热点优先按 B1/B3 的方式逐个迁出可测试派生逻辑；交易、备份、迁移、报告类 Service 的 DB 访问可以暂时保留，但需登记为架构债。

## 六、首批低风险抽离项

| 候选 | 范围 | 建议动作 | 风险 |
| --- | --- | --- | --- |
| 输入归一化助手 | `training-service.ts` / `whatif-service.ts` / `scaleup-service.ts` 中的 number/string/date 校验 | 抽 `parseOptionalNumber`、`parsePositiveNumber`、`requireString`、`normalizeIdList` 等纯函数，并用现有测试锁行为 | 低：纯函数替换，失败可局部回滚 |
| 报告 HTML 模板隔离 | `local-report-service.ts` / `compliance-report-service.ts` / `audit-pdf-service.ts` | 把 HTML escape/table/render 片段集中为 report renderer helper，Service 只传结构化数据 | 中低：需截图或 PDF 文本回归 |
| 外部模型调用端口 | `external-model-call-service.ts` 对脱敏、路由、HTTP、恢复、规则二次检查的串联 | 先定义内部 port 接口，不拆流程；用现有外发测试保证三模式路由不变 | 中：核心链路，适合 Fable/Opus 复核后做 |
| DB 直连登记 | 直连 DB 且 `.prepare()` 密集的 Service | 后续每次动到文件时补一个 read-model/repository 候选记录，不做批量迁移 | 低：文档和指标先行 |

## 七、产物

- 指标 JSON：`docs/V5.2/metrics/service-boundary-audit-2026-07-10.json`
- 复跑命令：`node scripts/service-boundary-audit.js`
- 本报告为 B2 审计交付；未改 Service 运行逻辑。
