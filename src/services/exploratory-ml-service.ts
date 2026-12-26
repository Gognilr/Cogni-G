/**
 * Batch 2（P1）：双轨 ML 探索服务 + 生产上岗 5 步卡点 + 就地补填重复性 r。
 *
 * 铁律：
 * - 强制 EXPLORATORY_ONLY 门卫：任何探索轨结果绝不允许被标记为 production_eligible=true；
 * - 探索轨数据/模型与生产正式模型物理隔离（models_exploratory/<pc>/ vs models/<pc>/）；
 * - 离线无侧车时自动基于本地已导入 summary_table_import_rows 做确定性探索计算。
 */
import crypto from 'crypto';
import type Database from 'better-sqlite3';

export const EXPLORATORY_QUALIFICATION = 'EXPLORATORY_ONLY' as const;

export type ExploratoryMethod = 'tree_shap_verified' | 'ridge_standardized_coef' | 'univariate_pearson_approx';
export type ExploratoryEvaluationScope = 'temporal_or_batch_holdout' | 'in_sample';

export interface ExploratoryModelEvaluation {
  nonlinearEvaluated: boolean;
  selectedModel: string;
  splitStrategy: string | null;
  trainCount: number;
  valCount: number;
  minSamplesRequired: number;
  linearValR2: number | null;
  linearValRmse: number | null;
  treeValR2: number | null;
  treeValRmse: number | null;
  rmseImprovementRatio: number | null;
  r2Improvement: number | null;
  fallbackReason: string | null;
  shapVerified: boolean;
  maxShapIdentityError: number | null;
}

export interface ExploratoryShapContribution {
  feature: string;
  value: number;
  shapValue: number;
}

export interface ExploratoryShapDecomposition {
  verified: true;
  sampleIndex?: number;
  baseValue: number;
  predicted: number;
  identityError: number;
  contributions: ExploratoryShapContribution[];
}

export interface ExploratoryProcessOption {
  code: string;
  name: string;
  sampleCount: number;
}

export interface ExploratoryDropReasons {
  missingTarget: number;
  missingFeature: number;
}

export interface ExploratoryStamp {
  track: 'exploratory';
  qualification: typeof EXPLORATORY_QUALIFICATION;
  productionEligible: false;
  source: 'python_sidecar' | 'local_ts_fallback';
}

export interface ShapFeatureItem {
  feature: string;
  importance: number;
  direction: 'positive' | 'negative';
  coef: number;
  mean: number;
  min: number;
  max: number;
}

export interface PromotionGateStep {
  step: 1 | 2 | 3 | 4 | 5;
  key: 'samples' | 'exploratory_fit' | 'repeatability_r' | 'safety_rules' | 'human_approval';
  title: string;
  status: 'done' | 'pending' | 'blocked';
  detail: string;
  metric?: string;
}

export interface RepeatabilityRecord {
  id: number;
  processCode: string;
  fieldCode: string;
  rValue: number;
  unit: string | null;
  note: string | null;
  updatedBy: string;
  updatedAt: string;
}

export interface ExploratoryOverview extends ExploratoryStamp {
  processCode: string;
  targetName: string | null;
  sampleCount: number;
  totalRowCount: number;
  droppedCount: number;
  dropReasons: ExploratoryDropReasons;
  nullProcessRowCount: number;
  includedNullProcess: boolean;
  availableProcesses: ExploratoryProcessOption[];
  availableTargets: string[];
  method: ExploratoryMethod;
  methodLabel: string;
  evaluationScope: ExploratoryEvaluationScope;
  evaluationScopeLabel: string;
  modelEvaluation: ExploratoryModelEvaluation | null;
  shapDecomposition: ExploratoryShapDecomposition | null;
  datasetFingerprint: string | null;
  r2: number | null;
  featureNames: string[];
  shapRanking: ShapFeatureItem[];
  promotionLadder: PromotionGateStep[];
  repeatabilityRecords: RepeatabilityRecord[];
}

export interface ExploratoryWhatIfResult extends ExploratoryStamp {
  processCode: string;
  targetName: string | null;
  method: ExploratoryMethod;
  methodLabel: string;
  evaluationScope: ExploratoryEvaluationScope;
  evaluationScopeLabel: string;
  modelEvaluation: ExploratoryModelEvaluation | null;
  shapDecomposition: ExploratoryShapDecomposition | null;
  totalRowCount: number;
  droppedCount: number;
  includedNullProcess: boolean;
  predicted: number | null;
  contributions: Array<{ feature: string; value: number; baseline: number; effect: number }>;
  reverseHint: {
    feature: string;
    current: number;
    suggested: number;
    clampedToHistory: boolean;
    targetValue: number;
  } | null;
  message?: string;
}

export interface ExploratorySimilarResult extends ExploratoryStamp {
  processCode: string;
  targetName: string | null;
  method: ExploratoryMethod;
  methodLabel: string;
  evaluationScope: ExploratoryEvaluationScope;
  evaluationScopeLabel: string;
  totalRowCount: number;
  droppedCount: number;
  includedNullProcess: boolean;
  matches: Array<{
    rank: number;
    sampleIndex: number;
    distance: number;
    similarity: number;
    outcome: number;
    inputs: Record<string, number>;
  }>;
  message?: string;
}

export type ExploratorySidecarCaller = (
  endpoint: 'status' | 'train' | 'shap' | 'whatif' | 'similar',
  payload: Record<string, unknown>,
) => Promise<Record<string, unknown>>;

export interface ExploratoryServiceDeps {
  db?: Database.Database;
  sidecarCall?: ExploratorySidecarCaller | null;
  /** 用户显式选择的目标列名；未传时取首个可用数值目标列 */
  targetName?: string;
  /** 是否显式合并 process_code IS NULL 样本（默认 false，严格隔离） */
  includeNullProcess?: boolean;
}

export function getMethodLabel(method: ExploratoryMethod): string {
  if (method === 'tree_shap_verified') {
    return '非线性树模型 · 真实逐样本 SHAP（侧车）';
  }
  return method === 'ridge_standardized_coef'
    ? '线性模型权重（侧车）'
    : '单变量相关性排名（离线近似）';
}

export const EVALUATION_SCOPE_LABEL = '样本内拟合（非外部验证）';

export function getEvaluationScopeLabel(scope: ExploratoryEvaluationScope): string {
  return scope === 'temporal_or_batch_holdout'
    ? '跨批/时间顺序留出验证'
    : EVALUATION_SCOPE_LABEL;
}

