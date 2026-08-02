# V6.2 O1 约束编译器契约 v1

## 目的

`ConstraintCompilerService` 是 What-if、反算、GPBO 和策略点的唯一约束投影入口。renderer 只能提交工艺、任务和操作类型，不能提交或覆盖边界；主进程从当前数据库事实源编译 `constraint_set.v2`，并返回可审计的 `content_sha256`。

## 事实源与优先级

编译器按以下顺序读取并合并事实：

1. `field_dictionary`：字段范围、单位/量纲、MV 白名单、步长和单调性。
2. 启用的 `industrial_limits`：物理极值，始终作为硬约束与字段范围求交集。
3. `cp_graph_nodes.physical_constraints_json`：设备工作区和设备级联锁/物理边界。
4. `constraint_rules`、`expression_rules`、`mechanism_correlations`：规则 AST/机理域；硬规则解析失败即阻断。
5. `reconciliation_models` v2：已激活/批准的物料或能量衡算模型；只有 `require_balance=true` 时缺失模型才阻断。
6. `analysis_tasks` 与 `operation_cycles`：显式任务周期、阶段和运行模式。
7. OOD/最小证据门：由调用方传入已验证证据，不接受 renderer 自报预测可信。

所有查询按 `process_code = ? OR process_code IS NULL` 隔离工艺；跨工艺字段、规则和图谱节点不会进入当前约束集。

## 输出

输出包括：

- `constraints[]`：约束种类、硬/软属性、来源、范围、表达式和阻断原因；
- `mv_whitelist` 与 `current_values`；
- `adapters.what_if`、`adapters.reverse_inference`、`adapters.gpbo`、`adapters.strategy_point`；
- `status=READY|DEGRADED|BLOCKED`、`failure_codes`、`warning_codes` 和确定性哈希。

同一事实集仅改变输入排列顺序时，约束集哈希必须保持不变。候选评价会重新检查 MV 白名单、边界、步长基线、表达式和单调性；无法求值视为拒绝，不回退到历史统计区间。

## Fail-closed 规则

以下情况禁止产生候选：缺失硬安全限、范围交集为空、无明确 MV 白名单、MV 无有效边界/单位/量纲、非法硬表达式或机理域、缺失要求的周期/模式、缺失要求的衡算模型、OOD/最小证据未通过、候选超过步长或包含非 MV 字段。

## IPC 与消费

主进程 Graph 命名空间提供 `graph:compileConstraints`，执行登录、工艺作用域和任务读取 ACL。`ml:suggestSampling` 的 GPBO/采样路径已消费 O1 编译的 bounds、工业极值、步长、硬机理约束和哈希；反算/策略点使用同一 `ConstraintSet` 的对应 adapter，候选准入由 O2 继续收口。

## 门禁

`test:v62-o1-constraints` 覆盖：入口存在、工业极值与设备工作区求交、确定性哈希、MV/步长反例、缺安全限/冲突/非法表达式阻断、DB 工艺隔离。O1 完成还需通过构建、IPC 合同、新 handler、文档真值和 `git diff --check`。
