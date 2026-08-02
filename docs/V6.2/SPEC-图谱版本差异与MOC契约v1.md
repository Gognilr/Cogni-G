# V6.2 W6 · 图谱版本差异与 MOC 契约 v1

## 1. 版本事实来源

W6 不恢复 V5 的独立 MOC 页面、`moc_requests` 或 `graph_snapshots` 事实中心。图谱版本锚来自 G3 已实现的 `artifact_versions(kind='GRAPH_REVISION', scope_key=process_code)`；内容由活图谱节点、边、端口和字段绑定的规范化投影计算。`configuration_change_sets` 只保存变更意图、前后快照、影响面和四眼状态。

历史任务、生产证据快照和决策收据必须保留其原始 `GRAPH_REVISION` UID。新版本发布只把同一工艺的旧 ACTIVE 工件标为 `SUPERSEDED`，不能改写旧工件内容，也不能把历史任务改指向最新版本。

## 2. 差异契约

`graph_version_moc.v1` 对节点、边和字段绑定分别按稳定键比较：

- 节点按 `node_id`；
- 边按 `edge_id`；
- 字段绑定按 `node_id|field_code|sort_order`。

每项只产生 `ADDED/REMOVED/CHANGED`，并输出 before/after、九项计数摘要和 `diff_sha256`。节点/边/绑定数组在哈希前按稳定键排序；内容哈希不受数据库返回顺序或 UI 选择顺序影响。跨工艺基线与候选直接阻断。

## 3. MOC 阶段与门禁

主进程从工件和活图谱重算候选，renderer 不能提交自报 `graph_sha256`、绿色状态或复核事实。复核顺序固定为：

1. process scope、revision ID 和内容哈希；
2. 物理/单位/量纲影响重检；
3. 规则/约束影响重检；
4. 模型覆盖、OOD 和特征影响重检；
5. 作者与独立复核人分离；
6. 外部 MOC 参考及状态；
7. 配置变更集的影响预览、批准和原子发布。

`DRAFT` 只能保存意图；技术门未完成返回 `REVIEW_REQUIRED`；门失败、跨工艺、哈希不一致、作者自审或外部 MOC 否决返回 `BLOCKED`。外部 MOC `PENDING` 时允许离线/影子状态 `SHADOW_ONLY`，但绝不允许可执行发布。全部重检通过、独立复核人不同且外部状态为 `APPROVED/NOT_REQUIRED`，才返回 `PUBLISHABLE`。

## 4. 发布与替代

`GRAPH_REVISION` 已纳入配置变更集的四眼域。草稿 after 必须携带 `process_code`、`revision_id`、规范化 graph content 和匹配的 `content_sha256`；apply 时重新校验基线漂移，在同一事务中注册新 GRAPH_REVISION、替代旧 ACTIVE、更新变更集状态和审计。任何注册/审计失败均回滚，不存在 auto-applied 静默旁路。

替代收据必须同时携带 candidate revision、`supersedes_revision_id` 和 `historical_task_reference`。W6 只提供只读差异/MOC 预览；实际发布入口仍是既有配置变更集页面。

## 5. 验收门

`TC62-MOC` 覆盖确定性差异、跨工艺阻断、三类重检缺失、作者≠复核人、外部 MOC 待定只影子、全门发布与历史引用保留；`TC62-MOC-DB` 覆盖 `GRAPH_REVISION` 配置变更集四眼发布和 SUPERSEDED 替代链。高危字段/账套/表达式规则直写必须在事务内 fail-closed。
