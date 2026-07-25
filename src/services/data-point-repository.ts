/**
 * V6.0 Wave 1 · B1 落库层：把 IndustrialDataPoint 四正交维度写入/读回
 * `data_lineage_records`（v46 迁移已建表，禁止新建平行表/列，全局裁定 5）。
 *
 * camelCase（TS 侧）↔ snake_case（DB 列）映射见 recordDataPoint/rowToPoint。
 * IndustrialDataPoint 里没有专属 DB 列的字段（originalValue / equipmentId /
 * transformationHistory）打包进 original_value_json 一并落库，保证 listDataPoints
 * 读回后与写入前字段等值（往返无损）。
 */
import crypto from 'crypto';
import type Database from 'better-sqlite3';
import { getDatabase } from '../main/database';
import {
  IndustrialDataPoint,
  TransformationStep,
  validateIndustrialDataPoint,
} from './industrial-data-point';

function db(explicit?: Database.Database): Database.Database {
  return explicit ?? getDatabase();
}

interface OriginalValueEnvelope {
  originalValue?: unknown;
  equipmentId?: string | null;
  transformationHistory: TransformationStep[];
}

/**
 * 落一条数据点到 data_lineage_records。
 * @param fieldCode 可选：关联的字段字典编码（field_dictionary FK，不传则为 NULL）。
 * @returns 生成的 lineage id（uuid）。
 */
export function recordDataPoint(
  database: Database.Database | undefined,
  entityType: string,
  entityId: string,
  point: IndustrialDataPoint,
  fieldCode?: string | null,
): string {
  const verdict = validateIndustrialDataPoint(point);
  if (!verdict.valid) {
    throw new Error(`IndustrialDataPoint 校验失败：${verdict.errors.join('；')}`);
  }
  if (!entityType || !entityId) throw new Error('entityType / entityId 不能为空');

  const d = db(database);
  const id = crypto.randomUUID();
  const envelope: OriginalValueEnvelope = {
    originalValue: point.originalValue ?? null,
    equipmentId: point.equipmentId ?? null,
    transformationHistory: point.transformationHistory,
  };

  d.prepare(`
    INSERT INTO data_lineage_records (
      id, entity_type, entity_id, field_code,
      value_kind, acquisition_source, verification_status, quality_grade,
      source_system, source_tag, source_record_id,
      source_file_sha256, source_locator, import_batch_id, source_declared_by, source_declared_at,
      verified_by, verified_at, verification_note,
      original_value_json, current_value_json,
      unit, timestamp, quality_code, batch_id, version, created_at
    ) VALUES (
      @id, @entity_type, @entity_id, @field_code,
      @value_kind, @acquisition_source, @verification_status, @quality_grade,
      @source_system, @source_tag, @source_record_id,
      @source_file_sha256, @source_locator, @import_batch_id, @source_declared_by, @source_declared_at,
      @verified_by, @verified_at, @verification_note,
      @original_value_json, @current_value_json,
      @unit, @timestamp, @quality_code, @batch_id, @version, @created_at
    )
  `).run({
    id,
    entity_type: entityType,
    entity_id: entityId,
    field_code: fieldCode ?? null,
    value_kind: point.valueKind,
    acquisition_source: point.acquisitionSource,
    verification_status: point.verificationStatus,
    quality_grade: point.qualityGrade,
    source_system: point.sourceSystem,
    source_tag: point.sourceTag ?? null,
    source_record_id: point.sourceRecordId ?? null,
    source_file_sha256: point.sourceFileSha256 ?? null,
    source_locator: point.sourceLocator ?? null,
    import_batch_id: point.importBatchId ?? null,
    source_declared_by: point.sourceDeclaredBy ?? null,
    source_declared_at: point.sourceDeclaredAt ?? null,
    verified_by: point.verifiedBy ?? null,
    verified_at: point.verifiedAt ?? null,
    verification_note: point.verificationNote ?? null,
    original_value_json: JSON.stringify(envelope),
    current_value_json: JSON.stringify(point.value),
    unit: point.unit,
    timestamp: point.timestamp,
    quality_code: point.qualityCode ?? null,
    batch_id: point.batchId ?? null,
    version: point.version,
    created_at: new Date().toISOString(),
  });
  return id;
}

export interface StoredDataPoint {
  id: string;
  entityType: string;
  entityId: string;
  fieldCode: string | null;
  point: IndustrialDataPoint;
  createdAt: string;
}

function rowToPoint(row: Record<string, unknown>): StoredDataPoint {
  let envelope: OriginalValueEnvelope = { transformationHistory: [] };
  try {
    if (row.original_value_json) envelope = JSON.parse(String(row.original_value_json));
  } catch { /* 损坏的历史行不阻断读取，回退空历史 */ }
  let value: IndustrialDataPoint['value'] = null;
  try {
    value = row.current_value_json != null ? JSON.parse(String(row.current_value_json)) : null;
  } catch { value = row.current_value_json as never; }

  const point: IndustrialDataPoint = {
    value,
    unit: (row.unit as string | null) ?? null,
    timestamp: String(row.timestamp ?? ''),
    sourceSystem: String(row.source_system ?? ''),
    sourceTag: (row.source_tag as string | undefined) ?? undefined,
    sourceRecordId: (row.source_record_id as string | undefined) ?? undefined,
    batchId: (row.batch_id as string | undefined) ?? undefined,
    equipmentId: envelope.equipmentId ?? undefined,
    valueKind: row.value_kind as IndustrialDataPoint['valueKind'],
    acquisitionSource: row.acquisition_source as IndustrialDataPoint['acquisitionSource'],
    verificationStatus: row.verification_status as IndustrialDataPoint['verificationStatus'],
    qualityGrade: row.quality_grade as IndustrialDataPoint['qualityGrade'],
    qualityCode: (row.quality_code as string | undefined) ?? undefined,
    originalValue: envelope.originalValue,
    transformationHistory: envelope.transformationHistory || [],
    version: Number(row.version ?? 1),
    sourceFileSha256: (row.source_file_sha256 as string | null) ?? null,
    sourceLocator: (row.source_locator as string | null) ?? null,
    importBatchId: row.import_batch_id == null ? null : Number(row.import_batch_id),
    sourceDeclaredBy: (row.source_declared_by as string | null) ?? null,
    sourceDeclaredAt: (row.source_declared_at as string | null) ?? null,
    verifiedBy: (row.verified_by as string | null) ?? null,
    verifiedAt: (row.verified_at as string | null) ?? null,
    verificationNote: (row.verification_note as string | null) ?? null,
  };
  return {
    id: String(row.id),
    entityType: String(row.entity_type),
    entityId: String(row.entity_id),
    fieldCode: (row.field_code as string | null) ?? null,
    point,
    createdAt: String(row.created_at ?? ''),
  };
}

/** 读回某实体（如某任务）的全部数据点血缘行，按写入时间正序。 */
export function listDataPoints(
  database: Database.Database | undefined,
  entityType: string,
  entityId: string,
): StoredDataPoint[] {
  const d = db(database);
  const rows = d.prepare(
    'SELECT * FROM data_lineage_records WHERE entity_type = ? AND entity_id = ? ORDER BY created_at ASC, id ASC'
  ).all(entityType, entityId) as Array<Record<string, unknown>>;
  return rows.map(rowToPoint);
}
