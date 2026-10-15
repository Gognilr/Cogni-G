# OBS-C2 定向收据与旧夹具差异整理（2026-10-11）

本记录只整理已有日志与工作区差异；没有运行测试、没有读取用户配置或 Key、没有修改仓库。未据此判断架构或最终放行。

## Focused final 46

收据：`E:\CogniG-scratch\obs-c2-20261011\focused-final-46.log`，对应 `.exit` 内容为 `0`。日志命令为 `npm run test:v68-obs-c2`，串行调用 7 个测试入口。各组日志内 summary：

| 顺序 | 门/日志摘要 | 通过 | 失败 |
|---|---|---:|---:|
| 1 | `test/v68-obs-renderer-choices.js`（OBS-9、OBS-5） | 11 | 0 |
| 2 | `test/v68-model-queue-state.js`（队列状态/OBS-5） | 4 | 0 |
| 3 | `test/v68-graph-two-stage-contract.js` | 6 | 0 |
| 4 | `test/v68-obs-rule-scope.js`（OBS-8） | 10 | 0 |
| 5 | `test/v68-obs-engine-counts.js`（OBS-6） | 7 | 0 |
| 6 | `test/v68-model-queue-database.js` | 4 | 0 |
| 7 | `test/v68-graph-two-stage-flow.js` | 4 | 0 |
| **合计** |  | **46** | **0** |

这些是该 focused 收据中的定向断言结果；单凭此日志不代表完整门、UI、安装或真实连续请求结果。

## 六份 mutation 收据

来源：仓库 `docs/V6.8/取证/运行产物/OBS-C2-20261011/mutation-*.log`、各自 `.exit` 与 `mutation-restoration.json`。六个 mutation 的单项 `.exit` 均为 `1`；各日志里命名的目标保护断言出现失败。`mutation-restoration.json` 对每个目标文件均记录 `byte_equal: true` 且 `before_sha256` 与 `after_sha256` 完全相同：

| 变异 | 日志报告的失败断言（指名保护项） | 目标文件 SHA-256（前 = 后） |
|---|---|---|
| OBS-5 | `OBS5 无凭据默认模型禁选，可用模型默认选中`；`OBS5 只有无凭据云端：在线禁用、离线可选` | `src/renderer/pages/page-task-center.js`：`580a46bed439374b01d024c412485d8d0dc42a4a834416d6bdc630ca2a520e72` |
| OBS-6 | `OBS6 360条标签记录与零生产合格样本分开，不能抬升训练资格`；`OBS6 读取失败为未知，不伪装成零` | `dist/services/ml-engine-status-service.js`：`587c5dd73abdc2d2ec54c8ebff68daa0b4ba95ac51e464e58cbc8f7d1f7c0ad3` |
| OBS-8 | `OBS8 新建异工艺绑定拒绝且零落库`；`OBS8 新建范围不明拒绝`；`OBS8 改成异工艺绑定拒绝、原绑定不变`；`OBS8 旧异工艺绑定只改说明可保留，不借例外新增`；`OBS8 元数据归属歧义拒绝，不猜工艺`；`OBS8 保持字段却改工艺范围，不能借旧绑定例外放行`；`OBS8 文件预览拒绝异工艺绑定`；`OBS8 预览后归属变更，提交再验且零落库` | `dist/services/constraint-rule-scope-service.js`：`a37f96645a48a591485d475e02d57390c2eb11b6dcf733f18bfcff48bb7c6c3a` |
| OBS-9 | `OBS9 TIMESERIES 陌生列高分排名仍未选且不能确认`；`OBS9 LIMS 陌生列高分排名仍未选且不能确认` | `src/renderer/pages/data-gateway/operator-import-panel.js`：`eb110e8111f08990daf2eabe723db46a4cc0ce73ae7b0d148ae8566b720c95eb` |
| Queue audit | `QUEUE_DB 快速失败状态和审计同事务，通知前已完成`；`QUEUE_DB 服务异常也归入失败并有审计` | `dist/main/model-queue.js`：`2a278233e02f4502080920aa52b342391b72e3e566ba91da18ceebe6c12fcbf8` |
| Graph 2-stage | `图谱两段式实际服务产生诊断和开方两次受控请求`；`诊断捏造字段被拒绝，开发态降级不注入该诊断` | `dist/services/external-model-call-service.js`：`354810a10452852df81ad78165770d0d5049fe5a86c488c8ee02d665b2bf1b00` |