function resolveSidecarCaller(deps?: ExploratoryServiceDeps): ExploratorySidecarCaller | null {
  if (deps && 'sidecarCall' in deps) return deps.sidecarCall ?? null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod = require('./ml-bridge-service') as { mlBridgeService?: { callExploratory?: ExploratorySidecarCaller } };
    if (mod.mlBridgeService && typeof mod.mlBridgeService.callExploratory === 'function') {
      const bridge = mod.mlBridgeService;
      return (endpoint, payload) => bridge.callExploratory!(endpoint, payload);
    }
  } catch {
    // 非 Electron 运行时（如纯 Node 单测）自动降级本地计算
  }
  return null;
}

function loadDefaultDb(): Database.Database {
  // 延迟加载，避免纯 Node 单测注入内存 DB 时静态拉入 Electron app。
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const mod = require('../main/database') as { getDatabase: () => Database.Database };
  return mod.getDatabase();
}

function resolveDb(deps?: ExploratoryServiceDeps): Database.Database {
  return deps?.db ?? loadDefaultDb();
}

/** 强门卫：拒绝任何试图绕过探索轨资格标识的载荷。 */
export function assertExploratoryQualification<T extends Record<string, unknown>>(payload: T): T & ExploratoryStamp {
  if (payload && (payload.productionEligible === true || payload.production_eligible === true)) {
    throw new Error('EXPLORATORY_CANNOT_PROMOTE_TO_PRODUCTION');
  }
  const rawQual = payload?.qualification;
  if (rawQual !== undefined && rawQual !== EXPLORATORY_QUALIFICATION) {
    throw new Error(`EXPLORATORY_QUALIFICATION_VIOLATION:${String(rawQual)}`);
  }
  return {
    ...payload,
    track: 'exploratory',
    qualification: EXPLORATORY_QUALIFICATION,
    productionEligible: false,
    source: (payload.source === 'python_sidecar' ? 'python_sidecar' : 'local_ts_fallback'),
  };
}

function tableExists(db: Database.Database, name: string): boolean {
  try {
    return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=? LIMIT 1").get(name));
  } catch {
    return false;
  }
}

function safeCount(db: Database.Database, table: string, whereSql: string, params: unknown[]): number {
  if (!tableExists(db, table)) return 0;
  try {
    const row = db.prepare(`SELECT COUNT(*) AS cnt FROM ${table} WHERE ${whereSql}`).get(...params) as { cnt?: number } | undefined;
    return Number.isFinite(row?.cnt) ? Number(row!.cnt) : 0;
  } catch {
    return 0;
  }
}

function listRepeatabilityRecords(db: Database.Database, processCode: string): RepeatabilityRecord[] {
  if (!tableExists(db, 'field_dictionary')) return [];
  try {
    const rows = db.prepare(`
      SELECT rowid AS id, COALESCE(process_code, ?) AS process_code, field_code, repeatability_r AS r_value,
             unit, repeatability_note AS note, COALESCE(updated_at, '') AS updated_at
      FROM field_dictionary
      WHERE repeatability_r IS NOT NULL
        AND (process_code = ? OR process_code IS NULL OR ? = 'default')
      ORDER BY updated_at DESC, field_code ASC
    `).all(processCode, processCode, processCode) as Array<{
      id: number; process_code: string; field_code: string; r_value: number;
      unit: string | null; note: string | null; updated_at: string;
    }>;
    return rows.map(r => ({
      id: r.id,
      processCode: r.process_code,
      fieldCode: r.field_code,
      rValue: r.r_value,
      unit: r.unit,
      note: r.note,
      updatedBy: 'field_dictionary',
      updatedAt: r.updated_at,
    }));
  } catch {
    return [];
  }
}

/** 就地补填重复性限 r（直写权威表 field_dictionary.repeatability_r，同步解锁探索阶梯与生产上岗门）。 */
export function saveRepeatabilityR(
  input: { processCode: string; fieldCode: string; rValue: number; unit?: string | null; note?: string | null },
  actor?: { username?: string },
  deps?: ExploratoryServiceDeps,
): RepeatabilityRecord {
  const pc = String(input.processCode || 'default').trim();
  const fc = String(input.fieldCode || '').trim();
  if (!pc || !fc) throw new Error('工艺编码和指标字段不能为空');
  if (typeof input.rValue !== 'number' || !Number.isFinite(input.rValue) || input.rValue <= 0 || input.rValue > 1e12) {
    throw new Error('重复性限 r 必须是大于 0 且不超过 1e12 的有限数值');
  }
  const db = resolveDb(deps);
  if (!tableExists(db, 'field_dictionary')) {
    throw new Error('field_dictionary 表不存在');
  }
  const now = new Date().toISOString();
  const by = actor?.username || 'system';

  const commit = db.transaction(() => {
    const info = db.prepare(`
      UPDATE field_dictionary
      SET repeatability_r = ?,
          repeatability_note = COALESCE(?, repeatability_note),
          unit = COALESCE(?, unit),
          updated_at = ?
      WHERE field_code = ?
    `).run(input.rValue, input.note ?? null, input.unit ?? null, now, fc);
    if (info.changes === 0) {
      throw new Error(`字段字典中未找到字段 ${fc}，请先在工艺组态或参数字典中登记该字段`);
    }
    if (tableExists(db, 'audit_logs')) {
      try {
        db.prepare(`
          INSERT INTO audit_logs (
            action_code, action_target_type, action_target_id, action_target_uuid, operator_name, detail_json
          ) VALUES ('REPEATABILITY_R_SAVED', 'field_dictionary', 0, ?, ?, ?)
        `).run(fc, by, JSON.stringify({
          process_code: pc,
          field_code: fc,
          r_value: input.rValue,
          unit: input.unit ?? null,
          note: input.note ?? null,
        }));
      } catch {
        // 审计写失败不阻断主流程
      }
    }
    return db.prepare(`
      SELECT rowid AS id, COALESCE(process_code, ?) AS process_code, field_code, repeatability_r AS r_value,
             unit, repeatability_note AS note, COALESCE(updated_at, ?) AS updated_at
      FROM field_dictionary WHERE field_code = ? LIMIT 1
    `).get(pc, now, fc) as {
      id: number; process_code: string; field_code: string; r_value: number;
      unit: string | null; note: string | null; updated_at: string;
    };
  });

  const row = commit();
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod = require('./industrial-quantity-service') as { industrialQuantityService?: { clearCache?: () => void } };
    mod.industrialQuantityService?.clearCache?.();
  } catch {
    // 纯 Node 单测忽略缓存清理
  }
  return {
    id: row.id,
    processCode: row.process_code,
    fieldCode: row.field_code,
    rValue: row.r_value,
    unit: row.unit,
    note: row.note,
    updatedBy: by,
    updatedAt: row.updated_at,
  };
}

