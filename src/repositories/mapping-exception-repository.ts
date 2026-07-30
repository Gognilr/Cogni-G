import crypto from 'crypto';
import type Database from 'better-sqlite3';
import {
  mappingSha256,
  stableMappingJson,
} from './mapping-revision-repository';
import type {
  MappingExceptionCandidate,
  MappingExceptionSourceKind,
  MappingExceptionStatus,
  MappingExceptionView,
  ProposedMappingRule,
} from '../shared/types/mapping-exception';
import type { MappingExceptionType } from '../shared/types/mapping-revision';

export class MappingExceptionRepositoryError extends Error {
  constructor(public readonly errorCode: string, message: string) {
    super(message);
    this.name = 'MappingExceptionRepositoryError';
  }
}

interface MappingExceptionRow {
  exception_id: string;
  fingerprint_sha256: string;
  operation_id: string | null;
  import_batch_id: number | null;
  unmapped_row_id: number | null;
  source_kind: MappingExceptionSourceKind;
  profile_id: string | null;
  profile_version: number | null;
  process_code: string | null;
  exception_type: MappingExceptionType;
  conflict_kind: string;
  raw_tag: string;
  raw_tag_normalized: string;
  field_code: string | null;
  sampled_at: string | null;
  candidate_value: number | null;
  existing_sample_id: number | null;
  existing_value: number | null;
  source_unit: string | null;
  target_unit: string | null;
  candidates_json: string;
  proposed_rule_json: string | null;
  evidence_json: string;
  evidence_sha256: string;
  status: MappingExceptionStatus;
  assigned_to_user_id: number | null;
  assigned_to_name: string | null;
  resolution_note: string | null;
  published_mapping_revision: number | null;
  row_revision: number;
  created_by_user_id: number;
  created_by_name: string;
  created_at: string;
  updated_at: string;
  resolved_at: string | null;
}

export interface MappingExceptionInsert {
  fingerprint_sha256: string;
  import_batch_id: number | null;
  source_kind: Exclude<MappingExceptionSourceKind, 'BACKFILL'>;
  profile_id: string | null;
  profile_version: number | null;
  process_code: string | null;
  exception_type: MappingExceptionType;
  conflict_kind: string;
  raw_tag: string;
  raw_tag_normalized: string;
  field_code: string | null;
  sampled_at: string | null;
  candidate_value: number | null;
  source_unit: string | null;
  target_unit: string | null;
  candidates: MappingExceptionCandidate[];
  evidence: Record<string, unknown>;
  actor: { userId: number; operatorName: string };
  created_at: string;
}

function parseJson<T>(value: string, code: string, label: string): T {
  try {
    return JSON.parse(value) as T;
  } catch {
    throw new MappingExceptionRepositoryError(code, `${label} JSON 已损坏`);
  }
}

export class MappingExceptionRepository {
  constructor(private readonly database: Database.Database) {
    if (!database) {
      throw new MappingExceptionRepositoryError('MAPEXC_SCHEMA_NOT_READY', '未提供数据库连接');
    }
  }

  assertSchema(): void {
    const columns = this.database.prepare("PRAGMA table_info('historian_mapping_exceptions')")
      .all() as Array<{ name: string }>;
    for (const required of [
      'fingerprint_sha256',
      'source_kind',
      'candidates_json',
      'proposed_rule_json',
      'assigned_to_user_id',
      'resolution_note',
      'row_revision',
      'updated_at',
    ]) {
      if (!columns.some(column => column.name === required)) {
        throw new MappingExceptionRepositoryError(
          'MAPEXC_SCHEMA_NOT_READY',
          `v62 映射例外 schema 缺少 ${required}`,
        );
      }
    }
  }

  transaction<T>(work: () => T): T {
    return this.database.transaction(work)();
  }

  get(exceptionId: string): MappingExceptionView | null {
    this.assertSchema();
    const row = this.database.prepare('SELECT * FROM historian_mapping_exceptions WHERE exception_id=?')
      .get(exceptionId) as MappingExceptionRow | undefined;
    return row ? this.view(row) : null;
  }

