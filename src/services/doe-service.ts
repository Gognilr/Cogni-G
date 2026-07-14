import { getDatabase } from '../main/database';
import { mlBridgeService } from './ml-bridge-service';
import { nextBusinessCode } from './business-code-service';
import { WorkflowActor, workflowService } from './workflow-service';
import { runManifestService } from './run-manifest-service';
import { randomInt } from 'crypto';

type Acquisition = 'ei' | 'explore' | 'auto';
type Sense = 'maximize' | 'minimize';

export interface DoeCampaignInput {
  name?: string;
  process_code?: string;
  objective?: string;
  sense?: Sense;
  note?: string | null;
  factors?: DoeCampaignFactorInput[];
}

export interface DoeCampaignFactorInput {
  field_code: string; factor_type: 'continuous' | 'integer' | 'categorical';
  low?: unknown; high?: unknown; levels?: Array<number | string>; unit?: string | null; fixed?: boolean; constraint?: Record<string, unknown>;
}
type StoredFactor = { field_code: string; factor_type: 'continuous' | 'integer' | 'categorical'; low: number | null; high: number | null; levels_json: string | null; fixed: number; constraint_json: string | null };
type InitialDesignOptions = { center_points: number; replicates: number };

export interface DoeCampaign {
  id: number;
  code: string | null;
  name: string;
  process_code: string;
  objective: string;
  sense: Sense;
  status: string;
  note: string | null;
  created_at: string;
}

export interface DoeRun {
  id: number;
  campaign_id: number;
  round_no: number;
  suggested_json: string;
  acquisition: string | null;
  status: string;
  result_json: string | null;
  result_note: string | null;
  created_at: string;
  done_at: string | null;
}

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try { return JSON.parse(raw) as T; } catch { return fallback; }
}

function finiteNumber(v: unknown): number | null {
  const n = parseFloat(String(v));
  return Number.isFinite(n) ? n : null;
}

function cryptoRandom(): number { return randomInt(0, 0x1000000) / 0x1000000; }

function codedError(code: string, message: string): Error & { code: string } {
  const err = new Error(message) as Error & { code: string };
  err.code = code;
  return err;
}

