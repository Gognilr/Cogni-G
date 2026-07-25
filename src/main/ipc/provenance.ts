/**
 * V6.0 Wave 1 · C1 数据血缘 IPC（`provenance:*` 命名空间）。
 *
 * · provenance:record / recordTransformation / recordConsumption —— 写：需 `provenance.edit` Capability Token
 *   （会话级 reusable，同 econ.edit/trace.edit 口径：血缘补录是停留页面内的连续轻量写）；
 * · provenance:traceBack / traceForward / ofEntity / get —— 只读：登录即可（C2 证据抽屉的数据源）。
 *
 * 粒度裁定（全局裁定 4）由 service 层单点执行，本层不复制规则，只做入参校验与鉴权。
 */
import { ipcMain } from 'electron';
import { z } from 'zod';
import { IpcContext } from '../ipc-context';
import { ipcOk, ipcErr } from '../ipc-result';
import { parseIpcInput } from '../ipc-policy';
import { capabilityManager } from '../ipc-capabilities';
import { getDatabase } from '../database';
import {
  recordOrigin,
  recordTransformation,
  recordConsumption,
  traceBack,
  traceForward,
  getLineageRecord,
  listLineageByEntity,
  LINEAGE_DATA_CLASSES,
  CONSUMER_TYPES,
  type RecordOriginInput,
} from '../../services/data-provenance-service';
import {
  ACQUISITION_SOURCES,
  QUALITY_GRADES,
  VALUE_KINDS,
  VERIFICATION_STATUSES,
} from '../../services/industrial-data-point';

const enumOf = <T extends readonly [string, ...string[]]>(vals: T) => z.enum(vals);

const OriginSchema = z.object({
  dataClass: enumOf(LINEAGE_DATA_CLASSES as unknown as [string, ...string[]]),
  entityType: z.string().trim().min(1).max(64).optional(),
  entityId: z.string().trim().min(1).max(200).optional(),
  fieldCode: z.string().trim().max(120).optional().nullable(),
  valueKind: enumOf(VALUE_KINDS as unknown as [string, ...string[]]),
  acquisitionSource: enumOf(ACQUISITION_SOURCES as unknown as [string, ...string[]]),
  verificationStatus: enumOf(VERIFICATION_STATUSES as unknown as [string, ...string[]]),
  qualityGrade: enumOf(QUALITY_GRADES as unknown as [string, ...string[]]),
  sourceSystem: z.string().trim().max(120).optional().nullable(),
  sourceTag: z.string().trim().max(200).optional().nullable(),
  sourceRecordId: z.string().trim().max(200).optional().nullable(),
  sourceFileSha256: z.string().trim().max(80).optional().nullable(),
  sourceLocator: z.string().trim().max(400).optional().nullable(),
  importBatchId: z.number().int().positive().optional().nullable(),
  sourceDeclaredBy: z.string().trim().max(80).optional().nullable(),
  sourceDeclaredAt: z.string().trim().max(40).optional().nullable(),
  verifiedBy: z.string().trim().max(80).optional().nullable(),
  verifiedAt: z.string().trim().max(40).optional().nullable(),
  verificationNote: z.string().trim().max(1000).optional().nullable(),
  value: z.unknown().optional(),
  originalValue: z.unknown().optional(),
  unit: z.string().trim().max(40).optional().nullable(),
  timestamp: z.string().trim().max(40).optional().nullable(),
  qualityCode: z.string().trim().max(40).optional().nullable(),
  batchId: z.string().trim().max(120).optional().nullable(),
  version: z.number().int().min(1).max(100000).optional(),
  capabilityToken: z.string().trim().min(1),
});

const TransformationSchema = z.object({
  inputLineageIds: z.union([z.string().trim().min(1), z.array(z.string().trim().min(1)).min(1).max(200)]),
  outputLineageId: z.string().trim().min(1).max(80),
  transformationType: z.string().trim().min(1).max(64),
  formulaId: z.string().trim().max(80).optional().nullable(),
  parameters: z.record(z.unknown()).optional().nullable(),
  performedAt: z.string().trim().max(40).optional().nullable(),
  capabilityToken: z.string().trim().min(1),
});

const ConsumptionSchema = z.object({
  lineageIds: z.union([z.string().trim().min(1), z.array(z.string().trim().min(1)).min(1).max(500)]),
  consumerType: enumOf(CONSUMER_TYPES as unknown as [string, ...string[]]),
  consumerId: z.string().trim().min(1).max(200),
  purpose: z.string().trim().max(200).optional().nullable(),
  capabilityToken: z.string().trim().min(1),
});

const TraceSchema = z.object({
  lineageId: z.string().trim().min(1).max(80),
  maxDepth: z.number().int().min(1).max(50).optional(),
});

const EntitySchema = z.object({
  entityType: z.string().trim().min(1).max(64),
  entityId: z.string().trim().min(1).max(200),
});

