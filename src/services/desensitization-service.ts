import { getDatabase } from '../main/database';
import { processRepository } from '../repositories/process-repository';
import { auditRepository } from '../repositories/audit-repository';
import { TaskDetail } from '../shared/types';
import { DesensitizationStrategyType, TargetFieldCategory } from '../shared/enums';
import { PerturbationConfig, RangeClippingConfig, StrategyConfig, TaskFieldMapping } from '../shared/types/audit';
import crypto from 'crypto';

// ======================== 统计工具函数 ========================
function calculateMean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

function calculateStd(values: number[], mean: number): number {
  if (values.length === 0) return 0;
  const variance = values.reduce((sum, val) => sum + Math.pow(val - mean, 2), 0) / values.length;
  return Math.sqrt(variance);
}

function seededRandom(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 9301 + 49297) % 233280;
    return s / 233280;
  };
}

// ======================== 脱敏算法核心 ========================
export interface DesensitizationResult {
  task_id: number;
  external_call_id: number | null;
  desensitized_payload: string;
  field_mappings: TaskFieldMapping[];
  audit_log_id: number;
}

export interface DesensitizedPayloadField {
  field_code: string;
  field_name: string;
  original_value: number | string | null;
  desensitized_value: number | string | null;
  /**
   * P0–P3/DIMLESS 可在预览下拉里改写为规则；V6.8 Z1 起预览取真实管线输出，另有四种只读档：
   * AFFINE（系统默认仿射变换+噪声）、DEVIATION（相对目标偏差率）、PSEUDONYM（伪名）、
   * UNCOVERED（管线没有为该项留下任何策略映射——发送前的覆盖检查会整单阻断）。
   */
  level: 'P0' | 'P1' | 'P2' | 'P3' | 'DIMLESS' | 'AFFINE' | 'DEVIATION' | 'PSEUDONYM' | 'UNCOVERED';
  category: string;
  /** 管线实际应用的策略码（task_field_mappings.strategy_type）；模拟预览时为空。 */
  strategy_type?: string | null;
}

export interface DesensitizedPayload {
  fields: DesensitizedPayloadField[];
  p0_count: number;
  p1_count: number;
  p2_count: number;
  p3_count: number;
  /** P4-1：无量纲化字段数（独立计数，前端统计条展示） */
  dimless_count: number;
  affine_count?: number;
  deviation_count?: number;
  pseudonym_count?: number;
  uncovered_count?: number;
  /** 'pipeline'＝逐项取自本次真实脱敏管线写下的映射；缺省为旧模拟口径。 */
  source?: 'pipeline';
}

const PIPELINE_STRATEGY_LEVEL: Record<string, DesensitizedPayloadField['level']> = {
  P0_BLOCK: 'P0',
  STAT_PERTURB: 'P1',
  RANGE_CLIP: 'P2',
  P3_PASS: 'P3', P3_ALIAS: 'P3',
  DIMENSIONLESS: 'DIMLESS', BUCKINGHAM_PI: 'DIMLESS',
  P2_AFFINE: 'AFFINE',
  P1_DEVIATION: 'DEVIATION',
  FPE_PSEUDONYM: 'PSEUDONYM', HMAC_PSEUDONYM: 'PSEUDONYM',
};

