import {
  assertEntityAccess,
  assertProductionBatchScopeAccess,
  assertUserAssignableToProductionBatch,
  EntityAccessError,
  listAccessibleProductionBatchIds,
  type EntityAction,
  type ProductionBatchScope,
} from '../main/entity-access-guard';
import { getDatabase } from '../main/database';
import type { CurrentUser } from '../main/ipc-context';

const BATCH_OPERATOR_COLUMNS = [
  'id', 'plant_code', 'unit_code', 'process_code', 'batch_type', 'batch_no',
  'parent_batch_id', 'start_time', 'end_time', 'status', 'product_code',
  'data_quality_grade', 'created_at', 'updated_at',
] as const;
const MATERIAL_OPERATOR_COLUMNS = [
  'id', 'material_code', 'material_name', 'supplier_id', 'supplier_lot_no',
  'received_at', 'quantity', 'quantity_unit', 'storage_location', 'quality_grade',
  'created_at', 'relation_type', 'unit', 'ratio',
] as const;
const LAB_OPERATOR_COLUMNS = [
  'id', 'entity_type', 'field_code', 'quality_grade', 'verification_status',
  'timestamp', 'batch_id',
] as const;

function whitelistProjection(
  row: Record<string, unknown>,
  columns: readonly string[],
): Record<string, unknown> {
  return Object.fromEntries(columns.map(column => [column, row[column] ?? null]));
}

function operatorBatchProjection(row: Record<string, unknown>): Record<string, unknown> {
  return whitelistProjection(row, BATCH_OPERATOR_COLUMNS);
}

export class ProductionBatchAccessService {
  private operatorHasProcessScope(userId: number, processCode: string): boolean {
    return Boolean(getDatabase().prepare(`SELECT 1
      FROM users u
      JOIN user_access_scopes s ON s.user_id=u.id
      WHERE u.id=? AND u.is_active=1
        AND (
          s.process_code=?
          OR (
            s.plant_code IS NULL
            AND s.unit_code IS NULL
            AND s.process_code IS NULL
          )
        )
      LIMIT 1`).get(userId, processCode));
  }

  /**
   * 文件导入回执目前只持久化 process_code，没有厂区/装置列。R4 因而只能在回执层
   * 按“授权工艺”收窄；一旦进入 production_batch，仍由完整厂区/装置/工艺 ACL 接管。
   */
  assertProcessScope(actor: CurrentUser, processCode: string | null | undefined): void {
    if (actor.role === 'admin') return;
    const normalized = typeof processCode === 'string' ? processCode.trim() : '';
    if (!normalized || !this.operatorHasProcessScope(actor.id, normalized)) {
      throw new EntityAccessError('ENTITY_ACCESS_DENIED', '当前账号未获得该工艺范围的访问授权');
    }
  }

  filterProcesses<T extends { process_code: string }>(actor: CurrentUser, rows: T[]): T[] {
    if (actor.role === 'admin') return rows;
    return rows.filter(row => this.operatorHasProcessScope(actor.id, row.process_code));
  }

  filterImportBatches<T extends { process_code?: string | null }>(actor: CurrentUser, rows: T[]): T[] {
    if (actor.role === 'admin') return rows;
    return rows.filter(row => {
      const processCode = typeof row.process_code === 'string' ? row.process_code.trim() : '';
      return Boolean(processCode) && this.operatorHasProcessScope(actor.id, processCode);
    });
  }

  assertImportBatch(actor: CurrentUser, batchId: number): void {
    const row = getDatabase().prepare(
      'SELECT process_code FROM historian_import_batches WHERE batch_id=?',
    ).get(batchId) as { process_code: string | null } | undefined;
    if (!row) throw new EntityAccessError('ENTITY_NOT_FOUND', '文件导入回执不存在');
    this.assertProcessScope(actor, row.process_code);
  }

  assertSteadyWindows(actor: CurrentUser, windowIds: number[]): void {
    if (actor.role === 'admin') return;
    const uniqueIds = [...new Set(windowIds)];
    if (uniqueIds.length === 0) {
      throw new EntityAccessError('ENTITY_NOT_FOUND', '稳态窗不存在');
    }
    const marks = uniqueIds.map(() => '?').join(',');
    const rows = getDatabase().prepare(`SELECT window_id,batch_id
      FROM steady_state_windows WHERE window_id IN (${marks})`).all(...uniqueIds) as Array<{
      window_id: number;
      batch_id: number;
    }>;
    if (rows.length !== uniqueIds.length) {
      throw new EntityAccessError('ENTITY_NOT_FOUND', '稳态窗不存在');
    }
    for (const row of rows) this.assertImportBatch(actor, row.batch_id);
  }

