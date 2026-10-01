'use strict';

/**
 * TC64-R2 renderer/IPC contract gate. 真实 Electron 门禁见 v64-r2-diagnosis.js。
 *
 * 原门对 src/renderer/pages/ml-monitor/diagnosis-tab.js 做 vm 执行，守「渲染层按 { ok, data } 读 diag IPC」。
 * V6.8 S2-3（R18，2026-09-30 负责人裁定研究页签代码不得留到 S3-4）：异常诊断页签整段删除、diag 出口撤出 preload。
 * 升级为守：①诊断页签模块与装载入口确实不在了；②渲染层任何文件都不再调用 diag IPC；
 * ③后端三个 diag handler 保留且信封仍是 { ok, data }；④preload 不再暴露 diag，通道登记为 backend-only 例外。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function rendererSources(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'locales') rendererSources(f, out); }
    else if (/\.(js|html)$/.test(e.name)) out.push(fs.readFileSync(f, 'utf8'));
  }
  return out;
}

try {
  assert(!fs.existsSync(path.join(ROOT, 'src/renderer/pages/ml-monitor/diagnosis-tab.js')), '诊断页签模块应已删除');
  assert(!read('src/renderer/index.html').includes('ml-monitor/diagnosis-tab.js'), 'index.html 不应再装载诊断页签模块');
  const renderer = rendererSources(path.join(ROOT, 'src/renderer')).join('\n');
  assert(!/window\.api\.diag\b/.test(renderer), '渲染层不应再调用 diag IPC');
  const diagIpc = read('src/main/ipc/diag.ts');
  for (const ch of ['diag:symptoms', 'diag:run', 'diag:alignmentSuggestions']) {
    assert(diagIpc.includes(`ipcMain.handle('${ch}'`), `后端 ${ch} handler 必须保留`);
  }
  assert(/ipcOk\(/.test(diagIpc) && !/success:\s*true/.test(diagIpc), 'diag IPC 信封必须是 { ok, data }');
  const preload = read('src/main/preload.ts');
  assert(!/\bdiag:\s*\{/.test(preload) && !preload.includes("'diag:symptoms'"), 'preload 不应再暴露 diag');
  const contract = read('scripts/ipc-contract-check.js');
  for (const ch of ['diag:symptoms', 'diag:run', 'diag:alignmentSuggestions']) {
    assert(contract.includes(`channel: '${ch}'`), `${ch} 必须登记为 backend-only 例外`);
  }
  console.log('[TC64-R2] diagnosis renderer removed (R18); diag IPC envelope { ok, data } retained backend-only');
} catch (error) {
  console.error(`[TC64-R2] ${error.message}`);
  process.exit(1);
}
