'use strict';

/**
 * V6.8 S3-6（复审 F11）：文件建任务默认取末段稳态时段。
 *
 * ① 选窗纯函数：末段稳态 → 选中能判稳的最长一档；末段漂移 / 台阶 → 退回整份文件（NO_TAIL_STEADY）；
 *    不足 4 小时 → FILE_TOO_SHORT；没有关键字段 → NO_STEADY_KEYS；某关键字段窗内点数不足 10 → 不判稳。
 * ② 交接：末段稳态时任务值 = 所选时段的时间加权均值（不是整份文件的均值），证据窗 / 快照 / 定位与所选时段一致；
 *    whole_file 用整份文件；evidence_window_source 仍是 file_import_range；不写 steady_state_windows。
 * ③ 预览只读（库内零写入）；幂等回放仍返回原任务、证据窗不变。
 * ④ 建任务卡（vm 沙盘加载真实面板）：显示时段、提示与趋势条；切换后重新预览、提交带 window_mode；
 *    受控事实回执不预览、不显示时段。
 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
const HOUR = 3_600_000;
const T0 = Date.parse('2026-09-01T00:00:00');
const iso = ms => { const d=new Date(ms); const pad=n=>String(n).padStart(2,'0'); return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };

let passed = 0;
let failed = 0;
async function test(name, run) {
  try { await run(); passed++; console.log('  ✓ ' + name); }
  catch (error) { failed++; console.error('  ✗ ' + name + '\n    ' + (error && error.stack || error)); }
}

/** 确定性噪声（LCG），幅度 ±0.3：真实仪表噪声的量级，又不至于被判成变点。 */
function noise(seed) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296 - 0.5) * 0.6;
}
/** hours 小时、每 stepMin 分钟一点，值 = level(第几小时) + 噪声。 */
function series(hours, level, seed, stepMin = 5) {
  const r = noise(seed);
  const out = [];
  for (let i = 0; i * stepMin <= hours * 60; i++) {
    const t = T0 + i * stepMin * 60_000;
    out.push({ t, at: iso(t), v: level(i * stepMin / 60) + r() });
  }
  return out;
}
// V7 Q-077：每点占相邻半区间，端点仅占一侧；独立于产品的逐段梯形积分。
function timeMean(list) {
  const last = list.length - 1;
  assert.ok(last > 0);
  const integral = list.reduce((area, p, i) => {
    if (i) assert.ok(p.t > list[i - 1].t);
    const left = i ? list[i - 1].t : p.t;
    const right = i < last ? list[i + 1].t : p.t;
    return area + p.v * ((right - left) / 2);
  }, 0);
  return integral / (list[last].t - list[0].t);
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v68-s3-6-'));
  let database;
  const originalRuntimeMode = process.env.COGNIG_RUNTIME_MODE;
  try {
    const win = require(path.join(root, 'dist', 'services', 'file-evidence-window'));
    const keys = ['k1', 'k2'];

    // ── ① 选窗纯函数 ───────────────────────────────────────────────────────
    await test('① 末段稳态 → 选中最短可用档（4 小时），起止落在所选时段', () => {
      const s = { k1: series(12, h => (h < 4 ? 100 : 120), 1), k2: series(12, h => (h < 4 ? 50 : 55), 2), x: series(12, h => h, 3) };
      const sel = win.selectEvidenceWindow(s, keys);
      assert.deepStrictEqual({ kind: sel.kind, reason: sel.reason, hours: sel.hours, start: sel.start, end: sel.end },
        { kind: 'tail_steady', reason: 'TAIL_STEADY', hours: 4, start: iso(T0 + 8 * HOUR), end: iso(T0 + 12 * HOUR) });
      assert.deepStrictEqual(sel.key_fields, keys);
      assert.ok(sel.hint.includes('末段'), '提示必须说明取的是末段稳态时段');
    });
    await test('① 台阶结束后选择最短可用档（4 小时）', () => {
      // 种子 40：种子 4 的纯噪声段会让 PELT 报 1 个假变点（判稳器自身的误报，非选窗问题），此处验证新方案「取最短可用档」
      const s = { k1: series(12, h => (h < 6 ? 100 : 120), 40), k2: series(12, () => 50, 41) };
      const sel = win.selectEvidenceWindow(s, keys);
      assert.strictEqual(sel.kind, 'tail_steady');
      assert.strictEqual(sel.hours, 4);
      assert.strictEqual(sel.start, iso(T0 + 8 * HOUR));
    });
    await test('① 末段漂移 → 整份文件，原因 NO_TAIL_STEADY', () => {
      const sel = win.selectEvidenceWindow({ k1: series(12, h => 100 + 2 * h, 6), k2: series(12, () => 50, 7) }, keys);
      assert.deepStrictEqual({ kind: sel.kind, reason: sel.reason, start: sel.start, end: sel.end },
        { kind: 'whole_file', reason: 'NO_TAIL_STEADY', start: iso(T0), end: iso(T0 + 12 * HOUR) });
    });
    await test('① 末段台阶（最后 3 小时跳变）→ 整份文件，原因 NO_TAIL_STEADY', () => {
      const sel = win.selectEvidenceWindow({ k1: series(12, h => (h < 9 ? 100 : 120), 8), k2: series(12, () => 50, 9) }, keys);
      assert.strictEqual(sel.kind, 'whole_file');
      assert.strictEqual(sel.reason, 'NO_TAIL_STEADY');
    });
    await test('① 文件不足 4 小时 → FILE_TOO_SHORT', () => {
      const sel = win.selectEvidenceWindow({ k1: series(3, () => 100, 10), k2: series(3, () => 50, 11) }, keys);
      assert.deepStrictEqual({ kind: sel.kind, reason: sel.reason }, { kind: 'whole_file', reason: 'FILE_TOO_SHORT' });
    });
    await test('① 没有关键字段 → NO_STEADY_KEYS（含「关键字段在文件里没有样本」）', () => {
      const s = { k1: series(12, () => 100, 12) };
      assert.strictEqual(win.selectEvidenceWindow(s, []).reason, 'NO_STEADY_KEYS');
      assert.strictEqual(win.selectEvidenceWindow(s, ['not_in_file']).reason, 'NO_STEADY_KEYS');
    });
    await test('① 关键字段窗内点数不足 10 → 不得判稳（每小时一点，8 小时只有 9 点）', () => {
      const s = { k1: series(12, () => 100, 13), k2: series(12, () => 50, 14, 60) };
      const sel = win.selectEvidenceWindow(s, keys);
      assert.strictEqual(sel.kind, 'whole_file', '稀疏字段不能撑起稳态判定');
      assert.strictEqual(sel.reason, 'KEY_FIELDS_SPARSE', '原因是数据太稀，不得说成工况变化（独立复核 F5）');
      assert.ok(/数据点太少/.test(sel.hint));
    });
    await test('① 大文件（22 万点，超过 V8 展开参数上限）不得抛错，仍选出末段稳态（复核 R1）', () => {
      const s = {};
      for (let i = 0; i < 22; i++) {
        const code = i < 2 ? `k${i + 1}` : `big_${i}`;
        s[code] = series(7 * 24, h => (h < 24 ? 100 : 120), 100 + i, 1);   // 1 分钟一点 × 7 天 ≈ 1 万点/字段
      }
      const total = Object.values(s).reduce((n, list) => n + list.length, 0);
      assert.ok(total > 200_000, `夹具点数不足：${total}`);
      const sel = win.selectEvidenceWindow(s, keys);
      assert.strictEqual(sel.kind, 'tail_steady');
      assert.strictEqual(sel.hours, 4);
    });
    await test('① 密集采样（10 个关键字段 × 1 秒一点 × 12 小时）选窗不得阻塞主进程：< 5 秒且仍选出末段稳态（独立复核 F1）', () => {
      const s = {};
      const keys10 = [];
      for (let i = 0; i < 10; i++) {
        const code = `dense_k${i}`;
        keys10.push(code);
        const r = noise(200 + i);
        const list = new Array(12 * 3600 + 1);
        for (let k = 0; k <= 12 * 3600; k++) { const t = T0 + k * 1000; list[k] = { t, at: '', v: 100 + i + r() }; }
        s[code] = list;
      }
      for (const code of keys10) { const list = s[code]; list[0].at = iso(list[0].t); list[list.length - 1].at = iso(list[list.length - 1].t); }
      const started = Date.now();
      const sel = win.selectEvidenceWindow(s, keys10);
      const elapsed = Date.now() - started;
      assert.ok(elapsed < 5000, `选窗耗时 ${elapsed} ms（修复前实测约 32 秒）`);
      assert.strictEqual(sel.kind, 'tail_steady');
      assert.strictEqual(sel.hours, 4);
    });
    await test('① 密集尾窗：同桶反向平台不能被均值抹平，分页和原序列一致', () => {
      const { DenseLevelMoments } = require(path.join(root, 'dist', 'services', 'steady-state-detector'));
      for (const n of [599, 600, 601, 1201]) for (const stepped of [false, true]) {
        const start = { t: T0, at: iso(T0), v: 10 };
        const tail = Array.from({ length: n }, (_, i) => {
          const t = i < n - 6 ? T0 + 4 * HOUR + 1000 * Math.floor(i * 14280 / (n - 6))
            : T0 + 8 * HOUR - (n - 1 - i) * 1000;
          return { t, at: iso(t), v: stepped && i >= n - 6 ? (i < n - 3 ? 20 : 0) : 10 };
        });
        const expected = stepped ? 'NO_TAIL_STEADY' : 'TAIL_STEADY';
        const direct = win.selectEvidenceWindow({ x: [start, ...tail] }, ['x']);
        assert.strictEqual(direct.reason, expected);
        const end = tail[n - 1], sums = Array(600).fill(0), counts = Array(600).fill(0);
        const moments = new DenseLevelMoments();
        for (const p of tail) {
          const b = Math.min(599, Math.floor((p.t - T0 - 4 * HOUR) / 24000));
          sums[b] += p.v; counts[b]++; moments.add(p.v);
        }
        assert.strictEqual(sums[599], 60);
        const candidate = { hours: 4, rawCounts: { x: n }, rawValues: { x: n > 600 ? [] : tail.map(p => p.v) },
          bucketSums: { x: sums }, bucketCounts: { x: counts }, minPoint: tail[0], maxPoint: end,
          denseMoments: new Map([['x', moments]]) };
        const args = { mode: 'auto', fileStart: start, fileEnd: end, fields: [{ fieldCode: 'x', lastT: end.t, lastAt: end.at }],
          steadyKeyFields: ['x'], candidates: [candidate] };
        let calls = 0;
        const paged = win.selectEvidenceWindowFromSummaries({ ...args, replayDense(visit) {
          calls++; for (const p of tail) visit('x', p);
        } });
        assert.deepStrictEqual(paged, direct);
        assert.strictEqual(calls, n > 600 ? 1 : 0);
        if (n > 600 && !stepped) {
          assert.strictEqual(win.selectEvidenceWindowFromSummaries(args).kind, 'whole_file');
          const partial = win.selectEvidenceWindowFromSummaries({ ...args, replayDense(visit) {
            for (const p of tail.slice(1)) visit('x', p);
          } });
          assert.strictEqual(partial.kind, 'whole_file');
          assert.match(partial.hint, /无法复核/);
        }
      }
    });
    await test('① 降采样后末段台阶仍被识别（1 秒一点、最后 3 小时跳变 → 退回整份文件）', () => {
      const r1 = noise(300);
      const r2 = noise(301);
      const a = []; const b = [];
      for (let k = 0; k <= 12 * 3600; k++) {
        const t = T0 + k * 1000;
        a.push({ t, at: iso(t), v: (k < 9 * 3600 ? 100 : 104) + r1() });
        b.push({ t, at: iso(t), v: 50 + r2() });
      }
      const sel = win.selectEvidenceWindow({ k1: a, k2: b }, keys);
      assert.deepStrictEqual({ kind: sel.kind, reason: sel.reason }, { kind: 'whole_file', reason: 'NO_TAIL_STEADY' });
    });
    await test('① 所选时段内无样本的字段被列出；整份文件时为空（复核 R2）', () => {
      const s = { k1: series(12, () => 100, 40), k2: series(12, () => 50, 41), early: series(3, () => 7, 42) };
      const sel = win.selectEvidenceWindow(s, keys);
      assert.strictEqual(sel.kind, 'tail_steady');
      assert.deepStrictEqual(win.fieldsOutsideWindow(s, sel), ['early']);
      assert.deepStrictEqual(win.fieldsOutsideWindow(s, win.selectEvidenceWindow(s, keys, 'whole_file')), []);
    });
    await test('① whole_file 模式 → USER_WHOLE_FILE；没有任何样本 → null', () => {
      const s = { k1: series(12, h => (h < 4 ? 100 : 120), 1), k2: series(12, () => 50, 2) };
      const sel = win.selectEvidenceWindow(s, keys, 'whole_file');
      assert.deepStrictEqual({ kind: sel.kind, reason: sel.reason, start: sel.start }, { kind: 'whole_file', reason: 'USER_WHOLE_FILE', start: iso(T0) });
      assert.strictEqual(win.selectEvidenceWindow({}, keys), null);
    });

    // ── ② / ③ 交接与预览（隔离库）────────────────────────────────────────
    app.setPath('userData', dir);
    process.env.COGNIG_RUNTIME_MODE = 'PRODUCTION';
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 's3-6.db'));
    if (originalRuntimeMode === undefined) delete process.env.COGNIG_RUNTIME_MODE;
    else process.env.COGNIG_RUNTIME_MODE = originalRuntimeMode;
    const db = database.getDatabase();
    const processCode = 'needle_coke';
    db.prepare(`INSERT OR IGNORE INTO process_defs (process_code,process_name,is_builtin)
      VALUES (?, 'S3-6 隔离回归工艺', 1)`).run(processCode);
    const userId = Number(db.prepare(`INSERT INTO users (username,display_name,password_hash,role,is_active)
      VALUES ('v68-s3-6-operator','S3-6 操作员','x','admin',1)`).run().lastInsertRowid);
    const actor = { user_id: userId, name: 'S3-6 操作员' };
    const stamp = Date.now();
    const f = { k1: `s36_k1_${stamp}`, k2: `s36_k2_${stamp}`, x: `s36_x_${stamp}`, early: `s36_early_${stamp}` };
    for (const [role, code] of Object.entries(f)) {
      db.prepare(`INSERT INTO field_dictionary
        (field_code,field_name,unit,data_type,field_category,standard_field_type,process_code,is_steady_key)
        VALUES (?,?,?,'number','process','temperature',?,?)`).run(code, `S3-6 ${role}`, 'c', processCode, role.startsWith('k') ? 1 : 0);
    }
    const receiptService = require(path.join(root, 'dist', 'services', 'import-receipt-service'));
    const handoffService = require(path.join(root, 'dist', 'services', 'task-import-handoff-service')).taskImportHandoffService;
    let seq = 0;
    const createReceipt = (name, data, status = 'imported') => {
      const fileName = `s3-6-${name}.csv`;
      const base = T0 + seq * 24 * HOUR;   // historian_samples 对（字段, 时刻）唯一：每张回执整体平移 seq 天
      const fileSha = crypto.createHash('sha256').update(`S3-6 ${name} ${seq++}`).digest('hex');
      const all = Object.values(data).flat().map(p => ({ ...p, t: p.t - T0 + base }));
      const batchId = receiptService.writeImportReceipt({
        fileName, fileSha256: fileSha, rowCount: all.length,
        timeFrom: all.length ? iso(Math.min(...all.map(p => p.t))) : iso(T0),
        timeTo: all.length ? iso(Math.max(...all.map(p => p.t))) : iso(T0 + HOUR),
        status, importedBy: actor.name, processCode, sourceDeclaredBy: actor.name, sourceDeclaredAt: new Date().toISOString(),
      }, db);
      const codes = Object.keys(data);
      if (codes.length) {
        const lineage = receiptService.recordAggregateFileLineage({
          batchId, fileName, fileSha256: fileSha, sourceSystem: 'DCS_FILE_EXPORT',
          declaredBy: actor.name, declaredAt: new Date().toISOString(), qualityCode: 'GOOD', qualityGrade: 'B',
          fields: codes.map(code => ({ fieldCode: code, tag: `S36-${code}`, firstTimestamp: iso(data[code][0].t - T0 + base) })),
        }, db);
        assert.strictEqual(lineage.records, codes.length, `回执字段血缘登记失败：${JSON.stringify(lineage.skipped)}`);
        const raw = require(path.join(root,'dist/services/historian-raw-layer'));
        const byTag = new Map();
        codes.forEach((code,index) => { const tag='S36-'+code; byTag.set(raw.normalizeRawTag(tag),{field_code:code,scale:1,offset:0});
          raw.writeRawColumn(db,batchId,{tag,columnIndex:index},data[code].map(p=>({sampledAt:iso(p.t-T0+base),value:p.v}))); });
        db.prepare("INSERT INTO historian_receipt_bindings(batch_id,mapping_revision,reason,created_at) VALUES(?,NULL,'IMPORT',?)").run(batchId,new Date().toISOString());
        db.transaction(()=>raw.deriveReceiptFields(db,batchId,{byTag,ignored:new Set()},new Set(codes)))();
      }
      return { batchId, base };
    };
    const tailData = () => ({
      [f.k1]: series(12, h => (h < 4 ? 100 : 120), 21),
      [f.k2]: series(12, h => (h < 4 ? 50 : 55), 22),
      [f.x]: series(12, h => 10 + h, 23),
    });
    const tail = tailData();
    const inTail = list => list.filter(p => p.t >= T0 + 8 * HOUR && p.t <= T0 + 12 * HOUR);
    const valueOf = (taskId, code) => db.prepare(`SELECT AVG(actual_value) AS v FROM task_process_metric_values
      WHERE task_id=? AND field_code=?`).get(taskId, code).v;
    const windowOf = taskId => db.prepare(`SELECT evidence_window_start AS start,evidence_window_end AS end,
      evidence_window_source AS source FROM analysis_tasks WHERE id=?`).get(taskId);
    const close = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-9, `${msg}：实际 ${a}，期望 ${b}`);
    const steadyBefore = db.prepare('SELECT COUNT(*) AS n FROM steady_state_windows').get().n;

    const { batchId: autoBatch, base: AB } = createReceipt('tail-auto', tail);
    const autoRequest = { batch_id: autoBatch, process_code: processCode, mode: 'create', analysis_purpose: '末段稳态汇总', actor };
    let autoTaskId = null;
    await test('② 末段稳态（默认 auto）：任务值 = 所选时段均值，证据窗 / 快照 / 定位 = 所选时段', () => {
      const created = handoffService.handoff(autoRequest);
      autoTaskId = created.task_id;
      assert.strictEqual(created.evidence_window.kind, 'tail_steady');
      assert.strictEqual(created.evidence_window.reason, 'TAIL_STEADY');
      for (const code of [f.k1, f.k2, f.x]) {
        close(valueOf(created.task_id, code), timeMean(inTail(tail[code])), `${code} 必须按所选时段汇总`);
        assert.ok(Math.abs(valueOf(created.task_id, code) - timeMean(tail[code])) > 1, `${code} 不得是整份文件的均值`);
      }
      assert.deepStrictEqual(windowOf(created.task_id),
        { start: iso(AB + 8 * HOUR), end: iso(AB + 12 * HOUR), source: 'file_import_range' });
      const payload = JSON.parse(db.prepare('SELECT payload_json FROM task_file_evidence_snapshots WHERE task_id=?').get(created.task_id).payload_json);
      assert.deepStrictEqual(payload.evidence_window, { start: iso(AB + 8 * HOUR), end: iso(AB + 12 * HOUR) });
      for (const fact of payload.facts) {
        assert.strictEqual(fact.locator.range_kind, 'file_import_range');
        assert.strictEqual(fact.locator.window_start, iso(AB + 8 * HOUR));
        assert.strictEqual(fact.locator.sample_count, inTail(tail[fact.field_code]).length, '逐值定位的样本数必须是所选时段内的点数');
      }
      const audit = JSON.parse(db.prepare(`SELECT detail_json FROM audit_logs WHERE action_code='TASK_IMPORT_RECEIPT_LINKED'
        AND action_target_id=?`).get(created.task_id).detail_json);
      assert.strictEqual(audit.evidence_window.reason, 'TAIL_STEADY', '审计必须记下证据时段是怎么选的');
      // 独立复核：任务备注会进大模型提示词（专家经验），不得把所选时段说成「完整文件时间范围」
      const note = db.prepare('SELECT expert_note FROM analysis_tasks WHERE id=?').get(created.task_id).expert_note || '';
      assert.ok(!note.includes('完整文件') && note.includes(iso(AB + 8 * HOUR)), `任务备注必须如实写所选证据时段：${note}`);
    });
    await test('② whole_file：任务值 = 整份文件均值，证据窗 = 整份文件', () => {
      const { batchId, base } = createReceipt('tail-whole', tailData());
      const created = handoffService.handoff({ batch_id: batchId, process_code: processCode, mode: 'create',
        analysis_purpose: '整份文件汇总', actor, window_mode: 'whole_file' });
      assert.strictEqual(created.evidence_window.reason, 'USER_WHOLE_FILE');
      close(valueOf(created.task_id, f.k1), timeMean(tail[f.k1]), 'whole_file 必须按整份文件汇总');
      assert.deepStrictEqual(windowOf(created.task_id), { start: iso(base), end: iso(base + 12 * HOUR), source: 'file_import_range' });
    });
    await test('② Q-077 同一折线加密采样不改时间均值，窗外读数不参与', () => {
      // 所选 8–12 时：110 在首小时线性降至 10，随后保持 10。
      // 面积 60×1 + 10×3 = 90，四小时均值 22.5。两种采样的算术均值都不等于它。
      for (const subdivisions of [1, 4]) {
        const data = tailData();
        data[f.x] = [{ t: T0, v: 900 }];
        for (let i = 0; i <= subdivisions; i++) {
          data[f.x].push({ t: T0 + (8 + i / subdivisions) * HOUR, v: 110 - 100 * i / subdivisions });
        }
        data[f.x].push({ t: T0 + 12 * HOUR, v: 10 });
        const { batchId, base } = createReceipt('irregular-' + subdivisions, data);
        const task = handoffService.handoff({ ...autoRequest, batch_id: batchId });
        assert.strictEqual(task.evidence_window.kind, 'tail_steady');
        assert.deepStrictEqual(windowOf(task.task_id),
          { start: iso(base + 8 * HOUR), end: iso(base + 12 * HOUR), source: 'file_import_range' });
        close(valueOf(task.task_id, f.x), 22.5, '不等间隔取窗不得按采样点数加权');
      }
    });
    await test('② 末段找不到稳态 → 退回整份文件并带 NO_TAIL_STEADY', () => {
      const drift = { [f.k1]: series(12, h => 100 + 2 * h, 31), [f.k2]: series(12, () => 50, 32) };
      const { batchId } = createReceipt('drift', drift);
      const created = handoffService.handoff({ batch_id: batchId, process_code: processCode, mode: 'create', analysis_purpose: '漂移', actor });
      assert.deepStrictEqual({ kind: created.evidence_window.kind, reason: created.evidence_window.reason }, { kind: 'whole_file', reason: 'NO_TAIL_STEADY' });
      close(valueOf(created.task_id, f.k1), timeMean(drift[f.k1]), '找不到稳态时必须按整份文件汇总');
    });
    await test('② 所选时段内无样本的字段：不进任务，结果 / 审计 / 预览如实列出（复核 R2）', () => {
      const data = { ...tailData(), [f.early]: series(3, () => 7, 51) };
      const { batchId } = createReceipt('tail-omit', data);
      const preview = handoffService.previewEvidenceWindow(batchId, processCode, undefined, actor.user_id);
      assert.deepStrictEqual(preview.omitted_field_names, ['S3-6 early'], '预览必须提前告知哪些字段不会补入');
      const created = handoffService.handoff({ batch_id: batchId, process_code: processCode, mode: 'create', analysis_purpose: '时段外字段', actor });
      assert.strictEqual(created.evidence_window.kind, 'tail_steady');
      assert.deepStrictEqual(created.omitted_field_names, ['S3-6 early'], '结果必须列出未补入的字段（人话名）');
      assert.strictEqual(created.added_field_count, 3);
      assert.strictEqual(valueOf(created.task_id, f.early), null, '时段外字段不得写进任务');
      const audit = JSON.parse(db.prepare(`SELECT detail_json FROM audit_logs WHERE action_code='TASK_IMPORT_RECEIPT_LINKED'
        AND action_target_id=?`).get(created.task_id).detail_json);
      assert.deepStrictEqual(audit.omitted_fields, [f.early], '审计必须记下未补入的字段');
      const replayWhole = handoffService.handoff({ batch_id: batchId, process_code: processCode, mode: 'create',
        analysis_purpose: '时段外字段', actor, window_mode: 'whole_file' });
      assert.strictEqual(replayWhole.idempotent_replay, true);
      assert.strictEqual(replayWhole.added_field_count, 3, '回放返回首次实际补入的字段数，不按本次方式重算（独立复核 F5）');
      const whole = handoffService.handoff({ batch_id: createReceipt('tail-omit-whole', data).batchId, process_code: processCode,
        mode: 'create', analysis_purpose: '整份', actor, window_mode: 'whole_file' });
      assert.deepStrictEqual(whole.omitted_field_names, []);
      assert.strictEqual(whole.added_field_count, 4);
    });
    await test('② 所选时段上界：关键字段止于 12 小时、其它字段延续到 14 小时，时段之后的样本不进汇总（独立复核）', () => {
      const data = { [f.k1]: series(12, () => 100, 40), [f.k2]: series(12, () => 50, 41), [f.x]: series(14, h => (h <= 12 ? 10 : 50), 63) };
      const { batchId, base } = createReceipt('tail-upper', data);
      const created = handoffService.handoff({ batch_id: batchId, process_code: processCode, mode: 'create', analysis_purpose: '上界', actor });
      const ew = created.evidence_window;
      assert.deepStrictEqual({ kind: ew.kind, end: ew.end }, { kind: 'tail_steady', end: iso(base + 12 * HOUR) });
      const from = Date.parse(ew.start) - base + T0;
      close(valueOf(created.task_id, f.x), timeMean(data[f.x].filter(p => p.t >= from && p.t <= T0 + 12 * HOUR)), '所选时段之后的样本不得计入');
    });
    await test('② 外工艺字段即使只在所选时段之外也拒绝——两种方式结论一致（独立复核 F5）', () => {
      db.prepare(`INSERT OR IGNORE INTO process_defs (process_code,process_name,is_builtin) VALUES ('s36_foreign','S3-6 外工艺',1)`).run();
      const foreign = `s36_foreign_${stamp}`;
      db.prepare(`INSERT INTO field_dictionary (field_code,field_name,unit,data_type,field_category,standard_field_type,process_code,is_steady_key)
        VALUES (?,?,'c','number','process','temperature','s36_foreign',0)`).run(foreign, 'S3-6 外工艺字段');
      const data = { ...tailData(), [foreign]: series(3, () => 9, 71) };
      for (const mode of ['auto', 'whole_file']) {
        const { batchId } = createReceipt(`foreign-${mode}`, data);
        assert.throws(() => handoffService.handoff({ batch_id: batchId, process_code: processCode, mode: 'create',
          analysis_purpose: '外工艺', actor, window_mode: mode }), e => e.errorCode === 'B5_FIELD_PROCESS_MISMATCH',
          `${mode} 必须拒绝外工艺字段`);
      }
    });
    await test('② 不写 steady_state_windows（证据时段不冒充稳态窗）', () => {
      assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM steady_state_windows').get().n, steadyBefore);
    });

    await test('③ 预览只读：返回与交接同口径的时段与趋势条，库内零写入', () => {
      const { batchId: previewBatch, base: PB } = createReceipt('preview', tailData());
      const before = db.prepare('SELECT total_changes() AS n').get().n;
      const auto = handoffService.previewEvidenceWindow(previewBatch, processCode, undefined, actor.user_id);
      const whole = handoffService.previewEvidenceWindow(previewBatch, processCode, 'whole_file', actor.user_id);
      assert.strictEqual(db.prepare('SELECT total_changes() AS n').get().n, before, '预览不得写库');
      assert.deepStrictEqual({ kind: auto.selection.kind, start: auto.selection.start }, { kind: 'tail_steady', start: iso(PB + 8 * HOUR) });
      assert.strictEqual(whole.selection.reason, 'USER_WHOLE_FILE');
      assert.strictEqual(auto.trend.field_code, [f.k1, f.k2].sort()[0], '趋势条取第一个关键字段');
      assert.ok(auto.trend.points.length > 10 && auto.trend.points.length <= 60);
      assert.ok(auto.trend.points.some(p => p.in_window) && auto.trend.points.some(p => !p.in_window), '趋势条必须标出所选时段');
      assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM task_import_handoff_links WHERE batch_id=?').get(previewBatch).n, 0);
    });
    await test('③ 预览：受控事实回执返回 null；回执与工艺不一致拒绝', () => {
      const { batchId: factsBatch } = createReceipt('facts', {}, 'facts_imported');
      assert.strictEqual(handoffService.previewEvidenceWindow(factsBatch, processCode), null);
      db.prepare(`INSERT OR IGNORE INTO process_defs (process_code,process_name,is_builtin) VALUES ('s36_other','S3-6 另一工艺',1)`).run();
      assert.throws(() => handoffService.previewEvidenceWindow(autoBatch, 's36_other'), e => e.errorCode === 'B5_PROCESS_MISMATCH');
      assert.throws(() => handoffService.previewEvidenceWindow(999999, processCode), e => e.errorCode === 'B5_RECEIPT_NOT_FOUND');
    });
    await test('③ 预览 / 交接通道真实鉴权：未登录拒、无工艺作用域的操作员拒、回执不存在拒；管理员通过（独立复核 F4）', async () => {
      const { ipcMain } = require('electron');
      const context = require(path.join(root, 'dist', 'main', 'ipc-context'));
      const handlers = new Map();
      const originalHandle = ipcMain.handle;
      ipcMain.handle = (channel, handler) => { handlers.set(channel, handler); };
      try {
        require(path.join(root, 'dist', 'main', 'ipc', 'task')).registerTaskHandlers(context.createIpcContext());
      } finally { ipcMain.handle = originalHandle; }
      const invoke = (channel, input) => handlers.get(channel)({}, input);
      const { batchId } = createReceipt('ipc-auth', tailData());
      const preview = { batch_id: batchId, process_code: processCode };
      const handoff = { batch_id: batchId, process_code: processCode, mode: 'create', analysis_purpose: '鉴权' };
      const operatorId = Number(db.prepare(`INSERT INTO users (username,display_name,password_hash,role,is_active)
        VALUES ('v68-s3-6-no-scope','S3-6 无授权操作员','x','operator',1)`).run().lastInsertRowid);
      try {
        context.setCurrentUser(null);
        for (const [channel, input] of [['task:previewImportWindow', preview], ['task:handoffImportedReceipt', handoff]]) {
          const r = await invoke(channel, input);
          assert.strictEqual(r.ok, false, `未登录不得放行 ${channel}`);
        }
        context.setCurrentUser({ id: operatorId, username: 'v68-s3-6-no-scope', display_name: 'S3-6 无授权操作员', role: 'operator' });
        const linksBefore = db.prepare('SELECT COUNT(*) AS n FROM task_import_handoff_links').get().n;
        for (const [channel, input] of [['task:previewImportWindow', preview], ['task:handoffImportedReceipt', handoff]]) {
          const r = await invoke(channel, input);
          assert.strictEqual(r.ok, false, `无该工艺作用域的操作员不得放行 ${channel}：${JSON.stringify(r)}`);
        }
        assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM task_import_handoff_links').get().n, linksBefore, '被拒的交接不得留下关联');
        context.setCurrentUser({ id: userId, username: 'v68-s3-6-operator', display_name: 'S3-6 操作员', role: 'admin' });
        const ok = await invoke('task:previewImportWindow', preview);
        assert.strictEqual(ok.ok, true, JSON.stringify(ok));
        assert.strictEqual(ok.data.selection.kind, 'tail_steady');
        const missing = await invoke('task:previewImportWindow', { batch_id: 99999999, process_code: processCode });
        assert.strictEqual(missing.ok, false, '回执不存在必须拒绝');
      } finally { context.setCurrentUser(null); }
    });
    await test('③ 幂等回放返回原任务，证据窗与任务值不变（改 window_mode 也不另建）', () => {
      const tasksBefore = db.prepare('SELECT COUNT(*) AS n FROM analysis_tasks').get().n;
      const windowBefore = windowOf(autoTaskId);
      for (const mode of [undefined, 'whole_file']) {
        const replay = handoffService.handoff({ ...autoRequest, window_mode: mode });
        assert.strictEqual(replay.task_id, autoTaskId);
        assert.strictEqual(replay.idempotent_replay, true);
      }
      assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM analysis_tasks').get().n, tasksBefore);
      assert.deepStrictEqual(windowOf(autoTaskId), windowBefore);
      close(valueOf(autoTaskId, f.k1), timeMean(inTail(tail[f.k1])), '回放不得改写任务值');
    });

    // ── ④ 建任务卡（vm 沙盘加载真实面板）────────────────────────────────
    const selection = {
      kind: 'tail_steady', reason: 'TAIL_STEADY', start: iso(T0 + 4 * HOUR), end: iso(T0 + 12 * HOUR), hours: 8,
      key_fields: ['k1'], hint: '已取文件末段最近一段稳态时段的数据汇总；如需按整份文件汇总，可改为整份文件。',
    };
    const wholeSel = { ...selection, kind: 'whole_file', reason: 'USER_WHOLE_FILE', start: iso(T0), hours: 12, hint: '已按整份文件的时间范围汇总。' };
    const trend = { field_code: 'k1', points: Array.from({ length: 30 }, (_, i) => ({ v: i < 10 ? 100 : 120, in_window: i >= 10 })) };
    async function loadCard(draftMode, delays = []) {
      const calls = { preview: [], handoff: [] };
      const actions = {};
      const container = { innerHTML: '' };
      const store = {
        'cognig.operator-import.b5.receipt.v1': JSON.stringify({
          version: 1, mode: draftMode, batchId: 42, processCode: 's36proc', fileName: '末段.csv',
          summary: draftMode === 'TIMESERIES' ? { insertedSamples: 300, unmappedCount: 0 } : { created: 1, reused: 0, updated: 0 },
          handoff: { mode: '', taskId: '', purpose: '', result: null },
        }),
      };
      const winObj = {
        _dgProcess: 's36proc',
        localStorage: { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } },
        api: {
          graph: { listProcesses: async () => ({ ok: true, data: [{ process_code: 's36proc', process_name: '演示工艺' }] }) },
          historian: { getBatchDetail: async () => ({ ok: true, data: { batch: { batch_id: 42, process_code: 's36proc', file_name: '末段.csv' }, fields: [{ sample_count: 300 }], unmapped_count: 0 } }) },
          task: {
            previewImportWindow: async (input) => {
              calls.preview.push(input);
              if (delays[calls.preview.length - 1]) await delays[calls.preview.length - 1];
              return { ok: true, data: { prepared_sha256:'a'.repeat(64), selection: input.window_mode === 'whole_file' ? wholeSel : selection, trend,
                omitted_field_names: input.window_mode === 'whole_file' ? [] : ['早段字段'] } };
            },
            handoffImportedReceipt: async (input) => {
              calls.handoff.push(input);
              return { ok: true, data: { task_id: 7, task_name: '末段 · 文件分析', added_field_count: 2, linked_only: draftMode === 'FACTS', evidence_window: null, omitted_field_names: ['早段字段'] } };
            },
          },
        },
      };
      const esc = v => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
      const gwAction = (name, ...args) => `data-act="${name}" data-arg="${esc(args.join(','))}"`;
      gwAction.on = (evt, name, ...args) => `data-on-${evt}="${name}" data-arg="${esc(args.join(','))}"`;
      const sandbox = {
        window: winObj, console,
        t: (key, params) => String(key).replace(/\{(\w+)\}/g, (_, k) => (params && params[k] != null ? params[k] : '')),
        escapeHtml: esc, gwAction,
        gwRegisterActions: map => Object.assign(actions, map),
        gwSelect: o => `<select id="${esc(o.id)}" data-value="${esc(o.value)}" ${o.attrs || ''}>` +
          (o.options || []).map(opt => `<option value="${esc(opt.value)}">${esc(opt.label)}</option>`).join('') + '</select>',
        gwApiErr: (r, fallback) => fallback, icon: () => '', requestCapabilityToken: async () => null,
        showToast: () => {}, document: { getElementById: () => null },
      };
      winObj.window = winObj;
      vm.createContext(sandbox);
      vm.runInContext(fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'data-gateway', 'operator-import-panel.js'), 'utf8'),
        sandbox, { filename: 'operator-import-panel.js' });
      await sandbox.window.GwOperatorImport.render(container, { processCode: 's36proc' });
      const settle = () => new Promise(resolve => setImmediate(resolve));
      return { calls, actions, container, settle };
    }
    await test('④ 时序回执：打开即预览，显示时段 / 提示 / 趋势条与「不冒充稳态窗」；切换后重新预览，提交带 window_mode', async () => {
      const card = await loadCard('TIMESERIES');
      await card.actions['op.openTaskHandoff']('create', 42, 'TIMESERIES');
      await card.settle();
      assert.deepStrictEqual(JSON.parse(JSON.stringify(card.calls.preview[0])), { batch_id: 42, process_code: 's36proc', window_mode: 'auto' });
      let html = card.container.innerHTML;
      assert.ok(html.includes(selection.start) && html.includes(selection.end), '必须显示所选时段的起止');
      assert.ok(html.includes('8 小时'), '必须显示时段时长');
      assert.ok(html.includes(selection.hint), '必须显示人话提示');
      assert.ok(/<svg[\s\S]*<rect[\s\S]*<polyline/.test(html), '必须有趋势条且高亮所选时段');
      assert.ok(html.includes('不会创建或冒充稳态窗'), '「不冒充稳态窗」这层意思必须保留');
      assert.ok(!html.includes('时序数据按整份文件的实际时间范围汇总'), '旧文案必须替换');
      assert.ok(/id="opHandoffWindow"[^>]*data-on-change="op.setHandoffWindowMode"/.test(html), '必须提供末段稳态 / 整份文件切换');
      await card.actions['op.setHandoffWindowMode']({ value: 'whole_file' });
      await card.settle();
      assert.strictEqual(card.calls.preview[1].window_mode, 'whole_file', '切换后必须重新预览');
      html = card.container.innerHTML;
      assert.ok(html.includes(wholeSel.hint) && html.includes(wholeSel.start));
      card.actions['op.setHandoffPurpose']({ value: '对照整份文件' });
      await card.actions['op.submitTaskHandoff'](42, 'TIMESERIES');
      assert.strictEqual(card.calls.handoff.length, 1);
      assert.strictEqual(card.calls.handoff[0].window_mode, 'whole_file', '提交必须带上所选的 window_mode');
      assert.strictEqual(card.calls.handoff[0].expected_prepared_sha256,'a'.repeat(64),'提交必须带服务端预览指纹');
    });
    await test('④ 时段外字段：提交前提示、提交后列出未补入（复核 R2）', async () => {
      const card = await loadCard('TIMESERIES');
      await card.actions['op.openTaskHandoff']('create', 42, 'TIMESERIES');
      await card.settle();
      assert.ok(card.container.innerHTML.includes('以下字段在所选时段内没有数据，不会补入任务：早段字段'), '提交前必须提示');
      card.actions['op.setHandoffPurpose']({ value: '提示' });
      await card.actions['op.submitTaskHandoff'](42, 'TIMESERIES');
      await card.settle();   // 动作处理器不返回 Promise：等提交完成再看结果卡
      assert.ok(card.container.innerHTML.includes('未补入（所选时段内没有数据）：早段字段'), '提交后必须列出未补入字段');
    });
    await test('④ 连续切换：先发的预览后返回不得覆盖最后一次（复核 R3）', async () => {
      let releaseFirst;
      const first = new Promise(resolve => { releaseFirst = resolve; });
      const card = await loadCard('TIMESERIES', [first]);
      const opening = card.actions['op.openTaskHandoff']('create', 42, 'TIMESERIES');   // 第 1 次预览（auto）挂起
      await card.settle();
      await card.actions['op.setHandoffWindowMode']({ value: 'whole_file' });          // 第 2 次预览（whole_file）先返回
      releaseFirst();                                                                   // 第 1 次此时才返回
      await opening;
      await card.settle();
      const html = card.container.innerHTML;
      assert.strictEqual(card.calls.preview.length, 2);
      assert.ok(html.includes(wholeSel.hint), '显示的必须是最后一次所选方式的时段');
      assert.ok(!html.includes(selection.hint), '过期的预览结果不得覆盖');
    });
    await test('④ 受控事实回执：不预览、不显示时段，提交不带 window_mode', async () => {
      const card = await loadCard('FACTS');
      await card.actions['op.openTaskHandoff']('create', 42, 'FACTS');
      await card.settle();
      assert.strictEqual(card.calls.preview.length, 0, '事实类回执不得预览时段');
      const html = card.container.innerHTML;
      assert.ok(!html.includes('opHandoffWindow') && !html.includes('证据时段'), '事实类回执不得显示时段');
      card.actions['op.setHandoffPurpose']({ value: '追溯' });
      await card.actions['op.submitTaskHandoff'](42, 'FACTS');
      assert.ok(!('window_mode' in card.calls.handoff[0]));
    });

    // ── 接线：IPC 鉴权与 preload 出口 ─────────────────────────────────────
    await test('接线：handoff schema 收 window_mode；预览通道与交接同口径鉴权；preload 有出口', () => {
      const ipc = fs.readFileSync(path.join(root, 'src', 'main', 'ipc', 'task.ts'), 'utf8');
      const preload = fs.readFileSync(path.join(root, 'src', 'main', 'preload.ts'), 'utf8');
      assert.match(ipc, /task:handoffImportedReceipt[\s\S]*?window_mode: z\.enum\(\['auto', 'whole_file'\]\)\.optional\(\)/);
      assert.match(ipc, /'task:previewImportWindow'[\s\S]*?\.strict\(\)[\s\S]*?assertImportBatch[\s\S]*?assertProcessScope[\s\S]*?previewEvidenceWindow/);
      assert.match(preload, /previewImportWindow: \(input: unknown\) => ipcRenderer\.invoke\('task:previewImportWindow', input\)/);
    });
  } finally {
    if (originalRuntimeMode === undefined) delete process.env.COGNIG_RUNTIME_MODE;
    else process.env.COGNIG_RUNTIME_MODE = originalRuntimeMode;
    try { if (database) database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
  console.log(`\nV6.8 S3-6 末段稳态证据时段：${passed} 通过，${failed} 失败`);
  app.exit(failed === 0 && passed > 0 ? 0 : 1);
}

app.whenReady().then(main).catch(error => { console.error(error); app.exit(1); });
