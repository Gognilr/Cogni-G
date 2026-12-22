# 工智策（Cogni-G）AI 共同工程契约

> 本文件是 `AGENTS.md` 与 `CLAUDE.md` 的共同规则源。所有开发者与 AI 协作代理在仓库内开工前必须阅读。
> 动态事实只认 [CURRENT_BASELINE.md](CURRENT_BASELINE.md)，任务状态只认其中 `current-baseline:active-status` 指向的路线图文档；源码事实始终优先于文档说明。

---

## 一、不可违反的工程边界

1. **范围与技术栈**：以已实现功能和当前路线图为边界，不擅自扩功能；主进程与服务端使用 TypeScript 严格模式，渲染层使用 Vanilla JavaScript，不引入 React/Vue/Angular。
2. **允许执行工程命令**：可以运行 `npm install`、`npm run build`、`tsc`、测试、`npm start`、`electron .` 等项目所需命令；测试命令不等于获得发布、提交或外部写入授权。
3. **永久禁区**：AntV X6（无 React 依赖）已批准；联邦学习、同态加密、完整数字孪生永久禁止；企业成本会计、财务结算、库存计价、折旧摊销或多币种账务永久禁止。
4. **显式解析与安全展示**：数值输入必须使用 `parseFloat` / `parseInt` 并拒绝非有限值，不得依赖隐式转换；所有用户输入进入 HTML 前必须经过 `escapeHtml()`。
5. **field_code 全局唯一**：`cp_graph_node_metrics.field_code` 全系统全局唯一，冲突必须阻断。跨工艺撞码由 `graph-repository.ts` 自动命名空间化为 `${process_code}__${raw}`。
6. **i18n 当场完成**：新增 UI 文案必须使用 `t('中文')` 并同步 `src/renderer/locales/en.js`。`t` 被局部变量遮蔽时使用 `window.t()`；禁止用 `\n` 作为 key，多行文案拆句。
7. **经济能力边界**：决策边际经济为可选能力（默认随 `COGNIG_ECONOMICS` 关闭）；不做结算、财务对账、库存计价、折旧摊销或多币种账务。价格账套只是价格快照，不是 ERP 财务真相源。
8. **三层披露**：结论展示遵循 L1 一句话结论、L2 六格证据卡、L3 技术全文抽屉。默认展示 L1+L2；不得把技术全文铺满首屏，也不得只给结论而不给证据锚点。
9. **计量学显示**：数值有效位数由 `field_dictionary.precision_abs` 决定；协调/推算值必须带不确定度。新增数值展示不得硬编码 `toFixed(n)` 冒充精度，优先使用 `formatQuantity(field_code, value)`。
10. **产品行为不按测试运行时分叉**：产品代码不得以 `NODE_ENV`、命令行是否含 `test/` 等判断改变业务行为；测试需要的注入走显式依赖或测试专用配置，且不得改变产品默认路径。

---

## 二、渲染层与交互纪律

1. **人语优先**：业务界面优先显示中文名称，编码只作次要标注；内部开发代号不得进入用户文案。
2. **选择优于输入**：工艺、字段、单位和枚举使用下拉或字典带出，不要求业务用户手打编码。
3. **结构化编辑**：禁止向业务用户暴露裸 JSON 输入框。
4. **视觉与安全一致性**：内容区使用现有容器与 `styles.css` 变量；图标使用 `window.icon()`；渲染层禁止内联事件处理器，交互统一采用事件委托。
5. **元数据与安全门**：字段元数据优先查询 `field_dictionary`；高危写操作必须经过对应 Capability Token 和服务端鉴权。

---

## 三、数据库、IPC 与 ML 契约

1. **迁移唯一入口**：新迁移只加入 `src/main/db-migrations.ts` 的 `VERSIONED_MIGRATIONS`，版本从当前 head+1 连续递增；每包独立事务，失败直接抛出。冻结的初始基线迁移禁止追加。
2. **迁移先核实**：动迁移前必须从源码重新读取实际 head，并补新库、旧库升级、中途失败回滚和反向脚本验证；不得依赖文档中的旧版本号。
3. **写 IPC 必鉴权**：graph、dict、econ、scaleup 等写操作必须传递并校验 Capability Token；前端隐藏按钮不能替代服务端授权。
4. **ML 调用契约**：
   - `predict` 接收原始六层包，不接收脱敏包。
   - What-if 覆盖嵌套 `layer3_process_dynamic[].stages[].units[].metrics[]` 时须同时更新 `actual_value` 与 `current_value`。
   - 临时预测使用 `predictEphemeral`。
   - 反推 payload 必须携带 `process_code`。
   - feature/target 键使用真实 `field_code`。
5. **三张任务值表列名不同**：过程值为 `actual_value`，原料指标为 `value_number`，产品结果为 `actual_value_number`；写 SQL 前以 DDL 和源码为准。

---

## 四、任务协作与 Git

1. 开工前依次阅读：平台入口文件（`AGENTS.md` 或 `CLAUDE.md`）→ 本契约 → [CURRENT_BASELINE.md](CURRENT_BASELINE.md) → [ROADMAP.md](ROADMAP.md) → 对应模块源码。
2. 保留用户和其他执行者的工作区改动，不覆盖无关差异。仓库外的临时产物（打包暂存、旧安装包、userData 备份、装机日志）统一放仓库外临时目录，不得散落在仓库根目录。
3. 全程使用简体中文沟通。用户自行处理 Git commit/push；未经用户明确要求，AI 不自动提交或推送。

---

## 五、分级验证规则

验证与改动风险相称；门禁保持精简、快速、直击产品行为。

| 级别 | 适用范围 | 最低验证 |
|---|---|---|
| A 文档 | Markdown、注释、纯说明 | `npm run test:docs-truth`、`npm run test:doc-links`、`git diff --check` |
| B 渲染层 | 文案、样式、单页交互 | `npm run build`、`npm run i18n:check`；影响真实流程时加 `npm run test:ui` |
| C 局部逻辑 | 单服务、单仓储、局部 IPC | `npm run build`、对应测试；影响共享行为或数据契约时加 `npm test` |
| D 高风险/收口 | 数据库迁移、安全边界、鉴权、跨模块链路、发布收口 | `npm run verify`（约 3–4 分钟）；涉及 UI 时加 `npm run test:ui`；正式出包跑 `npm run verify:release` |

- 超时与测试失败必须区分记录；没有取得数字 `exit 0` 时不得宣称门禁通过。
- 发布门、签名包、干净虚拟机和现场证据是独立门槛，不能由源码测试替代。

### 测试门设计准则

1. **唯一判据**：新增或保留一道门前先问「把它守的产品行为改坏，它会不会红」。不会红、只在改写法或改文档时红的门不得新增。
2. **拒绝过度设计**：回归优先写成运行时断言（Electron / 真库），不堆砌静态正则或重复冷启大量独立进程。
3. **聚焦真实威胁边界**：数据出厂（外发脱敏与审批）、许可证、迁移与数据完整性是核心防线。

---

## 六、事实来源优先级

1. 当前源码、DDL、测试和机器门禁。
2. [CURRENT_BASELINE.md](CURRENT_BASELINE.md) 的动态标记。
3. [ROADMAP.md](ROADMAP.md) 的任务与发版状态。
4. [ARCHITECTURE.md](ARCHITECTURE.md) 与 [DECISIONS.md](DECISIONS.md)。

发生冲突时按此顺序裁定，并及时修正文档漂移。
