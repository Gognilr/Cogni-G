#!/usr/bin/env node
/**
 * ipc-reference-gen.js（P2-7 → P2-1 步骤 B 扩展）
 *
 * 从源码自动生成 IPC / ML 接口参考，供本地接口治理（不表示开放公网 API）：
 *   - preload 暴露的 window.api.<ns>.<method> → ipcRenderer.invoke 通道
 *   - src/main/ipc/*.ts 的 ipcMain.handle 通道 + 返回契约（ipc_result / raw_or_unknown）
 *   - ml/server.py 的 HTTP 端点（self.path == '/xxx'）
 *
 * P2-1 步骤 B 新增：按业务域输出 handler × preload × renderer 消费方 × 返回轨
 * （新 IpcResult / 旧裸返回）× 是否有 schema（parseIpcInput）× 是否需 Capability
 * Token 的域清单表，供人工评审（docs/交付文档/IPC接口域清单.md）。
 * 本脚本只读源码、不改任何 src/ 业务代码。
 *
 * 复用 ipc-contract-check.js 已验证的 TS AST 解析（analyzeProject 及其内部的
 * parsePreload/parseHandlers/parseRendererCalls），避免正则解析 preload 漂移，
 * 也避免重新发明 renderer→preload→handle 全链路扫描。ipc-contract-check.js 本身
 * 未被修改（test/v57-a1-ipc-dto-contract.js 复用其导出，不能动其导出形状）。
 *
 * 输出：
 *   docs/reference/ipc-ml-reference.json      （机器可读清单，原有）
 *   docs/reference/ipc-ml-reference.md        （人读参考，原有）
 *   docs/交付文档/IPC接口域清单.md              （P2-1 步骤 B 新增：域清单 + 未消费入口评审表）
 */
'use strict';

const fs = require('fs');
const path = require('path');
const ts = require('typescript');
const { parsePreload, parseHandlers, analyzeProject } = require('./ipc-contract-check.js');

const ROOT = path.join(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'docs', 'reference');
const DELIVERY_DIR = path.join(ROOT, 'docs', '交付文档');
const rel = (p) => path.relative(ROOT, p).replace(/\\/g, '/');

function listFiles(dir, predicate) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(abs, predicate));
    else if (predicate(abs)) out.push(abs);
  }
  return out.sort();
}
const listTsFiles = (dir) => listFiles(dir, (f) => f.endsWith('.ts'));

function parseMlEndpoints(source) {
  const endpoints = [];
  const re = /self\.path\s*==\s*'([^']+)'/g;
  let m;
  const seen = new Set();
  while ((m = re.exec(source)) !== null) {
    if (seen.has(m[1])) continue;
    seen.add(m[1]);
    const line = source.slice(0, m.index).split('\n').length;
    endpoints.push({ path: m[1], line });
  }
  return endpoints.sort((a, b) => a.path.localeCompare(b.path));
}

// ── 采集（原有部分：preload/handlers/ML 端点）────────────────────────────
const preloadSrc = fs.readFileSync(path.join(ROOT, 'src', 'main', 'preload.ts'), 'utf8');
const methods = parsePreload(preloadSrc);

const handlerFiles = listTsFiles(path.join(ROOT, 'src', 'main', 'ipc'));
const handlers = handlerFiles.flatMap((f) => parseHandlers(fs.readFileSync(f, 'utf8'), rel(f)));
const handlerByChannel = new Map();
for (const h of handlers) if (!handlerByChannel.has(h.channel)) handlerByChannel.set(h.channel, h);

const mlServerPath = path.join(ROOT, 'ml', 'server.py');
const mlEndpoints = fs.existsSync(mlServerPath) ? parseMlEndpoints(fs.readFileSync(mlServerPath, 'utf8')) : [];

