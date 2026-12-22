# 工智策（Cogni-G）仓库导览

> 本文是按需读取的代码与模块地图。动态版本、端口、迁移 head 与工具链锁只读 [../CURRENT_BASELINE.md](../CURRENT_BASELINE.md)；表结构与运行时契约详见 [../ARCHITECTURE.md](../ARCHITECTURE.md)。

---

## 一、架构速查

```text
Electron 主进程：TypeScript 严格模式，contextIsolation + sandbox，nodeIntegration: false
渲染进程：Vanilla JavaScript + HTML/CSS + AntV X6 2D 工艺图谱
数据库：SQLite（better-sqlite3），WAL + 外键约束，主库 + archive.db
ML 服务：本机冻结 Python HTTP 侧车，X-ML-Token 鉴权
离线网关：独立 Electron 应用 CdpGateway/（.cdp -> 云端模型 -> .cdpr）
加密与许可：Electron safeStorage + Ed25519 许可证体系
```

---

## 二、关键文件路由

| 文件/目录 | 作用 |
|---|---|
| `src/main/index.ts` | 窗口、生命周期与 IPC 模块编排 |
| `src/main/ipc/` | IPC handler 模块（统一注册于 `src/main/ipc/index.ts`） |
| `src/main/preload.ts` | `window.api` 的唯一暴露事实源 |
| `src/main/database.ts` | 数据库初始化、建表与迁移编排 |
| `src/main/db-schema.ts` | 核心基础表初始 DDL（完整表/列由 `db-schema.ts`、`migrations/legacy-baseline.ts`、`db-migrations.ts` 共同构成） |
| `src/main/db-migrations.ts` | 版本化迁移唯一入口 |
| `src/main/ipc-capabilities.ts` | 高危操作 Capability Token 与双安全档位 |
| `src/main/sandbox-mode.ts` | 训练沙箱与 `userData` 重定向 |
| `src/shared/product-version.ts` | 对外产品展示版本定义 |
| `src/shared/economics-flag.ts` | 经济模块运行时总开关（`COGNIG_ECONOMICS`） |
| `src/services/task-context-builder.ts` | 图谱驱动六层上下文包构建 |
| `src/services/desensitization-pipeline.ts` | 六层白名单脱敏投影与逆向还原 |
| `src/services/external-model-call-service.ts` | 外发调用、脱敏、预算校验、金丝雀与路由 |
| `src/services/ml-bridge-service.ts` | ML 预测、临时预测与目标反推桥接 |
| `src/services/industry-pack-service.ts` | `.cgpack` 导入导出、哈希校验与溯源 |
| `src/renderer/app.js` | 路由、认证、主题与全局模块显隐壳层 |
| `src/renderer/pages/` | 页面模块（工艺图谱、数据网关、任务中心、决策中心等） |
| `src/renderer/locales/en.js` | 中文 key 对应的英文翻译词典 |
| `ml/server.py`、`ml/engines/` | Python ML HTTP 路由与算法引擎 |
| `CdpGateway/` | 独立离线外发网关 Electron 应用 |

---

## 三、核心业务链

```text
原始生产数据（DCS / LIMS / 受控模板）
  → TaskContextBuilder 构建六层数据包
  → DesensitizationPipeline 白名单脱敏投影
  → MLBridgeService 本地预测 / OOD / 不确定性（仅合格本厂模型）
  → RuleEngine 第一道安全规则校核
  → ExternalModelCallService（直连或离线 .cdp/.cdpr 经 CdpGateway）
  → restore() 基于落库盐与别名词表快照白名单还原
  → RuleEngine 第二道安全规则拦截
  → RecommendationRepository 落库建议与决策快照
  → 专家采纳 / 结构化驳回
  → 执行反馈、案例复盘与模型再训练
```

三模式路由：`cloud_only` / `local_only` / `hybrid`。
反哺链：外部调用 → `distillation_corpus` → 验证定稿 → SFT/DPO 导出 → 本地微调模型迭代。

---

## 四、图谱与数据关键事实

- 图存储使用 `cp_graph_nodes` / `cp_graph_edges` / `cp_graph_node_metrics`，可视化采用 AntV X6。
- 设计压力、设计温度和介质位于边（`cp_graph_edges`）；设备物理约束位于节点（`physical_constraints_json`）。
- 字段字典以 `field_dictionary` 为核心，`field_code` 全局唯一；外发开关位于 `field_classification.external_send_allowed`，仅 `enabled = 1` 行生效。
- 三张任务值表的主数值列名不同：`actual_value` / `value_number` / `actual_value_number`（详见 [../ARCHITECTURE.md](../ARCHITECTURE.md)）。
- 行业工艺包以 `.cgpack`、规范化 JSON SHA-256 与 `pack_id` 溯源。

---

## 五、`window.api` 与文档路由

- `window.api` 完整命名空间与签名以 `src/main/preload.ts` 为准，可运行 `npm run ipc:reference` 刷新 [ipc-ml-reference.md](ipc-ml-reference.md) 与 [ipc-ml-reference.json](ipc-ml-reference.json)。
- 经济命名空间（`econ` / `economics`）默认随 `COGNIG_ECONOMICS` 关闭而隐藏，详见 [../specs/经济模块暂时下线方案.md](../specs/经济模块暂时下线方案.md)。
- 常用验证命令：`npm run build`、`npm run ci:pr`、`npm run verify`、`npm run test:ui`、`npm run verify:release`（分级规则见 [../AI_ENGINEERING_CONTRACT.md](../AI_ENGINEERING_CONTRACT.md)）。

| 文档 | 何时读取 |
|---|---|
| [../CURRENT_BASELINE.md](../CURRENT_BASELINE.md) | 每次开工；动态事实唯一来源 |
| [../ROADMAP.md](../ROADMAP.md) | 发版检查单与后续规划 |
| [../ARCHITECTURE.md](../ARCHITECTURE.md) | 数据库表列、ML 契约、安全闸链与行业包规范 |
| [../DECISIONS.md](../DECISIONS.md) | 核心产品边界与安全铁律 |
| [../AI_ENGINEERING_CONTRACT.md](../AI_ENGINEERING_CONTRACT.md) | 工程纪律与分级验证规则 |
| [FINETUNE_RUNBOOK.md](FINETUNE_RUNBOOK.md) | 本地大模型微调与 Ollama 部署参考 |
| [ipc-ml-reference.md](ipc-ml-reference.md) | 自动生成的 IPC / ML 通道参考 |