  list(input: {
    import_batch_id?: number;
    source_kind?: MappingExceptionSourceKind;
    status?: MappingExceptionStatus;
    exception_type?: MappingExceptionType;
    profile_id?: string;
    assigned_to_user_id?: number;
    unresolved_only: boolean;
    limit: number;
  }): MappingExceptionView[] {
    this.assertSchema();
    const where: string[] = [];
    const params: unknown[] = [];
    if (input.import_batch_id !== undefined) {
      where.push('import_batch_id=?');
      params.push(input.import_batch_id);
    }
    if (input.source_kind !== undefined) {
      where.push('source_kind=?');
      params.push(input.source_kind);
    }
    if (input.status !== undefined) {
      where.push('status=?');
      params.push(input.status);
    } else if (input.unresolved_only) {
      where.push("status IN ('OPEN','ASSIGNED','PENDING_APPROVAL')");
    }
    if (input.exception_type !== undefined) {
      where.push('exception_type=?');
      params.push(input.exception_type);
    }
    if (input.profile_id !== undefined) {
      where.push('profile_id=?');
      params.push(input.profile_id);
    }
    if (input.assigned_to_user_id !== undefined) {
      where.push('assigned_to_user_id=?');
      params.push(input.assigned_to_user_id);
    }
    const limit = Math.max(1, Math.min(input.limit, 200));
    params.push(limit);
    return (this.database.prepare(`SELECT * FROM historian_mapping_exceptions
      ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY
        CASE status WHEN 'PENDING_APPROVAL' THEN 0 WHEN 'ASSIGNED' THEN 1 WHEN 'OPEN' THEN 2 ELSE 3 END,
        updated_at DESC, exception_id DESC
      LIMIT ?`).all(...params) as MappingExceptionRow[]).map(row => this.view(row));
  }

  insert(input: MappingExceptionInsert): { view: MappingExceptionView; idempotent: boolean } {
    this.assertSchema();
    const exceptionId = crypto.randomUUID();
    const candidatesJson = stableMappingJson(input.candidates);
    const evidenceJson = stableMappingJson(input.evidence);
    const evidenceSha = mappingSha256(input.evidence);
    const result = this.database.prepare(`INSERT INTO historian_mapping_exceptions (
      exception_id,fingerprint_sha256,operation_id,import_batch_id,unmapped_row_id,source_kind,
      profile_id,profile_version,process_code,exception_type,conflict_kind,raw_tag,
      raw_tag_normalized,field_code,sampled_at,candidate_value,existing_sample_id,existing_value,
      source_unit,target_unit,candidates_json,proposed_rule_json,evidence_json,evidence_sha256,
      status,assigned_to_user_id,assigned_to_name,resolution_note,published_mapping_revision,
      row_revision,created_by_user_id,created_by_name,created_at,updated_at,resolved_at
    ) VALUES (?,?,NULL,?,NULL,?,?,?,?,?,?,?,?,?,?,?,NULL,NULL,?,?,?,NULL,?,?,
      'OPEN',NULL,NULL,NULL,NULL,1,?,?,?,?,NULL)
    ON CONFLICT(fingerprint_sha256) DO NOTHING`).run(
      exceptionId,
      input.fingerprint_sha256,
      input.import_batch_id,
      input.source_kind,
      input.profile_id,
      input.profile_version,
      input.process_code,
      input.exception_type,
      input.conflict_kind,
      input.raw_tag,
      input.raw_tag_normalized,
      input.field_code,
      input.sampled_at,
      input.candidate_value,
      input.source_unit,
      input.target_unit,
      candidatesJson,
      evidenceJson,
      evidenceSha,
      input.actor.userId,
      input.actor.operatorName,
      input.created_at,
      input.created_at,
    );
    const row = this.database.prepare(
      'SELECT * FROM historian_mapping_exceptions WHERE fingerprint_sha256=?',
    ).get(input.fingerprint_sha256) as MappingExceptionRow | undefined;
    if (!row) {
      throw new MappingExceptionRepositoryError('MAPEXC_CREATE_FAILED', '映射例外写入后无法回读');
    }
    return { view: this.view(row), idempotent: result.changes === 0 };
  }

