# V5.7 T2 核心闭环 E2E 覆盖说明

执行入口：`npx electron test/v57-t2-core-e2e.js`。

该测试使用临时 SQLite、真实 `ipc-context` 登录会话和真实 IPC handler 注册；通过检查 `preload.ts` 的公开通道，拒绝以 Repository 直调充当端到端证据。

覆盖链路：

1. `task:create`（会话归属）→ `rule:checkMLOutput`；
2. 推荐分析输出夹具 → `recommendation:decide` → `workflow:submitExecutionFeedback` 的事务、审计与反馈落库；
3. `doe:createCampaign` → `doe:configureFactors`，含 capability；
4. `experiment:create/addSample/addMeasurement/reviewMeasurement/transition` → 候选确认 → staging → dataset validation；
5. `experiment:startTrainingJob/syncTrainingJob` 经过真实 M2 服务编排，验证 `training_run_id`、收据及制品路径；外部 ML HTTP 服务在本测试中是唯一 mock 边界；
6. `modelRegistry:registerCandidate/validate/approve/activate` 验证真实收据、管理员权限、单次 capability、唯一 active 规则与审计。

边界：该离线回归不会伪造 HTTP 在线成功。需先以 `ml/.venv/Scripts/python.exe ml/server.py` 启动本机服务，再执行项目在线 ML 回归矩阵，才能取得真实 HTTP 证据；本用例只模拟该进程外依赖返回的收据，仍通过真实 IPC、服务、状态机和数据库完成闭环验证。
