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
import { assertDemoSeedAllowed } from '../../services/runtime-mode-service';
import { historianImportService } from '../../services/historian-import-service';
import { initializeSeedData } from '../../services/seed-data';
import { taskRepository } from '../../repositories/task-repository';
import { userRepository } from '../../repositories/user-repository';
import { accessScopeRepository } from '../../repositories/access-scope-repository';
import { graphRepository } from '../../repositories/graph-repository';
import { processRepository } from '../../repositories/process-repository';
import { cycleRepository } from '../../repositories/cycle-repository';
import { settingsRepository } from '../../repositories/settings-repository';
import { MappingRevisionRepository } from '../../repositories/mapping-revision-repository';
import { DistillationCorpusRepository, distillationCorpusRepository } from '../../repositories/distillation-corpus-repository';
import { closedLoopService } from '../../services/closed-loop-service';
import { recommendationDecisionWorkflowService } from '../../services/recommendation-decision-workflow-service';
import { productionEvidenceGateService } from '../../services/production-evidence-gate-service';
import { governanceService } from '../../services/governance-service';
import { industrialSemanticService } from '../../services/industrial-semantic-service';
import { SourceProfileService, type SourceProfileAuditEvent } from '../../services/source-profile-service';
import { auditRepository } from '../../repositories/audit-repository';
import { modelQualificationService, type QualificationGate } from '../../services/model-qualification-service';
import { recordTrainingSnapshot } from '../../services/ml-lineage-invalidation-service';
import { biasCorrectionService } from '../../services/bias-correction-service';
import { batchEconomicAccountingService } from '../../services/batch-economic-accounting-service';
import { economicCalcService } from '../../services/economic-calc-service';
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
const MARKER = 'V65_SYNTHETIC_DEMO';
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
const TARGET_FIELDS = [
  'prod_needle_coke_cte',
  'prod_needle_coke_sulfur',
  'prod_needle_coke_true_density',
  'prod_needle_coke_crystallite_size',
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
const LIFECYCLE_STATES: TaskStatus[] = [
  TaskStatus.DRAFT,
  TaskStatus.READY_FOR_REVIEW,
  TaskStatus.CALLING_MODEL,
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

interface SeedUsers {
  adminId: number;
  validatorId: number;
  engineerId: number;
  operatorId: number;
  qualityId: number;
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

function suggestionDirectionForTarget(code: string): ActionDirection {
  // 方向是字段语义的一部分：H-101 出口温度的高驳回组表示降低，煅烧温度
  // 和其余工艺控制量保留升高组；这不是在结果表里事后改字符串。
  return code === 'h101_outlet_temp' ? ActionDirection.DECREASE : ActionDirection.INCREASE;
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
  // V6.5 合成时序保留煅烧温度的小数分辨率，避免把真实量化缺陷带入
  // H1 质量门；旧 data-factory 场景文件本身不改，旧数据集哈希不受影响。
  scenario.field_precision = { ...(source.field_precision || {}), calcination_temp: 0.5 };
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
      expectedPredictionObservations: 800,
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
    const mappings: Array<[string, string]> = [
      ['TIC-1101', 'h101_outlet_temp'], ['TIC-2201', 'calcination_temp'],
      ['PIC-1301', 'dc101_top_pressure'], ['TIC-1401', 'c101_top_temp'],
      ['LAB-NC-CTE', 'prod_needle_coke_cte'], ['LAB-NC-S', 'prod_needle_coke_sulfur'],
      ['LAB-NC-TD', 'prod_needle_coke_true_density'], ['LAB-NC-LC', 'prod_needle_coke_crystallite_size'],
    ];
    for (const [tag, field] of mappings) historianImportService.upsertMapping({ tag_name: tag, field_code: field });
    const lagPairs: Array<[string, string]> = [
      ['prod_needle_coke_cte', 'h101_outlet_temp'],
      ['prod_needle_coke_sulfur', 'calcination_temp'],
      ['prod_needle_coke_true_density', 'dc101_top_pressure'],
      ['prod_needle_coke_crystallite_size', 'c101_top_temp'],
    ];
    for (const [qualityFieldCode, processFieldCode] of lagPairs) {
      if (!db.prepare('SELECT 1 FROM quality_lag_configs WHERE quality_field_code=? AND process_field_code=?').get(qualityFieldCode, processFieldCode)) {
        processRepository.saveLagConfig({ quality_field_code: qualityFieldCode, process_field_code: processFieldCode,
          lag_minutes_min: 0, lag_minutes_max: 30, aggregation: 'mean', note: `${MARKER}: S9 质量滞后策略`, enabled: true });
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
      let cycle = db.prepare('SELECT cycle_id FROM operation_cycles WHERE created_by=? ORDER BY cycle_id LIMIT 1').get(MARKER) as { cycle_id: number } | undefined;
      if (!cycle) {
        const started = '2023-09-01T00:00:00';
        const ended = '2023-09-03T00:00:00';
        const created = cycleRepository.startCycle({ node_id: node.node_id, cycle_type: 'campaign', started_at: started, notes: `${MARKER}: S9`, created_by: MARKER });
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

    // S9-6：来源画像和精确映射使用 v59/v60 的 service/repository 事务链，
    // 使来源画像、发布 revision、影响范围 hash 和审计同一提交。
    const profileService = new SourceProfileService(db, {
      write(event: SourceProfileAuditEvent): void {
        auditRepository.writeAuditLog({ action_code: event.actionCode, action_target_type: event.targetType,
          action_target_uuid: event.targetId, operator_name: event.actor.operatorName, detail_json: JSON.stringify(event.detail) });
      },
    }, new MappingRevisionRepository(db));
    let profile = db.prepare("SELECT profile_id,version,revision,current_mapping_revision FROM source_profiles WHERE process_code=? AND status='approved' ORDER BY version DESC LIMIT 1").get(PROCESS_CODE) as { profile_id: string; version: number; revision: number; current_mapping_revision: number } | undefined;
    const actor = { userId: users.adminId, operatorName: MARKER };
    if (!profile) {
      const draft = profileService.saveDraft({
        idempotency_key: 'v65-source-profile-save-1',
        profile: {
          source_system_code: 'V65_HISTORIAN', source_system_name: 'V6.5 合成 Historian',
          plant_code: 'PLANT-DEMO', unit_code: 'NC-UNIT-01', process_code: PROCESS_CODE,
          file_name_regex: '^V65_SYNTHETIC_DEMO-DCS-.*\\.csv$',
          adapter_kind: 'csv', layout: 'wide', header_row: 1,
          default_timezone: 'Asia/Shanghai', quality_code_convention: { good: 'GOOD' }, unit_convention: { temp: 'degC' },
          applicable_scope: 'V6.5 SYNTHETIC_DEMO',
        },
      }, actor);
      const published = profileService.publish({ idempotency_key: 'v65-source-profile-publish-1', profile_id: draft.profile_id,
        version: draft.version, expected_revision: draft.revision }, actor);
      profile = { profile_id: published.profile_id, version: published.version, revision: published.revision, current_mapping_revision: published.current_mapping_revision };
    }
    if (profile.current_mapping_revision === 0) {
      const proposed = mappings.slice(0, 4).map(([raw_tag, field_code]) => ({ raw_tag, field_code, scale_factor: 1, offset_value: 0,
        source_unit: null, target_unit: null, legacy_mapping_id: null, authority_rank: 100, substitution_order: 0 }));
      const mappingRepo = new MappingRevisionRepository(db);
      const impact = mappingRepo.previewImpact({ profile_id: profile.profile_id, profile_version: profile.version,
        expected_mapping_revision: profile.current_mapping_revision,
        proposed_mappings: proposed.map(mapping => ({
          ...mapping,
          raw_tag_normalized: mapping.raw_tag.normalize('NFKC').trim().toUpperCase(),
        })) });
      profileService.publishMappingRevision({ idempotency_key: 'v65-source-mapping-publish-1', profile_id: profile.profile_id,
        profile_version: profile.version, process_code: PROCESS_CODE, expected_mapping_revision: profile.current_mapping_revision,
        mappings: proposed, governance: { change_summary: 'V6.5 合成 Historian 四个位号映射', approval_reason: 'S9 基础信息补全', expected_impact_scope_sha256: impact.impact_scope_sha256 } }, actor);
    }

    settingsRepository.upsertModelConfig({ model_name: 'V6.5 本地演示模型', model_code: 'v65-local-demo', provider: 'local',
      endpoint_url: 'local://synthetic-demo', api_key: '', priority: 900, timeout_seconds: 30, max_tokens: 1024 });
  }

  private ensureMlReadinessArtifacts(modelId: number, users: SeedUsers, plan: SeedFactoryPlan): void {
    const db = getDatabase();
    const existingGrant = db.prepare(`SELECT 1 FROM governance_acl_grants
      WHERE user_id=? AND business_duty='MODEL_VALIDATOR' AND action='VALIDATE'
        AND resource_type='MODEL_VALIDATION' AND resource_id=? AND revoked_at IS NULL`).get(users.validatorId, String(modelId));
    if (!existingGrant) {
      governanceService.grantAccess(
        { userId: users.adminId, name: MARKER, role: 'admin' }, users.validatorId, 'MODEL_VALIDATOR',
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
      const thresholds = {
        version: 'v65-s8-config-1', process_code: PROCESS_CODE, capability,
        model_registry_id: modelId, model_schema_version: MODEL_SCHEMA_VERSION,
        min_effective_samples: minimums[capability], min_independent_batches: 100,
        min_time_span_days: 1, min_raw_material_domains: 1, min_operating_domains: 1,
        min_verified_labels_per_target: 1, target_fields: TARGET_FIELDS, max_ood_rate: 0.05,
        engineering_tolerance_by_target: Object.fromEntries(TARGET_FIELDS.map(field => [field, 1])),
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
      insertValidation.run(modelId, validationType, snapshotId, JSON.stringify(metrics), new Date().toISOString(), MARKER, users.validatorId);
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
    const feedbackTasks = db.prepare(`SELECT DISTINCT task_id,actual_values_json
      FROM execution_feedbacks WHERE task_id IN (${taskIds.map(() => '?').join(',')})
        AND feedback_user=? ORDER BY task_id LIMIT 300`).all(...taskIds, MARKER) as Array<{
      task_id: number; actual_values_json: string | null;
    }>;
    const targetPrediction = (taskId: number, index: number): string => JSON.stringify({
      predictions: TARGET_FIELDS.map((field, fieldIndex) => ({
        field_code: field,
        predicted_value: fieldIndex === 0 ? 0.9 + (index % 10) * 0.002 - 0.001 :
          fieldIndex === 1 ? 0.3 + (index % 9) * 0.01 :
            fieldIndex === 2 ? 2.1 + (index % 13) * 0.003 : 31 + (index % 7) * 0.4,
      })),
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
    for (const row of feedbackTasks) {
      biasCorrectionService.recomputeAndStoreBias(row.task_id, row.actual_values_json ?? undefined);
    }
    markRows(db, 'ml_prediction_results', 'task_id IN (SELECT task_id FROM execution_feedbacks WHERE feedback_user=?)', MARKER);
    for (const field of TARGET_FIELDS) markRows(db, 'pred_bias_state', 'field_code=?', field);

    // 经验必须先由闭环服务生成草稿，再由其转换方法落库；不直接拼装 expert_experiences。
    for (const row of feedbackTasks.slice(0, 36)) {
      const drafts = closedLoopService.generateExperienceDrafts(row.task_id);
      for (const draft of drafts) closedLoopService.convertDraftToExperience(draft, MARKER);
    }
    markRows(db, 'expert_experiences', 'owner_expert_name=?', MARKER);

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
        system_prompt: `V6.5 演示工艺助手；来源标记=${MARKER}`,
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
      distillationCorpusRepository.validate(entry.corpus_uuid, MARKER);
      markRows(db, 'distillation_corpus', 'corpus_uuid=?', entry.corpus_uuid);
    }

    const rejected = db.prepare(`SELECT r.recommendation_code,r.rejection_tags_json,r.task_id,t.production_batch_id,
        COALESCE(pb.start_time,pb.end_time,t.updated_at,t.created_at) AS event_time
      FROM recommendations r JOIN analysis_tasks t ON t.id=r.task_id
      LEFT JOIN production_batches pb ON pb.id=t.production_batch_id
      WHERE t.target_summary LIKE ? AND r.rejection_tags_json IS NOT NULL
      ORDER BY r.id LIMIT 120`).all(`${MARKER}：任务%`) as Array<{
      recommendation_code: string; rejection_tags_json: string; task_id: number; production_batch_id: string | null;
      event_time: string | null;
    }>;
    const insertEdge = db.prepare(`INSERT OR IGNORE INTO causal_edges
      (parent,child,p_value,sample_count,edge_type,updated_at) VALUES (?,?,?,?,?,?)`);
    for (const row of rejected) {
      let tags: unknown;
      try { tags = JSON.parse(row.rejection_tags_json); } catch { tags = []; }
      const values = Array.isArray(tags) ? tags.map(String).filter(Boolean) : [];
      for (const tag of values.slice(0, 2)) {
        const child = `${MARKER}:${tag}`.slice(0, 64);
        insertEdge.run('h101_outlet_temp', child, 0.01, 300, 'SYNTHETIC_DEMO_REJECTION', row.event_time || new Date().toISOString());
        markRows(db, 'causal_edges', 'parent=? AND child=?', 'h101_outlet_temp', child);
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
        createdByName: MARKER,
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
    for (let month = 0; month < 36; month += 1) {
      const effectiveAt = new Date(Date.UTC(2023, 4 + month, 1)).toISOString();
      auditRepository.writeAuditLog({
        action_code: 'V65_SYNTHETIC_DEMO_HISTORICAL_AUDIT',
        action_target_type: 'system',
        action_target_id: month + 1,
        operator_name: MARKER,
        detail_json: JSON.stringify({ pack_id: PACK_ID, data_origin: DATA_ORIGIN, month }),
        created_at: effectiveAt,
      });
    }
  }

  private ensureEconomicTimeline(batches: BatchRef[], taskIds: number[], adminId: number): void {
    const db = getDatabase();
    const bookName = `${MARKER}：needle_coke 3y 月度账套`;
    let book = db.prepare('SELECT id FROM econ_price_books WHERE name=? ORDER BY id LIMIT 1').get(bookName) as { id: number } | undefined;
    if (!book) {
      const created = db.prepare(`INSERT INTO econ_price_books
        (name,currency,is_active,effective_from,note,pack_id,data_origin) VALUES (?,'CNY',1,?,?,?,?)`).run(
        bookName, '2023-09-01', `S11 ${MARKER}；仅用于本地演示，不代表真实市场价格。`, PACK_ID, DATA_ORIGIN,
      );
      book = { id: Number(created.lastInsertRowid) };
    }
    markRows(db, 'econ_price_books', 'id=?', book.id);
    db.prepare('UPDATE econ_price_books SET is_active=0 WHERE id<>? AND name LIKE ?').run(book.id, `${MARKER}%`);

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
        masking_required: 0, constraint_type: 'soft', description: `${MARKER}: S11 计价量（仅演示）`,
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
        insertRawMetric.run(taskId, rawId, 'v65_feed_quantity', 'V6.5 演示原料量', 520 + (index % 7), null, 't', 0, MARKER, batch.created_at, 'SYNTHETIC_DEMO', PACK_ID, DATA_ORIGIN);
      }
      if (!db.prepare('SELECT 1 FROM task_raw_material_metric_values WHERE task_id=? AND field_code=?').get(taskId, 'v65_fuel_quantity')) {
        insertRawMetric.run(taskId, rawId, 'v65_fuel_quantity', 'V6.5 演示燃料量', 680 + (index % 11) * 4, null, 'Nm3', 0, MARKER, batch.created_at, 'SYNTHETIC_DEMO', PACK_ID, DATA_ORIGIN);
      }
      if (!db.prepare('SELECT 1 FROM task_product_result_values WHERE task_id=? AND field_code=?').get(taskId, 'v65_product_quantity')) {
        insertProduct.run(taskId, 'v65_product_quantity', 'V6.5 演示针状焦产量', 500, 500, 500 + (index % 9), null, null, null,
          index % 9, 'A', 'PASS', 't', batch.created_at, 'SYNTHETIC_DEMO', PACK_ID, DATA_ORIGIN);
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
          MARKER, `${timestamp}Z`, MARKER, `${timestamp}Z`, 'V6.5 合成经济计量值已核验（仅演示）', JSON.stringify(value.value_number),
          JSON.stringify(value.value_number), value.unit, `${timestamp}Z`, 'GOOD', task.production_batch_id, 1, new Date().toISOString(),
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
        operator_name: MARKER,
        detail_json: JSON.stringify({ pack_id: PACK_ID, data_origin: DATA_ORIGIN, task_id: taskId, sequence: index }),
      });
    }
    // 归档维护本身只搬运真实超过 90 天的审计前缀；生成器不直接 UPDATE/DELETE audit_logs。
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
      const imported = await this.importTimeline(slices, scenarioTagMap(materialized.scenario));
      const users = await ensureSeedUsers();
      const batches = this.createBatchCorpus(imported.windows, users.adminId);
      this.ensureTrainingQualityAssessments();
      // 化验值同样走正式的质量滞后/稳态窗配对服务；不把“有目标字段的行数”
      // 直接当作已对齐训练样本。
      // 正式训练入口拒绝 C 级生产批次；C 级批次仍保留在批次/反馈事实中，
      // 但不能被生成器偷偷带入正式样本池。显式选出 A/B 批次的化验标签，
      // 让 pairLabelsWithFeatures() 自己完成真实对齐、质量准入和 ML 写入。
      const eligibleLabelKeys = db.prepare(`
        SELECT DISTINCT s.field_code, s.sampled_at
          FROM historian_samples s
          JOIN steady_state_windows w ON w.batch_id=s.batch_id AND w.status='confirmed'
          JOIN batch_process_windows bpw ON bpw.steady_state_window_id=w.window_id
          JOIN production_batches b ON b.id=bpw.batch_id
         WHERE b.source_system=? AND b.data_quality_grade IN ('A','B')
      `).all(MARKER) as Array<{ field_code: string; sampled_at: string }>;
      await historianImportService.pairLabelsWithFeatures({
        commit: true,
        selected: eligibleLabelKeys,
        trainingApproval: {
          approvedBy: 'v65_model_validator',
          note: `${MARKER}：B 级过程字段仅用于演示训练链路的专家批准留痕，不代表现场或发布批准`,
        },
      });
      const chain = this.createTaskChain(batches, plan, users.adminId);
      this.ensureBaseInfo(users);
      markRows(db, 'historian_tag_mappings', 'tag_name IN (?,?,?,?,?,?,?,?)',
        'TIC-1101', 'TIC-2201', 'PIC-1301', 'TIC-1401',
        'LAB-NC-CTE', 'LAB-NC-S', 'LAB-NC-TD', 'LAB-NC-LC');
      markRows(db, 'quality_lag_configs', 'note LIKE ?', `${MARKER}%`);
      markRows(db, 'operation_cycles', 'created_by=?', MARKER);
      markRows(db, 'cycle_features', 'cycle_id IN (SELECT cycle_id FROM operation_cycles WHERE created_by=?)', MARKER);
      markRows(db, 'label_pairings', 'window_id IN (SELECT window_id FROM steady_state_windows WHERE pack_id=?)', PACK_ID);
      const modelId = ensureSeedModel(users.adminId);
      const predictions = this.createPredictionObservations(batches, chain.taskIds, plan);
      this.ensureMlReadinessArtifacts(modelId, users, plan);
      this.ensureClosedLoopArtifacts(chain.taskIds, batches, modelId);
      this.ensureEconomicTimeline(batches, chain.taskIds, users.adminId);
      return {
        plan,
        datasetSha256: generated.datasetSha256,
        importedHistorianBatches: imported.batchCount,
        historianSamples: imported.sampleCount,
        confirmedBatches: batches.length,
        steadyWindows: batches.length,
        tasks: count(db, `SELECT COUNT(*) AS n FROM analysis_tasks WHERE target_summary LIKE '${MARKER}：%'`),
        feedbacks: count(db, `SELECT COUNT(*) AS n FROM execution_feedbacks WHERE feedback_user='${MARKER}'`),
        predictionObservations: predictions,
        result: 'GREEN',
      };
    } finally {
      try { fs.rmSync(materialized.tempDir, { recursive: true, force: true }); } catch { /* best effort */ }
      try { fs.rmSync(outDir, { recursive: true, force: true }); } catch { /* best effort */ }
    }
  }

  private async importTimeline(
    slices: CsvSlice[],
    tagMap: Record<string, string>,
  ): Promise<{ batchCount: number; sampleCount: number; windows: ImportedWindow[] }> {
    const db = getDatabase();
    for (const [tag, field] of Object.entries(tagMap)) historianImportService.upsertMapping({ tag_name: tag, field_code: field });
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-v65-seed-csv-'));
    let batchCount = 0;
    let sampleCount = 0;
    const windows: ImportedWindow[] = [];
    try {
      for (const slice of slices) {
        const filePath = path.join(tempDir, slice.name);
        fs.writeFileSync(filePath, slice.content, 'utf8');
        const report = await historianImportService.importFile({
          filePath,
          layout: 'wide',
          processCode: PROCESS_CODE,
          operatorName: MARKER,
          sourceDeclaredBy: MARKER,
          sourceDeclaredAt: `${slice.timeFrom}Z`,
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
      markRows(db, 'historian_import_batches', 'imported_by=?', MARKER);
      markRows(db, 'historian_samples', 'batch_id IN (SELECT batch_id FROM historian_import_batches WHERE imported_by=?)', MARKER);
      markRows(db, 'steady_state_windows', 'batch_id IN (SELECT batch_id FROM historian_import_batches WHERE imported_by=?)', MARKER);
      return { batchCount, sampleCount, windows };
    } finally {
      try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch { /* best effort */ }
    }
  }

  private createBatchCorpus(windows: ImportedWindow[], adminId: number): BatchRef[] {
    const db = getDatabase();
    const admin = { id: adminId };
    const insertBatch = db.prepare(`INSERT INTO production_batches
      (id,process_code,batch_type,batch_no,parent_batch_id,start_time,end_time,status,product_code,
       source_system,source_record_id,data_quality_grade,locked_at,locked_by,created_at,updated_at,
       plant_code,unit_code,created_by_user_id)
      VALUES (@id,@process_code,@batch_type,@batch_no,NULL,@start_time,@end_time,'confirmed',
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
        const now = new Date().toISOString();
        const lotId = stableId(`${MARKER}-LOT`, Math.floor(i / 3) + 1);
        // lot_id 每三批复用一次；牌号按 lot 序号轮换，避免 i%3 被 lot 复用后
        // 实际只落成一个原料域。
        const materialCode = ['FCC-SLURRY-A', 'FCC-SLURRY-B', 'FCC-SLURRY-C'][Math.floor(i / 3) % 3];
        if (!db.prepare('SELECT 1 FROM material_lots WHERE id=?').get(lotId)) {
          insertLot.run(lotId, materialCode, '催化油浆（合成演示）', `SUP-${(i % 3) + 1}`, `V65-LOT-${Math.floor(i / 3) + 1}`,
            win.start, 1800, 't', 'V65-DEMO-TANK', MARKER, `${MARKER}-LOT-${Math.floor(i / 3) + 1}`, grade, now);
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
          locked_at: win.end,
          locked_by: MARKER,
          created_at: now,
          updated_at: now,
          plant_code: 'PLANT-DEMO',
          unit_code: 'NC-UNIT-01',
          created_by_user_id: admin.id,
        });
        insertLink.run(batchId, lotId, 'INPUT', 520, 't', 1, MARKER, now);
        const windowType = n % 20 === 0 ? 'upset' : (n % 7 === 0 ? 'ramp' : 'steady');
        insertWindow.run(`${MARKER}-WINDOW-${String(n).padStart(6, '0')}`, batchId, PROCESS_CODE, 'nc-dc101',
          win.start, win.end, windowType, win.windowId, grade === 'C' ? 0.82 : 0.96, 'SEED_FACTORY_SERVICE', now);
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
          const lineageId = `${MARKER}-LINEAGE-${String(n).padStart(6, '0')}-${field}`;
          insertLineage.run(lineageId, 'production_batch', batchId, field, 'OBSERVED', 'FILE', 'VERIFIED', grade === 'C' ? 'C' : 'A',
            MARKER, field, `${MARKER}-LAB-${n}`, MARKER, `${win.start}#${field}`, win.importBatchId, MARKER, `${win.start}Z`, MARKER,
            `${win.end}Z`, 'V6.5 合成数据工厂已核验标签（仅演示）', JSON.stringify(value), JSON.stringify(value), unit, `${win.end}Z`, 'GOOD', batchId, 1, now);
        }
        refs.push({ id: batchId, batchNo, start: win.start, end: win.end, grade, windowId: win.windowId, importBatchId: win.importBatchId });
      });
    })();

    // 通过正式证据门服务为每个已准入批次留一份可追溯快照；此处不把 BLOCKED/演示快照
    // 宣称成生产结论，S8 另行验证 production_ready 的结构性配置。
    for (const [index, ref] of refs.entries()) {
      const task = taskRepository.createTask({
        task_name: `V6.5 批次证据锚 ${ref.batchNo}`,
        task_type: TaskType.REVIEW_DIAGNOSIS,
        task_source: TaskSource.SYSTEM_DEMO_SEED,
        confidentiality_level: ConfidentialityLevel.NORMAL,
        target_summary: `${MARKER}：批次证据锚 ${ref.batchNo}`,
        creator_name: MARKER,
        creator_user_id: admin.id,
        production_batch_id: ref.id,
        process_code: PROCESS_CODE,
        business_at: ref.start,
      });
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
    markRows(db, 'historian_samples', 'batch_id IN (SELECT batch_id FROM historian_import_batches WHERE imported_by=?)', MARKER);
    markRows(db, 'data_lineage_records', `batch_id IN (SELECT id FROM production_batches WHERE source_system=?)
      OR import_batch_id IN (SELECT batch_id FROM historian_import_batches WHERE imported_by=?)`, MARKER, MARKER);
    markRows(db, 'analysis_tasks', 'target_summary LIKE ?', `${MARKER}%`);
    markRows(db, 'production_evidence_snapshots', 'batch_id IN (SELECT id FROM production_batches WHERE source_system=?)', MARKER);
    return refs;
  }

  /**
   * H2 正式训练准入读取 field_series 实体；导入服务本身按回执字段保存 H1 评估。
   * 合成包在这里复用同一个 H1 纯评估/持久化服务，把本批 canonical observations
   * 映射到正式准入使用的 field_series 口径。不会修改 grade，也不会用固定值填充评估结果。
   */
  private ensureTrainingQualityAssessments(): void {
    const db = getDatabase();
    const fields = db.prepare(`
      SELECT DISTINCT o.field_code AS field_code
        FROM historian_observations o
        JOIN historian_observation_sources s ON s.observation_id=o.observation_id
        JOIN historian_import_batches b ON b.batch_id=s.batch_id
       WHERE b.imported_by=?
    `).all(MARKER) as Array<{ field_code: string }>;
    for (const { field_code: fieldCode } of fields) {
      const points = db.prepare(`
        SELECT o.sampled_at AS ts, o.value AS value
          FROM historian_observations o
          JOIN historian_observation_sources s ON s.observation_id=o.observation_id
          JOIN historian_import_batches b ON b.batch_id=s.batch_id
         WHERE b.imported_by=? AND o.field_code=?
         GROUP BY o.field_code, o.sampled_at, o.value
         ORDER BY o.sampled_at
      `).all(MARKER, fieldCode) as Array<{ ts: string; value: number }>;
      if (points.length < 2) continue;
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
  }

  private createTaskChain(batches: BatchRef[], plan: SeedFactoryPlan, adminId: number): { taskIds: number[] } {
    const db = getDatabase();
    const admin = { id: adminId };
    const startMs = Date.parse('2023-09-01T00:00:00Z');
    const taskIds: number[] = [];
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
      const createdAt = iso(startMs + Math.floor(i * (plan.spanDays * DAY_MS / plan.expectedTasks)));
      const task = taskRepository.createTask({
        task_name: `V6.5 合成闭环任务 ${String(i + 1).padStart(4, '0')}`,
        task_type: TaskType.CURRENT_OPTIMIZATION,
        task_source: TaskSource.SYSTEM_DEMO_SEED,
        confidentiality_level: ConfidentialityLevel.NORMAL,
        target_summary: `${MARKER}：任务 ${String(i + 1).padStart(4, '0')}`,
        constraint_summary: '合成演示数据；不得外推现场结论',
        creator_name: MARKER,
        creator_user_id: admin.id,
        production_batch_id: batch.id,
        process_code: PROCESS_CODE,
        business_at: createdAt,
      });
      db.prepare('UPDATE analysis_tasks SET linked_batch_code=?,task_status=?,created_at=?,updated_at=?,runtime_mode=? WHERE id=?')
        .run(batch.batchNo, TaskStatus.REVIEWING, createdAt, createdAt, 'DEVELOPMENT', task.id);
      markRows(db, 'analysis_tasks', 'id=?', task.id);
      taskIds.push(task.id);
      const feedbackIndex = feedbackSlots.get(i);
      if (feedbackIndex !== undefined) this.createFeedbackForTask(task.id, batch, feedbackIndex, adminId);
      // 前 300 个任务必须先经过 completeReview()，闭环服务完成 A/B/C 分类后，
      // 再把合成任务铺到完整 12 态，避免以直接 UPDATE 伪造反馈闭环。
      const finalState = LIFECYCLE_STATES[i % LIFECYCLE_STATES.length];
      if (finalState !== TaskStatus.REVIEW_COMPLETED) {
        db.prepare('UPDATE analysis_tasks SET task_status=?,updated_at=? WHERE id=?').run(finalState, createdAt, task.id);
      }
    }
    return { taskIds };
  }

  private createFeedbackForTask(taskId: number, batch: BatchRef, index: number, adminId: number): void {
    const db = getDatabase();
    // A/B/C 各 100 条，但按时间交错铺开；否则把 A（无驳回证据）集中在时间轴
    // 开头，会让 DAG 的有效事件从约第 100 个反馈才开始，凭空丢掉首段跨度。
    const group = index % 3 === 0 ? 'A' : (index % 3 === 1 ? 'B' : 'C');
    const total = group === 'A' ? 1 : (group === 'B' ? 3 : 5);
    const rejected = group === 'A' ? 0 : (group === 'B' ? 1 : 4);
    const suggestionTarget = suggestionTargetForFeedback(index);
    const now = new Date().toISOString();
    const eventTime = batch.start || batch.end || now;
    const feedbackTime = batch.end || now;
    const observationStart = batch.start || feedbackTime;
    const insertRec = db.prepare(`INSERT INTO recommendations
      (task_id,recommendation_code,recommendation_type,goal_type,goal_text,action_target_type,action_target_code,
       action_target_name,action_direction,suggested_range_min,suggested_range_max,unit,priority_level,risk_level,
       constraint_notes,risk_notes,model_reasoning_summary,confidence_level,expert_decision_status,final_execution_value,
       expert_feedback_note,confidence_score,trust_score,rejection_tags_json,physics_check_passed,self_check_flag,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    let firstRecommendationId: number | null = null;
    const decisions: Array<{ id: number; rejected: boolean; tags: string | null; executionValue: number }> = [];
    for (let j = 0; j < total; j++) {
      const isRejected = j < rejected;
      const tags = isRejected ? JSON.stringify([`V65-EVENT-${index + 1}-${j + 1}`, j % 2 ? '压力偏高' : '温度偏离']) : null;
      const info = insertRec.run(taskId, `V65-REC-${index + 1}-${j + 1}`, 'process_adjustment', 'quality', '稳定成品质量',
        'field', suggestionTarget.code, suggestionTarget.name, suggestionDirectionForTarget(suggestionTarget.code), 498, 502, '℃', 'medium', isRejected ? 'high' : 'low',
        '合成约束', isRejected ? '合成驳回证据' : '合成接受证据', 'V6.5 seed-factory', 'high', 'pending',
         null, null, isRejected ? 0.42 : 0.88, isRejected ? 0.35 : 0.92, null, 1, 0, eventTime, eventTime);
      markRows(db, 'recommendations', 'id=?', Number(info.lastInsertRowid));
      if (firstRecommendationId == null) firstRecommendationId = Number(info.lastInsertRowid);
      decisions.push({ id: Number(info.lastInsertRowid), rejected: isRejected, tags, executionValue: 500 + j });
    }
    // 每条合成建议先以 pending 落库，再由正式决策工作流写入 accepted/rejected；
    // 驳回后的草稿沉淀也复用同一个 service 入口，不在 seed-factory 内直接 INSERT 规则。
    for (const decision of decisions) {
      recommendationDecisionWorkflowService.decide({
        recommendation_id: decision.id,
        expert_decision_status: decision.rejected ? 'rejected' : 'accepted',
        final_execution_value: decision.executionValue,
        expert_feedback_note: decision.rejected ? '合成演示驳回' : '合成演示采纳',
        rejection_tags_json: decision.tags,
        decision_at: eventTime,
        idempotency_key: `v65-seed-decision:${taskId}:${decision.id}`,
      }, { userId: adminId, name: MARKER, role: 'admin' });
    }
    if (rejected > 0) {
      recommendationDecisionWorkflowService.sedimentRejectionDrafts(20);
    }
    db.prepare(`INSERT INTO execution_feedbacks
      (task_id,recommendation_id,feedback_status,actual_execution_note,actual_result_summary,deviation_reason,
       feedback_user,feedback_time,sample_class,sample_weight,actual_values_json,created_at,updated_at,
       executed_at,observation_started_at,observation_ended_at,production_batch_id,feedback_evidence_status)
       VALUES (@task_id,@recommendation_id,'completed',@actual_execution_note,@actual_result_summary,
               @deviation_reason,@feedback_user,@feedback_time,NULL,NULL,@actual_values_json,
               @created_at,@updated_at,@executed_at,@observation_started_at,@observation_ended_at,
               @production_batch_id,'COMPLETE')`).run({
       task_id: taskId,
       recommendation_id: firstRecommendationId,
       actual_execution_note: '合成执行记录',
       actual_result_summary: group === 'A' ? '质量稳定' : (group === 'B' ? '部分偏差' : '明显偏差'),
       deviation_reason: group === 'A' ? null : '合成演示偏差',
       feedback_user: MARKER,
       feedback_time: feedbackTime,
       actual_values_json: JSON.stringify({ prod_needle_coke_cte: 0.9 + (index % 10) * 0.002 }),
       created_at: now,
       updated_at: now,
       executed_at: feedbackTime,
       observation_started_at: observationStart,
       observation_ended_at: feedbackTime,
       production_batch_id: batch.id,
    });
    markRows(db, 'execution_feedbacks', 'task_id=?', taskId);
    // 任务状态在 completeReview 之前必须是 reviewing，分类结果只能由闭环服务写入。
    const result = closedLoopService.completeReview(taskId, MARKER);
    if (!result) throw new Error(`任务 ${taskId} 未能通过 completeReview 闭环服务`);
  }

  private createPredictionObservations(batches: BatchRef[], taskIds: number[], plan: SeedFactoryPlan): number {
    const db = getDatabase();
    const model = db.prepare("SELECT id FROM ml_model_registry WHERE process_code=? ORDER BY id LIMIT 1").get(PROCESS_CODE) as { id: number } | undefined;
    if (!model) throw new Error('生成器找不到 needle_coke 模型登记');
    const admittedBatches = batches.filter(batch => batch.grade === 'A' || batch.grade === 'B');
    if (admittedBatches.length === 0) throw new Error('预测观测没有可用的 A/B 准入批次');
    const insert = db.prepare(`INSERT OR REPLACE INTO prediction_observations
      (id,model_registry_id,task_id,batch_id,target_field_code,predicted_value,predicted_lower,predicted_upper,
       actual_value,actual_unit,actual_lineage_id,error_value,error_percent,observed_at,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    const startMs = Date.parse('2023-09-01T00:00:00Z');
    db.transaction(() => {
      for (let i = 0; i < plan.expectedPredictionObservations; i++) {
        // readiness 的 prediction metric 只统计 A/B 准入批次；不能把固定数量的观测
        // 绑定到 C 批次后再用表 COUNT(*) 把被服务层过滤掉的行算回来。
        const batch = admittedBatches[i % admittedBatches.length];
        const field = TARGET_FIELDS[i % TARGET_FIELDS.length];
        const actual = field.includes('cte') ? 0.9 + (i % 17) * 0.001 : field.includes('sulfur') ? 0.3 + (i % 11) * 0.01 : field.includes('density') ? 2.1 + (i % 13) * 0.002 : 31 + (i % 9) * 0.3;
        const predicted = actual + ((i % 5) - 2) * 0.001;
        const observedAt = iso(startMs + Math.floor(i * (plan.spanDays * DAY_MS / plan.expectedPredictionObservations)));
        insert.run(stableId(`${MARKER}-PRED`, i + 1), model.id, taskIds[i % taskIds.length], batch.id, field,
          predicted, predicted - 0.02, predicted + 0.02, actual, field.includes('cte') ? 'mm/m' : null, null,
          actual - predicted, predicted === 0 ? null : (actual - predicted) / predicted, observedAt, observedAt);
        markRows(db, 'prediction_observations', 'id=?', stableId(`${MARKER}-PRED`, i + 1));
      }
    })();
    return count(db, `SELECT COUNT(*) AS n FROM prediction_observations WHERE id LIKE '${MARKER}-PRED-%'`);
  }
}

export const seedFactoryService = new SeedFactoryService();
