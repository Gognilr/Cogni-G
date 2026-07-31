/**
 * V6.1 R5 · 生产批次纠错与交付语义。
 *
 * 被测缺陷（读源码实测确认）：`batchLineageService.confirm()` 把批次置为
 * `confirmed` 并写 `locked_at/locked_by` 之后，**全仓没有任何回退路径**——
 * 没有作废、没有更正、没有取代。现场一旦确认错了批次（时间窗划错、绑错化验、
 * 原料批次接反），唯一"办法"就是直接改库或建一个批号相近的新批次，
 * 前者破坏审计、后者让两个批次都声称代表同一段生产。
 *
 * 本轮裁定的业务规则（写进代码前先写在这里，因为它决定了数据模型）：
 *
 *  **已确认批次不可原地改，也不可硬删。** 它是证据锚——任务、训练候选、质量评估、
 *  经济结果和血缘全都指向它。改它等于把已经发生的结论悄悄换掉；删它等于让下游
 *  全部变成孤儿。纠错只有两条合法路径：
 *
 *   · `void`（作废）：**仅当尚无任何下游消费**。有消费方就点名拒绝——
 *     "作废了但下游还在引用"是最坏的一种状态，比不让作废更糟。
 *   · `supersede`（被取代）：建一个更正后的后继批次指向前身，旧批次转 `superseded`。
 *     历史证据继续指向旧批次（**历史保持为真**），新工作必须用后继批次。
 *
 * 交付报告是**快照**：生成即定版并落哈希，不随批次后续变化而变化——
 * 否则"当时交付了什么"无从对质。
 */
import { createHash } from 'crypto';
import type Database from 'better-sqlite3';
import { auditRepository } from '../repositories/audit-repository';
import { AuditActionCode } from '../shared/enums/audit';

export type BatchLifecycleStatus = 'draft' | 'confirmed' | 'voided' | 'superseded';

export class BatchLifecycleError extends Error {
  readonly code: string;
  /** 阻断作废时点名的下游消费方（人语可读）。 */
  readonly consumers: ConsumerCount[];
  constructor(code: string, message: string, consumers: ConsumerCount[] = []) {
    super(message);
    this.name = 'BatchLifecycleError';
    this.code = code;
    this.consumers = consumers;
  }
}

export interface ConsumerCount {
  /** 消费方人语名称（直接上屏）。 */
  label: string;
  table: string;
  count: number;
}

/**
 * 逐张表点名统计下游消费。
 *
 * 刻意**不用外键反查**：`data_lineage_records.batch_id` 之类的引用在不同版本里
 * 有的有 FK 有的没有，靠 FK 反查会漏掉恰恰最该拦的那几张表。这里显式列出，
 * 新增引用批次的表时必须同步登记——漏登记会让"无人消费"这个判断变成谎话。
 */
export function countBatchConsumers(db: Database.Database, batchId: string): ConsumerCount[] {
  const specs: Array<{ label: string; table: string; sql: string }> = [
    { label: '分析任务', table: 'analysis_tasks',
      sql: 'SELECT COUNT(*) AS n FROM analysis_tasks WHERE production_batch_id=?' },
    { label: '训练样本池', table: 'ml_pool_samples',
      sql: 'SELECT COUNT(*) AS n FROM ml_pool_samples WHERE production_batch_id=?' },
    { label: '数据血缘记录', table: 'data_lineage_records',
      sql: 'SELECT COUNT(*) AS n FROM data_lineage_records WHERE batch_id=?' },
    { label: '过程时间窗', table: 'batch_process_windows',
      sql: 'SELECT COUNT(*) AS n FROM batch_process_windows WHERE batch_id=?' },
    { label: '质量评估', table: 'data_quality_assessments',
      sql: 'SELECT COUNT(*) AS n FROM data_quality_assessments WHERE batch_id=?' },
    { label: '交付报告', table: 'batch_delivery_reports',
      sql: 'SELECT COUNT(*) AS n FROM batch_delivery_reports WHERE batch_id=?' },
  ];
  const out: ConsumerCount[] = [];
  for (const s of specs) {
    // 表可能因迁移版本差异不存在；不存在 = 该消费面不存在，不是 0 消费的证据造假。
    const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(s.table);
    if (!exists) continue;
    const n = (db.prepare(s.sql).get(batchId) as { n: number } | undefined)?.n ?? 0;
    if (n > 0) out.push({ label: s.label, table: s.table, count: n });
  }
  return out;
}

