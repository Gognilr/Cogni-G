# P2-1 IPC 双轨收敛 · 冷接手提示词

> ## ⚠ 2026-07-18 更新：A / B / C 三步均已完工，本战线主体已收官
>
> | 步骤 | 状态 | 产出 |
> |---|---|---|
> | A 增量门 | ✅ | `scripts/ipc-new-handler-gate.js` + `ipc-handler-baseline.json`（602 冻结），已入 `npm run verify` |
> | B 域 manifest | ✅ | `docs/交付文档/IPC接口域清单.md`（602 行逐 handler，`npm run ipc:reference` 生成，勿手改） |
> | C 未消费入口评审 | ✅ | `docs/交付文档/IPC未消费入口评审结论.md`（101 条分桶，**结论：无一条可删**） |
>
> **剩余开放项只有两条，且都不属 P2-1**（属数据写入正确性，建议独立立项）：
> 1. 🔴 `process:saveTaskDataAtomic` 渲染层零调用 + 零测试覆盖——这是一个**后端做完、前端从未接续**的事务保护修复（见 C 结论文档 D 桶）
> 2. 🔴 历史库回填 N 次独立事务且吞异常，把写库失败伪装成「历史库无数据」
>
> **未决策项**：schema 覆盖率仅 0.8%（602 个 handler 里只有 5 个走 `parseIpcInput`/`executePolicy`，集中在 `doe.ts`/`scaleup.ts`），而增量门规则②要求所有新 handler 都过 schema。是维持严格、还是降级为警告、还是先补样板，待老板拍板；当前**维持严格**。
>
> 以下正文为原始接手提示词，保留供理解背景与地雷；**施工前先看上表，勿重做已完工步骤**。

> 生成于 2026-07-18（P1-4 事件委托战线收官当日，CSP `unsafe-inline` 已摘除）。
> **数字会漂，开工前务必用下方「状态自检」重新核对，勿直接引用本文数字施工。**
> 用法：新开会话时把「── 提示词正文 ──」以下整段贴入。

## 状态自检（开工第一件事，30 秒）

```bash
npm run ipc:contract      # 活口径：preload/handler/renderer 数 + 未消费入口数
npm run ipc:reference     # 生成接口参考（确认生成器可用）
node test/v57-w1-w2-ipc-contract.js
npm run test:v57-a1-ipc-dto-contract
```

---

## ── 提示词正文（以下整段可复制）──

接手工智策（E:\GitHub\Cogni-G）**P2-1「IPC 表面规模大且返回契约双轨」**战线。先读 CLAUDE.md，再读下面状态源，再开工。

### 🔴 头号认知（先读懂，否则会做成一场灾难性重构）

**P2-1 不是把 602 个存量 handler 全部改成 `IpcResult`。**
`src/main/ipc-result.ts` 文件头明确定调：

> 「仅新增/改动的 IPC handler 采用此格式，**存量 handler 保持不变（零回归风险）**」

所以本战线的正确目标是**三件事**（见交付文档 §P2-1 建议）：
1. **锁死增量**——新增/改动的 IPC 接口只允许 `IpcResult + messageCode + schema`，用**门禁**强制，而不是靠自觉；
2. **按业务域生成 manifest**——让 600+ 接口可被检索/评审，而不是散在 42 个模块里；
3. **评审未消费入口**（当前 101 个 preload 暴露但渲染端不消费）——逐个分类：报告专用 / 外部调用（CDP 网关等）/ 可移除。

**把存量 602 个 handler 批量改返回格式 = 直接违背设计定调、且必然引发大面积回归。禁止这么做。**
若你认为某个存量 handler 确需改造，只在**恰好要动它的业务需求**里顺带改，并单独验证其全部调用点。

### 当前基线（2026-07-18 实测；改动均未提交，老板自己手动推 git，你不要提交）

