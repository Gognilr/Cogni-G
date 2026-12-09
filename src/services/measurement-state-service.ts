import { createProcessHistorianReader } from './authorized-historian-reader';
import { historianReadingKey } from './historian-reading-identity';
/**
 * V6.2 I3 · 测点语义、来源优先级和观测消费门。
 *
 * 事实来源：
 *   · field_dictionary / field_semantic_revisions：测点静态契约与修订历史；
 *   · source_profiles / source_profile_mappings：来源作用域、质量码约定、权威/替代顺序；
 *   · historian_observations + historian_observation_sources + conflicts：canonical 观测事实；
 *   · data_lineage_records：导入批次质量码，以及已核验的计算/人工 fallback。
 *
 * 本服务不创建第二份测点或观测事实。所有消费默认 fail-closed：主测量和已批准替代
 * 都不合格时，只能返回 ABSENT，绝不填 0、最近默认值或猜测值。
 */
import { getDatabase } from '../main/database';
import {
  industrialSemanticService,
  type SemanticPatch,
} from './industrial-semantic-service';
import type { IndustrialFieldSemanticV1, EvidenceGrade } from '../shared/types/industrial-semantics';
import {
  classifyQualityCode,
  evaluateMeasurementContract,
  evaluateMeasurementValue,
  MEASUREMENT_GATE_CODES,
  measurementMaxAgeSeconds,
  type CalibrationStatus,
  type MeasurementContractResult,
  type MeasurementGateCode,
} from '../shared/types/measurement-state';

type DatabaseRow = Record<string, unknown>;

export interface MeasurementBindingGate extends MeasurementContractResult {
  field_code: string;
  process_code: string | null;
  policy_count: number;
  /** Inferred from all current approved source policies, not a UI request. */
  source_mode?: 'OFFLINE_FILE' | 'STRICT';
  measurement_status?: IndustrialFieldSemanticV1['measurement_status'];
}

export interface MeasurementException {
  field_code: string;
  process_code: string | null;
  mapping_status: string;
  mapping_confidence: number;
  measurement_status: string;
  reasons: MeasurementGateCode[];
  calibration_status: CalibrationStatus;
}

export interface MeasurementCandidate {
  observation_id: string;
  field_code: string;
  sampled_at: string;
  value: number;
  batch_id: number;
  source_profile_id: string;
  profile_version: number;
  mapping_revision: number;
  authority_rank: number;
  substitution_order: number;
  quality_code: string | null;
  quality_disposition: 'GOOD' | 'BAD' | 'UNKNOWN';
  accepted: boolean;
  reasons: MeasurementGateCode[];
}

export interface MeasurementSelection {
  field_code: string;
  process_code: string;
  state: 'VALID' | 'ABSENT';
  evidence_grade: EvidenceGrade;
  value: number | null;
  sampled_at: string | null;
  source_profile_id: string | null;
  batch_id: number | null;
  authority_rank: number | null;
  substitution_order: number | null;
  quality_code: string | null;
  reasons: MeasurementGateCode[];
  candidates: MeasurementCandidate[];
}

/**
 * R50：离线文件导入模式下，基础图谱就绪门不再要求实时仪表级事实（安装位置、量程、采样周期、标定有效期、测点状态）。
 * 这些缺项只影响任务级计量判定（严格模式不受影响），不挡「图谱可用于分析」。
 */
export const OFFLINE_FILE_RELAXED_REASONS: ReadonlySet<string> = new Set<string>([
  MEASUREMENT_GATE_CODES.INSTALLATION_MISSING,
  MEASUREMENT_GATE_CODES.RANGE_MISSING,
  MEASUREMENT_GATE_CODES.SAMPLING_PERIOD_MISSING,
  MEASUREMENT_GATE_CODES.CALIBRATION_MISSING,
]);