interface BatchRow {
  id: string; process_code: string; batch_no: string; status: string;
  locked_at: string | null; voided_at: string | null; superseded_by_batch_id: string | null;
}

function loadBatch(db: Database.Database, batchId: string): BatchRow {
  const row = db.prepare(`SELECT id,process_code,batch_no,status,locked_at,voided_at,superseded_by_batch_id
    FROM production_batches WHERE id=?`).get(batchId) as BatchRow | undefined;
  if (!row) throw new BatchLifecycleError('BATCH_NOT_FOUND', `生产批次 ${batchId} 不存在`);
  return row;
}

// ─── 作废 ────────────────────────────────────────────────────────────────────

export interface VoidBatchInput {
  batchId: string;
  reason: string;
  operatorName: string;
}

/**
 * 作废一个批次。**有任何下游消费即拒绝**，并点名消费方与条数——
 * 让操作者知道该走 `supersede` 而不是猜为什么按钮不灵。
 */
export function voidBatch(db: Database.Database, input: VoidBatchInput): {
  batchId: string; status: 'voided'; voidedAt: string;
} {
  const reason = (input.reason || '').trim();
  if (!reason) throw new BatchLifecycleError('VOID_REASON_REQUIRED', '作废批次必须填写原因（这条记录会进审计）');
  const operator = (input.operatorName || '').trim();
  if (!operator) throw new BatchLifecycleError('OPERATOR_REQUIRED', '缺少操作者身份');

  return db.transaction(() => {
    const batch = loadBatch(db, input.batchId);
    if (batch.status === 'voided') {
      throw new BatchLifecycleError('ALREADY_VOIDED', `批次 ${batch.batch_no} 已作废，无需重复操作`);
    }
    if (batch.status === 'superseded') {
      throw new BatchLifecycleError('ALREADY_SUPERSEDED',
        `批次 ${batch.batch_no} 已被后继批次取代，不能再作废（取代关系是历史事实，作废会让它悬空）`);
    }
    const consumers = countBatchConsumers(db, batch.id);
    if (consumers.length > 0) {
      throw new BatchLifecycleError('BATCH_HAS_CONSUMERS',
        `批次 ${batch.batch_no} 已被下游消费（${consumers.map(c => `${c.label} ${c.count} 条`).join('、')}），`
        + '不能作废。若数据有误，请建立更正后的后继批次执行"取代"，历史证据保持指向原批次。',
        consumers);
    }
    const now = new Date().toISOString();
    db.prepare(`UPDATE production_batches SET status='voided',voided_at=?,voided_by=?,void_reason=?,updated_at=?
      WHERE id=? AND status<>'voided'`).run(now, operator, reason, now, batch.id);
    auditRepository.writeAuditLog({
      action_code: AuditActionCode.PRODUCTION_BATCH_VOIDED,
      action_target_type: 'production_batch',
      action_target_id: 0,
      action_target_uuid: batch.id,
      operator_name: operator,
      detail_json: JSON.stringify({ batch_no: batch.batch_no, process_code: batch.process_code, reason, previous_status: batch.status }),
    });
    return { batchId: batch.id, status: 'voided' as const, voidedAt: now };
  })();
}

// ─── 取代 ────────────────────────────────────────────────────────────────────

export interface SupersedeBatchInput {
  /** 被取代的原批次。 */
  batchId: string;
  /** 更正后的后继批次（必须已存在且同工艺）。 */
  successorBatchId: string;
  reason: string;
  operatorName: string;
}

/**
 * 用后继批次取代原批次。
 *
 * 三条不显然的规则：
 *  · 后继必须**已存在且同工艺**——跨工艺取代是把两段不同的生产混为一谈；
 *  · 后继不能是自己，也不能是一条已作废/已被取代的批次（会形成悬空或环）；
 *  · 原批次的下游证据**不迁移**。历史任务当时用的就是那批数据，
 *    把它们改指到后继批次等于篡改已发生的分析前提。
 */