interface LocalSampleSet {
  targetName: string | null;
  availableTargets: string[];
  featureNames: string[];
  samples: Array<{ x: Record<string, number>; y: number; batchId: string | null }>;
  totalRowCount: number;
  droppedCount: number;
  dropReasons: ExploratoryDropReasons;
  nullProcessRowCount: number;
  includedNullProcess: boolean;
  datasetFingerprint: string | null;
}

function canonicalNum(val: number): string {
  if (val === 0) return '0';
  return Number(val.toPrecision(10)).toString();
}

/** 计算探索轨训练集内容指纹（纳入工艺码、目标列名、排序特征集与全部规范化样本值）。 */
export function computeDatasetFingerprint(
  processCode: string,
  targetName: string,
  featureNames: string[],
  samples: Array<{ x: Record<string, number>; y: number }>,
): string {
  const sortedFeatures = [...featureNames].sort();
  const canonicalRows = samples
    .map(s => [canonicalNum(s.y), ...sortedFeatures.map(f => canonicalNum(s.x[f]))])
    .sort((a, b) => {
      const sa = a.join('\u0001');
      const sb = b.join('\u0001');
      return sa < sb ? -1 : sa > sb ? 1 : 0;
    });
  const payload = JSON.stringify({
    v: 1,
    process_code: processCode,
    target_name: targetName,
    feature_names: sortedFeatures,
    sample_count: samples.length,
    rows: canonicalRows,
  });
  return crypto.createHash('sha256').update(payload, 'utf8').digest('hex');
}

function countNullProcessRows(db: Database.Database): number {
  if (!tableExists(db, 'summary_table_import_rows') || !tableExists(db, 'summary_table_imports')) {
    return 0;
  }
  try {
    const row = db.prepare(`
      SELECT COUNT(*) AS cnt
      FROM summary_table_import_rows r
      JOIN summary_table_imports b ON b.id = r.batch_id
      WHERE b.process_code IS NULL OR TRIM(b.process_code) = ''
    `).get() as { cnt?: number } | undefined;
    return Number.isFinite(row?.cnt) ? Number(row!.cnt) : 0;
  } catch {
    return 0;
  }
}

export function listAvailableExploratoryProcesses(
  db: Database.Database,
  activeProcessCode?: string,
): ExploratoryProcessOption[] {
  const map = new Map<string, ExploratoryProcessOption>();
  const ensure = (code: string, name?: string) => {
    const c = String(code || '').trim();
    if (!c) return;
    const prev = map.get(c);
    if (!prev) {
      map.set(c, { code: c, name: (name && name.trim()) || c, sampleCount: 0 });
    } else if (name && name.trim() && prev.name === prev.code) {
      prev.name = name.trim();
    }
  };

  if (tableExists(db, 'process_defs')) {
    try {
      const defs = db.prepare(`
        SELECT process_code, process_name FROM process_defs
        WHERE process_code IS NOT NULL AND TRIM(process_code) != ''
        ORDER BY process_code ASC
      `).all() as Array<{ process_code: string; process_name?: string | null }>;
      for (const d of defs) ensure(d.process_code, d.process_name || undefined);
    } catch {
      // 旧库缺列时忽略
    }
  }

  if (tableExists(db, 'summary_table_imports') && tableExists(db, 'summary_table_import_rows')) {
    try {
      const counts = db.prepare(`
        SELECT b.process_code, COUNT(r.id) AS cnt
        FROM summary_table_imports b
        LEFT JOIN summary_table_import_rows r ON r.batch_id = b.id
        WHERE b.process_code IS NOT NULL AND TRIM(b.process_code) != ''
        GROUP BY b.process_code
        ORDER BY b.process_code ASC
      `).all() as Array<{ process_code: string; cnt: number }>;
      for (const c of counts) {
        ensure(c.process_code);
        const item = map.get(c.process_code.trim());
        if (item) item.sampleCount = Number(c.cnt || 0);
      }
    } catch {
      // 忽略异常
    }
  }

  if (tableExists(db, 'field_dictionary')) {
    try {
      const pcs = db.prepare(`
        SELECT DISTINCT process_code FROM field_dictionary
        WHERE process_code IS NOT NULL AND TRIM(process_code) != ''
        ORDER BY process_code ASC
      `).all() as Array<{ process_code: string }>;
      for (const row of pcs) ensure(row.process_code);
    } catch {
      // 忽略异常
    }
  }

  if (activeProcessCode && activeProcessCode.trim()) {
    ensure(activeProcessCode.trim(), activeProcessCode.trim() === 'default' ? '默认工艺' : undefined);
  }
  if (!map.size) {
    ensure('default', '默认工艺');
  }
  return Array.from(map.values()).sort((a, b) => {
    if (b.sampleCount !== a.sampleCount) return b.sampleCount - a.sampleCount;
    return a.code.localeCompare(b.code);
  });
}