export function reasonsForOfflineGraph(gate: MeasurementBindingGate): MeasurementGateCode[] {
  if (gate.source_mode !== 'OFFLINE_FILE') return [...gate.reasons];
  return gate.reasons.filter(r => !OFFLINE_FILE_RELAXED_REASONS.has(r) &&
    !(r === MEASUREMENT_GATE_CODES.STATUS_NOT_ACTIVE && gate.measurement_status === 'UNKNOWN'));
}

export interface SelectMeasurementOptions {
  /** 离线文件导入模式：放宽实时仪表级事实，新鲜度不按采样周期判。默认 false（严格）。 */
  offline_file_mode?: boolean;
  at?: string;
  max_age_seconds?: number;
}

function unique<T>(values: T[]): T[] {
  return Array.from(new Set(values));
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function parseNumber(value: unknown): number | null {
  if (finite(value)) return value;
  if (typeof value !== 'string' || !value.trim()) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseJsonRecord(value: unknown): Record<string, string> {
  if (typeof value !== 'string' || !value.trim()) return {};
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed as Record<string, unknown>)
      .filter(([, item]) => typeof item === 'string')
      .map(([key, item]) => [key, item as string]));
  } catch {
    return {};
  }
}

function tableExists(table: string): boolean {
  return !!getDatabase().prepare(
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?"
  ).get(table);
}

function atOrNow(value?: string): string {
  if (!value) return new Date().toISOString();
  if (!Number.isFinite(Date.parse(value))) throw new Error('at 必须是可解析的 ISO-8601 时间');
  return value;
}

export class MeasurementStateService {
  get(fieldCode: string): IndustrialFieldSemanticV1 | undefined {
    return industrialSemanticService.get(fieldCode);
  }

  revise(
    fieldCode: string,
    patch: SemanticPatch,
    changedBy: string,
    changeReason: string,
  ): IndustrialFieldSemanticV1 {
    return industrialSemanticService.revise(fieldCode, patch, changedBy, changeReason);
  }

  /**
   * 绑定前门：除了 G2 的语义批准，还要求 I3 的安装位置、量程、采样周期、标定
   * 有效期、ACTIVE 状态，以及至少一条当前 approved 来源策略。
   */
  evaluateBinding(
    fieldCode: string,
    processCode: string | null | undefined,
    at?: string,
  ): MeasurementBindingGate {
    const semantic = this.get(fieldCode);
    const effectiveAt = atOrNow(at);
    const contract = evaluateMeasurementContract(semantic, processCode ?? null, effectiveAt);
    const reasons = [...contract.reasons];
    const db = getDatabase();
    let policyRows: Array<{ authority_rank: number; substitution_order: number; adapter_kind: string }> = [];
    if (!processCode || !processCode.trim()) {
      reasons.push(MEASUREMENT_GATE_CODES.PROCESS_MISMATCH);
    } else if (tableExists('source_profile_mappings') && tableExists('source_profiles')) {
      policyRows = db.prepare(`SELECT m.authority_rank, m.substitution_order, p.adapter_kind
        FROM source_profile_mappings m
        JOIN source_profiles p
          ON p.profile_id=m.profile_id AND p.version=m.profile_version
         AND p.status='approved' AND p.current_mapping_revision=m.mapping_revision
        WHERE m.field_code=? AND m.process_code=?
        ORDER BY m.substitution_order, m.authority_rank, m.mapping_id`).all(
        fieldCode, processCode,
      ) as Array<{ authority_rank: number; substitution_order: number; adapter_kind: string }>;
      if (policyRows.length === 0) reasons.push(MEASUREMENT_GATE_CODES.SOURCE_POLICY_MISSING);
      if (policyRows.some(row => !finite(row.authority_rank) || row.authority_rank < 0
        || !finite(row.substitution_order) || row.substitution_order < 0)) {
        reasons.push(MEASUREMENT_GATE_CODES.SOURCE_POLICY_INVALID);
      }
    } else {
      reasons.push(MEASUREMENT_GATE_CODES.SOURCE_POLICY_MISSING);
    }
    return {
      field_code: fieldCode,
      process_code: semantic?.process_code ?? null,
      allowed: unique(reasons).length === 0,
      reasons: unique(reasons),
      calibration_status: contract.calibration_status,
      policy_count: policyRows.length,
      source_mode: policyRows.length > 0 && policyRows.every(row => ['csv', 'excel', 'json', 'lims'].includes(row.adapter_kind))
        ? 'OFFLINE_FILE' : 'STRICT',
      measurement_status: semantic?.measurement_status ?? 'UNKNOWN',
    };
  }