export class DesensitizationService {
  private parseStrategyConfig(rule: any): StrategyConfig & { ref_source?: string } {
    try { return JSON.parse(rule.strategy_config_json) as StrategyConfig & { ref_source?: string }; }
    catch (e) {
      const message = (e as Error).message;
      try { auditRepository.writeAuditLog({ action_code: 'DESENSITIZATION_CONFIG_INVALID', action_target_type: 'desensitization_rule', action_target_id: Number(rule?.id) || 0, operator_name: 'system', detail_json: JSON.stringify({ message }) }); } catch { /* 原始配置错误优先 */ }
      throw new Error('脱敏策略配置损坏，已为保护数据阻断处理');
    }
  }
  // ======================== 核心脱敏处理 ========================
  desensitizeTaskForExternalCall(taskId: number, operatorName: string, externalCallId?: number): DesensitizationResult {
    const db = getDatabase();
    const detail = processRepository.getTaskDetail(taskId);
    if (!detail) throw new Error(`Task ${taskId} not found`);

    // 1. 审计日志记录开始
    const auditLogId = this.createAuditLog('desensitization_start', 'task', taskId, operatorName, {
      external_call_id: externalCallId
    });

    // 2. 收集所有字段并识别数值
    const fieldMappings: TaskFieldMapping[] = [];
    const numericValuesByGroup: Map<string, number[]> = new Map();

    this.collectNumericValues(detail, numericValuesByGroup);

    // 3. 应用策略（逐个字段处理）
    const rules = auditRepository.listDesensitizationRules();
    const processedData = this.processTaskDataWithStrategies(
      detail, rules, numericValuesByGroup, fieldMappings, taskId, externalCallId || null
    );

    // 4. 保存字段映射到数据库
    this.saveFieldMappings(fieldMappings);

    // 5. 审计日志记录结束
    this.createAuditLog('desensitization_complete', 'task', taskId, operatorName, {
      field_count: fieldMappings.length,
      external_call_id: externalCallId,
      audit_log_id: auditLogId
    });

    return {
      task_id: taskId,
      external_call_id: externalCallId || null,
      desensitized_payload: JSON.stringify(processedData),
      field_mappings: fieldMappings,
      audit_log_id: auditLogId
    };
  }

  // ======================== 逆向还原 ========================
  restoreDesensitizedValues(taskId: number, desensitizedResult: any, operatorName: string): any {
    const db = getDatabase();

    // 审计日志记录
    const auditLogId = this.createAuditLog('restore_start', 'task', taskId, operatorName, {});

    // 获取字段映射
    const mappings = this.getFieldMappingsForTask(taskId);
    const fieldMap = new Map<string, TaskFieldMapping>();
    for (const m of mappings) {
      fieldMap.set(`${m.target_field_category}:${m.original_field_code}`, m);
    }

    // 只还原关键结果字段（保持其他字段脱敏）
    const restoredData = { ...desensitizedResult };
    let restoredCount = 0;

    this.restoreFieldsRecursive(restoredData, fieldMap, (path, originalValue) => {
      restoredCount++;
    });

    this.createAuditLog('restore_complete', 'task', taskId, operatorName, {
      restored_count: restoredCount,
      audit_log_id: auditLogId
    });

    return restoredData;
  }

  // ======================== 字段处理 ========================
  private collectNumericValues(
    detail: TaskDetail,
    numericValuesByGroup: Map<string, number[]>
  ): void {
    // 原料指标
    for (const m of detail.raw_material_metrics) {
      if (typeof m.value_number === 'number') {
        const groupKey = `raw_material:${m.field_code}`;
        if (!numericValuesByGroup.has(groupKey)) numericValuesByGroup.set(groupKey, []);
        numericValuesByGroup.get(groupKey)!.push(m.value_number);
      }
    }
    // 工艺参数
    for (const m of detail.process_metric_values) {
      if (typeof m.actual_value === 'number') {
        const groupKey = `metric:${m.field_code}`;
        if (!numericValuesByGroup.has(groupKey)) numericValuesByGroup.set(groupKey, []);
        numericValuesByGroup.get(groupKey)!.push(m.actual_value);
      }
    }
  }

  private processTaskDataWithStrategies(
    detail: TaskDetail,
    rules: any[],
    numericValuesByGroup: Map<string, number[]>,
    fieldMappings: TaskFieldMapping[],
    taskId: number,
    externalCallId: number | null
  ): any {
    // 创建一个可序列化的任务数据对象
    const processedData: any = {
      task: {
        task_name: detail.task.task_name,
        task_type: detail.task.task_type,
        target_summary: detail.task.target_summary
      },
      raw_materials: [] as any[],
      process_metrics: [] as any[],
      stage_results: [] as any[],
      product_results: [] as any[]
    };

    // 规则映射表
    const ruleMap = new Map<string, any>();
    for (const rule of rules) {
      if (rule.enabled) {
        ruleMap.set(`${rule.target_field_category}:${rule.target_field_code}`, rule);
      }
    }

    // 处理原料指标
    for (const m of detail.raw_material_metrics) {
      const key = `${TargetFieldCategory.RAW_MATERIAL}:${m.field_code}`;
      const rule = ruleMap.get(key);
      const result = this.applyStrategyToValue(
        key, TargetFieldCategory.RAW_MATERIAL, m.field_code, m.field_name,
        String(m.value_number || m.value_text || ''), rule,
        numericValuesByGroup.get(key), taskId, externalCallId
      );
      fieldMappings.push(result.mapping);
      processedData.raw_materials.push({
        field_code: m.field_code,
        field_name: result.mapping.original_field_name,
        value: result.desensitized_value,
        unit: m.unit
      });
    }

    // 处理工艺参数
    for (const m of detail.process_metric_values) {
      const key = `${TargetFieldCategory.METRIC}:${m.field_code}`;
      const rule = ruleMap.get(key);
      const result = this.applyStrategyToValue(
        key, TargetFieldCategory.METRIC, m.field_code, m.field_name,
        String(m.actual_value || m.setpoint_value || ''), rule,
        numericValuesByGroup.get(key), taskId, externalCallId
      );
      fieldMappings.push(result.mapping);
      processedData.process_metrics.push({
        field_code: m.field_code,
        field_name: result.mapping.original_field_name,
        unit_code: m.unit,
        value: result.desensitized_value
      });
    }

    return processedData;
  }

