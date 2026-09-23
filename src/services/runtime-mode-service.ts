import type Database from 'better-sqlite3';
import { getDatabase, appendChainedAuditRow } from '../main/database';
import { makeLogger } from '../main/logger';

const log = makeLogger('RuntimeMode');

/**
 * V6.0 A1 · 运行模式（Runtime Mode）服务。
 *
 * 规格源：《工智策_CogniPlant_开发任务清单_V6.0》A-01 + 《生产级验收测试用例》TC-RUNTIME-001/003。
 *
 * 三种模式：
 *   · DEMO        —— 演示/售前：允许演示数据、允许任意模型、结论只作展示。
 *   · DEVELOPMENT —— 开发/验证（默认）：允许演示与合成数据；结论只证"软件可靠"，不作生产证据。
 *   · PRODUCTION  —— 生产：使用已核验真实数据并执行正式证据门。
 *
 * ⚠ PRODUCTION **不表示联网、也不表示部署在生产控制网**（本系统永久单机离线，见 Q6 守卫）。
 *   它只切换"证据门"的严格度，绝不切换任何网络行为。
 *
 * PRODUCTION 五条禁令（A-01）与本文件的落地状态：
 *   ① 禁自动加载 Demo Seed          —— 本文件 assertDemoSeedAllowed / isDemoSeedAllowed（已落地）
 *   ② 禁 valueKind=ASSUMED 进正式分析 —— 本文件 assertNoAssumedValues（Wave 1 B1 已落地，
 *      接线在 task-state-machine.transition() 流转到 READY_FOR_REVIEW 时）
 *   ③ 禁测试模型被激活/获资格        —— 本文件 assertModelPromotionAllowed（已落地）
 *   ④ 禁未知来源数据进正式经济核算    —— **推迟到 Wave 1**（依赖 v45 数据血缘表，
 *      见文末 assertEconomicInputsTraceable 接线点 TODO）
 *   ⑤ 禁降级后继续生成"正式建议"      —— 本文件 assertFormalRecommendationAllowed（已落地）
 */

export const RUNTIME_MODES = ['DEMO', 'DEVELOPMENT', 'PRODUCTION'] as const;
export type RuntimeMode = (typeof RUNTIME_MODES)[number];

/** 新库默认运行模式。
 *
 * 取 DEVELOPMENT 而非 DEMO/PRODUCTION 的理由：
 *   · 取 PRODUCTION 会让一个尚无任何真实数据的新库自称"正式"，用户第一次分析就撞证据门；
 *   · 取 DEMO 会让"演示数据"成为默认真相，用户很容易把演示批次误当自家生产数据（正是 A-01 要根治的）；
 *   · DEVELOPMENT 居中：演示/合成数据允许存在（保持现有开箱体验与全部回归行为不变），
 *     但系统对外从不宣称这些结论是生产证据。真正上产线由管理员显式切换到 PRODUCTION。
 */
export const DEFAULT_RUNTIME_MODE: RuntimeMode = 'DEVELOPMENT';

/** 现场首次部署时可用环境变量把"新库初始化"直接钉到某模式（TC-RUNTIME-001 用它初始化生产库）。 */
export const RUNTIME_MODE_ENV_KEY = 'COGNIG_RUNTIME_MODE';

/**
 * V6.7 J3：**首启第一屏**用户选定的运行模式（建库之前问、建库时用）。
 *
 * 为什么不是"设置页里切一下"：演示种子在 `initDatabase()` 内植入，**早于任何界面出现**，
 * 首启向导与设置页切换都来不及——等界面能问的时候，演示数据已经在库里了。
 * 为什么不是"让客户配环境变量"：桌面快捷方式不带环境变量，客户双击必然落默认值；
 * 而按永久规则，发现「要使用者手动绕过」时默认答案是让软件自己兜住。
 *
 * ⚠ 这是**仅对全新库首次建库有效**的一次性选择：`ensureRuntimeProfile` 只在
 * 库里还没有 active 档案时读它。模式落库之后就是库里的事实，此处再写也不会改变什么。
 */
