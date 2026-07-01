# Windows 应用程序极限严格审查报告

本报告基于当前仓库源码静态审查形成。

审查范围覆盖：Electron 主进程、Preload、渲染层、备份恢复、离线升级、模型配置、审计导出、CDP 导入导出。

说明：本轮结果来自源码证据核查，未执行真实安装、启动、自动点击、压力测试和破坏性异常测试，因为当前项目工作规则限制运行、编译、测试代码。

## Critical

### 1. 模型 API Key 明文暴露到渲染层和页面 DOM

- 风险等级：Critical
- 问题描述：
  主进程通过 `model:listProviders`、`model:getProvider`、`model:getActiveConfig` 直接把包含 `api_key` 的 provider 对象返回给渲染层，配置页再把密钥写入 `<input value="...">`。任意渲染层脚本、XSS 载荷、恶意插件代码都能直接读取密钥。
- 复现步骤：
  1. 打开“模型接口配置”页面。
  2. 在 DevTools 或任意注入脚本中执行 `window.api.model.listProviders()`。
  3. 直接读取返回对象中的 `api_key`。
  4. 或读取页面 DOM：`document.getElementById('mpDetailApiKey').value`。
- 根因分析：
  密钥保护只发生在数据库落盘阶段。主进程返回给渲染层时已经解密，前端又把解密后的值写入 DOM。Electron 的安全边界因此失效。
- 修复建议：
  1. 主进程返回 provider 时移除 `api_key` 明文。
  2. 前端只显示“已配置”状态，更新时走“留空保持原值”的写法。
  3. `testConnection`、`saveProvider` 在主进程内部读取和使用密钥。
  4. 审查所有 `getActiveConfig`、`getProvider` 返回值，统一脱敏。
- 影响范围：
  所有云模型供应商配置；所有使用该机器的操作员；所有审计导出和本地数据库备份的后续泄露链路。
- 证据位置：
  - `src/main/index.ts:699-725`
  - `src/renderer/pages/page-model-config.js:94-149`

### 2. 离线升级包存在 Zip Slip 任意文件写入风险

- 风险等级：Critical
- 问题描述：
  升级逻辑对 `.zip/.tar/.gz` 文件仅做扩展名和大小检查，然后直接调用 `adm-zip.extractAllTo(destDir, true)` 解压。恶意压缩包中的 `../` 路径可覆盖用户目录、应用数据目录甚至程序文件。
- 复现步骤：
  1. 构造一个包含 `../../AppData/Roaming/...` 或应用目录目标路径的恶意 zip。
  2. 通过更新功能调用 `update:apply`。
  3. 解压后检查目标路径文件被覆盖。
- 根因分析：
  升级包没有签名校验、没有白名单目录校验、没有逐条检查压缩包 entry 路径，直接信任外部文件。
- 修复建议：
  1. 对升级包引入数字签名验证。
  2. 解压前逐条规范化路径，拒绝任何越界路径。
  3. 仅允许受控的临时目录和白名单文件集合。
  4. `.tar/.gz` 与 `.zip` 分开处理，避免格式识别错配。
- 影响范围：
  升级功能、离线分发场景、企业内网部署场景、攻击者可接触升级包的所有终端。
- 证据位置：
  - `src/services/offline-update-service.ts:14-31`
  - `src/services/offline-update-service.ts:53-58`
  - `src/services/offline-update-service.ts:92-97`

## High

### 3. 渲染层 HTML 拼接和单引号注入可直接触发 XSS，并可进一步调用受信 IPC

- 风险等级：High
- 问题描述：
  `showModal`、`showDrawer` 直接把 `bodyHtml/footerHtml` 拼进 `innerHTML`。`escapeHtml` 没有转义单引号。大量页面又把用户可控值放进 `onclick="... ' + escapeHtml(value) + ' ..."` 这类单引号上下文中，攻击者可通过单引号闭合注入脚本。XSS 一旦成立，可直接调用 `window.api.*` 执行主进程能力。