  /** 例外入口同时汇总 G2 映射例外和 I3 测点契约缺口。 */
  listExceptions(processCode?: string): MeasurementException[] {
    const db = getDatabase();
    const rows = processCode
      ? db.prepare(`SELECT field_code, process_code, mapping_status, mapping_confidence, measurement_status
          FROM field_dictionary WHERE process_code=? ORDER BY field_code`).all(processCode)
      : db.prepare(`SELECT field_code, process_code, mapping_status, mapping_confidence, measurement_status
          FROM field_dictionary ORDER BY process_code, field_code`).all();
    return (rows as DatabaseRow[]).map(row => {
      const gate = this.evaluateBinding(String(row.field_code), (row.process_code as string | null) ?? null);
      return {
        field_code: String(row.field_code),
        process_code: (row.process_code as string) ?? null,
        mapping_status: String(row.mapping_status),
        mapping_confidence: parseNumber(row.mapping_confidence) ?? 0,
        measurement_status: String(row.measurement_status ?? 'UNKNOWN'),
        reasons: gate.reasons,
        calibration_status: gate.calibration_status,
      };
    }).filter(row => row.reasons.length > 0);
  }

  private candidateRows(fieldCode: string, processCode: string): DatabaseRow[] {
    const db=getDatabase();
    if(!tableExists('historian_receipt_bindings')||!tableExists('source_profiles')||!tableExists('source_profile_mappings'))return [];
    const metadata=db.prepare(`SELECT r.profile_id,r.profile_version,r.mapping_revision,m.authority_rank,m.substitution_order,p.quality_code_json,
        (SELECT dl.quality_code FROM data_lineage_records dl WHERE dl.import_batch_id=r.batch_id AND dl.field_code=? ORDER BY dl.created_at DESC,dl.id DESC LIMIT 1) AS quality_code
      FROM historian_receipt_bindings r JOIN source_profiles p ON p.profile_id=r.profile_id AND p.version=r.profile_version
        AND p.status='approved' AND p.current_mapping_revision=r.mapping_revision
      JOIN source_profile_mappings m ON m.profile_id=r.profile_id AND m.profile_version=r.profile_version AND m.mapping_revision=r.mapping_revision
        AND m.process_code=? AND m.field_code=?
      WHERE r.batch_id=? AND r.id=(SELECT MAX(latest.id) FROM historian_receipt_bindings latest WHERE latest.batch_id=r.batch_id)
      ORDER BY m.substitution_order,m.authority_rank,m.mapping_id LIMIT 1`);
    const reader=createProcessHistorianReader(db,{processCode,purpose:'preview'});
    const rows:DatabaseRow[]=[];
    let cursor:string|undefined;
    do {
      const page=reader.readFieldSeries({fieldCode,order:'desc',pageSize:1000,...(cursor?{cursor}:{})});
      for(const point of page.points)for(const source of point.sources){
        const policy=metadata.get(fieldCode,processCode,fieldCode,source.receiptId) as DatabaseRow|undefined;
        if(policy)rows.push({...policy,observation_id:historianReadingKey(fieldCode,point.sampledAt),field_code:fieldCode,
          sampled_at:point.sampledAt,value:point.value,batch_id:source.receiptId});
      }
      cursor=page.hasMore?page.nextCursor??undefined:undefined;
    }while(cursor);
    return rows.sort((a,b)=>Number(a.substitution_order)-Number(b.substitution_order)||Number(a.authority_rank)-Number(b.authority_rank)||String(b.sampled_at).localeCompare(String(a.sampled_at)));
  }

