/**
 * 阶段 7 · C5 对照口径纠正 + C6 备份 + C8 协作包导出 + C9 协作包导入 + C7 恢复。
 *
 * ⚠ **这是阶段 7 唯一会真正写库/写盘的一段**。前面 C1/C2/C3/C4/C10 全程只读。
 *
 * 顺序是判据设计的一部分：
 *   C5 对照 → C8 导出 → **C6 备份（记下此刻的 audit_logs 最大 id）**
 *   → C9 导入（写库）→ **C7 恢复（用 C6 的备份）** → 复验
 * C7 的判据因此不是"恢复后能启动"，而是
 *   **恢复后库回到 C6 那一刻**：`audit_logs` 的最大 id 必须 ≤ 备份时刻那个值，
 *   且 C9 写进去的协作包导入台账行必须消失。这是**同一产物上的正反对照**，
 *   不是"没报错就算恢复成功"。
 *
 * ⚠ C5 上一跑的对照口径错了：合规报告的 outbound 数的是 `outbound_security_audits`，
 *   不是 `external_call_audits`（两张表）。本脚本按正确的表重对。
 *
 * ⚠ 恢复前已在 scratchpad 冷拷了一份 `.db` / `-wal` / `-shm` 三件套作保险
 *   （只拷主库＝悄悄退回上次 checkpoint，必须整体拷）。
 *
 * 用法：node docs/V6.7/取证/脚本/阶段7-C5C6C7C8C9-备份恢复与协作包.js
 */
const fs = require('fs');
const path = require('path');
const lib = require(path.resolve(__dirname, '..', '真机取证引导库'));

const OUTDIR = path.resolve(__dirname, '..', '运行产物');
const WORK = path.join(OUTDIR, 'c6c9-产物');
fs.mkdirSync(WORK, { recursive: true });
const OUT = path.join(OUTDIR, 'stage7-c5c6c7c8c9.json');
const ADMIN_PWD = 'CogniG2026';
const BACKUP_PWD = 'CogniGBackup2026!';

const rec = { startedAt: new Date().toISOString(), pageErrors: [], 判据: {}, 断言: [] };
const save = () => fs.writeFileSync(OUT, JSON.stringify(rec, null, 2));
const assert = (name, ok, detail) => { rec.断言.push({ 判据: name, 通过: !!ok, 现场: detail }); save(); };

/** 主进程只读快照：本脚本靠它做"改前/改后"对照。 */
const snapshot = (app) => app.evaluate(async (_electron) => {
  const req = process.mainModule.require.bind(process.mainModule);
  const ap = req('electron').app.getAppPath();
  const p = req('path');
  const db = req(p.join(ap, 'dist', 'main', 'database')).getDatabase();
  const one = (sql, ...a) => { try { return db.prepare(sql).get(...a); } catch (e) { return { 错: String(e.message).slice(0, 120) }; } };
  return {
    audit_logs最大id: one('SELECT MAX(id) AS v FROM audit_logs').v,
    audit_logs计数: one('SELECT COUNT(*) AS v FROM audit_logs').v,
    协作台账行数: one('SELECT COUNT(*) AS v FROM collab_exchange_log').v,
    outbound_security_audits: one('SELECT COUNT(*) AS v FROM outbound_security_audits').v,
    external_call_audits: one('SELECT COUNT(*) AS v FROM external_call_audits').v,
    图谱节点数: one('SELECT COUNT(*) AS v FROM graph_nodes').v,
    规则数: one('SELECT COUNT(*) AS v FROM constraint_rules').v,
    字段字典数: one('SELECT COUNT(*) AS v FROM field_dictionary').v,
  };
});

const grant = (win, op) => win.evaluate(async (a) => {
  try {
    const r = await window.api.auth.requestCapability(a.pwd, a.op);
    return r && r.data ? { ok: r.ok, token: r.data.token } : { ok: false, raw: r };
  } catch (e) { return { ok: false, 错: String((e && e.message) || e).slice(0, 200) }; }
}, { pwd: ADMIN_PWD, op });

const stubSave = (app, p) => app.evaluate(({ dialog }, fp) => {
  dialog.showSaveDialog = async () => ({ canceled: false, filePath: fp });
  dialog.showSaveDialogSync = () => fp;
}, p);

