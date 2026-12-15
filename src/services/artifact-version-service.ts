import { evidenceRuleScopeSql } from '../shared/contracts/evidence-rule-scope';
/**
 * V6.2 G3 · 版本化工件的注册、依赖登记与失效传播。
 *
 * 与既有 `ml-lineage-invalidation-service.ts` 的分工（**不重建平行真相**，遵 PLAN §2.1）：
 *   - ML 血缘服务管的是「数据来源 → 训练快照/候选/运行/资格」这一条纵向线，
 *     来源是回执、批次、稳态窗、标签，粒度到单条样本；
 *   - 本服务管的是「定义与契约 → 快照 → 清单 → 收据」这一条横向线，
 *     上游是图谱、语义、单位、约束、特征/机理规范，粒度到一份工件。
 *   两者在 `EVIDENCE_SNAPSHOT` 处相邻但不重叠：ML 那边回答"这批样本还能用吗"，
 *   这边回答"这份结论所依据的定义还是当时那套吗"。不互相代理、不互相写表。
 *
 * 不可变性纪律（与 G2 的 `semantic_id` 触发器同源）：工件一经注册，
 * `kind`/`scope_key`/`content_sha256` 三者不可改写，改内容 = 注册新工件。
 * 由数据库触发器兜底，不依赖调用方自觉。
 */

import type Database from 'better-sqlite3';
import { randomUUID } from 'crypto';
import { getDatabase } from '../main/database';
import {
  ARTIFACT_KIND_SPECS, ARTIFACT_VERSION_CODES, GLOBAL_SCOPE_KEY,
  artifactUid, blocksNewDecisions, canTransition, isDeclaredDependency, parseArtifactUid, propagateStatus,
  type ArtifactKind, type ArtifactStatus, type PropagatedStatus,
} from '../shared/contracts/artifact-version';
import { contentSha256, hashRefFromHex } from '../shared/contracts/canonical-hash';
import { WINDOW_FEATURE_SCHEMA_CURRENT_HASH, WINDOW_FEATURE_SCHEMA_VERSION } from '../shared/ml/window-feature-schema';
import { buildMechanismSchemaContent } from '../shared/contracts/mechanism-fragment';

export class ArtifactVersionError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'ArtifactVersionError';
    this.code = code;
  }
}

export interface RegisterArtifactInput {
  kind: ArtifactKind;
  /** `PROCESS` 作用域必填 process_code；`GLOBAL`/`INSTANCE` 可省略。 */
  scopeKey?: string | null;
  /** 内容本体。与 `contentSha256` 二选一：给本体则由本服务算哈希并落规范化 JSON。 */
  content?: unknown;
  /** 已在别处算好的裸十六进制摘要（用于把存量 `*_sha256` 列纳入契约而不重算）。 */
  contentSha256?: string;
  /** 指回业务主键（如 `decision_run_manifests.id`），仅供追溯，不参与身份。 */
  businessRef?: string | null;
  createdBy: string;
  /** 本工件钉住的上游工件 uid。种类必须是已声明的直接上游，否则拒绝。 */
  upstream?: readonly string[];
  /** 是否要求上游全部 ACTIVE。默认 true——用已知过期的上游生成新工件是决策错误。 */
  requireActiveUpstream?: boolean;
}

export interface ArtifactVersionRow {
  artifact_uid: string;
  kind: ArtifactKind;
  scope_key: string;
  content_sha256: string;
  content_json: string | null;
  business_ref: string | null;
  status: ArtifactStatus;
  superseded_by: string | null;
  created_by: string;
  created_at: string;
  invalidation_id: string | null;
  invalidated_at: string | null;
  invalidation_reason: string | null;
}

export interface ArtifactImpact {
  root_uid: string;
  /** 受影响的下游 uid，按种类拓扑序内再按 uid 升序，供审计哈希稳定。 */
  affected_uids: string[];
  by_kind: Record<string, string[]>;
}

export interface PinStatus {
  upstream_uid: string;
  kind: ArtifactKind;
  present: boolean;
  status: ArtifactStatus | null;
  ok: boolean;
}

// ─────────────────────────────────────────────────────────────────────────────
// 工具
// ─────────────────────────────────────────────────────────────────────────────

function nonEmpty(value: unknown, label: string): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) throw new ArtifactVersionError(ARTIFACT_VERSION_CODES.SCOPE_REQUIRED, `${label} 不能为空`);
  return text;
}

