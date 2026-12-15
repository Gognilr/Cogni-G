import type Database from 'better-sqlite3';
import {
  classifyWindowFeatureKey,
  WINDOW_FEATURE_SCHEMA_CURRENT_HASH,
  WINDOW_FEATURE_SCHEMA_VERSION,
} from '../shared/ml/window-feature-schema';
import { effectiveValidationForSamples, type MlValidationMode } from './ml-validation-policy';
import { loadTrainingDictionary, splitTrainingSchemaColumns, trainingColumnRole, type TrainingDictionaryField } from './training-schema-columns';

export const ML_PROCESS_CODE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
export const ML_VALIDATION_MODES = ['random_kfold', 'group_batch', 'time_rolling', 'time_rolling_batch'] as const;
export const ML_MODEL_TYPES = ['xgboost', 'random_forest', 'lightgbm', 'pls', 'gaussian_process'] as const;
export type MlValidationConfig = { mode?: MlValidationMode; groupField?: string; timeField?: string; folds?: number };
export const DEFAULT_ML_VALIDATION = Object.freeze({
  mode: 'group_batch' as const, groupField: '_production_batch_id', folds: 5,
});

export type TrainingConfigInput = {
  featureCols: string[];
  labelCols: string[];
  modelType?: string;
  baselines?: Record<string, { type: string; features: string[] }>;
  chainedTargets?: boolean;
  hyperparamSearch?: boolean;
  validation?: MlValidationConfig;
};

type StoredTrainingSettings = {
  featureCols: string[];
  labelCols: string[];
  modelType: string;
  monotonic: Record<string, Record<string, number>>;
  baselines: Record<string, { type: string; features: string[] }>;
  chainedTargets: boolean;
  hyperparamSearch: boolean;
  validation: { mode: MlValidationMode; groupField?: string; timeField?: string; folds: number };
};

export type TrainingConfig = StoredTrainingSettings & { processCode: string; revision: number };
export type TrainingActor = { name: string; userId?: number | null };

export class TrainingConfigError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'TrainingConfigError';
  }
}

export function requireMlProcessCode(value: unknown): string {
  if (typeof value !== 'string' || !ML_PROCESS_CODE.test(value)) {
    throw new TrainingConfigError('ML_PROCESS_REQUIRED', '请先选择有效的工艺，不能使用默认工艺代替。');
  }
  return value;
}

export function scopedTrainingColumns(db: Database.Database, processCode: string, sampleKeys: Iterable<string>) {
  return splitTrainingSchemaColumns(db, requireMlProcessCode(processCode), sampleKeys);
}

