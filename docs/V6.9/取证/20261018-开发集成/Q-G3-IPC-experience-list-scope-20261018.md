# Q-G3：专家经验 IPC 列表认证与无参范围过滤

状态：源码复核发现、待主代理汇总登记；本报告记录已核实事实和修复建议，不代表任务清单已更新。

## 核实事实

- `src/renderer/pages/page-experience-center.js` 的经验中心通过 `window.api.rule.listExpertExperiences()` 无参数读取经验列表。
- `src/main/ipc/rule.ts` 的 `rule:listExpertExperiences` 仅在 `process_code` 为 truthy 时调用 `ctx.requireAuth()` 和 `assertProcessScope()`。因此，无参和显式 `process_code: null` 路径都没有 IPC 认证要求；无参路径把无过滤参数交给 repository，可返回全量经验行。
- `src/repositories/rule-repository.ts` 在缺少 `process_code` 条件时不按 `applicability_scope` 过滤。仓库内部两处分析上下文（`src/services/outbound/context-builders.ts`、`src/services/prompt-rendering-service.ts`）目前均显式传入 `task.process_code ?? null`，故该 IPC 的无参查询不是这两处运行时分析调用。
- 带非空 `process_code` 的调用会验证工艺范围；repository 按工艺筛选来源任务经验与手工 `PROCESS`/`ALL` 经验。空工艺查询仅取来源任务工艺也为空的经验，不把手工空范围推作通用。

## 建议修复

1. IPC handler 对每条输入路径先执行 `requireAuth()`；未认证返回 `UNAUTHORIZED`。
2. 对未指定 `process_code` 的经验中心列表，在服务端保留当前类型/启用筛选，并按登录账号可访问的工艺过滤：仅返回该账号可访问工艺的 `PROCESS` 经验及来源任务工艺在其授权范围内的经验；显式 `ALL` 和历史 NULL 手工经验仍可供已认证用户管理。
3. 显式工艺查询继续使用现有 `assertProcessScope()`，不改变当前分析服务显式传入任务工艺的过滤路径。

## 需要核验的边界

- `applicability_scope='ALL'` 当前在 repository 的适用位置过滤条件中直接通过，因而带工艺专属 area/stage/unit 的 ALL 经验也可能跨工艺返回。通用工艺范围已定，但位置是否仍须与目标工艺匹配，应依直接规格和既有裁定确认；本轮不改该语义。
- 历史复核 `docs/V6.8/复核-安装态收口二-Claude-20261015.md` §4 将该边界描述为由调用方做位置过滤。当前 `prompt-rendering-service.ts` 会在已声明位置都不匹配时排除经验；`outbound/context-builders.ts` 对同类经验只按 area/stage/unit 命中加分，不会因位置不匹配而排除。两条分析路径的既有行为并不完全一致。本轮仅收口列表认证与工艺范围，不扩大到 ALL 的位置规则；位置语义应单独裁定后再统一调用路径。

## 反例计划

新增正式 Electron IPC fixture，验证无参未认证请求被拒、已登录无参列表保留 ALL/NULL 手工经验但过滤未授权 PROCESS 与来源任务工艺、显式未授权工艺请求被拒。先在旧实现上记录命名红，再修改 handler 并复跑专项绿态及两项反例。

## 当前证据与实现状态

- 旧实现正式 IPC fixture：`E:/CogniG-scratch/v69-g3-ipc-scope-20261018/pre-fix-explicit-null-red.log`，落盘 exit `1`。具体红断言为 `G3_EXPERIENCE_LIST_REQUIRES_AUTH_WITHOUT_PROCESS_SCOPE`、`G3_EXPERIENCE_LIST_REQUIRES_AUTH_WITH_NULL_PROCESS_SCOPE`、`G3_UNSCOPED_IPC_LIST_FILTERS_PROCESS_SCOPE`、`G3_UNSCOPED_IPC_SOURCE_TASK_FILTERS_BY_TASK_PROCESS`、`G3_EXPLICIT_NULL_SCOPE_DOES_NOT_EXPOSE_NULL_PROCESS_SOURCE_TASKS`；ALL/NULL 手工记录可见和显式无权工艺请求拒绝在旧实现均通过。
- 已修改 `src/main/ipc/rule.ts`：所有列表请求先认证；显式 process 参数沿用原范围授权；无参管理列表保留显式 ALL 与历史 NULL 手工经验，PROCESS 经验按用户授权工艺过滤，来源任务经验按 `analysis_tasks.process_code` 过滤。范围过滤在服务端执行。
- 新门 `test/v69-g3-ipc-scope.js` 已接入 package 的 `test:quality-gates-v69`；等待主代理统一 build 后复跑。当前未 build、未把旧 dist 运行结果冒充为修复后绿态。
- 主代理复核指出显式 `process_code: null` 也必须走来源任务工艺的 fail-closed 检查。已将“显式范围直返”限制为非空具体工艺码，并在真实 IPC fixture 增加无工艺来源任务的 null 查询负向断言 `G3_EXPLICIT_NULL_SCOPE_DOES_NOT_EXPOSE_NULL_PROCESS_SOURCE_TASKS`；尚待统一 build 后验证。
- 专项支持 `G3_IPC_MUTATION=auth_bypass|process_scope_bypass|source_task_scope_bypass` 对已构建 IPC handler 做内存模块变异；将由各自命名断言 red 证明门能捕获认证/范围过滤回退。当前旧 dist 的前修红只证明缺陷已复现，不等价于这些变异收据。
