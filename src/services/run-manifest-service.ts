import Database from 'better-sqlite3';
import crypto from 'crypto';
import os from 'os';
import { safeStorage } from 'electron';
import { getDatabase } from '../main/database';
import { stableContentSha256 } from './workflow-service';
import { canonicalJson } from '../shared/contracts/canonical-hash';

export type ManifestEntityType = 'scaleup_run' | 'whatif_snapshot' | 'offline_import';

export interface RunManifestInput {
  entityType: ManifestEntityType;
  entityId: number;
  taskId?: number | null;
  inputSnapshot: unknown;
  modelVersion?: string | null;
  modelPool?: unknown;
  graphSnapshotId?: number | null;
  graphSha256?: string | null;
  ruleSet?: unknown;
  unitSet?: unknown;
  settings?: Record<string, unknown>;
  algorithmVersion?: string | null;
  sourceManifestId?: number | null;
  /** V6.2 C6：把正式生产证据快照作为本次运行清单的事实输入。 */
  evidenceSnapshotId?: string | null;
  evidenceSnapshotArtifactUid?: string | null;
  /**
   * V6.2 G3：本次运行所属工艺。给了就自动登记并钉住当时的图谱/语义/单位/约束版本；
   * 不给则退回按 taskId 解析，仍解析不到就如实留空（不伪造一个"全局"锚）。
   */
  processCode?: string | null;
}

export interface DecisionRunManifest {
  id: number;
  entity_type: ManifestEntityType;
  entity_id: number;
  task_id: number | null;
  input_snapshot_sha256: string;
  model_version: string | null;
  model_pool_sha256: string | null;
  graph_snapshot_id: number | null;
  graph_sha256: string | null;
  rule_set_sha256: string | null;
  unit_set_sha256: string | null;
  settings_json: string;
  algorithm_version: string | null;
  manifest_sha256: string;
  source_manifest_id: number | null;
  /** V6.2 G3：本清单在工件登记中的身份；低于 v71 的库或无工艺归属时为 null。 */
  compiler_artifact_uid: string | null;
  evidence_snapshot_id: string | null;
  evidence_snapshot_artifact_uid: string | null;
  created_at: string;
  snapshot?: DecisionRunSnapshot;
}

export interface DecisionRunSnapshot {
  schema_version: number;
  payload: Record<string, unknown>;
  payload_sha256: string;
  encryption_mode: string;
  integrity_ok: boolean;
  created_at: string;
}

/** G3：本次清单钉住的根锚。`uids` 为 null 表示当前库/输入不足以登记版本，如实留空。 */
interface ManifestAnchors {
  processCode: string | null;
  graphSha256: string | null;
  ruleSetSha256: string | null;
  unitSetSha256: string | null;
  uids: { graph: string; semantics: string; units: string; constraints: string; mechanism: string } | null;
}

function positiveId(value: unknown, name: string): number {
  const id = parseInt(String(value), 10);
  if (!Number.isFinite(id) || id <= 0) throw new Error(`${name} 必须是正整数`);
  return id;
}

/** Historical storage bytes now share the canonical implementation; their hash format remains unchanged. */
function stableJson(value: unknown): string { return canonicalJson(value); }

/**
 * R1 内容快照只在本机保存。优先使用 OS safeStorage；无桌面 keystore 的测试/降级环境
 * 使用机器绑定 AES-GCM，绝不把 C 类字段或凭据原文直接写进 SQLite。
 */
function fallbackKey(): Buffer {
  return crypto.createHash('sha256').update(`gongzhice-run-manifest-v1|${os.hostname()}|${os.userInfo().username || ''}`).digest();
}

