# 工智策当前工程基线

> 本文件是会随源码变化的动态事实单一来源。`AGENTS.md`、`CLAUDE.md` 只引用本文件，不再复制测试数、迁移头、端口或 Electron 版本。`npm run test:docs-truth` 会把下列机器标记与源码、依赖清单逐项比对。

<!-- current-baseline:active-status=docs/V7.0/list.md -->
<!-- current-baseline:migration-head=131 -->
<!-- current-baseline:ml-port=17765 -->
<!-- current-baseline:root-electron=43.2.0 -->
<!-- current-baseline:gateway-electron=43.2.0 -->
<!-- current-baseline:build-node=24.14.1 -->
<!-- current-baseline:build-npm=11.11.0 -->

## V7.0 开发候选 · 2026-12-14

- 迁移 `v131` 按任务及运行隔离放大敏感度，旧单维结果不升级为 Morris。
- 迁移 `v130` 仅为新增独立实测凭证封存时窗和时滞依据；旧签发事实保留、不补造历史依据、不自动取得资格。
- 迁移 `v129` 新增任务本机参考独立留存，旧笔记与共享文档不追认，随任务清理。
- 迁移 `v128` 原子登记具名工艺核验职责和独立化验凭证。升级不生成授权，不补历史，不改变原始输入、影子观测或模型资格。
- 迁移 `v127` 为表达式、机理关联与字段界限追加同事务失效触发器；沿用原有代次和依赖传播，不重写历史快照。仅用于从本线正常版本库升级，不能打开同版本异构实验库。没有对用户库执行迁移。

## V7.0 开发分支 · 2026-12-09

- 迁移 `v126` 仅登记实绩来源，旧观测原值保留、来源标为未知，不反推、不计入资格。此为开发候选结构，非生产放行。

- 迁移 `v125` 把定义写入、失效传播与失效记录放在同一 SQLite 事务；历史证据内容不重写。

- 迁移 `v124` 在开发分支建立每工艺训练配置与修订，服务端配置须由侧车回执确认。此为代码契约，非正式模型上岗或现场放行。

- 迁移 `v123` 新建映射更正提议及其不可变内容／终态保护；正式映射仅在受权决定时更新。此为开发基线，不代表现场部署或发布验收；当前工作状态见 [V7.0 清单](V7.0/list.md)。

## V7.0 启用（2026-11-18）

- 负责人审阅十三轮全仓源码深审（`Q-001`～`Q-240`）与首轮独立全栈盲审的三方对账规划，拍板 D1–D6 并确立「界面不再展示专业配置接口、凡能在后台使用的专业引擎全部修复并在后台自动调用」方针（登记为 R48–R54），启用 [`docs/V7.0/list.md`](V7.0/list.md) 作为唯一活跃任务状态源；`docs/V6.9/list.md` 归档，其未完成装机与外部待证项由 V7.0 list 第 5 节承接。
- 本次切线只改文档指针（本文件、`CLAUDE.md`、`AGENTS.md`、`docs/V6.9/list.md` 与 `docs/V7.0/list.md`），未改产品源码、数据库迁移、测试或模型配置；待负责人审阅确认清单后按 Wave 1 → Wave 6 顺序领项实施。现场与发布边界保持不变。

## 最新功能测试包：T7 / T2 返工（2026-10-29，本机完整门已过、待独立复核）

- 基于 main **10baa12** 加受保护的未提交工作区。本轮 T7 调试前缀防护与 T2 活跃队列排除已补修，T1 真实服务审计与 T8 真实发送 IPC 专项已补强；24 组专项和 34 条有效回退反例均 exit 0（反例子进程为命名断言 exit 1）。本轮从头完整 `npm run verify` 已取得数字 **exit 0**，主回归 **1175 通过 / 0 失败 / 37 跳过 / 1212 总计**，T1/T2/T7/T8 补强专项在整链内再次通过；PG 普查 121 声明 / 118 触发 / 3 排除 / 0 未覆盖，ML 普查 45 声明 / 34 触发 / 11 排除 / 0 未覆盖。完整 `test:ui` 数字 **exit 0**，153.6 秒，0 失败 / 0 警告。首次完整门因出包尚未结束而主动中断的日志单独保留，不计为失败或通过。最终日志和数字退出码见[返工收据](V6.9/取证/20261029-T7-T2返工/README.md)。
- 主程序：`E:/GitHub/Cogni-G/release/V6.9-20261029-N1-rework/工智策 Setup 1.1.5.exe`，**351483237B**，SHA-256 **267fc5c3b66032829e7689805bb2cdaf352f6fd8faae1b41235e80398394095d**，NotSigned。
- 网关：`E:/GitHub/Cogni-G/release/CdpGateway-V6.9-20261029-N1-rework/工智策·外发网关 Setup 1.0.0.exe`，**100353295B**，SHA-256 **e6a37562babc12808556878ad05a33a8fd1ff89e5b67e080202aa965d4bd749c**，NotSigned。均为新目录功能测试包，旧包保留，未 NSIS 安装。
- 主程序 1931 运行文件 / 6396 侧车文件、网关 14 运行文件逐项一致；无随包数据库、私钥或模型。两正式包对 `--` / `-` / `/remote-debugging-port=9333` 均原生提示拒绝、确认后退出 1、端口无监听；无调试参数时主程序进入管理员初始化页、网关显示加载 .cdp 首屏。取证变体逐文件对照仅调试常量和 inspect fuse 差异，EXE 仅一个字节变化。见[返工收据](V6.9/取证/20261029-T7-T2返工/README.md)。T1 存储位置与 T3 MAT_n 映射落库仍待裁定，Claude 非实现者复核、新机器 / 现场 / I5 / 发布边界仍独立待证。

## 历史功能测试包：N1 第二轮 T1–T25（2026-10-28 收口，10-26 构建）

- 当前 main **10baa12**加本批未提交工作区；迁移 head v119。T1–T25 实现、22组最终专项与29组有效回退反例均exit0（反例子进程按命名断言exit1）。最终完整verify于2026-10-28取得数字exit0，主回归1175通过/0失败/37跳过/1212总计；PG普查121声明/118触发/3排除/0未覆盖，ML普查45声明/34触发/11排除/0未覆盖。最终test:ui数字exit0，149.2秒/0失败/0警告。本节为本批实际整门收据，不继承下方历史整门结论。
- 主程序：E:/GitHub/Cogni-G/release/V6.9-20261026-N1-T-group-complete/工智策 Setup 1.1.5.exe，**351482610B**，SHA-256 **9332e52e3ef315727eb03ce23d1887aa4d8c1ee2eb1579095841f1330ded24e3**，NotSigned。
- 网关：E:/GitHub/Cogni-G/release/CdpGateway-V6.9-20261023-N1-T-group/工智策·外发网关 Setup 1.0.0.exe，**100353264B**，SHA-256 **e3ee6c95d98572951564e9eb38b84a51e5debebdf79ca6cb5f006fce06331771**，NotSigned。旧包保留，未NSIS安装。
- 主程序1931运行文件/6396侧车文件、网关14运行文件逐项一致；无DB/私钥/随包模型。正式包禁调试常量与三项fuse关闭；取证变体只允许常量+inspect fuse两处差异，不对外分发。正式包原生启动与变体激活页探针的最终结果见[出包收据](V6.9/取证/20261023-T组出包/README.md)。
- T24隔离N1副本恢复旧行为最长连续阻塞173091.161ms，修复246.654ms；完整配对内容SHA一致，1239可配对/21未配对/360已配对，TRAIN仍被D级准入阻断。仅本机隔离数据结论，不外推现场性能。逐项文件/反例见[批次收据](V6.9/取证/20261022-T组开发/README.md)。独立Claude审查、新机器安装、许可与现场/I5及发布边界仍待证。
- 本批完整门中的G8百万产品门：1,000,007点，导入29957.7467ms，库93,716,480B，六次查询17.11–20.48ms；多来源百万键与撤销重选12项通过。仅此隔离合成规模；不外推14.5M或现场容量。T12提供者接线、取消审计人语标签已含在当前包；早期utc/provider试构建保留且不作为最终交付。打包态激活页1440/1280无横向溢出、页面异常0；已有meta frame-ancestors控制台警告1条单列保留。

## 历史功能测试包：首启激活页（2026-10-20）

- 来源main **10baa12**加未提交U9激活页与图谱说明宽度改动。冷构建、激活专项9/9、i18n/design、test:ui、解包/NSIS、包一致性/隔离首启及真实打包态激活页探针均exit0。UI为164.1秒、失败0/警告1；未重跑完整verify，U9统一完整门与正式独立复核仍待。
- 安装包：E:/GitHub/Cogni-G/release/V6.9-20261020-activation-7a16546c/工智策 Setup 1.1.5.exe；**351473217B**，SHA-256 **7a16546c0db2afcdd5a271949131c2e10511c92b7263bdef8a35235304758190**，NotSigned。旧包保留。
- 1216运行文件、86渲染文件和6396侧车文件一致，无随包DB/模型/许可证；PRODUCTION空库首启人工0/系统1/业务0。另一个隔离库初始化测试管理员后自动显示激活页，机器码与服务值相符、页面异常0、截图人工检查；未导入许可证。CSP meta的frame-ancestors警告记录在收据中。未NSIS安装，现场/I5及发布边界不变。收据：[本次重包](V6.9/取证/20261020-激活页重包/README.md)。

## 外发网关：流式接收重新出包（2026-10-22，G12）

- 安装包：E:/GitHub/Cogni-G/release/CdpGateway-V6.9-20261022-stream/工智策·外发网关 Setup 1.0.0.exe；**100261198B**，SHA-256 **9812174f51af5d31b6ad315cceb242eaf5d8057f1a2c78025b8bbe8efe2359d1**，NotSigned；旧 9-19 包（SHA ae697e36…）保留在 CdpGateway/dist-build。
- 改动：网关调用改流式汇总（非流式在生成超过约 12 秒时于 200 响应头后被 ECONNRESET，N1 第二轮 G1 根因）。网关专项 13/13、回退反例与门反例成立，网关相关五组门 exit 0；本机装机后 .cdp → 网关 → .cdpr 导回主程序通过（OFFLINE_IMPORT_VERIFIED，DEF-4 不复现）。统一完整 verify / test:ui 未跑，独立复核待。见[收据](V6.9/取证/20261022-N1第二轮本机装机/README.md)第五段。

## 独立注册机：最新版协议适配（2026-10-21）

- 程序：E:/GitHub/Cogni-G/scripts/license-tool.exe，37675874B，SHA-256 **52ea64370e47e6c4daeafc53279262a054533d6ecca4e3d236d82a65d2d5d2fb**，NotSigned。客户机器码绑定、显式不绑定、旗舰12项、工艺范围及换机/续期已适配；标准/企业沿用原集合，负责人已确认。
- 构建exit0、专项12/12 exit0、EXE检查3/3 exit0、三个有效回退子exit1且父核对通过。生产私钥未读/未换、未签真实客户证。完整verify本轮exit1，主回归1175/0/37/1212，停止于图谱R5留白14红；不继承此前整门结论，正式独立复核及真实签发/安装态链路仍待。见[适配收据](V6.9/取证/20261021-注册机最新版适配/README.md)。

## V6.9 启用（2026-10-15，Claude Opus 5.5）

- 负责人新建 V6.9 作为新一轮测试：新机器全新装机（正式生产模式、空库）与导入格式兼容。活跃状态源切换为 `docs/V6.9/list.md`，V6.8 归档。
- 当前可用功能测试包对应提交 `a6a7259`（V6.8 OBS-5 仅本地锁修复，装机验证普通 / 沙箱两轮通过）；包身份与收据见 `docs/V6.8/取证/运行产物/OBS5-装机-20261015/`。
- 当日实测的导入兼容缺口（GBK 中文列名正式导入失败、毫秒时间戳不识别、预览 25 MB 整读上限等）登记为 V6.9 F 组。

## V6.9 开发集成历史收据（2026-10-18；最终门见下一节）

- 源码 head 为 **v119**：v118 为经验显式适用范围；v119 为字段整数编号+墙上整数秒的聚簇规范存储，退役投影表、冗余索引与逐行时间。默认读写已静态切换，无测试运行时分叉或兼容view。当前工作区尚未提交，不能继承旧安装包结论。
- 当前构建、v119核心 **7/7**、迁移 **8/8**、SQLite读口专项均有落盘exit0；G3、F5/F8、I4与界面为专项开发证据，尚未完成统一verify/test:ui。
- v119分块分页版主回归1175/0/37/1212、exit0；退表后首轮1165/10/37/1212、次轮1173/2/37/1212均exit1并保留，最小迁移夹具已补真实旧索引/表结构。之后字段删除范围与工作线程消费确认补修仍须重新取得本批主回归与统一门。
- 百万真实产品导入1,000,007点，含质量评估65,210.8ms，完整应用库93,716,480B，峰值686,071,808B，exit0；原2GiB内存保护、OR游标扫描与最大行数的红态保留。500,000行×29个真实FCC数值字段的14,500,000点真实产品门已exit0，日志5条PASS：导入含质量评估463,009.7ms，VACUUM后完整应用库1,319,075,840B，峰值718,868,480B，单字段1440点查询16.39–22.92ms。不能外推为1500万或现场容量保证。逐字段SQL范围、新回执零旧贡献扫描、逐字段剪枝与解析消费确认均已进入这次规模路径；随后生产批次冲突补修仍须统一门。
- U3窄窗口响应布局真实E2E7条PASS、exit0，新截图已人工检查；本机合成端点请求1次，不含真实云模型调用。G11适用业务内存变异3处命名红、恢复后绿；旧依赖物理行ID的preserveEmpty变异已因新稳定字段/时间身份淘汰，未伪称仍能转红。正式独立复核、N/I5现场与发布边界保持待证。

- G8三档真实服务写入门：100万唯一键分别为1来源100,409,344B、2个同值来源169,426,944B、再加每键异值候选与100万OPEN冲突362,463,232B，12/12、exit0。该门包括读口与删除，不将production task preview的canonical来源聚合冒称R42快照；生产批次建任务遗漏R42与更正关联Q-I4-01已补修，真实建任务门6/6及四个有效业务回退取得退出码；正式独立复核与统一门仍待。

## 2026-10-19 最终统一门（本机通过，正式复核与外部验收待证）

- 该次收口时main提交4e15f7e为Claude复核结论，整批实现当时仍为未提交工作区；迁移head v119。完整 npm run verify 取得数字exit0，主回归1175通过/0失败/37跳过/1212总计；最终 npm run test:ui 数字exit0，157.3秒/0失败/0警告。
- PG普查121声明/118触发/3排除/0未覆盖；ML普查45声明/34触发/11排除/0未覆盖。G8真实产品规模1,000,007点、导入32,129.3561ms、库93,716,480B；多来源百万键三档及撤销重选12/12 exit0。旧14.5M最大行数收据仍是开发规模证据，不外推现场容量。
- Claude原14项、晚段夹具/门完整性缺口、W2与文件回放时区缺陷均已整改并有局部门及真实回退。PG固定800ms采样、H11旧锚、漏译、J14入口/软退出、P0并发归档保护等原红保留；J14普通Node负控不足以证明Electron的早期收据不计有效反例。
- 详见[最终门日志与SHA](V6.9/取证/20261019-最终统一门/SHA256.json)、[整改交付记录](V6.9/取证/20261019-Codex复核整改/整改交付记录.md)及[V6.9清单](V6.9/list.md)。整改后功能包已构建：release/V6.9-20261019-review-eacad000/工智策 Setup 1.1.5.exe，351,471,250B，SHA-256 eacad0000716ad5b8f23865d5d149f32651915ac9c213075d62532a2ddb5896e，NotSigned。包校验及隔离首启exit0：1216个dist运行文件、86个renderer文件、6396个侧车文件逐项一致，无DB/模型；首启持久PRODUCTION、系统账号1/人工0/业务表全0。未执行NSIS安装或授权业务，不继承旧包结论。正式Claude再次复核、N3真实许可/新机器安装及现场、I5和发布轴独立待证。

## V6.9 G11 与统一字段读口开发收据（2026-10-17）

- 迁移 head 为 **v117**：有效回执候选贡献、规范值/来源/当前冲突重判、已裁决冲突保留。无存量贡献回填；真实新库、旧库升级、失败回滚与受保护反向专项 **7/7，exit 0**。
- G11 与目录外无 NODE_ENV 产品探针均 **13/13**；G10 产品 **9/9**、结构 **5/5**、I3b **5/5**、独立回归 **11/11**、M7 **15/15**，各有落盘 exit 0。四个业务回退反例在指定命名断言 exit 1，原字节恢复后复绿。正式 Opus 复核仍未完成。
- 本批 npm test 最终 **1175 passed / 0 failed / 37 skipped / 1212 total，exit 0**；首轮 **1160/15/37/1212、exit 1** 保留。真实导入性能首轮为48173ms；首写优化后独立10万行门为9024ms。仅撤快路和撤快路加缓存两次独立回退分别为22542ms、22734ms，仍低于30000ms，**性能回退反例没有成立**，其汇总 exit 1 不能计作通过。
- 字段读口 mock 为1组通过；真实 SQLite 为 **10个命名场景，exit 0**，覆盖分页、当前绑定、NULL版本与缺账本、同回执多值、实际来源背书、修正窗按用途处理、损坏来源证明。权限负向子进程命中 `I4_SQLITE_UNAUTHORIZED_WINNER_FAIL_CLOSED`、exit 1，期望失败汇总 exit 0；撤掉更正窗关联回执的工艺校验后，`I4_SQLITE_CORRECTION_RECEIPT_PROCESS_SCOPE` 同样命名转红、子进程 exit1。
- I4 尚未接任务预览/提交/快照/IPC/界面；现有入口真实门 **0通过/2失败、exit 1**（漏第二来源独有字段、快照缺全来源），保持未完成。G8/U2–U7/G1–G5 未实施，I5不代做。统一 verify/test:ui、安装/现场/发布均未验证。详见[开发收据](V6.9/取证/G11与统一读口-开发收据-20261017.json)。

## V6.9 G10 本地开发验证（2026-10-16）

- 主测试最终落盘 exit 0：**1175 passed / 0 failed / 37 skipped / 1212 total**；首次 1 项失败为旧 SG2-8 夹具漏传工艺参数，补齐后保留断言复绿。G10 结构 **5/5**、产品 **8/8**、目录外无 NODE_ENV 产品探针 **8/8**、I3b **5/5**、升级 B8 **10/10**，均 exit 0；两处回退反例命中业务命名断言 exit 1，恢复后专项 exit 0。
- IPC contract：renderer **595 methods / 958 calls**、preload **595**、handlers **760**、backend-only exceptions **168**、preload-only **0**，exit 0；移除旧手动映射回灌出口。迁移 head 本轮未变。新增 npm 脚本已接入质量门，最长单条 **7827** 字符。
- 这些是 G10 本地开发收据，**统一 verify 与 test:ui 尚未运行**；不继承下方 OBS-C2 安装包的验收结论。正式独立复核、I4/G8 产品实现及规模门、安装 / 现场 / 发布仍未验证。证据：[G10 产品路径收口](V6.9/取证/G10-产品路径收口-20261016.json)。

## V6.8 OBS-C2 当前安装收口（2026-10-12）

本节为最新功能测试包与本轮机器收据，取代较早同版本包的“当前”身份；历史章节原样保留。

- 完整 `npm run verify` 落盘 exit 0，主测试 **1175 passed / 0 failed / 37 skipped / 1212 total**；`test:ui` exit 0，145.9 秒、失败 0、警告 0；`test:v68-obs-c2` 七组共 46 通过 / 0 失败。六份 mutation 均在命名保护断言 exit 1，原字节恢复一致，mutation 汇总 exit 0。
- 最新安装器 `E:\GitHub\Cogni-G\release\工智策 Setup 1.1.5.exe`，**401,343,892 字节**，SHA-256 `63b1751bb619859e9296b01897bcad5c7f82baa6f2826be98cf88ebeced12637`；包内及已安装 `app.asar` SHA-256 `41dd18f2f3c52e9c91c15d277b74291f755a5b2aa294677e5154ea3fac367195`。安装 exit 0，32 个相关产品文件与本地构建逐字节相同；seed-factory CLI 按 build 排除规则不入包。
- 冻结 ML SHA-256 `fdd8e36b06d990b67adb694886993245c217b516055ef8b3d25e4b5e3d17a8fc`；随包主库 SHA-256 `ad4a7b56f946eaad36accdee368c51a1b99985134cc6432c4b44b70772fdf1ba`，迁移版本 113、active profiles 0、quick_check=ok、外键违规 0；沿用同字节验证库，不重封审计。
- 安装 OBS 四项及离线 DEF-6 通过；独立合成 FCC 任务 2657 的有效图谱两段式两次 HTTP 200、人工预览 1 / 自动沿用 1、双指纹一致，有诊断快照和两阶段语料、无降级，进入专家决策。任务 2656 首轮解析失败后的单段降级仍记 FAILED，根因未确认。本轮 C2 四请求合计 124,966 token，费用响应不可得，不能记 0。
- 原关键四文件摘要不变；副本审计正常归档 144 条，归档与主库合集保全原 10,022 条，新增 53 条链摘要核对通过。无 Git commit/push、无设备执行。功能测试包仍未签名，独立 Claude 复核、真实现场及正式发布待证。

原始日志与 JSON 在 `docs/V6.8/取证/运行产物/OBS-C2-20261011/`，入口为 [本轮交付收据](V6.8/OBS-C2补修交付与安装收据-20261012.md)。

## 当前事实

| 事实 | 当前值 | 权威来源 |
|---|---|---|
| 唯一活跃任务状态源 | `docs/V7.0/list.md`（全仓审计清零、专业引擎后台复活与装机收口，2026-11-18 启用） | 任务领项、四轴状态与完成记录；V6.8 裁定 R1–R29、V6.9 裁定 R30–R47 与 V7.0 裁定 R48–R54 均有效 |
| 上一战线 | `docs/V6.9/list.md`（新机器全新装机测试与导入格式兼容，2026-11-18 归档） | 只作历史实现与外部待证边界来源，不再领项；其第三/四轴结论原样继承，未完成装机与外部待证项由 V7.0 list 第 5 节承接 |
| 再上一战线 | `docs/V6.8/list.md`（回到本义：导入减负、ML 解绑与脱敏逐项可见，2026-10-15 归档） | 同上；其遗留账已由 V6.9 / V7.0 list §5 承接 |
| 更早战线 | `docs/V6.7/list.md`（2026-09-23 归档）、`docs/V6.6/list.md`（2026-09-12 归档）、`docs/V6.5/list.md`（2026-09-07 归档） | 同上；更早的 `docs/V6.3/list.md` 中 `F1` 仍 `⏸`，不外推现场/发布结论 |
| 数据库迁移 head | `v119` | `src/main/db-migrations.ts` 的 `VERSIONED_MIGRATIONS`；v94 为 R43 生产证据快照阻断首因/维度只读投影，v96 为 J30 登记 winfeat.v2 特征契约（化验配对样本按时滞时段取特征）并弃用 v1；v95 为 R42 生命周期 `LEGACY_V1` 第五态与存量归一化，v97 为 J49 给原料/产品/中间产物三张任务值表补窗口标准差列，v98 为 J53 给中间产物值表补 `data_source`/`sampled_at` 两列。v99 为 J58 建 `cdp_export_contexts` 离线外发上下文表；v100 为 J82 建立开发态 synthetic v2 证据快照的受控删除边界；v101 为 V6.8 B2 建立恒 `BLOCKED` 的文件来源任务证据快照，单独冻结文件回执、逐值血缘与导入声明，不替代 C1 生产准入快照；v102 为 V6.8 B3 建立映射 revision 撤销记录及受影响回执/任务标记；v103 为 V6.8 B4 建立文件来源任务的批次事后对齐结果与歧义待复核台账，不改变恒 `BLOCKED` 文件来源快照；v104 为 V6.8 B5 建立导入回执与任务之间的原子幂等关联。活动用户库与本轮开发临时库均以源码 head 为准，未把隔离测试库外推为生产现场结论 v101–v104 为 V6.8 B2–B5；v105 为 V6.8 B3 补：操作员确认「不导入此列」的版本化忽略清单；v106 为 V6.8 Z1 R13：撤除模型治理三道职责分离触发器（单机不设第二审批人）；v107 为 V6.8 Z1 R14：正式衡算两道契约触发器去掉「发起人≠批准人」；v108 为 V6.8 S3-1：字段字典增加化验方法重复性 r 与说明（数据引擎工程精度门的容差来源，非正数由触发器挡住）；v109 为 V6.8 S3-2（S3-b）：数据引擎系统身份与训练前门槛预注册底座（`users.account_kind` 与唯一的系统账号「系统·数据引擎」——不可登录、不可管理、不是 admin、固定 id 900000001；追加式 `ml_engine_threshold_registrations`；单飞的 `ml_engine_runs`；只读引擎卡的 `ml_engine_state`）；v110 为 V6.8 S3-2（S3-c）：预测台账 `prediction_observations` 增加用途 `purpose`（ANALYSIS / SHADOW，用触发器校验）与影子 OOD 标记 `ood_flag`——数据引擎对候选模型的影子预测只写这张台账，现有 `coverage()` 口径（分析台账）不变；v111 为 V6.8 S4-2a：放大推演任务档案表 `scaleup_deduction_tasks`（任务 id 主键引用 analysis_tasks；放大倍数须为有限正数、绝对放大依据只存本地、建任务时已确认映射的冻结快照与哈希；基准任务 id 不加外键）；v112 为 V6.8 H18：约束规则表 `constraint_rules` 增加结构化绑定两列 `binding_form`（禁调 / 聚合量上下限 / 偏差限，NULL = 旧的纯文本规则）与 `binding_json`，两道触发器兜住「两列同有同无、形态合法、内容是 JSON、全局元规则不得带绑定」。 v113 为 V6.8 H14：待确认经验草稿台账 `experience_drafts`（来源任务 + 生成依据 + 状态 待确认 / 已确认 / 已忽略；同一来源唯一，状态由触发器校验）。 v114 为 V6.9 I3：原值层 `historian_raw_blocks`（每次导入全部位号列原值，只写不改）、回执绑定台账 `historian_receipt_bindings`（只追加）、重算作业 `historian_rebind_jobs` 与任务更正标注 `task_binding_corrections`。 v115 为 I3 独立复核修正：`source_profile_column_choices` 按映射版本保存显式列选择，受控模板不能覆盖已更正的对应、不导入或以后再说。 v116 为 I3c：`historian_corrected_windows` 保留已确认旧窗的更正标注，训练与数据分组排除旧窗，按更正数据新建并确认的窗才重新准入。 v117 为 G11：保存回执有效候选贡献，规范胜出与冲突按剩余贡献重判；冲突批次号改为历史数值引用，已裁决证据在回执删除后仍保留。不做贡献回填。 |
| ML 服务端口 | `17765` | `src/main/bootstrap.ts` 与 `ml/server.py` |
| 主应用 Electron 版本 | `43.2.0`（精确锁定） | 根 `package.json` 与 `package-lock.json` |
| CdpGateway Electron 版本 | `43.2.0`（精确锁定） | `CdpGateway/package.json` 与 `CdpGateway/package-lock.json` |
| 构建 Node / npm 前置 | `24.14.1` / `11.11.0`（精确锁定） | 两项目 `engines`、`.nvmrc`、`.npmrc` 与 lock root metadata |
| 常规完工门 | `npm run verify` | 根 `package.json` |
| 发布门 | `npm run verify:release` | 根 `package.json` |

## V6.8 D5 · 安装态 ML 效率实测（2026-09-24）

- 测量对象为本机已安装 CogniG 1.1.5 的打包侧车；安装根 `C:\Users\Administrator\AppData\Local\Programs\CogniG`，`app.asar` SHA-256 `3d36e1ecc03f78cf0d60593e689a3e5fd455ad0ab0cc6c1ececa192ce14ca688`，`ml_server.exe` SHA-256 `2017b7f6facca237f2f48e9eb063f9c677ceb34a686fb152bec0ae2bdf559dc2`。主机为 `Windows_NT 10.0.26200` x64、13th Gen Intel Core i5-13400、16 逻辑核、`34,033,348,608` B RAM。
- 有效 ML 路径测量：侧车冷启动至 health ready `4798.395 ms`；侧车训练 80 条固定合成样本用时 `1215.765 ms`；训练后同侧车对合成模型预热 10 次、测量 100 次预测，HTTP 往返 p50 `53.609 ms` / p95 `68.614 ms`。侧车峰值 Working Set `209.555 MiB`，峰值 Private Bytes `1149.410 MiB`，每 200 ms 采样共 52 次。分位数使用 nearest-rank（`ceil(p*n)-1`）。这些值只描述该安装二进制、该合成夹具与本机硬件，不外推生产模型、现场数据规模或其它硬件。
- 同次收据的随包模型预检为 blocked：其 `window_feature_schema=winfeat.v1`，当前侧车运行时为 `winfeat.v2`，原因码 `window_feature_schema_version_unsupported`。因此预测时延只取随后以合成数据在隔离副本新训模型的有效 XGBoost 路径；没有把阻断响应计入 p50/p95。测量仅回环请求，随包模型复制到临时 `ML_MODEL_DIR`，训练写盘隔离并已清理；0 次云端调用。原始收据：[`docs/V6.8/取证/D5-ML效率-2026-09-23T17-19-36-192Z.json`](V6.8/取证/D5-ML效率-2026-09-23T17-19-36-192Z.json)；复跑入口：[`scripts/ml-efficiency-benchmark.js`](../scripts/ml-efficiency-benchmark.js)，命令 `npm run perf:ml-efficiency -- --install-root "<CogniG 安装目录>"`。

## V6.8 启用（2026-09-23，Claude Opus 5.5）

- 负责人启用 V6.8，并拍板三处推翻既有裁定：正式模式建任务不再以已确认生产批次为前置（V6.0 F3）、表头对应允许操作员确认并事后治理（V6.7 J7 的一部分）、「本地佐证」章停用（P2-2）。依据与事实底账见 `docs/V6.8/业务调整决策与解决方案.md`。
- 切线只改文档：本文件 `active-status`、`CLAUDE.md`、`AGENTS.md`。未改业务代码、迁移、测试或模型配置，迁移 head、端口与版本锁定均不变。
- 仓库门禁结论只来自下方各段的落盘证据；V6.8 各项的完成记录写在其 list.md，不在此重复。

## V6.7 第二轮 Gate 2 真实安装态回归（2026-09-21，Codex）

- 本轮运行编号为 `R2-REGRESSION-J82-20260921-150128`。被测功能测试包为 `E:\cg-j82-regression-package-20260921-150128-r3\工智策 Setup 1.1.5.exe`，大小 `364,249,816` B，SHA-256 `59CAB7429E3873FC16F213D715E10DDD20F2E3FB8BBE03DFCCC0E3A04841670E`，Authenticode `NotSigned`；包内 seed DB 为 `198,815,744` B。证据目录为 `docs/V6.7/取证/运行产物/R2-REGRESSION-J82-20260921-150128/`。
- Gate 1 冷备目录 `C:\Users\Administrator\AppData\Roaming\工智策.R2-REGRESSION-J82-20260921-150128-pre-clean-install` 已在清洁卸载/安装验证后恢复为活动 userData；`阶段8-指纹-R2-J82-restored.json` 的总指纹与清洁安装前 `f711cdf007f616a00aba269880c4f68e6a2bc229b00152cf745cc78885721dce` 逐位一致。安装目录、快捷方式、HKCU/HKLM 卸载项均已清除，历史保护目录未触碰。
- J82 真实产品入口已通过：安装态登录后进入“系统设置 → 演示数据”执行清除，synthetic tasks/batches/samples/windows/snapshots 全部归零，`installed=false`、明细 `0`、toast 成功；独立 SQLite `foreign_key_check=[]`。4 个 `LEGACY_EXISTING` batches、54 个 samples、1 个 window 保留，符合正式存量保护边界。
- 首启证据：PRODUCTION Stage9 与 B7 均 `11/11`；DEVELOPMENT B7 `11/11`，但 Stage9 为 `9/11`，因为随包 `resources/seed-db/chemical-decision.db` 只读检查为 `user_version=93`、已存在 active `DEVELOPMENT` 档案（`created_by=系统`、`activated_at=2026-08-18 12:59:28`，档案表没有 `mode_source` 列）且含 `54` 条 `LEGACY_EXISTING` samples / `4` 条 legacy batches。该差距登记为新工件/语料基线问题 `J84`，不是 J82 修复回归；关闭首启分支通过。
- 因 J84，Gate 2 当前仍为 `🔴 FAIL（部分通过）`，Gate 3–9 本轮不继续外推；现场轴为 `NO_FIELD_CONCLUSION`，发布轴为 `No-Go`（未签名、未完成 provenance/SBOM）。本轮 0 次付费外部模型调用、0 次真实外部系统访问，未 commit/push。

## V6.7 阶段 11 · 四类遗留账结清（2026-09-20，Claude Opus 5 / 高推理强度）

- **`npm run verify` 落盘 `exit 0`**（主回归 `通过 1174 / 失败 0 / 跳过 37`，共 1211）；`test:docs-truth` exit 0、`test:doc-links` exit 0。**未新增迁移，head 保持 `v99`。**
- **跑了三次才绿，两次红各是一层**：第 1 次 exit 1（主回归 1173/1/37，`SMM5-UI-3`，与本轮改动无关，真因见下）；第 2 次 exit 1（主回归已绿，红在后段 `test:v61-b1-template-export`——我自己把已人语化的 message 又包了一次 gwApiErr，已回退）；第 3 次 exit 0；J81 修完**第 4 次**再跑，仍 exit 0（新门 `TC67-J81-FACTORY-MODEL` 13 项已在链内）。**第 1 次的红把第 2 次的挡在后面**：主回归非零退出时后面那串专项门根本不跑。
- 第 1 次那条红的真因：判据锚点写的是 `\n}\n`，而本轮为回退一版坏掉的批量改写跑过 `git checkout --`，仓库 `core.autocrlf=true` 会把工作区文件写成 CRLF ⇒ `}` 后面那个 `\n` 撞到 `\r`、整段失配。**它此前能过只是因为那个文件在这台机器上恰好还是 LF**，属"门的结论取决于环境而不是能力"。已把锚点改成行尾无关（`\n}\r?\n`），全仓库同形态另一处（`quality-aggregation.js`）一并修掉。
- **功能测试包（带随包语料）**：`release\工智策 Setup 1.1.5.exe`，**364 240 700 B**，`SHA-256 ccad400afe709882c27285bd…`（含 J81 修复的最终产物；J81 之前那一版为 `ce6bf1a4…`，B7/G11/G7/G8/L9b/D4e 六份收据出自该版，其后只叠加了 J81 一处主进程改动），`Get-AuthenticodeSignature = NotSigned`，打包落盘 `exit 0`。与干净包唯一差异是显式设了 `COGNIG_FIELD_TEST_SEED_DB` ⇒ 包内含 `resources/seed-db/`（主库 198 815 744 B）。
- **B7 装机态二元对照首次成立**：同一产物、同机、`explorer.exe <lnk>` 启动、零 `COGNIG_*`，只差首启第一屏一次选择——DEVELOPMENT 组语料真的植入（落款 `.seed-db-origin.json`、语料账号 `v65_seed_admin`、`historian_samples=216702`），PRODUCTION 组一条都没有且日志打「随包演示语料整段跳过」而非 `skip_no_corpus`。各 **11/11** 落盘 exit 0。
- **B 项 toast 欠账 184 → 5（净收口 180 处）**：判据从"冻结一个总数"换成「欠账硬断言 0 + 具名豁免表逐条核销（5 条，各带理由）」。存量清零后原来的空集防线（`total > 50`）改为对已知反例取样。⚠ 机械转换错了 3 处（把已人语化的 message 又包一次 ⇒ 原因被换成兜底串），**是完整 verify 里的 `v61-b1-template-export` 照出来的**，已回退并就地写清理由。
- **J81（P1）取证新照出、当轮按裁定②修掉**：全新正式机（`process_defs=0`、`ml_model_registry=0`）上 `ml:trainStatus` 曾返回 `model_loaded:true` / `readiness_code:ML_READY` / `sample_count:9523` + 完整指标，模型监控页据此显示「模型状态=已完成 / 数据池样本=9523 条 / R² 优秀」；同一时刻治理侧 `mlReadiness:get` 是诚实的（`runnable:false` + 阻断码 + 下一步）。修法：新增 `src/services/bundled-model-provenance.ts`，**出厂标记 + 本机零训练记录 + 无 approved/active 注册行**三条合取才压制，压制时 `model_loaded`/`sample_count`/`targets`/`metrics` 一并清零、就绪码换成 `FACTORY_MODEL_NOT_ADMITTED`，界面按「尚未训练」渲染。**叠加只在 IPC `ml:trainStatus` 一处边界**（服务层保持侧车原始事实，否则 `awaitTrainingOutcome` 会把刚训练完的模型判成出厂模型）。新门 `TC67-J81-FACTORY-MODEL` **13/13** 已接进 `verify:body`；**装机复验 7/7 落盘 exit 0**，含同产物对照（补一条本机训练记录后立刻恢复 `ML_READY`，验完即删）。红态收据 `docs/V6.7/取证/运行产物/stage11-p0-1b.json` 已随修复升级成"守住修复"。
- **边界**：本轮只闭合仓库门、装机态五份取证与 G11 两组许可对照；活动用户库已 `/MIR` 还原到冷备份基线（四个关键文件 sha256 逐位一致）。现场仍 `NO_FIELD_CONCLUSION`，发布仍 No-Go（未签名、无 provenance/SBOM），未执行 Git commit/push。

