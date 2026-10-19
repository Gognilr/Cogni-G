# Binding correction failure envelope repair (2026-10-19)

复核 #3/#4 处理记录。改动文件：
- `src/renderer/pages/data-gateway/binding-correction-panel.js`：动作现在以可静态识别的 `gwRegisterActions({...})` 注册；异常统一经 `gwApiErr`，保留服务器给出的中文业务原因，SQLite / 英文机器原文显示为人话兜底。异步轮询失败也写回面板原因。
- `src/renderer/pages/page-data-gateway.js`：批量导入计划阻断仍显示 `plan.message` 的中文业务原因，但将其通过唯一读取器处理，以过滤可能出现的机器原文。

实际验证：
- P14：8/8，exit 0，确认 action 注册全量识别。
- J72/J76 failure-envelope：30 项，D2 与 D2b 通过，exit 0。
- I3c UI：6/6，exit 0，保留绑定更正面板的既有交互。
- 动态业务探针：3/3，exit 0。真实面板 VM 收到中文范围拒绝 `该回执不属于当前工艺范围` 后显示该原因；SQLite 原文被过滤；数据网关计划阻断保留中文提示且机器串被过滤。
- 两个 JS 文件 `node --check` 与 `git diff --check` 通过。

探针采用当前 renderer VM helper 和生产 `ui-components.js` 的 `gwFailure/gwApiErr`；API 返回使用真实业务 envelope 形状。探针未写入产品测试目录。没有运行 build、npm test 或完整 verify；这些留给主代理统一执行。