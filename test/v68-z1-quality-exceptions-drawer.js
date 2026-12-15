'use strict';
/**
 * V6.8 Z1 D1 装机实测（2026-09-29，负责人要求顺带修）：「处理质量例外」抽屉。
 *
 * 缺陷：① 服务端只按时间倒序截前 N 条——未处理例外一多，早先的阻断级例外被截掉、界面看不见，
 *          训练准入等级永远降不下来；
 *       ② 抽屉无全选、无严重度筛选——要降等级只需处理阻断 / 严重，却得在上百条提示 / 轻微里逐条找着勾。
 *
 * 守：① 截断时阻断 / 严重一定在前（真库查询，回退排序即红在「阻断级被截掉」）；
 *     ② 严重度筛选在服务端生效；③ 抽屉只有一份实现、默认筛选 = 阻断 + 严重、全选 / 逐行勾选有动作、装载顺序正确。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const ROOT = path.resolve(__dirname, '..');
const { listQualityEvents } = require(path.join(ROOT, 'dist', 'services', 'data-quality-event-service'));

let passed = 0;
const check = (name, fn) => { fn(); passed += 1; console.log(`  ✓ ${name}`); };

function database() {
  const db = new Database(':memory:');
  // Q-125：真实查询按 v047 生产批次左联。保留该表的必填列与唯一约束，提示事件仍不绑定批次。
  db.exec(`CREATE TABLE production_batches (
    id TEXT PRIMARY KEY, process_code TEXT NOT NULL, batch_type TEXT NOT NULL, batch_no TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`);
  const batch = db.prepare(`INSERT INTO production_batches(id,process_code,batch_type,batch_no,status,created_at,updated_at)
    VALUES (?,?,'process',?,'confirmed','2026-06-01T00:00:00Z','2026-06-01T00:00:00Z')`);
  batch.run('qa-b1','qa-p1','QA-001');
  batch.run('qa-b2','qa-p2','QA-002');
  db.exec(`CREATE TABLE data_quality_events (
    id TEXT PRIMARY KEY, assessment_id TEXT, batch_id TEXT, field_code TEXT,
    event_type TEXT NOT NULL, severity TEXT NOT NULL, message TEXT NOT NULL,
    resolved INTEGER NOT NULL DEFAULT 0, resolved_by TEXT, resolved_at TEXT,
    created_at TEXT NOT NULL)`);
  const ins = db.prepare(`INSERT INTO data_quality_events (id, field_code, event_type, severity, message, created_at)
    VALUES (?, ?, ?, ?, ?, ?)`);
  // 较早的阻断 / 严重各一条，之后 210 条较新的「提示」
  ins.run('crit-old', 'fcc_rxn_temp', 'range_hard_violation', 'critical', '越物理极值', '2026-06-01T00:00:00Z');
  ins.run('major-old', 'fcc_cat_to_oil', 'detector_mad_outlier', 'major', 'MAD 突跳', '2026-06-01T00:00:01Z');
  const bind = db.prepare('UPDATE data_quality_events SET batch_id=? WHERE id=?');
  bind.run('qa-b1','crit-old');
  bind.run('qa-b2','major-old');
  for (let i = 0; i < 210; i += 1) {
    ins.run(`info-${i}`, 'fcc_energy_steam_amount', 'calibration_unregistered', 'info', '仪表校准状态未登记',
      new Date(Date.UTC(2026, 8, 1, 0, 0, i)).toISOString());
  }
  return db;
}

check('截断到 200 条时，较早的阻断 / 严重例外仍在最前（不被新的提示挤掉）', () => {
  const db = database();
  const rows = listQualityEvents(db, { resolved: false, limit: 200 });
  assert.strictEqual(rows.length, 200);
  const ids = rows.map(r => r.id);
  assert(ids.includes('crit-old'), '阻断级例外被截掉了——界面看不见，等级永远降不下来');
  assert.deepStrictEqual(ids.slice(0, 2), ['crit-old', 'major-old'], '须按严重度优先排序');
  db.close();
});

check('严重度筛选在服务端生效：只要阻断 + 严重时不混入提示', () => {
  const db = database();
  const rows = listQualityEvents(db, { resolved: false, severities: ['critical', 'major'], limit: 200 });
  assert.deepStrictEqual(rows.map(r => r.id).sort(), ['crit-old', 'major-old']);
  assert.deepStrictEqual(rows.map(r => [r.batch_no,r.process_code]), [['QA-001','qa-p1'],['QA-002','qa-p2']]);
  assert.deepStrictEqual(listQualityEvents(db,{processCode:'qa-p1'}).map(r=>r.id),['crit-old']);
  assert.deepStrictEqual(listQualityEvents(db,{batchIds:['qa-b2']}).map(r=>r.id),['major-old']);
  assert.deepStrictEqual(listQualityEvents(db,{batchIds:[]}),[],'空回执范围不能退回全库');
  db.close();
});

const drawer = fs.readFileSync(path.join(ROOT, 'src/renderer/pages/data-gateway/quality-exceptions-drawer.js'), 'utf8');
const page = fs.readFileSync(path.join(ROOT, 'src/renderer/pages/page-data-gateway.js'), 'utf8');
const index = fs.readFileSync(path.join(ROOT, 'src/renderer/index.html'), 'utf8');

check('抽屉只有一份实现，且新脚本先于主页面装载（否则主页面的旧定义会覆盖它）', () => {
  assert(!/window\.dgQOpenResolve\s*=/.test(page) && !/window\.dgQResolveConfirm\s*=/.test(page), 'page-data-gateway.js 仍保留旧实现');
  assert(/window\.dgQOpenResolve\s*=/.test(drawer) && /window\.dgQResolveConfirm\s*=/.test(drawer));
  const at = index.indexOf('pages/data-gateway/quality-exceptions-drawer.js');
  assert(at > 0 && at < index.indexOf('pages/page-data-gateway.js'), 'index.html 未在主页面之前装载新抽屉脚本');
});

check('默认筛选 = 阻断 + 严重，并把它传给服务端；全选 / 逐行勾选 / 筛选切换均有动作', () => {
  assert(/var _dgqFilter = 'blocking';/.test(drawer), '默认筛选不是「阻断 + 严重」');
  assert(/key: 'blocking'[^}]*severities: \['critical', 'major'\]/.test(drawer));
  assert(/query\.severities = def\.severities/.test(drawer), '筛选没有传给服务端（前端截取仍会漏掉被截断的行）');
  for (const action of ['dg.qResolveFilter', 'dg.qResolveToggleAll', 'dg.qResolveRowToggle']) {
    assert(drawer.includes(`gwAction.on('change', '${action}')`), `渲染里缺少 ${action}`);
    assert(new RegExp(`'${action.replace('.', '\\.')}':\\s*function`).test(drawer), `未注册 ${action}`);
  }
  assert(/id="dgQSelectAll"/.test(drawer), '缺少表头全选');
});

console.log(`v68-z1-quality-exceptions-drawer: ${passed}/4 passed`);
if (passed !== 4) process.exit(1);