  private hasOpenConflict(fieldCode: string, sampledAt: string): boolean {
    if (!tableExists('historian_observation_conflicts')) return true;
    return !!getDatabase().prepare(`SELECT 1 FROM historian_observation_conflicts
      WHERE field_code=? AND sampled_at=? AND status='OPEN' LIMIT 1`).get(fieldCode, sampledAt);
  }

  private verifiedFallback(
    fieldCode: string,
    semantic: IndustrialFieldSemanticV1,
    at: string,
  ): { evidence_grade: 'DERIVED' | 'MANUAL'; value: number; sampled_at: string; lineage_id: string } | null {
    if (!tableExists('data_lineage_records')) return null;
    const rows = getDatabase().prepare(`SELECT id, current_value_json, timestamp, value_kind,
        acquisition_source, verification_status, quality_grade
      FROM data_lineage_records
      WHERE field_code=? AND timestamp IS NOT NULL AND timestamp<=?
        AND quality_grade<>'BLOCKED'
        AND ((value_kind='CALCULATED' AND verification_status='APPROVED')
          OR (acquisition_source='MANUAL' AND verification_status IN ('VERIFIED','APPROVED')))
      ORDER BY timestamp DESC, created_at DESC, id DESC LIMIT 50`).all(fieldCode, at) as DatabaseRow[];
    const maxAge = measurementMaxAgeSeconds(semantic.sampling_period_s as number);
    const atMs = Date.parse(at);
    for (const row of rows) {
      const sampledAt = String(row.timestamp);
      const sampledMs = Date.parse(sampledAt);
      const value = (() => {
        try { return JSON.parse(String(row.current_value_json)); } catch { return null; }
      })();
      if (!Number.isFinite(sampledMs) || (atMs - sampledMs) / 1000 > maxAge) continue;
      const checked = evaluateMeasurementValue(value, semantic);
      if (!checked.allowed) continue;
      return {
        evidence_grade: row.value_kind === 'CALCULATED' ? 'DERIVED' : 'MANUAL',
        value: value as number,
        sampled_at: sampledAt,
        lineage_id: String(row.id),
      };
    }
    return null;
  }

