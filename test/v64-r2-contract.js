'use strict';

/** TC64-R2 renderer/IPC contract gate. 真实 Electron 门禁见 v64-r2-diagnosis.js。 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SOURCE_PATH = path.join(__dirname, '..', 'src', 'renderer', 'pages', 'ml-monitor', 'diagnosis-tab.js');

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function loadSymptoms(source) {
  const panel = { innerHTML: '<div class="loading">loading</div>' };
  const context = {
    window: { api: { diag: { symptoms: async () => ({ ok: true, data: { causal: [{ name: '温度异常' }], temperature: [], pressure: [], quality: [] } }) } } },
    document: { getElementById: (id) => id === 'diagSymptomPanel' ? panel : null },
    t: (text) => text,
    escapeHtml: (text) => String(text),
    gwPanel: () => '',
    icon: () => '',
    gwAction: Object.assign(() => '', { on: () => '' }),
    showModal: () => {},
    console,
  };
  vm.runInNewContext(source, context, { filename: SOURCE_PATH });
  await context.mlDiagLoadSymptoms();
  return panel.innerHTML;
}

async function main() {
  const source = fs.readFileSync(SOURCE_PATH, 'utf8');
  const rendered = await loadSymptoms(source);
  assert(!rendered.includes('症状清单加载失败'), `ipcOk {ok,data} 仍进入症状失败分支：${rendered}`);
  assert(!/!res\s*\|\|\s*!res\.success/.test(source), 'R2 源码仍保留症状/诊断 success 字段错配');
  assert((source.match(/!res\s*\|\|\s*!res\.ok/g) || []).length >= 3,
    'R2 应保留症状、对齐建议、诊断结果三处 ok 判定');

  const reverted = source.replace(/!res\s*\|\|\s*!res\.ok/g, '!res || !res.success');
  const revertedRendered = await loadSymptoms(reverted);
  assert(revertedRendered.includes('症状清单加载失败'), '恢复 success 后反例未转红，R2 门禁未锁住回归');
  console.log(JSON.stringify({ ok: true, mutationRed: true }));
}

main().catch((error) => {
  console.error(`[TC64-R2-CONTRACT] ${error.stack || error}`);
  process.exitCode = 1;
});
