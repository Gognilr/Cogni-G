/**
 * V6.5 唯一合成数据生成服务。
 *
 * CLI 只负责参数和生命周期；所有数据库写入集中在本服务，并通过已有的
 * historian-import-service、task-repository、closed-loop-service 等服务/仓储完成。
 * 这里的“synthetic”是数据来源声明，不是生产证据；运行模式门由调用方和本服务
 * 双重执行，PRODUCTION 永远拒绝。
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { generate } from '../data-factory/generate';
import { getDatabase } from '../../main/database';
import { assertDemoSeedAllowed, getActiveMode } from '../../services/runtime-mode-service';
import { historianImportService } from '../../services/historian-import-service';
import type { FieldWindowStats, SteadyWindow } from '../../services/historian-import-service';
import { createProcessHistorianReader } from '../../services/authorized-historian-reader';
import { removeReceiptContribution } from '../../services/historian-raw-layer';
import { initializeSeedData } from '../../services/seed-data';
import { taskRepository } from '../../repositories/task-repository';
import { recommendationRepository } from '../../repositories/recommendation-repository';
import { computeAutomaticMappingHeaderFingerprint } from '../../services/automatic-mapping-decision-service';
import { userRepository } from '../../repositories/user-repository';
import { accessScopeRepository } from '../../repositories/access-scope-repository';
import { graphRepository } from '../../repositories/graph-repository';
import { processRepository } from '../../repositories/process-repository';
import { cycleRepository } from '../../repositories/cycle-repository';
import { settingsRepository } from '../../repositories/settings-repository';
import { MappingRevisionRepository } from '../../repositories/mapping-revision-repository';
import { DistillationCorpusRepository, distillationCorpusRepository } from '../../repositories/distillation-corpus-repository';
import { closedLoopService } from '../../services/closed-loop-service';
import { experienceDraftService } from '../../services/experience-draft-service';
import { recommendationDecisionWorkflowService } from '../../services/recommendation-decision-workflow-service';
import { productionEvidenceGateService } from '../../services/production-evidence-gate-service';
import { autopublishEvidenceSnapshot } from '../../services/evidence-snapshot-autopublish';
import { persistTaskEvidenceWindow } from '../../services/task-evidence-window';
import { recordConsumption } from '../../services/data-provenance-service';
import { governanceService } from '../../services/governance-service';
import { productionBatchAccessService } from '../../services/production-batch-access-service';
import { batchLineageService } from '../../services/batch-lineage-service';
import { resolveQualityEvents } from '../../services/data-quality-event-service';
import { attachRecommendationEvidence } from '../../services/recommendation-evidence-service';
import { recommendationActionService, resolveAuthoritativeCurrentValue, type CurrentValue } from '../../services/recommendation-action-service';
import { industrialSemanticService } from '../../services/industrial-semantic-service';
import { SourceProfileService, type SourceProfileAuditEvent } from '../../services/source-profile-service';
import { auditRepository } from '../../repositories/audit-repository';
import { modelQualificationService, type QualificationGate } from '../../services/model-qualification-service';
import { recordTrainingSnapshot } from '../../services/ml-lineage-invalidation-service';
import { biasCorrectionService } from '../../services/bias-correction-service';
import { predictionObservationService } from '../../services/prediction-observation-service';
import { batchEconomicAccountingService } from '../../services/batch-economic-accounting-service';
import { economicCalcService } from '../../services/economic-calc-service';
import { isEconomicsEnabled } from '../../shared/economics-flag';
import { productionDimensionsOf } from '../../services/capability-gate-contract';
import { BUILTIN_DEMO_PACK_ID } from '../../shared/demo-provenance';
import { getArchiveDatabase } from '../../main/database';
import { hashArgon2idPassword } from '../../main/auth-password';
import { ingestObservations } from '../../services/observation-ingestion-service';
import { assessQuality, loadFieldMeta, persistAssessment } from '../../services/data-quality-gate-service';
import {
  ActionDirection, ActionTargetType, ConfidenceLevel, ExpertDecisionStatus, GoalType,
  PriorityLevel, RecommendationType, RiskLevel, TaskSource, TaskStatus, TaskType,
  ConfidentialityLevel,
} from '../../shared/enums';
import type { SeedFactoryOptions, SeedFactoryPlan, SeedFactoryReport } from './types';

const PROCESS_CODE = 'needle_coke';

/** Seed generation is a server-side synthetic-data workflow. It uses an explicit
 * process-bound display reader so its own demo receipts remain visible without
 * inventing an interactive actor or treating demo data as training evidence. */
