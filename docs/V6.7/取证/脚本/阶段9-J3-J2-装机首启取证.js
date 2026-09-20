/**
 * V6.7 第 2 批 · 族 1「首启」装机态取证（J3 / J2 / J77 的 J3 部分）。
 *
 * ## 为什么这份取证只能在装机态做
 *
 * J3 的缺陷本体是「**桌面快捷方式不带环境变量** ⇒ 客户双击必落 DEVELOPMENT」。
 * 所以取证必须满足两条，缺一条结论就不成立：
 *   ① **启动动作是快捷方式本身**（`explorer.exe <lnk>`），不是我自己 spawn 那个 exe——
 *      我一旦自己起进程，就同时接管了命令行与环境块，被测的那条路径就不在场了；
 *   ② **不注入任何 `COGNIG_*` 环境变量**。⚠ 仓库里的 `真机取证引导库.boot()` 会注入
 *      `COGNIG_RUNTIME_MODE=PRODUCTION`，用它取证恰好绕开缺陷本体，所以本脚本不用它。
 *   ③ 同理，`--user-data-dir` 一类开发者路径也不算：`bootstrap.ts:106` 在
 *      `GZT_SMOKE_USERDATA` 下会让随包语料植入整段早退，那正是案发现场。
 *
 * ## 判据怎么才不恒真
 *
 * 「PRODUCTION 下演示计数为 0」在全新空库上**本来就是 0**。所以本脚本设计成
 * **二元对照**：同一个安装包、同一台机器、同一条启动命令，**只差第一屏那一次选择**。
 *   · A 组（`--choice=DEVELOPMENT`）：必须**真的植入**演示数据（计数 > 0）；
 *   · B 组（`--choice=PRODUCTION`）：必须一条都没有（计数 = 0）。
 * A 组不成立时 B 组的结论作废——脚本会直接把它判红，而不是"跳过"。
 *
 * ## 用法（两组之间必须清数据卸载，否则语料整体跳过、库还是上一组那个）
 *   node docs/V6.7/取证/脚本/阶段9-J3-J2-装机首启取证.js --choice=DEVELOPMENT
 *   node docs/V6.7/取证/脚本/阶段9-J3-J2-装机首启取证.js --choice=PRODUCTION
 * 产物写 docs/V6.7/取证/运行产物/stage9-first-run-<choice>.json（不入库）。
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const Database = require('better-sqlite3');

const ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const OUT_DIR = path.join(__dirname, '..', '运行产物');
const EXE_DIR = 'C:/Users/Administrator/AppData/Local/Programs/CogniG';
const EXE = path.join(EXE_DIR, 'CogniG.exe');

/** 第一屏按钮顺序 = first-run-mode-prompt.ts 的 MODE_CHOICES 顺序，末位是「先退出」。 */
const BUTTON_INDEX = { PRODUCTION: 0, DEMO: 1, DEVELOPMENT: 2 };

const argChoice = (process.argv.find(a => a.startsWith('--choice=')) || '').split('=')[1] || '';
if (!Object.prototype.hasOwnProperty.call(BUTTON_INDEX, argChoice)) {
  console.error('用法：--choice=PRODUCTION|DEMO|DEVELOPMENT');
  process.exit(2);
}

const results = [];
function check(name, fn) {
  try { const detail = fn(); results.push({ name, ok: true, detail: detail === undefined ? null : detail }); }
  catch (e) { results.push({ name, ok: false, detail: String((e && e.message) || e) }); }
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }

function ps(script) {
  // ⚠ 取证坑：不改输出编码时，中文窗口标题在默认代码页下整片乱码，
  // 于是"标题里有没有『首次启动』"这条判据会得出**假阴性**——第一屏明明弹了，却被判成没弹。
  const prefix = '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; ';
  return execFileSync('powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', prefix + script],
    { encoding: 'utf-8', timeout: 120000 }).trim();
}

