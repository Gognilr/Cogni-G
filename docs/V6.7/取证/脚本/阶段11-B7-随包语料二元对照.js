/**
 * V6.7 阶段 11 · **B7 装机态二元对照**：随包演示语料在 PRODUCTION 首启下整段跳过。
 *
 * ## 这条欠账为什么挂了三轮
 *
 * 第 2 批修的是 `bootstrap.ts:117`——「新库 + 即将 PRODUCTION ⇒ 随包语料整段跳过」。
 * 但此后三次出包**都没设 `COGNIG_FIELD_TEST_SEED_DB`**，包里根本没有 `resources/seed-db/`，
 * `planSeedDatabaseAction` 一进门就判 `skip_no_corpus` 直接 return，
 * **被修的那条分支在装机态一次都没被执行过**，只有仓库门（反例 5 红在 B7）在守。
 *
 * ## 判据为什么必须是二元对照
 *
 * 清数据卸载后数据目录是空的，库本来就是空的。**「PRODUCTION 组演示计数为 0」单独拿出来恒真**：
 * 下面每一种情况都会给出同样的 0 ——
 *   ① 模式闸真的拦住了（想证的）；② 包里压根没带语料（前三次出包的实际状态）；
 *   ③ 路径拼错；④ 拷贝静默失败；⑤ 语料本身是空的。
 * 所以必须有 A 组：**同一个带语料的包、同一台机、同一条启动命令，只差第一屏那一次选择**，
 * A 组计数非零才把 ②～⑤ 排除干净，B 组那个 0 才有唯一归因。A 组不成立时本脚本判红，不"跳过"。
 *
 * ## 判据落在语料**特有**的标记上，不是"有没有演示数据"
 *
 * DEVELOPMENT 下内置演示种子（J3/J2 那条路）自己也会造数据，只看"计数 > 0"分不清是哪条路。
 * 所以 A 组断言的是随包语料**独有**的指纹：落款文件 `.seed-db-origin.json`、
 * 语料自带的 `v65_*` 账号、语料量级的 `historian_samples`，以及 SeedDB 那两条日志原文。
 *
 * 用法（两组之间必须 `COGNIG_UNINSTALL_DELETE_DATA=1` 清数据卸载 + 重装）：
 *   node docs/V6.7/取证/脚本/阶段11-B7-随包语料二元对照.js --choice=DEVELOPMENT
 *   node docs/V6.7/取证/脚本/阶段11-B7-随包语料二元对照.js --choice=PRODUCTION
 * 产物：docs/V6.7/取证/运行产物/stage11-b7-<choice>.json（不入库）
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const Database = require('better-sqlite3');

const OUT_DIR = path.join(__dirname, '..', '运行产物');
const EXE_DIR = 'C:/Users/Administrator/AppData/Local/Programs/CogniG';
const EXE = path.join(EXE_DIR, 'CogniG.exe');
const BUNDLED_SEED_DIR = path.join(EXE_DIR, 'resources', 'seed-db');
/** 语料身份：出包用的就是 `resources/seed-db/`，这两个数字来自那份库本体。 */
// J84：清洁 field-test seed DB 按审计归档协议写入 1 条跨库锚点后，主库体积更新为
// 198819840 字节；B7 仍以包内主库实文件 + `.seed-db-origin.json` 双重核对，不放宽为仅看计数。
const CORPUS_MAIN_BYTES = 198819840;
const CORPUS_SAMPLES = 216702;
const CORPUS_USER = 'v65_seed_admin';

/** 第一屏按钮顺序 = first-run-mode-prompt.ts 的 MODE_CHOICES 顺序，末位是「先退出」。 */
const BUTTON_INDEX = { PRODUCTION: 0, DEMO: 1, DEVELOPMENT: 2 };

const argChoice = (process.argv.find(a => a.startsWith('--choice=')) || '').split('=')[1] || '';
if (!Object.prototype.hasOwnProperty.call(BUTTON_INDEX, argChoice)) {
  console.error('用法：--choice=PRODUCTION|DEVELOPMENT');
  process.exit(2);
}
const isProd = argChoice === 'PRODUCTION';

