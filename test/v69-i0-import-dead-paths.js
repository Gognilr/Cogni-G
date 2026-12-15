'use strict';

/**
 * V6.9 I0③ / R36：导入链上不再有「测试里好、正式环境恒失效」的入口。
 *
 * 2026-10-15 产品口径实测（探针放在 test/ 外、不设 NODE_ENV）：`loadMappingMap()` 只在测试运行时读旧映射表，
 * 正式环境恒为空 ⇒ 高级「批量入库（不建任务）」恒报映射覆盖率 0、「重跑映射」恒 matched 0，
 * 导入面板四类阻断指引把人引去这个不起作用的页签。本门：
 *   ① 全仓普查：产品代码不得按测试运行时改变业务行为（白名单只有不改变产品默认的 ML 测试地址覆盖）；
 *   ② 正式导入 IPC 不带映射计划一律拒收（不再落到无作用域的旧全局表）；
 *   ③ 新列先保存原值，补确认发布后由持久作业补齐字段数据；旧重跑入口撤除；
 *   ④ 批量入库只接受表头对应已全部确认的计划，否则指明去三步导入确认；
 *   ⑤ 导入面板的阻断指引不再指向旧「位号映射」页签。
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

function walk(dir, ext, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, ext, out);
    else if (e.name.endsWith(ext)) out.push(full);
  }
  return out;
}

app.whenReady().then(async () => {
  const dir = fs.mkdtempSync(path.join(require('./helpers/qa-scratch')('E:/CogniG-scratch'), 'cogni-v69-i0-'));
  app.setPath('userData', dir);
  const oldHandle = ipcMain.handle;
  let exitCode = 1;
  try {
    await test('① 产品代码不按测试运行时分叉（白名单外零处）', () => {
      const allow = new Set([path.join('src', 'services', 'ml-bridge-service.ts')]);
      const offenders = [];
      const files = walk(path.join(root, 'src'), '.ts');
      assert.ok(files.length > 200, `扫描文件数异常：${files.length}`);
      for (const file of files) {
        const rel = path.relative(root, file);
        const text = fs.readFileSync(file, 'utf8');
        const hits = /NODE_ENV\s*===?\s*['"]test['"]|process\.argv\.some\([^)]*test/.test(text);
        if (hits && !allow.has(rel)) offenders.push(rel);
      }
      assert.deepStrictEqual(offenders, [], `按测试运行时分叉：${offenders.join('、')}`);
    });

    const database = require('../dist/main/database');
    const db = database.initDatabase(path.join(dir, 'i0.db'));
    const pc = 'v69_i0_fixture';
    const context = require('../dist/main/ipc-context');
    const uid = Number(db.prepare("INSERT INTO users(username,display_name,password_hash,role) VALUES('v69i0','合成管理员','x','admin')").run().lastInsertRowid);
    context.setCurrentUser({ id: uid, username: 'v69i0', display_name: '合成管理员', role: 'admin' });
    db.prepare('INSERT INTO process_defs(process_code,process_name,is_builtin) VALUES(?,?,1)').run(pc, 'I0 合成工艺');
    db.prepare('INSERT INTO user_access_scopes(user_id,process_code,granted_by_user_id,created_at) VALUES(?,?,?,?)').run(uid, pc, uid, new Date().toISOString());
    for (const code of ['v69_t_a', 'v69_t_b', 'v69_t_c']) {
      db.prepare(`INSERT INTO field_dictionary(field_code,field_name,unit,data_type,field_category,process_code,aliases_json)
        VALUES(?,?,'c','number','process',?,?)`).run(code, code, pc, JSON.stringify([code]));
      db.prepare("INSERT INTO cp_graph_nodes(node_id,node_type,display_name,process_code,is_active) VALUES(?,'sensor',?,?,1)").run(code, code, pc);
      db.prepare('INSERT INTO cp_graph_node_metrics(node_id,field_code) VALUES(?,?)').run(code, code);
    }
    const write = (name, header, startIso) => {
      const file = path.join(dir, name);
      const start = Date.parse(startIso);
      fs.writeFileSync(file, `time,${header.join(',')}\n` + Array.from({ length: 18 }, (_, i) =>
        `${new Date(start + i * 600000).toISOString().slice(0, 19).replace('T', ' ')},${header.map((_, j) => 100 + j).join(',')}`).join('\n') + '\n');
      return file;
    };
    const handlers = new Map();
    ipcMain.handle = (channel, handler) => handlers.set(channel, handler);
    require('../dist/main/ipc/historian').registerHistorianHandlers(context.createIpcContext());
    require('../dist/main/ipc/source-profile').registerSourceProfileHandlers(context.createIpcContext());
    ipcMain.handle = oldHandle;
    const token = require('../dist/main/ipc-capabilities').capabilityManager.issue('historian.import', uid);
    const preview = file => handlers.get('historian:previewFile')({}, file, { automaticMapping: { processCode: pc, operatorConfirmation: true } });
    const contract = { sourceSystem: 'historian_export', sourceRecord: 'synthetic-fixture', sourceTimezone: 'Asia/Shanghai', qualityCode: 'good', unitsConfirmed: true };
    const confirm = (file, tags) => handlers.get('sourceProfile:confirmOperatorMappings')({}, { file_path: file, process_code: pc,
      default_timezone: 'Asia/Shanghai', choices: tags.map(raw_tag => ({ raw_tag, candidate_index: 0, source_unit: 'c', unit_action: 'DIRECT' })) }, token);

    const fileA = write('a.csv', ['v69_t_a', 'v69_t_b'], '2026-01-01T00:00:00Z');
    const confirmedA = await confirm(fileA, ['v69_t_a', 'v69_t_b']);
    assert.strictEqual(confirmedA.ok, true, JSON.stringify(confirmedA));

    await test('② 正式导入 IPC 不带映射计划拒收，且不留回执', async () => {
      const before = db.prepare('SELECT COUNT(*) n FROM historian_import_batches').get().n;
      const res = await handlers.get('historian:importFile')({}, { filePath: fileA, layout: 'wide', processCode: pc, dataContract: contract }, token);
      assert.strictEqual(res.ok, false, '不带计划必须拒收');
      assert.ok(/表头对应/.test(res.error && res.error.message || JSON.stringify(res)), `拒收原因应指明先确认表头对应：${JSON.stringify(res)}`);
      assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM historian_import_batches').get().n, before);
    });

    await test('③ 新列先暂存，补确认后持久作业按正式口径补进字段数据', async () => {
      const readyA = await preview(fileA);
      const impA = await handlers.get('historian:importFile')({}, { filePath: fileA, layout: 'wide', processCode: pc, mappingPlan: readyA.data.automaticMapping.plan, dataContract: contract }, token);
      assert.strictEqual(impA.ok, true, JSON.stringify(impA));

      const fileB = write('b.csv', ['v69_t_a', 'v69_t_b', 'v69_t_c'], '2026-01-02T00:00:00Z');
      const pvB = await preview(fileB);
      const planB = pvB.data.automaticMapping.plan;
      assert.deepStrictEqual([planB.summary.auto_apply, planB.summary.needs_confirmation], [2, 1], JSON.stringify(planB.summary));
      const impB = await handlers.get('historian:importFile')({}, { filePath: fileB, layout: 'wide', processCode: pc, mappingPlan: planB, dataContract: contract }, token);
      assert.strictEqual(impB.ok, true, JSON.stringify(impB));
      const batchB = impB.data.batchId;
      assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM historian_unmapped_rows WHERE batch_id=?').get(batchB).n, 18, '新列原值应暂存');

      const duplicateB = await preview(fileB);
      assert.strictEqual(duplicateB.data.duplicate.batchId, batchB, 'T12 原文件应直接返回原回执');
      assert.strictEqual(duplicateB.data.automaticMapping, undefined, 'T12 重复文件不重新询问表头');
      const fileBNext = write('b-next.csv', ['v69_t_a', 'v69_t_b', 'v69_t_c'], '2026-01-03T00:00:00Z');

      // 「以后再说」：不对应、不忽略、不改映射版本；下次预览这一列仍待确认
      const revBefore = db.prepare('SELECT MAX(mapping_revision) r FROM source_profile_mapping_revisions').get().r;
      const deferred = await handlers.get('sourceProfile:confirmOperatorMappings')({}, { file_path: fileBNext, process_code: pc,
        default_timezone: 'Asia/Shanghai', choices: [{ raw_tag: 'v69_t_c', defer: true }] }, token);
      assert.strictEqual(deferred.ok, true, JSON.stringify(deferred));
      assert.strictEqual(db.prepare('SELECT MAX(mapping_revision) r FROM source_profile_mapping_revisions').get().r, revBefore, '以后再说不得产生新映射版本');
      assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM source_profile_ignored_tags WHERE raw_tag='v69_t_c'").get().n, 0, '以后再说不得记为忽略');
      assert.strictEqual((await preview(fileBNext)).data.automaticMapping.plan.summary.needs_confirmation, 1, '下份同格式文件仍应询问这一列');

      const confirmedC = await confirm(fileBNext, ['v69_t_c']);
      assert.strictEqual(confirmedC.ok, true, JSON.stringify(confirmedC));
      assert.strictEqual(handlers.has('historian:reprocessUnmapped'), false, '旧重跑入口已由补齐作业接管');
      const job = db.prepare("SELECT job_id FROM historian_rebind_jobs ORDER BY rowid DESC LIMIT 1").get();
      assert.ok(job, '补确认发布必须持久入队');
      assert.strictEqual(require('../dist/services/historian-rebind-service').runRebindJob(db, job.job_id).status, 'DONE');
      const reader = require('../dist/services/authorized-historian-reader')
        .createProcessHistorianReader(db, { processCode: pc, purpose: 'receipt' });
      const confirmedPoints = reader.readReceiptContribution({ batchId: batchB, pageSize: 100 }).points
        .filter(point => point.fieldCode === 'v69_t_c');
      assert.strictEqual(confirmedPoints.length, 18, '补确认的列应进入字段数据');
    });

    await test('④ 批量入库只接受全部已确认的计划', () => {
      const src = fs.readFileSync(path.join(root, 'src/renderer/pages/page-data-gateway.js'), 'utf8');
      const start = src.indexOf('function _dgBatchImportPlan(');
      assert.ok(start >= 0, '缺少 _dgBatchImportPlan');
      let depth = 0; let end = -1;
      for (let i = src.indexOf('{', start); i < src.length; i++) {
        if (src[i] === '{') depth += 1; else if (src[i] === '}') { depth -= 1; if (!depth) { end = i + 1; break; } }
      }
      // eslint-disable-next-line no-new-func
      const fn = new Function('t', `${src.slice(start, end)}; return _dgBatchImportPlan;`)((s, p) => (p ? s.replace(/\{(\w+)\}/g, (_, k) => p[k]) : s));
      const plan = summary => ({ automaticMapping: { status: 'READY', plan: { summary } } });
      assert.strictEqual(fn(plan({ auto_apply: 3, needs_confirmation: 0, blocked: 0 })).ok, true);
      const pending = fn(plan({ auto_apply: 2, needs_confirmation: 1, blocked: 0 }));
      assert.ok(!pending.ok && /三步导入/.test(pending.message), '有未确认列必须指明去三步导入');
      assert.strictEqual(fn(plan({ auto_apply: 0, needs_confirmation: 0, blocked: 0 })).ok, false);
      assert.strictEqual(fn({ automaticMapping: null }).ok, false, '没有计划不得硬导');
    });

    await test('⑤ 导入面板阻断指引不再指向旧「位号映射」页签', () => {
      const panel = fs.readFileSync(path.join(root, 'src/renderer/pages/data-gateway/operator-import-panel.js'), 'utf8');
      assert.ok(!/tab:\s*'mapping'/.test(panel), '仍有指引指向旧位号映射页签');
    });

    await test('⑥ 字段分级 CSV 导入与数据导入同一套编码判定（GBK 不再静默乱码）', () => {
      const audit = fs.readFileSync(path.join(root, 'src/main/ipc/audit.ts'), 'utf8');
      const start = audit.indexOf("'field:importSafetyCsv'");
      assert.ok(start >= 0);
      const body = audit.slice(start, start + 2500);
      assert.ok(/decodeTextBuffer\(fs\.readFileSync\(filePaths\[0\]\)\)/.test(body), '必须用统一编码判定读取');
      assert.ok(!/readFileSync\(filePaths\[0\],\s*'utf-?8'\)/.test(body), '不得写死 UTF-8');
      assert.ok(/decoded\.lossy/.test(body), '解不干净时必须拒收');
      const { decodeTextBuffer } = require('../dist/services/file-adapters/shared');
      const gbk = Buffer.from([0xd7, 0xd6, 0xb6, 0xce, 0x2c, 0xb1, 0xb8, 0xd7, 0xa2]); // 「字段,备注」GBK
      assert.deepStrictEqual([decodeTextBuffer(gbk).encoding, decodeTextBuffer(gbk).text], ['gbk', '字段,备注']);
    });

    exitCode = failed ? 1 : 0;
  } catch (error) {
    console.error(error);
    exitCode = 1;
  } finally {
    ipcMain.handle = oldHandle;
    console.log(`[V69-I0-IMPORT-DEAD-PATHS] ${passed}/${passed + failed} 通过`);
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
    try { require('../dist/main/database').closeDatabase?.(); } catch { /* ignore */ }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    app.exit(exitCode);
  }
});