let _firstRunModeSelection: RuntimeMode | null = null;

/** 记录首启第一屏的选择（由主进程在 `initDatabase()` 之前调用）。非法值直接抛，不静默回落。 */
export function setFirstRunModeSelection(mode: unknown): void {
  const raw = typeof mode === 'string' ? mode.trim().toUpperCase() : '';
  if (!isValidMode(raw)) throw new Error(`首启运行模式选择非法：${String(mode)}`);
  _firstRunModeSelection = raw;
}

/** 读回首启选择（未选过为 null）。 */
export function getFirstRunModeSelection(): RuntimeMode | null {
  return _firstRunModeSelection;
}

/** 仅供测试夹具复位模块级状态。 */
export function _resetFirstRunModeSelectionForTests(): void {
  _firstRunModeSelection = null;
}

/**
 * 新库**即将**采用的运行模式——在库还没建出来、`getActiveMode()` 无从查起的启动早期使用。
 *
 * 优先级：首启第一屏的选择 > 环境变量 > 默认值。
 * 环境变量排在第二不是妥协：显式给了就不该再问（无人值守安装 / 取证夹具 / TC-RUNTIME-001
 * 都靠它），而第一屏只在"没人告诉过我"的时候才出现。
 */
export function resolveBootstrapRuntimeMode(): RuntimeMode {
  if (_firstRunModeSelection) return _firstRunModeSelection;
  const envRaw = (process.env[RUNTIME_MODE_ENV_KEY] || '').trim().toUpperCase();
  return isValidMode(envRaw) ? envRaw : DEFAULT_RUNTIME_MODE;
}

export interface RuntimeProfile {
  id: number;
  mode: RuntimeMode;
  is_active: number;
  created_at: string;
  created_by: string | null;
  activated_at: string | null;
  activated_by: string | null;
}

/** 违反运行模式禁令时抛出的专属错误（调用方据 errorCode 给人话提示）。 */
export class RuntimeModeViolationError extends Error {
  readonly errorCode = 'RUNTIME_MODE_FORBIDDEN';
  constructor(public readonly mode: RuntimeMode, public readonly rule: string, message: string) {
    super(message);
    this.name = 'RuntimeModeViolationError';
  }
}

// 每个 Database 句柄一份缓存（WeakMap：库关闭即随句柄回收；多库并存/测试重开库互不串味）。
const modeCache = new WeakMap<Database.Database, RuntimeMode>();

function db(explicit?: Database.Database): Database.Database {
  return explicit ?? getDatabase();
}

function isValidMode(v: unknown): v is RuntimeMode {
  return typeof v === 'string' && (RUNTIME_MODES as readonly string[]).includes(v);
}

function tableExists(database: Database.Database): boolean {
  return !!database.prepare(
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='system_runtime_profiles'"
  ).get();
}

/**
 * 低层审计写入：本函数会在 createAllTables 期间被调用，那时 repository 层依赖的单例尚未就绪，
 * 所以走 `main/database` 的底层入口而不是 audit-repository（后者也委托到同一处，不存在两份实现）。
 *
 * ⚠ V6.7 J65：这里**曾经**是裸 INSERT、不写链字段，指望 `backfillAuditChain` 事后补链。
 * 实测那条路走不通：`isDemoSeedAllowed` 每次 PRODUCTION 启动都写
 * `PRODUCTION_DEMO_SEED_BLOCKED`（本机累计 468 条），其中一部分落在 createAllTables 之外，
 * 后面没有任何回填；链尾一旦是 NULL，下一次审计写入就从创世锚重新分叉，链永久断裂。
 * 现在落地即封链——不再有"先留 NULL、回头再补"这个窗口。
 */
