import crypto from 'crypto';
import type Database from 'better-sqlite3';
import { recordOrigin } from '../services/data-provenance-service';
import {
  findReceiptBySha,
  writeImportReceipt,
  type ImportReceiptRow,
} from '../services/import-receipt-service';
import type {
  BatchLinkFact,
  ControlledDraftCorrection,
  ControlledFactPlanAction,
  ControlledFactPlannedRow,
  ControlledFactSourceDeclaration,
  MaterialLotFact,
  OperationCycleFact,
} from '../services/handover-batch-ingestion-types';

interface ProductionBatchRow {
  id: string;
  process_code: string;
  batch_type: string;
  batch_no: string;
  parent_batch_id: string | null;
  start_time: string | null;
  end_time: string | null;
  status: string;
  product_code: string | null;
  source_system: string | null;
  source_record_id: string | null;
  locked_at: string | null;
  updated_at: string;
}

interface MaterialLotRow {
  id: string;
  material_code: string;
  material_name: string;
  supplier_id: string | null;
  supplier_lot_no: string | null;
  received_at: string | null;
  quantity: number | null;
  quantity_unit: string | null;
  storage_location: string | null;
  source_system: string | null;
  source_record_id: string | null;
}

interface ProcessWindowRow {
  id: string;
  batch_id: string;
  process_code: string;
  equipment_node_id: string | null;
  window_start: string;
  window_end: string;
  window_type: string;
  confidence: number | null;
  alignment_method: string | null;
}

export class HandoverFactRepositoryError extends Error {
  constructor(public readonly errorCode: string, message: string) {
    super(message);
    this.name = 'HandoverFactRepositoryError';
  }
}

const same = (left: unknown, right: unknown): boolean =>
  (left == null ? null : left) === (right == null ? null : right);

const stableId = (prefix: string, key: string): string =>
  `${prefix}_${crypto.createHash('sha256').update(key, 'utf8').digest('hex').slice(0, 32)}`;

export function stableMaterialLotId(sourceSystem: string, purchaseBatchNo: string): string {
  return stableId('mlot', `${sourceSystem}\u0000${purchaseBatchNo}`);
}

export function stableProductionBatchId(processCode: string, batchNo: string): string {
  return stableId('pb', `${processCode}\u0000${batchNo}`);
}

export function stableProcessWindowId(processCode: string, cycleKey: string): string {
  return stableId('bpw', `${processCode}\u0000${cycleKey}`);
}

export class HandoverBatchIngestionRepository {
  constructor(readonly database: Database.Database) {}

  processExists(processCode: string): boolean {
    return Boolean(this.database.prepare('SELECT 1 FROM process_defs WHERE process_code=?').get(processCode));
  }

  findReceipt(fileSha256: string): ImportReceiptRow | null {
    return findReceiptBySha(fileSha256, this.database);
  }

  planMaterial(fact: MaterialLotFact, source: ControlledFactSourceDeclaration): ControlledFactPlannedRow {
    const row = this.database.prepare('SELECT * FROM material_lots WHERE id=?').get(fact.materialLotId) as MaterialLotRow | undefined;
    if (!row) return planned(fact, 'CREATE', [fact.materialLotId]);
    if (this.priorFactConflicts('material_lot', fact.materialLotId, fact)) {
      throw new HandoverFactRepositoryError(
        'FACT_BUSINESS_CONFLICT',
        `采购批次 ${fact.purchaseBatchNo} 的文件事实与既有血缘记录不一致`,
      );
    }
    const exact = row.material_code === fact.purchaseBatchNo
      && row.material_name === fact.materialName
      && same(row.supplier_id, fact.supplierCode)
      && same(row.supplier_lot_no, fact.purchaseBatchNo)
      && same(row.received_at, fact.receivedAt)
      && same(row.quantity, fact.quantity)
      && same(row.quantity_unit, fact.quantityUnit)
      && same(row.storage_location, fact.storageLocation)
      && same(row.source_system, source.sourceSystem)
      && same(row.source_record_id, fact.purchaseBatchNo);
    if (!exact) {
      throw new HandoverFactRepositoryError(
        'FACT_BUSINESS_CONFLICT',
        `采购批次 ${fact.purchaseBatchNo} 已存在，但数量、日期、供应商或来源事实不一致`,
      );
    }
    return planned(fact, 'REUSE', [fact.materialLotId]);
  }

