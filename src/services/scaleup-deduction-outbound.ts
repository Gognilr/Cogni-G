/**
 * V6.8 S4-2b（S4 方案 §3.1 出境块、§3.5 ML 先验证据）· 放大推演任务的出境上下文与可选先验。
 *
 * 一、`buildScaleupContextBlock`：任务上下文构造器给放大推演任务附的 `scaleup_context` 块（脱敏前）。
 *    只含本地写死的任务目的句、放大倍数（比值）与外推标记、π 相似度（量纲名 + 比值 + 是否守恒）、
 *    未映射字段个数、ML 先验、机理校核结论（关联式名称 + 通过 / 偏差，不含数值）。
 *    绝不含：绝对放大依据（容积 / 处理量）、相似度的 basis_key（它是字段码形态）、起始级的字段码 / 任务名 / 工艺码。
 *    块里的数值（先验）由脱敏管线 processScaleupContext 按目标级字段已写下的线性映射变换，取不到变换整条剔除。
 *
 * 二、`refreshScaleupMlPrior`：ML 只作**可选先验证据**。
 *    · 只有起始级工艺有**已上岗模型**才调用（生产模式 = 与 D2 同口径的 resolveActiveQualifiedModel；
 *      研发模式 = 侧车确已加载该工艺模型，且结果必须标「研发/演示模型参考，未经本厂回测」）；否则不调 ML，披露「本次无本厂历史数据支撑」；
 *    · 只做**起始级基准工况的预测**（predictAtOperatingPoint → predictEphemeral，按上岗版本加载）：
 *      不写 ml_prediction_results、不覆盖基准任务自己的基线预测、**绝不**把大模型建议值再喂模型复算（R4 / D4 保持关闭）；
 *    · 起始级基准工况 OOD ⇒ 先验置不可用；ML 离线 / 失败 ⇒ 先验缺省。两种情形都**不阻断分析**；
 *    · 预测可能耗时，不在 SQLite 事务内等待（本函数不开事务，结果落库是一条独立的 UPDATE）；
 *    · 先验槽位独立，不触碰 A1 主链的 ML 状态与第一道规则。
 */
import { getDatabase } from '../main/database';
import { makeLogger } from '../main/logger';
import { settingsRepository } from '../repositories/settings-repository';
import { auditRepository } from '../repositories/audit-repository';
import { isProductionMode } from './runtime-mode-service';
import { resolveActiveQualifiedModel } from './ml-model-eligibility';
import { mlBridgeService } from './ml-bridge-service';
import { createWarnCollector } from './service-messages';

const log = makeLogger('ScaleupDeductionOutbound');

/** 披露语：起始级没有已上岗模型时，L1/L2 与出境块都带这一句（R17）。 */
export const ML_PRIOR_DISCLOSURE_NONE = '本次无本厂历史数据支撑';
/** 研发 / 演示模式下的模型参考必须带这一句，且不得出现「已上岗 / 已验证」字样（R8）。 */
export const ML_PRIOR_DEVELOPMENT_LABEL = '研发/演示模型参考，未经本厂回测';

export const SCALEUP_CONTEXT_PURPOSE = '本任务是放大推演：按已确认的字段映射带入起始级原值，未按规模折算，请在目标装置安全边界内给出可在中试验证的参数范围（每条建议必须同时给出下限与上限，不得只给一个点值）。';
export const SCALEUP_CONTEXT_BASIS_NOTE = '各层数值按已确认的字段映射带入起始级原值，未按规模折算，不是目标装置当前读数。旧模板表述如有差异，以本说明为准。';

export type MlPriorStatus = 'available' | 'unavailable' | 'ood' | 'failed';

export interface StoredMlPrior {
  schema: 'scaleup-ml-prior.v1';
  status: MlPriorStatus;
  /** 原因码只进 L3 / 审计，不进 L1/L2。 */
  reason_code: string | null;
  development_reference: boolean;
  disclosure: string;
  computed_at: string;
  ood_status: string | null;
  extrapolated: boolean;
  /** 键 = 起始级目标字段码；值 = 起始级基准工况的预测（区间已按放大倍数放宽）。只存本地。 */
  predictions: Record<string, { mean: number; ci_low: number; ci_high: number }> | null;
  /** 本地运行指针，必须由已有任务报告按原权限读取；不进 context、CDP 或模型输入。 */
  morris_run_id?: string;
  mechanism: Array<{ name: string; passed: boolean | null }> | null;
}

