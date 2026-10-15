# 工智策 · AI 共同工程契约

> 本文件是 `AGENTS.md` 与 `CLAUDE.md` 的共同规则源。Codex、Claude Code 及其子代理在仓库内开工前必须完整阅读。
> 动态事实只认 [CURRENT_BASELINE.md](CURRENT_BASELINE.md)，任务状态只认其中 `current-baseline:active-status` 指向的 `list.md`；源码事实优先于历史说明。

## 一、不可违反的工程边界

1. **范围与技术栈**：以已实现功能和当前任务计划为边界，不擅自扩功能；主进程/服务端使用 TypeScript 严格模式，渲染层使用 Vanilla JavaScript，不引入 React/Vue/Angular。
2. **允许执行工程命令**：可以运行 `npm install`、`npm run build`、`tsc`、测试、`npm start`、`electron .` 等项目所需命令；测试命令不等于获得发布、提交或外部写入授权。
3. **永久禁区**：AntV X6（无 React 依赖）已批准；联邦学习、同态加密、完整数字孪生永久禁止。企业成本会计永久禁止，具体边界见第七条。
4. **显式解析与安全展示**：数值输入必须使用 `parseFloat` / `parseInt` 并拒绝非有限值，不得依赖隐式转换；所有用户输入进入 HTML 前必须经过 `escapeHtml()`。
5. **field_code 全局唯一**：`cp_graph_node_metrics.field_code` 全系统全局唯一，冲突必须阻断。跨工艺撞码由 `graph-repository.ts:upsertField` 自动写成 `${process_code}__${raw}`；`pc__raw` 是合法命名空间结果，不得误修复。
6. **i18n 当场完成**：新增 UI 文案必须使用 `t('中文')` 并同步 `src/renderer/locales/en.js`。`t` 被局部变量遮蔽时使用 `window.t()`；禁止用 `\n` 作为 key，多行文案拆句。
7. **经济能力边界**：决策边际经济是核心；批次经济核算只提供可复算的最小决策证据，缺项明确声明；不做结算、财务对账、库存计价、折旧摊销或多币种账务。价格账套是价格快照，不是 ERP 财务真相源。
8. **三层披露**：结论展示遵循 L1 一句话结论、L2 六格证据卡、L3 技术全文抽屉。默认展示 L1+L2；不得把技术全文铺满首屏，也不得只给结论而不给证据锚点。
9. **计量学显示**：数值有效位数由 `field_dictionary.precision_abs` 决定；协调/推算值必须带不确定度。新增数值展示不得硬编码 `toFixed(n)` 冒充精度，优先使用 `formatQuantity(field_code, value)`。
10. **产品行为不按测试运行时分叉**（V6.9 R36）：产品代码不得以 `NODE_ENV`、命令行是否含 `test/` 等判断改变业务行为；测试需要的注入走显式依赖或仅测试可设的配置，且不得改变产品默认路径。验证导入、映射等功能时，探针须在 `test/` 目录外、不设 `NODE_ENV` 再跑一遍。

## 二、渲染层与交互纪律

1. **人语优先**：业务界面优先显示中文名称，编码只作次要标注；阶段任务代号不得进入用户文案。
2. **选择优于输入**：工艺、字段、单位和枚举使用下拉或字典带出，不要求业务用户手打编码。
3. **结构化编辑**：禁止向业务用户暴露裸 JSON 输入框。
4. **视觉一致性**：内容区使用 `gw-card` / `data-panel` 等现有容器；颜色、字号走 `styles.css` 变量；图标使用 `window.icon()`，不使用 emoji 代替产品图标。
5. **中文标签与即时翻译**：label 不直接展示英文变量名，新增中文文案同步英文词典。
6. **元数据与安全门**：字段元数据优先查询 `field_dictionary`，必要时再回退业务表；高危写操作必须经过对应 Capability Token 和服务端鉴权。

## 三、数据库、IPC 与 ML 契约

