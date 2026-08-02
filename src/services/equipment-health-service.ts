/**
 * V6.2 I6：设备健康证据服务。
 *
 * 运行天数只是一个时间坐标；本服务把处理量、严重工况暴露、状态切换、检修质量、
 * 性能衰减和不确定性作为独立证据读取，并把过程事件编译成可复核的健康 assessment。
 */
import type Database from 'better-sqlite3';
import { getDatabase } from '../main/database';
import { getRunLengthDays } from './equipment-health';
import {
  EQUIPMENT_HEALTH_CONTRACT,
  EVENT_CONFIRMATION_STATUSES,
  MAINTENANCE_QUALITY_STATUSES,
  ROOT_CAUSE_STATUSES,
  equipmentHealthAssessmentSha256,
  equipmentHealthEvidenceSha256,
  type EquipmentHealthAssessment,
  type EquipmentHealthEvidence,
  type EquipmentHealthEvidenceInput,
  type EventConfirmationStatus,
  type MaintenanceQualityStatus,
  type ProcessEventHealthEvidence,
  type RootCauseStatus,
} from '../shared/contracts/equipment-health';
import { contentSha256 } from '../shared/contracts/canonical-hash';

type HealthNodeRow = {
  node_id: string;
  process_code: string | null;
  health_baseline_at: string | null;
  cumulative_throughput: number | null;
};

type HealthCycleRow = {
  cycle_id: number;
  node_id: string;
  started_at: string;
  ended_at: string | null;
};

type HealthEvidenceRow = {
  evidence_id: string;
  node_id: string;
  cycle_id: number | null;
  process_code: string | null;
  observed_at: string;
  cumulative_throughput: number | null;
  throughput_unit: string | null;
  severe_exposure_json: string;
  startup_count: number;
  switch_count: number;
  regeneration_count: number;
  maintenance_quality: string;
  performance_decay_json: string;
  uncertainty_json: string;
  source: string;
  source_record_id: string | null;
  created_by: string | null;
  evidence_sha256: string;
  created_at: string;
};

type HealthEventRow = {
  event_id: number;
  task_id: number | null;
  task_process_code?: string | null;
  process_code: string | null;
  production_batch_id: string | null;
  event_type: string;
  severity: string;
  started_at: string;
  ended_at: string | null;
  affected_node_ids_json: string | null;
  description: string | null;
  source: string;
  confirmation_status: string;
  trigger_variable: string | null;
  human_action: string | null;
  recovery_action: string | null;
  root_cause_status: string;
  impact_scope_json: string;
  feedback_ids_json: string;
};

export class EquipmentHealthError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = 'EquipmentHealthError';
  }
}

function text(value: unknown, label: string, required = true): string | null {
  if (value == null) {
    if (required) throw new EquipmentHealthError('INVALID_INPUT', `${label} 不能为空`);
    return null;
  }
  const result = String(value).trim();
  if (!result && required) throw new EquipmentHealthError('INVALID_INPUT', `${label} 不能为空`);
  return result || null;
}

function finiteNumber(value: unknown, label: string, nonNegative = false): number {
  const result = Number(value);
  if (!Number.isFinite(result) || (nonNegative && result < 0)) {
    throw new EquipmentHealthError('INVALID_INPUT', `${label} 必须是${nonNegative ? '非负' : '有限'}数值`);
  }
  return result;
}

function nonNegativeInteger(value: unknown, label: string): number {
  const result = Number(value ?? 0);
  if (!Number.isSafeInteger(result) || result < 0) {
    throw new EquipmentHealthError('INVALID_INPUT', `${label} 必须是非负整数`);
  }
  return result;
}

function validTime(value: unknown, label: string): string {
  const result = text(value, label)!;
  if (!Number.isFinite(new Date(result).getTime())) {
    throw new EquipmentHealthError('INVALID_INPUT', `${label} 必须是可解析时间`);
  }
  return result;
}

function jsonObject(value: unknown, label: string): Record<string, unknown> {
  if (value == null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new EquipmentHealthError('INVALID_INPUT', `${label} 必须是 JSON 对象`);
  }
  return value as Record<string, unknown>;
}