export class DoeService {
  createCampaign(input: DoeCampaignInput): { id: number } {
    const name = String(input.name || '').trim();
    const processCode = String(input.process_code || '').trim();
    const objective = String(input.objective || '').trim();
    const sense = input.sense === 'minimize' ? 'minimize' : 'maximize';
    if (!name) throw new Error('实验战役名称不能为空');
    if (!processCode) throw new Error('process_code 不能为空');
    if (!objective) throw new Error('优化目标字段不能为空');
    const db = getDatabase();
    const r = db.transaction(() => {
      const code = nextBusinessCode('doe_campaigns', 'DOE');
      const created = db.prepare(`
        INSERT INTO doe_campaigns (code, name, process_code, objective, sense, note)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(code, name, processCode, objective, sense, input.note ? String(input.note) : null);
      const id = Number(created.lastInsertRowid);
      if (input.factors) this.replaceFactorsOn(db, id, input.factors);
      return created;
    })();
    return { id: Number(r.lastInsertRowid) };
  }

  configureFactors(campaignIdRaw: unknown, factors: DoeCampaignFactorInput[]): void {
    const campaign = this.requireCampaign(parseInt(String(campaignIdRaw), 10));
    if (campaign.status !== 'active') throw new Error('仅 active DOE 战役可调整因子');
    if (!Array.isArray(factors) || factors.length === 0) throw new Error('DOE 战役必须显式确认至少一个因子');
    const db = getDatabase(); db.transaction(() => this.replaceFactorsOn(db, campaign.id, factors))();
  }

  listCampaigns(): DoeCampaign[] {
    return getDatabase().prepare(`
      SELECT c.*,
             (SELECT COUNT(*) FROM doe_runs r WHERE r.campaign_id = c.id) AS run_count,
             (SELECT COUNT(*) FROM doe_runs r WHERE r.campaign_id = c.id AND r.status = 'done') AS done_count
        FROM doe_campaigns c
       ORDER BY c.created_at DESC, c.id DESC
    `).all() as DoeCampaign[];
  }

  getCampaign(id: number): (DoeCampaign & { runs: DoeRun[]; factors: Array<Record<string, unknown>>; constraints: Array<Record<string, unknown>> }) | null {
    const campaign = getDatabase().prepare('SELECT * FROM doe_campaigns WHERE id = ?').get(id) as DoeCampaign | undefined;
    if (!campaign) return null;
    const db = getDatabase();
    const runs = db.prepare('SELECT * FROM doe_runs WHERE campaign_id = ? ORDER BY round_no ASC, random_order ASC, id ASC').all(id) as DoeRun[];
    const factors = db.prepare('SELECT * FROM doe_campaign_factors WHERE campaign_id=? ORDER BY sort_order,id').all(id) as Array<Record<string, unknown>>;
    const constraints = db.prepare('SELECT * FROM doe_campaign_constraints WHERE campaign_id=? AND enabled=1 ORDER BY id').all(id) as Array<Record<string, unknown>>;
    return { ...campaign, runs, factors, constraints };
  }

  async suggestNextRound(campaignId: number, acquisition: Acquisition = 'auto', topK = 5): Promise<DoeRun[]> {
    const campaign = this.requireCampaign(campaignId);
    if (campaign.status !== 'active') throw new Error('DOE 战役不是 active 状态，不能继续推荐');
    const k = Math.min(Math.max(parseInt(String(topK), 10) || 5, 1), 10);
    const hasDoneRuns = this.hasDoneRuns(campaign.id);
    const factors = this.activeFactors(campaign.id);
    // 第 0 轮 LHS 不依赖 ML，仍须先具备因子配置；已有回录进入自适应阶段时，
    // 优先给出模型未训练的确定性结果，避免被遗留/不完整因子配置掩盖。
    if (!hasDoneRuns) {
      if (!factors.length) throw new Error('无可调 DOE 因子：请先在战役因子设计中明确配置');
      const initial = this.initialDesign(factors, k);
      return this.insertSuggestedRuns(campaign, initial.rows, 'lhs', {
        strategy: initial.options.center_points || initial.options.replicates ? 'lhs_center_replicate_design' : 'lhs_initial_design',
        design_options: initial.options,
        convergence: { should_stop: false, reason: '第 0 轮空间填充设计，不做收敛判定' },
      });
    }
    const healthy = await mlBridgeService.isHealthy();
    if (!healthy) {
      const err = new Error('ML 服务离线，无法生成 DOE 推荐点');
      (err as Error & { code?: string }).code = 'ML_OFFLINE';
      throw err;
    }
    const st = await mlBridgeService.getTrainStatus(campaign.process_code);
    // train_status 的 model_loaded 是服务级状态。DOE 还必须确认当前战役的
    // objective 已被该模型训练；否则已有其他目标的模型会错误进入 GPBO，甚至把
    // “未训练”伪装成边界/目标不可用等后续错误。
    const objectiveLoaded = !Array.isArray(st.targets) || st.targets.includes(campaign.objective);
    if (!st.model_loaded || !objectiveLoaded) {
      const err = new Error('该工艺模型尚未训练，无法生成 DOE 推荐点');
      (err as Error & { code?: string }).code = 'MODEL_REQUIRED';
      throw err;
    }
    if (!factors.length) throw new Error('无可调 DOE 因子：请先在战役因子设计中明确配置');
    const bounds = this.buildBounds(campaign.id, campaign.process_code);
    if (Object.keys(bounds).length === 0) throw new Error('当前战役只有分类或冻结因子，尚不能进入 GPBO 自适应推荐；请先回录初始设计或配置可调数值因子');
    const limits = this.buildLimits();
    const res = await mlBridgeService.suggestSampling({
      bounds,
      limits,
      acquisition,
      top_k: k,
      target: campaign.objective,
      process_code: campaign.process_code,
      sense: campaign.sense,
    });
    if (!res.ok) {
      const err = new Error(res.error || 'DOE 推荐失败');
      (err as Error & { code?: string }).code = res.code || (/模型未训练/.test(res.error || '') ? 'MODEL_REQUIRED' : 'SUGGEST_FAILED');
      throw err;
    }
    if (res.target !== campaign.objective) {
      const available = Array.isArray(res.available_targets) && res.available_targets.length
        ? `；当前模型可用目标：${res.available_targets.join('、')}` : '';
      throw codedError('TARGET_UNAVAILABLE', `DOE 战役目标 ${campaign.objective} 未被当前模型精确加载${available}`);
    }
    const suggestions = Array.isArray(res.suggestions) ? res.suggestions : [];
    const maxScore = suggestions.reduce((m, s) => {
      const n = finiteNumber((s as Record<string, unknown>).score);
      return n == null ? m : Math.max(m, n);
    }, 0);
    const acquisitionUsed = String(res.acquisition_used || acquisition);
    const isEi = acquisitionUsed === 'ei';
    return this.insertSuggestedRuns(campaign, suggestions.map((s, idx) => ({
      point: (s as Record<string, unknown>).combo || {},
      score: (s as Record<string, unknown>).score ?? null,
      predicted_value: (s as Record<string, unknown>).predicted_value ?? null,
      interval_width: (s as Record<string, unknown>).interval_width ?? null,
      gp_mean: (s as Record<string, unknown>).gp_mean ?? null,
      gp_std: (s as Record<string, unknown>).gp_std ?? null,
      qei_virtual_batch_rank: idx + 1,
    })), acquisitionUsed, {
      fallback_reason: res.fallback_reason || null,
      target: res.target,
      n_candidates: res.n_candidates ?? null,
      // 当前 ML 端是独立候选排序，并非联合 qEI。只有真实 EI 才能产生 EI 收敛提示。
      strategy: isEi ? (suggestions.length > 1 ? 'ei_topk' : 'single_ei') : `${acquisitionUsed}_ranking`,
      convergence: isEi
        ? this.convergenceHint(maxScore)
        : { should_stop: false, reason: '当前轮不是 EI 采集，不使用 EI 收敛判据', max_expected_improvement: null },
    });
  }

  private insertSuggestedRuns(
    campaign: DoeCampaign,
    suggestions: Array<Record<string, unknown>>,
    acquisition: string,
    meta: Record<string, unknown>,
  ): DoeRun[] {
    const historical = this.listHistoricalPoints(campaign.id);
    const novel = this.filterNovelSuggestions(suggestions, historical);
    if (novel.length === 0) throw codedError('NO_NOVEL_SUGGESTIONS', '候选点均与本战役历史建议重复，未生成新轮次');
    const nextRound = this.nextRoundNo(campaign.id);
    const db = getDatabase();
    const insert = db.prepare(`
      INSERT INTO doe_runs (campaign_id, round_no, suggested_json, acquisition, status, random_order, design_type)
      VALUES (?, ?, ?, ?, 'suggested', ?, ?)
    `);
    const rows: DoeRun[] = [];
    const tx = db.transaction(() => {
      const executionOrder = novel.map((_, index) => index).sort(() => cryptoRandom() - 0.5);
      for (let suggestedIndex = 0; suggestedIndex < novel.length; suggestedIndex++) {
        const s = novel[suggestedIndex];
        const payload = {
          point: this.extractPoint(s),
          score: s.score ?? null,
          predicted_value: s.predicted_value ?? null,
          interval_width: s.interval_width ?? null,
          gp_mean: s.gp_mean ?? null,
          gp_std: s.gp_std ?? null,
          qei_virtual_batch_rank: s.qei_virtual_batch_rank ?? null,
          design_role: s.design_role ?? null,
          replicate_of: s.replicate_of ?? null,
          ...meta,
        };
        const r = insert.run(campaign.id, nextRound, JSON.stringify(payload), acquisition, executionOrder[suggestedIndex] + 1,
          String(meta.strategy || (acquisition === 'lhs' ? 'lhs' : 'adaptive')));
        const runId = Number(r.lastInsertRowid);
        // R2：建议轮次与其可复现输入在同一个 SQLite transaction 中签封，任何 manifest 失败都会回滚该轮次。
        runManifestService.createOn(db, {
          entityType: 'doe_run', entityId: runId,
          inputSnapshot: { campaign: { id: campaign.id, code: campaign.code, process_code: campaign.process_code, objective: campaign.objective, sense: campaign.sense }, round_no: nextRound, acquisition, payload },
          settings: { acquisition, strategy: meta.strategy || null }, algorithmVersion: 'v5.5-doe-v1',
        });
        rows.push(db.prepare('SELECT * FROM doe_runs WHERE id = ?').get(runId) as DoeRun);
      }
    });
    tx();
    return rows;
  }

  recordResult(runId: number, resultJson: Record<string, unknown>, note?: string): { id: number } {
    const db = getDatabase();
    const run = db.prepare('SELECT * FROM doe_runs WHERE id = ?').get(runId) as DoeRun | undefined;
    if (!run) throw new Error('DOE 轮次不存在');
    if (run.status === 'done') throw new Error('该轮次已回录结果');
    if (run.status === 'cancelled') throw new Error('该轮次已取消，不能回录结果');
    if (run.status !== 'suggested') throw new Error(`该轮次当前状态为 ${run.status}，不能回录结果`);
    const campaign = this.requireCampaign(run.campaign_id);
    if (campaign.status !== 'active') throw new Error('已完成的 DOE 战役不可继续回录结果；如确需补录请由管理员重新打开');
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(resultJson || {})) {
      const n = finiteNumber(v);
      if (k && n != null) out[k] = n;
    }
    if (out[campaign.objective] == null) throw new Error('实测结果必须包含目标字段');
    db.prepare(`
      UPDATE doe_runs
         SET result_json = ?, result_note = ?, status = 'done', done_at = datetime('now')
       WHERE id = ?
    `).run(JSON.stringify(out), note ? String(note) : null, runId);
    return { id: runId };
  }

  cancelRun(runIdRaw: unknown, actor: WorkflowActor, note?: string | null): DoeRun {
    const runId = parseInt(String(runIdRaw), 10);
    if (!Number.isFinite(runId) || runId <= 0) throw new Error('runId 不合法');
    const db = getDatabase();
    const run = db.prepare('SELECT * FROM doe_runs WHERE id = ?').get(runId) as DoeRun | undefined;
    if (!run) throw new Error('DOE 轮次不存在');
    if (run.status !== 'suggested') throw new Error('仅 suggested DOE 轮次可以取消');
    const campaign = this.requireCampaign(run.campaign_id);
    if (campaign.status !== 'active') throw new Error('已完成的 DOE 战役不可取消轮次；请先重新打开');
    const reason = String(note || '').trim();
    if (!reason) throw new Error('取消 DOE 轮次必须填写原因');
    workflowService.transition({
      entityType: 'doe_run', entityId: run.id, action: 'cancel', fromStatus: 'suggested', toStatus: 'cancelled', actor,
      note: reason,
      content: { id: run.id, campaign_id: campaign.id, round_no: run.round_no, objective: campaign.objective },
      update: (txDb) => {
        const updated = txDb.prepare("UPDATE doe_runs SET status = 'cancelled', result_note = ? WHERE id = ? AND status = 'suggested'")
          .run(reason, run.id);
        if (updated.changes !== 1) throw new Error('DOE 轮次状态已被并发修改');
      },
    });
    return db.prepare('SELECT * FROM doe_runs WHERE id = ?').get(run.id) as DoeRun;
  }

  completeCampaign(campaignIdRaw: unknown, actor: WorkflowActor, note?: string | null): DoeCampaign {
    const campaign = this.requireCampaign(parseInt(String(campaignIdRaw), 10));
    if (campaign.status !== 'active') throw new Error('仅 active DOE 战役可以收官');
    const db = getDatabase();
    const done = db.prepare("SELECT COUNT(*) AS n FROM doe_runs WHERE campaign_id = ? AND status = 'done'")
      .get(campaign.id) as { n: number };
    const suggested = db.prepare("SELECT COUNT(*) AS n FROM doe_runs WHERE campaign_id = ? AND status = 'suggested'")
      .get(campaign.id) as { n: number };
    if (Number(done.n) < 1) throw new Error('DOE 战役至少需要一条已完成轮次才可收官');
    if (Number(suggested.n) > 0) throw new Error('仍有建议轮次未处理，请先回录结果或明确取消后再收官');
    workflowService.transition({
      entityType: 'doe_campaign', entityId: campaign.id, action: 'complete',
      fromStatus: 'active', toStatus: 'completed', actor, note: note == null ? null : String(note),
      content: { id: campaign.id, code: campaign.code, objective: campaign.objective, sense: campaign.sense, done_runs: Number(done.n) },
      update: (txDb) => {
        const result = txDb.prepare("UPDATE doe_campaigns SET status = 'completed' WHERE id = ? AND status = 'active'").run(campaign.id);
        if (result.changes !== 1) throw new Error('DOE 战役状态已被并发修改');
      },
    });
    return this.requireCampaign(campaign.id);
  }

  reopenCampaign(campaignIdRaw: unknown, actor: WorkflowActor, note?: string | null): DoeCampaign {
    const campaign = this.requireCampaign(parseInt(String(campaignIdRaw), 10));
    if (campaign.status !== 'completed') throw new Error('仅 completed DOE 战役可以重新打开');
    workflowService.transition({
      entityType: 'doe_campaign', entityId: campaign.id, action: 'reopen',
      fromStatus: 'completed', toStatus: 'active', actor, note: note == null ? null : String(note),
      content: { id: campaign.id, code: campaign.code, objective: campaign.objective, sense: campaign.sense },
      update: (txDb) => {
        const result = txDb.prepare("UPDATE doe_campaigns SET status = 'active' WHERE id = ? AND status = 'completed'").run(campaign.id);
        if (result.changes !== 1) throw new Error('DOE 战役状态已被并发修改');
      },
    });
    return this.requireCampaign(campaign.id);
  }

  convergence(campaignId: number): { rounds: Array<{ round: number; best: number | null; values: number[]; acquisitions: string[] }>; should_stop: boolean; stop_reason: string | null } {
    const campaign = this.requireCampaign(campaignId);
    const runs = getDatabase().prepare(`
      SELECT round_no, acquisition, result_json
        FROM doe_runs
       WHERE campaign_id = ? AND status = 'done' AND result_json IS NOT NULL
       ORDER BY round_no ASC, id ASC
    `).all(campaign.id) as Array<{ round_no: number; acquisition: string | null; result_json: string | null }>;
    const grouped = new Map<number, { values: number[]; acquisitions: string[] }>();
    for (const r of runs) {
      const obj = parseJson<Record<string, unknown>>(r.result_json, {});
      const n = finiteNumber(obj[campaign.objective]);
      if (n == null) continue;
      if (!grouped.has(r.round_no)) grouped.set(r.round_no, { values: [], acquisitions: [] });
      grouped.get(r.round_no)!.values.push(n);
      grouped.get(r.round_no)!.acquisitions.push(r.acquisition || '-');
    }
    let best: number | null = null;
    const rounds = [...grouped.entries()].sort((a, b) => a[0] - b[0]).map(([round, g]) => {
      for (const v of g.values) {
        if (best == null) best = v;
        else best = campaign.sense === 'minimize' ? Math.min(best, v) : Math.max(best, v);
      }
      return { round, best, values: g.values, acquisitions: Array.from(new Set(g.acquisitions)) };
    });
    const lastRound = getDatabase().prepare(`
      SELECT suggested_json, acquisition FROM doe_runs
       WHERE campaign_id = ?
       ORDER BY round_no DESC, id DESC LIMIT 1
    `).get(campaign.id) as { suggested_json: string; acquisition: string | null } | undefined;
    const hint = parseJson<{ strategy?: string; convergence?: { should_stop?: boolean; reason?: string } }>(lastRound?.suggested_json, {});
    const isEiRound = lastRound?.acquisition === 'ei' && (!hint.strategy || hint.strategy === 'single_ei' || hint.strategy === 'ei_topk');
    return {
      rounds,
      should_stop: isEiRound && !!hint.convergence?.should_stop,
      stop_reason: isEiRound ? (hint.convergence?.reason || null) : null,
    };
  }

  private extractPoint(input: Record<string, unknown>): Record<string, number | string> {
    const raw = input.point || input.combo || {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const point: Record<string, number | string> = {};
    for (const [fieldCode, value] of Object.entries(raw as Record<string, unknown>)) {
      const n = finiteNumber(value);
      if (fieldCode && n != null) point[fieldCode] = n;
      else if (fieldCode && typeof value === 'string' && value.trim()) point[fieldCode] = value.trim();
    }
    return point;
  }

  private listHistoricalPoints(campaignId: number): Array<Record<string, number | string>> {
    const rows = getDatabase().prepare('SELECT suggested_json FROM doe_runs WHERE campaign_id = ? ORDER BY id ASC')
      .all(campaignId) as Array<{ suggested_json: string }>;
    return rows.map(row => this.extractPoint(parseJson<Record<string, unknown>>(row.suggested_json, {})))
      .filter(point => Object.keys(point).length > 0);
  }

  private filterNovelSuggestions(suggestions: Array<Record<string, unknown>>, historical: Array<Record<string, number | string>>): Array<Record<string, unknown>> {
    const accepted: Array<Record<string, unknown>> = [];
    const seen = historical.slice();
    for (const suggestion of suggestions) {
      const point = this.extractPoint(suggestion);
      if (Object.keys(point).length === 0 || (!(suggestion.allow_duplicate === true) && seen.some(existing => this.samePoint(existing, point)))) continue;
      accepted.push(suggestion);
      seen.push(point);
    }
    return accepted;
  }

  private samePoint(left: Record<string, number | string>, right: Record<string, number | string>): boolean {
    const leftKeys = Object.keys(left).sort();
    const rightKeys = Object.keys(right).sort();
    if (leftKeys.length === 0 || leftKeys.length !== rightKeys.length) return false;
    for (let i = 0; i < leftKeys.length; i++) {
      const key = leftKeys[i];
      if (key !== rightKeys[i]) return false;
      const a = left[key]; const b = right[key];
      if (typeof a === 'string' || typeof b === 'string') { if (String(a) !== String(b)) return false; continue; }
      if (Math.abs(a - b) > 1e-6 * Math.max(1, Math.abs(a), Math.abs(b))) return false;
    }
    return true;
  }

  private requireCampaign(id: number): DoeCampaign {
    const cid = parseInt(String(id), 10);
    if (!Number.isFinite(cid) || cid <= 0) throw new Error('campaignId 不合法');
    const row = getDatabase().prepare('SELECT * FROM doe_campaigns WHERE id = ?').get(cid) as DoeCampaign | undefined;
    if (!row) throw new Error('DOE 战役不存在');
    return row;
  }

  private nextRoundNo(campaignId: number): number {
    const row = getDatabase().prepare('SELECT COALESCE(MAX(round_no), 0) + 1 AS n FROM doe_runs WHERE campaign_id = ?').get(campaignId) as { n: number };
    return Number(row.n || 1);
  }

  private hasDoneRuns(campaignId: number): boolean {
    const row = getDatabase().prepare("SELECT 1 FROM doe_runs WHERE campaign_id = ? AND status = 'done' LIMIT 1").get(campaignId);
    return !!row;
  }

  private initialDesign(factors: StoredFactor[], topK: number): { rows: Array<Record<string, unknown>>; options: InitialDesignOptions } {
    const k = Math.max(1, topK);
    const rows: Array<Record<string, unknown>> = [];
    const options = this.initialDesignOptions(factors);
    for (let i = 0; i < k; i++) {
      const point: Record<string, number | string> = {};
      for (let j = 0; j < factors.length; j++) {
        const factor = factors[j]; const fc = factor.field_code;
        if (factor.factor_type === 'categorical') {
          const levels = parseJson<Array<number | string>>(factor.levels_json, []);
          point[fc] = levels[(i + j) % levels.length];
          continue;
        }
        const lo = Number(factor.low); const hi = Number(factor.high);
        const slot = ((i + j) % k) + 0.5;
        const ratio = slot / k;
        const raw = lo + (hi - lo) * ratio;
        point[fc] = factor.factor_type === 'integer' ? Math.round(raw) : Math.round(raw * 1000000) / 1000000;
      }
      rows.push({ point, score: null, predicted_value: null, qei_virtual_batch_rank: i + 1, design_role: 'lhs' });
    }
    const center = this.centerPoint(factors);
    for (let i = 0; i < options.center_points; i++) rows.push({ point: center, score: null, predicted_value: null, design_role: 'center_point', allow_duplicate: true });
    for (let i = 0; i < options.replicates; i++) {
      const source = rows[i % k];
      rows.push({ point: source.point, score: null, predicted_value: null, design_role: 'replicate', allow_duplicate: true, replicate_of: (i % k) + 1 });
    }
    return { rows, options };
  }

  private centerPoint(factors: StoredFactor[]): Record<string, number | string> {
    const point: Record<string, number | string> = {};
    for (const factor of factors) {
      if (factor.factor_type === 'categorical') {
        const levels = parseJson<Array<number | string>>(factor.levels_json, []);
        point[factor.field_code] = levels[Math.floor((levels.length - 1) / 2)];
      } else {
        const raw = (Number(factor.low) + Number(factor.high)) / 2;
        point[factor.field_code] = factor.factor_type === 'integer' ? Math.round(raw) : Math.round(raw * 1000000) / 1000000;
      }
    }
    return point;
  }

  private initialDesignOptions(factors: StoredFactor[]): InitialDesignOptions {
    const raw = parseJson<{ design?: Partial<InitialDesignOptions> }>(factors[0]?.constraint_json, {});
    const center = Math.max(0, Math.min(10, parseInt(String(raw.design?.center_points ?? 0), 10) || 0));
    const replicates = Math.max(0, Math.min(10, parseInt(String(raw.design?.replicates ?? 0), 10) || 0));
    return { center_points: center, replicates };
  }

  private convergenceHint(maxExpectedImprovement: number): { should_stop: boolean; reason: string; max_expected_improvement: number } {
    const threshold = 0.0001;
    const score = Number.isFinite(maxExpectedImprovement) ? maxExpectedImprovement : 0;
    return {
      should_stop: score > 0 && score < threshold,
      reason: score > 0 && score < threshold ? '最大 EI 低于阈值，战役可收官' : '仍有可探索候选点',
      max_expected_improvement: score,
    };
  }

  private replaceFactorsOn(db: ReturnType<typeof getDatabase>, campaignId: number, factors: DoeCampaignFactorInput[]): void {
    const seen = new Set<string>();
    const insert = db.prepare(`INSERT INTO doe_campaign_factors (campaign_id, field_code, factor_type, low, high, levels_json, unit, fixed, constraint_json, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    db.prepare('DELETE FROM doe_campaign_factors WHERE campaign_id=?').run(campaignId);
    factors.forEach((factor, index) => {
      const code = String(factor.field_code || '').trim(); const type = factor.factor_type;
      if (!code || seen.has(code) || !['continuous','integer','categorical'].includes(type)) throw new Error('DOE 因子字段或类型不合法');
      seen.add(code);
      const low = finiteNumber(factor.low); const high = finiteNumber(factor.high);
      const levels = Array.isArray(factor.levels) ? factor.levels : [];
      if (type === 'categorical' ? levels.length < 2 : low == null || high == null || high <= low) throw new Error(`DOE 因子 ${code} 的范围或水平不合法`);
      insert.run(campaignId, code, type, low, high, levels.length ? JSON.stringify(levels) : null, factor.unit || null, factor.fixed ? 1 : 0, factor.constraint ? JSON.stringify(factor.constraint) : null, index);
    });
  }

  private buildBounds(campaignId: number, processCode: string): Record<string, [number, number]> {
    const configured = this.activeFactors(campaignId);
    if (configured.length) {
      const out: Record<string, [number, number]> = {};
      for (const factor of configured) {
        if (factor.factor_type === 'categorical') continue; // ML GPBO only consumes numeric factors; category levels are retained in the campaign design record.
        if (factor.low != null && factor.high != null) out[factor.field_code] = [Number(factor.low), Number(factor.high)];
      }
      return out;
    }
    // 兼容历史战役：未显式确认因子时不再静默把所有字段当因子。
    return {};
    /* legacy fallback deliberately disabled by P5 */
    /*
    const rows = getDatabase().prepare(`
      SELECT field_code, safe_range_min AS lo, safe_range_max AS hi
        FROM field_dictionary
       WHERE field_category = 'process'
         AND safe_range_min IS NOT NULL
         AND safe_range_max IS NOT NULL
         AND safe_range_max > safe_range_min
         AND (process_code = ? OR process_code IS NULL OR process_code = '')
    `).all(processCode) as Array<{ field_code: string; lo: number; hi: number }>;
    const out: Record<string, [number, number]> = {};
    for (const r of rows) out[r.field_code] = [Number(r.lo), Number(r.hi)];
    return out;
    */
  }

  private buildLimits(): Record<string, [number, number]> {
    const rows = getDatabase().prepare(`
      SELECT param_code, min_value AS lo, max_value AS hi
        FROM industrial_limits
       WHERE enabled = 1 AND min_value IS NOT NULL AND max_value IS NOT NULL AND max_value > min_value
    `).all() as Array<{ param_code: string; lo: number; hi: number }>;
    const out: Record<string, [number, number]> = {};
    for (const r of rows) out[r.param_code] = [Number(r.lo), Number(r.hi)];
    return out;
  }

  private activeFactors(campaignId: number): StoredFactor[] {
    return getDatabase().prepare(`SELECT field_code, factor_type, low, high, levels_json, fixed, constraint_json FROM doe_campaign_factors WHERE campaign_id=? AND fixed=0 ORDER BY sort_order,id`)
      .all(campaignId) as StoredFactor[];
  }
}

export const doeService = new DoeService();
