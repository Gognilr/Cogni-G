/**
 * V6.7 阶段 10 · **J71 真正的换机恢复**（装机态，分三阶段）。
 *
 * ## 为什么必须真的换机
 * J71 的缺陷本体是「验证根（本机锚 `backup-trust-anchor.v1.enc` + `Local State`）随 userData
 * 一起被清掉」。**同一台机器上不清数据的"恢复"证明不了它**——那正是源码注释里早已处理过的
 * **同机回滚**（锚被特意迁到 userData 外置文件，就是为了恢复替换主库时不丢验证根）。
 *
 * ## 三阶段（中间必须清数据卸载 + 重装）
 *   --phase=backup   在现装机上建账号与备份，拷走三个文件，记下备份前业务计数
 *   （人工/脚本：COGNIG_UNINSTALL_DELETE_DATA=1 卸载 → 重装）
 *   --phase=restore  断言"锚确实没了"（换机凭据），再只拿那三个文件恢复，计数逐项对上
 *
 * ⚠ 本脚本给 `COGNIG_RUNTIME_MODE=DEVELOPMENT` 起应用：J71 测的是**备份恢复跨安装**，
 *   不是首启模式选择（那是 J3，另有取证）。给了环境变量首启第一屏就不出现，
 *   Playwright 才连得上——这不绕开 J71 的缺陷本体，锚该没有还是没有。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const Database = require('better-sqlite3');
const { _electron } = require('playwright');

const OUT_DIR = path.join(__dirname, '..', '运行产物');
const EXE = 'C:/Users/Administrator/AppData/Local/Programs/CogniG/CogniG.exe';
const KEEP_DIR = 'E:/CogniG-userdata-backup-20260919/产品备份';
const BACKUP_PASSWORD = 'CogniGBackup2026!';
const ADMIN = { display: '李工', username: 'admin', password: 'CogniG2026' };
const STATE = path.join(OUT_DIR, 'stage10-j71-state.json');

const phase = (process.argv.find(a => a.startsWith('--phase=')) || '').split('=')[1] || '';
const results = [];
const rec = (name, ok, detail) => results.push({ name, ok, detail: detail === undefined ? null : detail });
const withTimeout = (p, ms, l) => Promise.race([p,
  new Promise((_, rej) => setTimeout(() => rej(new Error(`${l} 超时 ${ms}ms`)), ms))]);

function dataDir() {
  const marker = path.join(process.env.APPDATA, '工智策', 'uninstall-data-dir.txt');
  return fs.existsSync(marker) ? fs.readFileSync(marker, 'utf-8').trim().split(/\r?\n/)[0] : null;
}

/** WAL 三件套整组拷——只拷主库＝悄悄退回上一次 checkpoint，零报错。 */
function snapshot(tag) {
  const dir = dataDir();
  if (!dir) return null;
  const dst = path.join(OUT_DIR, `stage10-j71-${tag}`);
  fs.mkdirSync(dst, { recursive: true });
  const triple = ['chemical-decision.db', 'chemical-decision.db-wal', 'chemical-decision.db-shm'];
  for (const f of triple) { const t = path.join(dst, f); if (fs.existsSync(t)) fs.unlinkSync(t); }
  for (const f of triple) {
    const s = path.join(dir, f);
    if (fs.existsSync(s)) fs.copyFileSync(s, path.join(dst, f));
  }
  return path.join(dst, 'chemical-decision.db');
}

function counts(dbPath) {
  const db = new Database(dbPath, { readonly: true });
  const one = (sql) => { try { return Number(db.prepare(sql).get().n || 0); } catch { return -1; } };
  const out = {
    users: one('SELECT COUNT(*) AS n FROM users'),
    analysis_tasks: one('SELECT COUNT(*) AS n FROM analysis_tasks'),
    historian_samples: one('SELECT COUNT(*) AS n FROM historian_samples'),
    field_dictionary: one('SELECT COUNT(*) AS n FROM field_dictionary'),
    cp_graph_nodes: one('SELECT COUNT(*) AS n FROM cp_graph_nodes'),
    process_defs: one('SELECT COUNT(*) AS n FROM process_defs'),
  };
  db.close();
  return out;
}

