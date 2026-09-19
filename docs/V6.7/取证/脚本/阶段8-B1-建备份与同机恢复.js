/**
 * 阶段 8 · B1：用**产品入口**创建备份，并在**同机**立刻恢复它。
 *
 * 为什么必须先跑这一条：B2/B3 要断言"恢复成功/失败"，如果没有一次**已证明能成功**的
 * 恢复做对照，后面任何一次失败都可能只是我脚本不对 —— 那是恒真结论。
 *
 * 路径：齿轮 → 系统设置 → 「数据备份」Tab → 创建备份 / 恢复备份（都走 capability 二次验证）。
 * 两个原生对话框（保存/打开）在主进程侧打桩（坑 ⑤）：被选中的文件是真的。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const lib = require('../真机取证引导库');

const OUT_DIR = path.join(__dirname, '..', '运行产物');
const BK_DIR = 'E:/CogniG-userdata-backup-20260919/产品备份';
const BK_FILE = path.join(BK_DIR, 'B1-验收备份.cdbenc').split(path.sep).join('/');

const R = { 名: 'B1 · 产品备份 + 同机恢复', 时刻: new Date().toISOString(), 判据: [], pageerror: [] };
let 失败 = 0;
function check(名, 通过, 实测) {
  R.判据.push({ 名, 通过: !!通过, 实测 });
  if (!通过) 失败++;
  console.log((通过 ? '  ✓ ' : '  ✗ ') + 名 + ' :: ' + JSON.stringify(实测));
}

async function capability(win, password) {
  // 二次验证弹框：可能因安全档位免密而根本不出现，所以等不到不算错。
  const appeared = await win.waitForSelector('#capabilityPasswordInput', { timeout: 8000 }).then(() => true).catch(() => false);
  if (!appeared) return 'skipped';
  await win.fill('#capabilityPasswordInput', password);
  await win.click('#capabilitySubmitBtn');
  await win.waitForTimeout(1200);
  return 'submitted';
}

(async () => {
  fs.mkdirSync(BK_DIR, { recursive: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  if (fs.existsSync(BK_FILE)) fs.unlinkSync(BK_FILE);

  const { app, win } = await lib.boot(R.pageerror);
  await lib.captureToasts(win);

  // 两个原生对话框打桩
  await app.evaluate(({ dialog }, p) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: p });
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] });
  }, BK_FILE);

  await lib.gotoSettings(win, lib.ADMIN.password);
  await lib.settingsTab(win, '数据备份');

  // ── 建备份 ──────────────────────────────────────────────────────────
  // ⚠「创建备份」既是子 Tab 按钮又是动作按钮 —— 按文案点会点中 Tab（第一版就栽在这）。
  const 同名数 = await win.$$eval('button', bs => bs.filter(b => (b.innerText || '').trim() === '创建备份').length);
  const 创建按钮 = await win.$('[data-action="bk.createBackup"]');
  check('「创建备份」动作按钮存在且未禁用（同名文案按钮共 ' + 同名数 + ' 个，按 action 定位）',
    !!创建按钮 && !(await 创建按钮.getAttribute('disabled')), { 同名文案按钮数: 同名数, 找到动作按钮: !!创建按钮 });
  await 创建按钮.click();
  const cap1 = await capability(win, lib.ADMIN.password);
  await win.waitForFunction(() => (window.__toastLog || []).some(x => /备份创建成功|备份失败/.test(x)),
    null, { timeout: 180000 }).catch(() => {});
  const t1 = await lib.readToasts(win);
  check('建备份 toast 报成功', t1.some(x => x.includes('备份创建成功')), { 二次验证: cap1, toast: t1.slice(-3) });

  const 存在 = fs.existsSync(BK_FILE);
  const 信息 = 存在 ? { 字节: fs.statSync(BK_FILE).size, sha256: crypto.createHash('sha256').update(fs.readFileSync(BK_FILE)).digest('hex') } : null;
  check('备份文件真的落盘且非空', 存在 && 信息.字节 > 0, 信息 || { 存在: false });
  R.备份产物 = { 路径: BK_FILE, ...(信息 || {}) };

  // ── 同机恢复 ────────────────────────────────────────────────────────
  await win.click('[data-action="bk.switchTab1"][data-bk-tab1="restore"]');   // 切到「恢复备份」子 Tab
  await win.waitForTimeout(1500);
  const 恢复按钮 = await win.$('[data-action="bk.restoreBackup"]');
  check('「恢复备份」面板可见且有按钮', !!恢复按钮, { 找到: !!恢复按钮 });
  await 恢复按钮.click();
  // 危险确认框
  const 确认 = await win.waitForSelector('[data-action="app.executeConfirm"]', { timeout: 10000 }).then(() => true).catch(() => false);
  const 确认文案 = 确认 ? await win.evaluate(() => {
    const b = document.querySelector('#globalModal, .modal');
    return b ? (b.innerText || '').trim().slice(0, 120) : null;
  }) : null;
  check('恢复前有不可撤销确认框', 确认 && /覆盖/.test(确认文案 || ''), { 出现: 确认, 文案: 确认文案 });
  if (确认) await win.click('[data-action="app.executeConfirm"]');
  const cap2 = await capability(win, lib.ADMIN.password);
  await win.waitForFunction(() => (window.__toastLog || []).some(x => /备份恢复成功|恢复失败/.test(x)),
    null, { timeout: 300000 }).catch(() => {});
  const t2 = await lib.readToasts(win);
  const 成功 = t2.some(x => x.includes('备份恢复成功'));
  check('同机恢复 toast 报成功', 成功, { 二次验证: cap2, toast: t2.slice(-4) });
  R.恢复toast = t2;

  await win.waitForTimeout(3000);
  await app.close().catch(() => {});

  R.失败数 = 失败;
  fs.writeFileSync(path.join(OUT_DIR, '阶段8-B1-产品备份与同机恢复.json'), JSON.stringify(R, null, 2), 'utf8');
  console.log('\npageerror=' + R.pageerror.length + ' 失败=' + 失败);
  lib.finish(失败 === 0 && R.pageerror.length === 0 ? 0 : 1);
})().catch(e => {
  R.异常 = String((e && e.stack) || e);
  fs.writeFileSync(path.join(OUT_DIR, '阶段8-B1-产品备份与同机恢复.json'), JSON.stringify(R, null, 2), 'utf8');
  console.error(R.异常);
  lib.finish(2);
});
