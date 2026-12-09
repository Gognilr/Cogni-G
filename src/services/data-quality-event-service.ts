/**
 * R30：`data_quality_events` 的处理（resolve）唯一实现。
 *
 * 背景：`resolved` / `resolved_by` / `resolved_at` 三列自 v46 建表起**全仓库没有任何
 * 写入点**（唯一的 UPDATE 只改 `batch_id`），于是「未解决质量例外」永远等于全部例外——
 * 机制建好了，从未被行使过一次。
 *
 * 两个调用入口共用这一份实现，避免同一张表出现两套写语义：
 *   · `batchLineage:resolveQualityEvents` —— 批次卡上的处理，鉴权按生产批次 write 作用域，
 *     并通过 `scopeBatchId` 限定只能处理已绑定到该批次的例外；
 *   · `dataQuality:resolveEvents`         —— 数据质量域的处理，覆盖按导入回执/字段序列
 *     产生、没有批次绑定的例外（三年语料里 99% 属于这一类），鉴权按管理员 + 能力令牌。
 *
 * 处理说明不进本表（没有对应列，也不为此加列），由调用方写进审计明细。
 */
import type Database from 'better-sqlite3';

export class DataQualityEventError extends Error {
  constructor(public readonly errorCode: string, message: string) {
    super(message);
    this.name = 'DataQualityEventError';
  }
}

export interface ResolveQualityEventsInput {
  eventIds: string[];
  resolvedBy: string;
  /** 给定时，只允许处理 `batch_id` 等于该值的例外（批次卡入口用）。 */
  scopeBatchId?: string;
}

export interface ResolveQualityEventsResult {
  resolved: number;
  alreadyResolved: number;
  resolved_at: string;
}

function eventId(value: unknown): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || text.length > 128) throw new DataQualityEventError('INVALID_PARAM', '质量例外 id 无效');
  return text;
}

export function resolveQualityEvents(
  db: Database.Database,
  input: ResolveQualityEventsInput,
): ResolveQualityEventsResult {
  const ids = [...new Set((input.eventIds || []).map(eventId))];
  if (ids.length === 0) throw new DataQualityEventError('INVALID_PARAM', '至少选择一条质量例外');
  if (ids.length > 500) throw new DataQualityEventError('INVALID_PARAM', '一次最多处理 500 条质量例外');
  const actor = typeof input.resolvedBy === 'string' ? input.resolvedBy.trim() : '';
  if (!actor || actor.length > 128) throw new DataQualityEventError('INVALID_PARAM', '处理人无效');

  // 处理时刻一律由服务端取当前时刻，不接受调用方（含离线生成器）传入。
  // 这不是省事：`data_quality_events.created_at` 记的就是评估**运行**的时刻，
  // 处理时刻同样是运行事实，没有可用的业务时间可以对齐；开一个可传入的时间参数，
  // 只会让人拿它去编造一条看起来分散的处理时间线。
  const resolvedAt = new Date().toISOString();

  const marks = ids.map(() => '?').join(',');
  const rows = db.prepare(`SELECT id,batch_id,resolved,created_at
    FROM data_quality_events WHERE id IN (${marks})`).all(...ids) as Array<{
      id: string;
      batch_id: string | null;
      resolved: number;
      created_at: string;
    }>;
  if (rows.length !== ids.length) {
    throw new DataQualityEventError('QUALITY_EVENT_NOT_FOUND', '存在未找到的质量例外');
  }
  if (input.scopeBatchId !== undefined) {
    const foreign = rows.filter(row => row.batch_id !== input.scopeBatchId);
    if (foreign.length > 0) {
      throw new DataQualityEventError(
        'QUALITY_EVENT_OUT_OF_SCOPE',
        `质量例外未绑定到该生产批次，不能在此处理：${foreign.map(row => row.id).join('、')}`,
      );
    }
  }
  const pending = rows.filter(row => Number(row.resolved) !== 1);
  // 已处理的原样跳过：幂等重放既不报错，也不改写既有处理人与处理时刻。
  if (pending.length === 0) {
    return { resolved: 0, alreadyResolved: rows.length, resolved_at: resolvedAt };
  }
  const pendingMarks = pending.map(() => '?').join(',');
  const changes = db.prepare(`UPDATE data_quality_events
    SET resolved=1, resolved_by=?, resolved_at=?
    WHERE id IN (${pendingMarks}) AND resolved=0`)
    .run(actor, resolvedAt, ...pending.map(row => row.id)).changes;
  return { resolved: changes, alreadyResolved: rows.length - pending.length, resolved_at: resolvedAt };
}

/** 只读：按处理状态列出质量例外（供处理入口选择，不做程序猜测）。 */
export function listQualityEvents(
  db: Database.Database,
  options: { resolved?: boolean; severities?: string[]; limit?: number; batchIds?: string[]; processCode?: string } = {},
): Array<{
  id: string;
  assessment_id: string | null;
  batch_id: string | null;
  field_code: string | null;
  event_type: string;
  severity: string;
  message: string;
  resolved: number;
  resolved_by: string | null;
  resolved_at: string | null;
  created_at: string;
  /** Q-125：所属生产批次的批号与工艺，供处理抽屉显示事件归属（无批次绑定的事件为 null） */
  batch_no: string | null;
  process_code: string | null;
}> {
  const where: string[] = [];
  const params: unknown[] = [];
  if (options.resolved !== undefined) {
    where.push('e.resolved = ?');
    params.push(options.resolved ? 1 : 0);
  }
  const severities = (options.severities || []).map(value => String(value).trim()).filter(Boolean);
  if (severities.length > 0) {
    where.push(`e.severity IN (${severities.map(() => '?').join(',')})`);
    params.push(...severities);
  }
  // Q-125：范围过滤。给了批次就只列这些生产批次的事件；给了工艺就只列该工艺批次的事件。
  // 范围为空数组也是范围（回执没有关联批次 → 一条都不列，不退回全库）。
  if (options.batchIds !== undefined) {
    const ids = options.batchIds.map(value => String(value).trim()).filter(Boolean);
    if (ids.length === 0) where.push('1 = 0');
    else {
      where.push(`e.batch_id IN (${ids.map(() => '?').join(',')})`);
      params.push(...ids);
    }
  }
  if (options.processCode) {
    where.push('pb.process_code = ?');
    params.push(options.processCode);
  }
  const limit = Number.isInteger(options.limit) && (options.limit as number) > 0
    ? Math.min(options.limit as number, 500)
    : 200;
  return db.prepare(`SELECT e.id,e.assessment_id,e.batch_id,e.field_code,e.event_type,e.severity,e.message,
    e.resolved,e.resolved_by,e.resolved_at,e.created_at,pb.batch_no AS batch_no,pb.process_code AS process_code
    FROM data_quality_events e
    LEFT JOIN production_batches pb ON pb.id = e.batch_id
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    -- Z1 D1：按严重度优先再按时间——只按时间倒序截前 N 条时，未处理例外一多，早先的阻断级会被截掉、界面看不见
    ORDER BY e.resolved,
      CASE e.severity WHEN 'critical' THEN 0 WHEN 'major' THEN 1 WHEN 'minor' THEN 2 ELSE 3 END,
      e.created_at DESC, e.id
    LIMIT ${limit}`).all(...params) as ReturnType<typeof listQualityEvents>;
}
