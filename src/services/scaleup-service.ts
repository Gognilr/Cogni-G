/**
 * V4.0 B2 放大推演引擎（TS 编排路线，定稿 §4.2：零新 Python 端点）
 *
 * 路线：用 from_level 工艺的**已训模型**做预测——构造该工艺最近任务的原始六层包、
 *   把工况点覆盖进嵌套 layer3 路径、调 predictEphemeral（不落库）；
 *   不确定性放大在 TS 侧：ci_width = base_width × (1 + k·ln(scale_ratio))。
 *
 * ⚠️ 红线二（模块可信度命门，不可违反）：
 *   任何放大预测强制输出置信区间 + OOD/外推警示，predict_json 持久化 {col:{mean,ci_low,ci_high}}，
 *   禁止点估计当真值；UI 消费方绝不允许只显示 mean。
 *
 * ML 契约（§0-E，防 B3-4 同类坑）：
 *   - 覆盖必须改嵌套 layer3_process_dynamic[].stages[].units[].metrics[].actual_value，
 *     改扁平数组 = 静默空转；
 *   - 临时预测一律 predictEphemeral（predict() 会覆盖任务基线预测）；
 *   - OOD 判定走顶层 out.ood_status !== 'in_dist'；
 *   - process_code 为空 → P1-01 安全门：不调 ML、返回错误，不静默落默认工艺。
 *
 * 可调设置键（settings）：
 *   scaleup_ci_k                 CI 放大系数 k（默认 0.5）
 *   scaleup_extrapolation_ratio  可信外推放大倍数上限（默认 10，超出强制 OOD 警示）
 */
import { getDatabase } from '../main/database';
import { mlBridgeService } from './ml-bridge-service';
import { processRepository } from '../repositories/process-repository';
import { settingsRepository } from '../repositories/settings-repository';
import { taskContextBuilder } from './task-context-builder';
import { economicCalcService, EconCalcResult } from './economic-calc-service';

export type ScaleupLevelName = 'lab' | 'pilot' | 'prod';

export interface ScaleupProject {
  id: number;
  name: string;
  description: string | null;
  status: string;
  created_at: string;
  level_count?: number;
  last_run_at?: string | null;
}

export interface ScaleupLevel {
  id: number;
  project_id: number;
  level: ScaleupLevelName;
  process_code: string | null;
  process_name?: string | null;
  scale_basis_json: string | null;
  dataset_note: string | null;
  created_at: string;
}

export interface ScaleupProjectDetail extends ScaleupProject {
  levels: Record<ScaleupLevelName, ScaleupLevel | null>;
}

export interface ScaleupPrediction {
  mean: number;
  ci_low: number;
  ci_high: number;
  /** 模型原生分位区间（q90−q10）；null = 模型无分位区间，CI 用默认相对宽度估计 */
  base_q10: number | null;
  base_q90: number | null;
}

export interface ScaleupRunResult {
  ok: boolean;
  run_id?: number;
  project_id?: number;
  from_level?: string;
  to_level?: string;
  scale_ratio?: number | null;
  /** {field_code: {mean, ci_low, ci_high, ...}}，强制含 CI */
  predictions?: Record<string, ScaleupPrediction>;
  ood?: boolean;
  ood_status?: string;
  confidence?: number | null;
  warnings?: string[];
  error?: string;
}

export interface ScaleupEconAssessment {
  run_id: number;
  project_id: number;
  book_id: number | null;
  basis_task_id: number;
  basis_process_code: string | null;
  override_fields: Record<string, number>;
  calc: EconCalcResult;
  current_margin: number | null;
  current_task_id: number | null;
  vsCurrentMargin: number | null;
  investment_cny: number | null;
  annual_factor: number;
  annualized_margin_delta: number | null;
  roi: number | null;
  paybackHint: string;
  warnings: string[];
}

interface LevelRow { level: string; process_code: string | null; scale_basis_json: string | null }
interface ScaleupRunRow {
  id: number;
  project_id: number;
  from_level: string;
  to_level: string;
  predict_json: string | null;
  econ_json: string | null;
}
const SCALEUP_LEVELS: ScaleupLevelName[] = ['lab', 'pilot', 'prod'];

function normalizeLevel(level: string): ScaleupLevelName {
  const lv = (level || '').trim() as ScaleupLevelName;
  if (!SCALEUP_LEVELS.includes(lv)) throw new Error('level 必须是 lab / pilot / prod');
  return lv;
}