## V6.7 J82 修复隔离实证（2026-09-21，Codex）

- 迁移 head 推进到 `v100`：开发态合成 v2 证据快照仅在 `DEMO/DEVELOPMENT + SYNTHETIC_DEMO + pack_id` 三项同时满足时允许清除，PRODUCTION/C1 不可篡改保护保持；`demo-data-service` 补齐 schema 任务外键与历史无标记 task 列清理，并把 synthetic 清除置于内置演示清除之前。
- 隔离副本完整等待约 9.8 秒清除通过：2,640 tasks、216,648 samples、216,648 observations、2,225 snapshots 和所有 synthetic `pack_id` 行归零；legacy historian `4/54/1` 保留，`quick_check=ok`、`foreign_key_check=[]`。PRODUCTION 副本负向实证抛 `C1_SNAPSHOT_IMMUTABLE` 且事务回滚。
- 受影响回归 `tsc`、C1 快照、J72/J76 failure envelope、J3/J2 provenance、V6.5 S6 demo isolation、迁移可靠性均 exit 0。该结论只覆盖源码与隔离数据库，不外推真实安装态；未重新出包、未访问活动 userData、未 commit/push。
- v100 迁移产物登记补齐后，完整 `npm run verify` 取得 exit 0；主回归 `1174/0/37`（通过/失败/跳过），共 `1211`，并通过质量门、文档真值、文档链接和 J83 防回归。

## V6.7 J18–J29 收口实测（2026-09-13 夜，首客生产环境全链验收 D10/D13/M1–M4a，Claude Opus 5 / 高推理强度）

- **`npm run test:quality-gates` 落盘退出码见下**；`npm run verify` 完整链在该轮**仍未跑通**（主回归 Electron 段既有卡死，非该轮引入），故该轮**不宣称完整门禁通过**。**未新增迁移，head 保持 `v95`。**（**2026-09-17 更新**：完整链已首次取得落盘 `exit 0`，见下方 J30 段。）
- 本轮在**装机态真机**上把「稳态窗 → 生产批次 → 化验配对 → 训练出模型」这条链走通，途中定位并修复 **13 项缺陷（J18–J30）**。每项都有真机三侧证据、新门与回退反例，新门 8 道全部接进 `test:quality-gates`。J30（同窗上千行特征逐位相同）是其中最重的一条：实现从没消费过 `quality_lag_configs` 这份既有契约，修法是让实现执行契约并升 `winfeat.v2`（迁移 v96 登记、v1 标弃用不删）。
- **三条死路**（真实客户环境下无论怎么操作都出不去，而随包语料一律撞不到）：
  1. **正式训练永久不可达**（J21+J22）：准入查 `field_series`、生产链落 `import_receipt_field`，等级恒 UNASSESSED；就算认出等级也恒 C，而处理质量例外对准入零影响。
  2. **生产批次根本建不出来**（J18+J19）：受控事实模板的来源下拉四个中文选项全被只收 ASCII 的服务端拒绝；换掉之后，产品自己发的模板（登记行填满、末尾带空行）又被判"表头列数异常/超过读取上限"。
  3. **训练失败被记成成功**（J28）：`/train` 只保证入池，主进程拿它当训练结果 ⇒ 界面「已确认」、`model_training_runs` `validated`、审计成功，而 ml.log 写着「有效样本不足」，模型目录里一个模型都没有。
- **M4a（历史重大缺陷点）复核干净**：11 个训练目标全部是真实 `field_code`，模型文件名逐一对应，无旧大写码、无针状焦字段串味。
- **M4 的成色**：J30 修复并装机复验后重测。修复前 11 个目标 `r2` 全部 ≈ **−0.001**（同窗派生的 1351 行特征逐位相同，模型只能学常数）；修复后在同一份真机数据池上，**同分布随机 K 折 R² = 0.998**（RON，MAE 0.04），而产品默认的**按生产批次留出**是很大的负数（RON −412.97）——首客那三个批次是刻意造成不同苛刻度的，留出折内标签标准差只有整体的 1/8，R² 相对折内方差计算必然放大。当前可宣称的是「**同工况内很准、跨工况外推不可信**」，不是「模型可用」。装机证据：`docs/V6.7/取证/J30-装机复验2-真机取证.json`。
- 现场事实：FCC 工艺 / 14332 样本点（含 LIMS 420）/ 7 个导入回执 / 4 个生产批次 + 4 个生产周期窗 / 2 个已确认稳态窗（各自链到所属生产周期）/ 1351 条化验配对 / ML 数据池 1353 条 / 模型目录 `ml/models/fcc/` 已产出 xgboost 模型与 OOD 检测器。

## V6.7 J30 收口实测与装机复验（2026-09-14 凌晨，Claude Opus 5 / 高推理强度）

- **J30 已实现并装机复验**（负责人裁定「最优最彻底地改」）：训练样本的特征此前取整窗统计，同窗上千行逐位相同；
  修法是**让实现执行既有契约**（`quality_lag_configs` 的时滞区间 + 聚合方式），并升 `winfeat.v2`（迁移 **v96** 登记、
  v1 标弃用**不删**，存量模型工件按 v1 解释口径）、`label_pairings` 加契约哈希列、默认验证策略改按生产批次分组留出。
- **侧车侧新增第二道闸**：`/train` 携带 `window_feature_schema_hash`，入池样本盖 `_wf_hash` 随 `data_pool.json` 落盘；
  池内已有其它口径样本时整批拒收（具名 `ML_FEATURE_SCHEMA_MIXED`、零写入），`replace_pool` 放行；未打标的行不算冲突。
  门 `TC61-WINFEAT-013`；反例（把拒收改成恒假）实测 exit `1`，源码 sha256 逐位还原后复绿。
- **装机复验抓到并修掉三个新缺陷**：① 工件读写竞态（写侧持 `_artifact_lock`、读侧 `_restore_persisted_model` 一把锁都不持 ⇒
  冷启动预热撞上 8.3 MB 整池写盘，报「ML 工件哈希不匹配: data_pool.json」而事后磁盘与清单其实逐位一致）；
  ② 预热等待无条件烧满 240 s 冷启动预算；③ 稳态窗样本的批次身份查的是**同一次确认里更晚事务**才写的链接行
  ⇒ 分组列有空值、分组验证「配了等于没配」。
- **功能测试安装包（本轮重出）**：`release\工智策 Setup 1.1.5.exe`，**352 839 205 B**，
  `SHA-256 312f0327f45f3076831ff706cff4d47b78ff4dc24e59c9ef41acaed467cf7860`，`NotSigned`。
  包内 `app.asar` 与装机态 **SHA-256 相同**（`fb08332e…`）；包内 `ml_server.exe` 与仓内 `ml/dist` 那份相同
  （`a3baac56…`，本轮为修工件读写竞态重新冻结）。**发布轴不变**（无签名 / 无 provenance / 无 SBOM 绑定）。
- **装机三侧证据**：`docs/V6.7/取证/J30-装机复验2-真机取证.json`。数据池 1706 条样本 / 176 个不同标签时刻 /
  147 个不同特征向量 / **同一时刻出现两个不同向量的时刻数 = 0** / **空批次身份 0 条** / 契约哈希全体一致；
  收据 `validation_mode=group_batch`、`validation_available=true`；审计从 LIMS 导入到 `HISTORIAN_LABELS_PAIRED` 全链。
- **`npm run verify` 完整链首次取得 exit 0（2026-09-17）**：此前这条链从未跑通，结论一直是"主回归 Electron 段
  既有卡死、根因未定"。本轮推送门禁挡下后逐条归因，共修六条红（三条本轮引入：v96 未登记 `LATEST_PACK_ARTIFACTS`、
  S44 夹具前提被 J30 打破、J22 在"零例外行"时把 B 软化成 A；三条是钉死实现的既有门：S102-1 冻结 R40 修复前行为、
  p6 全文禁 `profile_id` 连 IPC 入参也禁、p6 钉死一句已被有意改掉的文案），修完完整链落盘 `VERIFY4_EXIT=0`，
  主回归 `通过 1172 / 失败 0 / 跳过 37`。**不外推**：只证明这台机器这次跑通，未证明历史那次卡死同因。
- **同轮修掉一个本轮引入的体验问题**：`awaitTrainingOutcome` 在侧车**从第一次探测起就连不上**时会空烧 180 秒
  预算才回「状态未知」。现在从头连不上 8 秒内如实早退（`unreachable` + "样本已入池、ML 没起来"），
  中途掉线仍等满预算；J28 门 ⑤⑥ 各守一半。
- **M4 成色的真实读数**见上文 M4 条目：同分布随机 K 折 R² = 0.998（修复前 −0.001），跨生产批次留出为大负数，
  当前只能宣称「**同工况内很准、跨工况外推不可信**」，不能宣称模型可用。

## V6.7 I1 收口实测（2026-09-12 深夜，Claude Opus 5 / 高推理强度）

- **`npm run verify` 落盘 `exit 0`**（主回归 `通过 1171 / 失败 0 / 跳过 37`，与同日 A1–G1、H1/H2 两轮逐位一致）。**未新增迁移，head 保持 `v95`。**
- 起因：负责人「模型治理里我选了顶部页签，看不出是选的哪个」。真机取证确认**四套页签的选中背景全是 `rgba(0,0,0,0)`**，只靠文字色 + 2px 下划线。
- **顺带查出既存缺陷**：驾驶舱场景页签（gwTabs）的下划线**一直是透明的**——`.gw-tabs > .tab` 与 `.tab.active` 特异性相同（0,2,0）而前者在后，覆盖了后者的颜色。
- 第一版修完负责人复看指出「怎么看是灰色的」：我把悬停写成了 `var(--bg-hover)`（弹层实心抬升色 `#252936`，蓝红差仅 17）。现统一为**悬停＝主色 9%、选中＝主色 22%**，全程无中性灰；暗色选中态合成后 `rgb(21,39,68)`，蓝红差由 37 提到 **47**。
- 新门 `test:v67-i1-selected-state` **49/49**，已接进 `verify:nightly`。判据可机器判定：**选中底色的 RGB 必须等于 `--accent` 的 RGB**（中性灰过不了）、悬停须同族且更淡、下划线须真的量得到；悬停用真实 `hover()` 取样。
- **两次自我纠错**：①判据第一版把正确颜色判成红——Chromium 对 `color-mix()` 返回 `color(srgb … / α)` 而非 `rgba(...)`，是探针解析能力不足；②截图第一版"先悬停再截"，拍到了 hover 高亮，易被误读成两个选中项。
- 同轮 `npm run test:ui` exit 0（13 页 × 双语，失败 0 / 警告 0）。
- 四轴不变：落在第一、二轴；现场继续 `NO_FIELD_CONCLUSION`，发布继续 No-Go。

## V6.7 H1/H2 收口实测（2026-09-12 晚，Claude Opus 5 / 高推理强度）

- **`npm run verify` 落盘 `exit 0`**（日志 19317 行；主回归 `通过 1171 / 失败 0 / 跳过 37`，与同日 A1–G1 那轮逐位一致）。**未新增迁移，head 保持 `v95`。**
- H1 专家诊断码：口径定为**中文 + 代号双显**（A 状态纯人语 / B 诊断码双显 / C 内部标识原样）。注册 **135 条诊断码 + 15 条动态前缀规则**，未登记数上限 **0**；英文词条由代号自动派生，中英不可能漂移。
- H2 演示语料显示名：`MARKER` 继续当机器键，新增 `DEMO_ACTOR`（演示种子账号）/ `DEMO_NOTE`（演示数据）只用于人读列与说明前缀。
- **本轮最贵的一条教训**：`imported_by` 既是人读的「导入人」列又是 8 处 SQL 过滤键，**只改写入端会让整条「导入 → 稳态窗 → 质量评估 → 训练准入」链查不到行**，最后炸在看似无关的 `数据等级 未评估 不可通过批准放行正式训练` 上。归因走的是「`git checkout` 回退确认 HEAD 绿 → 二分 → 从报错 dist 行号反查源码」。
- **同轮发现并修正了一条自己写出来的恒真断言**：正则写在 JS 模板字面量里，`\s`/`\?`/`` 先被当转义序列吃掉，实际永不匹配；注入反例时「反例进去门还是绿的」才暴露。改用 `String.raw` 后两条反例（真实缺陷 / 解析退化）均 exit 1。
- 测试侧连带伤先普查后动手：`target_summary` 前缀被 **8 个测试文件 / 9 处**按字面量依赖，本轮**只同步前缀、计数一字未变**；迁到 `data_origin` 需连带把计数基线 450 重标定为 456，属"调基线"动作，未夹带。
- 同轮 `npm run test:ui` exit 0（13 页 × 双语，失败 0 / 警告 0）；`test:v67-a1-token-evidence` **27/27**。
- 四轴不变：落在第一、二轴；现场继续 `NO_FIELD_CONCLUSION`，发布继续 No-Go。

## V6.7 A1–G1 收口实测（2026-09-12，Claude Opus 5 / 高推理强度）

- **`npm run verify` 落盘 `exit 0`**；主回归 `通过 1171 / 失败 0 / 跳过 37`，共 `1208`，与 V6.6 R65 那轮逐位一致。**未新增迁移，head 保持 `v95`。**
- **切线**：活跃状态源由 `docs/V6.6/list.md` 切到 `docs/V6.7/list.md`（负责人以 `docs/V6.7/问题汇总20260912.docx` 起线并同日逐条拍板）。V6.6 全部任务已 `✅`，无未完项承接。入口三处（`CLAUDE.md` / `AGENTS.md` / 本文件机器标记）同批同步，`test:docs-truth` 实测 exit 0——它确实拦下了漏改 `AGENTS.md` 与漏写两句声明。
- **四道新门接进 `test:quality-gates` → `verify`** 并在链内产出收据（verify 日志 19295–19316 行）：`css-var-check`（令牌可解析性 + 别名双主题对齐 + styles.css 裸 px 字号基线 45）、`table-align-check`（118 组表头逐列一致、44 组配不上为声明缺口）、`human-label-check`（174 个审计动作码全有中文名、228 条标签英文齐全、无自建映射表）、`demo-origin-check`（`data_origin` 唯一渲染入口且真实接入 ≥3 页）。
- **`test:v67-a1-token-evidence` 真机门 27/27**，已接进 `verify:nightly`（紧挨 `test:ui`，同属真机 Electron 段）。取证轮 **15/24 红**为修复前一次性收据，证据落盘 `docs/V6.7/取证/A1-令牌真机取证.json`：被引用却读不到值的 CSS 变量由 **42/42 → 0/41**；三张 Canvas 图由恒 `#000000` → 拿到真实主题色；审计中心柱状图柱子由 `rgba(0,0,0,0)` → `rgb(59,130,246)`；六格证据卡 `offsetTop` 由 `[298,310×5]` → 全 `298`。
- **同轮 `npm run test:ui` 冒烟 exit 0**（13 页 × 中英双语，失败 0 / 警告 0）——本轮改动覆盖 30+ 个渲染层文件，这是主要的回归证据。
- **两道既有门被升级（不是放宽）**：`context-security` 的 `--border-color` 断言由「只扫 styles.css」扩到「扫整个渲染层」（当年那个"已消除"结论在真机上是假的，JS 内联样式里还有 18 处）；`v63-r2-reachability` 由「等面板文本出现 `COMPLETED`」改为「同时等机器真相与状态徽标的人语」。
- **退出码纪律**：本轮四次 `verify` 中，后台任务通知报的码与落盘码**有两次不一致**（通知 0 / 落盘 1）。只认单独落盘后回读的那个数。
- 四轴：全部落在第一、二轴；现场继续 `NO_FIELD_CONCLUSION`，发布继续 No-Go。

## V6.6 R65 实测（2026-09-10，Claude Opus 5 / 高推理强度）

