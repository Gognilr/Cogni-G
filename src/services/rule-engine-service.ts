import { getDatabase } from '../main/database';
import { mediumContainsAlias } from '../shared/substance-medium-match';
import { RuleCheckResult } from '../shared/types';
import { expressionRuleService } from './expression-rule-service';
// E1/T1-1：规则引擎只需要任务实测值，与经济核算无关；此前经 economic-calc-service
// 取值属假依赖，已切到中性的 task-field-values。
import { readTaskNumericValues } from './task-field-values';
import { isScaleupDeductionTask } from '../shared/scaleup-deduction-exclusion';
// H17：第二道规则与约束编译器共用同一套作用域解析与分类（classifyScopedRule），不另写一份。
import { classifyScopedRule, readScopedRuleContext, type ScopedRuleClass } from './constraint-compiler-service';
// H18：结构化绑定（禁调 / 聚合量上下限 / 偏差限）的判定与编译器 evaluateCandidate 共用同一实现。
import { describeBinding, evaluateBinding, type BindingViolation } from './constraint-rule-binding';

/** H17：已分类的约束规则（人话名 + 分类结果）。 */
interface ScopedRuleItem { name: string; cls: Exclude<ScopedRuleClass, { kind: 'skip' }> }

interface ConstraintRule {
  field_code: string;
  field_name: string;
  safe_range_min: number | null;
  safe_range_max: number | null;
  constraint_type: string;
}

export class RuleEngineService {
  checkMLOutput(taskId: number, mlPrediction: { predictions?: Array<{ field_code: string; predicted_value: number }> } | null, record = true): RuleCheckResult {
    const constraints = this.loadConstraints(taskId);
    const violations: RuleCheckResult['violations'] = [];
    const result: RuleCheckResult = {
      passed: true,
      determinate: true,
      violations: [],
      summary: '',
    };
    if (!mlPrediction || !mlPrediction.predictions) {
      result.passed = false;
      result.determinate = false;
      result.summary = '无ML预测数据，跳过第一道规则拦截';
      if (record) this.saveRuleCheckLog(taskId, 'first', result);
      return result;
    }
    for (const pred of mlPrediction.predictions) {
      const rule = constraints.find(c => c.field_code === pred.field_code);
      if (!rule) continue;
      if (rule.constraint_type === 'hard') {
        const level = this.checkHardConstraints(pred.predicted_value, rule);
        if (level !== 'PASS') {
          result.passed = false;
          violations.push({
            field_code: pred.field_code,
            violation_level: level,
            rule_description: `${rule.field_name}(${rule.field_code}) 硬约束: [${rule.safe_range_min ?? '-∞'}, ${rule.safe_range_max ?? '+∞'}]`,
            actual_value: pred.predicted_value,
            limit_value: rule.safe_range_max ?? rule.safe_range_min ?? 0,
          });
        }
      } else {
        const level = this.checkSoftConstraints(pred.predicted_value, rule);
        if (level !== 'PASS') {
          violations.push({
            field_code: pred.field_code,
            violation_level: level,
            rule_description: `${rule.field_name}(${rule.field_code}) 软约束警告`,
            actual_value: pred.predicted_value,
            limit_value: rule.safe_range_max ?? rule.safe_range_min ?? 0,
          });
        }
      }
    }
    // E1 规则引擎 2.0：表达式（跨字段）约束——上下文 = 任务当前数值，叠加预测值（预测覆盖同名字段）。
    let exprWarnings: string[] = [];
    try {
      const valuesMap = readTaskNumericValues(taskId);
      for (const pred of mlPrediction.predictions) {
        if (pred && typeof pred.predicted_value === 'number' && Number.isFinite(pred.predicted_value)) {
          valuesMap[pred.field_code] = pred.predicted_value; // 预测覆盖当前值
        }
      }
      exprWarnings = this.foldExpressionRules(taskId, valuesMap, violations, result);
    } catch (exprErr) {
      // GX-10：表达式（跨字段）约束整体评估异常此前被静默吞掉——其中可能含用户显式配置的
      //   hard 安全约束。改为 determinate=false + loud 提示，落入 rule_check_logs 且对消费方可见，
      //   不再"静默通过"。（沿用原设计不硬中断主管线，避免瞬时 DB 抖动 brick 分析。）
      result.determinate = false;
      exprWarnings.push(`表达式规则评估异常，无法确认跨字段 hard 约束是否满足：${(exprErr as Error).message}`);
    }

    result.violations = violations;
    result.summary = violations.length === 0 ? '全部通过' : `${violations.length}项违规`;
    if (exprWarnings.length) result.summary += ` | ${exprWarnings.join('；')}`;
    if (record) this.saveRuleCheckLog(taskId, 'first', result);
    return result;
  }

