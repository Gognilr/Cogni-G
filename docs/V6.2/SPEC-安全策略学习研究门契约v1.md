# V6.2 O7 · 安全策略学习研究门契约 v1

## 1. 边界

O7 只审查 constrained policy / safe RL 的离线回放或影子研究资格。本版本不把策略学习交付为生产能力，不新增 DCS/MES/PLC 通道，不写设定值，不给 renderer 或模型自报安全资格。

## 2. 必需证据

| 类别 | 强制内容 | 缺失结果 |
|---|---|---|
| 环境 | 环境 ID/版本、状态转移哈希、确定性 seed、场景数、可复现和可回放标记、来源 | `NO_GO` |
| 安全边界 | 控制屏障 ID、不变集哈希、适用域/范围、越界动作（中止/回退/仅影子）、来源 | `NO_GO` 或结构化阻断 |
| 执行边界 | `shadow_only=true`、直控写入为 false、控制通道为空、超时和回退计划 | 直控/通道/生产请求为 `BLOCKED`，其余为 `NO_GO` |
| 复核 | 作者、独立复核人、显式非空且可解析的复核时间、证据引用；作者不得兼任复核人 | `NO_GO` |

## 3. 结果

- `GO_SHADOW_RESEARCH`：仅表示可以在可复现环境中继续离线/影子研究。
- `NO_GO`：证据不完整、复核拒绝或回退/回放不满足，不能进入影子执行。
- `BLOCKED`：出现直控写入、控制通道、生产交付请求或缺少影子边界，必须 fail-closed。
- 无论结果如何，`production_delivery` 固定为 `FORBIDDEN`；结果不包含控制量、设定值或执行令牌。
- 运行时缺失或类型错误的直控标记、控制通道或生产交付标记不得按安全默认放行；服务返回 `NO_GO` 或结构化 `BLOCKED`。`production_delivery_requested` 必须显式为布尔 `false` 才能进入 `GO_SHADOW_RESEARCH`。

O7 的专项测试使用合成 gate fixture，只验证安全边界和稳定哈希，不能替代安全负责人签字或真实现场环境审查。`TEST_CLOSURE_COMPLETE` 可在隔离测试库中验证 O6→O7 联合链路并将任务状态收口为 `✅`；O7 运行时仍只能得到 `GO_SHADOW_RESEARCH`，`production_delivery` 固定为 `FORBIDDEN`，不构成生产交付批准。
