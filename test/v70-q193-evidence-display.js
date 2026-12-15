'use strict';
// 合成只读血缘回执，运行真实抽屉和生产状态组件；不连接 IPC 或数据库。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
process.env.TZ = 'Asia/Shanghai';
const w = { currentPage: 'editor', currentUserInfo: { id: 1 },
  escapeHtml: s => String(s).replace(/</g, '&lt;').replace(/>/g, '&gt;') };
w.window = w;
const ctx = vm.createContext(w);
for (const file of ['locales/en.js', 'pages/evidence-drawer.js', 'pages/production-status.js']) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/renderer', file), 'utf8'), ctx);
}

const row = { id: 'target', fieldCode: 'test', timestamp: '2026-03-01 11:30:00' };
const edge = { id: '41361f31-0484-47ca-bca9-db89016b91bc', inputLineageId: 'root', outputLineageId: row.id,
  transformationType: 'mapping_correction', performedAt: '2026-03-01 21:00:00' };
const back = { target: row, roots: [], ancestors: [], transformations: [edge] };
const forward = { target: row, descendants: [], transformations: [
  { ...edge }, { ...edge, id: '95e02042-7043-452f-b04e-be0d91c063db', transformationType: 'window_aggregate' },
  { ...edge, id: '', transformationType: 'historian_nearest_sample' },
  { ...edge, id: '', transformationType: '<bad>' }],
  consumers: [{ consumerType: 'task', consumerId: 'c', createdAt: '2026-03-01 22:00:00' }] };
const ok = data => ({ ok: true, data });
const api = { ofEntity: () => ok([row]), traceBack: () => ok(back), traceForward: () => ok(forward) };
w.api = { provenance: api };
let body;
w.gwDrawer = opts => {
  const box = body = { innerHTML: opts.body };
  return { el: { querySelector: () => box }, close: opts.onClose };
};
const open = () => w.EvidenceDrawer.open({ entityType: 'task_field', entityId: '1::test' });
const cases = {
  identity() {
    const steps = w.EvidenceDrawer.buildEvidenceModel([row], back, forward).transformationSteps;
    assert.equal(steps.length, 4);
    assert.equal(steps[1].transformationType, 'window_aggregate');
  },
  status() {
    for (const key of [null, '', 'expired', 'constructor', ['QUALIFIED']]) {
      assert.match(w.productionStatusBadge(key, '合格'), /production-status-unknown">未评估</);
    }
    for (const [key, label] of Object.entries({ QUALIFIED:'合格', CONDITIONAL:'有条件', EXPERIMENTAL:'试运行', BLOCKED:'阻断' })) {
      assert.ok(w.productionStatusBadge(key).includes('>' + label + '<'));
    }
    assert.match(w.productionStatusBadge('BLOCKED', '已批准，未激活'), /已批准，未激活/);
  },
  time() {
    const fmt = w.EvidenceDrawerModel.evidenceLocalTime;
    assert.match(fmt('2026-03-01T22:00:00-03:00'), /^2026-03-02 09:00:00/);
    assert.match(fmt('2026-02-29 05:00:00', true), /时间无效/);
    assert.match(fmt(row.timestamp), /^2026-03-01 11:30:00.*时区未标明/);
  },
  async render() {
    await open();
    for (const label of ['字段映射更正', '时间窗聚合', '历史最近采样', '未登记变换', '&lt;bad&gt;', '时区未标明',
      '2026-03-02 05:00:00', '2026-03-02 06:00:00']) assert.ok(body.innerHTML.includes(label), label);
    assert.ok(!body.innerHTML.includes('<bad>'));
    w.t = k => w.__I18N_EN[k] || k;
    try {
      await open();
      assert.match(w.productionStatusBadge('EXPERIMENTAL'), /Experimental/);
      assert.match(body.innerHTML, /Nearest historian sample/);
    } finally { delete w.t; }
  },
  async failedRead() {
    try {
      w.api.provenance = { ...api, ofEntity: () => ok([]) };
      await open();
      assert.match(body.innerHTML, /暂无血缘记录/);
      for (const fn of Object.keys(api)) {
        w.api.provenance = { ...api, [fn]: () => ({ ok: false }) };
        await open();
        assert.match(body.innerHTML, /血缘加载失败/);
      }
    } finally { w.api.provenance = api; }
  },
  async stale() {
    for (const change of [() => { w.currentPage = 'other'; }, () => { w.currentUserInfo = null; }, open]) {
      let release;
      w.api.provenance = { ...api, ofEntity: () => new Promise(resolve => { release = resolve; }) };
      const pending = open();
      const old = body;
      const loading = old.innerHTML;
      w.api.provenance = api;
      await change();
      release(ok([row]));
      await pending;
      assert.equal(old.innerHTML, loading);
    }
  },
};
(async () => {
  for (const [name, run] of Object.entries(cases)) {
    try { await run(); console.log('PASS', name); }
    catch (err) { console.error('FAIL', name, err.message.slice(0, 100)); process.exitCode = 1; }
  }
})();
