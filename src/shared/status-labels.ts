/**
 * B1-6（OPT-16 / OPT-17）：前后端同源中英文状态转译表。
 *
 * 与 `src/renderer/human-labels.js` 保持逐键一致（由单测强制核验同源性），
 * 供主进程/服务层（如 `closed-task-report.ts`）对新生成的中文/英文封存报告
 * 转译已知枚举与审计动作码，消除裸英文内部码。
 *
 * 红线约束：
 *   - `NO_LIMIT_DEFINED` 必须译为「未配置安全限值」，严禁译为“安全”或“安全通过”。
 *   - 未知编码保底原样返回，不吞信息、不抛异常。
 */
import path from 'path';

export type StatusLocale = 'zh' | 'en';

export interface BilingualLabel {
  readonly zh: string;
  readonly en: string;
}

export const STATUS_ENUM_LABELS = {
  dataGrade: {
    A: { zh: 'A 级', en: 'Grade A' },
    B: { zh: 'B 级', en: 'Grade B' },
    C: { zh: 'C 级', en: 'Grade C' },
    D: { zh: 'D 级', en: 'Grade D' },
  },
  evidenceStatus: {
    QUALIFIED: { zh: '合格', en: 'Qualified' },
    CONDITIONAL: { zh: '有条件', en: 'Conditional' },
    EXPERIMENTAL: { zh: '试运行', en: 'Experimental' },
    BLOCKED: { zh: '已阻断', en: 'Blocked' },
  },
  modelStatus: {
    QUALIFIED: { zh: '已获生产资格', en: 'Production qualified' },
    VALIDATED: { zh: '已通过验证', en: 'Validated' },
    DEVELOPMENT: { zh: '研发阶段（未验证）', en: 'Development (unvalidated)' },
    SUSPENDED: { zh: '已暂停使用', en: 'Suspended' },
    RETIRED: { zh: '已退役', en: 'Retired' },
    NOT_USED: { zh: '本次无本厂历史数据支撑', en: 'No plant historical data support this run' },
    EXPLORATORY_ONLY: { zh: '仅限探索参考', en: 'Exploratory only' },
  },
  oodStatus: {
    IN_DOMAIN: { zh: '适用域内', en: 'In domain' },
    NEAR_BOUNDARY: { zh: '接近适用边界', en: 'Near boundary' },
    OUT_OF_DOMAIN: { zh: '超出适用域', en: 'Out of domain' },
    UNKNOWN: { zh: '适用域未知', en: 'Domain unknown' },
    in_dist: { zh: '适用域内', en: 'In domain' },
    near_boundary: { zh: '接近适用边界', en: 'Near boundary' },
    out_of_dist: { zh: '超出适用域', en: 'Out of domain' },
  },
  ruleVerdict: {
    corroborated: { zh: '规则佐证通过', en: 'Corroborated by rules' },
    magnitude_doubt: { zh: '调整幅度存疑', en: 'Magnitude uncertain' },
    contradicted: { zh: '与规则或机理冲突', en: 'Contradicted by rules or mechanism' },
    unverifiable: { zh: '当前无法核验', en: 'Unverifiable' },
  },
  safetyStatus: {
    WITHIN: { zh: '安全限值内', en: 'Within safety limits' },
    EXCEEDED: { zh: '超出安全限值', en: 'Exceeds safety limits' },
    // 红线硬约束：严禁译为“安全”或“安全通过”
    NO_LIMIT_DEFINED: { zh: '未配置安全限值', en: 'No safety limit configured' },
  },
  economicStatus: {
    ACTUAL_COMPLETE: { zh: '实际价格完整', en: 'Actual pricing complete' },
    ESTIMATED: { zh: '估算口径', en: 'Estimated' },
    SCENARIO: { zh: '情景假设', en: 'Scenario assumption' },
    DECLARED_MISSING: { zh: '已声明缺失', en: 'Declared missing' },
  },
  mvStatus: {
    MV_ACTIONABLE: { zh: '可调操纵变量', en: 'Actionable MV' },
    NOT_APPLICABLE: { zh: '不适用', en: 'Not applicable' },
    NON_MV: { zh: '不可调变量', en: 'Non-adjustable variable' },
    MV_UNCONFIRMED: { zh: '可调性未确认', en: 'Adjustability unconfirmed' },
  },
  decision: {
    pending: { zh: '待决策', en: 'Pending' },
    accepted: { zh: '已采纳', en: 'Accepted' },
    partially_accepted: { zh: '部分采纳', en: 'Partially accepted' },
    rejected: { zh: '已驳回', en: 'Rejected' },
    deferred: { zh: '暂缓', en: 'Deferred' },
  },
  direction: {
    increase: { zh: '升高', en: 'Increase' },
    decrease: { zh: '降低', en: 'Decrease' },
    hold: { zh: '维持', en: 'Hold' },
    maintain: { zh: '维持', en: 'Maintain' },
    adjust: { zh: '调整', en: 'Adjust' },
    up: { zh: '升高', en: 'Increase' },
    down: { zh: '降低', en: 'Decrease' },
  },
  taskType: {
    target_achievement: { zh: '目标达成', en: 'Target achievement' },
    current_optimization: { zh: '现状优化', en: 'Current optimization' },
    raw_material_reverse: { zh: '原料反推', en: 'Raw material reverse' },
    process_reverse: { zh: '工艺反推', en: 'Process reverse' },
    review_diagnosis: { zh: '复盘诊断', en: 'Review diagnosis' },
    scale_up_deduction: { zh: '放大推演', en: 'Scale-up deduction' },
    anomaly_diagnosis: { zh: '异常诊断', en: 'Anomaly diagnosis' },
    general_analysis: { zh: '综合分析', en: 'General analysis' },
    process_optimization: { zh: '工艺优化', en: 'Process optimization' },
  },
  confidentialityLevel: {
    public: { zh: '公开', en: 'Public' },
    internal: { zh: '内部', en: 'Internal' },
    normal: { zh: '普通', en: 'Normal' },
    confidential: { zh: '机密', en: 'Confidential' },
    secret: { zh: '绝密', en: 'Secret' },
    restricted: { zh: '受限', en: 'Restricted' },
  },
  snapshotStatus: {
    VALID: { zh: '有效', en: 'Valid' },
    ACTIVE: { zh: '生效中', en: 'Active' },
    STALE: { zh: '已失效', en: 'Stale' },
    REVOKED: { zh: '已撤销', en: 'Revoked' },
    SUPERSEDED: { zh: '已被替代', en: 'Superseded' },
    LEGACY_V1: { zh: '历史版本（v1）', en: 'Legacy (v1)' },
    UNKNOWN: { zh: '未知', en: 'Unknown' },
  },
} as const satisfies Record<string, Record<string, BilingualLabel>>;