- 复现步骤：
  1. 创建或编辑一个可控字段，值中包含单引号和事件载荷。
  2. 进入对应页面触发拼接渲染。
  3. 点击被污染的按钮或加载被污染的节点。
  4. 注入脚本执行 `window.api.model.listProviders()`、`window.api.backup.verify(...)` 等 IPC。
- 根因分析：
  1. 统一使用字符串拼接渲染 HTML。
  2. `escapeHtml` 漏掉单引号。
  3. CSP 允许 `unsafe-inline`，事件处理器注入可直接执行。
  4. 预加载层暴露的高权限 API 过多。
- 修复建议：
  1. 废弃字符串拼接 `innerHTML` 渲染路径。
  2. 统一改用 DOM API 和 `textContent`。
  3. `escapeHtml` 补齐单引号转义。
  4. CSP 去掉 `unsafe-inline`，移除内联事件。
  5. 对所有 IPC 做调用方和参数白名单校验。
- 影响范围：
  全部渲染页面、模型配置页、各类弹窗和抽屉、所有通过 `window.api` 暴露的主进程能力。
- 证据位置：
  - `src/renderer/app.js:189-201`
  - `src/renderer/app.js:236-249`
  - `src/renderer/app.js:325-327`
  - `src/renderer/pages/page-model-config.js:50-51`
  - `src/renderer/pages/page-model-config.js:103-105`
  - `src/renderer/pages/page-model-config.js:124-126`
  - `src/renderer/pages/page-model-config.js:179-185`

### 4. 备份完整性校验公式错误，合法备份文件会被判定损坏

- 风险等级：High
- 问题描述：
  备份文件格式中 `authTag` 已存入头部，校验逻辑却再次把 `AUTH_TAG_LENGTH` 加入总长度，导致期望文件大小比真实值多 16 字节。恢复流程先调用完整性校验，因此合法备份文件会稳定恢复失败。
- 复现步骤：
  1. 通过备份功能生成一个 `.cdbenc` 文件。
  2. 立即执行恢复或校验。
  3. 系统返回“文件大小不匹配”或完整性验证失败。
- 根因分析：
  备份文件布局定义和校验公式不一致。加密数据长度等于原始数据库大小，认证标签已经位于 header 中。
- 修复建议：
  1. 把 `expectedSize` 改为 `4 + headerLength + encryptedDataLength`。
  2. 为备份文件格式建立单元测试和回归用例。
  3. 恢复前额外跑 SQLite 完整性检查。
- 影响范围：
  全部备份恢复链路、灾备演练、生产事故恢复。
- 证据位置：
  - `src/services/backup-service.ts:117-122`
  - `src/services/backup-service.ts:173-176`
  - `src/services/backup-service.ts:272-279`

### 5. 主进程 IPC 大量接受渲染层提供的任意文件路径，XSS 后可形成本地文件读取与处理链

- 风险等级：High
- 问题描述：
  多个 IPC 直接接收渲染层传入的 `filePath` 并在主进程中 `readFileSync`、校验、解包、导入或训练。当前工程已有多处 XSS 注入面，这些接口组成完整的本地文件访问链。
- 复现步骤：
  1. 先通过任一渲染层注入点执行脚本。
  2. 调用 `window.api.backup.verify('C:\\Users\\...\\secret.file')`、`window.api.cdp.verify(...)`、`window.api.update.verify(...)`。
  3. 观察返回值差异、错误信息、校验结果和解析结果。
  4. 对可识别格式继续调用导入或应用逻辑。
- 根因分析：
  主进程默认信任渲染层传参，缺少路径白名单、来源校验、调用权限分级和格式隔离。
- 修复建议：
  1. 文件选择一律由主进程 `showOpenDialog` 发起。
  2. IPC 层拒绝直接接收任意绝对路径。
  3. 对文件类型做严格魔数校验和大小限制。
  4. 高风险导入接口增加二次确认和沙箱解析。
- 影响范围：
  备份、CDP、离线升级、ML 训练导入等全部文件处理功能。