function resolveScopeKey(kind: ArtifactKind, raw: string | null | undefined): string {
  const spec = ARTIFACT_KIND_SPECS[kind];
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (spec.scope === 'PROCESS') {
    if (!text) {
      throw new ArtifactVersionError(
        ARTIFACT_VERSION_CODES.SCOPE_REQUIRED,
        `${spec.label} 是按工艺分版本的工件，scopeKey（process_code）必填。缺工艺的版本锚会让 A 工艺的改动误伤 B 工艺的历史结论`,
      );
    }
    return text;
  }
  return text || GLOBAL_SCOPE_KEY;
}

// ─────────────────────────────────────────────────────────────────────────────
// 版本锚计算：从当前库算出四类根工件的内容
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 图谱定义版本内容。**刻意不读 `graph_snapshots`**：该表自 v13 建表以来
 * `src/` 内无任何写入方，读它只会得到空集并伪造出一个"稳定"的空哈希。
 *
 * 只取影响下游语义的列，不取坐标（`x`/`y`）与时间戳——挪动一个节点的画布位置
 * 不应该让历史决策全部过期。这是刻意的取舍，改动它必须升本契约版本。
 */
function definitionEpoch(db: Database.Database, kind: ArtifactKind, scope: string): number {
  // 旧只读数据库/根锚单元夹具没有 v125；历史内容不因读取而被改写。
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='evidence_definition_epochs'").get()) return 0;
  return (db.prepare('SELECT COUNT(*) AS n FROM evidence_definition_epochs WHERE kind=? AND scope_key=?')
    .get(kind, scope) as { n: number }).n;
}

export function computeGraphRevisionContent(db: Database.Database, processCode: string): Record<string, unknown> {
  const pc = nonEmpty(processCode, 'processCode');
  const nodes = db.prepare(`
    SELECT node_id, node_type, node_code, display_name, z, unit, linked_field_code,
           equipment_class, parent_area_code, parent_stage_code, physical_constraints_json, class_attrs_json
      FROM cp_graph_nodes
     WHERE is_active = 1 AND process_code = ?
     ORDER BY node_id`).all(pc) as Array<Record<string, unknown>>;
  const nodeIds = nodes.map(n => String(n.node_id));
  const edges = nodeIds.length === 0 ? [] : db.prepare(`
    SELECT e.edge_id, e.from_node, e.to_node, e.edge_type, e.from_port, e.to_port,
           e.medium, e.flow_quantity, e.flow_unit, e.linked_flow_field_code, e.is_feedback_loop,
           e.design_temperature, e.design_pressure, e.design_params_json
      FROM cp_graph_edges e
     WHERE e.is_active = 1
       AND e.from_node IN (${nodeIds.map(() => '?').join(',')})
       AND e.to_node   IN (${nodeIds.map(() => '?').join(',')})
     ORDER BY e.edge_id`).all(...nodeIds, ...nodeIds) as Array<Record<string, unknown>>;
  const bindings = nodeIds.length === 0 ? [] : db.prepare(`
    SELECT node_id, field_code, sort_order, is_external_send
      FROM cp_graph_node_metrics
     WHERE node_id IN (${nodeIds.map(() => '?').join(',')})
     ORDER BY node_id, field_code`).all(...nodeIds) as Array<Record<string, unknown>>;
  return {
    contract: 'graph_revision.v2', definition_epoch: definitionEpoch(db, 'GRAPH_REVISION', pc),
    process_code: pc,
    nodes: nodes.map(normalizeRow),
    edges: edges.map(normalizeRow),
    field_bindings: bindings.map(normalizeRow),
    areas: (db.prepare('SELECT area_code,area_name,area_segment FROM cp_graph_area_defs WHERE process_code=? ORDER BY area_code').all(pc) as Array<Record<string,unknown>>).map(normalizeRow),
    stages: (db.prepare('SELECT stage_code,stage_name,area_code FROM cp_graph_stage_defs WHERE process_code=? ORDER BY stage_code').all(pc) as Array<Record<string,unknown>>).map(normalizeRow),
  };
}

