/**
 * 阶段 7 · C7 恢复后复验 —— **只读**，用来纠正上一跑两条写坏的判据。
 *
 * ① 「库回到备份时刻（audit_logs 最大 id ≤ 备份时刻）」判据写死了：
 *    `restoreBackup` 在换完资产、完整性检查通过之后，会**把 DATABASE_BACKUP_RESTORED
 *    审计写进新主库**再提交（源码注释明写「审计已写入新主库…才显式提交」）。
 *    所以恢复后必然是「备份时刻 + 1」。正确判据是：
 *      恢复后 === 备份时刻 + 1，且多出来的那一条就是 DATABASE_BACKUP_RESTORED。
 *
 * ② 「图谱/规则/字典三项计数一致」里图谱那一项是**恒真**：表名写成了 `graph_nodes`，
 *    真名是 `cp_graph_nodes`；查询抛错被 catch 成 `{错:…}`，`.v` 是 undefined，
 *    于是 `undefined === undefined` 恒成立。这是本轮我自己写出的第三条恒真断言，
 *    判据写完一律回问：**回退修复后这条还会绿吗**。
 *
 * 复验基准（来自 stage7-c5c6c7c8c9.json）：
 *   备份时刻 audit_logs 最大 id = 1256；C8 导出摘要 graph_nodes=13 / edges=14 / dictionary=29 / rules=27。
 *
 * 用法：node docs/V6.7/取证/脚本/阶段7-C7-恢复后复验.js
 */
const fs = require('fs');
const path = require('path');
const lib = require(path.resolve(__dirname, '..', '真机取证引导库'));

const OUTDIR = path.resolve(__dirname, '..', '运行产物');
const OUT = path.join(OUTDIR, 'stage7-c7-postrestore.json');
const 上一跑 = JSON.parse(fs.readFileSync(path.join(OUTDIR, 'stage7-c5c6c7c8c9.json'), 'utf8'));
const 备份时刻 = 上一跑.判据.快照_备份时刻 || {};
const C8摘要 = (上一跑.判据.C8 && 上一跑.判据.C8.导出应答 && 上一跑.判据.C8.导出应答.data
  && 上一跑.判据.C8.导出应答.data.summary) || {};

const rec = { startedAt: new Date().toISOString(), 只读: true, pageErrors: [], 基准: { 备份时刻, C8摘要 }, 判据: {}, 断言: [] };
const save = () => fs.writeFileSync(OUT, JSON.stringify(rec, null, 2));
const assert = (name, ok, detail) => { rec.断言.push({ 判据: name, 通过: !!ok, 现场: detail }); save(); };

const probe = (app) => app.evaluate(async (_electron) => {
  const req = process.mainModule.require.bind(process.mainModule);
  const ap = req('electron').app.getAppPath();
  const p = req('path');
  const db = req(p.join(ap, 'dist', 'main', 'database')).getDatabase();
  const one = (sql, ...a) => db.prepare(sql).get(...a);
  const all = (sql, ...a) => db.prepare(sql).all(...a);
  return {
    audit最大id: one('SELECT MAX(id) AS v FROM audit_logs').v,
    audit计数: one('SELECT COUNT(*) AS v FROM audit_logs').v,
    // 备份时刻之后的审计行——恢复后应当只剩恢复自己写的那一条
    备份时刻之后的审计: all('SELECT id,action_code,operator_name,created_at FROM audit_logs WHERE id > ? ORDER BY id', 1256),
    // ⚠ 真表名是 cp_graph_*（上一跑写成 graph_nodes，查询抛错 ⇒ 判据恒真）
    图谱节点数: one('SELECT COUNT(*) AS v FROM cp_graph_nodes').v,
    图谱边数: one('SELECT COUNT(*) AS v FROM cp_graph_edges').v,
    规则数: one('SELECT COUNT(*) AS v FROM constraint_rules').v,
    字段字典数: one('SELECT COUNT(*) AS v FROM field_dictionary').v,
    协作台账行数: one('SELECT COUNT(*) AS v FROM collab_exchange_log').v,
    历史样本数: one('SELECT COUNT(*) AS v FROM historian_samples').v,
    建议数: one('SELECT COUNT(*) AS v FROM recommendations').v,
    预测台账数: one('SELECT COUNT(*) AS v FROM prediction_observations').v,
    血缘数: one('SELECT COUNT(*) AS v FROM data_lineage_records').v,
    // 恢复审计本身
    恢复审计: all("SELECT id,action_code,operator_name,created_at FROM audit_logs WHERE action_code='DATABASE_BACKUP_RESTORED' ORDER BY id DESC LIMIT 3"),
  };
});