1. **迁移唯一入口**：新迁移只加入 `src/main/db-migrations.ts` 的 `VERSIONED_MIGRATIONS`，版本从当前 head+1 连续递增；每包独立事务，失败直接抛出。legacy 基线数组已经冻结，禁止追加。
2. **迁移先核实**：动迁移前必须从源码重新读取实际 head，并补新库、旧库升级、中途失败回滚和反向脚本证据；不得依赖文档中的旧版本号。
3. **写 IPC 必鉴权**：graph、dict、econ、scaleup 等写操作必须传递并校验 Capability Token；前端隐藏按钮不能替代服务端授权。
4. **ML 调用契约**：
   - `predict` 接收原始六层包，不接收脱敏包。
   - What-if 覆盖嵌套 `layer3...metrics[].actual_value`，不得只改扁平数组。
   - 临时预测使用 `predictEphemeral`。
   - 反推 payload 必须携带 `process_code`。
   - feature/target 键使用真实 `field_code`。
5. **三张任务值表列名不同**：过程值为 `actual_value`，原料指标为 `value_number`，产品结果为 `actual_value_number`；写 SQL 前以 DDL 和源码为准。

## 四、任务协作与 Git

1. 开工前依次阅读：平台入口文件（`AGENTS.md` 或 `CLAUDE.md`）→ 本契约 → `docs/CURRENT_BASELINE.md` → 活跃 `list.md` → 本任务直接规格。
2. 新功能或状态源内已有任务必须先占位（⬜→🔄），写明实际执行模型、推理强度和文件所有权；完成后同步状态和完成记录。只读调查不占位。
3. ⚠/🔴 等模型门槛以活跃 `list.md` 为准；模型不匹配时不得硬接。
4. 先核实源码再实现；历史文档行号、计数和版本只作线索。
5. 保留用户和其他执行者的工作区改动，不覆盖无关差异。仓库外的临时产物（打包暂存、旧安装包、userData 备份、装机取证日志）一律放 `E:\CogniG-scratch\<用途>-<日期>\`，不得散落在盘符根目录，用完即删（2026-10-01 负责人）。
6. 默认使用中文沟通。用户自行处理 Git commit/push；AI 不自动提交或推送。云端会话例外（2026-09-29 负责人确认）：云端容器用后即回收，只可提交并推送到 `claude/` 前缀分支，不得推送或合并 main；main 由负责人合并；云端推送不等于完成，须经本地完整门禁。

## 五、分级验证规则

验证与改动风险相称；不得把“跑得多”当作质量证据，也不得用局部测试冒充发布门。

| 级别 | 适用范围 | 最低验证 |
|---|---|---|
| A 文档 | Markdown、注释、纯说明 | 链接/事实检查、`git diff --check`；涉及动态事实时跑 `npm run test:docs-truth` |
| B 渲染层 | 文案、样式、单页交互 | `npm run build`、`npm run i18n:check`、`npm run design:lint`、对应静态/页面测试；影响真实流程时加 `npm run test:ui` |
| C 局部逻辑 | 单服务、单仓储、局部 IPC | `npm run build`、对应专项；影响共享行为或数据契约时加 `npm test` |
| D 高风险/收口 | 数据库迁移、安全边界、鉴权、跨模块链路、发布或阶段收口 | 完整 `npm run verify`；涉及 UI 时再跑 `npm run test:ui` |

- 同一轮小改不重复运行已经通过且未受后续改动影响的长链。
- 超时与测试失败必须区分记录；完整门禁未取得 exit 0 时不得宣称整链通过。
- 发布门、签名包、干净虚拟机和现场证据是独立门槛，不能由源码测试替代。

## 六、事实来源优先级

1. 当前源码、DDL、测试和机器门禁。
2. `docs/CURRENT_BASELINE.md` 的动态标记。
3. 活跃战线 `list.md` 的任务状态。
4. 当前实现规格与审核整改计划。
5. 历史 PLAN、归档和旧交接说明。

发生冲突时按此顺序裁定，并修正文档漂移，不得把较旧交接文件覆盖到当前源码事实。