export type StatusEnumDomain = keyof typeof STATUS_ENUM_LABELS;

const BUILTIN_AUDIT_LABELS: Record<string, BilingualLabel> = {
  TASK_CREATED: { zh: '创建任务', en: 'Create task' },
  TASK_UPDATED: { zh: '更新任务', en: 'Update task' },
  TASK_SUBMITTED: { zh: '提交任务', en: 'Submit task' },
  TASK_STATUS_CHANGED: { zh: '任务状态变更', en: 'Task status changed' },
  TASK_ARCHIVED: { zh: '任务归档', en: 'Archive task' },
  OUTBOUND_FIELDS_CONFIRMED: { zh: '确认外发字段', en: 'Confirm outbound fields' },
  OUTBOUND_PREVIEW_CONFIRMED: { zh: '确认完整外发请求', en: 'Confirm full outbound request' },
  OUTBOUND_PREVIEW_AUTO_BOUND: { zh: '本轮自动沿用外发确认', en: 'Auto-reuse outbound confirmation' },
  OUTBOUND_APPROVED: { zh: '批准外发', en: 'Approve outbound' },
  OUTBOUND_REJECTED: { zh: '拒绝外发', en: 'Reject outbound' },
  EXECUTION_VALUE_CONFIRMED: { zh: '确认执行值', en: 'Confirm execution value' },
  FEEDBACK_COMPLETED: { zh: '反馈完成', en: 'Feedback completed' },
  execution_feedback_submitted: { zh: '提交执行反馈', en: 'Submit execution feedback' },
  REVIEW_STARTED: { zh: '开始复盘', en: 'Start review' },
  REVIEW_COMPLETED: { zh: '完成复盘', en: 'Complete review' },
  RECOMMENDATION_ACCEPTED: { zh: '采纳建议', en: 'Accept recommendation' },
  RECOMMENDATION_PARTIALLY_ACCEPTED: { zh: '部分采纳', en: 'Partially accept recommendation' },
  RECOMMENDATION_REJECTED: { zh: '驳回建议', en: 'Reject recommendation' },
  MODEL_CALL_STARTED: { zh: '模型调用开始', en: 'Model call started' },
  MODEL_CALL_RETRYING: { zh: '模型调用重试', en: 'Model call retrying' },
  MODEL_CALL_SUCCEEDED: { zh: '模型调用成功', en: 'Model call succeeded' },
  MODEL_CALL_FAILED: { zh: '模型调用失败', en: 'Model call failed' },
  MODEL_CALL_CANCELLED: { zh: '模型调用已取消', en: 'Model call cancelled' },
  OFFLINE_CDP_EXPORTED: { zh: '导出离线数据包', en: 'Export offline data packet' },
  OFFLINE_RESULT_RECEIVED: { zh: '接收离线结果', en: 'Receive offline result' },
  OFFLINE_IMPORT_VERIFIED: { zh: '离线导入校验通过', en: 'Offline import verified' },
  OFFLINE_IMPORT_REJECTED: { zh: '离线导入被拒', en: 'Offline import rejected' },
  DECISION_RECEIPT_SEALED: { zh: '封存决策回执', en: 'Seal decision receipt' },
  PRODUCTION_EVIDENCE_SNAPSHOT_CREATED: { zh: '生成生产证据快照', en: 'Create production evidence snapshot' },
  PRODUCTION_EVIDENCE_SNAPSHOT_V2_PUBLISHED: { zh: '发布生产证据快照（v2）', en: 'Publish production evidence snapshot (v2)' },
};