  checkRestoredRecommendations(taskId: number, restoredResult: { recommendations?: unknown[] }): RuleCheckResult {
    const constraints = this.loadConstraints(taskId);
    const violations: RuleCheckResult['violations'] = [];
    const result: RuleCheckResult = { passed: true, determinate: true, violations: [], summary: '' };
    if (!restoredResult.recommendations) {
      result.passed = false;
      result.determinate = false;
      result.summary = '无推荐建议，跳过第二道规则拦截';
      this.saveRuleCheckLog(taskId, 'second', result);
      return result;
    }
    // H5：第二道规则对建议区间**两端**各自校验；建议了任务外字段 fail-closed。
    const taskFields = this.loadTaskFieldCodes(taskId);
    // V6.8 S4-2b（S4 方案 §3.4）：放大推演任务走「放大专用模式」——只对 scale_up_deduction 开启，其它任务一字不变：
    //   · 区间必须两端齐全且 lo<hi，点值（含只给一端、两端相等）一律硬违规；
    //   · 停用单步幅度 G1（基准在起始规模，大幅变化是预期行为），改由目标装置安全区间两端承担；
    //   · 表达式规则缺基准值的记「未判定」、不阻断，并给出已校核 / 未判定个数。
    // 模式由任务类型在此处自己判定（不由调用方传入），任何调用点——在线还原、离线导入、手动校核——都绕不开。
    const scaleup = isScaleupDeductionTask(getDatabase(), taskId);
    // 超出可信外推范围的放大倍数：每条落在字段上的建议都带一条软警示（不阻断），披露「只是中试验证的起点」。
    const extrapolation = scaleup
      ? getDatabase().prepare('SELECT scale_ratio, extrapolation_exceeded FROM scaleup_deduction_tasks WHERE task_id = ?').get(taskId) as { scale_ratio: number; extrapolation_exceeded: number } | undefined
      : undefined;
    // V6.8 H17：约束规则（constraint_rules）按字段 / 设备 / 工段 / 区域作用域参与第二道校核，作用域解析与编译器同源。
    // 普通任务与放大推演任务都生效（放大模式只停用单步幅度，不影响本条）。
    const scoped = this.loadScopedRules(taskId);
    const scopedWarnings: string[] = [];
    const scopedEvaluated = new Set<number>();
    const scopedWarnedUnresolved = new Set<string>();
    if (scoped.failed !== null) {
      result.determinate = false;
      scopedWarnings.push(`约束规则（按字段 / 设备 / 工段作用域）读取失败，无法确认建议是否满足这类规则：${scoped.failed}`);
    }
    // 硬规则的表达式或上下界本身无效：编译器对这类规则整体阻断（fail-closed），第二道同口径——无法判定它是否被越过，不放行。
    for (const item of scoped.items) {
      if ((item.cls.kind === 'expression_invalid' || item.cls.kind === 'bound_invalid') && item.cls.hard) {
        result.passed = false;
        violations.push({
          field_code: item.cls.fields[0] ?? '',
          violation_level: 'HARD_VIOLATION',
          rule_description: `约束规则「${item.name}」的${item.cls.kind === 'expression_invalid' ? '触发表达式无法验证' : '上下界无效'}，无法确认建议是否满足它，已按硬违规拦截`,
          actual_value: 0,
          limit_value: 0,
        });
      }
    }
    for (const rec of restoredResult.recommendations) {
      const target = this.extractRecommendationTarget(taskId, rec, taskFields);
      if (!target) {
        // 放大模式：扁平形态的建议点了字段却没给任何数值区间（连一个点都没有）——同样是「没给范围」，必须拦。
        const bareCode = scaleup && rec && typeof rec === 'object' ? (rec as Record<string, unknown>).field_code : null;
        if (typeof bareCode === 'string' && bareCode) {
          result.passed = false;
          violations.push({
            field_code: bareCode,
            violation_level: 'HARD_VIOLATION',
            rule_description: `放大推演要求给出参数范围（下限与上限），建议「${bareCode}」没有给出任何范围，已按硬违规拦截`,
            actual_value: 0,
            limit_value: 0,
            range_end: 'point',
          });
        }
        continue; // 无目标字段（或目标是区域/阶段/装置，不是字段）：没有可核对的字段安全范围
      }
      const { field_code: fieldCode, lo, hi } = target;
      const rule = constraints.find(c => c.field_code === fieldCode);

      // H5 复核（R29）：还原条目带的三个标记决定数值能不能当真，先于一切数值比较处理。
      // 还原失败：数值语义不明，fail-closed——即使字段码碰巧在任务字段集内也拦。
      if (target.restorationFailed) {
        result.passed = false;
        violations.push({
          field_code: fieldCode || '(未知字段)',
          violation_level: 'HARD_VIOLATION',
          rule_description: `${rule ? rule.field_name : (fieldCode || '建议')} 还原失败，无法核对安全范围，已按硬违规拦截`,
          actual_value: target.firstFinite ?? 0,
          limit_value: 0,
          range_end: 'unverifiable',
        });
        continue;
      }

      // (a) 任务外字段：既不在本任务任何一张值表里，也没有可用约束 → 模型编造或越出本工艺，无法核对安全范围，必须拦。
      if (!rule && !taskFields.has(fieldCode)) {
        result.passed = false;
        violations.push({
          field_code: fieldCode,
          violation_level: 'HARD_VIOLATION',
          rule_description: `建议了本任务数据中不存在的字段 ${fieldCode}，无法核对其安全范围，已按硬违规拦截`,
          actual_value: target.firstFinite ?? 0,
          limit_value: 0,
          range_end: 'field',
        });
        continue;
      }

      // V6.8 S4-2b：放大模式拒收点值。区间两端必须都给，且下限严格小于上限（两端相等 = 一个点；
      // 在线链 V2 适配器会把没给的一端补成 0，故「全 0」同样落在这里）。形状与坐标系无关，先于一切数值比较判定；
      // 不 continue——该字段每一端仍照常各自核对，使记录完整。有无效端点的另有「不是有限数值」的违规，不重复计。
      if (scaleup && target.invalidEnds.length === 0 && !target.restorationFailed && (lo === null || hi === null || lo === hi)) {
        result.passed = false;
        violations.push({
          field_code: fieldCode,
          violation_level: 'HARD_VIOLATION',
          rule_description: `放大推演要求给出参数范围（下限与上限），${rule ? rule.field_name : fieldCode} 只给了一个数，已按硬违规拦截`,
          actual_value: target.firstFinite ?? 0,
          limit_value: 0,
          range_end: 'point',
          ...(rule ? { was_predisclosed: true } : {}),
        });
      }

      if (extrapolation && extrapolation.extrapolation_exceeded === 1 && !target.restorationFailed) {
        violations.push({
          field_code: fieldCode,
          violation_level: 'SOFT_WARNING',
          rule_description: `放大倍数约 ${Math.round(extrapolation.scale_ratio * 100) / 100} 倍，超出可信外推范围：${rule ? rule.field_name : fieldCode} 的建议范围只作中试验证的起点，不是可直接采用的设定值`,
          actual_value: extrapolation.scale_ratio,
          limit_value: 0,
        });
      }

      // 脱敏空间未还原（B 类 LABEL_ONLY，由 pipeline 显式打 _values_not_restored）：数值与真实限值不在同一坐标系，
      // 比较结论随脱敏数值随机变化（可能误拦也可能放过危险值），所以**不做数值比较**，只记 SOFT 级「无法核对」，不翻 passed。
      if (target.valuesNotRestored) {
        if (rule) {
          violations.push({
            field_code: fieldCode,
            violation_level: 'SOFT_WARNING',
            rule_description: `${rule.field_name} 建议数值处于脱敏空间、按设计不还原，无法核对安全范围`,
            actual_value: target.firstFinite ?? 0,
            limit_value: 0,
            range_end: 'unrestored',
            was_predisclosed: true,
          });
        }
        continue;
      }

      // 还原时被夹到安全边界（pipeline 物理边界沙箱，_physical_overflow_clamped）：夹过的值恰好落在限值上、必然「合规」，
      // 但那是被改写后的结果——模型原建议越过了安全范围。不得把夹过的值当合规。
      if (target.physicalOverflowClamped) {
        result.passed = false;
        const atLimit = rule
          ? [lo, hi].find(v => v !== null && (v === rule.safe_range_min || v === rule.safe_range_max)) ?? null
          : null;
        violations.push({
          field_code: fieldCode,
          violation_level: 'HARD_VIOLATION',
          rule_description: `${rule ? rule.field_name : fieldCode} 模型建议越过安全范围，还原时已被夹到边界，不能按合规边界值呈现`,
          actual_value: atLimit ?? target.firstFinite ?? 0,
          limit_value: atLimit ?? 0,
          range_end: 'clamped',
          ...(rule ? { was_predisclosed: true } : {}),
        });
        continue;
      }

      // 区间端点必须是有限数值：非数值/NaN/Infinity 一律 fail-closed（null/undefined 才视为"这一端没给"）。
      for (const badEnd of target.invalidEnds) {
        result.passed = false;
        violations.push({
          field_code: fieldCode,
          violation_level: 'HARD_VIOLATION',
          rule_description: `${rule ? rule.field_name : fieldCode} 建议区间${badEnd === 'lower' ? '下端' : '上端'}不是有限数值，无法核对安全范围`,
          actual_value: 0,
          limit_value: 0,
          range_end: badEnd,
        });
      }

      // 还原后下端 > 上端：区间自相矛盾。选择「硬违规拦截」而非静默交换——交换会替模型改写含义，
      // 而这类输出通常说明还原/模型出了问题；该字段的每一端仍照常各自校验，使记录完整。
      if (lo !== null && hi !== null && lo > hi) {
        result.passed = false;
        violations.push({
          field_code: fieldCode,
          violation_level: 'HARD_VIOLATION',
          rule_description: `${rule ? rule.field_name : fieldCode} 还原后建议区间下端(${lo})大于上端(${hi})，区间自相矛盾`,
          actual_value: lo,
          limit_value: hi,
          range_end: 'range',
          ...(rule ? { was_predisclosed: true } : {}),
        });
      }

      // V6.8 H17：按作用域落到本字段的约束规则（字段 / 设备关联参数）。硬规则两端各自校验，越界为硬违规并指名规则；
      // 软规则越界只警示；无法自动校核的规则如实披露为「未判定」，不静默算通过。
      scoped.items.forEach((item, index) => {
        if (!item.cls.fields.includes(fieldCode)) return;
        if (item.cls.kind === 'uncompilable' || item.cls.kind === 'expression_invalid' || item.cls.kind === 'bound_invalid') {
          const dedupe = `${index}|${fieldCode}`;
          if (scopedWarnedUnresolved.has(dedupe)) return;
          scopedWarnedUnresolved.add(dedupe);
          violations.push({
            field_code: fieldCode,
            violation_level: 'SOFT_WARNING',
            rule_description: `约束规则「${item.name}」无法自动校核${item.cls.kind === 'uncompilable' ? `（${item.cls.reason}）` : ''}，${scoped.fieldNames.get(fieldCode) ?? (rule ? rule.field_name : fieldCode)} 的建议是否满足它需人工确认`,
            actual_value: target.firstFinite ?? 0,
            limit_value: 0,
          });
          return;
        }
        if (item.cls.kind !== 'bounded') return;
        scopedEvaluated.add(index);
        const { lower: ruleLower, upper: ruleUpper, hard: ruleHard } = item.cls;
        const fieldLabel = scoped.fieldNames.get(fieldCode) ?? (rule ? rule.field_name : fieldCode);
        for (const [end, value] of [['lower', lo], ['upper', hi]] as Array<['lower' | 'upper', number | null]>) {
          if (value === null) continue;
          const below = ruleLower !== null && value < ruleLower;
          const above = ruleUpper !== null && value > ruleUpper;
          if (!below && !above) continue;
          const endLabel = end === 'lower' ? '下端' : '上端';
          const rangeText = `[${ruleLower ?? '-∞'}, ${ruleUpper ?? '+∞'}]`;
          if (ruleHard) result.passed = false;
          violations.push({
            field_code: fieldCode,
            violation_level: ruleHard ? 'HARD_VIOLATION' : 'SOFT_WARNING',
            rule_description: ruleHard
              ? `${fieldLabel} 建议区间${endLabel}(${value})违反约束规则「${item.name}」: ${rangeText}`
              : `${fieldLabel} 建议区间${endLabel}(${value})超出约束规则「${item.name}」的提示范围: ${rangeText}`,
            actual_value: value,
            limit_value: below ? (ruleLower as number) : (ruleUpper as number),
            range_end: end,
            // V6.8 H19：硬规则的上下界已并入出境「有效边界」随字段一并披露（字典 ∩ 作用域硬规则），故属已预披露；
            // 软规则不进有效边界，不置真。
            ...(ruleHard && rule ? { was_predisclosed: true } : {}),
          });
        }
      });

      // (b) 字段在任务里但没有可用约束（不在外发过程值表/字典无行/未配置安全范围）：保持放行，不硬拦。
      if (!rule) continue;

      // P1-4 埋点：能匹配到约束规则（rule）即说明该字段约束已进入前置披露块
      for (const [end, value] of [['lower', lo], ['upper', hi]] as Array<['lower' | 'upper', number | null]>) {
        if (value === null) continue;
        const endLabel = end === 'lower' ? '下端' : '上端';
        if (rule.constraint_type === 'hard') {
          const level = this.checkHardConstraints(value, rule);
          if (level !== 'PASS') {
            result.passed = false;
            violations.push({
              field_code: fieldCode,
              violation_level: 'HARD_VIOLATION',
              rule_description: `${rule.field_name} 还原后建议区间${endLabel}(${value})违反硬约束: [${rule.safe_range_min ?? '-∞'}, ${rule.safe_range_max ?? '+∞'}]`,
              actual_value: value,
              limit_value: this.crossedLimit(value, rule, false),
              range_end: end,
              was_predisclosed: true,
            });
          }
        } else {
          const level = this.checkSoftConstraints(value, rule);
          if (level !== 'PASS') {
            violations.push({
              field_code: fieldCode,
              violation_level: level,
              rule_description: `${rule.field_name} 建议区间${endLabel}(${value})触及软约束警戒区: [${rule.safe_range_min ?? '-∞'}, ${rule.safe_range_max ?? '+∞'}]`,
              actual_value: value,
              limit_value: this.crossedLimit(value, rule, true),
              range_end: end,
              was_predisclosed: true,
            });
          }
        }
      }
    }
    // V6.8 H18：结构化绑定的约束规则（禁调 / 聚合量上下限 / 偏差限）——与编译器 evaluateCandidate 共用 evaluateBinding。
    // 建议取所有可信条目的并集区间；当前值取任务实测值。判不出（缺当前值）记「未判定」，不计为通过。
    const structuredUnresolved = new Set<number>();
    const structuredIndexes = scoped.items.map((item, index) => (item.cls.kind === 'structured' ? index : -1)).filter(index => index >= 0);
    if (structuredIndexes.length > 0) {
      try {
        const proposed: Record<string, { lo: number | null; hi: number | null }> = {};
        for (const rec of restoredResult.recommendations) {
          const tg = this.extractRecommendationTarget(taskId, rec, taskFields);
          if (!tg || !tg.field_code || this.hasUntrustedValues(tg)) continue;
          if (tg.lo === null && tg.hi === null) continue;
          const prev = proposed[tg.field_code];
          const lo = tg.lo ?? tg.hi;
          const hi = tg.hi ?? tg.lo;
          proposed[tg.field_code] = prev
            ? { lo: Math.min(prev.lo as number, lo as number), hi: Math.max(prev.hi as number, hi as number) }
            : { lo, hi };
        }
        const current = readTaskNumericValues(taskId);
        for (const index of structuredIndexes) {
          const item = scoped.items[index];
          if (item.cls.kind !== 'structured') continue;
          const outcome = evaluateBinding(item.cls.binding, { current, proposed });
          if (outcome.state === 'not_applicable') continue;
          if (outcome.state === 'undetermined') {
            structuredUnresolved.add(index);
            const first = outcome.missing[0];
            violations.push({
              field_code: first ?? item.cls.fields[0] ?? '',
              violation_level: 'SOFT_WARNING',
              rule_description: `约束规则「${item.name}」缺少 ${outcome.missing.map(code => scoped.fieldNames.get(code) ?? '某参数').join('、')} 的当前值，无法自动校核建议是否满足它，需人工确认`,
              actual_value: 0,
              limit_value: 0,
              range_end: 'structured',
            });
            continue;
          }
          scopedEvaluated.add(index);
          for (const v of outcome.violations) {
            if (item.cls.hard) result.passed = false;
            violations.push({
              field_code: v.field_code,
              violation_level: item.cls.hard ? 'HARD_VIOLATION' : 'SOFT_WARNING',
              rule_description: this.describeStructuredViolation(item.name, item.cls.binding, v, current, scoped.fieldNames, item.cls.hard),
              actual_value: v.value,
              limit_value: v.limit ?? 0,
              range_end: 'structured',
            });
          }
        }
      } catch (structuredErr) {
        // 与其它约束规则读取失败同口径：无法确认建议是否满足结构化规则，不放行。
        result.determinate = false;
        scopedWarnings.push(`约束规则（结构化绑定）评估异常，无法确认建议是否满足这类规则：${(structuredErr as Error).message}`);
      }
    }

    // G1：通用「单次调整幅度」元规则——建议值相对当前值的调整幅度（占量程百分比）
    const metaEvalErrors: string[] = [];
    if (scaleup) {
      // V6.8 S4-2b：放大推演停用单步幅度——基准值在起始规模，放大后的大幅变化是预期行为，按「当前值」判会误杀；
      // 改由上面对目标装置安全区间**两端**的校核承担。停用本身写一行审计，且只对本任务类型生效。
      metaEvalErrors.push('放大推演：基准在起始规模，单步幅度规则不适用；改由目标装置安全区间两端校核');
      this.auditScaleupStepRuleSkipped(taskId);
    } else try {
      const stepViolations = this.evaluateStepChange(taskId, restoredResult.recommendations, taskFields);
      for (const sv of stepViolations) {
        violations.push(sv);
        if (sv.violation_level === 'HARD_VIOLATION') result.passed = false;
      }
    } catch (g1Err) {
      // GX-10：G1 步长元规则评估异常不再静默——置 determinate=false 并 loud 记录。
      result.determinate = false;
      metaEvalErrors.push(`调整幅度元规则(G1)评估异常，无法确认幅度约束是否满足：${(g1Err as Error).message}`);
    }

    // E1 规则引擎 2.0：表达式（跨字段）约束——上下文 = 任务当前数值，叠加建议区间**中点**
    // ((min+max)/2，仅当两端均为有限值时覆盖同名字段；单端建议不足以定一个点，不覆盖）。
    const exprCoverage = scaleup ? { evaluated: 0, unresolved: 0 } : undefined;
    let exprWarnings: string[] = [];
    try {
      const valuesMap = readTaskNumericValues(taskId);
      // H9：与 H5 同一个目标提取（扁平 + V2 嵌套 + FIELD_ALIAS 还原），在线链的嵌套建议同样参与中点覆盖。
      // 带还原标记（还原失败 / 数值未还原 / 夹边界）的条目数值不可信：不参与中点，也不另起违规（H5 段已计过）。
      for (const rec of restoredResult.recommendations) {
        const tg = this.extractRecommendationTarget(taskId, rec, taskFields);
        if (!tg || !tg.field_code || this.hasUntrustedValues(tg)) continue;
        if (tg.lo !== null && tg.hi !== null) {
          valuesMap[tg.field_code] = (tg.lo + tg.hi) / 2; // 建议区间中点覆盖当前值
        }
      }
      exprWarnings = this.foldExpressionRules(taskId, valuesMap, violations, result, exprCoverage);
    } catch (exprErr) {
      // GX-10：同第一道——表达式约束整体评估异常不再静默通过。
      result.determinate = false;
      exprWarnings.push(`表达式规则评估异常，无法确认跨字段 hard 约束是否满足：${(exprErr as Error).message}`);
    }

    result.violations = violations;
    result.summary = violations.length === 0 ? '全部通过' : `${violations.length}项违规`;
    const _secondWarnings = metaEvalErrors.concat(exprWarnings, scopedWarnings);
    // H17：作用域约束规则的覆盖——无法自动校核的规则（不可编译 / 表达式或上下界无效）计「未判定」，不计为通过。
    const isUnresolved = (it: ScopedRuleItem, index: number): boolean => it.cls.kind === 'uncompilable' || it.cls.kind === 'expression_invalid' || it.cls.kind === 'bound_invalid' || structuredUnresolved.has(index);
    const unresolvedNames = Array.from(new Set(scoped.items.filter((it, index) => isUnresolved(it, index)).map(it => it.name)));
    const unresolvedCount = scoped.items.filter((it, index) => isUnresolved(it, index)).length;
    result.scoped_rule_coverage = { evaluated: scopedEvaluated.size, unresolved: unresolvedCount, unresolved_rule_names: unresolvedNames };
    if (unresolvedCount > 0) {
      _secondWarnings.push(`约束规则：已校核 ${scopedEvaluated.size} 项 / 未判定 ${unresolvedCount} 项（无法自动校核：${unresolvedNames.slice(0, 5).join('、')}${unresolvedNames.length > 5 ? ` 等 ${unresolvedNames.length} 条` : ''}；未判定项不计为通过）`);
    }
    if (exprCoverage) {
      result.expression_rule_coverage = exprCoverage;
      _secondWarnings.push(`表达式规则：已校核 ${exprCoverage.evaluated} 项 / 未判定 ${exprCoverage.unresolved} 项（缺少基准值的规则记为未判定，不阻断）`);
    }
    if (_secondWarnings.length) result.summary += ` | ${_secondWarnings.join('；')}`;
    this.saveRuleCheckLog(taskId, 'second', result);
    return result;
  }

