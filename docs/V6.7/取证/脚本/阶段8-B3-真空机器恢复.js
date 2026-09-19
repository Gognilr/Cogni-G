/**
 * 阶段 8 · B3：**清数据卸载 + 重装**之后的真空机器上，恢复 Z1 之前做的那份产品备份。
 *
 * 这是备份功能唯一真正有意义的场景：机器坏了 / 系统重装 / 换机。
 *
 * 读源码时看到的形态（**待实测证伪或证实，不作结论**）：
 *   · 恢复路径硬校验 manifest 签名（backup-service.ts `verifyManifest`）；
 *   · 验证根是**本机信任锚** `backup-trust-anchor.v1.enc`，存在 userData 里，
 *     且 `encryptLocalSecret` 是本机本用户绑定；
 *   · Z3 把 userData 连同锚一起删了，重装首启会生成**新锚**（新 keyId/fingerprint）。
 *   ⇒ 旧备份的签名可能验不过。
 *
 * 流程（＝真客户的流程）：首启 → **开户** → 登录 → 系统设置 → 数据备份 → 恢复。
 * 判据取产品自己的 toast 原文；无论成败都如实记，并把失败原文逐字留证。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { _electron } = require('playwright');
const lib = require(path.resolve(__dirname, '..', '真机取证引导库'));

const BK_FILE = 'E:/CogniG-userdata-backup-20260919/产品备份/B1-验收备份.cdbenc';
const NEW_ADMIN = { 姓名: '李工', 用户名: 'admin', 密码: 'CogniG2026' };
const OUT = path.resolve(__dirname, '..', '运行产物', '阶段8-B3-真空机器恢复.json');
const rec = { 名: 'B3 · 清数据重装后恢复旧备份', 起: new Date().toISOString(), pageErrors: [], 断言: [] };
const save = () => fs.writeFileSync(OUT, JSON.stringify(rec, null, 2), 'utf8');
const assert = (名, ok, 现场) => {
  rec.断言.push({ 判据: 名, 通过: !!ok, 现场 }); save();
  console.log((ok ? '  ✓ ' : '  ✗ ') + 名 + ' :: ' + JSON.stringify(现场));
};
const withTimeout = (p, ms, label) => Promise.race([
  p, new Promise((_, rej) => setTimeout(() => rej(new Error(label + ' 超时 ' + ms + 'ms')), ms)),
]);

const 锚路径 = path.join(process.env.APPDATA, '工智策', 'backup-trust-anchor.v1.enc');
const 锚指纹 = () => (fs.existsSync(锚路径)
  ? crypto.createHash('sha256').update(fs.readFileSync(锚路径)).digest('hex') : null);

(async () => {
  let app;
  try {
    rec.锚_开户前 = 锚指纹();

    app = await withTimeout(_electron.launch({
      executablePath: lib.EXE,
      args: ['--disable-gpu', '--no-sandbox'],
      cwd: path.dirname(lib.EXE),
      env: { ...process.env, COGNIG_RUNTIME_MODE: 'PRODUCTION' },
    }), 120000, '应用启动');
    const win = await withTimeout(app.firstWindow(), 120000, '首个窗口');
    win.on('pageerror', e => { rec.pageErrors.push(String((e && e.stack) || e)); save(); });
    win.on('dialog', d => d.dismiss().catch(() => {}));

    await win.waitForSelector('#authOverlay', { state: 'visible', timeout: 90000 });
    await win.waitForFunction(() => {
      const s = document.getElementById('startupOverlay');
      return !s || getComputedStyle(s).display === 'none';
    }, null, { timeout: 90000 }).catch(() => {});

    // ── 首启必须是开户分支（真空机器的正向证据）──────────────────────────
    const 开户分支 = await win.evaluate(() => {
      const f = document.getElementById('authInitForm');
      return !!(f && getComputedStyle(f).display !== 'none');
    });
    assert('清数据重装后首启落到**开户**分支（证明确实是真空机器，不是老库）', 开户分支 === true, { 开户分支 });
    if (!开户分支) throw new Error('未落到开户分支，B3 的前提不成立');

    await win.fill('#initDisplayName', NEW_ADMIN.姓名);
    await win.fill('#initUsername', NEW_ADMIN.用户名);
    await win.fill('#initPassword', NEW_ADMIN.密码);
    await win.fill('#initPasswordConfirm', NEW_ADMIN.密码);
    await win.click('#authSubmitBtn');
    const 进主界面 = await win.waitForFunction(() => {
      const a = document.getElementById('authOverlay');
      return !a || getComputedStyle(a).display === 'none';
    }, null, { timeout: 90000 }).then(() => true).catch(() => false);
    const 开户报错 = await win.evaluate(() => {
      const e = document.getElementById('authError');
      return e && getComputedStyle(e).display !== 'none' ? (e.innerText || '').trim() : null;
    });
    assert('开户成功并进入主界面', 进主界面 === true, { 进主界面, 开户报错 });
    await lib.waitOverlaysGone(win);
    rec.锚_开户后 = 锚指纹();
    // 旧锚的 sha256 取自 Z1 基线指纹产物，不写死在这里（写死就成了对不上也发现不了的常量）。
    const 旧锚 = (require(path.resolve(__dirname, '..', '运行产物', '阶段8-指纹-03-Z1基线.json'))
      .逐位判据_文件.find(f => f.路径 === 'backup-trust-anchor.v1.enc') || {}).sha256 || null;
    rec.旧锚sha256 = 旧锚;
    // ⚠ 实测：锚是**惰性生成**的（第一次签/验才建），开户后并不存在。
    //   第一版我断言"首启就该有新锚"，红的是我的预期，不是产品。
    assert('清数据后旧锚确实不在了（B3 的变量就是它）',
      rec.锚_开户后 === null && rec.锚_开户前 === null && !!旧锚,
      { 旧锚12: (旧锚 || '').slice(0, 12), 开户前有锚: !!rec.锚_开户前, 开户后有锚: !!rec.锚_开户后 });

    // ── 开户完成后会弹一个模态框，它会拦住后续所有点击（第一版就卡死在这）。
    //    先把它是什么记下来，再关掉 —— 这是真客户第一天必定会看到的一屏。
    rec.开户后弹层 = await win.evaluate(() => {
      const ds = Array.from(document.querySelectorAll('dialog')).filter(d => d.open);
      return ds.map(d => ({
        id: d.id,
        文本: (d.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 600),
        按钮: Array.from(d.querySelectorAll('button')).map(b => ((b.innerText || '').trim() + ' | ' + (b.getAttribute('data-action') || ''))),
      }));
    });
    save();
    assert('开户后的一次性弹层已记名（内容留证，供判断是引导还是阻断）',
      Array.isArray(rec.开户后弹层), rec.开户后弹层);
    await win.evaluate(() => {
      document.querySelectorAll('dialog[open]').forEach(d => { try { d.close(); } catch (e) { void e; } });
      if (window.closeModal) window.closeModal();
    });
    await win.waitForTimeout(1200);

    // ── 恢复旧备份 ─────────────────────────────────────────────────────
    await lib.captureToasts(win);
    await app.evaluate(({ dialog }, p) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] });
    }, BK_FILE);

    await lib.gotoSettings(win, NEW_ADMIN.密码);
    await lib.settingsTab(win, '数据备份');
    await win.click('[data-action="bk.switchTab1"][data-bk-tab1="restore"]');
    await win.waitForTimeout(1500);
    const 恢复按钮 = await win.$('[data-action="bk.restoreBackup"]');
    assert('真空机器上「恢复备份」入口可达', !!恢复按钮, { 找到: !!恢复按钮 });
    await 恢复按钮.click();
    const 确认 = await win.waitForSelector('[data-action="app.executeConfirm"]', { timeout: 10000 }).then(() => true).catch(() => false);
    if (确认) await win.click('[data-action="app.executeConfirm"]');
    // ⚠ 新库里备份密码尚未设置，恢复时要在 #restorePwd 填原密码；这里先不填，
    //    先看它到底卡在哪一步——是签名，还是密码。两者的原因码完全不同。
    const capAppeared = await win.waitForSelector('#capabilityPasswordInput', { timeout: 8000 }).then(() => true).catch(() => false);
    if (capAppeared) {
      await win.fill('#capabilityPasswordInput', NEW_ADMIN.密码);
      await win.click('#capabilitySubmitBtn');
    }
    rec.二次验证 = capAppeared ? 'submitted' : 'skipped';

    await win.waitForFunction(() => (window.__toastLog || []).some(x => /备份恢复成功|恢复失败/.test(x)),
      null, { timeout: 300000 }).catch(() => {});
    const toasts = await lib.readToasts(win);
    rec.toast = toasts;
    const 成功 = toasts.some(x => x.includes('备份恢复成功'));
    const 失败 = toasts.find(x => x.includes('恢复失败'));
    rec.结果 = 成功 ? '成功' : (失败 ? '失败' : '无结论');
    rec.失败原文 = 失败 || null;
    assert('产品给出了明确结论（成功或失败，不能悬着）', 成功 || !!失败, { toast: toasts.slice(-4) });
    console.log('\n>>> B3 结果 = ' + rec.结果 + (失败 ? '\n>>> 原文：' + 失败 : ''));

    await win.waitForTimeout(2000);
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