interface RendererHumanLabelsRegistry {
  AUDIT?: Record<string, string>;
  EN?: Record<string, string>;
}

let cachedRendererRegistry: RendererHumanLabelsRegistry | null | undefined;

function loadRendererHumanLabels(): RendererHumanLabelsRegistry | null {
  if (cachedRendererRegistry !== undefined) return cachedRendererRegistry;
  try {
    // 编译后本文件位于 dist/shared/status-labels.js，向上两级即应用根目录（源码态与 asar 打包态一致）
    const registryPath = path.resolve(__dirname, '..', '..', 'src', 'renderer', 'human-labels.js');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const loaded = require(registryPath) as RendererHumanLabelsRegistry;
    cachedRendererRegistry = loaded && typeof loaded === 'object' ? loaded : null;
  } catch {
    cachedRendererRegistry = null;
  }
  return cachedRendererRegistry;
}

/**
 * 按域转译已知状态枚举（大小写容错）。未知值原样返回，空值返回 null/原值。
 */
export function translateStatusEnum(
  domain: StatusEnumDomain,
  value: unknown,
  locale: StatusLocale = 'zh'
): unknown {
  if (value == null || value === '') return value;
  const raw = String(value).trim();
  if (!raw) return value;
  const table = STATUS_ENUM_LABELS[domain] as Record<string, BilingualLabel>;
  const entry =
    (Object.prototype.hasOwnProperty.call(table, raw) && table[raw]) ||
    (Object.prototype.hasOwnProperty.call(table, raw.toUpperCase()) && table[raw.toUpperCase()]) ||
    (Object.prototype.hasOwnProperty.call(table, raw.toLowerCase()) && table[raw.toLowerCase()]) ||
    null;
  if (!entry) return value;
  return locale === 'en' ? entry.en : entry.zh;
}

/**
 * 转译任务审计动作码。优先对齐 renderer/human-labels.js 的完整 AUDIT 注册表，
 * 同时以 BUILTIN_AUDIT_LABELS 兜底；未知动作码原样返回。
 */
export function translateAuditAction(code: unknown, locale: StatusLocale = 'zh'): unknown {
  if (code == null || code === '') return code;
  const raw = String(code).trim();
  if (!raw) return code;

  const builtin = Object.prototype.hasOwnProperty.call(BUILTIN_AUDIT_LABELS, raw)
    ? BUILTIN_AUDIT_LABELS[raw]
    : null;
  const registry = loadRendererHumanLabels();
  const zhFromRegistry = registry?.AUDIT && Object.prototype.hasOwnProperty.call(registry.AUDIT, raw)
    ? registry.AUDIT[raw]
    : null;

  if (locale === 'zh') {
    return zhFromRegistry || builtin?.zh || valueOrRaw(code, raw);
  }
  if (builtin?.en) return builtin.en;
  if (zhFromRegistry && registry?.EN && Object.prototype.hasOwnProperty.call(registry.EN, zhFromRegistry)) {
    return registry.EN[zhFromRegistry];
  }
  return valueOrRaw(code, raw);
}

function valueOrRaw(original: unknown, trimmed: string): unknown {
  return typeof original === 'string' ? trimmed : original;
}