  planCycle(
    fact: OperationCycleFact,
    source: ControlledFactSourceDeclaration,
    correction?: ControlledDraftCorrection,
  ): ControlledFactPlannedRow {
    const cycle = this.findCycleBatch(fact.processCode, fact.businessKey);
    let action: ControlledFactPlanAction = 'CREATE';
    let batchId = fact.productionBatchId;
    if (cycle) {
      this.assertDraftWritable(cycle, `生产周期 ${fact.towerCode}/${fact.cycleSequence}`);
      const exact = cycle.process_code === fact.processCode
        && cycle.batch_type === cycleBatchType(fact.cycleType)
        && same(cycle.start_time, fact.startTime)
        && same(cycle.end_time, fact.endTime)
        && same(cycle.source_system, source.sourceSystem)
        && same(cycle.source_record_id, fact.businessKey);
      const priorConflict = this.priorFactConflicts('production_batch', cycle.id, fact);
      if (!exact || priorConflict) {
        this.assertControlledCorrection(cycle, fact, correction, `生产周期 ${fact.towerCode}/${fact.cycleSequence}`);
        action = 'UPDATE_DRAFT';
      } else {
        action = 'REUSE';
      }
      batchId = cycle.id;
    }
    const win = this.database.prepare('SELECT * FROM batch_process_windows WHERE id=?')
      .get(fact.processWindowId) as ProcessWindowRow | undefined;
    if (win) {
      const exact = win.batch_id === batchId
        && win.process_code === fact.processCode
        && win.window_start === fact.startTime
        && win.window_end === fact.endTime
        && win.window_type === 'production_cycle'
        && same(win.alignment_method, 'CONTROLLED_TEMPLATE_05');
      if (!exact) {
        if (!cycle) {
          throw new HandoverFactRepositoryError(
            'FACT_BUSINESS_CONFLICT',
            `生产周期 ${fact.towerCode}/${fact.cycleSequence} 的过程时间窗与既有事实冲突`,
          );
        }
        this.assertControlledCorrection(cycle, fact, correction, `生产周期 ${fact.towerCode}/${fact.cycleSequence}`);
        action = 'UPDATE_DRAFT';
      } else if (action !== 'UPDATE_DRAFT') {
        action = 'REUSE';
      }
    } else if (cycle) {
      action = 'UPDATE_DRAFT';
    }
    const materialId = this.resolveMaterialReference(fact.blendingBatchNo);
    return planned(fact, action, [batchId, fact.processWindowId, ...(materialId ? [materialId] : [])]);
  }

  planBatchLink(
    fact: BatchLinkFact,
    source: ControlledFactSourceDeclaration,
    correction?: ControlledDraftCorrection,
  ): ControlledFactPlannedRow {
    const cycle = this.findCycleBatch(fact.processCode, `${fact.towerCode}:${fact.cycleSequence}`);
    const green = this.productionByBatchNo(fact.greenBatchNo);
    if (cycle && green && cycle.id !== green.id) {
      throw new HandoverFactRepositoryError(
        'FACT_BUSINESS_CONFLICT',
        `塔周期 ${fact.towerCode}/${fact.cycleSequence} 与生焦批号 ${fact.greenBatchNo} 已分别绑定不同草稿`,
      );
    }
    const root = green ?? cycle;
    let action: ControlledFactPlanAction = root ? 'REUSE' : 'CREATE';
    const rootId = root?.id ?? stableProductionBatchId(fact.processCode, fact.greenBatchNo);
    if (root) {
      this.assertDraftWritable(root, `生产批次 ${fact.greenBatchNo}`);
      const priorConflict = this.priorFactConflicts('production_batch', root.id, fact);
      if (root.process_code !== fact.processCode) {
        throw new HandoverFactRepositoryError('FACT_BUSINESS_CONFLICT', `生产批次 ${fact.greenBatchNo} 已属于其他工艺`);
      }
      const exactGreenRoot = root.batch_no === fact.greenBatchNo
        && root.batch_type === 'green_coke'
        && same(root.source_system, source.sourceSystem)
        && same(root.source_record_id, `${fact.towerCode}:${fact.cycleSequence}`);
      if (cycle && cycle.batch_no !== fact.greenBatchNo) {
        action = 'UPDATE_DRAFT';
      } else if (priorConflict || !exactGreenRoot) {
        this.assertControlledCorrection(root, fact, correction, `生产批次 ${fact.greenBatchNo}`);
        action = 'UPDATE_DRAFT';
      }
    }
    const ids = [rootId];
    if (fact.calcinedBatchNo) {
      const calcined = this.planChildBatch(
        fact.calcinedBatchNo,
        fact.processCode,
        'calcined_coke',
        rootId,
        fact.calcinationStartTime,
        fact.calcinationEndTime,
        null,
        source,
        `${fact.calcinedBatchNo}|${fact.calcinerCode ?? ''}`,
        fact,
        correction,
      );
      ids.push(calcined.id);
      if (calcined.action !== 'REUSE') action = action === 'CREATE' ? 'CREATE' : 'UPDATE_DRAFT';
    }
    if (fact.productBatchNo) {
      const parentId = fact.calcinedBatchNo
        ? stableProductionBatchId(fact.processCode, fact.calcinedBatchNo)
        : rootId;
      const product = this.planChildBatch(
        fact.productBatchNo,
        fact.processCode,
        'product',
        parentId,
        null,
        null,
        fact.productCode,
        source,
        fact.productBatchNo,
        fact,
        correction,
      );
      ids.push(product.id);
      if (product.action !== 'REUSE') action = action === 'CREATE' ? 'CREATE' : 'UPDATE_DRAFT';
    }
    return planned(fact, action, ids);
  }

