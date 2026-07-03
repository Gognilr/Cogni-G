import { getDatabase } from '../main/database';
import { mlBridgeService } from './ml-bridge-service';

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
    const r = getDatabase().prepare(`
      INSERT INTO doe_campaigns (name, process_code, objective, sense, note)
      VALUES (?, ?, ?, ?, ?)
    `).run(name, processCode, objective, sense, input.note ? String(input.note) : null);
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
    const bounds = this.buildBounds(campaign.process_code);
    const limits = this.buildLimits();
    if (Object.keys(bounds).length === 0) throw new Error('无可调参数字段：请在字段字典为工艺类字段配置 safe_range');
    const res = await mlBridgeService.suggestSampling({
      bounds,
      limits,
      acquisition,
      top_k: Math.min(Math.max(parseInt(String(topK), 10) || 5, 1), 10),
      target: campaign.objective,
      process_code: campaign.process_code,
    });
    if (!res.ok) {
      const err = new Error(res.error || 'DOE 推荐失败');
      (err as Error & { code?: string }).code = /模型未训练/.test(res.error || '') ? 'MODEL_REQUIRED' : 'SUGGEST_FAILED';
      throw err;
    }
    const suggestions = Array.isArray(res.suggestions) ? res.suggestions : [];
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
          point: s.combo || {},
          score: s.score ?? null,
          predicted_value: s.predicted_value ?? null,
          interval_width: s.interval_width ?? null,
          gp_mean: s.gp_mean ?? null,
          gp_std: s.gp_std ?? null,
          fallback_reason: res.fallback_reason || null,
          target: res.target || campaign.objective,
          n_candidates: res.n_candidates ?? null,
        };
        const r = insert.run(campaign.id, nextRound, JSON.stringify(payload), res.acquisition_used || acquisition);
        rows.push(db.prepare('SELECT * FROM doe_runs WHERE id = ?').get(Number(r.lastInsertRowid)) as DoeRun);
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

  convergence(campaignId: number): { rounds: Array<{ round: number; best: number | null; values: number[]; acquisitions: string[] }> } {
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
    return { rounds };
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