  /**
   * V6.8 H17：读取并分类本任务工艺下启用的约束规则（作用域解析、硬 / 软口径、不可编译判定全部来自编译器的 classifyScopedRule）。
   * 全局元规则（G1 等）由本引擎按 rule_code 另行评估，这里不收；读取失败返回 failed，由调用方置 determinate=false。
   */
  private loadScopedRules(taskId: number): { items: ScopedRuleItem[]; fieldNames: Map<string, string>; failed: string | null } {
    try {
      const db = getDatabase();
      const row = db.prepare('SELECT process_code FROM analysis_tasks WHERE id = ?').get(taskId) as { process_code: string | null } | undefined;
      const processCode = (row?.process_code ?? '').trim();
      const ctx = readScopedRuleContext(db, processCode);
      const items: ScopedRuleItem[] = [];
      for (const rule of ctx.rules) {
        const cls = classifyScopedRule(rule, processCode, ctx.field_codes, ctx.nodes);
        if (cls.kind === 'skip' || cls.kind === 'meta') continue;
        const name = typeof rule.rule_name === 'string' && rule.rule_name.trim() ? rule.rule_name.trim() : '未命名约束规则';
        items.push({ name, cls });
      }
      return { items, fieldNames: ctx.field_names, failed: null };
    } catch (error) {
      return { items: [], fieldNames: new Map(), failed: (error as Error).message };
    }
  }