- **`npm run verify` 落盘 `exit 0`**；主回归 `通过 1171 / 失败 0 / 跳过 37`，共 `1208`，与同日 R64 那轮逐位一致。**未新增迁移，head 保持 `v95`。**
- 新门 `test:v66-r65-seed-reseed` **13/0**，已接进 `test:quality-gates` → `verify`（verify 日志第 18310 行可见，证明在链内跑过）。五条反例逐条注入均 exit `1` 且各红在指定断言上；`src/main/seed-db-residue.ts` sha256 前后一致，dist 回读无残留补丁。
- 本轮修的是**随包语料植入的判据主体**：由「目标机有没有库」改为「这个包是什么包」。带 `resources/seed-db/` 的一次性演示包现在自己检测落款、自动清残留（旧库封存、指向旧库的快照池直接删、旧 `ml/models` 一并封存）后重植；**干净包与正式包行为一字未变**（`seed-db` 目录不存在即 early return）。判据与清理集中在新模块 `src/main/seed-db-residue.ts`，不导入 electron。
- 新增数据目录产物两项，排障时会看到：落款文件 `.seed-db-origin.json`、封存目录 `superseded-<ISO时间戳>\`（只保留最近 1 份）。
- **出包侧一条实测教训**：`COGNIG_FIELD_TEST_EPOCH` 必须等于**生成那份 staging 清单时**用的 HEAD 提交时间，不是当前 HEAD。复用旧 staging 时传当前 HEAD 的 `%ct` 会在配置加载阶段就硬失败（`ML 信任清单非 canonical、重复、篡改或与工件不一致`）。反推办法：读清单里的 `generated_at` 折算 epoch。
- 四轴不变：全部落在第一、二轴；现场继续 `NO_FIELD_CONCLUSION`，发布继续 No-Go。

## V6.6 R64 实测（2026-09-10，Claude Opus 5 / 高推理强度）

- **`npm run verify` 落盘 `exit 0`**（日志 19237 行；主回归 `通过 1171 / 失败 0 / 跳过 37`，共 `1208`）。**未新增迁移，head 保持 `v95`。**
- 跳过数比 2026-09-08 那轮的 `21` 多 16 条，**逐条核对全部是 `ml_server 离线` 引发的段级跳过**（SGX6/S81/S64/S121/P6/SMT1-4/predict）——本机未起 ML 侧车，非回归；总数 `1208` 与 `1210` 的差额同源（一个段级 skip 只计 1 条，ML 起着时该段内是多条）。**下次比对这两个数前先确认 ML 侧车状态，否则会把环境差异当成回归领项。**
- 本轮修的是 legacy 基线「这是不是老库」的判据（现场启动失败根因，见 `docs/V6.6/list.md` 的 R64）、A1/A2 搬家漏搬 WAL 伴生文件、以及 `target_in_use` 与 `legacy_residue` 的语义合并。三条反例逐条注入均 exit 1，源码字节级还原后 dist 回读无残留。
- 四轴不变：全部落在第一轴；现场继续 `NO_FIELD_CONCLUSION`，发布继续 No-Go。

## V6.6 收口实测（2026-09-08 夜，Claude Opus 5 独立复核）

- **`npm run verify` 落盘 `exit 0`**（主回归 `通过 1189 / 失败 0 / 跳过 21`，共 `1210`；无 `SOURCE_POLLUTION`；日志完整 19139 行）。**`npm run test:v65-heavy` 整链落盘 `exit 0`**。两个数都取自单独落盘后回读——本轮七次 `verify` 跑动中，后台通知报的码与落盘码**没有一次完全一致**（最戏剧的一次通知报 `exit 3`、落盘为 `-2147483645`＝Windows `STATUS_BREAKPOINT` 进程崩溃）。
- **本轮唯一一次真实失败是 `R59`，由复核补跑主链暴露**：`test/v65-s2-seed-entry.js` 硬断言 `keyCounts.predictions === 800`，而 R52① 按裁定把 `expectedPredictionObservations` 调到 820，该门挂在 `test:v65-light` → `verify:body`，**整条主链因此是红的**。R52 按分级验证只跑专项门与 `build`、未复跑完整 `verify`，故未被发现。**教训：改共享数据契约（生成量）时下游可能有硬编码断言，分级验证的「C 级上界」在这里不够。** 修法不是把 800 改成 820（下次再调又红），而是让断言引用 `readPlan()` 的权威计划，守「落库数必须等于计划声明数」这一能力；反例把生成器循环改为 `-1` 并删 `tsbuildinfo` 重编译后实测 `exit 1`（`计划=820，实得=819`），恢复后源码字节级还原、dist 回读残留补丁 `0`。全仓库已普查，硬编码该量的断言只此一处。
- **R39 的 golden 处理值得作为范例记录**：①**先修比对方法再归因**——`compareContract` 把数组当普通对象递归（下标即键），而冻结的是 `sortedKeys()` 有序键集合，插一个新键会让其后每项挪一格，首跑 `159` 处偏移中 `121` 条是错位噪声；改按值匹配后为 `38` 处，归因在真实差异上做。②四类逐条给证据：缺键用 `git log -S` 定位引入提交，数值漂移用**平移输入时间戳**而非短间隔连跑证明收敛。③**「缺陷被修好」不等于「刷掉就完事」**——W-9/W-10/W-11 冻结的是缺陷，修好后必然转红，但删掉或整体刷新等于把新能力交给没人看守；三条**就地升级**为守住修复后行为的 B-5/B-6/B-7，原文以注释保留。④该门由孤儿改为接进 `test:v65-heavy` → `verify:nightly`。**离线 golden（`offline-baseline.golden.json`，G2 收口时 +8 行纯新增）与在线 golden 是两份文件，本条未动离线夹具一个字节。**
- **R58 普查了 `ml/tests/` 全部 8 个文件**（不只被点名的一个），查出 3 处红：`test_v55_validation.py`（登记项）、`test_v60_b1c_cqr.py`（**同一根因的第二处实例，登记时未发现**）、`test_v60_similar_batches.py`（**不同根因**：缺 `_ML_ROOT` sys.path 补回且无 `__main__` 入口，**结构性地从未被任何方式执行过**）。全部判 A 接进链而非退役——`find_similar_batches` 被 `ml/server.py` 与 `ml-bridge-service.ts` 真实调用，不存在「能力已不存在」这一事实。
- **接线复核**：`test:v62-g1-characterization-online` 与 `test:v66-r58-ml-tests-orphan` 均挂在 `test:v65-heavy` 链尾并在本轮整链跑动中**真实产出收据**（前者 `[V6.2 G1] 在线 ML 现状表征基线通过`，后者 `V5.5 M1/M2 validation tests passed`），不再是孤儿门。
- 四轴不变：本轮全部落在第一轴。**G1/G2 的运行时可达轴仍未作声明**（未做 Electron 真实页面点击取证）；现场继续 `NO_FIELD_CONCLUSION`，发布继续 No-Go。

## V6.6 第二轮独立复核（2026-09-08 晚，Claude Opus 5）

- **`npm run test:v65-heavy` 整链落盘 `exit 0`——这是该链第一次全绿。** 此前它因 R52 登记的两处既存红（语料 `trust_score` 798<800、R41 依赖未拉起的在线 ML 侧车）恒红；R52 两处修复后**执行者按分级验证未复跑整链**，由本轮复核补跑。**修好上游后没有冒出任何从未执行的下游失败**（曾担心的「长链上游红＝下游没跑」本次未发生）。
- **同轮坐实四个 ML 门此前从未在链里执行过**：`test:v66-r47-uq-determinism` / `-r53-windowed-metrics` / `-r55-boost-earlystop` / `-r57-log-encoding` 均挂在 `test:v65-heavy`（**不在 `verify:body`**，只经 `verify:nightly` → `test:v65-heavy` 进链），而该链此前恒红。本轮整链跑通后四门首次在链内产出收据：`TC66-R47-UQ-DETERMINISM GREEN`、`TC66-R53-WINDOWED-METRICS GREEN` + `(ui) 7/7`、`TC66-R55-BOOST-EARLYSTOP GREEN` + `(acceptance) 5/5`、`TC66-R57-LOG-ENCODING GREEN`。G1/G2 图谱门则确在 `verify:body` 内。
- **复核确认的三条红线**（均为规格写死项，逐条查源码）：①R52 门槛 `trust_score:800` **一字未动**，只把夹具生成量 `expectedPredictionObservations` 由 800 调至 820（调门槛是放宽验收、调生成量是留余量，性质相反）；②R55 主模型 CV 与全量都用代表轮数 `_boost_rounds`、q10/q90 折外与全量都用上限轮数，**两条链各自同口径无错配**——分位数模型不跟随代表轮数是有意为之且给了实质理由（代表轮数来自平方误差目标的早停，移植到 pinball loss 没有依据）；③R53 的 `finite_sample_quantile` **未被改动**，组内仍是标准 split conformal，覆盖率保证未退化，组样本不足时回退全局并如实标 `global_fallback_group_unavailable`。
- **R53 纠正了复核方给出的方向缺陷**：原方向建议「按最近 3/6/12 个月分层」，而这三个窗口是**嵌套**的（3⊂6⊂12），同一校准点会被多个组重复使用、组内覆盖论证不成立。实现改为要求**互斥**标签并加断言，且互斥性用**未经分组的入参计数**作独立基准（用分组结果自己证自己是恒真的）。
- **R55 验收口径落地形态**：阻断写在 `model-registry-service`，判据 `if (!(r2 > 0))`（而非 `r2 <= 0`，故 `NaN` 同样被拦），覆盖注册/晋级/激活；「缺 R²」与「R² 不达标」是两条不同阻断原因，不混。

## V6.6 独立复核实测（2026-09-08，Claude Opus 5；**复核方亲测部分与引用部分已分开标注**）

- **本次复核亲自实跑并取得 exit 0 的门**：`test:v66-g1-graph-viz`（后端 exit 0 + UI `8/8`）、`test:v66-g2-graph-viz`（`TC66-GRAPH-VIZ-2 8/8`）、`test:v66-r47-uq-determinism`（`Ran 6 tests OK`，S1–S6 全过）。Electron 门一律用 `spawnSync(require('electron'), …)` 起——**PowerShell 直接跑 `electron xxx.js` 会得到 0 字节日志加假 exit 0**，本轮实测踩到过一次，差点把真反例误判成恒真。
- **完整 `npm run verify` 复核方两次均未取得结论**，落盘退出码都是 `73`（`EXIT_ALREADY_RUNNING`）：第一次开头即被拒，第二次已获锁并跑到 6666 行后被并发进程夺锁。同期实测确有另一批 node/electron 在跑。**这是复核方与执行者的并发冲突，不构成对交付质量的否定结论**；完整门以执行者各任务完成记录中自行落盘回读的退出码为准。
- **引自完成记录（非复核方亲测）**：G1 轮 `npm run verify` 落盘 exit 0、主回归 `通过 1164 / 失败 0 / 跳过 38`。
- **复核确认成立的**：六个 `test:v66-*` 新门**全部接进 `verify:body`**（逐条 grep，无孤儿门）；R47 修复真实（`compute_time_decay_factors` 以池内最新样本为基准、全程不读时钟，残留 `datetime.now` 仅用于样本入池采集时刻，属数据属性而非训练基准）；G1 冻结的六态在服务端齐全、渲染层与新模块**全为映射无重新判定**，缺省回退 `NO_PREDICTION`；G1/G2 渲染层搬进 `src/renderer/pages/process-graph/uncertainty-propagation.js` 后 **UI 门跟着改为「段落断言读模块、接线断言读主文件」，未被拆分打瘫**（`readFileSync` 缺文件即抛，fail-loud）；R52/R53/R55 三项移交**全部落地**且带实测证据（R52 用 `git stash` 退回 HEAD 复跑确认与 R47 无关，R53 在代码留 `metric_weighted=false`）。
- **反例经抽查非恒真**：R56 的 A 组是**负面对照**（代码加回但保持不可达 → 门绿），证明门守的是「不得出现虚假 holdout 验证证据」这一能力而非「那几行没了」；R47 主动如实标注 S1 对本 bug 无鉴别力，并另做反例 B 证明「删掉加权换确定性」这条捷径必须由 S6 拦。
- **本轮复核补立** `R57`（GBK 控制台吞 ML 训练日志，`R²` 的 `\xb2`）。G1/G2 交付的是第一轴；**运行时可达轴两项均未作声明**，不得据 `✅` 宣称页面旅程可完成。四轴不变：现场 `NO_FIELD_CONCLUSION`，发布 No-Go。

## 最近一次完整实测（V6.5 R1–R10 第三轮复核收口，2026-08-15）

- R1–R6 既有复核事实继续有效；本轮按交接提示词的顺序完成 R7 → R8 → R9 → R10。每个预诊断缺陷先在旧交付副本或故障注入副本上取得真实红态，R10 则按规格只做取证，不预判为缺陷。
- **修复后完整 `npm run verify` 实测 exit 0**；同轮 `npm run build`、`npm run ipc:contract`、`npm run test:docs-truth`、`npm run test:doc-links`、`git diff --check` 均 exit 0。R6 集成的 `TC65-R7-R10-UI` exit 0，真实可见登录、renderer → preload → IPC readiness、任务编码和 dashboard 取证均在隔离交付副本完成。
- R7 最终副本的 `users` 为 `5` 行，`argon2id` 哈希为 `5` 行，占位哈希为 `0`；同一真实 `auth:login` IPC 对占位哈希返回 `Invalid hash`。演示账号写入 manifest，但仅限 `SYNTHETIC_DEMO` 交付副本，不是现场或生产凭据。
- R8 三张 readiness 卡经真实 renderer → preload → IPC 路径取得 `production_ready=true`；删除配置返回 `PRODUCTION_THRESHOLD_CONFIGURATION_MISSING`，没有 active 模型时显示诚实的“尚无已发布模型”文案且不伪报缺配置。
- R9 最终库的 `analysis_tasks` 总行数为 `2644`，其中 `SYNTHETIC_DEMO` 任务 `2640` 条覆盖 `36` 个月、编码月份错位 `0`；其余 `4` 条保留的 `LEGACY_EXISTING` 行不回填、不纳入本轮合成任务编码断言。`analysis_tasks.task_code` 的 `UNIQUE` 约束仍在；将合成任务日期坍缩到生成日后同一判据真实变红 `2568` 条。
- R10 从实际 dashboard 导航项点击后采样 `0/100/250/500/1000/2000/4000/8000/12000ms`，首次形成完整主网格且无骨架/图谱加载为 `493ms`，最终 `page_errors=[]`、`console_errors=[]`；截图位于 `E:\GitHub\Cogni-G-field-delivery-2026-08-15-r7-final-3\r7-r10-evidence\dashboard-final.png`。本次未复现旧探针约 `4300ms`，不把 `493ms` 外推为固定性能承诺。
- R7–R10 最终交付目录为 `E:\GitHub\Cogni-G-field-delivery-2026-08-15-r7-final-3`，manifest 标记 `SYNTHETIC_DEMO` / `NO_FIELD_CONCLUSION`，主库 `user_version=91/quick_check=ok`，独立恢复为 `COMMITTED` 且 readiness 摘要相等；活动用户库只读核验仍为 `v90/quick_check=ok`，未被演示数据改写。现场连续运行、真实权限/介质、RTO/RPO、签名发布和最终 Go/No-Go 仍不由本轮仓库门推出，未执行 Git commit/push。
- **R11 主协调者独立复算（2026-08-15，Claude）**：`npm run verify` 自行重跑 exit `0`（退出码单独落盘后回读）。R7 的 5 行哈希用 `argon2Verify` 逐个实证——`V65SeedAdmin@2026!` 全 `true`、错口令全 `false`；R9 的 `2640/36 个月/错位 0` 用独立 SQL 复算一致；R10 收据文本确含 `在办任务 339`、`需人工介入 149`、18 节点工艺图、`经营 4,578,646.08`、`能力 8/8 已解锁`，故“能填满”成立。三个红态模式实跑：`red-r7` exit `0`、`red-r9` exit `0`、**`red-r8` exit `1`（修复前一次性收据，已在测试文件头标注，非回归）**。
- **R11 修正与反例**：渲染层拆出 `registry_error`，`modelRegistry:list` 失败不再被写成“尚无已发布模型”；`TC65-R7-R10-UI` 新增 R8-④ 改名注入真实 `MODEL_REGISTRY_LIST_FAILED`，绿态 exit `0`（`registryError` 3 张 / `noActiveModel` 0 张 / 还原后 `productionReady` 3 张），**回退该修复后同一门实测 exit `1`**，断言非恒真。删除永远跑不通的孤儿脚本 `test:v65-r7-r10-ui`。
- **R10 数值的稳定性边界**：主协调者本机复跑同一门，首次填满为 `2305ms`（Codex 那次为 `493ms`）。两次都无骨架残留、无 `pageerror`/`console.error`，故 R10 “能填满”的结论不变；但该毫秒数**随机器与同会话前序操作大幅波动，不得当作性能基线或验收阈值**。

## 最近一次 V6.5 第四轮定向实测（R12–R13，2026-08-15）

- 旧交付副本先红收据均从真实 renderer → preload → IPC 取得：`TC65-ECON-PRICE-COVER` 返回 `missing_price_count=6 / missing_binding_count=0`；`TC65-REJECTION-SEDIMENT` 返回 `draft_rule_count=0`，同库有 `505` 条 rejected recommendations 和 `32` 条 manual rules。两条红点分别承载在旧交付数据/生成链路，不是放松断言后的形式红。
- 修复后新隔离交付目录为 `E:\GitHub\Cogni-G-field-delivery-2026-08-15-r12-final-2`。`TC65-FIELD-ARTIFACT` exit `0`：seed-factory CLI exit `0`，主库 `user_version=91`、`quick_check=ok`，`historian_samples=219000`、`production_batches=2190`、`steady_state_windows=2262`、`economic_prices=324`；备份三件套同一 `backup_id`，独立恢复 `success=true/state=COMMITTED`，readiness 摘要相等，集成的 R7–R10 UI 门 exit `0`。
- `TC65-R12-R13` exit `0`。R12 真实 dashboard 返回 `missing_price_count=0 / missing_binding_count=0`；临时副本删除 active book 的 `demo_fcc_slurry` 36 个价格版本后返回 `missing_price_count=1 / missing_binding_count=0`，反例成立。
- R13 真实规则 IPC 返回 `draft_count=1`；草稿 `id=44` 保持 `source='auto_from_rejection'、enabled=0`，来源为 recommendations `910,911,912` / task `2644`。临时副本删除全部来源推荐后，真实 `countDraftRules()` 返回 `0`，来源删除反例成立。300 条既有 A/B/C 反馈比例仍保留 `0/1、1/3、4/5`。
- 为保留合成历史事件时间，正式决策工作流新增可选 `decision_at` 回放参数；普通用户决策仍默认当前时间。未新增迁移，活动用户库仍只读核验为 `v90/quick_check=ok`，本轮没有使用旧 Excel 时序样本作稳态窗/配对判断；所有新数据均为 `SYNTHETIC_DEMO`，不推出现场、发布或最终 Go/No-Go 结论，未执行 Git commit/push。
- 完整 `npm run verify` 在本轮实现收口后真实取得 exit `0`；完整门中的迁移/故障注入日志均由对应反例断言消费，不能单独当作本轮失败。活动用户库未被完整门写入。

## R14 主协调者第四轮复核修正（2026-08-15，Claude Opus 5）

- 迁移 head 由 `v91` 推进到 **`v92`**：驳回沉淀草稿的来源血缘从 `constraint_rules.rule_description`（用户可见**且可编辑**的自由文本）迁出到 `constraint_rule_rejection_sources` 关联表，并一次性回填既有草稿、从描述摘除标记。DDL 事实源随之 `197→199` 表 / `2225` 列。
- 🔴 修掉 `decision_at` 的渲染层伪造面：`recommendation:decide` / `decideBatch` 原样展开渲染层入参，而该字段写的是 `recommendations.updated_at`——专家决策时刻。**回退修复后反例门实测 exit `1`，伪造的 `2000-01-01T00:00:00.000Z` 确实落库**，洞是实的。
- 🔴 `test/v65-r12-r13.js` 原本没有 npm script、不被任何链引用，已并入 R6 工件门按文件名 spawn。
- 草稿判据由 `all` 改 `some` 并统一为 `liveDraftRuleIds()` 单一事实源，驾驶舱与规则中心不再各说各话；顺带修掉规则中心读 `draftRes.count`（少一层 `data`）导致 Tab 徽标从未点亮的既有缺陷。
- **本轮自查出并修正了一条自己写的恒真断言**：`decision_at` 反例第一版没传 `expected_decision_status`，调用被并发校验挡在写库之前（`call.ok=false`），剥不剥离都会绿。修正后断言要求"调用真成功 + `updated_at` 真被改写 + 不是伪造值"三条同时成立。
- **本轮自己引入又修掉一个迁移缺陷**：v92 首版的断言无守卫地查 `constraint_rules`，v1/v2 老库夹具跑到该版本时此表尚未建立 → 整包回滚，完整 `verify` 实测 exit `1`（`1222/2`，两条均为 M4 老库升级链）。已用 `tableExists` 守住；另实测确认 SQLite 允许 `CREATE TABLE` 引用尚不存在的父表，FK 声明不是原因。
- 实测：**完整 `npm run verify` exit `0`（`1224 通过 / 0 失败 / 33 跳过`，共 `1257`）**；`npm run build`、`test:docs-truth`、`test:doc-links`、`i18n:check`、`ipc-new-handler-gate`（730 channel）、`git diff --check` 均 exit `0`；`TC65-R12-R13` 在 v91 旧交付库上 exit `0`（开库即实跑 v92 迁移与回填）。R15/R16 已在下一轮完成，四轴不变：现场仍 `NO_FIELD_CONCLUSION`，发布仍 No-Go；未执行 Git commit/push。

## 最近一次 V6.5 R15–R16 定向实测（2026-08-16）

- **修复前红态**：旧交付副本 `E:\GitHub\Cogni-G-field-delivery-2026-08-15-r12-final-2` 只读复核中，`TC65-CORPUS-DIVERSITY` exit `0` 捕获 `2` 组 target/direction、锚点 `v65_rejection_sediment_anchor` 不在字段字典且有 `3` 条建议；`TC65-NO-FUTURE-DATA` exit `0` 捕获未来任务/批次 `36/30`，最大日期 `2026-08-30`。
- **最终隔离交付物**：`E:\GitHub\Cogni-G-field-delivery-2026-08-16-r15-r16-final-5`，主库 `chemical-decision.db`，manifest `v65-field-artifact-manifest.json`，三件套在 `backups\`，独立恢复目录为 `restore-check\`。`TC65-FIELD-ARTIFACT` 真实 exit `0`；CLI exit `0`；主库 `user_version=92`、`quick_check=ok`、`historian_samples=216312`、`production_batches=2190`、`steady_state_windows=2261`、`economic_prices=324`；恢复返回 `success=true/state=COMMITTED` 且 readiness 摘要相等。
- **R15 绿态**：`TC65-R15-R16` exit `0`；四组真实 target/direction 为 `h101_outlet_temp 509/405`、`dc101_top_pressure 200/50`、`c101_top_temp 150/50`、`calcination_temp 50/0`；`h101_outlet_temp` 驳回率为 `79.57%`，草稿 `id=44` 的来源字段全部在 `field_dictionary`，未知来源 `0`，锚点建议 `0`。临时副本将语料塌回单一 target 后 distinct 为 `1` 且判据为 `green=false`。
- **R16 绿态**：同一 `TC65-R15-R16` 收据以生成日 cutoff `2026-08-16T23:59:59.999` 复算，未来任务 `0`、未来批次 `0`；任务时间轴 `2023-09-01T00:00:00`–`2026-08-16T12:00:00`、36 个月；批次时间轴 `2023-09-01T00:00:00`–`2026-08-16T23:30:00`、36 个月、跨度 `1080.9791666665114` 天。
- **同链子门**：R6 同次实跑的 `TC65-R7-R10-UI`、`TC65-R12-R13`、`TC65-R15-R16` 均 exit `0`；R7/R8/R9/R10、R12/R13 的临时副本反例均由收据记录。动态三年跨度和历史切片密度补偿都只作用于 `SYNTHETIC_DEMO` 隔离生成，不回填或重导活动库。
- **边界**：本节事实只证明仓库生成链、隔离交付库、真实 renderer/IPC 门和恢复演练；活动用户库未修改，R5 存量数据仍按“不回填、重导即可”处理，未使用已导入 Excel 时序样本作判断。不能外推现场连续运行、真实权限/介质、签名发布、生产批准或最终 Go/No-Go；未执行 Git commit/push。

## R17 主协调者第五轮复核修正（2026-08-16，Claude Opus 5）

- **未新增迁移，head 保持 `v92`。** R15/R16 经独立复算成立（四组 target/direction 全在 `field_dictionary`、`h101_outlet_temp` 自然到 `405/509=79.6%`、聚合门未下调、未来行 `0/0`、跨度 `1080.98` 天 / 36 个月 / 2190 批次），两个红态夹具重跑均 exit `0`，R15/R16 门确已挂进 R6。
- 🔴 **「一键清除演示数据」在任何交付规模的库上都抛异常，且从来没有跑通过**。`demoDataService.clearNeedleCokeDemoData()` 在 `-r15-r16-final-5` 上实跑得 `RangeError: Maximum call stack size exceeded`（栈顶 `deleteIn`）：该函数一个 id 一个占位符拼 `IN (?,?,…)` 再 `run(...values)` 展开成函数实参，而该库 `historian_observations` 有 **216312** 行。两条上限均为实测而非估算——SQLite `SQLITE_MAX_VARIABLE_NUMBER` 二分得 **32766**（超一个即 `too many SQL variables`），V8 实参展开在 **12.5 万~15 万之间**抛 RangeError。**非本轮引入**：上一版 `-r12-final-2` 有 219000 行，同样会崩。缓和点是整段在 `db.transaction()` 内，fail-closed 而非删一半。已改分块（`ID_CHUNK=900`）并把逐 id 探测（交付规模 = 21.6 万次语句编译）并进 DELETE 的 `NOT EXISTS`；修复后同库 **2753ms 跑完**，删 216312 观测 + 216312 回执 + 216312 样本 + 2190 导入批次 + 2190 生产批次 + 2644 任务，全库 `pack_id` 残留 `{}`，二次清除删除数 `0`。
- **门在小夹具上是恒真的（本轮核心教训）**：`TC65-DEMO-ISOLATION` 只生成 `spanDays:3` = **6 个批次**，「一键清除仍彻底」在这个规模上无论实现对错都成立。修法不是拉长生成（会把门拖成分钟级），而是**把规模变成被检验的维度**：生成后注入 33000 条观测把 id 列表撑到 **33600**，并**先断言该数字确已越过 32766**，否则反例自身恒真。
- **沉淀草稿此前完全不在清除边界内（R13/R15 新造）**：`constraint_rules` / `constraint_rule_rejection_sources` 都不在删除清单里，而规则表既无 `pack_id` 也无 `data_origin`，S6 的 `markerResidue` / `originResidue` 两个探针**结构上看不见它**。已在 `clearSyntheticSeedData` 内补上，判据与 `ruleRepository.liveDraftRuleIds()` 同源——只删"曾引用演示建议且现已无任何来源"的草稿，**混合来源的草稿必须存活**。
- **V6.5 重门不在 `verify` 链内（范围经自我更正后缩小，`package.json` 最终未改）**：`test:v65-heavy`（s3-s5 / s7-s10 / s11 / s12）与 `test:v65-r6-field-artifact` 确实无人调用。**但我第一版把范围判成了"全部十个门"并据此往 `verify:body` 插了一行，已回退**——错因是展开脚本依赖时从 `verify` 起算，而 `verify` 就是 `node scripts/verify-runner.js` 一句、不含任何 `npm run`，从它出发必然一个门都找不到；正确起点是 `verify:body`。实际 **`test:v65-light`（s1+s2+s6）早已挂在 `test:quality-gates` 内**，本轮新增的规模/草稿边界断言从一开始就在强制门里跑（同一次 verify 日志中 S6 收据出现两次，即重复接线的证据）。**教训：判"某个门在不在链里"必须从链的真实入口展开，`verify` 这种 runner 型入口会给出全假阴性。** heavy 与 R6 工件门属发布路径量级（heavy 实测跑到 s11 已 **29 分钟**，为给 verify 让机器主动终止，s11/s12 本轮**无结论、非失败**），归宿是 `verify:release` 还是独立发布门涉及发布边界口径，**已作为待裁定项登记，本轮未改**。
- **三个红态全部实证，非恒真**：RED-A（取消分块）exit `1` / `too many SQL variables at deleteIn`；RED-B（去掉草稿清理）exit `1` / `残留在规则中心 1 !== 0`；RED-C（草稿一律删光）exit `1` / `误删了仍有用户侧驳回证据支撑的草稿 0 !== 1`。
- **本轮踩到并记下的陷阱**：把红态补丁打在 `dist/` 再用 `npx tsc` 恢复——`tsconfig.json` 开了 `incremental`，源码未变时 tsc **直接跳过 emit**，补丁原样留着，造成一次假红。`npx tsc --force` 不是合法用法（`--force` 只配 `--build`）；正确做法是删 `tsconfig.tsbuildinfo` 再编，并**回读 dist 确认补丁消失**。
- **实测**：**完整 `npm run verify` 落盘 exit `0`（627 秒；主回归 `通过 1224 / 失败 0 / 跳过 33`，共 `1257`，与上一轮持平）**；`tsc`、`npm run test:v65-light`（16 秒，三门全 GREEN）、`test:docs-truth`、`test:doc-links`、`git diff --check` 均 exit `0`。S6 收据在 verify 日志中恰好出现 1 次，复证它经 `test:quality-gates` 在链内。
- **一次不予援引的红（过程记录）**：第二次完整 `verify` 落盘 exit `1`，卡在 `test:v63-r2-reachability` 的 `page.waitForFunction: Timeout 40000ms exceeded`。判为负载敏感、非本轮回归，依据三条：同次主回归仍 `1224/0/33`；同源码的前一次完整 verify 该门通过；单独复跑两次均 exit `0` 且**仅 12 秒**，离 40 秒预算很远。贴界值问题此前已登记为 O64-6，未量过耗时分布前不调数字。**后台任务通知那次回报的是外层复合命令的 "exit code 0"，成败一律以落盘文件为准。**
- 四轴不变：现场仍 `NO_FIELD_CONCLUSION`，发布仍 No-Go；活动用户库未修改，未执行 Git commit/push。

## R27–R31 主协调者第七轮复核（2026-08-17，Claude Opus 5）

- **未新增迁移，head 保持 `v92`。** 复核方式：本机重跑 `npm run build` exit `0`、`npm run test:v65-r6-field-artifact` exit `0`（退出码单独落盘后回读），生成独立工件后按合成包限定范围重扫（40 表 / 606 列），再把交付的扫描器分别指向新旧两个交付库做对照。所有数字取自只读副本实算，未采信交付记录里的汇报值。
- **确认为真修的部分**：R20 活性门在同一 Electron 窗口内经真实 IPC 完成驳回后重读，进程级冻结会当场失败；R21 抽出共享 `actionDirectionLabel` 并接 `_resolveScopeName`，两个数字改标「当前语料驳回」/「触发时锚定来源」；R23 的 v2 要求 `derivation_source='SERVER_DB_FACTS'` 且带真实规则/限值行，摘限值反例实测仍 fail-closed 到 `NO_LIMIT_DEFINED`；R24 的缺陷经 data-factory pipeline 注入并由真实 `preflightConfirm()` 返回阻断码；R25、R22 为全量修复（`exact_mismatch_count=0` / 四操作者四班次三供应商）；R6 对每个子门硬断言退出码。
- 🔴 **R27：R19 的修复自己引入了一个 P1。** `seed-factory/service.ts:1754` 在目标字段被 R19 铺开后，仍把单位、建议范围、执行值硬编码为温度的 `498, 502, '℃'`。实测新工件：`dc101_top_pressure`（字典单位 **MPa**、historian 实际量程 **0.141–0.275**、51940 样本）的 **200 条**建议显示「升高到 498~502 ℃」，`final_execution_value` 记为 500~502；`r.unit <> f.unit` 计数 **200 / 909（22%）**。决策中心至少五处渲染 `r.unit`（含经济标签「元/℃」）。**无任何门发现，包括 R18/R19 自己的门与 R26 扫描器。**
- 🔴 **R28：R26 交付的不是扫描器，收口条件不成立。** `scripts/v65-degeneracy-scan.js` 实为 **6 条硬编码检查覆盖 3 张表**，而 R26 原文要求固化的是本次那把 177 表 / 858 列 / 低基数列两两函数依赖的通用扫描。两个对照实测：**指向第六轮那个已证明退化严重的旧库**报 `RED` 5 条，全是 R26 自己列的"余下常量项"，**R22/R23/R24/R25 一条报不出**；**指向新工件**，通用尺子按包限定后仍有 **109 条常量列 + 85 条全 NULL 列**（已排除设计性单值），扫描器覆盖 **0 条**。故 `unresolved_findings=[]` 目前只等价于「R26 那 5 条不在了」。R27/R29/R30 均是在扫描器报 GREEN 的同一个库上用通用尺子捞出来的。
- **R29：只修被点名的那一列。** `material_lots.supplier_id` 1→3 而 `quantity` 730 行**仍恒 1800**（R22 原文与 supplier_id 写在同一行文字里）；`causal_edges.parent` 1→4 而同表 `p_value` 恒 `0.01`、`sample_count` 恒 `300`（每条因果边携带完全相同的显著性统计，扫描器专门查了这张表的 parent）。加上 R27 共三处。
- **R30：四处新的「有机制无数据」**（R22 命名的形状）：`historian_import_mapping_receipts` 2190 行全 `LEGACY_UNSCOPED` 且 profile/template/revision/审批人全 NULL（V6.1 B7/B8 映射治理零数据）；`data_quality_events` 9954 行 `resolved` 恒 0、`resolved_by/at` 全 NULL；`execution_feedbacks` 303 行标 `completed`+`COMPLETE` 但 `actual_quality_json`/`actual_revenue`/`execution_trajectory_json` 全 NULL；`recommendations` 909 行的 evidence/citations/action_package 七个 JSON 列全 NULL。
- **R31：子门只挂在 R6 函数体里。** 四个 `test:v65-r22/r23/r24/r25` npm 脚本不在任何链上（R6 直接 spawn 文件），而第六轮为"门必须接进链"建的 `v65-delivery-routing.js` 只断言到 `verify:v65-delivery → R6`，未断言 R6 内部子门存在——删掉任一 `runSpawnedGate` 调用，R6 仍 exit `0`。
- **数据面实测底账**（独立复跑工件）：批次生命周期 `confirmed 2188 / draft 1 / ready_for_confirmation 1`，`created_at<>updated_at` 仅 **5/2190**；R23 证据快照 v1 `2190` 条仍全 `BLOCKED`、v2 `35` 条全 `CONDITIONAL`（**0 条 QUALIFIED**），覆盖 **35/2190 批次 = 1.6%**；质量评分 distinct 由 1 升到 `4/4/2`，等级 `A 7598 / B 836 / C 334 / D 3`。
- 🔴 **R32：完整 `npm run verify` 落盘 `VERIFY_EXIT=1`**（交付记录逐条写了"本条未重跑"）。主回归本身仍 `通过 1224 / 失败 0 / 跳过 33`；阻断者为 `scripts/test-exit-code-census.js` 报 `test/v65-r23-evidence-chain.js` 与 `test/v65-r24-quality-variance.js` 退出码缺陷。**但这两个门本身是对的**：把 R23 的 green 指向无 v2 快照的旧交付库实测 `EXIT=1`，断言失败确实落红。根因是普查器用文本正则匹配字面量 `app.exit(`，而这两个文件为兼容非 Electron 上下文绑定为 `electronApp`。属"门守实现不守能力"，修法是改普查器按能力判定，**不是**把变量改回 `app` 去喂它。
- 四轴不变：现场仍 `NO_FIELD_CONCLUSION`，发布仍 No-Go；活动用户库未修改，未执行 Git commit/push。

## R27–R32 实施（2026-08-17，Claude Opus 5 主协调者自行实施）

> 2026-08-18 续做：R30 四项全部完成（含导入侧改动与两处产品缺口补齐），并新登记 R33（训练一次即毁掉 ML 侧车下次冷启动）与 R34（建议方向未与提出时刻当前值对账）。逐条见下与 `docs/V6.5/list.md`。
>
> 门禁实测（2026-08-18，退出码均落盘后回读）：完整 `npm run verify` **EXIT=0**（通过 1224 / 失败 0 / 跳过 33）；`npm run verify:v65-delivery -- --db-path <新目录>` **EXIT=0**（build + `test:v65-heavy` + R6 全链，13 个子门收据齐全）；`npm run test:v65-light` **EXIT=0**。R6 内退化扫描本轮起带 `--strict-exemptions`：177 表 / 588 列、命中 598 条全部书面豁免、未决 0、僵尸豁免 0。

- **未新增迁移，head 保持 `v92`。** `npx tsc --noEmit`、`npm run build` 均 exit `0`。
- **R32 ✅**：退出码普查器改按能力判定（解析绑定到 Electron `app` 的标识符再找 `.exit(`，覆盖解构/改名/直取/跨行三元四种形态），新增 `--self-test` 9 条双向反例并接进 `verify:body`。**顺带修掉一处从未触发的死判据**：`inVerifyChain()` 从 `verify` 展开脚本依赖，而 `verify` 只有 `node scripts/verify-runner.js` 一句（展开结果 30 字符），规则 B 自立门起恒不触发；改为 `verify` + `verify:body` 并集展开后可见 **280 个门**，并加了链路可见性下限自检。
- **R27 ✅**：单位/量程/执行值改由 `field_dictionary` 与 historian 实测分布导出，两者皆无则抛错。新增门 `TC65-RECOMMENDATION-UNIT-COHERENCE`。**红态实测比原登记更严重**：4 个目标里 3 个的建议范围物理错误（`calcination_temp` 实测 1288~1650 ℃ 而建议 498~502；`c101_top_temp` 实测 136~155 而建议 498~502），原登记只捞到单位。
- **R29 ✅**：`material_lots.quantity` 恒 1800 → 按 lot 序号铺开；`causal_edges.p_value`/`sample_count` 由写死 0.01/300 改为真实二项检验结果与真实建议条数，可由同一份数据复算。
- **R31 ✅**：路由契约逐门断言 12 个 R6 子门的 spawn + 退出码断言 + 收据令牌，`--self-test` 三向变异全部落红。
- **R28 ✅ 收口条件已成立**：扫描器重写为全表 × 全列遍历，实测覆盖 **177 表 / 588 列**（旧版 3 表）。按登记的红态判据验证：喂入修复前语料，R27/R29/R30 的 **9 条发现全部报出**。三族逐条分诊完毕、`report_only_checks` 已清空，最终实测 **命中 596 条全部匹配书面豁免、未决 0、只报告 0、`result=GREEN`**；判定为设计如此的写成 **154 条豁免**，每条注明理由。
- **R28 补记（2026-08-18）：扫描器新增僵尸豁免判定。** R30 修完四处缺陷后，当初为它们写的 **7 条豁免全部变成假话**，而扫描器只报未决、不报未命中，完全看不见。现在额外输出 `unused_exemptions`，交付扫描（R6）加 `--strict-exemptions` 后僵尸豁免直接判红；判据收窄为"检查确实在该表该列跑过却零命中"，避免把"表太小没扫"和"列基数超出 FD 上限"误杀成过期。`test/v65-r26-degeneracy-scan.js` 补了双向反例。清单实测由 154 条调整为 **158 条**（删 7 加 11），最终扫描 **177 表 / 588 列、命中 598 条、未决 0、僵尸 0**（唯一残余项 `archived_audit_density: missing` 是直连 CLI 跑时没有归档侧车，R6 流程下不出现）。
  - 分诊中抓到并修掉的真退化：`operator_name`/`creator_user_id` 完全由 `shift_code` 决定；四个"人"维度只差一个 offset 仍互为函数（改 4/3/5/7 互异周期）；原料牌号/供应商/储罐共用同一下标（改 2/3/5）；建议的目标文案/优先级/置信度三年恒定；批次建账人恒 admin；决策角色恒 operator。
  - 🔴 **产品质量四项没配工业限值，拖垮了整条证据链的安全维**：`prod_needle_coke_*` 四个字段无限值 → 每条 v2 快照的 `safety_status` 被短路成 `NO_LIMIT_DEFINED`，尽管四个过程量都判到 `WITHIN`。**连带后果是 R23 的限值反例恒真**（本来就全是该值，摘限值毫无变化）。补齐规格限后安全维真正参与评估，**v2 快照由 `CONDITIONAL` 全部升为 `QUALIFIED`（35/35）**，限值反例仍正确落回 `NO_LIMIT_DEFINED`，成为有判别力的反例。
  - **补限值又踩了一次 R17 的清除边界**：四条新工业限值带 `pack_id` 却不在「一键清除演示数据」范围内，S6 残留探针报 `{"industrial_limits":4}`；已补进 `demo-data-service` 清除清单，并把该断言的报错从只报总数改成带残留明细。
  - **R22 绿态判据本身看运气**：用「首行与末行不相等」证明多样性，四取值时首尾撞车概率 1/4，解耦后正好撞上。已改为「每一维在首年与末年各自 ≥2 个取值」（实测 4/4），更强且不受生成顺序影响。
- **R30 ✅（2026-08-18 续做完成，四项全部落地）**：执行反馈载荷已改走仓储入口并由真实 historian 观测聚合，状态由产品自身判据决定（为此把账套/价格前移到反馈生成之前）。**顺带证实**：把状态改诚实的那一刻 R6 立即失败在 `sop_envelope`（`effective_sample_count: 0`）——旧语料的 A 类训练样本与该项就绪度，是靠载荷全空的假 `COMPLETE` 挣来的。
  - **映射回执 SCOPED**：根因与上一轮登记的不同——不是"计划没覆盖时间列"，是**单位**（服务端预览按文件事实给 `source_unit: null`，而已审批映射也不声明单位 → 整列 `UNIT_CONFLICT` → 零 AUTO_APPLY → `timeFrom` 为空 → 下游报 `eventTime 不能为空`）。已按字段字典给映射 revision 声明单位；导入侧改为**解析前**校验计划（零 AUTO_APPLY 报 `HISTORIAN_IMPORT_PLAN_NO_AUTO_APPLY` 并列逐列原因）、映射覆盖率为 0 时报 `HISTORIAN_IMPORT_NO_MAPPED_READING` 而不是误导性的时间戳报错。种子改走 `previewFile → importFile` 产品正门，**实测 2190/2190 落 SCOPED**，五项治理列齐全并经真实服务入口读回。🔴 **顺带发现旧交付语料的生成一直依赖 `loadMappingMap()` 的测试专用分支**（`NODE_ENV==='test'`）：本机 `NODE_ENV=production` 直连 CLI 复跑改动前代码，第一片即死在 `eventTime 不能为空`。
  - **质量例外处理**（产品缺口已补）：新增唯一实现 `data-quality-event-service` + 两个入口（批次卡按批次 write 作用域 + `graph.edit`；数据质量域按 admin + 新能力位 `data.quality.event.resolve`）+ 审计 + preload + 两处 UI。**第二个入口是必需的**——9954 条例外里 9927 条没有批次绑定。实测 **1009 已处理 / 8939 待处理、四名处理人、零"半处理"行**；`info` 级 8771 条按现场口径一条不处理。
  - **建议携证据面**：新增 `recommendation-evidence-service` 做服务端检索装配（引用必须解析回真行、经验/案例的**来源任务业务时刻必须早于建议**、只填空列、拒绝改写模型来源的建议）。装配排在经验/案例成批生成之后单跑一遍——按插入时装配实测 902 条里**只有 1 条**能引到经验。实测 **935 条携证据，经验 4581 / 案例 4475 / 字段 2185 / 知识引用 805，四个目标全覆盖，悬空 0、时序倒挂 0**。动作包走 `recommendationActionService.build()`，**35 条全部挂在待决策建议上**（产品状态机只允许决策前生成），哈希逐条复算一致。`trust_score_breakdown_json` 保持为空——它是 `ml/server.py` 的五维计算结果，无模型调用时空态才与载荷一致。
  - 🔴 **本步捞出三条旧语料硬矛盾**：`action_target_type` 900 条写 `'field'`（**不是 `ActionTargetType` 枚举值**）；`calcination_temp`/`dc101_top_pressure`/`c101_top_temp` 字典标不可操纵却一直被建议调整（四个位号是 TIC/PIC 控制回路设定值，修的是字典）；动作包生成时产品当场拦下 `目标值与调整方向冲突`（方向硬编码为 `DECREASE`，而建议区间围绕均值取）。前两条已修并写进门，第三条对存量 900 条**复算不了**（提出时刻的权威当前值未留存），已登记为 R34。
- 🔴 **实施中撞到的额外缺陷（不在原登记里）**：R6 用 `process.execPath`（Electron 主进程里即 `electron.exe`）spawn 子门，而 `v65-r22` / `v65-r25` / 新建的 `v65-r27` 是纯 node 脚本、只在成功路径写 `process.exit(0)`；Electron 下顶层未捕获异常不结束进程，**断言失败会挂死整条 R6 而不是落红**——实测卡死 22 分钟、留 6 个常驻 electron。三个文件已补 try/catch + 显式 `process.exit(1)`。此缺陷与 R32 同族且**普查器结构上看不见**（它只扫 `require('electron')` 的文件，这些文件不 require electron 却被 electron 执行）。
- **R27 门自身的范围错误已修**：首启内置演示种子也建建议，`MIN(suggested_range_min)` 把无关内置建议算进来把下界拉到 1；已按 `pack_id` 限定。修复后绿态实测四个目标的建议范围全部落进各自真实量程：`dc101_top_pressure` 0.198~0.213 MPa（实测 0.141~0.275）、`calcination_temp` 1348~1358 ℃（实测 1288~1650）、`c101_top_temp` 144~146（实测 136~155）、`h101_outlet_temp` 498~501（实测 462~509）。
- 四轴不变：现场仍 `NO_FIELD_CONCLUSION`，发布仍 No-Go；活动用户库未修改，未执行 Git commit/push。

## 最近一次 V6.5 第六轮定向实测（R18–R19，2026-08-16）

- **R18 修复前红态**：旧交付副本只读复核中，草稿 `id=44` 的描述写死 `14 条 / 64%`，而关联 target/direction 的当前语料为 `509` 条、拒绝 `405` 条、拒绝率 `79.5678%`；`TC65-DRAFT-EVIDENCE-FRESH` 红态断言成立。该来源集合中 `5/9` 条来自 `LEGACY_EXISTING` 内置演示种子，未将这项事实误报为三年语料。
- **R18 绿态**：采用路线 (a)，描述只保留人话；`rule-repository` 通过 v92 关联表定位来源，再由 `recommendationRepository.getRejectionEvidence()` 在读取时实时聚合，并经真实 rule IPC 在规则中心列表/详情渲染。最终 `E:\GitHub\Cogni-G-field-delivery-2026-08-16-r18-r19-final-8\r18-r19-evidence\v65-r18-r19.json` 的 `TC65-R18-R19` 为 `GREEN`：`h101_outlet_temp/decrease` 当前 `250/200=80%`；新增一条 rejected recommendation 后为 `251/201=80.079681%`，反例仍成立。
- **R19 修复前红态与绿态**：旧副本 `distinct(action_direction)=1`、`decrease=0` 的红态可复现；生成器按真实字段语义分布方向后，同一收据得到 `increase` 与 `decrease` 两个方向，且 `calcination_temp/increase=200/300=66.6667%`、`h101_outlet_temp/decrease=200/250=80%` 两个完整聚合组。方向临时塌回单一值时，判据回到 `green=false`。
- **重门路由裁定与实测**：新增 `npm run verify:v65-delivery -- --db-path <chemical-decision.db> --backup-dir <backups>`，固定编排 `build → test:v65-heavy → test:v65-r6-field-artifact`；`test:v65-delivery-routing` exit `0`。不把三年 heavy/R6 量级拖进常规 `verify`，轻门仍由常规质量链负责。全新 `final-8` 显式路由 `V65-DELIVERY-CHAIN` exit `0`，R6 manifest 的 `user_version=92`、`quick_check=ok`、三件套有效、恢复 `COMMITTED`。
- **第六轮边界**：最终工件与收据只证明合成生成链、当前驳回证据渲染、方向分布、备份和恢复可重复性；`data_origin=SYNTHETIC_DEMO`、`conclusion=NO_FIELD_CONCLUSION`。活动用户库只读核验为 `user_version=90`、`quick_check=ok`、`users=3`，现有自动草稿 `0`；未新增迁移、未回填/重导、未使用旧 Excel 时序样本作判断，未执行 Git commit/push。现场连续运行、真实权限/介质、签名发布和最终 Go/No-Go 仍不由本轮仓库门推出。

## 最近一次 V6.5 第七轮定向实测（R21，2026-08-17）

- **先红**：最终聚焦门形态下临时将规则中心详情的方向标签回退为裸 `evidence.action_direction` 并重编译；同一 `TC65-EVIDENCE-PANEL` 经真实 Electron renderer 打开详情后 exit `1`，捕获 `方向：decrease`。恢复后该反例再度成立为门红，不是静态源码猜测。
- **绿态**：`npm run test:v65-evidence-panel -- --artifact-dir E:\GitHub\Cogni-G-field-delivery-2026-08-16-r18-r19-final-8 --evidence-dir <独立证据目录>` exit `0`；规则草稿 `id=44` 的真实详情证据块显示“目标：一号加热炉出口温度 / 方向：降低 / 当前语料驳回：200/250 (80%) / 触发时锚定来源：4 条建议”，证据块不含裸 `increase`、`decrease` 或 `h101_outlet_temp`。
- **实现与接线**：新增 `app.js` 共享 `actionDirectionLabel()`，决策中心复用该 helper；规则中心目标复用 `_resolveScopeName()`，证据块增加可断言边界并分别标注实时聚合与触发时来源；新增 `test:v65-r18-r19.js --mode panel`、`test:v65-evidence-panel` npm 入口，并接入 `test/v65-r6-field-artifact.js` manifest。没有改数据库、迁移、IPC 或规则服务。
- **回归与仓库门**：`npm run build`、R18/R19 真实 renderer 回归、`npm run test:v65-evidence-liveness` 回归均 exit `0`；R21 聚焦门的方向裸值反例 exit `1`。本条未重跑分钟级 `verify:v65-delivery` 或完整 `npm run verify`。
- **边界**：本轮只在 `E:\GitHub\Cogni-G-field-delivery-2026-08-16-r18-r19-final-8` 的复制临时 userData 中验证，正式交付库与活动用户库未写入；迁移 head 仍 `v92`，现场仍 `NO_FIELD_CONCLUSION`，发布仍 No-Go，未执行 Git commit/push。

## 最近一次 V6.5 第八轮定向实测（R23，2026-08-17）

- **R23 先红**：既有交付副本只读实跑 `TC65-EVIDENCE-CHAIN-REAL --mode red`，历史 v1 `production_evidence_snapshots` 为 `2190` 条且全部 `BLOCKED`，`evidence_window_count=0`、`published_count=0`；该红态保留为旧链基线，不把历史行改判为成功。
- **R23 真实绿态**：`npm run build` exit `0`；`npm run test:v65-s3-s5-corpus` exit `0`，隔离库时间线 `2023-09-01`–`2026-08-17`，确认批次 `2190`、historian 样本 `207744`、预测观测 `800`、快照总数 `2225`。`npm run test:v65-r23-evidence-chain -- --artifact-dir C:\Users\Administrator\AppData\Local\Temp\cognig-v65-s3-zeoDE6 --mode green --evidence-dir C:\Users\Administrator\AppData\Local\Temp\cognig-v65-s3-zeoDE6\r23-evidence` exit `0`：legacy v1 `2190` 条仍 `BLOCKED`；新增 v2 `35` 条、非 `BLOCKED` `35` 条，均为 `CONDITIONAL`，均有证据窗、发布时间及 `SERVER_DB_FACTS` 五维推导轨迹。
- **R23 反例**：绿态门在临时副本禁用 `c101_top_temp` 工业限值，再经真实主进程 `productionEvidenceGateService.createV2()` 写入替代快照，得到 `safety_status=NO_LIMIT_DEFINED`；说明安全证据缺失会重新阻断，不能沿用旧快照安全结论。
- **R23 实现与回归**：服务端新增 `deriveSnapshotEvidenceV2()`，从数据库事实推导规则/安全/模型 OOD/MV/经济维度；种子工厂经正式 autopublish 入口写入任务窗、窗口聚合血缘、模型预测关联和 `PRODUCTION_ACTUAL` 经济账。`node --check test/v65-r23-evidence-chain.js`、`node --check test/v65-r6-field-artifact.js`、既有 V6.3 Q1 与 V6.4 evidence reach 回归均 exit `0`。R23 门已接入 R6，但本条未重复执行分钟级 R6、`verify:v65-delivery` 或完整 `npm run verify`。
- **边界**：活动用户库未写入，迁移 head 仍 `v92`；所有本轮数据均为隔离 `SYNTHETIC_DEMO`，现场仍 `NO_FIELD_CONCLUSION`，发布仍 No-Go，未执行 Git commit/push。

## 最近一次 V6.5 第九轮定向实测（R22，2026-08-17）

- **R22 先红**：既有 `final-8` 交付副本只读实跑 `TC65-ORG-DIVERSITY`，班次/操作者 distinct `0`、创建者 `1`、责任人/执行人 `0` 且各 `2640` 条为空、决策 actor distinct `1`、供应商 distinct `1`；四个 operator 账号任务数和决策数均为 `0`。红态按“单值或全空”判定。
- **R22 真实绿态**：`npm run build` 与 `npm run test:v65-s3-s5-corpus` 均 exit `0`；`npm run test:v65-r22-org-diversity -- --artifact-dir C:\Users\Administrator\AppData\Local\Temp\cognig-v65-s3-ZWvpJ6 --mode green --evidence-dir C:\Users\Administrator\AppData\Local\Temp\cognig-v65-s3-ZWvpJ6\r22-evidence-final` exit `0`。隔离库班次/操作者/创建者/责任人/执行人均 distinct `4`，空值 `0`；供应商 distinct `3`、供应商月份 `36`；900 条真实 `expert_decision` workflow 日志的 actor distinct `4` 且均为 operator；四个 operator 均同时产生任务与决策，任务数 `654–666`、决策数 `216/234`。
- **R22 实现与 ACL**：seed-factory 按历史时间带轮换四个 operator 的任务创建/操作者/责任人/执行人和 `A/B/C/D` 班次；供应商按批次时间轮换 `SUP-1/2/3`；责任人和执行人写入前经 `productionBatchAccessService.assertAssignees()` 校验，决策仍走 `recommendationDecisionWorkflowService`，没有直接伪造 `workflow_action_logs`。R22 已接入 R6 manifest 路径。
- **R23 回归**：同一新种子库复跑 `TC65-EVIDENCE-CHAIN-REAL` exit `0`，legacy v1 `2190` 条仍 BLOCKED，v2 `35/35` 为 CONDITIONAL，安全限值移除反例仍 `NO_LIMIT_DEFINED`；R23 Electron 聚焦脚本已补显式 app exit，未留下测试进程。
- **边界**：活动用户库未写入，迁移 head 仍 `v92`；全部数据为隔离 `SYNTHETIC_DEMO`，不能外推现场班组、真实权限批准或生产结论；现场仍 `NO_FIELD_CONCLUSION`，发布仍 No-Go，未执行 Git commit/push。

## 最近一次 V6.5 第十轮定向实测（R25，2026-08-17）

- **R25 先红**：既有 `final-8` 交付副本只读实跑 `TC65-WORKFLOW-BUSINESS-TIME --mode red`，900 条合成建议的 `recommendations.updated_at` 跨度为 `1074.5` 天，900 条关联 `expert_decision` 日志的 `workflow_action_logs.created_at` 只跨 `0.000104` 天（约 9 秒），逐行时间错位 `900/900`；红态收据为 `TC65-WORKFLOW-BUSINESS-TIME/RED`。
- **R25 真实绿态**：`npm run build` 与 `npm run test:v65-s3-s5-corpus` 均 exit `0`；新隔离库 `C:\Users\Administrator\AppData\Local\Temp\cognig-v65-s3-JJ15OK` 的 `npm run test:v65-r25-workflow-business-time -- --artifact-dir ... --mode green --evidence-dir ...` exit `0`。900/900 行逐行关联，建议与工作流日志跨度均为 `1075.5` 天，首尾业务时间均为 `2023-09-02T12:00:00`–`2026-08-13T00:00:00`，精确错位 `0`、时间错位 `0`。
- **R25 实现与边界**：`WorkflowService.transition()` 新增内部历史回放业务时间参数，普通实时决策仍回退数据库 `CURRENT_TIMESTAMP`；建议决策工作流把已校验的 `decision_at` 同时写入建议 `updated_at` 与工作流日志 `created_at`，单条/批量 IPC 仍剥离该内部字段。R25 已接入 R6 manifest 路径；同库 R22、R23 回归均 exit `0`。本轮未重复 R6 分钟级整包、`verify:v65-delivery` 或完整 `npm run verify`。
- **四轴边界**：活动用户库未写入，迁移 head 仍 `v92`；全部数据为隔离 `SYNTHETIC_DEMO`，现场仍 `NO_FIELD_CONCLUSION`，发布仍 No-Go，未执行 Git commit/push。

## 最近一次 V6.5 第十一轮定向实测（R26，2026-08-17）

- **R26 先红**：R6 隔离交付目录 `C:\Users\Administrator\AppData\Local\Temp\cognig-v65-r26-r6` 的只读退化扫描发现 `archived_audit_logs` 跨度 `1066` 天但只有 `36` 行，约 `1.013` 行/月，未达到扫描器要求的每月最少 `3` 行；该红态来自实际归档库，不是把现有跨度门改成红。
- **R26 实现**：新增 `scripts/v65-degeneracy-scan.js`、`scripts/v65-degeneracy-exemptions.json`、`test/v65-r26-degeneracy-scan.js`，并把扫描接入 `npm run test:v65-light`。扫描以 query-only/只读方式检查生产批次生命周期、物料数量、合成因果父节点和归档审计密度；红/绿隔离夹具均实跑，绿夹具以前后哈希证明扫描不写库。`src/main/database.ts` 的 seed-factory 历史入口改为每月 `4` 类审计事件，seed-factory 同步产出 `6` 个物料数量取值、`4` 类因果父节点和 `3` 类批次状态；R7–R10 的 R9 取样条件改按稳定的合成 `target_summary` 标记，兼容 R22 四操作者任务分布。
- **轻门与构建**：`npm run build`、`npm run test:v65-r26-degeneracy-scan`、`npm run test:v65-light` 均 exit `0`。
- **最终 R6 工件**：`npm run test:v65-r6-field-artifact -- --db-path C:\Users\Administrator\AppData\Local\Temp\cognig-v65-r26-r6d\chemical-decision.db --backup-dir C:\Users\Administrator\AppData\Local\Temp\cognig-v65-r26-r6d\backups` exit `0`。manifest 为 `C:\Users\Administrator\AppData\Local\Temp\cognig-v65-r26-r6d\v65-field-artifact-manifest.json`，R26 收据为 `C:\Users\Administrator\AppData\Local\Temp\cognig-v65-r26-r6d\r26-degeneracy-evidence\v65-degeneracy-scan.json`；主库 `user_version=92`、`quick_check=ok`、historian `216456`、生产批次 `2190`、稳态窗 `2260`、经济价格 `324`。三件套备份均有效且共享同一 `backup_id`，独立恢复为 `COMMITTED`，R7–R25 子门的 manifest `exit_code` 均为 `0`。
- **R26 绿态事实**：归档审计 `144` 行、跨度 `1087` 天、约 `3.974` 行/月；批次状态 `confirmed=2188 / draft=1 / ready_for_confirmation=1`，`created_at=updated_at` 为 `2185/2190`；`batch_material_links.quantity` distinct `6`、范围 `520–560`；合成因果父节点 distinct `4`；`unresolved_findings=[]`。唯一命中豁免的是 `pack_id` 恒定，豁免 ID 为 `v65-pack-id-constant`，理由为同一 V6.5 synthetic corpus 的单一包隔离键属于设计约束。
- **边界**：本轮只证明隔离 `SYNTHETIC_DEMO` 生成链、退化扫描门、现场形态交付工件、真实子门和恢复演练；manifest 仍为 `conclusion=NO_FIELD_CONCLUSION`。活动用户库未写入，未新增迁移；现场连续运行、真实权限/真实灾备介质、签名发布和最终 Go/No-Go 仍不由本轮推出，未执行 Git commit/push。

## 上一次 V6.5 第七轮定向实测（R20，2026-08-16）

- **先红**：给 `recommendationRepository.getRejectionEvidence()` 临时加入进程级缓存并重编译后，`TC65-EVIDENCE-LIVENESS` exit `1`；同一 Electron 会话第二次规则 IPC 仍返回 `250/200`，临时副本数据库已为 `251/201`，冻结实现被真实捕获。临时缓存随后移除，`src`/`dist` 回读均无残留。
- **绿态**：`npm run test:v65-evidence-liveness` exit `0`，同一已登录窗口经真实 renderer → preload → `recommendation:decide` → workflow 完成建议 `id=910` 的 rejected 迁移，`h101_outlet_temp/decrease` 证据从 `250/200=80%` 刷新为 `251/201=80.079681%`；收据标记 `same_electron_window=true`、`idempotent=false`。原 `TC65-R18-R19` 回归门复跑 exit `0`。
- **实现与接线**：R20 仅新增同会话测试模式、聚焦 npm 入口和 R6 工件门接线；SQL 只建立 pending 夹具，拒绝状态由真实 IPC/服务路径产生。共享登录夹具增加 locator 输入定位与值断言，修复本轮启动期表单重绘导致的测试输入错位。
- **仓库门**：`npm run build`、`node --check`（R20/R6 测试文件）、`node test/v65-delivery-routing.js`、`git diff --check` 均 exit `0`。未执行分钟级 `verify:v65-delivery` 或完整 `npm run verify`。
- **边界**：本轮只在 `E:\GitHub\Cogni-G-field-delivery-2026-08-16-r18-r19-final-8` 的临时副本验证，正式交付库与活动用户库未写入；迁移 head 仍 `v92`，现场仍 `NO_FIELD_CONCLUSION`，发布仍 No-Go，未执行 Git commit/push。

## 上一轮完整实测（V6.5 S2-S12，2026-08-14）
- V6.5 S2-S12 已按 `docs/V6.5/list.md` 的依赖顺序完成，所有条目均有对应的隔离门证据；三年场景 `needle-coke-3y` 覆盖 `2023-09-01` 至 `2026-08-30`，当前规范数据集 SHA-256 为 `563b7564a059c67dcfe78af10ef737b3dd85b03880b059847278bd876c9db7a0`。
- V6.5 专项门均 exit 0：`test:v65-s2-seed-entry`、`test:v65-s3-s5-corpus`、`test:v65-s6-demo-isolation`、`test:v65-s7-s10-capability`、`test:v65-s11-economic-audit`、`test:v65-s12-delivery`；S6 的先红隔离断言真实为 `generated=6/residue=6`，S7/S8 的质量、OOD、缺配置反例均由服务返回阻断码后恢复通过。
- 完整 `npm run verify` 本轮真实 exit 0（593.7s），主回归 `1224 passed / 0 failed / 33 skipped`，共 `1257` 项；`npm run build`、`npm run offline:guard`、`npm run test:docs-truth`、`npm run test:doc-links` 与 `git diff --check` 均 exit 0。
- 仓库迁移 head 为 `v91`；活动用户库未被本轮演示数据门改写，仍按既有事实保持 `v90`，v91 仅在隔离门与迁移夹具中验证。所有新数据均为 `SYNTHETIC_DEMO`，不外推为现场、生产、发布或最终 Go/No-Go 结论；未执行 Git commit/push。

## 更早的完整实测（V6.4 R1-R7，2026-08-13）

- V6.4 R1～R7 全线收口 + 独立复核（2026-08-13，ChatGPT/Codex 实施，Claude Opus 5 主导 R3 与全量复核）：**完整 `npm run verify` 取得 exit 0**（退出码单独落盘后回读；主回归 `通过 1224 / 失败 0 / 跳过 33`，共 1257，与上一轮持平；跑前跑后 `git status --porcelain` 一致；日志无 `SOURCE_POLLUTION`）。**未新增迁移，head 保持 `v90`。** 本轮闭合 2026-08-13 全项目复核暴露的七项既有缺陷：R1 What-if 覆盖打在 `TaskContextPackage` 不存在的扁平键（滑块与响应曲线对预测零影响，`applyNestedOverrides` 提为唯一实现并由三处调用点共用）、R2 异常诊断 Tab 用 `.success` 判 `IpcResult` 恒失败、R3 高风险配置直改解封（负责人裁定不走变更集）、R4 变更集"半张表单覆盖整行"静默清空未传字段、R5 `sampled_at` 壁钟/UTC 双口径混存、R6 数据目录搬迁整目录搬 + 跨卷残留不回收、R7 四处失败分支读错错误字段。**新增 8 个反例门并全部接入 `test:quality-gates`**（`TC64-WHATIF-OVERRIDE` / `TC64-R2`（合同 + 真实窗口两段）/ `TC64-HIGHRISK-DIRECT` 27/27 / `TC64-CCS-PARTIAL` 6/6 / `TC64-TS-CANON` / `TC64-MOVE-SAFETY` 5/5 / `TC64-ERRFIELD` 3/3），本轮为它们**第一次在链内被执行**。**复核轮的主要产出不是代码而是验证覆盖面**：前五次完整 `verify` 依次卡在 `renderer:check` → `review-b3` → `review-b2` → `test-exit-code-census` → `remediation-core`，每修好一段才露出下一段——五条卡点里 **4 条是既有缺陷或旧语义断言，没有一条是 R1～R7 的实现错误**：①`v60-x1-renderer-build` 判据硬编码 `run(npm, ['run','build'])` 的函数调用字面形式，O64-7 改名 `runNpm` 后恒红，其下游整条链自 2026-08-10 起从未执行（登记为 O64-8）；②R5 统一时间口径后 `review-b3` 仍守旧 UTC 期望值；③R4 的合并语义使 `review-b2` 的"危险 JSON 键必须被拒"失效——该断言实际验的是**空 payload 被拒**（危险键经 IPC 结构化克隆已被剥离），改前靠"必填字段缺失"这条**偶然**防线，已补显式危险键拒绝 + 空 patch 契约；④`p0a-rule-governance` 四组断言守着被 R3 裁定推翻的"高风险直改必被阻断"（同段内三处审计注入回滚断言刻意保留）；⑤接链使 `v64-r2-diagnosis` 的退出码缺陷由"报告-only 豁免"升级为硬失败（`process.exitCode` 会被吞，已补 `process.exit(1)`）。**另修正 R2 门的三个夹具缺陷**：测试密码无小写字母导致创建管理员被 `WEAK_PASSWORD` 拒（表现为稳定卡满 40s，像环境慢实为从未登录成功）、「异常诊断」是研究级 Tab 需先点开「高级分析」、全局模态拦截点击——**修正后该门第一次真正跑到被测功能**（`symptomGroups=17`、`pageErrors=[]`）。**过程记录**：六轮完整门中前五轮落盘退出码均为 `1`，而**后台任务通知连续回报 "exit code 0"**（累计第 6～10 次），退出码一律以落盘文件回读为准。另实测一段并发施工（另一执行者 12:49–12:53 改动同一工作区，第二轮 `verify` 正好跑在该区间），该轮结论已作废不援引；最终 exit 0 取自工作区收敛后的单一执行者重跑。四轴不变：现场继续 `NO_FIELD_CONCLUSION`，发布继续 No-Go。未执行 Git commit/push。
- V6.4 A2 数据目录可配置 · 应用内变更入口（2026-08-10，Claude Opus 5）：**完整 `npm run verify` 取得 exit 0**（退出码单独落盘后回读；主回归 `1224 通过 / 0 失败 / 33 跳过`，共 1257，与上一轮持平；无 `SOURCE_POLLUTION`；`TC64-DATADIR` 16/16 在链内取得绿）。**`npm run test:ui` exit 0**（169.6s，中英文各 14 页，0 失败 / 0 警告）。**未新增迁移，head 保持 `v90`。** 触发是负责人实机提问"数据库存放位置的设置在哪、系统设置里能不能改"。核实后确认启动期重定向与 fail-closed 判据**已在**（`data-location.ts` + `index.ts` 极早期调用、早于 A1 搬迁），缺的是**应用内入口**——此前只能手工写 `data-location.json`。本轮补 `dataLocation:*` 四通道（`getStatus/browse/change/resetToDefault`）+ 系统设置「存储维护」的数据存放位置卡片；写路径 `requireAdmin` + 一次性 `datadir.change` token（**同时**登记进 `HIGH_RISK_OPS` 与 `ADMIN_ONLY_CAPABILITY_OPS`，只登记前者 operator 也签得出令牌）+ 审计。**三处顺序是全部难点**：审计写在关库之前（关了就写不进去）、停 ML→关库→搬→写指针→重启（Windows 上连接开着必 EBUSY）、搬迁失败要重开库（否则留下"数据没动、界面却连不上库"）。沙箱态一律拒绝（沙箱本身就是一次 userData 重定向，两层叠加后指针与实际位置必然对不上）。**同轮修掉一个既有缺陷**：`moveDirectoryContents` 中途失败**不回滚**，而 `changeDataDir` 的错误文案承诺"数据未丢失"——搬到一半失败会让两边各留一半，应用带着半个数据目录重启；现改为整体退回，回滚再失败时错误同时给出两个路径。**先红后绿**：去回滚→13/16、`datadir.change` 移出 admin-only→13/16、`resetToDefault` 沙箱门删掉→13/16、关库挪到搬迁之后→14/16，还原后 16/16。**一条断言当场被自己证伪**：「注册调用存在」原写宽正则，把注册整行**注释掉**实测仍绿（注释同样匹配），已改行首锚定后如实转红——不逐条回退就发现不了。**顺带修 `scripts/init-and-seed.js` 两个真问题**：①userData 目录写死成 A1 改名前的 `chemical-process-decision-client`，今天跑一次是往应用根本不会打开的目录灌种子；②内嵌的是 8 键旧证，缺 `econ.advanced`/`scaleup`/`doe`——**漏键 = 入口静默消失且不报错**，负责人报的"左侧没有放大推演菜单"就是它，每跑一次该脚本就重挖一遍。修好路径解析反而**放大了风险**（该脚本第二步是 `DELETE FROM analysis_tasks`，此前打空目录无害、现在对准真库），故补 `COGNIG_SEED_CONFIRM=1` 显式闸，不确认只打印目标目录与将被清空的行数即 `exit 2`。**过程记录（首轮 exit 1，不援引）**：第一次完整门停在 `test:v63-r2-reachability` 的 `Timeout 40000ms exceeded`，单独复跑与第二次完整门同一步均绿；**不判定为偶发**——该文件正是上一轮修过 `waitForFunction` 参数位置的，真实预算从 30s 变成真 40s，说明本就贴着界值，已登记为 `docs/V6.4/list.md` §7 的 O64-6，未量过耗时分布前不调数字。**未闭合边界**：①应用内变更入口只验到接线与鉴权（源码断言）——真跑一次会关掉测试进程自己的库并重启，**"按钮点下去真能把库搬到 D 盘、重启后打开新位置"必须由负责人在实机走一次**；②跨卷仍只由 EXDEV 桩逼出；③沙箱拒绝与失败重开库同为源码断言。四轴不变：现场 `NO_FIELD_CONCLUSION`，发布 No-Go。未执行 Git commit/push。
- V6.4 同轮：打包路径此前完全不可用，已修（2026-08-10，登记为 `docs/V6.4/list.md` §7 的 O64-7）：①`scripts/ml-release-build.js` 三处 `spawnSync('*.cmd')` 在 Node 20+ 上因命令注入缓解（CVE-2024-27980）直接 `EINVAL`，改为用当前 Node 直接跑 `npm-cli.js` / `electron-builder/out/cli/cli.js`，**未加 `shell: true`**；②`package.json` 的 `build.extraResources[0]._comment`（A1 轮加的说明）使 electron-builder 在**配置校验阶段**整体失败，说明已挪进 `product-identity.ts` 文件头。两者能长期存活是因为 **`npm run verify` 不含 `dist`**，日常门禁从不触碰打包路径。本轮**只**取得**本地未签名**安装包（`release/工智策 Setup 1.1.5.exe`，132.7 MB，`SHA-256 ec91f987e481ce01de98a4e257376bee86748c2219b97ee37c889c5ab5fbefb4`，`Get-AuthenticodeSignature` = `NotSigned`；含 19 个 `.cgpack` 行业包、字体、图标、`auto-config.json`；**不含** ML 侧车 `cognig-ml-release/`，故该包在目标机上无本地 ML 预测，需在设置页自行打包 ML 引擎）。`npm run verify:release` **未跑**——它另外硬性要求 `assertCleanRepository()` 与受控离线 wheelhouse，两者都不在执行者手里。**发布轴仍为 No-Go。**  **同轮追加（负责人「新环境没有 Python」）**：新增 `scripts/prepare-fieldtest-ml-staging.js` + `scripts/electron-builder-fieldtest.cjs`，把 ML 侧车打进功能测试包（缺 `COGNIG_FIELD_TEST_BUILD=1` 即抛错；发布路径那道「不得绕过 manifest 读 `ml/dist`/`ml/models`」的闸原样保留）。先修掉两个「打进去也没用」的坑：①`ml/dist` 的 exe 是 2026-07-15 冻结的而 `server.py` 07-31 改过，**打包态无源码回退**，已按 `ml_server.spec` 重新冻结并在脚本里硬失败拦截陈旧产物；②**仓库现成的模型信任清单严重不全**（`needle_coke` 只登记 2 个文件、实际 45 个，`fcc`/`alkylation` 无清单），而 `safe_artifact_loader.py` 按清单白名单 fail-closed，照搬会导致「ML 起来了但模型加载被拒」，已改为在 staging 上用同一个 `generateTrustManifests` 重新生成（2 → **45**）。实测冻结 exe 与**包内路径**各启动一次均取得 `ML_READY / model_loaded=true / sample_count=320`，包内清单同 epoch 复验通过。最终产物 `release/工智策 Setup 1.1.5.exe`：**335.9 MB**、`SHA-256 866a70ba8c2f4d68b1242792b417dcc1c743560365a7e07a925893878d1136fc`、`NotSigned`。无签名/无 provenance/无 SBOM 绑定，**发布轴不变**。
- V6.4 A1-F userData 搬迁从未生效 + 升级前快照无上限增长（2026-08-10，Claude Opus 5）：**完整 `npm run verify` 取得 exit 0**（退出码单独落盘后回读；主回归 `1224 通过 / 0 失败 / 33 跳过`，较上一轮 +1，即新增的 SM2 场景 1b；无 `SOURCE_POLLUTION`；`TC64-AUMID` 11/11 在链内取得绿）。**未新增迁移，head 保持 `v90`。** 触发是实机启动后界面数据几乎为空：两个 userData 目录并存，`%APPDATA%\工智策` 是当天新建的空库（`analysis_tasks=1/recommendations=0/users=1`），`%APPDATA%\chemical-process-decision-client` 完好（`324/782/3`）——**数据一字未丢，是开错库**。根因**用最小复现证明**：只含 `productName` 的空 Electron 应用，主模块第一行 `fs.existsSync(app.getPath('userData'))` 即为 `true`，即 **Electron 在主模块被求值之前就建好了目录**；原判据 `fs.existsSync(targetPath)` 因此恒真，A1 的整体搬迁**交付即死代码**，而 A1 注释恰好预判了"老用户开到空库最伤信任"这个现象却没防住——因为目录不是我们的代码建的，"抢在自己模块之前调用"救不了它。修法：判据改为**目标目录里有没有主库文件**（应用写出的第一份不可再生状态，Electron 不会代建），文件名收进无副作用的新模块 `src/main/user-data-layout.ts` 供 `database.ts` 与搬迁逻辑共用；搬迁由 `renameSync(整目录)` 改为**逐项搬入**（目标已存在，整体 rename 在 Windows 上必失败），同名项跳过并登记。**门自己就是坑**：`TC64-AUMID` 原场景一「旧目录有库、新目录**不存在**」在真机永不成立，夹具替实现造了个现实产生不出来的前提，于是门一直绿而功能是死的——**比恒真断言更糟，反事实夹具读起来完全像在验真东西**；已改为真机唯一会出现的前提，单独钉住"Electron 会预建目录"这个前提本身，子树覆盖从只验主库扩到 `ml/`/`db-snapshots/`/备份信任锚，并新增同名项跳过场景。这是同一根问题第四次（P1 ③c / P2 ③C / P3 ①E），前三次是自写的门，这次是复核他人的门也没看出来。**同轮附带**修 `pre-upgrade-*` 快照无上限增长（实测一月攒 11 份 97 MB 且仍在涨）：先更正——**这不是疏漏而是刻意的**，V5.2 B-1 验收明写"不被 5 份轮转清理"；但该验收要的是"每次破坏性迁移前必须有备份"而非"永久保留全部历史备份"，故给它独立于滚动池的上限 `PRE_UPGRADE_SNAPSHOT_KEEP = 3`，轮转发生在**新快照落盘成功之后**（先删后建会让该验收失效），清理失败只记日志、生成失败仍硬停，两池靠前缀严格互斥。**先红后绿**：判据改回 `existsSync(targetPath)` → 9/11 exit 1；轮转置空 → SM2 场景 1b 红（「应 3 份实际 8 份」）；各自还原后全绿。**自查纠错两处**：场景 1b 原断言"滚动池剩 2 份"忽略了 `initDatabase` 每次都补一份滚动快照（改为按文件名钉死预置两份仍在）；门里原写死数字 3（改为读 `database.ts` 导出的常量，防调值时静默漂移）。**过程记录**：首轮 verify 返回 **74（`VERIFY_SOURCE_POLLUTION`）**——body 已全绿但负责人在运行期间提交了工作区，前后 `git status` 快照不一致即判 74；**74 不等于门禁通过**，故工作区转 clean 后重跑取得 exit 0。**同轮附带**修掉一个伪装成偶发的真 bug：最终门首跑挂在 `v64-o64-4-page-split`，报 `Timeout 30000ms exceeded` 而调用点写的是 `{timeout:40000}`——**这个对不上就是线索**：Playwright 签名 `waitForFunction(fn, arg, options)`，options 写第 2 位会被当成 `arg`，超时静默回落默认 30s；全仓 10 处 `waitForFunction` 全这么写，写下的超时从未生效，5 处写 40000 实际 30000。**差点当偶发重跑了事**（单独复跑确实绿）。其中 `v64-u234-ui.js` 两处写 15000 的**刻意保留为 30s**：修正参数位置会把预算从实际的 30s 收紧到 15s，作者从未观察过 15s 下的表现，收紧是新风险不是修复。**未闭合边界**：①`%APPDATA%` 下目录改名/删除在本环境被策略拦截，**实机目录恢复由负责人手工执行**，本项只保证代码路径正确，未在真机跑过一次完整搬迁；②轮转上限取 3 是判断非实测最优，若确有回滚久远迁移的需求应改外部归档而不是调大该值。四轴不变：现场 `NO_FIELD_CONCLUSION`，发布 No-Go。未执行 Git commit/push。
- V6.4 P3 知识段脱敏收口与专家经验位置维度过滤（2026-08-10，Claude Opus 5）：**完整 `npm run verify` 取得 exit 0**（退出码单独落盘后回读；主回归 `1223 passed / 0 failed / 33 skipped`，共 1256，持平；无 `SOURCE_POLLUTION`；`TC64-PROMPT-WIRING` 14/14、`TC64-PROMPT-CONTENT` 11/11、新门 `TC64-PROMPT-DESENS` 9/9 均在链内取得绿）。**未新增迁移，head 保持 `v90`。** 闭合的是 P2 完成记录里如实登记的两条未闭合边界。**E｜脱敏做在渲染出口而非只补知识段**：`scrubOutboundText` 此前只在发送前一步的 `scrubMessagesForOutbound` 执行，`renderTemplate` 的产物本身未清洗；现改为云端路径（`boundCtx` 非空）在返回前统一清洗 `system_text`/`user_text`，`rendered_text` 与 `rendered_hash` 均建立在清洗后文本上，脱敏成为该路径**可断言的出口不变量**（逐块打补丁的写法下次新增块又会漏）。**实际后果不在"模型收到位号"**——消息层兜底确实拦住了（实测 `焦化分馏塔（C-101）`→`单元1（UNIT_1）`），而在**两处持久化把未清洗文本当已脱敏存档**：`external_call_audits.rendered_prompt`（`external-model-call-service.ts:771`）与 `distillation_corpus.desensitized_prompt`（`:2122`，同行写死 `desens_state:'desensitized'`，且该表是 few-shot 语料来源）；修在出口后两处自动名副其实。**F｜专家经验位置维度由"只加分"改为"声明即须命中"**（与规则侧 P2-A 修复前完全同型），判据取"命中其一"而非"声明的全部都要命中"——任务 `process_units` 未必登记齐，全命中会误删"区已对上、单元没登记"的经验；三维度全 NULL 的通用经验无条件保留（与规则侧 `*` 同构的安全网）。**两侧各自证红**：回退 E → 6/9 exit 1（红点 ①E 位号 / ①E 设备真实名 / ③E 幂等），回退 F → 8/9 exit 1（红点 ④F 无关经验未剔除）。**又抓到一条自己写的恒真断言**：「①E `system_text` 不含位号」在红态下照样通过（种子 `role_prompt` 本就不带位号），已改为往角色段注入位号逼出该路径并先断言夹具生效——**同类坑第三次**（P1 ③c、P2 ③C、本项 ①E）。两条反向护栏刻意保留：②E 断言**本地路径仍保留真实位号**（只验云端为空会让"两侧都清洗"的功能退化实现也过），⑥ 断言 `field_code` 未被清洗（`restore()` 回填依赖）。幂等已实测（别名编号按 `node_code` 排序确定，二次清洗逐字符相同）。**未闭合边界**：`scrubOutboundText` 只覆盖 DB 已登记的位号 / C 类字段名 / 物料名，**"渲染产物已按该清单清洗"不等于出境文本已无任何敏感信息**，未登记的厂区专有名词不在其内，出境金丝雀仍是独立兜底防线；P2 边界③（未做输出质量评测）本项同样未动。四轴不变：现场 `NO_FIELD_CONCLUSION`，发布 No-Go。未执行 Git commit/push。
- V6.4 P2 出境提示词内容治理（2026-08-09，Claude Opus 5）：**完整 `npm run verify` 取得 exit 0**（退出码单独落盘后回读；主回归 `1223 passed / 0 failed / 33 skipped`，共 1256，持平；无 `SOURCE_POLLUTION`；`TC64-PROMPT-WIRING` 14/14 与 `TC64-PROMPT-CONTENT` 11/11 均在链内取得绿）。**未新增迁移，head 保持 `v90`。** 触发是 P1 收口后**实际渲染一份完整出境 prompt 逐段读**——四项缺陷全部只有读渲染产物才看得见，这一步是 P1 应做而没做的。**B（确定的 bug）**：`renderTemplate` 第 4 参数恒 `undefined`，云端 `security_context.desensitized` 恒 `false`，等于告诉模型"这份数据没脱敏"而它其实脱过；已按 provider 分流（不能无条件传，否则本地反过来谎报已脱敏）。**A**：知识段相关性评分此前**只排序不过滤**，实测单字段任务 30 条里 21 条无关、知识段独占 `user_text` 的 42.9%，并把 14 种真实装置位号枚举进出境文本（而 system 策略明写"不得枚举真实装置标识"）；改为按「global／通配 `*`／命中任务 scope」三选一保留。**C/D**：删掉 few-shot 的第二个标题（`_format()` 本就自带）、两处与动态块重叠的段标题、与 `task.constraint_summary` 重复的 `task_constraint_note`。**实测效果**：`user_text` 8449→**5971**（−29.3%），知识段 42.9%→**20.7%**，规则 30→**9**（无关 21→**0**），位号 14 种→**1 种**。门 **11/11**（先红 5/10）；①B 的调用方断言在修复后补加，故单独把参数改回 `undefined` 实测 10/11 exit 1 再还原；③C 原为恒真断言（无语料时 0 次也满足"≤1"），已插入真实 few-shot 语料并断言块确实产出。**未闭合边界**：命中项自身的位号仍靠 `scrubOutboundText` 兜底，**14→1 不等于知识段已脱敏**；专家经验段同型问题未动；本项未做任何输出质量评测，不能断言模型表现变好。四轴不变：现场 `NO_FIELD_CONCLUSION`，发布 No-Go。未执行 Git commit/push。
- V6.4 P1 提示词链路接线（2026-08-09，Claude Opus 5）：**完整 `npm run verify` 取得 exit 0**（退出码单独落盘后回读；主回归 `1223 passed / 0 failed / 33 skipped`，共 1256，与上一轮持平；日志无 `SOURCE_POLLUTION`）。**未新增迁移，head 保持 `v90`。** 五项缺陷共同点是"块建好了但没接上"，不是文案问题：①`fetchRagBlocks()` 每次云端调用都真去检索本厂资料/行业参考，注入的两个上下文键却没有任何出厂模板引用——检索完即丢，`citations` 恒空；同轮清掉另两个真孤儿键 `input_context`（六层数据已作为独立 JSON 附加，模板再引一份是同数据外发两遍）与 `process_graph`（值只是一句说明文，图谱路径 C3 早已收敛走）。②`buildPreviewContext()` 缺 `similar_cases`/`few_shot_examples`，提示词中心点"预览"直接显示 `{{原文}}`；已新增 `PROMPT_PLACEHOLDER_KEYS` 把白名单/正式/预览三方锁死。③C5 `makeResponseInstruction()` 是全局 system 文本却枚举"根对象必须包含…diagnostic_findings"，而该字段只存在于复盘诊断模板——七个非诊断模板收到的是两套矛盾字段清单；已改为"结构以用户消息契约为准"，并把 `evidence_missing`/`reasoning` 两个无处定义的字段名统一为真实的 `evidence.model_reasoning_summary`。④few-shot 声明"仅本地激活"但调用无条件，云端一直在注入（**非泄露**，语料取自 `desensitized_prompt`；问题是各自 taskId 的脱敏坐标系不同 + 白占预算），判据改用 `boundCtx` 非空，与同方法内 `physical_constraints` 同源。⑤`prompt:createVersion` 无鉴权无校验，已加 `requireAuth` + **service 层**校验（放 service 才能覆盖绕过 handler 的路径，也让门在"handler 校验、service 裸奔"时会红）；连带修掉 handler 改返回 `ipcErr` 后 renderer 把失败当"创建成功"的 B1 同型缺陷。新门 `test:v64-p1-prompt-wiring` 并已接入 `verify:body`（接链后重跑完整门，链内取得 13/13）。**同轮收尾**按负责人追加裁定收敛硬约束的 7 处静态重复陈述并统一四种措辞（理由是**指令一致性**不是省预算——套话合计仅约 150–200 字，此前"挤占真实数据"的说法已更正）；只删在别处已有更强形式的重复，保留全部携带独立信息的半句。门增至 **14/14** 并新增 ③c 守住"就近后果说明"（紧贴界值的那句 + system 层纪律），**分块断言**且刻意打在正式渲染而非预览上（夹具落真实 `industrial_limits` 逼出动态块）；反例实测：删掉候选槽位块的后果说明后 13/14 exit 1，还原后 14/14。收尾轮按 C 级验证：`build`、`test:v64-p1-prompt-wiring`、`v56-f8-outbound-prompt-contract`、主回归 `npm test`（`1223/0/33` 持平）均 exit 0，未重跑完整 `verify`（未触及 C5 判定逻辑、鉴权或迁移）。**无 A/B 评测能力，不能证明删减后模型约束遵守率不变**，依据是保留了全部就近约束与 system 层纪律。同轮按负责人裁定处置三个 `test/*prompt*` 一次性脚本（均连**真实用户库**、不被任何链引用、无有效退出码）：`verify-prompt-placeholders.js` 是假绿（失败仍 `exit 0`、只测正式路径，预览残留因此长期无人发现）、`verify-prompts.js` 无断言、`fix-prompts.js` **会写真实库且文件编码已损坏（实为 GBK）**。**删除被环境策略连续两次拒绝且未绕过**，前两个已加醒目废弃声明，第三个因重写非 UTF-8 文件会破坏其余字节而未改动；三者实际退役需负责人手动 `git rm`，清单见 P1 完成记录。处置后 `test-exit-code-census`、`test:docs-truth`、`test:doc-links` 均 exit 0。四轴不变：现场继续 `NO_FIELD_CONCLUSION`，发布继续 No-Go。未执行 Git commit/push。
- V6.4 §7 开放项 O64-1 / O64-3 / O64-4 收口（2026-08-08，Claude Opus 5）：**完整 `npm run verify` 取得 exit 0**（退出码单独落盘后回读，未使用任何尾接命令；主回归 `1223 passed / 0 failed / 33 skipped`，共 1256；日志无 `SOURCE_POLLUTION`；docs-truth 197 表 / 2204 列；M1 `failures: []`、`registry.ts` `linesPerEntry 2.3 / 基线 3`）。**O64-1/O64-3**：窗口聚合值（均值）不再冒充某条原始观测——新增 `src/services/window-aggregate-lineage-service.ts`，在写任务事实的同一事务内为每条聚合事实登记 `value_kind=CALCULATED` 的派生血缘（值/单位/时刻/批次与事实逐项对齐），并经 `data_transformations` 连回上游（时序取导入回执聚合行、化验值取窗内逐值行，样本数与窗口写进变换参数，不逐点建行以守全局裁定 4）；核验状态凭据是"该批次已由具名操作者在质量门通过后确认锁定"，凭据不齐一律 UNVERIFIED，上游行一个字节不改。顺带补上 C1 缺失的逐行 FK（派生血缘 `entity_id` = 任务:值表来源:字段），未声明时行为不变。**未新增迁移，head 仍为 v90**。反例门 `test:v64-o64-3-window-aggregate-lineage` 14/14（先红 4/14）。**O64-4**：`page-ml-monitor.js` 5466→4802、`page-process-graph.js` 7718→7209、`pageDomSignals` 4102→3481，拆出 4 个 Tab 模块（懒加载页的两个登记在 `app.js` 的 `_pageRuntimeScripts`），**M1 与 design-lint 基线数字一个未动**（`toFixedLiteralByFile` 按 36+15+1=52 总量守恒重分配）；反例门 `test:v64-o64-4-page-split` 10/10（先红 6/10）。同轮修掉 **O64-5** 记录的八条此前从未被跑到的既有失败（t1 长期红着使 verify 提前中止，链尾测试根本没跑），其中含 D3 语义种子未登记修订台账、v88 触发器导致 v70 反向脚本必须从新到旧执行、两个 V6.4 门"断言失败仍 exit 0"。四轴不变：现场继续 `NO_FIELD_CONCLUSION`，发布继续 No-Go。未执行 Git commit/push。
- V6.4 Q1 收口（2026-08-07，Claude Opus 5）：迁移 head 由 `v89` 推进到 **`v90`**（`scaleup_runs` 补 `cross_scope_json` / `cross_scope_hash`，跨装置口径披露的正文与内容哈希**分列存放**——同处一个 JSON 时"改正文顺手改摘要"不需要多写一行代码，分列后才抓得住）。放大推演现在会在两级工艺不一致时显式警示、如实标注"`to` 级工艺未参与任何数值计算 / 未做字段映射"并纳入 `semanticHashRef` 内容哈希；新增 `scaleup_field_mappings` 的建议—人工确认闭环（只有 `CONFIRMED` 进入推演口径，DDL 强制确认人与确认时刻）；`to` 级的字段范围 / 表达式约束 / 设备能力接成**可行性边界**并给出可实现性判定；规模基准两套键都缺时**响亮拒绝**，不再按 1 倍静默估算。**先红后绿**：把编译产物回退成修复前形态实测 `5/18 exit 1`（④ 的红点原文 `实际 ok=true（scale_ratio=null）`），还原后 `18/18 exit 0`。实测：`npm run build` exit 0；`test:v64-q1-scaleup-scope` exit 0（18/18）；**主回归 exit 0（1223/0/33，共 1256）**；`ipc:contract`（renderer 588/933、preload 588、handlers 726、preload-only 0）、`ipc-new-handler-gate`（726 channel）、`r2-preload-classification-gate`、`test:v64-b1-preload-stepup`、`i18n:check`、`design:lint`、`inline-handler-census`、`docs-truth-check`（DDL 事实源 197 表 / **2204** 列，+2 恰为本次两列）、`doc-link-check` 均 exit 0；15 个 `test:v64-*` 门逐个 exit 0。**完整 `npm run verify` 本轮实测 exit 1，不据此宣称完整门通过**——卡点是两条与 Q1 无关的既有红点，已登记为 `docs/V6.4/list.md` §7 的 O64-3（D1 的 fail-closed 快照自动发布 × O64-1 的聚合值无血缘 ⇒ 多样本窗口下建生产任务 100% 失败）与 O64-4（M1 只降不升门被 U1/G2/U3 的页面行数增长顶红，未调基线）。同轮另修两个由完整门逼出的既有缺陷：D3 把 `recycle_ratio` 正确标为 MV 后 O1 编译对**无量纲量**恒判缺单位（判据改为守"是否真的知道量纲"，`RATIO/DIMENSIONLESS/COUNT` 视为显式无量纲）、`v60-f3` 夹具从未走过 `grantAccess` 授权。四轴不变：现场继续 `NO_FIELD_CONCLUSION`，发布继续 No-Go。未执行 Git commit/push。
- V6.4 B2/B3 迁移推进（2026-08-07，Claude Opus 5）：迁移 head 由 `v83` 推进到 **`v85`**。`v84` 删除外发审计的 Token 计价列 `payload_cost_estimate`（负责人裁定删除 Token 计价整维：本产品的决策边际经济指工艺经济，不是 LLM API 花费）；`v85` 把 `batch_genealogy` 的旧种类词汇 `raw/batch` **归一**为 `material/production`，并用建表重建法给两个 kind 列补 CHECK 约束。`v85` 的 RENAME 用 `PRAGMA legacy_alter_table` 包住——`ALTER TABLE … RENAME` 会重解析整个 schema，老库升级链里一处既有的损坏触发器会在此炸出与本迁移无关的报错。同轮修掉 `v84` 在老库升级链上的 fail-closed 误伤（该表由 `legacy-baseline` 建、只对 version=0 的库跑，停在 v1/v2 的历史 fixture 本就没有它），并给迁移可靠性门补登记 v84/v85 的迁移包产物（删列包的产物是「该列不存在」，须用 `NOT EXISTS` 判定）。实测：主回归 `test/run-tests.js` **exit 0（1223/0/33，共 1256）**、`test:v64-b1-model-default` / `test:v64-b2-cost-removal` / `test:v64-b3-genealogy` 均 exit 0、`ipc:contract` / `ipc-new-handler-gate` / `i18n:check` / `design:lint` / `docs-truth-check` / `doc-link-check` 均 exit 0。**完整 `npm run verify` 本轮未跑，不据此宣称完整门通过。**
- V6.4 A0 切线（2026-08-07，经项目负责人"按照计划开工"明确裁定）：活跃状态源由 `docs/V6.3/list.md` 切到 `docs/V6.4/list.md`。切线时迁移 head 保持 `v83`（现读 `src/main/migrations/registry.ts`，最高 `v083`），Node `24.14.1` / npm `11.11.0` / Electron `43.2.0` 与机器标记一致；工作区除 V6.4 文档与本次 A0 改动外，仅保留负责人自己对 `docs/V6.0/60天上线手册_v1.md` 的既有修改，未清理。**A0 同时修掉一个路径写死的门**：`scripts/docs-truth-check.js` 的活跃战线四轴/动态事实断言原按 `docs/V6.3/list.md` 单一路径读取，切线后会继续守着已归档清单而让真正在领项的清单无人看守；已改为从 `current-baseline:active-status` 解析（函数更名 `validateV63DocsTruth` → `validateActiveLineDocsTruth`），并补三条自检反例：标记缺失响亮失败、断言真的跟随标记改向、"上一战线已归档"不接受自指句。A0 只改入口、基线、活跃清单与该门，不改业务源码，按共同契约分级验证走文档级，不机械重跑完整 `verify`。
- V6.3 O 系列遗留开放项收口（2026-08-06，Claude Opus 5 审核线第二轮，本工作区未提交状态）：`docs/V6.3/list.md` §10 登记的 O-1～O-6 六项全部落地，每项均带反例门。迁移 head 由 `v82` 推进到 **`v83`**（O-4 新增追加式 `decision_pipeline_run_events`，含 `audit_logs` 存量回填，回填前按仓库纪律 `PRAGMA table_info` 探 `action_target_uuid` 可选列）。要点：O-2 为 `assertEntityAccess` 通用 admin 早退分支补 `entity_access_admin_bypass` 记账（判据与 S4 一致，仅在非 admin 路径本不会放行时记；60s 抑制窗口为**有损**记账并在 `detail_json` 中显式披露）；O-3 把 `dataset_snapshot_id` 绑定到既有 `model_training_candidates.dataset_sha256` 并重算校验哈希漂移，**未新增迁移**（登记时"需新建快照登记表"的判断已更正）；O-4 编排器改为只读不参与归档的台账、审计行与台账行同事务写入；O-5 评分器复用 census 的剥注释与属性赋值排除语义，实测误报 16→0；O-6 语义哈希门补同文件一次赋值间接写法，覆盖边界（不做跨函数/跨模块流分析）在门内注释与运行输出中如实打印。**O-6 的首次处置被负责人否决并已重做**：新暴露的 6 处存量原以"摘要已落库/已外发，换算法会让历史行失配"为由冻结，该理由不成立（系统未进入生产、库里全是种子数据），7 处摘要已全部迁到 `semanticHashRef`，间接站点计数 6→0、总存量 23→15；顺带修正 `requestPayloadHash` 截断到 16 位（无法比对也谈不上防篡改）与 `c5PayloadHash` 送进 C5 证据契约会因非 64 位十六进制被静默丢弃两处实现缺陷。剩余 15 处相邻写法存量同样无历史数据顾虑，只是尚未逐个复核语义域与落库形态。
- V6.3 直哈希存量清零（2026-08-06 同日第三轮，负责人指示"一块清理掉"）：剩余 15 处全部迁完，`scripts/semantic-hash-gate.js` 的 `LEGACY_DIRECT_BASELINE` **清空为 `{}`**，生产 `createHash` 调用由 74 降至 **59**，直哈希站点计数 0。承载位置自由的 9 处存完整 `semanticHashRef` 引用串；承载位置硬校验裸 64 位十六进制或摘要要拼进固定形状标识（`i7-<32hex>`、`m3:<hex>`）的 9 处走新增的 `semanticSha256Hex(domain, value)`——与 `semanticHashRef` 共用唯一的 `semanticPreimage()`，两者不可能算出不同摘要。三处非机械迁移必须记住：①`batch-economic-accounting` 的 `sha()` 与 `handover-batch-ingestion` 的 `sha256()` 各自服务两种语义，**共用无域助手时载荷字节偶然相同即撞哈希**，已改为域由调用方给；②`recommendation-effectiveness` 的 `dataset_sha256` 与 `formal-training-run-service` 共用同一列、对方按 `datasetSha256()` 重算比对，**写成引用串会让 O-3 的 `assertDatasetSnapshotBound` 恒判 `DATASET_SNAPSHOT_HASH_DRIFT`**，故改走同一套 `canonicalizeDatasetSnapshot` + `datasetSha256`（顺带修掉旧写法的键序依赖）；③`pack.content` 是 `.cgpack` **磁盘交换格式**，换算法即破坏格式兼容，19 个随包资源已用 `scripts/build-industry-packs.js` 与 `npx electron scripts/build-needle-coke-demo-pack.js` 重生成并逐个复验，用户手上导出的旧包会响亮失败——有意取舍。另修 `test/domains/demo-governance-license.js` 的 S113-2：名为"往返 sha256 校验通过"却只断言摘要形状，已补篡改 `payload.graph_nodes` 必须被 `parsePackFile` 拒绝的真反例。本轮完整 `npm run verify` **exit 0**（退出码单独落盘后回读；主回归 `1223 passed / 0 failed / 33 skipped`，共 1256；日志无 `SOURCE_POLLUTION`）。四轴不变：现场继续 `NO_FIELD_CONCLUSION`，发布继续 No-Go，`F1` 继续 `⏸`；本轮无新增迁移，head 保持 `v83`；未执行 Git commit/push。
- 同轮门禁纪律（累计第 4～5 次）：后台任务通知两次回报 "exit code 0"，落盘退出码实为 `1 / 1`——**通知不可作为门禁结论**。两轮红点**都是只断言取值形状的哈希断言**（`assert.match(x, /^[a-f0-9]{64}$/)`），名字写着"校验通过"却既不证明哈希算的是这份数据、也不证明篡改会被拒。已就地做实而不是把正则改宽：`v60-external-review-b4` 改为用同一入口对 `ledger.evidence` 独立复算；`v60-j3-economic-traceability` 因哈希载荷含未暴露的 `selected` 段无法复算，改为至少断言到**域**（域写错以前查不出来）；`demo-governance-license` S113-2 补真篡改反例。教训：跨模块换哈希实现前，除了 grep 旧实现的名字字符串，还要 grep 被改字段的形状正则——它们会成批失败，而那正是把它们做实的时机。
- 门禁纪律记录（本轮三次完整门，通知均回报 "exit code 0"，实际为 `1 / 1 / 0`——退出码一律以落盘文件回读为准）：①第一次 exit 1 卡在主回归 `S72-2`（`test/domains/economic-foundations.js` 仍用 `crypto.createHash` 复算 `breakdown_json` 比对封签）；顺带发现 `test/v60-j5-economic-golden.js` 的“篡改必须使封签失效”断言迁移后左右两侧算法不同，**不篡改也恒不相等**，已退化为永远通过的摆设，改回同算法比对。②第二次 exit 1 卡在 `test:v63-q1-economic-foundations` 契约门：它硬编码字符串 `crypto.createHash` 作为“经济域夹具必须真的验封签”的令牌，实现换成 `semanticHashRef` 后能力还在、令牌对不上，令牌已同步更换。③同轮 M1 增量门报 `functionLines` 1930→1939（`callExternalModel` 因新增注释与 C5 解析代码变长）。该维度没有追加式登记表那种结构性理由，**调基线即假绿**，故反过来改代码：把 C5 派生上下文哈希抽成模块级 `c5DerivedContextSha256()` 并精简两处注释，函数回到 1930，基线一个数字未动。教训：改动正确的实现会撞出一批“守着旧实现细节而不是守着能力”的断言（硬编码算法名、硬编码行数），这类断言必须跟着能力走。
- O-7 根治（2026-08-06 第四轮）：M1 增量门对追加式登记表改按 **`行数 ÷ 登记项数`** 度量（`src/main/db-migrations.ts` 当前 `8601 / 82 = 104.9`，基线 `105`，只降不升），该文件已移出 `critical.fileLines`，`appendOnlyRegistryNote` 那套"允许随迁移包上调 + 人工判断"的权宜作废。结构性增长自动摊薄、单包臃肿与非迁移内容膨胀仍判红；`entryPattern` 匹配不到登记项或文件不存在时**响亮失败**，不给"登记成登记表再写错正则"留静默通道。反例门 `test:v63-m1-maintainability-metric`（7/7）已接入 `test:quality-gates`，为此新增仅测试用的 `M1_GATE_BASELINE` / `M1_GATE_REGISTRY_ROOT` 覆盖点。残余边界：追加极小迁移包可小幅预存额度（代价高于收益，接受）；本项只改度量口径，按版本拆模块另见下一条。本轮完整 `npm run verify` **exit 0**（退出码落盘后回读；主回归 `1223 / 0 / 33`，共 1256；无 `SOURCE_POLLUTION`），链内 M1 证据打出 `linesPerEntry: 104.9 / baseline: 105`。至此 `docs/V6.3/list.md` §10 无开放项——但表下「收口后仍然成立的边界」六条继续有效，四轴不变（现场 `NO_FIELD_CONCLUSION`、发布 No-Go、`F1` `⏸`），head 保持 `v83`，未执行 Git commit/push。
- `db-migrations.ts` 按版本拆模块（2026-08-06 第五轮，补做上一条明确未做的那一半）：**8601 行 → 285 行**（只剩运行器），迁移内容拆到 `src/main/migrations/` 下 88 个模块——`vNNN.ts` ×82（各含该版本 DDL、条件逻辑、校验器与反向 SQL）、`registry.ts`（唯一汇总入口，**加载时断言版本连续递增**，漏登记或缺号当场抛错，不留到升级用户库那一刻）、`types.ts` / `helpers.ts` / `settings.ts` / `legacy-baseline.ts` / `retired-noncore.ts`。`settings.ts` 是为打破"运行器 → registry → vNNN → 运行器"的循环依赖而拆——该环会让 `LATEST_MIGRATION_VERSION` 在特定加载顺序下变 `undefined`。公开 API 未变：`migrateVNNForTest` / `VNN_REVERSE_SQL` 等继续从 `db-migrations.ts` 再导出，调用方 import 路径不动。**等价性证明比"测试都过了"更硬**：拆分前后分别从空库跑到 head，`sqlite_master` 全量 DDL 规范化后哈希完全相同（`ec4e267d…9516e9`，598 对象，`user_version=83`）；另 `test:v62-v1-db` 7/7。**按单文件名读迁移源的门与测试必须同步改为目录感知**，否则拆分会静默削弱它们：`docs-truth-check.js` 的 DDL 事实源（改后仍为 197 表 / 2202 列，一字不差）与 `migrationVersions()`、退役表迁移豁免；`user-facing-task-code-check.js` 的迁移抛错文案扫描；`test/v61-m7-dqobs.js` 与 `test/domains/security-credibility-regression.js` 的迁移登记断言（两处都补了"registry 真的装了它"——只查模块存在会漏掉"文件建了但没人跑"）。M1 追加式登记表口径改指 `registry.ts`（`189 / 82 = 2.3`，基线 `3`），`db-migrations.ts` 完全退出 critical 清单，critical 文件 4 → 3；反例门加固到 8/8。残余：`migrations/` 合计 9352 行，比原先多约 750 行，全是 88 个文件各自的模块头注与 import，属拆分固有成本，不是新增逻辑。本轮完整 `npm run verify` **exit 0**（退出码落盘后回读；主回归 `1223 / 0 / 33`，共 1256；无 `SOURCE_POLLUTION`）。四轴不变，head 保持 `v83`，未执行 Git commit/push。至此 O-7 两条路径（度量口径 + 按版本拆模块）均已走完。
- 同轮门设计张力（原始记录，处置见上一条；已登记为 `docs/V6.3/list.md` §10 的 O-7）：`v83` 使 `src/main/db-migrations.ts` 由 8508 行增至 8601 行，触发 M1 增量门的 `fileLines` critical 恶化。该文件是追加式迁移登记表，行数随每个迁移包结构性增长，按普通 critical 文件冻结等于冻结此后所有迁移。已在 `scripts/m1-maintainability-baseline.json` 加 `appendOnlyRegistryNote` 并把该条目上调到 `8601`——**本次上调由迁移 `v83` 引起**；其余 critical 文件仍严格只降不升。这是权宜不是根治。
- 本轮完整门实测：完整 `npm run verify` **exit 0（447.5s，O-6 重做后重跑）**，退出码单独落盘后回读，未使用任何尾接命令；主回归 `1223 passed / 0 failed / 33 skipped`（共 1256），33 处跳过全部为 `ml_server` 离线的显式结构化记录；日志无 `SOURCE_POLLUTION`，跑前跑后 `git status --porcelain` 完全一致。`test:v63-m1-graph-registrar` 与 `test:v63-m1-maintainability` 在链内取得 exit 0（`TC63-MAINT` 通过、`graphIpcHandlers=44`、`failures: []`）。另单独取得 exit 0：`test:v62-v1-db`（7/7，含 v83 正反迁移与畸形同名表阻断）、`test:v62-list-truth`（46 项）、`test:docs-truth`（34 项状态、19 条源码断言、DDL 事实源 **197 表 / 2202 列**）、`test:doc-links`（活跃范围零断链）。不改变任何任务的运行时可达、现场验收与发布批准轴；现场继续 `NO_FIELD_CONCLUSION`，发布继续 No-Go，`F1` 继续 `⏸`。未执行 Git commit/push。
- V6.3 独立复核与收口整改（2026-08-06，Claude Opus 5 审核线，本工作区未提交状态）：完整 `npm run verify` **exit 0（551.6s）**，退出码单独落盘后回读，未使用任何尾接命令；主回归 `1223 passed / 0 failed / 33 skipped`（共 1256），33 处跳过全部为 `ml_server` 离线的显式结构化记录。整改前同一 commit 上的完整门实测为 **exit 74（`VERIFY_SOURCE_POLLUTION`）**：链内每个门都通过，但 `.ci-evidence/q1-performance-boundary.json` 被提交入库且由 `test:v63-q1-performance-boundary` 每次运行重写，完整门运行自己的门时即改动被跟踪文件。修法为把 `.ci-evidence/` 移出 git 跟踪并加入 `.gitignore`（与 `sbom-out/` 同一处理），正式证据继续由 CI workflow 以 artifact 上传并由 `scripts/ci-artifact-inventory.js` 逐文件哈希。
- 同轮另两项整改：`test:v63-m1-graph-registrar` 与 `test:v63-m1-maintainability` 此前不被任何链引用，已接入 `test:quality-gates` 尾部并在本次 `verify` 链内取得 exit 0（`TC63-MAINT` 通过，`graphIpcHandlers=44`）；`decision-pipeline-orchestrator.ts` 的 O5 影子运行观测按 O4 既有纪律如实标注为 `shadow_evidence_mode=ORCHESTRATOR_STATIC_ASSERTION` / `independent_shadow_execution=false` / `INDEPENDENT_SHADOW_EXECUTOR_UNAVAILABLE` 并纳入 O5 内容哈希，`test/v63-r1-pipeline.js` 新增对应断言防回归。本轮无新增迁移，head 保持 `v82`；不改变任何任务的四轴状态，现场继续 `NO_FIELD_CONCLUSION`、发布继续 No-Go、`F1` 继续 `⏸`。未修复项已登记为 `docs/V6.3/list.md` §10 遗留开放项（含流水线状态随 90 天审计归档失效、四条被承诺却未落地的移交项）。未执行 Git commit/push。
- V6.3 R2/Q1 集中收口（2026-08-06，本工作区未提交状态）：R2 真实 Electron 旅程已覆盖授权任务/批次选择、manifest/model 过滤、启动、刷新、后台 RUNNING 后重入、取消、重试、O1～O5/C6、收据、审计与 `pageErrors=[]`；`decisionPipeline:options` 使用主进程授权/生产证据/治理事实，页面不再手填 ID。136 条 preload 分类全部退役，`current=0/ledger=136/active=0/retired=136`，后端兼容 handler 暂保留有 owner/reviewDate 例外。
- 当前 IPC/门禁事实：U1 退役后 `npm run ipc:contract` exit 0（renderer `577 methods/919 calls`、preload `577`、handlers `715`、backend-only exceptions `141`、preload-only `0`）；`node scripts/ipc-new-handler-gate.js`、`npm run build`、分类门与 R-C 均 exit 0。`npm run test:quality-gates` exit 0（136.7s）；Q1 全部领域 contract、权限反例、Windows directory-junction/reparse、在线 ML 结构化阻断和性能边界均通过，既有 `.ci-evidence/q1-final.evidence.json` 为 `PASSED/GO/ONLINE_ML_VERIFIED`。
- 该轮 `npm run verify` exit 0（565.6s），主回归 `1223 passed / 0 failed / 33 skipped`（共 1256）；本次默认环境的离线 ML skip 均为显式结构化记录，未伪装成通过。**独立复核更正（2026-08-06）**：该 exit 0 只能成立于 `.ci-evidence/*.json` 入库之前；这些文件入库后，同一 commit 上的完整门实测为 exit 74，直到本页首条记录的整改落地才重新取得 exit 0。计数本身经复核复现无误，退出码结论以首条记录为准。`R2`、`Q1`、U1 和 M1 当前标记为仓库轴 `✅`；逐场景独立重算执行器、真实杀进程恢复、现场验收、签名发布和最终 Go/No-Go 仍不由仓库门推出，`F1` 保持 `⏸`。

- V6.3 S1/S2/S3/B1/H1/C1/D1/R1/R2/Q1 历史实测（2026-08-05，本轮 Q1 收口前）：迁移 head 保持 `v82`。R1 hardening 已补 active model registry 交叉核验、O2 审计故障回滚/失败尾审计、规则/机理冲突、无可行候选与 OOD/缺区间等动态反例，并把 O4 保守边界元数据纳入最终内容哈希；R2 已在现有决策中心嵌入四个 pipeline API 和六步摘要，并完成当前 136 项 preload-only 暴露的机器可校验分类（`backend_only=129`、`deprecated=7`、`product_ui=0`、`tooling=0`），但尚未实际收缩；Q1 已接入 reparse 严格动态门和显式在线 ML 阻断证据语义。纳入在线 ML/reparse 契约后的完整 `npm run verify` **exit 0（505.6s）**，主回归 `1229/0/29`（共 1258）；`npm run test:quality-gates` exit 0（75.7s），`test:ui` exit 0（170.3s；中英文各 14 页，0 失败、0 警告）；`npm run ipc:contract` exit 0（renderer 580 methods/922 calls，preload 716，handlers 719，preload-only 136）。该事实只闭合已声明的仓库门、页面加载/冒烟、分类登记、默认离线回归和在线/reparse 门契约，不外推 R2 真实启动/取消/重试点击、授权任务/批次选择、preload 实际收缩、Q1 真实在线 ML 全门、O4 逐场景独立重算、真实杀进程恢复、现场验收、签名发布或最终 Go/No-Go。
- 战线切换：2026-08-03 经项目负责人“继续完成 6.3”明确裁定启动 V6.3。切线基点为 `bc4d03e`；数据库迁移 head `v82`，Node `24.14.1`、npm `11.11.0`、Electron `43.2.0`、Python `3.11.9` 均与机器标记/依赖清单一致。切线时无未提交业务源码或迁移差异，已有 V6.3 独立复核文档与清单增补作为受保护输入保留。
- V6.3 A0 沿用最近一次全项目源码复核的完整门事实：`npm run verify` exit 0（405.7s）、coverage 57.66%（79/137）、10 万规模性能最慢 14.267ms、UI 中英文各 14 页失败/警告均 0、CdpGateway 与 ML 冷启动门通过；独立复核另确认完整门有 29 处跳过，其中 19 处因 `ml_server` 离线，故它们已登记为 V6.3 Q1/C1 待整改，不能被 A0 外推为在线 ML 全链已证。A0 只改入口、基线和 docs-truth，不机械重跑完整 `verify`。
- 战线切换：2026-08-01 经项目负责人裁定启动 V6.2（承诺范围为全量 45 项，实施仍按 `docs/V6.2/list.md` §10.3 三切片顺序推进）。G0 只改文档与基线标记；G1 新增 characterization 测试与夹具，未改业务代码、数据库或迁移；G2 新增迁移 v70（字段语义身份层），未改任何既有消费者；G3 新增迁移 v71（工件版本登记与失效传播），并把 `decision_run_manifests` 此前恒为 NULL 的 `graph_sha256`/`rule_set_sha256`/`unit_set_sha256` 三列接上真实版本锚（**历史行不回填**）。
- V6.2 G0～G3 轮次实测（2026-08-01，Node `24.14.1` / npm `11.11.0`）：`npm run verify` 退出码 0；主回归 `1228/0/29`（共计 1257，与 V6.1 收口轮持平——G1/G2/G3 新增的都是独立进程的专项段，不计入主回归计数）；`npm run test:v62-g1-characterization` 通过；`npm run test:v62-g2-semantics` 29 项通过；`npm run test:v62-g3-version` 40 项通过；`npm run test:v62-g1-characterization-online` 连续两轮通过（隔离 ML 服务，子进程与临时目录已回收，**不进** `verify` 链）；v70/v71 正反迁移、v1 fixture 整链升级与最小/空结构库自足性均通过；`test:docs-truth` 通过（34 项任务状态、19 条源码断言，DDL 事实源 `188 表 / 2092 列`）；`test:doc-links` 活跃范围零断链；`test-exit-code-census` 通过。本轮未改渲染层，未重复 `npm run test:ui`。
- V6.2 G4 轮次实测（2026-08-01）：迁移 head 推进到 v72；门 `TC62-GOV` **11/11**、`npm run build`、主回归 `1228/0/29` 及受影响的模型、批次 ACL、配置治理、runtime、remediation、文档、发布供应链和质量专项均 exit 0。最后一次聚合 `npm run verify` 在执行器 `1804.1s` 上限处超时且未取得退出码，故这里**不登记完整门通过**；超时后无本轮 Node 子进程残留。项目负责人已裁定后续普通任务不逐项重复完整门，改为专项+受影响回归+build，完整门集中到高风险切片/发布收口执行；发布 Go/No-Go 仍未满足。
- V6.2 I1 轮次实测（2026-08-01）：图谱叠加改为显式、已授权 `SERVER_DB_FACTS` 快照与逐字段主指标槽，不再按批次猜最新任务/黄金或生成跨量纲节点均值；NULL 工艺节点 fail-closed 排除。门 `TC62-OVERLAY` 后端 **25/25** + UI **8/8**、E5A、G1 characterization v3、R3 ACL、build、i18n、IPC 新通道门、docs-truth、diff check 均 exit 0。按项目负责人裁定未逐项重复完整 `verify`/`test:ui`；完整发布门仍未证明。
- V6.2 I2 轮次实测（2026-08-01）：迁移 head 推进到 v73；`ReconciliationService` 成为正式物料/能量衡算 v2 真源，GraphRAG 只输出 `CONFIGURATION_ADVISORY/NOT_CHECKED`。正式模型使用同表追加 revision、完整定义/哈希重放、独立 `RECONCILIATION_MODEL` ACL 与双人批准；run/审计原子提交，主测点/密度/组成精度按字典单位域传播。门 `TC62-BAL` **18/18**、G4 **11/11**、V6.0 I2 真实引擎回归、`tsc`、build、scoped diff check 均 exit 0；独立 Codex Auto Review 复核的四项阻塞均 CLOSED。按项目负责人裁定未重复完整 `verify`；完整发布门仍未证明。
- 门禁纪律记录（供后续复核者参考）：①G2 首轮门禁用 `npm run verify > log 2>&1; echo "EXIT=$?"` 起后台，回报的 exit 0 实为 `echo` 的退出码，实际主回归为 `1226/2/29`——门禁命令尾部一律不得追加任何命令；②协调者曾在 verify 运行期间并发编辑文档，触发 `VERIFY_SOURCE_POLLUTION`（首次为报告-only，第二次以退出码 `74` 硬失败）；③G3 首轮完整门禁以 `exit=1` 停在 G2 段，根因是 G2 的 `TC62-SEM-026` 把回拨重迁后的期望版本**写死为 70**，v71 落地即红（主回归本身当轮已是 `1228/0/29`）——**回拨 `user_version` 重迁类用例一律不得写死版本号**，改为断言推进到 `LATEST_MIGRATION_VERSION` 并另验目标包产物是否装回。上表登记的 exit 0 来自**全程不修改工作区**的重跑。
- 上一轮源码基点：`main@e130eb7`（M10 已提交）加 V6.1 M9 / M6 / M8 / M11 / R5 / X4 / Q2 / Q3 / Q4 收口工作树；迁移新增 v68（M9 特征契约注册表）与 v69（R5 批次生命周期与交付报告）；协调者未执行 commit/push。
- 锁定工具链：Node `24.14.1` / npm `11.11.0`。
- `npm run verify`：主回归 `1228/0/29`，退出码 0（2026-07-31）；v68/v69 正反迁移，以及 M9（TC61-WINFEAT-001～013 + Python 009～013）、M6（TC61-MLADMIT-001～010）、M8（TC61-OUTBOUND-001～012）、M11（TC61-ACCURACY-001～010）、R5（TC61-BLIFE-001～007）、X4（TC61-DXF-016～022）、Q3 全链 E2E（TC61-E2E-001～009 + 七类反例注入）、M10 各专项（均为独立进程，不计入主回归计数）及既有 V6.1 专项、i18n、design lint、IPC 新 handler 门、退出码普查、preload 治理、docs-truth、文档链接检查（活跃范围零断链）、网关和供应链专项全绿。
- `npm run test:ui`：`168.8s`，**0 失败、0 警告**（2026-07-31，Q2 轮次重跑）；含 Q2 新增的键盘可触发、三档响应式无横向溢出与亮暗主题可读性真实 DOM 断言。M6/M8/M9/M10/M11/R5、X4 与 Q3/Q4 均无渲染层行为改动（X4 的 TC61-DXF-022 只对渲染层源码加断言，未改代码），未重复长跑。
- `npm run test:p0-c-ml-cold-start`：4 项通过。
- `npm run test:v57-q1-online`：冷启动 3/3，隔离在线全链路 `13/0`，测试服务和临时目录已回收。
- `npm run coverage:gate`：整体函数覆盖 `58.09%`，最低线 `50%`，通过。
- `npm run performance:gate`：`100002` 行、10 条查询，最慢 `14.995ms`，通过。
- 本地源码整改门：`Go`。正式生产结论仍取决于产品/现场证据和提交后的源码包一致性检查；Windows 代码签名按项目负责人指示不纳入本轮。

测试计数属于一次门禁的证据，不是源码可静态推导的事实。每次完整门禁后更新本节的命令、计数、退出码与 commit；机器标记由 docs-truth 强制防漂移。

## V6.3 S2 轮次实测（2026-08-05）

- S2 完成 admin + single-use step-up 的备份/密码/恢复授权，主进程会话 actor，签名三资产、外置 trust anchor、quarantine 前置校验、幂等 restore journal/rollback，以及 fail-closed 的安全 ML loader；发布 staging 新增确定性 trust manifest 生成与 provenance 绑定。迁移 head 保持 `v82`，未新增迁移。
- 专项门：`npm run build` exit 0；`test:v63-s2-backup-trust` exit 0（48.2s）；`test:v63-s2-safe-artifact-loader` exit 0（1.8s）；`test:v63-s2-release-model-trust` **8/8**、exit 0（16.2s）；`test:p0-e-release` exit 0（15.6s，6 文件/27 哈希）；`test:p0-c-ml-cold-start`、本地保护、state/auth/audit、auth/a11y、main-thread、IPC contract/new-handler 和 i18n 均 exit 0。
- 完整门：最终 `npm run verify` exit 0（472s），主回归 **1229 passed / 0 failed / 29 skipped**（共 1258）；最终 `npm run test:ui` exit 0（170.6s），中英文各 14 页及备份页旅程 **0 失败 / 0 警告**。
- 未外推边界：没有 journal 的历史 restore 残留继续 fail-closed、需人工取证；本机未安装可选 LightGBM，未取得其动态兼容证据；19 项离线 ML 跳过仍由 Q1/C1 跟踪。仓库/UI 门不授予现场、签名发布或最终 Go/No-Go。

## V6.3 S1/S3/B1 轮次实测（2026-08-05）

- S1：renderer 通用 `setting:get/getAll/set/setMultiple` 已收缩为严格 allowlist 的 `settingsControl:*` 控制面；秘密迁移/Ed25519-HMAC 轮换、具名备份/DP/金丝雀/质量权重/DAG/位号策略写入均使用主进程 actor、admin capability 与事务审计。S1 专项 `TC63-SETTINGS` 为 21 assertions，exit 0。
- S3：`ml:admitCandidates` 已接入 `DECISION_CANDIDATE CREATE` 治理、服务端 manifest→task→VALID production snapshot→batch 作用域推导、会话 actor 冻结、候选/审计同事务、幂等与 ID 复用阻断。S3 专项、V6.2 O2 admission、V6.2 G4 governance 均 exit 0。
- B1：受控 wheelhouse SBOM、PEP 639/许可证/hash 校验、reparse/path 防护和 provenance 已接线；真实输出 client 410、gateway 538、ML 27 组件，`test:v63-b1-sbom` 与 `test:p0-e-release` 均 exit 0。`npm audit` 因本机注册表未提供 audit API 仍为 `available:false`，不外推为零风险。
- 共享门：`npm run build`、`npm run ipc:contract`、`node scripts/ipc-new-handler-gate.js`、`node scripts/test-exit-code-census.js`、`npm run test:quality-gates` 均 exit 0；`rc-preload-governance` 当前精确计数为 136（S1 新增 3 个 test/source contract-only 管理操作）；最近一次 `npm run test:ui` exit 0（170.1s，中英文各 14 页及备份页，0 失败/0 警告）。本轮完整 `npm run verify` 已取得真实 exit 0（403.9s），主回归 `1229/0/29`。
- 迁移 head 保持 `v82`，无新增迁移；R1/R2、Q1、F1 等仓外/后续依赖保持未闭合，现场、签名发布和最终 Go/No-Go 不由本轮仓库门推出。

## V6.3 H1/C1/D1 轮次实测（2026-08-05）

- H1：`semanticHashRef(domain, value, version)` 成为新增结构化语义身份的唯一版本化入口；决策收据保留历史 `receipt_sha256` 并派生 `receipt_semantic_hash`，legacy 验证只在显式 `allowLegacy` 下返回 `BACKFILL_CURRENT`。`npm run test:v63-h1-semantic-hash` exit 0（11 assertions），`scripts/semantic-hash-gate.js` 盘点并冻结 17 处存量直接结构化 SHA，未机械迁移文件/密钥/审计/协议哈希。
- C1：PR/push、nightly、release-only 三层 workflow、完整 SHA action 固定、结构化 evidence/log hash 和 artifact inventory 已接线；`npm run test:v63-c1-ci` exit 0；`npm run ci:pr` exit 0（23.9s，build/docs truth/doc-links/IPC/security/P0-D/P0-E 全通过）。未实际触发 GitHub Actions/nightly runner 或真实签名发布。
- D1：V6.2 方案激活语义、`graph_snapshots` legacy/dead compatibility 与 `GRAPH_REVISION` 当前事实源已统一；V6.3 四轴不联动及动态基线机器检查已加入 docs-truth。`npm run test:docs-truth` exit 0（34 项状态、19 条源码断言、DDL 196 表/2195 列）；`npm run test:doc-links` exit 0（活跃范围 0 断链）；`git diff --check` exit 0。
- 本轮未新增迁移，head 保持 `v82`。H1/C1/D1 仅闭合仓库实现/测试轴；运行时可达、真实现场、签名发布和最终 Go/No-Go 继续保持各自 No-Go/待证边界；未执行 Git commit/push。

## V6.3 R1 轮次实测（2026-08-05）

- `test/v63-r1-pipeline.js` 真实 Electron IPC/服务动态覆盖完整六步、伪造事实、同键异请求、取消/重试/supersede、旧版本重放、禁止 DCS/MES/PLC 直控、active registry 作用域/权威状态、O2 审计写失败、失败尾审计故障、规则/机理冲突、无可行候选和 OOD/缺区间；O4 显式输出 `CONSERVATIVE_O3_INTERVAL_REUSE`、`independent_ml_recalculation=false` 和 `INDEPENDENT_STRESS_EXECUTOR_UNAVAILABLE`，并将边界元数据纳入内容哈希。`npm run test:v63-r1-pipeline` exit 0；`npm run ipc:contract` exit 0（preload 716、handlers 719），`node scripts/ipc-new-handler-gate.js` exit 0；preload 精确悬空基线为 140，`node test/rc-preload-governance.js` exit 0。
- `npm run test:quality-gates` exit 0（70.2s）；最新 `npm run verify` exit 0（426.2s），主回归 `1229/0/29`（共 1258）。本轮无新增迁移，head 保持 `v82`，未执行 Git commit/push。R1 已标记为仓库轴 `✅`；O4 统一逐场景执行器、真实杀进程后重启恢复和 R2 页面旅程仍属运行时/后续边界，现场验收、签名发布和最终 Go/No-Go 不因本轮自动成立。

## V6.3 R2 轮次实测（2026-08-05）

- 现有决策中心任务详情已接入 R1 `decisionPipeline.start/get/cancel/retry`，以结构化字段启动，不新建平行中心；六步状态、候选漏斗、稳健筛选、O4 保守区间复用边界、安全盾/禁止直控、拒绝原因、步骤 hash 与 C6 收据均可渲染，API 失败统一 fail-closed，动态内容经过 HTML 转义。
- `node test/v63-r2-decision-ui.js` exit 0；`npm run test:quality-gates` exit 0（75.7s，含 R2 UI、preload 分类、Q1 在线 ML 契约与 reparse 动态门）；`npm run test:ui` exit 0（170.3s，中文/英文各 14 页，0 失败/0 警告）；`npm run ipc:contract` exit 0（renderer 580 methods/922 calls，preload 716，handlers 719，preload-only 136）；`node scripts/r2-preload-classification-gate.js --json`、`node test/v63-r2-preload-classification.js`、`node test/rc-preload-governance.js`、`node scripts/ipc-new-handler-gate.js`、`npm run i18n:check`、`npm run design:lint`、`npm run build` 均 exit 0。
- 本轮取得 R2 的源码/contract、页面加载与 UI 冒烟及 136 项逐项机器分类登记证据；纳入在线 ML/reparse 契约后的完整 `npm run verify` 已 exit 0（505.6s）。但 129 个 `backend_only` 仍真实存在于 preload，7 个 `deprecated` 仍待退役，尚未取得真实窗口内启动、刷新、取消、失败重试点击及授权任务/批次选择器证据。因此 R2 保持 `🔄`，运行时可达、现场验收、签名发布和最终 Go/No-Go 不因本轮自动成立；未执行 Git commit/push。

## V6.3 R2 真实窗口旅程定向事实（2026-08-06）

- `node test/v63-r2-reachability.js` exit 0：隔离 Electron 窗口完成管理员初始化、授权任务选择、VALID manifest/active model 下拉过滤，真实点击启动→刷新→后台 RUNNING 后重新进入→取消→重试；页面呈现 O1～O5/C6 与 C6 收据，审计链包含 `DECISION_PIPELINE_STARTED`、`DECISION_PIPELINE_CANCELLED`、`DECISION_PIPELINE_COMPLETED`，renderer `pageErrors=[]`。
- `decisionPipeline:options` 通过 `decisionPipelineOrchestrator.getLatestForManifest()` 返回 `latest_runs/active_run`，页面不自行拼接 `run_id`，重新进入后可按主进程事实恢复可操作状态；候选单位改为 `resolveField()` 安全解析并带离线回退。
- 同轮定向 `node test/v63-r2-decision-ui.js`、`npm run build`、`npm run ipc:contract`、`node scripts/ipc-new-handler-gate.js`、`npm run test:docs-truth` 与 `npm run test:doc-links` 均 exit 0；遵循“不做完一项就跑完整门”，未重新运行完整 `npm run verify`/`npm run test:quality-gates`。该条记录之后又完成一批 63 项 preload 收缩，当前 live `backend_only` 为 66，R2 继续 `🔄`，现场/发布轴保持 No-Go。

## V6.3 R2 preload 退役定向事实（2026-08-06）

- 7 个无 renderer 直接消费者的过期桥接已移出 preload：`task.delete`、`desensitization.preview`、`recommendation.saveFeedback`、`ml.reverseInfer`、`auth.hasPassword`、`modelRegistry.recordIndustrialValidation`、`orchestrator.applyDecision`；后端 handler 暂保留为有 owner/reviewDate 的兼容例外。
- 分类账保留 136 条历史记录并以 `retiredFromPreload` 标注 7 条，当前 live preload-only 为 129（全部 `backend_only`）。`node test/v63-r2-preload-classification.js`、`node scripts/r2-preload-classification-gate.js --json`、`node test/rc-preload-governance.js`、`npm run ipc:contract`（preload 710、handlers 720、live preload-only 129）、`npm run build`、`npm run test:ui`（中英文各 14 页，0 失败/0 警告）均 exit 0。
- 完整 `npm run verify`/`npm run test:quality-gates` 未重跑；129 个 backend-only 暴露仍需后续 owner/兼容性审查，R2 保持 `🔄`，现场/发布/最终 Go-No-Go 不变。

## V6.3 R2 preload 第二批收缩定向事实（2026-08-06）

- 第二批根据分类账逐项证据将 63 个没有 renderer 页面消费者证据的 `backend_only` bridge 移出 `src/main/preload.ts`（含补齐的 `ml.updateBbn`）；相应 handler 仍保留为有 owner/reviewDate 的主进程或专项兼容例外，未删除后端行为。
- 当前 `npm run ipc:contract` exit 0：renderer `581 methods/923 calls`、preload `647`、handlers `720`、backend-only exceptions `76`、live preload-only `66`。`scripts/r2-preload-classifications.json` 仍保留 136 条历史记录，`retiredFromPreload` 共 70 条（此前 7 个 deprecated + 本批 63 个 backend-only），active/live 均为 66。
- `node scripts/r2-preload-classification-gate.js --json`、`node test/v63-r2-preload-classification.js`（15 assertions）与 `node test/rc-preload-governance.js` 均 exit 0；受影响的 `npm run build` 与 `npm run test:ui` 也 exit 0（中英文各 14 页，0 失败/0 警告，约 170.5s；UI 在本批 63 项收缩前已完成，补齐的 `ml.updateBbn` 无页面/测试消费者）。本批不登记完整 `npm run verify`/`npm run test:quality-gates`，也不作现场/发布/最终 Go-No-Go 外推。剩余 66 个 live backend-only 仍待 owner/兼容性审查，R2 继续 `🔄`。

## V6.3 R2/Q1 集中收口实测（2026-08-06）

- R2 真实 Electron 旅程与 preload 收缩均已闭合仓库轴：授权任务/批次选择、manifest/model 过滤、启动、刷新、后台 RUNNING 后重入、取消、重试、O1～O5/C6、收据、审计动作和 `pageErrors=[]` 均通过；136 条历史分类全部退役，`current=0/ledger=136/active=0/retired=136`，后端 handler 暂保留有 owner/reviewDate 例外。
- 当前 IPC 定向事实：`npm run ipc:contract` exit 0（renderer `581 methods/923 calls`、preload `581`、handlers `720`、backend-only exceptions `142`、preload-only `0`）；分类门、R-C、`node scripts/ipc-new-handler-gate.js`、`npm run build` 均 exit 0。R2 现标记仓库轴 `✅`，但逐场景独立重算执行器与真实杀进程恢复仍是运行时 No-Go 边界。
- Q1 集中质量门 exit 0（`npm run test:quality-gates`，136.7s）；全部 Q1 domain contract、权限反例、Windows directory-junction/reparse、在线 ML 结构化阻断和性能边界通过。`.ci-evidence/q1-final.evidence.json` 为 `PASSED/GO/ONLINE_ML_VERIFIED`；默认完整门中的离线 ML skip 保持显式结构化记录，未伪装成成功。
- 最终 `npm run verify` exit 0（565.6s），主回归 `1223 passed / 0 failed / 33 skipped`（共 1256）。本轮未新增迁移，head 仍为 `v82`；现场验收、签名发布和最终 Go/No-Go 不由仓库/UI 门推出，U1 尚待本轮退役门收口，`M1/F1` 继续 `⏸`，未执行 Git commit/push。

## V6.3 U1 自动更新正式退役定向实测（2026-08-06）

- 项目负责人裁定 U1 走**正式退役**路径：删除离线更新服务及其导出，移除 `update:*` 主进程 handler 与 preload 命名空间；版本展示独立迁移到 `app:getDisplayVersion`。设置页删除文件选择、验证、应用、回滚和升级历史操作，只保留“版本与安装”人工签名安装说明；历史 `app_update_logs` 表保留为兼容数据结构，但运行时不再有读写 API。
- 定向门：`npm run build`、`npm run i18n:check`、`npm run ipc:contract`、`npm run ipc:reference`（87 命名空间、577 preload、715 handler；新轨 528 / 旧轨 187）、`node scripts/ipc-new-handler-gate.js`、`node scripts/r2-preload-classification-gate.js`、`node test/v63-r2-preload-classification.js`、`node test/rc-preload-governance.js`、`npm run design:lint`、`npm run test:docs-truth`、`npm run test:doc-links`、`npm run test:ui`（197.2s，14 页中英文，0 失败/0 警告）、`node test/v55-g4-product-version-static.js`、`node test/v63-u1-update-retirement.js`、`node test/v63-q1-backup-release-governance-contract.js` 和 `git diff --check` 均 exit 0。`test:v63-u1-update-retirement` 已挂入 Q1 备份/发布治理门，防止 update handler、preload、UI 控制器或更新日志 API 回归。
- 本项未重复运行完整 `npm run verify` 或 `npm run test:quality-gates`，遵循“不要做完一项就跑完整门”的项目裁定；U1 只闭合仓库实现/测试轴，不改变逐场景独立重算、真实杀进程恢复、现场 `NO_FIELD_CONCLUSION`、签名发布和最终 Go/No-Go 边界。未执行 Git commit/push。

## V6.3 M1 增量拆分与不恶化门实测（2026-08-06）

- 新增 `scripts/m1-maintainability-baseline.json` 与具名门 `npm run test:v63-m1-maintainability`：对 fileLines、IPC handlers、Repository prepare 的 critical 热点执行“不得新增且不得恶化”比较，对函数/圈复杂度/页面 DOM/最长 SQL 保留最差值不恶化约束；`inline-handler-census` 作为真实内联计数来源，handlers/scripts 均必须为 0。评分器仍报告存量 debt，不以总分清零作为完成条件。
- 第一刀按资源域拆出 `src/main/ipc/graph-catalog.ts`，由 `registerGraphCatalogHandlers` 继续复用主进程 `graph.edit` capability 回调，并分别注册区域/工段、产品定义/指标和设备类目三个 registrar；15 个既有 graph channel 保持原名、参数和行为。`src/main/ipc/graph.ts` handler 数由基线 **59 降至 44**，当前 IPC 最差项改为 `audit.ts=49`；可维护性总分保持 40/E（存量热点未被假装清零）。
- 定向门均 exit 0：`npm run build`、`npm run test:v63-m1-graph-registrar`（15 channels）、`npm run test:v63-m1-maintainability`（TC63-MAINT）、`npm run ipc:contract`（renderer `577/919`、preload `577`、handlers `715`、backend-only `141`）、`node scripts/ipc-new-handler-gate.js`、`npm run test:v63-q1-graph-builder`、`npm run test:v62-i1-overlay`、`npm run test:v62-w5-graph-task`、`npm run test:v57-s2d1-access`、`npm run test:ui`（170.6s，中英文各 14 页，0 失败/0 警告）。本轮未重复完整 `npm run verify` 或 `npm run test:quality-gates`，遵循“不做完一项就跑完整门”；F1 的现场、签名发布和最终 Go/No-Go 边界不变，未执行 Git commit/push。

## V6.3 Q1 轮次实测（2026-08-05）

- Windows reparse：`node test/v63-q1-windows-reparse-gate.js`、`node scripts/windows-reparse-gate.js` exit 0；当前 runner 文件 symlink 创建为 EPERM 时输出明确 `BLOCKED/NO-GO`，目录 junction 真实执行并被安全服务拒绝，严格门最终 `status=GO`。该门已接入 `test:quality-gates` 与 `verify:release`。
- 在线 ML 状态语义：默认 `npm test` exit 0（1229/0/29）；`COGNIG_REQUIRE_ONLINE_ML=1` 离线运行 exit 1（1229/19/10），19 个原 `ml_server 离线` skip 均转为 `ML_REQUIRED_BUT_OFFLINE`。`node test/v63-q1-online-ml-gate.js` exit 0，并以缺 Python 故障注入确认 `cognig-online-ml-gate-v1` 的 `BLOCKED/NO_GO` 证据；nightly workflow 将 `.ci-evidence/online-ml-gate.json` 纳入 artifact inventory。真实三次冷启动 + 在线矩阵 + 严格主回归尚未重跑，不能外推在线 ML 全链已证。
- 纳入 Q1 契约后的完整 `npm run verify` exit 0（505.6s），`npm run test:quality-gates` exit 0（75.7s）；本记录只闭合 Q1 的关键覆盖率、在线/reparse/性能专项及当时已登记的 S0～S30、S33/S35/S54、S36～S39、S40、S41/S42、S43～S46、S47～S50、S51～S53、S55～S57、S58～S59、S60～S63、S64、S65～S66、S70～S75、S76/S77/S85/S78/S79、S80/S81/S83/S82/S84、S86/S88/S87、S89/S90/S91/S93、S96/S97、S98～S100、S101～S110、S113～S120、S115/S117 与 SM2～SQ4 二十八个测试域窄拆分；其后续领域拆分已在 2026-08-05 定向收口条目中扩展为 73 个 `test/domains/*.js`，权限反例与统一性能/发布边界仍按 Q1 规则追踪，Q1 保持 `🔄`。

## V6.3 S4/S5/S6 轮次实测（2026-08-03）

- 迁移 head 保持 `v82`，本轮未新增迁移。S4 裁定历史非 admin 用户不补默认 scope（fail-closed，由管理员显式授予）；S5 裁定建立 `model_validation_runs` 正式写入路径而非判其 legacy，四个读方零改动。
- `npm run verify` 退出码 `0`，主回归 `1229/0/29`（较上一轮 `1228` 增 1，来自 S5 在 `run-tests.js` 追加的写入口存在性静态检查）。29 处跳过中仍有 19 处因 `ml_server` 离线，已登记 V6.3 Q1/C1，不得据本轮 exit 0 外推在线 ML 全链已证。
- 三个新完成门已挂入 `verify:body` 并在链内取得 exit 0：`test:v63-s4-scope-grant`（TC63-SCOPE-GRANT）、`test:v63-s5-validation-run`（TC63-VALIDATION-RUN）、`test:v63-s6-outbound-gate`（TC63-OUTBOUND-GATE）。三者均为真实 IPC/服务层动态反例，非夹具直插。
- `ipc-new-handler-gate`：`702` 个 channel（基线 601 + 新增 146 全合规）。`rc-preload-governance` 的悬空 preload 精确计数由 `137` 降至 `133`，四处变化理由已逐条写入该测试注释。
- 门禁纪律记录（本轮新增，接续上文 ①～③）：④协调者以 `npm run verify > log 2>&1` 后另起一行 `echo "VERIFY_EXIT=$?" > file` 起后台，工具回报的"exit 0"仍是整段脚本的退出码，真实退出码需从文件读取——**前两轮均因此被误判为通过，实际为 `exit 1`**；这与 ① 是同一个陷阱的不同表现形式，结论是**任何形式的尾部命令都会掩盖门禁退出码，必须单独落盘并回读**。⑤`ipc-new-handler-gate` 规则②与 `ipc-contract-check` 的 arity 检查存在真实冲突：无参 handler 若写成零参即缺 `parseIpcInput`，若写成必需入参则与 preload 零参调用 arity 不符；唯一同时满足的写法是 `(_event, input?: unknown)` + `parseIpcInput(z.undefined(), input)`（`handlerRequired` 只统计非可选参数）。存量 handler 靠基线豁免规避规则②，照抄存量写法会踩雷，已登记 Q1。
- 本轮未跑 `npm run test:ui`：S4/S5/S6 均新增了渲染层旅程（用户管理授权抽屉、模型验证登记/查看、外发待批队列与详情/审计轨迹弹窗），其真实 DOM 点击验收仍未取得，四轴中的"运行时可达"轴不因本轮 exit 0 而闭合。
- 2026-08-03 时记录的 SBOM 漂移已在 2026-08-05 的 B1 轮次中通过受控 wheelhouse 解决；B1 当前证据见上节，`npm audit available:false` 仍作为仓外注册表边界保留。

## V6.2 C1 轮次实测（2026-08-01）

- 迁移 head 推进到 `v74`，落地 `production_evidence_snapshots` v2 权威生产证据快照、不可变替代链、四路工件锚、状态/失效传播与审计原子性；`graph_snapshots` 继续保持死表。
- `TC62-SNAPSHOT`、G2 `29/29`、G3 `40/40`、G4 `11/11`、I1 后端 `25/25` + UI `8/8`、I2 `18/18`、主回归 `1228/0/29`、build、IPC contract、exit-code census、docs-truth、doc-links、diff-check 均通过；最终 `npm run verify` exit 0（约 312s）。
- `reconciliation.approveModel` 为主进程批准入口，当前无 renderer 消费者，已由 IPC/服务契约与状态文档覆盖；这不构成 UI 验收。C2 及后续任务仍按 `docs/V6.2/list.md` 依赖顺序推进，发布 Go/No-Go 不因 C1 通过自动成立。

## V6.2 I3 轮次实测（2026-08-01）

- 迁移 head 推进到 `v75`，复用既有 `field_dictionary`、`field_semantic_revisions`、来源映射和观测血缘，新增测点安装/量程/标定/状态字段及来源权威级别与替代顺序；消费选择对质量、冲突、过期、未来时间、量程和标定异常 fail-closed。
- 门 `TC62-MEASURE`：`npm run test:v62-i3-measurement` **14 项**、`npm run test:v62-i2-balance` **18/18**、`npm run test:v62-c1-snapshot`、`npm run test:v62-g4-governance` **11/11**、`npm run test:ipc-contract`、`npm run test:remediation-main-thread`、`npm run test:remediation-auth-a11y`、`npm run build`、G2/B6/B8/M7/I1 受影响回归与 `git diff --check` 均 exit 0。
- I3 的管理员 IPC/preload 契约和图谱页测点证据入口已接通；旧图谱绑定通道仅保留兼容，未据此宣称所有存量调用已迁移。现场位号、工艺语义和标定数据仍需人工配置确认。
- 本轮遵循项目负责人关于普通任务使用专项门与受影响回归的裁定，未重复完整 `npm run verify` 或 `npm run test:ui`；发布 Go/No-Go 仍未成立。

## V6.2 C2 轮次实测（2026-08-01）

- C2 未新增迁移；以 v75 的 C1 v2 快照和四路根工件锚为唯一事实输入，新增 `CanonicalContextIR`、`GraphProjectionService`、`ContextCompilerService`，并通过 `TaskContextBuilder.compileCanonicalContext()` 提供共享入口。现有六层包消费者保持只读双跑，尚未切换生产外发路径。
- `npm run test:v62-c2-compiler` exit 0：验证快照/工艺/批次/锚内容哈希、过程隔离、同快照双编译 canonical hash、数值/物理/UI/根因/外发投影、别名脱敏、预算裁剪与 token 复算、错误过程和错误锚点阻断；`npm run build` exit 0。
- C2 的 `COMPILER_MANIFEST` 暂不注册到 G3 工件 DAG，因 H1 的 `MECHANISM_SCHEMA` 尚未具备；当前 manifest/hash 是内存确定性产物。按项目负责人裁定未重复完整 `npm run verify` 或 `npm run test:ui`，完整门集中到高风险切片/发布收口；发布 Go/No-Go 仍未成立。

## V6.2 C3 轮次实测（2026-08-01）

- C3 未新增迁移；新增 `ContextRetrievalService`，统一过程作用域、问题锚点、目标字段、上下游深度和稳定预算裁剪，五处图谱消费者不再独立全图拼装。配置校验保留显式 `CONFIGURATION_PREVIEW` 兼容路径，任务/本地/外发缺少 `process_code` 时不跨工艺回退。
- `TC62-RETRIEVAL`：`npm run test:v62-c3-retrieval`、`npm run test:v62-i2-balance`、`npm run test:v62-g1-characterization`、`npm run build` 均 exit 0；专项覆盖过程隔离、锚点/目标选择、排除原因、节点/边预算、最终 token 复算、本地上下文隔离和单一 gateway 图谱块。
- 按项目负责人裁定未重复完整 `npm run verify` 或 `npm run test:ui`；C4 已按唯一状态源开工，发布 Go/No-Go 仍未成立。

## V6.2 C4 轮次实测（2026-08-01）

- C4 未新增迁移；新增 `temporal_summary.v1` 与 `TemporalSummaryService`，按显式 evidence window 和字段单位分别编译 mean/std/min/max/slope/n、T-2/T-1/T0、PELT-BIC 变点、周期相位及无量纲差分。每个派生值带公式、单位、来源观测 ID 和 schema hash；窗口外/坏质量/单位冲突/重复时间戳不静默混入。
- `TC62-TEMPORAL`：`npm run test:v62-c4-temporal`、`npm run build`、`git diff --check` 均 exit 0；专项验证确定性 hash、缺失 T-1/T-2、缺策略降级、周期相位、变点证据和错误 process scope。
- 本轮未重复完整 `npm run verify` 或 `npm run test:ui`；C5 已开工，I4 仍负责把现场稳态必需键、事件污染、时滞和多速率策略接入生产事实链，发布 Go/No-Go 仍未成立。

## V6.2 W3 轮次实测（2026-08-01）

- W3 异常传播与根因证据路径已收口，数据库迁移 head 保持 v79；服务端以 C1 权威快照为事实根，复用 C2 CanonicalContextIR/物理与控制投影和 C3 受预算检索，新增根因证据契约、只读 IPC 与图谱页入口。
- TC62-RCA 8/8；C3 retrieval、C2 compiler、W2 replay、V5.5 M4 diagnosis contract、build、IPC contract、IPC new-handler、i18n、docs-truth、git diff --check 均 exit 0。
- 证据严格区分结构/观察、统计关联、模型归因、未验证因果假设；不生成未被验证协议支持的已验证因果结论，不跨工艺或快照作用域。按负责人裁定，本轮未重复完整 npm run verify 或 npm run test:ui。

## Electron 43 升级机器契约

- 主应用与 CdpGateway 的 Electron 均精确锁定为 `43.2.0`，`electron-builder` 均精确锁定为 `26.15.3`。
- 两项目在 `postinstall` 先执行 Electron 官方 `install.js` 并校验精确版本、`path.txt` 和可执行文件；主应用随后使用 `@electron/rebuild@4.2.0` 从源码为固定发布目标 `win32/x64` 重建 `better-sqlite3@13.0.1`。
- `npm run test:p0d-electron-runtime` 在 Electron 进程中实际加载原生模块；2026-07-28 本机结果为 Electron `43.2.0`、内置 Node `24.18.0`、ABI modules `148`、better-sqlite3 `13.0.1`。
- `npm run test:p0d-electron-policy` 机器校验两项目 package/lock 版本一致，并阻止 `sandbox`、`contextIsolation`、`nodeIntegration`、preload、CSP、新窗口和导航防护回退。
- 本节只记录可由本机命令复核的工程事实；安装、升级覆盖、卸载与 Windows 10/11 验收仍以交付整改计划的外部验收记录为准。Windows 代码签名不纳入本轮。

## V6.2 C5 轮次实测（2026-08-01）

- C5 未新增迁移，数据库 head 保持 `v75`；在 V6.1 M8 信封之上落地最终外发语义白名单、C 类字段/原始 historian 点/来源与结构标识清除、证据引用注册、预算裁剪、Token/字节/成本复验及结构化响应证据门。
- 云端未配置输入 Token 单价或超出单次成本上限时 fail-closed；本地 provider 不绕过统一上下文编译边界。最终 body 的 canonical graph block 计数为单一约束，模型生成或未登记 evidence 引用不进入事实层。
- `TC62-LLMCTX`、M8、C3、M5 decision-evidence、P1 state/auth/audit、i18n、IPC、新增构建及完整 `npm run verify` 均 exit 0；主回归 `1228/0/29`。本轮未重复 `npm run test:ui`，发布 Go/No-Go 仍需外部现场/发布证据。

## V6.2 I4 轮次实测（2026-08-01）

- 迁移 head 推进到 `v76`，新增 `steady_state_requirement_profiles`；稳态必需字段、产品/工况 profile、特征 schema、多速率策略和标签时滞策略均以哈希配置为准，不从历史数据猜测现场配置。
- `SteadyAlignmentService` 已接入稳态窗口判定和标签配对：缺必需字段、事件重叠、SAME_RATE_ONLY 速率冲突、冲突时滞策略及作用域不一致均 fail-closed；无 I4 元数据的历史窗口仅明确降级。停留时间估算现按工艺作用域约束节点、边和上游路径，跨工艺绑定不返回估算。
- `TC62-STEADY` **11/11**、V6.1 M9 window-feature 专项、`npm run build`、主回归 `1228/0/29` 均 exit 0。按项目负责人裁定未重复完整 `npm run verify`/`npm run test:ui`；现场稳态 profile、位号绑定和停留时间单位仍属于人工确认项，发布 Go/No-Go 未因本轮自动成立。

## V6.2 C6 轮次实测（2026-08-01）

- 迁移 head 推进到 `v77`，新增 `decision_proof_receipts`；复用 `decision_run_manifests`、`production_evidence_snapshots` 和既有审计哈希链，未建立平行快照/审计真相。
- `decision_receipt.v1` 与 `DecisionProofService` 对输入证据/版本、编译器、预算裁剪、约束、不确定性、候选淘汰和人工决策进行 canonical 签封；manifest/证据快照/工艺作用域失配 fail-closed，同内容幂等，不同内容和人工决策必须显式走不可变替代链。
- 数据库触发器封死收据正文修改、删除和非法替代链；收据与审计哈希链在同一事务写入。`npm run test:v62-c6-proof` **8/8**、C5 外发专项、C1/I3/G3 受影响专项、`npm run build` 和主回归 `1228/0/29` 均 exit 0。
- 按项目负责人裁定，本轮未重复完整 `npm run verify` 或 `npm run test:ui`；这不等于发布 Go/No-Go，现场签批和发布证据仍需外部确认。

## V6.2 W4 轮次实测（2026-08-01）

- W4 不新增迁移，数据库 head 保持 `v77`；新增 `graph_readiness.v1` 只读聚合契约与 Graph Industrial Readiness 入口，复用现有图谱、I2 衡算、I3 计量、G3 工件/manifest、字段分级和模型资格事实。
- 八项检查逐项返回 `READY/WARNING/BLOCKED/NOT_APPLICABLE`，附证据计数/引用、影响、修复动作、责任角色和入口；报告 hash 不含生成时刻且不输出总分。过程作用域缺失、跨工艺边、未知边类型、计量/外发/版本断链均 fail-closed。
- `npm run test:v62-w4-readiness` **5/5**、`npm run build`、`npm run test:ipc-contract`、`node scripts/i18n-check.js`、`node scripts/ipc-new-handler-gate.js`、`npm run test:v57-p14-action-delegation` 和 `git diff --check` 均 exit 0；本轮未重复完整 `npm run verify`/`npm run test:ui`，发布 Go/No-Go 仍需外部现场/发布证据。

## V6.2 W1 轮次实测（2026-08-01）

- W1 不新增迁移，数据库 head 保持 `v77`；在现有图谱中心页面内新增运行、分析、组态、审计四种工作目的视图，不新增平行中心、路由或第二套图谱数据源。
- 当前认证角色矩阵为 `operator → run`、`admin → run/analysis/config/audit`；工程师、分析员、组态员、审计员/批准人的显式视图矩阵已作为后续角色扩展契约保留。未知角色无默认可达视图，渲染层按 fail-closed 处理。
- 组态写工具仅在组态视图展示；编辑入口还要求管理员和既有 `graph.edit` Capability Token，DXF 入口继续要求编辑模式、管理员、许可证和 token。分析/审计视图不显示图谱管理、字典、事件和组态写入口，审计视图保持只读追溯。
- `npm run test:v62-w1-views` **8/8**、W4 受影响专项 **5/5**、`npm run build`、IPC contract、P1-4 action delegation、keyboard reachability、design lint、inline-handler、用户文案阶段代号、`test:docs-truth` 与 `git diff --check` 均 exit 0。本轮未重复完整 `npm run verify`/`npm run test:ui`；发布 Go/No-Go 仍需外部现场/发布证据。

## V6.2 W2 轮次实测（2026-08-01）

- 数据库 head 保持 `v77`，未新增迁移或平行事实表。图谱中心在既有数据叠加面内接入 `graph_replay_timeline.v1`，回放服务以同一 C1 v2 权威快照编译 C2 `UI_REPLAY` 投影，并校验 `VALID`、`SERVER_DB_FACTS`、批次/任务/工艺作用域、证据窗和服务端 ACL。
- historian 原始点只在主进程按证据窗本地分桶，IPC 响应只返回 min/max/first/last/delta/rate/n；事件、质量、化验、协调和黄金 lane 使用快照内事实或显式引用，缺少显式引用、快照契约不支持、视口越界、部分窗口和不存在锚点均 fail-closed。页面保留现有图谱路由，新增游标、lane 摘要和批次/工艺/离页迟到响应失效保护。
- `npm run test:v62-w2-replay` exit 0：动态专项覆盖 C1 `UI_REPLAY`、本地 historian 分桶、事件/质量/化验/协调/黄金、视口和失效边界；`test/v62-w2-ui.js` IPC/UI 静态契约 **10/10**。受影响回归 `npm run test:v62-c2-compiler`、`npm run test:v62-i1-overlay`（25/25 + UI 8/8）、`npm run test:v62-i4-steady`（11/11）均通过；另修正 I4 专项在后续 v77 head 下的过时精确 head 断言。
- `npm run build`、`npm run test:ipc-contract`、`node scripts/ipc-new-handler-gate.js`、`npm run test:v57-p14-action-delegation`（8/8）、`node scripts/i18n-check.js`、`node scripts/design-lint.js --baseline=scripts/design-lint-baseline.json`、`node scripts/keyboard-reachability-census.js`、`node scripts/inline-handler-census.js`、`npm run test:docs-truth` 和 `git diff --check` 均 exit 0。本轮按项目负责人裁定未重复完整 `npm run verify`/`npm run test:ui`。

## V6.2 I5 轮次实测（2026-08-01）

- 数据库 head 保持 `v77`，未新增平行黄金事实表。新增 `golden_cohort.v1` 与 `GoldenCohortService`，以 C1 v2 快照、生产批次和 active `golden_batches` 为输入，按全量工况维度精确匹配并返回逐项理由、准入阻断、样本数、工况距离和独立批次统计包络；缺显式条件或关键证据时 fail-closed。
- I1 叠加与 W2 回放改为消费显式 `consumer_refs.golden_cohort`，验证来源/context/member/hash 并把 cohort 成员批次根纳入 ACL；旧黄金快照引用仅作兼容，不猜 active 表中的最新/最优任务。动态反例证明同产品不同负荷/原料族不进入同一默认 cohort。
- `npm run test:v62-i5-golden`、`npm run test:v62-i1-overlay`（25/25 + UI 8/8）、`npm run test:v62-w2-replay`（动态 + IPC/UI 10/10）、`npm run test:v62-c2-compiler`、`npm run build` 均 exit 0；本轮按项目负责人裁定未重复完整 `npm run verify`/`npm run test:ui`，发布 Go/No-Go 仍需外部现场/发布证据。

## V6.2 I6 轮次实测（2026-08-01）

- 迁移 head 推进到 `v78`，扩展 `process_events` 的过程/批次、确认、触发变量、人工动作、恢复动作、根因、影响和反馈字段；新增 `equipment_health_evidence` 追加式健康事实表及不可变触发器，同一 evidence hash 重放幂等，修正只能追加新证据。
- `EquipmentHealthService` 按显式节点、周期、工艺和 `as_of` 编译累计处理量、严重工况暴露、事件派生启停/切换/再生、检修质量、性能衰减和不确定性；缺证据、基准或关系只返回 `PARTIAL/BLOCKED`，不将运行天数冒充健康结论。`cycle:getContext` 携带 assessment，`cycle:recordHealthEvidence` 复用既有能力令牌和审计。
- `TC62-HEALTH`：`npm run test:v62-i6-health` **8/8**；`npm run build`、`npm run test:v57-s2d2-access`、`npm run test:v61-m10-evidence-time`、`npm run test:v61-m9-window-feature`、主回归 `1228 passed / 0 failed / 29 skipped` 均 exit 0。主回归 v1→v78 最小迁移夹具、v78 反向/重迁登记均通过；本轮未重复完整 `npm run verify`/`npm run test:ui`。

## V6.2 I7 轮次实测（2026-08-01）

- 迁移 head 推进到 `v79`。经济结果层明确区分 `OPPORTUNITY_ESTIMATE`、`PRODUCTION_ACTUAL`、`FINANCE_CONFIRMED`，实际生产与财务确认必须绑定已确认生产批次、运行证据及逐级来源；结果正文带 canonical hash，来源层级不匹配或篡改均拒绝读取/写入。
- 推荐动作包写入现有 recommendation 记录，强制校验服务端当前值、字段可操纵性与单位、方向/目标、单步步长、最大速率、分段步骤、观察期、监测变量、停止/回退条件、联锁/许可、责任人与审批证据；执行反馈扩展执行轨迹、实际时间窗、批次/工况快照、质量/能耗/收益和中止原因，证据不完整时不得升级为 A 类样本。
- `TC62-ACTION` **6/6**、`npm run build`、受影响经济/反馈回归、`npm run test:ipc-contract`、`node scripts/ipc-new-handler-gate.js`、`npm run test:docs-truth` 和 `git diff --check` 均 exit 0；本轮按负责人裁定未重复完整 `npm run verify`/`npm run test:ui`。

## V6.2 H1 轮次实测（2026-08-01）

- 无新增迁移，数据库 head 保持 `v79`。新增 `mechanism_fragment.v1` / `mechanism_schema.v1` 声明式契约与 `MechanismFragmentService`，覆盖混合器、换热器、储罐、泵/压缩机、反应器、精馏/分离、周期设备七类局部机理；字段含输入/控制量/状态/输出单位量纲，方程仅允许受限 AST，参数带来源/有效期，适用域与十类失败码均有显式降级动作。
- 七类仓库模板保持 `SPEC_ONLY`，不能伪装现场批准方程；未批准、缺输入/参数、单位/量纲冲突、越域、参数越期、NaN 或无效方程不会静默补零，按契约阻断或只回退已批准基线。H1 不建设完整数字孪生。
- `MECHANISM_SCHEMA` 已从占位改为 G3 可登记的全局工件，并直接依赖 `UNIT_SET`；持久化 `COMPILER_MANIFEST` 纳入该机理锚。C1 的四路现场事实锚保持不变，机理规范不冒充生产快照事实。
- `TC62-MECH` **11/11**；`test:v62-g3-version` **40/40**；C2、C1、W3 受影响专项、`npm run build`、IPC contract、IPC new-handler、i18n、`test:docs-truth`、`git diff --check` 均 exit 0。本轮未重复完整 `npm run verify`/`npm run test:ui`，完整门仍集中到高风险切片/发布收口。

## V6.2 H2 轮次实测（2026-08-01）

- 无新增迁移，数据库 head 保持 `v79`。新增 `hybrid_model.v1` 与 `HybridModelService`，将已验证机理基线和同 feature-schema 的 ML 残差组合为可审计结果；组合收据记录基线/残差/OOD/单位/量纲/schema hash/模型版本，并生成确定性 canonical hash。
- 域内只使用 `approved_mechanism_baseline + learned_residual`；`OUT_OF_DOMAIN` 仅返回基线主导且明确 `residual_applied=false`；未知 OOD、缺基线、NaN/Infinity、单位或量纲冲突、schema 漂移和未批准机理均 fail-closed，不静默补零、公式或旧预测。Python baseline 拟合/批量/单点求值与 `TrainingEngine` schema 准入同步收紧，`predict.py`/ML bridge 传播 H2 阻断码和分量证据。
- `npm run test:v62-h2-hybrid`：TS **11/11**、Python **8/8**；`npm run build`、V6.1 M9 window-feature、V6.1 M6 training-admission、IPC contract、IPC new-handler、i18n、`npm run test:docs-truth`、`git diff --check` 均 exit 0。按项目负责人裁定未重复完整 `npm run verify`/`npm run test:ui`。
- G1 在线黄金复跑仅作为受影响回归观察：原有无基线路径未进入 H2 组合分支，但现有 XGBoost 量化区间/反算基线在相同合成样本间出现非确定性漂移；未刷新 golden，H2 不以该不稳定观察替代 `TC62-HYBRID` 核心门。现场准确率、Challenger 晋级和自适应 UQ 仍分别由 V3/H6/H5 负责。

## V6.2 H3 轮次实测（2026-08-02）

- 用户重新裁定推进 H3；本轮交付 `topology_temporal_challenger.v1`、`TopologyTemporalChallengerService` 和 `TC62-GNN` 专项门。服务纯 TypeScript、无数据库/IPC/renderer/生产写入，复用 C1/W2 的同快照纪律和 H6 的禁止自动晋级边界。
- H3 强制校验稳定节点/边/字段身份、graph/schema/snapshot hash、拓扑路径方向、cutoff 前特征、actual 时间、质量状态、预测区间、资源预算和 timeout；结果固定 `production_delivery=FORBIDDEN`、`recommendation_writes=0`、`direct_control_writes=false`、`auto_promotion=false`。
- `npm run test:v62-h3-topology` **13/13** 通过，覆盖同快照重放、输入重排稳定性、错误契约版本、合成/服务端来源漂移、缺质量/反馈标记、未来特征泄漏、hash 漂移、生产/控制/recommendation 写入阻断、超时熔断、工程约束 HOLD、区间错误和资源预算超限。该门不等同于 GNN 训练完成、准确率提升、生产晋级或现场收益声明。
## V6.2 H4 轮次实测（2026-08-01）

- 数据库迁移 head 推进到 `v80`，新增 `causal_assertion_revisions` 追加式断言/证据修订表、修订链、索引和 update/delete 不可变触发器；旧 `causal_edges` 保持兼容且继续按待验证假设消费。
- 新增 `causal_assertion.v1` 与 `CausalAssertionService`，记录 process/asset scope、lag、condition、effect/interval、data/code hash、confounders、negative controls、review、supersedes 和 canonical hash；只有完整验证协议才可进入 `VALIDATED`，协议缺失或效应方向冲突显式降级。
- `RootCauseEvidencePathService` 已读取每个 assertion key 的最新修订，并按证据族映射为机理、事件、统计、模型归因或因果假设；`CAUSAL_VALIDATED` 仅在数据库状态和协议均满足时输出。
- 门禁：`npm run test:v62-h4-causal` **8/8**、`npm run build`、`npm run test:ipc-contract`、`node scripts/ipc-new-handler-gate.js`、`npm run test:v62-w3-rca`、`npm run test:docs-truth`、`git diff --check` 均需以 exit 0 收口；本轮未重复完整 `npm run verify`/`npm run test:ui`。

## V6.2 H5 轮次实测（2026-08-01）

- 新增 `adaptive_uq.v1` 不确定性内核：以独立 OOF 残差按工艺/产品/工况/负载/阶段/周期/时间选择校准 margin，融合输入质量、三重应用域、区间有效性/宽度、模型分歧和机理残差，输出 `PREDICT`/`DEGRADED`/`CHECK_ONLY`/`ABSTAIN` 四档。
- 应用域采用 SIMCA、杠杆、kNN 三重证据；单个稀疏 kNN 异常只进边界，至少两个独立检测器越界才进入 `OUT_OF_DOMAIN`。域外、D 级数据、关键特征缺失和无效区间均返回拒答原因及补充证据，ML bridge 以 `ML_UQ_ABSTAIN` 阻断落库与反事实优化。
- `npm run test:v62-h5-uq`：Python **6/6**、隔离 ML 在线 **3/3**；`npm run build`、`npm run test:ipc-contract`、`npm run test:v61-m9-window-feature`、`npm run ipc:new-handler-gate`、`npm run i18n:check`、`npm run test:docs-truth`、`git diff --check`、`npm exec -- electron --no-sandbox test/v61-m6-training-admission.js` 均 exit 0。

## V6.2 H6 轮次实测（2026-08-01）

- 数据库迁移 head 推进到 `v81`，新增不可变 `model_champion_decisions` 决策账；复用 `model_qualifications`、五类 `model_validation_runs` 和 `model_deployment_history`，不建立第二套模型发布状态机。
- `ChampionChallengerService` 只读取服务端验证事实，固定记录批次留出、时间留出、工程容差、OOD、同一输入快照的影子表现、零 recommendation 写入和约束违例率；未满足 `tc62-champ-default.v1` 不得晋级，晋级需经管理员 capability，影子超时/约束熔断可回退到已验证 Qualified 版本。
- `npm run test:v62-h6-champion`：**5/5**；另有 `npm run build`、`npm run ipc:contract` 通过。H6 受影响的 V5.7/V6.0 回归、迁移/文档/IPC 新处理器门在本轮集中收口。

## V6.2 O1/O2 轮次实测（2026-08-01）

- 数据库迁移 head 推进到 `v82`。O1 新增 `constraint_set.v2`/`ConstraintCompilerService`；O2 新增 `decision_candidate_envelope.v1`、`CandidateAdmissionService` 和不可变 `decision_candidate_admissions` 追加式准入账。
- O1 将工业极值、设备工作区/联锁、MV 白名单、步长/速率、单位量纲、守恒、机理域、周期/模式和 OOD 证据编译为确定性约束；O2 固定 13 步准入顺序，独立 `predictEphemeral` 缺失、域外、硬约束失败、重复或被支配候选均不伪造通过，区间/CVaR/边界证据不足只返回 `CONDITIONAL`。
- 门禁：`npm run test:v62-o1-constraints` **6/6**、`npm run test:v62-o2-admission` **8/8**、`npm run build`、`npm run ipc:contract`、`npm run ipc:new-handler-gate`、`npm run test:v60-c2b-constrained-bo`、`npm run test:docs-truth`、`git diff --check` 均 exit 0；未逐项重复完整 `npm run verify`/`npm run test:ui`。

## V6.2 O3 轮次实测（2026-08-01）

- O3 未新增迁移；新增 `robust_strategy.v1` 与 `RobustOptimizationService`，对 O2 候选按显式目标方向和 worst-case 区间做确定性 non-dominated filtering，再按安全裕度、不确定性和 CVaR 安全分数选保守/均衡/积极策略点。
- 修复 W-8：经济寻优读取 `field_economics` 时通过 `field_dictionary.process_code` 过滤当前工艺/全局字段，排除其他工艺系数；既有 `numPareto` 三组权重结果仍不宣称 Pareto 前沿。
- G1 回归基线同步：W-8 收口后刷新 `test/fixtures/v62-g1/offline-baseline.golden.json` 至 `v62.g1.offline.v4`；缺少当前工艺 G1C 能耗绑定时明确阻断，不再跨工艺借用系数。
- 门禁：`npm run test:v62-o3-robust` **5/5**、`npm run test:v62-g1-characterization`、`npm run build`、`npm run test:docs-truth`、`git diff --check` 均 exit 0。

## V6.2 O4 轮次实测（2026-08-01）

- O4 未新增迁移；新增 `stress_scenario.v1`、`StressScenarioService` 与《场景压力测试契约 v1》。固定生成基线、六类单因子、联合中等和联合极端场景；逐候选输出最坏目标、硬约束违例比例、模型失配/标签延迟风险及放弃原因。
- 频率权重缺失时结果明确标记为 `EMPIRICAL`，不把合成压力矩阵宣称为现场总体概率；缺评估、约束余量或非有限值均 fail-closed，超过阈值只能放弃优化，阈值内有违例只能条件输出。
- `TC62-STRESS`：`npm run test:v62-o4-stress` **7/7**、`npm run build`、`node --check test/v62-o4-stress.js` 均 exit 0；O3 不支配筛选与候选准入仍由后续集中门禁复核。本轮未重复完整 `npm run verify`/`npm run test:ui`。

## V6.2 O5 轮次实测（2026-08-01）

- O5 未新增迁移或平行事实表；新增 `recommendation_safety_shield.v1`、`SafetyShieldService` 与《影子运行与建议安全盾契约 v1》。主进程影子收据强制零推荐写入、零控制写入、零控制通道和结果哈希，安全盾按固定十门组合 O2/O3/O4、规则/机理、权限、UQ、人工批准和动作包观察/回退条件。
- 只有 `EXECUTABLE_SUGGESTION` 才允许执行级展示；`SHADOW_ONLY`/`REVIEW_REQUIRED` 不得晋级，`BLOCKED` fail-closed。任何状态均不授予 DCS/MES 自动控制许可，renderer 来源和伪造门禁事实不被接受。
- `TC62-SHADOW`：`npm run test:v62-o5-safety-shield` **7/7**、`npm run build`、`node --check test/v62-o5-safety-shield.js` 均 exit 0；O5 与 O2/O3/O4 的集中回归和完整发布门仍留到最终收口，本轮未重复完整 `npm run verify`/`npm run test:ui`。

## V6.2 V1 轮次实测（2026-08-01）

- 当前数据库 head 为 `v82`；新库初始化、v82 fresh/reverse/re-forward、历史 `production_evidence_snapshots` 可读和 head 迁移计划均已验证。v82 追加式候选账现在先做精确列序/FK 校验，再创建索引与触发器，畸形同名表明确 fail-closed。
- `TC62-DB`：`npm run test:v62-v1-db` **5/5**、`npm run build`、`node --check test/v62-v1-db.js` 均 exit 0；未新增迁移号。

## V6.2 V2 轮次实测（2026-08-01）

- 新增 `chemical_counterexample_factory.v1` 合成反例夹具，覆盖十类化工语义/时间边界；只作为可重复回归数据，不作为现场数据或收益证据。
- `TC62-CHEM`：`npm run test:v62-v2-chem` **5/5**、`npm run build`、`node --check test/v62-v2-chem.js` 均 exit 0。

## V6.2 V3 轮次实测（2026-08-01）

- 新增 `accuracy_benchmark.v1` 分层基准，固定时间/批次/工况/极端切分并记录 MAE、RMSE、区间覆盖、OOD、拒答、规则命中和缺失率；缺少真实 production batch 或签字时只返回 `NO_FIELD_CONCLUSION`。
- `TC62-ACCURACY`：`npm run test:v62-v3-accuracy` **6/6**、`npm run build`、`node --check test/v62-v3-accuracy.js` 均 exit 0；不形成现场准确率声明。

## V6.2 V4 轮次实测（2026-08-01）

- C5/O5 服务端门禁已由 V4 安全回归重新覆盖：云端最小化、prompt-as-data、canonical graph block、伪造证据拒绝和主进程影子隔离均保持 fail-closed。
- `TC62-SEC`：`npm run test:v62-v4-security`、`npm run build`、`node --check test/v62-v4-security.js` 均 exit 0；C5/O5 专项回归在最终集中收口执行。

## V6.2 V5 轮次实测（2026-08-01）

- `db-read-worker` 新增只读 historian 窗口桶聚合，超过十万行不回传原始点；120,000 点本地夹具验证 96 桶、线程心跳和非法参数 fail-closed。百万点、固定硬件 P95 和现场恢复仍不作已签字声明。
- `TC62-PERF`：`npm run test:v62-v5-performance` **2/2**、`npm run build`、`node --check test/v62-v5-performance.js` 均 exit 0。

## V6.2 W5 轮次实测（2026-08-01）

- `graph_task_generation.v1` 将授权 snapshot、同工艺子图、问题锚点、证据时间窗、字段质量/分类和外发分级编译成确定性任务预览；本地/云端/任务漏斗与阻断项来自主进程重读，renderer 不得自报资格。
- 创建阶段复用既有生产批次任务与 `process.importSubgraph`，服务端二次复核 `preview_sha256`；上下文收据写入既有 `analysis_tasks.expert_note`，幂等复用拒绝图上下文漂移和静默改派，不新增任务事实表或控制通道。
- `TC62-GTASK`：`npm run test:v62-w5-graph-task` **6/6**、`npm run build`、`node --check test/v62-w5-graph-task.js`、`node --check src/renderer/pages/page-process-graph.js` 均 exit 0；本轮未重复完整 `npm run verify`/`npm run test:ui`。

## V6.2 W6 轮次实测（2026-08-01）

- 不恢复退役 `graph_snapshots/moc_requests` 事实中心；`GRAPH_REVISION` 由 G3 活图谱规范化投影提供。新增 `graph_version_moc.v1` 差异/复核/替代纯契约，外部 MOC 待定只返回 `SHADOW_ONLY`，不得发布；全门通过才返回 `PUBLISHABLE`，历史任务引用保留旧 revision。
- `ConfigurationDomain` 十域统一四眼；`GRAPH_REVISION` 接入既有配置变更集，apply 在同事务内重新校验基线、注册新工件并替代旧 ACTIVE。字段分级、经济账套和表达式规则的 direct IPC 不再吞治理拒绝，写入与审计失败回滚。
- `TC62-MOC` **7/7**、`TC62-MOC-DB`、`TC62-GOV` **11/11**、P0-A 规则治理回归、`npm run build`、W6 Node 语法检查均 exit 0；无新增迁移、平行 MOC 表或控制通道。本轮仍未重复完整 `npm run verify`/`npm run test:ui`。

## V6.2 V6 轮次实测（2026-08-01）

- 新增 `SPEC-角色可用性与可访问性门契约v1.md` 与 `test:v62-v6-ux`，固定四视图角色矩阵、只读/高危组态隔离、W6 MOC 只读预览、状态反馈和键盘入口契约；W5/W6 新增界面文案已补齐英文词典。
- `TC62-UX` 静态门：`npm run test:v62-v6-ux` **6/6**、`npm run test:v62-w1-views` **8/8**、`node scripts/i18n-check.js` 均 exit 0；真实 `npm run test:ui` 中英文各 14 页、键盘、响应式、普通/大字号、亮暗主题 **0 失败 / 0 警告**。1366×768/150% 现场浏览器确认和真实角色旅程仍由 V7/FAT-SAT 负责。

## V6.2 O6 轮次实测（2026-08-01，代码门；现场状态保持 ⏸）

- 新增 `controlled_pilot.v1` 与 `ControlledPilotService`，复用生产证据快照、建议和反馈引用，记录质量/能耗/收益的分单位基线—建议差异、约束、采纳、回退和人工负担；无新增迁移、平行试点事实表或控制通道。
- `npm run test:v62-o6-pilot` **8/8**、`npm run build`、`node --check test/v62-o6-pilot.js` 均 exit 0。合成夹具只证明 `NO_FIELD_CONCLUSION`/`SHADOW_ONLY`/`BLOCKED` 的 fail-closed 行为；真实生产批次、低风险范围和项目/工艺负责人双签尚未由项目方补录，因此 O6 不改 ✅。

## V6.2 O7 轮次实测（2026-08-01，代码门；研究状态保持 ⏸）

- 新增 `safety_policy_research_gate.v1`，固定可复现/可回放环境、转移哈希、确定性 seed、控制屏障/不变集、超时/回退、影子边界和独立安全复核；结果即使 `GO_SHADOW_RESEARCH` 也固定 `production_delivery=FORBIDDEN`。
- `npm run test:v62-o7-policy` **8/8**、`npm run build`、`node --check test/v62-o7-policy-gate.js` 均 exit 0；直控/控制通道/生产交付请求为 `BLOCKED`。O6 现场依赖未满足，未改 O7 ✅。

## V6.2 V7 轮次实测（2026-08-01，代码门；现场状态保持 ⏸）

- 新增 `field_acceptance.v1` 与 `FieldAcceptanceService`，强制 O6 `SIGNED`、真实生产环境、FAT/SAT 双证据均 `PASS`、三类问题、完成时间/求助/误报漏报/采纳/回退/约束/收益来源和项目/工艺负责人独立签字；不满足时不允许产品声明。
- `npm run test:v62-v7-acceptance` **8/8**、`npm run build`、`node --check test/v62-v7-field-acceptance.js` 均 exit 0。三类案例是契约夹具，不代表真实 FAT/SAT 或收益确认，V7 未改 ✅。

## V6.2 V8 轮次实测（2026-08-01，文档门；依赖 V7 保持 ⏸）

- 新增《图谱中心运行与审计手册 v1》，固定语义词典、计量绑定、模型卡、四路上下文 manifest、拒答/降级、影子运行、恢复/回退、审计取证和现场交接；链接到 O5/O6/O7/V7 契约与状态源。
- `npm run test:v62-v8-docs` **6/6**；手册文档门通过，但 V7 的真实 FAT/SAT、三类问题、现场用户旅程和双签未完成，V8 不改 ✅。

## V6.2 O6/O7/V7 代码门复核（2026-08-02）

- O6 收口补强：`BLOCKED` 约束案例不再可能返回 `SIGNED`；缺失或类型混淆的 `shadow_only`/`direct_control_writes` 不进入签字路径，缺失显式 `direct_control_writes=false` 进入 `BLOCKED`，签字时间必须为显式可解析字符串。O7 对缺失/类型错误的直控标记、控制通道数组、生产交付标记或复核时间改为 `NO_GO`，不把缺失安全边界当作安全。
- V7 收口补强：FAT/SAT 缺失或非 `PASS` 分别返回 `FAT_SAT_EVIDENCE_REQUIRED` / `FAT_NOT_PASSED` / `SAT_NOT_PASSED`，现场确认类型混淆返回 `REAL_ENVIRONMENT_FLAG_INVALID`，双负责人签字时间必须为显式可解析字符串；同一验收包的案例必须属于同一 `process_code`，跨工艺拼包返回 `CASE_PROCESS_SCOPE_MISMATCH`；结果收据携带规范化 `process_code`。
- 按先编译后运行顺序，`npm run test:v62-o6-pilot` **8/8**、`npm run test:v62-o7-policy` **8/8**、`npm run test:v62-v7-acceptance` **8/8**、现场种子回放、`tsc` 和 docs-truth 均 exit 0。真实批次、现场环境、独立签字和 FAT/SAT 仍是生产声明附加门，不阻塞隔离种子测试闭环。

## V6.2 集中收口（2026-08-01）

- 最终 `npm run verify` exit 0（约 385 秒）；主回归 **1228 passed / 0 failed / 29 skipped**。V6.2 closeout、build、IPC、i18n、docs/link、Electron exit-code 与 `git diff --check` 门均通过。
- 状态源核对：H3 已于 2026-08-02 重新激活并完成 `TC62-GNN` 离线/影子回放安全门；当前 `npm run test:v62-list-truth` 校验 V6.2 46 项任务全部完成测试闭环，并强制 O6→O7、V7→V8 依赖顺序。O6/O7/V7/V8 的运行时仍不形成现场/产品声明，真实生产证据继续作为生产声明附加门。
- 2026-08-02 集中 `npm run test:v62-closeout` exit 0；它包含 V6.2 状态真值、H3/H5/H6、O1～O7、O6/V7 现场证据演示种子回放、`test:v62-test-closure` 联合闭环、V1～V8、W5/W6 专项门；另执行 `npm run test:ui`，中文/英文各 14 页，耗时 184.4 秒，失败 0、警告 0。上述门不授予生产交付或产品收益声明。
- G1 offline golden 已刷新至 `v62.g1.offline.v4`，当前工艺 G1C 能耗绑定缺失时 fail-closed；未提交或推送，保留工作区既有改动。

## V6.2 现场证据演示种子（2026-08-02）

- 新增 `test/fixtures/v62-field-evidence-demo.json`、`test/v62-field-evidence-demo.js` 和《现场证据演示种子数据 v1》；按内置 `needle_coke` 延迟焦化图谱的 PREP/COKE/FRAC/CALC 阶段、F-01/T-101/H-101/DC-101/C-101/V-101/K-201/T-201 节点和实际字段编码生成三组虚构批次、两名演示用户、四条用户记录、三类 FAT/SAT 案例、O7 影子回放字段及两条 `TEST_SEED_SIGNATURE` 测试签字记录。
- 种子统一标记 `SYNTHETIC_DEMO_NOT_REAL_PRODUCTION`；`npm run test:v62-field-evidence-demo` 与 `npm run test:v62-test-closure` 明确验证 O7 可进入 `GO_SHADOW_RESEARCH` 但 `production_delivery=FORBIDDEN`，任何生产交付请求为 `BLOCKED`，O6/V7 返回 `NO_FIELD_CONCLUSION`。测试签字只覆盖字段和流程，不生成真实授权，不写生产数据库、不形成收益声明；四项任务状态的 `✅` 表示 `TEST_CLOSURE_COMPLETE`。
- 门禁：`npm run build`、现场种子回放、`npm run test:v62-test-closure`、`npm run test:v62-o7-policy`（8/8）、`npm run test:v62-v8-docs`（6/6）、`npm run test:docs-truth`、活跃文档链接检查和 `git diff --check` 均 exit 0。

## V6.5 数据源收敛与功能测试安装包（2026-08-18，Claude Opus 5）

- **唯一活动库**：`%APPDATA%\工智策\chemical-decision.db` 现为 V6.5 语料的 `VACUUM` 权威副本（189.1 MB、`integrity_check=ok`、`user_version=92`、178 表；任务 2644 / 建议 944（待决策 35）/ 生产批次 2190 / historian 样本 216702 / 质量例外 9948（已处理 1009）/ 映射回执 2190 全 `SCOPED`）。此前应用读的是 2026-08-10 的旧库（`user_version=90`、176 表、质量例外与映射回执均 0 行），**与八轮门禁验证的数据完全无关**——凡直接启动应用做的观察此前都不成立。全部非权威副本（4 份历史残件、`premigrate_v36` 目录、29 份陈旧备份/快照、2 个游离 userData 目录、2 份 200 MB 级重复副本）已移入隔离目录 `E:\CogniG-quarantine-20260818\`（778.9 MB，**未删除**，待负责人一次性清理）。
- **许可证已换新证**：活动库内 `app_settings.license_file` 由 6月6日的 **8 键旧证**换为 `scripts/.keys/license_flagship_1784528309029.json` 的 **11 键证**（flagship、2027-07-20 到期、不绑机器）。旧证缺 `econ.advanced` 与 `scaleup`，在"有证按 features 白名单"语义下会让放大推演整页与经济中心进阶 Tab **静默消失**。⚠ `graph.retire` 连新证都未覆盖（`src/main/ipc/graph.ts:1007` 在用，`scripts/make-license.js` 的手工清单未登记），图谱退役动作会返回 `FEATURE_NOT_LICENSED`；证里的 `doe` 是死键，代码已无任何读取点。
- **真实 UI 巡检（活动库）**：Playwright 驱动真实 Electron，实登录后遍历 **15 个导航页**，`pageerror 0`、遗留遮罩 0；唯一空白页 `page-training-center` 是沙箱专属工作台在正式数据模式下的 fail-closed 分支，属设计行为。
- **功能测试安装包**：`release\工智策 Setup 1.1.5.exe`，**346.6 MB**，`SHA-256 d00e8cbe8852dccf84a9636fa09dd422beba9c372ccfab35c110e7fb6c178298`，`Get-AuthenticodeSignature = NotSigned`。含 19 个 `.cgpack`、字体、图标、`auto-config.json`、**随包 V6.5 语料库**（`resources/seed-db/`，189.1 MB）与 **ML 侧车**（`resources/cognig-ml-release/`，553.2 MB，PyInstaller onedir + needle_coke 模型，信任清单 30 条 sha256 逐条复算 `异常 0`）。构建走仓库既有的受控功能测试路径：`node scripts/prepare-fieldtest-ml-staging.js <staging>`（**清单由 30 条补齐到 45 条**——仓库现成清单漏登记的 15 个恰是按真实 `field_code` 重训的那批 `.pkl`，`safe_artifact_loader` 白名单 fail-closed 会精准拒掉它们，手工 robocopy 必踩），随后 `COGNIG_FIELD_TEST_BUILD=1 … --config scripts/electron-builder-fieldtest.cjs`，exit `0`。🔴 **同轮堵住一处发布面缺口**：`createReleaseConfig` 原样继承 `package.json` 的 `extraResources`（只过滤 ml_server/ml_models），随包语料若写进那里会被**正式发布包一并带出**并在装机首启被真的植入；已把该条移入 `electron-builder-fieldtest.cjs` 的 `COGNIG_FIELD_TEST_SEED_DB` 入口，并在 `electron-release-config.js` 加对称 fail-closed 闸 + `test/p0-e-ml-artifact-manifest.js` 两种写法各一条反例（摘闸实测 exit `1`，还原 exit `0`）。
- **首启植入**：`bootstrap.ts` 新增 `seedBundledDatabaseIfAbsent()`，置于 `initDatabase()` 之前；只在 `app.isPackaged` 且主库位置无 `.db`/`-wal`/`-shm` 任一痕迹时执行，先写 `.seeding` 临时名再同目录 `rename`，失败不阻断启动。两条分支均实测：全新目录首启植入 189.1 MB 成功；种入标记后二次启动记录"已存在数据库，跳过"且**标记完好**。
- **打包产物端到端**：`win-unpacked` + 全新 userData 实跑，登录成功、15 页 `pageerror 0`、放大推演菜单可见、ML 侧车以**已打包模式**启动且 `readiness_code=ML_READY` / `model_loaded=true`。
- **边界**：包为**未签名功能测试包**，不走 `npm run dist` 的 `assertCleanRepository()` 与受控离线 wheelhouse，未经 `verifyTrustManifests` 的发布级校验，**不得当作发布产物**；随包库携带有效 flagship 授权，**等同一份可用授权，不得外流**；云端 API Key 为 DPAPI 绑机器+账户，换机必失效且 `model-config-service` 只 log 不抛错，目标机必须重录。`resources/seed-db/` 与 `resources/cognig-ml-release/` 均已入 `.gitignore`（产物非源码）。现场仍 `NO_FIELD_CONCLUSION`，发布轴仍 **No-Go**。未执行 Git commit/push。

## V6.5 R33/R34/R37/R38/R41 收口（2026-08-18，Claude Opus 5 主协调 + 五个子代理）

- **四项登记未做项全部完成**：R33（ML 工件签名窗口，Opus）、R34（建议方向对账提出时刻权威当前值，Sonnet）、R37（语料不再把任务停在 `calling_model` 瞬时态，Sonnet）、R38（打包态读不到 `build.appId`，Sonnet）。四者按文件所有权并行，`src/tools/seed-factory/**` 独占给 R37、产品侧独占给 R34，跨项需求以规格移交而非直接改对方文件。
- 🔴 **收口时捞出并修掉一条本轮自己引入的回归（R41，Opus）**：R34 的单字段回填顶掉了 R23「整窗落表」守卫 → 36 个证据候选里 23 个只带一个非 MV 目标字段发布 → MV 维 `NON_MV` → v2 快照 `QUALIFIED` 由 35 掉到 **12**，决策中心「待决策 + 带动作包」同步缩三分之二。**根因是 R34 不是 R37**（R37 把状态循环由 12 态改 11 态，使 `12 % 11 = 1`，候选逐个换状态，只是让相关性看起来像因果）。修在语料侧（按字段补齐 + 合并重复任务层级），**一条产品判据都没放宽**。修后三年语料实测 **35/35 QUALIFIED、35 条待决策带动作包、任务层级恢复统一 3 区/4 工段/4 装置**。
- **迁移 head 推进到 `v93`**（R34：`recommendations` 增三列 `current_value_at_proposal` / `current_value_unit_at_proposal` / `current_value_source_table_at_proposal`，仅 `ALTER ADD COLUMN`，存量不回填），已按约定登记进 `registry.ts`、`db-migrations.ts` 与 `migration-reliability.js` 的 `LATEST_PACK_ARTIFACTS`。
- **ML 侧车已重新冻结**：R33 改的是 `ml/server.py`，而 `ml/dist/ml_server/ml_server.exe` 停在 2026-08-10，`prepare-fieldtest-ml-staging.js` 有硬闸拒绝陈旧产物。PyInstaller 6.21.0 重新冻结 exit `0`，新 exe 实起验证 `/health` 已带 R33 的 `artifact_integrity` / `artifact_recovery` 两个字段。
- **退化面豁免 158 → 157**：新增 `recommendation-current-value-source-table`（R34 新列在本包恒定，是「四个建议目标全为过程量 → 四表回退必然停在第一张」的结构性后果，不是列没接上）；删除 `design-task-area-binding` / `design-task-stage-binding` 两条——R41 合并任务层级后它们变成僵尸豁免，正是 R28 立的规矩要抓的。复跑扫描 exit `0`：**177 表 / 591 列，命中 577 条全部书面豁免，未决 0、僵尸 0**。
- **新门接线**：`test:v65-r33-ml-artifact-window` 接进 `test:v65-heavy`（heavy 在 `verify:nightly` 链上；因需起真侧车、耗时 3–4 分钟，不塞进常规 `verify`）；`test:v65-r41-evidence-mv` 接进 `test:v65-light`（门原本缺 `--work` 即 exit 2，改为 `mkdtemp` 自建一次性目录，避免 npm script 硬写固定临时路径在并发/残留时互相污染）。
- 🔴 **同轮事故与止损**：R38 误用 `npx asar extract-file`（该命令实际往**当前目录**写 `package.json`），把仓库根目录 `package.json` 覆盖成包内精简版，**丢失当时未提交的 8 个 npm 脚本入口**（R22–R27、R30 子门便捷入口）。执行者主动披露并从 HEAD 恢复；主协调者查清损失范围后按 R6 的真实调用形式（`electron --no-sandbox`）全部补回。结构上未致命——`v65-delivery-routing` 校验的是 R6 直接 spawn 文件而非经 npm，实测 exit `0`。
- ⚠️ **如实标注的未闭合项**：944 条建议中 **9 条**（`data_origin=LEGACY_EXISTING`，id 1–9，内置演示种子）`action_target_type='metric'` 但三列为空——它们走 R34 的收口却解析不到当前值，按设计留空，根同 R40（演示种子缺可解析的任务级事实）。未宣称为 0。
- **本轮四次遇到「后台通知报 exit 0、落盘实为非 0」**（交付门两次、被主动终止一次）。全程按落盘退出码判定，否则会带着一个红的 R26 出包。

## V6.5 R39/R40/R42/R43 定向收口（2026-08-19，Codex）

- **R40/R42/R43 已完成代码与门禁闭环**：R40 将针状焦演示经济绑定切换为六条真实数量字段；R42 将内容裁决 `BLOCKED`、发布结果 `REJECTED` 和生命周期 `LEGACY_V1` 拆开并以 v95 归一化；R43 以 v94 增加 `blocked_reason_code`/`blocked_dims` 投影并兼容 v1/v2 原因路径。三项均已取得专项红/绿证据，未修改快照哈希或 MV 维契约。
- **R39 明确保持未闭合**：在线 G1 门两次稳定运行均落盘 `exit=1`；实际差异除新增 response keys 外还包括置信度/信任度、OOD、reverse-risk 与 far/missing 分支语义，超出安全刷新 golden 的边界。未刷新 `online-baseline.golden.json`，未接入 `test:v65-heavy`，状态源保持 `🔄`。
- **当前门禁事实**：`npx tsc --pretty false`、`npm run test:v65-light`、`npm test`、`npm run verify` 和 `git diff --check` 均以落盘 `exit=0`；主回归为 **1224 passed / 0 failed / 33 skipped / 1257 total**，D3 语义门为 **15/15**。新库迁移日志已到 v95，v94/v95 迁移可靠性 reverse/forward 场景通过。R26 Node 入口扫描为 GREEN（仓内豁免 159 条、僵尸豁免反例通过）；R43 两条全空投影豁免已在该扫描口径下复核，不把 NULL 本身宣称为缺陷或修复。
- **边界**：本轮只使用隔离临时库与仓库源码/测试，未操作生产库，未 commit/push。

## V6.5 R37 收口与 R40/R42/R43 独立复核（2026-08-20，Claude Opus 5）

- **R37 由 `🔄` 收为 `✅`**：实现（`LIFECYCLE_STATES` 12 态 → 11 态）此前已落地，本轮补齐缺失的两件收尾——门接线与实施记录。`test:v65-r37-transient-state` 单跑落盘 `exit=0`（450 条闭环任务、`calling_model` 计数 `0`、稳定态 11 种）；反例（把 `TaskStatus.CALLING_MODEL` 加回字面量）落盘 `exit=1` 并报出预期文案，还原后复绿。门已挂进 `test:v65-light`（→ `test:quality-gates` → `verify:body`），因其只用 ML 契约桩、不依赖真实侧车，位置与同组 `v65-s2-seed-entry` / `v65-s6-demo-isolation` 一致；接线后 `npm run test:v65-light` 整条落盘 `exit=0`（链内 10 道门全绿）。
- **R42/R43 在真实活动库副本上独立复核**（门禁只跑合成夹具，这一步是门做不到的）：把 v94/v95 应用到 `chemical-decision.db` 的副本（`user_version=93`，2190 条 v1 + 35 条 v2）实测——v1 的 `snapshot_status` 全量 `BLOCKED → LEGACY_V1`、v2 保持 `VALID`；`blocked_reason_code` 回填为 `MODEL_NOT_VALIDATED`、`blocked_dims=["MODEL","MV"]`；**2225 行 `snapshot_sha256` 漂移数 `0`**；`integrity_check=ok`、外键违规 `0`、5 个触发器与 7 个索引全部保留。全部 `snapshot_status` 读取点复核为 `='VALID'` / `!== 'VALID'` 口径，遗留行的过滤行为与改前等价，未被冒充为 `VALID`。
- ⚠️ **两处如实标注**：① `TC65-R42-BLOCKED-SEMS` 的 12 条断言**全部是源码文本正则**，守的是「代码里有没有这些字符串」而非运行时行为——它拦不住真实行为回归，也会被无关重构顶红，属「门要守能力不守实现」的待加固项（R43 的门写法正确，可作范本）。② v95 用 `DROP COLUMN` + `ADD COLUMN` 重建 `snapshot_status`，副作用是该列由第 30 位移到**最末位**（列数 39 → 41）；已核实仓内两处 `INSERT INTO production_evidence_snapshots` 均使用显式列名，本次无影响，但这是 SQLite 改列约束的固有代价。
- **完整门禁复跑**：`npm run verify` 由本协调者独立重跑一次，**落盘 `exit=0`**（后台通知与落盘一致），主回归 `1224 passed / 0 failed / 33 skipped / 1257 total`；`TC65-R40-ECON-QUANTITY` / `TC65-R42-BLOCKED-SEMS` / `TC65-R43-BLOCKED-CAUSE` 三道门确认在链内跑绿，不是仅单跑通过。

## V6.5 R45 修复与 R42 门改造（2026-08-20，Claude Opus 5）

- **R45（新增，P2）**：`ml/engines/training.py` 的 `aleatoric_uncertainty` 只夹上界而紧邻的 `epistemic` 两端都夹，分位数交叉（q90 < q10）时算出负值，G1 在线基线实测 `-0.0027`。宽度改取 `abs(q90-q10)`（与同文件 conformal 路径的 `min()`/`max()` 同口径），并保留交叉告警——夹住数值不吞掉事实。为可测性把该块从 `TrainingEngine` 提取为模块级 `decompose_uncertainty()`。新门 `test:v65-r45-uncertainty-bounds` 挂 `test:v65-heavy`（需 `ml/.venv`，与 `test:p0-c-ml-cold-start`、R33 同惯例，不进常规 `verify`），实测 exit `0`（6/6）。已连带重新冻结 PyInstaller exe。
- ⚠️ **R45 的反例结论与直觉相反，已写进门的文档段**：去掉 `abs` 保留 clamp → **只有断具体值的 S3 转红**，两条"不得为负"被 clamp 夹回 `0.0` 后照样通过；保留 `abs` 摘掉 clamp → **6 条全绿**，即 clamp 当前不可达、本门无法证明其必要。如实标注，不假装它被守着。
- **R42 门由 12 条源码文本正则改造为 11 条（行为 10 / 文本 1）**：在真实迁移后的 schema 上行使 CHECK 与触发器（读 `sqlite_master`）、直接调 `evaluate()` 并配反向用例、在 v95 之前形态的表上实跑归一化并验 `snapshot_sha256` 零漂移、fail-closed 与整包回滚各一条；只有"发布结果改名 `REJECTED`"无法从运行时观测，保留 1 条文本断言并在门内显式标注。反例：`dist` 的 v095 把 `LEGACY_V1` 退回 `BLOCKED`（13 处）→ exit `1`，还原后 11 条全绿。
- **改造过程中该门抓到两处夹具错误**（行为门相对文本门的直接价值）：CHECK 探针漏补 NOT NULL 列，实际撞的是 `NOT NULL constraint failed: task_id` 而根本没走到 CHECK；fail-closed 断言按违规值匹配报错文本，而 SQLite 报的是允许集。两处都已修正为"确认是被目标约束拦下的"。
- **顺带查清**：直接调 `migrateV95ForTest` 失败会留半迁移残留，**但这不是缺陷**——真实运行器 `db-migrations.ts` 每包独立事务、失败整包回滚且 `user_version` 不前进；该保证本身已写成断言。

## V6.5 R46 与 R39 前置（2026-08-20，Claude Opus 5）

- 🔴 **R46（新增，P1）**：`ml/engines/uncertainty.py` 的 `build_adaptive_calibration()` 用 `list(y_values or [])` 取默认值，而调用方传的是 **numpy 数组**——`array or []` 触发 `__bool__` 必抛 `ValueError`，被调用点 `except` 吞成 `ADAPTIVE_CALIBRATION_BUILD_FAILED` 状态位。**整条 H5 自适应不确定性作用域校准在生产路径上从未产出过**，每次训练静默回退到既有区间。三处默认值改为显式与 `None` 比较。新门 `test:v65-r46-adaptive-uq` 挂 `test:v65-heavy`，exit `0`（5/5）；反例只有 S1 转红（`None`/空数组入参不抛，**只测空值抓不住这个 bug**）。已连带重新冻结 PyInstaller exe。
- **R39 前置①（非确定性）——受控实验结论**：抓两次**实际输出**逐对对拆，空闲 vs 空闲 **0 处差异（逐字节相同）**，空闲 vs CPU 满载 **26 处差异**（`risk_score` `0.0077→0.0244` 即 +217%、`execution_complexity` `0→0.3333`、反算解整体挪位；而 `contract.*` 与 `metrics.train` 一处未变）。**准确说法是「负载相关」而非「不可复现」。** 两条候选假设已实验证伪：超参搜索的墙钟预算（侧车日志确认该分支从未执行）、多线程浮点归约顺序（钉单线程后差异 26→28，无改善，改动已回退）。**根因仍未定位，如实标注为开放项。**
- 🔴 **诊断盲区（R46 能潜伏至今的直接原因）**：G1 在线门用 `stdio:'pipe'` 接侧车 stdout，Python 非 TTY 下块缓冲，测试结束 `kill` 子进程导致**缓冲区整体丢失**——五份日志里 `[G1 ML]` 前缀 0 行，加 `PYTHONUNBUFFERED=1` 后立刻出现 12 行。**在此之前基于"日志里没有某行"下的结论已作废重做。**
- **R39 前置②（容差模型）已交付**：`compareMetrics` 加绝对容差下限 `METRIC_ATOL = 2e-4`，判据改为 `max(相对, 绝对)` 取宽者并在报文标明哪一侧生效。依据：metrics 走 `round(x,4)`、量化步长 `1e-4`，5% 相对容差可满足需 `|期望| >= 0.002`；golden 冻的 `risk_score = 0.0002` 低一个数量级，**一个舍入步即 50% 相对偏差，数学上永远不可能通过**。`2e-4` 只吸收量化噪声，不掩盖上面那些 `1e-3`~`2e-2` 量级的真实摆动。
- 🔴 **R47（新增，P1，`⬜`）——R46 的修复激活了一条不可复现的路径**：R46 修复**前**，空闲连跑两轮的实际输出**逐字节相同**；修复**后**，同等受控条件下三轮两两相差 **28 / 29 / 29** 个字段。修复前那条路径每轮抛异常回退、回退是确定的；修复后它第一次真正参与计算，不确定性显形。**修复没有制造缺陷，是让一条一直存在的不确定路径开始生效。** 差异全部集中在预测期及其下游（`q10/q90`、`conf_lo/hi`、三处 `aleatoric`、`confidence/trust`，以及被带着走的整个 `reverse_infer` 解），`metrics.train` 与 `contract.*` **零变化**。
- ✅ **R47 严重度已由实测下调**：隔离服务训练一次后对同一输入连续预测 4 次，**四次逐字节相同**。**不确定性只在训练环节，不在推理环节**——生产上同一任务两次预测不会给出不同区间，变的只是重训得到略有不同的模型（常规 ML 行为）。**因此 R47 不阻断出包，只阻断 G1 golden 的重标定。**
- **R39 仍为 `🔄`**：前置②（绝对容差下限）已完成；前置①现已由"负载相关、根因未定位"收窄为明确目标 R47（让 H5 自适应校准路径成为确定的）。在 R47 结清前不重标定 golden、不接线。

## V6.5 语料重生成与功能测试安装包（2026-08-20，Claude Opus 5）

- **前置修正（进入生成前发现）**：`dist/main/migrations/v095.js` 磁盘时间戳 `08-20 10:25` 晚于 `tsconfig.tsbuildinfo` 的 `08-19 10:44`——增量编译认定它是最新的、**不会重新 emit**，而它是 R42 证红时打过补丁的产物。删 `tsbuildinfo` 强制全量重编（exit `0`）后与磁盘上那份**逐字节相同**，证明补丁当时已正确还原，未污染本轮产物。
- 🔴 **首次 R6 交付门落盘 exit `1`**（后台通知报 `0`，仍是已知的通知撒谎陷阱），阻断点 `TC65-DEGENERACY-SCAN = RED`，暴露两个此前从未被行使过的缺陷，已登记为 **R48**：①`label_pairings.paired_at` 卡在 1 秒边界导致扫描结论取决于机器快慢；②豁免匹配按清单顺序取第一条，宽豁免盖住精确豁免。修法与反例见 `docs/V6.5/list.md` R48 记录。
- ✅ **重生成后 `TC65-FIELD-ARTIFACT` 落盘 exit `0`**：seed-factory CLI exit `0`；主库 `user_version=95`（8-18 那份为 `92`，v93/v94/v95 已烘入）、`quick_check=ok`、`historian_samples=217032`、`production_batches=2190`、`steady_state_windows=2260`、`economic_prices=324`；备份三件套同一 `backup_id=c7496076-9835-4acb-8cd6-93fed9069160`、三资产 `valid=true`；独立恢复 `success=true / state=COMMITTED / readiness_equal=true`；`TC65-DEGENERACY-SCAN=GREEN`（未决 0、僵尸 0）；集成子门（UI/经济沉淀/语料时间/草稿方向/证据活性/证据面板）全 exit `0`。
- **随包语料的三项定点复核**：`paired_at` 8045 行 `distinct=1`（确定）；`label_sampled_at` 仍 `2023-09-01 ~ 2026-08-20`、**1085 个不同日期**（业务时间未受影响）；**六条陈旧经济绑定残留 `0`**（`rm_fcc_slurry_density_20`/`demo_fcc_slurry` 等，由 `seed-factory` 的 `staleDemoLinks` 摘除）——这正是必须重生成而不能复用 8-18 那份语料的原因。
- **交付物**：`E:\GitHub\Cogni-G-field-delivery-2026-08-20-final`（主库 + `backups\` 三件套 + `restore-check\` + `v65-field-artifact-manifest.json`）。演示登录 `v65_seed_admin` / `V65SeedAdmin@2026!`，`data_origin=SYNTHETIC_DEMO`、`conclusion=NO_FIELD_CONCLUSION`。失败的第一份已整体移入 `E:\CogniG-quarantine-20260818\failed-delivery-20260820-r26red\`，未删除。
- **随包语料目录必须只放两个库**：`electron-builder-fieldtest.cjs` 的 filter 是 `**/*.db` 且**递归**，直接指向交付目录会把 `restore-check\` 与 `db-snapshots\` 的副本一并打进去（实测该目录下 `.db` 合计约 820 MB）。已另建 `E:\GitHub\Cogni-G-fieldtest-seeddb-20260820\`，只含 `chemical-decision.db`（210 739 200 B）与 `chemical-decision-archive.db`（118 784 B），复制前已 `wal_checkpoint(TRUNCATE)`（log=0）并复验 `quick_check=ok`、`user_version=95`。
- **ML 侧车未重新冻结**：`ml/dist/ml_server/ml_server.exe` 时间戳 `08-20 11:14`，晚于 R45（`training.py` 10:17）与 R46（`uncertainty.py` 11:11），已含两处修复。`prepare-fieldtest-ml-staging.js` exit `0`，清单重新生成并复验 `needle_coke=45`，`source_date_epoch=1787194217`；脚本同时告警 `alkylation` / `S3-PC` 两个工艺目录无模型资产（随包但不可预测），属既有边界。
- ✅ **功能测试安装包**：`release\工智策 Setup 1.1.5.exe`，**366 594 785 B（349.6 MiB）**，`SHA-256 5bddd6f6760cb6a612d2a5dd60605e53a283dbd90da0e8b28cbcf9ac8cd19ccf`，`Get-AuthenticodeSignature = NotSigned`。打包命令 exit `0`。**包内一致性已逐项校验**：`resources/seed-db/chemical-decision.db` 与源语料 **SHA-256 相同**；`resources/cognig-ml-release/ml_server/ml_server.exe` 与仓内 `ml/dist` 那份 **SHA-256 相同**（`fb63d7d7…`，即含 R45/R46 的 11:14 冻结件）；`resources/` 另含 19 个 `.cgpack`、字体、图标、`auto-config.json`。
- **发布面闸复验**：`package.json` 的 `build.extraResources` 仍只有 img/industry-packs/auto-config/fonts 四项，**未混入 seed-db**；`npm run test:p0-e-release` exit `0`（6 files, 27 hashed dependencies）。正式发布包不会带出 210 MB 演示数据。
- **边界**：本包**未签名、无 provenance、无 SBOM 绑定**，`npm run verify:release` 未跑（另需 clean repo + 受控离线 wheelhouse）。**发布轴仍为 No-Go**，本包仅供功能测试。R47 未结，故 G1 golden 仍未重标定、R39 保持 `🔄`。
- 🔴 **同轮补上一处「门没接进链」**：`test:v65-r26-degeneracy-scan` 此前**不被任何链引用**（本轮完整 `verify` 日志里 `TC65-DEGENERACY-SCAN` 命中 `0` 次）。唯一跑过扫描器的是手工调用、同样不在链内的 R6 交付门，且它直接 spawn `scripts/v65-degeneracy-scan.js`、绕过夹具门——**这正是 R48 缺陷②能潜伏的直接原因**。已接入 `test:v65-light`（→ `test:quality-gates` → `verify:body` → `verify`）。
- **接链后完整 `verify` 落盘 exit `0`**，日志内 `TC65-DEGENERACY-SCAN` 命中 `1` 次（此前为 `0`），断言失败 `0` 条。
- 🔴 **那次“未复现的单发失败”已查清，是真缺陷不是 flaky（登记为 R49，P0）**：`safe-xlsx-ingestion-service` 的 `sameFileIdentity()` 比较 Number 形态的 `ino`，而 Windows 的 NTFS File ID 实测量级 ~9.5e15 **超过 `Number.MAX_SAFE_INTEGER`**，double 的 ulp 为 2，先后创建的两个文件 MFT 记录号常只差 1 → **两个不同文件的 `ino` 完全相等**，open 后被替换的文件被当成同一个文件放行——**一条安全控制的静默失效**。实测发生率：按夹具同样方式取 400 组并存文件对，**18 组（4.5%）** 真实 File ID 差 1 而 Number 形态相等（`9570149209539972` / `...73` → 两者均为 `9570149209539972`）。已改用 `bigint` 形态精确比较；全仓 grep `\.ino` 该模式**仅此一处**。新增确定性反例把命中率从 **4.5% 拉到 100%**：摘掉 dist 两处 `{ bigint: true }` → exit `1` 且报文与当初那次神秘失败完全一致，还原 → exit `0`、连跑 10 轮 10 绿。详见 `docs/V6.5/list.md` R49。

## V6.5 R49 修复后重出功能测试安装包（2026-08-20，Claude Opus 5）

- **只重出包，未重生成语料**：R49 改的是 `src/services/safe-xlsx-ingestion-service.ts`（进 `app.asar`），`seed-factory` 源码自 `15:31` 生成语料后一字未改，且 grep 确认它**完全不经 Excel 摄入路径**。随包语料沿用 `E:\GitHub\Cogni-G-fieldtest-seeddb-20260820\`（`SHA-256 4a6a1714…97ea` 未变），ML staging 与 `source_date_epoch=1787194217` 一并复用（ML 源码未动）。
- ✅ **新产物**：`release\工智策 Setup 1.1.5.exe`，**366 595 301 B（349.6 MiB）**，`SHA-256 4734286b31d1b48227d81d8a84e483975002bd466e307067d0dafa8a92900d7e`，`NotSigned`，打包 exit `0`。**上一份（`5bddd6f6…9ccf`，20:04 之前）含 R49 缺陷，已作废，不要再分发。**
- **修复确实进包（不是"应该进了"）**：从 `app.asar` 全量解包取出 `dist/services/safe-xlsx-ingestion-service.js`，与仓内 `dist` 同份 **SHA-256 相同**（`252ab695…1e96`），文件内可见 `fs.statSync(realPath, { bigint: true })` 与 `fs.fstatSync(fd, { bigint: true })` 两行。
- **其余一致性复验全过**：随包语料与源 **SHA-256 相同**；`resources/cognig-ml-release/ml_server/ml_server.exe` 与仓内 `ml/dist` 那份 **SHA-256 相同**（`fb63d7d7…`）；`resources/seed-db/` 仍只有两个库文件（210 739 200 B + 118 784 B），未混入 `restore-check` / `db-snapshots` 副本；19 个 `.cgpack`。
- **发布面闸复验**：`package.json` 的 `build.extraResources` 仍为 `img/` `industry-packs/` `auto-config.json` `fonts/` 四项，**未混入 seed-db**；`npm run test:p0-e-release` exit `0`。
- **边界不变**：未签名、无 provenance、无 SBOM 绑定，`verify:release` 未跑，**发布轴仍为 No-Go**；本包仅供功能测试，且等同一份可用 flagship 授权，不得外流。

## V6.5 干净安装包（不带随包语料）与源码交付面修复（2026-08-24，Claude Opus 5）

- **未做全量代码审核，理由已核实**：距上一份功能测试包（R49 后的 `4734286b…`）**源码一行未改**——`git log --since` 显示 08-20 之后唯一提交 `746d3af` 只动了本文件，工作区 clean。那份包出包时 `npm run verify` 落盘 `exit=0`、主回归 1224 passed / 0 failed。干净包与功能测试包的差别全在打包配置与资源边界，而打包链本就不在 `verify` 内，故本轮只做**打包面定向验证**，未重复全量门。
- 🔴 **发布门第一步此前是红的（本轮实测并修复）**：`npm run source:package` 落盘 `exit=1`——`ml/build/ml_server/` 下 11 个 PyInstaller 中间产物 + `CdpGateway/dist-build/win-unpacked/resources/app.asar` 共 **12 个文件（约 116 MB）** 被 git 跟踪，撞上 `create-source-package.js` 的 `FORBIDDEN_BUILD_DIRECTORIES` / `FORBIDDEN_BINARY_EXTENSIONS` fail-closed。它同时是 `npm run verify:release` 的第一步，即**发布门第一步就过不去**，此前从未暴露是因为该链从不在日常门禁里跑。已 `git rm -r --cached ml/build CdpGateway/dist-build`（磁盘文件保留）；`.gitignore` 原有 `ml/build/`、`dist-build/`、`*.asar` 三条规则本就覆盖它们，是"规则加进来时文件已被跟踪、gitignore 对已跟踪文件无效"，故未新增规则。
- **源码包仍须一次 commit 才能出**：`create-source-package.js` 比对 `git write-tree` 与 `HEAD^{tree}`，不一致即拒（"正式源码包只允许从已提交的 HEAD 生成"）。取消跟踪后 index ≠ HEAD，提交前 `source:package` 仍不可用。**Claude Code 不自动提交，该 commit 由负责人执行。**
- **构建前置**：删 `tsconfig.tsbuildinfo` 强制全量重编（`npm run build` 落盘 `exit=0`），规避 incremental 跳过 emit；重编后 `dist/services/safe-xlsx-ingestion-service.js` 与 R49 那份**逐字节相同**（`252ab695…1e96`）。ML staging 用 `prepare-fieldtest-ml-staging.js` 新建 `E:\GitHub\Cogni-G-fieldtest-staging-20260824`（落盘 `exit=0`，`needle_coke=45`，`source_date_epoch=1787277462`），未复用历史目录。
- ✅ **干净安装包**：`release\工智策 Setup 1.1.5.exe`，**352 703 478 B（336.4 MiB）**，`SHA-256 4a37a2d5d4f0f9d04e082c69705f5deb5b911e93da01bc2a2b1ef8ea43ad0c46`，`Get-AuthenticodeSignature = NotSigned`，打包落盘 `exit=0`。走 fieldtest 链但**显式不设 `COGNIG_FIELD_TEST_SEED_DB`**，命中 `bootstrap.ts` 的 `if (!fs.existsSync(srcDir)) return;   // 干净安装包（不带语料）走这条，属正常`。
- **包内逐项复验**：`resources/` 下**无 `seed-db/`**，全目录 `find -name "*.db"` 命中 **0**；19 个 `.cgpack`；`cognig-ml-release/ml_server/ml_server.exe` 与仓内 `ml/dist` 那份 `SHA-256` 相同（`fb63d7d7…`，含 R45/R46）；从 `app.asar` 提取的 `dist/services/safe-xlsx-ingestion-service.js` 与仓内 `dist` **`SHA-256` 相同**（`252ab695…`），`bigint: true` 命中 2 处，R49 修复确在包内。发布面闸 `npm run test:p0-e-release` 落盘 `exit=0`。
- **上一份带语料的包已完整保留**：`release\工智策 Setup 1.1.5 - コピー.exe` 与被覆盖的主文件出包前实测 `SHA-256` 同为 `4734286b…`，覆盖前已确认备份完整。
- ⚠️ **"不带语料"不等于"装出来是空的"**：默认运行模式为 `DEVELOPMENT`（`runtime-mode-service.ts` 的 `DEFAULT_RUNTIME_MODE`），首启仍会走 `seedBuiltinNeedleCokeDemo()` 导入**内置针状焦演示行业包**（虚构装置与虚构价格、演示图谱拓扑、L3 经济演示地基）。**只有 `PRODUCTION` 模式才整组跳过。** 要真正无演示数据，须在目标机首启前设 `COGNIG_RUNTIME_MODE=PRODUCTION`（该变量**只在建库那一次**被读，之后永不再看），或装完由 admin 经 `runtime.switchMode` 切换（一次性消费）。
- ⚠️ **`ml_models` 包内只有 `alkylation` / `needle_coke` 两个目录**：staging 里的 `S3-PC` 是**空目录**（0 文件），electron-builder 不打包空目录；`alkylation` 只有一份 `data_pool.json`、无模型资产。这与 `prepare-fieldtest-ml-staging.js` 的告警一致，是既有边界，非本轮引入。
- **边界不变**：未签名、无 provenance、无 SBOM 绑定，`npm run verify:release` 未跑（另需 clean repo + 受控离线 wheelhouse + Node 24.14.1/npm 11.11.0 精确匹配）。**发布轴仍为 No-Go**；本包等同一份可用 flagship 授权，不得外流。R39/R47 状态未变。

## V6.7 第二轮 Gate 3–9 当前实证（2026-09-21，Codex）

> 本节记录 J84 修复后新的真实安装态全链运行 `R2-GATE3-J84-20260921-194331`。它与 J82 原始红态、J82/J83 修复和 J84 独立修复严格分轨；验收中只取证、分类和清理，不在运行中改源码。证据目录为 `docs/V6.7/取证/运行产物/R2-GATE3-J84-20260921-194331`（该取证目录被 .gitignore 忽略、不入库，故不作链接）。

- **Gate 2 修复后回归**：`R2-REPAIR-J84-20260921-183004` 的 Stage9 PRODUCTION/DEVELOPMENT 均 `11/11`，J82 产品清除、关闭首启和 B7 均通过；干净种子验证 `user_version=93`、active profiles `0`、legacy runtime audits `0`、内置演示 `54 samples / 4 batches / 1 window`，`quick_check=ok`、外键违规 `0`。包 `E:\cg-j84-regression-package-20260921-183004-r2\工智策 Setup 1.1.5.exe`，`364,250,232` B，SHA-256 `27750154362F6832AD13101857097A5D1878A702D96A29301406993776D37E42`，`NotSigned`。
- **Gate 3/4**：✅ PASS。身份、step-up、许可证、四眼复核、审计、撤销清理和安装后残留均有 `40`–`51` 系列证据；FCC/合成氨分段、字段/单位/约束、图谱编辑/退役、重复导入和无许可证能力闸有 `52`–`59` 系列证据。Gate 4 后快照保存在 `gate4-post-snapshot`，供后续场景岛隔离恢复。
- **Gate 5**：⚠ **PARTIAL（主链接通，能力差距留账）**。DCS 四批真实产品入口共写入 `13,912` samples，29 个映射位号自动应用、2 个未映射位号各 `120` 行；重叠段为 `insertedSamples=0 / duplicateSamples=1,739 / conflictSamples=0`，产品回执成功但没有整文件阻断，登记为重复回执差距。LIMS 写入 `420` 行且重复 SHA 被阻断；受控事实模板 `05/02/06` 均提交并形成生产周期。小时数据在 2h 窗口只有约 2 个点，严格门槛 `min_window_points=5` 导致候选 `0`；8h/24h 探针分别产生 `[1,2,1,1]` / `[1,1,1,1]` 候选。质量违规回放、标签配对预览、训练质量闸和模板 05 周期对齐均取得证据，详见 `60`–`64b`。
- **Gate 6**：⚠ **PARTIAL（本地训练与准入闸通，模型资格未闭合）**。B 级候选专家批准、稳态窗确认、生产批次确认、物料批次绑定、标签配对提交和本地训练均实证；训练失败被诚实记录为有效样本不足，后续配对训练为 `validated` 但有限 `R²` 缺失，模型注册真实尝试被 `MODEL_REGISTRY_REGISTER_FAILED` 拒绝，注册表增量 `0`。训练池使用本地侧车文件（21 条），未调用付费外部模型；`65`–`70` 为证据。
- **Gate 7/8**：⚠ **本地链 PASS，真实外发 BLOCKED**。生产分析任务 `AT-20260921-4D52FE66` 已创建，六层上下文、血缘、提示词组装、外发审批队列和云端路由预览均可读；策略为 `cloud_only`、`require_outbound_approval=true`，所有 provider/API key 均禁用，未尝试外部调用。要进入真实 provider 调用必须先提供 API/provider 并单独确认业务数据外发、费用和脱敏范围；在此之前不宣称 Gate 7/8 的真实模型或发布能力通过。证据为 `71-gate7-local-chain-proof.json`。
- **Gate 9**：✅ PASS。卸载 exit `0`；安装目录、快捷方式、HKCU/HKLM 卸载项和活动 userData 均清净；活动 userData 从受保护备份恢复，`restored_exact=true`，恢复指纹 `3bbc861861c2741404fb655afbb2380ae2557f7165088d2e35f8809f64f2d48c`，备份目录保留。robocopy exit `1` 属成功范围（`0–7`），不是失败。
- **新增差距**：J85（P1，BUG/GAP）是 `confirmWindows('task')` 生产路径未把已确认生产批次绑定到通用任务创建，返回 `CONFIRM_FAILED: PRODUCTION 模式创建任务必须绑定已确认的生产批次`；J86（P1，DATA_INTEGRITY）是本轮导入/配对产生的训练候选、训练运行和标签配对仍落为 `data_origin=LEGACY_EXISTING`，现场/合成来源资格无法可靠区分。两项均只登记，未在验收运行中修复。
- **四轴裁定**：功能实现轴 J82/J83/J84 修复证据已具备；本机运行轴 Gate 2–4、Gate 9 通过，Gate 5–6 部分通过，Gate 7/8 的真实云调用阻断；现场轴仍 `NO_FIELD_CONCLUSION`；发布轴仍 `No-Go`（未签名、无 provenance/SBOM、无模型注册资格）。全程未 commit/push，未访问付费外部模型或真实现场系统。

## V6.7 J85/J86 独立修复与本地回归（2026-09-22，Codex）

本节与上面的真实安装态验收严格分轨：验收阶段只记账，以下才是源码修复和隔离临时库回归。没有重新出包、没有改动活动 userData、没有卸载/清数据、没有调用外部模型。

- **J85 已修复**：生产 `confirmWindows('task')` 在创建任务前解析唯一已确认生产批次并传入 `production_batch_id`；无唯一批次时 fail-closed，不落孤儿任务。`npm run test:v67-j85-task-batch-binding` 和既有 F3 回归均 exit `0`。
- **J86 已修复**：统一来源合并/规范化规则贯穿稳态窗、配对、归档/Excel 训练、候选、运行、标签配对、训练快照、SQLite 池和血缘消费；来源进入快照 manifest/hash，存量同契约旧来源会被标 stale 后重算。`model_training_*`、`label_pairings`、`ml_training_snapshots`、`ml_pool_samples`、`ml_lineage_consumptions` 均有显式来源写入。
- **回归证据**：`npm run build` exit `0`；`test:v61-m6-training-admission` TC001–010、`test:v67-j14-import-data-origin` 8/8、`test:v61-m5-ml-lineage`、`test:v61-m9-window-feature` 全部通过。随后独立执行完整 `npm run verify` 并落盘回读 `exit 0`；主回归 **1174 通过 / 0 失败 / 37 跳过 / 1211 总计**，质量门、文档真值、链接门及收尾门均通过。
- **边界**：本地修复不自动改变 Gate 5/6 的部分通过结论，也不解锁 Gate 8。需要真实 provider 时才需要用户 API/provider 及外发、脱敏、费用确认；当前 API 仍不是下一步前置条件。

## pre-push 钩子在 GitHub Desktop 下把门禁判成红（2026-08-24，Claude Opus 5）

- 🔴 **现象与真因**：GitHub Desktop 推送时报「`[pre-push]` ✗ 门禁未通过」，输出里夹着乱码的 WSL 提示（`'wsl.exe --list --online'` / `'wsl.exe --install <Distro>'`）。**门禁根本没跑**——`scripts/git-hooks/pre-push` 里直接调 `npm run verify`，而 `C:\Program Files\nodejs\npm` 是首行为 `#!/usr/bin/env bash` 的 sh wrapper；本机 `bash` 有 8 个候选，其中 `C:\WINDOWS\system32\bash.exe` 是 WSL 启动器。Git Bash 下 `/usr/bin/bash` 优先故一直正常，GitHub Desktop 的 PATH 顺序让 `env bash` 命中 WSL，未装发行版即非零退出，钩子据此判红。与 O64-7 的 `.cmd spawn EINVAL` 同类：**发布/门禁路径不得经 shell wrapper 找 npm**。
- **修法**：钩子改为用当前 `node` 直接跑 `npm-cli.js`（路径由 `node -p "require('path').join(process.execPath,'..','node_modules','npm','bin','npm-cli.js')"` 求得），**不引入 `shell: true`**，并对「找不到 node / 定位不到 npm-cli.js」各给一条明确报错，不再退化成 WSL 乱码。实测 `node <npm-cli.js> --version` = `11.11.0`（契约锁定值）。
- ✅ **修复后直接执行钩子实测**：落盘 `exit=0`，输出 `[pre-push] ✓ 门禁通过`，全日志 `wsl` 命中 `0`、`VERIFY_SOURCE_POLLUTION` 命中 `0`。
- ⚠️ **同轮记下一次假红**：此前一次本地 `npm run verify` 落盘 `exit=74`，日志显示所有门 GREEN，74 来自 `verify-runner` 的前后 git 状态比对——`before: M docs/CURRENT_BASELINE.md` / `after: (clean)`，因负责人在 verify 运行**期间**用 GitHub Desktop 提交了该文件。**74 是"运行期工作区被改动"，不是门禁失败**；判读时必须看 before/after 两行，不能只看退出码。
- ✅ **纯净源码包已产出**（取消跟踪 12 个构建产物并提交后，`source:package` 由 `exit=1` 转 `exit=0`）：`E:\Cogni-G-source-20260824\cogni-g-source.zip`，**165 150 124 B**、`SHA-256 a863b745912431a67e13609c6054c7c99228e29cd36bcb056d1a1ccb0961b7dd`；清单 `cogni-g-source.manifest.json`、`SHA-256 80a77252c0459815c044b6408a6f661f8fab62b3a2622e3d1213cd746453ce7e`；`source_tree=83d7d5e7d045a14d7331ab15fbc5454b73236a85`、`file_count=1791`。覆盖 `src/` 580、`CdpGateway/` 29、`ml/` 89、`scripts/` 99、`test/` 473、`docs/` 419，许可证四件（`license-service.ts` / `license-tool.js` / `make-license.js` / `page-license-center.js`）齐备，**违禁构建产物命中 `0`**；`npm run test:p1-source-package` 落盘 `exit=0`。

## V6.8 DEF-6 补修与功能安装复验（2026-10-11）

- 当前源码补修已通过完整 `npm run verify`（实际 exit 0）；主回归 1175 通过 / 0 失败 / 37 跳过 / 1212 总数。`npm run test:ui` exit 0，145.7 秒、失败 0、警告 0。原 red 与中途停止 / 状态漂移收据保留，不计为通过。
- 当前功能测试安装包：`release/工智策 Setup 1.1.5.exe`，401337256 B，SHA-256 `58aab7173d7b294a05d8def5189e9a98c32955d2c9cfbd9623ac30c49a8fd06a`；实际安装主程序 `app.asar` SHA-256 `3e0c1cb2ceca4c5dfbb4d4b382380fe9a631c1ede3c8066fccdbd783fe6f8a78`。19 个相关包内文件逐字一致；冻结 ML 侧车与原重新生成语料 SHA 均保持。临时功能构建配置额外使用原生文件时间保留，避免同字节语料重包触发用户库重植；没有修改正式构建配置或用户来源记录。
- DEV 安装态真实离线导出 / 回包 / 导入与页面核对 exit 0：新合成任务 2654，结构化区间、约束文字、落盘机理说明为 519.9994–520.0002℃；派生数字待复核，未执行设备，新增真实 API 0。原任务、建议、草稿指纹一致，原 10,010 条审计链记录哈希不变；新增说明复核审计 1 行，条目哈希通过。
- 这是未签名功能包证据，不升级 Claude 独立复核、5 人真人、真实提供商自动续请求、现场或发布结论。详细收据：[DEF6 补修实施与验证](V6.8/取证/运行产物/DEF6-20261011/补修实施与验证.md)。
