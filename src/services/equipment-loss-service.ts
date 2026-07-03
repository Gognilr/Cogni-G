/**
 * V4.0 C5 设备健康经济损失诊断。
 *
 * 口径：只在本地把“当前任务值相对基线/设定值的退化偏移”折算为每日经济损失。
 * 缺少节点、测点、基线或经济系数时返回 null，不臆造损失。
 */
import { getDatabase } from '../main/database';
import { getRunLengthDays } from './equipment-health';

export interface LossEstimate {
  node_code: string;
  degradationKind: string;
  dailyLossCny: number | null;
  basis: string[];
  confidence: number | null;
}

interface NodeRow {
  node_id: string;
  node_code: string | null;
  display_name: string | null;
  node_type: string | null;
  equipment_class: string | null;
  health_baseline_at: string | null;
  process_code: string | null;
}

interface MetricRow {
  field_code: string;
  field_name: string | null;
  unit: string | null;
  standard_field_type: string | null;
  safe_range_min: number | null;
  safe_range_max: number | null;
  actual_value: number | null;
  current_value: number | null;
  setpoint_value: number | null;
  average_value: number | null;
  value_t_minus_1: number | null;
  sampled_at: string | null;
  coeff_value: number | null;
  coeff_currency: string | null;
  item_code: string | null;
  item_type: string | null;
  unit_price: number | null;
}

interface TaskRow {
  id: number;
  process_code: string | null;
  task_code: string | null;
}

export class EquipmentLossService {
  estimateForNode(taskId: number, nodeId: string): LossEstimate {
    const tid = parseInt(String(taskId), 10);
    if (!isFinite(tid)) throw new Error('taskId 不合法');
    const nid = (typeof nodeId === 'string') ? nodeId.trim() : '';
    if (!nid) throw new Error('nodeId 不能为空');

    const db = getDatabase();
    const node = db.prepare(`
      SELECT node_id, node_code, display_name, node_type, equipment_class, health_baseline_at, process_code
        FROM cp_graph_nodes
       WHERE node_id = ? AND is_active = 1
    `).get(nid) as NodeRow | undefined;

    const basis: string[] = ['本结果为设备退化代理量折算的本地估算，不替代维修/财务正式结论'];
    if (!node) {
      return { node_code: nid, degradationKind: '数据不足', dailyLossCny: null, basis: [...basis, '节点不存在或已停用'], confidence: null };
    }

    const metrics = this.readNodeMetrics(tid, nid);
    const nodeCode = node.node_code || node.display_name || node.node_id;
    if (metrics.length === 0) {
      return { node_code: nodeCode, degradationKind: '数据不足', dailyLossCny: null, basis: [...basis, '节点未绑定可用于当前任务的测点'], confidence: null };
    }

    const sampledAt = this.firstString(...metrics.map((m) => m.sampled_at));
    const runDays = getRunLengthDays(node.health_baseline_at, sampledAt);
    if (runDays !== null) basis.push(`设备健康基准已运行 ${runDays} 天`);
    else basis.push('缺少健康基准或采样时间，运行天数不参与置信判断');

    const lineResults = metrics.map((m) => this.estimateMetricLoss(m, node));
    const measurable = lineResults.filter((r) => r.loss !== null && r.loss > 0);
    if (measurable.length === 0) {
      const reasons = lineResults.flatMap((r) => r.basis);
      return {
        node_code: nodeCode,
        degradationKind: '数据不足',
        dailyLossCny: null,
        basis: [...basis, ...reasons.slice(0, 8)],
        confidence: null,
      };
    }

    const total = this.roundMoney(measurable.reduce((sum, r) => sum + (r.loss || 0), 0));
    const top = measurable.sort((a, b) => (b.loss || 0) - (a.loss || 0))[0];
    return {
      node_code: nodeCode,
      degradationKind: top.kind,
      dailyLossCny: total,
      basis: [...basis, ...measurable.flatMap((r) => r.basis).slice(0, 8)],
      confidence: null,
    };
  }

  estimateForTask(taskId: number): LossEstimate[] {
    const tid = parseInt(String(taskId), 10);
    if (!isFinite(tid)) throw new Error('taskId 不合法');
    const db = getDatabase();
    const task = db.prepare('SELECT id, task_code, process_code FROM analysis_tasks WHERE id = ?').get(tid) as TaskRow | undefined;
    if (!task) return [];

    const nodes = task.process_code
      ? db.prepare(`
          SELECT DISTINCT n.node_id
            FROM cp_graph_nodes n
            JOIN cp_graph_node_metrics m ON m.node_id = n.node_id
            JOIN task_process_metric_values v ON v.field_code = m.field_code AND v.task_id = ?
           WHERE n.is_active = 1 AND n.process_code = ?
        ORDER BY n.node_code, n.display_name, n.node_id
        `).all(tid, task.process_code) as Array<{ node_id: string }>
      : db.prepare(`
          SELECT DISTINCT n.node_id
            FROM cp_graph_nodes n
            JOIN cp_graph_node_metrics m ON m.node_id = n.node_id
            JOIN task_process_metric_values v ON v.field_code = m.field_code AND v.task_id = ?
           WHERE n.is_active = 1
        ORDER BY n.node_code, n.display_name, n.node_id
        `).all(tid) as Array<{ node_id: string }>;

    return nodes.map((n) => this.estimateForNode(tid, n.node_id));
  }

