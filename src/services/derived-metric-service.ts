import type Database from 'better-sqlite3';

export interface TrainingSentinelBatch {
  second: string;
  count: number;
  creator: string;
  taskIds: number[];
  production_batch_id: string | null;
  anomaly_code: 'MISSING_PRODUCTION_BATCH' | 'MISSING_SOURCE_LINEAGE' | 'DUPLICATE_BATCH_TASKS';
}

export interface TrainingSentinelReport {
  suspiciousBatches: TrainingSentinelBatch[];
  totalTasks: number;
  independentBatchCount: number;
  sourceSummary: Array<{ source_kind: string; task_count: number; independent_batch_count: number }>;
}

type SentinelRow = {
  original_task_id: number;
  creator_name: string | null;
  task_source: string | null;
  production_batch_id: string | null;
  lineage_count: number;
};

/**
 * 训练哨兵只报告可复核的来源/批次异常。旧实现按 task_created_at 秒级聚类，
 * 会把同秒操作误称为“生产批次”；这里改用 production_batch_id 和消费血缘事实。
 */
export function deriveTrainingSentinelReport(db: Database.Database): TrainingSentinelReport {
  const rows = db.prepare(`
    SELECT
      ar.original_task_id,
      ar.creator_name,
      t.task_source,
      t.production_batch_id,
      COALESCE(usage.lineage_count, 0) AS lineage_count
    FROM analysis_tasks_archive ar
    LEFT JOIN analysis_tasks t ON t.id = ar.original_task_id
    LEFT JOIN (
      SELECT consumer_id, COUNT(DISTINCT lineage_id) AS lineage_count
      FROM data_usage_links
      WHERE consumer_type = 'task'
      GROUP BY consumer_id
    ) usage ON usage.consumer_id = CAST(ar.original_task_id AS TEXT)
    WHERE NOT EXISTS (
      SELECT 1 FROM analysis_tasks trashed
      WHERE trashed.id = ar.original_task_id AND trashed.is_archived = 1
    )
      AND ar.task_type <> 'scale_up_deduction'
    ORDER BY ar.original_task_id
  `).all() as SentinelRow[];

  const byBatch = new Map<string, SentinelRow[]>();
  for (const row of rows) {
    if (!row.production_batch_id) continue;
    const group = byBatch.get(row.production_batch_id) || [];
    group.push(row);
    byBatch.set(row.production_batch_id, group);
  }

  const suspiciousBatches: TrainingSentinelBatch[] = [];
  const assigned = new Set<number>();
  const appendGroup = (
    anomalyCode: TrainingSentinelBatch['anomaly_code'],
    label: string,
    group: SentinelRow[],
    productionBatchId: string | null,
  ) => {
    const available = group.filter(row => !assigned.has(row.original_task_id));
    if (!available.length) return;
    available.forEach(row => assigned.add(row.original_task_id));
    suspiciousBatches.push({
      second: label,
      count: available.length,
      creator: available.map(row => row.creator_name || '').find(Boolean) || '',
      taskIds: available.map(row => row.original_task_id),
      production_batch_id: productionBatchId,
      anomaly_code: anomalyCode,
    });
  };

  appendGroup(
    'MISSING_PRODUCTION_BATCH',
    '未绑定真实生产批次',
    rows.filter(row => !row.production_batch_id),
    null,
  );
  appendGroup(
    'MISSING_SOURCE_LINEAGE',
    '已绑定批次但缺少来源消费血缘',
    rows.filter(row => Boolean(row.production_batch_id) && row.lineage_count <= 0),
    null,
  );
  for (const [batchId, group] of byBatch) {
    if (group.length > 1) {
      appendGroup('DUPLICATE_BATCH_TASKS', `生产批次 ${batchId} 被重复归档`, group, batchId);
    }
  }

  const bySource = new Map<string, { tasks: number; batches: Set<string> }>();
  for (const row of rows) {
    const source = row.task_source || 'UNKNOWN';
    const summary = bySource.get(source) || { tasks: 0, batches: new Set<string>() };
    summary.tasks++;
    if (row.production_batch_id) summary.batches.add(row.production_batch_id);
    bySource.set(source, summary);
  }

  return {
    suspiciousBatches,
    totalTasks: rows.length,
    independentBatchCount: new Set(rows.map(row => row.production_batch_id).filter(Boolean)).size,
    sourceSummary: [...bySource.entries()].map(([source_kind, summary]) => ({
      source_kind,
      task_count: summary.tasks,
      independent_batch_count: summary.batches.size,
    })),
  };
}

export interface DagEvidenceSummary {
  raw_event_count: number;
  effective_event_count: number;
  duplicate_event_count: number;
  independent_batch_count: number;
  variable_count: number;
  time_span_days: number;
}

type DagEventRow = {
  task_id: number;
  production_batch_id: string | null;
  rejection_tags_json: string;
  event_time: string | null;
};

function daySpan(values: Array<string | null>): number {
  const times = values
    .map(value => value ? Date.parse(value) : NaN)
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  if (times.length < 2) return 0;
  return Number(((times[times.length - 1] - times[0]) / 86_400_000).toFixed(3));
}

/** DAG 只消费去重后的结构化驳回/因果证据事件，不读取 historian 原始点数。 */
export function deriveDagEvidenceSummary(
  db: Database.Database,
  processCode?: string | null,
): DagEvidenceSummary {
  const rows = db.prepare(`
    SELECT
      r.task_id,
      t.production_batch_id,
      r.rejection_tags_json,
      COALESCE(r.updated_at, r.created_at, t.updated_at, t.created_at) AS event_time
    FROM recommendations r
    INNER JOIN analysis_tasks t ON t.id = r.task_id
    WHERE r.rejection_tags_json IS NOT NULL
      AND r.rejection_tags_json != ''
      AND r.rejection_tags_json != '[]'
      AND t.task_type <> 'scale_up_deduction'
      AND (? IS NULL OR t.process_code = ?)
    ORDER BY COALESCE(r.updated_at, r.created_at, t.updated_at, t.created_at) DESC, r.id DESC
  `).all(processCode || null, processCode || null) as DagEventRow[];

  const seen = new Set<string>();
  const effective: DagEventRow[] = [];
  const variables = new Set<string>();
  for (const row of rows) {
    const evidenceOwner = row.production_batch_id
      ? `batch:${row.production_batch_id}`
      : `legacy-task:${row.task_id}`;
    const eventKey = `${evidenceOwner}\u0000${row.rejection_tags_json}`;
    if (seen.has(eventKey)) continue;
    seen.add(eventKey);
    effective.push(row);
    try {
      const parsed = JSON.parse(row.rejection_tags_json);
      if (Array.isArray(parsed)) {
        parsed.forEach(value => {
          const text = String(value || '').trim();
          if (text) variables.add(text);
        });
      }
    } catch {
      variables.add(row.rejection_tags_json);
    }
  }

  return {
    raw_event_count: rows.length,
    effective_event_count: effective.length,
    duplicate_event_count: rows.length - effective.length,
    independent_batch_count: new Set(
      effective.map(row => row.production_batch_id).filter(Boolean),
    ).size,
    variable_count: variables.size,
    time_span_days: daySpan(effective.map(row => row.event_time)),
  };
}
