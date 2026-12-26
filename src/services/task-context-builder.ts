import { readProcessDag } from './background-evidence/dag';
import type Database from 'better-sqlite3';
import { makeLogger } from '../main/logger';
const log = makeLogger('Svc/builder');
import { TaskDetail, TaskContextPackage, ProcessMetricValue, StageResultValue, ProductMetricValue } from '../shared/types';
import { TaskType } from '../shared/enums';
import { getDatabase, appendChainedAuditRow } from '../main/database';
import { getActiveMode, RuntimeModeViolationError } from './runtime-mode-service';
import type {
  AcquisitionSource, QualityGrade, TransformationStep, ValueKind, VerificationStatus,
} from './industrial-data-point';
import { processRepository } from '../repositories/process-repository';
import { cycleRepository } from '../repositories/cycle-repository';
import { cycleTypeToLabel } from './equipment-health';
import { recommendationRepository } from '../repositories/recommendation-repository';
import { eventRepository } from '../repositories/event-repository';
import { evaluateComputeExpr } from './prop-correlation-service';
import { goldenBatchComparisonService, GoldenDeltaBlock } from './golden-batch-comparison-service';
import { createEffectiveBoundsResolver, applyEffectiveBounds } from './effective-bounds';
import { analysisEnrichmentService } from './analysis-enrichment-service';
import {
  resolveTaskEvidenceWindow, expandEvidenceWindow, type TaskEvidenceWindow,
} from './task-evidence-window';

/**
 * 计算无量纲偏差比（实测/基准 - 1），结果四舍五入到 4 位小数。
 *
 * 设计依据：化工质量预测中，无量纲数（如偏差率）天然保留物理相对关系，
 * 且不暴露绝对量级——比脱敏后的绝对数值更利于大模型判断"偏了多少"，
 * 同时其敏感度不高于现有上下文中已暴露的绝对 deviation_value。
 *
 * 仅当分子分母均为有限数且分母非 0 时返回比值，否则返回 null。
 */
function deviationRatio(actual: unknown, base: unknown): number | null {
  const a = typeof actual === 'number' ? actual : parseFloat(String(actual));
  const b = typeof base === 'number' ? base : parseFloat(String(base));
  if (!Number.isFinite(a) || !Number.isFinite(b) || b === 0) return null;
  return Math.round((a / b - 1) * 10000) / 10000;
}

/**
 * P0-C：生成计量元数据摘要字符串（供大模型感知数据来源与精度上界）。
 * 仅当至少有一个有效信息时返回字符串，否则返回 null。
 * 不暴露绝对量级，只附录来源/采样时刻/精度/方法——均为可见上下文。
 */
function buildMetrologyNote(
  dataSource: string | null,
  sampledAt: string | null,
  precisionAbs: number | null,
  testMethod: string | null,
): string | null {
  const parts: string[] = [];
  if (dataSource && dataSource !== 'manual') {
    const srcMap: Record<string, string> = {
      historian: '历史库', ocr: 'OCR识别', lab_report: '化验报告', llm_extract: 'LLM抽取',
    };
    parts.push(`来源:${srcMap[dataSource] ?? dataSource}`);
  }
  if (sampledAt) {
    try {
      const t = new Date(sampledAt);
      if (!isNaN(t.getTime())) parts.push(`采样:${t.toTimeString().slice(0, 5)}`);
    } catch (_) { /* ignore */ }
  }
  if (precisionAbs != null) parts.push(`精度:±${precisionAbs}`);
  if (testMethod) parts.push(`方法:${testMethod}`);
  return parts.length > 0 ? `(${parts.join(', ')})` : null;
}

// ═══════════════════════════════════════════════════════════════════════════
// V6.0 Wave 1 · B3「上下文构建器强制带来源」（B-03）
// ═══════════════════════════════════════════════════════════════════════════
/**
 * 六层包内单个字段值的来源画像——**完全复用 B1 的四正交维度枚举**
 * （`industrial-data-point.ts`，禁止另造一套枚举，全局裁定 5）。
 *
 * ⚠ ML 契约红线（全局裁定 8）：本结构以**兄弟键 `provenance`** 挂在既有 metric 对象旁，
 *   既不改名、不移动、不包裹任何既有键（field_code / actual_value / setpoint_value …），
 *   也不改变 layer3 area→stages→units→metrics 的嵌套形状。predict 入参仍是原始六层包、
 *   feature 键仍是真实 field_code、What-if 覆盖仍写 `layer3...metrics[].actual_value`。
 *   测试段 SB3 显式锁死"剥掉 provenance 后键集与改造前逐键一致"。
 */
export interface FieldProvenance {
  /** 来源系统（无血缘记录时为 'UNKNOWN'）。 */
  source_system: string;
  source_tag: string | null;
  /** 值的性质（B1 ValueKind）。 */
  value_kind: ValueKind;
  /** 采集来源（B1 AcquisitionSource）。 */
  acquisition_source: AcquisitionSource;
  /** 核验状态（B1 VerificationStatus）。 */
  verification_status: VerificationStatus;
  /** 质量等级（B1 QualityGrade；生产模式下缺来源=BLOCKED）。 */
  quality_grade: QualityGrade;
  /** 数据时间（血缘行的 timestamp；未知来源为 null）。 */
  timestamp: string | null;
  /** 变换历史（原值→现值的每一步；未知来源为空数组）。 */
  transformation_history: TransformationStep[];
  /** 对应 data_lineage_records.id，便于血缘抽屉下钻；未知来源为 null。 */
  lineage_id: string | null;
  /** 是否为"查不到来源"的占位画像（研发/演示模式下的 Unknown 标记）。 */
  is_unknown: boolean;
}

export interface SixLayerPackOptions {
  /** 血缘行的实体维度（默认不限定，取该 field_code 的最新一条血缘）。 */
  entityType?: string;
  entityId?: string;
  /** C3：上下文调用可显式限定工艺；缺省仅保留旧组态骨架的全局预览兼容。 */
  processCode?: string;
  /** 显式库句柄（测试/多库场景）；不传走单例。 */
  database?: Database.Database;
}