function normalizeScaleBasis(input: unknown): string | null {
  if (input === undefined || input === null || input === '') return null;
  let obj: Record<string, unknown>;
  if (typeof input === 'string') {
    obj = JSON.parse(input) as Record<string, unknown>;
  } else if (typeof input === 'object') {
    obj = input as Record<string, unknown>;
  } else {
    throw new Error('scale_basis 必须是对象或 JSON 字符串');
  }
  if (!obj || Array.isArray(obj)) throw new Error('scale_basis 必须是 JSON 对象');
  const out: Record<string, number | string> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value === undefined || value === null || value === '') continue;
    if (key === 'volume_m3' || key === 'throughput_tph' || key === 'geom_ratio' || key === 'batch_size_kg') {
      const n = parseFloat(String(value));
      if (!isFinite(n) || n < 0) throw new Error(`${key} 必须是非负数字`);
      out[key] = n;
    } else if (typeof value === 'string' || typeof value === 'number') {
      out[key] = value;
    }
  }
  return Object.keys(out).length > 0 ? JSON.stringify(out) : null;
}

/** 从 scale_basis_json 取规模基准量：优先 volume_m3，回退 throughput_tph */
function scaleBasis(json: string | null): number | null {
  if (!json) return null;
  try {
    const o = JSON.parse(json) as Record<string, unknown>;
    for (const key of ['volume_m3', 'throughput_tph']) {
      const v = parseFloat(String(o[key]));
      if (isFinite(v) && v > 0) return v;
    }
  } catch { /* 降级 null */ }
  return null;
}

function settingNum(key: string, dflt: number): number {
  try {
    const raw = settingsRepository.get(key);
    const v = raw === null ? NaN : parseFloat(String(raw));
    return isFinite(v) && v > 0 ? v : dflt;
  } catch { return dflt; }
}

export class ScaleupService {
  createProject(params: { name?: string; description?: string | null; status?: string }): ScaleupProject {
    const db = getDatabase();
    const name = (params.name || '').trim();
    if (!name) throw new Error('项目名称不能为空');
    const description = params.description && String(params.description).trim() ? String(params.description).trim() : null;
    const status = params.status && String(params.status).trim() ? String(params.status).trim() : 'active';
    const r = db.prepare(`
      INSERT INTO scaleup_projects (name, description, status)
      VALUES (?, ?, ?)
    `).run(name, description, status);
    return this.getProject(Number(r.lastInsertRowid)) as ScaleupProjectDetail;
  }

  listProjects(): ScaleupProject[] {
    const db = getDatabase();
    return db.prepare(`
      SELECT p.*,
             COUNT(DISTINCT l.id) AS level_count,
             MAX(r.created_at) AS last_run_at
        FROM scaleup_projects p
   LEFT JOIN scaleup_levels l ON l.project_id = p.id
   LEFT JOIN scaleup_runs r ON r.project_id = p.id
    GROUP BY p.id
    ORDER BY p.created_at DESC, p.id DESC
    `).all() as ScaleupProject[];
  }

  getProject(id: number): ScaleupProjectDetail | null {
    const db = getDatabase();
    const project = db.prepare('SELECT * FROM scaleup_projects WHERE id = ?').get(id) as ScaleupProject | undefined;
    if (!project) return null;
    const rows = db.prepare(`
      SELECT l.*, pd.process_name
        FROM scaleup_levels l
   LEFT JOIN process_defs pd ON pd.process_code = l.process_code
       WHERE l.project_id = ?
    ORDER BY CASE l.level WHEN 'lab' THEN 1 WHEN 'pilot' THEN 2 WHEN 'prod' THEN 3 ELSE 9 END
    `).all(id) as ScaleupLevel[];
    const levels: Record<ScaleupLevelName, ScaleupLevel | null> = { lab: null, pilot: null, prod: null };
    for (const row of rows) {
      if (SCALEUP_LEVELS.includes(row.level)) levels[row.level] = row;
    }
    return { ...project, levels };
  }

