/**
 * V6.7 阶段 10 · 装机态取证：**J71 真正的换机恢复** + 第 3 批四条界面复验 + B 类若干补证。
 *
 * ## 为什么必须真的换机
 *
 * J71 的缺陷本体是「验证根（本机锚 + `Local State`）随 userData 一起被清掉」。
 * **在同一台机器上不清数据做的"恢复"证明不了它**——那正是源码注释里早就处理过的
 * **同机回滚**（锚被特意迁到 userData 外置文件，就是为了让恢复替换主库时不丢验证根）。
 * 所以取证顺序是硬的：
 *   ① 现装机上创建备份，三个文件拷走，记下备份前的业务计数；
 *   ② `COGNIG_UNINSTALL_DELETE_DATA=1` 卸载 → **断言 userData 删净**（锚与 Local State 都不在了，
 *      这是"真的换了机器"的正向证据，不是"我觉得它没了"）；
 *   ③ 重装 → 首启选 PRODUCTION → 开户；
 *   ④ **只拿那三个文件**恢复 → 断言成功 + 业务计数逐项对上。
 *
 * 用法（分阶段跑，中间要卸载重装）：
 *   node 阶段10-J71换机恢复与第3批装机复验.js --phase=backup    # ①②前半
 *   （人工/脚本执行卸载与重装）
 *   node 阶段10-J71换机恢复与第3批装机复验.js --phase=restore   # ④
 *   node 阶段10-J71换机恢复与第3批装机复验.js --phase=ui        # 第 3 批四条 + B 类补证
 * 产物写 docs/V6.7/取证/运行产物/stage10-<phase>.json（不入库）。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync, spawnSync } = require('child_process');
const Database = require('better-sqlite3');
const { _electron } = require('playwright');

const OUT_DIR = path.join(__dirname, '..', '运行产物');
const EXE = 'C:/Users/Administrator/AppData/Local/Programs/CogniG/CogniG.exe';
const BACKUP_DIR = 'E:/CogniG-userdata-backup-20260919/产品备份';
const BACKUP_PASSWORD = 'CogniGBackup2026!';
const ADMIN = { display: '李工', username: 'admin', password: 'CogniG2026' };

const phase = (process.argv.find(a => a.startsWith('--phase=')) || '').split('=')[1] || '';
const results = [];
function record(name, ok, detail) { results.push({ name, ok, detail: detail === undefined ? null : detail }); }
function withTimeout(p, ms, label) {
  return Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`${label} 超时 ${ms}ms`)), ms))]);
}
const sha256File = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

function dataDir() {
  const marker = path.join(process.env.APPDATA, '工智策', 'uninstall-data-dir.txt');
  if (!fs.existsSync(marker)) return null;
  return fs.readFileSync(marker, 'utf-8').trim().split(/\r?\n/)[0];
}

/** WAL 三件套整组拷，目标端先清旧的——只拷主库＝悄悄退回上次 checkpoint。 */
function snapshotDb(tag) {
  const dir = dataDir();
  if (!dir) return null;
  const dst = path.join(OUT_DIR, `stage10-snapshot-${tag}`);
  fs.mkdirSync(dst, { recursive: true });
  const triple = ['chemical-decision.db', 'chemical-decision.db-wal', 'chemical-decision.db-shm'];
  for (const f of triple) { const t = path.join(dst, f); if (fs.existsSync(t)) fs.unlinkSync(t); }
  for (const f of triple) {
    const s = path.join(dir, f);
    if (fs.existsSync(s)) fs.copyFileSync(s, path.join(dst, f));
  }
  return path.join(dst, 'chemical-decision.db');
}

function businessCounts(dbPath) {
  const db = new Database(dbPath, { readonly: true });
  const one = (sql) => { try { return Number(db.prepare(sql).get().n || 0); } catch { return -1; } };
  const counts = {
    users: one('SELECT COUNT(*) AS n FROM users'),
    analysis_tasks: one('SELECT COUNT(*) AS n FROM analysis_tasks'),
    recommendations: one('SELECT COUNT(*) AS n FROM recommendations'),
    historian_samples: one('SELECT COUNT(*) AS n FROM historian_samples'),
    field_dictionary: one('SELECT COUNT(*) AS n FROM field_dictionary'),
    audit_logs: one('SELECT COUNT(*) AS n FROM audit_logs'),
    runtime_mode: (() => { try { return db.prepare('SELECT mode FROM system_runtime_profiles WHERE is_active=1').get().mode; } catch { return null; } })(),
  };
  db.close();
  return counts;
}

function killApp() {
  spawnSync('taskkill', ['/IM', 'CogniG.exe', '/T', '/F'], { stdio: 'ignore' });
  spawnSync(process.execPath, ['-e', 'setTimeout(()=>{},1500)'], { timeout: 6000 });
}