function loadLocalSummarySamples(
  db: Database.Database,
  processCode: string,
  options?: { targetName?: string; includeNullProcess?: boolean },
): LocalSampleSet {
  const includeNullProcess = options?.includeNullProcess === true;
  const nullProcessRowCount = countNullProcessRows(db);
  const empty: LocalSampleSet = {
    targetName: null,
    availableTargets: [],
    featureNames: [],
    samples: [],
    totalRowCount: 0,
    droppedCount: 0,
    dropReasons: { missingTarget: 0, missingFeature: 0 },
    nullProcessRowCount,
    includedNullProcess: includeNullProcess,
    datasetFingerprint: null,
  };
  if (!tableExists(db, 'summary_table_import_rows') || !tableExists(db, 'summary_table_imports')) {
    return empty;
  }
  try {
    // 工艺隔离铁律：默认绝不混入 process_code IS NULL 样本，仅在用户显式勾选 includeNullProcess 时合并
    const whereSql = includeNullProcess
      ? "(b.process_code = ? OR b.process_code IS NULL OR TRIM(b.process_code) = '')"
      : 'b.process_code = ?';
    const rows = db.prepare(`
      SELECT batch_id, inputs_json, outcomes_json FROM (
        SELECT r.id, r.batch_id, b.created_at, r.inputs_json, r.outcomes_json
        FROM summary_table_import_rows r
        JOIN summary_table_imports b ON b.id = r.batch_id
        WHERE ${whereSql}
        ORDER BY b.created_at DESC, r.id DESC
        LIMIT 300
      ) sub
      ORDER BY sub.created_at ASC, sub.id ASC
    `).all(processCode) as Array<{ batch_id: string | null; inputs_json: string; outcomes_json: string }>;
    if (!rows.length) return empty;

    const featureSet = new Set<string>();
    const targetSet = new Set<string>();
    const rawParsed: Array<{ batchId: string | null; inp: Record<string, unknown>; out: Record<string, unknown> }> = [];
    for (const row of rows) {
      let inp: Record<string, unknown> = {};
      let out: Record<string, unknown> = {};
      try { inp = JSON.parse(row.inputs_json || '{}') as Record<string, unknown>; } catch { inp = {}; }
      try { out = JSON.parse(row.outcomes_json || '{}') as Record<string, unknown>; } catch { out = {}; }
      for (const [k, v] of Object.entries(inp)) {
        if (typeof v === 'number' && Number.isFinite(v)) featureSet.add(k);
      }
      for (const [k, v] of Object.entries(out)) {
        if (typeof v === 'number' && Number.isFinite(v)) targetSet.add(k);
      }
      rawParsed.push({ batchId: row.batch_id ? String(row.batch_id) : null, inp, out });
    }
    const availableTargets = Array.from(targetSet).sort();
    const featureNames = Array.from(featureSet).sort();
    const requestedTarget = typeof options?.targetName === 'string' ? options.targetName.trim() : '';
    const targetName = (requestedTarget && availableTargets.includes(requestedTarget))
      ? requestedTarget
      : (availableTargets[0] ?? null);

    if (!targetName || !featureNames.length) {
      return {
        ...empty,
        targetName,
        availableTargets,
        featureNames,
        totalRowCount: rawParsed.length,
        droppedCount: rawParsed.length,
        dropReasons: {
          missingTarget: !targetName ? rawParsed.length : 0,
          missingFeature: targetName && !featureNames.length ? rawParsed.length : 0,
        },
      };
    }

    const samples: Array<{ x: Record<string, number>; y: number; batchId: string | null }> = [];
    let missingTarget = 0;
    let missingFeature = 0;
    for (const item of rawParsed) {
      const y = item.out[targetName];
      if (typeof y !== 'number' || !Number.isFinite(y)) {
        missingTarget += 1;
        continue;
      }
      const x: Record<string, number> = {};
      let ok = true;
      for (const f of featureNames) {
        const v = item.inp[f];
        if (typeof v !== 'number' || !Number.isFinite(v)) {
          ok = false;
          break;
        }
        x[f] = v;
      }
      if (!ok) {
        missingFeature += 1;
        continue;
      }
      samples.push({ x, y, batchId: item.batchId });
    }
    const totalRowCount = rawParsed.length;
    const droppedCount = totalRowCount - samples.length;
    const datasetFingerprint = samples.length > 0
      ? computeDatasetFingerprint(processCode, targetName, featureNames, samples)
      : null;

    return {
      targetName,
      availableTargets,
      featureNames,
      samples,
      totalRowCount,
      droppedCount,
      dropReasons: { missingTarget, missingFeature },
      nullProcessRowCount,
      includedNullProcess: includeNullProcess,
      datasetFingerprint,
    };
  } catch {
    return empty;
  }
}