  assign(input: {
    exception_id: string;
    expected_row_revision: number;
    assigned_to_user_id: number;
    assigned_to_name: string;
    updated_at: string;
  }): MappingExceptionView {
    const result = this.database.prepare(`UPDATE historian_mapping_exceptions
      SET assigned_to_user_id=?,assigned_to_name=?,
          status=CASE WHEN status='OPEN' THEN 'ASSIGNED' ELSE status END,
          row_revision=row_revision+1,updated_at=?
      WHERE exception_id=? AND row_revision=?
        AND status IN ('OPEN','ASSIGNED','PENDING_APPROVAL')`).run(
      input.assigned_to_user_id,
      input.assigned_to_name,
      input.updated_at,
      input.exception_id,
      input.expected_row_revision,
    );
    return this.afterUpdate(input.exception_id, result.changes);
  }

  proposeRule(input: {
    exception_id: string;
    expected_row_revision: number;
    proposed_rule: ProposedMappingRule;
    resolution_note: string;
    updated_at: string;
  }): MappingExceptionView {
    const result = this.database.prepare(`UPDATE historian_mapping_exceptions
      SET proposed_rule_json=?,field_code=?,source_unit=?,target_unit=?,
          resolution_note=?,status='PENDING_APPROVAL',
          row_revision=row_revision+1,updated_at=?
      WHERE exception_id=? AND row_revision=? AND status IN ('OPEN','ASSIGNED')`).run(
      stableMappingJson(input.proposed_rule),
      input.proposed_rule.field_code,
      input.proposed_rule.source_unit,
      input.proposed_rule.target_unit,
      input.resolution_note,
      input.updated_at,
      input.exception_id,
      input.expected_row_revision,
    );
    return this.afterUpdate(input.exception_id, result.changes);
  }

  finish(input: {
    exception_id: string;
    expected_row_revision: number;
    status: 'RESOLVED' | 'REJECTED';
    resolution_note: string;
    published_mapping_revision?: number | null;
    updated_at: string;
  }): MappingExceptionView {
    const result = this.database.prepare(`UPDATE historian_mapping_exceptions
      SET status=?,resolution_note=?,published_mapping_revision=?,
          row_revision=row_revision+1,updated_at=?,resolved_at=?
      WHERE exception_id=? AND row_revision=?
        AND status IN ('OPEN','ASSIGNED','PENDING_APPROVAL')`).run(
      input.status,
      input.resolution_note,
      input.published_mapping_revision ?? null,
      input.updated_at,
      input.updated_at,
      input.exception_id,
      input.expected_row_revision,
    );
    return this.afterUpdate(input.exception_id, result.changes);
  }

  getFrozenPlan(batchId: number): {
    mapping_scope: 'SCOPED' | 'LEGACY_UNSCOPED';
    profile_id: string | null;
    profile_version: number | null;
    mapping_plan_json: string;
    mapping_plan_sha256: string;
    operator_user_id: number | null;
    operator_name: string;
  } | null {
    return (this.database.prepare(`SELECT mapping_scope,profile_id,profile_version,
      mapping_plan_json,mapping_plan_sha256,operator_user_id,operator_name
      FROM historian_import_mapping_receipts WHERE batch_id=?`).get(batchId) as {
      mapping_scope: 'SCOPED' | 'LEGACY_UNSCOPED';
      profile_id: string | null;
      profile_version: number | null;
      mapping_plan_json: string;
      mapping_plan_sha256: string;
      operator_user_id: number | null;
      operator_name: string;
    } | undefined) ?? null;
  }

  listUnmappedTags(batchId: number): Array<{
    raw_tag: string;
    sampled_at: string | null;
    candidate_value: number | null;
    row_count: number;
  }> {
    return this.database.prepare(`SELECT tag_name AS raw_tag,MIN(sampled_at) AS sampled_at,
      MIN(value) AS candidate_value,COUNT(*) AS row_count
      FROM historian_unmapped_rows WHERE batch_id=?
      GROUP BY tag_name ORDER BY tag_name LIMIT 5000`).all(batchId) as Array<{
        raw_tag: string;
        sampled_at: string | null;
        candidate_value: number | null;
        row_count: number;
      }>;
  }

  getProfile(profileId: string, profileVersion: number): {
    process_code: string;
    current_mapping_revision: number;
    status: string;
  } | null {
    return (this.database.prepare(`SELECT process_code,current_mapping_revision,status
      FROM source_profiles WHERE profile_id=? AND version=?`).get(profileId, profileVersion) as {
      process_code: string;
      current_mapping_revision: number;
      status: string;
    } | undefined) ?? null;
  }

