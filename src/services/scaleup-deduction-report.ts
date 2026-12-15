/**
 * V6.8 S4-2c（S4 方案 §3.8）· 放大推演「报告与实测」。
 *
 * 只读汇总：某放大推演任务的建议区间（recommendations）、执行反馈里录回的中试实测值
 * （execution_feedbacks.actual_values_json）、外推 / 先验 / 未映射个数，并逐条做「命中 / 偏高 / 偏低 / 待实测」对比。
 *
 * 实测值的键（S4-2a 复核移交，开工核实结论）：actual_values_json 的键 = 本任务建议条目的 action_target_code，
 * 即**目标级的真实字段码**（放大任务的 process_code 取目标级，建议落库前已还原到目标级字段）；
 * 反馈弹窗在放大任务里按建议条目生成实测输入框，键由建议条目带出，使用者不手打编码。
 *
 * 不写任何表：实测回录走既有的执行反馈（workflow.submitExecutionFeedback），不新建表；
 * 旧 scaleup:recordActuals 只对旧推演（scaleup_runs）可读可写，本模块不碰。
 * 报告只在本机渲染与导出，不含绝对放大依据（容积 / 处理量）与任何字段编码。
 */
import { getDatabase } from '../main/database';
import { scaleupDeductionService } from './scaleup-deduction-service';
import { ML_PRIOR_DISCLOSURE_NONE, ML_PRIOR_DEVELOPMENT_LABEL, type StoredMlPrior } from './scaleup-deduction-outbound';

const LEVEL_LABEL: Record<string, string> = { lab: '小试', pilot: '中试', prod: '生产' };

export type DeductionVerdict = 'hit' | 'above' | 'below' | 'no_actual' | 'no_range';

export interface DeductionReportRow {
  recommendation_id: number;
  /** 目标级字段码：只给渲染层按字典精度格式化数值，不展示。 */
  target_code: string;
  target_name: string;
  direction: string | null;
  range_min: number | null;
  range_max: number | null;
  unit: string | null;
  risk_level: string | null;
  decision_status: string | null;
  actual_value: number | null;
  verdict: DeductionVerdict;
  /** 实测落在区间外时，距最近一端的距离（区间内为 0；无实测 / 无区间为 null）。 */
  deviation: number | null;
}

export interface DeductionPriorEntry { field_code: string; field_name: string; unit: string | null; mean: number; ci_low: number; ci_high: number }

export interface DeductionReport {
  task_id: number;
  project_id: number;
  morris: import('./scaleup-deduction-morris').DeductionMorrisView | null;
  task_name: string;
  task_status: string;
  from_label: string;
  to_label: string;
  scale_ratio: number | null;
  extrapolation_exceeded: boolean;
  unmapped_count: number;
  created_at: string;
  prior: {
    status: 'available' | 'unavailable' | 'ood' | 'failed';
    disclosure: string;
    development_reference: boolean;
    entries: DeductionPriorEntry[];
  };
  rows: DeductionReportRow[];
  counts: { total: number; hit: number; miss: number; pending: number; no_range?: number };
  feedback: { time: string | null; summary: string | null; note: string | null; deviation_reason: string | null } | null;
  /** 给使用者看的披露语（本地写死）。 */
  disclosures: string[];
}

function finite(v: unknown): number | null {
  if (typeof v !== 'number' && (typeof v !== 'string' || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(v.trim()))) return null;
  const n = typeof v === 'number' ? v : parseFloat(v);
  return Number.isFinite(n) ? n : null;
}

export function judgeVerdict(min: number | null, max: number | null, actual: number | null): { verdict: DeductionVerdict; deviation: number | null } {
  if ((min === null && max === null) || (min !== null && !Number.isFinite(min)) || (max !== null && !Number.isFinite(max))) {
    return { verdict: 'no_range', deviation: null };
  }
  if (actual === null || !Number.isFinite(actual)) return { verdict: 'no_actual', deviation: null };
  const lo = min !== null && max !== null ? Math.min(min, max) : min;
  const hi = min !== null && max !== null ? Math.max(min, max) : max;
  if (lo !== null && actual < lo) return { verdict: 'below', deviation: lo - actual };
  if (hi !== null && actual > hi) return { verdict: 'above', deviation: actual - hi };
  return { verdict: 'hit', deviation: 0 };
}

function parsePrior(raw: unknown): StoredMlPrior | null {
  if (typeof raw !== 'string' || !raw) return null;
  try {
    const parsed = JSON.parse(raw) as StoredMlPrior;
    return parsed && parsed.schema === 'scaleup-ml-prior.v1' ? parsed : null;
  } catch { return null; }
}

