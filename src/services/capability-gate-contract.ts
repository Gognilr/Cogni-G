/**
 * V6.1 M1：能力门槛的单一、版本化契约。
 *
 * 这里只定义证据语义与现有算法的“可运行”下限；生产充分性必须由 M3 读取按
 * process_code + model/schema/version + capability 配置的证据快照，不能用本文件
 * 的常量或任意 sample_count 冒充。
 */
export const CAPABILITY_GATE_CONTRACT_VERSION = 'v6.1-m1';

export type CapabilityKey =
  | 'ml_train' | 'mechanism' | 'clustering' | 'dag'
  | 'trust_score' | 'sop_envelope' | 'model_qualification' | 'corpus_export';

export type CapabilityMetric =
  | 'effective_training_rows'
  | 'ordered_sequence_points'
  | 'deduplicated_window_rows'
  | 'structured_causal_events'
  | 'closed_loop_prediction_events'
  | 'a_class_feedback_facts'
  | 'immutable_readiness_snapshots'
  | 'approved_corpus_events';

export type ThresholdSource = 'EXISTING_ALGORITHM_MINIMUM' | 'EXISTING_REPORT_AVAILABILITY' | 'PRODUCTION_CONFIGURATION_REQUIRED';

export interface CapabilityGateDefinition {
  key: CapabilityKey;
  label: string;
  metric: CapabilityMetric;
  statisticalUnit: string;
  independenceRequirement: string;
  runnableMinimum: number | null;
  runnableThresholdSource: ThresholdSource;
  productionThresholdSource: 'PROCESS_MODEL_CAPABILITY_CONFIGURATION';
  gotoPage: string;
  nextAction: string;
  degradation: string;
}

export interface CapabilityEvidence {
  /** 值来自相应能力自己的聚合器；null 表示 M3 尚未具备该证据而非 0。 */
  metrics: Partial<Record<CapabilityMetric, number | null>>;
  /** M3 以后由不可变快照和版本化配置填充，M1 一律 false。 */
  productionConfigured?: Partial<Record<CapabilityKey, boolean>>;
  evidenceSnapshotId?: string | null;
}

export interface CapabilityGateProgress extends CapabilityGateDefinition {
  contractVersion: typeof CAPABILITY_GATE_CONTRACT_VERSION;
  current: number | null;
  runnable: boolean;
  production_ready: boolean;
  blockers: string[];
  evidence_snapshot_id: string | null;
}

/**
 * 不得把 effective_training_rows 同时映射到 SINDy/聚类：三者的 metric 是刻意不同的。
 * 数字仅复用现有代码已执行的算法入口下限，绝不是工业充分线。
 */