(async () => {
  let app;
  try {
    const booted = await lib.boot(rec.pageErrors);
    app = booted.app; const win = booted.win;
    await win.waitForTimeout(8000);

    let facts = null;
    for (let i = 1; i <= 6; i += 1) {
      try { facts = await probe(app); break; } catch (e) {
        const msg = String((e && e.message) || e);
        rec.重试 = (rec.重试 || []).concat([{ 第几次: i, 原因: msg.slice(0, 200) }]); save();
        if (!msg.includes('busy executing a query') || i === 6) throw e;
        await win.waitForTimeout(4000);
      }
    }
    rec.判据 = facts; save();

    // ① 纠正后的回退判据
    const 之后 = facts.备份时刻之后的审计 || [];
    // 本脚本自己启动又会写登录审计，所以只看"恢复动作发生那一刻"之前的部分：
    // 判据改成——备份时刻之后新增的行里，**必须且只能有一条**是 DATABASE_BACKUP_RESTORED，
    // 其余只能是本次复验启动带来的登录类行。
    const 恢复行 = 之后.filter(r => r.action_code === 'DATABASE_BACKUP_RESTORED');
    const 非登录非恢复 = 之后.filter(r => r.action_code !== 'DATABASE_BACKUP_RESTORED'
      && !/LOGIN|capability_|entity_access|SESSION/i.test(r.action_code));
    assert('C7 前置：恢复审计确实写进了新主库（否则"只多一条"无从谈起）',
      恢复行.length === 1, 恢复行);
    assert('C7 主判据（纠正版）：备份时刻之后只留下恢复自身那一条业务审计，C9 导入写的行已被回退',
      非登录非恢复.length === 0, { 备份时刻之后全部: 之后 });
    assert('C7 对照：协作交换台账回到备份时刻的行数（C9 那条已消失）',
      Number(facts.协作台账行数) === Number(备份时刻.协作台账行数),
      { 备份时刻: 备份时刻.协作台账行数, 恢复后: facts.协作台账行数 });

    // ② 纠正后的"数据完整"判据：用真表名，且各项必须 > 0 并与 C8 导出摘要对上
    assert('C7 数据完整·前置：图谱表用真名查得到（cp_graph_nodes），计数 > 0（上一版写成 graph_nodes ⇒ 恒真）',
      Number(facts.图谱节点数) > 0 && Number(facts.图谱边数) > 0,
      { 节点: facts.图谱节点数, 边: facts.图谱边数 });
    assert('C7 数据完整：图谱节点/边数与 C8 导出摘要一致',
      Number(facts.图谱节点数) === Number(C8摘要.graph_nodes) && Number(facts.图谱边数) === Number(C8摘要.graph_edges),
      { 库: { 节点: facts.图谱节点数, 边: facts.图谱边数 }, C8摘要 });
    assert('C7 数据完整：规则/字典与备份时刻一致',
      Number(facts.规则数) === Number(备份时刻.规则数) && Number(facts.字段字典数) === Number(备份时刻.字段字典数),
      { 库: { 规则: facts.规则数, 字典: facts.字段字典数 }, 备份时刻 });
    assert('C7 数据完整：业务主数据非空（历史样本/建议/预测台账/血缘都还在）',
      Number(facts.历史样本数) > 0 && Number(facts.建议数) > 0
      && Number(facts.预测台账数) > 0 && Number(facts.血缘数) > 0,
      { 历史样本: facts.历史样本数, 建议: facts.建议数, 预测台账: facts.预测台账数, 血缘: facts.血缘数 });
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