  private applyStrategyToValue(
    key: string,
    category: TargetFieldCategory,
    fieldCode: string,
    fieldName: string,
    originalValueStr: string,
    rule: any,
    numericGroupValues: number[] | undefined,
    taskId: number,
    externalCallId: number | null
  ): { desensitized_value: string; mapping: TaskFieldMapping } {
    let strategyType = DesensitizationStrategyType.NO_CHANGE;
    let strategyConfig: StrategyConfig | null = null;
    let desensitizedValue = originalValueStr;

    if (rule) {
      strategyType = rule.strategy_type;
      if (rule.strategy_config_json) {
        strategyConfig = this.parseStrategyConfig(rule);
      }
    } else {
      // 默认策略：对数值型使用统计扰动
      const numVal = parseFloat(originalValueStr);
      if (!isNaN(numVal)) {
        strategyType = DesensitizationStrategyType.STATISTICAL_PERTURBATION;
        strategyConfig = {
          perturbation: {
            perturbation_ratio: 0.03, // 3% 默认扰动
            preserve_mean: true,
            preserve_std: true,
            random_seed: null,
            precision: 2,
            range_min: null,
            range_max: null
          }
        };
      }
    }

    // 执行策略
    const perturbationParams: any = {};
    const seed = strategyConfig?.perturbation?.random_seed || Date.now() + Math.random() * 10000;
    perturbationParams.random_seed = Math.floor(seed);

    switch (strategyType) {
      case DesensitizationStrategyType.STATISTICAL_PERTURBATION:
        desensitizedValue = this.applyStatisticalPerturbation(
          originalValueStr,
          strategyConfig?.perturbation,
          numericGroupValues,
          perturbationParams
        );
        break;
      case DesensitizationStrategyType.RANGE_CLIPPING:
        desensitizedValue = this.applyRangeClipping(
          originalValueStr,
          strategyConfig?.rangeClipping,
          perturbationParams
        );
        break;
      case DesensitizationStrategyType.MASK:
        desensitizedValue = '***';
        perturbationParams.mask = true;
        break;
      case DesensitizationStrategyType.NO_CHANGE:
      default:
        desensitizedValue = originalValueStr;
        perturbationParams.no_change = true;
    }

    // 创建字段映射
    const mapping: TaskFieldMapping = {
      id: 0,
      task_id: taskId,
      external_call_id: externalCallId,
      target_field_category: category,
      original_field_code: fieldCode,
      original_field_name: fieldName,
      original_value: originalValueStr,
      desensitized_value: desensitizedValue,
      strategy_type: strategyType,
      strategy_params_json: JSON.stringify(perturbationParams),
      correlation_group_id: null,
      created_at: new Date().toISOString()
    };

    return { desensitized_value: desensitizedValue, mapping };
  }