export const CAPABILITY_GATE_DEFINITIONS: readonly CapabilityGateDefinition[] = [
  {
    key: 'ml_train', label: 'ML 模型训练', metric: 'effective_training_rows',
    statisticalUnit: '质量准入、去重和对齐后的有效训练行',
    independenceRequirement: '生产批次去重；批次感知训练数据集落地前不得声明批次独立性已核验',
    runnableMinimum: 5, runnableThresholdSource: 'EXISTING_ALGORITHM_MINIMUM',
    productionThresholdSource: 'PROCESS_MODEL_CAPABILITY_CONFIGURATION', gotoPage: 'page-data-gateway',
    nextAction: '补齐质量准入训练证据', degradation: '仅显示技术可运行下限，不宣称生产可用',
  },
  {
    key: 'mechanism', label: '机理发现 (SINDy)', metric: 'ordered_sequence_points',
    statisticalUnit: '时间有序、等间隔且质量合格的有效序列点',
    independenceRequirement: '多个工况段和导数稳定性；任务数不能代替序列长度',
    runnableMinimum: 100, runnableThresholdSource: 'EXISTING_ALGORITHM_MINIMUM',
    productionThresholdSource: 'PROCESS_MODEL_CAPABILITY_CONFIGURATION', gotoPage: 'page-ml-monitor',
    nextAction: '建立合格时序证据聚合', degradation: '缺时序证据时不借用训练样本数',
  },
  {
    key: 'clustering', label: '工况自动分群', metric: 'deduplicated_window_rows',
    statisticalUnit: '去重、降采样后的有效窗口或样本行',
    independenceRequirement: '多个独立批次、特征变异度和缺失率均须核验',
    runnableMinimum: 300, runnableThresholdSource: 'EXISTING_ALGORITHM_MINIMUM',
    productionThresholdSource: 'PROCESS_MODEL_CAPABILITY_CONFIGURATION', gotoPage: 'page-ml-monitor',
    nextAction: '建立去重窗口与覆盖证据聚合', degradation: '缺窗口证据时不借用训练样本数',
  },
  {
    key: 'dag', label: 'DAG 因果拓扑', metric: 'structured_causal_events',
    statisticalUnit: '去重后的结构化驳回或因果证据事件',
    independenceRequirement: '独立批次、变量覆盖和事件去重',
    runnableMinimum: 200, runnableThresholdSource: 'EXISTING_ALGORITHM_MINIMUM',
    productionThresholdSource: 'PROCESS_MODEL_CAPABILITY_CONFIGURATION', gotoPage: 'page-decision-center',
    nextAction: '补齐结构化因果证据及批次覆盖', degradation: '只反映 PC 算法入口下限',
  },
  {
    key: 'trust_score', label: 'TrustScore 事实报告', metric: 'closed_loop_prediction_events',
    statisticalUnit: '同时有预测区间和实绩回录的闭环事件',
    independenceRequirement: '独立批次、时间覆盖和分箱最小数',
    runnableMinimum: 1, runnableThresholdSource: 'EXISTING_REPORT_AVAILABILITY',
    productionThresholdSource: 'PROCESS_MODEL_CAPABILITY_CONFIGURATION', gotoPage: 'page-ml-monitor',
    nextAction: '补齐闭环预测与实绩回录', degradation: '可生成事实报告不等于完成生产充分性',
  },
  {
    key: 'sop_envelope', label: 'SOP 工艺包络', metric: 'a_class_feedback_facts',
    statisticalUnit: 'A 类执行反馈中的有效字段事实',
    independenceRequirement: '按生产批次去重，并覆盖过程域与原料域',
    runnableMinimum: 3, runnableThresholdSource: 'EXISTING_REPORT_AVAILABILITY',
    productionThresholdSource: 'PROCESS_MODEL_CAPABILITY_CONFIGURATION', gotoPage: 'page-decision-center',
    nextAction: '补齐 A 类执行反馈与批次覆盖', degradation: '仅允许形成现有统计包络，不宣称生产充分',
  },
  {
    key: 'model_qualification', label: '模型正式资格', metric: 'immutable_readiness_snapshots',
    statisticalUnit: '由不可变数据快照派生并可复核的资格证据',
    independenceRequirement: 'Data Readiness 六门要求独立批次、时间、域和每目标核验标签',
    runnableMinimum: 1, runnableThresholdSource: 'EXISTING_REPORT_AVAILABILITY',
    productionThresholdSource: 'PROCESS_MODEL_CAPABILITY_CONFIGURATION', gotoPage: 'page-ml-monitor',
    nextAction: '由正式训练准入链生成不可变就绪度快照', degradation: '人工填报证据不计为生产资格',
  },
  {
    key: 'corpus_export', label: '反哺语料导出', metric: 'approved_corpus_events',
    statisticalUnit: '审核通过、去重、脱敏并获用途授权的语料或偏好事件',
    independenceRequirement: '来源批次和任务去重，保留用途授权',
    runnableMinimum: 3, runnableThresholdSource: 'EXISTING_ALGORITHM_MINIMUM',
    productionThresholdSource: 'PROCESS_MODEL_CAPABILITY_CONFIGURATION', gotoPage: 'page-audit-center',
    nextAction: '补齐审核通过且可追溯的语料', degradation: '仅满足导出起始门槛，不等于生产训练许可',
  },
];

export function evaluateCapabilityGates(evidence: CapabilityEvidence): CapabilityGateProgress[] {
  return CAPABILITY_GATE_DEFINITIONS.map((definition) => {
    const raw = evidence.metrics[definition.metric];
    const current = typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? raw : null;
    const runnable = current !== null && definition.runnableMinimum !== null && current >= definition.runnableMinimum;
    const productionConfigured = evidence.productionConfigured?.[definition.key] === true;
    const blockers: string[] = [];
    if (current === null) blockers.push('EVIDENCE_METRIC_UNAVAILABLE');
    else if (!runnable) blockers.push('RUNNABLE_MINIMUM_NOT_MET');
    if (!productionConfigured) blockers.push('PRODUCTION_THRESHOLD_CONFIGURATION_MISSING');
    if (productionConfigured) blockers.push('PRODUCTION_EVIDENCE_EVALUATION_PENDING');
    return {
      ...definition,
      contractVersion: CAPABILITY_GATE_CONTRACT_VERSION,
      current,
      runnable,
      production_ready: false,
      blockers,
      evidence_snapshot_id: evidence.evidenceSnapshotId || null,
    };
  });
}