async function boot(expectInit) {
  const app = await withTimeout(_electron.launch({
    executablePath: EXE,
    args: ['--disable-gpu', '--no-sandbox'],
    cwd: path.dirname(EXE),
    env: { ...process.env, COGNIG_RUNTIME_MODE: 'DEVELOPMENT' },
  }), 150000, '应用启动');
  const win = await withTimeout(app.firstWindow(), 150000, '首个窗口');
  win.on('dialog', d => d.dismiss().catch(() => {}));
  await win.waitForSelector('#authOverlay', { state: 'visible', timeout: 120000 });
  if (expectInit) {
    await win.waitForSelector('#initDisplayName', { state: 'visible', timeout: 90000 });
    await win.fill('#initDisplayName', ADMIN.display);
    await win.fill('#initUsername', ADMIN.username);
    await win.fill('#initPassword', ADMIN.password);
    await win.fill('#initPasswordConfirm', ADMIN.password);
  } else {
    await win.waitForSelector('#authUsername', { state: 'visible', timeout: 90000 });
    await win.fill('#authUsername', ADMIN.username);
    await win.fill('#authPassword', ADMIN.password);
  }
  await win.click('#authSubmitBtn');
  await win.waitForFunction(() => {
    const hidden = (id) => {
      const n = document.getElementById(id);
      return !n || getComputedStyle(n).display === 'none' || getComputedStyle(n).visibility === 'hidden';
    };
    return hidden('authOverlay') && hidden('startupOverlay');
  }, undefined, { timeout: 150000 });
  await win.waitForTimeout(3000);
  // 开户后弹的首次使用向导会拦住整个界面（坑 ⑫）
  await win.evaluate(() => { try { if (typeof closeModal === 'function') closeModal(); } catch (e) { /* ignore */ } });
  return { app, win };
}

/** 走真 IPC 取一次性 capability token（与界面同一条通道，不是绕过鉴权）。 */
async function capToken(win, op) {
  return win.evaluate(async ({ o, pwd }) => {
    const r = await window.api.auth.requestCapability(pwd, o);
    return (r && r.ok && r.data) ? r.data.token : null;
  }, { o: op, pwd: ADMIN.password });
}

/** 主进程侧桩掉文件对话框（引导库坑 ⑤）：被选中的文件是真的，只是不必有人去点。 */
async function stubDialogs(app, savePath, openPath) {
  await app.evaluate(({ dialog }, p) => {
    if (p.save) dialog.showSaveDialog = async () => ({ canceled: false, filePath: p.save });
    if (p.open) {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p.open] });
      dialog.showOpenDialogSync = () => [p.open];
    }
  }, { save: savePath || null, open: openPath || null });
}

function finish() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const bad = results.filter(r => !r.ok);
  const payload = { tag: `STAGE10-J71-${phase.toUpperCase()}`, at: new Date().toISOString(),
    passed: results.length - bad.length, failed: bad.length, results };
  const out = path.join(OUT_DIR, `stage10-j71-${phase}.json`);
  fs.writeFileSync(out, JSON.stringify(payload, null, 2), 'utf-8');
  console.log(`[STAGE10-J71/${phase}] 通过 ${payload.passed} 项，失败 ${bad.length} 项 → ${out}`);
  for (const r of results) console.log(`  ${r.ok ? '✓' : '✗'} ${r.name}${r.ok ? '' : '：' + JSON.stringify(r.detail)}`);
  setTimeout(() => process.exit(bad.length ? 1 : 0), 1200);
}

