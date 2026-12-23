import { getDatabase } from '../main/database';
import { deriveCurrentGraphBalance } from './graph-balance-inputs';
import { GRAPH_MASS_FLOW_DIMENSION } from './graph-balance-derivation';
import { industrialQuantityService } from './industrial-quantity-service';
import { DimensionError, DIM_TEMPERATURE } from './industrial-quantity';
import { MAPPING_CONFIDENCE_FLOOR } from '../shared/types/industrial-semantics';
import { RuleCheckResult } from '../shared/types';
import { expressionRuleService } from './expression-rule-service';
// E1/T1-1：规则引擎只需要任务实测值，与经济核算无关；此前经 economic-calc-service
// 取值属假依赖，已切到中性的 task-field-values。
import { readTaskNumericValues } from './task-field-values';
import { isScaleupDeductionTask } from '../shared/scaleup-deduction-exclusion';
// H17：第二道规则与约束编译器共用同一套作用域解析与分类（classifyScopedRule），不另写一份。
import { classifyScopedRule, readScopedRuleContext, type ScopedRuleClass } from './constraint-compiler-service';
// H18：结构化绑定（禁调 / 聚合量上下限 / 偏差限）的判定与编译器 evaluateCandidate 共用同一实现。
import { describeBinding, type ProposedRange, type BindingViolation } from './constraint-rule-binding';
import { evaluateBindingInUnits, readTaskSourceUnits } from './constraint-binding-units';

/** H17：已分类的约束规则（人话名 + 分类结果）。 */
interface ScopedRuleItem { name: string; cls: Exclude<ScopedRuleClass, { kind: 'skip' }> }

interface ConstraintRule {
  field_code: string;
  field_name: string;
  safe_range_min: number | null;
  safe_range_max: number | null;
  constraint_type: string;
  predisclosed: number;
  unit: string | null; // policy declaration, not evidence for a task observation or a recommendation
}