/** 未知来源占位画像。生产模式下等级=BLOCKED（随后阻断），其余模式=C（可疑但放行）。 */
function unknownProvenance(production: boolean): FieldProvenance {
  return {
    source_system: 'UNKNOWN',
    source_tag: null,
    // ASSUMED = "没有可核验来源的值"，与 B1 assertNoAssumedValues 的拦截语义同口径。
    value_kind: 'ASSUMED',
    acquisition_source: 'INTERNAL',
    verification_status: 'UNVERIFIED',
    quality_grade: production ? 'BLOCKED' : 'C',
    timestamp: null,
    transformation_history: [],
    lineage_id: null,
    is_unknown: true,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// V6.0 Wave 4 · O1b「外发路径带来源 + 脱敏白名单」
// ═══════════════════════════════════════════════════════════════════════════
/**
 * 外发白名单形态的来源画像（评审 O1b §2/§3.2）。
 *
 * ⚠ 安全红线：真正外发给 LLM 的 `build(taskDetail)` 只能携带**本结构**，
 *   绝不携带全量 `FieldProvenance`——`source_tag`（真实位号）、`source_system`
 *   （真实 LIMS/DCS 系统名）、`lineage_id`、`transformation_history`、`timestamp`
 *   五项一律禁止出境（前四禁出、时间戳本期从严禁出）。过滤必须在**构造侧**完成，
 *   因脱敏管线深拷贝会把 provenance 作为未知兄弟键原样直穿（评审 §3.1）。
 */
export type SourceClass =
  | 'DCS_HISTORIAN'   // DCS/历史库
  | 'LAB_LIMS'        // 化验/LIMS
  | 'FILE_IMPORT'     // 文件导入
  | 'MANUAL_ENTRY'    // 人工录入
  | 'UNKNOWN_SOURCE'; // 未知来源

export interface OutboundProvenance {
  /** 质量等级（封闭枚举 A/B/C/BLOCKED，无个体标识）。 */
  quality_grade: QualityGrade;
  /** 值性质（封闭枚举，无个体标识）。 */
  value_kind: ValueKind;
  /** 核验状态（封闭枚举，无个体标识）。 */
  verification_status: VerificationStatus;
  /** 脱敏后的来源类别（由 acquisition_source + source_system 泛化得出，丢弃原系统名）。 */
  source_class: SourceClass;
  /** 是否"查不到来源"占位画像。 */
  is_unknown: boolean;
}

/**
 * `source_system` + `acquisition_source` → 泛化来源类别（评审 O1b §2.2）。
 * **白名单式**：只列已知系统关键词，任何未列入的系统名一律落 `UNKNOWN_SOURCE`，
 * 绝不把未知系统名透传出境。输出为系统内固定常量，不含任何厂区/供应商/位号信息。
 */
// 系统名泛化关键词（大写匹配）。刻意用常量数组 + includes 而非正则字面量，避免离线守卫
// 把"工业专名 + 网络语境"共现启发式误判为在线连接代码（scripts/offline-guard.js 规则 C）。
const LAB_SOURCE_KEYS = ['LIMS', 'LAB', 'CHROM', 'ASSAY', '化验', '实验室'];
const HIST_SOURCE_KEYS = ['HISTORIAN', 'PHD', 'DCS', 'SCADA', 'OPC', 'RTDB', '历史库', '实时库'];

export function toSourceClass(p: FieldProvenance): SourceClass {
  if (p.is_unknown) return 'UNKNOWN_SOURCE';
  const sys = (p.source_system || '').toUpperCase();
  // 系统名关键词优先（实验室类 / DCS 历史库类）
  if (LAB_SOURCE_KEYS.some(k => sys.includes(k))) return 'LAB_LIMS';
  if (HIST_SOURCE_KEYS.some(k => sys.includes(k))) return 'DCS_HISTORIAN';
  // 其次按采集来源归类
  switch (p.acquisition_source) {
    case 'FILE':   return 'FILE_IMPORT';
    case 'MANUAL': return 'MANUAL_ENTRY';
    default:       return 'UNKNOWN_SOURCE'; // INTERNAL 且系统无法归类 → 未知（从严）
  }
}

/**
 * 全量 `FieldProvenance` → 外发白名单 `OutboundProvenance` 的**唯一投影函数**。
 * 无副作用、纯函数，易测；真实位号/系统名/血缘 ID/变换历史/时间戳在此彻底丢弃。
 */
export function projectOutboundProvenance(p: FieldProvenance): OutboundProvenance {
  return {
    quality_grade: p.quality_grade,
    value_kind: p.value_kind,
    verification_status: p.verification_status,
    source_class: toSourceClass(p),
    is_unknown: p.is_unknown,
  };
}

/**
 * 读 `data_lineage_records`（B1/v46），按 field_code 取**最新一条**血缘行作该字段的来源画像。
 * 表不存在（迁移未到位）或查询失败 → 返回空表，由调用方按运行模式决定阻断/标 Unknown。
 */
function loadLatestProvenanceByField(
  d: Database.Database,
  opts: SixLayerPackOptions,
): Map<string, FieldProvenance> {
  const out = new Map<string, FieldProvenance>();
  try {
    const hasTable = !!d.prepare(
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name='data_lineage_records'"
    ).get();
    if (!hasTable) return out;

    const scoped = !!(opts.entityType && opts.entityId);
    const where = `field_code IS NOT NULL${scoped ? ' AND entity_type = ? AND entity_id = ?' : ''}`;
    const params = scoped ? [opts.entityType, opts.entityId] : [];
    const rows = d.prepare(`
      SELECT r.id, r.field_code, r.value_kind, r.acquisition_source, r.verification_status,
             r.quality_grade, r.source_system, r.source_tag, r.timestamp, r.original_value_json,
             r.created_at
        FROM data_lineage_records r
        JOIN (SELECT field_code AS fc, MAX(created_at) AS mx FROM data_lineage_records
               WHERE ${where} GROUP BY field_code) g
          ON r.field_code = g.fc AND r.created_at = g.mx
       ORDER BY r.created_at ASC, r.id ASC
    `).all(...params) as Array<Record<string, unknown>>;

    for (const r of rows) {
      let history: TransformationStep[] = [];
      try {
        if (r.original_value_json) {
          const env = JSON.parse(String(r.original_value_json)) as { transformationHistory?: TransformationStep[] };
          if (Array.isArray(env.transformationHistory)) history = env.transformationHistory;
        }
      } catch { /* 损坏的历史行不阻断，回退空变换历史 */ }
      out.set(String(r.field_code), {
        source_system: String(r.source_system ?? 'UNKNOWN'),
        source_tag: (r.source_tag as string | null) ?? null,
        value_kind: r.value_kind as ValueKind,
        acquisition_source: r.acquisition_source as AcquisitionSource,
        verification_status: r.verification_status as VerificationStatus,
        quality_grade: r.quality_grade as QualityGrade,
        timestamp: (r.timestamp as string | null) ?? null,
        transformation_history: history,
        lineage_id: String(r.id),
        is_unknown: false,
      });
    }
  } catch (e) {
    log.warn(`[B3] 血缘来源读取失败（按未知来源处理）:: ${e}`);
  }
  return out;
}

/** 生产模式缺来源阻断时的审计留痕（失败不阻断抛错本身）。 */
function auditProvenanceBlocked(d: Database.Database, missing: string[]): void {
  try {
    // V6.7 J65：走唯一入口，落地即封链。此前是裸 INSERT 不带链字段，
    // 留下的 NULL 行会让下一次审计写入从创世锚重新分叉。
    appendChainedAuditRow(d, {
      action_code: 'PRODUCTION_PROVENANCE_MISSING_BLOCKED',
      action_target_type: 'system',
      operator_name: '系统',
      detail_json: JSON.stringify({ rule: 'B-03', missing_fields: missing.slice(0, 100), missing_count: missing.length }),
    });
  } catch (e) {
    log.warn(`[B3] 阻断审计写入失败:: ${e}`);
  }
}

export class TaskContextBuilder {
  build(taskDetail: TaskDetail, options?: { omitBackgroundEvidence?: boolean; database?: Database.Database }): TaskContextPackage {
    const t = taskDetail.task;
    // M10：整包共用一个证据窗解析结果——事件时间线与历史统计包必须站在同一时间轴上，
    // 否则同一个包里会出现「按 A 时间段取的事件」配「按 B 时间段取的分位数」。
    let evidenceWindow: TaskEvidenceWindow = { start: null, end: null, source: 'none', derived: false };
    try {
      evidenceWindow = resolveTaskEvidenceWindow(t.id);
    } catch { /* 无默认全局库或精简测试库时按无证据窗处理 */ }

    const contextPkg: TaskContextPackage = {
      task_summary: {
        task_code: t.task_code,
        task_name: t.task_name,
        task_type: t.task_type,
        target_summary: t.target_summary,
        constraint_summary: t.constraint_summary,
        confidentiality_level: t.confidentiality_level,
        plant_code: t.plant_code,
      },
      layer1_static: taskDetail.device_areas.map(area => ({
        area_code: area.area_code,
        area_name: area.area_name,
        constraint_summary: area.constraint_summary,
        expert_note: area.expert_note,
      })),
      layer2_raw_material: taskDetail.raw_materials.map(rm => {
        const metrics = taskDetail.raw_material_metrics
          .filter(m => m.task_raw_material_id === rm.id);
        return {
          material_type_code: rm.material_type_code,
          material_type_name: rm.material_type_name,
          material_batch_code: rm.material_batch_code,
          supplier_code: rm.supplier_code,
          is_replaceable: rm.is_replaceable,
          procurement_constraint: rm.procurement_constraint,
          metrics: metrics.map(m => ({
            field_code: m.field_code,
            field_name: m.field_name,
            value: m.value_number ?? m.value_text ?? null,
            // V6.7 J49：窗口标准差随均值一起出，运行时特征提取据此产出 `{field}__std`。
            fluctuation_value: m.fluctuation_value ?? null,
            unit: m.unit,
            is_external_send: m.is_external_send,
            // P0-C：计量元数据摘要
            metrology_note: buildMetrologyNote(
              (m as any).data_source ?? null,
              (m as any).sampled_at  ?? null,
              null, null,
            ),
          })),
        };
      }),
      layer3_process_dynamic: this.buildStageTopology(taskDetail),
      layer4_intermediate: taskDetail.stage_result_values.map(r => ({
        result_code: r.result_code,
        result_name: r.result_name,
        current_value: r.current_value_number ?? r.current_value_text,
        fluctuation_value: r.fluctuation_value ?? null,
        target_value: r.target_value_number ?? r.target_value_text,
        deviation_value: r.deviation_value,
        // 无量纲偏差比（当前/目标 - 1）：保留相对偏离信息，不暴露绝对量级
        target_deviation_ratio: deviationRatio(r.current_value_number, r.target_value_number),
        conclusion_flag: r.conclusion_flag,
        unit: r.unit,
        sample_process_state: r.sample_process_state ?? null,
        sample_time_minutes: r.sample_time_minutes ?? null,
      })),
      layer5_product_quality: taskDetail.product_result_values.map(p => ({
        field_code: p.field_code,
        field_name: p.field_name,
        current_value: p.current_value_number ?? p.current_value_text,
        target_value: p.target_value_number ?? p.target_value_text,
        actual_value: p.actual_value_number ?? p.actual_value_text,
        fluctuation_value: p.fluctuation_value ?? null,
        deviation_value: p.deviation_value,
        // 无量纲偏差比（实际优先，否则当前；相对目标）
        target_deviation_ratio: deviationRatio(
          p.actual_value_number ?? p.current_value_number,
          p.target_value_number,
        ),
        grade_result: p.grade_result,
        unit: p.unit,
      })),
      layer6_constraint_boundary: this.buildConstraintBoundary(taskDetail, options?.database),
      event_timeline: this.buildEventTimeline(taskDetail.task.id, evidenceWindow),
      data_quality: this.buildDataQuality(taskDetail.task.id),
      lag_config: this.buildLagConfig(new Set([
        ...taskDetail.process_metric_values.map(m => m.field_code),
        ...taskDetail.raw_material_metrics.map(m => m.field_code),
        ...taskDetail.product_result_values.map(m => m.field_code),
        ...taskDetail.stage_result_values.map(m => m.result_code),
      ])),
      // TabLLM 式语义摘要：把关键异常信号转成自然语言句，提升 LLM 少样本理解力（报告 §5.1）
      semantic_summary: this.buildSemanticSummary(taskDetail, evidenceWindow),
      // 结构因果拓扑：脱敏后的物料/能量/控制流向，供 LLM 沿真实流向反推根因（报告 §2.1/§6）
      causal_topology: this.buildCausalTopology(t.process_code || null, t.id, options?.database),
    };

    switch (t.task_type as TaskType) {
      case TaskType.TARGET_ACHIEVEMENT:
        break;
      case TaskType.CURRENT_OPTIMIZATION:
        break;
      case TaskType.RAW_MATERIAL_REVERSE:
        break;
      case TaskType.PROCESS_REVERSE:
        break;
      case TaskType.REVIEW_DIAGNOSIS:
        (contextPkg as unknown as Record<string, unknown>).diagnosis_context = {
          task_code: t.task_code,
          historical_note: t.expert_note,
          deviation_summary: t.constraint_summary,
        };
        break;
      case TaskType.SCALE_UP_DEDUCTION: {
        // V6.8 S4-2b（S4 方案 §3.1）：放大推演任务的出境块（脱敏前）。只含本地写死的目的句、放大倍数（比值）、
        // 外推标记、π 相似度（量纲名 + 比值）、ML 先验与机理校核结论；绝对放大依据、basis_key、起始级标识一概不进。
        // 块里的数值由脱敏管线 processScaleupContext 按目标级字段的线性映射变换，取不到变换整条剔除。
        // 惰性 require：scaleup-service 反向依赖本文件，直接 import 会成环。
        const { buildScaleupContextBlock } = require('./scaleup-deduction-outbound') as typeof import('./scaleup-deduction-outbound');
        const scaleupContext = buildScaleupContextBlock(t.id);
        if (scaleupContext) (contextPkg as unknown as Record<string, unknown>).scaleup_context = scaleupContext;
        break;
      }
    }

    // P0-A3：工况相位上下文（与 ML 训练侧 ml:trainFromArchived 严格同列名：
    // cycle_phase_hours / run_length_days）。顶层字段，供 _extract_feature_row 提特征 +
    // LLM 自然语言感知半连续过程相位。无周期/无健康基准时对应键缺省，不注入空块。
    let cc: ReturnType<typeof cycleRepository.getCycleContext> = {};
    try {
      cc = cycleRepository.getCycleContext(t.cycle_id, t.cycle_phase_hours);
    } catch { /* 无周期表或精简测试库时跳过 */ }
    if (Object.keys(cc).length > 0) {
      const parts: string[] = [];
      if (cc.cycle_type != null) {
        const noStr = cc.cycle_no != null ? `第 ${cc.cycle_no} 个` : '';
        const phaseStr = cc.cycle_phase_hours != null ? `第 ${cc.cycle_phase_hours} 小时` : '';
        parts.push(`本批数据对应${cycleTypeToLabel(cc.cycle_type)}周期${noStr}${phaseStr ? '，' + phaseStr : ''}`);
      } else if (cc.cycle_phase_hours != null) {
        parts.push(`本批数据对应周期第 ${cc.cycle_phase_hours} 小时`);
      }
      if (cc.run_length_days != null) {
        parts.push(`该周期设备自上次烧焦/检修已运行 ${cc.run_length_days} 天`);
      }
      // P0-D2：周期轨迹特征（max/min/mean/rise_rate/integral）注入自然语言 + 扁平特征
      const traj = this.buildCycleTrajectoryFeatures(t.cycle_id);
      if (traj.sentences.length > 0) parts.push(...traj.sentences);
      (contextPkg as unknown as Record<string, unknown>).cycle_context = {
        ...cc,
        ...traj.flatFeatures,
        natural_language: parts.join('；'),
      };
    }

    // P1-5 负面经验注入：高驳回率 (field+direction) 模式，最多 8 条
    // 驱动 LLM 主动规避历史失败路径，降低专家重复驳回率
    const negativeExp = this.buildNegativeExperienceBlock(t.process_code || null, this.collectTaskFieldCodes(contextPkg));
    if (negativeExp.length > 0) {
      (contextPkg as unknown as Record<string, unknown>).negative_experience_summary = negativeExp;
    }

    // P1-3 黄金批次对照：当前任务 vs 最优历史批次的字段差异，最多 3 个批次 × Top-10 字段
    const goldenDeltas = this.buildGoldenDeltaBlock(t.id);
    if (goldenDeltas.length > 0) {
      (contextPkg as unknown as Record<string, unknown>).golden_batch_deltas = goldenDeltas;
    }

    // P1-1 字段历史统计包：为外发数值字段附 {p10,p50,p90,recent_mean,n} 历史包络，
    // 让大模型知道当前值在本装置历史分布中的相对位置。脱敏阶段统计量随主值同变换（同因子）。
    this.attachFieldStats(contextPkg, evidenceWindow);

    // P1-2 因果证据注入：本装置已验证的字段间因果关系（DAG 数据推断 + BBN 专家修正），
    // 仅取与本任务相关字段两端均命中的边，供 LLM 沿真实因果链推根因。
    const causalEvidence = this.buildCausalEvidenceBlock(this.collectTaskFieldCodes(contextPkg), t.process_code || null, t.id);
    if (causalEvidence.length > 0) {
      (contextPkg as unknown as Record<string, unknown>).causal_evidence = causalEvidence;
    }

    // G6：派生字段注入（is_computed=1 的字段，evaluate compute_expr）。
    // 只读操作，不修改原有层级，以 computed_fields 块追加到上下文包末尾。
    this.injectComputedFields(contextPkg, taskDetail, options?.database);

    // O1b：外发路径来源白名单——为可外发字段挂**脱敏后**的 OutboundProvenance
    // （质量等级/值性质/核验状态三维 + 泛化 source_class），真实位号/系统名永不进入外发对象。
    this.attachOutboundProvenance(contextPkg, options?.database);

    // V1.1 OPT-03：同工艺未绑图字典字段作为无拓扑约束普通工艺参数参与单机分析，
    // 显式标注“未入图、跳过拓扑/物料衡算校核”语义标记，绝不伪造图谱拓扑关系。
    this.annotateUnboundFields(contextPkg, taskDetail, options?.database);

    // V7.0 W3-4 底座：后台增强证据（物料衡算 / 反推 / 灵敏度 …）由异步入口在 build() 之前
    // `await analysisEnrichmentService.ensure()` 落库；这里只同步读当前输入哈希的 READY 行，
    // 装成顶层块（块名见 ENRICHMENT_BLOCK_KEYS）。块内是本地原始值，出境前由 context-projection
    // 的注册投影函数逐块投影，未注册投影函数的块整键删除。读取失败按无证据构建，不阻断。
    for (const enrichment of options?.omitBackgroundEvidence ? [] : analysisEnrichmentService.getReadyEnrichments(t.id, taskDetail)) {
      (contextPkg as unknown as Record<string, unknown>)[enrichment.blockKey] = enrichment.payload;
    }

    return contextPkg;
  }

  /**
   * V1.1 OPT-03：识别任务中属于当前工艺（或无工艺归属且未绑定其他工艺）但尚未绑定当前工艺图谱节点的字段，
   * 在对应测点与顶层 `topology_check_summary` / `semantic_summary` 上显式标注“未入图、跳过拓扑/物料衡算校核”，
   * 绝不为未入图字段伪造图谱节点或边；跨工艺字段绝不作为本工艺未绑图参数放行。
   */
  private annotateUnboundFields(
    contextPkg: TaskContextPackage,
    taskDetail: TaskDetail,
    explicitDb?: Database.Database,
  ): void {
    try {
      const db = explicitDb ?? getDatabase();
      const hasDict = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='field_dictionary'").get();
      const hasNodes = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='cp_graph_nodes'").get();
      const hasNodeMetrics = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='cp_graph_node_metrics'").get();
      if (!hasDict) return;

      const processCode = (taskDetail.task.process_code || '').trim() || null;
      const taskFields = this.collectTaskFieldCodes(contextPkg);
      if (taskFields.size === 0) return;

      const boundInCurrent = new Set<string>();
      const boundInOther = new Set<string>();
      if (hasNodes) {
        if (hasNodeMetrics) {
          const rows = db.prepare(`
            SELECT nm.field_code, n.process_code
            FROM cp_graph_node_metrics nm
            JOIN cp_graph_nodes n ON n.node_id = nm.node_id
            WHERE n.is_active = 1
          `).all() as Array<{ field_code: string; process_code: string | null }>;
          for (const row of rows) {
            if (!row.field_code) continue;
            if (!processCode || row.process_code === processCode) boundInCurrent.add(row.field_code);
            else if (row.process_code !== null) boundInOther.add(row.field_code);
          }
        }
        const linkedRows = db.prepare(`
          SELECT linked_field_code AS field_code, process_code
          FROM cp_graph_nodes
          WHERE is_active = 1 AND linked_field_code IS NOT NULL AND linked_field_code != ''
        `).all() as Array<{ field_code: string; process_code: string | null }>;
        for (const row of linkedRows) {
          if (!row.field_code) continue;
          if (!processCode || row.process_code === processCode) boundInCurrent.add(row.field_code);
          else if (row.process_code !== null) boundInOther.add(row.field_code);
        }
      }

      const unboundSet = new Set<string>();
      const readDict = db.prepare('SELECT field_code, process_code FROM field_dictionary WHERE field_code = ?');
      for (const code of taskFields) {
        if (boundInCurrent.has(code)) continue;
        const dictRow = readDict.get(code) as { field_code: string; process_code: string | null } | undefined;
        if (!dictRow) continue;
        // 严格跨工艺安全边界：明确属于其他工艺或仅绑定在其他工艺图谱上的字段绝不作为本工艺未绑图参数接纳
        if (processCode && dictRow.process_code !== null && dictRow.process_code !== processCode) continue;
        if (processCode && dictRow.process_code === null && boundInOther.has(code)) continue;
        unboundSet.add(code);
      }

      if (unboundSet.size === 0) return;

      const note = '未入图、跳过拓扑/物料衡算校核';
      const mark = (fieldCode: unknown, target: Record<string, unknown>): void => {
        if (typeof fieldCode !== 'string' || !unboundSet.has(fieldCode)) return;
        target.graph_unbound = true;
        target.topology_check_skipped = true;
        target.topology_check_note = note;
      };

      const l2 = contextPkg.layer2_raw_material as Array<Record<string, unknown>> | undefined;
      if (Array.isArray(l2)) for (const mat of l2) {
        const ms = mat.metrics as Array<Record<string, unknown>> | undefined;
        if (Array.isArray(ms)) for (const m of ms) mark(m.field_code, m);
      }
      const l3 = contextPkg.layer3_process_dynamic as Array<Record<string, unknown>> | undefined;
      if (Array.isArray(l3)) for (const area of l3) {
        const stages = area.stages as Array<Record<string, unknown>> | undefined;
        if (Array.isArray(stages)) for (const st of stages) {
          const units = st.units as Array<Record<string, unknown>> | undefined;
          if (Array.isArray(units)) for (const u of units) {
            const ms = u.metrics as Array<Record<string, unknown>> | undefined;
            if (Array.isArray(ms)) for (const m of ms) mark(m.field_code, m);
          }
        }
      }
      const l4 = contextPkg.layer4_intermediate as Array<Record<string, unknown>> | undefined;
      if (Array.isArray(l4)) for (const r of l4) mark(r.result_code, r);
      const l5 = contextPkg.layer5_product_quality as Array<Record<string, unknown>> | undefined;
      if (Array.isArray(l5)) for (const p of l5) mark(p.field_code, p);

      const unboundCodes = [...unboundSet].sort();
      contextPkg.topology_check_summary = {
        has_unbound_fields: true,
        unbound_field_codes: unboundCodes,
        skipped_checks: ['topology', 'material_balance'],
        note: '未入图、跳过拓扑/物料衡算校核（作为无拓扑约束的普通工艺参数参与单机分析，未伪造图谱拓扑关系）',
      };
      if (!Array.isArray(contextPkg.semantic_summary)) contextPkg.semantic_summary = [];
      contextPkg.semantic_summary.push(
        `参数 ${unboundCodes.join('、')} 尚未绑定当前工艺图谱，作为无拓扑约束的普通工艺参数参与单机分析，已跳过拓扑与物料衡算校核。`,
      );
    } catch (e) {
      log.warn(`[OPT-03] 未绑图字段语义标注失败（不阻断）:: ${e}`);
    }
  }

  /**
   * O1b：外发路径来源白名单投影。为外发上下文包各层字段挂**脱敏后**的
   * OutboundProvenance 兄弟块（仅三维 + 泛化 source_class）；真实 source_tag（位号）/
   * source_system（系统名）/lineage_id/transformation_history/timestamp **永不进入外发对象**
   * （评审 O1b §2/§3.2）。
   *
   * 与 field_classification.external_send_allowed 衔接（§5.4）：C 类核心机密
   * （external_send_allowed=0）字段的来源画像**一并不外发**（值都不出，来源更不出）。
   * 无血缘命中的字段不强挂（与 build() 既有零泄漏现状一致）。全程 try/catch 退化不阻断。
   */
  private attachOutboundProvenance(contextPkg: TaskContextPackage, explicitDb?: Database.Database): void {
    try {
      const db = explicitDb ?? getDatabase();
      const provByField = loadLatestProvenanceByField(db, {});
      if (provByField.size === 0) return;
      const blocked = this.loadExternalSendBlockedSet(db);
      const attach = (fieldCode: unknown, target: Record<string, unknown>): void => {
        if (typeof fieldCode !== 'string' || !fieldCode) return;
        if (blocked.has(fieldCode)) return; // §5.4 C 类：来源画像一并不外发
        const hit = provByField.get(fieldCode);
        if (!hit) return;
        target.provenance = projectOutboundProvenance(hit);
      };

      // layer2 原料检验指标
      const l2 = contextPkg.layer2_raw_material as Array<Record<string, unknown>> | undefined;
      if (Array.isArray(l2)) for (const mat of l2) {
        const ms = mat.metrics as Array<Record<string, unknown>> | undefined;
        if (Array.isArray(ms)) for (const m of ms) attach(m.field_code, m);
      }
      // layer3 工艺参数（area → stage → unit → metrics）
      const l3 = contextPkg.layer3_process_dynamic as Array<Record<string, unknown>> | undefined;
      if (Array.isArray(l3)) for (const area of l3) {
        const stages = area.stages as Array<Record<string, unknown>> | undefined;
        if (Array.isArray(stages)) for (const st of stages) {
          const units = st.units as Array<Record<string, unknown>> | undefined;
          if (Array.isArray(units)) for (const u of units) {
            const ms = u.metrics as Array<Record<string, unknown>> | undefined;
            if (Array.isArray(ms)) for (const m of ms) attach(m.field_code, m);
          }
        }
      }
      // layer4 中间产物（字段键为 result_code）
      const l4 = contextPkg.layer4_intermediate as Array<Record<string, unknown>> | undefined;
      if (Array.isArray(l4)) for (const r of l4) attach(r.result_code, r);
      // layer5 产品质量
      const l5 = contextPkg.layer5_product_quality as Array<Record<string, unknown>> | undefined;
      if (Array.isArray(l5)) for (const p of l5) attach(p.field_code, p);
    } catch (e) {
      log.warn(`[O1b] 外发来源白名单投影失败（不阻断）:: ${e}`);
    }
  }

  /**
   * O1b：C 类（external_send_allowed=0 且启用中）字段集——其来源画像一并不外发。
   * 表缺失/查询失败返回空集（不因瞬时 DB 错误误屏蔽；白名单形态本无位号，退化无泄漏风险），
   * 与脱敏侧 isOutboundBlocked 失败回退口径一致。
   */
  private loadExternalSendBlockedSet(db: Database.Database): Set<string> {
    const set = new Set<string>();
    try {
      const rows = db.prepare(
        "SELECT field_code FROM field_classification WHERE external_send_allowed = 0 AND (enabled IS NULL OR enabled = 1)"
      ).all() as Array<{ field_code: string }>;
      for (const r of rows) if (r.field_code) set.add(String(r.field_code));
    } catch { /* 表缺失/查询失败：不屏蔽 */ }
    return set;
  }

  /** P1-2：收集六层包内出现的全部 field_code（任务相关字段集，作因果边两端的过滤白名单）。 */
  private collectTaskFieldCodes(contextPkg: TaskContextPackage): Set<string> {
    const codes = new Set<string>();
    const add = (v: unknown) => { if (typeof v === 'string' && v) codes.add(v); };
    try {
      const l2 = contextPkg.layer2_raw_material as Array<Record<string, unknown>> | undefined;
      if (Array.isArray(l2)) for (const mat of l2) {
        const ms = mat.metrics as Array<Record<string, unknown>> | undefined;
        if (Array.isArray(ms)) for (const m of ms) add(m.field_code);
      }
      const l3 = contextPkg.layer3_process_dynamic as Array<Record<string, unknown>> | undefined;
      if (Array.isArray(l3)) for (const area of l3) {
        const stages = area.stages as Array<Record<string, unknown>> | undefined;
        if (Array.isArray(stages)) for (const st of stages) {
          const units = st.units as Array<Record<string, unknown>> | undefined;
          if (Array.isArray(units)) for (const u of units) {
            const ms = u.metrics as Array<Record<string, unknown>> | undefined;
            if (Array.isArray(ms)) for (const m of ms) add(m.field_code);
          }
        }
      }
      const l4 = contextPkg.layer4_intermediate as Array<Record<string, unknown>> | undefined;
      if (Array.isArray(l4)) for (const r of l4) add(r.result_code);
      const l5 = contextPkg.layer5_product_quality as Array<Record<string, unknown>> | undefined;
      if (Array.isArray(l5)) for (const p of l5) add(p.field_code);
    } catch { /* ignore */ }
    return codes;
  }

  /**
   * G6：评估 field_dictionary 中 is_computed=1 的派生字段，将结果附加为 computed_fields 块。
   * 仅使用同步 DB 关联式（不依赖 ML 服务），全程 try/catch 退化空列表不阻断主流程。
   */
  private injectComputedFields(contextPkg: TaskContextPackage, taskDetail: TaskDetail, explicitDb?: Database.Database): void {
    try {
      if (!taskDetail.task.process_code) return;
      const db = explicitDb ?? getDatabase();
      const computedFields = db.prepare(
        `SELECT field_code, field_name, unit, compute_expr FROM field_dictionary
          WHERE process_code = ? AND is_computed = 1 AND compute_expr IS NOT NULL AND compute_expr != ''`
      ).all(taskDetail.task.process_code) as Array<{ field_code: string; field_name: string; unit: string | null; compute_expr: string }>;

      if (computedFields.length === 0) return;

      // 收集当前任务所有已知数值字段值（layer2/3/4/5 的数值型字段）
      const fieldValues: Record<string, number> = {};

      // layer2 原料检验指标
      for (const rm of (taskDetail.raw_material_metrics || [])) {
        if (typeof rm.value_number === 'number' && isFinite(rm.value_number)) {
          fieldValues[rm.field_code] = rm.value_number;
        }
      }
      // layer3 工艺参数（actual_value 优先，否则 current_value，否则 average_value）
      for (const m of (taskDetail.process_metric_values || [])) {
        const val = m.actual_value ?? (m as any).current_value ?? m.average_value;
        if (typeof val === 'number' && isFinite(val)) {
          fieldValues[m.field_code] = val;
        }
      }
      // layer4 中间产物
      for (const r of (taskDetail.stage_result_values || [])) {
        const val = r.current_value_number;
        if (typeof val === 'number' && isFinite(val)) {
          fieldValues[r.result_code] = val;
        }
      }
      // layer5 产品质量
      for (const p of (taskDetail.product_result_values || [])) {
        const val = (p as any).actual_value_number ?? p.current_value_number;
        if (typeof val === 'number' && isFinite(val)) {
          fieldValues[p.field_code] = val;
        }
      }

      const results: Array<{ field_code: string; field_name: string; unit: string | null; value: number; expr: string }> = [];
      for (const cf of computedFields) {
        const value = evaluateComputeExpr(cf.compute_expr, fieldValues);
        if (value !== null) {
          results.push({ field_code: cf.field_code, field_name: cf.field_name, unit: cf.unit, value, expr: cf.compute_expr });
        }
      }

      if (results.length > 0) {
        (contextPkg as unknown as Record<string, unknown>).computed_fields = results;
      }
    } catch {
      // 非阻断
    }
  }

  /**
   * P1-2 因果证据块：把"本装置已验证的字段间因果关系"序列化为 prompt 区块。
   *
   * 两源合并（spec §P1-2）：
   *   ① data_inferred：与当前工艺、正式版本和样本快照绑定的 PC 算法因果边（
   *      字段级 from→to + strength + n_samples，每次 DAG 重跑覆写 → 验收①缓存更新已由 IPC 侧保证）；
   *   ② expert_confirmed：causal_edges 表中 edge_type='inferred' 的 BBN 驳回修正边（p_value=强度，
   *      sample_count=观测次数）。该表多为驳回标签因果空间，**故按相关字段集过滤后自然只保留字段级边**，
   *      不污染字段因果块。expert_confirmed 优先级高于 data_inferred（同边覆盖）。
   *
   * 过滤：两端 field_code 均 ∈ 任务相关字段集（relevantFieldCodes）。上限 15 条
   * （expert_confirmed 优先，其次按 strength 降序）。无任何命中边 → 返回空数组（验收③：块整体缺省）。
   *
   * 伪名一致性（验收②，本项成败关键）：因果块用 **field_code** 作两端标识——与数据块（layer2-5
   * 同样以 field_code 为字段键）严格同一标识符，确保 LLM 能把因果块和数据块对上。field_code 在数据块
   * 已同粒度暴露，不引入新泄漏；脱敏阶段无需额外处理（strength/n 为相对量/计数，安全）。
   */
  private buildCausalEvidenceBlock(relevantFieldCodes: Set<string>, processCode: string|null, taskId: number): Array<{
    from_field: string; to_field: string; strength: number; n: number; source: 'data_inferred' | 'expert_confirmed';
  }> {
    try {
      if (relevantFieldCodes.size === 0) return [];
      const db = getDatabase();
      // key=`from→to` → 边（expert_confirmed 覆盖 data_inferred）
      const merged = new Map<string, { from_field: string; to_field: string; strength: number; n: number; source: 'data_inferred' | 'expert_confirmed' }>();

      // ① data_inferred：DAG 缓存
      try {
        const cached = readProcessDag(processCode,taskId);
        if (cached) {
          const nSamp = typeof cached.n_samples === 'number' ? cached.n_samples : 0;
          if (Array.isArray(cached.edges)) {
            for (const e of cached.edges) {
              if (!relevantFieldCodes.has(e.from) || !relevantFieldCodes.has(e.to)) continue;
              merged.set(`${e.from}→${e.to}`, {
                from_field: e.from, to_field: e.to,
                strength: typeof e.strength === 'number' ? Math.round(e.strength * 1000) / 1000 : 0,
                n: nSamp,
                source: 'data_inferred',
              });
            }
          }
        }
      } catch { /* DAG 缓存读取失败：仅用 BBN 边 */ }

      // ② BBN（历史 inferred 只作线索，不能冒称专家确认）
      try {
        const rows = db.prepare(
          `SELECT e.parent, e.child, e.p_value, e.sample_count FROM causal_edges e
           JOIN field_dictionary p ON p.field_code=e.parent AND p.process_code=?
           JOIN field_dictionary c ON c.field_code=e.child AND c.process_code=p.process_code
           WHERE e.edge_type='inferred' AND p.mapping_status='APPROVED' AND c.mapping_status='APPROVED'
             AND e.data_origin IN ('REAL_PRODUCTION','IMPORTED') AND e.sample_count>0 AND e.p_value BETWEEN 0 AND 1`
        ).all(processCode) as Array<{ parent: string; child: string; p_value: number; sample_count: number }>;
        for (const r of rows) {
          if (!relevantFieldCodes.has(r.parent) || !relevantFieldCodes.has(r.child)) continue; // 仅字段级边
          merged.set(`${r.parent}→${r.child}`, {
            from_field: r.parent, to_field: r.child,
            strength: Math.round((r.p_value ?? 0) * 1000) / 1000,
            n: r.sample_count ?? 0,
            source: 'data_inferred',
          });
        }
      } catch { /* causal_edges 读取失败：仅用 DAG 边 */ }

      const all = [...merged.values()];
      if (all.length === 0) return [];
      // expert_confirmed 优先，其次 strength 降序；上限 15
      all.sort((a, b) => {
        if (a.source !== b.source) return a.source === 'expert_confirmed' ? -1 : 1;
        return b.strength - a.strength;
      });
      return all.slice(0, 15);
    } catch {
      return [];
    }
  }

  /**
   * P1-1：为外发数值字段附历史统计包络 hist={p10,p50,p90,recent_mean,n}。
   *
   * 仅挂载到走绝对数值脱敏（P2_AFFINE/BUCKINGHAM_PI）的 layer2 原料检验指标 + layer3 工艺参数，
   * 这两类是统计包"相对位置"语义成立、且脱敏一致性不变量可严格保持的场景。
   * layer4/layer5 走相对偏差率脱敏（P1_DEVIATION），绝对分位数语义不匹配，不挂。
   *
   * 样本不足（getFieldHistoricalPercentiles 返回 null，即 n<10）的字段不带统计包（验收①）。
   * 仅对 is_external_send 字段挂载（屏蔽字段不外发，无需统计包）。
   * 任意环节失败静默退化，不阻断主流程。
   */
  private attachFieldStats(contextPkg: TaskContextPackage, evidenceWindow: TaskEvidenceWindow): void {
    try {
      // M10：`recent_mean` 是「最近 10 个采样值的均值」。对一个证据窗在数周前的历史任务，
      // 「最近」如果按当下解释，注入的是这批数据之后才发生的值——用未来解释过去。
      // 有证据窗时把统计口径截止到窗末；无窗时保持全历史（口径不变，不臆造截止点）。
      const asOf = evidenceWindow.end;
      const attach = (fieldCode: unknown, isExternal: unknown, mainValue: unknown, target: Record<string, unknown>): void => {
        if (typeof fieldCode !== 'string' || !fieldCode) return;
        if (!isExternal) return;
        // 主值必须是数值（字符串数值也接受），否则统计包无意义
        const mv = typeof mainValue === 'number' ? mainValue
          : (typeof mainValue === 'string' && mainValue !== '' && !isNaN(Number(mainValue)) ? Number(mainValue) : null);
        if (mv === null) return;
        const stats = processRepository.getFieldHistoricalPercentiles(fieldCode, asOf);
        if (!stats) return;
        target.hist = { p10: stats.p10, p50: stats.p50, p90: stats.p90, recent_mean: stats.recent_mean, n: stats.n };
      };

      // layer2 原料检验指标
      const layer2 = contextPkg.layer2_raw_material as Array<Record<string, unknown>> | undefined;
      if (Array.isArray(layer2)) {
        for (const mat of layer2) {
          const metrics = mat.metrics as Array<Record<string, unknown>> | undefined;
          if (!Array.isArray(metrics)) continue;
          for (const m of metrics) attach(m.field_code, m.is_external_send, m.value, m);
        }
      }

      // layer3 工艺参数（area → stage → unit → metrics）
      const layer3 = contextPkg.layer3_process_dynamic as Array<Record<string, unknown>> | undefined;
      if (Array.isArray(layer3)) {
        for (const area of layer3) {
          const stages = area.stages as Array<Record<string, unknown>> | undefined;
          if (!Array.isArray(stages)) continue;
          for (const stage of stages) {
            const units = stage.units as Array<Record<string, unknown>> | undefined;
            if (!Array.isArray(units)) continue;
            for (const unit of units) {
              const metrics = unit.metrics as Array<Record<string, unknown>> | undefined;
              if (!Array.isArray(metrics)) continue;
              for (const m of metrics) attach(m.field_code, m.is_external_send, m.actual_value, m);
            }
          }
        }
      }
    } catch (e) {
      log.warn(`[attachFieldStats] 历史统计包注入失败（不阻断）:: ${e}`);
    }
  }

  /**
   * P1-5：从历史驳回记录中聚合高驳回率字段/方向组合。
   * 条件：同一 (field_code, direction) 总建议 ≥3 且驳回率 ≥60%。
   * 每条格式："字段X 方向减小 ← 历史驳回率82%（11/13次），建议规避此方向调整"。
   * 仅注入自然语言摘要，不含原始绝对值，脱敏安全。
   */
  /**
   * P0-D2：周期轨迹特征——读取 cycle_features（由 historian-import-service.computeCycleFeatures
   * 在周期结束时计算并缓存），构造 ①扁平特征 {field_code}__cyc_max/__cyc_min/__cyc_mean/
   * __cyc_rise_rate/__cyc_integral（与训练侧 ml:trainFromArchived 合并入 features 的列名
   * 严格一致，特征契约）；②自然语言摘要句子供 LLM 感知整周期轨迹特性。
   * 无周期/无缓存特征时返回空结果，不注入空块。
   */
  private buildCycleTrajectoryFeatures(cycleId: number | null | undefined): { flatFeatures: Record<string, number>; sentences: string[] } {
    const flatFeatures: Record<string, number> = {};
    const sentences: string[] = [];
    if (cycleId == null) return { flatFeatures, sentences };
    try {
      const db = getDatabase();
      const rows = db.prepare(
        `SELECT cf.field_code, cf.features_json, d.field_name, d.unit
           FROM cycle_features cf
           LEFT JOIN field_dictionary d ON d.field_code = cf.field_code
          WHERE cf.cycle_id = ?`
      ).all(cycleId) as Array<{ field_code: string; features_json: string; field_name: string | null; unit: string | null }>;
      for (const r of rows) {
        let stats: { max?: number; min?: number; mean?: number; rise_rate?: number; integral?: number };
        try { stats = JSON.parse(r.features_json); } catch { continue; }
        const unit = r.unit ?? '';
        const name = r.field_name ?? r.field_code;
        if (typeof stats.max === 'number') flatFeatures[`${r.field_code}__cyc_max`] = stats.max;
        if (typeof stats.min === 'number') flatFeatures[`${r.field_code}__cyc_min`] = stats.min;
        if (typeof stats.mean === 'number') flatFeatures[`${r.field_code}__cyc_mean`] = stats.mean;
        if (typeof stats.rise_rate === 'number') flatFeatures[`${r.field_code}__cyc_rise_rate`] = stats.rise_rate;
        if (typeof stats.integral === 'number') flatFeatures[`${r.field_code}__cyc_integral`] = stats.integral;
        if (typeof stats.max === 'number' && typeof stats.rise_rate === 'number') {
          sentences.push(`本周期${name}峰值 ${stats.max}${unit}，升温段速率 ${stats.rise_rate}${unit}/h`);
        }
      }
    } catch (e) {
      log.warn(`[buildCycleTrajectoryFeatures] 读取周期轨迹特征失败（不阻断）:: ${e}`);
    }
    return { flatFeatures, sentences };
  }

  /**
   * P1-3：黄金批次对照——当前任务 vs 最多 3 个启用黄金批次（按 pinned_at 倒序）在
   * 共有字段上的差值，每批次输出偏离度 Top-10。
   *
   * 偏离度归一化（P1-1 落地后口径）：优先用历史 IQR（p75−p25，来自
   * getFieldHistoricalPercentiles）做归一化——偏离度Nx 表示偏离了 N 个 IQR，
   * 与字段量纲解耦、跨字段可比（spec §P1-3 原口径）。无统计包/IQR≈0 的字段
   * 退化为相对偏差比 |Δ|/|黄金值|（黄金值≈0 时再退化为绝对 |Δ|）。
   *
   * 差值/偏离度均为相对量，可直接外发（与现有 deviation_value 同等敏感度）；
   * 字段名仅作展示，脱敏阶段沿用主映射对字段编码做伪名替换。
   * 当前任务自身若被钦定为黄金批次，跳过自我对照。
   * 任意环节失败均静默退化为空数组，不阻断主流程。
   */
  private buildGoldenDeltaBlock(taskId: number): GoldenDeltaBlock[] {
    try {
      return goldenBatchComparisonService.buildDeltaBlock(taskId);
    } catch {
      return [];
    }
  }

  private buildNegativeExperienceBlock(processCode: string | null, fieldCodes: Set<string>): string[] {
    try {
      const patterns = recommendationRepository.aggregateRejectionPatterns(8, { processCode, fieldCodes: [...fieldCodes] });
      return patterns.map(p => {
        const dirCN = p.action_direction === 'increase' ? '升高'
          : p.action_direction === 'decrease' ? '降低'
          : p.action_direction === 'hold' ? '保持不变'
          : p.action_direction;
        const ratePct = Math.round(p.rejection_rate * 100);
        return `字段 ${p.action_target_code} ${dirCN} ← 历史驳回率 ${ratePct}%（${p.rejected_count}/${p.total_count}次），建议规避此方向调整`;
      });
    } catch {
      return [];
    }
  }

  private buildStageTopology(taskDetail: TaskDetail): unknown[] {
    return taskDetail.device_areas.map(area => {
      const areaStages = taskDetail.process_stages.filter(s => s.task_device_area_id === area.id);
      return {
        area_code: area.area_code,
        area_name: area.area_name,
        stages: areaStages.map(stage => {
          const stageUnits = taskDetail.process_units.filter(u => u.task_process_stage_id === stage.id);
          return {
            stage_code: stage.stage_code,
            stage_name: stage.stage_name,
            stage_goal: stage.stage_goal,
            stage_constraint: stage.stage_constraint,
            units: stageUnits.map(unit => {
              const unitMetrics = taskDetail.process_metric_values
                .filter(m => m.task_process_unit_id === unit.id)
                .map(this.formatMetricValue);
              return {
                unit_code: unit.unit_code,
                unit_name: unit.unit_name,
                unit_type: unit.unit_type,
                is_key_unit: unit.is_key_unit,
                constraint_summary: unit.constraint_summary,
                metrics: unitMetrics,
              };
            }),
          };
        }),
      };
    });
  }

  private formatMetricValue(m: ProcessMetricValue): Record<string, unknown> {
    // P0-C：计量摘要注——帮助大模型按方法精度边界推理
    const dataSource: string | null = (m as any).data_source ?? null;
    const sampledAt: string | null  = (m as any).sampled_at  ?? null;
    const metrologyNote = buildMetrologyNote(dataSource, sampledAt, null, null);
    return {
      field_code: m.field_code,
      field_name: m.field_name,
      setpoint_value: m.setpoint_value,
      actual_value: m.actual_value,
      average_value: m.average_value,
      max_value: m.max_value,
      min_value: m.min_value,
      fluctuation_value: m.fluctuation_value,
      // 无量纲偏差比（实测/设定 - 1）：参数偏离设定值的相对幅度
      setpoint_deviation_ratio: deviationRatio(m.actual_value, m.setpoint_value),
      unit: m.unit,
      is_external_send: m.is_external_send,
      expert_comment: m.expert_comment,
      cpk: m.cpk ?? null,
      exceed_duration_minutes: m.exceed_duration_minutes ?? null,
      process_state: m.process_state ?? null,
      // V3.0 P8 时序切片（新增）— 帮助大模型判断参数趋势方向
      current_value: (m as any).current_value ?? null,
      t_minus_1: (m as any).value_t_minus_1 ?? null,
      t_minus_2: (m as any).value_t_minus_2 ?? null,
      trend: (m as any).operator_trend_tag ?? null,
      sample_interval_mins: (m as any).sample_interval_mins ?? null,
      // P0-C：计量元数据摘要（非 null 时让大模型感知数据来源与精度上界）
      metrology_note: metrologyNote,
    };
  }

  private buildConstraintBoundary(taskDetail: TaskDetail, explicitDb?: Database.Database): unknown[] {
    const constraints: unknown[] = [];
    for (const metric of taskDetail.process_metric_values) {
      if (metric.is_external_send) {
        constraints.push({
          field_code: metric.field_code,
          field_name: metric.field_name,
          unit: metric.unit,
          actual_value: metric.actual_value,
          safe_range: { min: null, max: null },
          constraint_type: 'soft',
        });
      }
    }
    try {
      const db = explicitDb ?? require('../main/database').getDatabase();
      // E-1 修复：四层表 process_metric_definitions 已在 Phase 5 永久删除，
      // 移除对其的 LEFT JOIN（死代码哑雷）。layer6 约束边界唯一来源为 field_dictionary。
      for (const c of constraints as Array<Record<string, unknown>>) {
        const def = db.prepare(`
          SELECT
            fd.safe_range_min  AS safe_range_min,
            fd.safe_range_max  AS safe_range_max,
            fd.constraint_type AS constraint_type
          FROM (SELECT ? AS fc) x
          LEFT JOIN field_dictionary fd ON fd.field_code = x.fc
        `).get(c.field_code) as { safe_range_min: number | null; safe_range_max: number | null; constraint_type: string | null } | undefined;
        if (def && (def.safe_range_min !== null || def.safe_range_max !== null || def.constraint_type)) {
          c.safe_range = { min: def.safe_range_min ?? null, max: def.safe_range_max ?? null };
          c.constraint_type = def.constraint_type || 'soft';
        }
      }
      // V6.8 H19：披露有效边界 = 字典安全范围 ∩ 作用域硬规则上下界（与第二道规则同源）；无交集不出境矛盾区间。
      const resolver = createEffectiveBoundsResolver(db, (taskDetail.task as { process_code?: string | null }).process_code);
      for (const c of constraints as Array<Record<string, unknown>>) {
        applyEffectiveBounds(c, resolver);
      }
    } catch { /* 精简测试库或缺失规则表时不阻断基础约束输出 */ }
    return constraints;
  }

  /**
   * P0-A4 事件时间线块：读 process_events（±24h 窗口），生成结构化数组 + 自然语言摘要。
   * 同时兼容旧表 task_process_events（legacy_id IS NOT NULL 的记录已迁移，legacy 路径仅作回退）。
   */
  /**
   * P0-A4 工况事件时间线。
   *
   * M10 改口径：参考时间从 `analysis_tasks.created_at` 改为**任务标准证据窗**。
   *   旧实现取 created_at ±24h。稳态窗任务的数据可能是数周前的，任务今天才落库，
   *   查出来的是「今天前后的工况事件」——与这批数据毫无关系却被当作它的事件背景喂给模型。
   *
   * 无证据窗时（手工任务、DEVELOPMENT 未绑批次任务）**不再回落到任何时间戳**：
   *   只取本任务显式绑定的事件（不含装置级共享事件），并在自然语言里如实说明范围受限。
   *   旧实现在 referenceTime 缺失时会把 `includeDeviceLevel` 开着且不带时间边界，
   *   等于把该装置有史以来的全部事件倒进上下文——比错窗更糟。
   */
  private buildEventTimeline(taskId: number, evidenceWindow: TaskEvidenceWindow): {
    structured: unknown[];
    natural_language: string;
  } {
    try {
      const EVENT_TYPE_ZH: Record<string, string> = {
        drum_switch: '切鼓', feed_change: '进料调整', steam_adjust: '蒸汽调节',
        quench: '急冷', power_dip: '电网波动', shutdown: '停车',
        startup: '开车', instrument_fault: '仪表故障', other: '其他',
      };
      const SEV_ZH: Record<string, string> = { info: '一般', warning: '警告', critical: '严重' };

      // 证据窗前后各 24h：窗内是这批数据本身，前后 24h 覆盖诱因与后效。
      const EVENT_MARGIN_MINUTES = 24 * 60;
      const span = expandEvidenceWindow(evidenceWindow, EVENT_MARGIN_MINUTES);

      // 有窗 → 按窗查，含装置级共享事件；无窗 → 只查本任务显式绑定的事件，不猜时间。
      const events = span
        ? eventRepository.list({ taskId, fromTime: span.fromTime, toTime: span.toTime, includeDeviceLevel: true })
        : eventRepository.list({ taskId, includeDeviceLevel: false });

      const structured = events.map(e => ({
        event_id:       e.event_id,
        event_type:     e.event_type,
        severity:       e.severity,
        started_at:     e.started_at,
        ended_at:       e.ended_at ?? null,
        affected_nodes: e.affected_node_ids_json ? (() => { try { return JSON.parse(e.affected_node_ids_json!); } catch { return []; } })() : [],
        description:    e.description ?? '',
        source:         e.source,
        is_device_level: e.task_id == null,
      }));

      // 自然语言摘要（关键事件）
      const sentences: string[] = [];
      for (const e of events) {
        const typeLabel = EVENT_TYPE_ZH[e.event_type] || e.event_type;
        const sevLabel  = SEV_ZH[e.severity] || e.severity;
        const time = e.started_at.replace('T', ' ').slice(0, 16);
        const desc = e.description ? `（${e.description}）` : '';
        sentences.push(`${time} ${typeLabel}${desc}，严重度：${sevLabel}${e.ended_at ? '，持续至 ' + e.ended_at.slice(0, 16) : ''}`);
      }

      if (sentences.length > 0) return { structured, natural_language: sentences.join('；') };
      // 空结果必须说清「在哪个范围内没查到」，否则读者会默认查的是这批数据的时间段。
      return {
        structured,
        natural_language: span
          ? `证据时间窗 ${evidenceWindow.start} ~ ${evidenceWindow.end} 及前后 24h 内无工况事件记录`
          : '本任务未保存证据时间窗，仅检索了显式绑定到本任务的事件，未按时间段检索装置级事件；结果为空不代表该时段无事件',
      };
    } catch {
      return { structured: [], natural_language: '事件时间线加载失败，已跳过' };
    }
  }

  private buildDataQuality(taskId: number): { overall_score: number; flags: unknown[] } {
    let flags: ReturnType<typeof processRepository.listDataQualityFlags> = [];
    try {
      flags = processRepository.listDataQualityFlags(taskId);
    } catch { flags = []; }
    const total = flags.length;
    const anomalyCount = flags.filter(f => f.quality_type === 'sensor_anomaly' || f.quality_type === 'missing').length;
    let score = total > 0 ? Math.max(0, 1 - (anomalyCount / total) * 0.3) : 1.0;
    const outFlags: unknown[] = flags.map(f => ({
      field_code: f.field_code,
      type: f.quality_type,
      note: f.quality_note || '',
      affected_duration_minutes: f.affected_duration_minutes,
    }));

    // G1：MSPC 多变量异常进 data_quality（让大模型知道"这条数据本身在历史多变量分布之外"）。
    // T²/SPE 为无量纲统计量、贡献仅含 field_code，安全外发；失败不阻断。
    try {
      const pred = processRepository.getMLPrediction(taskId);
      if (pred && pred.prediction_json) {
        const mspc = (JSON.parse(pred.prediction_json) as { mspc?: { exceeded?: boolean; t2?: number; spe?: number; t2_limit?: number | null; spe_limit?: number | null; contributions?: Array<{ feature: string }> } }).mspc;
        if (mspc && mspc.exceeded) {
          const drivers = (mspc.contributions || []).map(c => c.feature).slice(0, 8);
          outFlags.push({
            field_code: drivers[0] || '*',
            type: 'mspc_multivariate_anomaly',
            note: `多变量统计监控(MSPC)超限：T²=${mspc.t2}（限${mspc.t2_limit ?? '∞'}）/ SPE=${mspc.spe}（限${mspc.spe_limit ?? '∞'}），该工况点在历史多变量分布之外，主要驱动变量：${drivers.join('、') || '—'}。请结合此背景审慎评估预测可信度。`,
            affected_duration_minutes: null,
            driver_fields: drivers,
          });
          score = Math.min(score, 0.7); // MSPC 超限拉低整体数据质量分
        }
      }
    } catch { /* 无预测/解析失败 → 跳过 MSPC 注入 */ }

    return {
      overall_score: Math.round(score * 100) / 100,
      flags: outFlags,
    };
  }

  private buildLagConfig(taskFields?: Set<string>): unknown[] {
    // SQLite 实际返回 0/1，Repository 类型为 boolean；Boolean 兼容两种运行形态。
    let configs: ReturnType<typeof processRepository.listLagConfigs> = [];
    try {
      configs = processRepository.listLagConfigs().filter(c => Boolean(c.enabled)
        && (!taskFields || (taskFields.has(c.quality_field_code) && taskFields.has(c.process_field_code))));
    } catch { return []; }
    return configs.map(c => ({
      quality_field: c.quality_field_code,
      process_field: c.process_field_code,
      // 展示文本（保留，便于人读）
      window: `批次前${c.lag_minutes_min}min至${c.lag_minutes_max}min${c.aggregation === 'mean' ? '均值' : c.aggregation}`,
      // 机器可计算的数值字段（报告 §2.4：让大模型做正确的时间对齐，而非读中文）
      lag_min_minutes: c.lag_minutes_min,
      lag_max_minutes: c.lag_minutes_max,
      aggregation: c.aggregation,
      note: c.note || '',
    }));
  }

  /**
   * TabLLM 式语义摘要（报告 §5.1）：把关键异常信号转成固定模板自然语言句。
   * 全部使用 field_code（与包内其余字段一致的脱敏粒度）+ 无量纲/定性/时长量，
   * 不暴露绝对物理值；CPK 本身即无量纲过程能力指数，安全外发。
   * 失败不阻断主流程，返回空数组。
   */
  private buildSemanticSummary(taskDetail: TaskDetail, evidenceWindow: TaskEvidenceWindow): string[] {
    const out: string[] = [];
    try {
      const metrics = (taskDetail.process_metric_values || []).filter(m => m.is_external_send);

      // 1. CPK 退化
      for (const m of metrics) {
        if (typeof m.cpk === 'number' && m.cpk < 1.33) {
          const level = m.cpk < 1.0 ? '严重不足' : '偏低';
          out.push(`参数 ${m.field_code} 的 CPK 为 ${Math.round(m.cpk * 100) / 100}，低于 1.33 临界线，过程能力${level}。`);
        }
      }

      // 2. 趋势方向（优先用趋势标签，否则由 t-2→t-1→current 推断；仅给方向，不给数值）
      for (const m of metrics) {
        const mm = m as unknown as Record<string, unknown>;
        const tag = mm['operator_trend_tag'];
        const t2 = mm['value_t_minus_2'], t1 = mm['value_t_minus_1'];
        const cur = (mm['current_value'] != null ? mm['current_value'] : m.actual_value);
        let dir = '';
        if (tag === 'up' || tag === 'rising') dir = '持续上升';
        else if (tag === 'down' || tag === 'falling') dir = '持续下降';
        else if ([t2, t1, cur].every(v => typeof v === 'number')) {
          const a = t2 as number, b = t1 as number, c = cur as number;
          if (c > b && b > a) dir = '持续上升';
          else if (c < b && b < a) dir = '持续下降';
        }
        if (dir) out.push(`参数 ${m.field_code} 在近三个采样点呈${dir}趋势。`);
      }

      // 3. 超限时长
      for (const m of metrics) {
        if (typeof m.exceed_duration_minutes === 'number' && m.exceed_duration_minutes > 0) {
          out.push(`参数 ${m.field_code} 本批次累计超限 ${m.exceed_duration_minutes} 分钟。`);
        }
      }

      // 4. 数据质量
      const flags = processRepository.listDataQualityFlags(taskDetail.task.id);
      if (flags.length > 0) {
        const byType: Record<string, number> = {};
        for (const f of flags) byType[f.quality_type] = (byType[f.quality_type] || 0) + 1;
        const typeMap: Record<string, string> = {
          sensor_anomaly: '传感器异常', missing: '缺失', manual_estimate: '人工估算', outlier: '离群',
        };
        const parts = Object.entries(byType).map(([t, n]) => `${n} 个${typeMap[t] || t}`);
        out.push(`本批次共 ${flags.length} 个数据质量标记（${parts.join('、')}），相关字段数值可信度需打折。`);
      }

      // 5. 事件影响（P0-A4 从 process_events 读取；M10 起窗口以证据窗为中心，不再以任务创建时间为中心）
      try {
        const evTimeline = this.buildEventTimeline(taskDetail.task.id, evidenceWindow);
        if (evTimeline.structured.length > 0) {
          out.push(`工况事件：${evTimeline.natural_language}`);
        }
      } catch { /* 失败不阻断 */ }
    } catch { /* 失败不阻断主流程 */ }
    return out;
  }

  /**
   * 结构因果拓扑（报告 §2.1/§6）：把人工建模的工艺图谱转成脱敏后的因果拓扑，
   * 供大模型沿真实物料/能量/控制流向做反推根因，而非调整下游无因果贡献的孤立参数。
   *
   * 脱敏处理：
   *   - 节点名（display_name）与位号（node_code）一律不外发，节点用抽象代号 N1/N2…
   *   - 仅保留 node_type（通用类别）+ linked_field（field_code，已在包内同粒度暴露）
   *   - 边保留 edge_type（material/energy/control/detection 等通用流类型）
   *
   * DAG 融合（联动开关 dag_topology_fusion_enabled='1' 时）：
   *   - 合并 ml:dagAnalysis 缓存的数据驱动因果边（field_code 级，标注为低置信 inferred_edges）
   *   - source 标记为 'merged'
   *
   * 无图谱时返回 undefined（与"图谱为空硬阻断分析"的现状一致，不产生空拓扑）。
   */
  private buildCausalTopology(processCode: string | null, taskId?: number, explicitDb?: Database.Database): TaskContextPackage['causal_topology'] {
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { contextRetrievalService } = require('./context-retrieval-service') as typeof import('./context-retrieval-service');
      const scoped = contextRetrievalService.retrieve({
        database: explicitDb,
        processCode,
        allowConfigurationPreview: !processCode,
        budget: { max_nodes: 5000, max_edges: 10000 },
      });
      const gNodes = scoped.nodes;
      if (!gNodes.length) return undefined;
      const gEdges = scoped.edges;

      // node_id → 抽象代号映射（不外发真实名/位号）
      const idMap = new Map<string, string>();
      gNodes.forEach((n, i) => idMap.set(n.node_id, 'N' + (i + 1)));

      const nodes = gNodes.map((n, i) => ({
        id: 'N' + (i + 1),
        type: String(n.node_type),
        linked_field: n.linked_field_code || null,
      }));
      const edges = gEdges
        .filter(e => idMap.has(e.from_node) && idMap.has(e.to_node))
        .map(e => ({
          from: idMap.get(e.from_node) as string,
          to: idMap.get(e.to_node) as string,
          type: String(e.edge_type),
          // P0-A2：端口语义（物料从哪个口出、进哪个口，供 LLM 沿精确流向推理）
          ...(e.from_port ? { from_port: e.from_port } : {}),
          ...(e.to_port   ? { to_port:   e.to_port   } : {}),
        }));

      const topology: NonNullable<TaskContextPackage['causal_topology']> = {
        nodes, edges, source: 'graph',
      };

      // ── DAG 融合（联动开关）──────────────────────────────────────────────
      try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { settingsRepository } = require('../repositories/settings-repository') as typeof import('../repositories/settings-repository');
        const fusionOn = settingsRepository.get('dag_topology_fusion_enabled') === '1';
        if (fusionOn) {
          const cached = readProcessDag(processCode,taskId);
          if (cached) {
            if (Array.isArray(cached.edges) && cached.edges.length > 0) {
              topology.inferred_edges = cached.edges.map(e => ({
                from_field: e.from,
                to_field: e.to,
                strength: typeof e.strength === 'number' ? e.strength : 0,
                direction: e.direction || 'undetermined',
              }));
              topology.source = 'merged';
            }
          }
        }
      } catch { /* DAG 缓存读取/解析失败：仅保留人工图谱拓扑 */ }

      return topology;
    } catch {
      return undefined;
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // CogniGraph Phase 3 — 图谱驱动的六层包结构构建器（爆炸半径核心 / 安全锁）
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * 从工艺图谱（节点 + 测点绑定 + 字段字典）直接构建六层包"结构骨架"，
   * 按 node_type 把测点分流到对应层（§数据归位）：
   *   - source                          → layer2_raw_material（原料质量）
   *   - sample                          → layer4_intermediate（中间产出）
   *   - sink                            → layer5_product_quality（产品质量）
   *   - 设备节点（排除法：非 source/sink/sample 一律设备，含行业包自定义类型如 furnace/coke-drum/fractionator）
   *                                     → layer3_process_dynamic（按 area/stage 分组）
   *   - parent_area_code/parent_stage_code 分组 → layer1_static
   *   - layer6 约束：field_dictionary.safe_range_* + constraint_type
   *
   * 【重要设计说明】
   * 本方法仅构建"结构骨架"，所有数值字段（current_value、setpoint_value、
   * actual_value、target_value 等）均为 null。这是设计意图，不是 bug！
   * 
   * 数据流向：
   *   图谱 (拓扑结构) + 任务详情 (数值数据) → build(taskDetail) → 完整六层包
   * 
   * - buildSixLayerPack()：提供拓扑骨架（null 值）
   * - build(taskDetail)：通过 field_code 关联，从任务详情填充真实数值
   * - 二者结合：形成完整的上下文包
   * 
   * 图谱为空时返回各层为空数组的合法包，不抛错。
   *
   * 【V6.0 B3】每个字段值额外携带兄弟键 `provenance`（来源/性质/采集/核验/等级/时间/变换历史），
   * 顶层附 `provenance_summary`。PRODUCTION 模式下任一字段查不到血缘来源 → 阻断式抛
   * RuntimeModeViolationError(B-03)；DEVELOPMENT/DEMO 标 Unknown 放行（既有行为不变）。
   */
  /**
   * V6.2 C2：共享的 CanonicalContextIR 编译入口。
   *
   * 用惰性 require 保持旧六层构建器与新编译器的依赖方向，C2 阶段只做内部只读双跑，
   * 不改变现有 build() 消费者的载荷形状。
   */
  compileCanonicalContext(
    input: import('./context-compiler-service').ContextCompilerInput,
  ): import('../shared/contracts/canonical-context-ir').CompiledCanonicalContext {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { contextCompilerService } = require('./context-compiler-service') as typeof import('./context-compiler-service');
    return contextCompilerService.compile(input);
  }

  /**
   * V6.2 C4：动态摘要也必须走唯一编译器；调用方不得在 renderer/LLM 侧自行拼均值、斜率或时序。
   */
  compileTemporalSummary(
    input: import('../shared/contracts/temporal-summary').TemporalSummaryInput,
  ): import('../shared/contracts/temporal-summary').TemporalSummaryResult {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { temporalSummaryService } = require('./temporal-summary-service') as typeof import('./temporal-summary-service');
    return temporalSummaryService.compile(input);
  }

  buildSixLayerPack(options: SixLayerPackOptions = {}): TaskContextPackage {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { contextRetrievalService } = require('./context-retrieval-service') as typeof import('./context-retrieval-service');
    type GNode = import('../repositories/graph-repository').GraphNode;
    type GMetric = import('../repositories/graph-repository').GraphNodeMetric;

    // ── B3 来源解析器 ───────────────────────────────────────────────────────
    const d = options.database ?? getDatabase();
    const production = getActiveMode(d) === 'PRODUCTION';
    const provByField = loadLatestProvenanceByField(d, options);
    const missingFields = new Set<string>();
    let knownSlots = 0;
    let unknownSlots = 0;
    const prov = (fieldCode: string): FieldProvenance => {
      const hit = provByField.get(fieldCode);
      if (hit) { knownSlots++; return hit; }
      missingFields.add(fieldCode);
      unknownSlots++;
      return unknownProvenance(production);
    };

    const scoped = contextRetrievalService.loadScopedGraph({
      database: options.database,
      processCode: options.processCode ?? null,
      allowConfigurationPreview: !options.processCode,
    });
    const nodes: GNode[] = scoped.nodes;
    const metricsByNode = scoped.metrics_by_node as Map<string, GMetric[]>;

    const layer2: unknown[] = [];   // 原料质量（source）
    const layer4: unknown[] = [];   // 中间产出（sample）
    const layer5: unknown[] = [];   // 产品质量（sink）

    // layer3：area_code → stage_code → 设备节点(unit)，保留工段语义
    interface UnitNode { unit_code: string; unit_name: string; unit_type: string; equipment_class_desc: string | null; is_key_unit: boolean; node_id: string; metrics: unknown[]; }
    interface StageGroup { stage_code: string; stage_name: string; units: UnitNode[]; }
    interface AreaGroup { area_code: string; area_name: string; stages: Map<string, StageGroup>; }
    const areaMap = new Map<string, AreaGroup>();
    const getArea = (code: string): AreaGroup => {
      let a = areaMap.get(code);
      if (!a) { a = { area_code: code, area_name: code, stages: new Map() }; areaMap.set(code, a); }
      return a;
    };
    const getStage = (a: AreaGroup, code: string): StageGroup => {
      let s = a.stages.get(code);
      if (!s) { s = { stage_code: code, stage_name: code, units: [] }; a.stages.set(code, s); }
      return s;
    };

    // layer1：跨全部节点（含物料口）收集区域→工段拓扑，保留完整相态层级
    const areaStageAll = new Map<string, Set<string>>();
    const recordAreaStage = (n: GNode): void => {
      const areaCode = n.parent_area_code || '未分区';
      let set = areaStageAll.get(areaCode);
      if (!set) { set = new Set(); areaStageAll.set(areaCode, set); }
      if (n.parent_stage_code) set.add(n.parent_stage_code);
    };

    // layer6：跨全部节点收集外发字段的安全区间（去重，字典优先）
    const constraintSeen = new Set<string>();
    const layer6: unknown[] = [];
    const effectiveBounds = createEffectiveBoundsResolver(d, options.processCode ?? null);
    const pushConstraint = (m: GMetric): void => {
      if (!m.is_external_send || constraintSeen.has(m.field_code)) return;
      constraintSeen.add(m.field_code);
      const def = d.prepare('SELECT safe_range_min, safe_range_max, constraint_type FROM field_dictionary WHERE field_code=?')
        .get(m.field_code) as { safe_range_min: number | null; safe_range_max: number | null; constraint_type?: string | null } | undefined;
      const min = def?.safe_range_min ?? m.safe_range_min ?? null;
      const max = def?.safe_range_max ?? m.safe_range_max ?? null;
      const item: Record<string, unknown> = {
        field_code: m.field_code,
        field_name: m.field_name,
        unit: m.unit ?? null,
        actual_value: null,
        safe_range: { min, max },
        constraint_type: def?.constraint_type || 'soft',
        provenance: prov(m.field_code),
      };
      applyEffectiveBounds(item, effectiveBounds); // V6.8 H19
      layer6.push(item);
    };

    for (const n of nodes) {
      const ms = metricsByNode.get(n.node_id) ?? [];
      for (const m of ms) pushConstraint(m);
      recordAreaStage(n);

      const nodeCode = n.node_code || n.node_id;

      if (n.node_type === 'source') {
        layer2.push({
          material_type_code: nodeCode,
          material_type_name: n.display_name,
          material_batch_code: null,
          supplier_code: null,
          is_replaceable: null,
          procurement_constraint: null,
          node_id: n.node_id,
          area_code: n.parent_area_code ?? null,
          metrics: ms.map(m => ({
            field_code: m.field_code,
            field_name: m.field_name,
            value: null,
            unit: m.unit ?? null,
            is_external_send: m.is_external_send,
            provenance: prov(m.field_code),
          })),
        });
      } else if (n.node_type === 'sink') {
        for (const m of ms) {
          layer5.push({
            field_code: m.field_code,
            field_name: m.field_name,
            current_value: null,
            target_value: null,
            actual_value: null,
            deviation_value: null,
            target_deviation_ratio: null,
            grade_result: null,
            unit: m.unit ?? null,
            node_id: n.node_id,
            node_name: n.display_name,
            provenance: prov(m.field_code),
          });
        }
      } else if (n.node_type === 'sample') {
        for (const m of ms) {
          layer4.push({
            result_code: m.field_code,
            result_name: m.field_name,
            current_value: null,
            target_value: null,
            deviation_value: null,
            target_deviation_ratio: null,
            conclusion_flag: null,
            unit: m.unit ?? null,
            node_id: n.node_id,
            node_name: n.display_name,
            provenance: prov(m.field_code),
          });
        }
      } else { // 非 source/sink/sample → 一律工艺设备/操作单元（含行业包自定义类型）
        const areaCode = n.parent_area_code || '未分区';
        const stageCode = n.parent_stage_code || '未分段';
        const stage = getStage(getArea(areaCode), stageCode);
        // P0-A1：拼入设备类目与关键属性，让大模型看到"一台 800m³ 焦炭塔"而非匿名方块
        let classDesc: string | undefined;
        if ((n as GNode & { equipment_class?: string | null; class_attrs_json?: string | null }).equipment_class) {
          const eqClass = (n as GNode & { equipment_class?: string | null }).equipment_class;
          const attrsRaw = (n as GNode & { class_attrs_json?: string | null }).class_attrs_json;
          if (attrsRaw) {
            try {
              const attrsObj = JSON.parse(attrsRaw) as Record<string, unknown>;
              const attrPairs = Object.entries(attrsObj)
                .filter(([, v]) => v !== null && v !== undefined && v !== '')
                .map(([k, v]) => `${k}=${v}`)
                .slice(0, 4)
                .join('，');
              classDesc = attrPairs ? `${eqClass}（${attrPairs}）` : eqClass!;
            } catch { classDesc = eqClass!; }
          } else {
            classDesc = eqClass!;
          }
        }
        stage.units.push({
          unit_code: nodeCode,
          unit_name: n.display_name,
          unit_type: n.node_type,
          equipment_class_desc: classDesc ?? null,
          is_key_unit: false,
          node_id: n.node_id,
          metrics: ms.map(m => ({
            field_code: m.field_code,
            field_name: m.field_name,
            setpoint_value: null,
            actual_value: null,
            average_value: null,
            max_value: null,
            min_value: null,
            fluctuation_value: null,
            setpoint_deviation_ratio: null,
            unit: m.unit ?? null,
            is_external_send: m.is_external_send,
            provenance: prov(m.field_code),
          })),
        });
      }
    }

    const layer3 = Array.from(areaMap.values()).map(a => ({
      area_code: a.area_code,
      area_name: a.area_name,
      stages: Array.from(a.stages.values()).map(s => ({
        stage_code: s.stage_code,
        stage_name: s.stage_name,
        units: s.units,
      })),
    }));

    const layer1 = Array.from(areaStageAll.entries()).map(([areaCode, stageSet]) => ({
      area_code: areaCode,
      area_name: areaCode,
      stage_codes: Array.from(stageSet),
      constraint_summary: null,
      expert_note: null,
    }));

    // ── B3 来源门：生产模式缺来源 = 阻断式（研发/演示模式标 Unknown 放行）────────
    const missingList = Array.from(missingFields).sort();
    if (production && missingList.length > 0) {
      auditProvenanceBlocked(d, missingList);
      const preview = missingList.slice(0, 8).join('、');
      throw new RuntimeModeViolationError('PRODUCTION', 'B-03',
        `生产模式下六层上下文包禁止使用无来源数据：${missingList.length} 个字段查不到数据血缘（${preview}${missingList.length > 8 ? ' 等' : ''}）；请先补录来源或切换到开发模式`);
    }

    const pack: TaskContextPackage = {
      task_summary: {
        task_code: '',
        task_name: '',
        task_type: '',
        target_summary: '',
        constraint_summary: null,
        confidentiality_level: 'normal',
        plant_code: null,
      },
      layer1_static: layer1,
      layer2_raw_material: layer2,
      layer3_process_dynamic: layer3,
      layer4_intermediate: layer4,
      layer5_product_quality: layer5,
      layer6_constraint_boundary: layer6,
      events: [],
      data_quality: { overall_score: 1.0, flags: [] },
      lag_config: this.buildLagConfig(new Set([
        ...constraintSeen,
      ])),
      semantic_summary: [],
      causal_topology: this.buildCausalTopology(null),
    };

    // 顶层旁路块（不进任何 layer，ML 只读 layerN，故不影响 predict 载荷形状）
    (pack as unknown as Record<string, unknown>).provenance_summary = {
      runtime_mode: getActiveMode(d),
      total_slots: knownSlots + unknownSlots,
      with_provenance: knownSlots,
      unknown_slots: unknownSlots,
      unknown_fields: missingList,
      blocked: false,
    };

    return pack;
  }
}

export const taskContextBuilder = new TaskContextBuilder();