  upsertLevel(params: {
    project_id?: number;
    level?: string;
    process_code?: string | null;
    scale_basis?: unknown;
    scale_basis_json?: unknown;
    dataset_note?: string | null;
  }): ScaleupLevel {
    const db = getDatabase();
    const projectId = parseInt(String(params.project_id), 10);
    if (!isFinite(projectId)) throw new Error('project_id 不合法');
    const project = db.prepare('SELECT id FROM scaleup_projects WHERE id = ?').get(projectId);
    if (!project) throw new Error(`放大项目 ${projectId} 不存在`);
    const level = normalizeLevel(String(params.level || ''));
    const processCode = params.process_code && String(params.process_code).trim() ? String(params.process_code).trim() : null;
    if (processCode) {
      const proc = db.prepare('SELECT process_code FROM process_defs WHERE process_code = ?').get(processCode);
      if (!proc) throw new Error(`工艺 ${processCode} 不存在`);
    }
    const basis = normalizeScaleBasis(params.scale_basis_json !== undefined ? params.scale_basis_json : params.scale_basis);
    const note = params.dataset_note && String(params.dataset_note).trim() ? String(params.dataset_note).trim() : null;
    db.prepare(`
      INSERT INTO scaleup_levels (project_id, level, process_code, scale_basis_json, dataset_note)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(project_id, level) DO UPDATE SET
        process_code = excluded.process_code,
        scale_basis_json = excluded.scale_basis_json,
        dataset_note = excluded.dataset_note
    `).run(projectId, level, processCode, basis, note);
    return db.prepare('SELECT * FROM scaleup_levels WHERE project_id = ? AND level = ?').get(projectId, level) as ScaleupLevel;
  }

  deleteProject(id: number): { id: number; deleted: true } {
    const db = getDatabase();
    const pid = parseInt(String(id), 10);
    if (!isFinite(pid)) throw new Error('projectId 不合法');
    const tx = db.transaction(() => {
      db.prepare('DELETE FROM scaleup_runs WHERE project_id = ?').run(pid);
      db.prepare('DELETE FROM scaleup_levels WHERE project_id = ?').run(pid);
      return db.prepare('DELETE FROM scaleup_projects WHERE id = ?').run(pid);
    });
    const r = tx();
    if (r.changes === 0) throw new Error(`放大项目 ${pid} 不存在`);
    return { id: pid, deleted: true };
  }