  readMappings(profileId: string, profileVersion: number, mappingRevision: number): ProposedMappingRule[] {
    return this.database.prepare(`SELECT raw_tag,field_code,scale_factor,offset_value,source_unit,target_unit
      FROM source_profile_mappings
      WHERE profile_id=? AND profile_version=? AND mapping_revision=?
      ORDER BY raw_tag_normalized LIMIT 5000`).all(
      profileId,
      profileVersion,
      mappingRevision,
    ) as ProposedMappingRule[];
  }

  targetField(fieldCode: string, processCode: string): {
    field_code: string;
    process_code: string | null;
    unit: string | null;
    bound_to_process: number;
  } | null {
    return (this.database.prepare(`SELECT f.field_code,f.process_code,f.unit,
      EXISTS(
        SELECT 1 FROM cp_graph_node_metrics nm
        JOIN cp_graph_nodes n ON n.node_id=nm.node_id
        WHERE nm.field_code=f.field_code AND n.process_code=?
      ) AS bound_to_process
      FROM field_dictionary f WHERE f.field_code=?`).get(processCode, fieldCode) as {
      field_code: string;
      process_code: string | null;
      unit: string | null;
      bound_to_process: number;
    } | undefined) ?? null;
  }

  private afterUpdate(exceptionId: string, changes: number): MappingExceptionView {
    if (changes !== 1) {
      throw new MappingExceptionRepositoryError(
        'MAPEXC_REVISION_CONFLICT',
        '映射例外已被其他操作者更新或已进入终态，请刷新后重试',
      );
    }
    const row = this.database.prepare('SELECT * FROM historian_mapping_exceptions WHERE exception_id=?')
      .get(exceptionId) as MappingExceptionRow | undefined;
    if (!row) {
      throw new MappingExceptionRepositoryError('MAPEXC_NOT_FOUND', `映射例外不存在：${exceptionId}`);
    }
    return this.view(row);
  }

  private view(row: MappingExceptionRow): MappingExceptionView {
    if (mappingSha256(parseJson<unknown>(
      row.evidence_json,
      'MAPEXC_EVIDENCE_CORRUPT',
      `映射例外 ${row.exception_id} evidence`,
    )) !== row.evidence_sha256) {
      throw new MappingExceptionRepositoryError(
        'MAPEXC_EVIDENCE_CORRUPT',
        `映射例外 ${row.exception_id} evidence hash 校验失败`,
      );
    }
    const candidates = parseJson<MappingExceptionCandidate[]>(
      row.candidates_json,
      'MAPEXC_CANDIDATES_CORRUPT',
      `映射例外 ${row.exception_id} candidates`,
    );
    if (!Array.isArray(candidates) || candidates.length > 3) {
      throw new MappingExceptionRepositoryError(
        'MAPEXC_CANDIDATES_CORRUPT',
        `映射例外 ${row.exception_id} candidates 不是受限数组`,
      );
    }
    const proposedRule = row.proposed_rule_json === null
      ? null
      : parseJson<ProposedMappingRule>(
        row.proposed_rule_json,
        'MAPEXC_RULE_CORRUPT',
        `映射例外 ${row.exception_id} proposed rule`,
      );
    return {
      exception_id: row.exception_id,
      import_batch_id: row.import_batch_id,
      source_kind: row.source_kind,
      profile_id: row.profile_id,
      profile_version: row.profile_version,
      process_code: row.process_code,
      exception_type: row.exception_type,
      conflict_kind: row.conflict_kind,
      raw_tag: row.raw_tag,
      field_code: row.field_code,
      sampled_at: row.sampled_at,
      candidate_value: row.candidate_value,
      source_unit: row.source_unit,
      target_unit: row.target_unit,
      candidates,
      proposed_rule: proposedRule,
      status: row.status,
      assigned_to_user_id: row.assigned_to_user_id,
      assigned_to_name: row.assigned_to_name,
      resolution_note: row.resolution_note,
      published_mapping_revision: row.published_mapping_revision,
      row_revision: row.row_revision,
      created_by_user_id: row.created_by_user_id,
      created_by_name: row.created_by_name,
      created_at: row.created_at,
      updated_at: row.updated_at,
      resolved_at: row.resolved_at,
      evidence_sha256: row.evidence_sha256,
    };
  }
}
