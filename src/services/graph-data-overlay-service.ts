/** E5a read-only graph data overlay. Never substitutes design flow or guessed values. */
import { getDatabase } from '../main/database';

type Values = Record<string, number>;
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
function valuesForTask(taskId: number): Values {
  const rows = getDatabase().prepare(`SELECT field_code,actual_value AS value FROM task_process_metric_values WHERE task_id=? AND actual_value IS NOT NULL
    UNION ALL SELECT field_code,value_number AS value FROM task_raw_material_metric_values WHERE task_id=? AND value_number IS NOT NULL
    UNION ALL SELECT field_code,actual_value_number AS value FROM task_product_result_values WHERE task_id=? AND actual_value_number IS NOT NULL
    UNION ALL SELECT result_code AS field_code,current_value_number AS value FROM task_stage_result_values WHERE task_id=? AND current_value_number IS NOT NULL`).all(taskId, taskId, taskId, taskId) as Array<{ field_code: string; value: unknown }>;
  const out: Values = {}; rows.forEach(r => { const v = Number(r.value); if (r.field_code && Number.isFinite(v) && out[r.field_code] == null) out[r.field_code] = v; }); return out;
}
function mean(a: number[]): number | null { return a.length ? a.reduce((s, v) => s + v, 0) / a.length : null; }
function reconciliationAdjustments(batchId: string): Values {
  const row = getDatabase().prepare(`SELECT rr.adjusted_values_json FROM reconciliation_runs rr
    JOIN reconciliation_models rm ON rm.id=rr.model_id WHERE rr.batch_id=? ORDER BY rr.created_at DESC LIMIT 1`).get(batchId) as { adjusted_values_json: string | null } | undefined;
  if (!row?.adjusted_values_json) return {};
  try { const p = JSON.parse(row.adjusted_values_json) as { labels?: unknown; raw_values?: unknown; reconciled_values?: unknown; adjustments?: unknown };
    if (!Array.isArray(p.labels)) return {}; const raw = Array.isArray(p.raw_values) ? p.raw_values : []; const reconciled = Array.isArray(p.reconciled_values) ? p.reconciled_values : []; const adjustments = Array.isArray(p.adjustments) ? p.adjustments : [];
    const out: Values = {}; p.labels.forEach((label, i) => { const code = typeof label === 'string' ? label : ''; const direct = Number(adjustments[i]); const fallback = Number(reconciled[i]) - Number(raw[i]); const v = Number.isFinite(direct) ? direct : fallback; if (code && Number.isFinite(v)) out[code] = v; }); return out;
  } catch { return {}; }
}

export class GraphDataOverlayService {
  get(batchId: string) {
    const db = getDatabase(); const batch = db.prepare('SELECT id,process_code,batch_no,data_quality_grade,status FROM production_batches WHERE id=?').get(batchId) as any;
    if (!batch) return { available: false, reason: 'BATCH_NOT_FOUND', declaration: '未找到指定生产批次，未叠加任何数据。' };
    const task = db.prepare(`SELECT id FROM analysis_tasks WHERE production_batch_id=? AND process_code=? ORDER BY updated_at DESC,id DESC LIMIT 1`).get(batchId, batch.process_code) as { id: number } | undefined;
    if (!task) return { available: false, reason: 'BATCH_TASK_VALUES_UNAVAILABLE', batch, declaration: '该批次尚未关联含实测指标的任务，未叠加任何数据。' };
    const actual = valuesForTask(task.id);
    const golden = db.prepare(`SELECT gb.task_id FROM golden_batches gb JOIN analysis_tasks t ON t.id=gb.task_id WHERE gb.is_active=1 AND t.process_code=? AND gb.task_id<>? ORDER BY gb.pinned_at DESC LIMIT 1`).get(batch.process_code, task.id) as { task_id: number } | undefined;
    const goldenValues = golden ? valuesForTask(golden.task_id) : {}; const adjustments = reconciliationAdjustments(batchId);
    const nodes = db.prepare(`SELECT n.node_id,n.display_name, GROUP_CONCAT(m.field_code) AS field_codes, GROUP_CONCAT(COALESCE(d.variable_role,'')) AS roles
      FROM cp_graph_nodes n LEFT JOIN cp_graph_node_metrics m ON m.node_id=n.node_id LEFT JOIN field_dictionary d ON d.field_code=m.field_code
      WHERE n.is_active=1 AND (n.process_code=? OR n.process_code IS NULL) GROUP BY n.node_id,n.display_name`).all(batch.process_code) as Array<any>;
    // 边没有 process_code 列，工艺归属经端点节点推导；NULL process_code 遗留节点的边暂与节点查询同口径（§九-4 待 I1 数据裁定）
    const edges = db.prepare(`SELECT e.edge_id,e.linked_flow_field_code FROM cp_graph_edges e
      WHERE e.is_active=1
        AND EXISTS (SELECT 1 FROM cp_graph_nodes nf WHERE nf.node_id=e.from_node AND nf.is_active=1 AND (nf.process_code=? OR nf.process_code IS NULL))
        AND EXISTS (SELECT 1 FROM cp_graph_nodes nt WHERE nt.node_id=e.to_node AND nt.is_active=1 AND (nt.process_code=? OR nt.process_code IS NULL))`).all(batch.process_code, batch.process_code) as Array<{ edge_id: string; linked_flow_field_code: string | null }>;
    return { available: true, batch: { id: batch.id, batch_no: batch.batch_no, process_code: batch.process_code, quality_grade: batch.data_quality_grade, status: batch.status },
      golden_available: !!golden, reconciliation_available: Object.keys(adjustments).length > 0,
      nodes: nodes.map(n => { const codes = String(n.field_codes || '').split(',').filter(Boolean); const measured = codes.map(c => actual[c]).filter(finite); const gold = codes.map(c => goldenValues[c]).filter(finite); const a = mean(measured), g = mean(gold); return { node_id:n.node_id, measured_mean:a, golden_mean:g, relative_deviation:a != null && g != null && Math.abs(g)>1e-12 ? (a-g)/Math.abs(g) : null, roles:[...new Set(String(n.roles || '').split(',').filter(r => r==='MV'||r==='CV'||r==='QV'))], measured_field_count:measured.length }; }),
      edges: edges.map(e => ({ edge_id:e.edge_id, flow_field_code:e.linked_flow_field_code, flow_value:e.linked_flow_field_code ? actual[e.linked_flow_field_code] ?? null : null, reconciliation_adjustment:e.linked_flow_field_code ? adjustments[e.linked_flow_field_code] ?? null : null })),
      declaration: '节点均值、流量和协调调整量均只取当前批次真实实测/协调运行；没有绑定字段或运行证据时返回不可用，不使用设计流量或推测值。' };
  }
}
export const graphDataOverlayService = new GraphDataOverlayService();