function meanAndStd(vals: number[]): { mean: number; std: number; min: number; max: number } {
  if (!vals.length) return { mean: 0, std: 1, min: 0, max: 0 };
  let sum = 0;
  let min = vals[0];
  let max = vals[0];
  for (const v of vals) {
    sum += v;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  const mean = sum / vals.length;
  let vs = 0;
  for (const v of vals) vs += (v - mean) * (v - mean);
  const std = Math.sqrt(vs / vals.length);
  return { mean, std: std > 1e-12 ? std : 1, min, max };
}

function fitLocalShap(ds: LocalSampleSet): {
  r2: number | null;
  shapRanking: ShapFeatureItem[];
  yMean: number;
} {
  if (!ds.targetName || ds.samples.length < 3 || !ds.featureNames.length) {
    return { r2: null, shapRanking: [], yMean: 0 };
  }
  const ys = ds.samples.map(s => s.y);
  const yStat = meanAndStd(ys);
  const rawItems = ds.featureNames.map(f => {
    const xs = ds.samples.map(s => s.x[f]);
    const xsStat = meanAndStd(xs);
    let cov = 0;
    for (let i = 0; i < xs.length; i++) cov += (xs[i] - xsStat.mean) * (ys[i] - yStat.mean);
    const corr = cov / (xs.length * xsStat.std * yStat.std);
    const coef = (cov / (xs.length * xsStat.std * xsStat.std));
    return {
      feature: f,
      corr: Number.isFinite(corr) ? corr : 0,
      coef: Number.isFinite(coef) ? coef : 0,
      mean: xsStat.mean,
      min: xsStat.min,
      max: xsStat.max,
    };
  });
  const totalAbs = rawItems.reduce((a, b) => a + Math.abs(b.corr), 0) || 1;
  const shapRanking: ShapFeatureItem[] = rawItems
    .map(it => ({
      feature: it.feature,
      importance: Number((Math.abs(it.corr) / totalAbs).toFixed(4)),
      direction: (it.corr >= 0 ? 'positive' : 'negative') as 'positive' | 'negative',
      coef: Number(it.coef.toFixed(6)),
      mean: Number(it.mean.toFixed(4)),
      min: Number(it.min.toFixed(4)),
      max: Number(it.max.toFixed(4)),
    }))
    .sort((a, b) => b.importance - a.importance);
  const topCorr = rawItems.reduce((m, it) => Math.max(m, Math.abs(it.corr)), 0);
  const r2 = Number(Math.min(0.99, topCorr * topCorr).toFixed(4));
  return { r2, shapRanking, yMean: yStat.mean };
}

function buildPromotionLadder(
  db: Database.Database,
  processCode: string,
  sampleCount: number,
  fitted: boolean,
  rRecords: RepeatabilityRecord[],
  method: ExploratoryMethod = 'univariate_pearson_approx',
): PromotionGateStep[] {
  const ruleCount = safeCount(db, 'constraint_rules', 'enabled = 1', []);
  const limitCount = safeCount(db, 'industrial_limits', 'enabled = 1', []);
  const hasRules = ruleCount + limitCount > 0;
  const methodDesc = getMethodLabel(method);
  const fitDetail = method === 'tree_shap_verified'
    ? '已完成非线性树模型拟合（跨批/时间顺序留出验证，隔离目录）'
    : `已完成${methodDesc}（样本内拟合，隔离目录）`;
  return [
    {
      step: 1,
      key: 'samples',
      title: '历史样本沉淀',
      status: sampleCount >= 10 ? 'done' : 'pending',
      detail: sampleCount >= 10 ? `已积累 ${sampleCount} 条可用汇总样本` : `当前 ${sampleCount} 条，建议 ≥ 10 条`,
      metric: `${sampleCount}/10`,
    },
    {
      step: 2,
      key: 'exploratory_fit',
      title: '探索轨模型初探',
      status: fitted ? 'done' : 'pending',
      detail: fitted ? fitDetail : '样本满 3 条后自动启用探索轨拟合',
      metric: fitted ? '已就绪' : '待样本',
    },
    {
      step: 3,
      key: 'repeatability_r',
      title: '重复性限 r 补齐',
      status: rRecords.length > 0 ? 'done' : 'pending',
      detail: rRecords.length > 0
        ? `已补填 ${rRecords.length} 项重复性限 r（${rRecords[0].fieldCode}=${rRecords[0].rValue}）`
        : '缺少化验/测量重复性限 r，可在此就地补填',
      metric: `${rRecords.length} 项`,
    },
    {
      step: 4,
      key: 'safety_rules',
      title: '安全红线与极值就绪',
      status: hasRules ? 'done' : 'pending',
      detail: hasRules ? `已启用规则 ${ruleCount} 条、极值 ${limitCount} 条` : '请补充至少 1 条工艺红线或工业极值',
      metric: `${ruleCount + limitCount} 条`,
    },
    {
      step: 5,
      key: 'human_approval',
      title: '人工资格审批上岗',
      status: 'blocked',
      detail: '探索轨模型永久标记 EXPLORATORY_ONLY，须经正式训练与人工审批后才可上岗',
      metric: '待审批',
    },
  ];
}

export function getExploratoryOverview(
  processCode?: string,
  deps?: ExploratoryServiceDeps,
): ExploratoryOverview {
  const pc = String(processCode || 'default').trim() || 'default';
  const db = resolveDb(deps);
  const ds = loadLocalSummarySamples(db, pc, {
    targetName: deps?.targetName,
    includeNullProcess: deps?.includeNullProcess,
  });
  const fit = fitLocalShap(ds);
  const rRecords = listRepeatabilityRecords(db, pc);
  const method: ExploratoryMethod = 'univariate_pearson_approx';
  const ladder = buildPromotionLadder(db, pc, ds.samples.length, fit.shapRanking.length > 0, rRecords, method);
  return assertExploratoryQualification({
    processCode: pc,
    targetName: ds.targetName,
    sampleCount: ds.samples.length,
    totalRowCount: ds.totalRowCount,
    droppedCount: ds.droppedCount,
    dropReasons: ds.dropReasons,
    nullProcessRowCount: ds.nullProcessRowCount,
    includedNullProcess: ds.includedNullProcess,
    availableProcesses: listAvailableExploratoryProcesses(db, pc),
    availableTargets: ds.availableTargets,
    method,
    methodLabel: getMethodLabel(method),
    evaluationScope: 'in_sample' as const,
    evaluationScopeLabel: EVALUATION_SCOPE_LABEL,
    modelEvaluation: null,
    shapDecomposition: null,
    datasetFingerprint: ds.datasetFingerprint,
    r2: fit.r2,
    featureNames: ds.featureNames,
    shapRanking: fit.shapRanking,
    promotionLadder: ladder,
    repeatabilityRecords: rRecords,
    source: 'local_ts_fallback' as const,
  });
}

export function runExploratoryWhatIf(
  processCode: string,
  inputs: Record<string, number>,
  targetValue?: number,
  deps?: ExploratoryServiceDeps,
): ExploratoryWhatIfResult {
  const pc = String(processCode || 'default').trim() || 'default';
  const db = resolveDb(deps);
  const ds = loadLocalSummarySamples(db, pc, {
    targetName: deps?.targetName,
    includeNullProcess: deps?.includeNullProcess,
  });
  const fit = fitLocalShap(ds);
  const method: ExploratoryMethod = 'univariate_pearson_approx';
  if (!fit.shapRanking.length) {
    return assertExploratoryQualification({
      processCode: pc,
      targetName: ds.targetName,
      method,
      methodLabel: getMethodLabel(method),
      evaluationScope: 'in_sample' as const,
      evaluationScopeLabel: EVALUATION_SCOPE_LABEL,
      modelEvaluation: null,
      shapDecomposition: null,
      totalRowCount: ds.totalRowCount,
      droppedCount: ds.droppedCount,
      includedNullProcess: ds.includedNullProcess,
      predicted: null,
      contributions: [],
      reverseHint: null,
      message: '有效样本不足（至少 3 条带输入与结果的自由汇总样本）',
      source: 'local_ts_fallback' as const,
    });
  }
  const contributions: ExploratoryWhatIfResult['contributions'] = [];
  let deltaSum = 0;
  for (const item of fit.shapRanking) {
    const raw = inputs[item.feature];
    const val = (typeof raw === 'number' && Number.isFinite(raw)) ? raw : item.mean;
    const effect = item.coef * (val - item.mean);
    deltaSum += effect;
    contributions.push({
      feature: item.feature,
      value: Number(val.toFixed(4)),
      baseline: item.mean,
      effect: Number(effect.toFixed(4)),
    });
  }
  const predicted = Number((fit.yMean + deltaSum).toFixed(4));
  let reverseHint: ExploratoryWhatIfResult['reverseHint'] = null;
  if (typeof targetValue === 'number' && Number.isFinite(targetValue)) {
    const top = fit.shapRanking[0];
    if (Math.abs(top.coef) > 1e-12) {
      const cur = (typeof inputs[top.feature] === 'number' && Number.isFinite(inputs[top.feature])) ? inputs[top.feature] : top.mean;
      const rawSuggested = cur + (targetValue - predicted) / top.coef;
      const clamped = Math.max(top.min, Math.min(top.max, rawSuggested));
      reverseHint = {
        feature: top.feature,
        current: Number(cur.toFixed(4)),
        suggested: Number(clamped.toFixed(4)),
        clampedToHistory: clamped !== rawSuggested,
        targetValue: Number(targetValue.toFixed(4)),
      };
    }
  }
  return assertExploratoryQualification({
    processCode: pc,
    targetName: ds.targetName,
    method,
    methodLabel: getMethodLabel(method),
    evaluationScope: 'in_sample' as const,
    evaluationScopeLabel: EVALUATION_SCOPE_LABEL,
    modelEvaluation: null,
    shapDecomposition: null,
    totalRowCount: ds.totalRowCount,
    droppedCount: ds.droppedCount,
    includedNullProcess: ds.includedNullProcess,
    predicted,
    contributions: contributions.sort((a, b) => Math.abs(b.effect) - Math.abs(a.effect)),
    reverseHint,
    source: 'local_ts_fallback' as const,
  });
}

export function findSimilarExploratoryBatches(
  processCode: string,
  inputs: Record<string, number>,
  topK = 5,
  deps?: ExploratoryServiceDeps,
): ExploratorySimilarResult {
  const pc = String(processCode || 'default').trim() || 'default';
  const db = resolveDb(deps);
  const ds = loadLocalSummarySamples(db, pc, {
    targetName: deps?.targetName,
    includeNullProcess: deps?.includeNullProcess,
  });
  const method: ExploratoryMethod = 'univariate_pearson_approx';
  if (!ds.samples.length || !ds.featureNames.length) {
    return assertExploratoryQualification({
      processCode: pc,
      targetName: ds.targetName,
      method,
      methodLabel: getMethodLabel(method),
      evaluationScope: 'in_sample' as const,
      evaluationScopeLabel: EVALUATION_SCOPE_LABEL,
      modelEvaluation: null,
      shapDecomposition: null,
      totalRowCount: ds.totalRowCount,
      droppedCount: ds.droppedCount,
      includedNullProcess: ds.includedNullProcess,
      matches: [],
      message: '暂无可用于相似检索的历史汇总样本',
      source: 'local_ts_fallback' as const,
    });
  }
  const stats: Record<string, { mean: number; std: number }> = {};
  for (const f of ds.featureNames) {
    const s = meanAndStd(ds.samples.map(row => row.x[f]));
    stats[f] = { mean: s.mean, std: s.std };
  }
  const limit = Math.max(1, Math.min(Math.floor(topK || 5), 20));
  const matches = ds.samples
    .map((s, idx) => {
      let sq = 0;
      for (const f of ds.featureNames) {
        const q = (typeof inputs[f] === 'number' && Number.isFinite(inputs[f])) ? inputs[f] : stats[f].mean;
        const d = (q - s.x[f]) / stats[f].std;
        sq += d * d;
      }
      const dist = Math.sqrt(sq);
      return {
        rank: 0,
        sampleIndex: idx + 1,
        distance: Number(dist.toFixed(4)),
        similarity: Number((1 / (1 + dist)).toFixed(4)),
        outcome: Number(s.y.toFixed(4)),
        inputs: s.x,
      };
    })
    .sort((a, b) => a.distance - b.distance)
    .slice(0, limit)
    .map((m, i) => ({ ...m, rank: i + 1 }));

  return assertExploratoryQualification({
    processCode: pc,
    targetName: ds.targetName,
    method,
    methodLabel: getMethodLabel(method),
    evaluationScope: 'in_sample' as const,
    evaluationScopeLabel: EVALUATION_SCOPE_LABEL,
    modelEvaluation: null,
    shapDecomposition: null,
    totalRowCount: ds.totalRowCount,
    droppedCount: ds.droppedCount,
    includedNullProcess: ds.includedNullProcess,
    matches,
    source: 'local_ts_fallback' as const,
  });
}

function buildSidecarTrainRows(ds: LocalSampleSet): Array<Record<string, number>> {
  if (!ds.targetName) return [];
  return ds.samples.map(s => ({ ...s.x, [ds.targetName!]: s.y }));
}

function assertSidecarExploratoryStamp(raw: Record<string, unknown> | null | undefined): void {
  if (!raw || typeof raw !== 'object') throw new Error('EXPLORATORY_SIDECAR_EMPTY_RESPONSE');
  if (raw.production_eligible === true || raw.productionEligible === true) {
    throw new Error('EXPLORATORY_CANNOT_PROMOTE_TO_PRODUCTION');
  }
  if (raw.qualification !== EXPLORATORY_QUALIFICATION) {
    throw new Error(`EXPLORATORY_QUALIFICATION_VIOLATION:${String(raw.qualification)}`);
  }
}

async function ensureSidecarTrained(
  caller: ExploratorySidecarCaller,
  pc: string,
  ds: LocalSampleSet,
): Promise<Record<string, unknown> | null> {
  const status = await caller('status', { process_code: pc });
  assertSidecarExploratoryStamp(status);
  const expectedFingerprint = ds.datasetFingerprint || '';
  const statusFingerprint = typeof status.dataset_fingerprint === 'string' ? status.dataset_fingerprint : '';
  const statusTarget = typeof status.target_name === 'string' ? status.target_name : '';
  const statusFeatures = Array.isArray(status.feature_names)
    ? [...status.feature_names].map(String).sort()
    : [];
  const expectedFeatures = [...ds.featureNames].sort();
  const sameFeatures = JSON.stringify(statusFeatures) === JSON.stringify(expectedFeatures);
  const trainedCount = Number(status.sample_count || 0);
  // 重训判定纳入：工艺码(status)、样本数、目标列名、特征集与样本规范化内容指纹
  const needTrain = ds.samples.length >= 3 && (
    !status.trained ||
    trainedCount !== ds.samples.length ||
    statusTarget !== (ds.targetName || '') ||
    !sameFeatures ||
    !statusFingerprint ||
    statusFingerprint !== expectedFingerprint
  );
  if (needTrain && ds.targetName) {
    const trained = await caller('train', {
      process_code: pc,
      rows: buildSidecarTrainRows(ds),
      feature_names: ds.featureNames,
      target_name: ds.targetName,
      dataset_fingerprint: expectedFingerprint,
      batch_ids: ds.samples.map(s => s.batchId),
    });
    assertSidecarExploratoryStamp(trained);
    if (trained.ok === true) return trained;
  }
  return status.trained ? status : null;
}

function toFiniteOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function parseModelEvaluation(raw: unknown): ExploratoryModelEvaluation | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  return {
    nonlinearEvaluated: Boolean(r.nonlinear_evaluated),
    selectedModel: String(r.selected_model || 'ridge_linear'),
    splitStrategy: typeof r.split_strategy === 'string' ? r.split_strategy : null,
    trainCount: Number(r.train_count || 0),
    valCount: Number(r.val_count || 0),
    minSamplesRequired: Number(r.min_samples_required || 24),
    linearValR2: toFiniteOrNull(r.linear_val_r2),
    linearValRmse: toFiniteOrNull(r.linear_val_rmse),
    treeValR2: toFiniteOrNull(r.tree_val_r2),
    treeValRmse: toFiniteOrNull(r.tree_val_rmse),
    rmseImprovementRatio: toFiniteOrNull(r.rmse_improvement_ratio),
    r2Improvement: toFiniteOrNull(r.r2_improvement),
    fallbackReason: typeof r.fallback_reason === 'string' ? r.fallback_reason : null,
    shapVerified: Boolean(r.shap_verified),
    maxShapIdentityError: toFiniteOrNull(r.max_shap_identity_error),
  };
}

