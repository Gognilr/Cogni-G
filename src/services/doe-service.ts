import { getDatabase } from '../main/database';
import { mlBridgeService } from './ml-bridge-service';
import { nextBusinessCode } from './business-code-service';
import { WorkflowActor, workflowService } from './workflow-service';
import { runManifestService } from './run-manifest-service';

type Acquisition = 'ei' | 'explore' | 'auto';
type Sense = 'maximize' | 'minimize';

export interface DoeCampaignInput {
  name?: string;
  process_code?: string;
  objective?: string;
  sense?: Sense;
  note?: string | null;
}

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
      return db.prepare(`
        INSERT INTO doe_campaigns (code, name, process_code, objective, sense, note)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(code, name, processCode, objective, sense, input.note ? String(input.note) : null);
    })();
    return { id: Number(r.lastInsertRowid) };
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

  getCampaign(id: number): (DoeCampaign & { runs: DoeRun[] }) | null {
    const campaign = getDatabase().prepare('SELECT * FROM doe_campaigns WHERE id = ?').get(id) as DoeCampaign | undefined;
    if (!campaign) return null;
    const runs = getDatabase().prepare('SELECT * FROM doe_runs WHERE campaign_id = ? ORDER BY round_no ASC, id ASC').all(id) as DoeRun[];
    return { ...campaign, runs };
  }

  async suggestNextRound(campaignId: number, acquisition: Acquisition = 'auto', topK = 5): Promise<DoeRun[]> {
    const campaign = this.requireCampaign(campaignId);
    if (campaign.status !== 'active') throw new Error('DOE 战役不是 active 状态，不能继续推荐');
    const k = Math.min(Math.max(parseInt(String(topK), 10) || 5, 1), 10);
    const bounds = this.buildBounds(campaign.process_code);
    if (Object.keys(bounds).length === 0) throw new Error('无可调参数字段：请在字段字典为工艺类字段配置 safe_range');
    if (!this.hasDoneRuns(campaign.id)) {
      return this.insertSuggestedRuns(campaign, this.latinHypercube(bounds, k), 'lhs', {
        strategy: 'lhs_initial_design',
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
    if (!st.model_loaded) {
      const err = new Error('该工艺模型尚未训练，无法生成 DOE 推荐点');
      (err as Error & { code?: string }).code = 'MODEL_REQUIRED';
      throw err;
    }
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
      (err as Error & { code?: string }).code = /模型未训练/.test(res.error || '') ? 'MODEL_REQUIRED' : 'SUGGEST_FAILED';
      throw err;
    }
    const suggestions = Array.isArray(res.suggestions) ? res.suggestions : [];
    const maxScore = suggestions.reduce((m, s) => {
      const n = finiteNumber((s as Record<string, unknown>).score);
      return n == null ? m : Math.max(m, n);
    }, 0);
    return this.insertSuggestedRuns(campaign, suggestions.map((s, idx) => ({
      point: (s as Record<string, unknown>).combo || {},
      score: (s as Record<string, unknown>).score ?? null,
      predicted_value: (s as Record<string, unknown>).predicted_value ?? null,
      interval_width: (s as Record<string, unknown>).interval_width ?? null,
      gp_mean: (s as Record<string, unknown>).gp_mean ?? null,
      gp_std: (s as Record<string, unknown>).gp_std ?? null,
      qei_virtual_batch_rank: idx + 1,
    })), res.acquisition_used || acquisition, {
      fallback_reason: res.fallback_reason || null,
      target: res.target || campaign.objective,
      n_candidates: res.n_candidates ?? null,
      // 当前 ML 端是将独立候选按 acquisition 分数排序，并非联合 qEI 优化。
      // 用真实策略名保存，避免把相关性未建模的 Top-K 误呈现成批量贝叶斯优化。
      strategy: suggestions.length > 1 ? 'ei_topk' : 'single_ei',
      convergence: this.convergenceHint(maxScore),
    });
  }

  private insertSuggestedRuns(
    campaign: DoeCampaign,
    suggestions: Array<Record<string, unknown>>,
    acquisition: string,
    meta: Record<string, unknown>,
  ): DoeRun[] {
    const nextRound = this.nextRoundNo(campaign.id);
    const db = getDatabase();
    const insert = db.prepare(`
      INSERT INTO doe_runs (campaign_id, round_no, suggested_json, acquisition, status)
      VALUES (?, ?, ?, ?, 'suggested')
    `);
    const rows: DoeRun[] = [];
    const tx = db.transaction(() => {
      for (const s of suggestions) {
        const payload = {
          point: s.point || s.combo || {},
          score: s.score ?? null,
          predicted_value: s.predicted_value ?? null,
          interval_width: s.interval_width ?? null,
          gp_mean: s.gp_mean ?? null,
          gp_std: s.gp_std ?? null,
          qei_virtual_batch_rank: s.qei_virtual_batch_rank ?? null,
          ...meta,
        };
        const r = insert.run(campaign.id, nextRound, JSON.stringify(payload), acquisition);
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
    const lastSuggested = getDatabase().prepare(`
      SELECT suggested_json FROM doe_runs
       WHERE campaign_id = ? AND status = 'suggested'
       ORDER BY round_no DESC, id DESC LIMIT 1
    `).get(campaign.id) as { suggested_json: string } | undefined;
    const hint = parseJson<{ convergence?: { should_stop?: boolean; reason?: string } }>(lastSuggested?.suggested_json, {});
    return {
      rounds,
      should_stop: !!hint.convergence?.should_stop,
      stop_reason: hint.convergence?.reason || null,
    };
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

  private latinHypercube(bounds: Record<string, [number, number]>, topK: number): Array<Record<string, unknown>> {
    const fields = Object.keys(bounds).sort();
    const k = Math.max(1, topK);
    const rows: Array<Record<string, unknown>> = [];
    for (let i = 0; i < k; i++) {
      const point: Record<string, number> = {};
      for (let j = 0; j < fields.length; j++) {
        const fc = fields[j];
        const [lo, hi] = bounds[fc];
        const slot = ((i + j) % k) + 0.5;
        const ratio = slot / k;
        point[fc] = Math.round((lo + (hi - lo) * ratio) * 1000000) / 1000000;
      }
      rows.push({ point, score: null, predicted_value: null, qei_virtual_batch_rank: i + 1 });
    }
    return rows;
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

  private buildBounds(processCode: string): Record<string, [number, number]> {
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
}

export const doeService = new DoeService();
