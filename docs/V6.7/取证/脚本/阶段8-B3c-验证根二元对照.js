/**
 * 阶段 8 · B3c：把"恢复不了"的真因**定位到具体哪个文件**。
 *
 * 已知：B3 在真空机器上失败，真因「备份 manifest 签名验证失败」；
 *       只拷回 `backup-trust-anchor.v1.enc` **仍然一字不差地失败**。
 *
 * 待证假设：锚文件本身是 `enc:` 密文（`local-secret-protection.ts`），
 *   由 Electron `safeStorage` 加密；而 Windows 上 safeStorage 走 Chromium os_crypt，
 *   **主密钥存在 `userData/Local State`** 里 —— 那个文件同样被 Z3 删掉了。
 *   ⇒ 只有锚、没有 Local State，密文解不开，`loadAnchor()` 回 null，
 *     表现就是"没有验证根" ⇒ 签名验证失败。
 *
 * 对照设计（一次只动一个变量，且都在**应用未启动**时拷，否则 os_crypt 已经读过了）：
 *   本脚本跑的是第 2 组：锚 + Local State 一起拷回。
 *   第 1 组（只拷锚）已在 B3b 里跑过，结论：仍失败。
 *
 * 用法：node 阶段8-B3c-验证根二元对照.js
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const lib = require(path.resolve(__dirname, '..', '真机取证引导库'));

const BK_FILE = 'E:/CogniG-userdata-backup-20260919/产品备份/B1-验收备份.cdbenc';
const BACKUP_PWD = 'CogniGBackup2026!';
const 冷备 = 'E:/CogniG-userdata-backup-20260919/冷备份2-Z1基线';
const 数据目录 = path.join(process.env.APPDATA, '工智策');
const OUT = path.resolve(__dirname, '..', '运行产物', '阶段8-B3c-验证根二元对照.json');

const rec = { 名: 'B3c · 验证根二元对照', 起: new Date().toISOString(), pageErrors: [], 断言: [] };
const save = () => fs.writeFileSync(OUT, JSON.stringify(rec, null, 2), 'utf8');
const assert = (名, ok, 现场) => {
  rec.断言.push({ 判据: 名, 通过: !!ok, 现场 }); save();
  console.log((ok ? '  ✓ ' : '  ✗ ') + 名 + ' :: ' + JSON.stringify(现场));
};
const sha = (p) => (fs.existsSync(p) ? crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex') : null);

(async () => {
  let app;
  try {
    // ── 应用未启动时拷（os_crypt 主密钥在启动时就读掉了）──────────────────
    for (const f of ['backup-trust-anchor.v1.enc', 'Local State']) {
      const s = path.join(冷备, f);
      if (!fs.existsSync(s)) throw new Error('冷备份里缺 ' + f);
      fs.copyFileSync(s, path.join(数据目录, f));
    }
    rec.拷回 = {
      锚12: (sha(path.join(数据目录, 'backup-trust-anchor.v1.enc')) || '').slice(0, 12),
      LocalState12: (sha(path.join(数据目录, 'Local State')) || '').slice(0, 12),
    };
    // 锚的密文前缀决定走哪条解密路径，一并留证
    rec.锚密文前缀 = fs.readFileSync(path.join(数据目录, 'backup-trust-anchor.v1.enc'), 'utf8').slice(0, 8);
    assert('前置：锚与 Local State 都已拷回（一次只多动了 Local State 这一个变量）',
      !!rec.拷回.锚12 && !!rec.拷回.LocalState12, rec.拷回);

    const booted = await lib.boot(rec.pageErrors);
    app = booted.app; const win = booted.win;
    await app.evaluate(({ dialog }, p) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] });
    }, BK_FILE);

    rec.信封 = await win.evaluate(async (a) => {
      const g = await window.api.auth.requestCapability(a.adminPwd, 'backup:restore');
      const token = g && g.data && g.data.token;
      if (!token) return { 拿不到令牌: g };
      return await window.api.backup.restore(a.bkPwd, token);
    }, { adminPwd: lib.ADMIN.password, bkPwd: BACKUP_PWD });
    save();
    const e = rec.信封;
    rec.结果 = e && e.success ? '成功' : '失败';
    console.log('  锚 + Local State 都拷回后 = ' + JSON.stringify({ success: e && e.success, error: e && e.error }));

    assert('对照结论：补上 Local State 之后，同一份备份的恢复结果与"只拷锚"那次不同',
      !!(e && (e.success === true || String(e.error || '') !== '恢复失败: 备份文件完整性验证失败: 验证失败: 备份 manifest 签名验证失败')),
      { 只拷锚: '签名验证失败', 锚加LocalState: e && (e.success ? '成功' : e.error) });

    await win.waitForTimeout(2000);
  } catch (err) {
    rec.错 = String((err && err.stack) || err);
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