  /** V6.8 S4-2b：放大推演停用单步幅度规则时留一行审计（审计失败不影响校核本身）。 */
  private auditScaleupStepRuleSkipped(taskId: number): void {
    try {
      // 惰性 require：audit-repository 体量大且间接依赖本文件的调用方，避免顶层成环。
      const { auditRepository } = require('../repositories/audit-repository') as typeof import('../repositories/audit-repository');
      auditRepository.writeAuditLog({
        action_code: 'SCALEUP_DEDUCTION_STEP_RULE_SKIPPED',
        action_target_type: 'analysis_task',
        action_target_id: taskId,
        operator_name: 'system',
        detail_json: JSON.stringify({ rule: 'GLOBAL-STEP-CHANGE', reason: '放大推演：基准在起始规模，单步幅度规则不适用；改由目标装置安全区间两端校核' }),
      });
    } catch { /* 审计失败不把规则停用变成阻断 */ }
  }

  /**
   * E1：把生效的表达式（跨字段）规则违规折叠进给定 violations 数组。
   * 生效规则 = 全局(process_code NULL) + 任务所属工艺；hard→翻 passed=false，soft→仅告警。
   * 返回 loud warnings（缺失字段/除零的跳过提示），由调用方并入 summary（不静默）。
   */
  private foldExpressionRules(
    taskId: number,
    valuesMap: Record<string, number>,
    violations: RuleCheckResult['violations'],
    result: RuleCheckResult,
    coverage?: { evaluated: number; unresolved: number },
  ): string[] {
    const db = getDatabase();
    const row = db.prepare('SELECT process_code FROM analysis_tasks WHERE id = ?').get(taskId) as { process_code: string | null } | undefined;
    const processCode = row?.process_code ?? null;
    const exprRes = expressionRuleService.checkExpressionRules(valuesMap, processCode);
    if (coverage) { coverage.evaluated = exprRes.evaluated; coverage.unresolved = exprRes.skipped; }
    for (const ev of exprRes.violations) {
      const snap = Object.entries(ev.field_values).map(([k, v]) => `${k}=${v}`).join('、');
      violations.push({
        field_code: ev.fields[0] ?? 'expression',
        violation_level: ev.violation_level,
        rule_description: `[表达式约束] ${ev.rule_name}：${ev.description}${snap ? `（实际：${snap}）` : ''}`,
        rule_description_en: `[Expression constraint] ${ev.rule_name}: ${ev.description_en}${snap ? ` (actual: ${snap.replace(/、/g, ', ')})` : ''}`,
        actual_value: 0,
        limit_value: 0,
      });
      if (ev.severity === 'hard') result.passed = false;
    }
    return exprRes.warnings;
  }

  // ════════════════════════════════════════════════════════════════════════
  // 通用元规则（global 作用域）评估 —— 跟具体工厂/图谱/参数无关（G1-G5）
  // 种子见 database.ts seedUniversalConstraintRules；按 rule_code 分派评估逻辑。
  // 全程 try/catch 保护：任何异常都退化为"无违规"，绝不阻断主分析管线。
  // ════════════════════════════════════════════════════════════════════════

  /** 读取启用中的 global 作用域规则（rule_code → 规则行）。 */
  private loadGlobalRules(): Map<string, { rule_name: string; upper_bound: number | null; hit_action: string }> {
    const map = new Map<string, { rule_name: string; upper_bound: number | null; hit_action: string }>();
    try {
      const db = getDatabase();
      const rows = db.prepare(
        `SELECT rule_code, rule_name, upper_bound, hit_action FROM constraint_rules
         WHERE target_scope_type = 'global' AND enabled = 1`
      ).all() as Array<{ rule_code: string; rule_name: string; upper_bound: number | null; hit_action: string }>;
      for (const r of rows) map.set(r.rule_code, { rule_name: r.rule_name, upper_bound: r.upper_bound, hit_action: r.hit_action });
    } catch { /* 无表/异常 → 空 */ }
    return map;
  }

  private _actionToLevel(action: string): 'HARD_VIOLATION' | 'SOFT_WARNING' {
    return action === 'block' ? 'HARD_VIOLATION' : 'SOFT_WARNING';
  }

