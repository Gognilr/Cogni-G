import { parentPort } from 'worker_threads';
import Database from 'better-sqlite3';

type ReadOperation = 'historicalParamStats' | 'kAnonymity' | 'historianWindowBuckets';

interface ReadRequest {
  id: number;
  operation: ReadOperation;
  dbPath: string;
  payload: { fieldCode?: string; taskId?: number; start?: string; end?: string; bucketCount?: number };
}

interface ReadResponse {
  id: number;
  result?: unknown;
  error?: { message: string; code?: string };
}

function historicalParamStats(
  db: Database.Database,
  fieldCode: string,
): { mean: number; std: number; min: number; max: number; count: number } | null {
  const rows = db.prepare(`
    SELECT actual_value
    FROM task_process_metric_values
    WHERE field_code = ?
      AND actual_value IS NOT NULL
      AND task_id IN (SELECT id FROM analysis_tasks WHERE task_status = 'archived' AND task_type <> 'scale_up_deduction')
  `).all(fieldCode) as { actual_value: number }[];
  if (rows.length === 0) return null;

  // 保持 processRepository 既有总体标准差（除以 N）和 JS Number 归约语义。
  const values = rows.map(row => row.actual_value);
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const variance = values.reduce((sum, value) => sum + Math.pow(value - mean, 2), 0) / values.length;
  let min = values[0];
  let max = values[0];
  for (const value of values) {
    if (value < min) min = value;
    if (value > max) max = value;
  }
  return {
    mean,
    std: Math.sqrt(variance),
    min,
    max,
    count: values.length,
  };
}

function kAnonymity(
  db: Database.Database,
  taskId: number,
): { k: number; vulnerable_fields: string[]; total_fields: number } {
  const mappings = db.prepare(`
    SELECT strategy_type, desensitized_value, original_field_code
    FROM task_field_mappings
    WHERE task_id = ?
    ORDER BY created_at DESC
  `).all(taskId) as Array<{
    strategy_type: string;
    desensitized_value: string;
    original_field_code: string;
  }>;
  if (mappings.length === 0) return { k: 0, vulnerable_fields: [], total_fields: 0 };

  const valueCounts = new Map<string, string[]>();
  for (const mapping of mappings) {
    const key = `${mapping.strategy_type}:${mapping.desensitized_value}`;
    const fields = valueCounts.get(key) ?? [];
    fields.push(mapping.original_field_code);
    valueCounts.set(key, fields);
  }

  let minK = Infinity;
  const vulnerable: string[] = [];
  for (const fields of valueCounts.values()) {
    minK = Math.min(minK, fields.length);
    if (fields.length === 1) vulnerable.push(...fields);
  }
  return {
    k: minK === Infinity ? 0 : minK,
    vulnerable_fields: [...new Set(vulnerable)],
    total_fields: mappings.length,
  };
}

function historianWindowBuckets(
  db: Database.Database,
  taskId: number,
  fieldCode: string,
  start: string,
  end: string,
  bucketCount: number,
): { total_count: number; bucket_count: number; buckets: Array<{ bucket: number; start: string; end: string; n: number; min: number; max: number; first: number; last: number }> } {
  const startMs = Date.parse(start);
  const endMs = Date.parse(end);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) throw new Error('start/end 时间窗无效');
  if (!Number.isInteger(bucketCount) || bucketCount <= 0 || bucketCount > 4096) throw new Error('bucketCount 必须为 1–4096');
  const width = (endMs - startMs) / bucketCount;
  const buckets = Array.from({ length: bucketCount }, (_, bucket) => ({
    bucket,
    start: new Date(startMs + bucket * width).toISOString(),
    end: new Date(bucket === bucketCount - 1 ? endMs : startMs + (bucket + 1) * width).toISOString(),
    n: 0,
    min: Infinity,
    max: -Infinity,
    first: 0,
    last: 0,
  }));
  const query = db.prepare(`
    SELECT sampled_at, actual_value
    FROM task_process_metric_values
    WHERE task_id=? AND field_code=? AND sampled_at>=? AND sampled_at<=? AND actual_value IS NOT NULL
    ORDER BY sampled_at ASC, id ASC
  `);
  let total = 0;
  for (const row of query.iterate(taskId, fieldCode, start, end) as Iterable<{ sampled_at: string; actual_value: number }>) {
    const timestamp = Date.parse(row.sampled_at);
    if (!Number.isFinite(timestamp) || !Number.isFinite(row.actual_value)) continue;
    const index = Math.min(bucketCount - 1, Math.max(0, Math.floor((timestamp - startMs) / width)));
    const bucket = buckets[index];
    if (bucket.n === 0) bucket.first = row.actual_value;
    bucket.last = row.actual_value;
    bucket.n += 1;
    bucket.min = Math.min(bucket.min, row.actual_value);
    bucket.max = Math.max(bucket.max, row.actual_value);
    total += 1;
  }
  return {
    total_count: total,
    bucket_count: bucketCount,
    buckets: buckets.filter(bucket => bucket.n > 0).map(bucket => ({ ...bucket, min: bucket.min, max: bucket.max })),
  };
}

function execute(request: ReadRequest): unknown {
  const db = new Database(request.dbPath, { readonly: true, fileMustExist: true });
  db.pragma('query_only = ON');
  db.pragma('busy_timeout = 5000');
  try {
    // WAL 下显式只读事务固定本次查询快照；不共享主线程连接，也不改变写事务。
    db.exec('BEGIN');
    try {
      let result: unknown;
      if (request.operation === 'historicalParamStats') {
        if (typeof request.payload.fieldCode !== 'string' || request.payload.fieldCode.length === 0) {
          throw new Error('fieldCode 不能为空');
        }
        result = historicalParamStats(db, request.payload.fieldCode);
      } else if (request.operation === 'kAnonymity') {
        if (!Number.isInteger(request.payload.taskId) || (request.payload.taskId ?? 0) <= 0) {
          throw new Error('taskId 必须是正整数');
        }
        result = kAnonymity(db, request.payload.taskId!);
      } else {
        if (!Number.isInteger(request.payload.taskId) || (request.payload.taskId ?? 0) <= 0) throw new Error('taskId 必须是正整数');
        if (typeof request.payload.fieldCode !== 'string' || request.payload.fieldCode.length === 0) throw new Error('fieldCode 不能为空');
        if (typeof request.payload.start !== 'string' || typeof request.payload.end !== 'string') throw new Error('start/end 不能为空');
        result = historianWindowBuckets(db, request.payload.taskId!, request.payload.fieldCode, request.payload.start, request.payload.end, request.payload.bucketCount ?? 0);
      }
      db.exec('COMMIT');
      return result;
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* 只读事务回滚失败不覆盖原错误 */ }
      throw error;
    }
  } finally {
    db.close();
  }
}

if (!parentPort) throw new Error('db-read-worker 必须由 worker_threads 启动');

parentPort.on('message', (request: ReadRequest) => {
  let response: ReadResponse;
  try {
    response = { id: request.id, result: execute(request) };
  } catch (error) {
    const err = error as NodeJS.ErrnoException;
    response = { id: request.id, error: { message: err.message || String(error), code: err.code } };
  }
  parentPort!.postMessage(response);
});
