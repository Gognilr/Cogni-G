/**
 * V6.1 B4：批次组装服务。
 *
 * 只读依赖：`docs/V6.1/PLAN-导入流水线与生产批次闭环.md` 第六章、12 章 IPC 契约建议、13.2 反例。
 *
 * 职责边界（不得越界）：
 *  · 草稿只能显式创建/更新，禁止在导入后自动猜批次（createDraft 的唯一入口是调用方
 *    显式传入的对齐建议或受控表单事实）。
 *  · 状态只用 `production_batches.status` 的 draft / ready_for_confirmation / confirmed，
 *    不新增平行状态表、不新增迁移。
 *  · 确认动作最终委托既有 `batchLineageService.confirm()`，本服务只做“确认前必要事实”
 *    的结构化校验（`BATCH_CONFIRM_BLOCKED`），不重写确认算法本身。
 *  · 所有写操作（建草稿/补正/确认）与审计写入必须在同一 SQLite 事务内，任一环节失败必须
 *    整体回滚，不留下半草稿、半审计。
 */
import crypto from 'crypto';
import { getDatabase } from '../main/database';
import { securityProfileForAuthorization } from '../main/ipc-capabilities';
import { auditRepository } from '../repositories/audit-repository';
import { batchLineageService } from './batch-lineage-service';
import { computeBatchQualitySummary, isBlockingGrade, UNASSESSED } from './batch-quality-summary';
import { createProcessHistorianReader } from './authorized-historian-reader';
import type {
  AssemblyCandidates,
  BatchAssemblyDraftFacts,
  BatchAssemblyMaterialLink,
  ConfirmBatchAssemblyInput,
  ConfirmMissingItem,
  CreateDraftInput,
  CreateDraftResult,
  PreflightResult,
  UpdateDraftInput,
  UpdateDraftResult,
} from '../shared/types/batch-assembly';

export class BatchAssemblyError extends Error {
  constructor(public readonly errorCode: string, message: string) {
    super(message);
    this.name = 'BatchAssemblyError';
  }
}

/** 结构化阻断：确认前必要事实不完整（PLAN 6.3）。 */
export class BatchAssemblyBlockedError extends Error {
  readonly errorCode = 'BATCH_CONFIRM_BLOCKED';
  constructor(public readonly missing: ConfirmMissingItem[]) {
    super('确认前必要事实不完整，禁止确认');
    this.name = 'BatchAssemblyBlockedError';
  }
}

interface BatchRow {
  id: string;
  plant_code: string | null;
  unit_code: string | null;
  created_by_user_id: number | null;
  process_code: string;
  batch_no: string;
  batch_type: string;
  status: string;
  parent_batch_id: string | null;
  start_time: string | null;
  end_time: string | null;
  locked_at: string | null;
  updated_at: string;
}

interface WindowRow {
  id: string;
  batch_id: string;
  process_code: string;
  window_start: string;
  window_end: string;
  confidence: number | null;
  alignment_method: string | null;
}

type Db = ReturnType<typeof getDatabase>;

/** J43 候选清单上限：超过就如实告诉界面被截断，不静默只给前 N 条。 */
const CANDIDATE_LIMIT = 200;

const id = (value: unknown, name: string): string => {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || text.length > 128) throw new BatchAssemblyError('BATCH_ASSEMBLY_INPUT_INVALID', `${name} 无效`);
  return text;
};
const optionalId = (value: unknown, name: string): string | null => {
  if (value == null) return null;
  return id(value, name);
};
const optionalScopeCode = (value: unknown, name: string): string | null => {
  if (value == null) return null;
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || text.length > 128) throw new BatchAssemblyError('BATCH_ASSEMBLY_INPUT_INVALID', `${name} 无效`);
  return text;
};
const text256 = (value: unknown, name: string): string => {
  const t = typeof value === 'string' ? value.trim() : '';
  if (!t || t.length > 256) throw new BatchAssemblyError('BATCH_ASSEMBLY_INPUT_INVALID', `${name} 无效`);
  return t;
};
const isoOrNull = (value: unknown, name: string): string | null => {
  if (value == null) return null;
  const t = typeof value === 'string' ? value.trim() : '';
  if (!t || !Number.isFinite(Date.parse(t))) throw new BatchAssemblyError('BATCH_ASSEMBLY_INPUT_INVALID', `${name} 必须是合法 ISO 时间`);
  return t;
};
const confidenceOf = (value: unknown): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new BatchAssemblyError('BATCH_ASSEMBLY_INPUT_INVALID', 'confidence 必须在 0 到 1 之间');
  }
  return value;
};
const MATERIAL_LINEAGE_MISSING_FLAG = 'material_lineage_missing';

const isSingleUserProfile = (): boolean => securityProfileForAuthorization() === 'single_user';