export function supersedeBatch(db: Database.Database, input: SupersedeBatchInput): {
  batchId: string; successorBatchId: string; status: 'superseded';
} {
  const reason = (input.reason || '').trim();
  if (!reason) throw new BatchLifecycleError('SUPERSEDE_REASON_REQUIRED', '取代批次必须填写原因（这条记录会进审计）');
  const operator = (input.operatorName || '').trim();
  if (!operator) throw new BatchLifecycleError('OPERATOR_REQUIRED', '缺少操作者身份');
  if (input.batchId === input.successorBatchId) {
    throw new BatchLifecycleError('SELF_SUPERSEDE', '批次不能取代自己');
  }

  return db.transaction(() => {
    const batch = loadBatch(db, input.batchId);
    const successor = loadBatch(db, input.successorBatchId);
    if (batch.status === 'voided') {
      throw new BatchLifecycleError('BATCH_VOIDED', `批次 ${batch.batch_no} 已作废，不能再被取代`);
    }
    if (batch.status === 'superseded') {
      throw new BatchLifecycleError('ALREADY_SUPERSEDED',
        `批次 ${batch.batch_no} 已被 ${batch.superseded_by_batch_id} 取代，一个批次只能被取代一次`);
    }
    if (successor.process_code !== batch.process_code) {
      throw new BatchLifecycleError('PROCESS_MISMATCH',
        `后继批次工艺（${successor.process_code}）与原批次（${batch.process_code}）不一致，跨工艺取代会把两段生产混为一谈`);
    }
    if (successor.status === 'voided' || successor.status === 'superseded') {
      throw new BatchLifecycleError('SUCCESSOR_NOT_USABLE',
        `后继批次 ${successor.batch_no} 状态为 ${successor.status}，不能作为取代目标（会形成悬空引用）`);
    }
    // 环检测：沿后继链回溯，若能走回原批次即成环。
    let cursor: string | null = successor.id;
    const seen = new Set<string>();
    while (cursor) {
      if (cursor === batch.id) {
        throw new BatchLifecycleError('SUPERSEDE_CYCLE', '取代关系会形成环，已拒绝');
      }
      if (seen.has(cursor)) break;
      seen.add(cursor);
      cursor = (db.prepare('SELECT superseded_by_batch_id AS next FROM production_batches WHERE id=?')
        .get(cursor) as { next: string | null } | undefined)?.next ?? null;
    }

    const now = new Date().toISOString();
    db.prepare(`UPDATE production_batches SET status='superseded',superseded_by_batch_id=?,updated_at=?
      WHERE id=? AND status<>'superseded'`).run(successor.id, now, batch.id);
    auditRepository.writeAuditLog({
      action_code: AuditActionCode.PRODUCTION_BATCH_SUPERSEDED,
      action_target_type: 'production_batch',
      action_target_id: 0,
      action_target_uuid: batch.id,
      operator_name: operator,
      detail_json: JSON.stringify({
        batch_no: batch.batch_no, successor_batch_id: successor.id, successor_batch_no: successor.batch_no,
        process_code: batch.process_code, reason,
        note: '历史证据继续指向原批次，不迁移',
      }),
    });
    return { batchId: batch.id, successorBatchId: successor.id, status: 'superseded' as const };
  })();
}

// ─── 交付报告 ────────────────────────────────────────────────────────────────

export interface BatchDeliveryReport {
  reportId: string;
  batchId: string;
  processCode: string;
  reportSha256: string;
  generatedAt: string;
  content: Record<string, unknown>;
}

function canonicalJson(value: unknown): string {
  const sort = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sort);
    if (v && typeof v === 'object') {
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(v as Record<string, unknown>).sort()) out[k] = sort((v as Record<string, unknown>)[k]);
      return out;
    }
    return v;
  };
  return JSON.stringify(sort(value));
}

/**
 * 生成批次交付报告（快照 + 内容哈希）。
 *
 * 报告 ID 是**字符串**且带批号前缀——自增整数 ID 在跨系统交付时无法自证属于哪个批次，
 * 而交付物往往要脱离本系统流转（邮件、纸质、第三方质检）。
 * 报告一经生成即定版：重新生成会得到**新的报告 ID**，旧报告原样保留，
 * 这样"三月十号交出去的那份写了什么"永远查得到。
 */