type MassClosureStatus = 'not_applicable' | 'undetermined' | 'passed' | 'violated' | 'read_failed';
type MassClosureCheck = { status:MassClosureStatus; evaluated:number; incomplete:boolean; worst_pct:number|null };
type GlobalCheckResult = RuleCheckResult & { mass_balance?:MassClosureCheck };
type MassSample = {field_code:string;actual_value:number|null;unit:string|null;sampled_at:string|null};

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
    if (!mlPrediction || !mlPrediction.predictions?.length) {
      result.passed = false;
      result.determinate = false;
      result.summary = '无ML预测数据，跳过第一道规则拦截';
      if (record) this.saveRuleCheckLog(taskId, 'first', result);
      return result;
    }
    const unchecked=new Set<string>();
    for (const pred of mlPrediction.predictions) {
      const rule = constraints.find(c => c.field_code === pred.field_code);
      if (!rule || (rule.safe_range_min===null && rule.safe_range_max===null) || !Number.isFinite(pred.predicted_value)) {
        unchecked.add(pred.field_code);
        if(rule?.constraint_type==='hard' && (rule.safe_range_min!==null||rule.safe_range_max!==null) && !Number.isFinite(pred.predicted_value)) {
          result.passed=false; result.determinate=false;
        }
        continue;
      }
      if (rule.constraint_type === 'hard') {
        const level = this.checkHardConstraints(pred.predicted_value, rule);
        if (level !== 'PASS') {
          result.passed = false;
          violations.push({
            field_code: pred.field_code,
            violation_level: level,
            rule_description: `${rule.field_name}(${rule.field_code}) 硬约束: [${rule.safe_range_min ?? '-∞'}, ${rule.safe_range_max ?? '+∞'}]`,
            actual_value: pred.predicted_value,
            limit_value: this.crossedLimit(pred.predicted_value,rule,false),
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
            limit_value: this.crossedLimit(pred.predicted_value,rule,true),
          });
        }
      }
    }
    // E1 规则引擎 2.0：表达式（跨字段）约束——上下文 = 任务当前数值，叠加预测值（预测覆盖同名字段）。
    let exprWarnings: string[] = [];
    try {
      const valuesMap=readTaskNumericValues(taskId),unprovenFields=new Set<string>();
      for(const pred of mlPrediction.predictions){
        if(typeof pred.predicted_value==='number' && Number.isFinite(pred.predicted_value)){
          valuesMap[pred.field_code]=pred.predicted_value;
        }else{
          // Explicit but invalid predicted value cannot borrow yesterday's valid observation as its replacement.
          delete valuesMap[pred.field_code];unprovenFields.add(pred.field_code);
        }
      }
      exprWarnings=this.foldExpressionRules(taskId,valuesMap,violations,result,undefined,{unprovenFields});
    } catch (exprErr) {
      // GX-10：表达式（跨字段）约束整体评估异常此前被静默吞掉——其中可能含用户显式配置的
      //   hard 安全约束。改为 determinate=false + loud 提示，落入 rule_check_logs 且对消费方可见，
      //   不再"静默通过"。（沿用原设计不硬中断主管线，避免瞬时 DB 抖动 brick 分析。）
      result.determinate = false;
      result.passed = false;
      exprWarnings.push(`表达式规则评估异常，无法确认跨字段 hard 约束是否满足：${(exprErr as Error).message}`);
    }

    result.violations = violations;
    result.summary = !result.determinate ? '未形成通过结论' : violations.length === 0 ? '全部通过' : `${violations.length}项违规`;
    if (unchecked.size){result.summary=(!result.determinate?'未形成通过结论':violations.length?'发现规则命中':'已校核部分未发现违规')+` | ${unchecked.size} 个预测字段缺少有效数值边界或预测，未作区间判定`;}
    if (exprWarnings.length) {
      if(result.summary==='全部通过')result.summary='已校核部分未发现违规';
      result.summary += ` | ${exprWarnings.join('；')}`;
    }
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
    const { taskFields, foreignFields } = this.loadTaskFieldCodes(taskId);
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
    const uncheckedTargetFields=new Set<string>();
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
          actual_value: null,
          limit_value: null,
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
            actual_value: null,
            limit_value: null,
            range_end: 'point',
          });
        }
        continue; // 无目标字段（或目标是区域/阶段/装置，不是字段）：没有可核对的字段安全范围
      }
      const { field_code: fieldCode, lo, hi } = target;
      const rule = constraints.find(c => c.field_code === fieldCode);
      if (taskFields.has(fieldCode) && !foreignFields.has(fieldCode) && (!rule || (rule.safe_range_min === null && rule.safe_range_max === null))) {
        uncheckedTargetFields.add(fieldCode);
      }

      // H5 复核（R29）：还原条目带的三个标记决定数值能不能当真，先于一切数值比较处理。
      // 还原失败：数值语义不明，fail-closed——即使字段码碰巧在任务字段集内也拦。
      if (target.restorationFailed) {
        result.passed = false;
        violations.push({
          field_code: fieldCode || '(未知字段)',
          violation_level: 'HARD_VIOLATION',
          rule_description: `${rule ? rule.field_name : (fieldCode || '建议')} 还原失败，无法核对安全范围，已按硬违规拦截`,
          actual_value: target.firstFinite,
          limit_value: null,
          range_end: 'unverifiable',
        });
        continue;
      }

      // 字典明确归属其他工艺时，即使任务快照还保留原键，也不能按“本任务无边界”放行。
      if (foreignFields.has(fieldCode) || (!rule && !taskFields.has(fieldCode))) {
        result.passed = false;
        violations.push({
          field_code: fieldCode,
          violation_level: 'HARD_VIOLATION',
          rule_description: foreignFields.has(fieldCode)
            ? `建议的字段 ${fieldCode} 已归属其他工艺，无法核对本任务的安全范围，已按硬违规拦截`
            : `建议了本任务数据中不存在的字段 ${fieldCode}，无法核对其安全范围，已按硬违规拦截`,
          actual_value: target.firstFinite,
          limit_value: null,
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
          actual_value: target.firstFinite,
          limit_value: null,
          range_end: 'point',
          ...(rule?.predisclosed ? { was_predisclosed: true } : {}),
        });
      }

      if (extrapolation && extrapolation.extrapolation_exceeded === 1 && !target.restorationFailed) {
        violations.push({
          field_code: fieldCode,
          violation_level: 'SOFT_WARNING',
          rule_description: `放大倍数约 ${Math.round(extrapolation.scale_ratio * 100) / 100} 倍，超出可信外推范围：${rule ? rule.field_name : fieldCode} 的建议范围只作中试验证的起点，不是可直接采用的设定值`,
          actual_value: extrapolation.scale_ratio,
          limit_value: null,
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
            actual_value: target.firstFinite,
            limit_value: null,
            range_end: 'unrestored',
            ...(rule.predisclosed ? {was_predisclosed:true} : {}),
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
          actual_value: atLimit ?? target.firstFinite,
          limit_value: atLimit,
          range_end: 'clamped',
          ...(rule?.predisclosed ? { was_predisclosed: true } : {}),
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
          actual_value: null,
          limit_value: null,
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
          ...(rule?.predisclosed ? { was_predisclosed: true } : {}),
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
            actual_value: target.firstFinite,
            limit_value: null,
          });
          return;
        }
        if (item.cls.kind !== 'bounded' || (lo === null && hi === null)) return;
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
            ...(ruleHard && rule?.predisclosed ? { was_predisclosed: true } : {}),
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
              ...(target.unit && target.unit===rule.unit ? {unit:target.unit} : {}),
              range_end: end,
              ...(rule.predisclosed ? {was_predisclosed:true} : {}),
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
              ...(target.unit && target.unit===rule.unit ? {unit:target.unit} : {}),
              range_end: end,
              ...(rule.predisclosed ? {was_predisclosed:true} : {}),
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
        const proposed: Record<string, ProposedRange> = Object.create(null);
        const proposedUnits:Record<string,string|null>=Object.create(null);
        for (const rec of restoredResult.recommendations) {
          const tg = this.extractRecommendationTarget(taskId, rec, taskFields);
          if (!tg?.field_code) continue;
          const code=tg.field_code,entry=proposed[code]??={lo:null,hi:null};
          if(!Object.prototype.hasOwnProperty.call(proposedUnits,code))proposedUnits[code]=tg.unit;
          else if(proposedUnits[code]!==tg.unit){
            // Raw endpoints from distinct coordinate systems cannot be merged then converted.
            proposedUnits[code]=null;entry.magnitude_unknown=true;
          }
          if (this.hasUntrustedValues(tg) || tg.invalidEnds.length || (tg.lo===null && tg.hi===null)) {
            entry.magnitude_unknown=true; continue;
          }
          const lo=tg.lo ?? tg.hi!, hi=tg.hi ?? tg.lo!;
          entry.lo=entry.lo===null ? lo : Math.min(entry.lo,lo);
          entry.hi=entry.hi===null ? hi : Math.max(entry.hi,hi);
        }
        const nativeUnits:Record<string,string|null>=Object.create(null);
        for(const rule of constraints)nativeUnits[rule.field_code]=rule.unit;
        let observations:{current:Record<string,number>;currentUnits:Record<string,string|null>}|null=null;
        const strictFirst=(idx:number)=>{const cls=scoped.items[idx].cls;
          return cls.kind==='structured'&&cls.binding.form==='forbidden'&&cls.binding.max_change===null?0:1;};
        for (const index of structuredIndexes.sort((a,b)=>strictFirst(a)-strictFirst(b))) {
          const item = scoped.items[index];
          if (item.cls.kind !== 'structured') continue;
          if(!item.cls.fields.some(code=>Object.prototype.hasOwnProperty.call(proposed,code)))continue;
          const strict=strictFirst(index)===0;
          if(!strict&&!observations)observations={current:readTaskNumericValues(taskId),currentUnits:readTaskSourceUnits(taskId,getDatabase())};
          const current=strict ? {} : observations!.current, currentUnits=strict ? {} : observations!.currentUnits;
          const outcome=evaluateBindingInUnits(item.cls.binding,{current,proposed},{currentUnits,proposedUnits,nativeUnits},getDatabase());
          if (outcome.state === 'not_applicable') continue;
          if (outcome.state === 'undetermined') {
            structuredUnresolved.add(index);
            if (item.cls.hard) {result.passed=false;result.determinate=false;}
            const first = outcome.missing[0];
            violations.push({
              field_code: first ?? item.cls.fields[0] ?? '',
              violation_level: item.cls.hard ? 'HARD_VIOLATION' : 'SOFT_WARNING',
              rule_description: `约束规则「${item.name}」缺少 ${outcome.missing.map(code => scoped.fieldNames.get(code) ?? '某参数').join('、')} 的可信建议幅度、实测值或来源单位，无法自动校核，需人工确认`,
              actual_value: null,
              limit_value: null,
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
              rule_description: this.describeStructuredViolation(item.name, item.cls.binding, v, v.baseline_value, scoped.fieldNames, item.cls.hard),
              // STEP_EXCEEDED retains the endpoint for human context, but the displayed evidence
              // must compare an absolute change in the rule's unit to the permitted absolute change.
              actual_value: v.kind==='STEP_EXCEEDED'
                ? (typeof v.observed_change==='number' && Number.isFinite(v.observed_change) ? Math.abs(v.observed_change) : null)
                : v.value,
              limit_value: v.limit,
              ...(v.kind==='STEP_EXCEEDED' && Number.isFinite(v.observed_change) ? {unit:nativeUnits[v.field_code]||currentUnits[v.field_code]}
                : item.cls.binding.form!=='forbidden' && item.cls.binding.unit ? {unit:item.cls.binding.unit} : {}),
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

    // 部分阶段只面向区间：点值、可证明的整段、反例、证据不足分别处理，绝不把中点充当整段。
    const exprCoverage = scaleup ? { evaluated: 0, unresolved: 0 } : undefined;
    let exprWarnings: string[] = [];
    try {
      const valuesMap = readTaskNumericValues(taskId);
      const unprovenFields=new Set<string>(),ranges=new Map<string,{lo:number;hi:number}>();
      for (const rec of restoredResult.recommendations) {
        const tg=this.extractRecommendationTarget(taskId,rec,taskFields);
        if(!tg?.field_code)continue;
        if(this.hasUntrustedValues(tg)||tg.invalidEnds.length||tg.lo===null||tg.hi===null||tg.lo>tg.hi){
          unprovenFields.add(tg.field_code);continue;
        }
        const prev=ranges.get(tg.field_code);
        ranges.set(tg.field_code,{lo:prev?Math.min(prev.lo,tg.lo):tg.lo,hi:prev?Math.max(prev.hi,tg.hi):tg.hi});
      }
      for(const [code,box] of ranges)if(box.lo===box.hi){valuesMap[code]=box.lo;ranges.delete(code);}
      exprWarnings=this.foldExpressionRules(taskId,valuesMap,violations,result,exprCoverage,{ranges,unprovenFields});
    } catch (exprErr) {
      // GX-10：同第一道——表达式约束整体评估异常不再静默通过。
      result.determinate = false;
      result.passed = false;
      exprWarnings.push(`表达式规则评估异常，无法确认跨字段 hard 约束是否满足：${(exprErr as Error).message}`);
    }

    result.violations = violations;
    result.summary = !result.determinate ? '未形成通过结论' : violations.length === 0 ? '全部通过' : `${violations.length}项违规`;
    const _secondWarnings = metaEvalErrors.concat(exprWarnings, scopedWarnings);
    if(uncheckedTargetFields.size){
      if(result.determinate&&!violations.length)result.summary='已校核部分未发现违规';
      _secondWarnings.push(`${uncheckedTargetFields.size} 个任务内目标无可用字段边界，未作区间判定`);
    }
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
    if (_secondWarnings.length) {
      if(result.summary==='全部通过' && (unresolvedCount||exprWarnings.length))result.summary='已校核部分未发现违规';
      result.summary += ` | ${_secondWarnings.join('；')}`;
    }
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
    options?:Parameters<typeof expressionRuleService.checkExpressionRules>[2],
  ): string[] {
    const db = getDatabase();
    const row = db.prepare('SELECT process_code FROM analysis_tasks WHERE id = ?').get(taskId) as { process_code: string | null } | undefined;
    const processCode = row?.process_code ?? null;
    const exprRes=expressionRuleService.checkExpressionRules(valuesMap,processCode,options);
    for(const u of exprRes.unresolved){
      // Scale-up has an explicit existing policy: missing baseline is disclosed, not substituted and not a proved pass.
      if(u.severity==='hard' && !(coverage && u.missingBaseline)){
        result.passed=false;result.determinate=false;
        violations.push({field_code:u.fields[0]??'expression',violation_level:'HARD_VIOLATION',
          rule_description:`硬表达式规则「${u.rule_name}」未判定：${u.reason}`,rule_description_en:'Hard expression rule could not be verified.',
          actual_value:null,limit_value:null});
      }
    }
    if (coverage) { coverage.evaluated = exprRes.evaluated; coverage.unresolved = exprRes.skipped; }
    for (const ev of exprRes.violations) {
      const snap = Object.entries(ev.field_values).map(([k, v]) => `${k}=${v}`).join('、');
      violations.push({
        field_code: ev.fields[0] ?? 'expression',
        violation_level: ev.violation_level,
        rule_description: `[表达式约束] ${ev.rule_name}：${ev.description}${snap ? `（实际：${snap}）` : ''}`,
        rule_description_en: `[Expression constraint] ${ev.rule_name}: ${ev.description_en}${snap ? ` (actual: ${snap.replace(/、/g, ', ')})` : ''}`,
        actual_value: null,
        limit_value: null,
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
    const db = getDatabase();
    const rows = db.prepare(
        `SELECT rule_code, rule_name, upper_bound, hit_action FROM constraint_rules
         WHERE target_scope_type = 'global' AND enabled = 1`
      ).all() as Array<{ rule_code: string; rule_name: string; upper_bound: number | null; hit_action: string }>;
    for (const r of rows) map.set(r.rule_code, { rule_name: r.rule_name, upper_bound: r.upper_bound, hit_action: r.hit_action });
    return map;
  }

  private _actionToLevel(action: string): 'HARD_VIOLATION' | 'SOFT_WARNING' {
    return action === 'block' ? 'HARD_VIOLATION' : 'SOFT_WARNING';
  }

  /**
   * 评估输入数据 + 图谱层面的通用元规则（G2 偏差 / G3 持续越限 / G4 物料平衡 / G5 物理合理性）。
   * G1（单次调整幅度）依赖建议值，在 checkRestoredRecommendations 第二道拦截中评估。
   */
  evaluateGlobalConstraints(taskId: number, record = true): GlobalCheckResult {
    const result: GlobalCheckResult = { passed: true, determinate: true, violations: [], summary: '' };
    try {
      const rules = this.loadGlobalRules();
      if (rules.size === 0) { result.summary = '无启用的全局规则'; return result; }
      const db = getDatabase();
      const metrics = db.prepare(`
        SELECT m.field_code AS field_code, m.field_name AS field_name,
               m.setpoint_value AS setpoint_value, m.actual_value AS actual_value,
               m.current_value AS t0, m.value_t_minus_1 AS t1, m.value_t_minus_2 AS t2,
               m.unit AS unit, m.sampled_at AS sampled_at,
               fd.safe_range_min AS smin, fd.safe_range_max AS smax, fd.quantity_kind AS quantity_kind
        FROM task_process_metric_values m
        LEFT JOIN field_dictionary fd ON fd.field_code = m.field_code
        WHERE m.task_id = ?
      `).all(taskId) as Array<{
        field_code: string; field_name: string;
        setpoint_value: number | null; actual_value: number | null;
        t0: number | null; t1: number | null; t2: number | null;
        quantity_kind:string|null; unit: string | null; sampled_at: string | null; smin: number | null; smax: number | null;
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
              actual_value: dev * 100,
              limit_value: thr * 100, unit:'%',
            });
          }
        }
      }

      const partialNotes:string[]=[];
      // ── G3：持续越限升级（T-2/T-1/T0 连续越限）──────────────────────────
      const g3 = rules.get('GLOBAL-SUSTAINED-VIOLATION');
      if (g3) {
        const need = Math.max(2, Math.round(g3.upper_bound ?? 3));
        for (const m of metrics) {
          if (m.smin == null && m.smax == null) continue;
          const series = [m.t0, m.t1, m.t2].slice(0, need);
          if(series.length!==need || series.some(v=>v==null||!Number.isFinite(v))){
            if(!partialNotes.includes('持续越限：时序证据不足，未判定'))partialNotes.push('持续越限：时序证据不足，未判定');
            if(g3.hit_action==='block'){result.passed=false;result.determinate=false;}continue;
          }
          const allOut = series.every(v =>
            (m.smin != null && (v as number) < m.smin) || (m.smax != null && (v as number) > m.smax));
          if (allOut) {
            result.violations.push({
              field_code: m.field_code,
              violation_level: this._actionToLevel(g3.hit_action),
              rule_description: `[通用·持续越限] ${m.field_name} 连续 ${need} 个时间点均超出安全区间 [${m.smin ?? '-∞'}, ${m.smax ?? '+∞'}]`,
              actual_value: m.t0 as number,
              limit_value: m.smin!==null && (m.t0 as number)<m.smin ? m.smin : m.smax,
            });
          }
        }
      }

      // ── G5：物理合理性（百分比 0-100；浓度/密度/流量/质量 非负）──────────
      const g5 = rules.get('GLOBAL-PHYSICAL-SANITY');
      if (g5) {
        const nonnegativeKinds=new Set(['DENSITY','MASS','VOLUME','COMPOSITION','COUNT']);
        for (const m of metrics) {
          const v = m.actual_value ?? m.t0;
          if (v == null) continue;
          const unit = (m.unit || '').toLowerCase();
          const isPct=/^(?:%|vol%|wt%|mol%|%(?:vol|wt|mol))$/.test(unit.trim());
          const isNonNeg=nonnegativeKinds.has(m.quantity_kind??'');
          let bad = '';
          if (isPct && (v < 0 || v > 100)) bad = `百分比类应在 0–100，当前 ${v}`;
          else if (isNonNeg && v < 0) bad = `该类指标不应为负，当前 ${v}`;
          if (bad) {
            result.violations.push({
              field_code: m.field_code,
              violation_level: this._actionToLevel(g5.hit_action),
              rule_description: `[通用·物理合理性] ${m.field_name}：${bad}`,
              actual_value: v,
              limit_value: isPct && v>100 ? 100 : 0,
              ...(isPct && m.unit ? {unit:m.unit} : {}),
            });
          }
        }
      }

      // G4 is a deterministic screening check, not WLS. Static diagram quantities never stand in for task observations.
      const g4 = rules.get('GLOBAL-MASS-BALANCE');
      let g4Summary='';
      if (g4) {
        const limit=g4.upper_bound ?? 5;
        const outcome=this.taskMassClosure(db,taskProcCode,metrics,limit);
        result.mass_balance=outcome;
        if(outcome.status==='violated') result.violations.push({
          field_code:'GLOBAL-MASS-BALANCE',violation_level:this._actionToLevel(g4.hit_action),
          rule_description:`[通用·物料平衡] 本任务同口径质量流量的最大进出偏差为 ${outcome.worst_pct!.toFixed(1)}%，超过 ${limit}%`,
          rule_description_en:`[Material balance] Maximum task flow imbalance ${outcome.worst_pct!.toFixed(1)}% exceeds ${limit}%.`,
          actual_value:outcome.worst_pct,limit_value:limit,unit:'%',
        });
        if(outcome.incomplete && g4.hit_action==='block'){result.passed=false;result.determinate=false;}
        const stateText={not_applicable:'不适用（无本任务可校核的内部物料节点）',undetermined:'未判定（缺少同一时刻、同口径的完整实测值或有效规则配置）',
          read_failed:'未判定（读取失败，可重试）',passed:'已校核，未超限',violated:'已校核，超限'}[outcome.status];
        g4Summary=`物料平衡：${stateText}；已校核 ${outcome.evaluated} 个节点`+
          (outcome.status==='violated' && outcome.incomplete?'；其余节点证据不足，未判定':'');
      }

      // Oxygen fraction is not a fuel concentration. medium and a friendly field label are not analyte identity.
      // Existing records have no certified measurand-to-reference contract for this comparison: no LEL/UEL test.
      const gFlam=rules.get('GLOBAL-FLAMMABILITY-MARGIN');
      if(gFlam && taskProcCode){
        try {
          const graphMedia=db.prepare(`SELECT e.from_node,e.to_node,e.medium FROM cp_graph_edges e
            JOIN cp_graph_nodes a ON a.node_id=e.from_node AND a.is_active=1 AND a.process_code=@pc
            JOIN cp_graph_nodes b ON b.node_id=e.to_node AND b.is_active=1 AND b.process_code=@pc
            WHERE e.is_active=1 AND e.edge_type='material' AND e.medium IS NOT NULL`).all({pc:taskProcCode}) as
            Array<{from_node:string;to_node:string;medium:string}>;
          const refs=db.prepare(`SELECT fluid,aliases_json,autoignition_c FROM substance_safety_props
            WHERE enabled=1 AND length(trim(pack_id))>0 AND (hazard_class LIKE '%flammable%' OR hazard_class='both')`).all() as
            Array<{fluid:string;aliases_json:string|null;autoignition_c:number|null}>;
          const key=(v:string)=>v.trim().toLowerCase();
          const names=new Map<string,typeof refs>();
          for(const ref of refs){
            const aliases:unknown=JSON.parse(ref.aliases_json || '[]');
            if(!Array.isArray(aliases)) throw new Error('REFERENCE_FORMAT');
            for(const name of new Set([ref.fluid,...aliases.filter((v):v is string=>typeof v==='string')].map(key).filter(Boolean))){
              const rows=names.get(name)??[];rows.push(ref);names.set(name,rows);
            }
          }
          const active=graphMedia.filter(edge=>names.has(key(edge.medium)));
          if(active.length){
            partialNotes.push('燃爆裕度：现有记录未证明被测组分与浓度基准，未作浓度安全判定，须由合格人员核实；温度提示不替代该判定');
            if(gFlam.hit_action==='block'){result.passed=false;result.determinate=false;}
            const combustion=new Set(['regenerator','furnace','fired_heater','heater','incinerator','combustor','flare','boiler','thermal_oxidizer']);
            const binding=db.prepare(`SELECT n.node_id,n.node_type,n.equipment_class FROM cp_graph_node_metrics nm
              JOIN cp_graph_nodes n ON n.node_id=nm.node_id AND n.is_active=1
              JOIN field_dictionary fd ON fd.field_code=nm.field_code AND fd.process_code=n.process_code
              WHERE nm.field_code=? AND n.process_code=? AND fd.quantity_kind='TEMPERATURE' AND fd.mapping_status='APPROVED'
              AND fd.mapping_confidence>=? AND fd.mapping_confidence<=1 AND fd.value_semantics IN ('INSTANT','LAB_RESULT')`);
            for(const m of metrics){
              if(m.quantity_kind!=='TEMPERATURE' || !m.unit || typeof m.actual_value!=='number' || !Number.isFinite(m.actual_value))continue;
              const bound=binding.all(m.field_code,taskProcCode,MAPPING_CONFIDENCE_FLOOR) as {node_id:string;node_type:string;equipment_class:string|null}[];
              if(bound.length!==1 || combustion.has((bound[0].equipment_class??'').toLowerCase()) || combustion.has(bound[0].node_type.toLowerCase()))continue;
              const matching=new Set(active.filter(e=>e.from_node===bound[0].node_id||e.to_node===bound[0].node_id).flatMap(e=>names.get(key(e.medium))!));
              if(matching.size!==1)continue; // Mixed or conflicting references are not a single identified medium.
              const limit=[...matching][0].autoignition_c;
              if(typeof limit!=='number'||!Number.isFinite(limit))continue;
              try{
                const obs=industrialQuantityService.fromField(m.field_code,m.actual_value,m.unit,db);
                const ref=industrialQuantityService.convertToBase(limit,'°C',DIM_TEMPERATURE,db);
                if(obs.dim!==DIM_TEMPERATURE||obs.baseUnit!==ref.baseUnit||!Number.isFinite(obs.value)||!Number.isFinite(ref.value))continue;
                if(obs.value>=ref.value)result.violations.push({field_code:m.field_code,violation_level:this._actionToLevel(gFlam.hit_action),
                  rule_description:'[平台·温度提示] 本任务中已绑定的温度测点达到已登记参考值，须由合格人员核实；不是燃爆浓度结论',
                  rule_description_en:'A scoped temperature observation reaches the registered reference. Qualified review is required; this is not a concentration assessment.',
                  actual_value:obs.value,limit_value:ref.value,unit:ref.baseUnit});
              }catch(error){if(!(error instanceof DimensionError))throw error;}
            }
          }
        }catch{
          partialNotes.push('燃爆裕度：参考记录或测点读取失败，未判定，可重试');
          if(gFlam.hit_action==='block'){result.passed=false;result.determinate=false;}
        }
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
                actual_value: imbalance * 100,
                limit_value: thr * 100, unit:'%',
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
              actual_value: rate * 100,
              limit_value: thr * 100, unit:'%',
            });
          }
        }
      }

      if (result.violations.some(v => v.violation_level === 'HARD_VIOLATION')) result.passed = false;
      result.summary = result.violations.length ? `通用规则 ${result.violations.length} 项违规`
        : result.mass_balance && result.mass_balance.status!=='passed' ? '其余通用规则未发现违规' : '通用规则全部通过';
      if(partialNotes.length){
        if(!result.violations.length)result.summary='已校核部分未发现违规';
        result.summary+=' | '+partialNotes.join('；');
      }
      if(g4Summary) result.summary+=' | '+g4Summary;
      if (record) this.saveRuleCheckLog(taskId, 'global', result);
    } catch {
      // Unknown rule policy/failed evidence read cannot stand in for a successful check.
      return { passed: false, determinate: false, violations: [], summary: '通用规则读取或评估失败，未形成通过结论，可重试' };
    }
    return result;
  }

  /** Scope and evidence are local. Only an aggregate dimensionless percentage may be reported downstream. */
  private taskMassClosure(db:ReturnType<typeof getDatabase>,pc:string|null,rows:MassSample[],threshold:number):MassClosureCheck {
    const unknown=(status:MassClosureStatus,incomplete:boolean):MassClosureCheck=>({status,evaluated:0,incomplete,worst_pct:null});
    if(!pc?.trim()) return unknown('not_applicable',false);
    try {
      if(!Number.isFinite(threshold)||threshold<0||threshold>100) return unknown('undetermined',true);
      const topology=deriveCurrentGraphBalance(pc,db), def=topology.definition;
      const invalid=topology.diagnostics.some(d=>!['STORAGE_EXCLUDED','NO_VALID_EQUATION','SELF_LOOP_EXCLUDED'].includes(d.code));
      if(!def) return unknown(invalid?'undetermined':'not_applicable',invalid);
      // A stream is not a zero and a static graph attribute is not an observed rate.
      // Two conflicting records may not be silently resolved by their insertion order.
      const byField=new Map<string,MassSample|null>();
      for(const row of rows) byField.set(row.field_code,byField.has(row.field_code)?null:row);
      let incomplete=invalid, evaluated=0, worst:number|null=null;
      for(const eq of def.equations){
        let incoming=0,outgoing=0,instant:number|null=null,ok=true;
        for(const term of eq.terms){
          const row=term.field_code ? byField.get(term.field_code) : null;
          if(!row || typeof row.actual_value!=='number' || !Number.isFinite(row.actual_value) || row.actual_value<0 ||
            !row.unit?.trim() || !row.sampled_at || !/(?:Z|[+-]\d\d:\d\d)$/i.test(row.sampled_at)){ok=false;break;}
          const t=Date.parse(row.sampled_at);
          if(!Number.isFinite(t)||(instant!==null && t!==instant)){ok=false;break;} instant=t;
          try{
            const q=industrialQuantityService.fromField(row.field_code,row.actual_value,row.unit,db);
            if(q.dim!==GRAPH_MASS_FLOW_DIMENSION || q.baseUnit!==def.base_unit || !Number.isFinite(q.value) || q.value<0){ok=false;break;}
            if(term.coefficient===1) incoming+=q.value; else outgoing+=q.value;
          }catch(error){if(!(error instanceof DimensionError))throw error;ok=false;break;}
        }
        if(!ok || !Number.isFinite(incoming)||!Number.isFinite(outgoing)||Math.max(incoming,outgoing)<=0){incomplete=true;continue;}
        const pct=Math.abs(incoming-outgoing)/Math.max(incoming,outgoing)*100;
        evaluated++;worst=worst===null?pct:Math.max(worst,pct);
      }
      return {status:worst!==null && worst>threshold?'violated':incomplete||!evaluated?'undetermined':'passed',
        evaluated,incomplete,worst_pct:worst};
    }catch{return unknown('read_failed',true);}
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
            actual_value: step * 100,
            limit_value: thr * 100, unit:'%',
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
    baseline: number | undefined,
    fieldNames: Map<string, string>,
    hard: boolean,
  ): string {
    const label = (code: string): string => fieldNames.get(code) ?? '某参数';
    const rule = hard ? `违反约束规则「${ruleName}」` : `超出约束规则「${ruleName}」的提示范围`;
    switch (v.kind) {
      case 'FORBIDDEN_PRESENT': return `${label(v.field_code)} 建议值${rule}：该参数禁止调整，建议里却对它给出了调整`;
      case 'STEP_EXCEEDED': return `${label(v.field_code)} 建议区间端点(${v.value})相对当前值(${baseline??'未判定'})的调整${rule}：单次调整不得超过 ${v.limit}`;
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
   *     字段在此集合内、无约束且无明确的跨工艺冲突 → 放行；
   *     字段不在此集合内 → 任务外字段，第二道规则 fail-closed。
   * 查询失败直接抛出（调用方按"第二道规则执行失败"处理，阻断落库），不吞。
   */
  private loadTaskFieldCodes(taskId: number): { taskFields: Set<string>; foreignFields: Set<string> } {
    const rows = getDatabase().prepare(`
      WITH task_fields(code) AS (
        SELECT field_code FROM task_process_metric_values WHERE task_id = @taskId
        UNION SELECT field_code FROM task_raw_material_metric_values WHERE task_id = @taskId
        UNION SELECT field_code FROM task_product_result_values WHERE task_id = @taskId
        UNION SELECT result_code FROM task_stage_result_values WHERE task_id = @taskId
      )
      SELECT f.code, fd.process_code <> t.process_code AS foreign_owner
      FROM task_fields f JOIN analysis_tasks t ON t.id = @taskId
      LEFT JOIN field_dictionary fd ON fd.field_code = f.code
    `).all({ taskId }) as Array<{ code: string | null; foreign_owner: number | null }>;
    // 保留原始键的优先级：即使它已越界，也不能当作另一字段的别名再解析。
    const taskFields = new Set<string>(), foreignFields = new Set<string>();
    for (const r of rows) {
      if (!r.code) continue;
      taskFields.add(r.code);
      if (r.foreign_owner === 1) foreignFields.add(r.code);
    }
    return { taskFields, foreignFields };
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
  ): { field_code: string; unit:string|null; lo: number | null; hi: number | null; invalidEnds: Array<'lower' | 'upper'>; firstFinite: number | null;
    restorationFailed: boolean; valuesNotRestored: boolean; physicalOverflowClamped: boolean } | null {
    if (!rec || typeof rec !== 'object') return null;
    const r = rec as Record<string, unknown>;
    const fp = (r.suggestion_five_part && typeof r.suggestion_five_part === 'object') ? r.suggestion_five_part as Record<string, unknown> : null;
    const action = fp && fp.action && typeof fp.action === 'object' ? fp.action as Record<string, unknown> :
      (typeof r.action_target_type === 'string' && typeof r.action_target_code === 'string' ? r : null);
    const magnitude = fp && fp.magnitude && typeof fp.magnitude === 'object' ? fp.magnitude as Record<string, unknown> : null;

    // pipeline 在还原条目上打的标记（V2 嵌套与扁平条目都读条目顶层）。
    const restorationFailed = r.restoration_failed === true;
    const valuesNotRestored = r._values_not_restored === true;
    const physicalOverflowClamped = r._physical_overflow_clamped === true;
    let code = typeof r.field_code === 'string' ? r.field_code.trim() : typeof r.target_field_code === 'string' ? r.target_field_code.trim() : '';
    let rawLo: unknown = r.suggested_range_min;
    let rawHi: unknown = r.suggested_range_max;
    if (!code && action) {
      const targetType = typeof action.action_target_type === 'string' ? action.action_target_type.toLowerCase() : '';
      if (targetType === 'area' || targetType === 'stage' || targetType === 'unit') return null;
      code = typeof action.action_target_code === 'string' ? action.action_target_code.trim() : '';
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
    // Explicit field presence has policy meaning even without a trustworthy numerical magnitude.
    // Only the record which actually carries the magnitude can declare its coordinates. Mixed flat/nested
    // representations are not evidence of a single unit, even if the model supplies a top-level label.
    const rawUnit=fp ? (r.suggested_range_min!==undefined||r.suggested_range_max!==undefined ? null : magnitude?.unit) : r.unit;
    const unit=typeof rawUnit==='string'&&rawUnit.trim()?rawUnit.trim():null;
    return { field_code: code, unit, lo, hi, invalidEnds, firstFinite: hi ?? lo, restorationFailed, valuesNotRestored, physicalOverflowClamped };
  }

  /** H5：违规时报告**被越过的那一个限值**（硬/软口径与 checkHard/SoftConstraints 一致），不再 `max ?? min` 只给一端。 */
  private crossedLimit(value:number, rule:ConstraintRule, soft:boolean):number|null {
    const lo=rule.safe_range_min,hi=rule.safe_range_max;
    if(lo!==null && value<lo)return lo;
    if(hi!==null && value>hi)return hi;
    // A one-sided bound does not establish a span. Report an actual crossing, not an invented one-sided warning band.
    if(soft && lo!==null && hi!==null && hi>lo){
      const width=(hi-lo)*this.getSoftConstraintMargin();
      if(value>hi-width)return hi-width;
      if(value<lo+width)return lo+width;
    }
    return null;
  }

  private loadConstraints(taskId:number):ConstraintRule[] {
    // Local checking is independent of export permission. Mark disclosure only where the historic outbound process layer actually did.
    return getDatabase().prepare(`WITH task_fields(code,disclosed) AS (
      SELECT field_code,is_external_send FROM task_process_metric_values WHERE task_id=@taskId
      UNION ALL SELECT field_code,0 FROM task_raw_material_metric_values WHERE task_id=@taskId
      UNION ALL SELECT field_code,0 FROM task_product_result_values WHERE task_id=@taskId
      UNION ALL SELECT result_code,0 FROM task_stage_result_values WHERE task_id=@taskId
    )
    SELECT f.code field_code,fd.field_name,fd.safe_range_min,fd.safe_range_max,fd.constraint_type,fd.unit,MAX(f.disclosed) predisclosed
    FROM task_fields f JOIN field_dictionary fd ON fd.field_code=f.code
    JOIN analysis_tasks t ON t.id=@taskId
    WHERE fd.process_code IS NULL OR fd.process_code=t.process_code
    GROUP BY f.code,fd.field_name,fd.safe_range_min,fd.safe_range_max,fd.constraint_type,fd.unit`).all({taskId}) as ConstraintRule[];
  }

  private checkHardConstraints(value:number,rule:ConstraintRule):'HARD_VIOLATION'|'PASS' {
    return this.crossedLimit(value,rule,false)===null?'PASS':'HARD_VIOLATION';
  }
  private checkSoftConstraints(value:number,rule:ConstraintRule):'SOFT_WARNING'|'PASS' {
    return this.crossedLimit(value,rule,true)===null?'PASS':'SOFT_WARNING';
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
    } catch { /* 设置读取失败时回退默认软约束裕度 0.08 */ }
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