  /**
   * 执行一次放大推演：from_level 已训模型预测 + TS 侧 CI 放大 + OOD/外推判定 → 落 scaleup_runs。
   * @param operatingPoint 目标工况点 {field_code: value}（键 = 真实 field_code）
   */
  async runScaleup(
    projectId: number,
    fromLevel: string,
    toLevel: string,
    operatingPoint: Record<string, number>,
  ): Promise<ScaleupRunResult> {
    const db = getDatabase();
    const warnings: string[] = [];

    // 1. 取两级档案
    const levels = db.prepare(
      'SELECT level, process_code, scale_basis_json FROM scaleup_levels WHERE project_id = ? AND level IN (?, ?)'
    ).all(projectId, fromLevel, toLevel) as LevelRow[];
    const from = levels.find((l) => l.level === fromLevel);
    const to = levels.find((l) => l.level === toLevel);
    if (!from || !to) return { ok: false, error: `放大项目缺少 ${!from ? fromLevel : toLevel} 级档案，请先在三级数据管理中补全` };
    if (!from.process_code || !from.process_code.trim()) {
      return { ok: false, error: `${fromLevel} 级未绑定工艺图谱，推演已阻断（不调用 ML、不落默认工艺）` };
    }

    // 2. scale_ratio（to/from 规模基准比）
    const fromBasis = scaleBasis(from.scale_basis_json);
    const toBasis = scaleBasis(to.scale_basis_json);
    let scaleRatio: number | null = null;
    if (fromBasis !== null && toBasis !== null) {
      scaleRatio = toBasis / fromBasis;
    } else {
      warnings.push('两级规模基准（volume_m3/throughput_tph）不全，放大倍数按 1 计，CI 未做尺度放大');
    }

    // 3. 取 from 级工艺最近任务作特征载体（predictEphemeral 按任务 process_code 路由模型）
    const taskRow = db.prepare(
      'SELECT id FROM analysis_tasks WHERE process_code = ? ORDER BY id DESC LIMIT 1'
    ).get(from.process_code.trim()) as { id: number } | undefined;
    if (!taskRow) {
      return { ok: false, error: `工艺 ${from.process_code} 尚无任务数据，无法构造推演上下文。请先为该工艺创建并导入一个任务` };
    }

    // 4. 原始六层包 + 工况点嵌套覆盖（§0-E.2）
    let contextPkg: Record<string, unknown>;
    try {
      const taskDetail = processRepository.getTaskDetail(taskRow.id);
      if (!taskDetail) return { ok: false, error: `任务 #${taskRow.id} 详情读取失败，无法构造推演上下文` };
      contextPkg = taskContextBuilder.build(taskDetail) as unknown as Record<string, unknown>;
    } catch (e) {
      return { ok: false, error: `构造六层数据包失败：${(e as Error).message}` };
    }
    const modCtx = JSON.parse(JSON.stringify(contextPkg)) as Record<string, unknown>;
    const unmatched = this.applyOverrides(modCtx, operatingPoint);
    for (const fc of unmatched) warnings.push(`工况点字段 ${fc} 未命中任务上下文，未生效`);

    // 5. 临时预测（不落库）
    let out;
    try {
      out = await mlBridgeService.predictEphemeral({ task_id: taskRow.id, context_json: modCtx });
    } catch (e) {
      return { ok: false, error: `ML 预测失败：${(e as Error).message}。请确认 ML 服务在线且该工艺已训练模型` };
    }

    // 公式回退（该工艺无已训模型）不是可信的放大依据 → 明确拒绝而非给假 CI
    let predRoot: Record<string, unknown> = {};
    try { predRoot = JSON.parse(out.prediction_json) as Record<string, unknown>; } catch { /* 下方按空处理 */ }
    if (predRoot['source'] === 'formula') {
      return { ok: false, error: `工艺 ${from.process_code} 尚未训练 ML 模型（预测走公式回退），放大推演不可用。请先训练模型` };
    }

    // 6. CI 放大：ci_width = base_width × (1 + k·ln(max(ratio,1)))
    const k = settingNum('scaleup_ci_k', 0.5);
    const ratioForCI = Math.max(scaleRatio ?? 1, 1);
    const amplify = 1 + k * Math.log(ratioForCI);

    const predictions: Record<string, ScaleupPrediction> = {};
    const predList = Array.isArray(predRoot['predictions']) ? (predRoot['predictions'] as Array<Record<string, unknown>>) : [];
    for (const p of predList) {
      const fc = p['field_code'] as string | undefined;
      const mean = typeof p['predicted_value'] === 'number' ? (p['predicted_value'] as number) : null;
      if (!fc || mean === null || !isFinite(mean)) continue;
      const q10 = typeof p['q10'] === 'number' ? (p['q10'] as number) : null;
      const q90 = typeof p['q90'] === 'number' ? (p['q90'] as number) : null;
      let baseWidth: number;
      if (q10 !== null && q90 !== null && isFinite(q10) && isFinite(q90)) {
        baseWidth = Math.abs(q90 - q10);
      } else {
        baseWidth = Math.abs(mean) * 0.2;   // 无分位模型时的保守缺省宽度
        warnings.push(`目标 ${fc} 无模型分位区间，CI 按 ±10% 缺省宽度估计`);
      }
      const width = baseWidth * amplify;
      predictions[fc] = {
        mean: Math.round(mean * 10000) / 10000,
        ci_low: Math.round((mean - width / 2) * 10000) / 10000,
        ci_high: Math.round((mean + width / 2) * 10000) / 10000,
        base_q10: q10, base_q90: q90,
      };
    }
    if (Object.keys(predictions).length === 0) {
      return { ok: false, error: '模型未产出任何数值目标，无法推演。请确认该工艺模型已训练并配置了目标字段' };
    }

    // 7. OOD/外推判定（红线二）：ML OOD 或放大倍数超可信外推域，二者任一即警示
    const mlOod = out.ood_status !== 'in_dist';   // near_boundary/out_of_dist/unknown 均按 OOD 保守处理
    const maxRatio = settingNum('scaleup_extrapolation_ratio', 10);
    const extrapolated = scaleRatio !== null && scaleRatio > maxRatio;
    if (extrapolated) warnings.push(`放大倍数 ${scaleRatio!.toFixed(1)}× 超出可信外推域（上限 ${maxRatio}×），结果仅供参考`);
    if (mlOod) warnings.push('工况点超出模型训练域（OOD），推演结果仅供参考');
    const ood = mlOod || extrapolated;

    // 8. 落库（predict_json 强制含 CI）
    const ins = db.prepare(`
      INSERT INTO scaleup_runs (project_id, from_level, to_level, scale_ratio, predict_json, ood)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(projectId, fromLevel, toLevel, scaleRatio, JSON.stringify(predictions), ood ? 1 : 0);

    return {
      ok: true,
      run_id: Number(ins.lastInsertRowid),
      project_id: projectId,
      from_level: fromLevel,
      to_level: toLevel,
      scale_ratio: scaleRatio,
      predictions,
      ood,
      ood_status: out.ood_status || 'unknown',
      confidence: typeof out.confidence_score === 'number' ? out.confidence_score : null,
      warnings,
    };
  }

  /** 推演记录回看（predict_json/risk_json/econ_json 原样返回，由前端 JSON.parse） */
  listRuns(projectId: number): Array<Record<string, unknown>> {
    const db = getDatabase();
    return db.prepare(
      'SELECT * FROM scaleup_runs WHERE project_id = ? ORDER BY created_at DESC, id DESC'
    ).all(projectId) as Array<Record<string, unknown>>;
  }

  /**
   * B4：放大经济性评估。
   * 用 B2 predict_json 的 mean 作为字段覆盖，复用 economic-calc 绝对模型重算放大级毛利；
   * 与同工艺黄金批次当前毛利对照，投资与 ROI 只在本地 econ_json 留痕。
   */
  assessEcon(params: {
    run_id?: number;
    book_id?: unknown;
    investment_cny?: unknown;
    annual_factor?: unknown;
  }): ScaleupEconAssessment {
    const db = getDatabase();
    const runId = parseInt(String(params.run_id), 10);
    if (!isFinite(runId)) throw new Error('run_id 不合法');
    const run = db.prepare('SELECT * FROM scaleup_runs WHERE id = ?').get(runId) as ScaleupRunRow | undefined;
    if (!run) throw new Error(`放大推演记录 ${runId} 不存在`);

    const levels = db.prepare(
      'SELECT level, process_code, scale_basis_json FROM scaleup_levels WHERE project_id = ? AND level IN (?, ?)'
    ).all(run.project_id, run.from_level, run.to_level) as LevelRow[];
    const from = levels.find((l) => l.level === run.from_level);
    const to = levels.find((l) => l.level === run.to_level);
    const preferredProcess = (to && to.process_code) ? to.process_code : ((from && from.process_code) ? from.process_code : null);
    if (!preferredProcess) throw new Error('放大记录缺少可用于经济核算的目标工艺');

    const basisTask = db.prepare(
      'SELECT id FROM analysis_tasks WHERE process_code = ? ORDER BY id DESC LIMIT 1'
    ).get(preferredProcess) as { id: number } | undefined;
    if (!basisTask) throw new Error(`工艺 ${preferredProcess} 尚无任务数据，无法进行放大经济核算`);

    const overrides = this.extractPredictionMeans(run.predict_json);
    if (Object.keys(overrides).length === 0) throw new Error('推演记录缺少可核算的预测均值');

    const bookId = params.book_id === undefined || params.book_id === null || params.book_id === ''
      ? undefined
      : parseInt(String(params.book_id), 10);
    if (bookId !== undefined && !isFinite(bookId)) throw new Error('book_id 不合法');
    const calc = economicCalcService.calcWithOverrides(basisTask.id, overrides, bookId);
    const warnings = [...calc.warnings];

    const current = this.findCurrentMargin(preferredProcess, bookId);
    if (!current) warnings.push(`工艺 ${preferredProcess} 暂无启用黄金批次，无法计算现产对照差额`);
    const vsCurrentMargin = current ? this.roundMoney(calc.gross_margin - current.gross_margin) : null;

    const investment = params.investment_cny === undefined || params.investment_cny === null || params.investment_cny === ''
      ? null
      : parseFloat(String(params.investment_cny));
    if (investment !== null && (!isFinite(investment) || investment < 0)) throw new Error('investment_cny 必须是非负数字');
    const annualFactorRaw = params.annual_factor === undefined || params.annual_factor === null || params.annual_factor === ''
      ? 1
      : parseFloat(String(params.annual_factor));
    if (!isFinite(annualFactorRaw) || annualFactorRaw <= 0) throw new Error('annual_factor 必须是正数');
    const annualFactor = this.roundQty(annualFactorRaw);
    const annualizedDelta = vsCurrentMargin === null ? null : this.roundMoney(vsCurrentMargin * annualFactor);
    const roi = investment && investment > 0 && annualizedDelta !== null
      ? this.roundRatio(annualizedDelta / investment)
      : null;
    const paybackHint = this.paybackHint(annualizedDelta, investment, annualFactor);

    const assessment: ScaleupEconAssessment = {
      run_id: run.id,
      project_id: run.project_id,
      book_id: calc.book_id,
      basis_task_id: basisTask.id,
      basis_process_code: preferredProcess,
      override_fields: overrides,
      calc,
      current_margin: current ? current.gross_margin : null,
      current_task_id: current ? current.task_id : null,
      vsCurrentMargin,
      investment_cny: investment,
      annual_factor: annualFactor,
      annualized_margin_delta: annualizedDelta,
      roi,
      paybackHint,
      warnings,
    };
    db.prepare('UPDATE scaleup_runs SET econ_json = ? WHERE id = ?').run(JSON.stringify(assessment), run.id);
    return assessment;
  }

  /**
   * 工况点覆盖：打进嵌套 layer3 路径（特征抽取唯一依据）+ 同步扁平数组（兼容读取路径）。
   * 返回未命中的 field_code 列表。
   */
  private applyOverrides(modCtx: Record<string, unknown>, overrides: Record<string, number>): string[] {
    const hit = new Set<string>();
    const layer3 = modCtx['layer3_process_dynamic'];
    if (Array.isArray(layer3)) {
      for (const area of layer3 as Array<Record<string, unknown>>) {
        const stages = Array.isArray(area['stages']) ? (area['stages'] as Array<Record<string, unknown>>) : [];
        for (const stage of stages) {
          const units = Array.isArray(stage['units']) ? (stage['units'] as Array<Record<string, unknown>>) : [];
          for (const unit of units) {
            const metrics = Array.isArray(unit['metrics']) ? (unit['metrics'] as Array<Record<string, unknown>>) : [];
            for (const metric of metrics) {
              const fc = metric['field_code'] as string | undefined;
              if (fc && Object.prototype.hasOwnProperty.call(overrides, fc)) {
                const v = parseFloat(String(overrides[fc]));
                if (isFinite(v)) {
                  metric['actual_value'] = v;
                  metric['current_value'] = v;
                  hit.add(fc);
                }
              }
            }
          }
        }
      }
    }
    if (Array.isArray(modCtx['process_metric_values'])) {
      for (const m of modCtx['process_metric_values'] as Array<Record<string, unknown>>) {
        const fc = m['field_code'] as string | undefined;
        if (fc && Object.prototype.hasOwnProperty.call(overrides, fc)) {
          const v = parseFloat(String(overrides[fc]));
          if (isFinite(v)) { m['actual_value'] = v; m['current_value'] = v; hit.add(fc); }
        }
      }
    }
    return Object.keys(overrides).filter((fc) => !hit.has(fc));
  }

  private extractPredictionMeans(json: string | null): Record<string, number> {
    const out: Record<string, number> = {};
    if (!json) return out;
    let parsed: Record<string, unknown>;
    try { parsed = JSON.parse(json) as Record<string, unknown>; } catch { return out; }
    for (const [fieldCode, value] of Object.entries(parsed)) {
      if (!fieldCode || !value || typeof value !== 'object') continue;
      const mean = parseFloat(String((value as Record<string, unknown>)['mean']));
      if (isFinite(mean)) out[fieldCode] = mean;
    }
    return out;
  }

  private findCurrentMargin(processCode: string, bookId?: number): { task_id: number; gross_margin: number } | null {
    const db = getDatabase();
    const rows = db.prepare(`
      SELECT gb.task_id
        FROM golden_batches gb
        JOIN analysis_tasks t ON t.id = gb.task_id
       WHERE gb.is_active = 1
         AND t.process_code = ?
    ORDER BY gb.pinned_at DESC
    `).all(processCode) as Array<{ task_id: number }>;
    let best: { task_id: number; gross_margin: number } | null = null;
    for (const row of rows) {
      const calc = economicCalcService.calcForTask(row.task_id, bookId);
      if (!best || calc.gross_margin > best.gross_margin) {
        best = { task_id: row.task_id, gross_margin: calc.gross_margin };
      }
    }
    return best;
  }

  private paybackHint(annualizedDelta: number | null, investment: number | null, annualFactor: number): string {
    if (annualizedDelta === null) return '缺少现产对照，无法计算回收期';
    if (!investment || investment <= 0) return '未输入改造投资，ROI/回收期未计算';
    if (annualizedDelta <= 0) return '年化毛利增量不为正，暂无可回收期';
    const years = this.roundRatio(investment / annualizedDelta);
    return `约 ${years} 年回收（按年化系数 ${annualFactor} 估算）`;
  }

  private roundMoney(v: number): number {
    return Math.round(v * 100) / 100;
  }

  private roundQty(v: number): number {
    return Math.round(v * 10000) / 10000;
  }

  private roundRatio(v: number): number {
    return Math.round(v * 10000) / 10000;
  }
}

export const scaleupService = new ScaleupService();