function writeBootstrapAudit(
  database: Database.Database,
  actionCode: string,
  detail: Record<string, unknown>,
): void {
  try {
    appendChainedAuditRow(database, {
      action_code: actionCode,
      action_target_type: 'system',
      operator_name: '系统',
      detail_json: JSON.stringify(detail),
    });
  } catch (e) {
    log.warn(`[RuntimeMode] 审计写入失败（不阻断启动）: ${(e as Error).message}`);
  }
}

/**
 * 启动时保证运行模式档案存在（幂等）。全新库落一条 active 记录；
 * 存量库（v44 升级后表为空）同样在此补种，故不需要在迁移里塞数据。
 *
 * 首次创建时读环境变量 COGNIG_RUNTIME_MODE（值非法则忽略并回落默认），此后**永不**再看环境变量
 * ——模式是库里的事实，不能被启动参数悄悄改掉。
 */
export function ensureRuntimeProfile(database?: Database.Database): RuntimeMode {
  const d = db(database);
  if (!tableExists(d)) {
    // 迁移未到位（异常态）：不 brick 启动，按默认模式行事（默认模式不阻断任何既有行为）。
    log.warn('[RuntimeMode] system_runtime_profiles 表不存在，按默认模式运行');
    modeCache.set(d, DEFAULT_RUNTIME_MODE);
    return DEFAULT_RUNTIME_MODE;
  }
  const active = d.prepare(
    'SELECT * FROM system_runtime_profiles WHERE is_active = 1 LIMIT 1'
  ).get() as RuntimeProfile | undefined;
  if (active && isValidMode(active.mode)) {
    modeCache.set(d, active.mode);
    return active.mode;
  }

  const envRaw = (process.env[RUNTIME_MODE_ENV_KEY] || '').trim().toUpperCase();
  // V6.7 J3：首启第一屏的选择优先于环境变量与默认值——它是这台机器上唯一一次
  // "由人回答"的机会，不能被一个谁也没设的环境变量默默顶掉。
  const initial: RuntimeMode = resolveBootstrapRuntimeMode();
  const initialSource: 'first_run_prompt' | 'env' | 'default' =
    _firstRunModeSelection ? 'first_run_prompt' : (isValidMode(envRaw) ? 'env' : 'default');
  d.prepare(`
    INSERT INTO system_runtime_profiles (mode, is_active, created_at, created_by, activated_at, activated_by)
    VALUES (?, 1, datetime('now'), '系统', datetime('now'), '系统')
  `).run(initial);
  modeCache.set(d, initial);

  // TC-RUNTIME-001：生产模式初始化必须留下审计痕迹（其它模式也记，便于溯源"这库当初怎么开的"）。
  writeBootstrapAudit(d, initial === 'PRODUCTION' ? 'RUNTIME_PRODUCTION_INITIALIZED' : 'RUNTIME_MODE_INITIALIZED', {
    mode: initial,
    from_env: initialSource === 'env',
    // J3：现场排障第一问是"这库当初是怎么开的"。只记 from_env 答不了
    // "用户到底看没看见那一屏"，所以来源要说清是人选的、环境变量给的，还是默认值兜的。
    mode_source: initialSource,
    note: initial === 'PRODUCTION' ? '生产模式初始化：演示种子全部跳过，正式证据门已生效' : '运行模式档案初始化',
  });
  log.info(`[RuntimeMode] 运行模式档案已初始化：${initial}`);
  return initial;
}

/** 读当前 active 运行模式（带按库缓存，读操作免 token）。 */
export function getActiveMode(database?: Database.Database): RuntimeMode {
  const d = db(database);
  const cached = modeCache.get(d);
  if (cached) return cached;
  try {
    if (!tableExists(d)) return DEFAULT_RUNTIME_MODE;
    const row = d.prepare(
      'SELECT mode FROM system_runtime_profiles WHERE is_active = 1 LIMIT 1'
    ).get() as { mode: string } | undefined;
    const mode = row && isValidMode(row.mode) ? row.mode : DEFAULT_RUNTIME_MODE;
    modeCache.set(d, mode);
    return mode;
  } catch {
    return DEFAULT_RUNTIME_MODE;
  }
}

