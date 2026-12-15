/**
 * V6.8 S4-2a（R24 / S4 方案 §3.1–§3.3）· 放大推演任务骨架。
 *
 * 放大推演是一类普通分析任务（task_type='scale_up_deduction'）：
 *   · process_code 取**目标级**工艺——第二道规则、脱敏策略、字段字典全按任务的工艺取，必须是目标装置的口径；
 *   · 基准任务（起始级工艺的已有任务，草稿也可）的数值只经**已确认的字段映射**换成目标级字段后进入任务，
 *     落成目标级字段的值行（data_source='scaleup_basis'）；没有已确认映射的起始级字段不进任务、不出境；
 *   · 映射要求人工换算单位的字段**不进任务**（本软件不自动换算：静默换算与静默绑定是同一类错误），其余字段照常；
 *   · 放大依据缺失 / 倍数不是有限正数 → 不建（沿用 V6.4 Q1 纪律：不按 1 倍静默估算）；
 *   · 一个目标级字段被多个起始级字段映射到 → 全部不进任务（从并列来源里挑一个就是替人断言了没证据的事）；
 *   · 重放幂等：同一项目 / 同一对级别 / 同一基准任务 / 同一「映射 + 基准值指纹」/ 同一放大倍数 → 返回已有任务（reused=true），不重复建。
 *
 * 这些任务的数值是「起始规模基准值贴着目标级字段名」，**不得进入训练 / 语料 / 案例**（§3.6）：
 * 值行带 data_source='scaleup_basis'，不写窗口特征契约哈希，不走 fillTaskFromWindowStats；
 * 其余各条按 analysis_tasks 取样的查询里的排除见 test:v68-s4-train-exclusion。
 *
 * 创建授权：createTask 对该类型要求模块私有的 SCALEUP_DEDUCTION_CREATE_GRANT，本服务是唯一持有者。
 * 出境（S4-2b）：起始级标识并入本地标识清单（outbound-identity-projection 的 collectScaleupSourceScope）、
 * scaleup_context 块与 ML 先验（scaleup-deduction-outbound）、第二道规则放大模式（rule-engine-service）、
 * 外发入口许可门（outbound/scaleup-deduction-license-guard）；值行逐值血缘与 evidence_status='scaleup_basis' 也在建任务时一并写下。
 */
import { getDatabase } from '../main/database';
import { settingsRepository } from '../repositories/settings-repository';
import { auditRepository } from '../repositories/audit-repository';
import { taskRepository, SCALEUP_DEDUCTION_CREATE_GRANT } from '../repositories/task-repository';
import { TaskType, TaskSource, ConfidentialityLevel } from '../shared/enums';
import { semanticSha256Hex } from '../shared/contracts/canonical-hash';
import { compareScaleBases } from './scaleup-service';
import { scaleupFieldMappingService } from './scaleup-field-mapping-service';
import { TaskLayerPlacement, layerForBinding, type BoundInfo, type TaskValueLayer } from './task-layer-placement';
import { recordOrigin } from './data-provenance-service';
import { SCALEUP_BASIS_LINEAGE_SOURCE_SYSTEM, taskValueEntityType, type TaskValueTable } from './task-value-evidence-service';

export type DeductionBlockCode =
  | 'SCALEUP_PROJECT_NOT_FOUND' | 'SCALEUP_PROJECT_NOT_ACTIVE' | 'SCALEUP_LEVELS_INVALID'
  | 'SCALEUP_LEVEL_UNBOUND' | 'SCALEUP_BASIS_MISSING' | 'SCALEUP_BASIS_INCOMPATIBLE'
  | 'BASE_TASK_NOT_FOUND' | 'BASE_TASK_PROCESS_MISMATCH' | 'BASE_TASK_TRASHED' | 'BASE_TASK_IS_DEDUCTION' | 'BASE_TASK_NO_VALUES'
  | 'SCALEUP_NO_CONFIRMED_MAPPING' | 'SCALEUP_NO_CARRIED_FIELDS' | 'SCALEUP_NO_EXTERNAL_SEND_FIELD';

export interface DeductionBlock { code: DeductionBlockCode; message: string }

export interface DeductionInput {
  project_id: number;
  from_level: string;
  to_level: string;
  base_task_id: number;
}

export interface CarriedField {
  from_field_code: string;
  to_field_code: string;
  mapping_id: number | null;
  quantity_kind: string | null;
  layer: TaskValueLayer;
  is_external_send: number;
  value: number;
}