- 证据位置：
  - `src/main/index.ts:736-742`
  - `src/main/index.ts:967-969`
  - `src/main/index.ts:1124-1129`
  - `src/main/index.ts:1140-1145`
  - `src/services/backup-service.ts:249`
  - `src/services/cdp-export-service.ts:71-83`
  - `src/services/offline-update-service.ts:14-27`

### 6. 审计库保存外发请求预览，敏感业务上下文二次落盘

- 风险等级：High
- 问题描述：
  外部模型调用前，会把完整请求体序列化后截取前 500 字符保存为 `request_payload_preview`。该请求体包含任务上下文、任务摘要、ML 预测、规则结果等高价值业务信息。脱敏失败或策略放宽时，敏感数据会长期存入本地库并可被审计界面和后续导出读取。
- 复现步骤：
  1. 创建包含真实工艺数据的任务。
  2. 调用外部模型。
  3. 查询 `external_call_audits` 表或打开审计详情。
  4. 查看 `request_payload_preview` 内容。
- 根因分析：
  审计设计把“可追溯”直接实现成“保存请求内容片段”，缺少按字段最小化保存策略。
- 修复建议：
  1. 审计层只保存结构化摘要、哈希和字段统计。
  2. 对任何 payload preview 默认关闭。
  3. 需要审计留痕时，单独保存脱敏后的字段白名单。
  4. 对历史数据做迁移清理。
- 影响范围：
  外部调用审计、数据库备份、PDF 审计导出、合规检查。
- 证据位置：
  - `src/services/external-model-call-service.ts:180-199`
  - `src/repositories/audit-repository.ts:67-90`

### 7. 升级包校验形同虚设，可把任意未知文件标记为“有效升级包”

- 风险等级：High
- 问题描述：
  `verifyUpdatePackage` 对非 `.zip/.tar/.gz` 扩展名直接返回 `valid: true`。`applyUpdate` 随后会记录升级成功并复制文件到应用目录。企业验收视角下，这属于严重的升级流程欺骗和运维误导。
- 复现步骤：
  1. 选择任意大于 64 字节的普通文件。
  2. 调用更新校验。
  3. 结果显示 `valid: true`。
  4. 执行更新应用后日志状态显示 `completed`。
- 根因分析：
  校验逻辑只看扩展名和文件大小，没有签名、格式、内容、版本和来源验证。
- 修复建议：
  1. 未识别格式直接拒绝。
  2. 仅接受签名通过的标准升级包。
  3. 更新完成状态应在实际安装成功后写入。
  4. 增加回滚点和安装结果校验。
- 影响范围：
  升级流程、运维审计、问题回溯、现场交付。
- 证据位置：
  - `src/services/offline-update-service.ts:21-24`
  - `src/services/offline-update-service.ts:53-66`

## Medium

### 8. 更新类仓储接口存在批量字段写入风险，可被 IPC 传参越权修改

- 风险等级：Medium
- 问题描述：
  多个更新方法直接遍历 `Object.entries(data)` 拼接 SQL 字段，只排除极少数字段。渲染层传入额外键名即可修改超预期列。
- 复现步骤：
  1. 在渲染层调用相应 `update*` IPC。
  2. 构造包含额外字段的对象。
  3. 检查数据库对应列被一并修改。
- 根因分析：
  更新层采用动态列拼接，缺少 DTO 白名单和字段级校验。
- 修复建议：
  1. 每个更新接口建立明确字段白名单。
  2. 主进程 IPC 入参做 schema 校验。
  3. 数据层拒绝未知键名。
- 影响范围：
  审计规则、策略模板、规则中心、案例复盘及其他同类更新接口。
- 证据位置：
  - `src/repositories/audit-repository.ts:168-182`
  - `src/main/index.ts:489-490`
  - `src/main/index.ts:579-580`
  - `src/main/index.ts:603-604`

### 9. 审计 PDF 导出默认写入桌面，且包含任务标识、创建人和审计摘要

