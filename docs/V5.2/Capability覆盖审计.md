# Capability / 授权覆盖审计（V5.2 I3）· 2026-07-10

> 承接 [IPC边界审计.md](IPC边界审计.md)（I1）。I1 的「写候选 153 未见硬门」是**启发式**——只识别 handler **内联**出现的 `admin/capability/license` 字面量，既不计全局登录闸、不计行级归属，也漏掉经 helper 封装的 capability/license 校验。本文件做**逐项人工复核**，区分「UI 显隐」与「硬安全边界」，并落地首刀修复 + 回归。
> 结论均附 `file:line` 可 grep 复核。

---

## 一、真实授权模型：五层纵深防御

写 IPC 的防线不止 I1 统计的三类字面量，实为五层（自外向内）：

| 层 | 机制 | 落点 | 覆盖 |
|----|------|------|------|
| L1 全局登录闸 | `withAuthGate` 注册期临时包裹 `ipcMain.handle`，非白名单通道未登录直接返回 `UNAUTHORIZED` | [ipc-auth-gate.ts:39](../../src/main/ipc-auth-gate.ts) | **除 `auth:`/`window:`/`setting:` 前缀 + `sandbox:getStatus`/`orchestrator:getStatus` 外全部 handler** |
| L2 行级归属 | `ctx.assertTaskAccess(taskId)`：admin 放行，operator 仅本人任务，无主任务 fail-closed | [ipc-context.ts:169](../../src/main/ipc-context.ts) | 任务域写（process/task/historian 等） |
| L3 管理员门 | `ctx.requireAdmin()` | [ipc-context.ts:161](../../src/main/ipc-context.ts) | 用户管理、行业包、协作包、graph.reset、demo、prompt 领域块…… |
| L4 Capability Token | 密码二次验证一次性/会话级令牌，`HIGH_RISK_OPS` 白名单 | [ipc-capabilities.ts:59](../../src/main/ipc-capabilities.ts) | task:delete、backup:restore、desensitization:restore、graph.edit、*.edit…… |
| L5 License Feature | `licenseService.requireFeature` / `requireFeatureIfLicensed` | 各 handler / helper | ml.train、cognigraph.edit、doe、scaleup、pack.import…… |

> **I1 的 153 因此严重高估**：`graph:addNode` 等在 I1「无硬门」表里，实则经 helper `requireGraphEdit()` 同时挂 L5(cognigraph.edit) + L4(graph.edit)（[graph.ts:19](../../src/main/ipc/graph.ts)）；`process:save*` 全部经 L2 `assertTaskAccess`（[process.ts:22](../../src/main/ipc/process.ts)）。

---

## 二、I1「153 无硬门」重分类

| 类别 | 代表通道 | 实际防线 | 结论 |
|------|----------|----------|------|
| 经 helper 的 L4+L5（启发式漏计） | `graph:addNode/updateNode/deleteNode/addEdge/...`、`dict:upsertField`、`graph:bindMetric` | `requireGraphEdit()`=cognigraph.edit + graph.edit token | 误报，已达标 |
| L2 行级归属 | `process:save*`、`process:delete*`、`task:*`、`historian:createViolationTask` | `assertTaskAccess` | 误报，已达标 |
| L4 会话级 token | `event.edit`/`econ.edit`/`scaleup.edit`/`doe.edit`/`sop.edit`/`hazop.edit`/`moc.edit`/`trace.edit`/`historian.import` 各写 | helper 内 `verify(token, op, {reusable})` | 误报，已达标 |
| L3 管理员 | `auth:createUser/...`、`pack:import`、`collab:commitImport`、`graph:resetToBuiltin`、`demo:clear`、prompt 领域块 | `requireAdmin` | 误报，已达标 |
| **仅 L1 登录基线（真缺口）** | 见 §三 | 无 L2/L3/L4/L5 | **本次修复对象** |
| 刻意 L1（操作员工作流，非缺口） | 见 §四 | `requireAuth` 有意为之 | 锁定设计，勿升级 |