const normalizeMaterialLinks = (value: unknown, allowEmpty = false): BatchAssemblyMaterialLink[] => {
  if (!Array.isArray(value)) throw new BatchAssemblyError('BATCH_ASSEMBLY_INPUT_INVALID', 'materialLots 必须是数组');
  if (value.length === 0) {
    if (allowEmpty) return [];
    throw new BatchAssemblyError('BATCH_ASSEMBLY_INPUT_INVALID', '至少提供一条候选原料批');
  }
  if (value.length > 200) throw new BatchAssemblyError('BATCH_ASSEMBLY_INPUT_INVALID', '候选原料批不能超过 200 条');
  const seen = new Set<string>();
  return value.map(raw => {
    const item = raw as Record<string, unknown>;
    const materialLotId = id(item?.materialLotId, 'materialLotId');
    if (seen.has(materialLotId)) throw new BatchAssemblyError('BATCH_ASSEMBLY_INPUT_INVALID', `原料批 ${materialLotId} 重复提交`);
    seen.add(materialLotId);
    const relationType = item.relationType == null ? 'INPUT' : text256(item.relationType, 'relationType');
    const quantity = item.quantity == null ? null : finiteOrThrow(item.quantity, 'quantity');
    const unit = item.unit == null ? null : text256(item.unit, 'unit');
    const ratio = item.ratio == null ? null : finiteOrThrow(item.ratio, 'ratio');
    return { materialLotId, relationType, quantity, unit, ratio };
  });
};
const finiteOrThrow = (value: unknown, name: string): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new BatchAssemblyError('BATCH_ASSEMBLY_INPUT_INVALID', `${name} 必须是有限数值`);
  return value;
};
const uniqueIds = (value: unknown, name: string, max: number): string[] => {
  if (value == null) return [];
  if (!Array.isArray(value)) throw new BatchAssemblyError('BATCH_ASSEMBLY_INPUT_INVALID', `${name} 必须是数组`);
  if (value.length > max) throw new BatchAssemblyError('BATCH_ASSEMBLY_INPUT_INVALID', `${name} 数量超过上限 ${max}`);
  return [...new Set(value.map(v => id(v, name)))];
};

function validateFacts(
  raw: BatchAssemblyDraftFacts,
  options?: { allowEmptyMaterialLots?: boolean },
): Required<Pick<BatchAssemblyDraftFacts,
  'processCode' | 'batchNo' | 'processWindowId' | 'confidence' | 'alignmentMethod'>> & BatchAssemblyDraftFacts {
  if (!raw || typeof raw !== 'object') throw new BatchAssemblyError('BATCH_ASSEMBLY_INPUT_INVALID', '草稿事实不能为空');
  return {
    ...raw,
    processCode: text256(raw.processCode, 'processCode'),
    plantCode: optionalScopeCode(raw.plantCode, 'plantCode'),
    unitCode: optionalScopeCode(raw.unitCode, 'unitCode'),
    batchNo: text256(raw.batchNo, 'batchNo'),
    batchType: raw.batchType ? text256(raw.batchType, 'batchType') : 'production',
    startTime: isoOrNull(raw.startTime, 'startTime'),
    endTime: isoOrNull(raw.endTime, 'endTime'),
    processWindowId: id(raw.processWindowId, 'processWindowId'),
    materialLots: normalizeMaterialLinks(raw.materialLots, options?.allowEmptyMaterialLots === true),
    labLineageIds: uniqueIds(raw.labLineageIds, 'labLineageIds', 500),
    productBatchId: optionalId(raw.productBatchId, 'productBatchId'),
    confidence: confidenceOf(raw.confidence),
    alignmentMethod: text256(raw.alignmentMethod, 'alignmentMethod'),
    note: raw.note == null ? null : text256(raw.note, 'note'),
  };
}

function getBatch(db: Db, batchId: string): BatchRow {
  const row = db.prepare('SELECT * FROM production_batches WHERE id=?').get(batchId) as BatchRow | undefined;
  if (!row) throw new BatchAssemblyError('BATCH_ASSEMBLY_NOT_FOUND', `生产批次 ${batchId} 不存在`);
  return row;
}

function assertDraftWritable(batch: BatchRow): void {
  if (batch.locked_at || batch.status === 'confirmed') {
    throw new BatchAssemblyError('BATCH_ALREADY_CONFIRMED', `生产批次 ${batch.batch_no} 已确认锁定，禁止静默覆盖`);
  }
}

/** 过程时间窗必须已归属该批次、且同工艺；不做“把窗口挪给另一个批次”的操作。 */
function assertWindowBelongs(db: Db, batch: BatchRow, windowId: string): WindowRow {
  const win = db.prepare('SELECT * FROM batch_process_windows WHERE id=?').get(windowId) as WindowRow | undefined;
  if (!win) throw new BatchAssemblyError('BATCH_ASSEMBLY_WINDOW_NOT_FOUND', `过程时间窗 ${windowId} 不存在`);
  if (win.batch_id !== batch.id) {
    throw new BatchAssemblyError('BATCH_ASSEMBLY_WINDOW_CONFLICT', `过程时间窗 ${windowId} 属于其他生产批次，禁止跨批次占用`);
  }
  if (win.process_code !== batch.process_code) {
    throw new BatchAssemblyError('BATCH_ASSEMBLY_CROSS_PROCESS', `过程时间窗工艺 ${win.process_code} 与批次工艺 ${batch.process_code} 不一致，禁止跨工艺绑定`);
  }
  return win;
}

