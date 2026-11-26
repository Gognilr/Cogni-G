import type Database from 'better-sqlite3';

interface MappingSample {
  task_id: number;
  production_batch_id: string | null;
  external_call_id: number | null;
  original_field_code: string;
  desensitized_value: string;
  strategy_type: string;
  created_at: string;
}

interface EvidenceEvent {
  taskId: number;
  batchId: string | null;
  values: Map<string, { strategy: string; value: string | number }>;
}

/** 按同工艺、同字段脱敏表示做保守的等价类统计，整个生产批次最多贡献一次。 */
export function assessReidentification(db: Database.Database, taskId: number) {
  const rows = db.prepare(`
    SELECT m.task_id, t.production_batch_id, m.external_call_id, m.original_field_code,
           m.desensitized_value, m.strategy_type, m.created_at
    FROM analysis_tasks t JOIN task_field_mappings m ON m.task_id = t.id
    WHERE t.process_code = (SELECT process_code FROM analysis_tasks WHERE id=?)
      AND m.strategy_type NOT IN ('P0_BLOCK', 'FIELD_ALIAS')
      AND m.original_field_code IS NOT NULL AND m.original_field_code <> ''
      AND m.desensitized_value IS NOT NULL AND m.desensitized_value <> ''
    ORDER BY m.id DESC
  `).iterate(taskId) as Iterable<MappingSample>;
  const events = new Map<string, EvidenceEvent>();
  let firstTime = Infinity;
  let lastTime = -Infinity;
  for (const row of rows) {
    // 早期记录未带调用编号。同一任务的这一组记录只贡献一个留存快照。
    const eventKey = row.task_id + '/' + (row.external_call_id ?? 'local');
    let event = events.get(eventKey);
    if (!event) {
      event = { taskId: row.task_id, batchId: row.production_batch_id, values: new Map() };
      events.set(eventKey, event);
      const timestamp = Date.parse(row.created_at);
      if (Number.isFinite(timestamp)) {
        firstTime = Math.min(firstTime, timestamp);
        lastTime = Math.max(lastTime, timestamp);
      }
    }
    if (!event.values.has(row.original_field_code)) {
      const text = row.desensitized_value.trim();
      const numeric = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text) ? parseFloat(text) : NaN;
      event.values.set(row.original_field_code, { strategy: row.strategy_type, value: Number.isFinite(numeric) ? numeric : text });
    }
  }
  const newestByBatch = new Map<string, EvidenceEvent>();
  let target: EvidenceEvent | undefined;
  let boundEventCount = 0;
  for (const event of events.values()) {
    if (!target && event.taskId === taskId) target = event;
    if (!event.batchId) continue;
    boundEventCount++;
    if (!newestByBatch.has(event.batchId)) newestByBatch.set(event.batchId, event);
  }
  if (target?.batchId) newestByBatch.set(target.batchId, target);
  const targetValues = [...(target?.values.entries() ?? [])];
  const comparable = target?.batchId ? [...newestByBatch.values()]
    .filter(event => targetValues.every(([field, sample]) => event.values.get(field)?.strategy === sample.strategy)) : [];
  const available = comparable.length >= 2 && targetValues.length > 0;
  const k = available ? comparable.filter(event => targetValues.every(([field, sample]) => event.values.get(field)?.value === sample.value)).length : 0;
  const vulnerable = k === 1 ? targetValues.filter(([field, sample]) =>
    comparable.filter(event => event.values.get(field)?.value === sample.value).length === 1).map(([field]) => field) : [];
  return {
    available,
    k,
    vulnerable_fields: vulnerable,
    total_fields: targetValues.length,
    evidence_event_count: events.size,
    independent_batch_count: newestByBatch.size,
    duplicate_event_count: boundEventCount - newestByBatch.size,
    time_span_days: Number.isFinite(firstTime) ? Math.round((lastTime - firstTime) / 86_400) / 1000 : 0,
    comparable_batch_count: comparable.length,
  };
}

export function summarizeReidentificationRisk(evidence: ReturnType<typeof assessReidentification>) {
  const { available, k, total_fields, comparable_batch_count, evidence_event_count,
    independent_batch_count, duplicate_event_count, time_span_days } = evidence;
  return {
    available,
    risk_score: available ? Math.max(0, (5 - k) / 5) : 1,
    risk_level: k >= 5 ? 'low' : k >= 2 ? 'medium' : 'high',
    quasi_id_count: total_fields,
    k_anonymity_estimate: k,
    evidence_event_count,
    independent_batch_count,
    duplicate_event_count,
    time_span_days,
    explanation: available
      ? '使用同工艺的 ' + comparable_batch_count + ' 个独立可比批次，比较 ' + total_fields + ' 个字段的已留存脱敏值组合。'
      : '当前任务缺少可比批次、有效的脱敏字段或批次归属，无法评估。',
  };
}