// ── 组装 manifest（按命名空间分组，原有输出不变）──────────────────────────
const byNamespace = new Map();
for (const mth of methods) {
  if (!byNamespace.has(mth.namespace)) byNamespace.set(mth.namespace, []);
  const h = handlerByChannel.get(mth.channel);
  byNamespace.get(mth.namespace).push({
    api: mth.api,
    method: mth.method,
    channel: mth.channel,
    params: mth.params.map((p) => (p.rest ? '...' : '') + p.name + (p.optional ? '?' : '')),
    return_mode: h ? h.returnMode : 'no_handler',
    preload_at: `${mth.file}:${mth.line}`,
    handler_at: h ? `${h.file}:${h.line}` : null,
  });
}

const manifest = {
  generated_at: new Date().toISOString(),
  note: '本清单由 scripts/ipc-reference-gen.js 从源码自动生成，勿手改；用于本地接口治理，非公网 API。',
  summary: {
    namespaces: byNamespace.size,
    preload_methods: methods.length,
    handlers: handlers.length,
    ml_endpoints: mlEndpoints.length,
  },
  ipc: Object.fromEntries(
    [...byNamespace.entries()].sort((a, b) => a[0].localeCompare(b[0]))
      .map(([ns, list]) => [ns, list.sort((a, b) => a.method.localeCompare(b.method))])
  ),
  ml_endpoints: mlEndpoints,
};