/** 原料批跨工艺污染防护：同一物料批已被其他工艺批次占用则阻断。 */
function bindMaterialLots(db: Db, batch: BatchRow, links: BatchAssemblyMaterialLink[]): number {
  let added = 0;
  const now = new Date().toISOString();
  for (const link of links) {
    const lot = db.prepare('SELECT id FROM material_lots WHERE id=?').get(link.materialLotId);
    if (!lot) throw new BatchAssemblyError('BATCH_ASSEMBLY_MATERIAL_NOT_FOUND', `原料批 ${link.materialLotId} 不存在`);
    const conflict = db.prepare(`SELECT pb.process_code AS process_code FROM batch_material_links x
      JOIN production_batches pb ON pb.id = x.batch_id
      WHERE x.material_lot_id = ? AND x.batch_id <> ? AND pb.process_code <> ? LIMIT 1`)
      .get(link.materialLotId, batch.id, batch.process_code) as { process_code: string } | undefined;
    if (conflict) {
      throw new BatchAssemblyError('BATCH_ASSEMBLY_CROSS_PROCESS_MATERIAL', `原料批 ${link.materialLotId} 已绑定到工艺 ${conflict.process_code} 的其他批次，禁止跨工艺复用`);
    }
    const relationType = link.relationType || 'INPUT';
    const exists = db.prepare(`SELECT 1 FROM batch_material_links WHERE batch_id=? AND material_lot_id=? AND relation_type=?`)
      .get(batch.id, link.materialLotId, relationType);
    if (!exists) {
      db.prepare(`INSERT INTO batch_material_links (batch_id,material_lot_id,relation_type,quantity,unit,ratio,source_type,created_at)
        VALUES (?,?,?,?,?,?,?,?)`).run(batch.id, link.materialLotId, relationType, link.quantity ?? null, link.unit ?? null, link.ratio ?? null, 'BATCH_ASSEMBLY', now);
      added++;
    }
  }
  return added;
}

function removeMaterialLots(db: Db, batch: BatchRow, materialLotIds: string[]): number {
  let removed = 0;
  for (const lotId of materialLotIds) {
    const changed = db.prepare(`DELETE FROM batch_material_links WHERE batch_id=? AND material_lot_id=? AND source_type='BATCH_ASSEMBLY'`)
      .run(batch.id, lotId);
    removed += changed.changes;
  }
  return removed;
}

/** 化验血缘绑定：已绑定到其他批次的记录一律阻断，不静默改绑。 */
function bindLabLineage(db: Db, batch: BatchRow, labLineageIds: string[]): number {
  let bound = 0;
  for (const lineageId of labLineageIds) {
    const row = db.prepare(`SELECT l.id,l.batch_id,l.entity_type,l.entity_id,l.field_code,
      l.acquisition_source,l.import_batch_id,f.process_code AS field_process_code
      FROM data_lineage_records l
      LEFT JOIN field_dictionary f ON f.field_code=l.field_code
      WHERE l.id=?`).get(lineageId) as {
        id: string;
        batch_id: string | null;
        entity_type: string;
        entity_id: string;
        field_code: string | null;
        acquisition_source: string;
        import_batch_id: number | null;
        field_process_code: string | null;
      } | undefined;
    if (!row) throw new BatchAssemblyError('BATCH_ASSEMBLY_LAB_NOT_FOUND', `化验血缘记录 ${lineageId} 不存在`);
    if (row.batch_id && row.batch_id !== batch.id) {
      throw new BatchAssemblyError('BATCH_ASSEMBLY_LAB_ALREADY_BOUND', `化验血缘记录 ${lineageId} 已绑定到其他生产批次`);
    }
    if (!row.field_code || row.field_process_code !== batch.process_code) {
      throw new BatchAssemblyError('BATCH_ASSEMBLY_CROSS_PROCESS', `化验血缘记录 ${lineageId} 的字段不属于目标批次工艺`);
    }
    if (row.acquisition_source === 'FILE' && row.import_batch_id == null) {
      throw new BatchAssemblyError('BATCH_ASSEMBLY_LAB_NOT_FOUND', `化验血缘记录 ${lineageId} 缺少可验证的文件导入回执`);
    }
    if (/^(production_batch|batch)$/i.test(row.entity_type) && row.entity_id !== batch.id) {
      throw new BatchAssemblyError('BATCH_ASSEMBLY_LAB_ALREADY_BOUND', `化验血缘记录 ${lineageId} 的实体与目标批次不相容`);
    }
    if (row.batch_id !== batch.id) {
      db.prepare('UPDATE data_lineage_records SET batch_id=? WHERE id=?').run(batch.id, lineageId);
      bound++;
    }
  }
  return bound;
}

