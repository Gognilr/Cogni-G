/**
 * V6.4 D1：权威证据快照的**自动发布**。
 *
 * ── 为什么在"从已确认生产批次建任务"的事务里，而不是"批次确认"的事务里 ──
 *
 * 负责人裁定是"由主进程在批次确认事务内自动生成，不给手动按钮"，意图是不允许出现
 * "已确认但没冻结"的中间态。这个意图这里完整保留，但落点必须往后挪一步——**在批次确认的
 * 那一刻，快照在契约上根本不可能生成**：
 *
 *   · `collectAuthoritativeSnapshotFactsV2` 的第一件事就是按 `task_id` 找任务，
 *     找不到直接 `C1_TASK_NOT_FOUND`；
 *   · 它还要求任务有**已冻结的证据窗**、有**至少一条可冻结的事实值**、有对应的血缘消费记录；
 *   · 而受控路径 `task:createFromProductionBatch` 的前置条件正是"批次已 confirmed"，
 *     也就是说批次确认时任务必然还不存在。
 *
 * 若硬按字面把生成放进批次确认事务并 fail-closed，结果是**任何批次都确认不了**——
 * 那不是收紧，是把功能关掉。因此落点取"所有前置事实齐备的最早时刻"：
 * `productionBatchTaskService.create()` 的同一个事务，紧跟事实灌入与血缘登记之后。
 * 中间态依然不存在：任务一旦落库，其权威快照必然同事务落库，否则整个事务回滚。
 *
 * ── 另一个必须一并解决的根因 ──
 *
 * `validateExplicitAnchorsV2` 要求显式给出 GRAPH_REVISION / FIELD_SEMANTIC_SET / UNIT_SET /
 * CONSTRAINT_SET 四个 ACTIVE 工件 uid，且服务**绝不**自己 resolveCurrent。而全仓库**没有任何
 * 生产代码路径注册过这四个根锚**——只有引用方。也就是说在此之前，权威快照不是"没人去生成"，
 * 而是"任何路径都生成不出来"，工艺组态里的下拉自然恒空。这里在同一事务内先用既有的
 * `artifactVersionService.ensureCurrentAnchors()` 登记/顶替根锚，再把四个 uid 显式钉给快照服务：
 * 解析由调用方负责、校验由快照服务负责，这个分工是原设计本来的样子。
 */
import Database from 'better-sqlite3';
import { artifactVersionService } from './artifact-version-service';
import { productionEvidenceGateService } from './production-evidence-gate-service';
import type { CreateEvidenceSnapshotV2Result } from './production-evidence-gate-service';
import {
  publishTaskFileEvidenceSnapshot,
  type PublishTaskFileEvidenceSnapshotInput,
  type PublishedTaskFileEvidenceSnapshot,
} from './task-file-evidence-snapshot-service';

export class EvidenceSnapshotAutopublishError extends Error {
  readonly errorCode = 'EVIDENCE_SNAPSHOT_AUTOPUBLISH_BLOCKED';
  readonly reasons: Array<{ code: string; message: string }>;
  constructor(message: string, reasons: Array<{ code: string; message: string }>) {
    super(message);
    this.name = 'EvidenceSnapshotAutopublishError';
    this.reasons = reasons;
  }
}

export interface AutopublishInput {
  task_id: number;
  batch_id: string;
  process_code: string;
  window_start: string;
  window_end: string;
  recommendation_id?: number | null;
  model_registry_ids?: number[];
  reconciliation_run_ids?: string[];
  consumer_refs?: Record<string, unknown>;
  actor_user_id: number;
  actor_name: string;
  actor_role: 'admin' | 'operator';
}

export interface AutopublishOutcome {
  snapshot_id: string;
  artifact_uid: string;
  snapshot_sha256: string;
  timezone: string;
  /** 时区取自工厂日历还是回退值——回退必须可见，不能让人以为快照声明的是现场时区。 */
  timezone_source: 'plant_calendar' | 'fallback_utc';
  anchors: { graph: string; field_semantics: string; units: string; constraints: string };
}

