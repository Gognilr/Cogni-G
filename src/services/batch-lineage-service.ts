/** V6.0 F2：已实体化生产批次的确认与可追溯批次卡。 */
import { getDatabase } from '../main/database';
import { computeBatchQualitySummary, persistableGrade } from './batch-quality-summary';
import { securityProfileForAuthorization } from '../main/ipc-capabilities';
import { resolveQualityEvents } from './data-quality-event-service';
import { taskBatchAlignmentService } from './task-batch-alignment-service';

export interface ConfirmBatchInput {
  batch_id: string;
  process_window_id: string;
  material_lot_ids: string[];
  /** B1-5：仅 single_user 单机专家档允许无原料批轻量成批（同时显式标注 material_lineage_missing）。 */
  allow_missing_material_lots?: boolean;
  /** data_lineage_records.id；化验专表在 V6 首批明确 Deferred。 */
  lab_lineage_ids?: string[];
  product_batch_id?: string | null;
  confidence: number;
  note?: string | null;
}

const id = (value: unknown, name: string): string => {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || text.length > 128) throw new Error(`${name} 无效`);
  return text;
};

class BatchLineageService {
  list(processCode?: string): unknown[] {
    const db = getDatabase();
    return db.prepare(`SELECT b.*, (SELECT COUNT(*) FROM batch_material_links l WHERE l.batch_id=b.id) AS material_count,
      (SELECT COUNT(*) FROM batch_process_windows w WHERE w.batch_id=b.id) AS window_count
      FROM production_batches b ${processCode ? 'WHERE b.process_code=?' : ''}
      ORDER BY b.start_time DESC, b.created_at DESC LIMIT 500`).all(...(processCode ? [processCode] : []));
  }

  card(batchId: string): Record<string, unknown> | null {
    const db = getDatabase(); const batch = db.prepare('SELECT * FROM production_batches WHERE id=?').get(batchId) as Record<string, unknown> | undefined;
    if (!batch) return null;
    const materials = db.prepare(`SELECT l.*, x.relation_type,x.quantity,x.unit,x.ratio,x.source_type
      FROM batch_material_links x JOIN material_lots l ON l.id=x.material_lot_id WHERE x.batch_id=? ORDER BY x.id`).all(batchId);
    const windows = db.prepare('SELECT * FROM batch_process_windows WHERE batch_id=? ORDER BY window_start,id').all(batchId);
    const products = db.prepare('SELECT * FROM production_batches WHERE parent_batch_id=? ORDER BY start_time,id').all(batchId);
    // V6.7 J45：`lab_evidence` 必须与**确认门的受理口径同源**。
    //
    // 首轮是无条件 `WHERE batch_id=?`，于是受控事实导入（模板 02/05/06）写在批次上的
    // **批次级血缘行**（entity_type='production_batch'、field_code 为空）也被当成「化验血缘」
    // 摆进批次卡；组装台确认时又把卡上这些 id 原样回传，`confirm()` 要求每条都能证明
    // 「字段属于本批次工艺」⇒ 必然抛「化验血缘字段无法证明属于目标批次工艺」。
    // 真机实测：必要事实全齐、确认按钮亮着，一点就是这句话，而界面上没有任何办法解除它
    // ——那几条不是用户绑的，是导入写的。
    // 所以这里按确认门的三条受理条件过滤；被排除的批次级血缘另行计数，如实告诉界面它们存在、
    // 但不参与确认，不做静默丢弃。
    const labs = db.prepare(`SELECT l.id,l.entity_type,l.entity_id,l.field_code,l.quality_grade,
        l.verification_status,l.source_system,l.source_record_id,l.timestamp,l.batch_id
      FROM data_lineage_records l
      JOIN field_dictionary f ON f.field_code=l.field_code
      WHERE l.batch_id=? AND f.process_code=(SELECT process_code FROM production_batches WHERE id=?)
        AND (LOWER(l.entity_type) NOT IN ('production_batch','batch') OR l.entity_id=?)
      ORDER BY l.timestamp,l.id LIMIT 500`).all(batchId, batchId, batchId);
    const controlledFactLineageCount = (db.prepare(`SELECT COUNT(*) AS n FROM data_lineage_records
      WHERE batch_id=? AND id NOT IN (SELECT value FROM json_each(?))`)
      .get(batchId, JSON.stringify((labs as Array<{ id: string }>).map(row => row.id))) as { n: number }).n;
    // M7：批次卡与确认门必须同口径——此前卡片显示「最新单条」、确认按「受控范围最差」，
    // 同一批次在两处显示不同等级，操作员据卡片判断会与实际阻断结果矛盾。
    const summary = computeBatchQualitySummary(db, batchId);
    const quality = summary.assessmentCount > 0
      ? {
          grade: summary.worstGrade,
          gate_status: summary.hasBlockedGate ? 'BLOCKED' : summary.worstGateStatus,
          scope_receipt_ids: summary.scopeReceiptIds,
          assessment_count: summary.assessmentCount,
        }
      : null;
    const events = db.prepare(`SELECT id,event_type,severity,message,resolved,created_at FROM data_quality_events WHERE batch_id=? ORDER BY resolved,created_at DESC LIMIT 200`).all(batchId);
    return {
      batch, materials, process_windows: windows, product_batches: products,
      lab_evidence: labs,
      /** J45：挂在本批次、但不是逐值化验血缘的记录数（受控事实导入写的批次级血缘）。 */
      controlled_fact_lineage_count: controlledFactLineageCount,
      material_lineage_missing: materials.length === 0,
      lineage_flags: materials.length === 0 ? ['material_lineage_missing'] : [],
      quality, quality_events: events,
    };
  }

