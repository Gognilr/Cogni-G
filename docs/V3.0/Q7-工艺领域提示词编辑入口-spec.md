# Q7 施工 spec — 工艺领域提示词（prompt_domain_block）查看/编辑入口

> 由 Opus 产出，交 Sonnet 4.6 执行。低风险、自包含、有现成范式。**动手前先读 CLAUDE.md 永久规则**（尤其 #5 escapeHtml、#9 i18n 延迟、#10 完工跑测试、IPC 写鉴权）。

## 0. 背景与定位（不要改错层）

提示词是**分层**的，本任务只动【领域块】这一层，**不要碰骨架模板**：

| 层 | 内容 | 存储 | 本任务 |
|----|------|------|--------|
| 骨架模板 | 角色/分析步骤/输出格式 | `prompt_template_repository`（按任务类型，全局，带版本） | ❌ 不动 |
| **领域知识块** `prompt_domain_block` | "本装置为针状焦延迟焦化…核心质量目标是真密度/CTE…" | `process_defs.prompt_domain_block`（按工艺 process_code） | ✅ 本任务 |

渲染拼接点：`src/services/prompt-rendering-service.ts:90`（`domainBlock ? \`${domainBlock}\n\n${baseText}\` : baseText`），按工艺解析见同文件 `_resolveDomainBlock`（读 `process_defs.prompt_domain_block`）。内置针状焦包自带一段（`industry-pack-service.ts:1018` 的 `BUILTIN_NEEDLE_COKE_PACK.process_defs[].prompt_domain_block`）。

**目标**：管理员能按工艺查看并编辑 `prompt_domain_block`，让预制包导入的领域提示词从"看不见改不了"变成"可查可调"。导入新工艺包时该块随包写入（已实现，不动）。

## 1. 后端

### 1.1 读取 IPC
新增 `prompt:getProcessDomainBlock(processCode)`：
- 读 `SELECT process_code, process_name, prompt_domain_block FROM process_defs ORDER BY sort_order, process_code`（返回全部工艺，前端做下拉），或按单个 processCode 返回。建议**返回全列表**（前端一次拿到所有工艺 + 各自 domain block），减少往返。
- 放在 `src/main/ipc/` 既有提示词/工艺相关 handler 文件里（找 `graph:listProcesses` 或 prompt 相关 register 函数所在文件，就近落）。
- 返回用 `ipcOk(...)`。

### 1.2 写入 IPC
新增 `prompt:setProcessDomainBlock(processCode, text)`：
- `UPDATE process_defs SET prompt_domain_block = ?, updated_at = ? WHERE process_code = ?`；processCode 不存在 → `ipcErr(NOT_FOUND)`。
- text 允许空串（清空领域块 → 渲染时回退无领域块，合法）。对 text 做长度上限保护（如 ≤ 8000 字符，超出 `ipcErr(INVALID_PARAM)`）。
- **鉴权**：本页仅管理员可达（见 2.3），IPC 侧加 `ctx.requireAdmin?.()`（参照同文件其他 admin-only handler 的写法）。**不需要 Capability Token**（非破坏性、非 graph/dict 写，仅 prompt 文本调优）；但**要写审计日志** `auditRepository.writeAuditLog({ action_code: 'PROMPT_DOMAIN_BLOCK_UPDATED', action_target_type:'process', action_target_id:0, operator_name:..., detail_json: JSON.stringify({ process_code, len: text.length }) })`。
- 仓储方法可直接在 handler 里 `getDatabase()` 写，或加到承载 process_defs 的 repository（若无则就近 inline，参照 industry-pack-service 的 `getProcessDomainBlock`）。

### 1.3 preload
`src/main/preload.ts` 在 prompt 命名空间（或新建 `window.api.prompt.*`，若已存在 prompt 模板相关则复用该命名空间）加：
```ts
getProcessDomainBlock: () => ipcRenderer.invoke('prompt:getProcessDomainBlock'),
setProcessDomainBlock: (processCode: string, text: string) => ipcRenderer.invoke('prompt:setProcessDomainBlock', processCode, text),
```

## 2. 前端

### 2.1 落点
推荐放 **提示词中心 `page-prompt-center.js`**（`pageTitles['page-prompt-center']='提示词中心'` 已注册，副标题"提示词模板 · 版本管理 · Diff 对比"）：在该页加一个「工艺领域提示词」区块/Tab。理由：与骨架模板同属 prompt 配置，集中管理；该页已是 admin-only。
> 备选：工艺组态中心（`page-process-graph.js`，已有工艺选择器）。二选一，**先确认 page-prompt-center 现有结构**再决定，不要硬塞。

### 2.2 交互
- 工艺下拉（`getProcessDomainBlock` 返回的工艺列表，显示 `process_name`）。
- 选中工艺 → `<textarea>` 显示其 `prompt_domain_block`（**`escapeHtml` 后填入 value**，规则 #5）。
- 「保存」按钮 → `setProcessDomainBlock(code, textarea.value)` → toast 成功/失败 → 重载。
- 旁边给一句只读说明：该段会拼在大模型提示词最前、按工艺生效（纯中文明文即可）。
- 可选：「恢复为工艺包默认」——仅当能拿到包内默认值时做（`BUILTIN_*`/已导入包的原始值），**拿不到就不做这个按钮**，别臆造默认。

### 2.3 角色/鉴权
- `page-prompt-center` 不在 `OPERATOR_VISIBLE_PAGES` → 操作员本就进不来，无需额外前端闸；写操作安全边界由 1.2 的 `requireAdmin` 兜底。

### 2.4 i18n（规则 #9）
新文案一律 `t()` 包裹（沿用 page-prompt-center 既有 t() 模式），完工后在 CLAUDE.md「待 i18n 追踪表」登记文件名 + 粗略条数，**不内联补 en.js**。注意：若在 `forEach(function(t){...})` 等遮蔽作用域内写翻译，必须用 `window.t()`。

## 3. 验收
1. tsc 零错误。
2. `npx electron test/run-tests.js` **全绿**（当前基线 427/0/3，3 跳过=ml_server 离线）。完工前必跑。
3. 选针状焦工艺 → textarea 显示 `industry-pack-service.ts:1018` 那段「本装置为针状焦延迟焦化…」；改一句保存 → 重进仍在；该工艺任务发起分析时，外发提示词最前出现修改后的领域块（可用现有上下文预览/外发核验链路验证）。
4. 清空领域块保存 → 渲染回退无领域块、不报错。
5. 审计日志出现 `PROMPT_DOMAIN_BLOCK_UPDATED`。
6. 操作员访问 `page-prompt-center` 被角色闸拦截（沿用现状，无回归）。

## 4. 不要做
- 不动骨架模板 / prompt_template_repository / 版本管理。
- 不引入框架（Vanilla JS）。
- 不内联补 en.js（走批量补译）。
- 不把领域块塞进 .cgpack 之外的新表——它已在 process_defs，单一事实来源。
