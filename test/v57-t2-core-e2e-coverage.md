# V5.7 T2 核心闭环 E2E 覆盖说明

执行入口：`npx electron test/v57-t2-core-e2e.js`。

该测试使用临时 SQLite、真实 `ipc-context` 登录会话和真实 IPC handler 注册；通过检查 `preload.ts` 的公开通道，拒绝以 Repository 直调充当端到端证据。

> V6.0 Q3/Q5 更新：DOE/实验设计中心退役后，原第 3–5 步（`doe:*` 因子写入、`experiment:*` 实验→训练作业链）已整体移除；M3 模型发布链改由直接构造的通用训练证据（`model_training_runs`，validated + 真收据）驱动，核心三轨闭环与模型发布闭环仍完整跑通。

覆盖链路：

1. `task:create`（会话归属）→ `rule:checkMLOutput`；
2. 推荐分析输出夹具 → `recommendation:decide` → `workflow:submitExecutionFeedback` 的事务、审计与反馈落库；
3. 直接构造通用训练证据（`model_training_candidates` + `model_training_runs`，status=validated）→ `modelRegistry:registerCandidate/validate/approve/activate` 验证真实收据、证据哈希版本、管理员权限、单次 capability、唯一 active 规则与审计。

边界：该离线回归不会伪造 HTTP 在线成功。训练证据以直接 SQL 夹具构造（等价于 M2 真实收据的最终落库形态）；模型注册边界（`model-registry-service.verifyRun`）仍对数据集 Hash、训练收据与制品路径逐项重核，通过真实 IPC、服务、状态机和数据库完成闭环验证。