  confirm(raw: ConfirmBatchInput, operator: string): Record<string, unknown> {
    const batchId = id(raw.batch_id, 'batch_id'); const windowId = id(raw.process_window_id, 'process_window_id');
    const lots = [...new Set((raw.material_lot_ids || []).map(x => id(x, 'material_lot_id')))];
    const allowLightweight = raw.allow_missing_material_lots === true && securityProfileForAuthorization() === 'single_user';
    if (!lots.length && !allowLightweight) throw new Error('确认批次至少需要一条原料批次');
    if (!Number.isFinite(raw.confidence) || raw.confidence < 0 || raw.confidence > 1) throw new Error('confidence 必须在 0 到 1 之间');
    const labIds = [...new Set((raw.lab_lineage_ids || []).map(x => id(x, 'lab_lineage_id')))];
    const productId = raw.product_batch_id == null ? null : id(raw.product_batch_id, 'product_batch_id');
    const db = getDatabase();
    return db.transaction(() => {
      const batch = db.prepare(`SELECT id,plant_code,unit_code,process_code,locked_at
        FROM production_batches WHERE id=?`).get(batchId) as {
          id: string;
          plant_code: string | null;
          unit_code: string | null;
          process_code: string;
          locked_at: string | null;
        } | undefined;
      if (!batch) throw new Error('生产批次不存在');
      if (batch.locked_at) throw new Error('生产批次已确认锁定，不能重复组装');
      const window = db.prepare('SELECT id,batch_id,process_code FROM batch_process_windows WHERE id=?').get(windowId) as { id: string; batch_id: string; process_code: string } | undefined;
      if (!window || window.batch_id !== batchId || window.process_code !== batch.process_code) throw new Error('过程窗不属于该生产批次');
      const linked = new Set((db.prepare('SELECT material_lot_id FROM batch_material_links WHERE batch_id=?').all(batchId) as Array<{ material_lot_id: string }>).map(x => x.material_lot_id));
      if (lots.some(x => !linked.has(x))) throw new Error('原料批次必须已通过对齐建议关联到该生产批次');
      if (productId) {
        const product = db.prepare(`SELECT id,plant_code,unit_code,process_code,batch_type,parent_batch_id
          FROM production_batches WHERE id=?`).get(productId) as {
            id: string;
            plant_code: string | null;
            unit_code: string | null;
            process_code: string;
            batch_type: string;
            parent_batch_id: string | null;
          } | undefined;
        if (!product || product.process_code !== batch.process_code || !/^(product|output)$/i.test(product.batch_type)) throw new Error('产品批次不存在或不属于同一工艺');
        if ((batch.plant_code && product.plant_code !== batch.plant_code)
          || (batch.unit_code && product.unit_code !== batch.unit_code)) {
          throw new Error('产品批次不属于同一厂区或装置作用域');
        }
        if (product.parent_batch_id && product.parent_batch_id !== batchId) throw new Error('产品批次已关联到其他生产批次');
        db.prepare('UPDATE production_batches SET parent_batch_id=?,updated_at=? WHERE id=?').run(batchId, new Date().toISOString(), productId);
      }
      if (labIds.length) {
        const marks = labIds.map(() => '?').join(',');
        const rows = db.prepare(`SELECT l.id,l.batch_id,l.entity_type,l.entity_id,l.field_code,
          l.acquisition_source,l.import_batch_id,f.process_code AS field_process_code
          FROM data_lineage_records l
          LEFT JOIN field_dictionary f ON f.field_code=l.field_code
          WHERE l.id IN (${marks})`).all(...labIds) as Array<{
            id: string;
            batch_id: string | null;
            entity_type: string;
            entity_id: string;
            field_code: string | null;
            acquisition_source: string;
            import_batch_id: number | null;
            field_process_code: string | null;
          }>;
        if (rows.length !== labIds.length) throw new Error('存在未找到的化验血缘记录');
        if (rows.some(r => r.batch_id && r.batch_id !== batchId)) throw new Error('化验血缘记录已绑定到其他生产批次');
        if (rows.some(r => !r.field_code || r.field_process_code !== batch.process_code)) {
          throw new Error('化验血缘字段无法证明属于目标批次工艺');
        }
        if (rows.some(r => r.acquisition_source === 'FILE' && r.import_batch_id == null)) {
          throw new Error('化验血缘缺少可验证的文件导入回执');
        }
        if (rows.some(r => /^(production_batch|batch)$/i.test(r.entity_type) && r.entity_id !== batchId)) {
          throw new Error('化验血缘实体与目标生产批次不相容');
        }
        db.prepare(`UPDATE data_lineage_records SET batch_id=? WHERE id IN (${marks})`).run(batchId, ...labIds);
      }
      // M7：批次质量取受控范围最差等级（口径唯一实现在 batch-quality-summary），不再只抄最新单条。
      // 抄录 D 级：旧 GRADE_ORDER 不含 'D'，最差为 D 时会被写成 NULL，等于把最坏情况记成「无评估」。
      const grade = persistableGrade(computeBatchQualitySummary(db, batchId).worstGrade);
      const now = new Date().toISOString();
      db.prepare(`UPDATE production_batches SET status='confirmed',data_quality_grade=?,locked_at=?,locked_by=?,updated_at=? WHERE id=?`)
        .run(grade, now, operator, now, batchId);
      // 批次稍后才确认时，重试落在其生产周期内的文件来源任务；歧义会留在数据工程待办。
      taskBatchAlignmentService.alignTasksForConfirmedBatch(batchId, operator, db);
      return this.card(batchId)!;
    })();
  }

