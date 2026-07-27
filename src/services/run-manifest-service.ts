import Database from 'better-sqlite3';
import crypto from 'crypto';
import os from 'os';
import { safeStorage } from 'electron';
import { getDatabase } from '../main/database';
import { stableContentSha256 } from './workflow-service';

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

function positiveId(value: unknown, name: string): number {
  const id = parseInt(String(value), 10);
  if (!Number.isFinite(id) || id <= 0) throw new Error(`${name} 必须是正整数`);
  return id;
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    const normalized: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) normalized[key] = canonicalize((value as Record<string, unknown>)[key]);
    return normalized;
  }
  return value;
}

function stableJson(value: unknown): string { return JSON.stringify(canonicalize(value)); }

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
    const payload = {
      entity_type: input.entityType, entity_id: entityId, task_id: taskId,
      input_snapshot_sha256: stableContentSha256(input.inputSnapshot),
      model_version: input.modelVersion || null,
      model_pool_sha256: input.modelPool === undefined ? null : stableContentSha256(input.modelPool),
      graph_snapshot_id: input.graphSnapshotId == null ? null : positiveId(input.graphSnapshotId, 'graphSnapshotId'),
      graph_sha256: input.graphSha256 || null,
      rule_set_sha256: input.ruleSet === undefined ? null : stableContentSha256(input.ruleSet),
      unit_set_sha256: input.unitSet === undefined ? null : stableContentSha256(input.unitSet),
      settings_json: stableJson(settings),
      algorithm_version: input.algorithmVersion || null,
      source_manifest_id: input.sourceManifestId == null ? null : positiveId(input.sourceManifestId, 'sourceManifestId'),
    };
    const manifestSha = stableContentSha256(payload);
    const result = db.prepare(`
      INSERT INTO decision_run_manifests
        (entity_type, entity_id, task_id, input_snapshot_sha256, model_version, model_pool_sha256,
         graph_snapshot_id, graph_sha256, rule_set_sha256, unit_set_sha256, settings_json,
         algorithm_version, manifest_sha256, source_manifest_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(payload.entity_type, entityId, taskId, payload.input_snapshot_sha256, payload.model_version,
      payload.model_pool_sha256, payload.graph_snapshot_id, payload.graph_sha256, payload.rule_set_sha256,
      payload.unit_set_sha256, payload.settings_json, payload.algorithm_version, manifestSha, payload.source_manifest_id);
    const manifestId = Number(result.lastInsertRowid);
    const protectedPayload = protectSensitive({
      schema_version: 1,
      entity: { type: input.entityType, id: entityId, task_id: taskId, source_manifest_id: payload.source_manifest_id },
      input: input.inputSnapshot,
      context: {},
      model: { version: payload.model_version, artifacts: input.modelPool === undefined ? [] : input.modelPool },
      graph: { snapshot_id: payload.graph_snapshot_id, sha256: payload.graph_sha256 },
      rules: input.ruleSet === undefined ? [] : input.ruleSet,
      units: input.unitSet === undefined ? [] : input.unitSet,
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