function persistedConfig(input: TrainingConfigInput, dict: Map<string, TrainingDictionaryField>): StoredTrainingSettings {
  const { featureCols, labelCols } = input;
  if (!featureCols.length || !labelCols.length || new Set(featureCols).size !== featureCols.length
    || new Set(labelCols).size !== labelCols.length
    || featureCols.some(code => trainingColumnRole(dict, code) !== 'feature')
    || labelCols.some(code => trainingColumnRole(dict, code) !== 'label')) {
    throw new TrainingConfigError('TRAINING_CONFIG_COLUMNS_INVALID', '本工艺须有有效输入特征和产品目标；中间产物不得作为训练目标。');
  }

  const modelType = input.modelType ?? 'xgboost';
  if (!(ML_MODEL_TYPES as readonly string[]).includes(modelType)) {
    throw new TrainingConfigError('TRAINING_CONFIG_MODEL_INVALID', '训练算法不在可选范围内。');
  }
  const validation: MlValidationConfig = input.validation ?? DEFAULT_ML_VALIDATION;
  const mode = validation.mode ?? DEFAULT_ML_VALIDATION.mode;
  const folds = validation.folds ?? DEFAULT_ML_VALIDATION.folds;
  if (!(ML_VALIDATION_MODES as readonly string[]).includes(mode)
    || !Number.isSafeInteger(folds) || folds < 2 || folds > 10) {
    throw new TrainingConfigError('TRAINING_CONFIG_VALIDATION_INVALID', '验证方式或折数无效。');
  }
  const groupField = mode === 'group_batch' || mode === 'time_rolling_batch'
    ? validation.groupField ?? '_production_batch_id' : undefined;
  const timeField = mode === 'time_rolling' || mode === 'time_rolling_batch'
    ? validation.timeField ?? '_sampled_at' : undefined;
  if ((groupField && groupField !== '_production_batch_id') || (timeField && timeField !== '_sampled_at')) {
    throw new TrainingConfigError('TRAINING_CONFIG_VALIDATION_INVALID', '分组和时间验证仅使用生产批次及采样时间。');
  }

  const baselines = Object.fromEntries(Object.entries(input.baselines ?? {}).map(([target, value]) => {
    if (!labelCols.includes(target) || value.type !== 'linear' || !value.features.length
      || value.features.some(field => !featureCols.includes(field))) {
      throw new TrainingConfigError('TRAINING_CONFIG_BASELINE_INVALID', '灰箱基线仅允许使用本工艺已配置的特征及产品目标。');
    }
    return [target, { type: value.type, features: [...new Set(value.features)] }];
  }));
  const monotonic: StoredTrainingSettings['monotonic'] = Object.create(null);
  for (const field of featureCols) {
    const raw = dict.get(field)?.monotonic_json;
    if (!raw) continue;
    let parsed: Record<string, unknown>;
    try { parsed = JSON.parse(raw); } catch { continue; }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
    const dirs = Object.fromEntries(Object.entries(parsed).filter(([target, direction]) =>
      labelCols.includes(target) && [1, -1, '1', '-1'].includes(direction as number | string),
    ).map(([target, direction]) => [target, Number(direction)]));
    if (Object.keys(dirs).length) monotonic[field] = dirs;
  }

  return {
    featureCols: [...featureCols], labelCols: [...labelCols], modelType, monotonic, baselines,
    chainedTargets: input.chainedTargets === true, hyperparamSearch: input.hyperparamSearch !== false,
    validation: { mode, folds, ...(groupField ? { groupField } : {}), ...(timeField ? { timeField } : {}) },
  };
}

export function readTrainingConfig(db: Database.Database, processCode: string): TrainingConfig | null {
  const pc = requireMlProcessCode(processCode);
  const row = db.prepare('SELECT revision, settings_json FROM ml_training_configs WHERE process_code=?')
    .get(pc) as { revision: number; settings_json: string } | undefined;
  if (!row) return null;
  const settings = JSON.parse(row.settings_json) as StoredTrainingSettings;
  return { ...settings, processCode: pc, revision: row.revision };
}

export function saveTrainingConfig(
  db: Database.Database, processCode: string, input: TrainingConfigInput, changedBy: TrainingActor,
): TrainingConfig {
  const pc = requireMlProcessCode(processCode);
  return db.transaction(() => {
    const settings = persistedConfig(input, loadTrainingDictionary(db, pc));
    db.prepare(
      'INSERT INTO ml_training_configs(process_code,revision,settings_json,updated_at,updated_by,updated_by_user_id) VALUES(?,1,?,?,?,?) '
      + 'ON CONFLICT(process_code) DO UPDATE SET revision=ml_training_configs.revision+1,settings_json=excluded.settings_json,'
      + 'updated_at=excluded.updated_at,updated_by=excluded.updated_by,updated_by_user_id=excluded.updated_by_user_id',
    ).run(pc, JSON.stringify(settings), new Date().toISOString(), changedBy.name, changedBy.userId ?? null);
    return readTrainingConfig(db, pc)!;
  }).immediate();
}

/**
 * 准入前只读当前工艺事实；还未配置时试算首版以构建同一份收据，不让被拒的数据先占 schema。
 * 确认准入后才通过 commitTrainingConfig 送入主库。
 */