export function isProductionMode(database?: Database.Database): boolean {
  return getActiveMode(database) === 'PRODUCTION';
}

/** 运行模式档案历史（最新在前）——供治理页/状态条查看"何时由谁切到哪个模式"。 */
export function listRuntimeProfiles(database?: Database.Database): RuntimeProfile[] {
  const d = db(database);
  if (!tableExists(d)) return [];
  return d.prepare('SELECT * FROM system_runtime_profiles ORDER BY id DESC').all() as RuntimeProfile[];
}

/**
 * 切换运行模式（高危写：IPC 层须 admin + capability op `runtime.switchMode`）。
 * 旧 active 置 0 后再插新 active，保证唯一 active 部分索引恒成立；全程单事务。
 */
export function switchMode(
  targetMode: unknown,
  actor: { name: string },
  database?: Database.Database,
): RuntimeProfile {
  const raw = typeof targetMode === 'string' ? targetMode.trim().toUpperCase() : '';
  if (!isValidMode(raw)) throw new Error(`未知运行模式：${String(targetMode)}`);
  const d = db(database);
  if (!tableExists(d)) throw new Error('运行模式表不存在，请先完成数据库迁移');
  const operator = String(actor?.name || '').trim() || '系统';
  const previous = getActiveMode(d);

  const tx = d.transaction(() => {
    d.prepare('UPDATE system_runtime_profiles SET is_active = 0 WHERE is_active = 1').run();
    const inserted = d.prepare(`
      INSERT INTO system_runtime_profiles (mode, is_active, created_at, created_by, activated_at, activated_by)
      VALUES (?, 1, datetime('now'), ?, datetime('now'), ?)
    `).run(raw, operator, operator);
    return Number(inserted.lastInsertRowid);
  });
  const id = tx();
  modeCache.set(d, raw);
  writeBootstrapAudit(d, 'RUNTIME_MODE_SWITCHED', { from: previous, to: raw, operator });
  log.info(`[RuntimeMode] 运行模式已切换：${previous} → ${raw}（操作者 ${operator}）`);
  return d.prepare('SELECT * FROM system_runtime_profiles WHERE id = ?').get(id) as RuntimeProfile;
}

// ── 禁令 ①：演示种子 ────────────────────────────────────────────────────────
/**
 * 演示/示例数据是否允许写入（自动种子与手动"一键载入"共用）。
 * PRODUCTION 一律 false，并落审计（不得静默无痕）。
 */
export function isDemoSeedAllowed(scope: string, database?: Database.Database): boolean {
  const d = db(database);
  if (getActiveMode(d) !== 'PRODUCTION') return true;
  writeBootstrapAudit(d, 'PRODUCTION_DEMO_SEED_BLOCKED', {
    scope,
    rule: 'A-01①',
    note: '生产模式禁止加载演示/示例数据，本次已跳过',
  });
  return false;
}

/** 手动路径（demo:install 等）用：直接抛错，让 UI 拿到明确拒绝原因。 */
export function assertDemoSeedAllowed(scope: string, database?: Database.Database): void {
  if (!isDemoSeedAllowed(scope, database)) {
    throw new RuntimeModeViolationError('PRODUCTION', 'A-01①',
      '当前为生产模式，禁止载入演示数据；如需演示请先切换到演示或开发模式');
  }
}

// ── 禁令 ③：测试模型不得激活 / 获资格 ───────────────────────────────────────
/** 判定训练证据是否具备"生产资格"所需的最小字段（取自 model_training_runs 行）。 */
export interface TrainingEvidenceLike {
  id?: number;
  source_type?: string | null;
  source_reference?: string | null;
  status?: string | null;
  dataset_snapshot_json?: string | null;
  training_config_json?: string | null;
}

/** 演示/合成/测试/混合/来源不明标记（出现在数据集快照或来源引用中即视为非生产证据）。 */
const NON_PRODUCTION_MARKERS = [
  'builtin-needle-coke-demo', 'demo-nc-', '"demo"', 'synthetic', 'data_factory', 'datafactory',
  'fixture', 'sandbox', 'mixed', 'legacy_existing',
];

