import { makeLogger } from '../../main/logger';
const log = makeLogger('Svc/scrub');
/**
 * W2-3 拆分自 external-model-call-service.ts：出境脱敏净化簇（2026-07-02 逐字搬运）。
 * 职责：外发包字段名清洗（C 类剔除 + 别名替换）、结构标识符剥离、出境文本净化、
 * 消息级净化、硬约束违规动作过滤。纯函数，无服务状态。
 */
import { auditRepository } from '../../repositories/audit-repository';
import { projectOutboundIdentityPayload, projectOutboundIdentityText } from './outbound-identity-projection';

  /**
   * T5 外发请求字段名清洗：
   * 1. 从 field_classification 表加载 C 类字段（external_send_allowed=0），从外发包中彻底删除
   * 2. 从 desensitization_rules 表加载 alias_field_name，替换 field_name 以消除业务语义
   * 对 field_code 保持不变（restore() 依赖其关联 task_field_mappings）
   */
export function stripRealFieldNames(pkg: Record<string, unknown>): Record<string, unknown> {
    // 加载 C 类字段集合
    let cClassCodes = new Set<string>();
    let aliasMap = new Map<string, string>(); // field_code → alias_field_name
    try {
      const classifications = auditRepository.listFieldClassifications();
      for (const c of classifications) {
        // 与脱敏管道一致：禁用（enabled=0）的分级视为未配置、不强制屏蔽（toggle 时已对 C 类强制安全警告）
        const clsEnabled = (c.enabled == null) || c.enabled === 1;
        if (c.external_send_allowed === 0 && clsEnabled) cClassCodes.add(c.field_code);
      }
      const rules = auditRepository.listDesensitizationRules();
      for (const r of rules) {
        if (r.alias_field_name && r.target_field_code) {
          aliasMap.set(r.target_field_code, r.alias_field_name);
        }
      }
    } catch (e) {
      log.warn(`[stripRealFieldNames] 加载字段分级/规则失败，降级为无过滤模式:: ${e}`);
      return pkg;
    }

    if (cClassCodes.size === 0 && aliasMap.size === 0) return pkg;

    const result = JSON.parse(JSON.stringify(pkg)) as Record<string, unknown>;

    // 通用字段处理：过滤 C 类、替换 field_name 别名
    const processFieldArray = (arr: Array<Record<string, unknown>>, codeKey: string, nameKey: string) => {
      return arr
        .filter(item => !cClassCodes.has(item[codeKey] as string))
        .map(item => {
          const code = item[codeKey] as string;
          if (aliasMap.has(code)) {
            return { ...item, [nameKey]: aliasMap.get(code) };
          }
          return item;
        });
    };

    // Layer 2：原料指标
    if (Array.isArray(result.layer2_raw_material)) {
      for (const mat of result.layer2_raw_material as Array<Record<string, unknown>>) {
        if (Array.isArray(mat.metrics)) {
          mat.metrics = processFieldArray(mat.metrics as Array<Record<string, unknown>>, 'field_code', 'field_name');
        }
      }
    }

    // Layer 3：工艺动态（三层嵌套）
    if (Array.isArray(result.layer3_process_dynamic)) {
      for (const area of result.layer3_process_dynamic as Array<Record<string, unknown>>) {
        if (Array.isArray(area.stages)) {
          for (const stage of area.stages as Array<Record<string, unknown>>) {
            if (Array.isArray(stage.units)) {
              for (const unit of stage.units as Array<Record<string, unknown>>) {
                if (Array.isArray(unit.metrics)) {
                  unit.metrics = processFieldArray(unit.metrics as Array<Record<string, unknown>>, 'field_code', 'field_name');
                }
              }
            }
          }
        }
      }
    }

    // Layer 4：中间体结果（result_code / result_name）
    if (Array.isArray(result.layer4_intermediate)) {
      result.layer4_intermediate = processFieldArray(
        result.layer4_intermediate as Array<Record<string, unknown>>,
        'result_code', 'result_name'
      );
    }

    // Layer 5：产品质量
    if (Array.isArray(result.layer5_product_quality)) {
      result.layer5_product_quality = processFieldArray(
        result.layer5_product_quality as Array<Record<string, unknown>>,
        'field_code', 'field_name'
      );
    }

    return result;
  }

