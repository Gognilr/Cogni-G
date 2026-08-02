import {
  ROBUST_STRATEGY_CONTRACT,
  STRATEGY_LABELS,
  robustStrategySha256,
  type ObjectiveSense,
  type RobustCandidateInput,
  type RobustFilterResult,
  type RobustRejectedCandidate,
  type StrategyLabel,
  type StrategyPoint,
} from '../shared/contracts/robust-strategy';
import { decisionCandidateEnvelopeSha256 } from '../shared/contracts/candidate-admission';

export class RobustOptimizationError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(`${code}: ${message}`);
    this.name = 'RobustOptimizationError';
    this.code = code;
  }
}

export interface RobustFilterInput {
  candidates: RobustCandidateInput[];
  objective_senses: Record<string, ObjectiveSense>;
}

interface PreparedCandidate {
  input: RobustCandidateInput;
  id: string;
  envelopeSha: string;
  objectives: Record<string, number>;
  worstCase: Record<string, number>;
  uncertainty: number | null;
  safety: number | null;
  cvar: number | null;
  cvarStatus: 'CALIBRATED' | 'UNAVAILABLE';
  conditions: string[];
}

function finite(value: unknown): value is number { return typeof value === 'number' && Number.isFinite(value); }
function clamp(value: number, low = 0, high = 1): number { return Math.min(high, Math.max(low, value)); }
function uniqueSorted(values: string[]): string[] { return [...new Set(values.filter(Boolean))].sort(); }
function normalized(value: number, low: number, high: number): number {
  if (!Number.isFinite(value)) return 0;
  if (high <= low) return 0.5;
  return clamp((value - low) / (high - low));
}

function compareIds(a: { id: string }, b: { id: string }): number { return a.id.localeCompare(b.id); }

function dominates(a: PreparedCandidate, b: PreparedCandidate, senses: Record<string, ObjectiveSense>): boolean {
  const keys = Object.keys(senses).filter(key => finite(a.worstCase[key]) && finite(b.worstCase[key]));
  if (keys.length === 0) return false;
  let atLeast = true;
  let strict = false;
  for (const key of keys) {
    const sense = senses[key];
    const av = a.worstCase[key];
    const bv = b.worstCase[key];
    if (sense === 'maximize') {
      if (av < bv) atLeast = false;
      if (av > bv) strict = true;
    } else {
      if (av > bv) atLeast = false;
      if (av < bv) strict = true;
    }
  }
  return atLeast && strict;
}

function objectiveScore(candidate: PreparedCandidate, peers: PreparedCandidate[], senses: Record<string, ObjectiveSense>): number {
  const parts: number[] = [];
  for (const [key, sense] of Object.entries(senses)) {
    const values = peers.map(peer => peer.worstCase[key]).filter(finite);
    const value = candidate.worstCase[key];
    if (!finite(value) || values.length === 0) continue;
    const low = Math.min(...values);
    const high = Math.max(...values);
    const raw = normalized(value, low, high);
    parts.push(sense === 'maximize' ? raw : 1 - raw);
  }
  return parts.length > 0 ? parts.reduce((sum, value) => sum + value, 0) / parts.length : 0;
}

function safetyScore(candidate: PreparedCandidate, peers: PreparedCandidate[]): number {
  const values = peers.map(peer => peer.safety).filter((value): value is number => finite(value));
  if (!finite(candidate.safety) || values.length === 0) return 0.5;
  return normalized(candidate.safety, Math.min(...values), Math.max(...values));
}

function uncertaintySafety(candidate: PreparedCandidate): number {
  return candidate.uncertainty == null ? 0.5 : 1 - clamp(candidate.uncertainty);
}

function cvarSafety(candidate: PreparedCandidate, peers: PreparedCandidate[]): number {
  const values = peers.map(peer => peer.cvar).filter((value): value is number => finite(value));
  if (!finite(candidate.cvar) || values.length === 0) return 0.5;
  return 1 - normalized(candidate.cvar, Math.min(...values), Math.max(...values));
}

