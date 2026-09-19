/**
 * 阶段 8 · B3b：真空机器上恢复旧备份 —— **把真因指名**。
 *
 * B3 第一轮的 toast 原文是「恢复失败：」——**原因是空字符串**。
 * 服务层 `restoreBackup` 明明返回 `{success:false, error:'…'}` 带真原因，
 * 所以空串说明根本没走到服务层，被前面某道 `ipcErr` 挡下了，
 * 而渲染层读的是 `.success` / `.error`，`ipcErr` 返回的是 `{ok:false, errorMsg}`
 * ⇒ 一条写得很清楚的提示**在传输层被整条丢掉**。
 *
 * 两个探针，各回答一个问题：
 *   ① 界面流程（这次把备份密码填进 #restorePwd）：用户看到什么；
 *   ② 直接调 IPC 拿**原始信封**：真因到底是什么。
 *
 * ⚠ ② 不是"绕过界面取巧"：它要回答的就是"界面把什么信息丢了"，
 *   没有原始信封就只能猜。界面侧的结论仍以 ① 为准。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const lib = require(path.resolve(__dirname, '..', '真机取证引导库'));

const BK_FILE = 'E:/CogniG-userdata-backup-20260919/产品备份/B1-验收备份.cdbenc';
const BACKUP_PWD = 'CogniGBackup2026!';
const OUT = path.resolve(__dirname, '..', '运行产物', '阶段8-B3b-恢复真因.json');
const rec = { 名: 'B3b · 真空机器恢复真因', 起: new Date().toISOString(), pageErrors: [], 断言: [] };
const save = () => fs.writeFileSync(OUT, JSON.stringify(rec, null, 2), 'utf8');
const assert = (名, ok, 现场) => {
  rec.断言.push({ 判据: 名, 通过: !!ok, 现场 }); save();
  console.log((ok ? '  ✓ ' : '  ✗ ') + 名 + ' :: ' + JSON.stringify(现场));
};
const 锚路径 = path.join(process.env.APPDATA, '工智策', 'backup-trust-anchor.v1.enc');
const 锚 = () => (fs.existsSync(锚路径) ? crypto.createHash('sha256').update(fs.readFileSync(锚路径)).digest('hex') : null);

(async () => {
  let app;
  try {
    const booted = await lib.boot(rec.pageErrors);
    app = booted.app; const win = booted.win;
    await lib.captureToasts(win);
    await app.evaluate(({ dialog }, p) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] });
    }, BK_FILE);

    rec.锚_恢复前 = 锚();

    await lib.gotoSettings(win, lib.ADMIN.password);
    await lib.settingsTab(win, '数据备份');
    // 切到「恢复备份」子 Tab，然后**展开那个折叠区**：
    // `#restorePwd` 被放在 `<details>`「该备份使用了不同的密码？点此手动输入」里，
    // 默认折叠 ⇒ 直接 fill 会一直报"不可见"。第一版我拿"密码框可见"当切 Tab 的
    // 循环条件，白点了 11 次 —— 探针错，不是产品错。
    await win.click('[data-action="bk.switchTab1"][data-bk-tab1="restore"]');
    await win.waitForTimeout(1200);
    rec.恢复面板 = await win.evaluate(() => {
      const p = document.getElementById('bkPanel1_restore');
      const d = p ? p.querySelector('details') : null;
      const 展开前 = d ? d.open : null;
      if (d) d.open = true;
      return {
        面板可见: !!p && getComputedStyle(p).display !== 'none',
        折叠区默认展开: 展开前,
        折叠区文案: d && d.querySelector('summary') ? d.querySelector('summary').innerText.trim() : null,
      };
    });
    console.log('  恢复面板现场 = ' + JSON.stringify(rec.恢复面板));
    await win.waitForSelector('#restorePwd', { state: 'visible', timeout: 15000 });

    // ── ① 界面流程，这次把备份密码填进去 ────────────────────────────────
    await win.fill('#restorePwd', BACKUP_PWD);
    await win.click('[data-action="bk.restoreBackup"]');
    const 确认 = await win.waitForSelector('[data-action="app.executeConfirm"]', { timeout: 10000 }).then(() => true).catch(() => false);
    if (确认) await win.click('[data-action="app.executeConfirm"]');
    const capAppeared = await win.waitForSelector('#capabilityPasswordInput', { timeout: 8000 }).then(() => true).catch(() => false);
    if (capAppeared) {
      await win.fill('#capabilityPasswordInput', lib.ADMIN.password);
      await win.click('#capabilitySubmitBtn');
    }
    await win.waitForFunction(() => (window.__toastLog || []).some(x => /备份恢复成功|恢复失败/.test(x)),
      null, { timeout: 300000 }).catch(() => {});
    const toasts = await lib.readToasts(win);
    rec.界面 = { toast: toasts, 结果: toasts.some(x => x.includes('备份恢复成功')) ? '成功' : '失败' };
    save();
    console.log('  界面结果 = ' + rec.界面.结果 + '  toast=' + JSON.stringify(toasts.slice(-2)));

    // ── ② 原始信封 ──────────────────────────────────────────────────────
    rec.原始信封 = await win.evaluate(async (a) => {
      const g = await window.api.auth.requestCapability(a.adminPwd, 'backup:restore');
      const token = g && g.data && g.data.token;
      if (!token) return { 拿不到令牌: g };
      const r = await window.api.backup.restore(a.bkPwd, token);
      return { 令牌: '已取', 返回体: r, 键: r && typeof r === 'object' ? Object.keys(r) : null };
    }, { adminPwd: lib.ADMIN.password, bkPwd: BACKUP_PWD });
    save();
    const env = rec.原始信封 && rec.原始信封.返回体;
    console.log('  原始信封 = ' + JSON.stringify(env));

    assert('原始信封里**有**可读的失败原因（与界面看到的空串对照）',
      !!(env && (env.error || env.errorMsg)),
      { error: env && env.error, errorMsg: env && env.errorMsg, errorCode: env && env.errorCode, success: env && env.success, ok: env && env.ok });

    const 原因 = String((env && (env.error || env.errorMsg)) || '');
    rec.真因 = 原因;
    rec.是签名问题 = /签名|信任|publisher|manifest/i.test(原因);
    assert('已指名真因（无论是签名、密码还是别的，都要说得出是哪一条）', 原因.length > 0, { 真因: 原因 });

    rec.锚_恢复后 = 锚();
    // ⚠ 实测修正（我前两版的预期都写错了）：`verifyManifest` 走的是 `loadAnchor()`
    //   而不是 `getOrCreateAnchor()`，所以**没有锚就直接判不过**，连"新锚 keyId 与
    //   备份里的对不上"都谈不上 —— 是**根本没有验证根**。恢复失败后本机仍然没有锚。
    assert('真空机器上**没有验证根**：恢复尝试前后都没有信任锚文件',
      rec.锚_恢复前 === null && rec.锚_恢复后 === null,
      { 恢复前有锚: !!rec.锚_恢复前, 恢复后有锚: !!rec.锚_恢复后 });
    assert('真因是签名验证失败，不是密码、不是文件缺失（三者原因码不同，必须指名是哪一条）',
      /签名验证失败/.test(rec.真因 || ''), { 真因: rec.真因 });
    const 资产 = (env && env.assets) || {};
    assert('fail-closed：三类资产全停在 INIT、prepared 全为 false（没有部分恢复）',
      ['main', 'archive', 'ml_assets'].every(k => 资产[k] && 资产[k].phase === 'INIT' && 资产[k].prepared === false),
      Object.fromEntries(Object.entries(资产).map(([k, v]) => [k, { phase: v.phase, prepared: v.prepared, swapped: v.swapped }])));

    // ── 对照实验：把**旧信任锚**拷回本机，再恢复一次 ──────────────────────
    //   成功 ⇒ 真因确凿就是"验证根随 userData 被删"；
    //   仍失败 ⇒ 说明除锚之外还有别的绑定，结论同样明确。
    const 冷备锚 = 'E:/CogniG-userdata-backup-20260919/冷备份2-Z1基线/backup-trust-anchor.v1.enc';
    rec.对照_冷备锚存在 = fs.existsSync(冷备锚);
    if (rec.对照_冷备锚存在) {
      fs.copyFileSync(冷备锚, 锚路径);
      rec.对照_拷回后锚 = 锚();
      rec.对照_信封 = await win.evaluate(async (a) => {
        const g = await window.api.auth.requestCapability(a.adminPwd, 'backup:restore');
        const token = g && g.data && g.data.token;
        if (!token) return { 拿不到令牌: g };
        return await window.api.backup.restore(a.bkPwd, token);
      }, { adminPwd: lib.ADMIN.password, bkPwd: BACKUP_PWD });
      save();
      const e2 = rec.对照_信封;
      console.log('  对照（拷回旧锚后）= ' + JSON.stringify({ success: e2 && e2.success, error: e2 && e2.error }));
      assert('对照：把旧锚拷回本机后，同一份备份的恢复结果发生了改变（证明真因就是验证根）',
        !!(e2 && (e2.success === true || String(e2.error || '') !== String(rec.真因))),
        { 拷回前: rec.真因, 拷回后: e2 && (e2.success ? '成功' : e2.error), 锚12: (rec.对照_拷回后锚 || '').slice(0, 12) });
    }

    await win.waitForTimeout(1500);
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