/**
 * 服务端二次恒等式校验：仅当 verified === true 且 base_value + sum(shap_value) == predicted
 * 在容差内闭合时才放行真实逐样本 SHAP 分解，绝不伪造。
 */
export function parseShapDecomposition(raw: unknown): ExploratoryShapDecomposition | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (r.verified !== true) return null;
  const baseValue = toFiniteOrNull(r.base_value);
  const predicted = toFiniteOrNull(r.predicted);
  if (baseValue === null || predicted === null) return null;
  if (!Array.isArray(r.contributions) || r.contributions.length === 0) return null;
  const contributions: ExploratoryShapContribution[] = [];
  let sum = 0;
  for (const item of r.contributions) {
    if (!item || typeof item !== 'object') return null;
    const rec = item as Record<string, unknown>;
    const feature = String(rec.feature || '').trim();
    const value = toFiniteOrNull(rec.value);
    const shapValue = toFiniteOrNull(rec.shap_value);
    if (!feature || value === null || shapValue === null) return null;
    sum += shapValue;
    contributions.push({ feature, value, shapValue });
  }
  const identityError = Math.abs((baseValue + sum) - predicted);
  const tol = Math.max(1e-3, 1e-3 * Math.max(1, Math.abs(predicted)));
  if (!Number.isFinite(identityError) || identityError > tol) {
    return null;
  }
  const sampleIndex = toFiniteOrNull(r.sample_index);
  return {
    verified: true,
    ...(sampleIndex !== null ? { sampleIndex } : {}),
    baseValue,
    predicted,
    identityError: Number(identityError.toFixed(8)),
    contributions,
  };
}