/** 产品批绑定：同工艺、类型为 product/output、且未绑定其他生产批次。 */
function bindProductBatch(db: Db, batch: BatchRow, productBatchId: string | null): boolean {
  if (!productBatchId) return false;
  if (productBatchId === batch.id) throw new BatchAssemblyError('BATCH_ASSEMBLY_INPUT_INVALID', '产品批次不能与生产批次相同');
  const product = db.prepare(`SELECT id,plant_code,unit_code,process_code,batch_type,parent_batch_id
    FROM production_batches WHERE id=?`).get(productBatchId) as {
      id: string;
      plant_code: string | null;
      unit_code: string | null;
      process_code: string;
      batch_type: string;
      parent_batch_id: string | null;
    } | undefined;
  if (!product) throw new BatchAssemblyError('BATCH_ASSEMBLY_PRODUCT_NOT_FOUND', `产品批次 ${productBatchId} 不存在`);
  if (product.process_code !== batch.process_code) {
    throw new BatchAssemblyError('BATCH_ASSEMBLY_CROSS_PROCESS', `产品批次工艺 ${product.process_code} 与生产批次工艺 ${batch.process_code} 不一致，禁止跨工艺绑定`);
  }
  if ((batch.plant_code && product.plant_code !== batch.plant_code)
    || (batch.unit_code && product.unit_code !== batch.unit_code)) {
    throw new BatchAssemblyError('BATCH_ASSEMBLY_CROSS_PROCESS', '产品批次不属于同一厂区/装置作用域');
  }
  if (!/^(product|output)$/i.test(product.batch_type)) {
    throw new BatchAssemblyError('BATCH_ASSEMBLY_PRODUCT_TYPE_INVALID', `产品批次 ${productBatchId} 类型不是产品/产出批次`);
  }
  if (product.parent_batch_id && product.parent_batch_id !== batch.id) {
    throw new BatchAssemblyError('BATCH_ASSEMBLY_PRODUCT_ALREADY_BOUND', `产品批次 ${productBatchId} 已关联到其他生产批次`);
  }
  if (product.parent_batch_id === batch.id) return false;
  db.prepare('UPDATE production_batches SET parent_batch_id=?,updated_at=? WHERE id=?')
    .run(batch.id, new Date().toISOString(), productBatchId);
  return true;
}

interface MissingComputation {
  batch: BatchRow;
  missing: ConfirmMissingItem[];
  warnings: string[];
  lineageFlags: string[];
  materialLineageMissing: boolean;
}

/** PLAN 6.3 确认前必要事实清单；结果仅供只读判断，绝不在此处产生副作用写入。 */
function computeMissing(db: Db, batchId: string): MissingComputation {
  const batch = getBatch(db, batchId);
  const missing: ConfirmMissingItem[] = [];
  const warnings: string[] = [];
  const lineageFlags: string[] = [];
  if (!batch.batch_no || !batch.process_code) {
    missing.push({ field: 'batch_identity', reason: '缺少生产批号或工艺', action: '返回步骤1补全批次基本信息' });
  }
  const materialCount = (db.prepare('SELECT COUNT(*) n FROM batch_material_links WHERE batch_id=?').get(batchId) as { n: number }).n;
  const materialLineageMissing = materialCount === 0;
  if (materialLineageMissing) {
    lineageFlags.push(MATERIAL_LINEAGE_MISSING_FLAG);
    if (isSingleUserProfile()) {
      warnings.push('单机专家档轻量成批：当前批次未关联原料批（material_lineage_missing），将不建立原料血缘追踪');
    } else {
      missing.push({ field: 'material_lot', reason: '缺少至少一条原料批关联', action: '返回步骤2关联原料批' });
    }
  }
  const windows = db.prepare(`SELECT * FROM batch_process_windows WHERE batch_id=? AND process_code=? ORDER BY window_start,id`)
    .all(batchId, batch.process_code) as WindowRow[];
  if (windows.length === 0) {
    missing.push({ field: 'process_window', reason: '缺少已确认过程时间窗', action: '返回步骤5确认稳态窗' });
  }
  let sampledWindow: WindowRow | null = null;
  const reader = batch.process_code
    ? createProcessHistorianReader(db, { processCode: batch.process_code, purpose: 'preview' })
    : null;
  for (const win of windows) {
    const start = wallSeconds(win.window_start);
    const end = wallSeconds(win.window_end);
    if (!reader || !start || !end) continue;
    const sample = reader.readProcessWindow({ start, end, pageSize: 1 });
    if (sample.points.length > 0) { sampledWindow = win; break; }
  }
  if (windows.length > 0 && !sampledWindow) {
    missing.push({ field: 'process_window_samples', reason: '过程时间窗内没有可用历史样本', action: '返回步骤3核实该时间窗内的历史数据覆盖' });
  }
  const evidenceWindow = sampledWindow ?? windows[0] ?? null;
  if (evidenceWindow && (evidenceWindow.confidence == null || !evidenceWindow.alignment_method)) {
    missing.push({ field: 'alignment_evidence', reason: '缺少对齐置信度或方法', action: '返回步骤5确认对齐建议的置信度与方法' });
  }
  // M7：批次质量取受控范围最差等级。口径唯一实现在 batch-quality-summary，
  //   本处不再内联 SQL——首轮把同一段 SQL 复制到两个服务加一份测试，测试因此无法证伪服务层。
  //   无评估（UNASSESSED）或最差等级达阻断级或存在 BLOCKED 门或未解决 critical 事件 → 阻断确认。
  const summary = computeBatchQualitySummary(db, batchId);
  if (summary.assessmentCount === 0 || summary.worstGrade === UNASSESSED) {
    missing.push({ field: 'quality_gate', reason: '缺少质量门评估结论', action: '返回步骤4执行质量评估' });
  } else if (isBlockingGrade(summary.worstGrade) || summary.hasBlockedGate) {
    missing.push({ field: 'quality_exceptions', reason: `受控范围最差质量等级为 ${summary.worstGrade}，存在阻断级质量例外`, action: '返回步骤4处理阻断级例外' });
  }
  if (summary.unresolvedCriticalEvents > 0 && !missing.some(m => m.field === 'quality_exceptions')) {
    missing.push({ field: 'quality_exceptions', reason: '存在未处理的阻断级质量例外', action: '返回步骤4处理阻断级例外' });
  }
  return { batch, missing, warnings, lineageFlags, materialLineageMissing };
}

