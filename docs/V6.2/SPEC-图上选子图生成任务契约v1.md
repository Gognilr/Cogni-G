# V6.2 W5 · 图上选子图生成任务契约 v1

## 1. 目的与边界

W5 把现有图谱工作面中的“选中子图”转换成一个可追溯的生产分析任务。它只复用既有 `productionBatchTaskService` 与 `process.importSubgraph`，不创建第二套任务表、第二套批次事实或控制通道。

服务端必须重新取得授权生产批次、图谱叠加、证据窗、问题锚点、字段分类和外发分级；renderer 提交的节点集合、质量等级、权限或“已通过”状态不是事实来源。创建请求必须再次在主进程通过同一预览门，预览哈希随任务上下文写入既有 `analysis_tasks.expert_note`。

## 2. 输入和身份

`graph_task_generation.v1` 的预览输入固定包含：

- 授权 `snapshot_id`、`node_ids`、一个问题锚点、`window_start/window_end`；
- 非空目标摘要和可选的必需字段编码；
- 服务端解析出的 process、节点、边、字段质量、字段分类、证据和外发级别。

图谱节点必须属于同一工艺、同一授权快照和同一时间窗；锚点必须属于选中子图；时间窗必须通过既有 replay/ACL 门。节点、字段、证据和外发分级按稳定顺序规范化，`preview_sha256` 由服务端计算。

## 3. 字段与外发漏斗

每个候选字段都输出 `classification`、`quality_grade`、`mapping_status`、`value_status`、`local_allowed`、`cloud_allowed` 和排除原因。分类遵循 `A/B/C/UNKNOWN`：

- `A`：可进入本地数值/规则包；
- `B`：仅在质量和映射门通过时进入本地分析；
- `C`：不得进入云端，仅可保留本地受控审计引用；
- `UNKNOWN`：缺分类或证据不完整，阻断任务生成。

漏斗同时给出 `local_count`、`cloud_count`、`task_count`、`unknown_count` 和 `blocked_count`。任何原始 historian 点、位号、路径或 renderer 自报外发资格都不能直接进入云端任务上下文。

## 4. 阻断条件

缺少目标、锚点、节点、工艺、证据、权限、时间窗、字段分类，跨工艺，证据窗逆序/过期，必需字段质量不足，`UNKNOWN` 分类或非本地可执行的输入，均返回 `BLOCKED`，不写任务。

创建阶段必须再次预览并比较哈希；预览失败、哈希失配、任务幂等复用时图上下文不一致，均 fail-closed。相同生产批次已存在不同责任人/执行人的任务时不得静默改派；已存在图上下文时不得静默替换 snapshot、时间窗或节点集合。

## 5. UI 与权限

运行/分析视图提供子图选择和“从选中子图生成任务”入口。入口只显示服务端返回的字段/质量/外发漏斗和阻断项；任务责任人、执行人仍通过服务端授权列表选择。执行创建使用主进程 `graph:createTaskFromSubgraph`，随后调用既有 `process.importSubgraph`，不允许 renderer 直写任务或调用平行 IPC。

## 6. 验收门

`TC62-GTASK` 至少覆盖：授权且完整输入成功；缺字段质量阻断并给出漏斗；跨工艺阻断；未授权、过期和逆序时间窗阻断；输入重排产生相同哈希；静态检查确认单一主进程入口、preload 暴露和既有任务导入链。专项测试不得把合成夹具当成现场收益或准确率证据。
