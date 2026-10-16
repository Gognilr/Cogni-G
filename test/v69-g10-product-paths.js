'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '..');
const read = relative => fs.readFileSync(path.join(root, relative), 'utf8');
let passed = 0, failed = 0;
function test(name, run) {
  try { run(); passed++; console.log('PASS ' + name); }
  catch (error) { failed++; console.error('FAIL ' + name + ' ' + error.message); }
}
test('G10_LAB_REPORT_USES_RAW_DERIVATION', () => {
  const source = read('src/services/lab-report-service.ts');
  const method = (source.match(/writeToHistorian\([\s\S]*?\n  }\n}/) || [''])[0];
  assert.ok(/writeRawColumn/.test(source) && /deriveReceiptFields/.test(method), 'G10_LAB_REPORT_USES_RAW_DERIVATION: report samples must enter from frozen binding and raw values');
  assert.ok(!/INSERT OR IGNORE INTO historian_samples/.test(method), 'G10_LAB_REPORT_USES_RAW_DERIVATION: projection cannot be directly written');
});
test('G10_MAPPING_BACKFILL_USES_PERSISTENT_REBIND', () => {
  const service = read('src/services/mapping-revision-service.ts');
  const ipc = read('src/main/ipc/mapping-revision.ts');
  const preload = read('src/main/preload.ts');
  const ui = read('src/renderer/pages/data-gateway/source-onboarding-studio.js');
  assert.ok(!/backfillSelectedReceipts/.test(service + ipc + preload + ui), 'G10_MAPPING_BACKFILL_USES_PERSISTENT_REBIND: obsolete selected-receipt direct-write API remains');
  assert.ok(/sourceProfile\.publish/.test(ui) && /rebind_job_id/.test(ui), 'G10_MAPPING_BACKFILL_USES_PERSISTENT_REBIND: use publication and persistent rebind job UI');
});
test('G10_REBIND_PATH_IS_CANONICAL', () => {
  const source = read('src/services/source-profile-service.ts');
  const rebind = read('src/services/historian-rebind-service.ts');
  assert.ok(/enqueueRebindJob/.test(source) && /deriveReceiptFields/.test(rebind), 'mapping publication must queue the shared raw-derived rebind path');
});
test('G10_REPORT_UI_AND_IPC_PROCESS_SCOPE_ARE_CONNECTED', () => {
  const ui = read('src/renderer/pages/page-data-gateway.js');
  const preload = read('src/main/preload.ts');
  const ipc = read('src/main/ipc/lab-report.ts');
  assert.ok(/gwAction\('dg\.labDoWriteHistorian', filePath, templateId\)/.test(ui), '化验报告预览必须有实际可点的写入入口');
  assert.ok(/writeToHistorian\(filePath, templateId, contract, _dgProcess, token\)/.test(ui), '当前工艺必须经 preload 提交');
  assert.ok(/process_code: processCode/.test(preload), 'preload 不得丢掉工艺范围');
  const method = ipc.slice(ipc.indexOf("ipcMain.handle('labReport:writeToHistorian'"));
  assert.ok(/parseIpcInput/.test(method) && /requireImportToken/.test(method), 'IPC 必须校验原始输入和能力令牌');
  assert.ok(method.indexOf('assertProcessScope') < method.indexOf('parseLabFile'), '工艺授权必须先于读取化验文件');
});
test('G10_PROJECTION_WRITES_HAVE_SINGLE_OWNER', () => {
  const allowed = new Set(['services/seed-data.ts', 'services/observation-ingestion-service.ts', 'services/historian-raw-layer.ts']);
  const offenders = [];
  function scan(dir) {
    for (const entry of fs.readdirSync(path.join(root, 'src', dir), {withFileTypes:true})) {
      const name = path.posix.join(dir, entry.name);
      if (entry.isDirectory()) { if (name !== 'main/migrations') scan(name); continue; }
      if (!name.endsWith('.ts') || allowed.has(name)) continue;
      if (/(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|UPDATE)\s+historian_samples\b/i.test(read('src/' + name))) offenders.push(name);
    }
  }
  scan('');
  assert.deepStrictEqual(offenders, [], '产品投影写入只能由统一摄入、清贡献和冲突裁决维护；种子单列');
});
console.log(`[V69-G10] ${passed}/${passed + failed} passed`);
process.exitCode = failed ? 1 : 0;