function wallSeconds(value: string): string | null {
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?$/.exec(value);
  return match?.[1] ?? null;
}

/** 草稿写入后重算状态：draft ⇄ ready_for_confirmation；confirmed/locked 一律不动。 */
function refreshStatus(db: Db, batchId: string): string {
  const { batch, missing } = computeMissing(db, batchId);
  if (batch.locked_at || batch.status === 'confirmed') return batch.status;
  const nextStatus = missing.length === 0 ? 'ready_for_confirmation' : 'draft';
  if (nextStatus !== batch.status) {
    db.prepare('UPDATE production_batches SET status=?,updated_at=? WHERE id=?')
      .run(nextStatus, new Date().toISOString(), batchId);
  }
  return nextStatus;
}

class BatchAssemblyService {
  /**
   * 从对齐建议（或受控表单）显式生成/更新生产批次草稿。
   * 幂等靠 `batch_no` 自然键：已存在同批号（同工艺）则复用其 id 并按当前事实收敛写入，
   * 不产生第二条生产批次；不同工艺复用同批号则阻断。
   */
  createDraft(raw: CreateDraftInput, operator: string, actorUserId: number | null = null): CreateDraftResult {
    if (!raw || typeof raw !== 'object') throw new BatchAssemblyError('BATCH_ASSEMBLY_INPUT_INVALID', '入参不能为空');
    const idemKey = id(raw.idempotencyKey, 'idempotencyKey');
    const singleUser = isSingleUserProfile();
    const facts = validateFacts(raw.suggestion, { allowEmptyMaterialLots: singleUser });
    const db = getDatabase();
    return db.transaction(() => {
      let batch = db.prepare('SELECT * FROM production_batches WHERE batch_no=?').get(facts.batchNo) as BatchRow | undefined;
      let created = false;
      const now = new Date().toISOString();
      if (!batch) {
        const newId = crypto.randomUUID();
        db.prepare(`INSERT INTO production_batches
          (id,process_code,batch_type,batch_no,parent_batch_id,start_time,end_time,status,product_code,
           source_system,source_record_id,data_quality_grade,locked_at,locked_by,created_at,updated_at,
           plant_code,unit_code,created_by_user_id)
          VALUES (?,?,?,?,NULL,?,?,'draft',NULL,'BATCH_ASSEMBLY',?,NULL,NULL,NULL,?,?,?,?,?)`)
          .run(newId, facts.processCode, facts.batchType, facts.batchNo, facts.startTime, facts.endTime,
            idemKey, now, now, facts.plantCode ?? null, facts.unitCode ?? null, actorUserId);
        batch = getBatch(db, newId);
        created = true;
      } else if (batch.process_code !== facts.processCode) {
        throw new BatchAssemblyError('BATCH_ASSEMBLY_PROCESS_CONFLICT', `批号 ${facts.batchNo} 已属于工艺 ${batch.process_code}，禁止跨工艺复用`);
      } else if ((facts.plantCode && batch.plant_code && facts.plantCode !== batch.plant_code)
        || (facts.unitCode && batch.unit_code && facts.unitCode !== batch.unit_code)) {
        throw new BatchAssemblyError('BATCH_ASSEMBLY_PROCESS_CONFLICT', `批号 ${facts.batchNo} 已属于其他厂区或装置`);
      } else if ((facts.plantCode && !batch.plant_code) || (facts.unitCode && !batch.unit_code)) {
        db.prepare(`UPDATE production_batches
          SET plant_code=COALESCE(plant_code,?),unit_code=COALESCE(unit_code,?),updated_at=?
          WHERE id=?`).run(facts.plantCode ?? null, facts.unitCode ?? null, now, batch.id);
        batch = getBatch(db, batch.id);
      }
      assertDraftWritable(batch);
      assertWindowBelongs(db, batch, facts.processWindowId);
      db.prepare('UPDATE batch_process_windows SET confidence=?,alignment_method=? WHERE id=?')
        .run(facts.confidence, facts.alignmentMethod, facts.processWindowId);
      const materialLinksAdded = facts.materialLots.length > 0 ? bindMaterialLots(db, batch, facts.materialLots) : 0;
      const labLineageBound = bindLabLineage(db, batch, facts.labLineageIds ?? []);
      const productBound = bindProductBatch(db, batch, facts.productBatchId ?? null);
      const status = refreshStatus(db, batch.id);
      const materialCount = (db.prepare('SELECT COUNT(*) n FROM batch_material_links WHERE batch_id=?').get(batch.id) as { n: number }).n;
      const materialLineageMissing = materialCount === 0;
      const lineageFlags = materialLineageMissing ? [MATERIAL_LINEAGE_MISSING_FLAG] : [];
      auditRepository.writeAuditLog({
        action_code: created ? 'PRODUCTION_BATCH_DRAFT_CREATED' : 'PRODUCTION_BATCH_DRAFT_UPDATED',
        action_target_type: 'production_batch',
        action_target_uuid: batch.id,
        operator_name: operator,
        detail_json: JSON.stringify({
          idempotency_key: idemKey,
          process_code: facts.processCode,
          batch_no: facts.batchNo,
          process_window_id: facts.processWindowId,
          material_lot_ids: facts.materialLots.map(m => m.materialLotId),
          lab_lineage_ids: facts.labLineageIds ?? [],
          product_batch_id: facts.productBatchId ?? null,
          confidence: facts.confidence,
          alignment_method: facts.alignmentMethod,
          note: facts.note ?? null,
          created,
          material_lineage_missing: materialLineageMissing,
          lineage_flags: lineageFlags,
          security_profile: singleUser ? 'single_user' : 'controlled',
        }),
      });
      return {
        batchId: batch.id,
        created,
        status,
        materialLinksAdded,
        labLineageBound,
        productBound,
        ...(materialLineageMissing ? { materialLineageMissing: true, lineageFlags } : {}),
      };
    })();
  }

