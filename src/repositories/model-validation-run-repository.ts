import type Database from 'better-sqlite3';
import { getDatabase } from '../main/database';

/**
 * S5：`model_validation_runs` 是 champion/challenger 晋级门（champion-challenger-service）、
 * 图谱就绪度（graph-readiness-service）、ML 就绪度（ml-readiness-service）与模型资格
 * （model-qualification-service）共用的只读事实源。四个读方各自直接查询该表，本仓储是
 * 该表在应用层的唯一写入口——业务规则（治理鉴权、训练者/验证者分离、metrics 结构校验、
 * 数据集快照绑定、跨工艺引用拒绝、重复登记拒绝）在 ChampionChallengerService.recordValidationRun
 * 中完成，本仓储只负责去重查询与原子插入，不重复业务判断。
 */
export interface ModelValidationRunRow {
  id: string;
  model_registry_id: number;
  validation_type: string;
  dataset_snapshot_id: string | null;
  metrics_json: string;
  pass: number;
  executed_at: string;
  executed_by: string | null;
  executed_by_user_id: number | null;
}

export interface ModelValidationRunInsert {
  id: string;
  model_registry_id: number;
  validation_type: string;
  dataset_snapshot_id: string;
  metrics_json: string;
  pass: 0 | 1;
  executed_at: string;
  executed_by: string;
  executed_by_user_id: number;
}

export class ModelValidationRunRepository {
  /** 追加式不可变账：写入前必须先查重，命中即拒绝写入（由调用方决定错误语义）。 */
  findDuplicate(
    modelRegistryId: number, validationType: string, datasetSnapshotId: string, database?: Database.Database,
  ): { id: string } | undefined {
    return (database ?? getDatabase()).prepare(
      `SELECT id FROM model_validation_runs WHERE model_registry_id=? AND validation_type=? AND dataset_snapshot_id=?`,
    ).get(modelRegistryId, validationType, datasetSnapshotId) as { id: string } | undefined;
  }

  /** 只追加，不提供 update/delete；调用方须在与审计同一事务内调用以保证原子性。 */
  insert(row: ModelValidationRunInsert, database?: Database.Database): void {
    (database ?? getDatabase()).prepare(`INSERT INTO model_validation_runs
      (id,model_registry_id,validation_type,dataset_snapshot_id,metrics_json,pass,executed_at,executed_by,executed_by_user_id)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(
      row.id, row.model_registry_id, row.validation_type, row.dataset_snapshot_id,
      row.metrics_json, row.pass, row.executed_at, row.executed_by, row.executed_by_user_id,
    );
  }

  listByModel(modelRegistryId: number): ModelValidationRunRow[] {
    return getDatabase().prepare(`SELECT id,model_registry_id,validation_type,dataset_snapshot_id,metrics_json,pass,executed_at,executed_by,executed_by_user_id
      FROM model_validation_runs WHERE model_registry_id=? ORDER BY executed_at DESC, rowid DESC`).all(modelRegistryId) as ModelValidationRunRow[];
  }
}

export const modelValidationRunRepository = new ModelValidationRunRepository();