function sleep(ms) { spawnSync(process.execPath, ['-e', `setTimeout(()=>{}, ${ms})`], { timeout: ms + 5000 }); }

/** 关掉所有在跑的实例——否则单实例锁会让「快捷方式启动」变成「唤醒已有窗口」。 */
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
  const lnk = findShortcut();

  // ── ① 快捷方式本身：目标是装机态 exe，且不可能携带任何环境变量 ─────────────
  let lnkInfo = null;
  check('S1 桌面/开始菜单快捷方式存在，且指向装机态 exe', () => {
    assert(lnk, '找不到「工智策」快捷方式——客户双击的就是它，没有它整条取证不成立');
    const raw = ps(`$s=(New-Object -ComObject WScript.Shell).CreateShortcut('${lnk.replace(/'/g, "''")}');`
      + `@{Target=$s.TargetPath;Args=$s.Arguments;WorkDir=$s.WorkingDirectory} | ConvertTo-Json -Compress`);
    lnkInfo = JSON.parse(raw);
    assert(String(lnkInfo.Target).toLowerCase() === EXE.replace(/\//g, '\\').toLowerCase(),
      `快捷方式指向 ${lnkInfo.Target}，不是装机态 exe`);
    return lnkInfo;
  });

  check('S2 快捷方式不带任何 COGNIG_* —— 这就是 J3 的缺陷前提', () => {
    assert(lnkInfo, '前置 S1 未成立');
    const args = String(lnkInfo.Args || '');
    assert(!/COGNIG_/i.test(args), `快捷方式参数里出现了 COGNIG_*：${args}`);
    // Windows 的 .lnk 结构里根本没有"环境变量"这一项（只有目标/参数/工作目录/图标等）。
    // 所以"让客户去设 COGNIG_RUNTIME_MODE"在双击这条路上**结构上就不可能**成立。
    return { arguments: args, note: 'lnk 无环境变量字段' };
  });

  // ── ② 用快捷方式真的启动，并在第一屏作答 ──────────────────────────────────
  killApp();
  check('S3 通过快捷方式启动（不是自己 spawn exe，不注入任何环境变量）', () => {
    assert(lnk, '前置 S1 未成立');
    // explorer.exe 打开 lnk = 与用户双击同一条路径；进程的环境块继承自 explorer，
    // 而不是继承自这个取证脚本。
    spawnSync('explorer.exe', [lnk.replace(/\//g, '\\')], { stdio: 'ignore' });
    return { launched_via: lnk };
  });

  let dialogTitle = null;
  check('S4 建库之前弹出第一屏「这台机器怎么用」', () => {
    for (let i = 0; i < 60; i += 1) {
      const title = ps("$p=Get-Process -Name 'CogniG' -ErrorAction SilentlyContinue "
        + "| Where-Object { $_.MainWindowTitle -ne '' } | Select-Object -First 1; "
        + 'if ($p) { $p.MainWindowTitle } else { "" }');
      if (title && title.indexOf('首次启动') >= 0) { dialogTitle = title; return { title, waited_s: i }; }
      if (title) { dialogTitle = title; break; }
      sleep(1000);
    }
    throw new Error(`没等到第一屏（当前窗口标题：${dialogTitle || '无'}）——`
      + '要么没问就建库了，要么应用没起来');
  });

  check(`S5 在第一屏选「${argChoice}」`, () => {
    const idx = BUTTON_INDEX[argChoice];
    const keys = '{RIGHT}'.repeat(idx) + '{ENTER}';
    const script = "Add-Type -AssemblyName System.Windows.Forms;"
      + "$p=Get-Process -Name 'CogniG' | Where-Object { $_.MainWindowTitle -ne '' } | Select-Object -First 1;"
      + '$w=New-Object -ComObject WScript.Shell; $null=$w.AppActivate($p.Id); Start-Sleep -Milliseconds 700;'
      + `[System.Windows.Forms.SendKeys]::SendWait('${keys}'); 'sent'`;
    const sent = ps(script);
    assert(sent.indexOf('sent') >= 0, '按键没发出去');
    return { keys, button_index: idx };
  });

  // ── ③ 应用继续启动、建库；等库文件出现 ────────────────────────────────────
  const dataDirFile = path.join(process.env.APPDATA, '工智策', 'uninstall-data-dir.txt');
  let dataDir = null;
  check('S6 应用继续启动并**建完**库（数据目录以 uninstall-data-dir.txt 为权威来源）', () => {
    // ⚠ 判据必须是「建完」而不是「库文件出现」：文件在 initDatabase 的第一行就存在了，
    // 那一刻迁移一行都没跑。按"文件在"就去杀进程，拿到的是一个半成品库——
    // 表和列都还没有，后面每一条断言都会红在错误的地方（本脚本第一版就这么假红过一次）。
    const probeDir = path.join(os.tmpdir(), 'cognig-stage9-probe');
    for (let i = 0; i < 180; i += 1) {
      if (fs.existsSync(dataDirFile)) {
        dataDir = fs.readFileSync(dataDirFile, 'utf-8').trim().split(/\r?\n/)[0];
        const main = dataDir && path.join(dataDir, 'chemical-decision.db');
        if (main && fs.existsSync(main)) {
          try {
            fs.mkdirSync(probeDir, { recursive: true });
            for (const f of ['chemical-decision.db', 'chemical-decision.db-wal', 'chemical-decision.db-shm']) {
              const t = path.join(probeDir, f);
              if (fs.existsSync(t)) fs.unlinkSync(t);
              const s = path.join(dataDir, f);
              if (fs.existsSync(s)) fs.copyFileSync(s, t);
            }
            const probe = new Database(path.join(probeDir, 'chemical-decision.db'), { readonly: true });
            const ready = probe.prepare(
              "SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='historian_samples'"
            ).get();
            const profile = ready
              ? probe.prepare('SELECT mode FROM system_runtime_profiles WHERE is_active = 1').get()
              : null;
            probe.close();
            // 再多等一轮：种子（initializeSeedData）在 initDatabase 之后才跑，
            // 只等到运行模式档案就收手，会把演示数据数成 0。
            if (profile) { sleep(20000); return { data_dir: dataDir, waited_s: i, mode_seen: profile.mode }; }
          } catch (e) { /* 正在写，下一轮再看 */ }
        }
      }
      sleep(1000);
    }
    throw new Error(`等了 180s 也没等到库建完（data_dir=${dataDir || '未知'}）`);
  });

  // ── ④ 读库取证。WAL 三件套整组拷，否则悄悄退回上一次 checkpoint ──────────
  let db = null;
  check('S7 取一致库快照（WAL 三件套整组，且先清目标端旧文件）', () => {
    assert(dataDir, '前置 S6 未成立');
    killApp(); // 让它 checkpoint 并释放锁
    sleep(3000);
    const snapDir = path.join(OUT_DIR, `stage9-snapshot-${argChoice}`);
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

  let runtime = null;
  check(`S8 新库的运行模式 = 第一屏所选（${argChoice}），且审计说清是人选的`, () => {
    assert(db, '前置 S7 未成立');
    const row = db.prepare('SELECT mode, created_by, activated_at FROM system_runtime_profiles WHERE is_active = 1').get();
    assert(row, 'system_runtime_profiles 里没有 active 档案');
    runtime = row;
    assert(row.mode === argChoice, `库里的运行模式是 ${row.mode}，不是第一屏所选的 ${argChoice}`);
    const audit = db.prepare(
      "SELECT action_code, detail_json FROM audit_logs WHERE action_code IN ('RUNTIME_PRODUCTION_INITIALIZED','RUNTIME_MODE_INITIALIZED') ORDER BY id LIMIT 1"
    ).get();
    assert(audit, '建库时没有留下运行模式初始化审计');
    const detail = JSON.parse(audit.detail_json || '{}');
    assert(detail.mode_source === 'first_run_prompt',
      `模式来源记成了 ${detail.mode_source}——那说明不是第一屏定的（环境变量或默认值顶掉了）`);
    return { profile: row, audit_action: audit.action_code, mode_source: detail.mode_source };
  });

  let counts = null;
  check('S9 四项演示计数（A/B 两组的对照量，单看一组没有意义）', () => {
    assert(db, '前置 S7 未成立');
    const one = (sql) => Number((db.prepare(sql).get() || {}).n || 0);
    counts = {
      historian_samples: one('SELECT COUNT(*) AS n FROM historian_samples'),
      historian_import_batches: one('SELECT COUNT(*) AS n FROM historian_import_batches'),
      steady_state_windows: one('SELECT COUNT(*) AS n FROM steady_state_windows'),
      demo_tasks: one("SELECT COUNT(*) AS n FROM analysis_tasks WHERE task_source='system_demo_seed'"),
    };
    return counts;
  });

  check(argChoice === 'PRODUCTION'
    ? 'S10 PRODUCTION：四项演示计数必须全 0（对照组 A 证明它不恒真）'
    : 'S10 对照组：演示数据必须真的植入（否则 PRODUCTION 那组的 0 什么都不证明）', () => {
    assert(counts, '前置 S9 未成立');
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    if (argChoice === 'PRODUCTION') {
      assert(total === 0, `PRODUCTION 库里仍有演示数据：${JSON.stringify(counts)}`);
      return { total };
    }
    assert(counts.historian_samples > 0,
      `${argChoice} 下也没植入演示样本（${JSON.stringify(counts)}）——这台机器上这条路根本没走`);
    return { total };
  });

  check('S11 演示行的血缘必须可辨（J2：不得落成「存量数据」、pack_id 不得为 NULL）', () => {
    assert(db, '前置 S7 未成立');
    const rows = db.prepare(
      "SELECT COALESCE(data_origin,'(NULL)') AS origin, COUNT(*) AS n, SUM(CASE WHEN pack_id IS NULL THEN 1 ELSE 0 END) AS null_pack FROM historian_samples GROUP BY 1"
    ).all();
    if (argChoice === 'PRODUCTION') { assert(rows.length === 0, `PRODUCTION 库里有样本：${JSON.stringify(rows)}`); return rows; }
    const NON_EVIDENCE = ['SYNTHETIC_DEMO', 'TEST_ROUNDTRIP', 'TEST_MANUAL'];
    for (const r of rows) {
      assert(NON_EVIDENCE.includes(r.origin),
        `有 ${r.n} 条样本 data_origin=${r.origin}——在界面上它是「存量数据 / 现场数据」，演示角标整体失效`);
      assert(Number(r.null_pack) === 0, `有 ${r.null_pack} 条样本 pack_id 为 NULL，按包清除那条路对它无效`);
    }
    return rows;
  });

  const failed = results.filter(r => !r.ok);
  const payload = {
    tag: 'STAGE9-FIRST-RUN-MODE',
    choice: argChoice,
    at: new Date().toISOString(),
    exe: EXE,
    shortcut: lnk,
    runtime,
    counts,
    passed: results.length - failed.length,
    failed: failed.length,
    results,
  };
  const outFile = path.join(OUT_DIR, `stage9-first-run-${argChoice}.json`);
  fs.writeFileSync(outFile, JSON.stringify(payload, null, 2), 'utf-8');
  console.log(`[STAGE9-FIRST-RUN-MODE/${argChoice}] 通过 ${payload.passed} 项，失败 ${failed.length} 项 → ${outFile}`);
  for (const r of results) console.log(`  ${r.ok ? '✓' : '✗'} ${r.name}${r.ok ? '' : '：' + r.detail}`);
  process.exit(failed.length ? 1 : 0);
}

try { main(); } catch (e) { console.error('[STAGE9-FIRST-RUN-MODE] 异常：', (e && e.stack) || e); process.exit(1); }
