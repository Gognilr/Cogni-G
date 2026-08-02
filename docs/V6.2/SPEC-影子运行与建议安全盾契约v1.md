# V6.2 O5 · 影子运行与建议安全盾契约 v1

## 1. 安全边界

O5 是服务端派生的显示许可，不是控制许可。所有候选先以只读影子方式运行；任何 DCS/MES、设定值、执行、执行器或推荐写入通道都会使影子收据 `BLOCKED`。安全盾始终输出 `direct_control_allowed=false` 且 `control_write_channels=[]`。

renderer 不能提交“已通过”“QUALIFIED”或执行许可作为事实。影子收据和门禁事实必须由主进程/服务端产生，收据哈希、候选信封哈希和作用域必须一致；渲染层来源、篡改正文和哈希失配均 fail-closed。

## 2. 固定门顺序

`SafetyShieldService` 固定检查以下门：

1. `SHADOW_READ_ONLY`；
2. `CANDIDATE_ADMISSION`（O2）；
3. `ROBUST_STRATEGY`（O3）；
4. `STRESS_TEST`（O4）；
5. `RULE_CHECK`；
6. `MECHANISM_CHECK`；
7. `PERMISSION`（作用域与 capability 均需验证）；
8. `UNCERTAINTY`（只把 `PREDICT` 视为通过，`DEGRADED/CHECK_ONLY` 只可条件运行，`ABSTAIN` 阻断）；
9. `HUMAN_APPROVAL`（批准者不得等于作者，必须有 decision/proof 引用）；
10. `ACTION_PACKAGE`（观察期、监测字段、停止条件、回退条件和责任人齐全）。

## 3. 显示状态

- `SHADOW_ONLY`：技术门尚未全通过，只能查看影子结果；
- `REVIEW_REQUIRED`：技术门通过但人工批准或动作包仍待补齐；
- `EXECUTABLE_SUGGESTION`：所有门通过，可显示为“可执行建议”，但仍不开放任何控制写入；
- `BLOCKED`：任一硬门失败、影子非只读、越权、UQ 拒答、O3/O4 放弃或证据失配。

只有 `EXECUTABLE_SUGGESTION` 同时满足 `can_display_executable=true`、观察期和回退条件时才允许执行级展示。任何状态都不代表自动执行或 DCS/MES 写入许可。

## 4. 稳定性与复演

- 契约名：`recommendation_safety_shield.v1`；影子与安全盾结果分别带 canonical hash；
- 输入门结果按固定顺序输出，原因码排序且不含当前时间；
- C6 `decision_receipt.v1` 可引用影子收据、安全盾结果、O2/O3/O4 处理和人工决策；O5 不新建平行事实快照；
- `assertExecutable()` 在状态、写通道、观察期或回退条件不满足时抛出稳定错误，不通过 UI 颜色或 renderer 自报放行。