/** 字段语义集内容（G2 交付的语义列）。 */
export function computeFieldSemanticSetContent(db: Database.Database, processCode: string): Record<string, unknown> {
  const pc = nonEmpty(processCode, 'processCode');
  const rows = db.prepare(`
    SELECT field_code, unit, variable_role, is_manipulable, can_ml_input, normal_range_min, normal_range_max, max_step_change,
           semantic_id, semantic_revision, quantity_kind, canonical_unit,
           value_semantics, instrument_role, decision_role, medium, phase,
           basis_mass_or_molar, basis_dry_or_wet, basis_actual_or_standard,
           basis_ref_temperature_c, basis_ref_pressure_kpa,
           mapping_status, mapping_confidence, source_profile_id, source_tag, asset_id
      FROM field_dictionary
     WHERE process_code = ?
     ORDER BY field_code`).all(pc) as Array<Record<string, unknown>>;
  const classes = db.prepare(`SELECT c.field_code,c.classification,c.enabled,c.restore_whitelist,c.external_send_allowed
    FROM field_classification c JOIN field_dictionary d ON d.field_code=c.field_code AND d.process_code=?
    ORDER BY c.field_code`).all(pc) as Array<Record<string,unknown>>;
  return { contract: 'field_semantic_set.v2', definition_epoch: definitionEpoch(db, 'FIELD_SEMANTIC_SET', pc),
    process_code: pc, fields: rows.map(normalizeRow), classifications: classes.map(normalizeRow) };
}

/** 单位与量纲集内容（全局）。 */
export function computeUnitSetContent(db: Database.Database): Record<string, unknown> {
  const conversions = db.prepare(`
    SELECT from_unit, to_unit, factor, offset, dimension, pack_id
      FROM unit_conversions ORDER BY dimension, from_unit, to_unit, pack_id`).all() as Array<Record<string, unknown>>;
  const dimensions = db.prepare(`
    SELECT standard_field_type, m_exp, l_exp, t_exp, theta_exp, dimensionless, pack_id
      FROM field_type_dimensions ORDER BY standard_field_type, pack_id`).all() as Array<Record<string, unknown>>;
  return {
    contract: 'unit_set.v2', definition_epoch: definitionEpoch(db, 'UNIT_SET', GLOBAL_SCOPE_KEY),
    units: (db.prepare('SELECT unit_code,dimension,convertible,pack_id FROM units ORDER BY unit_code,pack_id').all() as Array<Record<string,unknown>>).map(normalizeRow),
    conversions: conversions.map(normalizeRow),
    dimensions: dimensions.map(normalizeRow),
  };
}

/**
 * 约束规则集内容。范围 = 作用于该工艺的启用规则 + 全局作用域启用规则。
 * **只取启用的**：禁用一条规则等于放宽准入，那必须是一个新版本；
 * 而把禁用规则也纳入内容，则改动一条从未生效的规则也会让全部历史结论过期。
 */
export function computeConstraintSetContent(db: Database.Database, processCode: string): Record<string, unknown> {
  const pc = nonEmpty(processCode, 'processCode');
  const rows = db.prepare(`
    SELECT rule_code, rule_name, rule_type, target_scope_type, target_scope_code, trigger_expression, binding_form, binding_json,
           lower_bound, upper_bound, priority_level, hit_action, pack_id, source
      FROM constraint_rules r CROSS JOIN (SELECT ? AS pc) p
     WHERE r.enabled=1 AND ${evidenceRuleScopeSql('r','p.pc')}
     ORDER BY rule_code`).all(pc) as Array<Record<string, unknown>>;
  const limits = db.prepare(`SELECT l.param_code,l.min_value,l.max_value,l.unit FROM industrial_limits l
    JOIN field_dictionary d ON d.field_code=l.param_code AND d.process_code=?
    WHERE l.enabled=1 ORDER BY l.param_code`).all(pc) as Array<Record<string,unknown>>;
  // C1 的约束根锚，不是求解用的 Compiled ConstraintSet。旧锚没有下列来源，
  // 不能再证明今天的约束；保留其内容与历史快照，不把旧摘要改写成新摘要。
  // 与 compileForProcess 的 activeScope 一致：空归属为共享，剔除停用/异工艺。
  const belongs = (row: Record<string, unknown>): boolean => {
    const scope = String(row.process_code ?? '').trim();
    return !scope || scope === pc;
  };
  const expressions = db.prepare(`SELECT id,name,process_code,expr_json,severity
    FROM expression_rules WHERE enabled=1 ORDER BY id`).all() as Array<Record<string,unknown>>;
  // 占位符标签可携带目标单位，内置公式还按名称、builtin、pack_id 选用单位契约。
  const mechanisms = db.prepare(`SELECT id,name,process_code,expr_json,binding_json,placeholder_labels_json,
      criterion_type,deviation_pct,range_lo,range_hi,severity,builtin,pack_id
    FROM mechanism_correlations WHERE enabled=1 ORDER BY id`).all() as Array<Record<string,unknown>>;
  const ranges = db.prepare(`SELECT field_code,process_code,unit,standard_field_type,safe_range_min,safe_range_max,constraint_type
    FROM field_dictionary WHERE (process_code=? OR process_code IS NULL)
      AND (safe_range_min IS NOT NULL OR safe_range_max IS NOT NULL) ORDER BY field_code`).all(pc) as Array<Record<string,unknown>>;
  return { contract: 'constraint_set.v3', definition_epoch: definitionEpoch(db, 'CONSTRAINT_SET', pc),
    process_code: pc, rules: rows.map(normalizeRow), limits: limits.map(normalizeRow),
    expressions: expressions.filter(belongs).map(normalizeRow), mechanisms: mechanisms.filter(belongs).map(normalizeRow),
    field_ranges: ranges.map(normalizeRow) };
}

