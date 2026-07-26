# D1p · Parquet + DuckDB 时序底座实施证据与落地边界

日期：2026-07-26  
状态：**依赖未获准，完成可执行前置契约与 M4 降采样；不宣称 Parquet/DuckDB 已落地。**

## 当前证据

| 检查项 | 结果 | 结论 |
|---|---|---|
| `package.json` / `node_modules` | 无 `duckdb`、`parquetjs-lite`、`apache-arrow`、`uplot` | Electron 包内没有可调用的 DuckDB/Parquet writer/时序渲染库 |
| 本机 PATH | 无 `duckdb` 命令 | 不能把开发机外部 CLI 当产品能力 |
| `python` 与 `ml/.venv` | 无 `duckdb`、`pyarrow` | 不能通过 Python 侧写 Parquet 后在桌面端声称可用 |
| 现有导入链路 | `historian-import-service.importFile()`：适配器 → 数据契约 → SHA 回执 → SQLite `historian_samples` → 血缘 | SQLite 仍是当前唯一生产写入事实源；不能绕开 G1 回执/血缘 |

因此本轮**未新增网络下载、未新增原生依赖、未生成伪 Parquet、未将 SQLite 查询标称为 DuckDB**。这符合单机离线和证据真实性要求。

## 已落地的可复用前置能力

1. `src/services/timeseries-m4-downsampling.ts`：无图表库依赖的 M4 算法。按像素列保留 `first/min/max/last`，拒绝乱序与非有限值；小数据不改写。未来 uPlot 或其他渲染器直接消费其输出。
2. `src/services/columnar-timeseries-contract.ts`：
   - 强制工件名 `import-{batchId}-{sha256}.parquet`，路径仅能位于 `userData/timeseries-parquet/`；
   - DuckDB 只读策略固定为 `readOnly=true`、禁止建库、安装扩展和外部访问；
   - 运行时仅探测已打包模块，默认 `DEPENDENCY_NOT_INSTALLED`，不联网、不执行外部命令。
3. `test/v60-d1p-timeseries-foundation.js`：覆盖 M4 尖峰/尖谷保留、输入阻断、工件命名与不可伪报运行时状态。

## 真正启用列存前的唯一实施路径

需要先明确批准一个**已锁版本、可离线打包**的组合，并在 Windows Electron ABI 上验收：

| 能力 | 需要批准 | 验收 |
|---|---|---|
| Parquet 写入 | `parquetjs-lite` 或经验证的 Arrow writer | 用 G1 导入的真实映射样本生成有效 `.parquet`；文件名与回执 SHA/批次完全一致 |
| DuckDB 查询 | 与 Electron 28 ABI 匹配的 `duckdb` 原生模块（或明确批准的 WASM 离线替代） | 只读 `read_parquet` 聚合与 SQLite 结果逐项一致；应用打包后离线可用 |
| 接线点 | `historian-import-service.importFile()` 的 SQLite 提交和血缘完成后 | 列存失败必须显式留失败状态/可重试，不能让主事实写入回滚或静默缺副本 |
| UI | uPlot（或已批准替代） | 仅消费 M4 输出；百万点输入的前端负载有上限，且不改变原始点证据 |

届时需新增一个专属迁移/manifest 来记录列存副本状态、路径、行数与写入错误；不能把该状态塞进既有回执自由文本。该迁移及 `preload/index/run-tests.js` 由串行所有者统一接入。

## 不可突破的边界

- 全程本地文件与本地嵌入式引擎；禁止 Historian API、网络扩展安装、遥测或后台同步。
- SQLite 的 `historian_samples` 与回执/血缘仍是事实与审计锚点；Parquet 是可再生分析副本，绝不反向成为写入源。
- DuckDB 只能只读 attach/`read_parquet`；无 DDL、无扩展安装、无任意外部路径。
- 任一副本写入/查询不可用时必须可见地降级，不能把“未安装”显示为“列存已就绪”。