```
npm run ipc:contract →
  renderer 504 methods / 848 calls; preload 605; handlers 602
  backend-only exceptions 1; exposed without renderer 101 (report-only)
  PASS
```
- `src/main/ipc/` 共 **42 个模块**，其中 **39 个已在用** `ipcOk/ipcErr`（新轨已渗透大半，但同一模块内新旧混用）
- `npm run verify` 全绿（exit 0），回归 **891/0/17**（跳过均为 ml_server 离线）
- ⚠ **交付文档 §P2-1 正文的数字是旧的**（写的 604/601/501/845/103），以 `npm run ipc:contract` 活口径为准

### 必读状态源（勿凭记忆施工）

1. `docs/交付文档/问题清单与改进建议-源码分析版.md` **§P2-1**（约 line 129-133）——问题定义与三条建议原文
2. `src/main/ipc-result.ts` ——`IpcOk` / `IpcErrResult` / `IpcResult<T>` + `ipcOk()` / `ipcErr()` 工厂。
   注意 **`messageCode` 已内建**（默认等于 errorCode，供渲染层本地化；`errorMsg` 仅留中文兼容与诊断，**不得**当英文界面展示契约）
3. `src/main/ipc-policy.ts` ——`parseIpcInput(schema, value)`（Zod），失败返回 `SCHEMA_VALIDATION_FAILED`；这是「schema」那一半的现成地基
4. `src/main/ipc-capability-guard.ts` ——高危写操作的 Capability Token 闸（`ipcErr` + `IPC_ERROR_CODES`）
5. **`src/main/preload.ts` 是命名空间的唯一事实源**（CLAUDE.md 明写；速查表非全集）

### 现成基建（别重造）

| 资产 | 作用 |
|------|------|
| `scripts/ipc-contract-check.js` | renderer→preload→invoke→handle 全链路契约门。导出 `CRITICAL_RENDERER_CONTRACTS` / `analyzeProject()` 供复用。后端专用通道需**具名+带日期的例外登记**；暴露未消费仅**报告**，只有列入 critical 的用户流程无消费才失败 |
| `scripts/ipc-reference-gen.js` | `npm run ipc:reference` 接口参考生成器（manifest 的现成起点，**优先扩它而不是新写**） |
| `test/v57-w1-w2-ipc-contract.js` | 已入 verify 的 IPC 契约回归 |
| `test/v57-a1-ipc-dto-contract.js` | 关键闭环 DTO/错误契约门，已锁 8 个 critical API（workflow.submitExecutionFeedback、experiment.startTrainingJob/syncTrainingJob、modelRegistry.registerCandidate/validate/approve/activate/rollback） |

### 建议切法（按风险从低到高，可只做前两步就收工）

- **A. 增量门（最高性价比、零回归）——已于 2026-07-18 完工（Sonnet 5）**：写一个「新增 handler 必须合规」的门禁——比较当前 `ipcMain.handle` 清单与一份**冻结基线**，**新出现**的 channel 必须满足 ①返回 `ipcOk/ipcErr` ②入参过 `parseIpcInput` ③失败带 `messageCode`。存量一律豁免（照抄 `inline-handler-census.js` 的「只降不升 / 按基线冻结」范式，那套在 P1-4 十批迁移里被验证有效）。落地：`scripts/ipc-new-handler-gate.js` + `scripts/ipc-handler-baseline.json`（冻结 602 个 channel），已入 `npm run verify`。四段变异检验记录见 `docs/V3.0/待测试追踪表.md` 「2026-07-18 P2-1 步骤 A」条目。
- **B. 域 manifest**：扩 `ipc-reference-gen.js`，按业务域（task/process/ml/graph/econ/scaleup/audit/…）输出 handler × preload × renderer 消费方 × 返回轨（新/旧）× 是否有 schema 的表，落到 `docs/` 供评审。**先只读不改代码。**
- **C. 101 个未消费入口评审**：用 B 的 manifest 产出分类表（报告专用 / 外部调用如 CdpGateway / 疑似可移除）。**评审产出结论文档即可，删接口是另一件事**——删除前必须逐个确认无 CDP/离线网关/测试/文档引用，且**分批删、每批过 verify**。

