/**
 * ai-inference-lineage-repository.ts — T5 ai_inference_lineage 数据访问层
 *
 * Phase 8 Stage 0 · GD-5：模型血缘贯穿
 *
 * 与 decision_snapshots 互补不重复：
 *   decision_snapshots：记"用了哪个模板/规则/ML 版本"
 *   ai_inference_lineage：记"走了哪条路由、哪些大脑参与、是否升级、谁产出最终结果"
 * 两者经 snapshot_id 关联。
 *
 * route_path_json 示例：["xgboost","local_llm","cloud_llm"]
 * brains_used_json 示例：[{model_id:"local-qwen14b", version:"1.0", kind:"local", trust_score:0.72}]
 */
import { getDatabase } from '../main/database';
import type { BrainType, RoutingPolicy, DesensState, EscalationReason } from '../shared/types/ai-envelope';

export interface LineageEntry {
  id: number;
  task_id: number;
  snapshot_id: string | null;
  recommendation_id: number | null;
  routing_mode: RoutingPolicy;
  route_path_json: string | null;      // JSON string: BrainType[]
  brains_used_json: string | null;     // JSON string: BrainRecord[]
  final_brain: BrainType | null;
  escalated: number;                   // 0 | 1
  escalation_reason: EscalationReason | null;
  outbound_approval_uuid: string | null;
  desens_state: DesensState | null;
  total_latency_ms: number | null;
  created_at: string;
}

export interface BrainRecord {
  model_id: string;
  version: string | null;
  kind: 'builtin' | 'local' | 'cloud';
  trust_score: number | null;
  confidence_score: number | null;
  latency_ms: number | null;
}

export interface CreateLineageParams {
  task_id: number;
  snapshot_id?: string;
  recommendation_id?: number;
  routing_mode: RoutingPolicy;
  route_path: BrainType[];
  brains_used: BrainRecord[];
  final_brain: BrainType | null;
  escalated: boolean;
  escalation_reason?: EscalationReason;
  outbound_approval_uuid?: string;
  desens_state?: DesensState;
  total_latency_ms?: number;
}

export class AIInferenceLineageRepository {
  /**
   * 记录一次推理链路的血缘。每次编排器 execute() 产出结果时调用。
   */
  create(params: CreateLineageParams): LineageEntry {
    const db = getDatabase();
    const result = db.prepare(`
      INSERT INTO ai_inference_lineage
        (task_id, snapshot_id, recommendation_id, routing_mode,
         route_path_json, brains_used_json, final_brain,
         escalated, escalation_reason, outbound_approval_uuid, desens_state,
         total_latency_ms, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
    `).run(
      params.task_id,
      params.snapshot_id ?? null,
      params.recommendation_id ?? null,
      params.routing_mode,
      JSON.stringify(params.route_path),
      JSON.stringify(params.brains_used),
      params.final_brain ?? null,
      params.escalated ? 1 : 0,
      params.escalation_reason ?? null,
      params.outbound_approval_uuid ?? null,
      params.desens_state ?? null,
      params.total_latency_ms ?? null,
    );
    return db.prepare(
      'SELECT * FROM ai_inference_lineage WHERE id=?'
    ).get(result.lastInsertRowid) as LineageEntry;
  }

  /**
   * 按任务 ID 查询该任务的所有推理血缘记录（降序）。
   */
  getByTask(taskId: number): LineageEntry[] {
    const db = getDatabase();
    return db.prepare(
      'SELECT * FROM ai_inference_lineage WHERE task_id=? ORDER BY created_at DESC'
    ).all(taskId) as LineageEntry[];
  }

  /**
   * 按 snapshot_id 查询（一次分析一条 snapshot，lineage 可能有多条——本地 + 云端）。
   */
  getBySnapshot(snapshotId: string): LineageEntry[] {
    const db = getDatabase();
    return db.prepare(
      'SELECT * FROM ai_inference_lineage WHERE snapshot_id=? ORDER BY created_at ASC'
    ).all(snapshotId) as LineageEntry[];
  }

  /**
   * 按 recommendation_id 查询（追溯某条建议是哪条链路产出的）。
   */
  getByRecommendation(recommendationId: number): LineageEntry | null {
    const db = getDatabase();
    return db.prepare(
      'SELECT * FROM ai_inference_lineage WHERE recommendation_id=? ORDER BY created_at DESC LIMIT 1'
    ).get(recommendationId) as LineageEntry | null;
  }

  /**
   * 统计各路由模式的使用次数（供 UI 路由统计卡展示）。
   */
  getModeStats(): Array<{ routing_mode: string; count: number; escalated_count: number }> {
    const db = getDatabase();
    return db.prepare(`
      SELECT routing_mode,
             COUNT(*) as count,
             SUM(escalated) as escalated_count
      FROM ai_inference_lineage
      GROUP BY routing_mode
      ORDER BY count DESC
    `).all() as Array<{ routing_mode: string; count: number; escalated_count: number }>;
  }
}

export const aiInferenceLineageRepository = new AIInferenceLineageRepository();