  /** 草稿补正：原料批增删、过程窗切换、置信度/方法更新、化验血缘与产品批关联。 */
  updateDraft(raw: UpdateDraftInput, operator: string): UpdateDraftResult {
    if (!raw || typeof raw !== 'object') throw new BatchAssemblyError('BATCH_ASSEMBLY_INPUT_INVALID', '入参不能为空');
    const batchId = id(raw.batchId, 'batchId');
    const expectedUpdatedAt = text256(raw.expectedUpdatedAt, 'expectedUpdatedAt');
    const patch = raw.patch ?? {};
    const addLots = patch.addMaterialLots ? normalizeMaterialLinks(patch.addMaterialLots) : [];
    const removeLotIds = uniqueIds(patch.removeMaterialLotIds, 'removeMaterialLotIds', 200);
    const windowId = patch.processWindowId == null ? null : id(patch.processWindowId, 'processWindowId');
    const confidence = patch.confidence == null ? null : confidenceOf(patch.confidence);
    const alignmentMethod = patch.alignmentMethod == null ? null : text256(patch.alignmentMethod, 'alignmentMethod');
    const labLineageIds = uniqueIds(patch.labLineageIds, 'labLineageIds', 500);
    const productBatchId = patch.productBatchId === undefined ? undefined : optionalId(patch.productBatchId, 'productBatchId');
    if ((confidence == null) !== (alignmentMethod == null)) {
      throw new BatchAssemblyError('BATCH_ASSEMBLY_INPUT_INVALID', 'confidence 与 alignmentMethod 必须同时提供');
    }
    const db = getDatabase();
    return db.transaction(() => {
      const batch = getBatch(db, batchId);
      assertDraftWritable(batch);
      if (batch.updated_at !== expectedUpdatedAt) {
        throw new BatchAssemblyError('BATCH_ASSEMBLY_STALE', '批次草稿已被其他操作修改，请重新读取后再补正');
      }
      const targetWindowId = windowId ?? undefined;
      let materialLinksAdded = 0;
      let materialLinksRemoved = 0;
      if (addLots.length) materialLinksAdded = bindMaterialLots(db, batch, addLots);
      if (removeLotIds.length) materialLinksRemoved = removeMaterialLots(db, batch, removeLotIds);
      if (targetWindowId || confidence != null) {
        const resolvedWindowId = targetWindowId ?? (db.prepare(
          'SELECT id FROM batch_process_windows WHERE batch_id=? AND process_code=? ORDER BY window_start,id LIMIT 1',
        ).get(batch.id, batch.process_code) as { id: string } | undefined)?.id;
        if (!resolvedWindowId) throw new BatchAssemblyError('BATCH_ASSEMBLY_WINDOW_NOT_FOUND', '批次尚无可更新的过程时间窗，请先指定 processWindowId');
        const win = assertWindowBelongs(db, batch, resolvedWindowId);
        const nextConfidence = confidence ?? win.confidence;
        const nextMethod = alignmentMethod ?? win.alignment_method;
        db.prepare('UPDATE batch_process_windows SET confidence=?,alignment_method=? WHERE id=?')
          .run(nextConfidence, nextMethod, resolvedWindowId);
      }
      const labLineageBound = labLineageIds.length ? bindLabLineage(db, batch, labLineageIds) : 0;
      const productBound = productBatchId === undefined ? false : bindProductBatch(db, batch, productBatchId);
      const status = refreshStatus(db, batch.id);
      auditRepository.writeAuditLog({
        action_code: 'PRODUCTION_BATCH_DRAFT_UPDATED',
        action_target_type: 'production_batch',
        action_target_uuid: batch.id,
        operator_name: operator,
        detail_json: JSON.stringify({
          add_material_lot_ids: addLots.map(m => m.materialLotId),
          remove_material_lot_ids: removeLotIds,
          process_window_id: targetWindowId ?? null,
          confidence: confidence ?? null,
          alignment_method: alignmentMethod ?? null,
          lab_lineage_ids: labLineageIds,
          product_batch_id: productBatchId === undefined ? null : productBatchId,
          note: patch.note ?? null,
        }),
      });
      return { batchId: batch.id, status, materialLinksAdded, materialLinksRemoved, labLineageBound, productBound };
    })();
  }