function priorSummary(dossier: Record<string, unknown>): DeductionReport['prior'] {
  const prior = parsePrior(dossier.ml_prior_json);
  if (!prior || prior.status === 'unavailable') {
    return { status: 'unavailable', disclosure: ML_PRIOR_DISCLOSURE_NONE, development_reference: false, entries: [] };
  }
  if (prior.status !== 'available' || !prior.predictions) {
    const text = prior.status === 'ood' ? '起始规模的基准工况超出模型适用域，模型先验不可用' : '模型先验暂不可用';
    return { status: prior.status, disclosure: text, development_reference: false, entries: [] };
  }
  const db = getDatabase();
  let carried: Array<{ from_field_code: string; to_field_code: string }> = [];
  try {
    const snap = JSON.parse(String(dossier.mapping_snapshot_json || '{}')) as { carried?: typeof carried };
    carried = Array.isArray(snap.carried) ? snap.carried : [];
  } catch { carried = []; }
  const toByFrom = new Map(carried.map(item => [item.from_field_code, item.to_field_code]));
  const info = db.prepare('SELECT field_name, unit FROM field_dictionary WHERE field_code=?');
  const entries: DeductionPriorEntry[] = [];
  for (const [fromCode, p] of Object.entries(prior.predictions)) {
    const toCode = toByFrom.get(fromCode);
    if (!toCode) continue;
    if (![p.mean, p.ci_low, p.ci_high].every(v => typeof v === 'number' && Number.isFinite(v))) continue;
    const row = info.get(toCode) as { field_name: string | null; unit: string | null } | undefined;
    entries.push({ field_code: toCode, field_name: row?.field_name || '（未命名字段）', unit: row?.unit ?? null, mean: p.mean, ci_low: p.ci_low, ci_high: p.ci_high });
  }
  entries.sort((a, b) => a.field_name.localeCompare(b.field_name));
  return {
    status: 'available',
    disclosure: prior.development_reference ? ML_PRIOR_DEVELOPMENT_LABEL : '起始规模基准工况的模型预测（区间已按放大倍数放宽），不是目标装置的预测，仅作先验参考',
    development_reference: prior.development_reference === true,
    entries,
  };
}