  /**
   * 选择一条可消费的测量事实：有效主测量 → 已批准替代 → 已核验计算/人工值 → ABSENT。
   * 候选被拒时保留全部稳定原因，便于 UI/审计一次显示完整缺口。
   */
  selectBestObservation(
    fieldCode: string,
    processCode: string,
    options: SelectMeasurementOptions = {},
  ): MeasurementSelection {
    const at = atOrNow(options.at);
    const semantic = this.get(fieldCode);
    const binding = this.evaluateBinding(fieldCode, processCode, at);
    const offline = options.offline_file_mode === true && binding.source_mode === 'OFFLINE_FILE';
    const effectiveBindingReasons = offline ? reasonsForOfflineGraph(binding) : binding.reasons;
    const base: MeasurementSelection = {
      field_code: fieldCode,
      process_code: processCode,
      state: 'ABSENT',
      evidence_grade: 'ABSENT',
      value: null,
      sampled_at: null,
      source_profile_id: null,
      batch_id: null,
      authority_rank: null,
      substitution_order: null,
      quality_code: null,
      reasons: unique(effectiveBindingReasons),
      candidates: [],
    };
    if (!semantic || effectiveBindingReasons.length > 0) {
      if (!base.reasons.includes(MEASUREMENT_GATE_CODES.ABSENT)) base.reasons.push(MEASUREMENT_GATE_CODES.ABSENT);
      return base;
    }

    const atMs = Date.parse(at);
    const maxAge = offline && !(typeof semantic.sampling_period_s === 'number' && Number.isFinite(semantic.sampling_period_s))
      ? Number.POSITIVE_INFINITY
      : measurementMaxAgeSeconds(semantic.sampling_period_s as number, options.max_age_seconds);
    const candidates = this.candidateRows(fieldCode, processCode).map(row => {
      const reasons: MeasurementGateCode[] = [];
      const sampledAt = String(row.sampled_at);
      const sampledMs = Date.parse(sampledAt);
      if (!Number.isFinite(sampledMs)) reasons.push(MEASUREMENT_GATE_CODES.VALUE_INVALID);
      else if (sampledMs > atMs) reasons.push(MEASUREMENT_GATE_CODES.FUTURE);
      else if ((atMs - sampledMs) / 1000 > maxAge) reasons.push(MEASUREMENT_GATE_CODES.STALE);
      if (this.hasOpenConflict(fieldCode, sampledAt)) reasons.push(MEASUREMENT_GATE_CODES.CONFLICT_OPEN);
      const value = parseNumber(row.value);
      const valueGate = evaluateMeasurementValue(value, semantic);
      reasons.push(...valueGate.reasons);
      const qualityCode = row.quality_code == null ? null : String(row.quality_code);
      const qualityDisposition = qualityCode == null
        ? 'UNKNOWN'
        : classifyQualityCode(qualityCode, parseJsonRecord(row.quality_code_json));
      if (qualityCode == null) reasons.push(MEASUREMENT_GATE_CODES.QUALITY_MISSING);
      else if (qualityDisposition === 'BAD') reasons.push(MEASUREMENT_GATE_CODES.QUALITY_BAD);
      else if (qualityDisposition === 'UNKNOWN') reasons.push(MEASUREMENT_GATE_CODES.QUALITY_UNKNOWN);
      return {
        observation_id: String(row.observation_id),
        field_code: String(row.field_code),
        sampled_at: sampledAt,
        value: value ?? Number.NaN,
        batch_id: Number(row.batch_id),
        source_profile_id: String(row.profile_id),
        profile_version: Number(row.profile_version),
        mapping_revision: Number(row.mapping_revision),
        authority_rank: Number(row.authority_rank),
        substitution_order: Number(row.substitution_order),
        quality_code: qualityCode,
        quality_disposition: qualityDisposition,
        accepted: reasons.length === 0,
        reasons: unique(reasons),
      } satisfies MeasurementCandidate;
    });
    base.candidates = candidates;
    const accepted = candidates.filter(candidate => candidate.accepted)
      .sort((a, b) => a.substitution_order - b.substitution_order
        || a.authority_rank - b.authority_rank
        || Date.parse(b.sampled_at) - Date.parse(a.sampled_at)
        || a.batch_id - b.batch_id);
    const selected = accepted[0];
    if (selected) {
      return {
        ...base,
        state: 'VALID',
        evidence_grade: 'MEASURED',
        value: selected.value,
        sampled_at: selected.sampled_at,
        source_profile_id: selected.source_profile_id,
        batch_id: selected.batch_id,
        authority_rank: selected.authority_rank,
        substitution_order: selected.substitution_order,
        quality_code: selected.quality_code,
        reasons: [],
      };
    }

    const fallback = this.verifiedFallback(fieldCode, semantic, at);
    if (fallback) {
      return {
        ...base,
        state: 'VALID',
        evidence_grade: fallback.evidence_grade,
        value: fallback.value,
        sampled_at: fallback.sampled_at,
        reasons: [],
      };
    }

    const candidateReasons = candidates.flatMap(candidate => candidate.reasons);
    return {
      ...base,
      reasons: unique([...base.reasons, ...candidateReasons, MEASUREMENT_GATE_CODES.ABSENT]),
    };
  }
}

export const measurementStateService = new MeasurementStateService();
