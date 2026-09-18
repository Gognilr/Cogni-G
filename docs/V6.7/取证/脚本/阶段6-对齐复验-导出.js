/**
 * 阶段 6 · 对齐复验（一）：导出包必须与直连同源
 *
 * 背景：负责人裁定「网关只是物理隔离的搬运通道，结果应当与直连一致」。
 * 导出服务因此改为复用直连那条管线（脱敏 → 产品模板 → 预算 → 剥离 → C5 门 → messages）。
 * 这个脚本在**装机态真机**上重新导一次包，然后逐条核对"同源"到底成没成立。
 *
 * 判据分三类，每一类都配了对照，避免恒真：
 *   ① 包里**有**数据（旧包零数据，这是 J58 的第一环）
 *   ② 包里**没有**真实测量值、真实字段码、设备位号（旧包这三样全在，这是 J57）
 *   ③ 包里**有**产品自己的提示词与响应契约（旧包用的是网关写死的针状焦模板）
 *
 * 用法：node docs/V6.7/取证/脚本/阶段6-对齐复验-导出.js
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const lib = require('../真机取证引导库');

const ROOT = path.resolve(__dirname, '../../../..');
const OUTDIR = path.join(ROOT, 'docs/V6.7/取证/运行产物');
const PKGDIR = path.join(OUTDIR, '导出包');
const OUT = path.join(OUTDIR, 'x-align-export.json');
const EXITFILE = path.join(OUTDIR, 'x-align-export.exit');
const TASK_ID = Number(process.env.TARGET_TASK_ID || 5);

const report = { generated_at: new Date().toISOString(), task_id: TASK_ID, checks: {}, page_errors: [] };
let failed = 0;
const check = (name, ok, detail) => { report.checks[name] = { pass: !!ok, detail }; if (!ok) failed++; };
const writeExit = (code) => {
  fs.mkdirSync(OUTDIR, { recursive: true });
  report.failed_checks = failed; report.exit_code = code;
  fs.writeFileSync(OUT, JSON.stringify(report, null, 2), 'utf8');
  fs.writeFileSync(EXITFILE, String(code), 'utf8');
};

async function main() {
  fs.mkdirSync(PKGDIR, { recursive: true });
  const pageErrors = [];
  const { app, win } = await lib.boot(pageErrors);
  try {
    await lib.waitOverlaysGone(win);
    const task = await win.evaluate(async (id) => {
      const r = await window.api.task.getById(id); return r && r.data ? r.data : r;
    }, TASK_ID);
    report.task = { task_code: task.task_code, task_status: task.task_status };
    check('任务处于等待离线结果', task.task_status === 'awaiting_offline_result', report.task);

    const target = path.join(PKGDIR, task.task_code + '.cdp');
    if (fs.existsSync(target)) fs.unlinkSync(target);
    await app.evaluate(({ dialog }, p) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: p });
    }, target);

    const token = await win.evaluate(async () => {
      const r = await window.api.auth.requestCapability('CogniG2026', 'cdp:export');
      return r && r.data ? r.data.token : null;
    });
    const exported = await win.evaluate(async (arg) => {
      try {
        return await window.api.cdp.export(arg.id, '', {
          includeStrategyJson: true, includeMetrics: true,
          includeStageResults: true, includeProductResults: true,
        }, arg.token);
      } catch (e) { return { threw: String(e && e.message || e) }; }
    }, { id: TASK_ID, token });
    check('导出返回 ok', !!(exported && exported.ok), exported);
    if (!exported || !exported.ok) throw new Error('导出失败，后续判据无从谈起');

    const buf = fs.readFileSync(target);
    const payload = JSON.parse(buf.subarray(36).toString('utf-8'));
    report.package = {
      bytes: buf.length,
      top_keys: Object.keys(payload),
      header: payload.header,
      assumptions: payload.assumptions,
      message_roles: (payload.request?.messages || []).map(m => m.role),
      message_chars: (payload.request?.messages || []).map(m => m.content.length),
      graph_mode: payload.request?.graph_mode ?? null,
    };
    const flat = JSON.stringify(payload);
    const userMsg = (payload.request?.messages || []).find(m => m.role === 'user')?.content || '';
    const systemMsg = (payload.request?.messages || []).find(m => m.role === 'system')?.content || '';

    // ── ① 包里有数据 ─────────────────────────────────────────────────────
    check('包里带 request.messages',
      Array.isArray(payload.request?.messages) && payload.request.messages.length > 0,
      { roles: report.package.message_roles, chars: report.package.message_chars });
    check('用户消息里带工艺数据上下文（旧包这里是零数据）',
      /工艺数据上下文/.test(userMsg) && userMsg.length > 3000,
      { has_context_label: /工艺数据上下文/.test(userMsg), user_chars: userMsg.length });
    check('上下文明确标注已脱敏（不能让模型把脱敏值当真实量级）',
      /已脱敏/.test(userMsg) && payload.header?.desensitized === true,
      { label_hit: /已脱敏/.test(userMsg), header_flag: payload.header?.desensitized });

    // ── ② 包里没有敏感原文（拿库里真值反查；候选集必须非空，否则判据恒真）──
    const dbPath = lib.snapshotDb(path.join(OUTDIR, 'db-快照-align'));
    const Database = require(path.join(ROOT, 'node_modules/better-sqlite3'));
    const db = new Database(dbPath, { readonly: true });

    // ⚠ 三张值表的数值列名各不相同（过程层 actual_value / 原料层 value_number /
    //   产品层 current_value_number），写死一个名字会 SqliteError——第一版就栽在这。
    const measured = [];
    for (const [tbl, cols] of [
      ['task_process_metric_values', ['actual_value', 'setpoint_value', 'average_value']],
      ['task_raw_material_metric_values', ['value_number']],
      ['task_product_result_values', ['current_value_number', 'target_value_number', 'actual_value_number']],
    ]) {
      for (const col of cols) {
        for (const r of db.prepare(`SELECT field_code, ${col} AS v FROM ${tbl} WHERE task_id=? AND ${col} IS NOT NULL`).all(TASK_ID)) {
          if (r.v != null) measured.push({ table: tbl, column: col, field_code: r.field_code, value: String(r.v) });
        }
      }
    }
    if (measured.length === 0) throw new Error('候选集为空：真实测量值判据会恒真，拒绝出结论');
    const leakedValues = measured.filter(m => m.value.length >= 6 && flat.includes(m.value));
    // ⚠ 这一条**不是**离线路径特有的：包由与直连同一份代码构建，直连发出去的
    //   userContent 里是同样的内容。实测泄露点在 layer6_constraint_boundary——
    //   脱敏管线与 stripRealFieldNames 都不覆盖这一层。登记为 J60，单独裁定。
    report.j60_leaked_values = leakedValues.slice(0, 20);
    check('J60·真实测量值仍在外发内容中（两条路共有）', leakedValues.length === 0,
      { candidates: measured.length, leaked_count: leakedValues.length,
        leaked: leakedValues.slice(0, 6),
        note: '同一实现，直连路径同样发送；泄露点为 layer6_constraint_boundary' });

    const fieldCodes = measured.map(m => m.field_code).filter(Boolean);
    if (fieldCodes.length === 0) throw new Error('字段码候选集为空：判据会恒真');
    const leakedCodes = [...new Set(fieldCodes.filter(c => flat.includes(c)))];
    // stripRealFieldNames 只把 field_name 换成别名、并过滤 C 类，**从不动 field_code**。
    report.j60_leaked_codes = leakedCodes.slice(0, 30);
    check('J60·真实字段码仍在外发内容中（两条路共有）',
      leakedCodes.length === 0,
      { candidates: fieldCodes.length, leaked_count: leakedCodes.length, leaked: leakedCodes.slice(0, 6) });

    const devices = [];
    for (const [tbl, codeCol, nameCol] of [
      ['task_device_areas', 'area_code', 'area_name'],
      ['task_process_stages', 'stage_code', 'stage_name'],
      ['task_process_units', 'unit_code', 'unit_name'],
    ]) {
      for (const r of db.prepare(`SELECT ${codeCol} AS c, ${nameCol} AS n FROM ${tbl} WHERE task_id=?`).all(TASK_ID)) {
        if (r.c) devices.push(String(r.c));
        if (r.n) devices.push(String(r.n));
      }
    }
    if (devices.length === 0) throw new Error('位号候选集为空：判据会恒真');
    const leakedDevices = [...new Set(devices.filter(d => d.length >= 2 && flat.includes(d)))];
    // 实测命中的是图谱系统提示词里那句"禁止输出真实设备位号（如 R-101）"——
    // 产品自己拿一个**真实位号**当反例写进了提示词。同样是两条路共有。
    report.j60_leaked_devices = leakedDevices.slice(0, 20);
    check('J60·设备位号仍在外发内容中（两条路共有）',
      leakedDevices.length === 0,
      { candidates: devices.length, leaked_count: leakedDevices.length, leaked: leakedDevices.slice(0, 6) });

    // ── ③ 用的是产品自己的提示词与响应契约 ───────────────────────────────
    const domainBlock = db.prepare('SELECT prompt_domain_block FROM process_defs WHERE process_code=?').get(task.process_code || 'fcc');
    const blockHead = domainBlock && domainBlock.prompt_domain_block ? String(domainBlock.prompt_domain_block).slice(0, 40) : '';
    check('提示词来自产品的工艺领域块（不是网关写死的针状焦模板）',
      blockHead.length > 0 && (systemMsg.includes(blockHead) || userMsg.includes(blockHead)),
      { block_head: blockHead, in_system: systemMsg.includes(blockHead), in_user: userMsg.includes(blockHead) });
    check('不含针状焦模板特征词（旧网关模板的指纹）',
      !/延迟焦化|针状焦|中间相|热膨胀系数/.test(systemMsg + userMsg),
      { hit: (systemMsg + userMsg).match(/延迟焦化|针状焦|中间相|热膨胀系数/g) || [] });
    check('带响应契约',
      typeof payload.request?.response_contract === 'string' && payload.request.response_contract.length > 0,
      { chars: (payload.request?.response_contract || '').length });

    // ── ④ 别名钥匙落在本机，没进包 ───────────────────────────────────────
    const manifest = buf.subarray(4, 36).toString('hex');
    const ctxRow = db.prepare('SELECT graph_mode, alias_map_json IS NOT NULL AS has_alias, c5_context_json IS NOT NULL AS has_c5 FROM cdp_export_contexts WHERE input_manifest_sha256=?').get(manifest);
    report.export_context_row = ctxRow || null;
    check('导出上下文已落本机（按来源指纹可认领）', !!ctxRow, { manifest: manifest.slice(0, 16), row: ctxRow });
    check('C5 证据白名单已落本机', !!(ctxRow && ctxRow.has_c5), { row: ctxRow });
    check('别名反查表没有进包', !/alias_map/.test(flat), {});

    db.close();
    report.exported_file = { path: target, file_hash: exported.fileHash, manifest };
    report.page_errors = pageErrors;
  } catch (e) {
    check('脚本整体', false, { error: String((e && e.stack) || e) });
  } finally {
    writeExit(failed === 0 ? 0 : 1);
    try { await app.close(); } catch (_) {}
    console.log(JSON.stringify(report.checks, null, 2));
    lib.finish(failed === 0 ? 0 : 1);
  }
}
main();
