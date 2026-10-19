# J15 文本编码专项收据（2026-10-19）

原红来自 `test:v67-j15-text-encoding` 的 J15-5 静态断言：门仍要求 worker 写死 UTF-8；当前实现已将 `readHeadText` 识别的编码交给共享 `csvRows`，因此这是旧静态锚点，不是产品解码缺陷。原红全文保留在 `original-red.log`，来源为尾链日志 `007-test-v67-j15-text-encoding.log`。

测试只修改 `test/v67-j15-text-encoding.js` 的过时断言，保留原有编码判定、BOM、损坏输入和 GBK 字节解码动态断言。最终门输出 `TC67-J15 通过：7/7`，`j15.exit` 为 0；Node 语法检查 `node-check.exit` 为 0。`result.json` 记录测试范围与原红 SHA256。原红副本与 scratch 来源逐字节 SHA256 一致：

- `E:/CogniG-scratch/v69-quality-tail-20261019/007-test-v67-j15-text-encoding.log`: `60C92EC66C6F1379C456BAF8FE3729C7980085557CF738B945B5EFC5704A0354`
- 归档副本: `60C92EC66C6F1379C456BAF8FE3729C7980085557CF738B945B5EFC5704A0354`

此收据仅为 J15 测试专项，不代表本轮完整质量链通过。未运行 build、npm test 或完整 verify。