/** 单个放大推演任务的报告数据；不是放大推演任务返回 null。 */
export function getDeductionReport(taskId: number): DeductionReport | null {
  const dossier = scaleupDeductionService.getByTask(taskId);
  if (!dossier) return null;
  const db = getDatabase();
  const task = db.prepare('SELECT task_name, task_status FROM analysis_tasks WHERE id=?').get(taskId) as { task_name: string; task_status: string } | undefined;
  if (!task) return null;

  const recs = db.prepare(`SELECT id, action_target_code, action_target_name, action_direction, suggested_range_min, suggested_range_max,
      unit, risk_level, expert_decision_status
    FROM recommendations WHERE task_id=? ORDER BY id`).all(taskId) as Array<Record<string, unknown>>;
  const fb = db.prepare(`SELECT feedback_time, actual_result_summary, actual_execution_note, deviation_reason, actual_values_json
    FROM execution_feedbacks WHERE task_id=? ORDER BY id DESC LIMIT 1`).get(taskId) as Record<string, unknown> | undefined;
  let actuals: Record<string, unknown> = {};
  if (fb && typeof fb.actual_values_json === 'string' && fb.actual_values_json) {
    try {
      const parsed = JSON.parse(fb.actual_values_json);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) actuals = parsed as Record<string, unknown>;
    } catch { actuals = {}; }
  }

  const rows: DeductionReportRow[] = recs.map(rec => {
    const a = finite(rec.suggested_range_min), b = finite(rec.suggested_range_max);
    // 损坏端点不能偷换成合法的单边区间。
    const invalid = (a === null && rec.suggested_range_min != null) || (b === null && rec.suggested_range_max != null);
    const min = invalid ? null : a !== null && b !== null ? Math.min(a, b) : a;
    const max = invalid ? null : a !== null && b !== null ? Math.max(a, b) : b;
    const actual = Object.prototype.hasOwnProperty.call(actuals, String(rec.action_target_code)) ? finite(actuals[String(rec.action_target_code)]) : null;
    const { verdict, deviation } = judgeVerdict(min, max, actual);
    return {
      recommendation_id: Number(rec.id),
      target_code: String(rec.action_target_code || ""),
      target_name: String(rec.action_target_name || '（未命名字段）'),
      direction: rec.action_direction == null ? null : String(rec.action_direction),
      range_min: min,
      range_max: max,
      unit: rec.unit == null ? null : String(rec.unit),
      risk_level: rec.risk_level == null ? null : String(rec.risk_level),
      decision_status: rec.expert_decision_status == null ? null : String(rec.expert_decision_status),
      actual_value: actual,
      verdict,
      deviation,
    };
  });
  const hit = rows.filter(r => r.verdict === 'hit').length;
  const miss = rows.filter(r => r.verdict === 'above' || r.verdict === 'below').length;
  const missingRange = rows.filter(r => r.verdict === 'no_range').length;
  const ratio = finite(dossier.scale_ratio);
  const exceeded = Number(dossier.extrapolation_exceeded) === 1;
  const prior = priorSummary(dossier);
  let morris: DeductionReport['morris'] = null;
  const stored = parsePrior(dossier.ml_prior_json);
  if (stored?.morris_run_id && prior.status === 'available' && typeof dossier.ml_prior_json === 'string') {
    try {
      const { readDeductionMorris } = require('./scaleup-deduction-morris') as typeof import('./scaleup-deduction-morris');
      morris = readDeductionMorris(taskId, dossier.ml_prior_json);
    } catch { /* 历史报告缺筛查依赖时仍可回看，绝不补算 */ }
  }
  const disclosures: string[] = [];
  if (exceeded) disclosures.push('放大倍数超出可靠外推范围，所有建议区间只能作为中试方案的起点，必须以中试实测为准。');
  if (Number(dossier.unmapped_count) > 0) disclosures.push(`有 ${Number(dossier.unmapped_count)} 个起始规模字段没有已确认的对应关系，未参与本次推演。`);
  disclosures.push(prior.status === 'available' ? prior.disclosure : (prior.status === 'unavailable' ? ML_PRIOR_DISCLOSURE_NONE : prior.disclosure));
  disclosures.push('建议区间由大模型依据放大基准给出，不是目标装置的预测值；是否采纳以专家决策与中试实测为准。');

  return {
    task_id: taskId,
    project_id: Number(dossier.project_id),
    morris,
    task_name: task.task_name,
    task_status: task.task_status,
    from_label: LEVEL_LABEL[String(dossier.from_level)] || String(dossier.from_level),
    to_label: LEVEL_LABEL[String(dossier.to_level)] || String(dossier.to_level),
    scale_ratio: ratio !== null && ratio > 0 ? ratio : null,
    extrapolation_exceeded: exceeded,
    unmapped_count: Number(dossier.unmapped_count) || 0,
    created_at: String(dossier.created_at || ''),
    prior,
    rows,
    counts: { total: rows.length, hit, miss, pending: rows.length - hit - miss - missingRange, ...(missingRange ? { no_range: missingRange } : {}) },
    feedback: fb ? {
      time: fb.feedback_time == null ? null : String(fb.feedback_time),
      summary: fb.actual_result_summary == null ? null : String(fb.actual_result_summary),
      note: fb.actual_execution_note == null ? null : String(fb.actual_execution_note),
      deviation_reason: fb.deviation_reason == null ? null : String(fb.deviation_reason),
    } : null,
    disclosures,
  };
}

/** 项目下全部（未进回收站的）放大推演任务的报告数据，新的在前。 */
export function listDeductionReports(projectId: number): DeductionReport[] {
  const list = scaleupDeductionService.listByProject(projectId);
  const out: DeductionReport[] = [];
  for (const item of list) {
    const report = getDeductionReport(Number(item.task_id));
    if (report) out.push(report);
  }
  return out;
}