/** 特征契约身份沿用 M9 已冻结的哈希，本服务不另算一份。 */
export function featureSchemaSha256(): string {
  return WINDOW_FEATURE_SCHEMA_CURRENT_HASH;
}
export function featureSchemaVersion(): string {
  return WINDOW_FEATURE_SCHEMA_VERSION;
}

/**
 * SQLite 行 → 可规范化的纯 JSON。`REAL`/`INTEGER`/`TEXT`/`NULL` 之外
 * better-sqlite3 只可能给出 `Buffer`（BLOB），这里显式转十六进制而不是让它抛错。
 */
function normalizeRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (value === undefined) { out[key] = null; continue; }
    if (value instanceof Uint8Array) { out[key] = Buffer.from(value).toString('hex'); continue; }
    if (typeof value === 'number' && !Number.isFinite(value)) { out[key] = null; continue; }
    out[key] = value as unknown;
  }
  return out;
}

/** v74 以前虽已有快照表，但没有 v2 生命周期列；旧库不得因此被误判为同步成功。 */
function hasEvidenceSnapshotV2Lifecycle(db: Database.Database): boolean {
  const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='production_evidence_snapshots'").get();
  if (!table) return false;
  const columns = new Set(
    (db.prepare('PRAGMA table_info(production_evidence_snapshots)').all() as Array<{ name: string }>).map(row => row.name),
  );
  return ['snapshot_contract_version', 'snapshot_status', 'artifact_uid', 'invalidated_at', 'invalidation_reason']
    .every(column => columns.has(column));
}

// ─────────────────────────────────────────────────────────────────────────────
// 服务
// ─────────────────────────────────────────────────────────────────────────────

