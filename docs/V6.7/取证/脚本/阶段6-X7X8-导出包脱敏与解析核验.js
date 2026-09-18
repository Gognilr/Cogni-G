/**
 * 阶段 6 · X7（导出包脱敏核验）+ X8（网关解析 .cdp）
 *
 * X7 判据：直接打开 .cdp 检查，不得含敏感原文。
 *   "敏感原文"在本仓库的口径来自两处：
 *   ① `cdp-export-service.ts` 自己的注释——三张值表「含未脱敏的真实测量值，不随 CDP 包导出」；
 *   ② 网关 `DEFAULT_PROMPT_TEMPLATE` 的【数据说明】——「字段名称、设备位号、供应商名等
 *      已替换为代号（F_ 开头 / N_ 开头）」。
 *   两条口径都要正面核对：不是"我没看见敏感词"，而是**拿库里的真值去包里搜**。
 *
 * X8 判据：网关 `parseCdpBuffer` 正确读出任务内容（用真包，不是自造包）。
 *   顺带用网关自己的 `buildUserPrompt` 把 Prompt 构建出来（纯本地，不发送、不花钱），
 *   看网关实际会把什么送出去。
 *
 * 用法：node docs/V6.7/取证/脚本/阶段6-X7X8-导出包脱敏与解析核验.js
 * 产物：运行产物/x7-x8-cdp-payload.json（含完整 payload 与构建出的 Prompt 原文）
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../../../..');
const OUTDIR = path.join(ROOT, 'docs/V6.7/取证/运行产物');
const CDP = process.env.CDP_FILE || path.join(OUTDIR, '导出包/AT-20260918-BC9482AD.cdp');
const DB = path.join(OUTDIR, 'db-快照-x6/chemical-decision.db');
const OUT = path.join(OUTDIR, 'x7-x8-cdp-payload.json');
const EXITFILE = path.join(OUTDIR, 'x7-x8.exit');

const { parseCdpBuffer, buildUserPrompt } = require(path.join(ROOT, 'CdpGateway/dist/main/cdp-core.js'));
const Database = require(path.join(ROOT, 'node_modules/better-sqlite3'));

const report = { generated_at: new Date().toISOString(), cdp_file: CDP, checks: {} };
let failed = 0;
const check = (name, ok, detail) => { report.checks[name] = { pass: !!ok, detail }; if (!ok) failed++; };

const buf = fs.readFileSync(CDP);
report.file_bytes = buf.length;

// ── X8：用网关自己的解析器读真包 ────────────────────────────────────────
let payload = null, parseErr = null;
try { payload = parseCdpBuffer(buf); } catch (e) { parseErr = e.message; }
check('X8_网关解析真包成功', !!payload, { error: parseErr });
if (!payload) { fs.writeFileSync(EXITFILE, '1'); fs.writeFileSync(OUT, JSON.stringify(report, null, 2)); process.exitCode = 1; return; }

check('X8_读出任务标识', !!(payload.task && payload.task.task_code && payload.task.process_code),
  { task: payload.task });
check('X8_来源指纹为 64 位 sha256', /^[0-9a-f]{64}$/.test(String(payload.__input_manifest_sha256)),
  { manifest: payload.__input_manifest_sha256 });

report.payload_top_keys = Object.keys(payload);
report.payload = payload;

// ── X7：拿库里的真值反查包内 ────────────────────────────────────────────
const db = new Database(DB, { readonly: true });
const TASK_ID = Number(process.env.TARGET_TASK_ID || 2);
const flat = JSON.stringify(payload);

// ① 真实测量值：三张任务值表的实际值，逐个去包里找
const measured = [];
for (const [tbl, col] of [
  ['task_process_metric_values', 'actual_value'],
  ['task_raw_material_metric_values', 'actual_value'],
  ['task_product_result_values', 'actual_value'],
]) {
  let rows = [];
  try { rows = db.prepare(`SELECT field_code, ${col} AS v FROM ${tbl} WHERE task_id=? AND ${col} IS NOT NULL`).all(TASK_ID); }
  catch (e) { rows = [{ error: e.message }]; }
  for (const r of rows) if (r.v != null) measured.push({ table: tbl, field_code: r.field_code, value: r.v });
}
const leakedValues = measured.filter(m => {
  const s = String(m.value);
  if (s.length < 3) return false;                    // 过短的数值会假命中（如 "1"）
  return flat.includes(s);
});
check('X7_三张值表的真实测量值未出现在包内', leakedValues.length === 0,
  { measured_count: measured.length, leaked: leakedValues.slice(0, 20) });

// ② 字段中文名：字段字典的显示名
const fieldNames = db.prepare('SELECT field_code, field_name FROM field_dictionary WHERE field_name IS NOT NULL').all();
const leakedNames = fieldNames.filter(f => f.field_name && f.field_name.length >= 2 && flat.includes(f.field_name));
check('X7_字段中文名未出现在包内', leakedNames.length === 0,
  { dictionary_count: fieldNames.length, leaked: leakedNames.slice(0, 20) });

// ③ 设备位号 / 区域 / 工段名称：网关模板【数据说明】声称已替换为 N_ 开头代号
//    ⚠ 第一版这里查的是 `device_areas` / `process_stages` / `process_units`——
//    库里**没有**这三张表，catch 把错误对象塞进候选数组，`d.name` 恒为 undefined
//    ⇒ 断言恒真。真实的任务快照层表名是 `task_*`，改回正确表名后结论翻转。
let deviceNames = [];
for (const [tbl, codeCol, nameCol] of [
  ['task_device_areas', 'area_code', 'area_name'],
  ['task_process_stages', 'stage_code', 'stage_name'],
  ['task_process_units', 'unit_code', 'unit_name'],
]) {
  const rows = db.prepare(`SELECT ${codeCol} AS c, ${nameCol} AS n FROM ${tbl} WHERE task_id=?`).all(TASK_ID);
  for (const r of rows) {
    if (r.c) deviceNames.push({ table: tbl, kind: 'code', text: r.c });
    if (r.n) deviceNames.push({ table: tbl, kind: 'name', text: r.n });
  }
}
if (deviceNames.length === 0) throw new Error('候选集为空，脱敏判据会恒真——拒绝出结论');
const leakedDevices = deviceNames.filter(d => d.text.length >= 2 && flat.includes(d.text));
check('X7_设备位号与区域工段名称未出现在包内', leakedDevices.length === 0,
  { candidate_count: deviceNames.length, leaked_count: leakedDevices.length, leaked: leakedDevices.slice(0, 30) });

// ③′ 正面核对网关模板对数据形态的承诺：代号应为 F_ / N_ 开头
const targetCodes = (payload.allowed_action_targets || []).map(t => String(t.field_code));
const nonPrefixed = targetCodes.filter(c => !/^F_/.test(c));
check('X7_回写字段码符合网关模板声称的 F_ 代号形态', nonPrefixed.length === 0,
  { total: targetCodes.length, non_prefixed_count: nonPrefixed.length, sample: nonPrefixed.slice(0, 5) });

// ④ 供应商名
let suppliers = [];
try { suppliers = db.prepare('SELECT supplier_name FROM suppliers WHERE supplier_name IS NOT NULL').all().map(r => r.supplier_name); } catch (_) {}
const leakedSuppliers = suppliers.filter(s => s && s.length >= 2 && flat.includes(s));
check('X7_供应商名未出现在包内', leakedSuppliers.length === 0, { supplier_count: suppliers.length, leaked: leakedSuppliers });

// ⑤ 包自称的机密性标注必须如实（它不是加密容器）
check('X7_包头如实标注未加密', payload.header && payload.header.confidentiality === 'integrity_checked_not_encrypted',
  { header: payload.header });

// ── 网关实际会送出去什么（纯本地构建，不发送） ─────────────────────────
let prompt = null, promptErr = null;
try { prompt = buildUserPrompt(payload); } catch (e) { promptErr = e.message; }
report.gateway_user_prompt = prompt;
report.gateway_user_prompt_error = promptErr;
report.gateway_prompt_stats = prompt ? {
  chars: prompt.length,
  has_process_metric_block: prompt.includes('【工艺参数数据】'),
  has_stage_result_block: prompt.includes('【中间检测结果】'),
  has_product_result_block: prompt.includes('【产品质量指标】'),
  allowed_target_count: Array.isArray(payload.allowed_action_targets) ? payload.allowed_action_targets.length : 0,
  ml_summary_present_in_payload: !!payload.ml_prediction_summary,
  ml_summary_used_in_prompt: prompt.includes('ml_prediction') || prompt.includes('预测'),
} : null;

db.close();
report.failed_checks = failed;
fs.writeFileSync(OUT, JSON.stringify(report, null, 2), 'utf8');
fs.writeFileSync(EXITFILE, String(failed === 0 ? 0 : 1), 'utf8');
console.log(JSON.stringify({ checks: report.checks, prompt_stats: report.gateway_prompt_stats, failed }, null, 2));
process.exitCode = failed === 0 ? 0 : 1;
