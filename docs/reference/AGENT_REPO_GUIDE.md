# 工智策 · AI 仓库按需导览

> 本文是按需读取的仓库地图，不是永久规则源。动态版本、端口、迁移 head 和测试计数只读 [../CURRENT_BASELINE.md](../CURRENT_BASELINE.md)。

## 一、架构速查

```text
Electron 主进程：TypeScript 严格模式，contextIsolation + sandbox，nodeIntegration:false
渲染进程：Vanilla JavaScript + HTML/CSS
数据库：SQLite（better-sqlite3），WAL + busy_timeout，主库 + archive.db
ML 服务：本机 Python HTTP，X-ML-Token 鉴权
加密：Electron safeStorage + Ed25519 许可证体系
```

不要在交接文件中维护源码行数、IPC handle 数、模块数或端口副本；这些事实会漂移。
生产许可证密钥属于安全资产；没有明确的密钥轮换任务和负责人授权时不得修改。

## 二、关键文件路由

| 文件/目录 | 作用 |
|---|---|
| `src/main/index.ts` | 窗口、生命周期和 IPC 模块编排 |
| `src/main/ipc/` | IPC handler 模块；实际通道以源码为准 |
| `src/main/preload.ts` | `window.api` 的唯一暴露事实源 |
| `src/main/database.ts` | 数据库初始化、建表和迁移编排 |
| `src/main/db-schema.ts` | 核心基础表初始 DDL（完整表/列由 `migrations/legacy-baseline.ts` 与 `db-migrations.ts` 共同构成） |
| `src/main/db-migrations.ts` | 版本化迁移唯一入口 |
| `src/main/ipc-capabilities.ts` | 高危操作 Capability Token |
| `src/main/sandbox-mode.ts` | 训练沙箱与 userData 重定向 |
| `src/services/task-context-builder.ts` | 图谱驱动六层上下文包 |
| `src/services/desensitization-pipeline.ts` | P0/P1/P2/P3 脱敏与恢复 |
| `src/services/external-model-call-service.ts` | 外发调用、脱敏、预算和路由 |
| `src/services/ml-bridge-service.ts` | ML 预测、临时预测与反推桥接 |
| `src/services/industry-pack-service.ts` | `.cgpack` 导入导出与溯源 |
| `src/renderer/app.js` | 路由、认证、主题等壳层；非加路由不要随意修改 |
| `src/renderer/pages/` | 独立页面模块，日常前端修改优先落这里 |
| `src/renderer/locales/en.js` | 中文 key 对应英文翻译 |
| `ml/server.py`、`ml/engines/` | ML 路由与算法引擎 |

## 三、核心业务链

```text
原始生产数据
→ TaskContextBuilder 六层数据包
→ DesensitizationPipeline
→ MLBridgeService 预测/OOD/不确定性
→ RuleEngine 第一道拦截
→ ExternalModelCallService
→ restore() 白名单恢复
→ RuleEngine 第二道拦截
→ RecommendationRepository
→ 专家决策与结构化驳回
→ 执行反馈、样本权重和再训练
```

三模式路由：`cloud_only` / `local_only` / `hybrid`。  
反哺链：外部调用 → `distillation_corpus` → 人工验证 → SFT/DPO 导出 → 本地模型迭代。

## 四、CogniGraph 与数据事实

- 图存储使用 `cp_graph_nodes` / `cp_graph_edges` / `cp_graph_node_metrics`。
- 子图遍历使用递归 CTE；可视化使用 AntV X6。
- 设计压力、设计温度和介质位于边；节点约束位于 `physical_constraints_json`。
- 字段字典以 `field_dictionary` 为核心，`field_code` 全局唯一。
- `field_classification` 只有 `enabled=1` 的行生效；禁用 C 类行可能放开外发，修改前必须核查。
- `field_economics.value` 属 C 级商业机密，不得出境。
- 行业包不使用 `industry_pack_*` 数据表；以 `.cgpack`、SHA256 和 `pack_id` 溯源。

写数据库代码时直接读取 DDL；完整表/列权威见 `src/main/db-schema.ts`、`src/main/migrations/legacy-baseline.ts`、`src/main/db-migrations.ts` 和 `docs/V4.0/系统架构书-源码核验版.md`。

## 五、window.api 使用原则

- 完整命名空间和方法签名只认 `src/main/preload.ts`。
- 常用域包括 task、process、model、ml、backup、setting、report、audit、rule、routing、knowledge、corpus、license、graph、dict、field、pack、window 等（`econ` / `economics` 默认随运行时开关下线隐藏，见 `docs/经济模块暂时下线方案.md`）。
- 不在交接文档复制“完整 API 清单”；新增/退役方法后应同步 IPC 契约测试和引用文档。
- 任何写调用都要核对主进程鉴权，不能因为 preload 暴露了方法就假定普通用户有权执行。

## 六、文档路由

| 文档 | 何时读取 |
|---|---|
| `docs/CURRENT_BASELINE.md` | 每次开工；动态事实唯一来源 |
| 当前活跃 `list.md` | 领项、状态、模型门槛、完成记录 |
| 当前实现规格 | 实现新功能或跨模块改造 |
| `docs/交付文档/工智策全栈审核报告-源码复核版-2026-07-28.md` | 审核问题事实与证据 |
| `docs/交付文档/工智策分阶段整改计划-2026-07-28.md` | 当前整改占位和验收 |
| `docs/V4.0/系统架构书-源码核验版.md` | schema/契约核验，仍须与当日源码对照 |
| `docs/V3.0/待测试追踪表.md` | 专项测试暂缓登记与补测 |
| `docs/V3.0/i18n工程归档.md` | i18n 历史流程和地雷 |
| `docs/V3.0/CODE_AUDIT_REPORT.md`、`G7_P4-1_安全评审清单.md` | 安全链路评审 |
| 历史 PLAN/归档 | 只在追溯旧设计时读取，不作为当前状态 |

## 七、本机验证提示

- 常规命令：`npm run build`、`npm test`、`npm run verify`、`npm run test:ui`。
- 具体使用哪一级验证，按 `docs/AI_ENGINEERING_CONTRACT.md` 的分级规则。
- ML 本机自测可使用 `ml/.venv/Scripts/python.exe ml/server.py`；端口读取动态基线，不在本文写死。
- Windows/Electron 测试需要 `--no-sandbox` 时只限测试命令，不得扩散到生产启动路径。