  /**
   * 评估输入数据 + 图谱层面的通用元规则（G2 偏差 / G3 持续越限 / G4 物料平衡 / G5 物理合理性）。
   * G1（单次调整幅度）依赖建议值，在 checkRestoredRecommendations 第二道拦截中评估。
   */
  evaluateGlobalConstraints(taskId: number, record = true): RuleCheckResult {
    const result: RuleCheckResult = { passed: true, determinate: true, violations: [], summary: '' };
    const rules = this.loadGlobalRules();
    if (rules.size === 0) { result.summary = '无启用的全局规则'; return result; }

    try {
      const db = getDatabase();
      const metrics = db.prepare(`
        SELECT m.field_code AS field_code, m.field_name AS field_name,
               m.setpoint_value AS setpoint_value, m.actual_value AS actual_value,
               m.current_value AS t0, m.value_t_minus_1 AS t1, m.value_t_minus_2 AS t2,
               m.unit AS unit,
               fd.safe_range_min AS smin, fd.safe_range_max AS smax
        FROM task_process_metric_values m
        LEFT JOIN field_dictionary fd ON fd.field_code = m.field_code
        WHERE m.task_id = ?
      `).all(taskId) as Array<{
        field_code: string; field_name: string;
        setpoint_value: number | null; actual_value: number | null;
        t0: number | null; t1: number | null; t2: number | null;
        unit: string | null; smin: number | null; smax: number | null;
      }>;

      // 本任务所属工艺：图谱拓扑类规则（燃爆/能量）按此隔离子图，避免跨工艺误报。
      // NULL（未分类）= 无可定位子图 → 拓扑类规则静默跳过（fail-safe，不误报）。
      const _taskProcRow = db.prepare(`SELECT process_code FROM analysis_tasks WHERE id = ?`).get(taskId) as { process_code: string | null } | undefined;
      const taskProcCode = _taskProcRow?.process_code ?? null;

      // ── G2：设定值-实际值偏差（占量程百分比）──────────────────────────
      const g2 = rules.get('GLOBAL-SP-DEVIATION');
      if (g2) {
        const thr = (g2.upper_bound ?? 15) / 100;
        for (const m of metrics) {
          if (m.setpoint_value == null || m.actual_value == null) continue;
          if (m.smin == null || m.smax == null) continue;
          const span = m.smax - m.smin;
          if (!(span > 0)) continue;
          const dev = Math.abs(m.actual_value - m.setpoint_value) / span;
          if (dev > thr) {
            result.violations.push({
              field_code: m.field_code,
              violation_level: this._actionToLevel(g2.hit_action),
              rule_description: `[通用·设定-实际偏差] ${m.field_name} 实际值偏离设定值 ${(dev * 100).toFixed(1)}%（>${(thr * 100).toFixed(0)}% 量程）`,
              actual_value: m.actual_value,
              limit_value: m.setpoint_value,
            });
          }
        }
      }

      // ── G3：持续越限升级（T-2/T-1/T0 连续越限）──────────────────────────
      const g3 = rules.get('GLOBAL-SUSTAINED-VIOLATION');
      if (g3) {
        const need = Math.max(2, Math.round(g3.upper_bound ?? 3));
        for (const m of metrics) {
          if (m.smin == null && m.smax == null) continue;
          const series = [m.t0, m.t1, m.t2].slice(0, need);
          if (series.some(v => v == null)) continue; // 时序不全 → 跳过
          const allOut = series.every(v =>
            (m.smin != null && (v as number) < m.smin) || (m.smax != null && (v as number) > m.smax));
          if (allOut) {
            result.violations.push({
              field_code: m.field_code,
              violation_level: this._actionToLevel(g3.hit_action),
              rule_description: `[通用·持续越限] ${m.field_name} 连续 ${need} 个时间点均超出安全区间 [${m.smin ?? '-∞'}, ${m.smax ?? '+∞'}]`,
              actual_value: m.t0 as number,
              limit_value: m.smax ?? m.smin ?? 0,
            });
          }
        }
      }

      // ── G5：物理合理性（百分比 0-100；浓度/密度/流量/质量 非负）──────────
      const g5 = rules.get('GLOBAL-PHYSICAL-SANITY');
      if (g5) {
        const nonNegKw = ['密度', '流量', '浓度', '含量', '质量', '重量', 'density', 'flow', 'concentr', 'mass'];
        for (const m of metrics) {
          const v = m.actual_value ?? m.t0;
          if (v == null) continue;
          const unit = (m.unit || '').toLowerCase();
          const name = (m.field_name || '');
          const isPct = unit.includes('%') || name.includes('率') || name.includes('百分');
          const isNonNeg = nonNegKw.some(k => unit.includes(k.toLowerCase()) || name.includes(k));
          let bad = '';
          if (isPct && (v < 0 || v > 100)) bad = `百分比类应在 0–100，当前 ${v}`;
          else if (isNonNeg && v < 0) bad = `该类指标不应为负，当前 ${v}`;
          if (bad) {
            result.violations.push({
              field_code: m.field_code,
              violation_level: this._actionToLevel(g5.hit_action),
              rule_description: `[通用·物理合理性] ${m.field_name}：${bad}`,
              actual_value: v,
              limit_value: 0,
            });
          }
        }
      }

      // ── G4：物料平衡闭合（按图谱边 flow_quantity 核算各节点进出）──────────
      const g4 = rules.get('GLOBAL-MASS-BALANCE');
      if (g4) {
        try {
          const thr = (g4.upper_bound ?? 5) / 100;
          const edges = db.prepare(
            `SELECT from_node_id AS f, to_node_id AS t, flow_quantity AS q
             FROM cp_graph_edges WHERE flow_quantity IS NOT NULL`
          ).all() as Array<{ f: string; t: string; q: number | null }>;
          const inSum = new Map<string, number>(), outSum = new Map<string, number>();
          for (const e of edges) {
            if (e.q == null || !(e.q > 0)) continue;
            outSum.set(e.f, (outSum.get(e.f) ?? 0) + e.q);
            inSum.set(e.t, (inSum.get(e.t) ?? 0) + e.q);
          }
          const nodes = new Set<string>([...inSum.keys(), ...outSum.keys()]);
          for (const n of nodes) {
            const i = inSum.get(n) ?? 0, o = outSum.get(n) ?? 0;
            if (i <= 0 || o <= 0) continue; // 仅对既有进、又有出的中间节点核算
            const imbalance = Math.abs(i - o) / Math.max(i, o);
            if (imbalance > thr) {
              result.violations.push({
                field_code: 'node:' + n.slice(0, 8),
                violation_level: this._actionToLevel(g4.hit_action),
                rule_description: `[通用·物料平衡] 节点进出物料偏差 ${(imbalance * 100).toFixed(1)}%（进 ${i} / 出 ${o}，>${(thr * 100).toFixed(0)}%）`,
                actual_value: o,
                limit_value: i,
              });
            }
          }
        } catch { /* 无 flow_quantity 列/数据 → 跳过 */ }
      }

      // ── 燃爆裕度（平台安全网·阶段一）：按图谱边介质归一匹配燃爆属性库 ──────
      const gFlam = rules.get('GLOBAL-FLAMMABILITY-MARGIN');
      if (gFlam) {
        try {
          // 1) 载入可燃物质（hazard_class 含 flammable/both）及其别名
          const subs = db.prepare(
            `SELECT fluid, aliases_json, lel_vol_pct AS lel, uel_vol_pct AS uel,
                    autoignition_c AS autoign
             FROM substance_safety_props
             WHERE enabled = 1 AND (hazard_class LIKE '%flammable%' OR hazard_class = 'both')`
          ).all() as Array<{ fluid: string; aliases_json: string | null; lel: number | null; uel: number | null; autoign: number | null }>;

          if (subs.length > 0) {
            // 归一索引：别名/标准名（小写、去空白）→ 物质行
            const normKey = (s: string): string => s.toLowerCase().replace(/\s+/g, '');
            const aliasIndex = new Map<string, typeof subs[number]>();
            for (const s of subs) {
              aliasIndex.set(normKey(s.fluid), s);
              let aliases: string[] = [];
              try { const a = JSON.parse(s.aliases_json || '[]'); if (Array.isArray(a)) aliases = a; } catch { /* 损坏别名忽略 */ }
              for (const al of aliases) if (al) aliasIndex.set(normKey(String(al)), s);
            }
            // free-text medium → 物质：先整串命中，再子串包含命中（如"高压氢气"含"氢气"）。
            // Z1 ㊲：纯字母数字的别名（CO、H2…）必须按词边界命中——子串包含曾把「轻循环油 LCO」
            // 认成一氧化碳，于是 FCC 每次分析都报「再生器温度超过 CO 自燃点」。
            const matchMedium = (medium: string): typeof subs[number] | null => {
              const k = normKey(medium);
              if (!k) return null;
              if (aliasIndex.has(k)) return aliasIndex.get(k)!;
              for (const [ak, row] of aliasIndex) { if (ak.length >= 2 && mediumContainsAlias(k, ak)) return row; }
              return null;
            };

            // 2) 图谱边介质 → 命中的可燃物质集合（按 fluid 去重）。
            //    ⚠ 按「本任务图谱」隔离：仅取端点节点属于本任务工艺(process_code)的边，避免
            //    跨工艺误报（与 #18/#25/#38-A 多工艺隔离一致）。任务无 process_code → 无可定位
            //    子图，静默跳过（不误报）。
            let edges: Array<{ medium: string; from_node: string; to_node: string }> = [];
            if (taskProcCode) {
              edges = db.prepare(
                `SELECT DISTINCT e.medium AS medium, e.from_node AS from_node, e.to_node AS to_node
                 FROM cp_graph_edges e
                 JOIN cp_graph_nodes n ON (n.node_id = e.from_node OR n.node_id = e.to_node)
                 WHERE e.medium IS NOT NULL AND TRIM(e.medium) <> ''
                   AND n.process_code = ?`
              ).all(taskProcCode) as Array<{ medium: string; from_node: string; to_node: string }>;
            }
            const hitSubs = new Map<string, typeof subs[number]>();
            // Z1 ㊲：记下每种可燃物质流经的设备节点（边的两端），自燃点兜底只看这些设备上的温度测点
            const subNodes = new Map<string, Set<string>>();
            for (const e of edges) {
              const m = matchMedium(e.medium);
              if (!m) continue;
              hitSubs.set(m.fluid, m);
              const set = subNodes.get(m.fluid) ?? new Set<string>();
              set.add(e.from_node); set.add(e.to_node);
              subNodes.set(m.fluid, set);
            }
            // 测点 → 所在设备节点（图谱绑定）；燃烧设备本就在可燃物自燃点以上运行，不适用自燃点兜底
            const COMBUSTION_CLASSES = new Set(['regenerator', 'furnace', 'fired_heater', 'heater', 'incinerator', 'combustor', 'flare', 'boiler', 'thermal_oxidizer']);
            const fieldNodes = new Map<string, string[]>();
            const combustionNodes = new Set<string>();
            if (taskProcCode) {
              for (const row of db.prepare(
                `SELECT nm.field_code AS field_code, nm.node_id AS node_id
                   FROM cp_graph_node_metrics nm JOIN cp_graph_nodes n ON n.node_id = nm.node_id
                  WHERE n.process_code = ?`
              ).all(taskProcCode) as Array<{ field_code: string; node_id: string }>) {
                const list = fieldNodes.get(row.field_code) ?? [];
                list.push(row.node_id); fieldNodes.set(row.field_code, list);
              }
              for (const row of db.prepare(
                `SELECT node_id, equipment_class, node_type FROM cp_graph_nodes WHERE process_code = ?`
              ).all(taskProcCode) as Array<{ node_id: string; equipment_class: string | null; node_type: string | null }>) {
                if (COMBUSTION_CLASSES.has(String(row.equipment_class || '').toLowerCase())
                  || COMBUSTION_CLASSES.has(String(row.node_type || '').toLowerCase())) combustionNodes.add(row.node_id);
              }
            }

            if (hitSubs.size > 0) {
              const thr = (gFlam.upper_bound ?? 20) / 100; // 距 LEL/UEL 边界的相对裕度
              // 3) 任务侧氧含量 metric / 温度 metric 抽取
              const oxyMetrics = metrics.filter(m => {
                const name = m.field_name || '', unit = (m.unit || '').toLowerCase();
                const isOxy = name.includes('氧') || /\bo2\b/.test(unit) || unit.includes('oxygen') || name.toLowerCase().includes('o2');
                const isPctLike = unit.includes('%') || unit.includes('vol') || name.includes('含量') || name.includes('浓度');
                return isOxy && isPctLike;
              });
              const tempMetrics = metrics.filter(m => {
                const name = m.field_name || '', unit = (m.unit || '').toLowerCase();
                return unit.includes('℃') || unit.includes('°c') || unit === 'c' || name.includes('温度') || name.toLowerCase().includes('temp');
              });

              for (const sub of hitSubs.values()) {
                let warned = false;
                // (a) 有氧含量 + 该物质有 LEL/UEL → 落入区间或接近边界即预警
                if (sub.lel != null && sub.uel != null) {
                  for (const m of oxyMetrics) {
                    const v = m.actual_value ?? m.t0;
                    if (v == null) continue;
                    const inRange = v >= sub.lel && v <= sub.uel;
                    const nearLel = v < sub.lel && v >= sub.lel * (1 - thr);
                    const nearUel = v > sub.uel && v <= sub.uel * (1 + thr);
                    if (inRange || nearLel || nearUel) {
                      const why = inRange ? `落入爆炸区间 [${sub.lel}, ${sub.uel}] vol%`
                        : `接近爆炸${nearLel ? '下限' : '上限'}（裕度 < ${(thr * 100).toFixed(0)}%，界 ${nearLel ? sub.lel : sub.uel} vol%）`;
                      result.violations.push({
                        field_code: m.field_code,
                        violation_level: this._actionToLevel(gFlam.hit_action),
                        rule_description: `[平台·燃爆裕度] 可燃介质 ${sub.fluid} 环境下 ${m.field_name}=${v} ${why}`,
                        actual_value: v,
                        limit_value: sub.lel,
                      });
                      warned = true;
                    }
                  }
                }
                // (b) 无氧含量命中时兜底：可燃介质温度 ≥ 自燃点
                if (!warned && sub.autoign != null) {
                  const carrierNodes = subNodes.get(sub.fluid) ?? new Set<string>();
                  for (const m of tempMetrics) {
                    const v = m.actual_value ?? m.t0;
                    if (v == null) continue;
                    // Z1 ㊲：只看该介质流经设备上的测点；测点未绑定设备时无法定位，跳过（不误报）；燃烧设备不适用
                    const nodes = fieldNodes.get(m.field_code) ?? [];
                    if (!nodes.some(node => carrierNodes.has(node) && !combustionNodes.has(node))) continue;
                    if (v >= sub.autoign) {
                      result.violations.push({
                        field_code: m.field_code,
                        violation_level: this._actionToLevel(gFlam.hit_action),
                        rule_description: `[平台·燃爆裕度] 可燃介质 ${sub.fluid} 工况 ${m.field_name}=${v}℃ 已达/超过自燃点 ${sub.autoign}℃`,
                        actual_value: v,
                        limit_value: sub.autoign,
                      });
                    }
                  }
                }
              }
            }
          }
        } catch { /* 无表/无 medium 列/无匹配 → 静默跳过（与 G4 一致） */ }
      }

      // ── 能量平衡闭合（平台安全网·阶段二，与 G4 物料平衡对称）────────────────
      // 按图谱能量边(edge_type='energy' 的 flow_quantity)核算各节点进出能量流偏差。
      // 按本任务 process_code 隔离子图（与燃爆裕度一致）；无 process_code → 跳过（不误报）。
      const gEnergy = rules.get('GLOBAL-ENERGY-BALANCE');
      if (gEnergy && taskProcCode) {
        try {
          const thr = (gEnergy.upper_bound ?? 5) / 100;
          const edges = db.prepare(
            `SELECT DISTINCT e.edge_id AS id, e.from_node AS f, e.to_node AS t, e.flow_quantity AS q
             FROM cp_graph_edges e
             JOIN cp_graph_nodes n ON (n.node_id = e.from_node OR n.node_id = e.to_node)
             WHERE e.edge_type = 'energy' AND e.flow_quantity IS NOT NULL AND e.is_active = 1
               AND n.process_code = ?`
          ).all(taskProcCode) as Array<{ id: string; f: string; t: string; q: number | null }>;
          const inSum = new Map<string, number>(), outSum = new Map<string, number>();
          for (const e of edges) {
            if (e.q == null || !(e.q > 0)) continue;
            outSum.set(e.f, (outSum.get(e.f) ?? 0) + e.q);
            inSum.set(e.t, (inSum.get(e.t) ?? 0) + e.q);
          }
          const nodes = new Set<string>([...inSum.keys(), ...outSum.keys()]);
          for (const n of nodes) {
            const i = inSum.get(n) ?? 0, o = outSum.get(n) ?? 0;
            if (i <= 0 || o <= 0) continue; // 仅对既有进、又有出的中间节点核算
            const imbalance = Math.abs(i - o) / Math.max(i, o);
            if (imbalance > thr) {
              result.violations.push({
                field_code: 'node:' + n.slice(0, 8),
                violation_level: this._actionToLevel(gEnergy.hit_action),
                rule_description: `[通用·能量平衡] 节点进出能量流偏差 ${(imbalance * 100).toFixed(1)}%（进 ${i} / 出 ${o}，>${(thr * 100).toFixed(0)}%）`,
                actual_value: o,
                limit_value: i,
              });
            }
          }
        } catch { /* 无 energy 边/数据 → 跳过 */ }
      }

      // ── 变化率突变（平台安全网·阶段二，运行数据侧，复用时序导数）──────────────
      // 对每个参数计算相邻时间点(T₀ vs T-1)变化幅度占量程百分比，超阈值预警；
      // 是 GLOBAL-STEP-CHANGE（建议侧调整幅度）在真实运行数据侧的补充。
      const gRate = rules.get('GLOBAL-RATE-SPIKE');
      if (gRate) {
        const thr = (gRate.upper_bound ?? 30) / 100;
        for (const m of metrics) {
          if (m.t0 == null || m.t1 == null) continue;     // 时序不全 → 跳过
          if (m.smin == null || m.smax == null) continue; // 无量程基准 → 跳过
          const span = m.smax - m.smin;
          if (!(span > 0)) continue;
          const rate = Math.abs(m.t0 - m.t1) / span;
          if (rate > thr) {
            result.violations.push({
              field_code: m.field_code,
              violation_level: this._actionToLevel(gRate.hit_action),
              rule_description: `[通用·变化率突变] ${m.field_name} 相邻时间点变化 ${(rate * 100).toFixed(1)}%（T-1=${m.t1} → T₀=${m.t0}，>${(thr * 100).toFixed(0)}% 量程）`,
              actual_value: m.t0,
              limit_value: m.t1,
            });
          }
        }
      }

      if (result.violations.some(v => v.violation_level === 'HARD_VIOLATION')) result.passed = false;
      result.summary = result.violations.length === 0 ? '通用规则全部通过' : `通用规则 ${result.violations.length} 项违规`;
      if (record) this.saveRuleCheckLog(taskId, 'global', result);
    } catch {
      // 任何异常退化为通过，绝不阻断主管线
      return { passed: false, determinate: false, violations: [], summary: '通用规则评估异常，未形成通过结论' };
    }
    return result;
  }