  writeReceipt(input: {
    fileName: string;
    fileSha256: string;
    rowCount: number;
    timeFrom: string | null;
    timeTo: string | null;
    operatorName: string;
    processCode: string | null;
    templateNumber: 2 | 5 | 6;
    templateName: string;
    source: ControlledFactSourceDeclaration;
  }): number {
    return writeImportReceipt({
      fileName: input.fileName,
      fileSha256: input.fileSha256,
      rowCount: input.rowCount,
      timeFrom: input.timeFrom,
      timeTo: input.timeTo,
      status: 'facts_imported',
      importedBy: input.operatorName,
      processCode: input.processCode,
      templateId: input.templateNumber,
      templateName: input.templateName,
      sourceDeclaredBy: input.source.declaredBy,
      sourceDeclaredAt: input.source.declaredAt,
    }, this.database);
  }

  /**
   * V6.7 J26：受控事实（模板 02/05/06）落库时**血缘来源从所属导入回执继承**。
   *
   * 与 J14 完全同型：列建好了、渲染层也在读，但这条链上没有任何写入方写过它——
   * 首客真机导入的 4 个生产批次与 4 个生产周期窗全是列默认值 `LEGACY_EXISTING`
   *（"来源不明的历史遗留"），而它们恰恰经过了模板识别、表头签名、示例行剔除、
   * 计划哈希与幂等回执的完整受控链，是证据最充分的一类数据。
   *
   * 写法沿用 J14 的结论：**不在每个 INSERT 里抄字面量**（抄的迟早与回执分家），
   * 而是用子查询从回执继承；老库缺列时整段退化为不写，绝不因血缘缺失让导入失败。
   */
  private originColumn(table: string): { col: string; expr: string } {
    // 两侧都要有列才写：事实表有、回执表没有时，子查询会直接抛 no such column，
    // 那等于血缘没配齐就不让导入——本仓库在迁移上刚栽过这种 fail-closed（见记忆：
    // 迁移不得依赖可选旧列）。缺任一侧就整段不写，让列默认值生效。
    const hasColumn = (name: string): boolean => (this.database.prepare(`PRAGMA table_info(${name})`)
      .all() as Array<{ name: string }>).some(column => column.name === 'data_origin');
    if (!hasColumn(table) || !hasColumn('historian_import_batches')) return { col: '', expr: '' };
    return {
      col: ',data_origin',
      expr: ",COALESCE((SELECT data_origin FROM historian_import_batches WHERE batch_id=?), 'LEGACY_EXISTING')",
    };
  }

  applyMaterial(fact: MaterialLotFact, source: ControlledFactSourceDeclaration, now: string, receiptId: number): ControlledFactPlanAction {
    const plan = this.planMaterial(fact, source);
    if (plan.action === 'CREATE') {
      const lotOrigin = this.originColumn('material_lots');
      this.database.prepare(`INSERT INTO material_lots
        (id,material_code,material_name,supplier_id,supplier_lot_no,received_at,quantity,quantity_unit,
         storage_location,source_system,source_record_id,quality_grade,created_at${lotOrigin.col})
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?${lotOrigin.expr})`).run(
        fact.materialLotId,
        fact.purchaseBatchNo,
        fact.materialName,
        fact.supplierCode,
        fact.purchaseBatchNo,
        fact.receivedAt,
        fact.quantity,
        fact.quantityUnit,
        fact.storageLocation,
        source.sourceSystem,
        fact.purchaseBatchNo,
        null,
        now,
        ...(lotOrigin.col ? [receiptId] : []),
      );
    }
    return plan.action;
  }