function encryptLocal(value: string): { value: string; mode: 'safeStorage' | 'aes-gcm' } {
  try {
    if (safeStorage && safeStorage.isEncryptionAvailable && safeStorage.isEncryptionAvailable()) {
      return { value: `enc:${safeStorage.encryptString(value).toString('base64')}`, mode: 'safeStorage' };
    }
  } catch { /* Electron safeStorage may be absent during node tests. */ }
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', fallbackKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return { value: `aes:${Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64')}`, mode: 'aes-gcm' };
}

function sensitiveCodes(db: Database.Database): Set<string> {
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='field_classification'").get();
  if (!exists) return new Set();
  const rows = db.prepare("SELECT field_code FROM field_classification WHERE classification='C' AND (enabled IS NULL OR enabled=1)").all() as Array<{ field_code: string }>;
  return new Set(rows.map(row => row.field_code));
}

function protectSensitive(value: unknown, protectedCodes: Set<string>, inheritedSensitive = false): { value: unknown; modes: Set<string> } {
  const modes = new Set<string>();
  if (Array.isArray(value)) {
    const items = value.map(item => { const r = protectSensitive(item, protectedCodes, inheritedSensitive); r.modes.forEach(m => modes.add(m)); return r.value; });
    return { value: items, modes };
  }
  if (!value || typeof value !== 'object') {
    if (!inheritedSensitive || value === null || typeof value === 'boolean') return { value, modes };
    const encrypted = encryptLocal(String(value)); modes.add(encrypted.mode);
    return { value: { protected: true, value: encrypted.value }, modes };
  }
  const obj = value as Record<string, unknown>;
  const code = typeof obj.field_code === 'string' ? obj.field_code : null;
  const sensitiveObject = inheritedSensitive || (code !== null && protectedCodes.has(code));
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(obj).sort()) {
    const credential = /(?:api_?key|password|secret|access_?token|refresh_?token)/i.test(key);
    const protect = sensitiveObject && /(?:value|actual_value|value_number|value_text|raw_value|original_value)$/i.test(key);
    const r = protectSensitive(obj[key], protectedCodes, credential || protect);
    r.modes.forEach(m => modes.add(m)); out[key] = r.value;
  }
  return { value: out, modes };
}


/**
 * R48: old what-if, scale-up and offline writers know a task id, not a snapshot id.
 * Only an unambiguous frozen batch input of the SAME task/process/version is eligible.
 * A missing pin leaves the existing historical run non-authoritative; never fabricate
 * a production snapshot, repin a replay, or upgrade an unrelated deduction run.
 */
function implicitBatchPin(db: Database.Database, input: RunManifestInput, taskId: number|null, anchors: ManifestAnchors) {
  if (!taskId || !anchors.uids || !anchors.processCode || input.sourceManifestId != null ||
      input.evidenceSnapshotId != null || input.evidenceSnapshotArtifactUid != null ||
      !((input.entityType === 'whatif_snapshot' && input.algorithmVersion === 'v5.5-whatif-v1') ||
        (input.entityType === 'scaleup_run' && input.algorithmVersion === 'v5.5-scaleup-v1') ||
        (input.entityType === 'offline_import' && input.algorithmVersion === 'offline-gateway-v2'))) return null;
  if (!db.prepare("SELECT 1 FROM pragma_table_info('production_evidence_snapshots') WHERE name='snapshot_status'").get()) return null;
  const heads = db.prepare(`SELECT s.id,s.snapshot_sha256,s.artifact_uid,s.batch_id,a.status,a.content_sha256
    FROM production_evidence_snapshots s
    JOIN analysis_tasks t ON t.id=s.task_id AND t.process_code=s.process_code AND t.production_batch_id=s.batch_id
    JOIN production_batches b ON b.id=s.batch_id AND b.process_code=s.process_code AND b.status='confirmed'
    LEFT JOIN artifact_versions a ON a.artifact_uid=s.artifact_uid AND a.kind='EVIDENCE_SNAPSHOT'
    WHERE s.task_id=? AND s.process_code=? AND s.snapshot_contract_version=2
      AND s.recommendation_id IS NULL AND s.superseded_by_snapshot_id IS NULL`).all(taskId,anchors.processCode) as
    {id:string; snapshot_sha256:string; artifact_uid:string; batch_id:string; status:string;content_sha256:string}[];
  if (heads.length !== 1 || heads[0].status !== 'ACTIVE' || heads[0].content_sha256 !== heads[0].snapshot_sha256) return null;
  const head = heads[0];
  const { readPinnedProductionEvidence } = require('./pinned-production-evidence') as typeof import('./pinned-production-evidence');
  const pin = readPinnedProductionEvidence(db,taskId,head.id,head.snapshot_sha256);
  const f = pin.frozen;
  if (pin.current_status !== 'VALID' || pin.invalidated_at || pin.invalidation_reason ||
      !['QUALIFIED','CONDITIONAL','EXPERIMENTAL'].includes(pin.frozen_status) ||
      pin.frozen_gate?.scope !== 'BATCH_INPUT' || f.process_code !== anchors.processCode ||
      f.production_batch_id !== head.batch_id || f.recommendation_id !== null ||
      f.anchors.graph.artifact_uid !== anchors.uids.graph || f.anchors.units.artifact_uid !== anchors.uids.units ||
      f.anchors.field_semantics.artifact_uid !== anchors.uids.semantics ||
      f.anchors.constraints.artifact_uid !== anchors.uids.constraints) return null;
  return head;
}

/** 不可变运行清单：所有 hash 都基于递归键排序，不依赖调用方对象属性插入顺序。 */
export class RunManifestService {
  create(input: RunManifestInput): DecisionRunManifest {
    const db = getDatabase();
    const id = this.createOn(db, input);
    return this.getById(id)!;
  }

  /** 供业务服务在自身事务中调用；返回 manifest id，失败会让外层事务完整回滚。 */
  createOn(db: Database.Database, input: RunManifestInput): number {
    if (!['scaleup_run', 'whatif_snapshot', 'offline_import'].includes(input.entityType)) throw new Error('manifest entity_type 不合法');
    const entityId = positiveId(input.entityId, 'entityId');
    const taskId = input.taskId == null ? null : positiveId(input.taskId, 'taskId');
    const baseSettings = input.settings && typeof input.settings === 'object' && !Array.isArray(input.settings) ? input.settings : {};
    // V6.0 G3c 闭环（方案 B，零补迁）：把当时最新的配置版本号（MAX(configuration_version)）
    // 塞进已固化的 settings_json，作为「历史某条建议在哪个配置版本下生成」的人类可读追溯锚。
    // 内容级真相仍是 rule_set_sha256/unit_set_sha256（防篡改）；此列仅供人读与 JOIN 替代。
    const settings: Record<string, unknown> = 'config_version' in (baseSettings as Record<string, unknown>)
      ? { ...(baseSettings as Record<string, unknown>) }
      : { ...(baseSettings as Record<string, unknown>), config_version: this.readCurrentConfigVersion(db) };
    // V6.2 G3：登记当时的根锚。此前 graph/rule/unit 三列在生产库里恒为 NULL
    // （scaleup 显式传 null，whatif 与离线导入连传都不传），"上游变了→历史决策失效"
    // 因此从来没有输入。这里补上，缺工艺时如实留空而不是编一个全局锚。
    const anchors = this.resolveAnchors(db, input, taskId);
    const batchPin = implicitBatchPin(db, input, taskId, anchors);
    const payload = {
      entity_type: input.entityType, entity_id: entityId, task_id: taskId,
      input_snapshot_sha256: stableContentSha256(input.inputSnapshot),
      model_version: input.modelVersion || null,
      model_pool_sha256: input.modelPool === undefined ? null : stableContentSha256(input.modelPool),
      graph_snapshot_id: input.graphSnapshotId == null ? null : positiveId(input.graphSnapshotId, 'graphSnapshotId'),
      graph_sha256: input.graphSha256 || anchors.graphSha256,
      rule_set_sha256: input.ruleSet === undefined ? anchors.ruleSetSha256 : stableContentSha256(input.ruleSet),
      unit_set_sha256: input.unitSet === undefined ? anchors.unitSetSha256 : stableContentSha256(input.unitSet),
      settings_json: stableJson(settings),
      algorithm_version: input.algorithmVersion || null,
      source_manifest_id: input.sourceManifestId == null ? null : positiveId(input.sourceManifestId, 'sourceManifestId'),
      evidence_snapshot_id: typeof input.evidenceSnapshotId === 'string' && input.evidenceSnapshotId.trim() ? input.evidenceSnapshotId.trim() : batchPin?.id ?? null,
      evidence_snapshot_artifact_uid: typeof input.evidenceSnapshotArtifactUid === 'string' && input.evidenceSnapshotArtifactUid.trim() ? input.evidenceSnapshotArtifactUid.trim() : batchPin?.artifact_uid ?? null,
    };
    const manifestSha = stableContentSha256(payload);
    const manifestColumns = new Set((db.prepare('PRAGMA table_info(decision_run_manifests)').all() as Array<{ name: string }>).map(row => row.name));
    const hasEvidenceColumns = manifestColumns.has('evidence_snapshot_id') && manifestColumns.has('evidence_snapshot_artifact_uid');
    const result = hasEvidenceColumns
      ? db.prepare(`
          INSERT INTO decision_run_manifests
            (entity_type, entity_id, task_id, input_snapshot_sha256, model_version, model_pool_sha256,
             graph_snapshot_id, graph_sha256, rule_set_sha256, unit_set_sha256, settings_json,
             algorithm_version, manifest_sha256, source_manifest_id, evidence_snapshot_id, evidence_snapshot_artifact_uid)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(payload.entity_type, entityId, taskId, payload.input_snapshot_sha256, payload.model_version,
        payload.model_pool_sha256, payload.graph_snapshot_id, payload.graph_sha256, payload.rule_set_sha256,
        payload.unit_set_sha256, payload.settings_json, payload.algorithm_version, manifestSha, payload.source_manifest_id,
        payload.evidence_snapshot_id, payload.evidence_snapshot_artifact_uid)
      : db.prepare(`
          INSERT INTO decision_run_manifests
            (entity_type, entity_id, task_id, input_snapshot_sha256, model_version, model_pool_sha256,
             graph_snapshot_id, graph_sha256, rule_set_sha256, unit_set_sha256, settings_json,
             algorithm_version, manifest_sha256, source_manifest_id)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(payload.entity_type, entityId, taskId, payload.input_snapshot_sha256, payload.model_version,
        payload.model_pool_sha256, payload.graph_snapshot_id, payload.graph_sha256, payload.rule_set_sha256,
        payload.unit_set_sha256, payload.settings_json, payload.algorithm_version, manifestSha, payload.source_manifest_id);
    const manifestId = Number(result.lastInsertRowid);
    this.linkArtifactGraph(db, manifestId, manifestSha, anchors);
    const protectedPayload = protectSensitive({
      schema_version: 1,
      entity: { type: input.entityType, id: entityId, task_id: taskId, source_manifest_id: payload.source_manifest_id },
      input: input.inputSnapshot,
      context: {},
      model: { version: payload.model_version, artifacts: input.modelPool === undefined ? [] : input.modelPool },
      graph: { snapshot_id: payload.graph_snapshot_id, sha256: payload.graph_sha256 },
      rules: input.ruleSet === undefined ? [] : input.ruleSet,
      units: input.unitSet === undefined ? [] : input.unitSet,
      evidence: { snapshot_id: payload.evidence_snapshot_id, artifact_uid: payload.evidence_snapshot_artifact_uid },
      settings,
      algorithm: { name: input.algorithmVersion || null, version: input.algorithmVersion || null },
    }, sensitiveCodes(db));
    const snapshotJson = stableJson(protectedPayload.value);
    const snapshotSha = crypto.createHash('sha256').update(snapshotJson).digest('hex');
    const encryptionMode = protectedPayload.modes.size ? Array.from(protectedPayload.modes).sort().join('+') : 'none';
    db.prepare(`INSERT INTO decision_run_snapshots (manifest_id, schema_version, payload_json, payload_sha256, encryption_mode)
      VALUES (?, 1, ?, ?, ?)`)
      .run(manifestId, snapshotJson, snapshotSha, encryptionMode);
    return manifestId;
  }

  /**
   * 解析本次运行的工艺，并登记/取回当时的五个根锚。
   *
   * 降级是**按能力**而不是按异常：低于 v71 的库本就没有工件登记表，跳过是正确行为；
   * 但表存在时的任何失败都不吞——它意味着锚计算真的坏了，让外层事务整体回滚，
   * 好过留下一条"看起来有版本其实没有"的清单。
   */
  private resolveAnchors(db: Database.Database, input: RunManifestInput, taskId: number | null): ManifestAnchors {
    const empty: ManifestAnchors = { processCode: null, graphSha256: null, ruleSetSha256: null, unitSetSha256: null, uids: null };
    const hasTable = (name: string): boolean =>
      !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
    if (!hasTable('artifact_versions')) return empty;
    const processCode = this.resolveProcessCode(db, input, taskId);
    if (!processCode) return empty;
    for (const table of ['cp_graph_nodes', 'field_dictionary', 'unit_conversions', 'constraint_rules']) {
      if (!hasTable(table)) return empty;
    }
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { artifactVersionService } = require('./artifact-version-service') as typeof import('./artifact-version-service');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { parseArtifactUid } = require('../shared/contracts/artifact-version') as typeof import('../shared/contracts/artifact-version');
    const uids = artifactVersionService.ensureCurrentAnchors(processCode, 'run-manifest', db);
    const shaOf = (uid: string): string | null => parseArtifactUid(uid)?.sha256 ?? null;
    return {
      processCode,
      graphSha256: shaOf(uids.graph),
      ruleSetSha256: shaOf(uids.constraints),
      unitSetSha256: shaOf(uids.units),
      uids,
    };
  }

  /** 工艺来源优先级：调用方显式 > 任务归属。两者都没有就是没有，不猜。 */
  private resolveProcessCode(db: Database.Database, input: RunManifestInput, taskId: number | null): string | null {
    const explicit = typeof input.processCode === 'string' ? input.processCode.trim() : '';
    if (explicit) return explicit;
    if (taskId == null) return null;
    const cols = new Set((db.prepare('PRAGMA table_info(analysis_tasks)').all() as Array<{ name: string }>).map(c => c.name));
    if (!cols.has('process_code')) return null;
    const row = db.prepare('SELECT process_code FROM analysis_tasks WHERE id=?').get(taskId) as { process_code: string | null } | undefined;
    const code = typeof row?.process_code === 'string' ? row.process_code.trim() : '';
    return code || null;
  }

  /** 把清单本身注册成 COMPILER_MANIFEST 工件，并钉住五个根锚，使失效可沿 DAG 传播到它。 */
  private linkArtifactGraph(db: Database.Database, manifestId: number, manifestSha: string, anchors: ManifestAnchors): void {
    if (!anchors.uids) return;
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { artifactVersionService } = require('./artifact-version-service') as typeof import('./artifact-version-service');
    const uid = artifactVersionService.register({
      kind: 'COMPILER_MANIFEST',
      scopeKey: anchors.processCode,
      contentSha256: manifestSha,
      businessRef: `decision_run_manifests:${manifestId}`,
      createdBy: 'run-manifest',
      upstream: [anchors.uids.graph, anchors.uids.semantics, anchors.uids.units, anchors.uids.constraints, anchors.uids.mechanism],
    }, db);
    db.prepare('UPDATE decision_run_manifests SET compiler_artifact_uid=? WHERE id=?').run(uid, manifestId);
  }

  /** G3c 闭环：读当前生效配置版本号（MAX(configuration_version)）；表缺失或无 APPLIED 集时返回 null。 */
  private readCurrentConfigVersion(db: Database.Database): number | null {
    try {
      const row = db.prepare(`SELECT MAX(configuration_version) AS v FROM configuration_change_sets`).get() as { v: number | null } | undefined;
      return row?.v ?? null;
    } catch { return null; }
  }

  get(entityType: ManifestEntityType, entityIdRaw: unknown): DecisionRunManifest | null {
    const entityId = positiveId(entityIdRaw, 'entityId');
    const item = (getDatabase().prepare('SELECT * FROM decision_run_manifests WHERE entity_type = ? AND entity_id = ?')
      .get(entityType, entityId) as DecisionRunManifest | undefined) || null;
    return item ? this.attachSnapshot(getDatabase(), item) : null;
  }

  getById(idRaw: unknown): DecisionRunManifest | null {
    const id = positiveId(idRaw, 'manifestId');
    const item = (getDatabase().prepare('SELECT * FROM decision_run_manifests WHERE id = ?').get(id) as DecisionRunManifest | undefined) || null;
    return item ? this.attachSnapshot(getDatabase(), item) : null;
  }

  private attachSnapshot(db: Database.Database, item: DecisionRunManifest): DecisionRunManifest {
    const row = db.prepare('SELECT schema_version, payload_json, payload_sha256, encryption_mode, created_at FROM decision_run_snapshots WHERE manifest_id=?').get(item.id) as { schema_version: number; payload_json: string; payload_sha256: string; encryption_mode: string; created_at: string } | undefined;
    if (!row) return item; // v23 历史清单在 R2 明示为仅摘要，绝不伪造快照。
    let payload: Record<string, unknown> = {};
    try { payload = JSON.parse(row.payload_json) as Record<string, unknown>; } catch { /* integrity below marks it invalid */ }
    const integrityOk = crypto.createHash('sha256').update(row.payload_json).digest('hex') === row.payload_sha256;
    return { ...item, snapshot: { schema_version: row.schema_version, payload, payload_sha256: row.payload_sha256, encryption_mode: row.encryption_mode, integrity_ok: integrityOk, created_at: row.created_at } };
  }

  compare(manifestIdRaw: unknown, current: Omit<RunManifestInput, 'entityType' | 'entityId'>): Record<string, { stored: string | null; current: string | null; changed: boolean }> {
    const stored = this.getById(manifestIdRaw);
    if (!stored) throw new Error('运行清单不存在');
    const currentHashes = {
      input_snapshot_sha256: stableContentSha256(current.inputSnapshot),
      model_pool_sha256: current.modelPool === undefined ? null : stableContentSha256(current.modelPool),
      graph_sha256: current.graphSha256 || null,
      rule_set_sha256: current.ruleSet === undefined ? null : stableContentSha256(current.ruleSet),
      unit_set_sha256: current.unitSet === undefined ? null : stableContentSha256(current.unitSet),
      settings_json: JSON.stringify(current.settings || {}),
    };
    return Object.fromEntries(Object.entries(currentHashes).map(([key, value]) => {
      const old = (stored as unknown as Record<string, string | null>)[key] || null;
      return [key, { stored: old, current: value, changed: old !== value }];
    }));
  }
}

export const runManifestService = new RunManifestService();