const GetSchema = z.object({ lineageId: z.string().trim().min(1).max(80) });

function errCode(e: unknown): string {
  return (e as { errorCode?: string }).errorCode || 'PROVENANCE_FAILED';
}

export function registerProvenanceHandlers(ctx: IpcContext): void {
  function requireProvenanceToken(token: string) {
    try {
      capabilityManager.verify(token, 'provenance.edit', { reusable: true });
      return null;
    } catch (e) {
      return ipcErr('CAPABILITY_REQUIRED', (e as Error).message);
    }
  }

  // 写：登记一条原始来源血缘（粒度由 service 按全局裁定 4 裁决）。
  ipcMain.handle('provenance:record', (_event, input?: unknown) => {
    const parsed = parseIpcInput(OriginSchema, input); if (!parsed.ok) return parsed.result;
    try { ctx.requireAuth(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    const denied = requireProvenanceToken(parsed.data.capabilityToken); if (denied) return denied;
    try {
      const { capabilityToken: _t, ...payload } = parsed.data;
      return ipcOk(recordOrigin(payload as unknown as RecordOriginInput, getDatabase()));
    } catch (e) { return ipcErr(errCode(e), (e as Error).message); }
  });

  // 写：登记一次数据变换（操作人取主进程会话，不接受渲染层传名）。
  ipcMain.handle('provenance:recordTransformation', (_event, input?: unknown) => {
    const parsed = parseIpcInput(TransformationSchema, input); if (!parsed.ok) return parsed.result;
    try { ctx.requireAuth(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    const denied = requireProvenanceToken(parsed.data.capabilityToken); if (denied) return denied;
    try {
      const d = parsed.data;
      return ipcOk(recordTransformation({
        inputLineageIds: d.inputLineageIds,
        outputLineageId: d.outputLineageId,
        transformationType: d.transformationType,
        formulaId: d.formulaId ?? null,
        parameters: (d.parameters as Record<string, unknown> | null) ?? null,
        performedBy: ctx.actor().name,
        performedAt: d.performedAt ?? null,
      }, getDatabase()));
    } catch (e) { return ipcErr(errCode(e), (e as Error).message); }
  });

  // 写：登记消费关系（谁用了这条数据）。
  ipcMain.handle('provenance:recordConsumption', (_event, input?: unknown) => {
    const parsed = parseIpcInput(ConsumptionSchema, input); if (!parsed.ok) return parsed.result;
    try { ctx.requireAuth(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    const denied = requireProvenanceToken(parsed.data.capabilityToken); if (denied) return denied;
    try {
      const d = parsed.data;
      return ipcOk(recordConsumption({
        lineageIds: d.lineageIds,
        consumerType: d.consumerType as (typeof CONSUMER_TYPES)[number],
        consumerId: d.consumerId,
        purpose: d.purpose ?? null,
      }, getDatabase()));
    } catch (e) { return ipcErr(errCode(e), (e as Error).message); }
  });

  // 只读：向上追溯（数据怎么来的）。
  ipcMain.handle('provenance:traceBack', (_event, input?: unknown) => {
    const parsed = parseIpcInput(TraceSchema, input); if (!parsed.ok) return parsed.result;
    try { ctx.requireAuth(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    try {
      return ipcOk(traceBack(parsed.data.lineageId, { maxDepth: parsed.data.maxDepth }, getDatabase()));
    } catch (e) { return ipcErr(errCode(e), (e as Error).message); }
  });

  // 只读：向下前推（数据影响了什么）。
  ipcMain.handle('provenance:traceForward', (_event, input?: unknown) => {
    const parsed = parseIpcInput(TraceSchema, input); if (!parsed.ok) return parsed.result;
    try { ctx.requireAuth(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    try {
      return ipcOk(traceForward(parsed.data.lineageId, { maxDepth: parsed.data.maxDepth }, getDatabase()));
    } catch (e) { return ipcErr(errCode(e), (e as Error).message); }
  });

  // 只读：某实体的全部血缘行（抽屉入口：点一条数据 → 先拿它的血缘 id）。
  ipcMain.handle('provenance:ofEntity', (_event, input?: unknown) => {
    const parsed = parseIpcInput(EntitySchema, input); if (!parsed.ok) return parsed.result;
    try { ctx.requireAuth(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    try {
      return ipcOk(listLineageByEntity(parsed.data.entityType, parsed.data.entityId, getDatabase()));
    } catch (e) { return ipcErr(errCode(e), (e as Error).message); }
  });

  // 只读：单条血缘详情。
  ipcMain.handle('provenance:get', (_event, input?: unknown) => {
    const parsed = parseIpcInput(GetSchema, input); if (!parsed.ok) return parsed.result;
    try { ctx.requireAuth(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    try {
      return ipcOk(getLineageRecord(parsed.data.lineageId, getDatabase()));
    } catch (e) { return ipcErr(errCode(e), (e as Error).message); }
  });
}
