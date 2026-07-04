'use strict';
/**
 * build-needle-coke-demo-pack.js — O6 针状焦演示工艺包生成器
 *
 * 把「出厂已 seed 的 needle_coke 工艺 + G4/G5 演示经济/放大种子」经 exportDemoPack 导出为
 * resources/industry-packs/needle-coke-demo.cgpack（含 D2 economics/scaleup 段，结构性排除价格）。
 *
 * 运行：先 `npm run build`，再 `npx electron scripts/build-needle-coke-demo-pack.js`。
 * 在临时 userData 里全新初始化一个库（触发完整 seed 链），导出后落盘、退出。
 */
const { app } = require('electron');
const os = require('os');
const path = require('path');
const fs = require('fs');

app.whenReady().then(async () => {
  const R = path.join(__dirname, '..');
  const tmp = path.join(os.tmpdir(), 'gzt_demo_pack_' + Date.now());
  fs.mkdirSync(tmp, { recursive: true });
  try { app.setPath('userData', tmp); } catch (_) { /* noop */ }

  const dbMod = require(path.join(R, 'dist/main/database'));
  const { exportDemoPack, serializePack } = require(path.join(R, 'dist/services/industry-pack-service'));

  dbMod.initDatabase(path.join(tmp, 'gen.db'));
  const db = dbMod.getDatabase();

  const pack = exportDemoPack(db);
  const text = serializePack(pack);
  const outDir = path.join(R, 'resources', 'industry-packs');
  fs.mkdirSync(outDir, { recursive: true });
  const outFile = path.join(outDir, 'needle-coke-demo.cgpack');
  fs.writeFileSync(outFile, text, 'utf-8');

  const p = pack.payload;
  const econ = p.economics || {};
  console.log('[demo-pack] written', outFile);
  console.log('[demo-pack] nodes=%d edges=%d dict=%d rules=%d limits=%d',
    (p.graph_nodes || []).length, (p.graph_edges || []).length, (p.field_dictionary || []).length,
    (p.constraint_rules || []).length, (p.industrial_limits || []).length);
  console.log('[demo-pack] econ.items=%d carbon=%d links=%d scaleup.levels=%d',
    (econ.items || []).length, (econ.carbon_factors || []).length, (econ.field_links || []).length,
    (p.scaleup_template && p.scaleup_template.levels || []).length);
  console.log('[demo-pack] PRICE_LEAK=%s', /econ_price|price_book|unit_price/.test(text));

  app.exit(0);
});