const results = [];
function check(name, fn) {
  try { const detail = fn(); results.push({ name, ok: true, detail: detail === undefined ? null : detail }); }
  catch (e) { results.push({ name, ok: false, detail: String((e && e.message) || e) }); }
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }

function ps(script) {
  // ⚠ 不改输出编码时中文窗口标题整片乱码 ⇒「第一屏弹没弹」得出假阴性。
  const prefix = '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; ';
  return execFileSync('powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', prefix + script],
    { encoding: 'utf-8', timeout: 120000 }).trim();
}
function sleep(ms) { spawnSync(process.execPath, ['-e', `setTimeout(()=>{}, ${ms})`], { timeout: ms + 5000 }); }
function killApp() {
  spawnSync('taskkill', ['/IM', 'CogniG.exe', '/T', '/F'], { stdio: 'ignore' });
  sleep(1500);
}
function findShortcut() {
  const candidates = [
    path.join(os.homedir(), 'Desktop', '工智策.lnk'),
    path.join(process.env.PUBLIC || 'C:/Users/Public', 'Desktop', '工智策.lnk'),
    path.join(process.env.APPDATA || '', 'Microsoft/Windows/Start Menu/Programs/工智策.lnk'),
  ];
  for (const p of candidates) if (fs.existsSync(p)) return p;
  return null;
}