interface DossierRow {
  task_id: number;
  project_id: number;
  from_level: string;
  to_level: string;
  from_process_code: string;
  base_task_id: number;
  scale_ratio: number;
  extrapolation_exceeded: number;
  unmapped_count: number;
  mapping_snapshot_json: string;
  ml_prior_status: string | null;
  ml_prior_json: string | null;
}

function readDossier(taskId: number): DossierRow | null {
  const row = getDatabase().prepare(`SELECT task_id, project_id, from_level, to_level, from_process_code, base_task_id,
    scale_ratio, extrapolation_exceeded, unmapped_count, mapping_snapshot_json, ml_prior_status, ml_prior_json
    FROM scaleup_deduction_tasks WHERE task_id=?`).get(taskId) as DossierRow | undefined;
  return row ?? null;
}

function round6(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

function extrapolationLimit(): number {
  try {
    const raw = settingsRepository.get('scaleup_extrapolation_ratio');
    const v = raw === null ? NaN : parseFloat(String(raw));
    return Number.isFinite(v) && v > 0 ? v : 10;
  } catch { return 10; }
}

function parseStoredPrior(raw: string | null): StoredMlPrior | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as StoredMlPrior;
    return parsed && parsed.schema === 'scaleup-ml-prior.v1' ? parsed : null;
  } catch { return null; }
}

/** 先验各状态在出境块里的说明语（本地写死，不含任何用户输入）。 */
function priorNote(prior: StoredMlPrior | null): string {
  if (!prior || prior.status === 'unavailable') return `${ML_PRIOR_DISCLOSURE_NONE}；未提供模型先验，请不要自行编造模型预测值或 SHAP 数值。`;
  if (prior.status === 'ood') return '起始规模的基准工况超出模型适用域，模型先验不可用；请不要自行编造模型预测值或 SHAP 数值。';
  if (prior.status === 'failed') return '模型先验暂不可用（模型服务未就绪），本次分析不含模型先验；请不要自行编造模型预测值或 SHAP 数值。';
  const base = '起始规模基准工况的模型预测（区间已按放大倍数放宽），不是目标装置的预测，仅作先验参考。';
  return prior.development_reference ? `${base}${ML_PRIOR_DEVELOPMENT_LABEL}。` : base;
}

/**
 * 放大推演任务的 `scaleup_context`（脱敏前）。不是放大推演任务返回 null。
 * 数值（ml_prior.entries）此时仍是起始规模基准坐标下的原值，必须经 processScaleupContext 变换后才能出境。
 */
