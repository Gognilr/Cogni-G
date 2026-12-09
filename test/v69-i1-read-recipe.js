'use strict';

/**
 * V6.9 I1 · 读法层统一（并入 F0–F4、F6）的验收门。
 *
 * 此前预览与正式导入是两套读文件规则：GBK 只修在预览（F1）、表头行写死第 0 行（F4）、时间只认一种写法（F2）、
 * 预览与流式导入都按 25 MB 一刀切（F3）、Excel 只读第一张表（F6）。本门按 list 的完成门逐条用端到端夹具验证，
 * 全部走 IPC 同一路径（预览 → 表头确认 → 正式导入），并且对每个夹具对照「预览读法 = 正式导入读法」（F0）：
 *   F0 表头、编码、表头块、时间列、第一行时间与日月顺序逐项一致；
 *   F1 GBK 中文表头导入条数与 UTF-8 版一致；两种编码都解不干净时如实拒收，报错里没有乱码；
 *   F2 毫秒 / 英文月份 / 中文年月日 / 紧凑 / Excel 序列 / 24:00 / 日期时间分两列都能读；认不出的写法预览即指名示例值、导入拒收；
 *      日月有歧义不猜：不选则拒收，选一次后按来源档案记住；
 *   F3 26 MB 以上文件预览与导入都通过；超出行数预算仍拒收；全仓只有一处字节上限定义；
 *   F4 表头上方的标题 / 导出时间行被跳过，位号行下方的描述行、单位行被读出；无前缀的文件不受影响；
 *   F6 Excel 第二张表可选中导入，选择随来源档案记住。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app, ipcMain } = require('electron');

const root = path.resolve(__dirname, '..');
let passed = 0;
let failed = 0;
async function test(name, run) {
  try { await run(); passed += 1; console.log(`  ✓ ${name}`); }
  catch (error) { failed += 1; console.error(`  ✗ ${name}\n    ${error && error.stack || error}`); }
}

const GBK = {
  '时间': Buffer.from('cab1bce4', 'hex'),
  '反应温度': Buffer.from('b7b4d3a6cec2b6c8', 'hex'),
  '反应压力': Buffer.from('b7b4d3a6d1b9c1a6', 'hex'),
};

app.whenReady().then(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v69-i1-'));
  app.setPath('userData', dir);
  const oldHandle = ipcMain.handle;
  let exitCode = 1;
  try {
    const database = require('../dist/main/database');
    const db = database.initDatabase(path.join(dir, 'i1.db'));
    const pc = 'v69_i1_fixture';
    const context = require('../dist/main/ipc-context');
    const uid = Number(db.prepare("INSERT INTO users(username,display_name,password_hash,role) VALUES('v69i1','合成管理员','x','admin')").run().lastInsertRowid);
    context.setCurrentUser({ id: uid, username: 'v69i1', display_name: '合成管理员', role: 'admin' });
    db.prepare('INSERT INTO process_defs(process_code,process_name,is_builtin) VALUES(?,?,1)').run(pc, 'I1 合成工艺');
    db.prepare('INSERT INTO user_access_scopes(user_id,process_code,granted_by_user_id,created_at) VALUES(?,?,?,?)').run(uid, pc, uid, new Date().toISOString());
    const FIELDS = { v69r_temp: ['反应温度'], v69r_pres: ['反应压力'] };
    for (const [code, aliases] of Object.entries(FIELDS)) {
      db.prepare(`INSERT INTO field_dictionary(field_code,field_name,unit,data_type,field_category,process_code,aliases_json)
        VALUES(?,?,'c','number','process',?,?)`).run(code, aliases[0], pc, JSON.stringify([code, ...aliases]));
      db.prepare("INSERT INTO cp_graph_nodes(node_id,node_type,display_name,process_code,is_active) VALUES(?,'sensor',?,?,1)").run(code, code, pc);
      db.prepare('INSERT INTO cp_graph_node_metrics(node_id,field_code) VALUES(?,?)').run(code, code);
    }
    const handlers = new Map();
    ipcMain.handle = (channel, handler) => handlers.set(channel, handler);
    require('../dist/main/ipc/historian').registerHistorianHandlers(context.createIpcContext());
    require('../dist/main/ipc/source-profile').registerSourceProfileHandlers(context.createIpcContext());
    ipcMain.handle = oldHandle;
    const token = require('../dist/main/ipc-capabilities').capabilityManager.issue('historian.import', uid);
    const contract = { sourceSystem: 'historian_export', sourceRecord: 'synthetic-fixture', sourceTimezone: 'Asia/Shanghai', qualityCode: 'good', unitsConfirmed: true };
    const tagToField = { v69r_temp: 'v69r_temp', v69r_pres: 'v69r_pres', 反应温度: 'v69r_temp', 反应压力: 'v69r_pres' };

    const preview = async (file, extra = {}) => {
      const r = await handlers.get('historian:previewFile')({}, file, { automaticMapping: { processCode: pc, operatorConfirmation: true }, ...extra });
      assert.strictEqual(r.ok, true, JSON.stringify(r));
      return r.data;
    };
    /** 预览 → 对待确认列按已知对应确认（其余列不导入）→ 再预览 → 正式导入。 */
    const run = async (file, extra = {}) => {
      let pv = await preview(file, extra);
      const pending = pv.automaticMapping.plan.decisions.filter(d => d.disposition === 'NEEDS_CONFIRMATION');
      if (pending.length) {
        const choices = pending.map(d => {
          const index = d.candidates.findIndex(c => c.field_code === tagToField[d.raw_tag]);
          return index < 0 ? { raw_tag: d.raw_tag, skip: true } : { raw_tag: d.raw_tag, candidate_index: index, source_unit: 'c', unit_action: 'DIRECT' };
        });
        const confirmed = await handlers.get('sourceProfile:confirmOperatorMappings')({}, {
          file_path: file, process_code: pc, default_timezone: 'Asia/Shanghai', choices,
          ...(extra.sheet !== undefined ? { sheet: extra.sheet } : {}),
        }, token);
        assert.strictEqual(confirmed.ok, true, JSON.stringify(confirmed));
        pv = await preview(file, extra);
      }
      const imported = await handlers.get('historian:importFile')({}, {
        filePath: file, layout: 'wide', processCode: pc, mappingPlan: pv.automaticMapping.plan, dataContract: contract,
        ...(extra.sheet !== undefined ? { sheet: extra.sheet } : {}),
        ...(extra.dateOrder ? { dateOrder: extra.dateOrder } : {}),
      }, token);
      return { pv, imported };
    };
    const parity = (pv, report, label) => {
      const a = pv.readRecipe; const b = report.readRecipe;
      assert.ok(a && b, `${label}：预览与导入都必须给出读法`);
      for (const key of ['headerRowIndex', 'descriptionRowIndex', 'unitRowIndex', 'dataStartIndex', 'tagStartColumn', 'encoding']) {
        assert.deepStrictEqual(b[key], a[key], `${label}：${key} 预览 ${JSON.stringify(a[key])} ≠ 导入 ${JSON.stringify(b[key])}`);
      }
      assert.deepStrictEqual(b.timeColumns, a.timeColumns, `${label}：时间列不一致`);
      assert.deepStrictEqual(b.columns.map(c => c.rawTag), a.columns.map(c => c.rawTag), `${label}：表头不一致`);
      assert.strictEqual(b.time.firstTimestamp, a.time.firstTimestamp, `${label}：第一行时间不一致`);
      assert.strictEqual(b.time.dateOrder, a.time.dateOrder, `${label}：日月顺序不一致`);
    };
    let day = 0;
    const rowsFrom = (fmt, n = 12) => Array.from({ length: n }, (_, i) => {
      const t = new Date(Date.UTC(2026, 0, 1) + day * 86_400_000 + i * 600_000);
      return `${fmt(t)},${200 + i},${1 + i / 100}`;
    });
    const nextDay = () => { day += 1; };
    const pad = n => String(n).padStart(2, '0');
    const iso = t => `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())} ${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}:${pad(t.getUTCSeconds())}`;
    const write = (name, content) => { const f = path.join(dir, name); fs.writeFileSync(f, content); return f; };
    const insertedFor = report => report.insertedSamples + report.duplicateSamples;

    await test('Q189 越限复盘草稿使用所选工艺和主进程登录人', () => {
      const create = handlers.get('historian:createViolationTask');
      const input = { process_code: pc, task_name: '隔离越限复盘', target_summary: '合成越限摘要' };
      const result = create({}, input);
      assert.strictEqual(result.ok, true, JSON.stringify(result));
      assert.deepStrictEqual(db.prepare('SELECT process_code,creator_user_id,creator_name FROM analysis_tasks WHERE id=?').get(result.data.id),
        { process_code: pc, creator_user_id: uid, creator_name: '合成管理员' });
      assert.strictEqual(create({}, { ...input, creator_name: '渲染进程自报' }).ok, false);
      assert.strictEqual(create({}, { task_name: '未提交工艺' }).ok, false);
    });

    await test('Q198 流式 CSV 的转义引号允许跨 64 KiB 边界', async () => {
      const { csvRows } = require('../dist/services/file-adapters/csv-rows');
      const lead = 'A,"some';
      const padding = 65535 - Buffer.byteLength(lead);
      const body = 'p\n'.repeat(Math.floor(padding / 2)) + (padding % 2 ? '\n' : '') + lead + '""more",B\r\n';
      assert.equal(body.indexOf('""'), 65535);
      let last;
      for await (const row of csvRows(write('q198-quotes.csv', body), 'utf8')) last = row;
      assert.deepStrictEqual(last, ['A', 'some"more', 'B']);
    });

    await test('Q198 数字前缀位号按长表识别', () => {
      const { inferLayout } = require('../dist/services/file-adapters/shared');
      assert.equal(inferLayout({ headerRowIndex: 0, rows: [['时间', '位号', '数值'],
        ['2026-11-26 00:00:00', '100-TI-1001', 20], ['2026-11-26 00:00:01', '100-TI-1001', 21]] }), 'long');
    });

    await test('Q198 Excel 稀疏表头保留第一条读数', async () => {
      const XLSX = require('xlsx');
      const { excelFileAdapter } = require('../dist/services/file-adapters/excel-adapter');
      const book = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
        ['时间', 'TICA', '', ''], ['2026-11-26 00:00:00', 10, 20, 30], ['2026-11-26 00:00:01', 11, 21, 31],
      ]), 'Data');
      const file = path.join(dir, 'q198-blank-header.xlsx');
      XLSX.writeFile(book, file);
      const parsed = await excelFileAdapter.parseLocalFile(file);
      assert.equal(parsed.headerRowIndex, 0);
      assert.equal(parsed.dataRowCount, 2);
    });

    // ── F0 / F1 ────────────────────────────────────────────────────────────
    nextDay();
    const plainLines = ['time,v69r_temp,v69r_pres', ...rowsFrom(iso)];
    const plain = write('plain.csv', plainLines.join('\n') + '\n');
    let plainReport = null;
    await test('F0 无前缀 UTF-8 宽表：预览读法与正式导入一致，且行为与改造前相同（第 0 行表头、首列时间）', async () => {
      const { pv, imported } = await run(plain);
      assert.strictEqual(imported.ok, true, JSON.stringify(imported));
      parity(pv, imported.data, 'plain');
      assert.deepStrictEqual([pv.readRecipe.headerRowIndex, pv.readRecipe.dataStartIndex], [0, 1]);
      plainReport = imported.data;
    });

    await test('F1 GBK 中文表头：预览 → 确认 → 正式导入入库条数与 UTF-8 版一致', async () => {
      nextDay();
      const body = rowsFrom(iso).join('\n') + '\n';
      const gbk = Buffer.concat([GBK['时间'], Buffer.from(','), GBK['反应温度'], Buffer.from(','), GBK['反应压力'], Buffer.from('\n' + body)]);
      const file = write('gbk.csv', gbk);
      const { pv, imported } = await run(file);
      assert.strictEqual(pv.readRecipe.encoding, 'gbk');
      assert.deepStrictEqual(pv.readRecipe.columns.map(c => c.rawTag), ['反应温度', '反应压力'], '中文表头应被正确解码');
      assert.strictEqual(imported.ok, true, JSON.stringify(imported));
      parity(pv, imported.data, 'gbk');
      assert.strictEqual(insertedFor(imported.data), insertedFor(plainReport), 'GBK 版入库条数应与 UTF-8 版一致');
    });

    await test('F1 两种编码都解不干净：如实拒收，报错里没有乱码', async () => {
      // 与 plain 同表头（计划可自动套用），坏字节放在数据里：拒收必须是因为编码，而不是计划或表头
      const bad = write('bad-encoding.csv', Buffer.concat([
        Buffer.from('time,v69r_temp,v69r_pres\n2026-03-01 00:00:00,200,1\n2026-03-01 00:10:00,'),
        Buffer.from([0xff, 0xfe, 0xff, 0x80, 0x81]), Buffer.from(',1\n'),
      ]));
      const pv = await preview(bad);
      assert.strictEqual(pv.encodingLossy, true, '预览必须如实标出编码解不干净');
      assert.strictEqual(pv.automaticMapping.plan.summary.auto_apply, 2, '计划应可自动套用（排除计划原因）');
      const imported = await handlers.get('historian:importFile')({}, { filePath: bad, layout: 'wide', processCode: pc, mappingPlan: pv.automaticMapping.plan, dataContract: contract }, token);
      assert.strictEqual(imported.ok, false);
      const message = JSON.stringify(imported);
      assert.ok(/文字编码/.test(message), `拒收原因应是编码：${message}`);
      assert.ok(!message.includes('�'), `报错里不得有乱码：${message}`);
      const reader = require('../dist/services/authorized-historian-reader')
        .createProcessHistorianReader(db, { processCode: pc, purpose: 'display' });
      const points = reader.readProcessWindow({ start: '2026-03-01T00:00:00', end: '2026-03-01T23:59:59', pageSize: 100 }).points;
      assert.strictEqual(points.length, 0, '不得写入任何字段数据');
    });

    // ── F2 ─────────────────────────────────────────────────────────────────
    const serialOf = t => (t.getTime() - Date.UTC(1899, 11, 30)) / 86_400_000;
    const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const formats = [
      ['毫秒', t => `${iso(t)}.000`],
      ['英文月份', t => `${pad(t.getUTCDate())}-${MONTHS[t.getUTCMonth()]}-${t.getUTCFullYear()} ${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}:00`],
      ['中文年月日', t => `${t.getUTCFullYear()}年${t.getUTCMonth() + 1}月${t.getUTCDate()}日 ${t.getUTCHours()}:${pad(t.getUTCMinutes())}`],
      ['紧凑', t => `${t.getUTCFullYear()}${pad(t.getUTCMonth() + 1)}${pad(t.getUTCDate())} ${pad(t.getUTCHours())}${pad(t.getUTCMinutes())}00`],
      ['Excel 序列', t => serialOf(t).toFixed(6)],
      ['AM/PM 且月日可判定', t => `${t.getUTCMonth() + 1}/${t.getUTCDate() + 12}/${t.getUTCFullYear()} ${((t.getUTCHours() + 11) % 12) + 1}:${pad(t.getUTCMinutes())}:00 ${t.getUTCHours() < 12 ? 'AM' : 'PM'}`],
    ];
    for (const [label, fmt] of formats) {
      await test(`F2 时间写法「${label}」：预览与导入都能读，读法一致`, async () => {
        nextDay();
        const file = write(`fmt-${day}.csv`, ['time,v69r_temp,v69r_pres', ...rowsFrom(fmt)].join('\n') + '\n');
        const { pv, imported } = await run(file);
        assert.strictEqual(pv.readRecipe.problem, null, JSON.stringify(pv.readRecipe));
        assert.ok(pv.readRecipe.time.firstTimestamp, '应读出第一行时间');
        assert.strictEqual(imported.ok, true, JSON.stringify(imported));
        parity(pv, imported.data, label);
        assert.strictEqual(insertedFor(imported.data), 24);
      });
    }

    await test('F2 24:00:00 记为次日零点', async () => {
      nextDay();
      const file = write('h24.csv', ['time,v69r_temp,v69r_pres', '2026-02-10 23:50:00,200,1', '2026-02-10 24:00:00,201,1'].join('\n') + '\n');
      const { pv, imported } = await run(file);
      assert.strictEqual(imported.ok, true, JSON.stringify(imported));
      assert.strictEqual(imported.data.timeTo, '2026-02-11T00:00:00');
      parity(pv, imported.data, '24:00');
    });

    await test('F2 日期与时间分两列：位号从第 3 列起，读法一致', async () => {
      nextDay();
      const lines = ['日期,时刻,v69r_temp,v69r_pres', ...rowsFrom(t => `${iso(t).slice(0, 10)},${iso(t).slice(11, 16)}`)];
      const file = write('split.csv', lines.join('\n') + '\n');
      const { pv, imported } = await run(file);
      assert.deepStrictEqual([pv.readRecipe.timeColumns, pv.readRecipe.tagStartColumn], [[0, 1], 2]);
      assert.strictEqual(imported.ok, true, JSON.stringify(imported));
      parity(pv, imported.data, 'split');
      assert.strictEqual(insertedFor(imported.data), 24);
    });

    await test('F2 认不出的写法：预览指名示例值、正式导入拒收', async () => {
      const file = write('weird-time.csv', ['time,v69r_temp,v69r_pres', 'T+0001,200,1', 'T+0002,201,1', 'T+0003,202,1'].join('\n') + '\n');
      const pv = await preview(file);
      assert.ok(pv.readRecipe.problem && /T\+000/.test(pv.readRecipe.problem.message), JSON.stringify(pv.readRecipe.problem));
      const imported = await handlers.get('historian:importFile')({}, { filePath: file, layout: 'wide', processCode: pc, mappingPlan: pv.automaticMapping.plan, dataContract: contract }, token);
      assert.strictEqual(imported.ok, false);
      assert.ok(/时间写法认不出/.test(JSON.stringify(imported)), JSON.stringify(imported));
    });

    await test('F2 日月有歧义不猜：不选拒收；选一次后按来源档案记住', async () => {
      // 每行日、月两段都 ≤ 12（3 月 1–12 日的 dd/mm/yyyy 写法）
      const make = (name, month) => write(name, ['time,v69r_temp,v69r_pres',
        ...Array.from({ length: 10 }, (_, i) => `${pad(i + 1)}/${pad(month)}/2026 08:00:00,${200 + i},1`)].join('\n') + '\n');
      const first = make('ambiguous-1.csv', 3);
      const pv = await preview(first);
      assert.strictEqual(pv.readRecipe.time.ambiguous, true, '应判为有歧义');
      assert.strictEqual(pv.readRecipe.problem.code, 'IMPORT_DATE_ORDER_AMBIGUOUS');
      // 先确认表头，然后不选顺序直接导入 → 拒收
      const { imported: noOrder } = await run(first);
      assert.strictEqual(noOrder.ok, false, '未选日月顺序不得导入');
      assert.ok(/日期写法有歧义/.test(JSON.stringify(noOrder)), JSON.stringify(noOrder));
      const { pv: chosenPv, imported } = await run(first, { dateOrder: 'DMY' });
      assert.strictEqual(imported.ok, true, JSON.stringify(imported));
      assert.strictEqual(imported.data.timeFrom, '2026-03-01T08:00:00', '按 日/月/年 读');
      parity(chosenPv, imported.data, 'ambiguous-chosen');
      const second = make('ambiguous-2.csv', 4);
      const remembered = await preview(second);
      assert.deepStrictEqual([remembered.readRecipe.time.dateOrder, remembered.readRecipe.time.dateOrderSource, remembered.readRecipe.problem],
        ['DMY', 'chosen', null], '同一来源第二份文件应按记住的选择读');
      const again = await handlers.get('historian:importFile')({}, { filePath: second, layout: 'wide', processCode: pc, mappingPlan: remembered.automaticMapping.plan, dataContract: contract }, token);
      assert.strictEqual(again.ok, true, JSON.stringify(again));
      assert.strictEqual(again.data.timeFrom, '2026-04-01T08:00:00');
    });

    // ── F4 ─────────────────────────────────────────────────────────────────
    await test('F4 标题 / 导出时间前缀行 + 位号 / 描述 / 单位三行表头：表头取对、描述与单位被读出，读法一致', async () => {
      nextDay();
      const lines = [
        'FCC 装置历史数据导出',
        '导出时间：2026-02-20 09:00',
        'time,v69r_temp,v69r_pres',
        '描述,反应器温度,反应器压力',
        ',℃,MPa',
        ...rowsFrom(iso),
      ];
      const file = write('prefixed.csv', lines.join('\n') + '\n');
      const { pv, imported } = await run(file);
      assert.deepStrictEqual([pv.readRecipe.headerRowIndex, pv.readRecipe.descriptionRowIndex, pv.readRecipe.unitRowIndex, pv.readRecipe.dataStartIndex], [2, 3, 4, 5]);
      assert.deepStrictEqual(pv.readRecipe.columns.map(c => [c.rawTag, c.description, c.unit]),
        [['v69r_temp', '反应器温度', '℃'], ['v69r_pres', '反应器压力', 'MPa']]);
      assert.strictEqual(imported.ok, true, JSON.stringify(imported));
      parity(pv, imported.data, 'prefixed');
      assert.strictEqual(imported.data.badRows, 0, '描述行、单位行不得计为坏行');
      assert.strictEqual(insertedFor(imported.data), 24);
    });

    // ── F3 ─────────────────────────────────────────────────────────────────
    await test('F3 全仓只有一处按字节的导入上限定义（单一预算来源）', () => {
      const offenders = [];
      (function walk(d) {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
          const f = path.join(d, e.name);
          if (e.isDirectory()) walk(f);
          else if (e.name.endsWith('.ts') && /25\s*\*\s*1024\s*\*\s*1024|26214400/.test(fs.readFileSync(f, 'utf8'))) offenders.push(path.relative(root, f));
        }
      })(path.join(root, 'src'));
      assert.deepStrictEqual(offenders, [path.join('src', 'services', 'file-adapters', 'shared.ts')]);
    });

    await test('F3 26 MB 以上文件：预览与正式导入都通过', async () => {
      nextDay();
      const file = path.join(dir, 'big.csv');
      const fd = fs.openSync(file, 'w');
      const extra = Array.from({ length: 8 }, (_, i) => `x${i}`);
      fs.writeSync(fd, `time,v69r_temp,v69r_pres,${extra.join(',')}\n`);
      let bytes = 0; let i = 0;
      const base = Date.UTC(2027, 0, 1);
      while (bytes < 26.5 * 1024 * 1024) {
        const line = `${iso(new Date(base + i * 60_000))},${(200 + (i % 50)).toFixed(4)},${(1 + (i % 7) / 10).toFixed(4)},${extra.map(() => '12345.6789').join(',')}\n`;
        fs.writeSync(fd, line); bytes += line.length; i += 1;
      }
      fs.closeSync(fd);
      assert.ok(fs.statSync(file).size > 26 * 1024 * 1024);
      const { pv, imported } = await run(file);
      assert.strictEqual(pv.totalRowsHint, null, '预览只读开头');
      assert.strictEqual(imported.ok, true, JSON.stringify(imported).slice(0, 400));
      assert.strictEqual(imported.data.totalDataRows, i);
      parity(pv, imported.data, 'big');
    });

    await test('F3 超出行数预算仍拒收', async () => {
      const file = path.join(dir, 'too-many-rows.csv');
      const fd = fs.openSync(file, 'w');
      fs.writeSync(fd, 'time,v69r_temp,v69r_pres\n');
      const base = Date.UTC(2028, 0, 1);
      let chunk = '';
      for (let k = 0; k < 500_002; k++) {
        chunk += `${iso(new Date(base + k * 1000))},1,1\n`;
        if (chunk.length > 1 << 20) { fs.writeSync(fd, chunk); chunk = ''; }
      }
      fs.writeSync(fd, chunk);
      fs.closeSync(fd);
      const pv = await preview(file);
      const imported = await handlers.get('historian:importFile')({}, { filePath: file, layout: 'wide', processCode: pc, mappingPlan: pv.automaticMapping.plan, dataContract: contract }, token);
      assert.strictEqual(imported.ok, false);
      assert.ok(/行数超过单文件上限/.test(JSON.stringify(imported)), JSON.stringify(imported));
    });

    // ── F6 ─────────────────────────────────────────────────────────────────
    await test('F6 Excel 第二张表可选中导入，选择随来源档案记住', async () => {
      const XLSX = require('xlsx');
      const sheetRows = (offsetDays) => [['time', 'v69r_temp', 'v69r_pres'],
        ...Array.from({ length: 6 }, (_, k) => [iso(new Date(Date.UTC(2029, 0, 1 + offsetDays) + k * 600_000)), 200 + k, 1])];
      const book = (offsetDays) => {
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['说明'], ['本工作簿第二张表才是数据']]), '说明');
        XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(sheetRows(offsetDays)), '数据');
        return wb;
      };
      const first = path.join(dir, 'book-1.xlsx');
      XLSX.writeFile(book(0), first);
      const defaultPv = await preview(first);
      assert.deepStrictEqual(defaultPv.sheetNames, ['说明', '数据'], '应列出全部工作表');
      const { pv, imported } = await run(first, { sheet: '数据' });
      assert.strictEqual(pv.sheetName, '数据');
      assert.strictEqual(imported.ok, true, JSON.stringify(imported));
      assert.strictEqual(insertedFor(imported.data), 12);
      const second = path.join(dir, 'book-2.xlsx');
      XLSX.writeFile(book(3), second);
      const remembered = await preview(second);
      assert.strictEqual(remembered.sheetName, '数据', '同一工艺第二份工作簿应默认读记住的那张表');
      assert.strictEqual(remembered.automaticMapping.plan.summary.needs_confirmation, 0, '应零询问');
    });

    exitCode = failed ? 1 : 0;
  } catch (error) {
    console.error(error);
    exitCode = 1;
  } finally {
    ipcMain.handle = oldHandle;
    console.log(`[V69-I1-READ-RECIPE] ${passed}/${passed + failed} 通过`);
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    app.exit(exitCode);
  }
});