function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });

  // ── ⓪ 前置：这个包**真的带了语料**。不成立时后面每条断言都变成恒真 ──────────
  check('P0 装机目录里必须有随包语料（这一条不成立，整轮二元对照恒真）', () => {
    const main = path.join(BUNDLED_SEED_DIR, 'chemical-decision.db');
    assert(fs.existsSync(main), `包里没有 ${main} —— 这就是前三轮的状态：`
      + '`planSeedDatabaseAction` 一进门判 skip_no_corpus，被测的那条分支根本不会被执行');
    const size = fs.statSync(main).size;
    assert(size === CORPUS_MAIN_BYTES, `随包语料主库 ${size} 字节，与预期语料 ${CORPUS_MAIN_BYTES} 不符`);
    return { main, size };
  });

  const lnk = findShortcut();
  let lnkInfo = null;
  check('S1 快捷方式存在且指向装机态 exe', () => {
    assert(lnk, '找不到「工智策」快捷方式');
    const raw = ps(`$s=(New-Object -ComObject WScript.Shell).CreateShortcut('${lnk.replace(/'/g, "''")}');`
      + '@{Target=$s.TargetPath;Args=$s.Arguments} | ConvertTo-Json -Compress');
    lnkInfo = JSON.parse(raw);
    assert(String(lnkInfo.Target).toLowerCase() === EXE.replace(/\//g, '\\').toLowerCase(),
      `快捷方式指向 ${lnkInfo.Target}`);
    assert(!/COGNIG_/i.test(String(lnkInfo.Args || '')), '快捷方式参数里出现 COGNIG_*');
    return lnkInfo;
  });

  killApp();
  check('S2 用快捷方式启动（不自己 spawn exe、不注入任何 COGNIG_*）', () => {
    assert(lnk, '前置 S1 未成立');
    spawnSync('explorer.exe', [lnk.replace(/\//g, '\\')], { stdio: 'ignore' });
    return { launched_via: lnk };
  });

  let dialogTitle = null;
  check('S3 建库之前弹出第一屏', () => {
    for (let i = 0; i < 60; i += 1) {
      const title = ps("$p=Get-Process -Name 'CogniG' -ErrorAction SilentlyContinue "
        + "| Where-Object { $_.MainWindowTitle -ne '' } | Select-Object -First 1; "
        + 'if ($p) { $p.MainWindowTitle } else { "" }');
      if (title && title.indexOf('首次启动') >= 0) { dialogTitle = title; return { title, waited_s: i }; }
      if (title) { dialogTitle = title; break; }
      sleep(1000);
    }
    throw new Error(`没等到第一屏（当前窗口标题：${dialogTitle || '无'}）`);
  });

  check(`S4 在第一屏选「${argChoice}」`, () => {
    const idx = BUTTON_INDEX[argChoice];
    const keys = '{RIGHT}'.repeat(idx) + '{ENTER}';
    const sent = ps('Add-Type -AssemblyName System.Windows.Forms;'
      + "$p=Get-Process -Name 'CogniG' | Where-Object { $_.MainWindowTitle -ne '' } | Select-Object -First 1;"
      + '$w=New-Object -ComObject WScript.Shell; $null=$w.AppActivate($p.Id); Start-Sleep -Milliseconds 700;'
      + `[System.Windows.Forms.SendKeys]::SendWait('${keys}'); 'sent'`);
    assert(sent.indexOf('sent') >= 0, '按键没发出去');
    return { keys, button_index: idx };
  });

  const dataDirFile = path.join(process.env.APPDATA, '工智策', 'uninstall-data-dir.txt');
  let dataDir = null;
  check('S5 应用**建完**库（判据取自启动日志的顺序事实，不去读正在写的库）', () => {
    // ⚠ 两个坑，本轮都亲手踩到：
    //  ① 「库文件出现」≠「建完」：文件在 `initDatabase()` 第一行就存在，那时迁移一行没跑。
    //  ② **也不能靠"边写边拷一份出来读"**：应用正在写时把 `.db/-wal/-shm` 逐个拷走，
    //     拿到的三件套互不一致——本轮第一版就这么卡在「探针库主文件只有 4096 字节、
    //     内容全在 WAL 里」，等满 240s 判红，而真实的库其实早就建好了（S6~S10 全绿）。
    //     判据红在了错误的地方，这正是要避免的形态。
    // 改判据：读 `logs/app.log`。按 `bootstrapApp()` 的顺序，
    // `[ML] 已启动` / `[Smoke]` 出现时，`seedBundledDatabase → initDatabase → initializeSeedData`
    // **必然**都已走完（源码 bootstrap.ts:643-692），这是顺序事实，不是等待猜测。
    for (let i = 0; i < 240; i += 1) {
      if (fs.existsSync(dataDirFile)) {
        dataDir = fs.readFileSync(dataDirFile, 'utf-8').trim().split(/\r?\n/)[0];
        const logFile = dataDir && path.join(dataDir, 'logs', 'app.log');
        if (logFile && fs.existsSync(logFile)) {
          const text = fs.readFileSync(logFile, 'utf-8');
          if (/\[ML\] 已启动|\[Smoke\]/.test(text)) { sleep(5000); return { data_dir: dataDir, waited_s: i }; }
        }
      }
      sleep(1000);
    }
    throw new Error(`等了 240s 也没等到启动走完（data_dir=${dataDir || '未知'}）`);
  });

  let db = null;
  let snapDir = null;
  check('S6 取一致库快照（WAL 三件套整组；只拷主库＝悄悄退回上次 checkpoint）', () => {
    assert(dataDir, '前置 S5 未成立');
    killApp();
    sleep(3000);
    snapDir = path.join(OUT_DIR, `stage11-b7-snapshot-${argChoice}`);
    fs.mkdirSync(snapDir, { recursive: true });
    const triple = ['chemical-decision.db', 'chemical-decision.db-wal', 'chemical-decision.db-shm'];
    for (const f of triple) { const t = path.join(snapDir, f); if (fs.existsSync(t)) fs.unlinkSync(t); }
    const copied = [];
    for (const f of triple) {
      const s = path.join(dataDir, f);
      if (fs.existsSync(s)) { fs.copyFileSync(s, path.join(snapDir, f)); copied.push(f); }
    }
    db = new Database(path.join(snapDir, 'chemical-decision.db'), { readonly: true });
    return { snapshot: snapDir, copied };
  });

  let stamp = null;
  check(isProd
    ? 'S7 PRODUCTION：**不得**留下随包语料落款 `.seed-db-origin.json`'
    : 'S7 DEVELOPMENT：必须留下随包语料落款，且落款指向的就是本包那份语料', () => {
    assert(dataDir, '前置 S5 未成立');
    const f = path.join(dataDir, '.seed-db-origin.json');
    const exists = fs.existsSync(f);
    if (isProd) { assert(!exists, `PRODUCTION 下仍写了落款：${exists ? fs.readFileSync(f, 'utf-8') : ''}`); return { exists: false }; }
    assert(exists, '没有落款 ⇒ 这台机器上随包语料这条路根本没走（A 组不成立，B 组的 0 作废）');
    stamp = JSON.parse(fs.readFileSync(f, 'utf-8'));
    assert(stamp.mainSize === CORPUS_MAIN_BYTES,
      `落款里的语料大小 ${stamp.mainSize} 不是本包那份 ${CORPUS_MAIN_BYTES}`);
    return stamp;
  });

  let marks = null;
  check('S8 语料**特有**指纹（不是"有没有演示数据"——内置演示种子自己也会造数据）', () => {
    assert(db, '前置 S6 未成立');
    const one = (sql) => Number((db.prepare(sql).get() || {}).n || 0);
    marks = {
      users: one('SELECT COUNT(*) AS n FROM users'),
      corpus_user: one(`SELECT COUNT(*) AS n FROM users WHERE username='${CORPUS_USER}'`),
      historian_samples: one('SELECT COUNT(*) AS n FROM historian_samples'),
      main_db_bytes: fs.statSync(path.join(snapDir, 'chemical-decision.db')).size,
    };
    return marks;
  });

  check(isProd
    ? 'S9 PRODUCTION：语料指纹必须一条都没有（对照组 A 证明它不恒真）'
    : 'S9 DEVELOPMENT 对照组：语料指纹必须**真的**在库里', () => {
    assert(marks, '前置 S8 未成立');
    if (isProd) {
      assert(marks.corpus_user === 0, `PRODUCTION 库里出现语料账号 ${CORPUS_USER}`);
      assert(marks.historian_samples === 0, `PRODUCTION 库里有 ${marks.historian_samples} 条样本`);
      assert(marks.main_db_bytes < CORPUS_MAIN_BYTES / 4,
        `PRODUCTION 主库 ${marks.main_db_bytes} 字节，接近语料体量，像是被植入了`);
      return marks;
    }
    assert(marks.corpus_user === 1, `语料账号 ${CORPUS_USER} 不在库里 —— 植入这条路没走`);
    assert(marks.historian_samples >= CORPUS_SAMPLES,
      `样本 ${marks.historian_samples} < 语料量级 ${CORPUS_SAMPLES}`);
    return marks;
  });

  check('S10 SeedDB 日志必须说清它走的是哪条分支（归因证据，不是感觉）', () => {
    assert(dataDir, '前置 S5 未成立');
    const logFile = path.join(dataDir, 'logs', 'app.log');
    assert(fs.existsSync(logFile), `没有日志文件 ${logFile}`);
    const text = fs.readFileSync(logFile, 'utf-8');
    const planted = /已植入随包/.test(text);
    const skipped = /随包演示语料整段跳过/.test(text);
    if (isProd) {
      assert(skipped, '日志里没有「随包演示语料整段跳过」——'
        + '若它走的是 skip_no_corpus（包没带语料）会一声不吭，那正是要排除的那种 0');
      assert(!planted, '日志里出现了「已植入随包」');
      return { skipped, planted };
    }
    assert(planted, '日志里没有「已植入随包」');
    assert(!skipped, 'DEVELOPMENT 下却打了「整段跳过」');
    return { skipped, planted };
  });

  const failed = results.filter(r => !r.ok);
  const payload = {
    tag: 'STAGE11-B7-BUNDLED-CORPUS',
    choice: argChoice,
    at: new Date().toISOString(),
    exe: EXE,
    shortcut: lnk,
    data_dir: dataDir,
    stamp,
    marks,
    passed: results.length - failed.length,
    failed: failed.length,
    results,
  };
  const outFile = path.join(OUT_DIR, `stage11-b7-${argChoice}.json`);
  fs.writeFileSync(outFile, JSON.stringify(payload, null, 2), 'utf-8');
  console.log(`[STAGE11-B7/${argChoice}] 通过 ${payload.passed} 项，失败 ${failed.length} 项 → ${outFile}`);
  for (const r of results) console.log(`  ${r.ok ? '✓' : '✗'} ${r.name}${r.ok ? '' : '：' + r.detail}`);
  process.exit(failed.length ? 1 : 0);
}

try { main(); } catch (e) { console.error('[STAGE11-B7] 异常：', (e && e.stack) || e); process.exit(1); }