  private readNodeMetrics(taskId: number, nodeId: string): MetricRow[] {
    const db = getDatabase();
    return db.prepare(`
      SELECT m.field_code,
             COALESCE(fd.field_name, v.field_name, m.field_code) AS field_name,
             COALESCE(v.unit, fd.unit) AS unit,
             fd.standard_field_type,
             fd.safe_range_min,
             fd.safe_range_max,
             v.actual_value,
             v.current_value,
             v.setpoint_value,
             v.average_value,
             v.value_t_minus_1,
             v.sampled_at,
             fe.value AS coeff_value,
             fe.currency AS coeff_currency,
             efl.item_code,
             ei.item_type,
             ep.unit_price
        FROM cp_graph_node_metrics m
   LEFT JOIN field_dictionary fd ON fd.field_code = m.field_code
   LEFT JOIN task_process_metric_values v ON v.field_code = m.field_code AND v.task_id = ?
   LEFT JOIN field_economics fe ON fe.field_code = m.field_code
   LEFT JOIN econ_field_links efl ON efl.field_code = m.field_code
   LEFT JOIN econ_items ei ON ei.item_code = efl.item_code
   LEFT JOIN econ_price_books eb ON eb.is_active = 1
   LEFT JOIN econ_prices ep ON ep.book_id = eb.id AND ep.item_code = efl.item_code
       WHERE m.node_id = ?
         AND (v.actual_value IS NOT NULL OR v.current_value IS NOT NULL)
    ORDER BY m.sort_order, m.field_code
    `).all(taskId, nodeId) as MetricRow[];
  }

  private estimateMetricLoss(metric: MetricRow, node: NodeRow): { loss: number | null; kind: string; basis: string[] } {
    const basis: string[] = [];
    const current = this.firstNumber(metric.actual_value, metric.current_value);
    const baseline = this.firstNumber(metric.setpoint_value, metric.average_value, metric.value_t_minus_1, this.safeMidpoint(metric));
    const label = metric.field_name || metric.field_code;
    const kind = this.classifyDegradation(metric, node);

    if (current === null) basis.push(`${label} 缺少当前值`);
    if (baseline === null) basis.push(`${label} 缺少设定值/历史值/安全区间中点基线`);
    if (current === null || baseline === null) return { loss: null, kind, basis };

    const delta = current - baseline;
    if (Math.abs(delta) < 1e-9) {
      return { loss: null, kind, basis: [`${label} 当前值未偏离基线`] };
    }

    let loss: number | null = null;
    const dailyFactor = this.dailyFactor(metric);
    if (metric.coeff_value !== null && metric.coeff_value !== undefined) {
      const impact = delta * metric.coeff_value * dailyFactor;
      loss = impact < 0 ? this.roundMoney(-impact) : null;
      basis.push(`${label}: Δ=${this.roundQty(delta)} × 边际系数=${metric.coeff_value} × 日折算=${dailyFactor}`);
    } else if (metric.item_type === 'energy' && metric.unit_price !== null && metric.unit_price !== undefined && delta > 0) {
      loss = this.roundMoney(delta * metric.unit_price * dailyFactor);
      basis.push(`${label}: 能耗增量=${this.roundQty(delta)} × 单价=${metric.unit_price} × 日折算=${dailyFactor}`);
    } else {
      basis.push(`${label} 未配置 field_economics 系数，且无法匹配激活账套能耗价格`);
    }

    if (loss !== null && loss <= 0) loss = null;
    if (loss === null && basis.length === 0) basis.push(`${label} 偏移方向未形成经济损失`);
    return { loss, kind, basis };
  }

  private classifyDegradation(metric: MetricRow, node: NodeRow): string {
    const text = `${metric.field_code} ${metric.field_name || ''} ${metric.standard_field_type || ''} ${metric.unit || ''}`.toLowerCase();
    const klass = `${node.equipment_class || ''} ${node.node_type || ''}`.toLowerCase();
    if (/energy|power|electric|steam|fuel|kwh|kw|能耗|电耗|蒸汽|燃料|功率/.test(text)) return '能耗上升';
    if (/yield|recovery|conversion|收率|转化率|回收率/.test(text)) return '收率下降';
    if (/efficiency|效率/.test(text)) return '效率下降';
    if (/heat|exchanger|cooling|换热|冷却/.test(klass + ' ' + text)) return '结垢/换热效率下降';
    if (/catalyst|reactor|催化|反应/.test(klass + ' ' + text)) return '催化剂失活代理';
    return '健康偏移';
  }

  private dailyFactor(metric: MetricRow): number {
    const unit = `${metric.unit || ''}`.toLowerCase();
    const type = `${metric.standard_field_type || ''}`.toLowerCase();
    if (/\/h|h-1|h\^-1|每小时|kw\b|kwh\/h/.test(unit) || /power|rate|flow/.test(type)) return 24;
    return 1;
  }

  private safeMidpoint(metric: MetricRow): number | null {
    const lo = this.firstNumber(metric.safe_range_min);
    const hi = this.firstNumber(metric.safe_range_max);
    if (lo !== null && hi !== null) return (lo + hi) / 2;
    return null;
  }

  private firstNumber(...values: unknown[]): number | null {
    for (const value of values) {
      if (value === undefined || value === null || value === '') continue;
      const n = parseFloat(String(value));
      if (isFinite(n)) return n;
    }
    return null;
  }

  private firstString(...values: unknown[]): string | null {
    for (const value of values) {
      if (typeof value === 'string' && value.trim()) return value.trim();
    }
    return null;
  }

  private roundMoney(v: number): number {
    return Math.round(v * 100) / 100;
  }

  private roundQty(v: number): number {
    return Math.round(v * 10000) / 10000;
  }
}

export const equipmentLossService = new EquipmentLossService();