  /** G1：单次调整幅度——建议值相对当前值的调整幅度是否超过量程百分比。 */
  private evaluateStepChange(taskId: number, recommendations: unknown[], taskFields: Set<string>): RuleCheckResult['violations'] {
    const out: RuleCheckResult['violations'] = [];
    const rules = this.loadGlobalRules();
    const g1 = rules.get('GLOBAL-STEP-CHANGE');
    if (!g1) return out;
    // H9：字段码与区间两端取自 H5 的 extractRecommendationTarget（扁平 + V2 嵌套 + FIELD_ALIAS 还原）。
    // 目标提取放在 try 之外：别名查询失败必须上抛，由调用方置 determinate=false（不得静默变成「G1 没跑」）。
    const items: Array<{ code: string; ends: number[] }> = [];
    for (const rec of recommendations) {
      const tg = this.extractRecommendationTarget(taskId, rec, taskFields);
      if (!tg || !tg.field_code) continue;
      // 带还原标记的条目数值不可信（脱敏空间 / 被夹过 / 还原失败），不参与幅度计算；H5 段已对它们计过 HARD/SOFT，不重复起违规。
      if (this.hasUntrustedValues(tg)) continue;
      const ends = [tg.lo, tg.hi].filter((v): v is number => v !== null);
      if (ends.length === 0) continue;
      items.push({ code: tg.field_code, ends });
    }
    // 不在此吞异常：查询失败必须抛给调用方（checkRestoredRecommendations 会置 determinate=false 并留痕），
    // 否则「G1 没能执行」会被当成「G1 没有违规」。
    {
      const db = getDatabase();
      const thr = (g1.upper_bound ?? 20) / 100;
      const level = this._actionToLevel(g1.hit_action);
      for (const it of items) {
        const row = db.prepare(`
          SELECT m.actual_value AS actual, m.setpoint_value AS sp, fd.safe_range_min AS smin, fd.safe_range_max AS smax, m.field_name AS fn
          FROM task_process_metric_values m
          LEFT JOIN field_dictionary fd ON fd.field_code = m.field_code
          WHERE m.task_id = ? AND m.field_code = ? LIMIT 1
        `).get(taskId, it.code) as { actual: number | null; sp: number | null; smin: number | null; smax: number | null; fn: string | null } | undefined;
        if (!row) continue;
        const current = row.actual ?? row.sp;
        if (current == null || row.smin == null || row.smax == null) continue;
        const span = row.smax - row.smin;
        if (!(span > 0)) continue;
        // 区间建议取保守口径：两端各算相对当前值的幅度，取较大者（只看一端会放过「一端合规、另一端大跳」的区间）；单端建议用那一端。
        let target = it.ends[0];
        for (const v of it.ends) if (Math.abs(v - current) > Math.abs(target - current)) target = v;
        const step = Math.abs(target - current) / span;
        if (step > thr) {
          out.push({
            field_code: it.code,
            violation_level: level,
            rule_description: `[通用·单次调整幅度] ${row.fn || it.code} 建议调整幅度 ${(step * 100).toFixed(1)}%（${current}→${target}，>${(thr * 100).toFixed(0)}% 量程，须安全确认）`,
            actual_value: target,
            limit_value: current,
          });
        }
      }
    }
    return out;
  }