export function buildScaleupContextBlock(taskId: number): Record<string, unknown> | null {
  const dossier = readDossier(taskId);
  if (!dossier) return null;
  const db = getDatabase();

  const block: Record<string, unknown> = {
    purpose: SCALEUP_CONTEXT_PURPOSE,
    basis_note: SCALEUP_CONTEXT_BASIS_NOTE,
    scale: {
      scale_ratio: round6(Number(dossier.scale_ratio)),
      extrapolation_exceeded: dossier.extrapolation_exceeded === 1,
      extrapolation_limit_ratio: extrapolationLimit(),
    },
    unmapped_count: Number(dossier.unmapped_count) || 0,
  };

  // π 相似度：只留量纲名 + 比值 + 是否守恒 / 是否参与判定；basis_key（字段码形态）与绝对值一律不要。
  try {
    const { scaleupService } = require('./scaleup-service') as typeof import('./scaleup-service');
    const report = scaleupService.assessPiSimilarity(dossier.project_id, dossier.from_level, dossier.to_level);
    const entries = report.entries.map(entry => ({
      dimension_key: String(entry.dimension_key),
      ratio: round6(Number(entry.ratio)),
      conserved: entry.conserved === true,
      judged: entry.judged === true,
    })).filter(entry => Number.isFinite(entry.ratio));
    if (entries.length > 0) block.similarity = entries;
  } catch { /* 级别档案缺项：相似度缺省，不影响其余块 */ }

  const prior = parseStoredPrior(dossier.ml_prior_json);
  const mlPrior: Record<string, unknown> = {
    status: prior?.status ?? 'unavailable',
    note: priorNote(prior),
  };
  if (prior && prior.status === 'available' && prior.predictions) {
    mlPrior.development_reference = prior.development_reference === true;
    mlPrior.extrapolated = prior.extrapolated === true;
    // 起始级目标字段 → 目标级字段：只走建任务时冻结的、已确认的映射快照；任务外字段一概不带。
    let carried: Array<{ from_field_code: string; to_field_code: string }> = [];
    try {
      const snapshot = JSON.parse(dossier.mapping_snapshot_json) as { carried?: Array<{ from_field_code: string; to_field_code: string }> };
      carried = Array.isArray(snapshot.carried) ? snapshot.carried : [];
    } catch { carried = []; }
    const toByFrom = new Map(carried.map(item => [item.from_field_code, item.to_field_code]));
    const fieldInfo = db.prepare('SELECT field_name, unit FROM field_dictionary WHERE field_code=?');
    const entries: Array<Record<string, unknown>> = [];
    for (const [fromCode, p] of Object.entries(prior.predictions)) {
      const toCode = toByFrom.get(fromCode);
      if (!toCode) continue;
      if (![p.mean, p.ci_low, p.ci_high].every(v => typeof v === 'number' && Number.isFinite(v))) continue;
      const info = fieldInfo.get(toCode) as { field_name: string | null; unit: string | null } | undefined;
      entries.push({
        field_code: toCode,
        field_name: info?.field_name ?? toCode,
        predicted_value: p.mean,
        ci_low: p.ci_low,
        ci_high: p.ci_high,
        unit: info?.unit ?? null,
      });
    }
    entries.sort((a, b) => String(a.field_code).localeCompare(String(b.field_code)));
    mlPrior.entries = entries;
    if (Array.isArray(prior.mechanism) && prior.mechanism.length > 0) {
      mlPrior.mechanism_verdicts = prior.mechanism.map(item => ({ name: String(item.name), passed: item.passed === true ? true : item.passed === false ? false : null }));
    }
  }
  block.ml_prior = mlPrior;
  return block;
}

function storePrior(taskId: number, prior: StoredMlPrior): void {
  getDatabase().prepare('UPDATE scaleup_deduction_tasks SET ml_prior_status=?, ml_prior_json=? WHERE task_id=?')
    .run(prior.status, JSON.stringify(prior), taskId);
  try {
    auditRepository.writeAuditLog({
      action_code: 'SCALEUP_DEDUCTION_ML_PRIOR',
      action_target_type: 'analysis_task',
      action_target_id: taskId,
      operator_name: 'system',
      // 审计只记状态与原因码，不记任何预测值
      detail_json: JSON.stringify({
        status: prior.status, reason_code: prior.reason_code, development_reference: prior.development_reference,
        extrapolated: prior.extrapolated, ood_status: prior.ood_status,
      }),
    });
  } catch { /* 审计失败不把可选先验变成阻断 */ }
}

// 同一任务并发刷新只有最后发起者可更换先验指针，防止旧回执覆盖新一轮。
const refreshing = new WeakMap<ReturnType<typeof getDatabase>, Map<number, symbol>>();

/**
 * 重算并落库本任务的 ML 先验（异步，永不抛出）。
 * 每次外发前调用一次：先验总是对应「此刻」的上岗模型，不沿用建任务时或上一次分析时的旧结果。
 */