const stubOpen = (app, p) => app.evaluate(({ dialog }, fp) => {
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [fp] });
  dialog.showOpenDialogSync = () => [fp];
}, p);

(async () => {
  let app;
  try {
    const booted = await lib.boot(rec.pageErrors);
    app = booted.app; const win = booted.win;
    await lib.captureToasts(win);
    await win.waitForTimeout(8000);

    rec.判据.快照_起点 = await snapshot(app); save();

    // ══ C5：按正确的表重对 ════════════════════════════════════════════════
    rec.判据.C5 = await win.evaluate(async () => {
      const from = '2026-09-01T00:00:00.000Z';
      const to = new Date().toISOString();
      const res = await window.api.audit.complianceStats(from, to);
      return { ok: res && res.ok, outbound: res && res.ok ? res.data.outbound : null, 区间: { from, to } };
    });
    save();
    assert('C5 前置：合规统计取得成功', rec.判据.C5.ok === true, rec.判据.C5);
    assert('C5 内容与库一致：报告外发次数 === outbound_security_audits 行数（上一跑对错了表）',
      rec.判据.C5.outbound && rec.判据.C5.outbound.total === rec.判据.快照_起点.outbound_security_audits,
      { 报告: rec.判据.C5.outbound && rec.判据.C5.outbound.total,
        outbound_security_audits: rec.判据.快照_起点.outbound_security_audits,
        external_call_audits: rec.判据.快照_起点.external_call_audits });

    // ══ C8：协作包导出 ════════════════════════════════════════════════════
    const packPath = path.join(WORK, 'acceptance.cgxpack');
    if (fs.existsSync(packPath)) fs.unlinkSync(packPath);
    const tokenExport = await grant(win, 'collab.import');
    rec.判据.C8 = { 令牌: { ok: tokenExport.ok, 长度: tokenExport.token ? tokenExport.token.length : 0 } }; save();
    assert('C8 前置：Capability 令牌签发成功（op=collab.import）', !!tokenExport.token, rec.判据.C8.令牌);

    if (tokenExport.token) {
      await stubSave(app, packPath);
      rec.判据.C8.导出应答 = await win.evaluate(async (a) => {
        try {
          const r = await window.api.collab.export(
            { kinds: ['graph', 'rules', 'dictionary'], processCode: 'fcc', machineLabel: '验收机' }, a.token);
          return r && typeof r === 'object' ? { ok: r.ok, errorCode: r.errorCode, data: r.data } : r;
        } catch (e) { return { 错: String((e && e.message) || e).slice(0, 300) }; }
      }, { token: tokenExport.token });
      save();
      const 存在 = fs.existsSync(packPath);
      rec.判据.C8.文件存在 = 存在;
      rec.判据.C8.文件字节 = 存在 ? fs.statSync(packPath).size : 0;
      save();
      assert('C8：产出 .cgxpack 文件且非空', 存在 && rec.判据.C8.文件字节 > 0, { 路径: packPath, 字节: rec.判据.C8.文件字节 });
      assert('C8：导出应答成功并带 pack_uuid / sha256',
        !!(rec.判据.C8.导出应答 && rec.判据.C8.导出应答.ok && rec.判据.C8.导出应答.data
          && rec.判据.C8.导出应答.data.packUuid && rec.判据.C8.导出应答.data.sha256),
        rec.判据.C8.导出应答);
    }

    // ══ C6：设备份密码 + 创建备份 ═════════════════════════════════════════
    const tokenPwd = await grant(win, 'backup:setPassword');
    rec.判据.C6 = { 令牌设密码: { ok: tokenPwd.ok, 长度: tokenPwd.token ? tokenPwd.token.length : 0 } }; save();
    if (tokenPwd.token) {
      rec.判据.C6.设密码应答 = await win.evaluate(async (a) => {
        try { const r = await window.api.backup.setPassword(a.pwd, a.token); return { ok: r && r.ok, errorCode: r && r.errorCode, data: r && r.data }; }
        catch (e) { return { 错: String((e && e.message) || e).slice(0, 200) }; }
      }, { pwd: BACKUP_PWD, token: tokenPwd.token });
      save();
    }
    assert('C6：备份密码设置成功', !!(rec.判据.C6.设密码应答 && rec.判据.C6.设密码应答.ok), rec.判据.C6.设密码应答);

    // ⚠ 上一跑这里 🔴 过一次，而且是**我自己的问题**：C8 打的 showSaveDialog 桩还留着，
    //   备份被导向了已存在的 .cgxpack，产品如实报「目标备份三件套已有文件；已拒绝覆盖」。
    //   打过桩就必须为下一个导出重新打——桩是全局的，不随调用方切换。
    const 备份目标 = path.join(WORK, 'acceptance-backup.cdbenc');
    for (const f of [备份目标, 备份目标.replace(/\.cdbenc$/, '.archive.cdbenc'), 备份目标.replace(/\.cdbenc$/, '') + '.mlbak']) {
      if (fs.existsSync(f)) fs.unlinkSync(f);
    }
    await stubSave(app, 备份目标);

    const tokenBak = await grant(win, 'backup:createWithStored');
    if (tokenBak.token) {
      rec.判据.C6.创建应答 = await win.evaluate(async (a) => {
        try { const r = await window.api.backup.createWithStored(a.token); return r && typeof r === 'object' ? r : { raw: r }; }
        catch (e) { return { 错: String((e && e.message) || e).slice(0, 300) }; }
      }, { token: tokenBak.token });
      save();
    }
    const 备份文件 = (() => {
      const d = rec.判据.C6.创建应答;
      const cand = d && (d.filePath || (d.data && (d.data.filePath || d.data.path)) || d.path);
      return cand || null;
    })();
    rec.判据.C6.备份文件 = 备份文件;
    rec.判据.C6.备份文件存在 = !!(备份文件 && fs.existsSync(备份文件));
    rec.判据.C6.备份字节 = rec.判据.C6.备份文件存在 ? fs.statSync(备份文件).size : 0;
    save();
    assert('C6：产出备份文件且非空', rec.判据.C6.备份文件存在 && rec.判据.C6.备份字节 > 0,
      { 文件: 备份文件, 字节: rec.判据.C6.备份字节, 应答: rec.判据.C6.创建应答 });

    // 备份时刻的快照——C7 的对照基准
    rec.判据.快照_备份时刻 = await snapshot(app); save();

    // ══ C9：协作包导入（三步：parse → preview → commitImport）═════════════
    rec.判据.C9 = {};
    if (fs.existsSync(packPath)) {
      rec.判据.C9.parse = await win.evaluate(async (fp) => {
        try { const r = await window.api.collab.parse(fp); return { ok: r && r.ok, errorCode: r && r.errorCode, 概要: r && r.data ? Object.keys(r.data) : null, manifest: r && r.data ? r.data.manifest : null }; }
        catch (e) { return { 错: String((e && e.message) || e).slice(0, 300) }; }
      }, packPath);
      save();
      rec.判据.C9.preview = await win.evaluate(async (fp) => {
        try { const r = await window.api.collab.preview(fp); return { ok: r && r.ok, errorCode: r && r.errorCode, data: r && r.data }; }
        catch (e) { return { 错: String((e && e.message) || e).slice(0, 300) }; }
      }, packPath);
      save();
      const tokenImp = await grant(win, 'collab.import');
      rec.判据.C9.令牌 = { ok: tokenImp.ok, 长度: tokenImp.token ? tokenImp.token.length : 0 };
      if (tokenImp.token) {
        rec.判据.C9.commit = await win.evaluate(async (a) => {
          try { const r = await window.api.collab.commitImport(a.fp, {}, a.token); return { ok: r && r.ok, errorCode: r && r.errorCode, data: r && r.data }; }
          catch (e) { return { 错: String((e && e.message) || e).slice(0, 300) }; }
        }, { fp: packPath, token: tokenImp.token });
        save();
      }
      assert('C9 第一步：parse 成功', !!(rec.判据.C9.parse && rec.判据.C9.parse.ok), rec.判据.C9.parse);
      assert('C9 第二步：preview 成功（只读，不写库）', !!(rec.判据.C9.preview && rec.判据.C9.preview.ok), rec.判据.C9.preview);
      assert('C9 第三步：commitImport 成功', !!(rec.判据.C9.commit && rec.判据.C9.commit.ok), rec.判据.C9.commit);
    }

    rec.判据.快照_导入后 = await snapshot(app); save();
    assert('C9 数据侧：交换台账落行（导入后行数 > 备份时刻）',
      Number(rec.判据.快照_导入后.协作台账行数) > Number(rec.判据.快照_备份时刻.协作台账行数),
      { 备份时刻: rec.判据.快照_备份时刻.协作台账行数, 导入后: rec.判据.快照_导入后.协作台账行数 });
    assert('C7 前置对照：备份之后库确实发生了变化（否则"恢复回退了"这条恒真）',
      Number(rec.判据.快照_导入后.audit_logs最大id) > Number(rec.判据.快照_备份时刻.audit_logs最大id),
      { 备份时刻max: rec.判据.快照_备份时刻.audit_logs最大id, 导入后max: rec.判据.快照_导入后.audit_logs最大id });

    // ══ C7：恢复 ══════════════════════════════════════════════════════════
    rec.判据.C7 = {};
    if (rec.判据.C6.备份文件存在) {
      const tokenRes = await grant(win, 'backup:restore');
      rec.判据.C7.令牌 = { ok: tokenRes.ok, 长度: tokenRes.token ? tokenRes.token.length : 0 };
      if (tokenRes.token) {
        await stubOpen(app, 备份文件);
        rec.判据.C7.恢复应答 = await win.evaluate(async (a) => {
          try { const r = await window.api.backup.restore(a.pwd, a.token); return r && typeof r === 'object' ? r : { raw: r }; }
          catch (e) { return { 错: String((e && e.message) || e).slice(0, 400) }; }
        }, { pwd: BACKUP_PWD, token: tokenRes.token });
        save();
      }
      await win.waitForTimeout(4000);
      rec.判据.快照_恢复后 = await snapshot(app); save();

      assert('C7：恢复调用返回成功', !!(rec.判据.C7.恢复应答 && (rec.判据.C7.恢复应答.success === true
        || (rec.判据.C7.恢复应答.data && rec.判据.C7.恢复应答.data.success === true))), rec.判据.C7.恢复应答);
      assert('C7 主判据：库回到备份时刻（audit_logs 最大 id ≤ 备份时刻那个值）',
        Number(rec.判据.快照_恢复后.audit_logs最大id) <= Number(rec.判据.快照_备份时刻.audit_logs最大id),
        { 备份时刻: rec.判据.快照_备份时刻.audit_logs最大id, 导入后: rec.判据.快照_导入后.audit_logs最大id, 恢复后: rec.判据.快照_恢复后.audit_logs最大id });
      assert('C7 对照：C9 写进去的交换台账行消失（不是"能启动就算恢复"）',
        Number(rec.判据.快照_恢复后.协作台账行数) === Number(rec.判据.快照_备份时刻.协作台账行数),
        { 备份时刻: rec.判据.快照_备份时刻.协作台账行数, 导入后: rec.判据.快照_导入后.协作台账行数, 恢复后: rec.判据.快照_恢复后.协作台账行数 });
      assert('C7 数据完整：图谱/规则/字典三项计数与备份时刻一致（不是恢复成空库）',
        rec.判据.快照_恢复后.图谱节点数 === rec.判据.快照_备份时刻.图谱节点数
        && rec.判据.快照_恢复后.规则数 === rec.判据.快照_备份时刻.规则数
        && rec.判据.快照_恢复后.字段字典数 === rec.判据.快照_备份时刻.字段字典数,
        { 备份时刻: rec.判据.快照_备份时刻, 恢复后: rec.判据.快照_恢复后 });
    }

    rec.判据.toasts = await lib.readToasts(win); save();
  } catch (e) {
    rec.error = String((e && e.stack) || e); save();
  } finally {
    rec.finishedAt = new Date().toISOString();
    rec.断言失败数 = rec.断言.filter(a => !a.通过).length;
    save();
    try { if (app) await app.close(); } catch (e) { void e; }
    lib.finish(rec.error ? 1 : 0);
  }
})();
