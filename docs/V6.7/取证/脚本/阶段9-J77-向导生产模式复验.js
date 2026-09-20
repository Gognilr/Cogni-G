/**
 * V6.7 J77 装机态**复验**：修复后，PRODUCTION 下的首次使用向导该是什么样。
 *
 * 修复前的实测（同目录两份产物 stage9-j77-wizard-production.json / -step2.json）钉死三件事：
 *   ① 第一步「一键装配」**根本不被拒**（`pack:importBundled` 全链没有运行模式闸），
 *      生产库当场多了 1 个工艺定义 / 36 个字段 / 19 个图谱节点 / 6 条经济条目 / 6 条绑定；
 *   ② 第二步**用户根本点不到**：那 6 条 `econ_items` 让 `demo.status().installed` 变成 true，
 *      向导据此直接跳到第三步、两步都打 ✓；
 *   ③ 第三步写着「**演示工艺与数据已准备好**」，而演示业务数据一条都没有、也装不了。
 *   ⇒ 所以「被拒时说不说人话」这个问题在当时的产品里根本不成立——走不到那个拒绝。
 *
 * 本脚本断言修复后的行为：
 *   · W1 向导仍然弹（它是正当的引导，不该整个藏掉）；
 *   · W2 第一步说的是「标准工艺模板 / 不是现场数据」，不再叫「演示工艺包」；
 *   · W3 第二步**不存在**「安装演示数据」这个按钮（不把人引向必被拒的动作），
 *        并且明说这台机器是正式生产使用、给出下一步该干什么；
 *   · W4 第三步不再宣称「演示工艺与数据已准备好」；
 *   · W5 库侧：演示业务数据仍然是 0（向导没偷偷装成）。
 *
 * 用法：node docs/V6.7/取证/脚本/阶段9-J77-向导生产模式复验.js
 * 前置：装机态已是 PRODUCTION 新库且**尚未开户**（阶段 9 B 组刚跑完的那个库）。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { _electron } = require('playwright');
const Database = require('better-sqlite3');

const OUT_DIR = path.join(__dirname, '..', '运行产物');
const EXE = 'C:/Users/Administrator/AppData/Local/Programs/CogniG/CogniG.exe';
const ADMIN = { display: '李工', username: 'admin', password: 'CogniG2026' };

const results = [];
function record(name, ok, detail) { results.push({ name, ok, detail: detail === undefined ? null : detail }); }
function withTimeout(p, ms, label) {
  return Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`${label} 超时 ${ms}ms`)), ms))]);
}

async function readModal(win) {
  return win.evaluate(() => {
    const dlg = document.getElementById('globalModal');
    if (!dlg || !dlg.open) return null;
    return {
      buttons: Array.from(dlg.querySelectorAll('button')).map(b => b.innerText.trim()).filter(Boolean),
      text: dlg.innerText.replace(/\s+/g, ' ').trim(),
    };
  });
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const dataDir = fs.readFileSync(path.join(process.env.APPDATA, '工智策', 'uninstall-data-dir.txt'), 'utf-8')
    .trim().split(/\r?\n/)[0];
  const pageErrors = [];
  const snapshots = {};

  const app = await withTimeout(_electron.launch({
    executablePath: EXE,
    args: ['--disable-gpu', '--no-sandbox'],
    cwd: path.dirname(EXE),
    env: { ...process.env }, // 不注入任何 COGNIG_*：模式必须来自库里那条 PRODUCTION 档案
  }), 120000, '应用启动');
  const win = await withTimeout(app.firstWindow(), 120000, '首个窗口');
  win.on('pageerror', e => pageErrors.push(String((e && e.stack) || e)));
  win.on('dialog', d => d.dismiss().catch(() => {}));

  try {
    await win.waitForSelector('#authOverlay', { state: 'visible', timeout: 90000 });
    await win.waitForSelector('#initDisplayName', { state: 'visible', timeout: 60000 });
    await win.fill('#initDisplayName', ADMIN.display);
    await win.fill('#initUsername', ADMIN.username);
    await win.fill('#initPassword', ADMIN.password);
    await win.fill('#initPasswordConfirm', ADMIN.password);
    await win.click('#authSubmitBtn');
    await win.waitForFunction(() => {
      const hidden = (id) => {
        const n = document.getElementById(id);
        return !n || getComputedStyle(n).display === 'none' || getComputedStyle(n).visibility === 'hidden';
      };
      return hidden('authOverlay') && hidden('startupOverlay');
    }, undefined, { timeout: 120000 });
    await win.waitForTimeout(4000);

    const mode = await win.evaluate(() => window._runtimeMode);
    record('W0 前置：渲染层看到的运行模式是 PRODUCTION（否则整份复验不成立）', mode === 'PRODUCTION', mode);

    const step1 = await readModal(win);
    snapshots.step1 = step1;
    record('W1 首次使用向导仍然会弹（它是正当引导，不该整个藏掉）', !!step1, step1 && step1.buttons);
    record('W2 第一步说清这是标准工艺模板、不是现场数据（不再叫「演示工艺包」）',
      !!step1 && /标准工艺模板/.test(step1.text) && /不是现场数据/.test(step1.text)
        && !/针状焦演示工艺包/.test(step1.text),
      step1 && step1.text.slice(0, 260));

    // 走到第二步（第一步不点「一键装配」，直接跳过——本复验不再往生产库写工艺包）
    await win.evaluate(() => window._owGoStep(2));
    await win.waitForTimeout(1500);
    const step2 = await readModal(win);
    snapshots.step2 = step2;
    record('W3 第二步不给「安装演示数据」这个必被拒的按钮，并说清原因与下一步',
      !!step2 && !step2.buttons.some(b => /安装演示数据/.test(b))
        && /正式生产使用/.test(step2.text) && /数据接入/.test(step2.text),
      step2);

    await win.evaluate(() => window._owGoStep(3));
    await win.waitForTimeout(1200);
    const step3 = await readModal(win);
    snapshots.step3 = step3;
    record('W4 第三步不再宣称「演示工艺与数据已准备好」',
      !!step3 && !/演示工艺与数据已准备好/.test(step3.text) && /工艺模板已就位/.test(step3.text),
      step3 && step3.text.slice(0, 220));
  } catch (e) {
    record('异常', false, String((e && e.stack) || e));
  }

  let dbFacts = null;
  try {
    await app.close().catch(() => {});
    await new Promise(r => setTimeout(r, 4000));
    const snap = path.join(OUT_DIR, 'stage9-snapshot-J77-recheck');
    fs.mkdirSync(snap, { recursive: true });
    for (const f of ['chemical-decision.db', 'chemical-decision.db-wal', 'chemical-decision.db-shm']) {
      const t = path.join(snap, f);
      if (fs.existsSync(t)) fs.unlinkSync(t);
      const s = path.join(dataDir, f);
      if (fs.existsSync(s)) fs.copyFileSync(s, t);
    }
    const db = new Database(path.join(snap, 'chemical-decision.db'), { readonly: true });
    const one = sql => Number((db.prepare(sql).get() || {}).n || 0);
    dbFacts = {
      runtime_mode: (db.prepare('SELECT mode FROM system_runtime_profiles WHERE is_active=1').get() || {}).mode,
      historian_samples: one('SELECT COUNT(*) AS n FROM historian_samples'),
      demo_tasks: one("SELECT COUNT(*) AS n FROM analysis_tasks WHERE task_source='system_demo_seed'"),
      sop_documents: one('SELECT COUNT(*) AS n FROM sop_documents'),
      process_defs: one('SELECT COUNT(*) AS n FROM process_defs'),
    };
    db.close();
    record('W5 库侧：走完向导后生产库里演示业务数据仍为 0',
      dbFacts.runtime_mode === 'PRODUCTION' && dbFacts.historian_samples === 0
        && dbFacts.demo_tasks === 0 && dbFacts.sop_documents === 0, dbFacts);
  } catch (e) {
    record('W5 库侧：走完向导后生产库里演示业务数据仍为 0', false, String((e && e.message) || e));
  }

  record('W6 零 pageerror', pageErrors.length === 0, pageErrors);

  const failed = results.filter(r => !r.ok);
  const payload = {
    tag: 'STAGE9-J77-RECHECK', at: new Date().toISOString(),
    snapshots, db: dbFacts, page_errors: pageErrors,
    passed: results.length - failed.length, failed: failed.length, results,
  };
  const outFile = path.join(OUT_DIR, 'stage9-j77-wizard-recheck.json');
  fs.writeFileSync(outFile, JSON.stringify(payload, null, 2), 'utf-8');
  console.log(`[STAGE9-J77-RECHECK] 通过 ${payload.passed} 项，失败 ${failed.length} 项 → ${outFile}`);
  for (const r of results) console.log(`  ${r.ok ? '✓' : '✗'} ${r.name}`);
  setTimeout(() => process.exit(failed.length ? 1 : 0), 1500);
}

main().catch((e) => { console.error('[STAGE9-J77-RECHECK] 异常：', (e && e.stack) || e); setTimeout(() => process.exit(1), 1500); });