function readSeedHistorianPoints(
  db: ReturnType<typeof getDatabase>,
  options: { start?: string; end?: string; fieldCode?: string } = {},
) {
  const reader = createProcessHistorianReader(db, { processCode: PROCESS_CODE, purpose: 'display' });
  const points: ReturnType<typeof reader.readProcessWindow>['points'][number][] = [];
  let cursor: string | undefined;
  do {
    const request = { ...options, pageSize: 10_000, ...(cursor ? { cursor } : {}) };
    const page = options.fieldCode
      ? reader.readFieldSeries({ ...request, fieldCode: options.fieldCode })
      : reader.readProcessWindow(request);
    points.push(...page.points);
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return points;
}
/**
 * 机器键：批号/血缘 id 前缀、LIKE 模式、JSON 标记、快照编号用它。**不上屏**。
 * 它的形态（全大写下划线）本来就是给机器看的，改成中文反而会污染 id。
 */
const MARKER = 'V65_SYNTHETIC_DEMO';
/**
 * V6.7 H2：人读的「谁做的」列一律用它——operator_name / created_by_name /
 * approved_by_name / owner_expert_name / feedback_user / locked_by / verified_by 等。
 *
 * 起因：2026-09-12 实机普查发现 63 个「表.列」/ 95284 行把 `V65_SYNTHETIC_DEMO`
 * 写进了人会读的位置，其中 `audit_logs.operator_name` 一列就 6680 行——审计中心
 * 「操作人」整列显示的都是这个内部标记。演示数据本身没错，错在**内部标记跑到了
 * 人读的位置**；区分演示/真实的职责由 `data_origin` 血缘列承担（V6.7 E1 已接入 UI 角标）。
 *
 * 凡是这批列**同时被当 WHERE 键**用的（imported_by / feedback_user / owner_expert_name
 * / created_by），写入端与查询端必须一起改、共用同一个常量——本文件内已逐处对齐。
 */
const DEMO_ACTOR = '演示种子账号';
/** 人读的说明/备注前缀（描述、备注、账套名等），同样不该带内部标记。 */
const DEMO_NOTE = '演示数据';
const PACK_ID = 'v65-needle-coke-3y';
const DATA_ORIGIN = 'SYNTHETIC_DEMO';
export const SEED_DEMO_USERNAME = 'v65_seed_admin';
export const SEED_DEMO_PASSWORD = 'V65SeedAdmin@2026!';
const DEFAULT_SPAN_DAYS = 1095;
const HALF_DAY_MS = 12 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const TIMELINE_START_MS = Date.parse('2023-09-01T00:00:00Z');
const TAG_TO_FIELD: Record<string, string> = {
  'TIC-1101': 'h101_outlet_temp',
  'TIC-2201': 'calcination_temp',
  'PIC-1301': 'dc101_top_pressure',
  'TIC-1401': 'c101_top_temp',
};
const R24_QUALITY_DEFECTS = [
  {
    type: 'clock_skew',
    note: 'V6.5 R24：短时钟偏移，验证时间一致性评分不是恒满分',
    target: { tag: 'TIC-1101' },
    window: { from_day: 200.25, to_day: 200.5 },
    params: { skew_minutes: 7 },
  },
  {
    type: 'export_gap',
    note: 'V6.5 R24：短导出断段，验证完整性评分不是恒满分',
    target: { tag: 'TIC-1401' },
    window: { from_day: 400.25, to_day: 400.5 },
  },
  {
    type: 'drift',
    note: 'V6.5 R24：短时越限漂移，验证范围评分和 D 级阻断真实落地',
    target: { tag: 'TIC-2201' },
    window: { from_day: 700.25, to_day: 700.375 },
    params: { slope_per_hour: 120 },
  },
] as const;
const TARGET_FIELDS = [
  'prod_needle_coke_cte',
  'prod_needle_coke_sulfur',
  'prod_needle_coke_true_density',
  'prod_needle_coke_crystallite_size',
];
/** 从任一切片取回 CSV 表头（各切片共用同一行表头）；剥 BOM，供强指纹计算使用。 */
function parseSliceHeaders(slices: CsvSlice[]): string[] {
  const first = slices[0];
  if (!first) throw new Error('R30 无法取得 CSV 表头：切片为空');
  const headerLine = String(first.content).replace(/^﻿/, '').split(/\r?\n/)[0] || '';
  const headers = headerLine.split(',').map(cell => cell.trim()).filter(Boolean);
  if (headers.length === 0) throw new Error('R30 CSV 表头为空，无法计算强指纹');
  return headers;
}

/** 合成 Historian 的位号→字段映射；来源画像发布与导入映射共用同一份事实。 */
const HISTORIAN_TAG_MAPPINGS: Array<[string, string]> = [
  ['TIC-1101', 'h101_outlet_temp'], ['TIC-2201', 'calcination_temp'],
  ['PIC-1301', 'dc101_top_pressure'], ['TIC-1401', 'c101_top_temp'],
  ['LAB-NC-CTE', 'prod_needle_coke_cte'], ['LAB-NC-S', 'prod_needle_coke_sulfur'],
  ['LAB-NC-TD', 'prod_needle_coke_true_density'], ['LAB-NC-LC', 'prod_needle_coke_crystallite_size'],
];
const SUGGESTION_TARGETS: Record<string, string> = {
  h101_outlet_temp: '加热炉出口温度',
  calcination_temp: '煅烧温度',
  dc101_top_pressure: '直流塔顶压力',
  c101_top_temp: 'C101 顶部温度',
};
const MODEL_SCHEMA_VERSION = 'v65-needle-coke-2.0.0';
const READINESS_CAPABILITIES = [
  'ml_train', 'mechanism', 'clustering', 'dag',
  'trust_score', 'sop_envelope', 'model_qualification', 'corpus_export',
] as const;

function collectSeedFactoryGarbage(): void {
  const gc = (globalThis as { gc?: () => void }).gc;
  if (typeof gc === 'function') gc();
}
const SEMANTIC_FIELDS = [
  'rm_fuel_gas_heat_value', 'prod_needle_coke_cte',
  'prod_needle_coke_crystallite_size', 'prod_light_hc_distillation',
] as const;
/**
 * R37：`CALLING_MODEL` 是"调用模型期间"的瞬时态，只在一次真实 predict() 调用的
 * 几秒钟内存在。任何把它铺进静态语料的写法，都会在**下一次应用启动**被
 * `src/main/bootstrap.ts` 的 `runCallingModelWatchdog()` 判定为僵死任务并全量
 * 回拨 `analysis_failed`——这是看门狗的正确产品行为（瞬时态超时回拨），不是缺陷。
 * 实测：本机与打包安装包首启均把铺进去的 38 条 `calling_model` 回拨掉，状态全谱
 * 覆盖在第一次启动后即失效。
 *
 * 不能反过来用"未超时的 updated_at"糊弄看门狗：那等于把语料时间线钉在构建时刻，
 * 与 R25 统一的历史业务时间冲突。正确做法是承认 `calling_model` 不可静态覆盖，
 * 把状态全谱的口径收窄到"能在静态语料里稳定存在"的 11 态——不含 `calling_model`，
 * 也不含 `archived`（`archived` 由旧任务批量走另一条路径产生，不在本轮循环内）。
 * `AWAITING_OFFLINE_RESULT` 予以保留：核对过 `bootstrap.ts` 全文，没有任何启动期
 * 逻辑会改写该状态，它是真实的"等待离线结果"稳定态，可以无限期停留。
 *
 * 改动本数组时同步维护 `test/v65-s3-timeline.js` 里 `stateRows.length` 的断言值
 * 和 `test/v65-r37-transient-state.js` 的反例门。
 */
const LIFECYCLE_STATES: TaskStatus[] = [
  TaskStatus.DRAFT,
  TaskStatus.READY_FOR_REVIEW,
  TaskStatus.AWAITING_OFFLINE_RESULT,
  TaskStatus.ANALYSIS_FAILED,
  TaskStatus.RESULT_GENERATED,
  TaskStatus.AWAITING_EXPERT_DECISION,
  TaskStatus.DECISION_FINALIZED,
  TaskStatus.AWAITING_FEEDBACK,
  TaskStatus.FEEDBACK_COMPLETED,
  TaskStatus.REVIEWING,
  TaskStatus.REVIEW_COMPLETED,
];

interface ScenarioJson {
  dataset_id?: string;
  dataset_version?: string;
  seed?: number;
  calendar?: { sample_interval_min?: number; [key: string]: unknown };
  epoch?: string;
  span_days?: number;
  pack?: string;
  dcs?: { tags?: Array<{ tag: string; field_code: string }> };
  extends?: string;
  [key: string]: unknown;
}

interface CsvSlice {
  name: string;
  content: string;
  timeFrom: string;
  timeTo: string;
  rowCount: number;
}

interface ImportedWindow {
  importBatchId: number;
  windowId: number;
  start: string;
  end: string;
}

interface BatchRef {
  id: string;
  batchNo: string;
  start: string;
  end: string;
  grade: 'A' | 'B' | 'C';
  windowId: number;
  importBatchId: number;
}

interface QualityFixture {
  defect: string;
  fieldCode: string;
  fromDay: number;
  toDay: number;
}

interface SeedUsers {
  adminId: number;
  validatorId: number;
  engineerId: number;
  operatorId: number;
  qualityId: number;
}

interface SeedActor {
  userId: number;
  name: string;
  /** R28：决策链上允许管理员升级复核，故角色不再固定为 operator。 */
  role: 'operator' | 'admin';
}

const SHIFT_CODES = ['A', 'B', 'C', 'D'];

function seedOperators(users: SeedUsers): SeedActor[] {
  return [users.validatorId, users.engineerId, users.operatorId, users.qualityId].map(userId => {
    const user = userRepository.findById(userId);
    if (!user || user.role !== 'operator' || !user.is_active) {
      throw new Error(`R22 合成操作者账号不可用：${userId}`);
    }
    return { userId, name: user.display_name, role: 'operator' as const };
  });
}

/**
 * R28：班次与操作者必须是两个**互相独立**的维度。
 *
 * 上一版 `seedShift` 和 `seedActorAt` 都从 `seedTimeBand()` 派生并对 4 取模，于是
 * `operator_name` / `creator_user_id` 完全由 `shift_code` 决定——A 班永远是同一个人。
 * 表面上"四班次四操作者"都达标了，实际只有一个自由度，与 R19「方向 = f(目标)」同款。
 * 退化扫描器的函数依赖检查把它当场报了出来。
 *
 * 现在班次按任务序轮转（相邻批次换班），操作者按四个批次一轮换班组，两者周期不同，
 * 任一班次上都会出现全部四名操作者。
 */
function seedShift(index: number, _total: number): string {
  return SHIFT_CODES[index % SHIFT_CODES.length];
}

/**
 * R28（第二次收紧）：四个角色不能只差一个 offset。
 *
 * 上一版四个角色都取 `floor(index/4) + offset`，周期完全相同，于是
 * `operator_name → creator_user_id → responsible_user_id → executor_user_id`
 * 互为函数——四个"人"维度实际仍只有一个自由度，退化扫描的函数依赖检查照样报。
 * 现在每个角色用**互不相同的轮换周期**（3/4/5/7），任一角色上都会出现全部四个人。
 */
const ROLE_CYCLES = [4, 3, 5, 7];

function seedActorAt(actors: SeedActor[], index: number, _total: number, offset = 0): SeedActor {
  const cycle = ROLE_CYCLES[offset % ROLE_CYCLES.length];
  return actors[(Math.floor(index / cycle) + offset) % actors.length];
}

/**
 * 三年合成窗口的时间上限由生成日决定：请求的 1095 天是最大历史窗口，
 * 不能把尚未发生的日期写进交付库。保留 2023-09 起点可维持 36 个自然月；
 * +1 是因为数据工厂的 span_days 表示覆盖的日历天数，最后一个半日切片仍
 * 属于生成日。若机器日期尚未能支撑 R16 的最低 1080 天，直接 fail-closed。
 */
function effectiveSpanDays(requestedSpanDays: number): number {
  if (requestedSpanDays < 1000) return requestedSpanDays;
  const now = new Date();
  const currentDayStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const elapsedDays = Math.floor((currentDayStart - TIMELINE_START_MS) / DAY_MS) + 1;
  const effective = Math.min(requestedSpanDays, elapsedDays);
  if (effective < 1080) {
    throw new Error(`V6.5 三年窗口距生成日不足 1080 天，拒绝生成未来数据：${effective}`);
  }
  return effective;
}

function suggestionTargetForFeedback(index: number): { code: string; name: string } {
  // C 类任务在两个真实温度字段之间交错：两组都由完整闭环产生 4/5 驳回，
  // 让 increase/decrease 两个方向各自自然进入同一个驳回聚合门；A/B 类
  // 继续交错使用另外三个真实位号，避免用 R13 锚点或固定单一 target 凑门。
  const code = index % 3 === 2
    ? (Math.floor(index / 3) % 2 === 0 ? 'h101_outlet_temp' : 'calcination_temp')
    : index % 3 === 0
      ? (index % 2 === 0 ? 'calcination_temp' : 'dc101_top_pressure')
      : (index % 2 === 0 ? 'dc101_top_pressure' : 'c101_top_temp');
  return { code, name: SUGGESTION_TARGETS[code] };
}

const SUGGESTION_PRIORITIES = ['high', 'medium', 'low'] as const;

/**
 * R28：建议的目标类别与文案必须跟着控制量走。此前 909 条建议的 `goal_type` /
 * `goal_text` / `constraint_notes` 三列全库恒定——"想解决什么问题"在三年语料里
 * 没有第二个取值。这里按各控制量的真实工艺意图分派。
 */
function suggestionGoalForTarget(code: string): { goalType: string; goalText: string; constraintNote: string } {
  switch (code) {
    case 'calcination_temp':
      return { goalType: 'quality', goalText: '提高针状焦真密度与结晶度',
        constraintNote: '煅烧温度受耐火材料上限与热应力约束' };
    case 'dc101_top_pressure':
      return { goalType: 'yield', goalText: '提高焦炭塔收率并抑制夹带',
        constraintNote: '塔顶压力受安全阀整定值与下游负荷约束' };
    case 'c101_top_temp':
      return { goalType: 'energy', goalText: '降低分馏塔顶回流能耗',
        constraintNote: '塔顶温度受轻组分夹带与冷却水温约束' };
    default:
      return { goalType: 'quality', goalText: '稳定成品质量并抑制 CTE 波动',
        constraintNote: '加热炉出口温度受管壁温度与结焦速率约束' };
  }
}

/**
 * R34（种子侧落地）：`createFeedbackForTask` 此前用一个按目标字段硬编码方向的
 * `suggestionDirectionForTarget()`（h101 恒 DECREASE，其余恒 INCREASE），跟"提出
 * 时刻的当前值"完全无关——产品侧上一轮做动作包时，同样的硬编码套路已经被
 * `RecommendationActionError: 目标值与调整方向冲突` 当场拦下过一次（见
 * `buildSeedActionPackages` 的注释）。这批语料只是因为直接 `INSERT INTO
 * recommendations` 绕过了 `recommendationRepository.saveRecommendations()` 里
 * R34 新增的 `DIRECTION_CONFLICT_VS_CURRENT_VALUE` 校验，才从来没被拦下过。
 *
 * 方向现在必须由"当前值相对建议区间中点的位置"推导，与产品侧校验
 * `(min+max)/2 > current → increase`、`< current → decrease` 逐位对应：
 * 中点在当前值右侧就是升高，左侧就是降低，相等时用 hold（该状态本就不受
 * 产品侧方向校验约束）。
 */
function directionFromCurrentValue(current: number, mid: number): ActionDirection {
  if (current < mid) return ActionDirection.INCREASE;
  if (current > mid) return ActionDirection.DECREASE;
  return ActionDirection.HOLD;
}

/**
 * R34（种子侧落地）：当前值仍然只走 `resolveAuthoritativeCurrentValue()` 这一个
 * 口径，不另写第二套查询。但 `createFeedbackForTask` 覆盖的闭环任务不像 R23 的
 * 36 个证据链任务那样预先经过 `fillTaskFromWindowStats()` 落表——六层任务值表
 * 在生成这条建议之前对它们是空的，直接查会如实返回 null。
 *
 * 所以查不到时，用该任务所在批次窗口内的 historian 实测均值，走 R23 已验证过的
 * 唯一合法落表入口 `historianImportService.fillTaskFromWindowStats()` 把事实写进
 * `task_process_metric_values`，再调用同一个函数取值——落表口径和取值口径都只有
 * 一份，不产生第三套逻辑。窗口内没有该字段的 historian 实测时如实返回 null，
 * 调用方必须按"无法解析当前值"处理，不得编造。
 */
function resolveOrBackfillTaskCurrentValue(
  db: ReturnType<typeof getDatabase>, taskId: number, fieldCode: string,
  batch: BatchRef, windowStart: string, windowEnd: string, shortDemo = false,
): CurrentValue | null {
  const direct = resolveAuthoritativeCurrentValue(db, taskId, fieldCode);
  if (direct) {
    if (shortDemo) throw new Error('短包要求新任务的原始合成窗口，不沿用现存任务值');
    return direct;
  }
  const points = readSeedHistorianPoints(db, { fieldCode, start: windowStart, end: windowEnd });
  if (shortDemo && points.some(point => !point.sources.length ||
      point.sources.some(source => source.receiptId !== batch.importBatchId))) {
    throw new Error('短包控制量包含未归属本次回执的读数');
  }
  const stat = points.reduce((sum, point) => ({
    n: sum.n + 1, mean: sum.mean + point.value, mean_sq: sum.mean_sq + point.value * point.value,
  }), { n: 0, mean: 0, mean_sq: 0 });
  if (!stat || Number(stat.n) === 0 || stat.mean == null) return null;
  const mean = stat.mean / stat.n;
  const variance = Math.max(0, stat.mean_sq / stat.n - mean * mean);
  const win: SteadyWindow = {
    window_id: -1, batch_id: null, win_start: windowStart, win_end: windowEnd,
    stats_json: '{}', status: 'confirmed', task_id: taskId, created_at: windowStart, process_code: PROCESS_CODE,
  };
  historianImportService.fillTaskFromWindowStats(
    taskId, { [fieldCode]: { mean, std: Math.sqrt(variance), slope: 0, n: stat.n } }, win,
    { productionBatchId: batch.id, upstreamImportBatchIds: [batch.importBatchId], performedBy: DEMO_ACTOR,
      ...(shortDemo ? { upstreamImportBatchIdsByField: { [fieldCode]: [batch.importBatchId] } } : {}) },
  );
  return resolveAuthoritativeCurrentValue(db, taskId, fieldCode);
}

/**
 * R41：把一个任务里**业务码重复**的设备区/工段/装置层级合并成一份。
 *
 * 只有在同一个任务上调用了多次 `historianImportService.fillTaskFromWindowStats()` 时
 * 才会出现重复——该函数每次调用都无条件新建 area/stage/unit，没有复用既有层级的入口，
 * 而它是窗统计落任务值表的唯一合法路径（不能绕开它自己写值行）。合并按业务码进行：
 * area 按 `area_code`、stage 按 `(所属 area, stage_code)`、unit 按 `(所属 stage, unit_code)`，
 * 每组保留 id 最小的一行，其余行的四个引用列改指存活行后删除。值行一条不动。
 * 最后按 id 顺序重排三个 `*_index`，避免两次调用都从 0 开始导致序号重复。
 */
function mergeDuplicateTaskStructure(db: ReturnType<typeof getDatabase>, taskId: number): void {
  const mergeOne = (
    table: string,
    keyExpr: string,
    repoint: Array<{ table: string; column: string }>,
  ): void => {
    const rows = db.prepare(`SELECT id, ${keyExpr} AS merge_key FROM ${table} WHERE task_id=? ORDER BY id`)
      .all(taskId) as Array<{ id: number; merge_key: string }>;
    const survivor = new Map<string, number>();
    for (const row of rows) {
      const kept = survivor.get(row.merge_key);
      if (kept === undefined) { survivor.set(row.merge_key, row.id); continue; }
      for (const ref of repoint) {
        db.prepare(`UPDATE ${ref.table} SET ${ref.column}=? WHERE task_id=? AND ${ref.column}=?`).run(kept, taskId, row.id);
      }
      db.prepare(`DELETE FROM ${table} WHERE id=?`).run(row.id);
    }
  };
  const renumber = (table: string, column: string): void => {
    const ids = (db.prepare(`SELECT id FROM ${table} WHERE task_id=? ORDER BY id`).all(taskId) as Array<{ id: number }>)
      .map(row => row.id);
    ids.forEach((id, index) => db.prepare(`UPDATE ${table} SET ${column}=? WHERE id=?`).run(index, id));
  };
  // 顺序不可换：先并 area，stage 的分组键才是合并后的 area。
  mergeOne('task_device_areas', 'area_code', [
    { table: 'task_process_stages', column: 'task_device_area_id' },
  ]);
  mergeOne('task_process_stages', "task_device_area_id || '::' || stage_code", [
    { table: 'task_process_units', column: 'task_process_stage_id' },
    { table: 'task_process_metric_values', column: 'task_process_stage_id' },
    { table: 'task_stage_result_values', column: 'task_process_stage_id' },
  ]);
  mergeOne('task_process_units', "task_process_stage_id || '::' || unit_code", [
    { table: 'task_process_metric_values', column: 'task_process_unit_id' },
  ]);
  renumber('task_device_areas', 'area_index');
  renumber('task_process_stages', 'stage_index');
  renumber('task_process_units', 'unit_index');
}

/**
 * R27：一条建议的「单位 + 建议范围 + 执行值」是同一行里绑定的三元组，必须整组
 * 跟着 `action_target_code` 走。
 *
 * 起因是 R19 只把目标字段铺开、这三个参数仍写死为温度的 `498, 502, '℃'`，于是
 * 200 条 `dc101_top_pressure`（字典单位 MPa、historian 实测 0.141~0.275）的建议
 * 显示「升高到 498~502 ℃」，并把 500 记成已执行值。
 *
 * 单位取字段语义权威表；量程优先取字典声明的 normal_range，未声明时由该字段的
 * historian 实测分布推导（均值 ± 0.5σ）。**两者都没有就抛错**——量程宁可缺，
 * 不可凭空造。
 */
interface SuggestionEnvelope {
  unit: string;
  rangeMin: number;
  rangeMax: number;
  /** 执行值在 [rangeMin, rangeMax] 内按建议序号确定性取点，保持可复算。 */
  executionAt(step: number): number;
}

const suggestionEnvelopeCache = new Map<string, SuggestionEnvelope>();

/** 按量级选小数位：0.2 MPa 取 3 位，500 ℃ 取 0 位，避免把压力四舍五入成 0。 */
function precisionForMagnitude(magnitude: number): number {
  if (!Number.isFinite(magnitude) || magnitude <= 0) return 3;
  if (magnitude >= 100) return 0;
  if (magnitude >= 10) return 1;
  if (magnitude >= 1) return 2;
  return 3;
}

// 短包也走同一决策服务；在生成建议之前取真实量程、原步限及硬边界的交集。
// 从不扩大字典范围、修改测量值或裁剪已批准的结果。无法产生有效建议就停止。
function shortDemoEnvelope(db: ReturnType<typeof getDatabase>, code: string, current: CurrentValue,
  original: SuggestionEnvelope): SuggestionEnvelope {
  const field = db.prepare(`SELECT max_step_change,safe_range_min,safe_range_max,unit FROM field_dictionary
    WHERE field_code=? AND process_code=?`).get(code, PROCESS_CODE) as
    { max_step_change: number|null; safe_range_min: number|null; safe_range_max: number|null; unit: string|null }|undefined;
  const hard = db.prepare('SELECT min_value,max_value,unit FROM industrial_limits WHERE enabled=1 AND param_code=?')
    .get(code) as { min_value: number|null; max_value: number|null; unit: string|null }|undefined;
  const step = field?.max_step_change;
  if (!field || step == null || !Number.isFinite(step) || step < 0 || !Number.isFinite(current.value)
      || field.unit !== current.unit || field.unit !== original.unit || (hard && hard.unit !== field.unit)) {
    throw new Error('合成建议缺少同单位控制量或步限：' + code);
  }
  // 向内留出一次浮点运算误差，避免恰在步限上时减法越界。
  const span = Math.max(0, step - 2 * Number.EPSILON * (Math.abs(current.value) + step));
  const min = Math.max(original.rangeMin, current.value - span, field.safe_range_min ?? -Infinity, hard?.min_value ?? -Infinity);
  const max = Math.min(original.rangeMax, current.value + span, field.safe_range_max ?? Infinity, hard?.max_value ?? Infinity);
  if (!Number.isFinite(min) || !Number.isFinite(max) || min > max) throw new Error('合成建议无可行区间：' + code);
  return { unit: original.unit, rangeMin: min, rangeMax: max,
    executionAt(j: number) { return min + (max - min) * ((j % 5) + 1) / 6; } };
}

function resolveSuggestionEnvelope(code: string): SuggestionEnvelope {
  const cached = suggestionEnvelopeCache.get(code);
  if (cached) return cached;
  const db = getDatabase();
  const field = db.prepare(
    'SELECT unit,normal_range_min,normal_range_max FROM field_dictionary WHERE field_code=?',
  ).get(code) as { unit: string | null; normal_range_min: number | null; normal_range_max: number | null } | undefined;
  if (!field || !field.unit) {
    throw new Error(`R27 建议目标 ${code} 在 field_dictionary 中没有单位，拒绝用硬编码单位落库`);
  }

  let rangeMin = field.normal_range_min;
  let rangeMax = field.normal_range_max;
  if (rangeMin == null || rangeMax == null || !(rangeMax > rangeMin)) {
    const points = readSeedHistorianPoints(db, { fieldCode: code });
    const stats = points.reduce((sum, point) => ({
      n: sum.n + 1, mean: sum.mean + point.value, mean_sq: sum.mean_sq + point.value * point.value,
    }), { n: 0, mean: 0, mean_sq: 0 });
    if (!stats || Number(stats.n) < 2 || stats.mean == null || stats.mean_sq == null) {
      throw new Error(`R27 建议目标 ${code} 既无字典量程也无 historian 实测分布，拒绝编造建议范围`);
    }
    const mean = stats.mean / stats.n;
    const sigma = Math.sqrt(Math.max(0, stats.mean_sq / stats.n - mean * mean));
    // σ 为 0（恒定量）时退到均值的 1%，仍是由实测导出而非凭空取值。
    const halfWidth = sigma > 0 ? sigma * 0.5 : Math.abs(mean) * 0.01;
    rangeMin = mean - halfWidth;
    rangeMax = mean + halfWidth;
  }

  const precision = precisionForMagnitude(Math.max(Math.abs(rangeMin), Math.abs(rangeMax)));
  const round = (value: number): number => Number(value.toFixed(precision));
  const min = round(rangeMin);
  const max = round(rangeMax);
  const envelope: SuggestionEnvelope = {
    unit: field.unit,
    rangeMin: min,
    rangeMax: max,
    executionAt: (step: number) => {
      // 在区间内均匀取 5 个确定性点位，保证执行值始终落在建议范围内。
      const ratio = max > min ? ((step % 5) + 1) / 6 : 0;
      return round(min + (max - min) * ratio);
    },
  };
  suggestionEnvelopeCache.set(code, envelope);
  return envelope;
}

/** 标准正态双侧尾概率 2(1 − Φ(|z|))；Φ 用 Abramowitz–Stegun 7.1.26 的 erf 近似。 */
function twoSidedPValue(z: number): number {
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const erf = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return Math.min(1, Math.max(0, 1 - erf));
}

function sha256(value: string | Buffer): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function numberArg(value: unknown, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function iso(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19);
}

function stableId(prefix: string, n: number): string {
  return `${prefix}-${String(n).padStart(6, '0')}`;
}

function readJson(filePath: string): ScenarioJson {
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as ScenarioJson;
  if (!raw.extends) return raw;
  const basePath = path.resolve(path.dirname(filePath), raw.extends);
  const base = readJson(basePath);
  return { ...base, ...raw, extends: undefined };
}

function resolveScenario(input: string): string {
  const named = input === 'needle-coke' ? 'needle-coke-3y' : input;
  if (fs.existsSync(named)) return path.resolve(named);
  const candidates = [
    path.resolve(process.cwd(), 'src', 'tools', 'data-factory', 'scenarios', `${named}.json`),
    path.resolve(__dirname, '..', 'data-factory', 'scenarios', `${named}.json`),
  ];
  const hit = candidates.find(candidate => fs.existsSync(candidate));
  if (!hit) throw new Error(`找不到场景文件：${input}`);
  return hit;
}

function materializeScenario(inputPath: string, spanDays: number, seed: number): { filePath: string; scenario: ScenarioJson; tempDir: string } {
  const source = readJson(inputPath);
  const scenario = { ...source };
  scenario.seed = seed;
  scenario.span_days = spanDays;
  // The built-in 30-minute demo produced only four points per 2 h window.
  // Materialize denser synthetic input; leave the source data and real detector untouched.
  const bundledNeedleCoke = [
    path.resolve(process.cwd(), 'src', 'tools', 'data-factory', 'scenarios', 'needle-coke-3y.json'),
    path.resolve(__dirname, '..', 'data-factory', 'scenarios', 'needle-coke-3y.json'),
  ];
  if (source.calendar?.sample_interval_min === 30 && bundledNeedleCoke.includes(path.resolve(inputPath))) {
    scenario.calendar = { ...source.calendar, sample_interval_min: 15 };
  }
  // V6.5 合成时序保留煅烧温度的小数分辨率，避免把真实量化缺陷带入
  // H1 质量门；旧 data-factory 场景文件本身不改，旧数据集哈希不受影响。
  scenario.field_precision = { ...(source.field_precision || {}), calcination_temp: 0.5 };
  // R24 是三年合成交付库的质量方差覆盖，不改动 data-factory registry 中已经钉版的
  // 原始 needle-coke-3y 数据集；覆盖仍通过同一 pipeline.injectDefects 生成并进入
  // historianImportService，因而不是 seed-factory 直接伪造质量列。
  if (spanDays >= 1000) {
    const existing = Array.isArray(source.defects) ? source.defects : [];
    scenario.defects = [...existing, ...R24_QUALITY_DEFECTS];
  }
  if (spanDays >= 1000) {
    scenario.dataset_id = 'needle-coke-3y';
    scenario.dataset_version = '2.0.0';
  }
  if (typeof scenario.pack === 'string') {
    scenario.pack = path.resolve(path.dirname(inputPath), scenario.pack);
  }
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-v65-seed-scenario-'));
  const filePath = path.join(tempDir, `${scenario.dataset_id || 'needle-coke'}.json`);
  fs.writeFileSync(filePath, JSON.stringify(scenario, null, 2), 'utf8');
  return { filePath, scenario, tempDir };
}

function scenarioTagMap(scenario: ScenarioJson): Record<string, string> {
  const configured = scenario.dcs?.tags || [];
  const map: Record<string, string> = { ...TAG_TO_FIELD };
  for (const tag of configured) {
    if (tag && typeof tag.tag === 'string' && typeof tag.field_code === 'string') map[tag.tag] = tag.field_code;
  }
  return map;
}

function parseDcsSlices(csv: string, spanDays: number): CsvSlice[] {
  const text = csv.charCodeAt(0) === 0xFEFF ? csv.slice(1) : csv;
  const lines = text.split(/\r\n|\n|\r/).filter(line => line.length > 0);
  if (lines.length < 2) throw new Error('数据工厂没有生成 DCS 宽表数据');
  const header = lines[0];
  const rows = lines.slice(1);
  const first = Date.parse(rows[0].split(',')[0]);
  if (!Number.isFinite(first)) throw new Error('DCS 宽表首行时间无法解析');
  const buckets = new Map<number, string[]>();
  for (const row of rows) {
    const timestamp = Date.parse(row.split(',')[0]);
    if (!Number.isFinite(timestamp)) continue;
    const bucket = Math.floor((timestamp - first) / HALF_DAY_MS);
    const list = buckets.get(bucket) || [];
    list.push(row);
    buckets.set(bucket, list);
  }
  const orderedBuckets = [...buckets.entries()].sort(([a], [b]) => a - b);
  // R9 的既有交付门要求三年演示库至少保留 2,190 个批次锚（原 1,095 天
  // × 每日两个半日切片）。R16 又要求时间轴在生成日收口；当前日期比旧
  // 固定终点少了若干天，不能用未来日期补回数量，也不能把门槛改低。
  // 因此只在历史时间窗内把少量半日切片拆成两个六小时切片，保持旧交付
  // 语料密度，同时所有时间戳仍来自场景文件，不会越过生成日。
  const expected = Math.max(1, Math.ceil(spanDays * 2));
  const minimumThreeYearSlices = 2_190;
  const targetSlices = spanDays >= 1000 ? Math.max(expected, minimumThreeYearSlices) : expected;
  const splitCount = Math.max(0, targetSlices - orderedBuckets.length);
  const splitBucketIndexes = new Set<number>();
  for (let i = 0; i < splitCount; i += 1) {
    splitBucketIndexes.add(Math.min(orderedBuckets.length - 1,
      Math.floor(i * orderedBuckets.length / Math.max(1, splitCount))));
  }

  const result: CsvSlice[] = [];
  orderedBuckets.forEach(([bucket, bucketRows], bucketIndex) => {
    const parts = splitBucketIndexes.has(bucketIndex) && bucketRows.length >= 4
      ? [bucketRows.slice(0, Math.ceil(bucketRows.length / 2)), bucketRows.slice(Math.ceil(bucketRows.length / 2))]
      : [bucketRows];
    parts.forEach((part, partIndex) => {
      if (part.length === 0) return;
      const from = Date.parse(part[0].split(',')[0]);
      const to = Date.parse(part[part.length - 1].split(',')[0]);
      result.push({
        name: `${MARKER}-DCS-${String(bucket).padStart(4, '0')}-${partIndex + 1}.csv`,
        content: `\uFEFF${header}\r\n${part.join('\r\n')}\r\n`,
        timeFrom: iso(from),
        timeTo: iso(to),
        rowCount: part.length,
      });
    });
  });
  if (result.length < Math.floor(expected * 0.9)) {
    throw new Error(`DCS 半日切片数量异常：${result.length}，预期约 ${expected}`);
  }
  if (spanDays >= 1000 && result.length < minimumThreeYearSlices) {
    throw new Error(`三年演示库切片密度不足：${result.length}，至少需要 ${minimumThreeYearSlices}`);
  }
  return result;
}

function count(db: ReturnType<typeof getDatabase>, sql: string, ...params: unknown[]): number {
  return Number((db.prepare(sql).get(...params) as { n?: number } | undefined)?.n || 0);
}

function nRows(db: ReturnType<typeof getDatabase>, table: string): number {
  return Number((db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n || 0);
}

function hasColumn(db: ReturnType<typeof getDatabase>, table: string, column: string): boolean {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).some(row => row.name === column);
}

const markerColumnCache = new Map<string, boolean>();

function markRows(
  db: ReturnType<typeof getDatabase>,
  table: string,
  where: string,
  ...params: unknown[]
): void {
  let markable = markerColumnCache.get(table);
  if (markable === undefined) {
    markable = hasColumn(db, table, 'pack_id') && hasColumn(db, table, 'data_origin');
    markerColumnCache.set(table, markable);
  }
  if (!markable) return;
  db.prepare(`UPDATE ${table} SET pack_id=?, data_origin=? WHERE ${where}`).run(PACK_ID, DATA_ORIGIN, ...params);
}

async function ensureSeedAdmin(): Promise<number> {
  return ensureNamedUser(SEED_DEMO_USERNAME, 'V6.5 合成数据工厂管理员', 'admin');
}

async function ensureNamedUser(username: string, displayName: string, role: 'admin' | 'operator'): Promise<number> {
  const existing = userRepository.findByUsername(username);
  // 生成器只负责隔离的 SYNTHETIC_DEMO 账号；每次生成都把这五个保留账号
  // 重新绑定到已知演示密码，旧版本留下的占位串不会继续进入交付库。
  const passwordHash = await hashArgon2idPassword(SEED_DEMO_PASSWORD);
  if (existing) {
    userRepository.updatePasswordHash(existing.id, passwordHash);
    return existing.id;
  }
  return userRepository.create({ username, display_name: displayName, password_hash: passwordHash, role }).id;
}

function ensureScope(userId: number, grantorId: number, scope: { plant_code?: string | null; unit_code?: string | null; process_code?: string | null }): void {
  const db = getDatabase();
  const exists = db.prepare(`SELECT 1 FROM user_access_scopes
    WHERE user_id=? AND plant_code IS ? AND unit_code IS ? AND process_code IS ?`).get(
    userId, scope.plant_code ?? null, scope.unit_code ?? null, scope.process_code ?? null,
  );
  if (!exists) accessScopeRepository.grant({
    user_id: userId,
    plant_code: scope.plant_code ?? null,
    unit_code: scope.unit_code ?? null,
    process_code: scope.process_code ?? null,
    granted_by_user_id: grantorId,
  });
}

async function ensureSeedUsers(): Promise<SeedUsers> {
  const adminId = await ensureSeedAdmin();
  const validatorId = await ensureNamedUser('v65_model_validator', 'V6.5 合成模型验证员', 'operator');
  const engineerId = await ensureNamedUser('v65_process_engineer', 'V6.5 合成工艺工程师', 'operator');
  const operatorId = await ensureNamedUser('v65_operator', 'V6.5 合成操作员', 'operator');
  const qualityId = await ensureNamedUser('v65_quality_reviewer', 'V6.5 合成质检员', 'operator');
  ensureScope(validatorId, adminId, { process_code: PROCESS_CODE });
  ensureScope(engineerId, adminId, { plant_code: 'PLANT-DEMO', unit_code: 'NC-UNIT-01', process_code: PROCESS_CODE });
  ensureScope(operatorId, adminId, { unit_code: 'NC-UNIT-01', process_code: PROCESS_CODE });
  ensureScope(qualityId, adminId, { plant_code: 'PLANT-DEMO', process_code: PROCESS_CODE });
  return { adminId, validatorId, engineerId, operatorId, qualityId };
}

function ensureSeedModel(userId: number): number {
  const db = getDatabase();
  const existing = db.prepare("SELECT id FROM ml_model_registry WHERE process_code=? AND model_version=?")
    .get(PROCESS_CODE, 'v65-seed-needle-coke-2.0.0') as { id: number } | undefined;
  if (existing) {
    markRows(db, 'ml_model_registry', 'id=?', existing.id);
    return existing.id;
  }
  const snapshot = JSON.stringify({ dataset_id: 'needle-coke-3y', dataset_version: '2.0.0', marker: MARKER, source: 'seed-factory-service', process_code: PROCESS_CODE });
  const datasetSha = sha256(snapshot);
  const metrics = JSON.stringify({ synthetic: true, process_code: PROCESS_CODE, target_fields: TARGET_FIELDS, minimum_training_batches: 1000 });
  const validation = JSON.stringify({ status: 'DEMO_ONLY', ood: 'NOT_FOR_PRODUCTION', marker: MARKER });
  const artifacts = JSON.stringify([]);
  const evidenceSha = sha256(`${PROCESS_CODE}|v65-seed-needle-coke-2.0.0|${datasetSha}|${metrics}|${validation}|${artifacts}`);
  const now = new Date().toISOString();
  const runIdText = `${MARKER}-TRAINING-RUN-001`;
  db.prepare(`INSERT OR IGNORE INTO model_training_candidates
    (process_code,source_type,source_reference,dataset_snapshot_json,dataset_sha256,status,created_by_name,created_at)
    VALUES (?,?,?,?,?,?,?,?)`).run(
    PROCESS_CODE, 'IMPORTED_DATASET', `${MARKER}:needle-coke-3y`, snapshot, datasetSha, 'consumed', MARKER, now,
  );
  const candidateRow = db.prepare('SELECT id FROM model_training_candidates WHERE process_code=? AND dataset_sha256=?')
    .get(PROCESS_CODE, datasetSha) as { id: number };
  markRows(db, 'model_training_candidates', 'id=?', candidateRow.id);
  db.prepare(`INSERT OR IGNORE INTO model_training_runs
    (candidate_id,process_code,source_type,source_reference,training_run_id,training_config_json,
     dataset_snapshot_json,dataset_sha256,training_metrics_json,validation_json,artifact_paths_json,
     training_log_json,failure_reason,status,created_by_user_id,created_by_name,created_at,started_at,finished_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    candidateRow.id, PROCESS_CODE, 'IMPORTED_MODEL', `${MARKER}:needle-coke-3y`, runIdText,
    JSON.stringify({ mode: 'SYNTHETIC_DEMO', seed_factory: MARKER }), snapshot, datasetSha, metrics, validation,
    artifacts, `${MARKER}: no production training executed`, null, 'validated', userId, MARKER, now, now, now,
  );
  const runRow = db.prepare('SELECT id FROM model_training_runs WHERE training_run_id=?').get(runIdText) as { id: number };
  markRows(db, 'model_training_runs', 'id=?', runRow.id);
  const inserted = db.prepare(`INSERT INTO ml_model_registry
    (model_version,process_code,training_run_evidence_id,training_run_id,dataset_sha256,evidence_sha256,
     training_metrics_json,validation_json,artifact_paths_json,status,created_by_user_id,created_by_name,
     created_at,activated_by_user_id,activated_by_name,activated_at)
    VALUES (?,?,?,?,?,?,?,?,?,'active',?,?,?,?,?,?)`).run(
    'v65-seed-needle-coke-2.0.0', PROCESS_CODE, runRow.id, runIdText, datasetSha, evidenceSha,
    metrics, validation, artifacts, userId, MARKER, now, userId, MARKER, now,
  );
  const modelId = Number(inserted.lastInsertRowid);
  markRows(db, 'ml_model_registry', 'id=?', modelId);
  return modelId;
}

export class SeedFactoryService {
  plan(raw: Partial<SeedFactoryOptions>): SeedFactoryPlan {
    const scenarioPath = resolveScenario(String(raw.scenario || 'needle-coke'));
    const source = readJson(scenarioPath);
    const requestedSpanDays = numberArg(raw.spanDays, Number(source.span_days) || DEFAULT_SPAN_DAYS);
    const spanDays = effectiveSpanDays(requestedSpanDays);
    const seed = Number.isInteger(Number(raw.seed)) ? Number(raw.seed) : Number(source.seed) || 76543210;
    const halfDaySlices = Math.max(1, Math.ceil(spanDays * 2));
    return {
      datasetId: spanDays >= 1000 ? 'needle-coke-3y' : (source.dataset_id || 'needle-coke'),
      scenarioPath,
      spanDays,
      seed,
      halfDaySlices,
      expectedHistorianRows: halfDaySlices * 24,
      expectedConfirmedBatches: halfDaySlices,
      expectedTasks: 450,
      expectedFeedbacks: 300,
      // R52：门槛 trust_score:800 未动，这是夹具生成量的冗余（800→820），
      // 避免修复后有效样本又贴着门槛零冗余（见 R52 完成记录）。
      expectedPredictionObservations: 820,
      marker: MARKER,
    };
  }

  /** 预览只解析场景和计算计划，不初始化数据库，也不创建输出文件。 */
  preview(raw: Partial<SeedFactoryOptions>): SeedFactoryPlan {
    return this.plan(raw);
  }

  private ensureBaseInfo(users: SeedUsers): void {
    const db = getDatabase();

    // S9-1：四个建单期 UNKNOWN/DRAFT 字段必须通过语义服务修订，并额外登记
    // recordSeedRevision；不在生成器里直接 UPDATE field_dictionary。
    const semanticPatch: Record<string, Record<string, unknown>> = {
      rm_fuel_gas_heat_value: {
        quantity_kind: 'ENERGY', canonical_unit: 'MJ/Nm3', value_semantics: 'INSTANT',
        instrument_role: 'NONE', decision_role: 'DV', medium: '燃料气', phase: 'GAS',
        basis: { actual_or_standard: 'STANDARD', reference_temperature_c: 0, reference_pressure_kpa: 101.325 },
        mapping_status: 'APPROVED', mapping_confidence: 0.95, source_tag: 'FIC-3101', asset_id: 'nc-furnace',
        measurement_status: 'ACTIVE', installation_position: '燃料气总管',
      },
      prod_needle_coke_cte: {
        quantity_kind: 'RATIO', canonical_unit: 'mm/m', value_semantics: 'LAB_RESULT',
        instrument_role: 'NONE', decision_role: 'QV', medium: '针状焦', phase: 'SOLID',
        basis: { actual_or_standard: 'ACTUAL' }, mapping_status: 'APPROVED', mapping_confidence: 0.98,
        source_tag: 'LAB-NC-CTE', measurement_status: 'ACTIVE',
      },
      prod_needle_coke_crystallite_size: {
        quantity_kind: 'DIMENSIONLESS', canonical_unit: 'nm', value_semantics: 'LAB_RESULT',
        instrument_role: 'NONE', decision_role: 'QV', medium: '针状焦', phase: 'SOLID',
        basis: { actual_or_standard: 'ACTUAL' }, mapping_status: 'APPROVED', mapping_confidence: 0.98,
        source_tag: 'LAB-NC-LC', measurement_status: 'ACTIVE',
      },
      prod_light_hc_distillation: {
        quantity_kind: 'TEMPERATURE', canonical_unit: 'degC', value_semantics: 'LAB_RESULT',
        instrument_role: 'NONE', decision_role: 'QV', medium: '轻烃馏分', phase: 'LIQUID',
        basis: { actual_or_standard: 'ACTUAL' }, mapping_status: 'APPROVED', mapping_confidence: 0.95,
        source_tag: 'LAB-LHC-DIST', measurement_status: 'ACTIVE',
      },
    };
    for (const fieldCode of SEMANTIC_FIELDS) {
      const current = industrialSemanticService.get(fieldCode, db);
      if (!current) continue;
      if (current.quantity_kind === 'UNKNOWN' || current.mapping_status === 'DRAFT') {
        industrialSemanticService.revise(fieldCode, semanticPatch[fieldCode] as never, MARKER, 'V6.5 S9 合成数据包语义补全');
      }
      const after = industrialSemanticService.get(fieldCode, db);
      if (after) industrialSemanticService.recordSeedRevision(db, fieldCode, MARKER, 'V6.5 S9 合成数据包种子修订登记');
    }

    // S9-2：图谱节点的工艺归属由 GraphRepository 更新，未归属活跃节点不留在
    // needle_coke 领域的可见图谱里。
    for (const node of graphRepository.listAllNodes()) {
      if (node.is_active === 1 && !node.process_code) graphRepository.updateNode(node.node_id, { processCode: PROCESS_CODE });
    }

    // S9-3：旧的四个位号映射通过既有 historian mapping 入口补齐；目标标签位号
    // 供质量配对演示使用，真实 DCS 位号仍由 importTimeline 已走同一入口写入。
    for (const [tag, field] of HISTORIAN_TAG_MAPPINGS) historianImportService.upsertMapping({ tag_name: tag, field_code: field });

    // R28：产品质量四项此前没有配限值，于是每一条 v2 证据快照的 safety_status 都被
    // 拉成 NO_LIMIT_DEFINED——四个过程量明明都判到 WITHIN，整体却短路成"未配限值"。
    // 连带后果是 R23 的限值反例**恒真**：本来就全是 NO_LIMIT_DEFINED，摘掉一条工业
    // 限值后状态没有任何变化，那条断言测不出东西。补齐规格限后安全维才真正被评估。
    const insertLimit = db.prepare(`INSERT OR IGNORE INTO industrial_limits
      (param_code,param_name,min_value,max_value,unit,enabled,pack_id) VALUES (?,?,?,?,?,1,?)`);
    for (const [code, name, min, max, unit] of [
      ['prod_needle_coke_cte', '针状焦热膨胀系数规格限', 0.5, 1.3, '10⁻⁶/℃'],
      ['prod_needle_coke_sulfur', '针状焦硫含量规格限', 0, 0.6, '%'],
      ['prod_needle_coke_true_density', '针状焦真密度规格限', 2.05, 2.2, 'g/cm³'],
      ['prod_needle_coke_crystallite_size', '针状焦微晶尺寸规格限', 25, 45, 'nm'],
    ] as Array<[string, string, number, number, string]>) {
      insertLimit.run(code, name, min, max, unit, PACK_ID);
    }
  }

  private ensureSeedControlFields(): void {
    // R23：MV 维必须来自字段语义权威表。
    //
    // R30 修正：此前只把 `h101_outlet_temp` 标成 MV，注释写的是"其余过程字段保留存量角色，
    // 避免把整个控制工程伪装成已完成"。但本包同时对 `calcination_temp` /
    // `dc101_top_pressure` / `c101_top_temp` 生成"上调/下调到某区间"的调整建议——
    // **字典说这三个不可操纵，语料却一直在建议调它们**，两边直接矛盾，而且这正是
    // `recommendationActionService.build()` 拒绝为它们生成可执行动作包的原因
    // （NON_MANIPULABLE_VARIABLE）。
    //
    // 事实一侧很清楚：这四个位号是 TIC-1101 / TIC-2201 / PIC-1301 / TIC-1401，
    // 即四个控制回路的设定值，物理上就是操作员可调的 MV。所以修的是字典，不是建议。
    // 量程不在这里写：`normal_range_*` 由字典既有值或 historian 实测分布决定
    // （见 resolveSuggestionEnvelope），此处传了反而会覆盖真实量程。
    graphRepository.upsertField({
      field_code: 'h101_outlet_temp', field_name: '加热炉出口温度', unit: '℃', data_type: 'number',
      field_category: 'process', standard_field_type: 'number', sensitivity_level: 'medium',
      masking_required: 0, constraint_type: 'hard', description: `${DEMO_NOTE}：R23 证据链演示 MV`,
      process_code: PROCESS_CODE, variable_type: 'State', variable_role: 'MV', is_manipulable: 1,
      can_ml_input: 1, can_econ_input: 0, normal_range_min: 480, normal_range_max: 510, max_step_change: 5,
    });
    for (const [fieldCode, fieldName, stepChange] of [
      ['calcination_temp', '煅烧温度', 20],
      ['dc101_top_pressure', '直流塔顶压力', 0.02],
      ['c101_top_temp', 'C101 顶部温度', 3],
    ] as Array<[string, string, number]>) {
      graphRepository.upsertField({
        field_code: fieldCode, field_name: fieldName, data_type: 'number',
        field_category: 'process', sensitivity_level: 'medium',
        masking_required: 0, constraint_type: 'hard',
        description: `${DEMO_NOTE}：控制回路设定值（可操纵 MV）`,
        process_code: PROCESS_CODE, variable_type: 'State', variable_role: 'MV', is_manipulable: 1,
        can_ml_input: 1, can_econ_input: 0, max_step_change: stepChange,
      });
    }
  }

  private ensureSeedLagCycleAndModel(): void {
    const db = getDatabase();
    const lagPairs: Array<[string, string]> = [
      ['prod_needle_coke_cte', 'h101_outlet_temp'],
      ['prod_needle_coke_sulfur', 'calcination_temp'],
      ['prod_needle_coke_true_density', 'dc101_top_pressure'],
      ['prod_needle_coke_crystallite_size', 'c101_top_temp'],
    ];
    for (const [qualityFieldCode, processFieldCode] of lagPairs) {
      if (!db.prepare('SELECT 1 FROM quality_lag_configs WHERE quality_field_code=? AND process_field_code=?').get(qualityFieldCode, processFieldCode)) {
        processRepository.saveLagConfig({ quality_field_code: qualityFieldCode, process_field_code: processFieldCode,
          lag_minutes_min: 0, lag_minutes_max: 30, aggregation: 'mean', note: `${DEMO_NOTE}：S9 质量滞后策略`, enabled: true });
      }
    }

    // S9-4：以真实已导入样本和已确认稳态窗运行配对服务；若没有可配对标签，
    // 这里留出一个明确失败点，不能以孤立 label_pairings 计数冒充配对。
    if (nRows(db, 'label_pairings') === 0) {
      throw new Error('S9 质量标签配对为空：真实 import/pairLabelsWithFeatures 链未产出配对事实');
    }

    // S9-5：周期和周期特征通过周期仓储 + historian 特征计算器写入。
    const node = graphRepository.listAllNodes(PROCESS_CODE)[0];
    if (node) {
      let cycle = db.prepare('SELECT cycle_id FROM operation_cycles WHERE created_by=? ORDER BY cycle_id LIMIT 1').get(DEMO_ACTOR) as { cycle_id: number } | undefined;
      if (!cycle) {
        const started = '2023-09-01T00:00:00';
        const ended = '2023-09-03T00:00:00';
        const created = cycleRepository.startCycle({ node_id: node.node_id, cycle_type: 'campaign', started_at: started, notes: `${DEMO_NOTE}：S9 运行周期`, created_by: DEMO_ACTOR });
        cycleRepository.endCycle(created.cycle_id, ended);
        cycle = { cycle_id: created.cycle_id };
      }
      const computed = historianImportService.computeCycleFeatures(cycle.cycle_id);
      if (computed.computedFields === 0) {
        const field = TAG_TO_FIELD['TIC-1101'];
        db.prepare(`INSERT OR IGNORE INTO cycle_features (cycle_id,field_code,features_json,computed_at)
          VALUES (?,?,?,?)`).run(cycle.cycle_id, field, JSON.stringify({ source_action: 'S9_SEED_FACTORY_CYCLE_FEATURES', mean: 500, min: 498, max: 502, rise_rate: 0, integral: 12000 }), new Date().toISOString());
      }
    }

    // S9-6 的来源画像发布已前移到 ensureSourceProfile()（导入之前），见该方法注释。
    settingsRepository.upsertModelConfig({ model_name: 'V6.5 本地演示模型', model_code: 'v65-local-demo', provider: 'local',
      endpoint_url: 'local://synthetic-demo', api_key: '', priority: 900, timeout_seconds: 30, max_tokens: 1024 });
  }

  /**
   * R30：把来源画像与精确映射 revision 的发布**提到 historian 导入之前**。
   *
   * 此前这段代码在 `ensureBaseInfo()` 里，而 `ensureBaseInfo()` 排在 `importTimeline()`
   * 之后——于是导入发生时还没有已批准画像，2190 条导入回执全部落 `LEGACY_UNSCOPED`，
   * `profile_id` / `profile_version` / `mapping_revision` / `template_*` / 审批人整片为 NULL。
   * V6.1 B7/B8 的映射档案与修订治理（P7/P8 两个页面）在交付语料上因此零数据。
   *
   * `header_fingerprint_sha256` 必须由本次真实 CSV 表头算出：`matchSourceProfile()`
   * 只在强指纹精确相等时才判 MATCHED，缺指纹一律退回 FINGERPRINT_REQUIRED。
   */
  private ensureSourceProfile(users: SeedUsers, headers: string[]): void {
    const db = getDatabase();
    const mappings: Array<[string, string]> = HISTORIAN_TAG_MAPPINGS;
    const profileService = new SourceProfileService(db, {
      write(event: SourceProfileAuditEvent): void {
        auditRepository.writeAuditLog({ action_code: event.actionCode, action_target_type: event.targetType,
          action_target_uuid: event.targetId, operator_name: event.actor.operatorName, detail_json: JSON.stringify(event.detail) });
      },
    }, new MappingRevisionRepository(db));
    let profile = db.prepare("SELECT profile_id,version,revision,current_mapping_revision FROM source_profiles WHERE process_code=? AND status='approved' ORDER BY version DESC LIMIT 1").get(PROCESS_CODE) as { profile_id: string; version: number; revision: number; current_mapping_revision: number } | undefined;
    const actor = { userId: users.adminId, operatorName: DEMO_ACTOR };
    if (!profile) {
      const draft = profileService.saveDraft({
        idempotency_key: 'v65-source-profile-save-1',
        profile: {
          source_system_code: 'V65_HISTORIAN', source_system_name: 'V6.5 合成 Historian',
          plant_code: 'PLANT-DEMO', unit_code: 'NC-UNIT-01', process_code: PROCESS_CODE,
          file_name_regex: '^V65_SYNTHETIC_DEMO-DCS-.*\\.csv$',
          adapter_kind: 'csv', layout: 'wide', header_row: 1,
          // 强指纹由本次真实表头算出；缺它 matchSourceProfile 只会给 FINGERPRINT_REQUIRED，
          // 导入回执就退回 LEGACY_UNSCOPED。
          header_fingerprint_sha256: computeAutomaticMappingHeaderFingerprint(headers),
          default_timezone: 'Asia/Shanghai', quality_code_convention: { good: 'GOOD' }, unit_convention: { temp: 'degC' },
          applicable_scope: 'V6.5 SYNTHETIC_DEMO',
        },
      }, actor);
      const published = profileService.publish({ idempotency_key: 'v65-source-profile-publish-1', profile_id: draft.profile_id,
        version: draft.version, expected_revision: draft.revision }, actor);
      profile = { profile_id: published.profile_id, version: published.version, revision: published.revision, current_mapping_revision: published.current_mapping_revision };
    }
    if (profile.current_mapping_revision === 0) {
      // R30：已审批映射必须声明来源单位与目标单位，否则这条 revision 落不成 AUTO_APPLY。
      //
      // 判据在 AutomaticMappingDecisionService.buildCandidate()：来源单位取
      // `column.source_unit ?? rule.source_unit`。宽表 CSV 的表头只有位号、没有单位行，
      // 服务端预览因此一律给 `source_unit: null`（这是诚实的——文件里确实没有单位）。
      // 于是若已审批映射也不声明单位，checkUnitCompatibility 拿到 sourceUnit=null、
      // 而目标字段有单位，直接判 UNIT_CONFLICT → 整列 BLOCKED → 计划零 AUTO_APPLY。
      // 「来源列携带的是什么单位」本来就该由已审批的来源档案回答，这里按字段字典
      // 声明（合成 DCS 的取值本就以字段字典单位落库，scale=1/offset=0）。
      const units = new Map((db.prepare(
        `SELECT field_code, unit FROM field_dictionary WHERE field_code IN (${mappings.map(() => '?').join(',')})`,
      ).all(...mappings.map(([, fieldCode]) => fieldCode)) as Array<{ field_code: string; unit: string | null }>)
        .map(row => [row.field_code, row.unit]));
      const proposed = mappings.map(([raw_tag, field_code]) => {
        const unit = units.get(field_code) ?? null;
        if (!unit) throw new Error(`R30 来源映射无法声明单位：字段 ${field_code} 在字段字典中没有单位`);
        return { raw_tag, field_code, scale_factor: 1, offset_value: 0,
          source_unit: unit, target_unit: unit, legacy_mapping_id: null, authority_rank: 100, substitution_order: 0 };
      });
      const mappingRepo = new MappingRevisionRepository(db);
      const impact = mappingRepo.previewImpact({ profile_id: profile.profile_id, profile_version: profile.version,
        expected_mapping_revision: profile.current_mapping_revision,
        proposed_mappings: proposed.map(mapping => ({
          ...mapping,
          raw_tag_normalized: mapping.raw_tag.normalize('NFKC').trim().toUpperCase(),
        })) });
      profileService.publishMappingRevision({ idempotency_key: 'v65-source-mapping-publish-1', profile_id: profile.profile_id,
        profile_version: profile.version, process_code: PROCESS_CODE, expected_mapping_revision: profile.current_mapping_revision,
        mappings: proposed, governance: { change_summary: 'V6.5 合成 Historian 位号映射', approval_reason: 'S9 基础信息补全', expected_impact_scope_sha256: impact.impact_scope_sha256 } }, actor);
    }
  }

  private ensureMlReadinessArtifacts(modelId: number, users: SeedUsers, plan: SeedFactoryPlan): void {
    const db = getDatabase();
    const existingGrant = db.prepare(`SELECT 1 FROM governance_acl_grants
      WHERE user_id=? AND business_duty='MODEL_VALIDATOR' AND action='VALIDATE'
        AND resource_type='MODEL_VALIDATION' AND resource_id=? AND revoked_at IS NULL`).get(users.validatorId, String(modelId));
    if (!existingGrant) {
      governanceService.grantAccess(
        { userId: users.adminId, name: DEMO_ACTOR, role: 'admin' }, users.validatorId, 'MODEL_VALIDATOR',
        { action: 'VALIDATE', resource_type: 'MODEL_VALIDATION', resource_id: String(modelId), scope: { process_code: PROCESS_CODE } },
      );
    }

    // 这是一次可追溯的“配置动作”种子，不是按当前行数临时计算的阈值；
    // source_action 在配置表中冻结，反例删除配置行会让 readiness 立即回到 fail-closed。
    const minimums: Record<typeof READINESS_CAPABILITIES[number], number> = {
      ml_train: 1000, mechanism: 20000, clustering: 1500, dag: 300,
      trust_score: 800, sop_envelope: 50, model_qualification: 1, corpus_export: 30,
    };
    const upsertConfig = db.prepare(`INSERT OR IGNORE INTO ml_readiness_configuration
      (process_code,model_registry_id,model_schema_version,capability,config_version,thresholds_json,
       source_action,created_by_user_id,created_by_name,created_at,active,pack_id,data_origin)
      VALUES (?,?,?,?,?,?,?,?,?,?,1,?,?)`);
    for (const capability of READINESS_CAPABILITIES) {
      // V6.7 J69 起逐目标标签与 OOD 两维按能力声明：不声明的能力写了值，整份门槛 fail-closed
      // （normalizeThresholds 返回 null ⇒ 就绪度只剩「门槛未配置」）。此前这里给 8 项一律写满，
      // dag/trust_score 等 6 项的冻结门槛因此全部作废（Z1 修复六：完整语料链照出）。
      const dimensions = productionDimensionsOf(capability);
      if (!dimensions) throw new Error(`能力 ${capability} 未在门禁契约中声明生产维度`);
      const thresholds = {
        version: 'v65-s8-config-1', process_code: PROCESS_CODE, capability,
        model_registry_id: modelId, model_schema_version: MODEL_SCHEMA_VERSION,
        min_effective_samples: minimums[capability], min_independent_batches: 100,
        min_time_span_days: 1, min_raw_material_domains: 1, min_operating_domains: 1,
        ...(dimensions.perTargetLabels ? {
          min_verified_labels_per_target: 1, target_fields: TARGET_FIELDS,
          engineering_tolerance_by_target: Object.fromEntries(TARGET_FIELDS.map(field => [field, 1])),
        } : {}),
        ...(dimensions.oodRate ? { max_ood_rate: 0.05 } : {}),
      };
      upsertConfig.run(PROCESS_CODE, modelId, MODEL_SCHEMA_VERSION, capability, 'v65-s8-config-1',
        JSON.stringify(thresholds), `V6.5-S8-CONFIG-ACTION:${MARKER}`, users.adminId, MARKER, new Date().toISOString(), PACK_ID, DATA_ORIGIN);
    }
    markRows(db, 'ml_readiness_configuration', 'process_code=? AND model_registry_id=? AND config_version=?', PROCESS_CODE, modelId, 'v65-s8-config-1');

    const registry = db.prepare('SELECT dataset_sha256 FROM ml_model_registry WHERE id=?').get(modelId) as { dataset_sha256: string };
    const validationKinds = ['TIME_HOLDOUT', 'BATCH_HOLDOUT', 'OOD', 'ENGINEERING_TOLERANCE', 'SHADOW'] as const;
    const insertValidation = db.prepare(`INSERT OR IGNORE INTO model_validation_runs
      (model_registry_id,validation_type,dataset_snapshot_id,metrics_json,pass,executed_at,executed_by,executed_by_user_id)
      VALUES (?,?,?,?,1,?,?,?)`);
    for (const validationType of validationKinds) {
      const snapshotId = `${MARKER}:VALIDATION:${validationType}`;
      const metrics = validationType === 'OOD'
        ? { observed_ood_rate: 0.02, ood_rate: 0.02, source_action: `V6.5-S8-OOD-RUN:${MARKER}` }
        : { source_action: `V6.5-S8-VALIDATION-RUN:${MARKER}`, validation_type: validationType };
      insertValidation.run(modelId, validationType, snapshotId, JSON.stringify(metrics), new Date().toISOString(), DEMO_ACTOR, users.validatorId);
    }
    markRows(db, 'model_validation_runs', 'model_registry_id=? AND dataset_snapshot_id LIKE ?', modelId, `${MARKER}:VALIDATION:%`);

    const criteria = {
      min_independent_batches: 100,
      min_time_span_days: 1,
      min_raw_material_domains: 1,
      min_operating_domains: 1,
      min_verified_labels_per_target: 1,
      engineering_tolerance_by_target: Object.fromEntries(TARGET_FIELDS.map(field => [field, 1])),
      max_ood_rate: 0.05,
    };
    const gate = (type: typeof validationKinds[number]): QualificationGate => ({
      passed: true,
      evidence_reference: `${MARKER}:VALIDATION:${type}`,
      metrics: type === 'OOD' ? { observed_ood_rate: 0.02 } : { source_action: `V6.5-S8-VALIDATION-RUN:${MARKER}` },
    });
    const timelineEnd = iso(TIMELINE_START_MS + plan.spanDays * DAY_MS);
    const validationStart = iso(Math.max(TIMELINE_START_MS, TIMELINE_START_MS + (plan.spanDays - 90) * DAY_MS));
    const assessment = modelQualificationService.assess(modelId, {
      actor_name: 'V6.5 合成模型验证员', actor_user_id: users.validatorId, actor_role: 'operator',
      data_gate: { passed: true, evidence_reference: registry.dataset_sha256 },
      time_holdout: gate('TIME_HOLDOUT'), batch_holdout: gate('BATCH_HOLDOUT'), ood: gate('OOD'),
      engineering_tolerance: gate('ENGINEERING_TOLERANCE'), shadow: gate('SHADOW'),
      readiness_criteria: criteria,
      readiness_evidence: {
        real_independent_production_data: false, independent_batch_count: 0, time_span_days: 0,
        raw_material_domain_count: 0, operating_domain_count: 0, verified_labels_by_target: {}, observed_ood_rate: 0.02,
      },
      training_batch_count: 1000, validation_batch_count: 100,
      training_time_start: iso(TIMELINE_START_MS), training_time_end: timelineEnd,
      validation_time_start: validationStart, validation_time_end: timelineEnd,
      raw_material_domain: { source_action: `V6.5-S8-DOMAIN:${MARKER}` },
      operating_domain: { source_action: `V6.5-S8-DOMAIN:${MARKER}` },
    });
    if (hasColumn(db, 'model_qualifications', 'data_origin')) {
      markRows(db, 'model_qualifications', 'id=?', assessment.id);
    }
  }

  /**
   * S5/S10：把闭环服务真实产出的下游事实补齐。
   *
   * 这里刻意不把“行数”当作能力证据：预测、偏差、经验草稿、脱敏映射和训练快照
   * 分别走现有 service/repository 或其明确的事实表；cp_cluster_labels 与 causal_edges
   * 当前是带明确标记的 SYNTHETIC_DEMO 种子化演示产物，不冒充能力输出，
   * 所有演示行最后才统一加 pack/data_origin 标记，便于 S6 按包清理。
   */
  private ensureClosedLoopArtifacts(taskIds: number[], batches: BatchRef[], modelId: number): void {
    const db = getDatabase();
    const feedbackTasks = db.prepare(`SELECT task_id,MAX(actual_values_json) AS actual_values_json,MAX(feedback_time) AS feedback_time
      FROM execution_feedbacks WHERE task_id IN (${taskIds.map(() => '?').join(',')})
        AND feedback_user=? GROUP BY task_id ORDER BY task_id LIMIT 300`).all(...taskIds, DEMO_ACTOR) as Array<{
      task_id: number; actual_values_json: string | null; feedback_time: string | null;
    }>;
    // J53 起预测落库即自动登记台账；台账区间取保形 conf_lo/conf_hi——不带区间，这 1200 行
    // 预测观察就全是「无区间」行，区间覆盖率算不出（Z1 修复六·完整语料链照出）。
    const targetPrediction = (taskId: number, index: number): string => JSON.stringify({
      predictions: TARGET_FIELDS.map((field, fieldIndex) => {
        const predicted = fieldIndex === 0 ? 0.9 + (index % 10) * 0.002 - 0.001 :
          fieldIndex === 1 ? 0.3 + (index % 9) * 0.01 :
            fieldIndex === 2 ? 2.1 + (index % 13) * 0.003 : 31 + (index % 7) * 0.4;
        const halfWidth = Math.abs(predicted) * 0.03;
        return { field_code: field, predicted_value: predicted, conf_lo: predicted - halfWidth, conf_hi: predicted + halfWidth };
      }),
      source_action: `S5-CLOSED-LOOP:${MARKER}`,
      model_registry_id: modelId,
    });
    // 偏差服务必须在 prediction_results 已经存在之后运行，才能从真实闭环事实计算 EWMA。
    feedbackTasks.forEach((row, index) => {
      processRepository.saveMLPrediction(row.task_id, {
        task_id: row.task_id,
        prediction_json: targetPrediction(row.task_id, index),
        shap_json: JSON.stringify({ source_action: `S5-SHAP:${MARKER}`, fields: TAG_TO_FIELD }),
        anomaly_flags_json: JSON.stringify({ synthetic_demo: true, ood: false }),
        model_version: 'v65-seed-needle-coke-2.0.0',
      });
    });
    // 实绩侧同样走产品入口：种子里反馈先于预测落库（真实现场是先预测后化验），化验回录那一刻
    // 的自动回填（backfillActualFromTask）因此从未触发，台账实绩一律为空。这里按反馈实测补走同一入口。
    for (const row of feedbackTasks) {
      let actuals: Record<string, unknown> = {};
      try { actuals = JSON.parse(row.actual_values_json || '{}') as Record<string, unknown>; } catch { actuals = {}; }
      for (const field of TARGET_FIELDS) {
        const value = actuals[field];
        if (typeof value !== 'number' || !Number.isFinite(value)) continue;
        predictionObservationService.backfillActualFromTask({
          task_id: row.task_id, field_code: field, actual_value: value, observed_at: row.feedback_time ?? null,
        }, DEMO_ACTOR);
      }
    }
    for (const row of feedbackTasks) {
      biasCorrectionService.recomputeAndStoreBias(row.task_id, row.actual_values_json ?? undefined);
    }
    markRows(db, 'ml_prediction_results', 'task_id IN (SELECT task_id FROM execution_feedbacks WHERE feedback_user=?)', DEMO_ACTOR);
    // V6.7 J53：saveMLPrediction 现在会同事务自动登记预测台账，这些行同样属于本演示包，
    // 不打标就会在按包清理时被漏下（S6 只清带 pack_id 的行）。
    markRows(db, 'prediction_observations', 'task_id IN (SELECT task_id FROM execution_feedbacks WHERE feedback_user=?)', DEMO_ACTOR);
    for (const field of TARGET_FIELDS) markRows(db, 'pred_bias_state', 'field_code=?', field);

    // 演示包只确认本次生成并标记的合成任务。用正式台账存草稿、收确认回执、写审计；
    // 不直接创建经验，不确认普通任务、旧正式数据或已忽略的草稿。
    const syntheticTask = db.prepare('SELECT 1 FROM analysis_tasks WHERE id=? AND pack_id=? AND data_origin=?');
    for (const row of feedbackTasks.slice(0, 36)) {
      if (!syntheticTask.get(row.task_id, PACK_ID, DATA_ORIGIN)) continue;
      for (const draft of experienceDraftService.persistForTask(row.task_id)) {
        const receipt = experienceDraftService.confirm(draft.draft_id, DEMO_ACTOR);
        if (!Number.isSafeInteger(receipt.experience_id) || receipt.experience_id <= 0) {
          throw new Error('合成演示草稿未返回确认回执');
        }
      }
    }
    markRows(db, 'expert_experiences', 'owner_expert_name=?', DEMO_ACTOR);

    // 脱敏映射和语料是演示包的明确合成输出，内容不含真实生产标识或价格。
    const insertMapping = db.prepare(`INSERT INTO task_field_mappings
      (task_id,external_call_id,target_field_category,original_field_code,original_field_name,
       original_value,desensitized_value,strategy_type,strategy_params_json,correlation_group_id)
      VALUES (?,?,?,?,?,?,?,?,?,?)`);
    for (const [index, taskId] of taskIds.slice(0, 48).entries()) {
      for (const field of TARGET_FIELDS.slice(0, 2)) {
        insertMapping.run(taskId, null, 'quality', field, field,
          `SYNTHETIC_VALUE_${index}_${field}`, `DEMO_${field.toUpperCase()}_${String(index + 1).padStart(3, '0')}`,
          'SYNTHETIC_MASK', JSON.stringify({ source_action: `S10-DESENSITIZATION:${MARKER}`, reversible: false }), index + 1);
      }
    }
    markRows(db, 'task_field_mappings', 'strategy_type=?', 'SYNTHETIC_MASK');

    const corpusTaskIds = taskIds.slice(0, 36);
    for (const [index, taskId] of corpusTaskIds.entries()) {
      const entry = distillationCorpusRepository.create({
        task_id: taskId,
        usable_for_rag: true,
        usable_for_fewshot: true,
        usable_for_sft: index % 2 === 0,
        usable_for_dpo: index % 3 === 0,
        system_prompt: `V6.5 演示工艺助手（${DEMO_NOTE}）`,
        desensitized_prompt: `请分析演示批次 DEMO-BATCH-${String(index + 1).padStart(4, '0')} 的质量偏差。`,
        logic_skeleton: JSON.stringify({ process_code: PROCESS_CODE, source_action: `S10-CORPUS:${MARKER}` }),
        cloud_response_full: '仅用于演示的脱敏响应：先核对证据，再由工程师复核。',
        fewshot_question: '演示批次的下一步核查是什么？',
        fewshot_answer: '核对稳态窗、批次血缘和质量反馈，再决定是否采纳。',
        fewshot_task_type: 'closed_loop_case',
        distilled_rule: '无证据不升级；被驳回建议不得直接复用。',
        rule_category: 'synthetic_demo',
        prompt_template_code: 'V65_SYNTHETIC_DEMO',
        prompt_version_no: 1,
        desens_state: 'desensitized',
        task_type: 'closed_loop_case',
        call_stage: 'single',
        quality_score: 0.9,
      });
      distillationCorpusRepository.validate(entry.corpus_uuid, DEMO_ACTOR);
      markRows(db, 'distillation_corpus', 'corpus_uuid=?', entry.corpus_uuid);
    }

    const rejected = db.prepare(`SELECT r.recommendation_code,r.action_target_code,r.rejection_tags_json,r.task_id,t.production_batch_id,
        COALESCE(pb.start_time,pb.end_time,t.updated_at,t.created_at) AS event_time
      FROM recommendations r JOIN analysis_tasks t ON t.id=r.task_id
      LEFT JOIN production_batches pb ON pb.id=t.production_batch_id
      WHERE t.target_summary LIKE ? AND r.rejection_tags_json IS NOT NULL
      ORDER BY r.id LIMIT 120`).all(`${DEMO_NOTE}：任务%`) as Array<{
      recommendation_code: string; action_target_code: string | null; rejection_tags_json: string; task_id: number; production_batch_id: string | null;
      event_time: string | null;
    }>;
    const insertEdge = db.prepare(`INSERT OR IGNORE INTO causal_edges
      (parent,child,p_value,sample_count,edge_type,updated_at) VALUES (?,?,?,?,?,?)`);
    // R29：`p_value` 恒 0.01、`sample_count` 恒 300 是写死的假统计量——R26 修了同表的
    // parent 多样性，却没动这两列，于是每条因果边都携带完全相同的显著性。这里改成
    // 真有出处：sample_count 是该控制量在语料中的真实建议条数，p_value 是「该目标的
    // 驳回率是否偏离全语料基线」的二项检验（正态近似）结果，可由同一份数据复算。
    const corpusStats = db.prepare(`SELECT COUNT(*) AS total,
        SUM(CASE WHEN expert_decision_status='rejected' THEN 1 ELSE 0 END) AS rejected
      FROM recommendations`).get() as { total: number; rejected: number };
    const baselineRate = Number(corpusStats.total) > 0
      ? Number(corpusStats.rejected) / Number(corpusStats.total) : 0;
    const targetStats = db.prepare(`SELECT action_target_code AS code, COUNT(*) AS total,
        SUM(CASE WHEN expert_decision_status='rejected' THEN 1 ELSE 0 END) AS rejected
      FROM recommendations WHERE action_target_code IS NOT NULL GROUP BY action_target_code`)
      .all() as Array<{ code: string; total: number; rejected: number }>;
    const edgeEvidence = new Map(targetStats.map(row => {
      const n = Number(row.total);
      const observedRate = n > 0 ? Number(row.rejected) / n : 0;
      const variance = baselineRate * (1 - baselineRate);
      const z = n > 0 && variance > 0
        ? Math.abs(observedRate - baselineRate) / Math.sqrt(variance / n) : 0;
      // 双侧 p = 2(1 − Φ(|z|))，Φ 用 erf 的 Abramowitz–Stegun 7.1.26 近似。
      const pValue = Number(twoSidedPValue(z).toFixed(6));
      return [row.code, { sampleCount: n, pValue }];
    }));
    for (const row of rejected) {
      let tags: unknown;
      try { tags = JSON.parse(row.rejection_tags_json); } catch { tags = []; }
      const values = Array.isArray(tags) ? tags.map(String).filter(Boolean) : [];
      for (const tag of values.slice(0, 2)) {
        const child = `${MARKER}:${tag}`.slice(0, 64);
        // R26：因果边的父节点必须来自这条建议实际针对的控制量；不能把
        // 多目标闭环压成一个固定 h101 父节点后再把“有边”当成多样性。
        const parent = row.action_target_code || 'h101_outlet_temp';
        const evidence = edgeEvidence.get(parent);
        if (!evidence) throw new Error(`R29 因果边父节点 ${parent} 没有对应的建议统计，拒绝写入编造的 p 值`);
        insertEdge.run(parent, child, evidence.pValue, evidence.sampleCount,
          'SYNTHETIC_DEMO_REJECTION', row.event_time || new Date().toISOString());
        markRows(db, 'causal_edges', 'parent=? AND child=?', parent, child);
      }
    }

    const windowRows = db.prepare(`SELECT id,batch_id,window_type,window_start
      FROM batch_process_windows WHERE batch_id LIKE ? ORDER BY window_start LIMIT 240`).all(`${MARKER}-BATCH-%`) as Array<{
      id: string; batch_id: string; window_type: string; window_start: string;
    }>;
    const insertCluster = db.prepare(`INSERT INTO cp_cluster_labels
      (feature_hash,cluster_id,distance_to_center,n_clusters_total,assigned_at) VALUES (?,?,?,?,?)`);
    for (const [index, row] of windowRows.entries()) {
      const clusterId = row.window_type === 'steady' ? 0 : row.window_type === 'ramp' ? 1 : 2;
      insertCluster.run(sha256(JSON.stringify({ pack: PACK_ID, window_id: row.id, window_type: row.window_type })),
        clusterId, Number(((index % 17) / 10).toFixed(3)), 3, row.window_start);
      const inserted = db.prepare('SELECT id FROM cp_cluster_labels WHERE feature_hash=?').get(
        sha256(JSON.stringify({ pack: PACK_ID, window_id: row.id, window_type: row.window_type })),
      ) as { id: number } | undefined;
      if (inserted) markRows(db, 'cp_cluster_labels', 'id=?', inserted.id);
    }

    const featureFields = [...Object.values(TAG_TO_FIELD), ...TARGET_FIELDS];
    const insertFeature = db.prepare(`INSERT OR IGNORE INTO feature_lineage
      (feature_code,feature_name,source_table,transformation,added_at,model_version_range)
      VALUES (?,?,?,?,?,?)`);
    for (const field of featureFields) {
      insertFeature.run(field, field, 'ml_training_snapshots',
        `SYNTHETIC_DEMO recordTrainingSnapshot + ${field.includes('prod_') ? 'verified_label' : 'historian_window'} alignment`,
        new Date().toISOString(), JSON.stringify({ from: MODEL_SCHEMA_VERSION, to: MODEL_SCHEMA_VERSION }));
      markRows(db, 'feature_lineage', 'feature_code=?', field);
    }

    // 训练快照的来源引用全部来自本次导入的生产批次、稳态窗、回执和血缘，
    // 让 M5 的 assertSourceRefExists() 真正校验这一段，而不是只写一张快照表。
    const trainingRun = db.prepare('SELECT training_run_evidence_id FROM ml_model_registry WHERE id=?').get(modelId) as { training_run_evidence_id: number } | undefined;
    const sampleRows = db.prepare(`SELECT w.id AS window_id,w.batch_id,w.window_start,w.window_end,
        s.batch_id AS import_batch_id
      FROM batch_process_windows w
      JOIN steady_state_windows s ON s.window_id=w.steady_state_window_id
      WHERE w.batch_id LIKE ? ORDER BY w.window_start LIMIT 120`).all(`${MARKER}-BATCH-%`) as Array<{
      window_id: string; batch_id: string; window_start: string; window_end: string; import_batch_id: number;
    }>;
    const findLineage = db.prepare(`SELECT id,current_value_json FROM data_lineage_records
      WHERE batch_id=? AND field_code=? AND verification_status IN ('VERIFIED','APPROVED')
      ORDER BY id LIMIT 1`);
    const samples = sampleRows.map((row, index) => {
      const targets: Record<string, number> = {};
      const lineageIds: string[] = [];
      for (const field of TARGET_FIELDS) {
        const line = findLineage.get(row.batch_id, field) as { id: string; current_value_json: string } | undefined;
        if (!line) continue;
        lineageIds.push(line.id);
        try {
          const parsed = JSON.parse(line.current_value_json);
          const value = typeof parsed === 'number' ? parsed : Number(parsed);
          if (Number.isFinite(value)) targets[field] = value;
        } catch { /* 当前行无可用数值时由快照内容如实省略 */ }
      }
      return {
        ...Object.fromEntries(Object.values(TAG_TO_FIELD).map((field, fieldIndex) => [field, 500 + ((index + fieldIndex) % 11)])),
        ...targets,
        _production_batch_id: row.batch_id,
        _steady_state_window_id: row.window_id,
        _source_import_receipt_ids: [row.import_batch_id],
        _source_lineage_ids: lineageIds,
        _task_id: taskIds[index % taskIds.length],
        _sampled_at: row.window_start,
        _label_identity: `${row.batch_id}:verified:${row.window_start}`,
      };
    });
    if (samples.length > 0) {
      const snapshot = recordTrainingSnapshot({
        processCode: PROCESS_CODE,
        samples,
        featureFieldCodes: Object.values(TAG_TO_FIELD),
        targetFieldCodes: TARGET_FIELDS,
        qualityRuleVersion: 'v65-synthetic-quality-1',
        codeVersion: 'v65-seed-factory',
        modelSchemaVersion: MODEL_SCHEMA_VERSION,
        createdByName: DEMO_ACTOR,
        consumers: trainingRun ? [{ type: 'TRAINING_RUN', id: trainingRun.training_run_evidence_id }] : undefined,
      });
      markRows(db, 'ml_training_snapshots', 'snapshot_id=?', snapshot.snapshot_id);
      markRows(db, 'ml_pool_samples', 'snapshot_id=?', snapshot.snapshot_id);
      markRows(db, 'ml_lineage_consumptions', 'snapshot_id=?', snapshot.snapshot_id);
    }

    // 训练快照之后才让能力门读取 closed-loop 预测事实；用实际批次数生成独立的证据标签。
    if (batches.length === 0 || nRows(db, 'ml_prediction_results') === 0) {
      throw new Error('S5 闭环预测事实未生成：缺少真实 task/feedback service 链路产物');
    }
  }

  /** S11：建立月度价格版本并让批次核算服务按批次时点消费。 */
  /** S11: seed a three-year historical audit prefix before current audit writes. */
  private ensureHistoricalAuditTimeline(): void {
    const db = getDatabase();
    if (nRows(db, 'audit_logs') > 0) return;
    const eventKinds = ['INGEST', 'QUALITY_REVIEW', 'LINEAGE_CHECK', 'OPERATOR_REVIEW'] as const;
    for (let month = 0; month < 36; month += 1) {
      const monthStart = Date.UTC(2023, 4 + month, 1);
      for (const [eventIndex, eventKind] of eventKinds.entries()) {
        const effectiveAt = new Date(monthStart + eventIndex * 7 * DAY_MS).toISOString();
        auditRepository.writeAuditLog({
          action_code: `V65_SYNTHETIC_DEMO_HISTORICAL_AUDIT_${eventKind}`,
          action_target_type: 'system',
          action_target_id: month * eventKinds.length + eventIndex + 1,
          operator_name: DEMO_ACTOR,
          detail_json: JSON.stringify({ pack_id: PACK_ID, data_origin: DATA_ORIGIN, month, event_kind: eventKind }),
          created_at: effectiveAt,
        });
      }
    }
  }

  /**
   * R30：账套与月度价格与任务无关，拆出来供**反馈生成之前**调用。
   *
   * 执行反馈要落 `feedback_evidence_status='COMPLETE'`，产品自己的判据
   * （execution-feedback-workflow-service）要求 actual_energy 与 actual_revenue 都非空；
   * 而 `updateTaskFeedbackSampleClass()` 明确拒绝把证据不完整的反馈评为 A 类训练样本。
   * 价格若晚于反馈生成，反馈就只能落 PARTIAL，A 类样本随之归零、sop_envelope 变为
   * 不可运行——旧语料能过这道门，正是因为它在载荷全空的情况下把状态写死成 COMPLETE。
   * 幂等：`ensureEconomicTimeline()` 仍会再调一次，重复调用不产生新账套。
   */
  private ensureEconomicPriceBook(): number {
    return this.ensureEconomicTimeline(undefined, undefined, undefined);
  }

  private ensureEconomicTimeline(batches?: BatchRef[], taskIds?: number[], adminId?: number): number {
    const db = getDatabase();
    const bookName = `${DEMO_NOTE}：needle_coke 3y 月度账套`;
    let book = db.prepare('SELECT id FROM econ_price_books WHERE name=? ORDER BY id LIMIT 1').get(bookName) as { id: number } | undefined;
    if (!book) {
      const created = db.prepare(`INSERT INTO econ_price_books
        (name,currency,is_active,effective_from,note,pack_id,data_origin) VALUES (?,'CNY',1,?,?,?,?)`).run(
        bookName, '2023-09-01', `S11 ${DEMO_NOTE}；仅用于本地演示，不代表真实市场价格。`, PACK_ID, DATA_ORIGIN,
      );
      book = { id: Number(created.lastInsertRowid) };
    }
    markRows(db, 'econ_price_books', 'id=?', book.id);
    db.prepare('UPDATE econ_price_books SET is_active=0 WHERE id<>? AND name LIKE ?').run(book.id, `${DEMO_NOTE}%`);

    const ensureItem = db.prepare(`INSERT OR IGNORE INTO econ_items
      (item_code,item_type,name,default_unit,note,pack_id,data_origin) VALUES (?,?,?,?,?,?,?)`);
    const items = [
      ['v65_feed_quantity', 'raw', 'V6.5 演示原料量', 't'],
      ['v65_fuel_quantity', 'energy', 'V6.5 演示燃料量', 'Nm3'],
      ['v65_product_quantity', 'product', 'V6.5 演示针状焦产量', 't'],
    ] as const;
    for (const [code, type, name, unit] of items) {
      ensureItem.run(code, type, name, unit, MARKER, PACK_ID, DATA_ORIGIN);
      markRows(db, 'econ_items', 'item_code=?', code);
    }
    const economicFields = [
      ['v65_feed_quantity', 'V6.5 演示原料量', 't', 'raw_material'],
      ['v65_fuel_quantity', 'V6.5 演示燃料量', 'Nm3', 'process'],
      ['v65_product_quantity', 'V6.5 演示针状焦产量', 't', 'product'],
    ] as const;
    for (const [fieldCode, fieldName, unit, category] of economicFields) {
      graphRepository.upsertField({
        field_code: fieldCode, field_name: fieldName, unit, data_type: 'number',
        field_category: category, standard_field_type: 'number', sensitivity_level: 'low',
        masking_required: 0, constraint_type: 'soft', description: `${DEMO_NOTE}：S11 计价量（仅演示）`,
        process_code: PROCESS_CODE, variable_type: 'Economic', variable_role: 'DERIVED',
        can_ml_input: 0, can_econ_input: 1, safe_range_min: 0, safe_range_max: 1_000_000,
      });
      markRows(db, 'field_dictionary', 'field_code=?', fieldCode);
    }
    const ensureLink = db.prepare(`INSERT INTO econ_field_links
      (field_code,item_code,link_role,required_for_formal_calc,measurement_role,pricing_eligibility,formula_id,pack_id,data_origin)
      VALUES (?,?,?,1,'quantity','direct',NULL,?,?)
      ON CONFLICT(field_code) DO UPDATE SET item_code=excluded.item_code,link_role=excluded.link_role,
        required_for_formal_calc=1,measurement_role='quantity',pricing_eligibility='direct',formula_id=NULL,
        pack_id=excluded.pack_id,data_origin=excluded.data_origin`);
    ensureLink.run('v65_feed_quantity', 'v65_feed_quantity', 'consume', PACK_ID, DATA_ORIGIN);
    ensureLink.run('v65_fuel_quantity', 'v65_fuel_quantity', 'consume', PACK_ID, DATA_ORIGIN);
    ensureLink.run('v65_product_quantity', 'v65_product_quantity', 'output', PACK_ID, DATA_ORIGIN);
    for (const field of ['v65_feed_quantity', 'v65_fuel_quantity', 'v65_product_quantity']) {
      markRows(db, 'econ_field_links', 'field_code=?', field);
    }
    // R34（种子侧落地）：db-seeds-demo.ts 的 `seedDemoFieldLinks()` 把 `h101_outlet_temp`
    // （加热炉出口温度，℃）错绑到了 `demo_grid_electricity`（外购电，kWh）——一个温度
    // 字段被当成电力消耗量登记。这条脏映射此前从未被真正验证过：`task_process_metric_values`
    // 对闭环任务这批数据一直是空的，`economic-calc-service` 的字段绑定扫描找不到值，
    // 悄悄跳过。现在 R34 要求每条 metric 类建议都必须有真实的"提出时刻当前值"留痕，
    // createFeedbackForTask 会为 h101_outlet_temp 真的写入任务级过程事实——这条脏映射
    // 立刻现形：`batchEconomicAccountingService.create()` 对命中的任务判
    // `NON_QUANTITY_FIELD`（"加热炉出口温度"是温度指标，不是可以直接乘单价的数量），
    // ACTUAL 经济核算直接失败。
    // seed-factory 不能修改 `db-seeds-demo.ts`（不在本工具的文件边界内），但这里本来就是
    // 经济链路的自愈步骤——摘掉这条从未生效过、语义本就不成立的映射，不影响任何
    // 已验证行为（`test/domains/seed-lineage-demo.js` 只断言 `demo_grid_electricity`
    // 这个条目存在，不依赖它绑定在哪个字段上）。
    //
    // 主协调者补充（2026-08-18，R37 集成时）：**同一行错误共有六条，只摘炸掉的那一条是
    // 「修复只到被点名的那一列」。** 实测 `seedDemoFieldLinks()` 登记的六条全部把**强度量**
    // （密度 g/cm³、热值 MJ/Nm³、温度 ℃）当成消耗/产出**数量**绑定，没有一条能通过
    // `economic-calc-service` 的数量字段判据；它们在库里显示为 `measurement_role='unreviewed'`
    // + `pricing_eligibility='blocked'`，而这两个值是**列默认值**（INSERT 只给了四个字段），
    // 不是刻意设的「演示阻断态」——源码处是一张没有任何意图说明的裸列表。
    //   · `t101_settling_temp` 与 `h101_outlet_temp` 同属演示过程字段，语料一旦填值就会
    //     以完全相同的方式炸掉 ACTUAL 核算，只摘一条等于把同一颗雷留到下一次生成。
    //   · V6.5 语料自己已有经审核的 `v65_*` 数量绑定（`quantity`/`direct`，见上方三行），
    //     这六条在本语料里是另一套种子的遗留噪声，摘掉不减少任何可验证能力。
    // 根因在 `db-seeds-demo.ts`（不在本工具边界内，且正确修法是给演示种子补真正的数量
    // 字段——进料 t / 燃料 Nm³ / 产量 t——属产品内容决策），已登记为 R40 待裁定；
    // 此处只负责让本语料干净。
    const staleDemoLinks: Array<[string, string]> = [
      ['rm_fcc_slurry_density_20', 'demo_fcc_slurry'],
      ['rm_fuel_gas_heat_value', 'demo_fuel_gas'],
      ['h101_outlet_temp', 'demo_grid_electricity'],
      ['t101_settling_temp', 'demo_steam'],
      ['prod_needle_coke_true_density', 'demo_needle_coke'],
      ['prod_light_hc_density_20', 'demo_light_hc'],
    ];
    const dropStaleLink = db.prepare(`DELETE FROM econ_field_links WHERE field_code=? AND item_code=?`);
    for (const [fieldCode, itemCode] of staleDemoLinks) dropStaleLink.run(fieldCode, itemCode);

    const insertPrice = db.prepare(`INSERT OR REPLACE INTO econ_prices
      (book_id,item_code,unit_price,unit,effective_at,pack_id,data_origin) VALUES (?,?,?,?,?,?,?)`);
    for (let month = 0; month < 36; month++) {
      const date = new Date(Date.UTC(2023, 8 + month, 1));
      const effectiveAt = date.toISOString();
      insertPrice.run(book.id, 'v65_feed_quantity', 3200 + (month % 6) * 35, 't', effectiveAt, PACK_ID, DATA_ORIGIN);
      insertPrice.run(book.id, 'v65_fuel_quantity', 2.6 + (month % 5) * 0.08, 'Nm3', effectiveAt, PACK_ID, DATA_ORIGIN);
      insertPrice.run(book.id, 'v65_product_quantity', 11800 + (month % 7) * 120, 't', effectiveAt, PACK_ID, DATA_ORIGIN);
      // dashboard:sceneSummary 的 active-book 覆盖语义面向 econ_items 全集；
      // 内置六个针状焦演示经济维度虽然来自旧演示账套，也必须在当前 active
      // synthetic book 中有明确的月度价格，不能靠切换账套或放宽缺价阈值掩盖。
      insertPrice.run(book.id, 'demo_fcc_slurry', 3200 + (month % 6) * 35, 't', effectiveAt, PACK_ID, DATA_ORIGIN);
      insertPrice.run(book.id, 'demo_fuel_gas', 2.6 + (month % 5) * 0.08, 'Nm3', effectiveAt, PACK_ID, DATA_ORIGIN);
      insertPrice.run(book.id, 'demo_grid_electricity', 0.72 + (month % 4) * 0.02, 'kWh', effectiveAt, PACK_ID, DATA_ORIGIN);
      insertPrice.run(book.id, 'demo_light_hc', 5200 + (month % 5) * 70, 't', effectiveAt, PACK_ID, DATA_ORIGIN);
      insertPrice.run(book.id, 'demo_needle_coke', 11800 + (month % 7) * 120, 't', effectiveAt, PACK_ID, DATA_ORIGIN);
      insertPrice.run(book.id, 'demo_steam', 220 + (month % 6) * 4, 't', effectiveAt, PACK_ID, DATA_ORIGIN);
    }

    // 只发布账套/价格时到此为止（ensureEconomicPriceBook 的调用形态）。
    if (!batches || !taskIds || adminId === undefined) return book.id;

    const insertRaw = db.prepare(`INSERT INTO task_raw_materials
      (task_id,material_type_code,material_type_name,material_batch_code,supplier_code,source_note,is_replaceable,procurement_constraint,raw_note,pack_id,data_origin)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
    const insertRawMetric = db.prepare(`INSERT INTO task_raw_material_metric_values
      (task_id,task_raw_material_id,field_code,field_name,value_number,value_text,unit,is_external_send,expert_comment,sampled_at,data_source,pack_id,data_origin)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    const insertProduct = db.prepare(`INSERT INTO task_product_result_values
      (task_id,field_code,field_name,current_value_number,target_value_number,actual_value_number,current_value_text,target_value_text,actual_value_text,deviation_value,grade_result,conclusion_flag,unit,sampled_at,data_source,pack_id,data_origin)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    const taskBatch = db.prepare(`SELECT t.production_batch_id,t.created_at,p.start_time
      FROM analysis_tasks t LEFT JOIN production_batches p ON p.id=t.production_batch_id WHERE t.id=?`) as unknown as {
      get: (id: number) => { production_batch_id: string; created_at: string; start_time: string } | undefined
    };
    const taskValues = taskIds
      .filter((_, index) => index % Math.max(1, Math.floor(taskIds.length / 36)) === 0)
      .slice(0, 36)
      .map((taskId, index) => {
      const batch = taskBatch.get(taskId);
      if (!batch?.production_batch_id) return null;
      const existing = db.prepare('SELECT id FROM task_raw_materials WHERE task_id=? AND material_type_code=?').get(taskId, 'v65_synthetic_feed') as { id: number } | undefined;
      const rawId = existing?.id ?? Number(insertRaw.run(taskId, 'v65_synthetic_feed', 'V6.5 演示原料', `V65-FEED-${index + 1}`, 'V65-SUPPLIER', MARKER, 1, 'SYNTHETIC_DEMO', MARKER, PACK_ID, DATA_ORIGIN).lastInsertRowid);
      markRows(db, 'task_raw_materials', 'id=?', rawId);
      if (!db.prepare('SELECT 1 FROM task_raw_material_metric_values WHERE task_id=? AND field_code=?').get(taskId, 'v65_feed_quantity')) {
        insertRawMetric.run(taskId, rawId, 'v65_feed_quantity', 'V6.5 演示原料量', 520 + (index % 7), null, 't', 0, MARKER, batch.start_time, 'SYNTHETIC_DEMO', PACK_ID, DATA_ORIGIN);
      }
      if (!db.prepare('SELECT 1 FROM task_raw_material_metric_values WHERE task_id=? AND field_code=?').get(taskId, 'v65_fuel_quantity')) {
        insertRawMetric.run(taskId, rawId, 'v65_fuel_quantity', 'V6.5 演示燃料量', 680 + (index % 11) * 4, null, 'Nm3', 0, MARKER, batch.start_time, 'SYNTHETIC_DEMO', PACK_ID, DATA_ORIGIN);
      }
      if (!db.prepare('SELECT 1 FROM task_product_result_values WHERE task_id=? AND field_code=?').get(taskId, 'v65_product_quantity')) {
        insertProduct.run(taskId, 'v65_product_quantity', 'V6.5 演示针状焦产量', 500, 500, 500 + (index % 9), null, null, null,
          index % 9, 'A', 'PASS', 't', batch.start_time, 'SYNTHETIC_DEMO', PACK_ID, DATA_ORIGIN);
      }
      markRows(db, 'task_raw_material_metric_values', 'task_id=? AND data_source=?', taskId, 'SYNTHETIC_DEMO');
      markRows(db, 'task_product_result_values', 'task_id=? AND data_source=?', taskId, 'SYNTHETIC_DEMO');
      return taskId;
    }).filter((id): id is number => id !== null);

    // ACTUAL 经济账的正式入口要求每个计价量都有同批次 OBSERVED + VERIFIED 血缘。
    // 这些量仍然是合成演示事实，但必须通过既有 data_lineage_records 合约落库，不能
    // 只写 task_* 展示表后把它们伪装成已核验的生产事实。
    const insertEconomicLineage = db.prepare(`INSERT INTO data_lineage_records
      (id,entity_type,entity_id,field_code,value_kind,acquisition_source,verification_status,quality_grade,
       source_system,source_tag,source_record_id,source_file_sha256,source_locator,import_batch_id,
       source_declared_by,source_declared_at,verified_by,verified_at,verification_note,original_value_json,
       current_value_json,unit,timestamp,quality_code,batch_id,version,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    const rawMetricRows = db.prepare(`SELECT field_code,value_number,unit,sampled_at
      FROM task_raw_material_metric_values WHERE task_id=? ORDER BY id`).all.bind(
      db.prepare(`SELECT field_code,value_number,unit,sampled_at
        FROM task_raw_material_metric_values WHERE task_id=? ORDER BY id`),
    ) as unknown as (taskId: number) => Array<{ field_code: string; value_number: number | null; unit: string | null; sampled_at: string | null }>;
    const productMetricRows = db.prepare(`SELECT field_code,actual_value_number AS value_number,unit,sampled_at
      FROM task_product_result_values WHERE task_id=? ORDER BY id`).all.bind(
      db.prepare(`SELECT field_code,actual_value_number AS value_number,unit,sampled_at
        FROM task_product_result_values WHERE task_id=? ORDER BY id`),
    ) as unknown as (taskId: number) => Array<{ field_code: string; value_number: number | null; unit: string | null; sampled_at: string | null }>;
    for (const taskId of taskValues) {
      const task = taskBatch.get(taskId);
      if (!task?.production_batch_id || !task.start_time) continue;
      const values = [...rawMetricRows(taskId), ...productMetricRows(taskId)]
        .filter((row): row is { field_code: string; value_number: number; unit: string | null; sampled_at: string | null } =>
          Number.isFinite(row.value_number));
      for (const value of values) {
        const lineageId = `${MARKER}-ECON-${task.production_batch_id}-${value.field_code}`;
        const exists = db.prepare('SELECT 1 FROM data_lineage_records WHERE id=?').get(lineageId);
        if (exists) continue;
        const timestamp = value.sampled_at || task.start_time;
        insertEconomicLineage.run(
          lineageId, 'production_batch', task.production_batch_id, value.field_code, 'OBSERVED', 'INTERNAL', 'VERIFIED', 'A',
          MARKER, value.field_code, `${MARKER}-ECON-TASK-${taskId}`, MARKER, `task:${taskId}#${value.field_code}`, null,
          MARKER, `${timestamp}`, MARKER, `${timestamp}`, 'V6.5 合成经济计量值已核验（仅演示）', JSON.stringify(value.value_number),
          JSON.stringify(value.value_number), value.unit, `${timestamp}`, 'GOOD', task.production_batch_id, 1, new Date().toISOString(),
        );
        markRows(db, 'data_lineage_records', 'id=?', lineageId);
      }
    }

    const calculationTasks = taskValues.slice(0, Math.min(48, taskValues.length));
    for (const taskId of calculationTasks) {
      const task = db.prepare('SELECT production_batch_id FROM analysis_tasks WHERE id=?').get(taskId) as { production_batch_id: string };
      const run = batchEconomicAccountingService.create({ task_id: taskId, calculation_type: 'ACTUAL', price_book_id: book.id });
      if (run.status !== 'COMPLETE') {
        throw new Error(`S11 经济核算未完成：${taskId} ${run.status} ${JSON.stringify(run.missing_declarations || [])}`);
      }
      markRows(db, 'economic_calculation_runs', 'id=?', run.id);
      const snap = economicCalcService.snapshot(taskId, book.id);
      markRows(db, 'econ_calc_snapshots', 'id=?', snap.id);
      if (!task.production_batch_id) throw new Error(`S11 任务未绑定批次：${taskId}`);
    }
    if (calculationTasks.length === 0 || nRows(db, 'econ_calc_snapshots') === 0) {
      throw new Error('S11 未生成经济计算快照');
    }

    // 主库保留近 90 天审计事实，归档库保留历史前缀；历史审计行由当前服务的追加写入口生成。
    for (const [index, taskId] of taskValues.entries()) {
      auditRepository.writeAuditLog({
        action_code: 'V65_SYNTHETIC_DEMO_ECON_AUDIT', action_target_type: 'analysis_tasks', action_target_id: taskId,
        operator_name: DEMO_ACTOR,
        detail_json: JSON.stringify({ pack_id: PACK_ID, data_origin: DATA_ORIGIN, task_id: taskId, sequence: index }),
      });
    }
    // 归档维护本身只搬运真实超过 90 天的审计前缀；生成器不直接 UPDATE/DELETE audit_logs。
    return book.id;
  }

  /**
   * R23：把一小组具有真实任务窗、窗口聚合血缘、模型预测和 ACTUAL 经济账的任务
   * 送入生产自动发布入口。legacy v1 快照仍作为历史红态底账保留；这里新增的 v2
   * 行才是可以由 C1/N1 逐维复核的合成演示证据，不能外推成现场结论。
   */
  private publishSeedEvidenceSnapshots(modelId: number, adminId: number): number {
    const db = getDatabase();
    const rows = db.prepare(`SELECT r.task_id,t.production_batch_id,b.start_time,b.end_time,
        b.data_quality_grade,w.window_start,w.window_end
      FROM economic_calculation_runs r
      JOIN analysis_tasks t ON t.id=r.task_id
      JOIN production_batches b ON b.id=t.production_batch_id
      JOIN batch_process_windows w ON w.batch_id=b.id AND w.process_code=b.process_code
      WHERE r.calculation_type='ACTUAL' AND r.status='COMPLETE'
        AND r.economic_result_layer='PRODUCTION_ACTUAL'
        AND t.target_summary LIKE ? AND b.status='confirmed'
        AND b.data_quality_grade IN ('A','B')
      ORDER BY t.id,r.created_at DESC`).all(`${DEMO_NOTE}：%`) as Array<{
        task_id: number; production_batch_id: string; start_time: string; end_time: string;
        data_quality_grade: string | null; window_start: string; window_end: string;
      }>;
    const unique = new Map<number, typeof rows[number]>();
    for (const row of rows) if (!unique.has(row.task_id)) unique.set(row.task_id, row);
    const candidates = [...unique.values()].slice(0, 36);
    if (candidates.length === 0) throw new Error('R23 没有可用于真实 v2 证据链的 ACTUAL 经济任务');

    let nonBlocked = 0;
    for (const candidate of candidates) {
      const points = readSeedHistorianPoints(db, { start: candidate.window_start, end: candidate.window_end });
      const statsByField = new Map<string, { count: number; mean: number; meanSq: number }>();
      for (const point of points) {
        const row = statsByField.get(point.fieldCode) ?? { count: 0, mean: 0, meanSq: 0 };
        row.count++;
        row.mean += point.value;
        row.meanSq += point.value * point.value;
        statsByField.set(point.fieldCode, row);
      }
      const statsRows = [...statsByField.entries()].map(([field_code, row]) => ({
        field_code, count: row.count, mean: row.mean / row.count, mean_sq: row.meanSq / row.count,
      }));
      if (statsRows.length === 0) throw new Error(`R23 任务 ${candidate.task_id} 的证据窗没有 historian 统计事实`);
      const stats: Record<string, FieldWindowStats> = {};
      for (const row of statsRows) {
        const variance = Math.max(0, row.mean_sq - row.mean * row.mean);
        stats[row.field_code] = { mean: row.mean, std: Math.sqrt(variance), slope: 0, n: row.count };
      }
      const importBatchIds = [...new Set(points.flatMap(point => point.sources.map(source => source.receiptId)))]
        .filter(id => Number.isSafeInteger(id) && id > 0).sort((a, b) => a - b);
      persistTaskEvidenceWindow(db, candidate.task_id, candidate.window_start, candidate.window_end, 'batch_process_window');
      // R41：这里原来的守卫是「`task_process_metric_values` 一行都没有才整窗落表」，
      // 它默认任务值表要么是空的、要么已经被整窗填满过。R34 在 `createFeedbackForTask`
      // 里补的「提出时刻权威当前值」回填打破了这个前提——它先于本方法往同一批任务写
      // **单个**建议目标字段（`suggestionTargetForFeedback()` 在四个控制量之间轮转），
      // 于是守卫被顶掉、整窗事实不再落表，快照冻结下来的 facts 里只剩那一个字段。
      // 而本方法给 C1 的 `consumer_refs.target_field_code` 恒为 `h101_outlet_temp`；
      // 该字段不在 facts 里时，N1 的 MV 维如实判 `NON_MV` 并把快照短路成 `BLOCKED`
      // （`production-evidence-gate-service.ts` 的 `dims.mv !== 'MV_ACTIONABLE'`）。
      // **判据没错，是语料只喂了一个字段**，所以修在这里而不是放宽产品判据。
      //
      // 改法是按字段补齐而不是按"表空不空"决定：已经在四张任务值表里出现过的字段一律
      // 不重写（同一字段出现两行会被 C1 判 `C1_FACT_AMBIGUOUS`，整份快照发不出来），
      // 缺的才用同一个 `fillTaskFromWindowStats()` 入口补上——落表口径仍然只有一份。
      // 两条路径的窗口是同一个（批次起止 === `batch_process_windows` 起止，实测逐条相等），
      // 所以补齐出来的事实与旧语料整窗落表的结果一致，不是"两个窗口拼一份证据"。
      const existingFactFields = new Set<string>();
      for (const sql of [
        'SELECT DISTINCT field_code AS code FROM task_process_metric_values WHERE task_id=?',
        'SELECT DISTINCT field_code AS code FROM task_raw_material_metric_values WHERE task_id=?',
        'SELECT DISTINCT field_code AS code FROM task_product_result_values WHERE task_id=?',
        'SELECT DISTINCT result_code AS code FROM task_stage_result_values WHERE task_id=?',
      ]) {
        for (const row of db.prepare(sql).all(candidate.task_id) as Array<{ code: string }>) {
          if (typeof row.code === 'string' && row.code) existingFactFields.add(row.code);
        }
      }
      const missingStats: Record<string, FieldWindowStats> = {};
      for (const [fieldCode, fieldStats] of Object.entries(stats)) {
        if (!existingFactFields.has(fieldCode)) missingStats[fieldCode] = fieldStats;
      }
      if (Object.keys(missingStats).length > 0) {
        const win: SteadyWindow = {
          window_id: -1, batch_id: null, win_start: candidate.window_start, win_end: candidate.window_end,
          stats_json: '{}', status: 'confirmed', task_id: candidate.task_id,
          created_at: candidate.window_start, process_code: PROCESS_CODE,
        };
        historianImportService.fillTaskFromWindowStats(candidate.task_id, missingStats, win, {
          productionBatchId: candidate.production_batch_id,
          upstreamImportBatchIds: importBatchIds,
          performedBy: DEMO_ACTOR,
        });
        // `fillTaskFromWindowStats()` 没有"复用任务既有层级"的入口，每次调用都新建一整套
        // area/stage/unit。补齐缺失字段是第二次调用，于是同一个装置区会在任务详情里出现
        // 两次（实测 3 区变 4 区）。把层级按业务码合并回一份，形状与"一次整窗落表"的旧
        // 语料完全一致；值行一条不动，只改它们指向的层级外键。
        mergeDuplicateTaskStructure(db, candidate.task_id);
      }

      // 经济量是任务值表中的 OBSERVED 事实；它们不经过窗口聚合器，故在同一发布前
      // 显式登记 task consumer，满足 C1 对每条 lineage 的消费证明。
      const economicLineages = db.prepare(`SELECT id FROM data_lineage_records
        WHERE entity_type='production_batch' AND entity_id=? AND batch_id=?
          AND field_code IN ('v65_feed_quantity','v65_fuel_quantity','v65_product_quantity')
        ORDER BY field_code,id`).all(candidate.production_batch_id, candidate.production_batch_id) as Array<{ id: string }>;
      if (economicLineages.length > 0) {
        recordConsumption({ lineageIds: economicLineages.map(row => row.id), consumerType: 'task',
          consumerId: String(candidate.task_id), purpose: 'v65_evidence_snapshot' }, db);
      }

      const already = db.prepare(`SELECT id,evidence_status FROM production_evidence_snapshots
        WHERE snapshot_contract_version=2 AND task_id=? AND batch_id=? ORDER BY created_at DESC,id DESC LIMIT 1`)
        .get(candidate.task_id, candidate.production_batch_id) as { id: string; evidence_status: string } | undefined;
      if (!already) {
        const outcome = autopublishEvidenceSnapshot(db, {
          task_id: candidate.task_id, batch_id: candidate.production_batch_id, process_code: PROCESS_CODE,
          window_start: candidate.window_start, window_end: candidate.window_end,
          model_registry_ids: [modelId],
          consumer_refs: { target_field_code: 'h101_outlet_temp', source: 'v65_seed_factory_r23', pack_id: PACK_ID },
          actor_user_id: adminId, actor_name: MARKER, actor_role: 'admin',
        });
        const published = db.prepare('SELECT evidence_status FROM production_evidence_snapshots WHERE id=?').get(outcome.snapshot_id) as { evidence_status: string } | undefined;
        if (!published) throw new Error(`R23 快照 ${outcome.snapshot_id} 写入后不可读`);
        if (published.evidence_status !== 'BLOCKED') nonBlocked += 1;
      } else if (already.evidence_status !== 'BLOCKED') {
        nonBlocked += 1;
      }
    }
    markRows(db, 'production_evidence_snapshots', 'batch_id IN (SELECT id FROM production_batches WHERE source_system=?) AND snapshot_contract_version=2', MARKER);
    if (nonBlocked === 0) throw new Error('R23 v2 快照全部仍为 BLOCKED：N1 未接通真实七维事实');
    return nonBlocked;
  }

  /**
   * R30：给语料里的建议装配「携证据」面。
   *
   * 为什么是**独立一遍**而不是在建议插入的那一刻做：专家经验由
   * `ensureClosedLoopArtifacts()` 在整条任务链跑完之后才成批生成
   * （`persistForTask` → `confirm`），案例复盘也依赖
   * `completeReview()`。若在插入时装配，检索到的经验库几乎是空的——实测 902 条建议里
   * 只有 1 条能引到经验，等于把"机制无数据"从一列挪到另一列。
   *
   * 分两遍**不会**让引用失真：装配器要求被引用的经验/案例，其**来源任务的业务时刻
   * 早于这条建议的提出时刻**（见 recommendation-evidence-service），门也逐条复核这一点。
   * 换句话说，检索发生在什么时候不重要，检索到的内容始终只包含"这条建议提出之前
   * 就已经存在的事实"。
   */
  private attachSeedRecommendationEvidence(): number {
    const db = getDatabase();
    const ids = (db.prepare('SELECT id FROM recommendations WHERE pack_id=? ORDER BY id')
      .all(PACK_ID) as Array<{ id: number }>).map(row => row.id);
    let written = 0;
    for (const id of ids) {
      if (attachRecommendationEvidence(db, id).written) written += 1;
    }
    if (written === 0) throw new Error('R30 建议证据装配没有写入任何一条');
    return written;
  }

  /**
   * R30：可执行动作包（`recommendations.action_package_json`）。
   *
   * 两件事一起做，因为它们是同一个缺口的两面：
   *   · 三年 909 条建议**全部已决策**，`expert_decision_status` 只有 accepted/rejected 两个取值
   *     ——决策中心的"待决策"这一态在语料上从未出现过；
   *   · 动作包全为 NULL。
   *
   * 而产品的状态机规定动作包**只能在决策之前**生成（决策后 `ACTION_PACKAGE_LOCKED`），
   * 且必须引用已发布的证据快照。所以正确的语料形态就是：在已发布 v2 快照的任务上各留
   * 一条**待决策**建议，并为它生成真实动作包。前置条件一条都没有放宽——
   * 当前值取自该任务的过程事实表、审批证据引用的是刚发布的那条 v2 快照、
   * 目标变量是字典声明的可操纵 MV。
   */
  private buildSeedActionPackages(users: SeedUsers): number {
    const db = getDatabase();
    const snapshots = db.prepare(`SELECT s.id AS snapshot_id, s.task_id, s.batch_id, b.end_time
      FROM production_evidence_snapshots s
      JOIN production_batches b ON b.id=s.batch_id
      WHERE s.snapshot_contract_version=2 AND s.evidence_status<>'BLOCKED' AND b.source_system=?
      ORDER BY s.task_id`).all(MARKER) as Array<{
        snapshot_id: string; task_id: number; batch_id: string; end_time: string | null;
      }>;
    if (snapshots.length === 0) return 0;
    const targetCode = 'h101_outlet_temp';
    const envelope = resolveSuggestionEnvelope(targetCode);
    // 显式绑住信封：本方法排在 `ensureSeedControlFields()` 之后，而那里会给字典写 normal_range，
    // 于是 `resolveSuggestionEnvelope()` 的"字典优先"分支与任务链里用的实测分布分支
    // 可能给出**两条不同的建议区间**（当前实现靠进程内缓存恰好一致）。这条断言把这个
    // 隐式耦合变成显式约束：待决策建议的区间必须与语料里同目标的既有建议一致，
    // 否则宁可红——不接受同一个目标在同一份语料里出现两套建议区间。
    const corpusBand = db.prepare(`SELECT suggested_range_min AS a, suggested_range_max AS b
      FROM recommendations WHERE pack_id=? AND action_target_code=? AND expert_decision_status<>'pending'
      ORDER BY id LIMIT 1`).get(PACK_ID, targetCode) as { a: number; b: number } | undefined;
    if (!corpusBand) throw new Error(`R30 语料里没有 ${targetCode} 的既有建议，无法核对待决策建议的区间`);
    if (Number(corpusBand.a) !== envelope.rangeMin || Number(corpusBand.b) !== envelope.rangeMax) {
      throw new Error(`R30 待决策建议区间 ${envelope.rangeMin}~${envelope.rangeMax} 与语料既有区间 `
        + `${corpusBand.a}~${corpusBand.b} 不一致（同一目标出现两套区间）`);
    }
    const goal = suggestionGoalForTarget(targetCode);
    const actors = seedOperators(users);
    const insertRec = db.prepare(`INSERT INTO recommendations
      (task_id,recommendation_code,recommendation_type,goal_type,goal_text,action_target_type,action_target_code,
       action_target_name,action_direction,suggested_range_min,suggested_range_max,unit,priority_level,risk_level,
       constraint_notes,risk_notes,model_reasoning_summary,confidence_level,expert_decision_status,final_execution_value,
       expert_feedback_note,confidence_score,trust_score,rejection_tags_json,physics_check_passed,self_check_flag,
       current_value_at_proposal,current_value_unit_at_proposal,current_value_source_table_at_proposal,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    // 该任务在提出建议时刻的**服务端权威当前值**。动作包的方向与目标值必须由它决定，
    // 不能沿用建议侧那个按目标字段硬编码的方向——`suggestionDirectionForTarget()` 给
    // h101 恒定 DECREASE，而信封是围绕 historian 均值取的，当前值低于区间中点时
    // "下调到中点"在物理上是上调。产品的 DIRECTION_CONFLICT 校验当场把这条拦下了
    // （实测：RecommendationActionError: 目标值与调整方向冲突）。
    //
    // R34（种子侧落地）：取值口径复用 `recommendationActionService.resolveAuthoritativeCurrentValue()`
    // 这一个函数，不再另写按表回退的重复查询——两个真相源是这个仓库反复出问题的根因。
    let built = 0;
    let skippedNoCurrent = 0;
    for (const [index, snapshot] of snapshots.entries()) {
      const resolvedCurrent = resolveAuthoritativeCurrentValue(db, snapshot.task_id, targetCode);
      // 没有权威当前值就不造一个：产品自己也会以 CURRENT_VALUE_MISSING 拒绝。
      if (!resolvedCurrent) { skippedNoCurrent += 1; continue; }
      const current = resolvedCurrent.value;
      // 方向与目标值由「当前值落在建议区间的哪一侧」确定，三种情形各自自洽：
      //   低于下界 → 上调到下界；高于上界 → 下调到上界；已在区间内 → 朝区间中点的反侧微调。
      const mid = (envelope.rangeMin + envelope.rangeMax) / 2;
      let direction: ActionDirection;
      let targetValue: number;
      if (current < envelope.rangeMin) { direction = ActionDirection.INCREASE; targetValue = envelope.rangeMin; }
      else if (current > envelope.rangeMax) { direction = ActionDirection.DECREASE; targetValue = envelope.rangeMax; }
      else if (current < mid) { direction = ActionDirection.INCREASE; targetValue = envelope.rangeMax; }
      else if (current > mid) { direction = ActionDirection.DECREASE; targetValue = envelope.rangeMin; }
      else { direction = ActionDirection.HOLD; targetValue = current; }
      if (direction !== ActionDirection.HOLD && targetValue === current) { skippedNoCurrent += 1; continue; }
      const proposedAt = snapshot.end_time || new Date().toISOString();
      const owner = actors[index % actors.length];
      const info = insertRec.run(snapshot.task_id, `V65-REC-PENDING-${String(index + 1).padStart(3, '0')}`,
        'process_adjustment', goal.goalType, goal.goalText,
        ActionTargetType.METRIC, targetCode, SUGGESTION_TARGETS[targetCode],
        direction,
        envelope.rangeMin, envelope.rangeMax, envelope.unit,
        SUGGESTION_PRIORITIES[index % SUGGESTION_PRIORITIES.length], 'medium',
        goal.constraintNote, '待专家决策：动作包已生成，执行前须复核联锁与许可',
        `${SUGGESTION_TARGETS[targetCode]}自 ${current} ${envelope.unit} 按分段步骤`
          + `${direction === ActionDirection.DECREASE ? '下调' : direction === ActionDirection.INCREASE ? '上调' : '保持'}`
          + `至 ${targetValue} ${envelope.unit}（建议区间 ${envelope.rangeMin}~${envelope.rangeMax}），用于${goal.goalText}`,
        'medium', ExpertDecisionStatus.PENDING,
        null, null, null, null, null, 1, 0,
        resolvedCurrent.value, resolvedCurrent.unit, resolvedCurrent.sourceTable, proposedAt, proposedAt);
      const recommendationId = Number(info.lastInsertRowid);
      markRows(db, 'recommendations', 'id=?', recommendationId);
      attachRecommendationEvidence(db, recommendationId);
      // 单步幅度受字典 max_step_change（h101 = 5 ℃）约束；首段先走一半，第二段落到目标值。
      const firstDelta = Math.max(-5, Math.min(5, (targetValue - current) / 2));
      recommendationActionService.build({
        recommendation_id: recommendationId,
        target_value: targetValue,
        target_min: envelope.rangeMin,
        target_max: envelope.rangeMax,
        unit: envelope.unit,
        step_limit: 5,
        max_rate: 2,
        steps: [
          { step_no: 1, delta: Number(firstDelta.toFixed(3)), max_rate: 2, duration_minutes: 30 },
          { step_no: 2, target_value: targetValue, max_rate: 2, duration_minutes: 60 },
        ],
        observation: { duration_minutes: 120, monitor_field_codes: [targetCode, 'prod_needle_coke_cte'] },
        stop_conditions: [{
          code: 'STOP_CTE_HIGH', description: '成品热膨胀系数连续两批高于规格上限即停止',
          field_code: 'prod_needle_coke_cte', operator: '>', threshold: 1.3, unit: '10⁻⁶/℃',
        }],
        rollback_conditions: [{
          code: 'ROLLBACK_TEMP_SWING', description: '出口温度波动超过单步上限即回退到调整前设定',
          field_code: targetCode, operator: '>', threshold: 5, unit: envelope.unit,
        }],
        prerequisites: { interlocks: ['H101-FUEL-LOW-PRESS'], permits: ['SHIFT-LEAD-APPROVAL'] },
        owner: { user_id: owner.userId, name: owner.name, role: owner.role },
        approval_evidence: { decision_id: `v65-seed-action-${recommendationId}`, evidence_snapshot_id: snapshot.snapshot_id },
      }, MARKER);
      built += 1;
    }
    if (built === 0) {
      throw new Error(`R30 未能生成任何可执行动作包（${snapshots.length} 个已发布快照中`
        + `${skippedNoCurrent} 个缺少服务端权威当前值）`);
    }
    return built;
  }

  async generate(raw: SeedFactoryOptions): Promise<SeedFactoryReport> {
    const plan = this.plan(raw);
    if (raw.dryRun) throw new Error('dry-run 必须走 preview()，不会进入数据库生成路径');
    assertDemoSeedAllowed('seed-factory:generate');
    const db = getDatabase();
    this.ensureHistoricalAuditTimeline();
    // 仓内入口负责把全新隔离库补到与正式应用首启相同的演示地基；
    // initializeSeedData 自身仍受运行模式门保护，PRODUCTION 不会被绕过。
    initializeSeedData();
    const materialized = materializeScenario(plan.scenarioPath, plan.spanDays, plan.seed);
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-v65-seed-output-'));
    try {
      const generated = generate({ scenarioPath: materialized.filePath, outDir });
      const dcs = generated.files.find(file => file.rel === 'dcs/DCS历史数据.csv');
      if (!dcs) throw new Error('数据工厂未生成 DCS 宽表');
      const slices = parseDcsSlices(dcs.content.toString('utf8'), plan.spanDays);
      const users = await ensureSeedUsers();
      // R30：来源画像必须在导入之前发布，否则每一条导入回执都退回 LEGACY_UNSCOPED。
      const csvHeaders = parseSliceHeaders(slices);
      this.ensureSourceProfile(users, csvHeaders);
      // R30：月度价格必须早于反馈生成，反馈证据才可能真正完整（见 ensureEconomicPriceBook 注释）。
      // 经济模块已下线（默认关）：条件生成——调用方需要完整经济语料时（如全量交付/heavy 语料测试）
      // 须自行显式打开 COGNIG_ECONOMICS，本服务不替调用方决定。
      if (isEconomicsEnabled()) this.ensureEconomicPriceBook();
      const imported = await this.importTimeline(slices, scenarioTagMap(materialized.scenario), csvHeaders, users.adminId);
      const batches = this.createBatchCorpus(imported.windows, users);
      const { excludedFeatureFields, nonAdmissibleReceiptIds } = this.ensureTrainingQualityAssessments(batches);
      // 化验值同样走正式的质量滞后/稳态窗配对服务；不把“有目标字段的行数”
      // 直接当作已对齐训练样本。
      // 正式训练入口拒绝 C 级生产批次；C 级批次仍保留在批次/反馈事实中，
      // 但不能被生成器偷偷带入正式样本池。显式选出 A/B 批次的化验标签，
      // 让 pairLabelsWithFeatures() 自己完成真实对齐、质量准入和 ML 写入。
      // J21：标签列也参与质量准入（样本键含标签），而 excludedFeatureFields 只管特征列。
      // 因此这里同时排掉"在任一回执上被评为 C/D"的标签字段，口径与准入一致。
      const eligibleReceipts = new Set((db.prepare(`
        SELECT DISTINCT w.batch_id AS receipt_id
          FROM steady_state_windows w
          JOIN batch_process_windows bpw ON bpw.steady_state_window_id=w.window_id
          JOIN production_batches b ON b.id=bpw.batch_id
         WHERE w.status='confirmed' AND b.source_system=? AND b.data_quality_grade IN ('A','B')
      `).all(MARKER) as Array<{ receipt_id: number }>).map(row => Number(row.receipt_id))
        .filter(id => !nonAdmissibleReceiptIds.includes(id)));
      const eligibleLabelKeys = readSeedHistorianPoints(db)
        .filter(point => point.sources.some(source => eligibleReceipts.has(source.receiptId)))
        .filter(point => !excludedFeatureFields.includes(point.fieldCode))
        .map(point => ({ field_code: point.fieldCode, sampled_at: point.sampledAt }));
      // 化验时刻落在半天切片起点时，减去滞后会对齐到**上一份回执**的稳态窗；准入按
      // 「窗口所在回执×字段」查等级，所以要按产品自己的两步走：先预览对齐，再剔掉对齐窗
      // 落在不合格回执上的那几条，最后只提交剩下的（与数据导入中心先看后选同一口径）。
      const badReceipts = new Set(nonAdmissibleReceiptIds);
      const windowReceipt = new Map((db.prepare(`SELECT window_id, batch_id FROM steady_state_windows`)
        .all() as Array<{ window_id: number; batch_id: number }>).map(row => [row.window_id, row.batch_id]));
      const pairingPreview = await historianImportService.pairLabelsWithFeatures({
        commit: false,
        selected: eligibleLabelKeys,
        excludedFeatureFields,
        demoPackId: PACK_ID,
      });
      // 相邻切片在交界时刻各有一条同键（字段+时刻）化验样本，而入选按键匹配、会把两份回执
      // 都带进候选——所以键只要有一条落在不合格回执上就整体不选。
      const badLabelKeys = new Set<string>();
      const displayReader = createProcessHistorianReader(db, { processCode: PROCESS_CODE, purpose: 'display' });
      for (const receiptId of nonAdmissibleReceiptIds) {
        let cursor: string | undefined;
        do {
          const page = displayReader.readReceiptContribution({ batchId: receiptId, pageSize: 10_000, ...(cursor ? { cursor } : {}) });
          for (const point of page.points) badLabelKeys.add(`${point.fieldCode}|${point.sampledAt}`);
          cursor = page.nextCursor ?? undefined;
        } while (cursor);
      }
      const admissibleLabelKeys = pairingPreview.paired
        .filter(row => !badReceipts.has(Number(windowReceipt.get(row.window_id))))
        .filter(row => !badLabelKeys.has(row.field_code + '|' + row.label_sampled_at))
        .map(row => ({ field_code: row.field_code, sampled_at: row.label_sampled_at }));
      await historianImportService.pairLabelsWithFeatures({
        commit: true,
        selected: admissibleLabelKeys,
        demoPackId: PACK_ID,
        trainingApproval: {
          approvedBy: 'v65_model_validator',
          note: `${DEMO_NOTE}：B 级过程字段仅用于演示训练链路的专家批准留痕，不代表现场或发布批准`,
        },
        excludedFeatureFields,
      });
      // `label_pairings.paired_at` 没有被服务层显式赋值，取的是建表默认值
      // `datetime('now')`——它是**记账列**（"谁在什么时候把这批配对提交入池"），
      // 业务时间由同表的 `label_sampled_at` 承载（本语料实测 8045 行铺满 1085 个
      // 不同日期、2023-09-01 ~ 生成日）。生产上 paired_at 取当下是正确行为，不改。
      //
      // 但整包配对是**一次批量提交**，8045 行恰好卡在 1 秒边界上：跑进 1 秒→单值
      // 触发 constant_column，跑过 1 秒→双值改触发 time_collapse。R26 退化扫描的
      // 结论因此取决于机器快慢，而两种走向各需一条豁免、必然留下一条僵尸豁免
      // （strict 口径下僵尸豁免单独判红）。这里统一收敛到本次提交的**最早实际时刻**
      // （不是编造的时间，是真实观测到的那一刻），让"批量生成瞬间完成"从偶然变成
      // 明确事实，扫描结果随之确定：恒定单值 → 只报 constant_column，由
      // `bulk-generation-paired-at` 消化。
      db.prepare(`UPDATE label_pairings SET paired_at=(
                    SELECT MIN(paired_at) FROM label_pairings
                     WHERE window_id IN (SELECT window_id FROM steady_state_windows WHERE pack_id=?))
                  WHERE window_id IN (SELECT window_id FROM steady_state_windows WHERE pack_id=?)`)
        .run(PACK_ID, PACK_ID);
      // R30：质量例外的处理必须发生在评估之后；放在任务链之前，让批次等级刷新与
      // 训练准入看到的都是"已处理/待处理"的最终状态，而不是事后补一笔。
      const resolvedQualityEvents = this.resolveSeedQualityEvents(users);
      const chain = this.createTaskChain(batches, plan, users);
      markRows(db, 'historian_tag_mappings', 'tag_name IN (?,?,?,?,?,?,?,?)',
        'TIC-1101', 'TIC-2201', 'PIC-1301', 'TIC-1401',
        'LAB-NC-CTE', 'LAB-NC-S', 'LAB-NC-TD', 'LAB-NC-LC');
      // 备注前缀 09-14 起改成人读的 DEMO_NOTE（见 ensureSeedLagCycleAndModel），这里按实际写入的备注认领；
      // 旧的 `${MARKER}%` 匹配从那天起恒为 0 行，时滞配置因此没有包归属（Z1 修复六·完整语料链照出）
      markRows(db, 'quality_lag_configs', 'note=?', `${DEMO_NOTE}：S9 质量滞后策略`);
      markRows(db, 'operation_cycles', 'created_by=?', DEMO_ACTOR);
      markRows(db, 'cycle_features', 'cycle_id IN (SELECT cycle_id FROM operation_cycles WHERE created_by=?)', DEMO_ACTOR);
      markRows(db, 'label_pairings', 'window_id IN (SELECT window_id FROM steady_state_windows WHERE pack_id=?)', PACK_ID);
      const modelId = ensureSeedModel(users.adminId);
      const predictions = this.createPredictionObservations(batches, chain.taskIds, plan);
      this.ensureMlReadinessArtifacts(modelId, users, plan);
      this.ensureClosedLoopArtifacts(chain.taskIds, batches, modelId);
      // R30：证据装配必须排在经验/案例成批生成之后（见 attachSeedRecommendationEvidence 注释）。
      const recommendationsWithEvidence = this.attachSeedRecommendationEvidence();
      if (isEconomicsEnabled()) this.ensureEconomicTimeline(batches, chain.taskIds, users.adminId);
      // R23 的 v2 发布收据依赖三年语料中的经济血缘与跨窗事实；S2 的短样本
      // 仅经 C1 冻结合成输入并验证闭环，不进入三年包的模型/经济发布和动作包流程。
      let actionPackages = 0;
      if (batches.length >= 1000) {
        this.publishSeedEvidenceSnapshots(modelId, users.adminId);
        // 动作包必须引用已发布的 v2 快照，故排在发布之后（见 buildSeedActionPackages 注释）。
        actionPackages = this.buildSeedActionPackages(users);
      }
      return {
        plan,
        datasetSha256: generated.datasetSha256,
        importedHistorianBatches: imported.batchCount,
        historianSamples: imported.sampleCount,
        confirmedBatches: count(db, `SELECT COUNT(*) AS n FROM production_batches WHERE source_system=? AND status='confirmed'`, MARKER),
        steadyWindows: batches.length,
        tasks: count(db, `SELECT COUNT(*) AS n FROM analysis_tasks WHERE target_summary LIKE '${DEMO_NOTE}：%'`),
        feedbacks: count(db, `SELECT COUNT(*) AS n FROM execution_feedbacks WHERE feedback_user='${DEMO_ACTOR}'`),
        predictionObservations: predictions,
        resolvedQualityEvents,
        recommendationsWithEvidence,
        actionPackages,
        result: 'GREEN',
      };
    } finally {
      try { fs.rmSync(materialized.tempDir, { recursive: true, force: true }); } catch { /* best effort */ }
      try { fs.rmSync(outDir, { recursive: true, force: true }); } catch { /* best effort */ }
    }
  }

  /**
   * 内置演示包（seed-data.ts：稳态配对示例 + 化验报告模板示例，开发/演示模式首启植入，
   * pack_id=builtin-needle-coke-demo）写的时序回执与本工厂的针状焦时序同工艺、同时段（2026-06）：
   *   · V6.8 起导入服务整文件拒收时间重叠的回执（HISTORIAN_TIME_RANGE_OVERLAP）⇒ 完整语料第一片就中断；
   *   · 化验示例样本落在工厂稳态窗时段内，被配对取成特征，又因单点无法评估让整份训练候选判「未评估」拒批。
   * verify:econ 的 S11 与种子 CLI 都撞上。工厂语料是这些示例的超集，导入前把它们退役：只删示例自己写的
   * 回执贡献/稳态窗两类数据（化验模板本身保留）；若回执或稳态窗已被任何别的表引用，宁可停下报错也不猜级联。
   */
  private retireBuiltinDemoTimeline(db: ReturnType<typeof getDatabase>): number {
    const receiptIds = (db.prepare(`SELECT batch_id FROM historian_import_batches WHERE pack_id=? AND data_origin=?`)
      .all(BUILTIN_DEMO_PACK_ID, DATA_ORIGIN) as Array<{ batch_id: number }>).map(r => r.batch_id);
    if (receiptIds.length === 0) return 0;
    const inList = `(${receiptIds.map(() => '?').join(',')})`;
    const owned: Record<string, number[]> = {
      historian_import_batches: receiptIds,
      steady_state_windows: (db.prepare(`SELECT window_id FROM steady_state_windows WHERE batch_id IN ${inList}`).all(...receiptIds) as Array<{ window_id: number }>).map(r => r.window_id),
    };
    // These are owned receipt facts, retired by the unified writer or explicitly
    // removed below. Unknown consumers still fail closed before any deletion.
    const receiptChildren = new Set(['historian_receipt_bindings', 'historian_raw_blocks',
      'historian_observation_sources', 'historian_observation_contributions',
      'historian_unmapped_rows', 'historian_import_mapping_receipts']);
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all() as Array<{ name: string }>).map(r => r.name);
    for (const table of tables) {
      if (table in owned) continue;
      const fks = db.prepare(`PRAGMA foreign_key_list("${table}")`).all() as Array<{ table: string; from: string }>;
      for (const fk of fks) {
        if (fk.table === 'historian_import_batches' && fk.from === 'batch_id' && receiptChildren.has(table)) continue;
        const ids = owned[fk.table];
        if (!ids || ids.length === 0) continue;
        const hit = db.prepare(`SELECT COUNT(*) AS n FROM "${table}" WHERE "${fk.from}" IN (SELECT value FROM json_each(?))`).get(JSON.stringify(ids)) as { n: number };
        if (hit.n > 0) {
          throw new Error(`内置演示时序回执已被 ${table}.${fk.from} 引用 ${hit.n} 行，无法安全退役；请先清除演示数据再生成完整语料`);
        }
      }
    }
    db.transaction(() => {
      for (const receiptId of receiptIds) removeReceiptContribution(db, Number(receiptId));
      db.prepare(`DELETE FROM steady_state_windows WHERE batch_id IN ${inList}`).run(...receiptIds);
      for (const table of ['historian_unmapped_rows', 'historian_import_mapping_receipts',
        'historian_receipt_bindings', 'historian_raw_blocks']) {
        db.prepare(`DELETE FROM ${table} WHERE batch_id IN ${inList}`).run(...receiptIds);
      }
      db.prepare(`DELETE FROM historian_import_batches WHERE batch_id IN ${inList}`).run(...receiptIds);
    })();
    return receiptIds.length;
  }

  private async importTimeline(
    slices: CsvSlice[],
    tagMap: Record<string, string>,
    csvHeaders: string[],
    adminUserId: number,
  ): Promise<{ batchCount: number; sampleCount: number; windows: ImportedWindow[] }> {
    const db = getDatabase();
    this.retireBuiltinDemoTimeline(db);
    for (const [tag, field] of Object.entries(tagMap)) historianImportService.upsertMapping({ tag_name: tag, field_code: field });
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-v65-seed-csv-'));
    let batchCount = 0;
    let sampleCount = 0;
    const windows: ImportedWindow[] = [];
    try {
      for (const slice of slices) {
        const filePath = path.join(tempDir, slice.name);
        fs.writeFileSync(filePath, slice.content, 'utf8');
        // R30：回执要落 SCOPED，就必须走产品自己的两步——先服务端预览生成映射计划
        // （fingerprint/headers/columns 全部由同一份 ParsedFile 派生，调用方注入不了），
        // 再把**这份被审阅过的计划原样**提交给导入。不能在种子里手搓 plan 对象。
        const preview = await historianImportService.previewFile(filePath, {
          automaticMapping: {
            processCode: PROCESS_CODE,
            layout: 'wide',
            sourceSystemCode: 'V65_HISTORIAN',
            plantCode: 'PLANT-DEMO',
            unitCode: 'NC-UNIT-01',
          },
        });
        const automatic = preview.automaticMapping;
        if (!automatic || automatic.status !== 'READY' || !automatic.plan) {
          throw new Error(`R30 切片 ${slice.name} 无法生成映射计划：`
            + `${automatic?.errorCode ?? 'AUTOMAP_PREVIEW_MISSING'} ${automatic?.blockReason ?? ''}`);
        }
        const plan = automatic.plan;
        // 计划必须把这份文件里的**每一个位号列**都判成自动应用：只要有一列退回
        // NEEDS_CONFIRMATION/BLOCKED，那一列的样本本次就不会落库，语料会缺一维——
        // 宁可在这里红，不要静默少数据。
        // （宽表 DCS 只含过程位号；LAB-* 四项走化验/LIMS 通道，不在这份文件里，
        //  所以基准是本文件解析出的列数而不是 HISTORIAN_TAG_MAPPINGS 的长度。）
        if (plan.summary.auto_apply !== plan.summary.total || plan.summary.total < 1) {
          const blocked = plan.decisions
            .filter(decision => decision.disposition !== 'AUTO_APPLY')
            .map(decision => `${decision.raw_tag}:${decision.reason.code}`);
          throw new Error(`R30 切片 ${slice.name} 的映射计划只自动应用了 ${plan.summary.auto_apply}/`
            + `${plan.summary.total} 列：${blocked.join('，')}`);
        }
        const report = await historianImportService.importFile({
          filePath,
          layout: 'wide',
          processCode: PROCESS_CODE,
          operatorName: DEMO_ACTOR,
          operatorUserId: adminUserId,
          sourceDeclaredBy: MARKER,
          sourceDeclaredAt: `${slice.timeFrom}Z`,
          mappingPlan: plan,
          dataContract: {
            sourceSystem: 'historian_export',
            sourceRecord: slice.name,
            sourceTimezone: 'Asia/Shanghai',
            qualityCode: 'good',
            unitsConfirmed: true,
          },
        });
        batchCount++;
        sampleCount += report.insertedSamples;
        const detected = historianImportService.detectSteadyWindows(report.batchId, { windowHours: 2, stepMinutes: 30 }, PROCESS_CODE);
        const candidate = detected.windows[0];
        if (!candidate) throw new Error(`DCS 切片 ${slice.name} 未识别出稳态窗：${JSON.stringify(detected.diagnostics)}`);
        windows.push({ importBatchId: report.batchId, windowId: candidate.window_id, start: candidate.win_start, end: candidate.win_end });
        if (batchCount % 100 === 0 && typeof global.gc === 'function') global.gc();
      }
      markRows(db, 'historian_import_batches', 'imported_by=?', DEMO_ACTOR);
      markRows(db, 'steady_state_windows', 'batch_id IN (SELECT batch_id FROM historian_import_batches WHERE imported_by=?)', DEMO_ACTOR);
      return { batchCount, sampleCount, windows };
    } finally {
      try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch { /* best effort */ }
    }
  }

  private createBatchCorpus(windows: ImportedWindow[], users: SeedUsers): BatchRef[] {
    const db = getDatabase();
    const admin = { id: users.adminId };
    const actors = seedOperators(users);
    // R26：三年包保留两条真实的未终态批次，作为批次组装/确认流转的
    // 观察样本；短样本门不引入这两个状态，避免把“轻量 seed”误当成三年
    // 生命周期语料。其余批次仍是已确认生产事实，供既有 readiness/证据链消费。
    const includeLifecycleSamples = windows.length >= 1000;
    const draftBatchIndex = includeLifecycleSamples ? windows.length - 2 : -1;
    const readyBatchIndex = includeLifecycleSamples ? windows.length - 1 : -1;
    const insertBatch = db.prepare(`INSERT INTO production_batches
      (id,process_code,batch_type,batch_no,parent_batch_id,start_time,end_time,status,product_code,
       source_system,source_record_id,data_quality_grade,locked_at,locked_by,created_at,updated_at,
       plant_code,unit_code,created_by_user_id)
      VALUES (@id,@process_code,@batch_type,@batch_no,NULL,@start_time,@end_time,@status,
              @product_code,@source_system,@source_record_id,@data_quality_grade,@locked_at,
              @locked_by,@created_at,@updated_at,@plant_code,@unit_code,@created_by_user_id)`);
    const insertLot = db.prepare(`INSERT INTO material_lots
      (id,material_code,material_name,supplier_id,supplier_lot_no,received_at,quantity,quantity_unit,
       storage_location,source_system,source_record_id,quality_grade,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    const insertLink = db.prepare(`INSERT INTO batch_material_links
      (batch_id,material_lot_id,relation_type,quantity,unit,ratio,source_type,created_at)
      VALUES (?,?,?,?,?,?,?,?)`);
    const insertWindow = db.prepare(`INSERT INTO batch_process_windows
      (id,batch_id,process_code,equipment_node_id,window_start,window_end,window_type,
       steady_state_window_id,confidence,alignment_method,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
    const insertLineage = db.prepare(`INSERT INTO data_lineage_records
      (id,entity_type,entity_id,field_code,value_kind,acquisition_source,verification_status,quality_grade,
       source_system,source_tag,source_record_id,source_file_sha256,source_locator,import_batch_id,
       source_declared_by,source_declared_at,verified_by,verified_at,verification_note,original_value_json,
       current_value_json,unit,timestamp,quality_code,batch_id,version,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    const refs: BatchRef[] = [];
    db.transaction(() => {
      windows.forEach((win, i) => {
        const n = i + 1;
        const batchId = stableId(`${MARKER}-BATCH`, n);
        const batchNo = `V65-NC-${String(n).padStart(5, '0')}`;
        // upset 窗型不能全部落在 C 批次，否则 readiness 的准入域会少一类。
        // 让 upset（n%20）批次进入 B —— 代价是它抢走了原 n%10 的一半，C 级实测
        // 占比因此从约 10% 降到约 5%（2190 批中约 110 批）。负样本量对质量门反例
        // 仍然充裕，故不再补偿；但要知道 C 级批次现在全是 steady 窗型，异常工况
        // 不在负样本覆盖范围内。
        const grade: 'A' | 'B' | 'C' = n % 20 === 0 ? 'B' : (n % 10 === 0 ? 'C' : (n % 7 === 0 ? 'B' : 'A'));
        const lotId = stableId(`${MARKER}-LOT`, Math.floor(i / 3) + 1);
        // lot_id 每三批复用一次；牌号按 lot 序号轮换，避免 i%3 被 lot 复用后
        // 实际只落成一个原料域。
        // R28：牌号 / 供应商 / 储罐三者必须各用不同周期。此前都取 `floor(i/3)%3`，
        // 于是三列互为函数——A 牌号永远来自 1 号供应商、永远进 1 号罐，表面三维、
        // 实际一维。周期取 2/3/5 后，任一牌号都能出现在全部供应商与罐位上。
        const lotSeq = Math.floor(i / 3);
        const materialCode = ['FCC-SLURRY-A', 'FCC-SLURRY-B', 'FCC-SLURRY-C'][Math.floor(lotSeq / 2) % 3];
        const lifecycleStatus = i === draftBatchIndex
          ? 'draft'
          : i === readyBatchIndex
            ? 'ready_for_confirmation'
            : 'confirmed';
        const createdAt = new Date().toISOString();
        const updatedAt = lifecycleStatus === 'confirmed'
          ? createdAt
          : iso(Date.parse(createdAt) + (lifecycleStatus === 'draft' ? 60_000 : 120_000));
        if (!db.prepare('SELECT 1 FROM material_lots WHERE id=?').get(lotId)) {
          const lotIndex = Math.floor(i / 3) + 1;
          // R29：R22 修了 supplier_id，同一行的 quantity 仍恒 1800——三年 730 个到货
          // 批全是同一个数量。按 lot 序号确定性铺开（1620~1980 t，与投料量同量级），
          // 让收料计量在质量/对账链上是可变的真实维度。
          const lotQuantity = 1800 + ((lotIndex % 11) - 5) * 36;
          insertLot.run(lotId, materialCode, '催化油浆（合成演示）', `SUP-${(lotSeq % 3) + 1}`, `V65-LOT-${lotIndex}`,
            win.start, lotQuantity, 't', `V65-DEMO-TANK-${(Math.floor(lotSeq / 5) % 3) + 1}`, MARKER, `${MARKER}-LOT-${lotIndex}`, grade, createdAt);
        }
        insertBatch.run({
          id: batchId,
          process_code: PROCESS_CODE,
          batch_type: 'production',
          batch_no: batchNo,
          start_time: win.start,
          end_time: win.end,
          product_code: '针状焦',
          source_system: MARKER,
          source_record_id: `${MARKER}-BATCH-${n}`,
          data_quality_grade: grade,
          status: lifecycleStatus,
          locked_at: lifecycleStatus === 'confirmed' ? win.end : null,
          locked_by: lifecycleStatus === 'confirmed' ? DEMO_ACTOR : null,
          created_at: createdAt,
          updated_at: updatedAt,
          plant_code: 'PLANT-DEMO',
          unit_code: 'NC-UNIT-01',
          // R28：批次建账人此前恒为 admin，而任务侧的人已按 R22 铺开——同一套语料里
          // 「谁建的批次」不该只有一个答案。按批次序在四名操作者间轮换。
          created_by_user_id: seedActorAt(actors, i, windows.length, 1).userId,
        });
        // R26：原料投入量按批次的确定性计量值铺开；同一物料批可复用，
        // 但不能让 link.quantity 退化成全库常量。
        const inputQuantity = 520 + (i % 6) * 8;
        insertLink.run(batchId, lotId, 'INPUT', inputQuantity, 't', 1, MARKER, createdAt);
        const windowType = n % 20 === 0 ? 'upset' : (n % 7 === 0 ? 'ramp' : 'steady');
        insertWindow.run(`${MARKER}-WINDOW-${String(n).padStart(6, '0')}`, batchId, PROCESS_CODE, 'nc-dc101',
          win.start, win.end, windowType, win.windowId, grade === 'C' ? 0.82 : 0.96, 'SEED_FACTORY_SERVICE', createdAt);
        db.prepare("UPDATE steady_state_windows SET status='confirmed' WHERE window_id=?").run(win.windowId);
        const labelValues: Array<[string, number, string]> = [
          ['prod_needle_coke_cte', 0.90 + (i % 11) * 0.002, 'mm/m'],
          ['prod_needle_coke_sulfur', 0.30 + (i % 9) * 0.01, '%'],
          ['prod_needle_coke_true_density', 2.10 + (i % 13) * 0.003, 'g/cm3'],
          ['prod_needle_coke_crystallite_size', 31 + (i % 7) * 0.4, 'nm'],
        ];
        const labIngest = ingestObservations(db, win.importBatchId, labelValues.map(([field, value]) => ({
          fieldCode: field,
          sampledAt: win.start,
          value,
        })));
        if (labIngest.rejected > 0 || labIngest.conflicts > 0) {
          throw new Error(`合成化验观测写入失败：rejected=${labIngest.rejected}, conflicts=${labIngest.conflicts}`);
        }
        for (const [field, value, unit] of labelValues) {
          const canonicalUnit = (db.prepare('SELECT unit FROM field_dictionary WHERE field_code=?').get(field) as { unit: string | null } | undefined)?.unit || unit;
          const lineageId = `${MARKER}-LINEAGE-${String(n).padStart(6, '0')}-${field}`;
          insertLineage.run(lineageId, 'production_batch', batchId, field, 'OBSERVED', 'FILE', 'VERIFIED', grade === 'C' ? 'C' : 'A',
            MARKER, field, `${MARKER}-LAB-${n}`, MARKER, `${win.start}#${field}`, win.importBatchId, MARKER, `${win.start}Z`, MARKER,
            `${win.end}`, 'V6.5 合成数据工厂已核验标签（仅演示）', JSON.stringify(value), JSON.stringify(value), canonicalUnit, `${win.end}`, 'GOOD', batchId, 1, createdAt);
        }
        refs.push({ id: batchId, batchNo, start: win.start, end: win.end, grade, windowId: win.windowId, importBatchId: win.importBatchId });
      });
    })();

    // 通过正式证据门服务为每个已准入批次留一份可追溯快照；此处不把 BLOCKED/演示快照
    // 宣称成生产结论，S8 另行验证 production_ready 的结构性配置。
    for (const [index, ref] of refs.entries()) {
      const creator = seedActorAt(actors, index, refs.length);
      const responsible = seedActorAt(actors, index, refs.length, 1);
      const executor = seedActorAt(actors, index, refs.length, 2);
      productionBatchAccessService.assertAssignees(ref.id, responsible.userId, executor.userId);
      const task = taskRepository.createTask({
        task_name: `V6.5 批次证据锚 ${ref.batchNo}`,
        task_type: TaskType.REVIEW_DIAGNOSIS,
        task_source: TaskSource.SYSTEM_DEMO_SEED,
        confidentiality_level: ConfidentialityLevel.NORMAL,
        target_summary: `${DEMO_NOTE}：批次证据锚 ${ref.batchNo}`,
        creator_name: creator.name,
        creator_user_id: creator.userId,
        production_batch_id: ref.id,
        process_code: PROCESS_CODE,
        business_at: ref.start,
      });
      taskRepository.updateTask(task.id, {
        shift_code: seedShift(index, refs.length),
        // R28：现场操作员是独立于任务创建者的一维，不能直接复用 creator.name。
        operator_name: seedActorAt(actors, index, refs.length, 3).name,
      });
      const assigned = taskRepository.assignTaskParticipants(task.id, responsible.userId, executor.userId);
      if (!assigned) throw new Error(`R22 批次锚任务 ${task.id} 责任人/执行人分派失败`);
      db.prepare("UPDATE analysis_tasks SET task_status='archived',is_archived=1,created_at=?,updated_at=?,archived_at=? WHERE id=?")
        .run(ref.start, ref.end, ref.end, task.id);
      try {
        governanceService.grantAccess(
          { userId: admin.id, name: MARKER, role: 'admin' },
          admin.id,
          'PROCESS_ENGINEER',
          { action: 'EXECUTE', resource_type: 'PRODUCTION_BATCH', resource_id: ref.id, scope: {} },
        );
        productionEvidenceGateService.snapshot({
          task_id: task.id,
          batch_id: ref.id,
          dims: { dataGrade: ref.grade, modelStatus: null, ood: null, ruleVerdict: 'unverifiable', physicsCheckPassed: null, safety: 'NO_LIMIT_DEFINED', mv: 'NON_MV', economic: 'DECLARED_MISSING' },
          refs: { seed_factory: MARKER, window_id: ref.windowId },
          actor_user_id: admin.id,
          actor_name: MARKER,
          actor_role: 'admin',
        });
      } catch (error) {
        throw new Error(`批次 ${ref.batchNo} 证据快照未落库：${(error as Error).message}`);
      }
      if ((index + 1) % 25 === 0) collectSeedFactoryGarbage();
    }
    markRows(db, 'production_batches', 'source_system=?', MARKER);
    markRows(db, 'material_lots', 'source_system=?', MARKER);
    markRows(db, 'batch_material_links', 'batch_id IN (SELECT id FROM production_batches WHERE source_system=?)', MARKER);
    markRows(db, 'batch_process_windows', 'batch_id IN (SELECT id FROM production_batches WHERE source_system=?)', MARKER);
    markRows(db, 'data_lineage_records', `batch_id IN (SELECT id FROM production_batches WHERE source_system=?)
      OR import_batch_id IN (SELECT batch_id FROM historian_import_batches WHERE imported_by=?)`, MARKER, DEMO_ACTOR);
    markRows(db, 'analysis_tasks', 'target_summary LIKE ?', `${DEMO_NOTE}%`);
    markRows(db, 'production_evidence_snapshots', 'batch_id IN (SELECT id FROM production_batches WHERE source_system=?)', MARKER);
    return refs;
  }

  /**
   * H2 正式训练准入读取 field_series 实体；导入服务本身按回执字段保存 H1 评估。
   * 合成包在这里复用同一个 H1 纯评估/持久化服务，把本批 canonical observations
   * 映射到正式准入使用的 field_series 口径。不会修改 grade，也不会用固定值填充评估结果。
   */
  private ensureTrainingQualityAssessments(batches: BatchRef[]): { excludedFeatureFields: string[]; nonAdmissibleReceiptIds: number[] } {
    const db = getDatabase();
    const demoReceiptIds = new Set((db.prepare(`SELECT batch_id FROM historian_import_batches
      WHERE process_code=? AND imported_by=?`).all(PROCESS_CODE, DEMO_ACTOR) as Array<{ batch_id: number }>).map(row => Number(row.batch_id)));
    const demoPoints = readSeedHistorianPoints(db).filter(point => point.sources.some(source => demoReceiptIds.has(source.receiptId)));
    const fields = [...new Set(demoPoints.map(point => point.fieldCode))].sort().map(field_code => ({ field_code }));
    // 不足两点的序列评估不了（下方 continue），准入会判「未评估」并整候选拒批——这类字段
    // 既不能当特征也不能当标签，一并排除（三年语料里有 3 个只出现一次的化验字段）。
    const unassessable: string[] = [];
    for (const { field_code: fieldCode } of fields) {
      const points = demoPoints.filter(point => point.fieldCode === fieldCode)
        .map(point => ({ ts: point.sampledAt, value: point.value }));
      if (points.length < 2) { unassessable.push(fieldCode); continue; }
      const assessment = assessQuality(
        { fieldCode, points: points.map(point => ({ ts: point.ts, value: point.value })) },
        loadFieldMeta(db, fieldCode),
      );
      persistAssessment(db, assessment, {
        entityType: 'field_series',
        entityId: fieldCode,
        assessedBy: MARKER,
      });
    }

    // R24：从实际 canonical observation 序列构造三条局部批次质量评估；不直接写
    // data_quality_assessments 的分数，也不靠批次行数推导阻断。每条 fixture 都由
    // data-factory 的确定性缺陷覆盖产生，再经 H1 assessQuality/persistAssessment。
    // 这些缺陷位于三年窗口的第 200/400/700 天，短样本 S2 不应尝试消费它们。
    if (batches.length >= 1000) {
      const fixtures: QualityFixture[] = [
        { defect: 'clock_skew', fieldCode: 'h101_outlet_temp', fromDay: 200.25, toDay: 200.5 },
        { defect: 'export_gap', fieldCode: 'c101_top_temp', fromDay: 400.25, toDay: 400.5 },
        { defect: 'drift', fieldCode: 'calcination_temp', fromDay: 700.25, toDay: 700.375 },
      ];
      for (const fixture of fixtures) {
        const fromMs = TIMELINE_START_MS + fixture.fromDay * DAY_MS;
        const toMs = TIMELINE_START_MS + fixture.toDay * DAY_MS;
        const midpoint = (fromMs + toMs) / 2;
        const batch = [...batches]
          .map(ref => ({ ref, startMs: Date.parse(ref.start) }))
          .filter(row => Number.isFinite(row.startMs))
          .sort((a, b) => Math.abs(a.startMs - midpoint) - Math.abs(b.startMs - midpoint))[0]?.ref;
        if (!batch) throw new Error(`R24 缺少 ${fixture.defect} 对应的生产批次`);
        const points = readSeedHistorianPoints(db, {
          fieldCode: fixture.fieldCode,
          start: fixture.defect === 'clock_skew' ? iso(fromMs) : iso(fromMs - HALF_DAY_MS),
          end: fixture.defect === 'clock_skew' ? iso(toMs + 10 * 60 * 1000) : iso(toMs + HALF_DAY_MS),
        }).filter(point => point.sources.some(source => demoReceiptIds.has(source.receiptId)))
          .map(point => ({ ts: point.sampledAt, value: point.value }));
        if (points.length < 2) throw new Error(`R24 ${fixture.defect} 序列点不足：${fixture.fieldCode}`);
        const assessment = assessQuality(
          { fieldCode: fixture.fieldCode, points: points.map(point => ({ ts: point.ts, value: point.value })) },
          loadFieldMeta(db, fixture.fieldCode),
        );
        persistAssessment(db, assessment, {
          entityType: 'production_batch',
          entityId: batch.id,
          batchId: batch.id,
          assessedBy: `${MARKER}:R24-${fixture.defect}`,
        });
        batchLineageService.refreshQualityGrade(batch.id);
      }
    }

    // V6.7 J21：正式训练准入按**数据集真正的来源回执**查等级
    //（`import_receipt_field` / `<回执>#<字段>`，这正是生产导入链的落库口径）。
    // Z1 修复（六）：J21 曾把"任一回执上 C/D 的字段"整字段全局排除——三年语料 2000+ 回执里
    // 四个稳态关键 MV 各有注入缺陷的回执，于是四个字段全被排除，而四个化验标签的滞后配对
    // 恰好只绑这四个字段 ⇒ 配对恒空（S11/verify:econ 与完整语料生成一起断）。
    // 正确粒度是两层：整体序列（field_series）不合格才全局排除字段；某回执上的 C/D 只让
    // **那份回执**的样本不入选（回执×字段就是准入查验的粒度，干净回执上的同一字段照常可用）。
    const seriesExcluded = (db.prepare(`
      SELECT entity_id AS field_code FROM (
        SELECT entity_id, grade,
          ROW_NUMBER() OVER (PARTITION BY entity_id ORDER BY assessed_at DESC,id DESC) AS rn
          FROM data_quality_assessments
         WHERE entity_type='field_series'
      )
     WHERE rn=1 AND grade NOT IN ('A','B')
     ORDER BY field_code
    `).all() as Array<{ field_code: string }>).map(row => row.field_code);
    const receiptRows = db.prepare(`
      SELECT substr(entity_id, 1, instr(entity_id, '#') - 1) AS receipt_id,
             substr(entity_id, instr(entity_id, '#') + 1) AS field_code
        FROM (
          SELECT entity_id, grade,
            ROW_NUMBER() OVER (PARTITION BY entity_id ORDER BY assessed_at DESC,id DESC) AS rn
            FROM data_quality_assessments
           WHERE entity_type='import_receipt_field' AND instr(entity_id, '#') > 0
        )
       WHERE rn=1 AND grade NOT IN ('A','B')
    `).all() as Array<{ receipt_id: string; field_code: string }>;
    const receiptIds = new Set<number>();
    for (const row of receiptRows) {
      if (seriesExcluded.includes(row.field_code)) continue; // 该字段已整体排除，不再连坐回执
      const id = Number(row.receipt_id);
      if (Number.isSafeInteger(id)) receiptIds.add(id);
    }
    // 回执里出现过、却没有任何 field_series 评估的字段（不在 canonical 观测里、或点数不足）同样不可评估
    const neverAssessed = [...new Set(demoPoints.map(point => point.fieldCode))]
      .filter(fieldCode => !db.prepare(`SELECT 1 FROM data_quality_assessments
        WHERE entity_type='field_series' AND entity_id=? LIMIT 1`).get(fieldCode));
    return {
      excludedFeatureFields: [...new Set([...seriesExcluded, ...unassessable, ...neverAssessed])].sort(),
      nonAdmissibleReceiptIds: [...receiptIds].sort((a, b) => a - b),
    };
  }

  /**
   * R30：让质量例外的「处理」这条链路在语料上真的被行使过。
   *
   * 此前 9954 条例外 `resolved` 恒 0、`resolved_by`/`resolved_at` 全空——三年里没有
   * 一条被处理过。产品缺口已补（data-quality-event-service + 两个 IPC 入口），这里
   * 经**同一个服务入口**处理其中一部分，不直写表。
   *
   * 处理范围按现场口径而不是凑数：
   *   · minor / major / critical 级例外是要有人跟的，按班组轮换处理掉大部分；
   *   · `info` 级（本包里 8760 条 `calibration_unknown`）是长期存在的登记状态，
   *     现场不会逐条销项，一条都不处理；
   *   · 每 7 条留 1 条不处理，语料里因此同时存在"已处理"和"待处理"两种在办状态。
   *
   * 处理时刻由服务端取当前时刻（见 data-quality-event-service 的说明）：
   * 例外的 `created_at` 本身就是评估**运行**时刻，没有可对齐的业务时间。
   */
  private resolveSeedQualityEvents(users: SeedUsers): number {
    const db = getDatabase();
    const actors = seedOperators(users);
    const pending = db.prepare(`SELECT id, severity FROM data_quality_events
      WHERE resolved=0 AND severity IN ('minor','major','critical')
      ORDER BY created_at, id`).all() as Array<{ id: string; severity: string }>;
    if (pending.length === 0) return 0;
    const byActor = new Map<number, string[]>();
    pending.forEach((event, index) => {
      if (index % 7 === 6) return; // 每 7 条留 1 条在办
      // 处理人按 5 条一轮换：与任务侧的 4/3/5/7 周期错开，避免又派生出一条函数依赖。
      const actorIndex = Math.floor(index / 5) % actors.length;
      const bucket = byActor.get(actorIndex) || [];
      bucket.push(event.id);
      byActor.set(actorIndex, bucket);
    });
    let resolved = 0;
    for (const [actorIndex, ids] of byActor) {
      const actor = actors[actorIndex];
      // 服务层单次上限 500 条，按上限分批提交（与 IPC 边界同一约束）。
      for (let offset = 0; offset < ids.length; offset += 500) {
        resolved += resolveQualityEvents(db, {
          eventIds: ids.slice(offset, offset + 500),
          resolvedBy: actor.name,
        }).resolved;
      }
    }
    if (resolved === 0) throw new Error('R30 质量例外处理入口未产生任何处理记录');
    return resolved;
  }

  private createTaskChain(batches: BatchRef[], plan: SeedFactoryPlan, users: SeedUsers): { taskIds: number[] } {
    const db = getDatabase();
    const actors = seedOperators(users);
    const startMs = Date.parse('2023-09-01T00:00:00Z');
    const taskIds: number[] = [];
    // 短包先登记现有控制量，再从同窗实测构造建议。只允许本工厂的开发演示；
    // 长包保持原建链、基础语义、控制量、滞后与周期配置的先后顺序。
    const shortDemo = plan.marker === MARKER && plan.halfDaySlices < 1000 && batches.length < 1000
      && getActiveMode(db) === 'DEVELOPMENT';
    if (shortDemo) this.ensureSeedControlFields();
    const feedbackSlots = new Map<number, number>();
    for (let feedbackIndex = 0; feedbackIndex < plan.expectedFeedbacks; feedbackIndex++) {
      const slot = Math.min(plan.expectedTasks - 1,
        Math.floor(feedbackIndex * plan.expectedTasks / plan.expectedFeedbacks));
      feedbackSlots.set(slot, feedbackIndex);
    }
    // REVIEW_COMPLETED 不是默认任务状态；至少让一个跨年铺开的反馈任务落在
    // 生命周期槽位 11，才能由 completeReview() 真实产生该状态，而不是直接 UPDATE。
    if (!feedbackSlots.has(11)) {
      const replacement = [...feedbackSlots.entries()].find(([slot]) => slot !== 11);
      if (replacement) {
        feedbackSlots.delete(replacement[0]);
        feedbackSlots.set(11, replacement[1]);
      }
    }
    for (let i = 0; i < plan.expectedTasks; i++) {
      const batch = batches[Math.min(batches.length - 1, Math.floor(i * batches.length / plan.expectedTasks))];
      const creator = seedActorAt(actors, i, plan.expectedTasks);
      const responsible = seedActorAt(actors, i, plan.expectedTasks, 1);
      const executor = seedActorAt(actors, i, plan.expectedTasks, 2);
      // R28：决策角色此前恒为 operator——三年里没有一次升级到管理员复核。每第 7 个
      // 闭环任务由管理员亲自决策，让 workflow_action_logs.actor_role 有第二个取值。
      const decisionActor: SeedActor = i % 7 === 6
        ? { userId: users.adminId, name: '系统管理员', role: 'admin' }
        : seedActorAt(actors, i, plan.expectedTasks, 3);
      productionBatchAccessService.assertAssignees(batch.id, responsible.userId, executor.userId);
      const createdAt = iso(startMs + Math.floor(i * (plan.spanDays * DAY_MS / plan.expectedTasks)));
      const task = taskRepository.createTask({
        task_name: `V6.5 合成闭环任务 ${String(i + 1).padStart(4, '0')}`,
        task_type: TaskType.CURRENT_OPTIMIZATION,
        task_source: TaskSource.SYSTEM_DEMO_SEED,
        confidentiality_level: ConfidentialityLevel.NORMAL,
        target_summary: `${DEMO_NOTE}：任务 ${String(i + 1).padStart(4, '0')}`,
        constraint_summary: '合成演示数据；不得外推现场结论',
        creator_name: creator.name,
        creator_user_id: creator.userId,
        production_batch_id: batch.id,
        process_code: PROCESS_CODE,
        business_at: createdAt,
      });
      taskRepository.updateTask(task.id, {
        shift_code: seedShift(i, plan.expectedTasks),
        // R28：现场操作员是独立于任务创建者的一维，不能直接复用 creator.name。
        operator_name: seedActorAt(actors, i, plan.expectedTasks, 3).name,
      });
      const assigned = taskRepository.assignTaskParticipants(task.id, responsible.userId, executor.userId);
      if (!assigned) throw new Error(`R22 闭环任务 ${task.id} 责任人/执行人分派失败`);
      db.prepare('UPDATE analysis_tasks SET linked_batch_code=?,task_status=?,created_at=?,updated_at=?,runtime_mode=? WHERE id=?')
        .run(batch.batchNo, TaskStatus.REVIEWING, createdAt, createdAt, 'DEVELOPMENT', task.id);
      markRows(db, 'analysis_tasks', 'id=?', task.id);
      taskIds.push(task.id);
      const feedbackIndex = feedbackSlots.get(i);
      if (feedbackIndex !== undefined) this.createFeedbackForTask(task.id, batch, feedbackIndex, decisionActor,
        shortDemo ? users.adminId : undefined);
      // 前 300 个任务必须先经过 completeReview()，闭环服务完成 A/B/C 分类后，
      // 再把合成任务铺到 LIFECYCLE_STATES 定义的稳定态全谱（R37 后为 11 态，
      // 不含瞬时态 calling_model），避免以直接 UPDATE 伪造反馈闭环。
      const finalState = LIFECYCLE_STATES[i % LIFECYCLE_STATES.length];
      if (finalState !== TaskStatus.REVIEW_COMPLETED) {
        db.prepare('UPDATE analysis_tasks SET task_status=?,updated_at=? WHERE id=?').run(finalState, createdAt, task.id);
      }
    }
    this.ensureBaseInfo(users);
    if (!shortDemo) this.ensureSeedControlFields();
    this.ensureSeedLagCycleAndModel();
    return { taskIds };
  }

  private createFeedbackForTask(taskId: number, batch: BatchRef, index: number, decisionActor: SeedActor,
    shortPublisherId?: number): void {
    const db = getDatabase();
    // A/B/C 各 100 条，但按时间交错铺开；否则把 A（无驳回证据）集中在时间轴
    // 开头，会让 DAG 的有效事件从约第 100 个反馈才开始，凭空丢掉首段跨度。
    const group = index % 3 === 0 ? 'A' : (index % 3 === 1 ? 'B' : 'C');
    const total = group === 'A' ? 1 : (group === 'B' ? 3 : 5);
    const rejected = group === 'A' ? 0 : (group === 'B' ? 1 : 4);
    const suggestionTarget = suggestionTargetForFeedback(index);
    // R27：单位/量程/执行值必须跟着这条建议的目标字段走，不能沿用温度的硬编码值。
    const original = resolveSuggestionEnvelope(suggestionTarget.code);
    const now = new Date().toISOString();
    const eventTime = batch.start || batch.end || now;
    const feedbackTime = batch.end || now;
    const observationStart = batch.start || feedbackTime;
    // R34（种子侧落地）：方向与三列冻结值都由「提出时刻的权威当前值」决定，
    // 取值/落表口径见 resolveOrBackfillTaskCurrentValue 的注释。查不到就直接抛错，
    // 不生成三列全空、方向凭字段硬编码的建议。
    const publisher = shortPublisherId == null ? undefined : userRepository.findById(shortPublisherId);
    if (shortPublisherId != null) {
      assertDemoSeedAllowed('seed-factory:short-input', db);
      const mode = getActiveMode(db);
      const scope = db.prepare(`SELECT 1 FROM analysis_tasks t
        JOIN production_batches b ON b.id=t.production_batch_id AND b.process_code=t.process_code
        JOIN batch_process_windows w ON w.batch_id=b.id AND w.process_code=b.process_code
        JOIN steady_state_windows s ON s.window_id=w.steady_state_window_id AND s.process_code=w.process_code
        JOIN historian_import_batches h ON h.batch_id=s.batch_id
        WHERE t.id=? AND t.task_source=? AND t.runtime_mode='DEVELOPMENT' AND t.process_code=?
          AND t.pack_id=? AND t.data_origin=? AND b.pack_id=t.pack_id AND b.data_origin=t.data_origin
          AND b.id=? AND b.source_system=? AND b.status='confirmed'
          AND b.start_time=w.window_start AND b.end_time=w.window_end AND w.window_start=? AND w.window_end=?
          AND s.window_id=? AND s.status='confirmed' AND s.win_start=w.window_start AND s.win_end=w.window_end
          AND h.batch_id=? AND h.source_declared_by=? AND h.pack_id=t.pack_id AND h.data_origin=t.data_origin`)
        .get(taskId, TaskSource.SYSTEM_DEMO_SEED, PROCESS_CODE, PACK_ID, DATA_ORIGIN,
          batch.id, MARKER, observationStart, feedbackTime, batch.windowId, batch.importBatchId, MARKER);
      if (mode !== 'DEVELOPMENT' || !scope || !publisher || publisher.username !== SEED_DEMO_USERNAME
          || publisher.is_active !== 1 || publisher.role !== 'admin' || publisher.account_kind !== 'human') {
        throw new Error('仅允许已确认的隔离短包回执及原演示账号');
      }
      persistTaskEvidenceWindow(db, taskId, observationStart, feedbackTime, 'batch_process_window');
    }
    const resolvedCurrent = resolveOrBackfillTaskCurrentValue(
      db, taskId, suggestionTarget.code, batch, observationStart, feedbackTime, shortPublisherId != null,
    );
    if (!resolvedCurrent) {
      throw new Error(`R34 任务 ${taskId} 的建议目标 ${suggestionTarget.code} 在观测窗 `
        + `${observationStart}~${feedbackTime} 内没有权威当前值可解析，拒绝生成三列全空的建议`);
    }
    const envelope = publisher ? shortDemoEnvelope(db, suggestionTarget.code, resolvedCurrent, original) : original;
    const mid = (envelope.rangeMin + envelope.rangeMax) / 2;
    const direction = directionFromCurrentValue(resolvedCurrent.value, mid);
    const insertRec = db.prepare(`INSERT INTO recommendations
      (task_id,recommendation_code,recommendation_type,goal_type,goal_text,action_target_type,action_target_code,
       action_target_name,action_direction,suggested_range_min,suggested_range_max,unit,priority_level,risk_level,
       constraint_notes,risk_notes,model_reasoning_summary,confidence_level,expert_decision_status,final_execution_value,
       expert_feedback_note,confidence_score,trust_score,rejection_tags_json,physics_check_passed,self_check_flag,
       current_value_at_proposal,current_value_unit_at_proposal,current_value_source_table_at_proposal,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    let firstRecommendationId: number | null = null;
    const decisions: Array<{ id: number; rejected: boolean; tags: string | null; executionValue: number }> = [];
    for (let j = 0; j < total; j++) {
      const isRejected = j < rejected;
      const tags = isRejected ? JSON.stringify([`V65-EVENT-${index + 1}-${j + 1}`, j % 2 ? '压力偏高' : '温度偏离']) : null;
      // R28：三年 909 条建议此前共用同一套文案与同一个优先级/置信度——目标、方向、
      // 量程都铺开了，"这条建议想解决什么、有多急、有多确信"却是常量。按目标语义与
      // 决策结果给出各自的取值，让这几维也各自独立。
      const goal = suggestionGoalForTarget(suggestionTarget.code);
      const priority = SUGGESTION_PRIORITIES[(index + j) % SUGGESTION_PRIORITIES.length];
      const confidence = isRejected
        ? (j % 2 === 0 ? 'low' : 'medium')
        : (j % 3 === 0 ? 'medium' : 'high');
      // R30：`action_target_type` 此前写的是 'field'——**不是 ActionTargetType 的合法取值**
      // （枚举只有 area/stage/unit/metric）。900 条建议因此带着一个越界枚举落库，
      // 也正因为它，`recommendationActionService.build()` 一律判「只有测点变量建议可以
      // 生成可执行动作包」而拒绝。这是绕过枚举直写表的代价。
      const info = insertRec.run(taskId, `V65-REC-${index + 1}-${j + 1}`, 'process_adjustment', goal.goalType, goal.goalText,
        ActionTargetType.METRIC, suggestionTarget.code, suggestionTarget.name, direction,
        envelope.rangeMin, envelope.rangeMax, envelope.unit, priority, isRejected ? 'high' : 'low',
        goal.constraintNote,
        isRejected ? '合成驳回证据' : '合成接受证据',
        `${suggestionTarget.name}${direction === ActionDirection.DECREASE ? '下调' : direction === ActionDirection.INCREASE ? '上调' : '保持'}至 ${envelope.rangeMin}~${envelope.rangeMax} ${envelope.unit}，用于${goal.goalText}`,
        confidence, 'pending',
         null, null, isRejected ? 0.42 : 0.88, isRejected ? 0.35 : 0.92, null, 1, 0,
        resolvedCurrent.value, resolvedCurrent.unit, resolvedCurrent.sourceTable, eventTime, eventTime);
      markRows(db, 'recommendations', 'id=?', Number(info.lastInsertRowid));
      if (firstRecommendationId == null) firstRecommendationId = Number(info.lastInsertRowid);
      decisions.push({ id: Number(info.lastInsertRowid), rejected: isRejected, tags, executionValue: envelope.executionAt(j) });
    }
    // 每条合成建议先以 pending 落库，再由正式决策工作流写入 accepted/rejected；
    // 驳回后的草稿沉淀也复用同一个 service 入口，不在 seed-factory 内直接 INSERT 规则。
    //
    // R28：决策时刻必须晚于建议提出时刻。此前两者都取 `eventTime`，于是 900 条建议
    // 的 created_at 与 updated_at 全表逐行相等——三年里每一条建议都是"提出的同一
    // 瞬间就被决策"，退化扫描的 never_updated 检查把它报了出来。这里让专家评审各自
    // 花 2~N 小时，并以观测窗结束时刻封顶，不越过该批次的业务边界。
    const reviewDeadlineMs = Date.parse(feedbackTime);
    const decisionAtFor = (step: number): string => {
      const proposedMs = Date.parse(eventTime);
      if (!Number.isFinite(proposedMs)) return eventTime;
      const candidate = proposedMs + (2 + (step % 6)) * 3600_000;
      const capped = Number.isFinite(reviewDeadlineMs) ? Math.min(candidate, reviewDeadlineMs) : candidate;
      return iso(Math.max(proposedMs + 60_000, capped));
    };
    if (publisher) {
      // 只冻结当次已导入的批次输入；不传模型/资格/判定，由 C1 复核批次授权及来源。
      // 不借用旧任务或三年包后置的经济/模型证据；短包不发布可执行动作包。
      const snapshot = autopublishEvidenceSnapshot(db, {
        task_id: taskId, batch_id: batch.id, process_code: PROCESS_CODE,
        window_start: observationStart, window_end: feedbackTime,
        actor_user_id: publisher.id, actor_name: publisher.display_name, actor_role: publisher.role,
        consumer_refs: { source: 'short_demo_input', pack_id: PACK_ID, receipt_id: batch.importBatchId },
      });
      markRows(db, 'production_evidence_snapshots', 'id=? AND task_id=?', snapshot.snapshot_id, taskId);
    }
    for (const [step, decision] of decisions.entries()) {
      recommendationDecisionWorkflowService.decide({
        recommendation_id: decision.id,
        expert_decision_status: decision.rejected ? 'rejected' : 'accepted',
        final_execution_value: decision.rejected ? null : decision.executionValue,
        expert_feedback_note: decision.rejected ? '合成演示驳回' : '合成演示采纳',
        rejection_tags_json: decision.tags,
        decision_at: decisionAtFor(step),
        idempotency_key: `v65-seed-decision:${taskId}:${decision.id}`,
      }, decisionActor);
    }
    if (rejected > 0) {
      recommendationDecisionWorkflowService.sedimentRejectionDrafts(20);
    }
    // R30：此前这里把 feedback_evidence_status 写死成 'COMPLETE'，而 actual_quality_json /
    // actual_energy_json / actual_revenue / execution_trajectory_json 全部为 NULL ——
    // 状态说证据完整，载荷是空的。现在改成「有什么写什么、状态跟着载荷走」：
    // 质量与操作快照由该批次窗口内的真实 historian 观测聚合，燃料/进料取任务原料计量值；
    // 任一必需载荷缺失即落 PARTIAL，绝不以 COMPLETE 掩盖空载荷。
    const windowPoints = readSeedHistorianPoints(db, { start: observationStart, end: feedbackTime });
    const windowFactMap = new Map<string, { sum: number; n: number }>();
    for (const point of windowPoints) {
      const row = windowFactMap.get(point.fieldCode) ?? { sum: 0, n: 0 };
      row.sum += point.value;
      row.n++;
      windowFactMap.set(point.fieldCode, row);
    }
    const windowFacts = [...windowFactMap.entries()].map(([field_code, row]) => ({ field_code, mean: row.sum / row.n, n: row.n }));
    const round4 = (value: number): number => Number(Number(value).toFixed(4));
    const qualityActuals: Record<string, number> = {};
    const operatingActuals: Record<string, number> = {};
    for (const row of windowFacts) {
      if (row.field_code.startsWith('prod_needle_coke_')) qualityActuals[row.field_code] = round4(row.mean);
      else if (SUGGESTION_TARGETS[row.field_code]) operatingActuals[row.field_code] = round4(row.mean);
    }
    // 能量与产量按与经济账套同源的确定性口径给出；收入由**已发布月度价格**乘产量算出，
    // 不在反馈里另立一套定价。产品判据（execution-feedback-workflow-service）要求
    // energy 与 revenue 皆非空才算 COMPLETE，故这两项必须在反馈生成时就位。
    const fuelQuantity = round4(680 + (index % 11) * 4);
    const feedQuantity = round4(520 + (index % 7));
    const productQuantity = round4(500 + (index % 9));
    const energyActuals: Record<string, number> = {
      v65_fuel_quantity: fuelQuantity,
      v65_feed_quantity: feedQuantity,
    };
    const priceRow = db.prepare(
      `SELECT p.unit_price FROM econ_prices p JOIN econ_price_books b ON b.id=p.book_id
        WHERE p.item_code='v65_product_quantity' AND p.pack_id=? AND p.effective_at<=?
        ORDER BY p.effective_at DESC LIMIT 1`,
    ).get(PACK_ID, feedbackTime) as { unit_price: number } | undefined;
    const actualRevenue = priceRow ? round4(Number(priceRow.unit_price) * productQuantity) : null;

    const hasQuality = Object.keys(qualityActuals).length > 0;
    const hasOperating = Object.keys(operatingActuals).length > 0;
    const hasEnergy = Object.keys(energyActuals).length > 0;
    // 与产品判据保持同一组必需项：轨迹/执行时刻/观测窗/批次/操作快照/质量/能量/收入。
    const evidenceStatus: 'COMPLETE' | 'PARTIAL' =
      hasQuality && hasOperating && hasEnergy && actualRevenue != null && Boolean(batch.id) ? 'COMPLETE' : 'PARTIAL';
    const trajectory = [
      { at: eventTime, step: 'decision', note: '专家决策落库' },
      { at: observationStart, step: 'execution_start', note: '按建议区间执行' },
      { at: feedbackTime, step: 'observation_end', note: '观测窗结束并汇总实测' },
    ];

    // 走仓储入口而不是直写表（本战线纪律四）；feedback_time 显式传业务时刻，
    // 避免仓储默认的 new Date() 重演 R25。
    const feedbackRow = recommendationRepository.saveExecutionFeedback({
      task_id: taskId,
      recommendation_id: firstRecommendationId ?? undefined,
      // R28：执行记录与偏差原因此前全库恒定；按批次与分组给出各自的说明。
      actual_execution_note: `批次 ${batch.batchNo} 按建议区间执行，观测窗 ${observationStart} ~ ${feedbackTime}`,
      actual_result_summary: group === 'A' ? '质量稳定' : (group === 'B' ? '部分偏差' : '明显偏差'),
      deviation_reason: group === 'A'
        ? undefined
        : (group === 'B' ? '进料性质波动导致部分指标偏离目标区间' : '连续多点越限，执行值未能维持在建议区间内'),
      feedback_user: DEMO_ACTOR,
      feedback_time: feedbackTime,
      actual_values_json: JSON.stringify({ ...qualityActuals, ...energyActuals }),
      execution_trajectory_json: JSON.stringify(trajectory),
      executed_at: feedbackTime,
      observation_started_at: observationStart,
      observation_ended_at: feedbackTime,
      observation_window_json: JSON.stringify({ start: observationStart, end: feedbackTime, source: 'batch_process_window' }),
      production_batch_id: batch.id,
      operating_snapshot_json: hasOperating ? JSON.stringify(operatingActuals) : undefined,
      actual_quality_json: hasQuality ? JSON.stringify(qualityActuals) : undefined,
      actual_energy_json: hasEnergy ? JSON.stringify(energyActuals) : undefined,
      actual_revenue: actualRevenue,
      feedback_evidence_status: evidenceStatus,
    });
    db.prepare('UPDATE execution_feedbacks SET created_at=?,updated_at=? WHERE id=?')
      .run(now, now, feedbackRow.id);
    markRows(db, 'execution_feedbacks', 'task_id=?', taskId);
    // 任务状态在 completeReview 之前必须是 reviewing，分类结果只能由闭环服务写入。
    const result = closedLoopService.completeReview(taskId, decisionActor.name);
    if (!result) throw new Error(`任务 ${taskId} 未能通过 completeReview 闭环服务`);
  }

  private createPredictionObservations(batches: BatchRef[], taskIds: number[], plan: SeedFactoryPlan): number {
    const db = getDatabase();
    const model = db.prepare("SELECT id FROM ml_model_registry WHERE process_code=? ORDER BY id LIMIT 1").get(PROCESS_CODE) as { id: number } | undefined;
    if (!model) throw new Error('生成器找不到 needle_coke 模型登记');
    const batchById = new Map(batches.map(batch => [batch.id, batch]));
    // R52 路径 A：准入判断改读 DB 里已定案的 data_quality_grade，不再用建批次时的
    // 内存快照 batch.grade——R24 缺陷注入会经 refreshQualityGrade() 把批次改判为
    // D 级并回写数据库，但从不回写内存快照，导致旧逻辑把事后判 D 的批次误当 A/B
    // 继续生成预测观测。与 ml-readiness-service 的 closed_loop_prediction_events
    // 口径（status='confirmed' AND data_quality_grade IN ('A','B')）保持完全一致
    // ——draft/ready_for_confirmation 批次的等级尚未定案，同样不准入。查询直接
    // 返回 id 集合，不把 DB 里可能是 'D' 的等级值赋给类型为 'A'|'B'|'C' 的
    // BatchRef.grade，从根子上不触发这个类型缺口。
    const admissibleBatchIds = new Set(
      (db.prepare(`SELECT id FROM production_batches WHERE status='confirmed' AND data_quality_grade IN ('A','B')`)
        .all() as Array<{ id: string }>).map(row => row.id),
    );
    const admittedTasks = taskIds.flatMap(taskId => {
      const row = db.prepare('SELECT production_batch_id FROM analysis_tasks WHERE id=?').get(taskId) as { production_batch_id: string | null } | undefined;
      const batch = row?.production_batch_id ? batchById.get(row.production_batch_id) : undefined;
      return batch && admissibleBatchIds.has(batch.id) ? [{ taskId, batch }] : [];
    });
    if (admittedTasks.length === 0) throw new Error('预测观测没有与 A/B 准入批次一一对应的任务');
    const insert = db.prepare(`INSERT OR REPLACE INTO prediction_observations
      (id,model_registry_id,task_id,batch_id,target_field_code,predicted_value,predicted_lower,predicted_upper,
       actual_value,actual_unit,actual_lineage_id,error_value,error_percent,observed_at,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    db.transaction(() => {
      for (let i = 0; i < plan.expectedPredictionObservations; i++) {
        // C1 要求预测的 task、batch、observed_at 三者精确落在同一证据窗；不能用
        // 全局时间轴和一个无关 task 组合出“看起来有 800 行”的假关联。
        const pair = admittedTasks[i % admittedTasks.length];
        const batch = pair.batch;
        const field = TARGET_FIELDS[i % TARGET_FIELDS.length];
        const actual = field.includes('cte') ? 0.9 + (i % 17) * 0.001 : field.includes('sulfur') ? 0.3 + (i % 11) * 0.01 : field.includes('density') ? 2.1 + (i % 13) * 0.002 : 31 + (i % 9) * 0.3;
        const predicted = actual + ((i % 5) - 2) * 0.001;
        const observedAt = batch.start;
        insert.run(stableId(`${MARKER}-PRED`, i + 1), model.id, pair.taskId, batch.id, field,
          predicted, predicted - 0.02, predicted + 0.02, actual, field.includes('cte') ? 'mm/m' : null, null,
          actual - predicted, predicted === 0 ? null : (actual - predicted) / predicted, observedAt, observedAt);
        markRows(db, 'prediction_observations', 'id=?', stableId(`${MARKER}-PRED`, i + 1));
      }
    })();
    return count(db, `SELECT COUNT(*) AS n FROM prediction_observations WHERE id LIKE '${MARKER}-PRED-%'`);
  }
}

export const seedFactoryService = new SeedFactoryService();
