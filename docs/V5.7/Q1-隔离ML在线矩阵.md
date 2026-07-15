# Q1 隔离 ML 在线矩阵

## 目标与安全边界

本矩阵验证真实 HTTP `set_schema → train → predict` 链路，同时保证不读取、不清空、不覆盖常驻 `17765` 服务的模型或数据。

- 运行器：`test/v57-q1-isolated-ml-e2e.js`
- 被复用的真实矩阵：`test/ml-e2e.js`
- 临时服务：随机本机端口、`ML_AUTH_TOKEN=''`、仅本轮 `ML_MODEL_DIR`
- 桥接定向条件：仅 `NODE_ENV=test` 且设置 `COGNIPLANT_TEST_ML_SERVICE_URL`；其他进程固定为 `http://localhost:17765`
- 清理：Electron 子进程清理临时 SQLite 用户目录；运行器只终止自己启动的 Python 子进程，并递归删除自己创建的临时根目录。

## 执行方法

```powershell
npm run build
node test/v57-q1-isolated-ml-e2e.js
```

成功标准：输出包含“隔离服务健康检查通过”“隔离在线矩阵通过”“已停止本次启动的隔离服务并删除临时目录”，且命令退出码为 0。

## 审计证据字段

实际执行记录应至少包含：执行时间、随机端口、临时目录前缀 `cogni-g-q1-online-`、健康响应 `model_loaded=false`、训练完成状态、预测结果、子进程退出及目录删除结果。运行器不枚举或终止现有 17765/PID，也不写仓库 `ml/models`。

## 本次执行证据（2026-07-15）

- 命令：`node test/v57-q1-isolated-ml-e2e.js`，退出码 `0`。
- 临时服务：`http://127.0.0.1:53410`；健康响应 `model_loaded=false`。
- 矩阵：60 条合成样本，6 个特征、4 个目标；训练完成 `status=done`，预测来源为 `xgboost`；13 项检查通过、0 项失败。
- 关键预测方向：优质与劣质输入的真密度为 `2.1661 > 2.0913`，CTE 为 `1.7404 < 4.0377`；极端输入被判为 `out_of_dist`。
- 清理复核：运行器输出“已停止本次启动的隔离服务并删除临时目录”；随后复核 `cogni-g-q1-online-*` 与 `gzt_mle2e_*` 均无残留。未连接、停止或清理 17765 端口服务。