function mapSidecarShap(rawList: unknown): ShapFeatureItem[] {
  if (!Array.isArray(rawList)) return [];
  return rawList
    .filter((it): it is Record<string, unknown> => Boolean(it && typeof it === 'object'))
    .map(it => ({
      feature: String(it.feature || ''),
      importance: Number(it.importance || 0),
      direction: (it.direction === 'negative' ? 'negative' : 'positive') as 'positive' | 'negative',
      coef: Number(it.coef || 0),
      mean: Number(it.mean || 0),
      min: Number(it.min || 0),
      max: Number(it.max || 0),
    }))
    .filter(it => Boolean(it.feature));
}

/** 异步概览：优先调用 Python 侧车 /exploratory/*（物理隔离目录），离线或异常时无缝降级本地计算。 */
export async function getExploratoryOverviewAsync(
  processCode?: string,
  deps?: ExploratoryServiceDeps,
): Promise<ExploratoryOverview> {
  const pc = String(processCode || 'default').trim() || 'default';
  const db = resolveDb(deps);
  const ds = loadLocalSummarySamples(db, pc, {
    targetName: deps?.targetName,
    includeNullProcess: deps?.includeNullProcess,
  });
  const rRecords = listRepeatabilityRecords(db, pc);
  const caller = resolveSidecarCaller(deps);
  if (caller && ds.samples.length >= 3 && ds.targetName) {
    try {
      const ready = await ensureSidecarTrained(caller, pc, ds);
      if (ready) {
        const shapRes = await caller('shap', { process_code: pc });
        assertSidecarExploratoryStamp(shapRes);
        if (shapRes.ok === true) {
          const shapRanking = mapSidecarShap(shapRes.shap_ranking);
          const sampleCount = Number(shapRes.sample_count || ds.samples.length);
          const modelEvaluation = parseModelEvaluation(shapRes.model_evaluation);
          const shapDecomposition = parseShapDecomposition(shapRes.shap_decomposition);
          const isTreeVerified = shapRes.method === 'tree_shap_verified' && shapDecomposition !== null;
          const method: ExploratoryMethod = isTreeVerified ? 'tree_shap_verified' : 'ridge_standardized_coef';
          const evaluationScope: ExploratoryEvaluationScope = isTreeVerified ? 'temporal_or_batch_holdout' : 'in_sample';
          const ladder = buildPromotionLadder(db, pc, sampleCount, shapRanking.length > 0, rRecords, method);
          return assertExploratoryQualification({
            processCode: pc,
            targetName: String(shapRes.target_name || ds.targetName),
            sampleCount,
            totalRowCount: ds.totalRowCount,
            droppedCount: ds.droppedCount,
            dropReasons: ds.dropReasons,
            nullProcessRowCount: ds.nullProcessRowCount,
            includedNullProcess: ds.includedNullProcess,
            availableProcesses: listAvailableExploratoryProcesses(db, pc),
            availableTargets: ds.availableTargets,
            method,
            methodLabel: getMethodLabel(method),
            evaluationScope,
            evaluationScopeLabel: getEvaluationScopeLabel(evaluationScope),
            modelEvaluation,
            shapDecomposition: isTreeVerified ? shapDecomposition : null,
            datasetFingerprint: typeof shapRes.dataset_fingerprint === 'string' ? shapRes.dataset_fingerprint : ds.datasetFingerprint,
            r2: typeof shapRes.r2 === 'number' && Number.isFinite(shapRes.r2) ? shapRes.r2 : null,
            featureNames: ds.featureNames,
            shapRanking,
            promotionLadder: ladder,
            repeatabilityRecords: rRecords,
            source: 'python_sidecar' as const,
          });
        }
      }
    } catch (e) {
      if (e instanceof Error && /EXPLORATORY_CANNOT_PROMOTE|EXPLORATORY_QUALIFICATION_VIOLATION/.test(e.message)) {
        throw e;
      }
    }
  }
  return getExploratoryOverview(pc, deps);
}

