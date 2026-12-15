import { ipcMain } from 'electron';
import { z } from 'zod';
import { IpcContext } from '../ipc-context';
import { capabilityManager } from '../ipc-capabilities';
import { ipcErr, ipcOk } from '../ipc-result';
import { parseIpcInput } from '../ipc-policy';
import { graphRepository } from '../../repositories/graph-repository';
import {
  industrialSemanticService,
  SemanticContractError,
} from '../../services/industrial-semantic-service';
import {
  measurementStateService,
} from '../../services/measurement-state-service';
import { MEASUREMENT_GATE_CODES } from '../../shared/types/measurement-state';
import {
  ACTUAL_OR_STANDARD,
  CONTROL_RELATIONS,
  DECISION_ROLES,
  DRY_OR_WET,
  INSTRUMENT_ROLES,
  MASS_OR_MOLAR,
  MEASUREMENT_STATUSES,
  MAPPING_STATUSES,
  PHASES,
  QUANTITY_KINDS,
  VALUE_SEMANTICS,
} from '../../shared/types/industrial-semantics';

const finiteNumber = z.number().finite();
const nullableFiniteNumber = finiteNumber.nullable().optional();
const MeasurementPatchSchema = z.object({
  process_code: z.string().trim().min(1).max(128).nullable().optional(),
  asset_id: z.string().trim().min(1).max(256).nullable().optional(),
  source_profile_id: z.string().trim().min(1).max(256).nullable().optional(),
  source_tag: z.string().trim().min(1).max(256).nullable().optional(),
  quantity_kind: z.enum(QUANTITY_KINDS).optional(),
  canonical_unit: z.string().trim().min(1).max(64).nullable().optional(),
  value_semantics: z.enum(VALUE_SEMANTICS).optional(),
  instrument_role: z.enum(INSTRUMENT_ROLES).optional(),
  decision_role: z.enum(DECISION_ROLES).optional(),
  medium: z.string().trim().max(256).nullable().optional(),
  phase: z.enum(PHASES).optional(),
  basis: z.object({
    mass_or_molar: z.enum(MASS_OR_MOLAR).nullable().optional(),
    dry_or_wet: z.enum(DRY_OR_WET).nullable().optional(),
    actual_or_standard: z.enum(ACTUAL_OR_STANDARD).nullable().optional(),
    reference_temperature_c: nullableFiniteNumber,
    reference_pressure_kpa: nullableFiniteNumber,
  }).strict().optional(),
  sampling_period_s: finiteNumber.positive().nullable().optional(),
  expected_lag_s: z.object({
    min: finiteNumber,
    max: finiteNumber,
  }).strict().nullable().optional(),
  control_relation: z.enum(CONTROL_RELATIONS).optional(),
  installation_position: z.string().trim().min(1).max(256).nullable().optional(),
  instrument_range_min: nullableFiniteNumber,
  instrument_range_max: nullableFiniteNumber,
  calibration_valid_from: z.string().trim().min(1).max(64).nullable().optional(),
  calibration_valid_until: z.string().trim().min(1).max(64).nullable().optional(),
  measurement_status: z.enum(MEASUREMENT_STATUSES).optional(),
  mapping_status: z.enum(MAPPING_STATUSES).optional(),
  mapping_confidence: finiteNumber.min(0).max(1).optional(),
}).strict();

const ReviseMeasurementSchema = z.object({
  field_code: z.string().trim().min(1).max(128),
  patch: MeasurementPatchSchema,
  change_reason: z.string().trim().min(1).max(2_000),
}).strict();

const FieldSchema = z.object({
  field_code: z.string().trim().min(1).max(128),
}).strict();

const ExceptionsSchema = z.object({
  process_code: z.string().trim().min(1).max(128).optional(),
}).strict();

const BindingSchema = z.object({
  node_id: z.string().trim().min(1).max(128),
  field_code: z.string().trim().min(1).max(128),
  sort_order: z.number().int().min(0).max(100_000).optional(),
  is_external_send: z.number().int().min(0).max(1).optional(),
}).strict();

const SelectSchema = z.object({
  field_code: z.string().trim().min(1).max(128),
  process_code: z.string().trim().min(1).max(128),
  at: z.string().trim().min(1).max(64).optional(),
  max_age_seconds: z.number().finite().positive().max(31_536_000).optional(),
}).strict();

function requireMeasurementWrite(ctx: IpcContext, capabilityToken?: string) {
  try {
    ctx.requireAdmin();
    capabilityManager.verify(capabilityToken || '', 'graph.edit', { reusable: true });
    return null;
  } catch (error) {
    const code = (error as { errorCode?: string }).errorCode || 'CAPABILITY_REQUIRED';
    return ipcErr(code, (error as Error).message);
  }
}

function serviceError(error: unknown, fallbackCode: string) {
  if (error instanceof SemanticContractError) return ipcErr(error.code, error.message);
  return ipcErr(fallbackCode, (error as Error).message);
}