export interface DeductionPlan {
  mode: 'IDENTITY' | 'MAPPED';
  carried: CarriedField[];
  /** 有基准值、但没有已确认映射的起始级字段（跨工艺才有）。 */
  unmapped: string[];
  /** 映射要求人工换算单位而被排除的字段。 */
  excluded_unit_conversion: Array<{ from_field_code: string; to_field_code: string }>;
  /** 映射到的目标级字段在目标级图谱里没有绑定位置而被排除的字段。 */
  excluded_unbound: string[];
  /** 多个起始级字段映射到同一个目标级字段而被全部排除。 */
  excluded_many_to_one: Array<{ from_field_code: string; to_field_code: string }>;
  confirmed_mapping_count: number;
}

export interface DeductionReadiness {
  ready: boolean;
  /** 缺项一次列全（不是撞一个报一个）。 */
  blocks: DeductionBlock[];
  scale_ratio: number | null;
  extrapolation_exceeded: boolean;
  plan: DeductionPlan | null;
  /** 给操作员看的人话汇总（不含任何字段码）。 */
  notes: string[];
}

export interface DeductionCreateResult {
  task_id: number;
  reused: boolean;
  scale_ratio: number;
  extrapolation_exceeded: boolean;
  carried_count: number;
  unmapped_count: number;
  notes: string[];
}

export class ScaleupDeductionError extends Error {
  readonly errorCode: string;
  readonly blocks: DeductionBlock[];
  constructor(errorCode: string, message: string, blocks: DeductionBlock[] = []) {
    super(message);
    this.name = 'ScaleupDeductionError';
    this.errorCode = errorCode;
    this.blocks = blocks;
  }
}

const LEVEL_LABEL: Record<string, string> = { lab: '小试', pilot: '中试', prod: '生产' };
const MAX_PROJECT_NAME_IN_TASK_NAME = 60;
/** 值行的数据来源标记：训练 / 语料 / 案例一律据此（连同任务类型）排除。 */
export const SCALEUP_BASIS_DATA_SOURCE = 'scaleup_basis';

interface LevelRow { level: string; process_code: string | null; scale_basis_json: string | null }
interface BaseValue { value: number }

function levelOk(level: unknown): level is 'lab' | 'pilot' | 'prod' {
  return level === 'lab' || level === 'pilot' || level === 'prod';
}

function settingPositive(key: string, fallback: number): number {
  try {
    const raw = settingsRepository.get(key);
    const v = raw === null ? NaN : parseFloat(String(raw));
    return Number.isFinite(v) && v > 0 ? v : fallback;
  } catch { return fallback; }
}

function finiteNumber(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  const n = parseFloat(String(value));
  return Number.isFinite(n) ? n : null;
}

/** 基准任务四层里的全部数值（键 = 起始级字段码；中间产物层键列是 result_code）。同一字段码取先出现的。 */
function readBaseValues(taskId: number): Map<string, BaseValue> {
  const db = getDatabase();
  const out = new Map<string, BaseValue>();
  const take = (code: unknown, raw: unknown): void => {
    const field = typeof code === 'string' ? code : '';
    const value = finiteNumber(raw);
    if (!field || value === null || out.has(field)) return;
    out.set(field, { value });
  };
  for (const row of db.prepare('SELECT field_code AS c, actual_value AS v FROM task_process_metric_values WHERE task_id=? ORDER BY id').all(taskId) as Array<{ c: string; v: unknown }>) take(row.c, row.v);
  for (const row of db.prepare('SELECT field_code AS c, value_number AS v FROM task_raw_material_metric_values WHERE task_id=? ORDER BY id').all(taskId) as Array<{ c: string; v: unknown }>) take(row.c, row.v);
  for (const row of db.prepare('SELECT field_code AS c, actual_value_number AS v FROM task_product_result_values WHERE task_id=? ORDER BY id').all(taskId) as Array<{ c: string; v: unknown }>) take(row.c, row.v);
  for (const row of db.prepare('SELECT result_code AS c, current_value_number AS v FROM task_stage_result_values WHERE task_id=? ORDER BY id').all(taskId) as Array<{ c: string; v: unknown }>) take(row.c, row.v);
  return out;
}

