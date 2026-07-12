import Database from 'better-sqlite3';
import { getDatabase } from '../main/database';
import { stableContentSha256 } from './workflow-service';

export type ManifestEntityType = 'doe_run' | 'scaleup_run' | 'whatif_snapshot';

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
}

function positiveId(value: unknown, name: string): number {
  const id = parseInt(String(value), 10);
  if (!Number.isFinite(id) || id <= 0) throw new Error(`${name} 必须是正整数`);
  return id;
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
    if (!['doe_run', 'scaleup_run', 'whatif_snapshot'].includes(input.entityType)) throw new Error('manifest entity_type 不合法');
    const entityId = positiveId(input.entityId, 'entityId');
    const taskId = input.taskId == null ? null : positiveId(input.taskId, 'taskId');
    const settings = input.settings && typeof input.settings === 'object' && !Array.isArray(input.settings) ? input.settings : {};
    const payload = {
      entity_type: input.entityType, entity_id: entityId, task_id: taskId,
      input_snapshot_sha256: stableContentSha256(input.inputSnapshot),
      model_version: input.modelVersion || null,
      model_pool_sha256: input.modelPool === undefined ? null : stableContentSha256(input.modelPool),
      graph_snapshot_id: input.graphSnapshotId == null ? null : positiveId(input.graphSnapshotId, 'graphSnapshotId'),
      graph_sha256: input.graphSha256 || null,
      rule_set_sha256: input.ruleSet === undefined ? null : stableContentSha256(input.ruleSet),
      unit_set_sha256: input.unitSet === undefined ? null : stableContentSha256(input.unitSet),
      settings_json: JSON.stringify(settings),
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
    return Number(result.lastInsertRowid);
  }

  get(entityType: ManifestEntityType, entityIdRaw: unknown): DecisionRunManifest | null {
    const entityId = positiveId(entityIdRaw, 'entityId');
    return (getDatabase().prepare('SELECT * FROM decision_run_manifests WHERE entity_type = ? AND entity_id = ?')
      .get(entityType, entityId) as DecisionRunManifest | undefined) || null;
  }

  getById(idRaw: unknown): DecisionRunManifest | null {
    const id = positiveId(idRaw, 'manifestId');
    return (getDatabase().prepare('SELECT * FROM decision_run_manifests WHERE id = ?').get(id) as DecisionRunManifest | undefined) || null;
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