export class ArtifactVersionService {
  /**
   * 注册（或复用）一个工件版本。**幂等**：同 kind + 同 scope + 同内容 = 同 uid，
   * 重复注册复用既有行，不新建、不改写既有行的创建者与时间。
   *
   * 整个操作在一个事务里：工件行、依赖边、上游状态校验同成同败。
   */
  register(input: RegisterArtifactInput, database?: Database.Database): string {
    const db = database ?? getDatabase();
    const spec = ARTIFACT_KIND_SPECS[input.kind];
    if (!spec) throw new ArtifactVersionError(ARTIFACT_VERSION_CODES.UNKNOWN_KIND, `未知工件种类 ${String(input.kind)}`);
    if (!spec.implemented) {
      throw new ArtifactVersionError(
        ARTIFACT_VERSION_CODES.KIND_NOT_IMPLEMENTED,
        `${spec.label} 尚无生产方（归属 ${spec.ownerTask}）。契约已冻结不等于能力已具备，拒绝注册空壳版本`,
      );
    }
    const scopeKey = resolveScopeKey(input.kind, input.scopeKey);
    const createdBy = nonEmpty(input.createdBy, 'createdBy');
    if (input.content === undefined && !input.contentSha256) {
      throw new ArtifactVersionError(ARTIFACT_VERSION_CODES.IMMUTABLE_CONTENT, 'content 与 contentSha256 必须给一个');
    }
    const sha = input.content === undefined
      ? hashRefFromHex(String(input.contentSha256)).slice(7)
      : contentSha256(input.content);
    const contentJson = input.content === undefined ? null : JSON.stringify(input.content);
    const uid = artifactUid(input.kind, scopeKey, sha);
    const upstream = Array.from(new Set(input.upstream ?? [])).sort();
    const requireActive = input.requireActiveUpstream !== false;

    const tx = db.transaction(() => {
      for (const upUid of upstream) {
        const parsed = parseArtifactUid(upUid);
        if (!parsed) throw new ArtifactVersionError(ARTIFACT_VERSION_CODES.UPSTREAM_NOT_FOUND, `上游 uid 格式非法：${upUid}`);
        if (!isDeclaredDependency(input.kind, parsed.kind)) {
          throw new ArtifactVersionError(
            ARTIFACT_VERSION_CODES.UNDECLARED_DEPENDENCY,
            `${spec.label} 未声明依赖 ${ARTIFACT_KIND_SPECS[parsed.kind]?.label ?? parsed.kind}。越级或反向连边会让失效传播的终止性失去证明`,
          );
        }
        if (upUid === uid) {
          throw new ArtifactVersionError(ARTIFACT_VERSION_CODES.INSTANCE_CYCLE, '工件不能依赖自身');
        }
        const row = db.prepare('SELECT status FROM artifact_versions WHERE artifact_uid = ?').get(upUid) as { status: ArtifactStatus } | undefined;
        if (!row) throw new ArtifactVersionError(ARTIFACT_VERSION_CODES.UPSTREAM_NOT_FOUND, `上游工件不存在：${upUid}`);
        if (requireActive && blocksNewDecisions(row.status)) {
          throw new ArtifactVersionError(
            ARTIFACT_VERSION_CODES.UPSTREAM_NOT_ACTIVE,
            `上游 ${upUid} 当前为 ${row.status}，不得作为新工件的依据`,
          );
        }
      }
      const now = new Date().toISOString();
      db.prepare(`INSERT OR IGNORE INTO artifact_versions
        (artifact_uid, kind, scope_key, content_sha256, content_json, business_ref, status, created_by, created_at)
        VALUES (?,?,?,?,?,?, 'ACTIVE', ?, ?)`)
        .run(uid, input.kind, scopeKey, sha, contentJson, input.businessRef ?? null, createdBy, now);
      const insertEdge = db.prepare(`INSERT OR IGNORE INTO artifact_dependency_edges
        (downstream_uid, upstream_uid, created_at) VALUES (?,?,?)`);
      for (const upUid of upstream) insertEdge.run(uid, upUid, now);
    });
    tx();
    return uid;
  }

  get(uid: string, database?: Database.Database): ArtifactVersionRow | null {
    const db = database ?? getDatabase();
    return (db.prepare('SELECT * FROM artifact_versions WHERE artifact_uid = ?').get(uid) as ArtifactVersionRow | undefined) ?? null;
  }

  /** 某种类 + 作用域当前的 ACTIVE 版本（最多一个——`supersede` 保证）。 */
  resolveCurrent(kind: ArtifactKind, scopeKey: string | null | undefined, database?: Database.Database): ArtifactVersionRow | null {
    const db = database ?? getDatabase();
    const scope = resolveScopeKey(kind, scopeKey);
    return (db.prepare(`SELECT * FROM artifact_versions
       WHERE kind = ? AND scope_key = ? AND status = 'ACTIVE'
       ORDER BY created_at DESC, artifact_uid DESC LIMIT 1`).get(kind, scope) as ArtifactVersionRow | undefined) ?? null;
  }

  /**
   * 把同作用域的旧 ACTIVE 版本标为 `SUPERSEDED`。**不传播**——
   * 引用旧版本的历史工件引用的正是它应该引用的东西（见契约 §失效传播语义）。
   */
  supersedeOlder(kind: ArtifactKind, scopeKey: string | null | undefined, keepUid: string, database?: Database.Database): number {
    const db = database ?? getDatabase();
    const scope = resolveScopeKey(kind, scopeKey);
    return db.prepare(`UPDATE artifact_versions
      SET status='SUPERSEDED', superseded_by=?
      WHERE kind=? AND scope_key=? AND status='ACTIVE' AND artifact_uid<>?`)
      .run(keepUid, kind, scope, keepUid).changes;
  }