export interface EvidenceClassification {
  productionGrade: boolean;
  /** 不合格原因（人话，可直接上屏）；合格时为空数组。 */
  reasons: string[];
}

/**
 * 从**现有证据**派生"是否为测试模型"——不新增任何状态列，不建平行真相源（全局裁定 5）。
 *
 * 判据（任一命中即非生产级）：
 *   a) 训练证据未通过数据集验证（status !== 'validated'）；
 *   b) 来源为 LEGACY_MIGRATED（从已退役的实验/DOE 中心迁来的历史收据，其数据来源不可核验）；
 *   c) 数据集快照/来源引用中带演示、合成、数据工厂、沙箱、混合来源或未核验历史来源标记。
 *
 * ⚠ Wave 1 数据血缘（v45）落地后，此判据应升级为"逐字段血缘可追溯 + 来源为 FILE/MANUAL 真实记录"，
 *   届时在本函数内替换判据 c 即可，调用点不动。
 */
export function classifyTrainingEvidence(run: TrainingEvidenceLike | null | undefined): EvidenceClassification {
  const reasons: string[] = [];
  if (!run) return { productionGrade: false, reasons: ['训练证据不存在'] };
  if (String(run.status || '') !== 'validated') reasons.push('训练证据未通过数据集验证');
  if (String(run.source_type || '') === 'LEGACY_MIGRATED') {
    reasons.push('训练证据来自已退役模块的历史迁移收据，数据来源不可核验');
  }
  const haystack = `${run.dataset_snapshot_json || ''} ${run.source_reference || ''} ${run.training_config_json || ''}`.toLowerCase();
  const hit = NON_PRODUCTION_MARKERS.find(marker => haystack.includes(marker));
  if (hit) reasons.push(`训练数据集带非生产来源标记（${hit}）`);
  return { productionGrade: reasons.length === 0, reasons };
}

/**
 * 模型晋级门（approve / activate 共用）：PRODUCTION 下测试模型不得被审批为发布候选、
 * 更不得被激活为 active。非 PRODUCTION 模式行为完全不变。
 */
export function assertModelPromotionAllowed(
  run: TrainingEvidenceLike | null | undefined,
  action: 'approve' | 'activate',
  database?: Database.Database,
): void {
  const d = db(database);
  if (getActiveMode(d) !== 'PRODUCTION') return;
  const verdict = classifyTrainingEvidence(run);
  if (verdict.productionGrade) return;
  writeBootstrapAudit(d, 'PRODUCTION_TEST_MODEL_PROMOTION_BLOCKED', {
    action, training_run_id: run?.id ?? null, reasons: verdict.reasons, rule: 'A-01③',
  });
  throw new RuntimeModeViolationError('PRODUCTION', 'A-01③',
    `${action === 'approve' ? '审批' : '激活'}已阻断：生产模式下测试模型不得取得发布资格（${verdict.reasons.join('；')}）`);
}

// ── 禁令 ⑤：降级不得产出"正式建议" ──────────────────────────────────────────
/**
 * 分析管线一旦发生降级（两段式回退单段、工具回路中断等），PRODUCTION 下不得继续产出正式建议。
 * 非 PRODUCTION 模式：保持既有行为（降级仍出建议，仅审计留痕）。
 *
 * @param degradations 本次调用累计的降级原因码（空数组=未降级）
 * @returns 是否允许继续落"正式建议"
 */
export function isFormalRecommendationAllowed(
  degradations: readonly string[],
  database?: Database.Database,
): boolean {
  if (!degradations || degradations.length === 0) return true;
  return getActiveMode(db(database)) !== 'PRODUCTION';
}