---

## 三、真缺口与首刀修复（本次落地）

### 3.1 发现：审计中心 / 字段分级「安全边界配置写」仅登录基线

`src/main/ipc/audit.ts` 的一组写 handler 修改的是**数据外发边界与安全约束本身**，却只有 L1 登录基线——任何 operator 账户（或渲染层 XSS 在 operator 会话内直调 IPC）即可：

- 把 C 类（机密、永不出境）字段改判为 A → **放行机密数据外发**（`field:setClassification`，`external_send_allowed` 在 field_classification 表，见 CLAUDE.md 规则 #8 / 表清单）；
- 禁用某字段分级行 → CLAUDE.md 铁律「禁用 C 类行 = 放行外发」（`field:toggleClassificationEnabled`）；
- 直接置 `allowExternalSend=true`（`audit:upsertRuleForField`）；
- 削弱/改写脱敏规则与策略模板（`audit:create/updateDesensitizationRule`、`create/updateStrategyTemplate`、`activate/deactivateTemplateForTaskType`）；
- 改物理极值（规则引擎拦截阈值，安全约束）（`industrialLimits:upsert/delete/setEnabled`）；
- 篡改 DP 隐私预算（`audit:setDpBudgetLimit/resetDpBudgetToday`）。

**这是 I1 风险 #2（License/边界可能仅 UI 显隐，破解渲染层即绕过）在"角色边界"上的实例**：renderer 已把审计中心/字段分级/系统设置等配置页对 operator 硬隐藏（`OPERATOR_VISIBLE_PAGES` 白名单不含，[app.js:1235](../../src/renderer/app.js)），且该处注释明确「真正的写操作安全边界仍由主进程 IPC（Capability Token / requireAdmin / operator fail-closed）把关」——但服务层缺 `requireAdmin`。

### 3.2 修复：18 个 handler 补 `requireAdmin` 硬门

`audit.ts` 内下列通道加 L3 门（[audit.ts](../../src/main/ipc/audit.ts)），`activate/deactivateTemplateForTaskType` 从 `requireAuth` 升级为 `requireAdmin`：

```
audit:createDesensitizationRule   audit:updateDesensitizationRule   audit:upsertRuleForField
audit:createStrategyTemplate      audit:updateStrategyTemplate
audit:activateTemplateForTaskType audit:deactivateTemplateForTaskType
audit:setDpBudgetLimit            audit:resetDpBudgetToday
field:setClassification           field:batchSet                    field:markEconomicConfidential
field:deleteClassification        field:toggleClassificationEnabled field:importSafetyCsv
industrialLimits:upsert           industrialLimits:delete           industrialLimits:setEnabled
```

**零合法用户行为变化**：这些页面 UI 已 admin-only，admin 调用 `requireAdmin` 直接通过；operator 从不经这些页面。修复只是把「UI 显隐」补成「服务层硬边界」，堵住破解 UI/XSS 旁路。返回风格沿用既有 `try{ctx.requireAdmin()}catch(e){return ipcErr('UNAUTHORIZED',...)}`（模板激活两项保留既有 throw 语义，最小改动）。

> `audit:deleteDesensitizationRule` 未加 L3——它已有 L4 capability token（密码二次验证，[audit.ts](../../src/main/ipc/audit.ts) `consume 'audit:deleteDesensitizationRule'`），属已硬门项；本次不叠加，避免动可用的强门路径（登记：capability 门是"密码级"而非"角色级"，如需角色收紧可后续统一）。

---

## 四、刻意的操作员工作流（非缺口，已锁定）

以下写 IPC **有意**停在 L1/`requireAuth`，是操作员日常闭环，**不得升级为 admin**（升级会破坏 operator 分析链）：