  assert(actor: CurrentUser, batchId: string, action: EntityAction): void {
    assertEntityAccess(actor, 'production_batch', batchId, action);
  }

  assertCreate(actor: CurrentUser, scope: ProductionBatchScope): void {
    assertProductionBatchScopeAccess(actor, scope, 'write');
  }

  assertAssignees(batchId: string, responsibleUserId: number, executorUserId: number): void {
    assertUserAssignableToProductionBatch(responsibleUserId, batchId);
    assertUserAssignableToProductionBatch(executorUserId, batchId);
  }

  listAssignableUsers(
    actor: CurrentUser,
    batchId: string,
  ): Array<{ id: number; username: string; display_name: string; role: string }> {
    this.assert(actor, batchId, 'read');
    const batch = getDatabase().prepare(`SELECT plant_code,unit_code,process_code
      FROM production_batches WHERE id=?`).get(batchId) as ProductionBatchScope | undefined;
    if (!batch) return [];
    return getDatabase().prepare(`SELECT u.id,u.username,u.display_name,u.role
      FROM users u
      WHERE u.is_active=1
        AND (
          u.role='admin'
          OR EXISTS (
            SELECT 1 FROM user_access_scopes s
            WHERE s.user_id=u.id
              AND (s.plant_code IS NULL OR s.plant_code=?)
              AND (s.unit_code IS NULL OR s.unit_code=?)
              AND (s.process_code IS NULL OR s.process_code=?)
          )
        )
      ORDER BY CASE WHEN u.id=? THEN 0 WHEN u.role='operator' THEN 1 ELSE 2 END,
        u.display_name,u.id`).all(
      batch.plant_code,
      batch.unit_code,
      batch.process_code,
      actor.id,
    ) as Array<{ id: number; username: string; display_name: string; role: string }>;
  }

  list(actor: CurrentUser, processCode?: string): Record<string, unknown>[] {
    const ids = listAccessibleProductionBatchIds(actor, processCode, 500);
    if (ids.length === 0) return [];
    const marks = ids.map(() => '?').join(',');
    const rows = getDatabase().prepare(`SELECT b.*,
      (SELECT COUNT(*) FROM batch_material_links l WHERE l.batch_id=b.id) AS material_count,
      (SELECT COUNT(*) FROM batch_process_windows w WHERE w.batch_id=b.id) AS window_count
      FROM production_batches b WHERE b.id IN (${marks})
      ORDER BY b.start_time DESC,b.created_at DESC`).all(...ids) as Array<Record<string, unknown>>;
    if (actor.role === 'admin') return rows;
    return rows.map(row => ({
      ...operatorBatchProjection(row),
      material_count: Number(row.material_count || 0),
      window_count: Number(row.window_count || 0),
    }));
  }

  projectCard(actor: CurrentUser, card: Record<string, unknown>): Record<string, unknown> {
    if (actor.role === 'admin') return card;
    const batch = card.batch as Record<string, unknown>;
    const products = Array.isArray(card.product_batches)
      ? (card.product_batches as Array<Record<string, unknown>>).map(operatorBatchProjection)
      : [];
    const materials = Array.isArray(card.materials)
      ? (card.materials as Array<Record<string, unknown>>)
        .map(row => whitelistProjection(row, MATERIAL_OPERATOR_COLUMNS))
      : [];
    const labs = Array.isArray(card.lab_evidence)
      ? (card.lab_evidence as Array<Record<string, unknown>>)
        .map(row => whitelistProjection(row, LAB_OPERATOR_COLUMNS))
      : [];
    return {
      batch: operatorBatchProjection(batch),
      materials,
      process_windows: card.process_windows,
      product_batches: products,
      lab_evidence: labs,
      // J45：这只是一个计数，不含任何来源标识，操作员视图照常透传。
      controlled_fact_lineage_count: card.controlled_fact_lineage_count,
      quality: card.quality,
      quality_events: card.quality_events,
    };
  }
}

export const productionBatchAccessService = new ProductionBatchAccessService();