export class RobustOptimizationService {
  /**
   * 对 O2 已准入候选做确定性稳健筛选。该服务不运行 DE/GPBO，也不把三组权重结果
   * 冒充 Pareto 前沿；只对传入候选的 worst-case 目标做真实 non-dominated filtering。
   */
  filter(input: RobustFilterInput): RobustFilterResult {
    if (!input || !Array.isArray(input.candidates) || input.candidates.length === 0 || input.candidates.length > 1000) {
      throw new RobustOptimizationError('CANDIDATES_INVALID', '候选数量必须在 1–1000 之间');
    }
    const senses: Record<string, ObjectiveSense> = {};
    for (const [key, sense] of Object.entries(input.objective_senses || {})) {
      if ((sense === 'maximize' || sense === 'minimize') && key.trim()) senses[key.trim()] = sense;
    }
    if (Object.keys(senses).length === 0) throw new RobustOptimizationError('OBJECTIVES_REQUIRED', '至少需要一个目标及优化方向');

    const rejected: RobustRejectedCandidate[] = [];
    const prepared: PreparedCandidate[] = [];
    const seenIds = new Set<string>();
    const seenHashes = new Set<string>();
    for (const item of input.candidates) {
      const envelope = item?.envelope;
      const id = typeof envelope?.candidate_id === 'string' ? envelope.candidate_id.trim() : '';
      let envelopeSha = '';
      try { envelopeSha = decisionCandidateEnvelopeSha256(envelope); } catch { envelopeSha = '0'.repeat(64); }
      const reasons: string[] = [];
      if (!id) reasons.push('CANDIDATE_ID_INVALID');
      if (seenIds.has(id)) reasons.push('DUPLICATE_CANDIDATE_ID');
      if (seenHashes.has(envelopeSha)) reasons.push('DUPLICATE_ENVELOPE');
      seenIds.add(id); seenHashes.add(envelopeSha);
      if (item.admission_status === 'REJECTED') reasons.push('ADMISSION_REJECTED');
      const objectives = item.objective_values || envelope?.objective_values || {};
      const normalizedObjectives: Record<string, number> = {};
      const worstCase: Record<string, number> = {};
      const conditions: string[] = [];
      for (const key of Object.keys(senses).sort()) {
        const value = objectives[key];
        if (!finite(value)) { reasons.push(`OBJECTIVE_NON_FINITE:${key}`); continue; }
        normalizedObjectives[key] = value;
        const interval = item.objective_intervals?.[key];
        if (interval && finite(interval.lower) && finite(interval.upper) && interval.lower <= interval.upper) {
          worstCase[key] = senses[key] === 'maximize' ? interval.lower : interval.upper;
        } else {
          worstCase[key] = value;
          conditions.push(`OBJECTIVE_INTERVAL_UNAVAILABLE:${key}`);
        }
      }
      const uncertainty = item.uncertainty_score == null ? null : finite(item.uncertainty_score) && item.uncertainty_score >= 0 && item.uncertainty_score <= 1 ? item.uncertainty_score : null;
      if (item.uncertainty_score != null && uncertainty == null) reasons.push('UNCERTAINTY_SCORE_INVALID');
      const safety = item.safety_margin == null ? null : finite(item.safety_margin) ? item.safety_margin : null;
      if (item.safety_margin != null && safety == null) reasons.push('SAFETY_MARGIN_INVALID');
      const cvar = item.cvar == null ? null : finite(item.cvar) ? item.cvar : null;
      if (item.cvar != null && cvar == null) reasons.push('CVAR_INVALID');
      const cvarStatus = item.cvar_status === 'CALIBRATED' && cvar != null ? 'CALIBRATED' : 'UNAVAILABLE';
      if (cvarStatus === 'UNAVAILABLE') conditions.push('RISK_UNAVAILABLE');
      if (reasons.length > 0) {
        rejected.push({ candidate_id: id || '<unknown>', reason_codes: uniqueSorted(reasons), envelope_sha256: envelopeSha });
        continue;
      }
      prepared.push({ input: item, id, envelopeSha, objectives: normalizedObjectives, worstCase, uncertainty, safety, cvar, cvarStatus, conditions: uniqueSorted(conditions) });
    }

    const retained: PreparedCandidate[] = [];
    for (const candidate of prepared.sort(compareIds)) {
      const dominator = prepared.find(peer => peer.id !== candidate.id && dominates(peer, candidate, senses));
      if (dominator) rejected.push({ candidate_id: candidate.id, reason_codes: ['DOMINATED_CANDIDATE'], envelope_sha256: candidate.envelopeSha });
      else retained.push(candidate);
    }
    retained.sort(compareIds);

    const scored = retained.map(candidate => {
      const objective = objectiveScore(candidate, retained, senses);
      const safety = safetyScore(candidate, retained);
      const uncertainty = uncertaintySafety(candidate);
      const risk = cvarSafety(candidate, retained);
      return {
        candidate,
        scores: {
          CONSERVATIVE: 0.20 * objective + 0.40 * safety + 0.25 * uncertainty + 0.15 * risk,
          BALANCED: 0.50 * objective + 0.20 * safety + 0.15 * uncertainty + 0.15 * risk,
          AGGRESSIVE: 0.75 * objective + 0.10 * safety + 0.05 * uncertainty + 0.10 * risk,
        } as Record<StrategyLabel, number>,
      };
    });
    const used = new Set<string>();
    const strategyPoints: StrategyPoint[] = [];
    const sortedLabels = [...STRATEGY_LABELS];
    for (const label of sortedLabels) {
      const candidates = scored.slice().sort((a, b) => {
        const delta = b.scores[label] - a.scores[label];
        return Math.abs(delta) > 1e-12 ? delta : a.candidate.id.localeCompare(b.candidate.id);
      });
      const winner = candidates.find(item => !used.has(item.candidate.id));
      if (!winner) continue;
      used.add(winner.candidate.id);
      strategyPoints.push({
        label,
        candidate_id: winner.candidate.id,
        score: Number(winner.scores[label].toFixed(12)),
        objective_values: winner.candidate.objectives,
        worst_case_objectives: winner.candidate.worstCase,
        uncertainty_score: winner.candidate.uncertainty,
        safety_margin: winner.candidate.safety,
        cvar: winner.candidate.cvar,
        cvar_status: winner.candidate.cvarStatus,
        condition_codes: winner.candidate.conditions,
      });
    }
    const missing = STRATEGY_LABELS.filter(label => !strategyPoints.some(point => point.label === label));
    const warnings = uniqueSorted([
      ...(missing.length > 0 ? ['STRATEGY_POINT_INSUFFICIENT_CANDIDATES'] : []),
      ...(retained.some(candidate => candidate.conditions.includes('RISK_UNAVAILABLE')) ? ['RISK_UNAVAILABLE'] : []),
      ...(retained.some(candidate => candidate.conditions.some(code => code.startsWith('OBJECTIVE_INTERVAL_UNAVAILABLE'))) ? ['OBJECTIVE_INTERVAL_UNAVAILABLE'] : []),
    ]);
    const base = {
      contract: ROBUST_STRATEGY_CONTRACT,
      objective_senses: Object.fromEntries(Object.entries(senses).sort(([a], [b]) => a.localeCompare(b))),
      considered_count: input.candidates.length,
      retained_count: retained.length,
      feasible: retained.length > 0,
      strategy_points: strategyPoints,
      rejected: rejected.sort((a, b) => a.candidate_id.localeCompare(b.candidate_id)),
      missing_strategy_labels: missing,
      warnings,
    };
    return { ...base, content_sha256: robustStrategySha256(base) };
  }
}

export const robustOptimizationService = new RobustOptimizationService();