  // ======================== 具体策略算法 ========================
  private applyStatisticalPerturbation(
    valueStr: string,
    config: PerturbationConfig | undefined,
    groupValues: number[] | undefined,
    paramsOut: any
  ): string {
    const numVal = parseFloat(valueStr);
    if (isNaN(numVal)) return valueStr;

    const cfg = config || {
      perturbation_ratio: 0.03,
      preserve_mean: true,
      preserve_std: true,
      random_seed: null,
      precision: 2,
      range_min: null,
      range_max: null
    };

    const ratio = Math.min(Math.max(cfg.perturbation_ratio, 0.001), 0.5);
    const seed = cfg.random_seed || Date.now() + Math.random() * 10000;
    const random = seededRandom(Math.floor(seed));

    // 计算扰动幅度（按值的比例 + 标准差锚定）
    let std = groupValues && groupValues.length > 1
      ? calculateStd(groupValues, calculateMean(groupValues))
      : Math.abs(numVal) * 0.1;

    const noise = (random() - 0.5) * 2 * ratio * (std || Math.abs(numVal) * 0.1);
    let perturbed = numVal + noise;

    // 范围裁剪
    if (cfg.range_min !== null && perturbed < cfg.range_min) perturbed = cfg.range_min;
    if (cfg.range_max !== null && perturbed > cfg.range_max) perturbed = cfg.range_max;

    paramsOut.perturbation_ratio = ratio;
    paramsOut.original_value = numVal;
    paramsOut.noise = noise;
    paramsOut.precision = cfg.precision;

    return perturbed.toFixed(cfg.precision);
  }

  private applyRangeClipping(
    valueStr: string,
    config: RangeClippingConfig | undefined,
    paramsOut: any
  ): string {
    const numVal = parseFloat(valueStr);
    if (isNaN(numVal)) return valueStr;

    const min = config?.min_value ?? numVal * 0.9;
    const max = config?.max_value ?? numVal * 1.1;
    const clipped = Math.max(min, Math.min(max, numVal));

    paramsOut.range_min = min;
    paramsOut.range_max = max;

    return clipped.toString();
  }

  // ======================== 逆向还原 ========================
  private restoreFieldsRecursive(
    data: any,
    fieldMap: Map<string, TaskFieldMapping>,
    onRestored: (path: string, originalValue: string) => void
  ): void {
    if (!data || typeof data !== 'object') return;

    for (const key of Object.keys(data)) {
      if (Array.isArray(data[key])) {
        for (let i = 0; i < data[key].length; i++) {
          const item = data[key][i];
          if (item.field_code) {
            // 尝试匹配
            const category = key === 'process_metrics' ? TargetFieldCategory.METRIC
              : key === 'raw_materials' ? TargetFieldCategory.RAW_MATERIAL
              : TargetFieldCategory.RESULT;

            const mapKey = `${category}:${item.field_code}`;
            const mapping = fieldMap.get(mapKey);

            if (mapping && mapping.original_value) {
              data[key][i].value = mapping.original_value;
              onRestored(mapKey, mapping.original_value);
            }
          }
          this.restoreFieldsRecursive(item, fieldMap, onRestored);
        }
      } else if (typeof data[key] === 'object') {
        this.restoreFieldsRecursive(data[key], fieldMap, onRestored);
      }
    }
  }

  // ======================== 数据库操作 ========================
  private saveFieldMappings(mappings: TaskFieldMapping[]): void {
    auditRepository.createTaskFieldMappings(mappings);
  }

  getFieldMappingsForTask(taskId: number): TaskFieldMapping[] {
    return auditRepository.listTaskFieldMappings(taskId);
  }

  // ======================== 审计日志 ========================
  private createAuditLog(
    actionCode: string,
    targetType: string,
    targetId: number,
    operatorName: string,
    detail: any
  ): number {
    // QW1：必须走 audit-repository（它在事务内取 prev_hash 并回填 entry_hash）。
    // 原实现直接 INSERT，写出的行不带链字段 → 运行期在链中留洞，verifyChain 报断裂。
    const row = auditRepository.writeAuditLog({
      action_code: actionCode,
      action_target_type: targetType,
      action_target_id: targetId,
      operator_name: operatorName,
      detail_json: JSON.stringify(detail),
    });
    return Number(row.id);
  }