  /**
   * 质量重评后的正式抄录入口。
   *
   * 合成工厂先建立批次，再由导入/H1 质量服务补齐质量评估；这里复用与确认门
   * 完全相同的 batch-quality-summary 口径刷新批次等级，不让 seed-factory 直接
   * UPDATE 质量列，也不把历史的 A/B/C 初始占位当成最终质量结论。
   */
  refreshQualityGrade(batchId: string): string | null {
    const target = id(batchId, 'batch_id');
    const db = getDatabase();
    return db.transaction(() => {
      const exists = db.prepare('SELECT 1 FROM production_batches WHERE id=?').get(target);
      if (!exists) throw new Error('生产批次不存在');
      const grade = persistableGrade(computeBatchQualitySummary(db, target).worstGrade);
      db.prepare('UPDATE production_batches SET data_quality_grade=?,updated_at=? WHERE id=?')
        .run(grade, new Date().toISOString(), target);
      return grade;
    })();
  }

  bindQualityEvents(batchId: string, eventIds: string[]): { bound: number } {
    const target = id(batchId, 'batch_id'); const ids = [...new Set(eventIds.map(x => id(x, 'event_id')))];
    if (!ids.length) throw new Error('至少选择一条质量例外');
    const db = getDatabase();
    return db.transaction(() => {
      const batch = db.prepare('SELECT id,process_code FROM production_batches WHERE id=?').get(target) as {
        id: string;
        process_code: string;
      } | undefined;
      if (!batch) throw new Error('生产批次不存在');
      const marks = ids.map(() => '?').join(',');
      const rows = db.prepare(`SELECT e.id,e.batch_id,e.field_code,
        a.entity_type,a.entity_id,a.batch_id AS assessment_batch_id,
        f.process_code AS field_process_code
        FROM data_quality_events e
        LEFT JOIN data_quality_assessments a ON a.id=e.assessment_id
        LEFT JOIN field_dictionary f ON f.field_code=e.field_code
        WHERE e.id IN (${marks})`).all(...ids) as Array<{
          id: string;
          batch_id: string | null;
          field_code: string | null;
          entity_type: string | null;
          entity_id: string | null;
          assessment_batch_id: string | null;
          field_process_code: string | null;
        }>;
      if (rows.length !== ids.length) throw new Error('存在未找到的质量例外');
      if (rows.some(r => r.batch_id && r.batch_id !== target)) throw new Error('质量例外已绑定到其他批次');
      if (rows.some(r => {
        const assessmentMatches = r.assessment_batch_id === target
          || (/^(production_batch|batch)$/i.test(r.entity_type || '') && r.entity_id === target);
        return !assessmentMatches;
      })) throw new Error('质量例外的 assessment/entity 无法证明属于目标生产批次');
      if (rows.some(r => r.field_code && r.field_process_code !== batch.process_code)) {
        throw new Error('质量例外字段不属于目标批次工艺');
      }
      return { bound: db.prepare(`UPDATE data_quality_events SET batch_id=? WHERE id IN (${marks})`).run(target, ...ids).changes };
    })();
  }

  /**
   * R30：批次卡上的质量例外处理入口。
   *
   * 只负责「限定在本批次」这一层语义；处理本身走 data-quality-event-service 的唯一实现，
   * 避免同一张表出现两套写语义（数据质量域另有覆盖无批次绑定例外的入口）。
   */
  resolveQualityEvents(
    batchId: string,
    eventIds: string[],
    resolvedBy: string,
  ): { resolved: number; alreadyResolved: number; resolved_at: string } {
    const target = id(batchId, 'batch_id');
    const db = getDatabase();
    return db.transaction(() => resolveQualityEvents(db, {
      eventIds,
      resolvedBy,
      scopeBatchId: target,
    }))();
  }
}
export const batchLineageService = new BatchLineageService();