// ── 输出（原有两份文件不变）────────────────────────────────────────────
fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(path.join(OUT_DIR, 'ipc-ml-reference.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');

const md = [];
md.push('# IPC / ML 接口参考（自动生成）');
md.push('');
md.push('> 由 `scripts/ipc-reference-gen.js` 从源码生成，**请勿手改**；`npm run ipc:reference` 刷新。');
md.push('> 用于本地接口治理与交接，不表示对外开放公网 API。');
md.push('');
md.push(`- 生成时间：${manifest.generated_at}`);
md.push(`- 命名空间：${manifest.summary.namespaces}　preload 方法：${manifest.summary.preload_methods}　handler：${manifest.summary.handlers}　ML 端点：${manifest.summary.ml_endpoints}`);
md.push('');
md.push('## 一、IPC 通道（window.api）');
md.push('');
md.push('`return_mode`：`ipc_result`=IpcResult<T> 契约；`raw_or_unknown`=裸值/未识别；`no_handler`=preload 有暴露但未找到对应 handler（多为后端专用或报告专用，见 ipc:contract）。');
md.push('');
for (const [ns, list] of Object.entries(manifest.ipc)) {
  md.push(`### \`${ns}.*\``);
  md.push('');
  md.push('| API | 通道 | 参数 | 返回契约 |');
  md.push('|---|---|---|---|');
  for (const m of list) {
    md.push(`| \`${m.api}\` | \`${m.channel}\` | ${m.params.length ? m.params.map((p) => '`' + p + '`').join(', ') : '—'} | ${m.return_mode} |`);
  }
  md.push('');
}
md.push('## 二、ML HTTP 端点（ml/server.py）');
md.push('');
md.push('| 端点 | 源码位置 |');
md.push('|---|---|');
for (const ep of manifest.ml_endpoints) md.push(`| \`${ep.path}\` | ml/server.py:${ep.line} |`);
md.push('');
fs.writeFileSync(path.join(OUT_DIR, 'ipc-ml-reference.md'), md.join('\n'), 'utf8');

console.log(`[ipc-reference] 命名空间 ${manifest.summary.namespaces} · preload ${manifest.summary.preload_methods} · handler ${manifest.summary.handlers} · ML 端点 ${manifest.summary.ml_endpoints}`);
console.log('[ipc-reference] 已写入 docs/reference/ipc-ml-reference.{json,md}');

// ════════════════════════════════════════════════════════════════════════
// P2-1 步骤 B：按业务域生成 handler × preload × renderer × 返回轨 × schema ×
// Capability Token 域清单表（只读分析，不改任何 src/ 代码）。
// ════════════════════════════════════════════════════════════════════════

// ── B-1：复用 ipc-contract-check 的全链路分析，拿到 preload/handlers/rendererCalls
//         以及与「npm run ipc:contract」完全一致的活口径统计（不重新发明扫描逻辑）──
const project = analyzeProject();

// ── B-2：额外的 AST 遍历，只为拿到每个 handler 回调体的完整源码文本，
//         用于判定「是否过 parseIpcInput（schema）」与「是否消费 Capability Token」。
//         ipc-contract-check.js 的 parseHandlers 只返回 returnMode，不保留 bodyText，
//         这里不改它的导出（测试依赖其导出形状），而是单独遍历一遍。──
function visit(node, cb) {
  cb(node);
  ts.forEachChild(node, (child) => visit(child, cb));
}

function parseHandlerBodies(source, relativePath) {
  const sourceFile = ts.createSourceFile(relativePath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const out = [];
  visit(sourceFile, (node) => {
    if (!ts.isCallExpression(node) || node.arguments.length < 2 || !ts.isPropertyAccessExpression(node.expression)) return;
    if (node.expression.expression.getText(sourceFile) !== 'ipcMain' || node.expression.name.text !== 'handle') return;
    const channelNode = node.arguments[0];
    const callback = node.arguments[1];
    if (!channelNode || !ts.isStringLiteralLike(channelNode)) return;
    const bodyText = callback.getText(sourceFile);

    const hasExecutePolicy = /\bexecutePolicy\s*\(/.test(bodyText);
    // parseIpcInput 直接调用（少数 handler 未走 executePolicy 但自行调用）；
    // executePolicy() 内部总是先调用 parseIpcInput（见 src/main/ipc-policy.ts），
    // 但该字面量只出现在 ipc-policy.ts 里，不会出现在调用方的 handler 回调文本中，
    // 因此走 executePolicy 的 handler 也判定为「有 schema」。
    const hasDirectParseIpcInput = /\bparseIpcInput\s*\(/.test(bodyText);
    const hasSchema = hasDirectParseIpcInput || hasExecutePolicy;

    // 直接消费守卫：consumeCapabilityOrErr(token, 'op', ...) / capabilityManager.verify|consume(token, 'op'
    const tokenOps = new Set();
    let mm;
    const reGuard1 = /consumeCapabilityOrErr\s*\([^,]+,\s*'([^']+)'/g;
    while ((mm = reGuard1.exec(bodyText)) !== null) tokenOps.add(mm[1]);
    const reGuard2 = /capabilityManager\.(?:verify|consume)\s*\([^,]+,\s*'([^']+)'/g;
    while ((mm = reGuard2.exec(bodyText)) !== null) tokenOps.add(mm[1]);

    out.push({
      channel: channelNode.text,
      hasSchema,
      hasExecutePolicy,
      tokenOps: [...tokenOps],
    });
  });
  return out;
}

const handlerBodyMeta = new Map(); // channel -> {hasSchema, hasExecutePolicy, tokenOps}
for (const f of handlerFiles) {
  const rows = parseHandlerBodies(fs.readFileSync(f, 'utf8'), rel(f));
  for (const r of rows) if (!handlerBodyMeta.has(r.channel)) handlerBodyMeta.set(r.channel, r);
}

// ── B-3：ipc-capabilities.ts 的 IPC_POLICIES（executePolicy 场景下声明式的
//         capabilityOp）与 HIGH_RISK_OPS——用正则读取常量表，不 require .ts 文件。──
const capabilitiesSrc = fs.readFileSync(path.join(ROOT, 'src', 'main', 'ipc-capabilities.ts'), 'utf8');
const policyCapabilityOpByChannel = new Map(); // channel -> capabilityOp
{
  const re = /'([a-zA-Z0-9_:.]+)':\s*\{[^}]*capabilityOp:\s*'([^']+)'/g;
  let mm;
  while ((mm = re.exec(capabilitiesSrc)) !== null) policyCapabilityOpByChannel.set(mm[1], mm[2]);
}
const highRiskOps = new Set();
{
  const block = capabilitiesSrc.match(/HIGH_RISK_OPS\s*=\s*new Set\(\[([\s\S]*?)\]\)/);
  if (block) {
    const re = /'([^']+)'/g;
    let mm;
    while ((mm = re.exec(block[1])) !== null) highRiskOps.add(mm[1]);
  }
}