/** 目标级字段在**目标级图谱**里的绑定位置（决定落哪一层）；没有绑定返回 null。 */
function targetBinding(toProcessCode: string, fieldCode: string): BoundInfo | null {
  const row = getDatabase().prepare(`
    SELECT n.node_id, n.node_type, n.display_name, n.node_code, n.parent_area_code, n.parent_stage_code,
           fd.field_name, fd.unit, m.is_external_send
      FROM cp_graph_node_metrics m
      JOIN cp_graph_nodes n ON n.node_id = m.node_id AND n.is_active = 1 AND n.process_code = ?
      JOIN field_dictionary fd ON fd.field_code = m.field_code
     WHERE m.field_code = ?
  ORDER BY m.sort_order, m.id
     LIMIT 1
  `).get(toProcessCode, fieldCode) as BoundInfo | undefined;
  return row ?? null;
}

function confirmedMappingIds(fromPc: string, toPc: string): Map<string, number> {
  const out = new Map<string, number>();
  try {
    for (const row of scaleupFieldMappingService.listMappings(fromPc, toPc)) {
      if (row.mapping_status === 'CONFIRMED') out.set(row.from_field_code, row.id);
    }
  } catch { /* 老库尚未迁到 v89：没有映射能力 */ }
  return out;
}

function planBasis(fromPc: string, toPc: string, baseTaskId: number): DeductionPlan {
  const base = readBaseValues(baseTaskId);
  const cross = fromPc !== toPc;
  const resolved = cross ? scaleupFieldMappingService.resolveConfirmedMappings(fromPc, toPc) : new Map();
  const ids = cross ? confirmedMappingIds(fromPc, toPc) : new Map<string, number>();
  const plan: DeductionPlan = {
    mode: cross ? 'MAPPED' : 'IDENTITY', carried: [], unmapped: [],
    excluded_unit_conversion: [], excluded_unbound: [], excluded_many_to_one: [],
    confirmed_mapping_count: resolved.size,
  };

  // 先把每个有基准值的起始级字段解析成「目标级字段码」，再统一处理多对一与绑定。
  const candidates: Array<{ from: string; to: string; mappingId: number | null; kind: string | null; value: number }> = [];
  for (const [from, { value }] of [...base.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (!cross) { candidates.push({ from, to: from, mappingId: null, kind: null, value }); continue; }
    const mapping = resolved.get(from);
    if (!mapping) { plan.unmapped.push(from); continue; }
    if (mapping.unit_conversion_required) {
      plan.excluded_unit_conversion.push({ from_field_code: from, to_field_code: mapping.to_field_code });
      continue;
    }
    candidates.push({ from, to: mapping.to_field_code, mappingId: ids.get(from) ?? null, kind: mapping.quantity_kind, value });
  }
  const byTarget = new Map<string, number>();
  for (const c of candidates) byTarget.set(c.to, (byTarget.get(c.to) ?? 0) + 1);
  for (const c of candidates) {
    if ((byTarget.get(c.to) ?? 0) > 1) { plan.excluded_many_to_one.push({ from_field_code: c.from, to_field_code: c.to }); continue; }
    const bind = targetBinding(toPc, c.to);
    if (!bind) { plan.excluded_unbound.push(c.from); continue; }
    plan.carried.push({
      from_field_code: c.from, to_field_code: c.to, mapping_id: c.mappingId, quantity_kind: c.kind,
      layer: layerForBinding(bind), is_external_send: bind.is_external_send === 1 ? 1 : 0, value: c.value,
    });
  }
  plan.carried.sort((a, b) => a.to_field_code.localeCompare(b.to_field_code));
  return plan;
}

/** 与通用就绪判定同口径：只有过程层 / 原料层的字段带「允许外发」标记。 */
function hasExternalSendField(plan: DeductionPlan): boolean {
  return plan.carried.some(c => c.is_external_send === 1 && (c.layer === 'process' || c.layer === 'raw_material'));
}

function snapshotOf(fromPc: string, toPc: string, plan: DeductionPlan): Record<string, unknown> {
  const basisValues = plan.carried.map(c => [c.to_field_code, c.value]);
  return {
    mode: plan.mode,
    from_process_code: fromPc,
    to_process_code: toPc,
    carried: plan.carried.map(c => ({
      mapping_id: c.mapping_id, from_field_code: c.from_field_code, to_field_code: c.to_field_code,
      quantity_kind: c.quantity_kind, layer: c.layer,
    })),
    unmapped: plan.unmapped,
    excluded_unit_conversion: plan.excluded_unit_conversion,
    excluded_unbound: plan.excluded_unbound,
    excluded_many_to_one: plan.excluded_many_to_one,
    // 基准值指纹：基准任务的值被改过 → 指纹变 → 视为不同的请求，不会返回旧任务。
    basis_values_sha256: semanticSha256Hex('scaleup.deduction-basis-values', basisValues),
  };
}

export class ScaleupDeductionService {
  /** 使用建任务时同一取值和排序口径；基准或推演任一侧已变更均不复用敏感度。 */
  frozenBasisMatches(baseId: number, taskId: number, carried: ReadonlyArray<{
    from_field_code: string; to_field_code: string;
  }>, expected: string): boolean {
    const base = readBaseValues(baseId), task = readBaseValues(taskId);
    const pairs = carried.map(c => [c.to_field_code, base.get(c.from_field_code)?.value]);
    if (pairs.some(([code, v]) => typeof v !== 'number' || task.get(String(code))?.value !== v)) return false;
    return semanticSha256Hex('scaleup.deduction-basis-values', pairs) === expected;
  }

  /** 只读：就绪判定。缺项一次列全；不写库。 */
  assess(input: DeductionInput): DeductionReadiness {
    const db = getDatabase();
    const blocks: DeductionBlock[] = [];
    const out: DeductionReadiness = { ready: false, blocks, scale_ratio: null, extrapolation_exceeded: false, plan: null, notes: [] };
    const block = (code: DeductionBlockCode, message: string): void => { blocks.push({ code, message }); };

    const project = db.prepare('SELECT id, status FROM scaleup_projects WHERE id = ?').get(input.project_id) as { id: number; status: string } | undefined;
    if (!project) { block('SCALEUP_PROJECT_NOT_FOUND', '找不到这个放大项目，请刷新后重选'); return out; }
    if (project.status !== 'active') block('SCALEUP_PROJECT_NOT_ACTIVE', '这个放大项目已经完成或归档，不能再发起新的放大推演');

    if (!levelOk(input.from_level) || !levelOk(input.to_level) || input.from_level === input.to_level) {
      block('SCALEUP_LEVELS_INVALID', '起始级与目标级必须是两个不同的级别（小试 / 中试 / 生产）');
      return out;
    }
    const levels = db.prepare('SELECT level, process_code, scale_basis_json FROM scaleup_levels WHERE project_id = ? AND level IN (?, ?)')
      .all(input.project_id, input.from_level, input.to_level) as LevelRow[];
    const from = levels.find(l => l.level === input.from_level);
    const to = levels.find(l => l.level === input.to_level);
    const fromLabel = LEVEL_LABEL[input.from_level];
    const toLabel = LEVEL_LABEL[input.to_level];
    if (!from) block('SCALEUP_LEVELS_INVALID', `放大项目还没有建「${fromLabel}」级档案，请先在『项目与规模』里补全`);
    if (!to) block('SCALEUP_LEVELS_INVALID', `放大项目还没有建「${toLabel}」级档案，请先在『项目与规模』里补全`);
    const fromPc = (from?.process_code || '').trim();
    const toPc = (to?.process_code || '').trim();
    if (from && !fromPc) block('SCALEUP_LEVEL_UNBOUND', `${fromLabel}级还没有绑定工艺，请先在『项目与规模』里选择该级别对应的工艺`);
    if (to && !toPc) block('SCALEUP_LEVEL_UNBOUND', `${toLabel}级还没有绑定工艺，请先在『项目与规模』里选择该级别对应的工艺`);

    // 放大倍数：必须是有限正数；缺依据不按 1 计。
    if (from && to) {
      const bases = compareScaleBases(from.scale_basis_json, to.scale_basis_json, fromLabel, toLabel);
      for (const message of bases.missing) block('SCALEUP_BASIS_MISSING', message);
      if (bases.incompatible) block('SCALEUP_BASIS_INCOMPATIBLE', bases.incompatible);
      if (bases.ratio !== null) {
        out.scale_ratio = bases.ratio;
        out.extrapolation_exceeded = bases.ratio > settingPositive('scaleup_extrapolation_ratio', 10);
        if (out.extrapolation_exceeded) out.notes.push('放大倍数超出可信外推范围，结论会带外推警示');
      }
    }

    // 基准任务
    const base = db.prepare('SELECT id, process_code, task_type, is_archived FROM analysis_tasks WHERE id = ?')
      .get(input.base_task_id) as { id: number; process_code: string | null; task_type: string; is_archived: number | null } | undefined;
    if (!base) {
      block('BASE_TASK_NOT_FOUND', '找不到所选的基准任务，请重新选择');
    } else {
      if (base.is_archived === 1) block('BASE_TASK_TRASHED', '所选基准任务已在回收站，请重新选择');
      if (base.task_type === TaskType.SCALE_UP_DEDUCTION) block('BASE_TASK_IS_DEDUCTION', '放大推演任务本身不能再当基准任务（它的数值来自另一个基准任务）');
      if (fromPc && (base.process_code || '').trim() !== fromPc) {
        block('BASE_TASK_PROCESS_MISMATCH', `所选基准任务不属于${fromLabel}级绑定的工艺，请从该工艺的任务里选`);
      }
    }

    const canPlan = !!base && base.task_type !== TaskType.SCALE_UP_DEDUCTION && base.is_archived !== 1
      && !!fromPc && !!toPc && (base.process_code || '').trim() === fromPc;
    if (canPlan) {
      const plan = planBasis(fromPc, toPc, input.base_task_id);
      out.plan = plan;
      if (plan.unmapped.length + plan.excluded_unit_conversion.length + plan.excluded_unbound.length + plan.excluded_many_to_one.length + plan.carried.length === 0) {
        block('BASE_TASK_NO_VALUES', '所选基准任务还没有可带入的数值。请先在该任务里录入或导入数据');
      } else if (plan.carried.length === 0) {
        if (plan.mode === 'MAPPED' && plan.confirmed_mapping_count === 0) {
          block('SCALEUP_NO_CONFIRMED_MAPPING', '两个级别的工艺不同，还没有确认过任何字段的对应关系。请先确认至少一个字段对应');
        } else {
          block('SCALEUP_NO_CARRIED_FIELDS', '基准任务里没有一个字段能带入目标装置（缺对应关系、需人工换算单位或目标装置没有该测点），无法发起放大推演');
        }
      } else if (!hasExternalSendField(plan)) {
        block('SCALEUP_NO_EXTERNAL_SEND_FIELD', '能带入目标装置的字段里没有一个允许外发，将无法获得有效分析结果。请先在目标装置图谱里勾选允许外发的测点');
      }
      if (plan.unmapped.length > 0) out.notes.push(`起始级有 ${plan.unmapped.length} 个字段没有对应关系，本次分析没有使用它们`);
      if (plan.excluded_unit_conversion.length > 0) out.notes.push(`有 ${plan.excluded_unit_conversion.length} 个字段两侧单位不同，需先人工确认换算，本次没有使用它们`);
      if (plan.excluded_unbound.length > 0) out.notes.push(`有 ${plan.excluded_unbound.length} 个字段在目标装置图谱里没有对应测点，本次没有使用它们`);
      if (plan.excluded_many_to_one.length > 0) out.notes.push(`有 ${plan.excluded_many_to_one.length} 个字段与别的字段对应到了同一个目标参数，来源不唯一，本次没有使用它们`);
    }
    out.ready = blocks.length === 0 && out.plan !== null && out.scale_ratio !== null;
    return out;
  }

  /**
   * 建放大推演任务（单事务）：就绪校验 → 建任务 → 基准值落行 → 写放大档案 → 审计。
   * 缺项时一次抛出全部缺项（ScaleupDeductionError.blocks）。返回已有任务时 reused=true（幂等）。
   */
  create(input: DeductionInput, actor: { userId: number; name: string }): DeductionCreateResult {
    const readiness = this.assess(input);
    if (!readiness.ready || !readiness.plan || readiness.scale_ratio === null) {
      throw new ScaleupDeductionError(
        readiness.blocks[0]?.code ?? 'SCALEUP_DEDUCTION_NOT_READY',
        readiness.blocks.length > 0
          ? `还不能发起放大推演：${readiness.blocks.map(b => b.message).join('；')}`
          : '还不能发起放大推演',
        readiness.blocks,
      );
    }
    if (!Number.isInteger(actor.userId) || actor.userId <= 0 || !String(actor.name || '').trim()) {
      throw new ScaleupDeductionError('SCALEUP_DEDUCTION_ACTOR_REQUIRED', '放大推演任务必须有具名的发起人（取登录会话，不接受前端传入）');
    }
    const db = getDatabase();
    const plan = readiness.plan;
    const levels = db.prepare('SELECT level, process_code, scale_basis_json FROM scaleup_levels WHERE project_id = ? AND level IN (?, ?)')
      .all(input.project_id, input.from_level, input.to_level) as LevelRow[];
    const from = levels.find(l => l.level === input.from_level)!;
    const to = levels.find(l => l.level === input.to_level)!;
    const fromPc = String(from.process_code).trim();
    const toPc = String(to.process_code).trim();
    const snapshot = snapshotOf(fromPc, toPc, plan);
    const snapshotSha = semanticSha256Hex('scaleup.deduction-mapping-snapshot', snapshot);
    const notes = readiness.notes;

    const existing = db.prepare(`
      SELECT d.task_id FROM scaleup_deduction_tasks d JOIN analysis_tasks t ON t.id = d.task_id
       WHERE d.project_id=? AND d.from_level=? AND d.to_level=? AND d.base_task_id=?
         AND d.mapping_snapshot_sha256=? AND d.scale_ratio=? AND (t.is_archived IS NULL OR t.is_archived=0)
       ORDER BY d.task_id LIMIT 1
    `).get(input.project_id, input.from_level, input.to_level, input.base_task_id, snapshotSha, readiness.scale_ratio) as { task_id: number } | undefined;
    if (existing) {
      return {
        task_id: existing.task_id, reused: true, scale_ratio: readiness.scale_ratio,
        extrapolation_exceeded: readiness.extrapolation_exceeded, carried_count: plan.carried.length,
        unmapped_count: plan.unmapped.length, notes,
      };
    }

    const projectRow = db.prepare('SELECT name FROM scaleup_projects WHERE id = ?').get(input.project_id) as { name: string } | undefined;
    const projectName = String(projectRow?.name ?? '').trim().slice(0, MAX_PROJECT_NAME_IN_TASK_NAME);
    const ratioText = String(Number(readiness.scale_ratio.toPrecision(6)));
    // 目标摘要由本地模板生成，不含任何用户自由输入（任务名、字段名、工艺码都不进来）。
    const targetSummary = `放大推演：按字段对应关系带入起始规模原值，未按规模折算，在目标装置安全边界内给出可中试验证的参数范围。放大倍数约 ${ratioText} 倍${readiness.extrapolation_exceeded ? '（超出可信外推范围）' : ''}。基准值不是目标装置当前读数。`;
    const mlStatus = null;

    const tx = db.transaction(() => {
      const task = taskRepository.createTask({
        task_name: `放大推演${projectName ? ' · ' + projectName : ''}（${LEVEL_LABEL[input.from_level]}→${LEVEL_LABEL[input.to_level]}）`,
        task_type: TaskType.SCALE_UP_DEDUCTION,
        task_source: TaskSource.MANUAL_CREATE,
        confidentiality_level: ConfidentialityLevel.SENSITIVE,
        target_summary: targetSummary,
        creator_name: actor.name,
        creator_user_id: actor.userId,
        forced_routing_policy: null,
        process_code: toPc,
      }, { scaleupDeductionGrant: SCALEUP_DEDUCTION_CREATE_GRANT });

      const placement = new TaskLayerPlacement(db, task.id);
      const fieldInfo = db.prepare('SELECT field_name, unit FROM field_dictionary WHERE field_code=?');
      // V6.8 S4-2b（S4-2a 复核移交①）：每个基准值逐值写一条血缘（来源系统 SCALEUP_BASIS），
      // 任务详情的证据依据与逐值证据抽屉据此如实显示「放大基准值（非目标装置读数）」，而不是「来源未识别」。
      // 血缘定位符只记表 / 行 / 列 / 目标级字段码，不带基准任务或起始级字段码。
      const writeLineage = (table: TaskValueTable, rowId: number, fieldCode: string, column: string, value: number, unit: string | null): void => {
        recordOrigin({
          dataClass: 'DERIVED', entityType: taskValueEntityType(table), entityId: String(rowId), fieldCode,
          valueKind: 'ASSUMED', acquisitionSource: 'INTERNAL', verificationStatus: 'UNVERIFIED', qualityGrade: 'C',
          sourceSystem: SCALEUP_BASIS_LINEAGE_SOURCE_SYSTEM,
          sourceLocator: JSON.stringify({ target_table: table, target_row_id: rowId, value_column: column, field_code: fieldCode }),
          value, unit,
        }, db);
      };
      for (const item of plan.carried) {
        const bind = targetBinding(toPc, item.to_field_code);
        if (!bind) throw new ScaleupDeductionError('SCALEUP_TARGET_BINDING_LOST', '目标装置图谱在建任务过程中发生了变化，请重新发起');
        const info = fieldInfo.get(item.to_field_code) as { field_name: string; unit: string | null } | undefined;
        const name = info?.field_name || item.to_field_code;
        const unit = info?.unit ?? null;
        if (item.layer === 'product') {
          // 产品层的脱敏管线（processLayer5）按 current_value 走策略、actual_value 只是跟随它——
          // 只写 actual 会让这个字段被当成「没有值」整条屏蔽，基准值根本出不了境（先验里的产品目标也会因此没有可用映射）。
          // 与文件导入的产品行一致：当前值与实测值取同一个基准值，两列各记一条血缘。
          const rowId = Number(db.prepare(`INSERT INTO task_product_result_values (task_id, field_code, field_name, current_value_number, actual_value_number, unit, data_source)
            VALUES (?,?,?,?,?,?,?)`).run(task.id, item.to_field_code, name, item.value, item.value, unit, SCALEUP_BASIS_DATA_SOURCE).lastInsertRowid);
          writeLineage('task_product_result_values', rowId, item.to_field_code, 'current_value_number', item.value, unit);
          writeLineage('task_product_result_values', rowId, item.to_field_code, 'actual_value_number', item.value, unit);
        } else if (item.layer === 'stage_result') {
          const rowId = Number(db.prepare(`INSERT INTO task_stage_result_values (task_id, task_process_stage_id, result_code, result_name, current_value_number, unit, data_source)
            VALUES (?,?,?,?,?,?,?)`).run(task.id, placement.sampleStage(), item.to_field_code, name, item.value, unit, SCALEUP_BASIS_DATA_SOURCE).lastInsertRowid);
          writeLineage('task_stage_result_values', rowId, item.to_field_code, 'current_value_number', item.value, unit);
        } else if (item.layer === 'raw_material') {
          const matId = placement.rawMaterial(bind, '放大基准', '放大推演基准值（非目标装置当前读数）');
          const rowId = Number(db.prepare(`INSERT INTO task_raw_material_metric_values (task_id, task_raw_material_id, field_code, field_name, value_number, unit, is_external_send, data_source)
            VALUES (?,?,?,?,?,?,?,?)`).run(task.id, matId, item.to_field_code, name, item.value, unit, item.is_external_send, SCALEUP_BASIS_DATA_SOURCE).lastInsertRowid);
          writeLineage('task_raw_material_metric_values', rowId, item.to_field_code, 'value_number', item.value, unit);
        } else {
          const parents = placement.processParents(bind);
          const rowId = Number(db.prepare(`INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, unit, is_external_send, actual_value, data_source)
            VALUES (?,?,?,?,?,?,?,?,?)`).run(task.id, parents.stageId, parents.unitId, item.to_field_code, name, unit, item.is_external_send, item.value, SCALEUP_BASIS_DATA_SOURCE).lastInsertRowid);
          writeLineage('task_process_metric_values', rowId, item.to_field_code, 'actual_value', item.value, unit);
        }
      }

      const scaleBasisJson = JSON.stringify({
        from_level: input.from_level, to_level: input.to_level,
        from: from.scale_basis_json ? JSON.parse(from.scale_basis_json) : null,
        to: to.scale_basis_json ? JSON.parse(to.scale_basis_json) : null,
      });
      db.prepare(`INSERT INTO scaleup_deduction_tasks
        (task_id, project_id, from_level, to_level, from_process_code, to_process_code, base_task_id, scale_ratio,
         extrapolation_exceeded, scale_basis_json, mapping_snapshot_json, mapping_snapshot_sha256, unmapped_count,
         ml_prior_status, ml_prior_json, created_by_user_id, created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL,?,?)`).run(
        task.id, input.project_id, input.from_level, input.to_level, fromPc, toPc, input.base_task_id, readiness.scale_ratio,
        readiness.extrapolation_exceeded ? 1 : 0, scaleBasisJson, JSON.stringify(snapshot), snapshotSha, plan.unmapped.length,
        mlStatus, actor.userId, new Date().toISOString());

      auditRepository.writeAuditLog({
        action_code: 'SCALEUP_DEDUCTION_TASK_CREATED',
        action_target_type: 'analysis_task',
        action_target_id: task.id,
        operator_name: actor.name,
        // 审计只记个数与哈希，不记任何绝对放大依据
        detail_json: JSON.stringify({
          project_id: input.project_id, from_level: input.from_level, to_level: input.to_level,
          base_task_id: input.base_task_id, carried: plan.carried.length, unmapped: plan.unmapped.length,
          excluded_unit_conversion: plan.excluded_unit_conversion.length, excluded_unbound: plan.excluded_unbound.length,
          excluded_many_to_one: plan.excluded_many_to_one.length, mapping_snapshot_sha256: snapshotSha,
          extrapolation_exceeded: readiness.extrapolation_exceeded,
        }),
      }, db);
      return task.id;
    });
    const taskId = tx();
    return {
      task_id: taskId, reused: false, scale_ratio: readiness.scale_ratio,
      extrapolation_exceeded: readiness.extrapolation_exceeded, carried_count: plan.carried.length,
      unmapped_count: plan.unmapped.length, notes,
    };
  }

  /** 某个任务的放大档案；不是放大推演任务返回 null。绝对放大依据只在本地读取，不进任何出境口径。 */
  getByTask(taskId: number): Record<string, unknown> | null {
    const row = getDatabase().prepare('SELECT * FROM scaleup_deduction_tasks WHERE task_id=?').get(taskId) as Record<string, unknown> | undefined;
    return row ?? null;
  }

  /**
   * 放大推演可选的基准任务（S4-2c）：起始级绑定工艺下、未进回收站、不是放大推演任务、至少有一个数值的任务；
   * 草稿也可（Q8）。旧 `scaleup:listBasisTasks` 要求「已分析」，口径不动，本流程另有口径。新的在前，最多 30 条。
   */
  listBasisTasks(projectId: number, fromLevel: string): Array<{ id: number; task_name: string; task_status: string; created_at: string }> {
    if (!levelOk(fromLevel)) return [];
    const db = getDatabase();
    const level = db.prepare('SELECT process_code FROM scaleup_levels WHERE project_id = ? AND level = ?').get(projectId, fromLevel) as { process_code: string | null } | undefined;
    const pc = (level?.process_code || '').trim();
    if (!pc) return [];
    return db.prepare(`
      SELECT t.id, t.task_name, t.task_status, t.created_at FROM analysis_tasks t
       WHERE t.process_code = ? AND (t.is_archived IS NULL OR t.is_archived = 0) AND t.task_type <> 'scale_up_deduction'
         AND ((SELECT COUNT(*) FROM task_process_metric_values WHERE task_id = t.id AND actual_value IS NOT NULL)
            + (SELECT COUNT(*) FROM task_raw_material_metric_values WHERE task_id = t.id AND value_number IS NOT NULL)
            + (SELECT COUNT(*) FROM task_stage_result_values WHERE task_id = t.id AND current_value_number IS NOT NULL)
            + (SELECT COUNT(*) FROM task_product_result_values WHERE task_id = t.id AND (actual_value_number IS NOT NULL OR current_value_number IS NOT NULL))) > 0
    ORDER BY t.created_at DESC, t.id DESC LIMIT 30
    `).all(pc) as Array<{ id: number; task_name: string; task_status: string; created_at: string }>;
  }

  /** 项目下的放大推演任务清单（只读）。 */
  /** 项目下的放大推演任务清单（只读）。 */
  listByProject(projectId: number): Array<Record<string, unknown>> {
    return getDatabase().prepare(`
      SELECT d.task_id, d.project_id, d.from_level, d.to_level, d.base_task_id, d.scale_ratio, d.extrapolation_exceeded,
             d.unmapped_count, d.ml_prior_status, d.created_at, t.task_name, t.task_status
        FROM scaleup_deduction_tasks d JOIN analysis_tasks t ON t.id = d.task_id
       WHERE d.project_id=? AND (t.is_archived IS NULL OR t.is_archived=0)
    ORDER BY d.created_at DESC, d.task_id DESC
    `).all(projectId) as Array<Record<string, unknown>>;
  }
}

export const scaleupDeductionService = new ScaleupDeductionService();