/** 异步 What-if 与反推：优先调用 Python 侧车 /exploratory/whatif，离线时无缝降级本地计算。 */
export async function runExploratoryWhatIfAsync(
  processCode: string,
  inputs: Record<string, number>,
  targetValue?: number,
  deps?: ExploratoryServiceDeps,
): Promise<ExploratoryWhatIfResult> {
  const pc = String(processCode || 'default').trim() || 'default';
  const db = resolveDb(deps);
  const ds = loadLocalSummarySamples(db, pc, {
    targetName: deps?.targetName,
    includeNullProcess: deps?.includeNullProcess,
  });
  const caller = resolveSidecarCaller(deps);
  if (caller && ds.samples.length >= 3 && ds.targetName) {
    try {
      const ready = await ensureSidecarTrained(caller, pc, ds);
      if (ready) {
        const res = await caller('whatif', {
          process_code: pc,
          inputs,
          ...(typeof targetValue === 'number' && Number.isFinite(targetValue) ? { target_value: targetValue } : {}),
        });
        assertSidecarExploratoryStamp(res);
        if (res.ok === true && typeof res.predicted === 'number' && Number.isFinite(res.predicted)) {
          const rh = res.reverse_hint && typeof res.reverse_hint === 'object' ? (res.reverse_hint as Record<string, unknown>) : null;
          const modelEvaluation = parseModelEvaluation(res.model_evaluation);
          const shapDecomposition = parseShapDecomposition(res.shap_decomposition);
          const isTreeVerified = res.method === 'tree_shap_verified' && shapDecomposition !== null;
          const method: ExploratoryMethod = isTreeVerified ? 'tree_shap_verified' : 'ridge_standardized_coef';
          const evaluationScope: ExploratoryEvaluationScope = isTreeVerified ? 'temporal_or_batch_holdout' : 'in_sample';
          return assertExploratoryQualification({
            processCode: pc,
            targetName: String(res.target_name || ds.targetName),
            method,
            methodLabel: getMethodLabel(method),
            evaluationScope,
            evaluationScopeLabel: getEvaluationScopeLabel(evaluationScope),
            modelEvaluation,
            shapDecomposition: isTreeVerified ? shapDecomposition : null,
            totalRowCount: ds.totalRowCount,
            droppedCount: ds.droppedCount,
            includedNullProcess: ds.includedNullProcess,
            predicted: res.predicted,
            contributions: Array.isArray(res.contributions) ? (res.contributions as ExploratoryWhatIfResult['contributions']) : [],
            reverseHint: rh ? {
              feature: String(rh.feature || ''),
              current: Number(rh.current || 0),
              suggested: Number(rh.suggested || 0),
              clampedToHistory: Boolean(rh.clamped_to_history),
              targetValue: Number(rh.target_value || 0),
            } : null,
            source: 'python_sidecar' as const,
          });
        }
      }
    } catch (e) {
      if (e instanceof Error && /EXPLORATORY_CANNOT_PROMOTE|EXPLORATORY_QUALIFICATION_VIOLATION/.test(e.message)) {
        throw e;
      }
    }
  }
  return runExploratoryWhatIf(pc, inputs, targetValue, deps);
}

/** 异步相似批次检索：优先调用 Python 侧车 /exploratory/similar，离线时无缝降级本地计算。 */
export async function findSimilarExploratoryBatchesAsync(
  processCode: string,
  inputs: Record<string, number>,
  topK = 5,
  deps?: ExploratoryServiceDeps,
): Promise<ExploratorySimilarResult> {
  const pc = String(processCode || 'default').trim() || 'default';
  const db = resolveDb(deps);
  const ds = loadLocalSummarySamples(db, pc, {
    targetName: deps?.targetName,
    includeNullProcess: deps?.includeNullProcess,
  });
  const caller = resolveSidecarCaller(deps);
  if (caller && ds.samples.length >= 3 && ds.targetName) {
    try {
      const ready = await ensureSidecarTrained(caller, pc, ds);
      if (ready) {
        const res = await caller('similar', {
          process_code: pc,
          inputs,
          top_k: Math.max(1, Math.min(Math.floor(topK || 5), 20)),
        });
        assertSidecarExploratoryStamp(res);
        if (res.ok === true && Array.isArray(res.matches)) {
          const matches = (res.matches as Array<Record<string, unknown>>).map((m, idx) => ({
            rank: Number(m.rank || idx + 1),
            sampleIndex: Number(m.sample_index || idx + 1),
            distance: Number(m.distance || 0),
            similarity: Number(m.similarity || 0),
            outcome: Number(m.outcome || 0),
            inputs: (m.inputs && typeof m.inputs === 'object' ? m.inputs : {}) as Record<string, number>,
          }));
          const method: ExploratoryMethod = res.method === 'tree_shap_verified'
            ? 'tree_shap_verified'
            : 'ridge_standardized_coef';
          const evaluationScope: ExploratoryEvaluationScope = res.evaluation_scope === 'temporal_or_batch_holdout'
            ? 'temporal_or_batch_holdout'
            : 'in_sample';
          return assertExploratoryQualification({
            processCode: pc,
            targetName: String(res.target_name || ds.targetName),
            method,
            methodLabel: getMethodLabel(method),
            evaluationScope,
            evaluationScopeLabel: getEvaluationScopeLabel(evaluationScope),
            totalRowCount: ds.totalRowCount,
            droppedCount: ds.droppedCount,
            includedNullProcess: ds.includedNullProcess,
            matches,
            source: 'python_sidecar' as const,
          });
        }
      }
    } catch (e) {
      if (e instanceof Error && /EXPLORATORY_CANNOT_PROMOTE|EXPLORATORY_QUALIFICATION_VIOLATION/.test(e.message)) {
        throw e;
      }
    }
  }
  return findSimilarExploratoryBatches(pc, inputs, topK, deps);
}