/** 判定该 channel 是否需要 Capability Token：三种证据来源，命中任一即判定需要。 */
function needsCapabilityToken(channel) {
  const meta = handlerBodyMeta.get(channel);
  const evidence = [];
  if (meta && meta.tokenOps.length) evidence.push(`consume(${meta.tokenOps.join(',')})`);
  if (policyCapabilityOpByChannel.has(channel)) evidence.push(`policy(${policyCapabilityOpByChannel.get(channel)})`);
  if (meta && meta.hasExecutePolicy && policyCapabilityOpByChannel.has(channel)) evidence.push('executePolicy');
  if (highRiskOps.has(channel)) evidence.push('high_risk_op(channel-as-op)');
  return { needed: evidence.length > 0, evidence };
}

// ── B-4：preload 索引（按 channel），renderer 消费方索引（按 api）──────────
const preloadByChannel = new Map(); // channel -> [preload entries]
for (const p of project.contracts.preload) {
  if (!preloadByChannel.has(p.channel)) preloadByChannel.set(p.channel, []);
  preloadByChannel.get(p.channel).push(p);
}
const rendererByApi = new Map(); // api -> [{file, line}]
for (const c of project.contracts.rendererCalls) {
  if (!rendererByApi.has(c.api)) rendererByApi.set(c.api, []);
  rendererByApi.get(c.api).push({ file: c.file, line: c.line });
}

// ── B-5：域划分。优先用 preload 命名空间（window.api.<ns>）；没有 preload 暴露的
//         后端专用 handler（当前基线仅 1 个：task:archive）退回 channel 前缀。──
function domainOf(channel, preloadEntries) {
  if (preloadEntries && preloadEntries.length) return preloadEntries[0].api.split('.')[0];
  return channel.split(':')[0];
}

// ── B-6：union(preload 暴露的 channel, handler 注册的 channel)，逐行组装 ──────
const allChannels = new Set([...preloadByChannel.keys(), ...handlerByChannel.keys()]);
const rows = [];
for (const channel of allChannels) {
  const preloadEntries = preloadByChannel.get(channel) || [];
  const handler = handlerByChannel.get(channel) || null;
  const domain = domainOf(channel, preloadEntries);
  const apiList = preloadEntries.length ? preloadEntries.map((p) => p.api) : ['(无 preload 暴露)'];
  const consumerSet = [];
  for (const api of preloadEntries.length ? preloadEntries.map((p) => p.api) : []) {
    for (const c of rendererByApi.get(api) || []) consumerSet.push(`${c.file}:${c.line}`);
  }
  const capInfo = needsCapabilityToken(channel);
  rows.push({
    domain,
    channel,
    api: apiList.join(' / '),
    consumers: consumerSet,
    return_mode: handler ? handler.returnMode : 'no_handler',
    has_schema: handlerBodyMeta.has(channel) ? handlerBodyMeta.get(channel).hasSchema : false,
    needs_token: capInfo.needed,
    token_evidence: capInfo.evidence.join('; '),
    handler_at: handler ? `${handler.file}:${handler.line}` : null,
    preload_at: preloadEntries.length ? `${preloadEntries[0].file}:${preloadEntries[0].line}` : null,
  });
}
rows.sort((a, b) => (a.domain === b.domain ? a.channel.localeCompare(b.channel) : a.domain.localeCompare(b.domain)));

// ── B-7：对账——manifest 行数应能与 注册的 handler 对上；解释差额来源 ────────
const rowsWithHandler = rows.filter((r) => r.handler_at).length;
const rowsWithoutHandler = rows.filter((r) => !r.handler_at); // preload 暴露但找不到 handler（正常在 ipc:contract 里会报错，此处应为 0）
const channelAliasChannels = new Set((require('./ipc-contract-check.js').CHANNEL_ALIAS_ALLOWLIST || []).map((e) => e.channel));

// ── B-8：新旧双轨与 schema/token 分布统计 ──────────────────────────────────
const stats = {
  total_rows: rows.length,
  total_handlers: handlers.length,
  rows_with_handler: rowsWithHandler,
  rows_without_handler: rowsWithoutHandler.length,
  return_mode_ipc_result: rows.filter((r) => r.return_mode === 'ipc_result').length,
  return_mode_raw_or_unknown: rows.filter((r) => r.return_mode === 'raw_or_unknown').length,
  return_mode_no_handler: rows.filter((r) => r.return_mode === 'no_handler').length,
  has_schema_true: rows.filter((r) => r.has_schema).length,
  needs_token_true: rows.filter((r) => r.needs_token).length,
};