function numericRecord(value: unknown, label: string): Record<string, number> {
  const input = jsonObject(value, label);
  const result: Record<string, number> = {};
  for (const [key, raw] of Object.entries(input)) {
    const name = key.trim();
    if (!name) throw new EquipmentHealthError('INVALID_INPUT', `${label} 存在空键`);
    result[name] = finiteNumber(raw, `${label}.${name}`, true);
  }
  return result;
}

function parseObject(raw: string | null | undefined, label: string): Record<string, unknown> {
  if (!raw || raw.trim() === '') return {};
  let value: unknown;
  try { value = JSON.parse(raw); } catch { throw new EquipmentHealthError('CORRUPT_EVIDENCE', `${label} 不是合法 JSON`); }
  return jsonObject(value, label);
}

function parseArray(raw: string | null | undefined, label: string): unknown[] {
  if (!raw || raw.trim() === '') return [];
  let value: unknown;
  try { value = JSON.parse(raw); } catch { throw new EquipmentHealthError('CORRUPT_EVIDENCE', `${label} 不是合法 JSON`); }
  if (!Array.isArray(value)) throw new EquipmentHealthError('CORRUPT_EVIDENCE', `${label} 必须是 JSON 数组`);
  return value;
}

function tableExists(db: Database.Database, table: string): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
}

function hasColumn(db: Database.Database, table: string, column: string): boolean {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).some(row => row.name === column);
}

function parseEvent(row: HealthEventRow, nodeId: string): ProcessEventHealthEvidence | null {
  const affected = parseArray(row.affected_node_ids_json, 'affected_node_ids_json')
    .filter(value => typeof value === 'string') as string[];
  if (affected.length > 0 && !affected.includes(nodeId)) return null;
  const confirmation = row.confirmation_status as EventConfirmationStatus;
  const rootCause = row.root_cause_status as RootCauseStatus;
  if (!(EVENT_CONFIRMATION_STATUSES as readonly string[]).includes(confirmation)) {
    throw new EquipmentHealthError('CORRUPT_EVENT', `事件 ${row.event_id} 的确认状态非法`);
  }
  if (!(ROOT_CAUSE_STATUSES as readonly string[]).includes(rootCause)) {
    throw new EquipmentHealthError('CORRUPT_EVENT', `事件 ${row.event_id} 的根因状态非法`);
  }
  const feedbackIds = parseArray(row.feedback_ids_json, 'feedback_ids_json')
    .filter(value => Number.isSafeInteger(Number(value)) && Number(value) > 0)
    .map(value => Number(value));
  return {
    event_id: row.event_id,
    task_id: row.task_id,
    process_code: row.process_code ?? row.task_process_code ?? null,
    production_batch_id: row.production_batch_id,
    event_type: row.event_type,
    severity: row.severity,
    started_at: row.started_at,
    ended_at: row.ended_at,
    source: row.source,
    confirmation_status: confirmation,
    trigger_variable: row.trigger_variable,
    human_action: row.human_action,
    recovery_action: row.recovery_action,
    root_cause_status: rootCause,
    impact_scope: parseObject(row.impact_scope_json, 'impact_scope_json'),
    affected_node_ids: affected,
    feedback_ids: [...new Set(feedbackIds)].sort((a, b) => a - b),
    description: row.description,
  };
}

export class EquipmentHealthService {
  constructor(private readonly database?: Database.Database) {}

  private db(): Database.Database {
    return this.database ?? getDatabase();
  }

