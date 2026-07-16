#!/usr/bin/env node
/**
 * ipc-reference-gen.js（P2-7）
 *
 * 从源码自动生成 IPC / ML 接口参考，供本地接口治理（不表示开放公网 API）：
 *   - preload 暴露的 window.api.<ns>.<method> → ipcRenderer.invoke 通道
 *   - src/main/ipc/*.ts 的 ipcMain.handle 通道 + 返回契约（ipc_result / raw_or_unknown）
 *   - ml/server.py 的 HTTP 端点（self.path == '/xxx'）
 *
 * 复用 ipc-contract-check.js 已验证的 TS AST 解析（parsePreload/parseHandlers），
 * 避免正则解析 preload 漂移。输出：
 *   docs/reference/ipc-ml-reference.json  （机器可读清单）
 *   docs/reference/ipc-ml-reference.md    （人读参考）
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { parsePreload, parseHandlers } = require('./ipc-contract-check.js');

const ROOT = path.join(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'docs', 'reference');
const rel = (p) => path.relative(ROOT, p).replace(/\\/g, '/');

function listTsFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listTsFiles(abs));
    else if (abs.endsWith('.ts')) out.push(abs);
  }
  return out.sort();
}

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

// ── 采集 ──────────────────────────────────────────────────────────────
const preloadSrc = fs.readFileSync(path.join(ROOT, 'src', 'main', 'preload.ts'), 'utf8');
const methods = parsePreload(preloadSrc);

const handlerFiles = listTsFiles(path.join(ROOT, 'src', 'main', 'ipc'));
const handlers = handlerFiles.flatMap((f) => parseHandlers(fs.readFileSync(f, 'utf8'), rel(f)));
const handlerByChannel = new Map();
for (const h of handlers) if (!handlerByChannel.has(h.channel)) handlerByChannel.set(h.channel, h);

const mlServerPath = path.join(ROOT, 'ml', 'server.py');
const mlEndpoints = fs.existsSync(mlServerPath) ? parseMlEndpoints(fs.readFileSync(mlServerPath, 'utf8')) : [];

// ── 组装 manifest（按命名空间分组）────────────────────────────────────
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

// ── 输出 ──────────────────────────────────────────────────────────────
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