export function assertFormalRecommendationAllowed(
  degradations: readonly string[],
  context: { taskId?: number; operatorName?: string } = {},
  database?: Database.Database,
): void {
  if (isFormalRecommendationAllowed(degradations, database)) return;
  const d = db(database);
  writeBootstrapAudit(d, 'PRODUCTION_DEGRADED_RECOMMENDATION_BLOCKED', {
    task_id: context.taskId ?? null, operator: context.operatorName ?? null,
    degradations: [...degradations], rule: 'A-01⑤',
  });
  throw new RuntimeModeViolationError('PRODUCTION', 'A-01⑤',
    `分析管线已降级（${degradations.join('、')}），生产模式下不产出正式建议；请修复后重跑`);
}

// ── 禁令 ②：ASSUMED / BLOCKED 数据不得进正式分析 ────────────────────────────
/**
 * 判某任务是否存在「假设值」或「已判定不可信」的血缘数据（data_lineage_records，v46）。
 * 判据：entity_type='task' AND entity_id=taskId 且 value_kind='ASSUMED' 或 quality_grade='BLOCKED'
 * 的任一行命中即视为不合格——ASSUMED 是"编造的输入"，BLOCKED 是"已被判定不可信的输入"，
 * 两者都不该成为正式分析的依据。非 PRODUCTION 模式：保持既有行为（放行，仅供开发/演示验证）。
 */
export function isNoAssumedValuesOk(taskId: number | string, database?: Database.Database): boolean {
  const d = db(database);
  if (getActiveMode(d) !== 'PRODUCTION') return true;
  const hasTable = !!d.prepare(
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='data_lineage_records'"
  ).get();
  if (!hasTable) return true; // 迁移未到位（异常态）：不 brick 既有流程
  const hit = d.prepare(`
    SELECT id, value_kind, quality_grade FROM data_lineage_records
    WHERE entity_type = 'task' AND entity_id = ? AND (value_kind = 'ASSUMED' OR quality_grade = 'BLOCKED')
    LIMIT 1
  `).get(String(taskId)) as { id: string; value_kind: string; quality_grade: string } | undefined;
  return !hit;
}

/**
 * A-01②「禁 valueKind=ASSUMED 进正式分析」的抛出版（TC-RUNTIME-002）。
 * 接线点：task-state-machine.transition() 流转到 READY_FOR_REVIEW（提交进入分析管线）时调用
 * ——此刻任务数据已定型、即将进入 CALLING_MODEL，是"任务转正式"的唯一收口点；
 * task:create 建壳时任务尚无关联数据，无法在此判定，故不在建壳处拦截。
 */
export function assertNoAssumedValues(taskId: number | string, database?: Database.Database): void {
  const d = db(database);
  if (isNoAssumedValuesOk(taskId, database)) return;
  const rows = d.prepare(`
    SELECT value_kind, quality_grade, field_code FROM data_lineage_records
    WHERE entity_type = 'task' AND entity_id = ? AND (value_kind = 'ASSUMED' OR quality_grade = 'BLOCKED')
  `).all(String(taskId)) as Array<{ value_kind: string; quality_grade: string; field_code: string | null }>;
  writeBootstrapAudit(d, 'PRODUCTION_ASSUMED_VALUE_BLOCKED', {
    task_id: taskId, rule: 'A-01②',
    offending: rows.map(r => ({ value_kind: r.value_kind, quality_grade: r.quality_grade, field_code: r.field_code })),
  });
  throw new RuntimeModeViolationError('PRODUCTION', 'A-01②',
    `任务 ${taskId} 存在假设值（ASSUMED）或已阻断（BLOCKED）的数据，生产模式下不得提交进入正式分析；请核实数据来源后重试`);
}

// ── 推迟接线点（不得静默遗忘）───────────────────────────────────────────────
// ④ A-01④「禁未知来源数据进正式经济核算」：依赖 v45 data_lineage_records（Wave 1）。
//    血缘表就位后在此新增 assertEconomicInputsTraceable(runId)，并在 economic-calc-service
//    的正式核算入口调用（现无血缘表，硬造来源判定=伪证据，故不实现）。