// ── B-9：「暴露未消费」入口——域分布 + 仓库内其他引用方（只做事实标注）──
const nonRendererSearchDirs = ['scripts', 'test', 'docs', 'src/main', 'src/services', 'ml']
  .map((d) => path.join(ROOT, d))
  .filter((d) => fs.existsSync(d));
const nonRendererFiles = [];
for (const d of nonRendererSearchDirs) {
  nonRendererFiles.push(...listFiles(d, (f) => /\.(js|ts|py|md)$/.test(f) && !f.endsWith(path.join('src', 'main', 'preload.ts'))));
}
// 排除 preload.ts 自身 与 handler 注册文件自身（channel 字面量在那里出现是定义，不是"外部引用"）
const excludeFiles = new Set([rel(path.join(ROOT, 'src', 'main', 'preload.ts')), ...handlerFiles.map(rel)]);

function findExternalReferences(channel) {
  const refs = [];
  const needle = `'${channel}'`;
  const needle2 = `"${channel}"`;
  for (const f of nonRendererFiles) {
    const r = rel(f);
    if (excludeFiles.has(r)) continue;
    let text;
    try { text = fs.readFileSync(f, 'utf8'); } catch { continue; }
    if (text.includes(needle) || text.includes(needle2)) {
      const idx = Math.max(text.indexOf(needle), text.indexOf(needle2));
      const line = text.slice(0, idx).split('\n').length;
      refs.push(`${r}:${line}`);
    }
  }
  return refs;
}

function classifyExternalRefs(refs) {
  if (refs.some((r) => r.startsWith('test/'))) return '测试引用';
  if (refs.some((r) => r.startsWith('scripts/'))) return '脚本/工具引用';
  if (refs.some((r) => r.startsWith('docs/'))) return '文档引用';
  if (refs.some((r) => r.startsWith('src/services/') || r.startsWith('src/main/'))) return '主进程内部调用（非 window.api 路径）';
  if (refs.length) return '其他引用';
  return '未发现仓库内其他引用（需人工核实是否为预留/规划中接口）';
}

const unconsumedWarnings = project.warnings; // 来自 analyzeProject 的 EXPOSED_API_WITHOUT_RENDERER
const unconsumedRows = unconsumedWarnings.map((w) => {
  const domain = w.api.split('.')[0];
  const refs = findExternalReferences(w.channel);
  return {
    domain,
    api: w.api,
    channel: w.channel,
    external_refs: refs,
    classification: classifyExternalRefs(refs),
  };
}).sort((a, b) => (a.domain === b.domain ? a.api.localeCompare(b.api) : a.domain.localeCompare(b.domain)));

const unconsumedByDomain = new Map();
for (const u of unconsumedRows) {
  if (!unconsumedByDomain.has(u.domain)) unconsumedByDomain.set(u.domain, []);
  unconsumedByDomain.get(u.domain).push(u);
}

// ── B-10：写域清单文档 ──────────────────────────────────────────────────
const byDomain = new Map();
for (const r of rows) {
  if (!byDomain.has(r.domain)) byDomain.set(r.domain, []);
  byDomain.get(r.domain).push(r);
}