| 通道 | 语义 | 证据 |
|------|------|------|
| `outbound:approve` / `outbound:reject` | 操作员批准/拒绝本次外发（独立审批机制，非 admin） | [phase8.ts:97](../../src/main/ipc/phase8.ts) 注释「操作员批准外发」 |
| `routing:setConfig` | 三模式路由配置（cloud/local/hybrid） | [phase8.ts:43](../../src/main/ipc/phase8.ts) |
| `model:callExternalModel` / `model:enqueue` | 外发大模型调用——已由 L4 capability token + L1 + 限流 + 窗口来源校验多重把关 | [model.ts:32](../../src/main/ipc/model.ts) |
| `desensitization:confirmOutboundFields` | 任务级出站字段确认（分析流程内） | [audit.ts](../../src/main/ipc/audit.ts) |

> SMI3-3 用编译产物断言 `outbound:approve/reject` 保持 `requireAuth` 且不含 `requireAdmin`，锁定该设计决策防被后人"顺手改坏"。

---

## 五、残余候选（排序，建议后续刀，未在本次修改）

按「安全影响 × 与合法工作流冲突度」排序，供 I3 后续/C 波次接手：

| # | 通道 | 风险 | 状态 | 说明 |
|---|------|------|------|------|
| 1 | `ml:setPythonPath`（[ml.ts:1100](../../src/main/ipc/ml.ts)） | 设置 Python 可执行路径 → 下次 ML 启动 spawn 该 exe（任意代码执行面） | **✅ 已补 requireAdmin**（第二刀） | ML 监控/系统设置页 admin-only；原有绝对路径/标准命令校验保留，叠加角色硬门 |
| 2 | `model:setConfig/saveProvider/deleteProvider/setDefaultProvider/resetProviders/upsertConfig/deleteConfig`（[model.ts:23](../../src/main/ipc/model.ts)） | 改 AI Provider 端点/密钥 → 外发重定向/凭据面 | **✅ 已补 requireAdmin**（第二刀） | 模型配置页 admin-only；`model:callExternalModel`/`enqueue` 保持操作员级（L4 token 把关），SMI3-4 断言不得误升 admin |
| 3 | `cycle:start/update/delete/resetHealthBaseline`（[cycles.ts:91](../../src/main/ipc/cycles.ts)） | 设备周期/健康基线写，牵动 graph | 待评估 | 业务语义先厘清（应挂 graph.edit token 还是 assertTaskAccess）再定门，非本波次 |
| 4 | `golden-batch:pin/unpin`（[golden-batch.ts:33](../../src/main/ipc/golden-batch.ts)） | 黄金批次标记（业务派生数据，非安全边界） | 已评估，保持 L1 | 经济中心 operator 可见，非外发/安全边界，登录基线足够 |

> **第一刀**（audit.ts 18 handler）+ **第二刀**（model.ts 7 + ml:setPythonPath）合计闭合了"外发/安全约束/egress/任意-exe"四类角色缺口；两刀均单文件簇、带 SMI3 回归、零合法用户行为变化。残余 #3/#4 非安全边界或需先厘清业务语义，登记待后续。

---

## 六、测试与验证

- 新增回归段 `test/run-tests.js` **SMI3**（4 项）：
  - I3-1：编译产物 `dist/main/ipc/audit.js` 中 18 个安全边界配置写 handler 体均含 `requireAdmin`（防被摘）；
  - I3-2：`requireAdmin` 语义——未登录/operator 抛、admin 放行（`createIpcContext`+`setCurrentUser`）；
  - I3-3：锁定 `outbound:approve/reject` 保持操作员级 `requireAuth`、不含 `requireAdmin`；
  - I3-4：残余收口——`model:*` 7 个配置写 + `ml:setPythonPath` 含 `requireAdmin`，且 `model:callExternalModel` 保持操作员级。
- 验证：`npm run verify` 全绿（tsc 0 / 测试 **670·0·17** / i18n 0 缺失 / design-lint 增量门未上升，exit 0）。