  applyCycle(
    fact: OperationCycleFact,
    source: ControlledFactSourceDeclaration,
    now: string,
    receiptId: number,
    correction?: ControlledDraftCorrection,
  ): ControlledFactPlanAction {
    const plan = this.planCycle(fact, source, correction);
    const batchId = plan.entityIds[0];
    const existingBatch = this.database.prepare('SELECT * FROM production_batches WHERE id=?')
      .get(batchId) as ProductionBatchRow | undefined;
    if (!existingBatch) {
      const cycleBatchOrigin = this.originColumn('production_batches');
      this.database.prepare(`INSERT INTO production_batches
        (id,process_code,batch_type,batch_no,parent_batch_id,start_time,end_time,status,product_code,
         source_system,source_record_id,data_quality_grade,locked_at,locked_by,created_at,updated_at${cycleBatchOrigin.col})
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?${cycleBatchOrigin.expr})`).run(
        batchId,
        fact.processCode,
        cycleBatchType(fact.cycleType),
        fact.placeholderBatchNo,
        null,
        fact.startTime,
        fact.endTime,
        'draft',
        null,
        source.sourceSystem,
        fact.businessKey,
        null,
        null,
        null,
        now,
        now,
        ...(cycleBatchOrigin.col ? [receiptId] : []),
      );
    } else if (plan.action === 'UPDATE_DRAFT' && correction) {
      const changed = this.database.prepare(`UPDATE production_batches
        SET batch_type=?,start_time=?,end_time=?,source_system=?,source_record_id=?,updated_at=?
        WHERE id=? AND updated_at=? AND locked_at IS NULL AND status IN ('draft','ready_for_confirmation')`).run(
        cycleBatchType(fact.cycleType),
        fact.startTime,
        fact.endTime,
        source.sourceSystem,
        fact.businessKey,
        now,
        batchId,
        correction.expectedUpdatedAt,
      );
      if (changed.changes !== 1) {
        throw new HandoverFactRepositoryError(
          'FACT_DRAFT_CORRECTION_STALE',
          `生产周期 ${fact.towerCode}/${fact.cycleSequence} 已被其他操作修改，请重新预览`,
        );
      }
    }
    const existingWindow = this.database.prepare('SELECT * FROM batch_process_windows WHERE id=?')
      .get(fact.processWindowId) as ProcessWindowRow | undefined;
    if (!existingWindow) {
      const windowOrigin = this.originColumn('batch_process_windows');
      this.database.prepare(`INSERT INTO batch_process_windows
        (id,batch_id,process_code,equipment_node_id,window_start,window_end,window_type,
         steady_state_window_id,confidence,alignment_method,created_at${windowOrigin.col})
        VALUES (?,?,?,?,?,?,?,?,?,?,?${windowOrigin.expr})`).run(
        fact.processWindowId,
        batchId,
        fact.processCode,
        null,
        fact.startTime,
        fact.endTime,
        'production_cycle',
        null,
        1,
        'CONTROLLED_TEMPLATE_05',
        now,
        ...(windowOrigin.col ? [receiptId] : []),
      );
    } else if (plan.action === 'UPDATE_DRAFT') {
      this.database.prepare(`UPDATE batch_process_windows
        SET batch_id=?,process_code=?,window_start=?,window_end=?,window_type='production_cycle',
            confidence=1,alignment_method='CONTROLLED_TEMPLATE_05'
        WHERE id=?`).run(
        batchId,
        fact.processCode,
        fact.startTime,
        fact.endTime,
        fact.processWindowId,
      );
      this.database.prepare(`DELETE FROM batch_material_links
        WHERE batch_id=? AND relation_type='INPUT' AND source_type='CONTROLLED_TEMPLATE_05'`).run(batchId);
    }
    this.linkMaterialIfResolved(batchId, fact.blendingBatchNo, now);
    return plan.action;
  }