const out = [];
out.push('# IPC 接口域清单（P2-1 步骤 B）');
out.push('');
out.push('> 由 `scripts/ipc-reference-gen.js` 从源码自动生成，**请勿手改**；`npm run ipc:reference` 刷新。');
out.push('> 本文档只读分析产出，不改任何 `src/` 业务代码、不删任何接口、不表示"可删除"结论——分类评审是独立的下一步任务。');
out.push('');
out.push(`- 生成时间：${manifest.generated_at}`);
out.push(`- 活口径基线（与 \`npm run ipc:contract\` 一致）：renderer ${project.summary.rendererMethods} methods / ${project.summary.rendererCalls} calls；preload ${project.summary.preloadMethods}；handlers ${project.summary.handlers}；backend-only exceptions ${project.summary.backendOnlyExceptions}；exposed without renderer ${project.summary.exposedWithoutRenderer}`);
out.push('');
out.push(`## 〇、对账：域清单行数 vs. ${handlers.length} 个 handler`);
out.push('');
out.push('域清单以 `preload 暴露的 channel ∪ handler 注册的 channel` 为行的并集，逐行标注返回轨/schema/token。');
out.push('');
out.push(`- 域清单总行数：**${stats.total_rows}**`);
out.push(`- 其中能匹配到 handler 的行数：**${stats.rows_with_handler}**（应等于 handler 总数 ${handlers.length}）`);
out.push(`- 无法匹配到 handler 的行数：**${stats.rows_without_handler}**（正常应为 0——若非 0，说明该 channel 只有 preload 暴露但没有注册 handler，这是 \`ipc:contract\` 的 \`PRELOAD_WITHOUT_HANDLER\` 错误项，理论上已被门禁挡住，不应出现在绿色基线里）`);
out.push(`- 差额来源说明：域清单行数按 **channel** 去重（1 channel = 1 行），而不是按 preload **method** 计（因为存在 ${channelAliasChannels.size} 个 channel-alias 例外——${[...channelAliasChannels].join('、')}——两个 method 共享同一个 handler，method 数会比 channel 数多；handler 数与 channel 数天然一一对应，故对账以 handler 数 ${handlers.length} 为准）。`);
out.push('');
out.push('## 一、新旧双轨与 schema/Capability Token 分布统计');
out.push('');
out.push(`| 维度 | 数量 | 占比（/handlers=${handlers.length}）|`);
out.push('|---|---|---|');
out.push(`| 返回轨 = \`ipc_result\`（新轨，走 ipcOk/ipcErr/executePolicy） | ${stats.return_mode_ipc_result} | ${(stats.return_mode_ipc_result / handlers.length * 100).toFixed(1)}% |`);
out.push(`| 返回轨 = \`raw_or_unknown\`（旧轨，裸返回/未识别） | ${stats.return_mode_raw_or_unknown} | ${(stats.return_mode_raw_or_unknown / handlers.length * 100).toFixed(1)}% |`);
out.push(`| 返回轨 = \`no_handler\`（preload 暴露但无对应 handler，见下方对账） | ${stats.return_mode_no_handler} | — |`);
out.push(`| 有 schema（handler 体内调用 \`parseIpcInput(\`） | ${stats.has_schema_true} | ${(stats.has_schema_true / handlers.length * 100).toFixed(1)}% |`);
out.push(`| 判定需要 Capability Token | ${stats.needs_token_true} | ${(stats.needs_token_true / handlers.length * 100).toFixed(1)}% |`);
out.push('');
out.push('> **schema 判定方法论**：handler 回调体内直接调用 `parseIpcInput(` 记为有 schema；或 handler 使用 `executePolicy(...)` 包装（`src/main/ipc-policy.ts` 内 `executePolicy` 总是先调用 `parseIpcInput` 校验入参，只是该字面量不出现在调用方文本里）也记为有 schema。除此之外的直接 `zod`/`.safeParse(` 用法未纳入统计（当前仅 2 个非 executePolicy 文件直接使用 zod，占比极小）。');
out.push('>');
out.push('> **Token 判定方法论**（三种证据来源，命中任一即判定"需要"，详见每行 `token_evidence` 列）：');
out.push('> 1. handler 体内直接调用 `consumeCapabilityOrErr(token, \'op\', …)` 或 `capabilityManager.verify/consume(token, \'op\'` ——记录被消费的 op；');
out.push('> 2. channel 在 `src/main/ipc-capabilities.ts` 的 `IPC_POLICIES` 表中声明了 `capabilityOp`（`executePolicy` 场景，声明式）；');
out.push('> 3. channel 字面量本身就是 `HIGH_RISK_OPS` 中的一个 op（少数高危 op 直接以 channel 名注册，如 `task:delete`）。');
out.push('> 这是启发式判定（正则扫描 + 静态映射），非类型级证明；个别间接封装（如二级函数内部消费 token）可能漏判，域清单表逐行给出 `token_evidence`，供人工复核。');
out.push('');
out.push('## 二、按业务域的接口清单');
out.push('');
out.push('列说明：**域** / **channel** / **preload 方法** / **渲染端消费方**（file:line，可多个/无）/ **返回轨**（`ipc_result`=新轨，`raw_or_unknown`=旧轨，`no_handler`=无对应 handler）/ **schema**（是否过 `parseIpcInput`）/ **Token**（是否需 Capability Token，见证据列）。');
out.push('');
for (const [domain, list] of [...byDomain.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
  out.push(`### \`${domain}\`（${list.length} 条）`);
  out.push('');
  out.push('| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |');
  out.push('|---|---|---|---|---|---|---|');
  for (const r of list) {
    const consumers = r.consumers.length ? r.consumers.slice(0, 6).join('<br>') + (r.consumers.length > 6 ? `<br>…共 ${r.consumers.length} 处` : '') : r.preload_at === null ? '—（仅主进程，无页面调用口）' : '—（无渲染端消费，见「三、未消费入口」）';
    out.push(`| \`${r.channel}\` | ${r.api === '(无 preload 暴露)' ? '—' : r.api.split(' / ').map((a) => '`' + a + '`').join(' / ')} | ${consumers} | ${r.return_mode} | ${r.has_schema ? '✓' : '—'} | ${r.needs_token ? '✓' : '—'} | ${r.token_evidence || '—'} |`);
  }
  out.push('');
}
out.push(`## 三、${unconsumedRows.length} 个「preload 暴露但渲染端不消费」入口（评审专用，仅事实标注，不作删除结论）`);
out.push('');
out.push('来自 `ipc-contract-check.js` 的 `EXPOSED_API_WITHOUT_RENDERER` 警告（report-only，不影响 `ipc:contract` PASS）。');
out.push('下表按域列出，并在仓库内 `scripts/ test/ docs/ src/main/ src/services/ ml/`（排除 preload.ts 与 handler 注册文件自身）搜索该 channel 字面量的其他引用，作为「谁在用」的事实线索。');
out.push('**分类仅描述"在哪类文件中找到引用"，不代表可删除评估；"未发现仓库内其他引用"也不意味着应删除**（可能是预留接口/规划中功能/仅供未来 CDP 网关或外部集成调用），需人工逐条核实。');
out.push('');
out.push(`- 未消费入口总数：**${unconsumedRows.length}**（与 \`ipc:contract\` 活口径一致：${project.summary.exposedWithoutRenderer}）`);
out.push('- 域分布：');
for (const [domain, list] of [...unconsumedByDomain.entries()].sort((a, b) => b[1].length - a[1].length)) {
  out.push(`  - \`${domain}\`：${list.length} 条`);
}
out.push('');
out.push('| 域 | API | channel | 分类 | 仓库内其他引用 |');
out.push('|---|---|---|---|---|');
for (const u of unconsumedRows) {
  const refsText = u.external_refs.length ? u.external_refs.slice(0, 5).join('<br>') + (u.external_refs.length > 5 ? `<br>…共 ${u.external_refs.length} 处` : '') : '—';
  out.push(`| \`${u.domain}\` | \`${u.api}\` | \`${u.channel}\` | ${u.classification} | ${refsText} |`);
}
out.push('');

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(path.join(OUT_DIR, 'ipc-domain-inventory.md'), out.join('\n'), 'utf8');

console.log(`[ipc-reference] 域清单：${byDomain.size} 域 · ${rows.length} 行 · 新轨 ${stats.return_mode_ipc_result} / 旧轨 ${stats.return_mode_raw_or_unknown} / 无 handler ${stats.return_mode_no_handler} · schema ${stats.has_schema_true} · token ${stats.needs_token_true}`);
console.log(`[ipc-reference] 未消费入口：${unconsumedRows.length}（域分布见文档）`);
console.log('[ipc-reference] 已写入 docs/reference/ipc-domain-inventory.md');
