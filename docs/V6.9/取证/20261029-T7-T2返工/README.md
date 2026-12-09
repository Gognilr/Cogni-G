# N1 第二轮 T7 / T2 返工与 T1 / T8 补强

依据：[返工要点](../../N1第二轮-T7-T2返工要点-20261029.md)。执行者 Codex，宿主未提供具体模型名称与推理档位。保留既有工作区、旧安装包和历史失败证据；不提交、不推送。

## 改动与可复跑入口

- T7：两份 `packaged-debug-policy.ts` 注入 Chromium `hasSwitch`，检查九个开关；argv 正则保留为纵深防御，接受 `--` / `-` / `/`、大小写、带值/无值。两份 guard 首行接线不变，生产没有环境变量放行。`test/p0d-electron-policy.js` 验证两应用所有开关与六种写法、只存在于 Chromium 解析结果的开关、guard 接线和 fuse。`test/v69-t7-switches.js` 分别报告双横线、单横线、斜杠。
- T2：`bootstrap.ts` 周期读取 `mqGetStatus()`，将 processing / waiting 的 taskId 注入 `resetInterruptedCalls`；SQL 通过单个 JSON 参数排除活跃任务，避免无限增长的 SQL 占位符。启动分支不读取队列，仍按进程启动时刻恢复孤儿。`test/v69-t2-calling-watchdog.js` 覆盖假时钟、两个活跃任务的状态/外发审计不变、队列外孤儿恢复、离队后可恢复、启动/周期旧规则、审计失败原子回滚和 bootstrap 接线。
- T1：`test/v69-t1-truncation.js` 用本地 HTTP SSE 桩取得截断结果，执行实际 `external-model-call-service.ts` 的 `persistBusinessAudit` 回调，写真实 SQLite 审计封链，再从审计实存行渲染真实提示函数并检查 DOM。采用返工允许的“真实服务审计段”完成门，没有宣称覆盖整个 `callExternalModel` 编排。删除服务代码 `...completionAuditDetail(...)` 后，审计部分成功与页面提示两条真实转红；不再修改测试夹具来制造反例。
- T8：`CdpGateway/test/outbound-ipc.test.js` 加载完整真实 `index.ts` 并捕获其注册的 `gateway:prepare/send/sendMulti` 处理器，只注入 Electron 宿主、目标解析和请求函数，将请求发往本机 HTTP 桩；仍执行真实确认、请求序列化、流汇总、回包封装与文件审计。验证两个 IPC 未确认零请求、确认后哈希一致/确认台账、一次性、篡改及异窗口拒绝。缺省 `approvedBodySha256` 拒发；连接测试只由独立 `config:testConnection` 内部显式 `connectionTest:true` 放行，发送 IPC 不转发渲染层同名属性。

## 已取得的初始收据

初始 T7 原红命中 `T7_PACKAGED_DEBUG_REJECTED -remote-debugging-port`；初始 T2 原红命中活跃任务保留与 bootstrap 接线两条，日志与数字退出码分别为 `t7-original-red.*` / `t2-original-red.*`。修复后 P0-D、T2、T1 服务、T8 IPC 与构建日志分别保留，数字退出码见对应 `.exit`。

本轮变异全部只在子进程内存中作用于产品源码，不改共享工作区。T7 正则回退分别要求单横线和斜杠红、双横线绿；T2 排除集回退要求活跃任务红、原启动/周期绿；T1 删除服务审计字段、T8 漏确认消费或恢复哈希缺省放行分别有命名断言。最终全量结果见 `回退反例/summary.json`，早期六条返工聚焦首轮见 `回退反例/rework-summary.json`；新增的缺省哈希反例在全量汇总中单列。

## 收尾状态

全批 24 组专项与 34 条有效回退反例均数字 exit 0，分别见 `focused-suite.exit` / `all-mutations.exit` 和子项日志。完整 UI 冒烟数字 exit 0，153.6 秒、0 失败 / 0 警告，见 `ui.log` / `ui.exit`。本轮 gateway test、build 也各自取得 exit 0。

重新出包、逐文件一致性、变体对照全部数字 exit 0，见 `packaging.*` / `package-consistency.*` / `variants.*`。安装器身份见 `出包/artifacts.json` 与动态基线。主程序 1931 运行文件 / 6396 侧车文件、网关 14 文件一致，无随包 DB/私钥/模型。变体逐文件清单为 `出包/*-variant-comparison.json`：ASAR 语义差异仅调试常量、EXE 仅 inspect fuse 一个字节，变体仅留 scratch、不对外分发。

两个正式包分别对 `--` / `-` / `/remote-debugging-port=9333` 实测原生拒绝弹窗，确认后退出 1、端口无监听；无调试参数正常显示主程序初始化与网关加载 .cdp 首屏。八项父探针数字 exit 0，原生可访问树在 `出包/*-uia.json`，运行记录在 `出包/*-double.json` / `*-single.json` / `*-slash.json`。正常首屏观察后按 PID/创建时间/命令行复核后停止自有进程树，不声称“退出按钮”已验收。网关首轮截图仍在加载阶段呈空白，复查后真实内容出现才记录正常首屏，未把初始白屏计成功。

完整 verify 首次因出包尚未结束、后续新增未跟踪收据会改变工作区快照而主动中断，保留 `verify.log`；没有取得完整子进程退出码，不算测试失败或整门通过。

最终在全部出包/取证文件齐备后从头执行 `npm run verify`，取得数字 **exit 0**，见 `verify-final.log`（原始日志未随此快照入库；同项退出码另列） / [退出码](verify-final.exit)。主回归 1175 通过 / 0 失败 / 37 跳过 / 1212 总计；PG 普查 121 声明 / 118 触发 / 3 排除 / 0 未覆盖，ML 普查 45 声明 / 34 触发 / 11 排除 / 0 未覆盖。T1 服务、T2、T7 两种专项、T8 确认纯函数及真实 IPC 均在整链内通过。完整 UI 见 `ui.log`（原始日志未随此快照入库；同项退出码另列） / [退出码](ui.exit)。完成后仅更新文档收据与动态基线，再执行文档门，不因文档补记重复整条长链。

安装器输出新目录，未 NSIS 安装。T1 截断存储位置与 T3 MAT_n 映射落库保持待负责人裁定；Claude 非实现者再次复核、T25 装机实走、新机器、现场/I5 与正式发布仍独立待证。T 行保持 🔄 待非实现者复核，本实现者不自审关闭安全项。