恢复 JSON 本身报告六项 `exit: 1`、`byte_equal: true`。复读仓库原件 `docs/V6.8/取证/运行产物/OBS-C2-20261011/mutations-run.exit` 内容为 `0`，`mutations-run.log` 有六条 `PASS mutation ... named failure at exit 1; exact original restored`。更正说明：我最初把目录清单中该 `.exit` 文件的长度 `3` 字节误读成了文件内容/退出码 `3`；这是我的读取错误，原始文件实际内容为 `0`。

## 本轮保留的旧夹具失败

以下红证仍留在 scratch，不纳入 focused-final-46：

- `m5-fixture-red.log` / `.exit`：exit 1；`test/v57-m5-decision-evidence.js:170` 断言 `PROVIDER_ONLINE_UNAVAILABLE：云端模型未配置有效凭据，在线不可用` 应为 true，实际为 false。该日志保留了旧夹具云端 provider 未带凭据时触发新可用性保护的结果。
- `s4-e2e-fixture-red.log` / `.exit`：exit 1；日志结尾汇总 `V6.8 S4-2c ... 3 通过，5 失败`。失败项包括 C2 预览前置断言、建议经第二道规则成功、下端越界审计、期望数量断言，以及云端请求因无凭据被拒（`PROVIDER_ONLINE_UNAVAILABLE`）。原日志保留，不把它改记为通过。
- `s4-prior-context-1.log`、`s4-prior-context-2.log`、`s4-prior-context-10.log` 等同族样本显示 exit 0，内容为 `S4-2b 放大推演 ML 先验证据：9 通过，0 失败`。这些是分开的旧证据；不抵消上面两份 fixture-red 日志，也不外推完整门。

## 指定测试夹具的当前差异

只读 `git diff` 显示以下 5 个 tracked 测试文件有差异（工作区状态均为 modified）；此次看到的文件差异概括如下：

- `test/v68-s1-import-confirm-once.js`：测试候选从 `method: 'NAME_MATCH'` 改为 `method: 'FIELD_NAME'`，并注明未知方法不应获得 OBS-9 预选资格。
- `test/v68-s1-model-default-check.js`：默认 provider fixture 增加 `provider_type: 'cloud'` 与 `api_key_configured: true`；注释说明正向默认选择使用可在线调用 provider，无凭据反例由 OBS-5 专项覆盖。
- `test/v68-s1-onboarding-steps.js`：在线禁用源码断言由 `!hasProviders` 更新为 `!hasOnlineProviders`，并把无云端凭据列入在线可用性说明。
- `test/v68-s4-license-guard.js`：合成 cloud provider fixture 增加 `api_key: 'synthetic-test-key'`。
- `test/v68-s4-ml-prior.js`：合成 cloud provider fixture 增加 `api_key: 'synthetic-test-key'`；先验泄漏断言失败信息增加命中上下文摘录。

这里的两个 `synthetic-test-key` 字面值来自指定测试文件差异，不是用户凭据。本摘要不对这些夹具改动是否充分作判断。

## 结果边界

本次核对到 focused 门 exit 0 和六份 mutation 目标断言失败/字节哈希恢复一致。完整 `npm run verify`、UI、新包、安装 OBS、更新后离线回归与真实提供商连续请求的最终结果不在本次指定收据范围内，故本报告不填这些状态。

