import { getDatabase } from '../main/database';
import { auditRepository } from '../repositories/audit-repository';
import { contentSha256 } from '../shared/contracts/canonical-hash';
import { assessReidentification } from './reidentification-risk-service';
import { reportEvidenceService } from './report-evidence-service';

type Row = Record<string, unknown>;
type Locale = 'zh' | 'en';
const schema = 'gongzhice-closed-report-v1';

function text(value: unknown): string {
  return String(value == null || value === '' ? '—' : value)
    .replace(/&/g, '&amp;').replace(/=/g, '&#61;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// Even if someone replaces a local hash along with its payload, never put arbitrary
// database HTML in a privileged window. Only the fixed table grammar below and the
// three literal attributes of the evidence appendix are allowed.
function staticDocument(html: unknown): string {
  if (typeof html !== 'string' || !html.startsWith('<h1>') || !html.endsWith('</section>') ||
      html.replace(/<\/?(?:h[123]|p|strong|table|thead|tbody|tr|th|td|section)>|<(?:td|p) class="mono">|<td colspan="4">|<section class="report-evidence-page" style="break-before:page;page-break-before:always;margin-top:24px">/g, '').includes('<')) {
    throw new Error('REPORT_SNAPSHOT_INVALID');
  }
  return html;
}

function parsed(value: unknown): unknown {
  if (typeof value !== 'string') return null;
  try { return JSON.parse(value); } catch { return null; }
}
function row(value: unknown): value is Row {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function predictions(raw: unknown): Row[] | null {
  if (raw == null) return [];
  const data = parsed(raw);
  const items = row(data) ? data.predictions : data;
  if (Array.isArray(items)) return items.every(row) ? items : null;
  if (!row(items)) return null;
  return Object.entries(items).map(([field_code, item]) => row(item)
    ? { field_code, ...item } : { field_code, predicted_value: item });
}
function range(low: unknown, high: unknown): string | null {
  return typeof low === 'number' && typeof high === 'number' && Number.isFinite(low) && Number.isFinite(high) && low <= high
    ? low + ' ~ ' + high : null;
}
function feedbackInstant(raw: unknown): number {
  if (typeof raw !== 'string') return NaN;
  const value = raw.trim();
  if (!/^\d{4}-\d\d-\d\d[ T](?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d\d:?\d\d)?$/.test(value)) return NaN;
  const midnight = Date.parse(value.slice(0, 10) + 'T00:00:00Z');
  return Number.isFinite(midnight) && new Date(midnight).toISOString().slice(0, 10) === value.slice(0, 10)
    ? Date.parse(value.replace(' ', 'T').replace(/(\d\d:\d\d:\d\d(?:\.\d+)?)$/, '$1Z')) : NaN;
}

// Materialise the published projection, not the underlying task, raw snapshots,
// mapping samples, audit details or another user's records. No side table or TTL.
export function captureClosedReport(taskId: number, closedAt: string) {
  const db = getDatabase();
  if (!db.inTransaction) throw new Error('REPORT_CLOSE_TRANSACTION_REQUIRED');
  const all = (sql: string) => db.prepare(sql).all(taskId) as Row[];
  const [task] = all('SELECT task_code, task_name, task_type, creator_name, confidentiality_level, created_at, analysis_completed_at, target_summary, constraint_summary, process_code, production_batch_id FROM analysis_tasks WHERE id=?');
  if (!task) throw new Error('REPORT_TASK_MISSING');
  const materials = all('SELECT v.field_code,v.field_name,v.value_number,v.value_text,v.unit,m.material_type_name,m.material_type_code FROM task_raw_material_metric_values v LEFT JOIN task_raw_materials m ON m.id=v.task_raw_material_id AND m.task_id=v.task_id WHERE v.task_id=? ORDER BY v.id');
  const process = all('SELECT v.field_code,v.field_name,v.setpoint_value,v.actual_value,v.unit,s.stage_name,s.stage_code,u.unit_name,u.unit_code FROM task_process_metric_values v LEFT JOIN task_process_stages s ON s.id=v.task_process_stage_id AND s.task_id=v.task_id LEFT JOIN task_process_units u ON u.id=v.task_process_unit_id AND u.task_id=v.task_id WHERE v.task_id=? ORDER BY v.id');
  const stages = all('SELECT v.result_code,v.result_name,v.current_value_number,v.current_value_text,v.target_value_number,v.target_value_text,v.unit,s.stage_name,s.stage_code FROM task_stage_result_values v LEFT JOIN task_process_stages s ON s.id=v.task_process_stage_id AND s.task_id=v.task_id WHERE v.task_id=? ORDER BY v.id');
  const products = all('SELECT field_code,field_name,current_value_number,current_value_text,target_value_number,target_value_text,actual_value_number,actual_value_text,unit FROM task_product_result_values WHERE task_id=? ORDER BY id');
  const recs = all('SELECT goal_text,expert_decision_status,action_target_code,action_target_name,action_direction,suggested_range_min,suggested_range_max,unit,model_reasoning_summary,expert_feedback_note,final_execution_value,completion_truncated FROM recommendations WHERE task_id=? ORDER BY priority_level DESC,id');
  const feedback = all('SELECT actual_execution_note,actual_result_summary,deviation_reason,feedback_time,feedback_status FROM execution_feedbacks WHERE task_id=? ORDER BY created_at DESC,id DESC');
  const latest = feedback.filter(f => (f.feedback_status === 'completed' || f.feedback_status === 'validated') && Number.isFinite(feedbackInstant(f.feedback_time)))
    .sort((a,b) => feedbackInstant(b.feedback_time) - feedbackInstant(a.feedback_time))[0]?.feedback_time;
  const [ml] = all('SELECT prediction_json,model_version,computed_at FROM ml_prediction_results WHERE task_id=?');
  const predicted = predictions(ml?.prediction_json);
  const risk = assessReidentification(db, taskId);
  const decisions = all('SELECT snapshot_id,raw_input_hash,created_at,desens_version,prompt_template_code,prompt_version_no,rule_version,ml_model_version,completion_json FROM decision_snapshots WHERE task_id=? ORDER BY created_at DESC,id DESC');
  const gates = all('SELECT id,snapshot_sha256,snapshot_status,invalidated_at FROM production_evidence_snapshots WHERE task_id=? ORDER BY created_at DESC,rowid DESC LIMIT 1');
  const logs = auditRepository.listAuditLogsByTask(taskId).slice(0,20);
  const incomplete = recs.some(r => r.completion_truncated === 1) || decisions.some(d => {
    const status = parsed(d.completion_json);
    return row(status) && status.truncated === true;
  });
  const dictionary = db.prepare('SELECT field_name FROM field_dictionary WHERE field_code=? AND (process_code=? OR process_code IS NULL) ORDER BY process_code IS NULL LIMIT 1');
  const fields = new Map<string, unknown>();
  function field(code: unknown, name?: unknown): unknown {
    if (typeof code !== 'string' || !code) return name;
    if (!fields.has(code)) fields.set(code, (dictionary.get(code, task.process_code) as Row | undefined)?.field_name);
    return fields.get(code) || name || code;
  }

  function render(locale: Locale) {
    const appendix = reportEvidenceService.buildTaskAppendix(taskId, locale, true);
    const t = (zh: string, en: string) => locale === 'zh' ? zh : en;
    const missing = t('结案时无可核实记录', 'No verifiable record at closure');
    const section = (title: string) => '<h2>' + title + '</h2>';
    function table(title: string, headings: string, rows: unknown[][]) {
      const prefix = title ? '<h3>' + title + '</h3>' : '';
      if (!rows.length) return prefix + '<p>' + missing + '</p>';
      return prefix + '<table><thead><tr>' + headings.split('|').map(h => '<th>' + text(h) + '</th>').join('') +
        '</tr></thead><tbody>' + rows.map(cells => '<tr>' + cells.map(c => '<td>' + text(c) + '</td>').join('') + '</tr>').join('') + '</tbody></table>';
    }
    const pair = t('项目|记录', 'Item|Record');
    const html = '<h1>' + t('工艺分析报告 · 结案封存','Process Analysis Report · Closed') + '</h1>' +
      '<p>' + text(task.task_name) + ' · ' + text(task.task_code) + '</p><p>' + t('结案时间：','Closed: ') + text(closedAt) + '</p>' +
      '<p>' + t('以下是结案时留存的正文、依据和附录，不代表分析当时或当前状态。未留存项以“—”标示。','Body, basis and appendix as recorded at closure, not at analysis time or today. Unrecorded values are shown as “—”.') + '</p>' +
      section(t('一、任务基本信息','1. Task')) +
      table('', pair, [
        [t('任务类型','Type'), task.task_type], [t('保密级别','Confidentiality'), task.confidentiality_level],
        [t('创建人','Creator'), task.creator_name], [t('任务创建','Created'), task.created_at],
        [t('分析完成','Analysis completed'), task.analysis_completed_at], [t('反馈确认','Feedback confirmed'), latest],
        [t('工艺','Process'), task.process_code], [t('生产批次','Batch'), task.production_batch_id],
        [t('分析目标','Goal'), task.target_summary], [t('约束条件','Constraints'), task.constraint_summary],
      ]) +
      section(t('二、任务六层数据','2. Task data')) +
      table(t('原料','Materials'), t('原料|字段名称|数值|单位','Material|Field|Value|Unit'),
        materials.map(m => [m.material_type_name || m.material_type_code, field(m.field_code,m.field_name),m.value_number ?? m.value_text,m.unit])) +
      table(t('工艺参数','Process parameters'),t('工艺段|操作单元|字段名称|设定值|实际值|单位','Stage|Unit|Field|Setpoint|Actual|UOM'),
        process.map(m => [m.stage_name || m.stage_code,m.unit_name || m.unit_code,field(m.field_code,m.field_name),m.setpoint_value,m.actual_value,m.unit])) +
      table(t('中间产出','Intermediate results'),t('工艺段|字段名称|当前值|目标值|单位','Stage|Field|Current|Target|Unit'),
        stages.map(m => [m.stage_name || m.stage_code,field(m.result_code,m.result_name),m.current_value_number ?? m.current_value_text,m.target_value_number ?? m.target_value_text,m.unit])) +
      table(t('产品质量','Product quality'),t('字段名称|当前值|目标值|实际值|单位','Field|Current|Target|Actual|Unit'),
        products.map(m => [field(m.field_code,m.field_name),m.current_value_number ?? m.current_value_text,m.target_value_number ?? m.target_value_text,m.actual_value_number ?? m.actual_value_text,m.unit])) +
      section(t('三、模型与可追溯证据','3. Model and traceability')) +
      table(t('ML 预测记录','Prediction record'),t('模型版本|计算时间','Model version|Computed'),ml ? [[ml.model_version,ml.computed_at]] : []) +
      table(t('ML 预测结果','ML predictions'),t('字段名称|预测值|当前值|原始分位数 q10 / q90|旧记录范围（未核实校准）|单位','Field|Prediction|Current|Raw q10 / q90|Legacy range (calibration unverified)|Unit'),
        (predicted || []).map(m => [field(m.field_code || m.target),m.predicted_value ?? m.value,m.current_value,range(m.q10,m.q90),range(m.confidence_interval_low,m.confidence_interval_high),m.unit])) +
      table(t('脱敏隐私度量（k-匿名性）','k-anonymity'),t('k 值|脱敏字段总数|唯一可识别字段','k|Fields|Unique fields'),
        risk.available && risk.total_fields ? [[risk.k,risk.total_fields,risk.vulnerable_fields.map(c => field(c)).join(', ') || t('无','None')]] : []) +
      table(t('决策依据','Decision basis'),t('快照编号|输入摘要|分析快照时间|脱敏版本|提示词模板|规则版本|模型版本','Snapshot|Input hash|Time|Masking|Prompt|Rules|Model'),
        decisions.map(d => [d.snapshot_id,d.raw_input_hash,d.created_at,d.desens_version,String(d.prompt_template_code || '—') + (d.prompt_version_no == null ? '' : ' v' + d.prompt_version_no),d.rule_version,d.ml_model_version])) +
      table(t('批次证据末条登记（非准入结论）','Last evidence record (not an admission decision)'),t('编号|摘要|登记状态|失效时间','ID|Digest|Recorded state|Invalidated'),
        gates.map(g => [g.id,g.snapshot_sha256,g.snapshot_status,g.invalidated_at])) +
      table(t('结案时最近 20 条任务审计摘要','Last 20 task audit records at closure'),t('操作时间|审计动作|操作人','Time|Action|Operator'),
        logs.map(a => [a.created_at,a.action_code,a.operator_name])) +
      section(t('四、AI 推荐建议','4. AI recommendations')) +
      (incomplete ? '<p><strong>' + t('模型输出被截断，建议可能不完整。','Model output truncated. Recommendations may be incomplete.') + '</strong></p>' : '') +
      (recs.length ? recs.map((r,i) => table((i+1) + '. ' + text(r.goal_text), pair, [
        [t('决策状态','Decision'),r.expert_decision_status],[t('操作对象','Target'),field(r.action_target_code,r.action_target_name)],
        [t('调整方向','Direction'),r.action_direction],[t('建议下限','Minimum'),r.suggested_range_min],[t('建议上限','Maximum'),r.suggested_range_max],
        [t('单位','Unit'),r.unit],[t('推理依据','Reasoning'),r.model_reasoning_summary],[t('专家备注','Expert notes'),r.expert_feedback_note],
        [t('批准值','Approved value'),r.final_execution_value],
      ])).join('') : '<p>' + missing + '</p>') +
      section(t('五、执行反馈记录','5. Execution feedback')) +
      table('',t('实际执行情况|实际结果摘要|偏差原因|反馈时间','Execution|Result|Deviation|Time'),
        feedback.map(f => [f.actual_execution_note,f.actual_result_summary,f.deviation_reason,Number.isFinite(feedbackInstant(f.feedback_time)) ? f.feedback_time : null])) +
      '<p>' + t('反馈办结不代表建议已执行或效果已核实。内部资料，请勿外传。','Closed feedback does not verify execution or effectiveness. Internal use only.') + '</p>' + appendix.html;
    return { html:staticDocument(html), sha:appendix.evidence_sha256 };
  }

  const zh = render('zh'), en = render('en');
  if (zh.sha !== en.sha) throw new Error('REPORT_BASIS_CHANGED');
  const data = { schema, task_id:taskId, task_code:task.task_code, task_name:task.task_name, closed_at:closedAt,
    zh:zh.html, en:en.html, evidence_sha256:zh.sha };
  return { data, sha256: contentSha256(data) };
}

export function readClosedReport(taskId: number, locale: Locale) {
  const db = getDatabase();
  const task = db.prepare('SELECT task_code,task_status FROM analysis_tasks WHERE id=?').get(taskId) as Row | undefined;
  if (!task) throw new Error('REPORT_TASK_MISSING');
  if (task.task_status !== 'archived') return null;
  const archive = db.prepare('SELECT task_code,task_name,snapshot_json FROM analysis_tasks_archive WHERE original_task_id=?').get(taskId) as Row | undefined;
  const snapshot = parsed(archive?.snapshot_json);
  if (archive && archive.task_code !== task.task_code) throw new Error('REPORT_ARCHIVE_MISMATCH');
  if (!row(snapshot) || !Object.prototype.hasOwnProperty.call(snapshot,'closed_report')) {
    // A prior version cannot provide a contemporaneous basis. A missing/corrupt
    // envelope is never repaired from current rows. Do not export a substitute.
    const title = locale === 'en' ? 'Historical report unavailable' : '历史报告缺失';
    const notice = locale === 'en'
      ? 'Original body, evidence and appendix were not retained or cannot be verified. Current settings were not substituted. Formal export is unavailable.'
      : '原始正文、结案依据与附录未留存或无法核实，未使用当前配置补齐。无法导出正式报告。';
    return { task_code:task.task_code, task_name:archive?.task_name ?? task.task_code, marker:null,
      html:'<h1>' + title + '</h1><p>' + text(task.task_code) + '</p><p>' + notice + '</p>', sha256:null, evidence_sha256:null };
  }
  const seal = snapshot.closed_report;
  if (!row(seal) || !row(seal.data) || seal.data.schema !== schema || seal.data.task_id !== taskId ||
      seal.data.task_code !== task.task_code || seal.data.task_name !== archive?.task_name ||
      seal.data.closed_at !== snapshot.archived_at || typeof seal.data.evidence_sha256 !== 'string' ||
      !/^[0-9a-f]{64}$/.test(seal.data.evidence_sha256) || seal.sha256 !== contentSha256(seal.data)) {
    throw new Error('REPORT_SNAPSHOT_INVALID');
  }
  const html = staticDocument(seal.data[locale]);
  return { task_code:task.task_code, task_name:seal.data.task_name, marker:'closed:' + locale + ':' + seal.sha256,
    html, sha256:seal.sha256, evidence_sha256:seal.data.evidence_sha256 };
}