  // ======================== 预览与辅助功能 ========================
  /**
   * V6.8 Z1（R5「看到的就是出去的」）：逐项预览必须取自真实脱敏管线，而不是另算一套。
   *
   * 旧预览（previewDesensitizedPayload）自带一套模拟算法：无规则一律按「3% 扰动、固定种子」
   * 展示；真实管线对原料/工艺指标默认走仿射变换+噪声、对结果/产品走偏差率。装机实测预览列
   * 29 项「统计扰动」，实际出境 17 项仿射值，另 12 项根本没有策略——操作者核对的不是要发出去的东西。
   *
   * 调用前提：刚对该任务跑过 `desensitizationPipeline.desensitize()`（它先清掉本任务未绑定调用的
   * 旧映射再逐项写入），故 external_call_id 为空的映射即本次运行的完整结果。数值因加噪每次重算
   * 都会变，最终以发送前逐请求完整预览为准；这里保证的是「策略与形态」和真实发送一致。
   */
  previewFromPipelineRun(taskId: number): DesensitizedPayload | null {
    const detail = processRepository.getTaskDetail(taskId);
    if (!detail) return null;

    const latest = new Map<string, { strategy_type: string; desensitized_value: string }>();
    const rows = getDatabase().prepare(`SELECT target_field_category, original_field_code, desensitized_value, strategy_type
      FROM task_field_mappings
      WHERE task_id = ? AND external_call_id IS NULL AND strategy_type != 'FIELD_ALIAS'
      ORDER BY id DESC`).all(taskId) as Array<{
        target_field_category: string; original_field_code: string; desensitized_value: string; strategy_type: string;
      }>;
    for (const row of rows) {
      const key = `${row.target_field_category}:${row.original_field_code}`;
      if (!latest.has(key)) latest.set(key, { strategy_type: row.strategy_type, desensitized_value: row.desensitized_value });
    }

    const fields: DesensitizedPayloadField[] = [];
    const push = (category: string, fieldCode: string, fieldName: string, original: number | string | null): void => {
      const applied = latest.get(`${category}:${fieldCode}`);
      const level = applied ? (PIPELINE_STRATEGY_LEVEL[applied.strategy_type] ?? 'UNCOVERED') : 'UNCOVERED';
      fields.push({
        field_code: fieldCode,
        field_name: fieldName,
        original_value: original,
        // 未覆盖项如实展示原值：它就是此刻请求里的样子（发送前会被覆盖检查整单阻断）。
        desensitized_value: applied ? applied.desensitized_value : original,
        level,
        category,
        strategy_type: applied ? applied.strategy_type : null,
      });
    };
    for (const m of detail.raw_material_metrics) {
      const orig = m.value_number != null ? m.value_number : (m.value_text || null);
      if (!m.is_external_send && !latest.has(`${TargetFieldCategory.RAW_MATERIAL}:${m.field_code}`)) continue;
      push(TargetFieldCategory.RAW_MATERIAL, m.field_code, m.field_name, orig);
    }
    for (const m of detail.process_metric_values) {
      const orig = m.actual_value != null ? m.actual_value : (m.setpoint_value != null ? m.setpoint_value : null);
      if (!m.is_external_send && !latest.has(`${TargetFieldCategory.METRIC}:${m.field_code}`)) continue;
      push(TargetFieldCategory.METRIC, m.field_code, m.field_name, orig);
    }
    for (const r of detail.stage_result_values) {
      push(TargetFieldCategory.RESULT, r.result_code, r.result_name,
        r.current_value_number != null ? r.current_value_number : (r.current_value_text || null));
    }
    for (const p of detail.product_result_values) {
      push(TargetFieldCategory.PRODUCT, p.field_code, p.field_name,
        p.current_value_number != null ? p.current_value_number : (p.current_value_text || null));
    }

    const count = (level: DesensitizedPayloadField['level']): number => fields.filter(f => f.level === level).length;
    return {
      fields,
      p0_count: count('P0'),
      p1_count: count('P1'),
      p2_count: count('P2'),
      p3_count: count('P3'),
      dimless_count: count('DIMLESS'),
      affine_count: count('AFFINE'),
      deviation_count: count('DEVIATION'),
      pseudonym_count: count('PSEUDONYM'),
      uncovered_count: count('UNCOVERED'),
      source: 'pipeline',
    };
  }