  /** V6.8 H18：结构化约束违规的人话说明（指名规则；不含字段编码）。 */
  private describeStructuredViolation(
    ruleName: string,
    binding: Parameters<typeof describeBinding>[0],
    v: BindingViolation,
    current: Record<string, number>,
    fieldNames: Map<string, string>,
    hard: boolean,
  ): string {
    const label = (code: string): string => fieldNames.get(code) ?? '某参数';
    const rule = hard ? `违反约束规则「${ruleName}」` : `超出约束规则「${ruleName}」的提示范围`;
    switch (v.kind) {
      case 'FORBIDDEN_PRESENT': return `${label(v.field_code)} 建议值${rule}：该参数禁止调整，建议里却对它给出了调整`;
      case 'STEP_EXCEEDED': return `${label(v.field_code)} 建议区间端点(${v.value})相对当前值(${current[v.field_code]})的调整${rule}：单次调整不得超过 ${v.limit}`;
      case 'AGGREGATE_BELOW': return `${rule}（${describeBinding(binding, code => fieldNames.get(code) ?? null)}）：按建议计算，结果可能低至 ${v.value}，低于下限 ${v.limit}`;
      case 'AGGREGATE_ABOVE': return `${rule}（${describeBinding(binding, code => fieldNames.get(code) ?? null)}）：按建议计算，结果可能高达 ${v.value}，高于上限 ${v.limit}`;
      default: return `${rule}（${describeBinding(binding, code => fieldNames.get(code) ?? null)}）：按建议计算，偏差最大可达 ${v.value}，超过上限 ${v.limit}`;
    }
  }

  /** H9：还原标记表明区间数值不可信（还原失败 / 留在脱敏空间 / 被物理边界夹过）。G1 与表达式中点都不得用这些数值。 */
  private hasUntrustedValues(tg: { restorationFailed: boolean; valuesNotRestored: boolean; physicalOverflowClamped: boolean }): boolean {
    return tg.restorationFailed || tg.valuesNotRestored || tg.physicalOverflowClamped;
  }

  /**
   * H5：「任务字段集」的权威口径——本任务四张值表的字段键并集：
   *   过程值 task_process_metric_values.field_code、原料 task_raw_material_metric_values.field_code、
   *   产品结果 task_product_result_values.field_code、中间产物 task_stage_result_values.result_code
   *   （四张表键列名不同，见工程契约 §三.5）。不要求 is_external_send=1、不要求字典有行——
   *   「字段属于本任务」与「该字段配置了可外发的安全范围」是两件事：
   *     字段在此集合内但没有约束（loadConstraints 取不到）→ 放行；
   *     字段不在此集合内 → 任务外字段，第二道规则 fail-closed。
   * 查询失败直接抛出（调用方按"第二道规则执行失败"处理，阻断落库），不吞。
   */
  private loadTaskFieldCodes(taskId: number): Set<string> {
    const db = getDatabase();
    const rows = db.prepare(`
      SELECT field_code AS code FROM task_process_metric_values WHERE task_id = ?
      UNION SELECT field_code FROM task_raw_material_metric_values WHERE task_id = ?
      UNION SELECT field_code FROM task_product_result_values WHERE task_id = ?
      UNION SELECT result_code FROM task_stage_result_values WHERE task_id = ?
    `).all(taskId, taskId, taskId, taskId) as Array<{ code: string | null }>;
    const out = new Set<string>();
    for (const r of rows) if (r.code) out.add(r.code);
    return out;
  }