export function prepareTrainingConfig(
  db: Database.Database, processCode: string, rows: ReadonlyArray<Record<string, unknown>>,
): TrainingConfig {
  const pc = requireMlProcessCode(processCode);
  const current = readTrainingConfig(db, pc);
  if (current) return current;
  const keys = new Set<string>();
  for (const row of rows) for (const [field, value] of Object.entries(row)) {
    if (typeof value === 'number' && Number.isFinite(value)) keys.add(field);
  }
  const { featureCols, labelCols } = scopedTrainingColumns(db, pc, keys);
  const dict = loadTrainingDictionary(db, pc);
  const measuredFeatures = featureCols.filter(code => dict.has(classifyWindowFeatureKey(code).field ?? code));
  if (!measuredFeatures.length || !labelCols.length || !rows.some(row =>
    measuredFeatures.some(code => typeof row[code] === 'number' && Number.isFinite(row[code]))
    && labelCols.some(code => typeof row[code] === 'number' && Number.isFinite(row[code])),
  )) {
    throw new TrainingConfigError('TRAINING_CONFIG_NOT_INITIALIZED', '本工艺尚无训练配置；首次入池需有可用的输入特征和产品实测标签。');
  }
  return { ...persistedConfig({ featureCols, labelCols }, dict), processCode: pc, revision: 1 };
}

/** 自动路径只插入缺失工艺，不改写主库；已变化则拒止本次旧收据。 */
export function commitTrainingConfig(db: Database.Database, config: TrainingConfig, actor: TrainingActor): TrainingConfig {
  const pc = requireMlProcessCode(config.processCode);
  const { revision, processCode: _pc, ...settings } = config;
  return db.transaction(() => {
    const existing = readTrainingConfig(db, pc);
    if (existing) {
      if (existing.revision !== revision || JSON.stringify(trainingConfigRequest(existing)) !== JSON.stringify(trainingConfigRequest(config))) {
        throw new TrainingConfigError('TRAINING_CONFIG_REVISION_MISMATCH', '训练配置已变化，请按新版本重新发起。');
      }
      return existing;
    }
    if (revision !== 1) throw new TrainingConfigError('TRAINING_CONFIG_REVISION_MISMATCH', '训练配置不存在，不能恢复旧训练请求。');
    db.prepare('INSERT INTO ml_training_configs(process_code,revision,settings_json,updated_at,updated_by,updated_by_user_id) VALUES(?,1,?,?,?,?)')
      .run(pc, JSON.stringify(settings), new Date().toISOString(), actor.name, actor.userId ?? null);
    return readTrainingConfig(db, pc)!;
  }).immediate();
}

export function ensureTrainingConfig(
  db: Database.Database, processCode: string, rows: ReadonlyArray<Record<string, unknown>>, actor: TrainingActor,
): TrainingConfig {
  return commitTrainingConfig(db, prepareTrainingConfig(db, processCode, rows), actor);
}

export function trainingConfigFacts(config: TrainingConfig) {
  return {
    config_revision: config.revision,
    feature_field_codes: [...config.featureCols],
    target_field_codes: [...config.labelCols],
    model_type: config.modelType,
    configured_validation: { ...config.validation },
  };
}

export function trainingConfigRequest(config: TrainingConfig) {
  return {
    process_code: config.processCode, config_revision: config.revision,
    feature_cols: [...config.featureCols], label_cols: [...config.labelCols],
    model_type: config.modelType, monotonic: config.monotonic, baselines: config.baselines,
    hyperparam_search: config.hyperparamSearch, chained_targets: config.chainedTargets,
    validation_mode: config.validation.mode,
    validation_group_field: config.validation.groupField ?? null,
    validation_time_field: config.validation.timeField ?? null,
    validation_folds: config.validation.folds,
    window_feature_schema: { version: WINDOW_FEATURE_SCHEMA_VERSION, hash: WINDOW_FEATURE_SCHEMA_CURRENT_HASH },
  };
}

export function trainingValidationForSamples(config: TrainingConfig, rows: ReadonlyArray<Record<string, unknown>>) {
  const validation = effectiveValidationForSamples(config.validation, rows);
  const override = validation.fallback_reason ? {
    mode: validation.mode, group_field: validation.groupField ?? null,
    time_field: validation.timeField ?? null, folds: validation.folds ?? config.validation.folds,
  } : undefined;
  return { validation, override };
}
