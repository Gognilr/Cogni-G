'use strict';
// Electron 隔离库、真实 preload/IPC、账户/密码/审计。正向许可状态与系统文件选择器仅由本用例注入，非正式签发验收。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const XLSX = require('xlsx');
const { app, BrowserWindow } = require('electron');
const { makeWorkbook } = require('./workbook-review-fixtures');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'workbook-review-ipc-'));
app.setPath('userData', dir);
async function run() {
  const database = require('../dist/main/database');
  const db = database.initDatabase(path.join(dir, 'isolated.db'));
  const identity = require('../dist/main/ipc-context');
  const ctx = identity.createIpcContext();
  const { withAuthGate } = require('../dist/main/ipc-auth-gate');
  const { registerWorkbookReviewHandlers } = require('../dist/main/ipc/historian');
  const { registerAuthHandlers } = require('../dist/main/ipc/auth');
  const { WorkbookReviewAccess } = require('../dist/services/workbook-review-access');
  const { settingsRepository: settings } = require('../dist/repositories/settings-repository');
  const { auditRepository: audit } = require('../dist/repositories/audit-repository');
  const { hashArgon2idPassword } = require('../dist/main/auth-password');
  const password = crypto.randomUUID() + 'X!9a';
  const hash = await hashArgon2idPassword(password);
  const admin = 'wbr-admin';
  const reader = 'wbr-reader';
  function add(name, role) {
    return Number(db.prepare('INSERT INTO users (username,display_name,password_hash,role,is_active,created_at) VALUES (?,?,?,?,1,?)')
      .run(name, name, hash, role, new Date().toISOString()).lastInsertRowid);
  }
  const adminId = add(admin, 'admin');
  const userId = add(reader, 'operator');
  const file = path.join(dir, 'example.xlsx');
  XLSX.writeFile(makeWorkbook(XLSX), file, { cellStyles: true });
  const held = fs.readFileSync(file);
  const scheduler = { picks: 0, onSelect: null };
  let valid = true, grace = false, device = 'synthetic-only', expired = false;
  const access = new WorkbookReviewAccess(ctx, {
    current: () => ({ valid, in_grace_period: grace, expires_at: new Date(Date.now() + (expired ? -1 : 86400000)).toISOString() }),
    device: () => device,
  });
  const pick = async () => { scheduler.picks++; return file; };
  const select = async () => { if (scheduler.onSelect) scheduler.onSelect(); return 0; };
  withAuthGate(() => {
    registerAuthHandlers(ctx);
    const { WorkbookReviewReader } = require('../dist/services/workbook-review-service');
    const readerFixture = new WorkbookReviewReader(require('./fixtures/workbook-review-synthetic-host.cjs'));
    registerWorkbookReviewHandlers(ctx, access, pick, select, readerFixture);
  });
  const win = new BrowserWindow({ show: false, webPreferences: {
    preload: path.resolve(__dirname, '../dist/main/preload.js'), sandbox: true,
    contextIsolation: true, nodeIntegration: false,
  } });
  identity.setMainWindow(win);
  try {
    await win.loadURL('data:text/html;charset=utf-8,<main id="review"></main>');
    const call = (method, ...args) =>
      win.webContents.executeJavaScript('window.api.' + method + '(...' + JSON.stringify(args) + ')');
    const review = data => call('historian.workbookReview', data);
    const manage = data => call('historian.manageWorkbookReview', data);
    const login = async name => assert.equal((await call('auth.login', name, password)).ok, true);
    const op = 'workbook.review.manage';
    const token = async () => {
      const t = await call('auth.requestCapability', password, op);
      assert.equal(t.ok, true, t.errorCode);
      return t.data.token;
    };
    const grant = (previousId, t) => manage({ op: 'change', userId, previousId, token: t });
    const describe = () => manage({ op:'describe', userId });
    const count = () => ['analysis_tasks','production_batches','historian_import_batches']
      .map(table => db.prepare('SELECT COUNT(*) AS n FROM ' + table).get().n);
    const initial = count();
    const open = () => review({ op:'open' });
    const denied = async (result, code = 'REVIEW_DENIED') => {
      const response = await result;
      assert.equal(response.errorCode, code, JSON.stringify(response).slice(0,200));
      assert.equal(response.data, undefined);
    };
    await denied(open(), 'UNAUTHORIZED');
    await login(admin);
    settings.set('security_profile', 'single_user');
    await denied(open()); // admin 也无隐式读表权
    await denied(review({op:'open', filePath:file}), 'SCHEMA_VALIDATION_FAILED');
    assert.equal((await call('auth.isStepUpRequired', op)).data.required, true);
    assert.equal((await describe()).data.grantId, null);
    await denied(grant(null, 'not-a-token'), 'CAPABILITY_REQUIRED');
    const save = audit.writeAuditLog;
    const unlucky = await token();
    try {
      audit.writeAuditLog = () => { throw Error('audit unavailable'); };
      await denied(grant(null, unlucky), 'REVIEW_UNAVAILABLE');
    } finally { audit.writeAuditLog = save; }
    assert.equal((await describe()).data.grantId, null);
    const good = await token();
    assert.equal((await grant(null, good)).data.granted, true);
    await denied(grant(null, good), 'CAPABILITY_REQUIRED');
    const grantId = (await describe()).data.grantId;
    assert.ok(grantId);
    await denied(grant(null, await token()), 'REVIEW_CONFLICT');
    db.prepare("UPDATE users SET role='operator' WHERE id=?").run(adminId);
    await denied(describe());
    db.prepare("UPDATE users SET role='admin' WHERE id=?").run(adminId);
    await login(reader);
    await denied(describe());
    await denied(call('auth.requestCapability', password, op), 'UNAUTHORIZED');
    // 未注入许可的原始服务走正常签名核验，该隔离库无真实证件，必须拒绝。
    assert.throws(() => new WorkbookReviewAccess(ctx).permit(), e => e.errorCode === 'REVIEW_DENIED');
    settings.set('security_profile', 'controlled');
    await denied(open());
    settings.delete('security_profile');
    await denied(open(), 'REVIEW_UNAVAILABLE');
    settings.set('security_profile', 'invalid');
    await denied(open(), 'REVIEW_UNAVAILABLE');
    settings.set('security_profile', 'single_user');
    valid = false; await denied(open()); valid = true;
    grace = true; await denied(open()); grace = false;
    expired = true; await denied(open()); expired = false;
    device = 'changed'; await denied(open()); device = 'synthetic-only';
    db.prepare('UPDATE users SET is_active=0 WHERE id=?').run(userId);
    await denied(open());
    db.prepare('UPDATE users SET is_active=1 WHERE id=?').run(userId);
    assert.equal(scheduler.picks, 0);
    const first = await open();
    assert.equal(first.ok, true, first.errorCode);
    assert.equal(first.data.filePath, undefined);
    assert.equal(first.data.sheet.name, '明细');
    const id = first.data.id;
    const spec = { period:0, metric:3, batch:1, group:2, before:'2026-11', after:'2026-12',
      unit:'percent', sameDefinition:true, sameCoverage:true };
    const result = await review({ op:'compare', id, spec });
    assert.equal(result.ok, true, result.errorCode);
    assert.ok(Math.abs(result.data.before - 94) < 1e-10);
    assert.ok(Math.abs(result.data.after - 89) < 1e-10);
    assert.ok(Math.abs(result.data.fixedMixAfter - 95) < 1e-10);
    await denied(review({op:'compare', id, spec:{...spec, sameCoverage:false}}), 'REVIEW_COVERAGE');
    assert.equal((await review({ op:'verify', id })).ok, true);
    await call('auth.lock');
    await login(reader);
    await denied(review({op:'verify', id}), 'REVIEW_CHANGED'); // 注销即清表，旧 id 已不存在
    scheduler.onSelect = () => settings.set('security_profile', 'controlled');
    await denied(open());
    scheduler.onSelect = null;
    settings.set('security_profile', 'single_user');
    // 同一隐藏窗口中加载产品的实际局部组件；只有翻译壳使用恒等函数。
    const renderer = fs.readFileSync(path.resolve(__dirname, '../src/renderer/pages/data-gateway/workbook-review.js'), 'utf8');
    const render = script => win.webContents.executeJavaScript(script);
    const until = async predicate => {
      const start = Date.now();
      while (!(await render(predicate))) {
        if (Date.now() - start > 10000) throw Error('UI timeout: ' + predicate + ' / ' +
          (await render("document.getElementById('review').textContent")).slice(0,320));
        await new Promise(resolve => setTimeout(resolve, 40));
      }
    };
    await render('window.t=k=>k;\n' + renderer + '\nwindow.GwWorkbookReview.render(document.getElementById("review"));true;');
    await until("document.getElementById('gw-workbook-open')?.disabled===false");
    await render("document.getElementById('gw-workbook-open').click()");
    await until("!!document.getElementById('gw-workbook-compare')");
    await render("document.getElementById('gw-workbook-definition').click(); document.getElementById('gw-workbook-coverage').click(); document.getElementById('gw-workbook-unit').value='percent'; document.getElementById('gw-workbook-compare').click()");
    await until("document.getElementById('gw-workbook-result')?.textContent.includes('95')");
    const displayed = await render("document.getElementById('gw-workbook-result').textContent");
    assert.ok(displayed.includes('94') && displayed.includes('89'));
    settings.set('security_profile', 'controlled');
    await until("!document.getElementById('gw-workbook-compare')");
    assert.equal(await render("document.getElementById('review').textContent.includes('2026-11')"), false);
    await render('window.GwWorkbookReview.dispose()');
    settings.set('security_profile', 'single_user');
    console.log('PASS workbook local component: open, calculate, revalidate and clear on profile change');
    const second = await open();
    assert.equal(second.ok, true);
    await login(admin);
    assert.equal((await grant(grantId, await token())).data.granted, false);
    await login(reader);
    await denied(review({ op:'verify', id:second.data.id }), 'REVIEW_CHANGED');
    await denied(open());
    assert.deepEqual(count(), initial);
    assert.deepEqual(held, fs.readFileSync(file));
    console.log('PASS workbook real Electron+preload+IPC / isolated SQLite+Argon2 / signed license absent denied / synthetic positive license and picker / no task-batch-import writes');
  } finally {
    win.destroy();
    identity.setCurrentUser(null);
    database.closeDatabase();
    try { fs.rmSync(dir, { recursive:true, force:true }); } catch { /* Electron still owns the temporary profile. */ }
  }
}
app.whenReady().then(run).then(() => app.exit(0)).catch(e => { console.error(e); app.exit(1); });
