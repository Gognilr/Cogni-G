# V6.2 H3 · 拓扑感知时空 Challenger 契约 v1

## 1. 范围

H3 本轮交付的是可验证的拓扑—时序 Challenger 回放安全门，入口为 `TopologyTemporalChallengerService.replay()`，契约为 `topology_temporal_challenger.v1`。它把同一不可变快照中的图谱 revision、节点/测点语义、历史观测、拓扑路径和 Champion/Challenger 成对结果绑定成可重放收据。

本轮不宣称训练出 GNN、证明准确率提升或形成生产收益。预测值由调用方/测试夹具提供，H3 负责验证输入完整性、拓扑路径、时间因果顺序、对照指标和运行隔离；训练、资格晋级和回退仍分别由模型训练/验证链与 H6 处理。

实现文件：

- [`topology-temporal-challenger.ts`](../../src/shared/contracts/topology-temporal-challenger.ts)：输入、结果、哈希和 H6 handoff 类型；
- [`topology-temporal-challenger-service.ts`](../../src/services/topology-temporal-challenger-service.ts)：纯 TypeScript、无数据库/IPC/写入的回放门；
- [`v62-h3-topology.js`](../../test/v62-h3-topology.js)：基于隔离种子的专项反例门。

## 2. 输入与完整性

每次回放必须携带：

1. `contract` 如提供必须严格等于 `topology_temporal_challenger.v1`；缺省仅为兼容旧调用，传入其他版本返回 `H3_CONTRACT_INVALID`；
2. `snapshot.snapshot_id`、`source`、`GRAPH_REVISION`、`graph_sha256`、`feature_schema_sha256` 和 `snapshot_sha256`；快照必须 `immutable=true`、`replayable=true`，来源标签也必须纳入快照 hash；
3. 稳定且唯一的节点、边、测点字段和观测 ID；节点与边必须属于同一 `process_code`/`graph_revision`，观测质量和反馈边标记必须显式提供，不以缺省值冒充有效语义；
4. 每个对照的 `cutoff_at`、`actual_at`、Champion 预测、Challenger 预测、预测区间、实际值、延迟、失败标记和约束标记；
5. `topology_path.node_ids` 与 `edge_ids`，边方向和顺序必须逐段匹配，目标节点必须是路径末端；
6. `resource_budget` 与 `execution.timeout_ms`，避免无界图/时序回放拖垮主响应。

图拓扑、字段语义和快照内容分别通过 `sha256:<64 位小写十六进制>` 引用并重算校验。任何 hash、节点/字段绑定、路径方向或对象结构不一致均 fail-closed 抛出稳定错误码。

## 3. 时态与对照门

- 每条特征观测的 `observed_at` 必须早于或等于该对照的 `cutoff_at`；cutoff 之后的点返回 `H3_FUTURE_FEATURE_LEAKAGE`；
- `actual_at` 必须晚于 `cutoff_at`；非 `VALID` 质量观测不能作为 Challenger 特征；
- 所有对照必须引用同一个 `snapshot_id`，结果固定声明 `h6_handoff.same_snapshot=true`；
- 服务计算 Champion/Challenger MAE、回归比、区间覆盖率、平均/P95 延迟、失败/超时和约束违例计数；
- 结果收据原样保留规范化后的 `paired_records`（预测、区间、实际值、延迟、失败、约束、特征引用和拓扑路径），并保留 `resource_usage` 与预算，不能只返回一个不可审计的总分；
- 预测区间下界不得大于上界，NaN/Infinity、负延迟和非法时间均拒绝进入回放。

`SHADOW_READY` 只表示回放与隔离门通过，不表示 Challenger 胜出；回归比、区间和工程约束证据交给 H6 的资格门继续判断。

## 4. 运行边界与状态

H3 的 `production_delivery` 永远为 `FORBIDDEN`，并且结果固定携带：

- `shadow_only=true`；
- `recommendation_writes=0`、`direct_control_writes=false`；
- `auto_promotion=false`、`promotion_eligible=false`。

| 状态 | 含义 |
|---|---|
| `SHADOW_READY` | 同快照回放、拓扑/时态/hash/资源和隔离门均通过；不等同于晋级资格。 |
| `HOLD` | 回放完成但出现工程约束违例等需要 H6/人工复核的证据。 |
| `CIRCUIT_OPEN` | 任一对照失败或超过 timeout，影子链熔断，不拖垮 Champion。 |
| `BLOCKED` | 生产交付、控制通道、recommendation 写入或资源预算等硬边界被触发。 |

H3 不接收或生成 DCS/MES/PLC 设定值，不写 `recommendations`，不写数据库，不新增自动切换路径。任何晋级必须在 H6 完成预注册 batch/time/OOD/极端工况/工程容差门，并经过独立审批；H3 本身不能完成晋级。

## 5. 复现命令与种子边界

专项门使用 `test/fixtures/v62-field-evidence-demo.json` 中的 `needle_coke` 虚构批次和实际内置拓扑编码，只在编译后的纯服务上运行：

```powershell
npm run test:v62-h3-topology
```

该命令只执行 TypeScript 编译和 H3 反例门，不连接生产数据库。现场种子仍统一标记为 `SYNTHETIC_DEMO_NOT_REAL_PRODUCTION`，清库规则和 O6/O7/V7/V8 的现场状态不因 H3 代码门改变。