export function registerMeasurementHandlers(ctx: IpcContext): void {
  ipcMain.handle('measurement:get', (_event, raw: unknown) => {
    const parsed = parseIpcInput(FieldSchema, raw);
    if (!parsed.ok) return parsed.result;
    try {
      ctx.requireAdmin();
      const semantic = industrialSemanticService.get(parsed.data.field_code);
      return semantic ? ipcOk({ ...semantic, field_name: graphRepository.getField(parsed.data.field_code)?.field_name ?? null }) : ipcErr('MEASURE_FIELD_NOT_FOUND', '测点字段不存在');
    } catch (error) {
      return serviceError(error, 'MEASUREMENT_GET_FAILED');
    }
  });

  ipcMain.handle('measurement:listExceptions', (_event, raw: unknown) => {
    const parsed = parseIpcInput(ExceptionsSchema, raw);
    if (!parsed.ok) return parsed.result;
    try {
      ctx.requireAdmin();
      return ipcOk(measurementStateService.listExceptions(parsed.data.process_code));
    } catch (error) {
      return serviceError(error, 'MEASUREMENT_EXCEPTIONS_FAILED');
    }
  });

  ipcMain.handle('measurement:evaluateBinding', (_event, raw: unknown) => {
    const parsed = parseIpcInput(z.object({
      field_code: z.string().trim().min(1).max(128),
      process_code: z.string().trim().min(1).max(128),
      at: z.string().trim().min(1).max(64).optional(),
    }).strict(), raw);
    if (!parsed.ok) return parsed.result;
    try {
      ctx.requireAdmin();
      return ipcOk(measurementStateService.evaluateBinding(
        parsed.data.field_code,
        parsed.data.process_code,
        parsed.data.at,
      ));
    } catch (error) {
      return serviceError(error, 'MEASUREMENT_BINDING_GATE_FAILED');
    }
  });

  ipcMain.handle('measurement:select', (_event, raw: unknown) => {
    const parsed = parseIpcInput(SelectSchema, raw);
    if (!parsed.ok) return parsed.result;
    try {
      ctx.requireAdmin();
      return ipcOk(measurementStateService.selectBestObservation(
        parsed.data.field_code,
        parsed.data.process_code,
        { at: parsed.data.at, max_age_seconds: parsed.data.max_age_seconds },
      ));
    } catch (error) {
      return serviceError(error, 'MEASUREMENT_SELECT_FAILED');
    }
  });

  ipcMain.handle('measurement:revise', (_event, raw: unknown, capabilityToken?: string) => {
    const parsed = parseIpcInput(ReviseMeasurementSchema, raw);
    if (!parsed.ok) return parsed.result;
    const auth = requireMeasurementWrite(ctx, capabilityToken);
    if (auth) return auth;
    try {
      const actor = ctx.actor();
      return ipcOk(industrialSemanticService.revise(
        parsed.data.field_code,
        parsed.data.patch,
        actor.name,
        parsed.data.change_reason,
      ));
    } catch (error) {
      return serviceError(error, 'MEASUREMENT_REVISE_FAILED');
    }
  });

  ipcMain.handle('measurement:bind', (_event, raw: unknown, capabilityToken?: string) => {
    const parsed = parseIpcInput(BindingSchema, raw);
    if (!parsed.ok) return parsed.result;
    const auth = requireMeasurementWrite(ctx, capabilityToken);
    if (auth) return auth;
    try {
      const node = graphRepository.getNode(parsed.data.node_id);
      if (!node) return ipcErr('GRAPH_NODE_NOT_FOUND', '图谱节点不存在');
      const gate = measurementStateService.evaluateBinding(parsed.data.field_code, node.process_code);
      // R50/Q-144：绑定只要求字段存在且属于本工艺；映射确认、量程、采样、标定等契约缺项
      // 在测点徽标上标「计量阻断」、在组态检查里逐项列出，不再把「建得出字段、挂不到设备」卡死在绑定处。
      const hardReasons = gate.reasons.filter(reason =>
        reason === MEASUREMENT_GATE_CODES.FIELD_NOT_FOUND || reason === MEASUREMENT_GATE_CODES.PROCESS_MISMATCH);
      if (hardReasons.length > 0) {
        return ipcErr('MEASUREMENT_BIND_BLOCKED', hardReasons.includes(MEASUREMENT_GATE_CODES.FIELD_NOT_FOUND)
          ? '字段字典中没有这个测点，请先在字典里建立。'
          : '这个测点属于其它工艺，不能绑定到当前工艺的节点。');
      }
      const otherNodes = graphRepository.listNodesByField(parsed.data.field_code)
        .filter(nodeId => nodeId !== parsed.data.node_id);
      if (otherNodes.length > 0) {
        return ipcErr('FIELD_ALREADY_BOUND', `field_code 已绑定到其他节点：${otherNodes.join(', ')}`);
      }
      return ipcOk({ metric: graphRepository.bindMetric(parsed.data), contract_gaps: gate.reasons, contract_ready: gate.allowed });
    } catch (error) {
      return serviceError(error, 'MEASUREMENT_BIND_FAILED');
    }
  });
}