  applyBatchLink(
    fact: BatchLinkFact,
    source: ControlledFactSourceDeclaration,
    now: string,
    receiptId: number,
    correction?: ControlledDraftCorrection,
  ): ControlledFactPlanAction {
    const plan = this.planBatchLink(fact, source, correction);
    const cycleKey = `${fact.towerCode}:${fact.cycleSequence}`;
    const cycle = this.findCycleBatch(fact.processCode, cycleKey);
    const green = this.productionByBatchNo(fact.greenBatchNo);
    let rootId: string;
    if (green) {
      rootId = green.id;
      if (plan.action === 'UPDATE_DRAFT' && correction) {
        const changed = this.database.prepare(`UPDATE production_batches
          SET batch_type='green_coke',source_system=?,source_record_id=?,updated_at=?
          WHERE id=? AND updated_at=? AND locked_at IS NULL AND status IN ('draft','ready_for_confirmation')`).run(
          source.sourceSystem,
          cycleKey,
          now,
          rootId,
          correction.expectedUpdatedAt,
        );
        if (changed.changes !== 1) {
          throw new HandoverFactRepositoryError(
            'FACT_DRAFT_CORRECTION_STALE',
            `生产批次 ${fact.greenBatchNo} 已被其他操作修改，请重新预览`,
          );
        }
      }
    } else if (cycle) {
      rootId = cycle.id;
      this.database.prepare(`UPDATE production_batches
        SET batch_no=?,batch_type='green_coke',source_system=?,updated_at=?
        WHERE id=?`).run(fact.greenBatchNo, source.sourceSystem, now, rootId);
    } else {
      rootId = stableProductionBatchId(fact.processCode, fact.greenBatchNo);
      this.insertProductionBatch({
        receiptId,
        id: rootId,
        processCode: fact.processCode,
        batchType: 'green_coke',
        batchNo: fact.greenBatchNo,
        parentBatchId: null,
        startTime: null,
        endTime: null,
        productCode: null,
        sourceSystem: source.sourceSystem,
        sourceRecordId: cycleKey,
        now,
      });
    }
    if (fact.calcinedBatchNo) {
      const id = stableProductionBatchId(fact.processCode, fact.calcinedBatchNo);
      const existing = this.productionByBatchNo(fact.calcinedBatchNo);
      if (!existing) {
        this.insertProductionBatch({
          receiptId,
          id,
          processCode: fact.processCode,
          batchType: 'calcined_coke',
          batchNo: fact.calcinedBatchNo,
          parentBatchId: rootId,
          startTime: fact.calcinationStartTime,
          endTime: fact.calcinationEndTime,
          productCode: null,
          sourceSystem: source.sourceSystem,
          sourceRecordId: `${fact.calcinedBatchNo}|${fact.calcinerCode ?? ''}`,
          now,
        });
      } else if (correction) {
        this.updateChildBatch(existing, {
          processCode: fact.processCode,
          batchType: 'calcined_coke',
          parentBatchId: rootId,
          startTime: fact.calcinationStartTime,
          endTime: fact.calcinationEndTime,
          productCode: null,
          sourceSystem: source.sourceSystem,
          sourceRecordId: `${fact.calcinedBatchNo}|${fact.calcinerCode ?? ''}`,
          now,
        });
      }
    }
    if (fact.productBatchNo) {
      const id = stableProductionBatchId(fact.processCode, fact.productBatchNo);
      const existing = this.productionByBatchNo(fact.productBatchNo);
      if (!existing) {
        this.insertProductionBatch({
          receiptId,
          id,
          processCode: fact.processCode,
          batchType: 'product',
          batchNo: fact.productBatchNo,
          parentBatchId: fact.calcinedBatchNo
            ? stableProductionBatchId(fact.processCode, fact.calcinedBatchNo)
            : rootId,
          startTime: null,
          endTime: null,
          productCode: fact.productCode,
          sourceSystem: source.sourceSystem,
          sourceRecordId: fact.productBatchNo,
          now,
        });
      } else if (correction) {
        this.updateChildBatch(existing, {
          processCode: fact.processCode,
          batchType: 'product',
          parentBatchId: fact.calcinedBatchNo
            ? stableProductionBatchId(fact.processCode, fact.calcinedBatchNo)
            : rootId,
          startTime: null,
          endTime: null,
          productCode: fact.productCode,
          sourceSystem: source.sourceSystem,
          sourceRecordId: fact.productBatchNo,
          now,
        });
      }
    }
    return plan.action;
  }

  recordLineage(input: {
    receiptId: number;
    fileName: string;
    fileSha256: string;
    source: ControlledFactSourceDeclaration;
    fact: ControlledFactRowForLineage;
    entityType: string;
    entityId: string;
    batchId?: string | null;
    commitmentHash: string;
    planHash: string;
  }): string {
    const lineageValue = {
      ...input.fact,
      __controlledFactCommitment: input.commitmentHash,
      __controlledFactPlanHash: input.planHash,
    };
    return recordOrigin({
      dataClass: 'DERIVED',
      entityType: input.entityType,
      entityId: input.entityId,
      valueKind: 'OBSERVED',
      acquisitionSource: 'FILE',
      // 模板识别与语法校验不等于业务审批；沿用既有逐值血缘口径，保持未核验状态。
      verificationStatus: 'UNVERIFIED',
      qualityGrade: 'B',
      sourceSystem: input.source.sourceSystem,
      sourceRecordId: input.fact.businessKey,
      sourceFileSha256: input.fileSha256,
      sourceLocator: `${input.fileName}#row=${input.fact.rowNumber}`,
      importBatchId: input.receiptId,
      sourceDeclaredBy: input.source.declaredBy,
      sourceDeclaredAt: input.source.declaredAt,
      value: lineageValue,
      originalValue: lineageValue,
      timestamp: factTimestamp(input.fact),
      batchId: input.batchId ?? null,
    }, this.database).id;
  }