### 🔴 地雷（血的教训，逐条守）

1. **禁止任何 git 写操作**（`stash` / `reset` / `checkout --` / `clean` / `commit`）。仓库常有未提交改动，老板会自己手动提交。判断「失败是否与我有关」只能用只读手段（`npm run ipc:contract` / `node --check` / 只看自己改的文件）。
2. **每加一条守卫/断言必做变异检验**——注入该守卫应拦的错误，确认转红。P1-4 战线的守卫**前两版都是恒绿假货**，全靠变异检验抓出。新写的增量门尤其要验：伪造一个不合规的新 handler → 必须 exit 1。
3. **别信「报告-only」的绿**：`ipc-contract-check.js` 对「暴露未消费」只报告不失败。你若把它改成硬失败，101 个会当场变红——**这是评审任务不是清零任务**，不要为了绿而删接口。
4. **`errorMsg` 不是展示契约**：渲染层本地化走 `messageCode`。改错误返回时别把中文 `errorMsg` 当界面文案来源。
5. **三值表列名各异**（`actual_value` / `value_number` / `actual_value_number`），勿复用他处取值函数。
6. **消费 `EconCalcResult` 必须处理 `status`**；降级值禁用 0 / 基线伪装，须 null + reason。
7. **i18n 即时翻译**（CLAUDE.md 规则 #9）：新增 UI 文案当场 `t('中文')` + 同步 `en.js`；禁用 `\n` 作 key。
8. **写 IPC 必鉴权**：graph/dict/econ/scaleup 等写操作必须传递并校验 Capability Token。

### 完工标准

```bash
npm run verify          # exit 0（tsc + 回归全绿 + i18n + design-lint + 各契约门）
npm run ipc:contract    # PASS，且数字变化能解释
```
- 新增门禁必须**入 `verify`**（改 package.json 的 verify 链），否则形同虚设
- 新增门禁必须附**变异检验记录**（注入什么、如何转红）
- 若改了 `ipc-contract-check.js`，`test/v57-a1-ipc-dto-contract.js` 复用了它的导出，须同步确认不破
- 收尾登记（份内事，别问）：`docs/V3.0/待测试追踪表.md` 追加本批记录 + `docs/交付文档/问题清单与改进建议-源码分析版.md` §P2-1 追加进度 + 更新本提示词的数字/剩余项
- **老板自己手动推 git，你不要 commit**

### 其他战线剩余（非 P2-1，供参考）

- **P1-4 事件委托：已于 2026-07-18 全线收官**（1289 → 0，31 文件，CSP `script-src` 已摘 `'unsafe-inline'`）。遗留小尾巴：`scripts/inline-handler-census.js` 文件头注释仍写「届时本门可改为硬断言 total===0」——当前是「按基线只降不升 + 基线已为 0」，效果等价（新增内联即 exit 1），要不要改成显式硬断言由老板定。
- **P2-2** 渲染层大文件拆分（process-graph 6.3K / ml-monitor 4.9K / task-data-editor 4.5K，按 api/state/view 拆，**禁引 React/Vue/Angular**）
- **P2-5** 三值表统一 numeric_value DTO adapter（`economic-calc-service` 已有等价读取，全量收敛风险高价值有限，暂缓）
- 补测欠账：**GX-1**（审计 PDF 导出，涉写盘）、**GX-6**（需 ml_server 在线，`ml/.venv/Scripts/python.exe ml/server.py` 可本机起）
- `callOpenAICompatible` 真实 HTTPS 出站无自动化覆盖（HTTPS-only 守卫、2 MiB 上限、超时/abort），需本地 TLS mock，独立立项
- **P1-4 积压的人工验证 20 页**仍未实机点（见 `docs/V3.0/待测试追踪表.md`），与 P2-1 无关但别忘