  /** 只读预检：返回确认前缺失的必要事实清单，不产生任何写入。 */
  preflightConfirm(batchId: string): PreflightResult {
    const target = id(batchId, 'batchId');
    const db = getDatabase();
    const { missing, warnings, lineageFlags, materialLineageMissing } = computeMissing(db, target);
    return {
      batchId: target,
      ok: missing.length === 0,
      missing,
      ...(warnings.length > 0 ? { warnings } : {}),
      ...(lineageFlags.length > 0 ? { lineageFlags } : {}),
      ...(materialLineageMissing ? { materialLineageMissing: true } : {}),
    };
  }

  /**
   * V6.7 J43：只读候选清单，供组装向导三处绑定入口改成“选”而不是“猜 ID”。
   *
   * 三段 SQL 的 WHERE 条件与 `bindMaterialLots` / `bindLabLineage` / `bindProductBatch`
   * 的受理条件逐条同源——候选里出现的每一项都必须是真能绑上的，否则界面只是
   * 把拒绝推迟到点按钮之后。本方法**不写任何东西**。
   */
  listCandidates(batchId: string): AssemblyCandidates {
    const target = id(batchId, 'batchId');
    const db = getDatabase();
    const batch = getBatch(db, target);

    // ① 原料批：排除已绑到本批次的（那些在上方表格里带「移除」按钮），
    //    以及已被其他工艺批次占用的（bindMaterialLots 的跨工艺污染防护会拒）。
    const materialRows = db.prepare(`SELECT m.id,m.material_code,m.material_name,m.supplier_id,
        m.received_at,m.quantity,m.quantity_unit
      FROM material_lots m
      WHERE NOT EXISTS (SELECT 1 FROM batch_material_links s WHERE s.material_lot_id=m.id AND s.batch_id=?)
        AND NOT EXISTS (
          SELECT 1 FROM batch_material_links x JOIN production_batches pb ON pb.id=x.batch_id
          WHERE x.material_lot_id=m.id AND x.batch_id<>? AND pb.process_code<>?)
      ORDER BY COALESCE(m.received_at,m.created_at) DESC,m.id
      LIMIT ?`).all(target, target, batch.process_code, CANDIDATE_LIMIT + 1) as Array<{
        id: string; material_code: string; material_name: string | null; supplier_id: string | null;
        received_at: string | null; quantity: number | null; quantity_unit: string | null;
      }>;

    // ② 化验血缘：限定在本批次过程窗的时间并集内——不限时段时 2000+ 条会把下拉撑爆，
    //    而批次能证明的化验也只有落在自己工况时段里的那些。
    const scope = db.prepare(`SELECT MIN(window_start) AS win_from,MAX(window_end) AS win_to
      FROM batch_process_windows WHERE batch_id=?`).get(target) as { win_from: string | null; win_to: string | null };
    const labFrom = scope?.win_from ?? batch.start_time ?? null;
    const labTo = scope?.win_to ?? batch.end_time ?? null;
    const labRows = db.prepare(`SELECT l.id,l.field_code,f.field_name AS field_name,l.quality_grade,
        l.verification_status,l.timestamp
      FROM data_lineage_records l
      JOIN field_dictionary f ON f.field_code=l.field_code
      WHERE l.batch_id IS NULL
        AND f.process_code=?
        AND NOT (l.acquisition_source='FILE' AND l.import_batch_id IS NULL)
        AND (LOWER(l.entity_type) NOT IN ('production_batch','batch') OR l.entity_id=?)
        AND (? IS NULL OR l.timestamp IS NULL OR l.timestamp>=?)
        AND (? IS NULL OR l.timestamp IS NULL OR l.timestamp<=?)
      ORDER BY l.timestamp,l.id
      LIMIT ?`).all(batch.process_code, target, labFrom, labFrom, labTo, labTo, CANDIDATE_LIMIT + 1) as Array<{
        id: string; field_code: string | null; field_name: string | null;
        quality_grade: string | null; verification_status: string | null; timestamp: string | null;
      }>;

    // ③ 产品批：同工艺、product/output 类型、未被别的生产批次占用，且厂区/装置作用域相容。
    const productRows = db.prepare(`SELECT id,batch_no,product_code,batch_type,parent_batch_id,plant_code,unit_code
      FROM production_batches
      WHERE process_code=? AND id<>?
        AND LOWER(batch_type) IN ('product','output')
        AND (parent_batch_id IS NULL OR parent_batch_id=?)
      ORDER BY COALESCE(start_time,created_at) DESC,id
      LIMIT ?`).all(batch.process_code, target, target, CANDIDATE_LIMIT + 1) as Array<{
        id: string; batch_no: string; product_code: string | null; batch_type: string;
        parent_batch_id: string | null; plant_code: string | null; unit_code: string | null;
      }>;
    const scopedProducts = productRows.filter(row =>
      (!batch.plant_code || row.plant_code === batch.plant_code)
      && (!batch.unit_code || row.unit_code === batch.unit_code));

    const cut = <T>(rows: T[]): { items: T[]; truncated: boolean } =>
      ({ items: rows.slice(0, CANDIDATE_LIMIT), truncated: rows.length > CANDIDATE_LIMIT });
    const materials = cut(materialRows);
    const labs = cut(labRows);
    const products = cut(scopedProducts);
    return {
      batchId: target,
      processCode: batch.process_code,
      labScope: { from: labFrom, to: labTo },
      materialLots: materials.items.map(row => ({
        id: row.id,
        materialCode: row.material_code,
        materialName: row.material_name,
        supplierId: row.supplier_id,
        receivedAt: row.received_at,
        quantity: row.quantity,
        quantityUnit: row.quantity_unit,
      })),
      labLineage: labs.items.map(row => ({
        id: row.id,
        fieldCode: row.field_code,
        fieldName: row.field_name,
        qualityGrade: row.quality_grade,
        verificationStatus: row.verification_status,
        timestamp: row.timestamp,
      })),
      productBatches: products.items.map(row => ({
        id: row.id,
        batchNo: row.batch_no,
        productCode: row.product_code,
        batchType: row.batch_type,
        alreadyLinked: row.parent_batch_id === target,
      })),
      truncated: {
        materialLots: materials.truncated,
        labLineage: labs.truncated,
        productBatches: products.truncated,
      },
    };
  }