  findReceiptCommitment(receiptId: number): string | null {
    const rows = this.database.prepare(`SELECT current_value_json FROM data_lineage_records
      WHERE import_batch_id=? ORDER BY id`).all(receiptId) as Array<{ current_value_json: string | null }>;
    if (rows.length === 0) return null;
    const commitments = new Set<string>();
    for (const row of rows) {
      try {
        const value = JSON.parse(row.current_value_json ?? 'null') as Record<string, unknown> | null;
        const commitment = value?.__controlledFactCommitment;
        if (typeof commitment !== 'string' || !/^[0-9a-f]{64}$/.test(commitment)) return null;
        commitments.add(commitment);
      } catch {
        return null;
      }
    }
    if (commitments.size !== 1) {
      throw new HandoverFactRepositoryError(
        'FACT_REPLAY_EVIDENCE_CORRUPT',
        `导入回执 ${receiptId} 的确认指纹不一致，禁止按幂等重放返回`,
      );
    }
    return [...commitments][0];
  }

  findReceiptPlanHash(receiptId: number): string | null {
    const rows = this.database.prepare(`SELECT current_value_json FROM data_lineage_records
      WHERE import_batch_id=? ORDER BY id`).all(receiptId) as Array<{ current_value_json: string | null }>;
    if (rows.length > 0) {
      const planHashes = new Set<string>();
      let missing = false;
      for (const row of rows) {
        try {
          const value = JSON.parse(row.current_value_json ?? 'null') as Record<string, unknown> | null;
          const planHash = value?.__controlledFactPlanHash;
          if (planHash === undefined || planHash === null) {
            missing = true;
            continue;
          }
          if (typeof planHash !== 'string' || !/^[0-9a-f]{64}$/i.test(planHash)) {
            throw new HandoverFactRepositoryError(
              'FACT_REPLAY_EVIDENCE_CORRUPT',
              `导入回执 ${receiptId} 的原计划指纹无效，禁止按幂等重放返回`,
            );
          }
          planHashes.add(planHash.toLowerCase());
        } catch (error) {
          if (error instanceof HandoverFactRepositoryError) throw error;
          throw new HandoverFactRepositoryError(
            'FACT_REPLAY_EVIDENCE_CORRUPT',
            `导入回执 ${receiptId} 的血缘 JSON 损坏，禁止按幂等重放返回`,
          );
        }
      }
      if (planHashes.size > 1 || (planHashes.size > 0 && missing)) {
        throw new HandoverFactRepositoryError(
          'FACT_REPLAY_EVIDENCE_CORRUPT',
          `导入回执 ${receiptId} 的原计划指纹不一致，禁止按幂等重放返回`,
        );
      }
      if (planHashes.size === 1) return [...planHashes][0];
    }

    const hasAuditTable = this.database.prepare(
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name='audit_logs'",
    ).get();
    if (!hasAuditTable) return null;
    const audits = this.database.prepare(`SELECT detail_json FROM audit_logs
      WHERE action_code='HANDOVER_FACTS_IMPORTED'
        AND action_target_type='historian_import_receipt' AND action_target_id=?
      ORDER BY id`).all(receiptId) as Array<{ detail_json: string | null }>;
    if (audits.length === 0) return null;
    const planHashes = new Set<string>();
    for (const audit of audits) {
      try {
        const detail = JSON.parse(audit.detail_json ?? 'null') as Record<string, unknown> | null;
        const planHash = detail?.plan_hash;
        if (typeof planHash !== 'string' || !/^[0-9a-f]{64}$/i.test(planHash)) {
          throw new HandoverFactRepositoryError(
            'FACT_REPLAY_EVIDENCE_CORRUPT',
            `导入回执 ${receiptId} 的审计计划指纹无效，禁止按幂等重放返回`,
          );
        }
        planHashes.add(planHash.toLowerCase());
      } catch (error) {
        if (error instanceof HandoverFactRepositoryError) throw error;
        throw new HandoverFactRepositoryError(
          'FACT_REPLAY_EVIDENCE_CORRUPT',
          `导入回执 ${receiptId} 的审计 JSON 损坏，禁止按幂等重放返回`,
        );
      }
    }
    if (planHashes.size !== 1) {
      throw new HandoverFactRepositoryError(
        'FACT_REPLAY_EVIDENCE_CORRUPT',
        `导入回执 ${receiptId} 的审计计划指纹不一致，禁止按幂等重放返回`,
      );
    }
    return [...planHashes][0];
  }