  /**
   * H5：把一条建议规整成「字段 + 区间两端」。同时接受两种形态：
   *   - 扁平：{ field_code, suggested_range_min, suggested_range_max }（IPC rule:checkRestored、离线导入）
   *   - V2 嵌套：{ suggestion_five_part: { action: { action_target_type, action_target_code }, magnitude: {…} } }
   *     （在线链 desensitizationPipeline.restore 交给本函数的真实形态；此前只认扁平，嵌套建议的字段码
   *     取不到而被整条跳过，第二道规则在在线链上实际不生效）。
   * 返回 null = 没有可核对的字段目标：无目标码；或嵌套建议的目标类型是 area/stage/unit（其代码不是字段码）。
   * 嵌套建议里的脱敏别名（FIELD_ALIAS）按本任务映射还原成真实字段码后再比对。
   */
  private extractRecommendationTarget(
    taskId: number,
    rec: unknown,
    taskFields: Set<string>,
  ): { field_code: string; lo: number | null; hi: number | null; invalidEnds: Array<'lower' | 'upper'>; firstFinite: number | null;
    restorationFailed: boolean; valuesNotRestored: boolean; physicalOverflowClamped: boolean } | null {
    if (!rec || typeof rec !== 'object') return null;
    const r = rec as Record<string, unknown>;
    const fp = (r.suggestion_five_part && typeof r.suggestion_five_part === 'object') ? r.suggestion_five_part as Record<string, unknown> : null;
    const action = fp && fp.action && typeof fp.action === 'object' ? fp.action as Record<string, unknown> : null;
    const magnitude = fp && fp.magnitude && typeof fp.magnitude === 'object' ? fp.magnitude as Record<string, unknown> : null;

    // pipeline 在还原条目上打的标记（V2 嵌套与扁平条目都读条目顶层）。
    const restorationFailed = r.restoration_failed === true;
    const valuesNotRestored = r._values_not_restored === true;
    const physicalOverflowClamped = r._physical_overflow_clamped === true;
    let code = typeof r.field_code === 'string' && r.field_code ? r.field_code : '';
    let rawLo: unknown = r.suggested_range_min;
    let rawHi: unknown = r.suggested_range_max;
    if (!code && action) {
      const targetType = typeof action.action_target_type === 'string' ? action.action_target_type.toLowerCase() : '';
      if (targetType === 'area' || targetType === 'stage' || targetType === 'unit') return null;
      code = typeof action.action_target_code === 'string' ? action.action_target_code : '';
      if (rawLo === undefined) rawLo = magnitude ? magnitude.suggested_range_min : undefined;
      if (rawHi === undefined) rawHi = magnitude ? magnitude.suggested_range_max : undefined;
      if (code && !taskFields.has(code)) {
        const alias = getDatabase().prepare(
          "SELECT original_field_code AS c FROM task_field_mappings WHERE task_id = ? AND strategy_type = 'FIELD_ALIAS' AND desensitized_value = ? ORDER BY id DESC LIMIT 1"
        ).get(taskId, code) as { c: string | null } | undefined;
        if (alias && alias.c) code = alias.c;
      }
    }
    if (!code && !restorationFailed) return null;

    const invalidEnds: Array<'lower' | 'upper'> = [];
    const norm = (v: unknown, end: 'lower' | 'upper'): number | null => {
      if (v === undefined || v === null) return null; // 这一端没给（含 C 类脱敏屏蔽后的 null）
      if (typeof v === 'number' && Number.isFinite(v)) return v;
      invalidEnds.push(end);
      return null;
    };
    const lo = norm(rawLo, 'lower');
    const hi = norm(rawHi, 'upper');
    if (lo === null && hi === null && invalidEnds.length === 0 && !restorationFailed) return null; // 没有任何数值端点：无物可核
    return { field_code: code, lo, hi, invalidEnds, firstFinite: hi ?? lo, restorationFailed, valuesNotRestored, physicalOverflowClamped };
  }

  /** H5：违规时报告**被越过的那一个限值**（硬/软口径与 checkHard/SoftConstraints 一致），不再 `max ?? min` 只给一端。 */
  private crossedLimit(value: number, rule: ConstraintRule, soft: boolean): number {
    if (rule.safe_range_min !== null && value < rule.safe_range_min) return rule.safe_range_min;
    if (rule.safe_range_max !== null && value > rule.safe_range_max) return rule.safe_range_max;
    if (soft) {
      const margin = this.getSoftConstraintMargin();
      if (rule.safe_range_max !== null && value > rule.safe_range_max * (1 - margin)) return rule.safe_range_max * (1 - margin);
      if (rule.safe_range_min !== null && value < rule.safe_range_min * (1 + margin)) return rule.safe_range_min * (1 + margin);
    }
    return rule.safe_range_max ?? rule.safe_range_min ?? 0;
  }

  private loadConstraints(taskId: number): ConstraintRule[] {
    const db = getDatabase();
    // E-1 修复：四层表 process_metric_definitions 已在 Phase 5 永久删除，
    // 移除对其的 LEFT JOIN（死代码哑雷）。安全区间唯一来源为 field_dictionary。
    const rows = db.prepare(`
      SELECT DISTINCT
        tpmv.field_code AS field_code,
        fd.field_name              AS field_name,
        fd.safe_range_min          AS safe_range_min,
        fd.safe_range_max          AS safe_range_max,
        COALESCE(fd.constraint_type, 'soft') AS constraint_type
      FROM task_process_metric_values tpmv
      INNER JOIN field_dictionary fd ON fd.field_code = tpmv.field_code
      WHERE tpmv.task_id = ?
        AND tpmv.is_external_send = 1
    `).all(taskId) as ConstraintRule[];
    return rows;
  }

  private checkHardConstraints(value: number, rule: ConstraintRule): 'HARD_VIOLATION' | 'PASS' {
    if (rule.safe_range_min !== null && value < rule.safe_range_min) return 'HARD_VIOLATION';
    if (rule.safe_range_max !== null && value > rule.safe_range_max) return 'HARD_VIOLATION';
    return 'PASS';
  }

  private checkSoftConstraints(value: number, rule: ConstraintRule): 'SOFT_WARNING' | 'PASS' {
    if (rule.safe_range_min !== null && value < rule.safe_range_min) return 'SOFT_WARNING';
    if (rule.safe_range_max !== null && value > rule.safe_range_max) return 'SOFT_WARNING';
    // 中优先级3.4：margin 从 settings 读取，无配置时回退到 0.08
    const margin = this.getSoftConstraintMargin();
    if (rule.safe_range_max !== null && value > rule.safe_range_max * (1 - margin)) return 'SOFT_WARNING';
    if (rule.safe_range_min !== null && value < rule.safe_range_min * (1 + margin)) return 'SOFT_WARNING';
    return 'PASS';
  }

  /** 中优先级3.4：软约束阈值可配置，避免硬编码 */
  private getSoftConstraintMargin(): number {
    try {
      const { settingsRepository } = require('../repositories/settings-repository');
      const value = settingsRepository.getSetting?.('rule_engine_soft_margin');
      if (value) {
        const parsed = parseFloat(value);
        if (!isNaN(parsed) && parsed >= 0 && parsed <= 0.5) return parsed;
      }
    } catch {}
    return 0.08; // 默认值
  }

  private saveRuleCheckLog(taskId: number, stage: string, result: RuleCheckResult): void {
    const db = getDatabase();
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO rule_check_logs (task_id, check_stage, passed, determinate, summary, violations_json, checked_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(taskId, stage, result.passed ? 1 : 0, result.determinate ? 1 : 0, result.summary, JSON.stringify(result.violations), now);
  }
}

export const ruleEngineService = new RuleEngineService();