export async function refreshScaleupMlPrior(taskId: number): Promise<StoredMlPrior | null> {
  const dossier = readDossier(taskId);
  if (!dossier) return null;
  const db = getDatabase();
  const active = refreshing.get(db) ?? new Map<number, symbol>();
  refreshing.set(db, active);
  const ticket = Symbol();
  active.set(taskId, ticket);
  const base = (): StoredMlPrior => ({
    schema: 'scaleup-ml-prior.v1', status: 'unavailable', reason_code: null, development_reference: false,
    disclosure: ML_PRIOR_DISCLOSURE_NONE, computed_at: new Date().toISOString(), ood_status: null,
    extrapolated: dossier.extrapolation_exceeded === 1, predictions: null, mechanism: null,
  });
  const finish = (prior: StoredMlPrior): StoredMlPrior => {
    if (active.get(taskId) !== ticket) return prior;
    active.delete(taskId);
    try { if (getDatabase() === db) storePrior(taskId, prior); } catch (e) { log.warn(`[ml-prior] 落库失败（不阻断）：${(e as Error).message}`); }
    return prior;
  };

  const production = isProductionMode();
  const fromPc = dossier.from_process_code;

  // 一、资格：没有已上岗模型就不调 ML。
  if (production) {
    const eligibility = resolveActiveQualifiedModel(fromPc);
    if (!eligibility.eligible) return finish({ ...base(), reason_code: eligibility.reasonCode });
  } else {
    try {
      if (!(await mlBridgeService.isModelLoadedForProcess(fromPc))) {
        return finish({ ...base(), development_reference: true, reason_code: 'ML_DEVELOPMENT_MODEL_NOT_LOADED' });
      }
    } catch {
      return finish({ ...base(), status: 'failed', development_reference: true, reason_code: 'ML_PRIOR_OFFLINE' });
    }
  }
  const development = !production;
  let screening: ReturnType<typeof import('./scaleup-deduction-morris').prepareDeductionMorris> = null;
  if (production && dossier.extrapolation_exceeded === 0) {
    try {
      const { prepareDeductionMorris } = require('./scaleup-deduction-morris') as typeof import('./scaleup-deduction-morris');
      screening = prepareDeductionMorris(taskId);
    } catch { /* 缺失筛查所需的范围或资格，不影响已有先验 */ }
  }

  // 二、只做起始级基准工况的预测（工况点 = 基准任务自己的数值，不覆盖任何字段）。
  try {
    const { scaleupService } = require('./scaleup-service') as typeof import('./scaleup-service');
    const warnings: string[] = [];
    const warn = createWarnCollector(warnings, []);
    const result = await scaleupService.predictAtOperatingPoint({
      basisTaskId: dossier.base_task_id, operatingPoint: {}, scaleRatio: Number(dossier.scale_ratio),
      fromProcessCode: fromPc, warn,
    });
    if (!result.ok) {
      return finish({ ...base(), status: 'failed', development_reference: development, reason_code: 'ML_PRIOR_FAILED' });
    }
    if (result.mlOod) {
      return finish({
        ...base(), status: 'ood', development_reference: development, reason_code: 'ML_PRIOR_OUT_OF_DOMAIN',
        ood_status: String(result.out.ood_status ?? 'unknown'),
      });
    }
    const predictions: Record<string, { mean: number; ci_low: number; ci_high: number }> = {};
    for (const [code, p] of Object.entries(result.predictions)) predictions[code] = { mean: p.mean, ci_low: p.ci_low, ci_high: p.ci_high };
    let mechanism: StoredMlPrior['mechanism'] = null;
    try { mechanism = scaleupService.mechanismVerdicts(dossier.base_task_id, fromPc, result.predictions); } catch { mechanism = null; }
    const prior: StoredMlPrior = {
      ...base(), status: 'available', development_reference: development, reason_code: null,
      ood_status: String(result.out.ood_status ?? 'in_dist'), extrapolated: result.extrapolated || dossier.extrapolation_exceeded === 1,
      predictions, mechanism,
    };
    let start: (() => Promise<void>) | null = null;
    try { start = screening?.(result.out, prior) ?? null; } catch { /* 无证据不排队 */ }
    const saved = finish(prior);
    // 先验先提交。筛查不阻塞分析；若先验已失效，第一步复核会在调用模型前跳过。
    if (start) void Promise.resolve().then(start).catch(() => { log.warn('[scaleup] 本机敏感度筛查未完成'); });
    return saved;
  } catch (e) {
    log.warn(`[ml-prior] 先验缺省（不阻断）：${(e as Error).message}`);
    return finish({ ...base(), status: 'failed', development_reference: development, reason_code: 'ML_PRIOR_FAILED' });
  }
}