  private planChildBatch(
    batchNo: string,
    processCode: string,
    batchType: string,
    parentBatchId: string,
    startTime: string | null,
    endTime: string | null,
    productCode: string | null,
    source: ControlledFactSourceDeclaration,
    sourceRecordId: string,
    fact: BatchLinkFact,
    correction?: ControlledDraftCorrection,
  ): { id: string; action: ControlledFactPlanAction } {
    const id = stableProductionBatchId(processCode, batchNo);
    const row = this.productionByBatchNo(batchNo);
    if (!row) return { id, action: 'CREATE' };
    this.assertDraftWritable(row, `生产批次 ${batchNo}`);
    const priorConflict = this.priorFactConflicts('production_batch', row.id, fact);
    const exact = row.id === id
      && row.process_code === processCode
      && row.batch_type === batchType
      && same(row.parent_batch_id, parentBatchId)
      && same(row.start_time, startTime)
      && same(row.end_time, endTime)
      && same(row.product_code, productCode)
      && same(row.source_system, source.sourceSystem)
      && same(row.source_record_id, sourceRecordId);
    if (!exact || priorConflict) {
      this.assertControlledCorrection(row, fact, correction, `生产批次 ${batchNo}`);
      return { id: row.id, action: 'UPDATE_DRAFT' };
    }
    return { id: row.id, action: 'REUSE' };
  }

  private insertProductionBatch(input: {
    /** V6.7 J26：血缘来源从所属回执继承。 */
    receiptId: number;
    id: string;
    processCode: string;
    batchType: string;
    batchNo: string;
    parentBatchId: string | null;
    startTime: string | null;
    endTime: string | null;
    productCode: string | null;
    sourceSystem: string;
    sourceRecordId: string;
    now: string;
  }): void {
    const origin = this.originColumn('production_batches');
    this.database.prepare(`INSERT INTO production_batches
      (id,process_code,batch_type,batch_no,parent_batch_id,start_time,end_time,status,product_code,
       source_system,source_record_id,data_quality_grade,locked_at,locked_by,created_at,updated_at${origin.col})
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?${origin.expr})`).run(
      input.id,
      input.processCode,
      input.batchType,
      input.batchNo,
      input.parentBatchId,
      input.startTime,
      input.endTime,
      'draft',
      input.productCode,
      input.sourceSystem,
      input.sourceRecordId,
      null,
      null,
      null,
      input.now,
      input.now,
      ...(origin.col ? [input.receiptId] : []),
    );
  }

  private updateChildBatch(
    row: ProductionBatchRow,
    input: {
      processCode: string;
      batchType: string;
      parentBatchId: string | null;
      startTime: string | null;
      endTime: string | null;
      productCode: string | null;
      sourceSystem: string;
      sourceRecordId: string;
      now: string;
    },
  ): void {
    const changed = this.database.prepare(`UPDATE production_batches
      SET process_code=?,batch_type=?,parent_batch_id=?,start_time=?,end_time=?,product_code=?,
          source_system=?,source_record_id=?,updated_at=?
      WHERE id=? AND locked_at IS NULL AND status IN ('draft','ready_for_confirmation')`).run(
      input.processCode,
      input.batchType,
      input.parentBatchId,
      input.startTime,
      input.endTime,
      input.productCode,
      input.sourceSystem,
      input.sourceRecordId,
      input.now,
      row.id,
    );
    if (changed.changes !== 1) {
      throw new HandoverFactRepositoryError(
        'FACT_DRAFT_CORRECTION_STALE',
        `生产批次 ${row.batch_no} 已锁定或被其他操作修改，请重新预览`,
      );
    }
  }

  private findCycleBatch(processCode: string, cycleKey: string): ProductionBatchRow | undefined {
    return this.database.prepare(`SELECT * FROM production_batches
      WHERE process_code=? AND source_record_id=?
      ORDER BY CASE WHEN batch_type='production_cycle' THEN 0 ELSE 1 END,id LIMIT 1`)
      .get(processCode, cycleKey) as ProductionBatchRow | undefined;
  }

  private productionByBatchNo(batchNo: string): ProductionBatchRow | undefined {
    return this.database.prepare('SELECT * FROM production_batches WHERE batch_no=?')
      .get(batchNo) as ProductionBatchRow | undefined;
  }