async function phaseBackup() {
  fs.mkdirSync(KEEP_DIR, { recursive: true });
  const { app, win } = await boot(true);
  let files = null;
  try {
    const before = counts(snapshot('before'));
    rec('B1 备份前业务计数已记下（恢复后要逐项对上）', before.users > 0 && before.historian_samples > 0, before);

    const setTok = await capToken(win, 'backup:setPassword');
    const setRes = await win.evaluate(async ({ pwd, tok }) => {
      const r = await window.api.backup.setPassword(pwd, tok);
      return r && (r.ok !== false) ? (r.data || r) : r;
    }, { pwd: BACKUP_PASSWORD, tok: setTok });
    rec('B2 设置统一备份密码', !!setRes && setRes.success !== false, setRes);

    const target = path.win32.normalize(path.join(KEEP_DIR, 'j71-crossmachine.cdbenc'));
    for (const p of [target, target.replace(/\.cdbenc$/, '.archive.cdbenc'), target.replace(/\.cdbenc$/, '.mlbak')]) {
      if (fs.existsSync(p)) fs.unlinkSync(p);
    }
    await stubDialogs(app, target, null);
    const mkTok = await capToken(win, 'backup:createWithStored');
    const made = await win.evaluate(async ({ tok }) => {
      const r = await window.api.backup.createWithStored(tok);
      return r && r.data ? r.data : r;
    }, { tok: mkTok });
    rec('B3 通过真 IPC 创建备份', !!made && made.success !== false, made);

    files = (made && made.files) || null;
    if (Array.isArray(files)) {
      for (const f of files) {
        if (fs.existsSync(f)) fs.copyFileSync(f, path.join(KEEP_DIR, path.basename(f)));
      }
    }
    rec('B4 三个备份文件已拷到保管目录（只拿它们去新机器恢复）',
      Array.isArray(files) && files.length === 3
        && files.every(f => fs.existsSync(path.join(KEEP_DIR, path.basename(f)))),
      files);

    fs.writeFileSync(STATE, JSON.stringify({
      before, files: (files || []).map(f => path.basename(f)),
      sha: (files || []).filter(f => fs.existsSync(f))
        .map(f => [path.basename(f), crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex').slice(0, 16)]),
    }, null, 2), 'utf-8');
  } catch (e) {
    rec('B-异常', false, String((e && e.stack) || e));
  } finally {
    await app.close().catch(() => {});
  }
  finish();
}

async function phaseRestore() {
  const state = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, 'utf-8')) : null;
  rec('R0 前置：拿到了 backup 阶段留下的计数与文件清单', !!state, state && state.files);
  if (!state) return finish();

  // ── 换机凭据：必须在**重装后、启动前**确认旧验证根真的没了 ──────────────────
  const dir = dataDir();
  const anchorGone = !dir || !fs.existsSync(path.join(dir, 'backup-trust-anchor.v1.enc'));
  rec('R1 换机凭据：旧的本机信任锚确实不在了（否则测的还是同机回滚）',
    anchorGone, { dataDir: dir, anchor_exists: dir ? fs.existsSync(path.join(dir, 'backup-trust-anchor.v1.enc')) : null });

  const { app, win } = await boot(true);
  try {
    const mainFile = state.files.find(f => f.endsWith('.cdbenc') && !f.endsWith('.archive.cdbenc'));
    const kept = path.join(KEEP_DIR, mainFile);
    rec('R2 只拿那三个文件（它们来自上一台"机器"）', fs.existsSync(kept), kept);

    // `backup:restore(password, token)` 自己弹文件对话框选备份 —— 按坑 ⑤ 在主进程侧打桩，
    // 被选中的文件是真的（就是上一台"机器"拷过来的那份），只是不必有人去点。
    await stubDialogs(app, null, path.win32.normalize(kept));
    const tok = await capToken(win, 'backup:restore');
    const restored = await win.evaluate(async ({ pwd, t }) => {
      const r = await window.api.backup.restore(pwd, t);
      return r && r.data ? r.data : r;
    }, { pwd: BACKUP_PASSWORD, t: tok });
    rec('R3 **跨安装恢复必须成功**（这就是 J71 的全部内容）',
      !!restored && (restored.success === true || restored.state === 'COMMITTED'), restored);
  } catch (e) {
    rec('R-异常', false, String((e && e.stack) || e));
  } finally {
    await app.close().catch(() => {});
    spawnSync(process.execPath, ['-e', 'setTimeout(()=>{},4000)'], { timeout: 9000 });
  }

  try {
    const after = counts(snapshot('after'));
    const before = state.before;
    const same = Object.keys(before).every(k => before[k] === after[k]);
    rec('R4 恢复后业务计数与备份前逐项对上', same, { before, after });
  } catch (e) {
    rec('R4 恢复后业务计数与备份前逐项对上', false, String(e && e.message));
  }
  finish();
}

(async () => {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  if (phase === 'backup') return phaseBackup();
  if (phase === 'restore') return phaseRestore();
  console.error('用法：--phase=backup|restore');
  process.exit(2);
})().catch((e) => { console.error('[STAGE10-J71] 异常：', (e && e.stack) || e); setTimeout(() => process.exit(1), 1200); });