export type FileSourceAutopublishInput = PublishTaskFileEvidenceSnapshotInput;

/**
 * 工艺时区：优先取工厂日历的声明；没有就回退 UTC 并如实标注来源。
 * 不猜本机时区——本机时区是"这台电脑在哪"，与"这批料在哪产的"没有关系，
 * 拿它去填 evidence_timezone 等于伪造现场事实。
 */
function resolveTimezone(db: Database.Database, processCode: string): { timezone: string; source: 'plant_calendar' | 'fallback_utc' } {
  try {
    const row = db.prepare(
      `SELECT timezone FROM plant_calendars WHERE process_code = ? AND timezone IS NOT NULL AND TRIM(timezone) <> ''
        ORDER BY id ASC LIMIT 1`,
    ).get(processCode) as { timezone: string } | undefined;
    if (row && row.timezone) {
      new Intl.DateTimeFormat('en-US', { timeZone: row.timezone }).format(0);
      return { timezone: row.timezone, source: 'plant_calendar' };
    }
  } catch { /* 日历表缺席或时区非法时回退，下面如实标注 */ }
  return { timezone: 'UTC', source: 'fallback_utc' };
}

/** 文件事实快照与 V2 权威生产快照分流；文件来源快照始终显式 BLOCKED。 */
export function autopublishEvidenceSnapshot(
  db: Database.Database,
  input: AutopublishInput,
): AutopublishOutcome;
export function autopublishEvidenceSnapshot(
  db: Database.Database,
  input: FileSourceAutopublishInput,
): PublishedTaskFileEvidenceSnapshot;
export function autopublishEvidenceSnapshot(
  db: Database.Database,
  input: AutopublishInput | FileSourceAutopublishInput,
): AutopublishOutcome | PublishedTaskFileEvidenceSnapshot {
  if ('source_kind' in input) return publishTaskFileEvidenceSnapshot(db, input);
  const anchors = artifactVersionService.ensureCurrentAnchors(input.process_code, input.actor_name, db);
  const { timezone, source } = resolveTimezone(db, input.process_code);

  let result: CreateEvidenceSnapshotV2Result;
  try {
    result = productionEvidenceGateService.createV2({
      task_id: input.task_id,
      batch_id: input.batch_id,
      recommendation_id: input.recommendation_id,
      evidence_window: { start: input.window_start, end: input.window_end, timezone },
      artifact_uids: {
        graph: anchors.graph,
        field_semantics: anchors.semantics,
        units: anchors.units,
        constraints: anchors.constraints,
      },
      model_registry_ids: input.model_registry_ids,
      reconciliation_run_ids: input.reconciliation_run_ids,
      consumer_refs: input.consumer_refs,
      actor_user_id: input.actor_user_id,
      actor_name: input.actor_name,
      actor_role: input.actor_role,
    });
  } catch (error) {
    throw new EvidenceSnapshotAutopublishError(
      `权威证据快照生成失败，已阻断建任务：${(error as Error).message}`,
      [{ code: 'C1_AUTOPUBLISH_THREW', message: (error as Error).message }],
    );
  }

  if (!result.persisted) {
    const reasons = (result.reasons || []).map(r => ({ code: String(r.code), message: String(r.message) }));
    throw new EvidenceSnapshotAutopublishError(
      '权威证据快照被阻断，已回滚建任务（不允许出现"任务已建、证据未冻结"的中间态）：'
      + (reasons.map(r => `${r.code} ${r.message}`).join('；') || '未回传原因'),
      reasons,
    );
  }

  return {
    snapshot_id: result.id,
    artifact_uid: result.artifact_uid,
    snapshot_sha256: result.snapshot_sha256,
    timezone,
    timezone_source: source,
    anchors: {
      graph: anchors.graph,
      field_semantics: anchors.semantics,
      units: anchors.units,
      constraints: anchors.constraints,
    },
  };
}