function esc(value: unknown): string {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function num(v: number | null): string {
  return v === null ? '—' : String(Number(v.toPrecision(6)));
}

function rangeText(r: DeductionReportRow): string {
  if (r.range_min === null) return r.range_max === null ? '—' : '≤ ' + num(r.range_max);
  return r.range_max === null ? '≥ ' + num(r.range_min) : num(r.range_min) + ' ~ ' + num(r.range_max);
}

const VERDICT_TEXT: Record<DeductionVerdict, string> = {
  hit: '命中区间', above: '高于区间', below: '低于区间', no_actual: '待实测', no_range: '无区间',
};

export interface DeductionReportDocument {
  report_type: 'scaleup_deduction';
  title: string;
  file_name: string;
  html: string;
}

/** 可导出的报告（沿用放大可行性报告的 HTML 外观，由既有 report:exportPdf / report:exportDoc 写文件）。 */
export function buildDeductionReport(taskId: number, expectedRunId?: string | null): DeductionReportDocument {
  const report = getDeductionReport(taskId);
  if (!report) throw new Error('该任务不是放大推演任务');
  if (expectedRunId !== undefined && expectedRunId !== (report.morris?.run_id ?? null)) {
    throw new Error('推演敏感度证据已变更，请刷新报告后重试');
  }
  const title = '放大推演报告';
  const screening = report.morris;
  const morrisHtml = screening
    ? '<h2>参数敏感度 · Morris</h2><p>起始级模型的敏感度仅供筛查，不是目标装置的预测。</p>'
      + '<p>模型版本：' + esc(screening.model_version) + ' · ' + esc(screening.run_id) + '</p>'
      + '<table><thead><tr><th>目标</th><th>参数</th><th>μ*</th><th>σ</th></tr></thead><tbody>'
      + screening.targets.map(t => t.effects.map(e => '<tr><td>' + esc(t.name) + '</td><td>' + esc(e.name)
        + '</td><td>' + esc(num(e.mu_star)) + '</td><td>' + esc(num(e.sigma)) + '</td></tr>').join('')).join('')
      + '</tbody></table>'
    : '<p>本次无可用的模型敏感度证据</p>';
  const rowsHtml = report.rows.length
    ? report.rows.map(r => `<tr><td>${esc(r.target_name)}</td><td>${esc(rangeText(r))}${r.unit ? ' ' + esc(r.unit) : ''}</td>`
      + `<td>${esc(r.actual_value === null ? '—' : num(r.actual_value))}${r.actual_value !== null && r.unit ? ' ' + esc(r.unit) : ''}</td>`
      + `<td>${esc(VERDICT_TEXT[r.verdict])}${r.deviation ? '（偏离 ' + esc(num(r.deviation)) + '）' : ''}</td></tr>`).join('')
    : '<tr><td colspan="4">本任务还没有建议条目</td></tr>';
  const priorHtml = report.prior.entries.length
    ? '<table><thead><tr><th>字段</th><th>预测均值</th><th>区间</th></tr></thead><tbody>'
      + report.prior.entries.map(e => `<tr><td>${esc(e.field_name)}</td><td>${esc(num(e.mean))}${e.unit ? ' ' + esc(e.unit) : ''}</td><td>${esc(num(e.ci_low))} ~ ${esc(num(e.ci_high))}</td></tr>`).join('')
      + '</tbody></table>'
    : '';
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
body{font-family:SimSun,"Segoe UI",sans-serif;color:#1a2332;line-height:1.55;padding:0 4mm 22mm;}h1,h2{font-family:SimHei,"Segoe UI",sans-serif;}h1{font-size:22px;text-align:center;}h2{font-size:16px;border-bottom:1px solid #c8d0db;padding-bottom:4px;margin-top:22px;}table{border-collapse:collapse;width:100%;margin:8px 0 14px;}th,td{border:1px solid #d7dee8;padding:5px 7px;font-size:11px;text-align:left;vertical-align:top;}th{background:#f2f5f9;}ul{padding-left:20px;}.report-disclaimer{position:fixed;bottom:0;left:0;right:0;padding:6px 14mm;background:#f7f8fa;border-top:1px solid #d7dee8;color:#5c6573;font-size:9px;text-align:center;}</style></head><body>
<h1>${esc(title)}</h1>
<h2>基本信息</h2>
<table><tbody>
<tr><th>任务</th><td>${esc(report.task_name)}</td></tr>
<tr><th>放大方向</th><td>${esc(report.from_label)} → ${esc(report.to_label)}（放大倍数 ${esc(num(report.scale_ratio))}${report.extrapolation_exceeded ? '，超出可靠外推范围' : ''}）</td></tr>
<tr><th>未参与推演的字段</th><td>${esc(report.unmapped_count)} 个</td></tr>
</tbody></table>
<h2>建议区间与中试实测</h2>
<table><thead><tr><th>参数</th><th>建议区间</th><th>中试实测</th><th>对比</th></tr></thead><tbody>${rowsHtml}</tbody></table>
<p>命中 ${esc(report.counts.hit)} 项，偏离 ${esc(report.counts.miss)} 项，待实测 ${esc(report.counts.pending)} 项，无区间 ${esc(report.counts.no_range ?? 0)} 项。</p>
<h2>模型先验</h2>
<p>${esc(report.prior.disclosure)}</p>${priorHtml}
${morrisHtml}
<h2>说明与局限</h2>
<ul>${report.disclosures.map(d => `<li>${esc(d)}</li>`).join('')}</ul>
<div class="report-disclaimer">本报告基于模型推演生成，不替代财务核算与工程评估</div>
</body></html>`;
  return { report_type: 'scaleup_deduction', title, file_name: `scaleup-deduction-${taskId}`, html };
}