  /** 追加一条不可变设备健康证据；同一 evidence_id + hash 重放时幂等。 */
  recordEvidence(input: EquipmentHealthEvidenceInput): EquipmentHealthEvidence {
    const db = this.db();
    const nodeId = text(input.node_id, 'node_id')!;
    const node = db.prepare(`
      SELECT node_id, process_code, health_baseline_at, cumulative_throughput
        FROM cp_graph_nodes WHERE node_id = ?
    `).get(nodeId) as HealthNodeRow | undefined;
    if (!node) throw new EquipmentHealthError('NODE_NOT_FOUND', `节点 ${nodeId} 不存在`);

    const cycleId = input.cycle_id == null ? null : nonNegativeInteger(input.cycle_id, 'cycle_id');
    let cycle: HealthCycleRow | undefined;
    if (cycleId != null) {
      cycle = db.prepare(`SELECT cycle_id, node_id, started_at, ended_at
        FROM operation_cycles WHERE cycle_id = ?`).get(cycleId) as HealthCycleRow | undefined;
      if (!cycle) throw new EquipmentHealthError('CYCLE_NOT_FOUND', `周期 ${cycleId} 不存在`);
      if (cycle.node_id !== nodeId) throw new EquipmentHealthError('SCOPE_MISMATCH', '周期与设备节点不一致');
    }
    const processCode = text(input.process_code, 'process_code', false) ?? node.process_code ?? null;
    if (input.process_code != null && input.process_code !== node.process_code) {
      throw new EquipmentHealthError('SCOPE_MISMATCH', '健康证据工艺与设备节点不一致');
    }
    const observedAt = validTime(input.observed_at, 'observed_at');
    const cumulativeThroughput = input.cumulative_throughput == null
      ? null : finiteNumber(input.cumulative_throughput, 'cumulative_throughput', true);
    const throughputUnit = cumulativeThroughput == null
      ? null : text(input.throughput_unit, 'throughput_unit');
    const severeExposure = numericRecord(input.severe_exposure ?? {}, 'severe_exposure');
    const startupCount = nonNegativeInteger(input.startup_count, 'startup_count');
    const switchCount = nonNegativeInteger(input.switch_count, 'switch_count');
    const regenerationCount = nonNegativeInteger(input.regeneration_count, 'regeneration_count');
    const maintenanceQuality = input.maintenance_quality ?? 'UNKNOWN';
    if (!(MAINTENANCE_QUALITY_STATUSES as readonly string[]).includes(maintenanceQuality)) {
      throw new EquipmentHealthError('INVALID_INPUT', `maintenance_quality 非法：${maintenanceQuality}`);
    }
    const source = text(input.source, 'source')!;
    const sourceRecordId = text(input.source_record_id, 'source_record_id', false);
    const createdBy = text(input.created_by, 'created_by', false);
    const performanceDecay = jsonObject(input.performance_decay ?? {}, 'performance_decay');
    const uncertainty = jsonObject(input.uncertainty ?? {}, 'uncertainty');

    const seed = {
      contract: EQUIPMENT_HEALTH_CONTRACT,
      node_id: nodeId,
      cycle_id: cycleId,
      process_code: processCode,
      observed_at: observedAt,
      cumulative_throughput: cumulativeThroughput,
      throughput_unit: throughputUnit,
      severe_exposure: severeExposure,
      startup_count: startupCount,
      switch_count: switchCount,
      regeneration_count: regenerationCount,
      maintenance_quality: maintenanceQuality,
      performance_decay: performanceDecay,
      uncertainty,
      source,
      source_record_id: sourceRecordId,
      created_by: createdBy,
    };
    const contentHash = contentSha256(seed);
    const evidenceId = text(input.evidence_id, 'evidence_id', false) ?? `health_${contentHash.slice(0, 32)}`;
    const evidenceBase = {
      evidence_id: evidenceId,
      node_id: nodeId,
      cycle_id: cycleId,
      process_code: processCode,
      observed_at: observedAt,
      cumulative_throughput: cumulativeThroughput,
      throughput_unit: throughputUnit,
      severe_exposure: severeExposure,
      startup_count: startupCount,
      switch_count: switchCount,
      regeneration_count: regenerationCount,
      maintenance_quality: maintenanceQuality,
      performance_decay: performanceDecay,
      uncertainty,
      source,
      source_record_id: sourceRecordId,
      created_by: createdBy,
    } as Omit<EquipmentHealthEvidence, 'evidence_sha256' | 'created_at'>;
    const evidenceSha256 = equipmentHealthEvidenceSha256(evidenceBase);
    const createdAt = new Date().toISOString();
    db.prepare(`
      INSERT OR IGNORE INTO equipment_health_evidence(
        evidence_id, node_id, cycle_id, process_code, observed_at,
        cumulative_throughput, throughput_unit, severe_exposure_json,
        startup_count, switch_count, regeneration_count, maintenance_quality,
        performance_decay_json, uncertainty_json, source, source_record_id,
        created_by, evidence_sha256, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      evidenceId, nodeId, cycleId, processCode, observedAt,
      cumulativeThroughput, throughputUnit, JSON.stringify(severeExposure),
      startupCount, switchCount, regenerationCount, maintenanceQuality,
      JSON.stringify(performanceDecay), JSON.stringify(uncertainty), source, sourceRecordId,
      createdBy, evidenceSha256, createdAt,
    );
    const row = db.prepare('SELECT * FROM equipment_health_evidence WHERE evidence_id = ?')
      .get(evidenceId) as HealthEvidenceRow | undefined;
    if (!row) throw new EquipmentHealthError('WRITE_FAILED', '设备健康证据写入后无法读取');
    if (row.evidence_sha256 !== evidenceSha256) {
      throw new EquipmentHealthError('EVIDENCE_ID_CONFLICT', `evidence_id ${evidenceId} 已绑定不同正文`);
    }
    return this.toEvidence(row);
  }

  listEvidence(nodeId: string, cycleId?: number | null): EquipmentHealthEvidence[] {
    const db = this.db();
    const id = text(nodeId, 'node_id')!;
    const rows = cycleId == null
      ? db.prepare(`SELECT * FROM equipment_health_evidence
          WHERE node_id=? ORDER BY observed_at DESC, evidence_id DESC`).all(id) as HealthEvidenceRow[]
      : db.prepare(`SELECT * FROM equipment_health_evidence
          WHERE node_id=? AND cycle_id=? ORDER BY observed_at DESC, evidence_id DESC`).all(id, cycleId) as HealthEvidenceRow[];
    return rows.map(row => this.toEvidence(row));
  }

  /** 按显式节点/周期和 as_of 编译健康证据，缺口不自动填零。 */
  assess(nodeId: string, options: { cycleId?: number | null; processCode?: string | null; asOf?: string } = {}): EquipmentHealthAssessment {
    const db = this.db();
    const id = text(nodeId, 'node_id')!;
    const asOf = validTime(options.asOf ?? new Date().toISOString(), 'as_of');
    const node = db.prepare(`SELECT node_id, process_code, health_baseline_at, cumulative_throughput
      FROM cp_graph_nodes WHERE node_id=?`).get(id) as HealthNodeRow | undefined;
    if (!node) return this.blockedAssessment(id, null, null, asOf, ['NODE_NOT_FOUND']);

    const requestedProcess = text(options.processCode, 'process_code', false);
    if (requestedProcess && requestedProcess !== node.process_code) {
      return this.blockedAssessment(id, node.process_code, null, asOf, ['PROCESS_SCOPE_MISMATCH']);
    }

    const cycleId = options.cycleId == null ? null : nonNegativeInteger(options.cycleId, 'cycle_id');
    let cycle: HealthCycleRow | undefined;
    if (cycleId != null) {
      cycle = db.prepare(`SELECT cycle_id, node_id, started_at, ended_at
        FROM operation_cycles WHERE cycle_id=?`).get(cycleId) as HealthCycleRow | undefined;
      if (!cycle) return this.blockedAssessment(id, node.process_code, cycleId, asOf, ['CYCLE_NOT_FOUND']);
      if (cycle.node_id !== id) return this.blockedAssessment(id, node.process_code, cycleId, asOf, ['CYCLE_NODE_SCOPE_MISMATCH']);
    }

    const evidenceRows = cycleId == null
      ? db.prepare(`SELECT * FROM equipment_health_evidence
          WHERE node_id=? AND observed_at <= ? ORDER BY observed_at DESC, evidence_id DESC`).all(id, asOf) as HealthEvidenceRow[]
      : db.prepare(`SELECT * FROM equipment_health_evidence
          WHERE node_id=? AND cycle_id=? AND observed_at <= ?
          ORDER BY observed_at DESC, evidence_id DESC`).all(id, cycleId, asOf) as HealthEvidenceRow[];
    const evidence = evidenceRows.map(row => this.toEvidence(row));
    const latest = evidence[0] ?? null;
    const reasons: string[] = [];
    const runLengthDays = getRunLengthDays(node.health_baseline_at, asOf);
    if (runLengthDays == null) reasons.push('HEALTH_BASELINE_MISSING_OR_INVALID');
    if (!latest) reasons.push('HEALTH_EVIDENCE_MISSING');

    const eventEvidence = this.listEventEvidence(id, node.process_code, cycle, node.health_baseline_at, asOf, db);
    const criticalEvents = eventEvidence.filter(event =>
      event.severity === 'critical' || ['shutdown', 'power_dip', 'instrument_fault'].includes(event.event_type)
    );
    const criticalExposureHours = criticalEvents.reduce((total, event) => {
      const start = new Date(event.started_at).getTime();
      const end = new Date(event.ended_at ?? asOf).getTime();
      if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return total;
      return total + (end - start) / (1000 * 60 * 60);
    }, 0);
    const eventDerived = {
      startup_count: eventEvidence.filter(event => event.event_type === 'startup').length,
      switch_count: eventEvidence.filter(event => ['drum_switch', 'feed_change'].includes(event.event_type)).length,
      regeneration_count: eventEvidence.filter(event => event.event_type === 'quench').length,
    };
    const recorded = latest ? {
      startup_count: latest.startup_count,
      switch_count: latest.switch_count,
      regeneration_count: latest.regeneration_count,
      evidence_id: latest.evidence_id,
    } : { startup_count: 0, switch_count: 0, regeneration_count: 0, evidence_id: null };
    const throughputEvidence = evidence.find(item => item.cumulative_throughput != null);
    if (!throughputEvidence && node.cumulative_throughput == null) reasons.push('CUMULATIVE_THROUGHPUT_MISSING');
    const cumulativeThroughput = throughputEvidence
      ? { value: throughputEvidence.cumulative_throughput!, unit: throughputEvidence.throughput_unit, evidence_id: throughputEvidence.evidence_id }
      : node.cumulative_throughput == null
        ? null
        : { value: node.cumulative_throughput, unit: null, evidence_id: null };
    if (latest?.maintenance_quality === 'UNKNOWN') reasons.push('MAINTENANCE_QUALITY_MISSING');
    if (eventEvidence.some(event => event.confirmation_status === 'UNCONFIRMED')) reasons.push('UNCONFIRMED_EVENT_PRESENT');
    if (eventEvidence.some(event => event.root_cause_status === 'UNKNOWN')) reasons.push('ROOT_CAUSE_STATUS_MISSING');
    const status: EquipmentHealthAssessment['status'] = !latest || !node.process_code
      ? 'PARTIAL'
      : reasons.length === 0 ? 'READY' : 'PARTIAL';

    const partial = {
      contract: EQUIPMENT_HEALTH_CONTRACT,
      node_id: id,
      process_code: node.process_code,
      cycle_id: cycleId,
      as_of: asOf,
      status,
      reasons: [...new Set(reasons)],
      run_length_days: runLengthDays,
      cumulative_throughput: cumulativeThroughput,
      severe_exposure: {
        recorded: latest?.severe_exposure ?? {},
        critical_event_count: criticalEvents.length,
        critical_exposure_hours: Math.round(criticalExposureHours * 100) / 100,
      },
      transitions: { recorded, event_derived: eventDerived },
      maintenance_quality: {
        status: latest?.maintenance_quality ?? 'UNKNOWN',
        evidence_id: latest?.evidence_id ?? null,
      },
      performance_decay: latest?.performance_decay ?? {},
      uncertainty: latest?.uncertainty ?? {},
      event_evidence: eventEvidence,
      evidence_ids: evidence.map(item => item.evidence_id),
    } satisfies Omit<EquipmentHealthAssessment, 'assessment_sha256'>;
    return { ...partial, assessment_sha256: equipmentHealthAssessmentSha256(partial) };
  }

  private listEventEvidence(
    nodeId: string,
    processCode: string | null,
    cycle: HealthCycleRow | undefined,
    baselineAt: string | null,
    asOf: string,
    db: Database.Database,
  ): ProcessEventHealthEvidence[] {
    if (!tableExists(db, 'process_events') || !hasColumn(db, 'process_events', 'confirmation_status')) return [];
    const hasTasks = tableExists(db, 'analysis_tasks');
    const selectTaskProcess = hasTasks ? ', t.process_code AS task_process_code' : ', NULL AS task_process_code';
    const joinTask = hasTasks ? 'LEFT JOIN analysis_tasks t ON t.id=e.task_id' : '';
    const rows = db.prepare(`SELECT e.*${selectTaskProcess}
      FROM process_events e ${joinTask}
      WHERE (? IS NULL OR e.process_code=? OR (e.process_code IS NULL AND (? IS NULL OR t.process_code=?)))
        AND substr(replace(e.started_at,'T',' '),1,19) <= substr(replace(?,'T',' '),1,19)
        ${cycle ? "AND substr(replace(e.started_at,'T',' '),1,19) >= substr(replace(?,'T',' '),1,19)" : ''}
        ${!cycle && baselineAt ? "AND substr(replace(e.started_at,'T',' '),1,19) >= substr(replace(?,'T',' '),1,19)" : ''}
      ORDER BY e.started_at ASC, e.event_id ASC`).all(
      processCode, processCode, processCode, processCode, asOf,
      ...(cycle ? [cycle.started_at] : baselineAt ? [baselineAt] : []),
    ) as HealthEventRow[];
    return rows.map(row => parseEvent(row, nodeId)).filter((row): row is ProcessEventHealthEvidence => row !== null);
  }

  private toEvidence(row: HealthEvidenceRow): EquipmentHealthEvidence {
    const evidence: EquipmentHealthEvidence = {
      evidence_id: row.evidence_id,
      node_id: row.node_id,
      cycle_id: row.cycle_id,
      process_code: row.process_code,
      observed_at: row.observed_at,
      cumulative_throughput: row.cumulative_throughput,
      throughput_unit: row.throughput_unit,
      severe_exposure: numericRecord(parseObject(row.severe_exposure_json, 'severe_exposure_json'), 'severe_exposure_json'),
      startup_count: row.startup_count,
      switch_count: row.switch_count,
      regeneration_count: row.regeneration_count,
      maintenance_quality: row.maintenance_quality as MaintenanceQualityStatus,
      performance_decay: parseObject(row.performance_decay_json, 'performance_decay_json'),
      uncertainty: parseObject(row.uncertainty_json, 'uncertainty_json'),
      source: row.source,
      source_record_id: row.source_record_id,
      created_by: row.created_by,
      evidence_sha256: row.evidence_sha256,
      created_at: row.created_at,
    };
    const expected = equipmentHealthEvidenceSha256({
      evidence_id: evidence.evidence_id,
      node_id: evidence.node_id,
      cycle_id: evidence.cycle_id,
      process_code: evidence.process_code,
      observed_at: evidence.observed_at,
      cumulative_throughput: evidence.cumulative_throughput,
      throughput_unit: evidence.throughput_unit,
      severe_exposure: evidence.severe_exposure,
      startup_count: evidence.startup_count,
      switch_count: evidence.switch_count,
      regeneration_count: evidence.regeneration_count,
      maintenance_quality: evidence.maintenance_quality,
      performance_decay: evidence.performance_decay,
      uncertainty: evidence.uncertainty,
      source: evidence.source,
      source_record_id: evidence.source_record_id,
      created_by: evidence.created_by,
    });
    if (expected !== evidence.evidence_sha256) {
      throw new EquipmentHealthError('CORRUPT_EVIDENCE', `设备健康证据 ${row.evidence_id} 哈希不匹配`);
    }
    return evidence;
  }

  private blockedAssessment(
    nodeId: string,
    processCode: string | null,
    cycleId: number | null,
    asOf: string,
    reasons: string[],
  ): EquipmentHealthAssessment {
    const partial = {
      contract: EQUIPMENT_HEALTH_CONTRACT,
      node_id: nodeId,
      process_code: processCode,
      cycle_id: cycleId,
      as_of: asOf,
      status: 'BLOCKED' as const,
      reasons,
      run_length_days: null,
      cumulative_throughput: null,
      severe_exposure: { recorded: {}, critical_event_count: 0, critical_exposure_hours: 0 },
      transitions: {
        recorded: { startup_count: 0, switch_count: 0, regeneration_count: 0, evidence_id: null },
        event_derived: { startup_count: 0, switch_count: 0, regeneration_count: 0 },
      },
      maintenance_quality: { status: 'UNKNOWN' as const, evidence_id: null },
      performance_decay: {},
      uncertainty: {},
      event_evidence: [],
      evidence_ids: [],
    } satisfies Omit<EquipmentHealthAssessment, 'assessment_sha256'>;
    return { ...partial, assessment_sha256: equipmentHealthAssessmentSha256(partial) };
  }
}

export const equipmentHealthService = new EquipmentHealthService();