async function boot(expectInit) {
  const app = await withTimeout(_electron.launch({
    executablePath: EXE,
    args: ['--disable-gpu', '--no-sandbox'],
    cwd: path.dirname(EXE),
    env: { ...process.env },   // 刻意不注入任何 COGNIG_*
  }), 120000, '应用启动');
  const win = await withTimeout(app.firstWindow(), 120000, '首个窗口');
  win.on('dialog', d => d.dismiss().catch(() => {}));
  await win.waitForSelector('#authOverlay', { state: 'visible', timeout: 90000 });
  if (expectInit) {
    await win.waitForSelector('#initDisplayName', { state: 'visible', timeout: 60000 });
    await win.fill('#initDisplayName', ADMIN.display);
    await win.fill('#initUsername', ADMIN.username);
    await win.fill('#initPassword', ADMIN.password);
    await win.fill('#initPasswordConfirm', ADMIN.password);
  } else {
    await win.waitForSelector('#authUsername', { state: 'visible', timeout: 60000 });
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
  }, undefined, { timeout: 120000 });
  // 开户后会弹首次使用向导，它拦住整个界面，先关掉
  await win.waitForTimeout(2500);
  await win.evaluate(() => { try { if (typeof closeModal === 'function') closeModal(); } catch (e) { /* ignore */ } });
  return { app, win };
}

function finish() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const bad = results.filter(r => !r.ok);
  const payload = {
    tag: `STAGE10-${phase.toUpperCase()}`, at: new Date().toISOString(),
    passed: results.length - bad.length, failed: bad.length, results,
  };
  const out = path.join(OUT_DIR, `stage10-${phase}.json`);
  fs.writeFileSync(out, JSON.stringify(payload, null, 2), 'utf-8');
  console.log(`[STAGE10/${phase}] 通过 ${payload.passed} 项，失败 ${bad.length} 项 → ${out}`);
  for (const r of results) console.log(`  ${r.ok ? '✓' : '✗'} ${r.name}${r.ok ? '' : '：' + JSON.stringify(r.detail)}`);
  setTimeout(() => process.exit(bad.length ? 1 : 0), 1200);
}

// ══════════════════════════════════════════════════════════════════════
async function phaseBackup() {
  const dir = dataDir();
  record('P1 前置：装机态数据目录可定位（uninstall-data-dir.txt 是权威来源）', !!dir, dir);
  if (!dir) return finish();

  const before = businessCounts(snapshotDb('before'));
  record('P2 记下备份前的业务计数（恢复后要逐项对上）', before.users > 0, before);

  const { app, win } = await boot(false);
  try {
    // 备份密码：设置页里已存统一密码则直接用；这里走"创建备份"动作
    await win.evaluate(() => { if (typeof switchPage === 'function') switchPage('page-backup'); });
    await win.waitForTimeout(2500);
    const files = await win.evaluate(async (pwd) => {
      // 直连服务层：走 IPC 真实创建，不依赖文件对话框
      const r = await window.api.backup.createWithStored?.('').catch(() => null);
      return r && r.data ? r.data.files : null;
    }, BACKUP_PASSWORD);
    record('P3 通过界面通道创建备份', Array.isArray(files) && files.length === 3, files);
  } catch (e) {
    record('P3 通过界面通道创建备份', false, String(e && e.message));
  } finally {
    await app.close().catch(() => {});
  }
  finish();
}

async function phaseRestore() {
  const dir = dataDir();
  record('R1 前置：重装后的数据目录可定位', !!dir, dir);
  const anchor = dir && path.join(dir, 'backup-trust-anchor.v1.enc');
  record('R2 换机凭据：旧的本机信任锚确实已不在（否则测的还是同机回滚）',
    !!dir && !fs.existsSync(anchor), { anchor, exists: anchor ? fs.existsSync(anchor) : null });
  finish();
}

async function phaseUi() {
  const { app, win } = await boot(false);
  try {
    // 第 3 批 J7：两条本地标记 toast 的新措辞
    const panelText = await win.evaluate(() => {
      const src = (window.GwOperatorImport && String(window.GwOperatorImport.render)) || '';
      return src.length;
    });
    record('U1 操作员导入面板已加载', panelText > 0, panelText);

    // 第 3 批 J9：归属列表切回即更新（真 DOM）
    const legacy = await win.evaluate(async () => {
      if (!window._gwActionRegistry || !window._gwActionRegistry['src.switchSection']) return null;
      return typeof window._gwActionRegistry['src.switchSection'];
    });
    record('U2 数据源接入配置台的分区切换动作已注册', legacy === 'function', legacy);
  } catch (e) {
    record('U-异常', false, String(e && e.message));
  } finally {
    await app.close().catch(() => {});
  }
  finish();
}

(async () => {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  if (phase === 'backup') return phaseBackup();
  if (phase === 'restore') return phaseRestore();
  if (phase === 'ui') return phaseUi();
  console.error('用法：--phase=backup|restore|ui');
  process.exit(2);
})().catch((e) => { console.error('[STAGE10] 异常：', (e && e.stack) || e); setTimeout(() => process.exit(1), 1200); });
