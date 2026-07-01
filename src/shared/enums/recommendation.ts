export enum RecommendationType {
  PROCESS_ADJUSTMENT = 'process_adjustment',
  RAW_MATERIAL_ADJUSTMENT = 'raw_material_adjustment',
  PROCESS_REVERSE = 'process_reverse',
  DIAGNOSIS = 'diagnosis',
}

export enum GoalType {
  QUALITY_TARGET = 'quality_target',
  STABILITY_TARGET = 'stability_target',
  COST_TARGET = 'cost_target',
  EFFICIENCY_TARGET = 'efficiency_target',
}

export enum ActionTargetType {
  AREA = 'area',
  STAGE = 'stage',
  UNIT = 'unit',
  METRIC = 'metric',
}

export enum ActionDirection {
  INCREASE = 'increase',
  DECREASE = 'decrease',
  HOLD = 'hold',
  REPLACE = 'replace',
  OPTIMIZE_COMBINATION = 'optimize_combination',
}

export enum PriorityLevel {
  HIGH = 'high',
  MEDIUM = 'medium',
  LOW = 'low',
}

export enum RiskLevel {
  HIGH = 'high',
  MEDIUM = 'medium',
  LOW = 'low',
}

export enum ConfidenceLevel {
  HIGH = 'high',
  MEDIUM = 'medium',
  LOW = 'low',
}

export enum ExpertDecisionStatus {
  PENDING = 'pending',
  ACCEPTED = 'accepted',
  PARTIALLY_ACCEPTED = 'partially_accepted',
  REJECTED = 'rejected',
  EXECUTED = 'executed',
  CLOSED = 'closed',
}