  /**
   * 只读影响面：从根工件沿依赖边向下游做**传递闭包**。
   * 与执行共用同一段推导，避免"预览说 3 条、执行波及 7 条"。
   * 已经是 REVOKED 的下游不再纳入（终态，无可再降）。
   */
  previewInvalidation(rootUid: string, database?: Database.Database): ArtifactImpact {
    const db = database ?? getDatabase();
    const stmt = db.prepare(`SELECT d.downstream_uid AS uid, v.kind AS kind, v.status AS status
      FROM artifact_dependency_edges d
      INNER JOIN artifact_versions v ON v.artifact_uid = d.downstream_uid
      WHERE d.upstream_uid = ?`);
    const seen = new Set<string>();
    const byKind: Record<string, string[]> = {};
    const queue = [rootUid];
    // 依赖边受种类 DAG 约束（register 拒绝未声明的边），故闭包必然终止；
    // `seen` 同时兜住存量数据里可能存在的重复边。
    while (queue.length > 0) {
      const current = queue.shift() as string;
      for (const row of stmt.all(current) as Array<{ uid: string; kind: string; status: ArtifactStatus }>) {
        if (seen.has(row.uid) || row.status === 'REVOKED') continue;
        seen.add(row.uid);
        (byKind[row.kind] ??= []).push(row.uid);
        queue.push(row.uid);
      }
    }
    for (const list of Object.values(byKind)) list.sort();
    return { root_uid: rootUid, affected_uids: [...seen].sort(), by_kind: byKind };
  }

  /**
   * 执行失效传播。根工件本身与全部传递下游同事务标记；影响面与其哈希入审计行。
   * `STALE` 不覆盖已经 `STALE`/`SUPERSEDED` 的行以外的状态——跃迁合法性由
   * `canTransition` 逐行判定，非法跃迁**跳过**而不是让整个传播失败
   * （下游状态各异是常态，一条终态行不应阻断其余传播）。
   */
  propagate(
    input: { rootUid: string; targetStatus: PropagatedStatus; reason: string; actor: string; trigger?: string },
    database?: Database.Database,
  ): { invalidation_id: string; impact: ArtifactImpact; changed: number } {
    const db = database ?? getDatabase();
    const rootUid = nonEmpty(input.rootUid, 'rootUid');
    const reason = nonEmpty(input.reason, 'reason');
    const actor = nonEmpty(input.actor, 'actor');
    if (input.targetStatus !== 'STALE' && input.targetStatus !== 'REVOKED') {
      throw new ArtifactVersionError(ARTIFACT_VERSION_CODES.ILLEGAL_TRANSITION, 'targetStatus 只能是 STALE 或 REVOKED');
    }
    const root = this.get(rootUid, db);
    if (!root) throw new ArtifactVersionError(ARTIFACT_VERSION_CODES.UPSTREAM_NOT_FOUND, `工件不存在：${rootUid}`);
    const impact = this.previewInvalidation(rootUid, db);
    const invalidationId = randomUUID();
    const impactJson = JSON.stringify(impact);
    const impactSha = contentSha256(impact);
    const now = new Date().toISOString();
    let changed = 0;
    const tx = db.transaction(() => {
      db.prepare(`INSERT INTO artifact_invalidations
        (invalidation_id, root_uid, trigger, target_status, reason, impact_json, impact_sha256, actor, created_at)
        VALUES (?,?,?,?,?,?,?,?,?)`)
        .run(invalidationId, rootUid, input.trigger ?? 'MANUAL', input.targetStatus, reason, impactJson, impactSha, actor, now);
      const mark = db.prepare(`UPDATE artifact_versions
        SET status=?, invalidation_id=?, invalidated_at=?, invalidation_reason=?
        WHERE artifact_uid=?`);
      // 根工件取输入状态，下游一律经 `propagateStatus` 推导——传播规则只有那一个实现点，
      // 这里不再平行地"直接用 targetStatus"，否则改规则时会漏改其中一处。
      for (const [index, uid] of [rootUid, ...impact.affected_uids].entries()) {
        const row = this.get(uid, db);
        if (!row) continue;
        const next = index === 0 ? input.targetStatus : propagateStatus(input.targetStatus);
        // 非法跃迁**跳过**而不是让整个传播失败：下游状态各异是常态，
        // 一条已达终态的行不应挡住其余下游的标记。
        if (!canTransition(row.status, next)) continue;
        const artifactChanged = mark.run(next, invalidationId, now, reason, uid).changes;
        if (artifactChanged !== 1) {
          throw new ArtifactVersionError('ARTIFACT_INVALIDATION_UPDATE_MISMATCH', `工件 ${uid} 失效更新未精确命中一行`);
        }
        changed += artifactChanged;
        if (row.kind === 'EVIDENCE_SNAPSHOT' && hasEvidenceSnapshotV2Lifecycle(db)) {
          const snapshotChanged = db.prepare(`UPDATE production_evidence_snapshots
            SET snapshot_status=?, invalidated_at=?, invalidation_reason=?
            WHERE snapshot_contract_version=2 AND artifact_uid=?`)
            .run(next, now, reason, uid).changes;
          if (snapshotChanged !== 1) {
            throw new ArtifactVersionError(
              'EVIDENCE_SNAPSHOT_BUSINESS_UPDATE_MISMATCH',
              `EVIDENCE_SNAPSHOT 工件 ${uid} 未精确对应一行 v2 生产证据快照`,
            );
          }
        }
      }
    });
    tx();
    return { invalidation_id: invalidationId, impact, changed };
  }