- 风险等级：Medium
- 问题描述：
  审计 PDF 默认输出到桌面，文件名直接包含任务编码，正文包含创建人、任务名、操作摘要、调用状态。共享电脑、漫游桌面、自动同步盘环境下泄露面很大。
- 复现步骤：
  1. 执行审计 PDF 导出。
  2. 打开桌面目录。
  3. 直接读取导出的 PDF 元数据和正文内容。
- 根因分析：
  导出默认路径和导出内容都按“便捷可读”设计，缺少保密场景默认保护。
- 修复建议：
  1. 默认导出到应用私有目录。
  2. 文件名去除任务编码。
  3. 增加脱敏导出模式和访问确认。
  4. 对导出动作写入更严格审计。
- 影响范围：
  审计中心、外发检查、内审与客户交付材料。
- 证据位置：
  - `src/services/audit-pdf-service.ts:63-74`
  - `src/services/audit-pdf-service.ts:87-198`

### 10. CDP 导入只做基础校验，不落库也不绑定来源，后续业务链容易产生“已导入”错觉

- 风险等级：Medium
- 问题描述：
  `importTask` 只读取、校验、解析 JSON，返回 `{ taskId: 0, payload }`。如果前端把它当成功导入处理，业务上会出现“导入成功但数据未入库”的伪完成状态。
- 复现步骤：
  1. 导入合法 `.cdp` 文件。
  2. 观察返回值中的 `taskId: 0`。
  3. 检查数据库没有新增任务。
  4. 对比 UI 提示和实际结果。
- 根因分析：
  服务层接口语义设计不完整，校验、预览、真正导入三者混在一起。
- 修复建议：
  1. 拆分为 `verify`、`preview`、`import` 三个明确接口。
  2. 真正导入时返回新任务 ID。
  3. UI 层严格区分“验证通过”和“导入完成”。
- 影响范围：
  CDP 离线流转、数据回传、业务闭环确认。
- 证据位置：
  - `src/services/cdp-export-service.ts:71-88`

## Low

### 11. 备份恢复流程缺少数据库一致性自检和磁盘容量预检查

- 风险等级：Low
- 问题描述：
  恢复前没有执行 SQLite `PRAGMA integrity_check`，也没有检测剩余磁盘空间和目标文件可写性。极端情况下会在恢复中途失败并触发人工排障。
- 复现步骤：
  1. 准备一个可解密但内部结构异常的数据库备份。
  2. 或制造目标磁盘空间紧张场景。
  3. 执行恢复。
  4. 观察恢复结果和数据库可用性。
- 根因分析：
  恢复实现只关注字节写入成功，缺少数据库级健康检查和环境前置校验。
- 修复建议：
  1. 恢复后执行 `integrity_check`。
  2. 恢复前检查磁盘空间、文件锁和权限。
  3. 失败时保留可追踪错误码。
- 影响范围：
  灾备恢复、异常恢复、运维排障。
- 证据位置：
  - `src/services/backup-service.ts:199-220`

### 12. 升级历史记录保存源文件绝对路径，泄露操作员环境信息

- 风险等级：Low
- 问题描述：
  更新日志保存 `update_file_path` 绝对路径，路径中通常包含用户名、部门盘符、共享目录结构。对内审和问题截图传播场景属于信息暴露。
- 复现步骤：
  1. 执行一次升级校验或应用。
  2. 查询更新历史。
  3. 查看保存的文件绝对路径。
- 根因分析：
  日志设计没有区分“追溯必要信息”和“环境敏感信息”。
- 修复建议：
  1. 只保存文件名、哈希和版本。
  2. 需要路径时单独做临时审计记录并限制查看权限。
- 影响范围：
  升级历史、审计截图、运维日志共享。
- 证据位置：
  - `src/services/offline-update-service.ts:45-50`
  - `src/repositories/settings-repository.ts:131-152`

## 后续建议

优先修复顺序：

1. 密钥暴露链
2. 渲染层注入链
3. 升级包处理链
4. 备份恢复链
5. 审计落盘最小化

当前报告文件可继续作为后续补充审计的基础版本使用。