  previewDesensitizedPayload(taskId: number): DesensitizedPayload | null {
    const detail = processRepository.getTaskDetail(taskId);
    if (!detail) return null;

    const rules = auditRepository.listDesensitizationRules();
    // 建立规则索引：category:field_code → rule
    const ruleMap = new Map<string, any>();
    for (const rule of rules) {
      if (rule.enabled) {
        ruleMap.set(`${rule.target_field_category}:${rule.target_field_code}`, rule);
      }
    }

    const fields: DesensitizedPayloadField[] = [];

    const getLevel = (category: string, field_code: string): 'P0' | 'P1' | 'P2' | 'P3' | 'DIMLESS' => {
      const rule = ruleMap.get(`${category}:${field_code}`);
      // 无规则：数值字段默认 P1（3% 扰动）
      if (!rule) return 'P1';
      // 禁止外发 或 策略为屏蔽/删除 → P0
      if (!rule.allow_external_send || rule.strategy_type === DesensitizationStrategyType.MASK || rule.strategy_type === DesensitizationStrategyType.DELETE) return 'P0';
      // P4-1：无量纲化（独立档位，不混入 P0-P3，防止预览下拉误覆盖规则配置）
      if (rule.strategy_type === 'dimensionless') return 'DIMLESS';
      // 统计扰动 → P1
      if (rule.strategy_type === DesensitizationStrategyType.STATISTICAL_PERTURBATION) return 'P1';
      // 区间裁剪 → P2
      if (rule.strategy_type === DesensitizationStrategyType.RANGE_CLIPPING || rule.strategy_type === DesensitizationStrategyType.RANGE) return 'P2';
      // no_change / standardize / mapping → P3
      return 'P3';
    };

    // 预览脱敏值：P0=屏蔽，P1=确定性扰动示例，P2=区间裁剪，P3=原值，DIMLESS=比值
    const previewDesensValue = (rule: any, level: 'P0' | 'P1' | 'P2' | 'P3' | 'DIMLESS', origVal: number | string | null, fieldCode?: string): number | string | null => {
      if (level === 'P0') return '***';
      if (level === 'P3') return origVal;

      const numOrig = typeof origVal === 'number' ? origVal : parseFloat(String(origVal ?? ''));
      if (isNaN(numOrig)) return origVal; // 非数值字段不扰动

      // P4-1：无量纲化预览——按管线同一口径解析 ref 展示真实比值；ref 缺失展示降级说明
      if (level === 'DIMLESS') {
        try {
          // eslint-disable-next-line @typescript-eslint/no-var-requires
          const { desensitizationPipeline } = require('./desensitization-pipeline');
          let pref: string | null = null;
          if (rule && rule.strategy_config_json) pref = this.parseStrategyConfig(rule)?.ref_source ?? null;
          const dr = desensitizationPipeline.resolveDimensionlessRef(fieldCode || '', pref);
          if (dr) {
            const srcLabel = dr.source === 'design' ? '设计值' : dr.source === 'limit_mid' ? '极值中点' : '历史P50';
            return `${Math.round((numOrig / dr.ref) * 1e6) / 1e6}（比值·基准:${srcLabel}）`;
          }
          // 降级说明：与管线降级 P1 扰动行为对应
          const rng = seededRandom(42);
          const noise = (rng() - 0.5) * 2 * 0.03 * Math.abs(numOrig || 1);
          return `${parseFloat((numOrig + noise).toFixed(3))}（无量纲化降级→扰动：无可用基准值）`;
        } catch {
          return `${numOrig}（无量纲化预览失败）`;
        }
      }

      if (level === 'P1') {
        // 使用规则配置的扰动比例，固定 seed=42 保证预览值稳定
        let ratio = 0.03;
        if (rule && rule.strategy_config_json) {
          ratio = this.parseStrategyConfig(rule)?.perturbation?.perturbation_ratio ?? 0.03;
        }
        const rng = seededRandom(42);
        const noise = (rng() - 0.5) * 2 * ratio * Math.abs(numOrig || 1);
        return parseFloat((numOrig + noise).toFixed(3));
      }

      if (level === 'P2') {
        // 区间裁剪：将原值替换为历史区间范围字符串，与 pipeline 实际行为一致
        // 如果规则有明确的 min/max 配置则使用，否则用原值 ±10% 作为示意区间
        if (rule && rule.strategy_config_json) {
          try {
            const cfg = this.parseStrategyConfig(rule)?.rangeClipping;
            if (cfg && cfg.min_value != null && cfg.max_value != null) {
              return `[${Number(cfg.min_value).toFixed(2)}, ${Number(cfg.max_value).toFixed(2)}]`;
            }
          } catch (e) { throw e; }
        }
        // 无配置时，用原值的 ±10% 作为示意区间（与 pipeline fallback 一致）
        const rangeMin = Math.round(numOrig * 0.9 * 100) / 100;
        const rangeMax = Math.round(numOrig * 1.1 * 100) / 100;
        return `[${rangeMin}, ${rangeMax}]`;
      }

      return origVal;
    };

    // 原料指标
    for (const m of detail.raw_material_metrics) {
      if (!m.is_external_send) continue;
      const orig = m.value_number != null ? m.value_number : (m.value_text || null);
      const lv = getLevel(TargetFieldCategory.RAW_MATERIAL, m.field_code);
      const rule = ruleMap.get(`${TargetFieldCategory.RAW_MATERIAL}:${m.field_code}`);
      fields.push({
        field_code: m.field_code,
        field_name: m.field_name,
        original_value: orig,
        desensitized_value: previewDesensValue(rule, lv, orig, m.field_code),
        level: lv,
        category: TargetFieldCategory.RAW_MATERIAL,
      });
    }

    // 工艺指标
    for (const m of detail.process_metric_values) {
      if (!m.is_external_send) continue;
      const orig = m.actual_value != null ? m.actual_value : (m.setpoint_value != null ? m.setpoint_value : null);
      const lv = getLevel(TargetFieldCategory.METRIC, m.field_code);
      const rule = ruleMap.get(`${TargetFieldCategory.METRIC}:${m.field_code}`);
      fields.push({
        field_code: m.field_code,
        field_name: m.field_name,
        original_value: orig,
        desensitized_value: previewDesensValue(rule, lv, orig, m.field_code),
        level: lv,
        category: TargetFieldCategory.METRIC,
      });
    }

    // 阶段结果
    for (const r of detail.stage_result_values) {
      const orig = r.current_value_number != null ? r.current_value_number : (r.current_value_text || null);
      const lv = getLevel(TargetFieldCategory.RESULT, r.result_code);
      const rule = ruleMap.get(`${TargetFieldCategory.RESULT}:${r.result_code}`);
      fields.push({
        field_code: r.result_code,
        field_name: r.result_name,
        original_value: orig,
        desensitized_value: previewDesensValue(rule, lv, orig, r.result_code),
        level: lv,
        category: TargetFieldCategory.RESULT,
      });
    }

    // 产品指标
    for (const p of detail.product_result_values) {
      const orig = p.current_value_number != null ? p.current_value_number : (p.current_value_text || null);
      const lv = getLevel(TargetFieldCategory.PRODUCT, p.field_code);
      const rule = ruleMap.get(`${TargetFieldCategory.PRODUCT}:${p.field_code}`);
      fields.push({
        field_code: p.field_code,
        field_name: p.field_name,
        original_value: orig,
        desensitized_value: previewDesensValue(rule, lv, orig, p.field_code),
        level: lv,
        category: TargetFieldCategory.PRODUCT,
      });
    }

    return {
      fields,
      p0_count: fields.filter(f => f.level === 'P0').length,
      p1_count: fields.filter(f => f.level === 'P1').length,
      p2_count: fields.filter(f => f.level === 'P2').length,
      p3_count: fields.filter(f => f.level === 'P3').length,
      dimless_count: fields.filter(f => f.level === 'DIMLESS').length,
    };
  }

  confirmOutboundFields(taskId: number, fieldConfirmations: Array<{ field_code: string; category: string; allow: boolean }>): void {
    const db = getDatabase();
    const confirmMap = new Map<string, boolean>();
    for (const fc of fieldConfirmations) {
      confirmMap.set(`${fc.category}:${fc.field_code}`, fc.allow);
    }

    const detail = processRepository.getTaskDetail(taskId);
    if (!detail) return;

    for (const metric of detail.raw_material_metrics) {
      const key = `raw_material:${metric.field_code}`;
      if (confirmMap.has(key)) {
        db.prepare('UPDATE task_raw_material_metric_values SET is_external_send = ? WHERE id = ?')
          .run(confirmMap.get(key) ? 1 : 0, metric.id);
      }
    }
    for (const metric of detail.process_metric_values) {
      const key = `metric:${metric.field_code}`;
      if (confirmMap.has(key)) {
        db.prepare('UPDATE task_process_metric_values SET is_external_send = ? WHERE id = ?')
          .run(confirmMap.get(key) ? 1 : 0, metric.id);
      }
    }
  }

}

export const desensitizationService = new DesensitizationService();