  /**
   * 复现前置校验：该工件钉住的每个上游是否仍存在且未被撤销。
   * 这是"决策收据可验证"的最小实现——收据本身不可重算，能验的只有它的钉。
   */
  verifyPins(uid: string, database?: Database.Database): { ok: boolean; pins: PinStatus[] } {
    const db = database ?? getDatabase();
    const rows = db.prepare(`SELECT upstream_uid FROM artifact_dependency_edges
      WHERE downstream_uid=? ORDER BY upstream_uid`).all(uid) as Array<{ upstream_uid: string }>;
    const pins: PinStatus[] = rows.map(row => {
      const parsed = parseArtifactUid(row.upstream_uid);
      const upstream = this.get(row.upstream_uid, db);
      return {
        upstream_uid: row.upstream_uid,
        kind: (parsed?.kind ?? 'GRAPH_REVISION') as ArtifactKind,
        present: !!upstream,
        status: upstream?.status ?? null,
        // 复现只被撤销毁掉；SUPERSEDED/STALE 的上游仍可复现当时的结论。
        ok: !!upstream && upstream.status !== 'REVOKED',
      };
    });
    return { ok: pins.every(pin => pin.ok), pins };
  }

  /** 内容与登记摘要是否仍一致（只对存了 content_json 的工件可验）。 */
  verifyContent(uid: string, database?: Database.Database): { verifiable: boolean; ok: boolean } {
    const row = this.get(uid, database);
    if (!row || row.content_json === null) return { verifiable: false, ok: false };
    let parsed: unknown;
    try { parsed = JSON.parse(row.content_json); } catch { return { verifiable: true, ok: false }; }
    return { verifiable: true, ok: contentSha256(parsed) === row.content_sha256 };
  }

  /**
   * 一步登记当前根锚（图谱 / 语义 / 单位 / 约束 / 机理规范）并顶替旧版本。
   * 供 `run-manifest-service` 与后续 C1 快照复用，避免每个消费者各写一遍 SQL。
   */
  ensureCurrentAnchors(
    processCode: string,
    createdBy: string,
    database?: Database.Database,
  ): { graph: string; semantics: string; units: string; constraints: string; mechanism: string } {
    const db = database ?? getDatabase();
    const pc = nonEmpty(processCode, 'processCode');
    const register = (kind: ArtifactKind, scope: string, content: unknown, upstream: readonly string[] = []): string => {
      const uid = this.register({ kind, scopeKey: scope, content, createdBy, upstream }, db);
      this.supersedeOlder(kind, scope, uid, db);
      return uid;
    };
    const units = register('UNIT_SET', GLOBAL_SCOPE_KEY, computeUnitSetContent(db));
    const mechanism = register('MECHANISM_SCHEMA', GLOBAL_SCOPE_KEY, { ...buildMechanismSchemaContent(), unit_artifact_uid: units }, [units]);
    return {
      graph: register('GRAPH_REVISION', pc, computeGraphRevisionContent(db, pc)),
      semantics: register('FIELD_SEMANTIC_SET', pc, computeFieldSemanticSetContent(db, pc)),
      units,
      constraints: register('CONSTRAINT_SET', pc, computeConstraintSetContent(db, pc)),
      mechanism,
    };
  }
}

export const artifactVersionService = new ArtifactVersionService();