export function generateBatchDeliveryReport(
  db: Database.Database,
  input: { batchId: string; operatorName: string },
): BatchDeliveryReport {
  const operator = (input.operatorName || '').trim();
  if (!operator) throw new BatchLifecycleError('OPERATOR_REQUIRED', '缺少操作者身份');

  return db.transaction(() => {
    const batch = db.prepare(`SELECT id,batch_no,process_code,batch_type,status,start_time,end_time,
        product_code,data_quality_grade,locked_at,locked_by,voided_at,void_reason,superseded_by_batch_id,created_at
      FROM production_batches WHERE id=?`).get(input.batchId) as Record<string, unknown> | undefined;
    if (!batch) throw new BatchLifecycleError('BATCH_NOT_FOUND', `生产批次 ${input.batchId} 不存在`);

    const consumers = countBatchConsumers(db, input.batchId);
    const windows = db.prepare(`SELECT id,window_start,window_end,window_type,confidence
      FROM batch_process_windows WHERE batch_id=? ORDER BY window_start`).all(input.batchId);
    const tasks = db.prepare(`SELECT id,task_code,task_name,evidence_status
      FROM analysis_tasks WHERE production_batch_id=? ORDER BY id`).all(input.batchId);

    const generatedAt = new Date().toISOString();
    const content: Record<string, unknown> = {
      batch, windows, tasks,
      consumers: consumers.map(c => ({ label: c.label, count: c.count })),
      // 生命周期状态直接进报告：一份交付物必须自己说清楚"这批数据现在还算不算数"。
      lifecycle_note: batch.status === 'voided'
        ? `本批次已于 ${batch.voided_at} 作废，原因：${batch.void_reason}`
        : (batch.status === 'superseded'
          ? `本批次已被 ${batch.superseded_by_batch_id} 取代，新工作请使用后继批次；本报告记录的是原批次事实`
          : '本批次有效'),
      generated_at: generatedAt,
    };
    const json = canonicalJson(content);
    const sha = createHash('sha256').update(json, 'utf8').digest('hex');
    const reportId = `RPT-${String(batch.batch_no)}-${sha.slice(0, 12)}`;

    db.prepare(`INSERT OR REPLACE INTO batch_delivery_reports
      (report_id,batch_id,process_code,report_json,report_sha256,generated_by,generated_at)
      VALUES (?,?,?,?,?,?,?)`).run(
      reportId, String(batch.id), String(batch.process_code), json, sha, operator, generatedAt);
    auditRepository.writeAuditLog({
      action_code: AuditActionCode.BATCH_DELIVERY_REPORT_GENERATED,
      action_target_type: 'production_batch',
      action_target_id: 0,
      action_target_uuid: String(batch.id),
      operator_name: operator,
      detail_json: JSON.stringify({ report_id: reportId, report_sha256: sha, batch_no: batch.batch_no }),
    });
    return {
      reportId, batchId: String(batch.id), processCode: String(batch.process_code),
      reportSha256: sha, generatedAt, content,
    };
  })();
}

/** 读取已生成的报告（交付物追溯：凭报告 ID 拿回当时的内容与哈希）。 */
export function getBatchDeliveryReport(db: Database.Database, reportId: string): BatchDeliveryReport | null {
  const row = db.prepare(`SELECT report_id,batch_id,process_code,report_json,report_sha256,generated_at
    FROM batch_delivery_reports WHERE report_id=?`).get(reportId) as {
      report_id: string; batch_id: string; process_code: string;
      report_json: string; report_sha256: string; generated_at: string;
    } | undefined;
  if (!row) return null;
  return {
    reportId: row.report_id, batchId: row.batch_id, processCode: row.process_code,
    reportSha256: row.report_sha256, generatedAt: row.generated_at,
    content: JSON.parse(row.report_json) as Record<string, unknown>,
  };
}

/** 报告内容是否仍与其哈希自洽（交付物防篡改的最小校验）。 */
export function verifyBatchDeliveryReport(db: Database.Database, reportId: string): boolean {
  const row = db.prepare('SELECT report_json,report_sha256 FROM batch_delivery_reports WHERE report_id=?')
    .get(reportId) as { report_json: string; report_sha256: string } | undefined;
  if (!row) return false;
  return createHash('sha256').update(row.report_json, 'utf8').digest('hex') === row.report_sha256;
}