  private assertDraftWritable(row: ProductionBatchRow, label: string): void {
    if (row.locked_at || row.status === 'confirmed') {
      throw new HandoverFactRepositoryError('FACT_BATCH_LOCKED', `${label} 已确认锁定，模板导入不得覆盖`);
    }
  }

  private priorFactConflicts(
    entityType: string,
    entityId: string,
    fact: ControlledFactRowForLineage,
  ): boolean {
    const rows = this.database.prepare(`SELECT current_value_json FROM data_lineage_records
      WHERE entity_type=? AND entity_id=? ORDER BY created_at DESC,rowid DESC LIMIT 20`)
      .all(entityType, entityId) as Array<{ current_value_json: string | null }>;
    for (const row of rows) {
      if (!row.current_value_json) continue;
      try {
        const prior = JSON.parse(row.current_value_json) as Record<string, unknown>;
        if (prior.kind !== fact.kind) continue;
        return JSON.stringify(comparableFact(prior)) !== JSON.stringify(comparableFact(fact));
      } catch (error) {
        if (error instanceof HandoverFactRepositoryError) throw error;
        throw new HandoverFactRepositoryError(
          'FACT_LINEAGE_CORRUPT',
          `业务键 ${fact.businessKey} 的既有血缘 JSON 损坏，禁止继续覆盖`,
        );
      }
    }
    return false;
  }

  private assertControlledCorrection(
    row: ProductionBatchRow,
    fact: ControlledFactRowForLineage,
    correction: ControlledDraftCorrection | undefined,
    label: string,
  ): void {
    if (!correction) {
      throw new HandoverFactRepositoryError(
        'FACT_BUSINESS_CONFLICT',
        `${label} 与既有事实不一致；草稿补正必须显式提交原因和当前版本`,
      );
    }
    if (correction.businessKey !== fact.businessKey || correction.expectedUpdatedAt !== row.updated_at) {
      throw new HandoverFactRepositoryError(
        'FACT_DRAFT_CORRECTION_STALE',
        `${label} 的草稿版本已变化，请重新预览后补正`,
      );
    }
    this.assertDraftWritable(row, label);
  }

  private linkMaterialIfResolved(batchId: string, blendingBatchNo: string | null, now: string): void {
    const materialId = this.resolveMaterialReference(blendingBatchNo);
    if (!materialId) return;
    const exists = this.database.prepare(`SELECT 1 FROM batch_material_links
      WHERE batch_id=? AND material_lot_id=? AND relation_type='INPUT'`).get(batchId, materialId);
    if (!exists) {
      this.database.prepare(`INSERT INTO batch_material_links
        (batch_id,material_lot_id,relation_type,quantity,unit,ratio,source_type,created_at)
        VALUES (?,?,'INPUT',NULL,NULL,NULL,'CONTROLLED_TEMPLATE_05',?)`).run(batchId, materialId, now);
    }
  }

  private resolveMaterialReference(blendingBatchNo: string | null): string | null {
    if (!blendingBatchNo) return null;
    const rows = this.database.prepare(`SELECT id FROM material_lots
      WHERE source_record_id=? OR supplier_lot_no=? ORDER BY id LIMIT 2`)
      .all(blendingBatchNo, blendingBatchNo) as Array<{ id: string }>;
    if (rows.length > 1) {
      throw new HandoverFactRepositoryError('FACT_BUSINESS_CONFLICT', `对应原料/掺混批号 ${blendingBatchNo} 命中多条物料批`);
    }
    return rows[0]?.id ?? null;
  }
}

type ControlledFactRowForLineage = MaterialLotFact | OperationCycleFact | BatchLinkFact;

function planned(
  fact: ControlledFactRowForLineage,
  action: ControlledFactPlanAction,
  entityIds: string[],
): ControlledFactPlannedRow {
  return { rowNumber: fact.rowNumber, businessKey: fact.businessKey, action, entityIds, fact };
}

function factTimestamp(fact: ControlledFactRowForLineage): string | null {
  if (fact.kind === 'material_lot') return fact.receivedAt;
  if (fact.kind === 'operation_cycle') return fact.startTime;
  return fact.calcinationStartTime;
}

function cycleBatchType(cycleType: string): string {
  return `cycle:${cycleType}`;
}

function comparableFact(fact: Record<string, unknown> | ControlledFactRowForLineage): Record<string, unknown> {
  const copy = { ...(fact as Record<string, unknown>) };
  delete copy.rowNumber;
  delete copy.note;
  delete copy.__controlledFactCommitment;
  return Object.fromEntries(Object.entries(copy).sort(([left], [right]) => left.localeCompare(right)));
}
