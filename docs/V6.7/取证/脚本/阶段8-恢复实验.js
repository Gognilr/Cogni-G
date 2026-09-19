/**
 * 阶段 8 · 备份恢复实验（B2 / B3 共用一份脚本，只换标签与语境）。
 *
 * 用法：node 阶段8-恢复实验.js <标签> [备份主文件绝对路径]
 *
 * 三次实验只差一个变量：
 *   B1 同机不卸载   → 已证成功（没有它，后面任何失败都可能只是脚本不对）
 *   B2 Z1+Z2 保留数据重装 → 信任锚随 userData 保留 ⇒ 预期成功
 *   B3 Z3 清数据 + 重装   → 信任锚被删、重装会生成**新锚** ⇒ 签名可能验不过
 *
 * 判据一律取**产品自己给的 toast 原文**，成功与失败都如实记；
 * 失败时额外把 restore 的返回体与审计原因码记下来，用于判"是不是如实说清了为什么"。
 */
const fs = require('fs');
const path = require('path');
const lib = require(path.resolve(__dirname, '..', '真机取证引导库'));

const LABEL = process.argv[2];
if (!LABEL) { console.error('缺少标签'); process.exit(2); }
const BK_FILE = (process.argv[3] || 'E:/CogniG-userdata-backup-20260919/产品备份/B1-验收备份.cdbenc')
  .split(path.sep).join('/');

const OUT = path.resolve(__dirname, '..', '运行产物', `阶段8-恢复实验-${LABEL}.json`);
const rec = { 标签: LABEL, 备份文件: BK_FILE, 起: new Date().toISOString(), pageErrors: [], 断言: [] };
const save = () => fs.writeFileSync(OUT, JSON.stringify(rec, null, 2), 'utf8');
const assert = (名, ok, 现场) => {
  rec.断言.push({ 判据: 名, 通过: !!ok, 现场 }); save();
  console.log((ok ? '  ✓ ' : '  ✗ ') + 名 + ' :: ' + JSON.stringify(现场));
};

async function capability(win, password) {
  const appeared = await win.waitForSelector('#capabilityPasswordInput', { timeout: 8000 }).then(() => true).catch(() => false);
  if (!appeared) return 'skipped';
  await win.fill('#capabilityPasswordInput', password);
  await win.click('#capabilitySubmitBtn');
  await win.waitForTimeout(1200);
  return 'submitted';
}

(async () => {
  let app;
  try {
    rec.备份文件存在 = fs.existsSync(BK_FILE);
    rec.同目录文件 = fs.existsSync(path.dirname(BK_FILE)) ? fs.readdirSync(path.dirname(BK_FILE)) : [];
    const booted = await lib.boot(rec.pageErrors);
    app = booted.app; const win = booted.win;
    await lib.captureToasts(win);
    await app.evaluate(({ dialog }, p) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] });
    }, BK_FILE);

    await lib.gotoSettings(win, lib.ADMIN.password);
    await lib.settingsTab(win, '数据备份');
    await win.click('[data-action="bk.switchTab1"][data-bk-tab1="restore"]');
    await win.waitForTimeout(1500);

    const 恢复按钮 = await win.$('[data-action="bk.restoreBackup"]');
    assert('「恢复备份」入口在', !!恢复按钮, { 找到: !!恢复按钮 });
    await 恢复按钮.click();
    const 确认 = await win.waitForSelector('[data-action="app.executeConfirm"]', { timeout: 10000 }).then(() => true).catch(() => false);
    assert('恢复前有不可撤销确认框', 确认, { 出现: 确认 });
    if (确认) await win.click('[data-action="app.executeConfirm"]');
    rec.二次验证 = await capability(win, lib.ADMIN.password);

    await win.waitForFunction(() => (window.__toastLog || []).some(x => /备份恢复成功|恢复失败/.test(x)),
      null, { timeout: 300000 }).catch(() => {});
    const toasts = await lib.readToasts(win);
    rec.toast = toasts;
    const 成功 = toasts.some(x => x.includes('备份恢复成功'));
    const 失败 = toasts.find(x => x.includes('恢复失败'));
    rec.结果 = 成功 ? '成功' : (失败 ? '失败' : '无结论（既没成功也没失败 toast）');
    rec.失败原文 = 失败 || null;
    assert('产品给出了明确结论（成功或失败，不能悬着）', 成功 || !!失败, { toast: toasts.slice(-4) });
    console.log('\n>>> 恢复结果 = ' + rec.结果 + (失败 ? '  原文：' + 失败 : ''));

    await win.waitForTimeout(2500);
  } catch (e) {
    rec.错 = String((e && e.stack) || e);
    console.error(rec.错);
  } finally {
    try { if (app) await app.close(); } catch (e) { void e; }
    rec.止 = new Date().toISOString();
    rec.失败数 = rec.断言.filter(a => !a.通过).length;
    save();
    console.log('失败断言=' + rec.失败数 + ' pageerror=' + rec.pageErrors.length);
    lib.finish(rec.失败数 === 0 && !rec.错 ? 0 : 1);
  }
})();