/** Remove supplier and plant identity from the structure before applying task-scoped aliases. */
export function stripStructuralIdentifiers(taskId: number, payload: Record<string, unknown>): Record<string, unknown> {
  const result = structuredClone(payload);
  const summary = result.task_summary as Record<string, unknown> | undefined;
  if (summary?.plant_code != null) summary.plant_code = null;
  if (Array.isArray(result.layer2_raw_material)) {
    for (const material of result.layer2_raw_material) {
      if (material.material_batch_code != null) material.material_batch_code = null;
      if (material.supplier_code != null) material.supplier_code = null;
    }
  }
  return projectOutboundIdentityPayload(taskId, result);
}
  /**
   * H1 配套：对"最终组装的完整出境文本"做结构性标识符兜底清洗。
   *
   * stripStructuralIdentifiers 只清洗六层包 JSON 的结构化键；但实际出境的 userContent
   * 还拼接了 mlBlock（规则描述 rule_description / SHAP feature_name / 字段名等自由文本）、
   * analysisHints、resampleBlock 等——这些来源的真实位号 / 真实字段名 / 原料名不在包结构里，
   * 不经 stripStructuralIdentifiers，会被出境金丝雀按子串扫描命中而**误拦合规外发**
   * （根因：金丝雀扫的是整段出境文本，脱敏却只覆盖了包结构）。
   *
   * 结构与文本共享任务级身份清单。C 类字段名先替换为字段码，再统一投影成匿名字段代号。
   * 注：**不触碰任何数值**（金丝雀的 C 类数值由脱敏管道在包层屏蔽；文本层盲替数字会
   * 破坏模型推理）。仅云端路径调用（本地路径保留真实名以激活知识库）。
   */
export function scrubOutboundText(taskId: number, text: string): string {
    if (!text) return text;
    try {
      const db = (require('../../main/database') as typeof import('../../main/database')).getDatabase();
      let out = text;

      // 1. C 类字段真实名称 → 字段码（C 类绝不可外发，残留即真实泄漏，替为伪名字段码）
      try {
        const cRows = db.prepare(
          `SELECT fd.field_code AS code, fd.field_name AS name
             FROM field_dictionary fd
             JOIN field_classification fc ON fc.field_code = fd.field_code
            WHERE (fc.classification = 'C' OR fc.external_send_allowed = 0) AND fd.field_name IS NOT NULL`
        ).all() as { code: string; name: string }[];
        const named = cRows.filter(r => r.name && r.name.trim().length >= 2)
          .sort((a, b) => b.name.trim().length - a.name.trim().length); // 长名先替，避免子串冲突
        for (const r of named) {
          const nm = r.name.trim();
          if (out.includes(nm)) out = out.split(nm).join(r.code);
        }
      } catch { /* 字段名清洗失败不阻断 */ }

      return projectOutboundIdentityText(taskId, out);
    } catch (error) {
      throw new Error('出境文本标识清洗失败', { cause: error });
    }
  }

  /**
   * 对一组出境消息逐条做结构性标识符清洗（原地修改 content）。
   * 仅云端路径执行；本地路径保留真实名（激活本机化工知识库），整体跳过。
   * 在"实际发送内容构造"与"金丝雀扫描"之前调用，保证脱敏侧与校验侧扫的是同一段文本。
   */
export function scrubMessagesForOutbound(taskId: number, messages: Array<{ role: string; content: string }>, isLocalProvider: boolean): void {
    if (isLocalProvider) return;
    for (const m of messages) {
      if (m && typeof m.content === 'string' && m.content) {
        m.content = scrubOutboundText(taskId, m.content);
      }
    }
  }

export function filterHardViolations(payload: Record<string, unknown>, ruleResult: { violations: Array<{ field_code: string; violation_level: string }> }): Record<string, unknown> {
    const result = JSON.parse(JSON.stringify(payload)) as Record<string, unknown>;
    const hardFields = new Set(ruleResult.violations.filter(v => v.violation_level === 'HARD_VIOLATION').map(v => v.field_code));
    if (hardFields.size === 0) return result;
    if (result.recommendations && Array.isArray(result.recommendations)) {
      result.recommendations = result.recommendations.filter((rec: Record<string, unknown>) => {
        // 修复：V2 建议对象本身没有顶层 field_code 字段（一直比较 undefined，
        // 导致本过滤器实际从未生效）；真实的目标字段代码位于
        // suggestion_five_part.action.action_target_code
        const fivePart = rec.suggestion_five_part as Record<string, unknown> | undefined;
        const action = fivePart && (fivePart.action as Record<string, unknown> | undefined);
        const targetCode = action && (action.action_target_code as string | undefined);
        return !targetCode || !hardFields.has(targetCode);
      });
    }
    return result;
  }