  /**
   * 校验通过后调用既有 `batchLineageService.confirm()`；本方法不重写确认算法，
   * 只负责“确认前必要事实是否齐全”的结构化阻断与同事务审计。
   */
  confirmBatch(raw: ConfirmBatchAssemblyInput, operator: string): Record<string, unknown> {
    if (!raw || typeof raw !== 'object') throw new BatchAssemblyError('BATCH_ASSEMBLY_INPUT_INVALID', '入参不能为空');
    const batchId = id(raw.batchId, 'batchId');
    const processWindowId = id(raw.processWindowId, 'processWindowId');
    const singleUser = isSingleUserProfile();
    const materialLotIds = uniqueIds(raw.materialLotIds, 'materialLotIds', 200);
    if (!materialLotIds.length && !singleUser) {
      throw new BatchAssemblyError('BATCH_ASSEMBLY_INPUT_INVALID', '确认批次至少需要一条原料批次');
    }
    const labLineageIds = uniqueIds(raw.labLineageIds, 'labLineageIds', 500);
    const productBatchId = optionalId(raw.productBatchId, 'productBatchId');
    const confidence = confidenceOf(raw.confidence);
    const note = raw.note == null ? null : text256(raw.note, 'note');
    const db = getDatabase();
    return db.transaction(() => {
      const batch = getBatch(db, batchId);
      if (batch.locked_at || batch.status === 'confirmed') {
        throw new BatchAssemblyError('BATCH_ALREADY_CONFIRMED', `生产批次 ${batch.batch_no} 已确认锁定，不能重复确认`);
      }
      assertWindowBelongs(db, batch, processWindowId);
      const { missing, lineageFlags, materialLineageMissing } = computeMissing(db, batchId);
      if (missing.length > 0) throw new BatchAssemblyBlockedError(missing);
      if (materialLotIds.length === 0 && !materialLineageMissing) {
        throw new BatchAssemblyError('BATCH_ASSEMBLY_INPUT_INVALID', '该批次已关联原料批，确认时必须提交已关联的原料批清单');
      }
      const lightweightBatch = singleUser && materialLotIds.length === 0 && materialLineageMissing;
      const card = batchLineageService.confirm({
        batch_id: batchId,
        process_window_id: processWindowId,
        material_lot_ids: materialLotIds,
        allow_missing_material_lots: lightweightBatch,
        lab_lineage_ids: labLineageIds,
        product_batch_id: productBatchId,
        confidence,
        note,
      }, operator);
      auditRepository.writeAuditLog({
        action_code: 'PRODUCTION_BATCH_ASSEMBLY_CONFIRMED',
        action_target_type: 'production_batch',
        action_target_uuid: batchId,
        operator_name: operator,
        detail_json: JSON.stringify({
          process_window_id: processWindowId,
          material_lot_ids: materialLotIds,
          lab_lineage_ids: labLineageIds,
          product_batch_id: productBatchId,
          confidence,
          note,
          material_lineage_missing: materialLineageMissing,
          lineage_flags: lineageFlags,
          lightweight_batch: lightweightBatch,
          security_profile: singleUser ? 'single_user' : 'controlled',
        }),
      });
      return {
        ...card,
        material_lineage_missing: materialLineageMissing,
        lineage_flags: lineageFlags,
        ...(lightweightBatch ? { lightweight_batch: true } : {}),
      };
    })();
  }
}

export const batchAssemblyService = new BatchAssemblyService();
