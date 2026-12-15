'use strict';

// Exercise the actual registered listener, never a real dialog, workbook or database.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const source = fs.readFileSync(path.join(__dirname, '..', 'src/main/ipc/system.ts'), 'utf8');
const start = source.indexOf("  ipcMain.handle('template:importTaskData'");
const end = source.indexOf('\n  });', start);
assert.ok(start >= 0 && end > start);
const handlerSource = ts.transpileModule(source.slice(start, end + 6), {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText;

async function verify(stage, change) {
  let session = { id: 7, username: 'a' }, authorized = true, parses = 0, writes = 0, handler;
  function alter(at) {
    if (stage !== at) return;
    if (change === 'logout') session = null;
    if (change === 'replace') session = { id: 8, username: 'b' };
    if (change === 'relogin') session = { id: 7, username: 'a' };
    if (change === 'mutate') session.id++;
    if (change === 'revoke') authorized = false;
  }
  const ctx = {
    assertEntityAccess(type, task, mode) {
      assert.deepEqual([type, task, mode], ['task', 31, 'write']);
      if (!authorized) throw Object.assign(Error('revoked'), { errorCode: 'ENTITY_ACCESS_DENIED' });
    },
    requireAuth() { if (!session) throw Error('signed out'); },
    currentUser() { this.requireAuth(); return session; }, assertSafeFilePath() {},
  };
  const deps = {
    ctx, ipcMain: { handle(name, fn) { assert.equal(name, 'template:importTaskData'); handler = fn; } },
    dialog: { async showOpenDialog() { alter('picker'); return { canceled: change === 'cancel', filePaths: ['synthetic.xlsx'] }; } },
    safeXlsxIngestionService: { async parseFile() { parses++; alter('parse'); return {}; } },
    taskRepository: { getTaskById: id => id === 31 }, getDatabase: () => ({}), log: { error() {} },
    importTaskTemplateFile(db, task, book, actor) {
      writes++;
      assert.deepEqual([task, actor], [31, { userId: 7, name: 'a' }]);
      return { total: 1, counts: { task_process_metric_values: 1, task_stage_result_values: 0,
        task_product_result_values: 0, task_raw_material_metric_values: 0 }, snapshot_id: 'synthetic' };
    },
  };
  new Function(...Object.keys(deps), handlerSource)(...Object.values(deps));
  let result;
  try { result = await handler({}, 31); }
  catch (e) { if (!['UNAUTHORIZED','ENTITY_ACCESS_DENIED'].includes(e.errorCode)) throw e; }
  if (change === 'ok') {
    assert.deepEqual([parses,writes,result.ok,result.evidence_status,result.evidence_snapshot_id], [1,1,true,'BLOCKED','synthetic']);
    return;
  }
  if (change === 'cancel') assert.equal(result.canceled, true);
  assert.deepEqual([parses,writes], [stage === 'parse' ? 1 : 0, 0], stage + ':' + change);
  assert.notEqual(result && result.ok, true);
}

(async () => {
  for (const stage of ['picker','parse']) {
    for (const change of ['relogin','replace','logout','mutate','revoke']) await verify(stage,change);
  }
  await verify('picker', 'cancel');
  await verify('none', 'ok');
  console.log('PASS Q036 template import: ten stale contexts, cancellation and retained BLOCKED receipt');
})().catch(e => { console.error(e); process.exitCode = 1; });
