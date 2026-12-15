import { KINDS } from './background-evidence/contracts';
import { isDeepStrictEqual } from 'node:util';
import { fieldAliasForClassification } from './outbound/outbound-identity-projection';
import { makeLogger } from '../main/logger';
const log = makeLogger('Svc/Desens');
import { safeStorage } from 'electron';
import * as crypto from 'crypto';
import { RuleCheckResult, TaskContextPackage } from '../shared/types';
import type { TaskFieldMapping } from '../shared/types/audit';
import { auditRepository } from '../repositories/audit-repository';
import { processRepository } from '../repositories/process-repository';
import { desensFpeMapRepository } from '../repositories/desens-uuid-map-repository';
import { industrialLimitsRepository } from '../repositories/industrial-limits-repository';
import { settingsRepository } from '../repositories/settings-repository';
import { TargetFieldCategory } from '../shared/enums';
import { decryptLocalSecret, encryptLocalSecret } from './local-secret-protection';
import { protectedSettingsSecretService } from './protected-settings-secret-service';
import { assessReidentification, summarizeReidentificationRisk } from './reidentification-risk-service';
import {
  enforceOutboundTopLevelKeys, projectOutboundContextLayers, projectOutboundDerivedContext, projectOutboundEnrichmentBlocks,
} from './outbound/context-projection';
import { ENRICHMENT_BLOCK_KEYS } from './analysis-enrichment-kinds';

interface AffineParams {
  a: number;
  b: number;
  epsilon: number;
}

interface RestoredResult {
  restored_json: Record<string, unknown>;
  rule_check: RuleCheckResult;
}

/** 5级分层规则映射，优先级从高到低 */
interface PipelineRuleMaps {
  /** Level 1: category+fieldCode 精确匹配，key = "category:fieldCode" */
  fieldExact: Map<string, any>;
  /** Level 2: 标准字段类型匹配，key = standard_field_type */
  standardType: Map<string, any>;
  /** Level 3: 敏感等级匹配，key = sensitivity_level */
  sensitivity: Map<string, any>;
  /** Level 4: 字段类别默认，key = field_category */
  categoryDefault: Map<string, any>;
  /** Level 5: 系统兜底，无任何规则命中时使用 */
  systemDefault: any | null;
}

/** 字段脱敏元数据（从字段定义表加载） */
interface FieldMeta {
  standard_field_type?: string | null;
  sensitivity_level?: string | null;
}

/** P4-2: 保真度评分结果 */
export interface FidelityScoreResult {
  score: number;         // 0-1，三分量加权合成分
  rank_score: number;    // 0-1，Kendall τ 排序相关（按单位分组）
  ratio_score: number;   // 0-1，比值保持度
  trend_score: number;   // 0-1，趋势方向命中率（Layer 3）
  n_fields: number;      // 参与评分的非屏蔽字段数
  loss_details: {
    rank_losses: Array<{ unit: string; concordance_rate: number }>;
    ratio_losses: Array<{ field_a: string; field_b: string; deviation: number }>;
    trend_losses: Array<{ field_code: string; reason: string }>;
  };
}

/**
 * H5：数值变换类脱敏策略集合——这些策略把数值搬进了脱敏空间，A 类/未分级字段本应逆变换还原。
 * 其中任一非空端点逆变换失败（参数缺失/无参照）＝数值仍在脱敏空间，必须按还原失败处理（restoration_failed，第二道规则 HARD fail-closed）。
 * 不在集合内的策略（P3_PASS、P3_ALIAS、FIELD_ALIAS、FPE 等）不改数值，逆变换落到末尾 return null 是正常情形，
 * 数值本来就是真值，不打标记、照常比较。显式列集合，不用「返回 null」本身去推断。
 */
export const NUMERIC_TRANSFORM_STRATEGIES: ReadonlySet<string> = new Set([
  'P2_AFFINE', 'BUCKINGHAM_PI', 'P1_DEVIATION', 'STAT_PERTURB', 'DIMENSIONLESS',
]);

export class DesensitizationPipeline {
  private affineParamsCache = new Map<string, AffineParams>(); // key: `${taskId}:${fieldCode}`
  private taskSaltCache = new Map<number, { scale: number; offset: number }>();
  // P0：C 类（external_send_allowed=0）字段强制外发阻断的分级缓存（每次 desensitize 清空）
  private outboundBlockCache = new Map<string, boolean>();

  /**
   * T8 HMAC 稳定伪名：获取或生成持久化 HMAC 密钥
   * 密钥由受保护版本存储提供；轮换后新伪名使用 active 版本，旧版本仍可验证。
   */
  private getHmacKey(): Buffer {
    const active = protectedSettingsSecretService.getHmacKeyring().find(item => item.active);
    if (!active) throw new Error('脱敏 HMAC active key 不存在');
    return active.key;
  }

  /**
   * T8 HMAC 稳定伪名：对 fieldCode + value 计算 HMAC-SHA256，
   * 取前 6 字节转大写十六进制，拼接 "P_" 前缀，输出 "P_XXXXXXXXXXXX"（14 字符）。
   * 同一字段同一原始值在所有任务中输出相同伪名（全局稳定）。
   */
  private computeHmacPseudonym(fieldCode: string, value: string): string {
    const key = this.getHmacKey();
    const digest = crypto.createHmac('sha256', key)
      .update(`${fieldCode}:${value}`)
      .digest();
    return 'P_' + digest.slice(0, 6).toString('hex').toUpperCase();
  }

  /**
   * A2：标准化无量纲映射（历史策略枚举 BUCKINGHAM_PI 仅作兼容标识，并非 Buckingham π 群）。
   * 规范来源：深度执行版 §三.1 DimensionlessTransformer.encode()
   *
   * 优先路径（industrial_limits 表命中）：
   *   mean_v = (max_value + min_value) / 2.0
   *   scale  = (max_value - min_value) / 2.0
   *   π      = (x - mean_v) / scale          → 输出严格在 [-1, 1] 之间
   *   外部截获者即使知道公式，缺少 industrial_limits 数据也无法反推真实值
   *
   * 回退路径（表中无记录时，保留 G5 原有 σ 算法，打 WARN 日志）：
   *   mean_v = 历史均值 μ
   *   scale  = 3σ
   *
   * extra_params_json 固定格式：
   *   { "mean": <mean_v>, "scale": <half_range>, "source": "industrial_limits" | "sigma_fallback" }
   */
  private computeStandardizedDimensionless(
    fieldCode: string,
    x: number
  ): { pi: number; mean: number; scale: number; source: 'industrial_limits' | 'sigma_fallback' } {
    // Step 1: 优先查 industrial_limits 表（规范书要求的绝对物理极值）
    const limit = industrialLimitsRepository.getLimit(fieldCode);
    if (limit && isFinite(limit.min_value) && isFinite(limit.max_value) && limit.max_value > limit.min_value) {
      const mean_v = (limit.max_value + limit.min_value) / 2.0;
      const scale  = (limit.max_value - limit.min_value) / 2.0;
      const pi     = Math.round(((x - mean_v) / scale) * 10000) / 10000;
      return { pi, mean: mean_v, scale, source: 'industrial_limits' };
    }

    // Step 2: 回退到历史统计 σ 算法（G5 原有实现，industrial_limits 未录入时使用）
    log.warn(`[StandardizedDimensionless] 未找到 ${fieldCode} 的 industrial_limits 记录，回退至统计尺度模式`);
    const stats = processRepository.getHistoricalParamStats(fieldCode);
    const mean = stats?.mean ?? x;
    const scale = (stats && stats.std > 0)
      ? Math.max(stats.std * 3, 1e-6)
      : Math.max(Math.abs(x) * 0.15 + 1.0, 1e-6);
    const pi = Math.round(((x - mean) / scale) * 10000) / 10000;
    return { pi, mean, scale, source: 'sigma_fallback' };
  }

  /**
   * P4-1: 解析无量纲化基准值（ref）。选取顺序（spec）：
   *   design（图谱节点设计值）> limit_mid（物理极值区间中点）> hist_p50（历史中位数）
   * 规则可通过 strategy_config_json.ref_source 钉定单一来源（钉定来源缺失时不回退、
   * 直接走降级——语义可预期：用户明确选了来源就只用该来源）；'auto'/缺省 = 按序级联。
   * ref 合法性：有限数且 |ref| > 1e-9（除数保护）。返回 null = 来源皆缺 → 调用方降级 P1 扰动。
   * 安全规约：ref 为 C 级数据，仅写入本地 dimensionless_refs / strategy_params_json，
   * 二者均不进任何外发路径（外发包只含 value/ref 比值）。
   */
  // public：预览模拟器（desensitization-service.previewDesensitizedPayload）也需按同一
  // 口径解析 ref 以展示真实比值预览；本方法只读无副作用。
  resolveDimensionlessRef(
    fieldCode: string,
    preference?: string | null
  ): { ref: number; source: 'design' | 'limit_mid' | 'hist_p50' } | null {
    const valid = (v: unknown): v is number => typeof v === 'number' && isFinite(v) && Math.abs(v) > 1e-9;

    const tryDesign = (): number | null => {
      // 图谱节点/类属性设计值（spec 原文口径）：字段经 cp_graph_node_metrics 绑定到节点，
      // 设计基准存于节点的 class_attrs_json（P0-A1 设备类属性实例值，如 {"设计温度":420}）。
      // 按字段的 standard_field_type/unit 判别取温度还是压力类设计键。
      // （注：design_temperature/design_pressure 列在 cp_graph_edges 上，属管道介质属性，不在此用）
      try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const db = require('../main/database').getDatabase();
        const row = db.prepare(`
          SELECT n.class_attrs_json, f.standard_field_type, f.unit
          FROM cp_graph_node_metrics m
          JOIN cp_graph_nodes n ON n.node_id = m.node_id
          LEFT JOIN field_dictionary f ON f.field_code = m.field_code
          WHERE m.field_code = ? AND n.is_active = 1 LIMIT 1
        `).get(fieldCode) as { class_attrs_json: string | null; standard_field_type: string | null; unit: string | null } | undefined;
        if (!row || !row.class_attrs_json) return null;
        let attrs: Record<string, unknown>;
        try { attrs = JSON.parse(row.class_attrs_json); } catch { return null; }
        if (!attrs || typeof attrs !== 'object') return null;
        const st = (row.standard_field_type || '').toLowerCase();
        const unit = (row.unit || '').toLowerCase();
        const isTemp = st === 'temperature' || /℃|°c/.test(unit);
        const isPres = st === 'pressure' || /mpa|kpa|bar/.test(unit);
        const keyCandidates = isTemp ? ['design_temperature', '设计温度', '额定温度']
          : isPres ? ['design_pressure', '设计压力', '额定压力']
          : [];
        for (const k of keyCandidates) {
          const v = attrs[k];
          const num = typeof v === 'number' ? v : (typeof v === 'string' ? parseFloat(v) : NaN);
          if (valid(num)) return num;
        }
        return null;
      } catch { return null; }
    };
    const tryLimitMid = (): number | null => {
      try {
        const limit = industrialLimitsRepository.getLimit(fieldCode);
        if (limit && isFinite(limit.min_value) && isFinite(limit.max_value) && limit.max_value > limit.min_value) {
          const mid = (limit.min_value + limit.max_value) / 2;
          return valid(mid) ? mid : null;
        }
        return null;
      } catch { return null; }
    };
    const tryHistP50 = (): number | null => {
      try {
        const s = processRepository.getFieldHistoricalPercentiles(fieldCode);
        return s && valid(s.p50) ? s.p50 : null;
      } catch { return null; }
    };

    const sources: Array<['design' | 'limit_mid' | 'hist_p50', () => number | null]> = [
      ['design', tryDesign], ['limit_mid', tryLimitMid], ['hist_p50', tryHistP50],
    ];
    const pinned = preference && preference !== 'auto' ? preference : null;
    for (const [name, fn] of sources) {
      if (pinned && name !== pinned) continue;
      const ref = fn();
      if (ref != null) return { ref, source: name };
    }
    return null;
  }

  /** P4-1: 从规则 strategy_config_json 解析基准来源偏好（auto/design/limit_mid/hist_p50） */
  private parseRefPreference(rule: any): string | null {
    try {
      if (rule && rule.strategy_config_json) {
        const cfg = JSON.parse(rule.strategy_config_json);
        if (cfg && typeof cfg.ref_source === 'string') return cfg.ref_source;
      }
    } catch (e) {
      const message = `脱敏策略配置损坏，已阻断外发: ${(e as Error).message}`;
      log.error(`[Pipeline] ${message}`);
      try {
        auditRepository.writeAuditLog({
          action_code: 'DESENSITIZATION_CONFIG_INVALID',
          action_target_type: 'desensitization_rule',
          action_target_id: Number(rule?.id) || 0,
          operator_name: 'system',
          detail_json: JSON.stringify({ field_code: rule?.field_code || null, config: 'strategy_config_json' }),
        });
      } catch (auditError) {
        log.error(`[Pipeline] 脱敏配置损坏审计写入失败: ${(auditError as Error).message}`);
      }
      throw new Error(message);
    }
    return null;
  }

  /** P4-1: ref 落库（按 (task_id, field_code) 幂等 UPSERT；失败不阻断主流程） */
  private recordDimensionlessRef(taskId: number, fieldCode: string, ref: number, source: string): void {
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const db = require('../main/database').getDatabase();
      db.prepare(`
        INSERT INTO dimensionless_refs (task_id, field_code, ref_value, ref_source) VALUES (?, ?, ?, ?)
        ON CONFLICT(task_id, field_code) DO UPDATE SET
          ref_value = excluded.ref_value, ref_source = excluded.ref_source, created_at = datetime('now')
      `).run(taskId, fieldCode, ref, source);
    } catch (e) {
      log.warn(`[Pipeline] recordDimensionlessRef failed: ${(e as Error).message}`);
    }
  }

  /** P4-1: restore 用 ref 查回（主源 dimensionless_refs 表；调用方可用 params.ref 兜底） */
  private lookupDimensionlessRef(taskId: number, fieldCode: string): { ref: number; source: string } | null {
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const db = require('../main/database').getDatabase();
      const row = db.prepare(
        'SELECT ref_value, ref_source FROM dimensionless_refs WHERE task_id = ? AND field_code = ?'
      ).get(taskId, fieldCode) as { ref_value: number; ref_source: string } | undefined;
      if (row && isFinite(row.ref_value) && Math.abs(row.ref_value) > 1e-9) {
        return { ref: row.ref_value, source: row.ref_source };
      }
      return null;
    } catch { return null; }
  }

  /**
   * P4-1: 字段在本任务实际套用的线性变换（供伴生量——黄金批次对照——同坐标系映射）。
   * map = 绝对值映射；mapDelta = 差值映射（仿射偏移 b+ε 在差值中约掉）。
   * 仅 P2_AFFINE / BUCKINGHAM_PI / DIMENSIONLESS / P3_PASS 有干净线性映射；
   * 其余策略（P0/偏差率/裁剪/扰动/伪名）返回 null = 调用方整条剔除（保守不泄漏）。
   * 必须在 desensitize 已写入 task_field_mappings 之后调用。
   */
  private getFieldLinearTransform(
    taskId: number, fieldCode: string
  ): { strategy: string; map: (x: number) => number; mapDelta: (d: number) => number } | null {
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const db = require('../main/database').getDatabase();
      const row = db.prepare(
        `SELECT strategy_type, strategy_params_json FROM task_field_mappings
         WHERE task_id = ? AND original_field_code = ? AND external_call_id IS NULL
           AND strategy_type <> 'FIELD_ALIAS' ORDER BY id DESC LIMIT 1`
      ).get(taskId, fieldCode) as { strategy_type: string; strategy_params_json: string | null } | undefined;
      if (!row) return null;
      const p = JSON.parse(row.strategy_params_json || '{}') as Record<string, unknown>;
      if (row.strategy_type === 'P2_AFFINE') {
        const a = Number(p.a), b = Number(p.b), eps = Number(p.epsilon) || 0;
        if (!isFinite(a) || !isFinite(b) || a === 0) return null;
        return { strategy: 'P2_AFFINE', map: x => a * x + b + eps, mapDelta: d => a * d };
      }
      if (row.strategy_type === 'BUCKINGHAM_PI') {
        const mean = Number(p.mean), scale = Number(p.scale);
        if (!isFinite(mean) || !isFinite(scale) || scale === 0) return null;
        return { strategy: 'BUCKINGHAM_PI', map: x => (x - mean) / scale, mapDelta: d => d / scale };
      }
      if (row.strategy_type === 'DIMENSIONLESS') {
        const ref = Number(p.ref);
        if (!isFinite(ref) || Math.abs(ref) < 1e-9) return null;
        return { strategy: 'DIMENSIONLESS', map: x => x / ref, mapDelta: d => d / ref };
      }
      if (row.strategy_type === 'P3_PASS') {
        return { strategy: 'P3_PASS', map: x => x, mapDelta: d => d };
      }
      return null;
    } catch { return null; }
  }

  /**
   * G7：把工具计算出的某字段真实空间数值脱敏到与该字段外发值同一坐标系。
   * 复用 getFieldLinearTransform（P4-1 单一变换通道）——保证工具结果与 prompt 中
   * 该字段的值用同伪名/同变换参数，大模型看到的工具结果与上下文严格自洽。
   * 返回 null = 该字段无干净线性映射（P0屏蔽/扰动/裁剪/伪名/无映射）→ 调用方
   * 必须**剔除**该数值（保守不泄漏，绝不回退原值）。必须在 desensitize 写入
   * task_field_mappings 之后调用。
   */
  desensitizeFieldValue(
    taskId: number, fieldCode: string, value: number
  ): { value: number; strategy: string } | null {
    if (typeof value !== 'number' || !isFinite(value)) return null;
    const tf = this.getFieldLinearTransform(taskId, fieldCode);
    if (!tf) return null;
    const mapped = tf.map(value);
    if (typeof mapped !== 'number' || !isFinite(mapped)) return null;
    return { value: mapped, strategy: tf.strategy };
  }

  /**
   * G8: 格式保留加密伪名（FPE Pseudonym）
   * 对文本标识符（如设备编号 R-102A）逐字符替换：
   *   大写字母 → 大写字母，小写字母 → 小写字母，数字 → 数字，标点 → 原样保留
   * 密钥置换表由 HMAC(key | fieldCode) 生成，同字段同输入输出稳定。
   */
  private computeFpePseudonym(fieldCode: string, value: string): string {
    if (!value) return value;
    const key = this.getHmacKey();
    // 用 HMAC 生成 64 字节种子，以字段代号为域分隔（不同字段独立置换表）
    const seed = crypto.createHmac('sha256', key).update(`fpe:${fieldCode}`).digest();
    const seed2 = crypto.createHmac('sha256', key).update(`fpe2:${fieldCode}`).digest();
    const fullSeed = Buffer.concat([seed, seed2]); // 64 字节

    // Fisher-Yates 置换（确定性，基于 seed 字节）
    const makePermutation = (chars: string, offset: number): string[] => {
      const arr = chars.split('');
      for (let i = arr.length - 1; i > 0; i--) {
        const seedByte = fullSeed[(offset + i) % fullSeed.length];
        const j = seedByte % (i + 1);
        [arr[i], arr[j]] = [arr[j], arr[i]];
      }
      return arr;
    };

    const upper = makePermutation('ABCDEFGHIJKLMNOPQRSTUVWXYZ', 0);
    const lower = makePermutation('abcdefghijklmnopqrstuvwxyz', 26);
    const digit = makePermutation('0123456789', 52);

    return value.split('').map(c => {
      const code = c.charCodeAt(0);
      if (code >= 65 && code <= 90)  return upper[code - 65];  // A-Z
      if (code >= 97 && code <= 122) return lower[code - 97];  // a-z
      if (code >= 48 && code <= 57)  return digit[code - 48];  // 0-9
      return c; // 标点、连字符、空格等原样保留
    }).join('');
  }

  /**
   * DR-1: 跨任务持久 FPE 伪名获取（优先复用 desens_uuid_map 中的已有映射）
   * 规范来源：深度执行版 §二.A — "只认 ID，保证同一原始值跨任务始终映射为同一密文"
   *
   * 执行逻辑：
   *   1. 先查 desens_uuid_map.lookupByRaw(origStr)
   *   2. 若命中 → 直接复用历史密文，不重新计算
   *   3. 若未命中 → 调用 computeFpePseudonym() 计算，再写入 desens_uuid_map 持久化
   */
  private _getOrCreateFpePseudonym(fieldCode: string, origStr: string): string {
    if (!origStr) return origStr;
    // Step 1: 查全局持久化映射表
    const existing = desensFpeMapRepository.lookupByRaw(origStr);
    if (existing) return existing;
    // Step 2: 首次见到，调用底层算法计算 FPE 密文
    const fpePseudo = this.computeFpePseudonym(fieldCode, origStr);
    // Step 3: 写入全局映射表，后续跨任务复用
    try {
      desensFpeMapRepository.upsertMapping(origStr, fpePseudo);
    } catch (e) {
      // 写入失败不阻断主流程（如并发写入竞争），日志记录后继续
      log.warn(`[DesensPipeline] desens_uuid_map upsert failed: ${(e as Error).message}`);
    }
    return fpePseudo;
  }

  /**
   * G7: 组合重识别风险评分
   * 基于外发字段数量和 k-匿名性基线估算重识别概率。
   * riskScore ∈ [0, 1]：0 = 最低风险，1 = 最高风险
   */
  computeReidentificationRisk(taskId: number, _externalFieldCount?: number) {
    const db = require('../main/database').getDatabase();
    return summarizeReidentificationRisk(assessReidentification(db, taskId));
  }

  desensitize(taskId: number, contextPkg: TaskContextPackage, options?: { externalCallId?: number; templateId?: number }): TaskContextPackage {
    this.affineParamsCache.clear();
    this.taskSaltCache.delete(taskId);
    this.outboundBlockCache.clear();

    try {
      auditRepository.clearTaskFieldMappings(taskId, options?.externalCallId);
    } catch (err) {
      log.warn(`[DesensitizationPipeline] clearTaskFieldMappings failed:: ${err}`);
    }

    // 构建5级规则映射表：规则表里已启用的规则是基础策略；激活模板若列了规则清单则覆盖之。
    // V6.8 Z1 ⑭：此前「有模板按模板、无模板全空」，而种子模板的 rule_ids 全是 []——
    // 规则表页新增的规则、预览下拉写入的规则一条都不生效，操作员配置是死配置。
    const ruleMaps = this.buildRuleMaps(
      options?.templateId != null && !isNaN(options.templateId) ? options.templateId : undefined);

    // 加载全部字段元数据（standard_field_type / sensitivity_level）供fallback使用
    const fieldMetaMap = this.buildFieldMetaMap();

    const result = JSON.parse(JSON.stringify(contextPkg)) as TaskContextPackage;
    result.desensitization_note = this.buildDesensitizationNote();

    if (result.layer2_raw_material) this.processLayer2(result, taskId, ruleMaps, fieldMetaMap);
    if (result.layer3_process_dynamic) this.processLayer3(result, taskId, ruleMaps, fieldMetaMap);
    if (result.layer4_intermediate) this.processLayer4(result, taskId, ruleMaps, fieldMetaMap);
    if (result.layer5_product_quality) this.processLayer5(result, taskId, ruleMaps, fieldMetaMap);
    if (result.events) this.processEvents(result, taskId);
    // P4-1 伴生量一致变换：黄金批次对照值按各字段实际策略映射到同一脱敏坐标系
    // （须在各层处理完、task_field_mappings 已写入之后执行）
    this.processGoldenDeltas(result, taskId);

    // J60：约束边界层此前**整层没进脱敏**——它带的 actual_value 是真实测量值原值，
    // safe_range 是真实安全区间。阶段 6 为了证"离线与直连同源"，第一次拿库里的真值
    // 去反查外发内容，才发现 layer6 逐字命中 task_process_metric_values.actual_value。
    // ⚠ 这是**两条路共有的**：直连发出去的 userContent 里是同样的内容。
    // 与伴生量同理，必须排在各层之后：它复用那些层已写进 task_field_mappings 的映射，
    // 保证约束边界与字段值落在**同一坐标系**（否则模型拿脱敏值去比真实区间，判断全错）。
    this.processLayer6(result, taskId);

    // J60 第二处：layer3 的 metric 对象里，actual/setpoint/average/max/min 都被各策略处理了，
    // 而 **current_value / value_t_minus_1 / value_t_minus_2 三列从来没人管**——
    // 它们直接来自 task_process_metric_values 的同名原始列，于是真实测量值照样出境。
    // 实测：同一个 metric 对象里 "actual_value": 6.153（已脱敏）紧挨着
    // "current_value": 7.995087719298245（原值）。
    // 这是"新增列没进脱敏清单"的典型形态，所以配套立了普查门（TC67-J60-OUTBOUND-RAW-VALUE）：
    // 候选列从**库表结构**现取，将来再加原始值列会被自动抓住，而不是等下一次人工反查。
    this.processResidualRawValues(result, taskId);
    projectOutboundContextLayers(result);
    this.projectDerivedFields(result, taskId);

    // V6.8 S4-2b：放大推演出境块。与伴生量同位同纪律——复用各层已写进 task_field_mappings 的线性映射，
    // 取不到干净映射整条剔除、绝不原样放行；排在 processResidualRawValues 之后，保证这里变换过的值不被二次清扫。
    this.processScaleupContext(result, taskId);

    // V7.0 W3-4 / R54 ②：后台增强证据块（material_balance_evidence 等）按注册投影函数出境，未注册即删。
    this.projectEnrichmentBlocks(result, taskId);

    // O1b 防御纵深：脱敏深拷贝会把 provenance 作为未知兄弟键原样直穿（评审 §3.1）。
    // 构造侧（build）已只产出白名单形态，此处兜底——凡 provenance 内残留真实位号/系统名即整块剔除。
    this.scrubLeakedProvenance(result as unknown);
    const ps = (result as unknown as Record<string, unknown>).provenance_summary;
    if (ps && typeof ps === 'object' && 'unknown_fields' in (ps as Record<string, unknown>)) {
      delete (ps as Record<string, unknown>).unknown_fields; // 真实 field_code 清单属内部治理信息，禁出
    }

    // V7.0 W3-4：出境顶层键白名单（必须是投影末尾最后一步）。此前深拷贝会把任何不认识的顶层键
    // 原样直穿出境；现在列表外的顶层块整键删除，新块要出境必须先登记白名单或注册增强投影函数。
    const removedTopLevel = enforceOutboundTopLevelKeys(result);
    if (removedTopLevel.length) log.warn(`[W3-4] 出境包含未登记顶层块，已整键删除：${removedTopLevel.join(', ')}`);

    return result;
  }

  /**
   * V7.0 W3-4 / R54 ②：后台增强证据块逐块投影（注册了投影函数的块按其投影，未注册的整键删除），
   * 数值变换与 computed_fields / cycle_context 共用同一「已授权字段的主变换」解析口径。
   */
  private projectEnrichmentBlocks(context: TaskContextPackage, taskId: number): void {
    const extra = context as unknown as Record<string, unknown>;
    const keys=KINDS.map(k=>ENRICHMENT_BLOCK_KEYS[k]).filter(k=>Object.hasOwn(extra,k));
    if (!keys.length && !extra.material_balance_evidence && !extra.causal_evidence && !context.causal_topology?.inferred_edges) {
      delete extra.material_balance_evidence;
      return;
    }
    if (keys.length) {
      // The block originated in a per-task READY row, not the renderer, prompt
      // or previous request. Re-read after asynchronous work before projection.
      const { analysisEnrichmentService } = require('./analysis-enrichment-service') as typeof import('./analysis-enrichment-service');
      const fresh=analysisEnrichmentService.getReadyEnrichments(taskId);
      for (const k of keys) {
        if (!fresh.some(item=>item.blockKey===k && isDeepStrictEqual(item.payload,extra[k]))) delete extra[k];
      }
    }
    const transform=this.authorizedFieldTransformResolver(taskId);
    const blocked=require('../main/database').getDatabase().prepare(
      'SELECT 1 FROM cp_graph_node_metrics m JOIN cp_graph_nodes n ON n.node_id=m.node_id '+
      'JOIN analysis_tasks t ON t.process_code=n.process_code WHERE t.id=? AND m.field_code=? '+
      'AND n.is_active=1 AND coalesce(m.is_external_send,0)<>1 '+
      'UNION ALL SELECT 1 FROM task_process_metric_values '+
      'WHERE task_id=? AND field_code=? AND coalesce(is_external_send,0)<>1 '+
      'UNION ALL SELECT 1 FROM task_raw_material_metric_values '+
      'WHERE task_id=? AND field_code=? AND coalesce(is_external_send,0)<>1 LIMIT 1');
    projectOutboundEnrichmentBlocks(context, code=>blocked.get(taskId,code,taskId,code,taskId,code)?null:transform(code),
      code=>fieldAliasForClassification(taskId,code));
  }

  private authorizedFieldTransformResolver(taskId: number) {
    const db = require('../main/database').getDatabase();
    const authorized = db.prepare(`
      SELECT 1 FROM analysis_tasks t
      JOIN field_dictionary f ON f.process_code = t.process_code
      JOIN field_classification c ON c.field_code = f.field_code
      WHERE t.id = ? AND f.field_code = ?
        AND UPPER(c.classification) IN ('A', 'B') AND c.enabled = 1 AND c.external_send_allowed = 1
        AND EXISTS (
          SELECT 1 FROM task_field_mappings m WHERE m.task_id = t.id AND m.original_field_code = f.field_code
            AND m.external_call_id IS NULL AND m.strategy_type <> 'FIELD_ALIAS'
        )`);
    return (code: string) => (authorized.get(taskId, code) ? this.getFieldLinearTransform(taskId, code) : null);
  }

  private projectDerivedFields(context: TaskContextPackage, taskId: number): void {
    const extra = context as unknown as Record<string, unknown>;
    if (!extra.computed_fields && !extra.cycle_context) return;
    projectOutboundDerivedContext(context, this.authorizedFieldTransformResolver(taskId));
  }

  /**
   * O1b 防御纵深（第二道防线）：递归遍历外发包，凡 `provenance` 块内出现
   * `source_tag`（真实位号）或 `source_system`（真实系统名）即**整块剔除并告警**
   * （保守：宁丢证据不漏标识）。构造侧 build() 已只产白名单形态，此为防止未来误接线的兜底。
   */
  private scrubLeakedProvenance(node: unknown): void {
    if (Array.isArray(node)) { for (const el of node) this.scrubLeakedProvenance(el); return; }
    if (!node || typeof node !== 'object') return;
    const obj = node as Record<string, unknown>;
    const prov = obj.provenance;
    if (prov && typeof prov === 'object' && ('source_tag' in (prov as object) || 'source_system' in (prov as object))) {
      delete obj.provenance;
      log.warn('[O1b] 外发包内检测到含位号/系统名的 provenance 块，已整块剔除（防御纵深）');
    }
    for (const k of Object.keys(obj)) {
      if (k === 'provenance') continue;
      this.scrubLeakedProvenance(obj[k]);
    }
  }

  /**
   * P4-1 伴生量一致变换（兼修复预存泄漏）：golden_batch_deltas 此前以绝对值
   * 字符串原样进入外发包。现按各字段在本任务实际套用的策略把 当前/黄金/Δ 映射到
   * 与主值同一脱敏坐标系（getFieldLinearTransform：DIMENSIONLESS ÷ref /
   * P2_AFFINE a·x+b+ε / BUCKINGHAM_PI (x−mean)/scale / P3_PASS 原值），
   * 无干净线性映射的策略（P0/偏差率/裁剪/扰动/伪名/无映射）整条剔除（保守不泄漏）。
   * iqrN（IQR 倍数）为纯数，线性映射下不变量，原样保留。
   * 结构化元数据 _delta_meta（含绝对值）一律在出包前删除；无 _delta_meta 的旧结构
   * 块无法安全变换 → 整块剔除。
   */
  private processGoldenDeltas(pkg: TaskContextPackage, taskId: number): void {
    const root = pkg as unknown as Record<string, unknown>;
    const blocks = root.golden_batch_deltas as Array<Record<string, unknown>> | undefined;
    if (!Array.isArray(blocks) || blocks.length === 0) return;
    try {
      const out: Array<Record<string, unknown>> = [];
      for (const block of blocks) {
        const meta = block._delta_meta as Array<{ field_code: string; name?: string; cur: number; gold: number; delta: number; iqrN: number | null }> | undefined;
        delete block._delta_meta; // 绝对值元数据绝不出包
        if (!Array.isArray(meta)) continue; // 旧结构（无结构化数据）→ 整块剔除
        const deltas: string[] = [];
        for (const d of meta) {
          if (!d || typeof d.cur !== 'number' || typeof d.gold !== 'number') continue;
          const tf = this.getFieldLinearTransform(taskId, d.field_code);
          if (!tf) continue; // 非线性策略/无映射 → 整条剔除
          const mc = Math.round(tf.map(d.cur) * 1e6) / 1e6;
          const mg = Math.round(tf.map(d.gold) * 1e6) / 1e6;
          const md = Math.round(tf.mapDelta(d.delta) * 1e6) / 1e6;
          const dispName = (d.name || d.field_code) + (tf.strategy === 'DIMENSIONLESS' ? '_ratio（相对设计基准的比值）' : '');
          const sign = md > 0 ? '+' : '';
          const devStr = d.iqrN != null
            ? `偏离${Math.round(d.iqrN * 10) / 10}×IQR`
            : (Math.abs(mg) > 1e-9 ? `偏离${Math.round(Math.abs(md / mg) * 1000) / 10}%` : '');
          deltas.push(`${dispName}: 当前${mc} vs 黄金${mg}（Δ${sign}${md}${devStr ? ', ' + devStr : ''}）`);
        }
        if (deltas.length > 0) { block.deltas = deltas; out.push(block); }
      }
      if (out.length > 0) root.golden_batch_deltas = out;
      else delete root.golden_batch_deltas;
    } catch (e) {
      // 任何异常按最保守处理：整块剔除（绝不让绝对值漏出）
      log.warn(`[Pipeline] processGoldenDeltas failed（整块剔除）: ${(e as Error).message}`);
      delete root.golden_batch_deltas;
    }
  }

  /**
   * V6.8 S4-2b：统计扰动（STAT_PERTURB）在本任务里是一次**已记账的平移**（出境值 = 原值 + noise，R15 / F2）。
   * 放大推演的基准值落在产品层 / 中间产物层时没有目标值与基准参考，默认走统计扰动；先验预测要和这个基准值
   * 处在同一个出境坐标里才有意义，故按同一个记账的 noise 做同样的平移（斜率恒为 1，仍是干净的仿射变换）。
   * 不并进 getFieldLinearTransform：那是黄金批次 / 工具结果共用的单一变换通道，它对扰动整条剔除是既有口径，不在此改动。
   * 取不到有限的 noise（旧版只记 noise_sample）→ null，调用方整条剔除。
   */
  private getStatPerturbTranslation(taskId: number, fieldCode: string): { map: (x: number) => number } | null {
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const db = require('../main/database').getDatabase();
      const row = db.prepare(
        'SELECT strategy_type, strategy_params_json FROM task_field_mappings WHERE task_id = ? AND original_field_code = ? ORDER BY id DESC LIMIT 1'
      ).get(taskId, fieldCode) as { strategy_type: string; strategy_params_json: string | null } | undefined;
      if (!row || row.strategy_type !== 'STAT_PERTURB') return null;
      const noise = Number((JSON.parse(row.strategy_params_json || '{}') as Record<string, unknown>).noise);
      if (!isFinite(noise)) return null;
      return { map: x => x + noise };
    } catch { return null; }
  }

  /**
   * V6.8 S4-2b（S4 方案 §3.1）：放大推演出境块 `scaleup_context` 的最小暴露重建。
   *
   * 只出**比值**与**仿射变换后的值**：
   *   · 白名单重建——只认目的句 / 基准说明（本地写死的字符串）、放大倍数与外推上限（无量纲比值）、
   *     π 相似度（量纲名 + 比值 + 布尔）、未映射个数、ML 先验；其余任何键（绝对放大依据 scale_basis、
   *     相似度的 basis_key、起始级字段码……）即使被误带进来也不会被复制到出境块；
   *   · ML 先验的数值（预测值与区间两端）按**目标级字段**在本任务实际套用的线性映射变换
   *     （getFieldLinearTransform：P2_AFFINE / DIMENSIONLESS / BUCKINGHAM_PI / P3_PASS；统计扰动字段按已记账的 noise 做同样的平移）；
   *     负斜率时区间两端互换；取不到干净映射（P0 屏蔽 / 扰动 / 裁剪 / 无映射）的条目**整条剔除**，绝不回退原值；
   *   · 任何异常按最保守处理：先验整块换成「不可用」说明，绝对值不会漏出。
   */
  private processScaleupContext(pkg: TaskContextPackage, taskId: number): void {
    const root = pkg as unknown as Record<string, unknown>;
    const source = root.scaleup_context;
    if (!source || typeof source !== 'object' || Array.isArray(source)) return;
    const block = source as Record<string, unknown>;
    const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
    const round6 = (v: number): number => Math.round(v * 1e6) / 1e6;
    const out: Record<string, unknown> = {};
    if (typeof block.purpose === 'string') out.purpose = block.purpose;
    if (typeof block.basis_note === 'string') out.basis_note = block.basis_note;

    const scale = block.scale && typeof block.scale === 'object' ? block.scale as Record<string, unknown> : null;
    if (scale && finite(scale.scale_ratio)) {
      out.scale = {
        scale_ratio: scale.scale_ratio,
        extrapolation_exceeded: scale.extrapolation_exceeded === true,
        ...(finite(scale.extrapolation_limit_ratio) ? { extrapolation_limit_ratio: scale.extrapolation_limit_ratio } : {}),
      };
    }
    if (finite(block.unmapped_count)) out.unmapped_count = block.unmapped_count;
    if (Array.isArray(block.similarity)) {
      const similarity = block.similarity
        .filter((entry): entry is Record<string, unknown> => !!entry && typeof entry === 'object')
        .filter(entry => typeof entry.dimension_key === 'string' && finite(entry.ratio))
        .map(entry => ({
          dimension_key: entry.dimension_key as string, ratio: entry.ratio as number,
          conserved: entry.conserved === true, judged: entry.judged === true,
        }));
      if (similarity.length > 0) out.similarity = similarity;
    }

    const noPrior = (status: string, note: string): Record<string, unknown> => ({ status, note });
    const prior = block.ml_prior && typeof block.ml_prior === 'object' ? block.ml_prior as Record<string, unknown> : null;
    if (prior) {
      try {
        const status = typeof prior.status === 'string' ? prior.status : 'unavailable';
        const note = typeof prior.note === 'string' ? prior.note : '';
        const next: Record<string, unknown> = { status, note };
        if (prior.development_reference === true) next.development_reference = true;
        if (status === 'available') {
          next.extrapolated = prior.extrapolated === true;
          const entries: Array<Record<string, unknown>> = [];
          let dropped = 0;
          for (const raw of Array.isArray(prior.entries) ? prior.entries : []) {
            const entry = raw && typeof raw === 'object' ? raw as Record<string, unknown> : null;
            if (!entry || typeof entry.field_code !== 'string' || !finite(entry.predicted_value)
              || !finite(entry.ci_low) || !finite(entry.ci_high)) { dropped++; continue; }
            const tf = this.getFieldLinearTransform(taskId, entry.field_code) ?? this.getStatPerturbTranslation(taskId, entry.field_code);
            if (!tf) { dropped++; continue; } // 取不到干净线性映射：整条剔除，不回退原值
            const point = round6(tf.map(entry.predicted_value));
            const a = round6(tf.map(entry.ci_low));
            const b = round6(tf.map(entry.ci_high));
            if (![point, a, b].every(Number.isFinite)) { dropped++; continue; }
            entries.push({
              field_code: entry.field_code,
              ...(typeof entry.field_name === 'string' ? { field_name: entry.field_name } : {}),
              predicted_value: point,
              ci_low: Math.min(a, b),
              ci_high: Math.max(a, b),
              ...(typeof entry.unit === 'string' ? { unit: entry.unit } : {}),
            });
          }
          if (entries.length === 0) {
            out.ml_prior = noPrior('unavailable', '模型先验在脱敏后没有可用的条目；请不要自行编造模型预测值或 SHAP 数值。');
          } else {
            next.entries = entries;
            if (dropped > 0) next.dropped_entry_count = dropped;
            if (Array.isArray(prior.mechanism_verdicts)) {
              next.mechanism_verdicts = prior.mechanism_verdicts
                .filter((item): item is Record<string, unknown> => !!item && typeof item === 'object' && typeof (item as Record<string, unknown>).name === 'string')
                .map(item => ({ name: item.name as string, passed: item.passed === true ? true : item.passed === false ? false : null }));
            }
            out.ml_prior = next;
          }
        } else {
          out.ml_prior = next;
        }
      } catch (e) {
        log.warn(`[Pipeline] processScaleupContext 先验脱敏失败（先验整块换成不可用说明）: ${(e as Error).message}`);
        out.ml_prior = noPrior('unavailable', '模型先验暂不可用；请不要自行编造模型预测值或 SHAP 数值。');
      }
    }
    root.scaleup_context = out;
  }

  /**
   * P0：C 类字段强制外发阻断判定。
   * field_classification.external_send_allowed=0（C 类核心机密）的字段**绝不外发其值**——
   * 不依赖是否配置脱敏规则。修复的缺口：此前 C 类字段若被标 is_external_send=1 且无脱敏
   * 规则，会落入默认 P2_AFFINE 分支发出脱敏值（H1 金丝雀只拦原始值、拦不住已变换值）。
   * 现在在各层字段循环最前置强制屏蔽（P0_BLOCK），优先于一切策略分支（含 no_change 直传）。
   * 分级查询失败时返回 false（不因瞬时 DB 错误而误屏蔽全部字段，与既有 getClassification
   * 失败回退未分级的口径一致）；C 类字段为少数，且外发侧另有 H1 金丝雀兜底。
   */
  private isOutboundBlocked(fieldCode: string): boolean {
    if (!fieldCode) return false;
    const cached = this.outboundBlockCache.get(fieldCode);
    if (cached !== undefined) return cached;
    let blocked = false;
    try {
      const row = auditRepository.getFieldClassification(fieldCode);
      blocked = !!(row && row.external_send_allowed === 0);
    } catch {
      blocked = false;
    }
    this.outboundBlockCache.set(fieldCode, blocked);
    return blocked;
  }

  /**
   * 从策略模板构建5级分层规则映射表。
   *
   * match_mode 取值：
   *   field_exact      → fieldExact map，key = "category:fieldCode"（默认，向后兼容）
   *   standard_type    → standardType map，key = match_standard_type
   *   sensitivity      → sensitivity map，key = match_sensitivity_level
   *   category_default → categoryDefault map，key = target_field_category
   *   system_default   → systemDefault（单个兜底规则，取最后一条）
   */
  private buildRuleMaps(templateId?: number): PipelineRuleMaps {
    const maps: PipelineRuleMaps = {
      fieldExact: new Map(), standardType: new Map(),
      sensitivity: new Map(), categoryDefault: new Map(), systemDefault: null,
    };
    try {
      const allRules = auditRepository.listDesensitizationRules();
      const template = templateId != null ? auditRepository.getStrategyTemplateById(templateId) : null;
      const templateIds = new Set<number>(template && Array.isArray(template.rule_ids) ? template.rule_ids : []);
      // 基础规则先登记，模板规则后登记（同键覆盖）。
      const ordered = [
        ...allRules.filter(rule => !templateIds.has(rule.id)),
        ...allRules.filter(rule => templateIds.has(rule.id)),
      ];
      // 规则表单的「工艺参数/中间产物」存为 process/intermediate，管线按 metric/result 查找（⑭）。
      const CATEGORY_ALIAS: Record<string, string> = { process: 'metric', process_metric: 'metric', intermediate: 'result' };
      let exactCount = 0, fallbackCount = 0;

      for (const rawRule of ordered) {
        if (!rawRule.enabled) continue;
        const rule = CATEGORY_ALIAS[rawRule.target_field_category]
          ? { ...rawRule, target_field_category: CATEGORY_ALIAS[rawRule.target_field_category] } as typeof rawRule
          : rawRule;
        const mode = (rule as any).match_mode || 'field_exact';
        switch (mode) {
          case 'standard_type':
            if ((rule as any).match_standard_type) {
              maps.standardType.set((rule as any).match_standard_type, rule);
              fallbackCount++;
            }
            break;
          case 'sensitivity':
            if ((rule as any).match_sensitivity_level) {
              maps.sensitivity.set((rule as any).match_sensitivity_level, rule);
              fallbackCount++;
            }
            break;
          case 'category_default':
            maps.categoryDefault.set(rule.target_field_category, rule);
            fallbackCount++;
            break;
          case 'system_default':
            maps.systemDefault = rule;
            fallbackCount++;
            break;
          default: // field_exact（含历史数据默认）
            maps.fieldExact.set(`${rule.target_field_category}:${rule.target_field_code}`, rule);
            exactCount++;
        }
      }
      log.info(`[Pipeline] 规则映射：${template ? `模板「${template.template_name}」（${templateIds.size} 条覆盖）+ ` : ''}规则表，精确${exactCount}条，fallback${fallbackCount}条`);
    } catch (e) {
      log.error(`[Pipeline] buildRuleMaps 失败:: ${e}`);
    }
    return maps;
  }

  /** 按5级优先级查找规则，全部未命中则返回 null（使用管道内置默认行为） */
  private lookupRule(
    maps: PipelineRuleMaps,
    category: string, fieldCode: string,
    standardType?: string | null, sensitivityLevel?: string | null,
  ): any | null {
    return maps.fieldExact.get(`${category}:${fieldCode}`)
      ?? (standardType ? maps.standardType.get(standardType) : undefined)
      ?? (sensitivityLevel ? maps.sensitivity.get(sensitivityLevel) : undefined)
      ?? maps.categoryDefault.get(category)
      ?? maps.systemDefault
      ?? null;
  }

  /** 从4张字段定义表加载 standard_field_type / sensitivity_level，供5级匹配使用 */
  private buildFieldMetaMap(): Map<string, FieldMeta> {
    const map = new Map<string, FieldMeta>();
    try {
      const rows = processRepository.listAllFieldMetadata();
      for (const r of rows) {
        map.set(`${r.category}:${r.field_code}`, {
          standard_field_type: r.standard_field_type,
          sensitivity_level: r.sensitivity_level,
        });
      }
    } catch (e) {
      log.warn(`[Pipeline] buildFieldMetaMap 失败（降级为精确匹配）:: ${e}`);
    }
    return map;
  }

  /**
   * 预检查字段的脱敏规则命中状态，供字段创建后的即时反馈使用。
   * 返回命中的规则和匹配层级，不触发任何数据写入。
   */
  checkFieldRule(
    templateId: number | null,
    category: string, fieldCode: string,
    standardType?: string | null, sensitivityLevel?: string | null,
  ): { rule: any | null; matchLevel: string | null; templateName: string | null; templateActive: boolean } {
    const LEVEL_LABELS: Record<string, string> = {
      field_exact:      '字段级精确匹配',
      standard_type:    '标准字段类型匹配',
      sensitivity:      '敏感等级匹配',
      category_default: '字段类别默认',
      system_default:   '系统兜底规则',
    };
    if (!templateId) return { rule: null, matchLevel: null, templateName: null, templateActive: false };
    try {
      const template = auditRepository.getStrategyTemplateById(templateId);
      if (!template) return { rule: null, matchLevel: null, templateName: null, templateActive: false };
      const maps = this.buildRuleMaps(templateId);
      const rule = this.lookupRule(maps, category, fieldCode, standardType, sensitivityLevel);
      const matchLevel = rule ? (LEVEL_LABELS[(rule as any).match_mode || 'field_exact'] ?? null) : null;
      return { rule, matchLevel, templateName: template.template_name ?? null, templateActive: true };
    } catch (e) {
      return { rule: null, matchLevel: null, templateName: null, templateActive: false };
    }
  }

  buildDesensitizationNote(): string {
    return `【数据格式说明 — 请在分析前仔细阅读】
本次数据已进行四级可逆脱敏处理，规则如下：
① [已屏蔽] 标记的字段：属于核心机密，已完全屏蔽，请在分析中忽略其数值，仅参考其工艺角色说明。
② 质量指标（产品/中间体）：以相对偏差率表示。
偏差百分数 = (实际值÷目标值−1)×100；正负号表示比值相对 1 的方向。
例如偏差范围 -2% 至 +1%，请在 suggested_range_min/max 填数值 -2 和 1，缺失的一侧填 null。
③ 工艺参数（温度/压力/流量等）：已做线性变换，典型操作范围约在[-1,1]区间。
数值大小的相对关系完全保留（A>B变换后仍然成立）。
你在给出调整建议时，用相对调整量表述，如：建议将该参数值增加0.05 或 降低0.1。
④ 设备位号和原料名称：已用通用代号替代（如Unit-A、原料X），但工艺角色标注保留。
⑤ 事件时间：为相对于批次开始的分钟数，非真实时间戳。
⑥ 部分字段附带 hist={p10,p50,p90,recent_mean,n}：本装置该字段的历史分位数包络（与字段值经过同一变换，相对位置严格保留），用于判断当前值在历史分布中偏高/偏低及是否处于常见区间；n 为样本量。
⑦ 带 _ratio 后缀的字段：为相对设计基准的无量纲比值（实际值÷基准值，基准值不提供）。比值>1 表示高于设计基准，比值<1 表示低于设计基准。该字段的 hist 统计包、约束界值、黄金批次对照值均在同一比值坐标系。你对此类字段给出建议时，请同样以比值表述（如：建议将该比值控制在 0.95~1.02 范围内）。
请完全基于脱敏后的数值关系和工艺逻辑进行分析，不要尝试推断真实数值。`;
  }

  restore(taskId: number, modelResponseJson: Record<string, unknown>, operatorName = '系统', fieldMappings?: readonly TaskFieldMapping[]): RestoredResult {
    auditRepository.writeAuditLog({
      action_code: 'desensitization_restore',
      action_target_type: 'analysis_task',
      action_target_id: taskId,
      operator_name: operatorName,
      detail_json: JSON.stringify({ taskId }),
    });
    const mappings = fieldMappings ?? auditRepository.listTaskFieldMappings(taskId);
    const mapByCode = new Map<string, { strategy_type: string; strategy_params_json: string; original_field_name: string; original_value: string }>();
    // alias → originalFieldCode 的反查表：把图谱模式 F_xxxx 映射回真实 field_code
    const aliasToCode = new Map<string, string>();
    for (const m of mappings) {
      if ((m.strategy_type as string) === 'FIELD_ALIAS') {
        // desensitized_value 存别名（F_0003），original_field_code 存真实代码
        aliasToCode.set(m.desensitized_value, m.original_field_code);
        continue; // FIELD_ALIAS 行不加入 mapByCode，避免误走还原逻辑
      }
      mapByCode.set(m.original_field_code, {
        strategy_type: m.strategy_type,
        strategy_params_json: m.strategy_params_json || '{}',
        original_field_name: m.original_field_name,
        original_value: m.original_value || '',
      });
    }

    // T9: 字段分级驱动的 restore 模式
    // A 类（restore_whitelist=1）：完整还原 → FULL_RESTORE
    // B 类（restore_whitelist=0, external_send_allowed=1）：保留脱敏代号+括号注释 → LABEL_ONLY
    // C 类（external_send_allowed=0）：替换为 [REDACTED] → REDACTED
    // 未分级：按原有策略逻辑处理（向后兼容）
    const classificationCache = new Map<string, { restore_whitelist: number; external_send_allowed: number }>();
    const getClassification = (fieldCode: string) => {
      if (classificationCache.has(fieldCode)) return classificationCache.get(fieldCode)!;
      try {
        const row = auditRepository.getFieldClassification(fieldCode);
        const c = row ? { restore_whitelist: row.restore_whitelist, external_send_allowed: row.external_send_allowed }
          : { restore_whitelist: -1, external_send_allowed: -1 }; // -1 = 未分级
        classificationCache.set(fieldCode, c);
        return c;
      } catch {
        return { restore_whitelist: -1, external_send_allowed: -1 };
      }
    };

    const restored = JSON.parse(JSON.stringify(modelResponseJson)) as Record<string, unknown>;

    // T9: 支持 {ref: "F_XXXXXXXX"} 结构化引用格式（将 ref 值还原为 field_code 供后续查找）
    const resolveFieldCode = (item: Record<string, unknown>): string | null => {
      if (item.field_code && typeof item.field_code === 'string') return item.field_code as string;
      if (item.ref && typeof item.ref === 'string') return item.ref as string; // 结构化引用
      return null;
    };

    // T10: 批量收集还原审计日志，统一写入
    const restoreAuditLogs: Array<{ task_id: number; field_code: string; restore_mode: 'FULL_RESTORE' | 'LABEL_ONLY' | 'REDACTED'; operator_name: string }> = [];
    // P0-#6 治理可见性：收集"无 field_classification 分级却被完整还原"的字段。
    // 说明：还原是入站方向（把 LLM 已脱敏并返回的建议复原为真实单位供专家查看），
    // 不是外发泄漏（外发由 is_external_send 过滤 + 默认 P2_AFFINE 脱敏双重把关）。
    // 但未分级字段游离于 A/B/C 治理之外，统一收集后写一条汇总审计，提示管理员补分级。
    const unclassifiedRestoreFields = new Set<string>();

    // P4-1: 无量纲化还原审计（记录 ref_source，绝不记录 ref 数值本身）
    const dimensionlessRestores: Array<{ field_code: string; ref_source: string }> = [];
    // P4-1: ref 查回——主源 dimensionless_refs 表（spec），strategy_params_json.ref 兜底
    const lookupRefForRestore = (fieldCode: string, p: Record<string, unknown>): { ref: number; source: string } | null => {
      const fromTable = fieldMappings ? null : this.lookupDimensionlessRef(taskId, fieldCode);
      if (fromTable) return fromTable;
      const r = Number(p.ref);
      if (isFinite(r) && Math.abs(r) > 1e-9) return { ref: r, source: String(p.ref_source || 'params_fallback') };
      return null;
    };

    const arrays = [
      restored.recommendations,
      restored.quality_predictions,
      restored.raw_material_requirements,
    ].filter(Boolean) as Array<Record<string, unknown>>[];

    // 通用逆变换：按脱敏策略把脱敏空间数值还原为真实物理值
    // fieldCode 仅 DIMENSIONLESS 需要（查 dimensionless_refs），其余策略参数自足
    const inverseTransform = (strategyType: string, val: number, p: Record<string, unknown>, fieldCode?: string): number | null => {
      if (!isFinite(val)) return null;
      if (strategyType === 'P2_AFFINE') {
        const a = Number(p.a); if (!a) return null;
        return Math.round(((val - (Number(p.epsilon) || 0) - (Number(p.b) || 0)) / a) * 10000) / 10000;
      }
      if (strategyType === 'BUCKINGHAM_PI') {
        if (typeof p.mean !== 'number' || typeof p.scale !== 'number') return null;
        return Math.round((p.mean + val * p.scale) * 10000) / 10000;
      }
      if (strategyType === 'P1_DEVIATION') {
        if (typeof p.target_value !== 'number' || !Number.isFinite(p.target_value) || p.target_value === 0) return null;
        const restored = p.target_value * (1 + val / 100);
        return Number.isFinite(restored) ? restored : null;
      }
      if (strategyType === 'STAT_PERTURB') {
        // V6.8 F2：统计扰动是一次已记录的平移（出境值 = 原值 + noise）。模型给出的建议值落在同一
        // 平移坐标里，扣回 noise 即「真实当前值 + 模型给出的调整量」。只认实际施加并记账的 noise；
        // 旧版工艺参数行记的是另一次抽样（noise_sample），不能拿来扣，保持不还原。
        const noise = typeof p.noise === 'number' ? p.noise : NaN;
        if (!isFinite(noise)) return null;
        return Math.round((val - noise) * 10000) / 10000;
      }
      if (strategyType === 'DIMENSIONLESS') {
        // P4-1: real = sent × ref（ref 查 dimensionless_refs，params.ref 兜底）
        if (!fieldCode) return null;
        const refInfo = lookupRefForRestore(fieldCode, p);
        if (!refInfo) return null;
        dimensionlessRestores.push({ field_code: fieldCode, ref_source: refInfo.source });
        return Math.round((val * refInfo.ref) * 10000) / 10000;
      }
      return null; // 其他策略（FPE/ALIAS）不做数值逆变换
    };

    for (const arr of arrays) {
      for (const item of arr) {
        if (!item || typeof item !== 'object') continue;

        // ── V2 嵌套 schema 分支：recommendations[i].suggestion_five_part.{action,magnitude} ──
        // 实际 LLM 响应为嵌套结构，字段标识在 action.action_target_code，数值在 magnitude.suggested_range_min/max。
        // 必须就地还原 magnitude，下游 parseRecommendations 才能读到真实物理值。
        const fp = (item as Record<string, unknown>).suggestion_five_part as Record<string, unknown> | undefined;
        if (fp && typeof fp === 'object') {
          // P2-1: 还原 evidence_fields[].field_code（图谱别名 F_xxxx → 真实 field_code；标准模式无需还原）
          const efArr = fp.evidence_fields;
          if (Array.isArray(efArr)) {
            for (const efItem of efArr as Record<string, unknown>[]) {
              if (typeof efItem.field_code === 'string' && aliasToCode.has(efItem.field_code)) {
                efItem.field_code = aliasToCode.get(efItem.field_code)!;
              }
            }
          }
          const action = (fp.action || {}) as Record<string, unknown>;
          const magnitude = (fp.magnitude || {}) as Record<string, unknown>;
          const v2Code = typeof action.action_target_code === 'string' ? action.action_target_code : null;
          if (!v2Code) { item.restoration_failed = true; continue; }

          let clsV2 = getClassification(v2Code);
          let mV2 = mapByCode.get(v2Code);

          // C 类：不还原，屏蔽数值
          if (clsV2.external_send_allowed === 0) {
            action.action_target_name = '[REDACTED]';
            magnitude.suggested_range_min = null;
            magnitude.suggested_range_max = null;
            restoreAuditLogs.push({ task_id: taskId, field_code: v2Code, restore_mode: 'REDACTED', operator_name: operatorName });
            continue;
          }
          // 图谱别名反查：若 v2Code 是 F_xxxx 形式的临时别名，
          // 通过持久化的 FIELD_ALIAS 条目还原回真实 field_code 再查 mapByCode。
          let realV2Code = v2Code; // P4-1: DIMENSIONLESS 逆变换需用真实 field_code 查 dimensionless_refs
          if (!mV2 && aliasToCode.has(v2Code)) {
            const realCode = aliasToCode.get(v2Code)!;
            realV2Code = realCode;
            mV2 = mapByCode.get(realCode);
            if (mV2) {
              // 用真实代码重新做分级判断
              const realCls = getClassification(realCode);
              Object.assign(clsV2, realCls);
            }
          }
          if (!mV2) { item.restoration_failed = true; continue; }
          const pV2 = JSON.parse(mV2.strategy_params_json || '{}') as Record<string, unknown>;

          // B 类：保留脱敏代号注释，数值不反变换
          if (clsV2.restore_whitelist === 0 && clsV2.external_send_allowed === 1) {
            action.action_target_name = `${mV2.original_field_name}（脱敏代号: ${v2Code}）`;
            // H5：显式标记「magnitude 数值仍在脱敏空间、未还原」——第二道规则据此不拿它与真实安全限值比较（比较结论是随机的），
            //   改记 SOFT 级「无法核对」。不要靠 action_target_name 里的「脱敏代号」字样判断。
            (item as Record<string, unknown>)._values_not_restored = true;
            restoreAuditLogs.push({ task_id: taskId, field_code: v2Code, restore_mode: 'LABEL_ONLY', operator_name: operatorName });
            continue;
          }

          // A 类 / 未分级：原地还原 magnitude 的 min/max
          action.action_target_name = mV2.original_field_name;
          let restoredAny = false;
          let numericRestoreFailed = false;
          for (const key of ['suggested_range_min', 'suggested_range_max']) {
            const raw = magnitude[key];
            if (raw == null) continue;
            const r = inverseTransform(mV2.strategy_type, Number(raw), pV2, realV2Code);
            if (r != null) { magnitude[key] = r; restoredAny = true; }
            else if (NUMERIC_TRANSFORM_STRATEGIES.has(mV2.strategy_type)) numericRestoreFailed = true; // 该端点保持原样，不写成 null 掩盖
          }
          // The wire label describes the *pre*-inverse coordinates. Only a unit persisted with this actual
          // transform can label its result. P1 records target_unit; legacy affine/PI mappings need re-evidence.
          if (restoredAny || numericRestoreFailed) {
            magnitude.unit = !numericRestoreFailed && mV2.strategy_type === 'P1_DEVIATION'
              && typeof pV2.target_unit === 'string' && pV2.target_unit.trim()
              ? pV2.target_unit.trim() : null;
          }
          // 逆变换斜率为负时，交换上下界及其缺失状态。输入给反的区间仍由第二道规则拦截。
          if (restoredAny && !numericRestoreFailed) {
            let slope = 1;
            if (mV2.strategy_type === 'P1_DEVIATION') slope = Number(pV2.target_value);
            else if (mV2.strategy_type === 'P2_AFFINE') slope = Number(pV2.a);
            else if (mV2.strategy_type === 'BUCKINGHAM_PI') slope = Number(pV2.scale);
            else if (mV2.strategy_type === 'DIMENSIONLESS') slope = lookupRefForRestore(realV2Code, pV2)?.ref ?? 1;
            if (slope < 0) {
              const lower = magnitude.suggested_range_min;
              magnitude.suggested_range_min = magnitude.suggested_range_max ?? null;
              magnitude.suggested_range_max = lower ?? null;
            }
          }
          // H5：数值变换类策略任一非空端点还原失败（含部分成功）→ 整条按还原失败处理，第二道规则 HARD fail-closed。
          if (numericRestoreFailed) item.restoration_failed = true;
          // 物理边界沙箱：还原后的 min/max 必须落在 safe_range 内
          // N-01：必须用 realV2Code（FIELD_ALIAS 反查后的真实 field_code）；
          // 传 F_xxxx 别名时 getFieldSafeRange 全链路 miss，clamp 静默失效且无审计。
          if (restoredAny) {
            try {
              const sr = processRepository.getFieldSafeRange(realV2Code);
              for (const key of ['suggested_range_min', 'suggested_range_max']) {
                const val = magnitude[key];
                if (typeof val !== 'number' || !isFinite(val)) continue;
                let clamped = val, of = false;
                if (sr.safe_range_min !== null && clamped < sr.safe_range_min) { clamped = sr.safe_range_min; of = true; }
                if (sr.safe_range_max !== null && clamped > sr.safe_range_max) { clamped = sr.safe_range_max; of = true; }
                if (of) {
                  magnitude[key] = clamped;
                  (item as Record<string, unknown>)._physical_overflow_clamped = true;
                  auditRepository.writeAuditLog({
                    action_code: 'CRITICAL_RECOVERY_OVERFLOW', action_target_type: 'analysis_task',
                    action_target_id: taskId, operator_name: operatorName,
                    detail_json: JSON.stringify({ field_code: v2Code, value_key: key, original_restored: val, clamped_to: clamped, safe_range_min: sr.safe_range_min, safe_range_max: sr.safe_range_max }),
                  });
                }
              }
            } catch (e) { log.warn(`[DesensitizationPipeline] V2 physical check failed for ${v2Code}: ${e}`); }
          }
          if (clsV2.restore_whitelist === 1 || (restoredAny && clsV2.restore_whitelist === -1)) {
            restoreAuditLogs.push({ task_id: taskId, field_code: v2Code, restore_mode: 'FULL_RESTORE', operator_name: operatorName });
            if (clsV2.restore_whitelist === -1) unclassifiedRestoreFields.add(v2Code); // P0-#6 治理可见性
          }
          continue; // V2 项处理完毕，跳过下方扁平路径
        }

        const fieldCode = resolveFieldCode(item);
        if (!fieldCode) { item.restoration_failed = true; continue; }
        if (item.ref) { item.field_code = fieldCode; delete item.ref; } // 将 ref 转换为 field_code

        const cls = getClassification(fieldCode);
        const m = mapByCode.get(fieldCode);

        // C 类：永不恢复，替换为 [REDACTED]
        if (cls.external_send_allowed === 0) {
          item.field_name_restored = '[REDACTED]';
          item.recommended_value_restored = '[REDACTED]';
          item.adjustment_amount_restored = '[REDACTED]';
          item.suggested_actual_restored = '[REDACTED]';
          restoreAuditLogs.push({ task_id: taskId, field_code: fieldCode, restore_mode: 'REDACTED', operator_name: operatorName });
          continue;
        }

        if (!m) { item.restoration_failed = true; continue; }
        const p = JSON.parse(m.strategy_params_json || '{}');

        // B 类（明确设置 restore_whitelist=0 且 external_send_allowed=1）：仅标签
        if (cls.restore_whitelist === 0 && cls.external_send_allowed === 1) {
          item.field_name_restored = `${m.original_field_name}（脱敏代号: ${fieldCode}）`;
          // 数值保留脱敏空间的值，不反变换
          restoreAuditLogs.push({ task_id: taskId, field_code: fieldCode, restore_mode: 'LABEL_ONLY', operator_name: operatorName });
          continue;
        }

        // A 类 或 未分级（向后兼容原有策略）：完整还原
        item.field_name_restored = m.original_field_name;
        if (m.strategy_type === 'P2_AFFINE') {
          if (item.recommended_value != null)
            item.recommended_value_restored = Math.round(((Number(item.recommended_value) - p.epsilon - p.b) / p.a) * 10000) / 10000;
          if (item.adjustment_amount != null)
            item.adjustment_amount_restored = Math.round((Number(item.adjustment_amount) / p.a) * 10000) / 10000;
        } else if (m.strategy_type === 'P1_DEVIATION') {
          if (item.suggested_deviation_rate != null)
            item.suggested_actual_restored = inverseTransform('P1_DEVIATION', Number(item.suggested_deviation_rate), p);
        } else if (m.strategy_type === 'STAT_PERTURB') {
          // V6.8 F2：平移扣回；调整量对平移不变，原样即真实调整量。
          if (item.recommended_value != null) {
            const r = inverseTransform('STAT_PERTURB', Number(item.recommended_value), p);
            if (r != null) item.recommended_value_restored = r;
          }
          if (item.adjustment_amount != null && isFinite(Number(item.adjustment_amount)) && typeof p.noise === 'number') {
            item.adjustment_amount_restored = Number(item.adjustment_amount);
          }
        } else if (m.strategy_type === 'P3_ALIAS') {
          item.alias_used = p.alias;
          item.original_name_restored = p.original_name;
        } else if (m.strategy_type === 'BUCKINGHAM_PI') {
          // DR-6: 逆变换 π → x = mean + π × scale
          // 两条路径（industrial_limits 和 sigma_fallback）逆变换公式相同，
          // mean 和 scale 均存于 extra_params_json，source 字段仅用于追溯审计
          if (item.recommended_value != null) {
            const piVal = Number(item.recommended_value);
            if (isFinite(piVal) && typeof p.mean === 'number' && typeof p.scale === 'number') {
              item.recommended_value_restored = Math.round((p.mean + piVal * p.scale) * 10000) / 10000;
              // 附加来源标注，便于下游审计（source 字段在 extra_params_json 中）
              if (p.source) item._buckingham_source = p.source;
            }
          }
          if (item.adjustment_amount != null) {
            const piAdj = Number(item.adjustment_amount);
            if (isFinite(piAdj) && typeof p.scale === 'number') {
              item.adjustment_amount_restored = Math.round((piAdj * p.scale) * 10000) / 10000;
            }
          }
        } else if (m.strategy_type === 'DIMENSIONLESS') {
          // P4-1: real = sent × ref（ref 查 dimensionless_refs，restore 审计记 ref_source）
          const refInfo = lookupRefForRestore(fieldCode, p);
          if (refInfo) {
            if (item.recommended_value != null) {
              const rv = Number(item.recommended_value);
              if (isFinite(rv)) item.recommended_value_restored = Math.round((rv * refInfo.ref) * 10000) / 10000;
            }
            if (item.adjustment_amount != null) {
              const av = Number(item.adjustment_amount);
              if (isFinite(av)) item.adjustment_amount_restored = Math.round((av * refInfo.ref) * 10000) / 10000;
            }
            dimensionlessRestores.push({ field_code: fieldCode, ref_source: refInfo.source });
          }
        } else if (m.strategy_type === 'FPE_PSEUDONYM') {
          // DR-1: FPE 伪名还原——优先查 desens_uuid_map 全局锚点表（跨任务可靠）
          // fallback 到 task_field_mappings 的 original_value（单任务内备用）
          const fpeAnchorRec = String(item.recommended_value ?? '');
          const globalRestoredRec = fpeAnchorRec
            ? desensFpeMapRepository.lookupByAnchor(fpeAnchorRec)
            : null;
          item.recommended_value_restored = globalRestoredRec ?? m.original_value ?? item.recommended_value;
          const fpeAnchorAct = String(item.suggested_actual ?? '');
          const globalRestoredAct = fpeAnchorAct
            ? desensFpeMapRepository.lookupByAnchor(fpeAnchorAct)
            : null;
          item.suggested_actual_restored = globalRestoredAct ?? m.original_value ?? item.suggested_actual;
        }

        // ── G2: 物理边界沙箱（Double-Gatekeeper 第二道门控）────────────
        // 还原后的绝对物理值必须在 process_metric_definitions.safe_range 内，
        // 越界则强制截断并写入 CRITICAL_RECOVERY_OVERFLOW 审计事件。
        try {
          const safeRange = processRepository.getFieldSafeRange(fieldCode);
          const checkField = (valueKey: string): void => {
            const rawVal = item[valueKey];
            if (typeof rawVal !== 'number' || !isFinite(rawVal)) return;
            let clamped = rawVal;
            let overflowed = false;
            if (safeRange.safe_range_min !== null && clamped < safeRange.safe_range_min) {
              clamped = safeRange.safe_range_min;
              overflowed = true;
            }
            if (safeRange.safe_range_max !== null && clamped > safeRange.safe_range_max) {
              clamped = safeRange.safe_range_max;
              overflowed = true;
            }
            if (overflowed) {
              item[valueKey] = clamped;
              item._physical_overflow_clamped = true;
              auditRepository.writeAuditLog({
                action_code: 'CRITICAL_RECOVERY_OVERFLOW',
                action_target_type: 'analysis_task',
                action_target_id: taskId,
                operator_name: operatorName,
                detail_json: JSON.stringify({
                  field_code: fieldCode,
                  value_key: valueKey,
                  original_restored: rawVal,
                  clamped_to: clamped,
                  safe_range_min: safeRange.safe_range_min,
                  safe_range_max: safeRange.safe_range_max,
                }),
              });
            }
          };
          checkField('recommended_value_restored');
          checkField('suggested_actual_restored');
          checkField('adjustment_amount_restored');
        } catch (e) {
          log.warn(`[DesensitizationPipeline] physical boundary check failed for ${fieldCode}: ${e}`);
        }

        if (cls.restore_whitelist === 1) {
          restoreAuditLogs.push({ task_id: taskId, field_code: fieldCode, restore_mode: 'FULL_RESTORE', operator_name: operatorName });
        } else if (cls.restore_whitelist === -1 && cls.external_send_allowed === -1) {
          // P0-#6 治理可见性：扁平路径此前对未分级字段既完整还原又不审计——补齐收集
          unclassifiedRestoreFields.add(fieldCode);
        }
      }
    }

    // T10: 批量写入还原审计日志
    if (restoreAuditLogs.length > 0) {
      try {
        auditRepository.batchWriteRestoreAuditLogs(restoreAuditLogs);
      } catch (e) {
        log.warn(`[DesensitizationPipeline] batchWriteRestoreAuditLogs failed:: ${e}`);
      }
    }

    // P0-#6：未分级字段被完整还原 → 写一条汇总治理审计（提示管理员补充字段分级）。
    // 不改变还原输出（避免 UX 回归），仅提供可见性信号。
    if (unclassifiedRestoreFields.size > 0) {
      try {
        auditRepository.writeAuditLog({
          action_code: 'RESTORE_UNCLASSIFIED_FIELDS',
          action_target_type: 'analysis_task',
          action_target_id: taskId,
          operator_name: operatorName,
          detail_json: JSON.stringify({
            field_codes: Array.from(unclassifiedRestoreFields),
            note: '这些字段无 field_classification 分级，已按 A 类完整还原（仅内部展示，非外发）。建议补充分级以纳入 B/C 类治理。',
          }),
        });
      } catch (e) {
        log.warn(`[DesensitizationPipeline] RESTORE_UNCLASSIFIED_FIELDS audit failed:: ${e}`);
      }
    }

    // P4-1: 无量纲化还原审计（仅记录 ref_source 来源标识，绝不记录 ref 数值本身）
    if (dimensionlessRestores.length > 0) {
      try {
        const dedup = new Map<string, string>();
        for (const d of dimensionlessRestores) dedup.set(d.field_code, d.ref_source);
        auditRepository.writeAuditLog({
          action_code: 'DIMENSIONLESS_RESTORED',
          action_target_type: 'analysis_task',
          action_target_id: taskId,
          operator_name: operatorName,
          detail_json: JSON.stringify({
            fields: [...dedup.entries()].map(([field_code, ref_source]) => ({ field_code, ref_source })),
          }),
        });
      } catch (e) {
        log.warn(`[DesensitizationPipeline] DIMENSIONLESS_RESTORED audit failed:: ${e}`);
      }
    }

    const { ruleEngineService } = require('./rule-engine-service');
    const ruleCheck = ruleEngineService.checkRestoredRecommendations(taskId, restored as unknown as { recommendations?: Array<{ field_code?: string; suggested_range_min?: number; suggested_range_max?: number }> });

    (restored as Record<string, unknown>)._rule_check_second_pass = ruleCheck;
    return { restored_json: restored, rule_check: ruleCheck };
  }

  private processLayer2(pkg: TaskContextPackage, taskId: number, ruleMaps: PipelineRuleMaps, fieldMetaMap: Map<string, FieldMeta>): void {
    const materials = pkg.layer2_raw_material as Array<Record<string, unknown>>;
    for (const mat of materials) {
      const metrics = mat.metrics as Array<Record<string, unknown>>;
      if (!metrics) continue;
      for (const m of metrics) {
        const fieldCode = m.field_code as string;
        const meta = fieldMetaMap.get(`raw_material:${fieldCode}`);
        const rule = this.lookupRule(ruleMaps, 'raw_material', fieldCode, meta?.standard_field_type, meta?.sensitivity_level);

        // P1-1：默认剥离 hist（任何无法保持归一化不变量的策略分支都不外发统计量）；
        // 仅在 P2_AFFINE / BUCKINGHAM_PI 线性分支末尾按同一映射重新挂回（见下）。
        const histStat = m.hist;
        delete m.hist;
        // V6.7 J49：窗口标准差只服务本机 ML（`{field}__std` 特征），**一律不外发**。
        // 与上面剥离 hist 同一条理由：本层的各脱敏分支都只处理主值，std 留着就会出现
        // 「均值被扰动/裁剪、标准差却是原值」——从这对数里能反推真实量级，等于白脱敏。
        delete m.fluctuation_value;

        // ── P0：C 类字段强制外发阻断（优先于一切策略，含 no_change 直传）────────
        if (this.isOutboundBlocked(fieldCode)) {
          const origStr = m.value != null ? String(m.value) : '';
          m.value = '[已屏蔽-核心机密]';
          this.saveMapping(taskId, TargetFieldCategory.RAW_MATERIAL, fieldCode,
            m.field_name as string, origStr, '[已屏蔽-核心机密]', 'P0_BLOCK', '{}');
          continue;
        }

        // ── 策略模板 P3：原值直传 ───────────────────────────────────
        if (rule && rule.strategy_type === 'no_change') {
          const origStr = m.value != null ? String(m.value) : '';
          this.saveMapping(taskId, TargetFieldCategory.RAW_MATERIAL, fieldCode,
            m.field_name as string, origStr, origStr, 'P3_PASS', '{}');
          continue;
        }

        // ── 策略模板：delete（强制屏蔽，与 P0 等效）────────────────
        if (rule && rule.strategy_type === 'delete') {
          const origStr = m.value != null ? String(m.value) : '';
          m.value = '[已屏蔽]';
          this.saveMapping(taskId, TargetFieldCategory.RAW_MATERIAL, fieldCode,
            m.field_name as string, origStr, '[已屏蔽]', 'P0_BLOCK', '{}');
          continue;
        }

        // ── 策略模板：range_clipping（数值替换为历史区间字符串）────
        if (rule && rule.strategy_type === 'range_clipping') {
          const rawVal = m.value;
          const numVal = typeof rawVal === 'number' ? rawVal : (typeof rawVal === 'string' ? parseFloat(rawVal) : NaN);
          if (!isNaN(numVal)) {
            const stats = processRepository.getHistoricalParamStats(fieldCode);
            const rangeMin = stats && stats.min != null ? Math.round(stats.min * 100) / 100 : Math.round((numVal - Math.abs(numVal) * 0.2) * 100) / 100;
            const rangeMax = stats && stats.max != null ? Math.round(stats.max * 100) / 100 : Math.round((numVal + Math.abs(numVal) * 0.2) * 100) / 100;
            const rangeStr = `[${rangeMin}, ${rangeMax}]`;
            m.value = rangeStr;
            this.saveMapping(taskId, TargetFieldCategory.RAW_MATERIAL, fieldCode,
              m.field_name as string, String(numVal), rangeStr, 'RANGE_CLIP',
              JSON.stringify({ range_min: rangeMin, range_max: rangeMax }));
          }
          continue;
        }

        // ── 策略模板：statistical_perturbation（小幅 Laplace 噪声 ε=2.0）
        if (rule && rule.strategy_type === 'statistical_perturbation') {
          const rawVal = m.value;
          const numVal = typeof rawVal === 'number' ? rawVal : (typeof rawVal === 'string' ? parseFloat(rawVal) : NaN);
          if (!isNaN(numVal)) {
            const sensitivity = Math.max(Math.abs(numVal) * 0.1, 1e-6);
            const noise = this.laplaceMechanism(sensitivity, 2.0); // ε=2.0: 更小噪声
            const perturbed = Math.round((numVal + noise) * 10000) / 10000;
            m.value = perturbed;
            this.saveMapping(taskId, TargetFieldCategory.RAW_MATERIAL, fieldCode,
              m.field_name as string, String(numVal), String(perturbed), 'STAT_PERTURB',
              JSON.stringify({ noise: Math.round(noise * 10000) / 10000, epsilon_budget: 2.0 }));
          }
          continue;
        }

        // ── P4-1: 无量纲化脱敏通道（不发绝对值，发 value/ref 比值；ref 永不外发）──
        if (rule && rule.strategy_type === 'dimensionless') {
          const rawVal = m.value;
          const numVal = typeof rawVal === 'number' ? rawVal : (typeof rawVal === 'string' ? parseFloat(rawVal) : NaN);
          if (!isNaN(numVal)) {
            const dr = this.resolveDimensionlessRef(fieldCode, this.parseRefPreference(rule));
            if (dr) {
              const origName = m.field_name as string;
              const ratio = Math.round((numVal / dr.ref) * 1e6) / 1e6;
              m.value = ratio;
              m.field_name = `${origName}_ratio（相对设计基准的比值）`;
              this.saveMapping(taskId, TargetFieldCategory.RAW_MATERIAL, fieldCode,
                origName, String(numVal), String(ratio), 'DIMENSIONLESS',
                JSON.stringify({ ref: dr.ref, ref_source: dr.source }));
              this.recordDimensionlessRef(taskId, fieldCode, dr.ref, dr.source);
              // P1-1 伴生：统计量同除 ref，比值坐标系内相对位置不变
              const h = this.mapHist(histStat, (x) => x / dr.ref);
              if (h) m.hist = h;
            } else {
              // 三源皆缺 → 自动降级 P1 统计扰动（degraded_from 标记供预览/审计可见说明）
              const sensitivity = Math.max(Math.abs(numVal) * 0.1, 1e-6);
              const noise = this.laplaceMechanism(sensitivity, 2.0);
              const perturbed = Math.round((numVal + noise) * 10000) / 10000;
              m.value = perturbed;
              this.saveMapping(taskId, TargetFieldCategory.RAW_MATERIAL, fieldCode,
                m.field_name as string, String(numVal), String(perturbed), 'STAT_PERTURB',
                JSON.stringify({ noise: Math.round(noise * 10000) / 10000, epsilon_budget: 2.0, degraded_from: 'dimensionless', degrade_reason: '设计值/物理极值/历史P50均缺失' }));
            }
          }
          continue;
        }

        // ── G5: Buckingham π 无量纲化同构脱敏 ──────────────────────────
        if (rule && rule.strategy_type === 'buckingham_pi') {
          const rawVal = m.value;
          const numVal = typeof rawVal === 'number' ? rawVal : (typeof rawVal === 'string' ? parseFloat(rawVal) : NaN);
          if (!isNaN(numVal)) {
            const bpi = this.computeStandardizedDimensionless(fieldCode, numVal);
            m.value = bpi.pi;
            this.saveMapping(taskId, TargetFieldCategory.RAW_MATERIAL, fieldCode,
              m.field_name as string, String(numVal), String(bpi.pi), 'BUCKINGHAM_PI',
              JSON.stringify({ mean: bpi.mean, scale: bpi.scale, source: bpi.source }));
            // P1-1：统计量套同一 π 映射 (x−mean)/scale，归一化位置不变
            const h = this.mapHist(histStat, (x) => (x - bpi.mean) / bpi.scale);
            if (h) m.hist = h;
          }
          continue;
        }

        // ── G8: 格式保留加密伪名（FPE Pseudonym）────────────────────────
        if (rule && rule.strategy_type === 'fpe_pseudonym') {
          const origStr = m.value != null ? String(m.value) : '';
          const fpePseudo = this._getOrCreateFpePseudonym(fieldCode, origStr);
          m.value = fpePseudo;
          this.saveMapping(taskId, TargetFieldCategory.RAW_MATERIAL, fieldCode,
            m.field_name as string, origStr, fpePseudo, 'FPE_PSEUDONYM',
            JSON.stringify({ pseudonym: fpePseudo, field_code: fieldCode }));
          continue;
        }

        // ── 策略模板：hmac_pseudonym（HMAC 稳定伪名）──────────────────
        if (rule && rule.strategy_type === 'hmac_pseudonym') {
          const origStr = m.value != null ? String(m.value) : '';
          const pseudonym = this.computeHmacPseudonym(fieldCode, origStr);
          m.value = pseudonym;
          this.saveMapping(taskId, TargetFieldCategory.RAW_MATERIAL, fieldCode,
            m.field_name as string, origStr, pseudonym, 'HMAC_PSEUDONYM',
            JSON.stringify({ pseudonym, field_code: fieldCode }));
          continue;
        }

        // ── 策略模板 P0：屏蔽（特定策略优先，无匹配策略时按 allow_external_send）──
        if (rule && !rule.allow_external_send) {
          const origStr = m.value != null ? String(m.value) : '';
          m.value = '[已屏蔽]';
          this.saveMapping(taskId, TargetFieldCategory.RAW_MATERIAL, fieldCode,
            m.field_name as string, origStr, '[已屏蔽]', 'P0_BLOCK', '{}');
          continue;
        }

        // ── 默认：P2_AFFINE（仿射变换 + Laplace 噪声）──────────────
        const val = m.value;
        if (typeof val === 'number') {
          const params = this.getAffineParams(fieldCode, val, taskId);
          const desensitized = params.a * val + params.b + params.epsilon;
          this.saveMapping(taskId, TargetFieldCategory.RAW_MATERIAL, fieldCode,
            m.field_name as string, String(val), desensitized.toFixed(4),
            'P2_AFFINE', JSON.stringify({ a: params.a, b: params.b, epsilon: params.epsilon, hist_mean: val, hist_std: (params.a > 0 ? 1 / (3 * params.a) : 1), unit_type_group: 'material' }));
          m.value = Math.round(desensitized * 10000) / 10000;
          // P1-1：统计量套同一仿射 a·x+b+ε，归一化位置不变
          const h = this.mapHist(histStat, (x) => params.a * x + params.b + params.epsilon);
          if (h) m.hist = h;
        } else if (typeof val === 'string' && val.length > 0 && !isNaN(Number(val))) {
          const numVal = Number(val);
          const params = this.getAffineParams(fieldCode, numVal, taskId);
          const desensitized = params.a * numVal + params.b + params.epsilon;
          this.saveMapping(taskId, TargetFieldCategory.RAW_MATERIAL, fieldCode,
            m.field_name as string, val, desensitized.toFixed(4),
            'P2_AFFINE', JSON.stringify({ a: params.a, b: params.b, epsilon: params.epsilon, hist_mean: numVal, hist_std: (params.a > 0 ? 1 / (3 * params.a) : 1), unit_type_group: 'material' }));
          m.value = Math.round(desensitized * 10000) / 10000;
          const h = this.mapHist(histStat, (x) => params.a * x + params.b + params.epsilon);
          if (h) m.hist = h;
        }
      }
    }
  }

  private processLayer3(pkg: TaskContextPackage, taskId: number, ruleMaps: PipelineRuleMaps, fieldMetaMap: Map<string, FieldMeta>): void {
    const areas = pkg.layer3_process_dynamic as Array<Record<string, unknown>>;
    for (const area of areas) {
      const stages = area.stages as Array<Record<string, unknown>>;
      if (!stages) continue;
      for (const stage of stages) {
        const units = stage.units as Array<Record<string, unknown>>;
        if (!units) continue;
        for (const unit of units) {
          const metrics = unit.metrics as Array<Record<string, unknown>>;
          if (!metrics) continue;
          for (const m of metrics) {
            const fieldCode = m.field_code as string;
            const meta = fieldMetaMap.get(`metric:${fieldCode}`);
            const rule = this.lookupRule(ruleMaps, 'metric', fieldCode, meta?.standard_field_type, meta?.sensitivity_level);
            // V6.8 F2：工艺参数是大模型给出调整建议的对象，不用统计扰动（六个量各自独立加噪、
            // 噪声按 |值|×10% 对 ℃ 这类区间标度无物理意义，建议值还原不回真实坐标）。
            // 命中 P1（显式规则或无量纲化缺基准降级）时回落到下方可精确还原的默认仿射，并记下原因。
            let p1RefusedReason: string | null = null;

            // P1-1：默认剥离 hist；仅 P2_AFFINE / BUCKINGHAM_PI 线性分支末尾按同一映射挂回。
            const histStat = m.hist;
            delete m.hist;
            const fluctuation = m.fluctuation_value;
            delete m.fluctuation_value;

            // ── P0：C 类字段强制外发阻断（优先于一切策略，含 no_change 直传）────────
            if (this.isOutboundBlocked(fieldCode)) {
              const origStr = m.actual_value != null ? String(m.actual_value) : '';
              m.actual_value = '[已屏蔽-核心机密]';
              m.setpoint_value = '[已屏蔽-核心机密]';
              m.average_value = '[已屏蔽-核心机密]';
              m.max_value = '[已屏蔽-核心机密]';
              m.min_value = '[已屏蔽-核心机密]';
              this.saveMapping(taskId, TargetFieldCategory.METRIC, fieldCode,
                m.field_name as string, origStr, '[已屏蔽-核心机密]', 'P0_BLOCK', '{}');
              continue;
            }

            // ── 策略模板 P3：原值直传（无视 is_external_send）────────
            if (rule && rule.strategy_type === 'no_change') {
              const origStr = m.actual_value != null ? String(m.actual_value) : '';
              this.saveMapping(taskId, TargetFieldCategory.METRIC, fieldCode,
                m.field_name as string, origStr, origStr, 'P3_PASS', '{}');
              continue;
            }

            // ── 策略模板：delete（强制屏蔽）──────────────────────────
            if (rule && rule.strategy_type === 'delete') {
              m.actual_value = '[已屏蔽-核心机密]';
              m.setpoint_value = '[已屏蔽-核心机密]';
              m.average_value = '[已屏蔽-核心机密]';
              m.max_value = '[已屏蔽-核心机密]';
              m.min_value = '[已屏蔽-核心机密]';
              this.saveMapping(taskId, TargetFieldCategory.METRIC, fieldCode,
                m.field_name as string, '', '[已屏蔽-核心机密]', 'P0_BLOCK', '{}');
              continue;
            }

            // ── 策略模板：range_clipping（数值替换为历史区间）───────
            if (rule && rule.strategy_type === 'range_clipping') {
              const actualNum = typeof m.actual_value === 'number' ? m.actual_value : null;
              if (actualNum !== null) {
                const stats = processRepository.getHistoricalParamStats(fieldCode);
                const rangeMin = stats && stats.min != null ? Math.round(stats.min * 100) / 100 : Math.round((actualNum - Math.abs(actualNum) * 0.2) * 100) / 100;
                const rangeMax = stats && stats.max != null ? Math.round(stats.max * 100) / 100 : Math.round((actualNum + Math.abs(actualNum) * 0.2) * 100) / 100;
                const rangeStr = `[${rangeMin}, ${rangeMax}]`;
                m.actual_value = rangeStr;
                m.setpoint_value = typeof m.setpoint_value === 'number' ? rangeStr : m.setpoint_value;
                m.average_value = typeof m.average_value === 'number' ? rangeStr : m.average_value;
                m.max_value = typeof m.max_value === 'number' ? String(rangeMax) : m.max_value;
                m.min_value = typeof m.min_value === 'number' ? String(rangeMin) : m.min_value;
                this.saveMapping(taskId, TargetFieldCategory.METRIC, fieldCode,
                  m.field_name as string, String(actualNum), rangeStr, 'RANGE_CLIP',
                  JSON.stringify({ range_min: rangeMin, range_max: rangeMax }));
              }
              continue;
            }

            // ── 策略模板：statistical_perturbation —— V6.8 F2：工艺参数不适用，回落默认仿射 ──
            if (rule && rule.strategy_type === 'statistical_perturbation') {
              p1RefusedReason = 'rule_statistical_perturbation';
            }

            // ── P4-1: 无量纲化脱敏通道（全部数值键同除 ref，同一坐标系）──────
            if (rule && rule.strategy_type === 'dimensionless') {
              const rawVal = m.actual_value;
              const numVal = typeof rawVal === 'number' ? rawVal : (typeof rawVal === 'string' ? parseFloat(rawVal) : NaN);
              if (!isNaN(numVal)) {
                const dr = this.resolveDimensionlessRef(fieldCode, this.parseRefPreference(rule));
                const metricFields = ['actual_value', 'setpoint_value', 'average_value', 'max_value', 'min_value'] as const;
                if (dr) {
                  const origName = m.field_name as string;
                  for (const field of metricFields) {
                    const fv = m[field];
                    if (typeof fv === 'number' && isFinite(fv)) {
                      m[field] = Math.round((fv / dr.ref) * 1e6) / 1e6;
                    }
                  }
                  if (typeof fluctuation === 'number' && Number.isFinite(fluctuation) && fluctuation >= 0) {
                    m.fluctuation_value = Math.round((fluctuation / Math.abs(dr.ref)) * 1e6) / 1e6;
                  }
                  m.field_name = `${origName}_ratio（相对设计基准的比值）`;
                  this.saveMapping(taskId, TargetFieldCategory.METRIC, fieldCode,
                    origName, String(numVal), String(m.actual_value), 'DIMENSIONLESS',
                    JSON.stringify({ ref: dr.ref, ref_source: dr.source }));
                  this.recordDimensionlessRef(taskId, fieldCode, dr.ref, dr.source);
                  // P1-1 伴生：统计量同除 ref
                  const h = this.mapHist(histStat, (x) => x / dr.ref);
                  if (h) m.hist = h;
                  continue;
                }
                // V6.8 F2：设计值/物理极值/历史P50均缺失——工艺参数不降级为统计扰动，回落默认仿射。
                p1RefusedReason = 'dimensionless_no_ref';
              } else {
                continue;
              }
            }

            // ── G5: Buckingham π 无量纲化同构脱敏 ──────────────────────────
            if (rule && rule.strategy_type === 'buckingham_pi') {
              const rawVal = m.actual_value;
              const numVal = typeof rawVal === 'number' ? rawVal : (typeof rawVal === 'string' ? parseFloat(rawVal) : NaN);
              if (!isNaN(numVal)) {
            const bpi = this.computeStandardizedDimensionless(fieldCode, numVal);
                m.actual_value = bpi.pi;
                this.saveMapping(taskId, TargetFieldCategory.METRIC, fieldCode,
                  m.field_name as string, String(numVal), String(bpi.pi), 'BUCKINGHAM_PI',
                  JSON.stringify({ mean: bpi.mean, scale: bpi.scale, source: bpi.source }));
                // P1-1：统计量套同一 π 映射，归一化位置不变
                const h = this.mapHist(histStat, (x) => (x - bpi.mean) / bpi.scale);
                if (h) m.hist = h;
              }
              continue;
            }

            // ── G8: 格式保留加密伪名（FPE Pseudonym）────────────────────────
            if (rule && rule.strategy_type === 'fpe_pseudonym') {
              const origStr = m.actual_value != null ? String(m.actual_value) : '';
              const fpePseudo = this._getOrCreateFpePseudonym(fieldCode, origStr);
              m.actual_value = fpePseudo;
              this.saveMapping(taskId, TargetFieldCategory.METRIC, fieldCode,
                m.field_name as string, origStr, fpePseudo, 'FPE_PSEUDONYM',
                JSON.stringify({ pseudonym: fpePseudo, field_code: fieldCode }));
              continue;
            }

            // ── 策略模板：hmac_pseudonym（HMAC 稳定伪名，适用于工艺参数标识符）──
            if (rule && rule.strategy_type === 'hmac_pseudonym') {
              const origStr = m.actual_value != null ? String(m.actual_value) : '';
              const pseudonym = this.computeHmacPseudonym(fieldCode, origStr);
              m.actual_value = pseudonym;
              this.saveMapping(taskId, TargetFieldCategory.METRIC, fieldCode,
                m.field_name as string, origStr, pseudonym, 'HMAC_PSEUDONYM',
                JSON.stringify({ pseudonym, field_code: fieldCode }));
              continue;
            }

            // ── 策略模板 P0：强制屏蔽（特定策略优先，无匹配策略时兜底）──
            if (rule && !rule.allow_external_send) {
              m.actual_value = '[已屏蔽-核心机密]';
              m.setpoint_value = '[已屏蔽-核心机密]';
              m.average_value = '[已屏蔽-核心机密]';
              m.max_value = '[已屏蔽-核心机密]';
              m.min_value = '[已屏蔽-核心机密]';
              this.saveMapping(taskId, TargetFieldCategory.METRIC, fieldCode,
                m.field_name as string, '', '[已屏蔽-核心机密]', 'P0_BLOCK', '{}');
              continue;
            }

            // ── 默认：按 is_external_send 决定 P0 屏蔽 or P2_AFFINE ─
            if (!m.is_external_send) {
              m.actual_value = '[已屏蔽-核心机密]';
              m.setpoint_value = '[已屏蔽-核心机密]';
              m.average_value = '[已屏蔽-核心机密]';
              m.max_value = '[已屏蔽-核心机密]';
              m.min_value = '[已屏蔽-核心机密]';
              this.saveMapping(taskId, TargetFieldCategory.METRIC, fieldCode,
                m.field_name as string, '', '[已屏蔽-核心机密]', 'P0_BLOCK', '{}');
              continue;
            }
            const actualVal = m.actual_value as number | null;
            if (typeof actualVal === 'number') {
              const params = this.getAffineParams(fieldCode, actualVal, taskId);
              const fields = ['actual_value', 'setpoint_value', 'average_value', 'max_value', 'min_value'] as const;
              for (const field of fields) {
                const val = m[field] as number | null;
                if (typeof val === 'number') {
                  const desensitized = params.a * val + params.b + params.epsilon;
                  m[field] = Math.round(desensitized * 10000) / 10000;
                }
              }
              // V6.8 Z1 ⑯：窗口标准差是离散度，平移不变——只乘 |a|。此前与实测值同套 a·x+b+ε，
              // 装机出境里电耗波动成了 -6267.96（负的标准差），模型拿到的是无意义的数。
              if (typeof fluctuation === 'number' && Number.isFinite(fluctuation) && fluctuation >= 0) {
                m.fluctuation_value = Math.round(Math.abs(params.a) * fluctuation * 10000) / 10000;
              }
              this.saveMapping(taskId, TargetFieldCategory.METRIC, fieldCode,
                m.field_name as string, String(actualVal), String(m.actual_value),
                'P2_AFFINE', JSON.stringify({ a: params.a, b: params.b, epsilon: params.epsilon, hist_mean: actualVal, hist_std: (params.a > 0 ? 1 / (3 * params.a) : 1), unit_type_group: 'process',
                  ...(p1RefusedReason ? { p1_refused: p1RefusedReason } : {}) }));
              // P1-1：统计量套同一仿射 a·x+b+ε（与上方 actual_value 等字段同参数），归一化位置不变
              const h = this.mapHist(histStat, (x) => params.a * x + params.b + params.epsilon);
              if (h) m.hist = h;
            }
            if (m.process_state && typeof m.process_state === 'string') {
              const original = m.process_state;
              const desensitizedState = this.desensitizeProcessStateText(m.process_state);
              this.saveMapping(taskId, TargetFieldCategory.METRIC, `${fieldCode}_state`,
                `${m.field_name}_状态` as string, original, desensitizedState,
                'P3_ALIAS', JSON.stringify({ alias: desensitizedState, original_name: original, role_label: m.field_name + '（单元状态）' }));
              m.process_state = desensitizedState;
            }
          }
        }
      }
    }
  }

  private processLayer4(pkg: TaskContextPackage, taskId: number, ruleMaps: PipelineRuleMaps, fieldMetaMap: Map<string, FieldMeta>): void {
    const results = pkg.layer4_intermediate as Array<Record<string, unknown>>;
    for (const r of results) {
      // V6.7 J49：同 layer2——窗口标准差只服务本机 ML，不外发。
      delete r.fluctuation_value;
      const resultCode = r.result_code as string;
      const meta = fieldMetaMap.get(`result:${resultCode}`);
      const rule = this.lookupRule(ruleMaps, 'result', resultCode, meta?.standard_field_type, meta?.sensitivity_level);

      // ── P0：C 类字段强制外发阻断（优先于一切策略，含 no_change 直传）────────
      if (this.isOutboundBlocked(resultCode)) {
        const origStr = r.current_value != null ? String(r.current_value) : '';
        r.current_value = '[已屏蔽-核心机密]';
        r.target_value = '[已屏蔽-核心机密]';
        this.saveMapping(taskId, TargetFieldCategory.RESULT, resultCode,
          r.result_name as string, origStr, '[已屏蔽-核心机密]', 'P0_BLOCK', '{}');
        continue;
      }

      // ── 策略模板 P3：原值直传（不做偏差率转换）──────────────────
      if (rule && rule.strategy_type === 'no_change') {
        const origStr = r.current_value != null ? String(r.current_value) : '';
        this.saveMapping(taskId, TargetFieldCategory.RESULT, resultCode,
          r.result_name as string, origStr, origStr, 'P3_PASS', '{}');
        continue;
      }

      // ── 策略模板：delete（强制屏蔽）──────────────────────────────
      if (rule && rule.strategy_type === 'delete') {
        const origStr = r.current_value != null ? String(r.current_value) : '';
        r.current_value = '[已屏蔽]';
        r.target_value = '[已屏蔽]';
        this.saveMapping(taskId, TargetFieldCategory.RESULT, resultCode,
          r.result_name as string, origStr, '[已屏蔽]', 'P0_BLOCK', '{}');
        continue;
      }

      // ── 策略模板：range_clipping（数值替换为区间）────────────────
      if (rule && rule.strategy_type === 'range_clipping') {
        const current = r.current_value as number | null;
        if (typeof current === 'number') {
          const stats = processRepository.getHistoricalParamStats(resultCode);
          const rangeMin = stats && stats.min != null ? Math.round(stats.min * 100) / 100 : Math.round((current - Math.abs(current) * 0.2) * 100) / 100;
          const rangeMax = stats && stats.max != null ? Math.round(stats.max * 100) / 100 : Math.round((current + Math.abs(current) * 0.2) * 100) / 100;
          const rangeStr = `[${rangeMin}, ${rangeMax}]`;
          r.current_value = rangeStr;
          this.saveMapping(taskId, TargetFieldCategory.RESULT, resultCode,
            r.result_name as string, String(current), rangeStr, 'RANGE_CLIP',
            JSON.stringify({ range_min: rangeMin, range_max: rangeMax }));
        }
        continue;
      }

      // ── 策略模板：statistical_perturbation（小幅噪声）────────────
      if (rule && rule.strategy_type === 'statistical_perturbation') {
        const current = r.current_value as number | null;
        if (typeof current === 'number') {
          const sensitivity = Math.max(Math.abs(current) * 0.1, 1e-6);
          const noise = this.laplaceMechanism(sensitivity, 2.0);
          const perturbed = Math.round((current + noise) * 10000) / 10000;
          r.current_value = perturbed;
          this.saveMapping(taskId, TargetFieldCategory.RESULT, resultCode,
            r.result_name as string, String(current), String(perturbed), 'STAT_PERTURB',
            JSON.stringify({ noise: Math.round(noise * 10000) / 10000, epsilon_budget: 2.0 }));
        }
        continue;
      }

      // ── P4-1: 无量纲化脱敏通道（current/target 同除 ref，绝对值完全隐藏）────
      if (rule && rule.strategy_type === 'dimensionless') {
        const rawVal = r.current_value;
        const numVal = typeof rawVal === 'number' ? rawVal : (typeof rawVal === 'string' ? parseFloat(rawVal) : NaN);
        if (!isNaN(numVal)) {
          const dr = this.resolveDimensionlessRef(resultCode, this.parseRefPreference(rule));
          if (dr) {
            const origName = r.result_name as string;
            r.current_value = Math.round((numVal / dr.ref) * 1e6) / 1e6;
            if (typeof r.target_value === 'number' && isFinite(r.target_value)) {
              r.target_value = Math.round((r.target_value / dr.ref) * 1e6) / 1e6;
            }
            r.result_name = `${origName}_ratio（相对设计基准的比值）`;
            this.saveMapping(taskId, TargetFieldCategory.RESULT, resultCode,
              origName, String(numVal), String(r.current_value), 'DIMENSIONLESS',
              JSON.stringify({ ref: dr.ref, ref_source: dr.source }));
            this.recordDimensionlessRef(taskId, resultCode, dr.ref, dr.source);
          } else {
            const sensitivity = Math.max(Math.abs(numVal) * 0.1, 1e-6);
            const noise = this.laplaceMechanism(sensitivity, 2.0);
            const perturbed = Math.round((numVal + noise) * 10000) / 10000;
            r.current_value = perturbed;
            this.saveMapping(taskId, TargetFieldCategory.RESULT, resultCode,
              r.result_name as string, String(numVal), String(perturbed), 'STAT_PERTURB',
              JSON.stringify({ noise: Math.round(noise * 10000) / 10000, epsilon_budget: 2.0, degraded_from: 'dimensionless', degrade_reason: '设计值/物理极值/历史P50均缺失' }));
          }
        }
        continue;
      }

      // ── G5: Buckingham π 无量纲化同构脱敏 ──────────────────────────
      if (rule && rule.strategy_type === 'buckingham_pi') {
        const rawVal = r.current_value;
        const numVal = typeof rawVal === 'number' ? rawVal : (typeof rawVal === 'string' ? parseFloat(rawVal) : NaN);
        if (!isNaN(numVal)) {
          const bpi = this.computeStandardizedDimensionless(resultCode, numVal);
          r.current_value = bpi.pi;
          this.saveMapping(taskId, TargetFieldCategory.RESULT, resultCode,
            r.result_name as string, String(numVal), String(bpi.pi), 'BUCKINGHAM_PI',
            JSON.stringify({ mean: bpi.mean, scale: bpi.scale, source: bpi.source }));
        }
        continue;
      }

      // ── G8: 格式保留加密伪名（FPE Pseudonym）────────────────────────
      if (rule && rule.strategy_type === 'fpe_pseudonym') {
        const origStr = r.current_value != null ? String(r.current_value) : '';
        const fpePseudo = this.computeFpePseudonym(resultCode, origStr);
        r.current_value = fpePseudo;
        this.saveMapping(taskId, TargetFieldCategory.RESULT, resultCode,
          r.result_name as string, origStr, fpePseudo, 'FPE_PSEUDONYM',
          JSON.stringify({ pseudonym: fpePseudo, field_code: resultCode }));
        continue;
      }

      // ── 策略模板：hmac_pseudonym（HMAC 稳定伪名）──────────────────
      if (rule && rule.strategy_type === 'hmac_pseudonym') {
        const origStr = r.current_value != null ? String(r.current_value) : '';
        const pseudonym = this.computeHmacPseudonym(resultCode, origStr);
        r.current_value = pseudonym;
        this.saveMapping(taskId, TargetFieldCategory.RESULT, resultCode,
          r.result_name as string, origStr, pseudonym, 'HMAC_PSEUDONYM',
          JSON.stringify({ pseudonym, field_code: resultCode }));
        continue;
      }

      // ── 策略模板 P0：屏蔽（特定策略优先，无匹配策略时兜底）────────
      if (rule && !rule.allow_external_send) {
        const origStr = r.current_value != null ? String(r.current_value) : '';
        r.current_value = '[已屏蔽]';
        r.target_value = '[已屏蔽]';
        this.saveMapping(taskId, TargetFieldCategory.RESULT, resultCode,
          r.result_name as string, origStr, '[已屏蔽]', 'P0_BLOCK', '{}');
        continue;
      }

      // ── 默认：P1_DEVIATION（转换为相对目标的偏差率）──────────────
      const current = r.current_value as number | null;
      const target = r.target_value as number | null;
      if (typeof current === 'number' && typeof target === 'number' && target !== 0) {
        const deviationRate = (current - target) / target;
        r.current_value = `相对偏差 ${(deviationRate * 100).toFixed(1)}%`;
        this.saveMapping(taskId, TargetFieldCategory.RESULT, resultCode,
          r.result_name as string, String(current), r.current_value as string,
          'P1_DEVIATION', JSON.stringify({ target_value: target, target_unit: r.unit as string || '', deviation_rate: Math.round(deviationRate * 10000) / 10000, deviation_display: r.current_value as string }));
      } else {
        this.applyUntargetedResultDefault(taskId, TargetFieldCategory.RESULT, resultCode, r, 'result_name');
      }
    }
  }

  /**
   * V6.8 Z1：阶段结果/产品指标的默认策略原本只有「相对目标的偏差率」一种。没有目标值时
   * 既不变换也不留映射，数值原样留在上下文里：发送前的策略覆盖检查因此整单阻断，
   * 预览却把它显示成「已扰动」（装机实测：29 个字段里 12 个如此，全是无目标值的结果）。
   * 无目标值时按设计值或极值中点转为比值（不用历史 P50，见方法内说明），绝对值不出境；
   * 基准也缺失时降级为 Laplace 扰动（与无量纲化降级同一参数）；非数值结果一律屏蔽。
   */
  private applyUntargetedResultDefault(
    taskId: number,
    category: TargetFieldCategory,
    fieldCode: string,
    item: Record<string, unknown>,
    nameKey: 'result_name' | 'field_name',
  ): void {
    const rawVal = item.current_value;
    const origName = String(item[nameKey] ?? fieldCode);
    const numVal = typeof rawVal === 'number' ? rawVal : (typeof rawVal === 'string' ? parseFloat(rawVal) : NaN);
    if (!Number.isFinite(numVal)) {
      const origStr = rawVal == null ? '' : String(rawVal);
      if (origStr !== '') item.current_value = '[已屏蔽]';
      this.saveMapping(taskId, category, fieldCode, origName, origStr, origStr === '' ? '' : '[已屏蔽]',
        'P0_BLOCK', JSON.stringify({ default_reason: origStr === '' ? 'no_value' : 'no_target_non_numeric' }));
      return;
    }
    // V6.8 Z1 ⑫：默认策略不用历史 P50 作基准。单批导入时 P50 就出自这批数据本身，比值恒≈1.000，
    // 装机外发预览里 12 项产品/结果全是 1.00x，模型读不出任何水平信息；只认设计值/极值中点，
    // 否则走 Laplace 扰动（保留量级）。显式配置的 dimensionless 规则仍按原口径（含 P50）。
    const resolved = this.resolveDimensionlessRef(fieldCode, null);
    const dr = resolved && resolved.source !== 'hist_p50' ? resolved : null;
    if (dr) {
      item.current_value = Math.round((numVal / dr.ref) * 1e6) / 1e6;
      item[nameKey] = `${origName}_ratio（相对设计基准的比值）`;
      this.saveMapping(taskId, category, fieldCode, origName, String(numVal), String(item.current_value),
        'DIMENSIONLESS', JSON.stringify({ ref: dr.ref, ref_source: dr.source, default_reason: 'no_target' }));
      this.recordDimensionlessRef(taskId, fieldCode, dr.ref, dr.source);
      return;
    }
    const sensitivity = Math.max(Math.abs(numVal) * 0.1, 1e-6);
    const noise = this.laplaceMechanism(sensitivity, 2.0);
    const perturbed = Math.round((numVal + noise) * 10000) / 10000;
    item.current_value = perturbed;
    this.saveMapping(taskId, category, fieldCode, origName, String(numVal), String(perturbed),
      'STAT_PERTURB', JSON.stringify({ noise: Math.round(noise * 10000) / 10000, epsilon_budget: 2.0, default_reason: 'no_target_no_ref' }));
  }

  private processLayer5(pkg: TaskContextPackage, taskId: number, ruleMaps: PipelineRuleMaps, fieldMetaMap: Map<string, FieldMeta>): void {
    const products = pkg.layer5_product_quality as Array<Record<string, unknown>>;
    // V6.8 Z1：产品层同时带 current_value 与 actual_value（二者都取自同一实测值），各策略分支只改
    // 前者——装机外发预览里 9 个产品指标的全精度原值经 actual_value 出境，被兜底扫描拦下。
    // 处理完后：actual_value 与原 current_value 相同则同步为出境值；不同的交给残留清扫变换或剔除。
    const originalCurrent = new Map<Record<string, unknown>, unknown>(products.map(p => [p, p.current_value]));
    try { this.processLayer5Values(products, taskId, ruleMaps, fieldMetaMap); }
    finally {
      for (const p of products) {
        const orig = originalCurrent.get(p);
        if (typeof p.actual_value !== 'number' || !Number.isFinite(p.actual_value)) continue;
        if (typeof orig === 'number' && p.actual_value === orig) {
          p.actual_value = p.current_value;
        } else {
          // 与主值不同的实测值：按该字段本次策略同一变换，取不到就剔除，绝不留原值。
          const mapped = this.desensitizeBoundValue(taskId, String(p.field_code || ''), p.actual_value);
          p.actual_value = mapped === null ? '[已剔除-无可用脱敏映射]' : mapped;
        }
      }
    }
  }

  private processLayer5Values(products: Array<Record<string, unknown>>, taskId: number, ruleMaps: PipelineRuleMaps, fieldMetaMap: Map<string, FieldMeta>): void {
    for (const p of products) {
      // V6.7 J49：同 layer2——窗口标准差只服务本机 ML，不外发。
      delete p.fluctuation_value;
      const fieldCode = p.field_code as string;
      const meta = fieldMetaMap.get(`product:${fieldCode}`);
      const rule = this.lookupRule(ruleMaps, 'product', fieldCode, meta?.standard_field_type, meta?.sensitivity_level);

      // ── P0：C 类字段强制外发阻断（优先于一切策略，含 no_change 直传）────────
      if (this.isOutboundBlocked(fieldCode)) {
        const origStr = p.current_value != null ? String(p.current_value) : '';
        p.current_value = '[已屏蔽-核心机密]';
        p.target_value = '[已屏蔽-核心机密]';
        this.saveMapping(taskId, TargetFieldCategory.PRODUCT, fieldCode,
          p.field_name as string, origStr, '[已屏蔽-核心机密]', 'P0_BLOCK', '{}');
        continue;
      }

      // ── 策略模板 P3：原值直传 ──────────────────────────────────────
      if (rule && rule.strategy_type === 'no_change') {
        const origStr = p.current_value != null ? String(p.current_value) : '';
        this.saveMapping(taskId, TargetFieldCategory.PRODUCT, fieldCode,
          p.field_name as string, origStr, origStr, 'P3_PASS', '{}');
        continue;
      }

      // ── 策略模板：delete（强制屏蔽）──────────────────────────────
      if (rule && rule.strategy_type === 'delete') {
        const origStr = p.current_value != null ? String(p.current_value) : '';
        p.current_value = '[已屏蔽]';
        p.target_value = '[已屏蔽]';
        this.saveMapping(taskId, TargetFieldCategory.PRODUCT, fieldCode,
          p.field_name as string, origStr, '[已屏蔽]', 'P0_BLOCK', '{}');
        continue;
      }

      // ── 策略模板：range_clipping（数值替换为区间）────────────────
      if (rule && rule.strategy_type === 'range_clipping') {
        const current = p.current_value as number | null;
        if (typeof current === 'number') {
          const stats = processRepository.getHistoricalParamStats(fieldCode);
          const rangeMin = stats && stats.min != null ? Math.round(stats.min * 100) / 100 : Math.round((current - Math.abs(current) * 0.2) * 100) / 100;
          const rangeMax = stats && stats.max != null ? Math.round(stats.max * 100) / 100 : Math.round((current + Math.abs(current) * 0.2) * 100) / 100;
          const rangeStr = `[${rangeMin}, ${rangeMax}]`;
          p.current_value = rangeStr;
          this.saveMapping(taskId, TargetFieldCategory.PRODUCT, fieldCode,
            p.field_name as string, String(current), rangeStr, 'RANGE_CLIP',
            JSON.stringify({ range_min: rangeMin, range_max: rangeMax }));
        }
        continue;
      }

      // ── 策略模板：statistical_perturbation（小幅噪声）────────────
      if (rule && rule.strategy_type === 'statistical_perturbation') {
        const current = p.current_value as number | null;
        if (typeof current === 'number') {
          const sensitivity = Math.max(Math.abs(current) * 0.1, 1e-6);
          const noise = this.laplaceMechanism(sensitivity, 2.0);
          const perturbed = Math.round((current + noise) * 10000) / 10000;
          p.current_value = perturbed;
          this.saveMapping(taskId, TargetFieldCategory.PRODUCT, fieldCode,
            p.field_name as string, String(current), String(perturbed), 'STAT_PERTURB',
            JSON.stringify({ noise: Math.round(noise * 10000) / 10000, epsilon_budget: 2.0 }));
        }
        continue;
      }

      // ── P4-1: 无量纲化脱敏通道（current/target 同除 ref，绝对值完全隐藏）────
      if (rule && rule.strategy_type === 'dimensionless') {
        const rawVal = p.current_value;
        const numVal = typeof rawVal === 'number' ? rawVal : (typeof rawVal === 'string' ? parseFloat(rawVal) : NaN);
        if (!isNaN(numVal)) {
          const dr = this.resolveDimensionlessRef(fieldCode, this.parseRefPreference(rule));
          if (dr) {
            const origName = p.field_name as string;
            p.current_value = Math.round((numVal / dr.ref) * 1e6) / 1e6;
            if (typeof p.target_value === 'number' && isFinite(p.target_value)) {
              p.target_value = Math.round((p.target_value / dr.ref) * 1e6) / 1e6;
            }
            p.field_name = `${origName}_ratio（相对设计基准的比值）`;
            this.saveMapping(taskId, TargetFieldCategory.PRODUCT, fieldCode,
              origName, String(numVal), String(p.current_value), 'DIMENSIONLESS',
              JSON.stringify({ ref: dr.ref, ref_source: dr.source }));
            this.recordDimensionlessRef(taskId, fieldCode, dr.ref, dr.source);
          } else {
            const sensitivity = Math.max(Math.abs(numVal) * 0.1, 1e-6);
            const noise = this.laplaceMechanism(sensitivity, 2.0);
            const perturbed = Math.round((numVal + noise) * 10000) / 10000;
            p.current_value = perturbed;
            this.saveMapping(taskId, TargetFieldCategory.PRODUCT, fieldCode,
              p.field_name as string, String(numVal), String(perturbed), 'STAT_PERTURB',
              JSON.stringify({ noise: Math.round(noise * 10000) / 10000, epsilon_budget: 2.0, degraded_from: 'dimensionless', degrade_reason: '设计值/物理极值/历史P50均缺失' }));
          }
        }
        continue;
      }

      // ── G5: Buckingham π 无量纲化同构脱敏 ──────────────────────────
      if (rule && rule.strategy_type === 'buckingham_pi') {
        const rawVal = p.current_value;
        const numVal = typeof rawVal === 'number' ? rawVal : (typeof rawVal === 'string' ? parseFloat(rawVal) : NaN);
        if (!isNaN(numVal)) {
          const bpi = this.computeStandardizedDimensionless(fieldCode, numVal);
          p.current_value = bpi.pi;
          this.saveMapping(taskId, TargetFieldCategory.PRODUCT, fieldCode,
            p.field_name as string, String(numVal), String(bpi.pi), 'BUCKINGHAM_PI',
            JSON.stringify({ mean: bpi.mean, scale: bpi.scale, source: bpi.source }));
        }
        continue;
      }

      // ── G8: 格式保留加密伪名（FPE Pseudonym）────────────────────────
      if (rule && rule.strategy_type === 'fpe_pseudonym') {
        const origStr = p.current_value != null ? String(p.current_value) : '';
        const fpePseudo = this._getOrCreateFpePseudonym(fieldCode, origStr);
        p.current_value = fpePseudo;
        this.saveMapping(taskId, TargetFieldCategory.PRODUCT, fieldCode,
          p.field_name as string, origStr, fpePseudo, 'FPE_PSEUDONYM',
          JSON.stringify({ pseudonym: fpePseudo, field_code: fieldCode }));
        continue;
      }

      // ── 策略模板：hmac_pseudonym（HMAC 稳定伪名）──────────────────
      if (rule && rule.strategy_type === 'hmac_pseudonym') {
        const origStr = p.current_value != null ? String(p.current_value) : '';
        const pseudonym = this.computeHmacPseudonym(fieldCode, origStr);
        p.current_value = pseudonym;
        this.saveMapping(taskId, TargetFieldCategory.PRODUCT, fieldCode,
          p.field_name as string, origStr, pseudonym, 'HMAC_PSEUDONYM',
          JSON.stringify({ pseudonym, field_code: fieldCode }));
        continue;
      }

      // ── 策略模板 P0：屏蔽（特定策略优先，无匹配策略时兜底）────────
      if (rule && !rule.allow_external_send) {
        const origStr = p.current_value != null ? String(p.current_value) : '';
        p.current_value = '[已屏蔽]';
        p.target_value = '[已屏蔽]';
        this.saveMapping(taskId, TargetFieldCategory.PRODUCT, fieldCode,
          p.field_name as string, origStr, '[已屏蔽]', 'P0_BLOCK', '{}');
        continue;
      }

      // ── 默认：P1_DEVIATION ─────────────────────────────────────────
      const current = p.current_value as number | null;
      const target = p.target_value as number | null;
      if (typeof current === 'number' && typeof target === 'number' && target !== 0) {
        const deviationRate = (current - target) / target;
        p.current_value = `相对偏差 ${(deviationRate * 100).toFixed(1)}%`;
        this.saveMapping(taskId, TargetFieldCategory.PRODUCT, fieldCode,
          p.field_name as string, String(current), p.current_value as string,
          'P1_DEVIATION', JSON.stringify({ target_value: target, target_unit: p.unit as string || '', deviation_rate: Math.round(deviationRate * 10000) / 10000, deviation_display: p.current_value as string }));
      } else {
        this.applyUntargetedResultDefault(taskId, TargetFieldCategory.PRODUCT, fieldCode, p, 'field_name');
      }
    }
  }

  private processEvents(pkg: TaskContextPackage, taskId: number): void {
    const events = pkg.events as Array<Record<string, unknown>>;
    for (const e of events) {
      if (!e.is_external_send) {
        e.desc = '[已屏蔽-核心机密]';
        this.saveMapping(taskId, TargetFieldCategory.METRIC, `event_${e.at_minutes}`, '事件', '', '[已屏蔽-核心机密]', 'P0_BLOCK', '{}');
      } else if (typeof e.desc === 'string') {
        const original = e.desc;
        const desensitized = e.desc.replace(/[A-Z]-\d{3}/g, 'Unit-X');
        e.desc = desensitized;
        this.saveMapping(taskId, TargetFieldCategory.METRIC, `event_${e.at_minutes}`, '事件描述',
          original, desensitized, 'P3_ALIAS', JSON.stringify({ alias: desensitized, original_name: original, role_label: '工况事件' }));
      }
    }
  }

  private getAffineParams(fieldCode: string, value: number, taskId: number): AffineParams {
    const cacheKey = `${taskId}:${fieldCode}`;
    if (this.affineParamsCache.has(cacheKey)) {
      return this.affineParamsCache.get(cacheKey)!;
    }
    const stats = processRepository.getHistoricalParamStats(fieldCode);
    let a: number;
    let b: number;
    if (stats && stats.count >= 10 && stats.std > 0) {
      a = 1 / (3 * stats.std);
      b = -stats.mean / (3 * stats.std);
    } else {
      const halfWidth = Math.abs(value) * 0.2;
      const min = stats?.min ?? value - halfWidth;
      const max = stats?.max ?? value + halfWidth;
      const range = max - min;
      a = range > 0 ? 1 / range : 1;
      b = range > 0 ? -min / range : 0;
    }
    // Per-task random salt: makes (a,b) unique per task even for the same field,
    // breaking cross-task statistical fingerprint attacks. Salt is ephemeral
    // (session-only) but the salted (a,b) are stored in strategy_params_json,
    // so restore() always works correctly.
    const salt = this.getTaskSalt(taskId);
    a = a * salt.scale;
    b = b * salt.scale + salt.offset;
    // Laplace DP noise (ε=0.5, sensitivity=2σ): proper differential privacy
    // additive perturbation on top of the affine transform.
    const sensitivity = 2 * (stats?.std ?? Math.abs(value) * 0.1);
    const epsilon = this.laplaceMechanism(sensitivity, 0.5);
    const params: AffineParams = { a, b, epsilon };
    this.affineParamsCache.set(cacheKey, params);
    return params;
  }

  /**
   * P1-1：伴生历史统计包 hist={p10,p50,p90,recent_mean,n} 随主值走"同一线性变换"。
   *
   * 核心不变量：对 P2_AFFINE（y=a·x+b+ε）与 BUCKINGHAM_PI（π=(x−mean)/scale）这类线性映射，
   * 主值与统计量套用同一映射 → 归一化相对位置 (value−p50)/(p90−p10) 脱敏前后严格相等
   * （a、b+ε 在分子分母约掉）。fn 即该线性映射；n 原样保留。
   * 返回新对象（不改原 hist），任一统计量非有限则丢弃该键；全空则返回 undefined（调用方不挂 hist）。
   */
  private mapHist(hist: unknown, fn: (x: number) => number): Record<string, unknown> | undefined {
    if (!hist || typeof hist !== 'object') return undefined;
    const src = hist as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const k of ['p10', 'p50', 'p90', 'recent_mean']) {
      const v = src[k];
      if (typeof v === 'number' && isFinite(v)) out[k] = Math.round(fn(v) * 1e6) / 1e6;
    }
    if (typeof src.n === 'number') out.n = src.n;
    return Object.keys(out).length > 0 ? out : undefined;
  }

  /**
   * P1-4：约束界值脱敏——把某字段的"原始绝对界值"按该字段主值在本任务实际套用的
   * 同一线性变换映射到脱敏空间（与字段值同坐标系，外发界值不再泄露真实量级）。
   *
   * 必须在 desensitize(taskId, ...) 之后调用（依赖其已写入的 task_field_mappings）。
   * 返回 null 表示"该字段约束应整条剔除"——以下情形即返回 null：
   *   - 无映射（字段未外发 / 不在包内）：保守剔除，不外发任何界值
   *   - P0_BLOCK（屏蔽字段）：界值本身泄露敏感字段量级，spec §P1-4 明确要求整条剔除
   *   - P1_DEVIATION / RANGE_CLIP / STAT_PERTURB / FPE / HMAC 等：
   *     无干净的绝对线性映射可逆套用界值，保守剔除（宁可不披露，不泄漏）
   * 仅 P2_AFFINE / BUCKINGHAM_PI / DIMENSIONLESS 返回变换后界值；P3_PASS（显式原值直传）返回原界值（V6.8 Z1 ⑫）。
   */
  desensitizeBoundValue(taskId: number, fieldCode: string, rawValue: number): number | null {
    if (!isFinite(rawValue)) return null;
    try {
      const db = require('../main/database').getDatabase();
      const row = db.prepare(
        "SELECT strategy_type, strategy_params_json FROM task_field_mappings WHERE task_id = ? AND original_field_code = ? ORDER BY id DESC LIMIT 1"
      ).get(taskId, fieldCode) as { strategy_type: string; strategy_params_json: string | null } | undefined;
      if (!row) return null;
      const p = JSON.parse(row.strategy_params_json || '{}') as Record<string, unknown>;
      if (row.strategy_type === 'P2_AFFINE') {
        const a = Number(p.a), b = Number(p.b), eps = Number(p.epsilon) || 0;
        if (!isFinite(a) || !isFinite(b)) return null;
        return Math.round((a * rawValue + b + eps) * 10000) / 10000;
      }
      if (row.strategy_type === 'BUCKINGHAM_PI') {
        const mean = Number(p.mean), scale = Number(p.scale);
        if (!isFinite(mean) || !isFinite(scale) || scale === 0) return null;
        return Math.round(((rawValue - mean) / scale) * 10000) / 10000;
      }
      if (row.strategy_type === 'DIMENSIONLESS') {
        // P4-1 伴生：约束界值同除 ref，与字段比值同坐标系（6 位小数与通道精度一致）
        const ref = Number(p.ref);
        if (!isFinite(ref) || Math.abs(ref) < 1e-9) return null;
        return Math.round((rawValue / ref) * 1e6) / 1e6;
      }
      if (row.strategy_type === 'P3_PASS') {
        // V6.8 Z1 ⑫：字段已按显式规则原值直传，其界值与字段值同坐标系＝原值；
        // 字段值本身已明文出境，再藏界值只会让模型失去安全范围、并不增加保密性。
        return rawValue;
      }
      return null; // P0_BLOCK 及其余非线性策略 → 剔除
    } catch (e) {
      log.warn(`[desensitizeBoundValue] 失败（保守剔除）: ${(e as Error).message}`);
      return null;
    }
  }

  /**
   * J60：约束边界层（layer6_constraint_boundary）的脱敏。
   *
   * 该层每项形如 { field_code, field_name, unit, actual_value, safe_range{min,max}, constraint_type }。
   * 复用 `desensitizeBoundValue`——它读的是各层已写入 task_field_mappings 的那条策略，
   * 因此边界与字段值天然同坐标系。
   *
   * **映射取不到时一律剔除数值，不留原值。** P0_BLOCK 与非线性策略都会返回 null，
   * 那正是"这个字段不该以数值形态出境"的意思；保留原值等于把屏蔽策略当没看见。
   */
  private processLayer6(pkg: TaskContextPackage, taskId: number): void {
    const constraints = (pkg as unknown as Record<string, unknown>).layer6_constraint_boundary;
    if (!Array.isArray(constraints)) return;
    const db = require('../main/database').getDatabase();
    const aliasOf = (fieldCode: string): string | null => {
      try {
        const row = db.prepare(
          "SELECT desensitized_value FROM task_field_mappings WHERE task_id = ? AND original_field_code = ? AND strategy_type = 'FIELD_ALIAS' ORDER BY id DESC LIMIT 1"
        ).get(taskId, fieldCode) as { desensitized_value: string | null } | undefined;
        return row && row.desensitized_value ? row.desensitized_value : null;
      } catch { return null; }
    };
    const mapValue = (fieldCode: string, raw: unknown): unknown => {
      if (raw === null || raw === undefined) return raw;
      if (typeof raw !== 'number' || !isFinite(raw)) return '[已剔除-非数值]';
      const mapped = this.desensitizeBoundValue(taskId, fieldCode, raw);
      return mapped === null ? '[已剔除-无可用脱敏映射]' : mapped;
    };
    for (const item of constraints as Array<Record<string, unknown>>) {
      const fieldCode = String(item.field_code || '');
      if (!fieldCode) continue;
      item.actual_value = mapValue(fieldCode, item.actual_value);
      const range = item.safe_range as Record<string, unknown> | undefined;
      if (range && typeof range === 'object') {
        range.min = mapValue(fieldCode, range.min);
        range.max = mapValue(fieldCode, range.max);
        // V6.8 H19：负斜率变换使区间两端互换（下界仍在前），与 S4-2b 先验区间同一口径；
        // 斜率符号由 0 与 1e6 两个探针点判定，取不到干净变换时两端已是剔除标记，无需互换。
        const p0 = this.desensitizeBoundValue(taskId, fieldCode, 0);
        const p1 = this.desensitizeBoundValue(taskId, fieldCode, 1e6);
        if (p0 !== null && p1 !== null && p1 < p0) {
          const lowEnd = range.min;
          range.min = range.max;
          range.max = lowEnd;
        }
      }
      const alias = aliasOf(fieldCode);
      if (alias) item.field_name = alias;
    }
  }

  /**
   * J60：清掉各层处理器漏下的**原始值列**。
   *
   * 只管三列：`current_value` / T-1 / T-2。
   *
   * ⚠ Z1 装机实测：上下文包里 T-1/T-2 的键名是 `t_minus_1` / `t_minus_2`
   * （task-context-builder 从 `value_t_minus_1` 改名），此前这里只认库表列名，
   * 于是历史库回填补满 T-1 后，真值原样出境（外发覆盖闸在 C2 预览里拦下）。两种写法都认。
   * 它们与 `actual_value` 同源（都是 task_process_metric_values 的列），
   * 但各策略分支只改了后者——漏下的那三列就这么把真值带出了境。
   *
   * 复用 `desensitizeBoundValue`，与同字段的其它值落同一坐标系；
   * 取不到映射一律剔除，不留原值。
   */
  private processResidualRawValues(pkg: TaskContextPackage, taskId: number): void {
    const RESIDUAL_KEYS = ['current_value', 't_minus_1', 't_minus_2', 'value_t_minus_1', 'value_t_minus_2'];
    // V6.8 Z1：产品层（layer5）的主值列恰好也叫 current_value，且在 processLayer5 里已经脱敏。
    // 旧实现把它当原值再过一遍 desensitizeBoundValue：统计扰动值被整条剔除（AI 收不到该项），
    // 无量纲比值被再除一次基准（数值悄悄变错）。本字段本次已写下的脱敏输出不是原值，跳过；
    // 原值直传（P3_PASS）不在此列，维持原有剔除行为。
    const db = require('../main/database').getDatabase();
    const alreadyDesensitized = (fieldCode: string, value: number): boolean => {
      try {
        const rows = db.prepare(
          "SELECT desensitized_value FROM task_field_mappings WHERE task_id = ? AND original_field_code = ? AND external_call_id IS NULL AND strategy_type NOT IN ('FIELD_ALIAS', 'P3_PASS', 'P3_ALIAS')"
        ).all(taskId, fieldCode) as Array<{ desensitized_value: string | null }>;
        return rows.some(row => row.desensitized_value != null && row.desensitized_value !== ''
          && Number(row.desensitized_value) === value);
      } catch { return false; }
    };
    const visit = (node: unknown): void => {
      if (Array.isArray(node)) { node.forEach(visit); return; }
      if (!node || typeof node !== 'object') return;
      const obj = node as Record<string, unknown>;
      const fieldCode = typeof obj.field_code === 'string' ? obj.field_code : null;
      if (fieldCode) {
        for (const key of RESIDUAL_KEYS) {
          const raw = obj[key];
          if (typeof raw !== 'number' || !isFinite(raw)) continue;
          if (alreadyDesensitized(fieldCode, raw)) continue;
          const mapped = this.desensitizeBoundValue(taskId, fieldCode, raw);
          obj[key] = mapped === null ? '[已剔除-无可用脱敏映射]' : mapped;
        }
      }
      for (const [key, value] of Object.entries(obj)) {
        // layer6 已由 processLayer6 按字段策略完整变换；再清扫一遍会把已变换的界值/实测值二次变换。
        if (key === 'layer6_constraint_boundary') continue;
        visit(value);
      }
    };
    visit(pkg as unknown);
  }

  private getTaskSalt(taskId: number): { scale: number; offset: number } {
    if (!this.taskSaltCache.has(taskId)) {
      this.taskSaltCache.set(taskId, {
        scale: 0.70 + Math.random() * 0.60,    // 0.70–1.30 multiplicative factor
        offset: (Math.random() - 0.5) * 0.30,  // −0.15–+0.15 additive shift
      });
    }
    return this.taskSaltCache.get(taskId)!;
  }

  private encryptFieldValue(value: string): string {
    if (!value) return value;
    // 恢复映射承载原始字段值；安全存储不可用也必须使用本机 AES-GCM envelope，不能落原文。
    return encryptLocalSecret(value, 'desensitization-field-mapping').value;
  }

  // Exposed for audit display: decrypts a value produced by encryptFieldValue.
  decryptFieldValue(value: string): string {
    if (!value) return value;
    try {
      // 兼容早期 safeStorage 格式；历史无前缀原文不在此处自动重写，避免审计展示产生写副作用。
      if (value.startsWith('se:')) return safeStorage.decryptString(Buffer.from(value.slice(3), 'base64'));
      if (value.startsWith('enc:') || value.startsWith('aes:v1:')) {
        return decryptLocalSecret(value, 'desensitization-field-mapping');
      }
      return value;
    } catch {
      return '[解密失败]';
    }
  }

  private saveMapping(
    taskId: number, category: TargetFieldCategory, fieldCode: string,
    fieldName: string, originalValue: string, desensitizedValue: string,
    strategyType: string, paramsJson: string
  ): void {
    auditRepository.createTaskFieldMapping({
      task_id: taskId,
      external_call_id: null,
      target_field_category: category,
      original_field_code: fieldCode,
      original_field_name: fieldName,
      original_value: this.encryptFieldValue(originalValue),
      desensitized_value: desensitizedValue,
      strategy_type: strategyType as import('../shared/enums/audit').DesensitizationStrategyType,
      strategy_params_json: paramsJson,
      correlation_group_id: null,
    });
  }

  /**
   * 高优先级2.4：增强 process_state 文本脱敏
   * 支持多种设备编号格式：R101 / R-101 / E-201A / T-2403B / V12-3 等
   * 同时清理常见敏感词：催化剂代号、供应商名称（从设置中加载）
   */
  private desensitizeProcessStateText(text: string): string {
    if (!text) return text;
    let result = text;

    // 1. 多格式设备编号脱敏
    // 格式A: 单字母+数字（如 R101 V302 T401）
    result = result.replace(/\b([A-Z])(\d{2,4})([A-Z]?)\b/g, 'Unit-X');
    // 格式B: 单字母-数字（如 R-101 E-201A T-2403B）
    result = result.replace(/\b([A-Z])-(\d{1,4})([A-Z]?)\b/g, 'Unit-X');
    // 格式C: 字母+数字-数字（如 V12-3）
    result = result.replace(/\b([A-Z]+)(\d+)-(\d+)\b/g, 'Unit-X');
    // 格式D: 多字母前缀（如 HEX-101 PMP-203）
    result = result.replace(/\b([A-Z]{2,4})-?(\d{1,4})([A-Z]?)\b/g, 'Unit-X');

    // 2. 数字+单位的真实数值脱敏（避免泄露具体温度压力）
    // 形如 "380℃" "1.2MPa" "200kg/h" - 用 [数值] 占位
    result = result.replace(/\b\d+(\.\d+)?\s*(℃|°C|MPa|kPa|bar|kg\/h|t\/h|m3\/h|L\/min|rpm|%)\b/gi, '[数值]$2');

    // 3. 内置化工行业词典 + settings 自定义词典联合脱敏
    const allTerms = [
      ...this.getBuiltinChemicalTerms(),
      ...this.loadSensitiveTerms(),
    ];
    for (const term of allTerms) {
      try {
        if (term.pattern && term.replacement) {
          // 替换字符串中的 $ 序列（$& $' $` $1 等）须转义，否则 String.replace 会将其解释为
          // 特殊回引，导致上下文文本泄漏到替换结果中
          const safeReplacement = String(term.replacement).replace(/\$/g, '$$$$');
          result = result.replace(new RegExp(term.pattern, 'gi'), safeReplacement);
        }
      } catch { /* 正则无效时跳过该条 */ }
    }

    return result;
  }

  private loadSensitiveTerms(): Array<{ pattern: string; replacement: string }> {
    // 从settings表加载敏感词词典（key=desensitization_sensitive_terms）
    // 格式：[{"pattern": "催化剂A型", "replacement": "[催化剂X]"}, ...]
    try {
      const json = settingsRepository.get('desensitization_sensitive_terms');
      if (json) {
        const parsed = JSON.parse(json);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch (e) {
      // R4：词典损坏时安全失败。外发不能在不完整词典下静默继续。
      const message = (e as Error).message;
      log.error(`[DesensitizationPipeline] 敏感词词典解析失败，已阻断外发: ${message}`);
      try {
        auditRepository.writeAuditLog({ action_code: 'DESENSITIZATION_CONFIG_INVALID', action_target_type: 'settings', operator_name: 'system', detail_json: JSON.stringify({ key: 'desensitization_sensitive_terms', message }) });
      } catch (auditError) { log.error(`[DesensitizationPipeline] 记录词典损坏审计失败: ${(auditError as Error).message}`); }
      throw new Error('脱敏敏感词词典配置损坏，已为保护数据阻断外发');
    }
    return [];
  }

  // #17: ε-Differential Privacy — Laplace 机制
  // 给定全局敏感性 sensitivity 和隐私预算 epsilonBudget，返回 Laplace(0, b) 噪声
  // b = sensitivity / epsilonBudget
  private laplaceMechanism(sensitivity: number, epsilonBudget: number): number {
    const b = Math.max(sensitivity, 1e-9) / Math.max(epsilonBudget, 1e-9);
    // Inverse CDF 方法生成 Laplace 随机变量：-b * sgn(u-0.5) * ln(1-2|u-0.5|)
    const u = Math.random();
    const sign = u >= 0.5 ? 1 : -1;
    return -b * sign * Math.log(1 - 2 * Math.abs(u - 0.5));
  }

  // P4-2: 保真度评分 — Kendall τ 排序相关 + 比值保持 + 趋势方向 三分量加权
  // 衡量脱敏后推理证据的保留程度（P0 屏蔽字段不计入，已知损失）
  computeFidelityScore(original: TaskContextPackage, desensitized: TaskContextPackage): FidelityScoreResult {
    const defaultOk: FidelityScoreResult = {
      score: 1.0, rank_score: 1, ratio_score: 1, trend_score: 1,
      n_fields: 0,
      loss_details: { rank_losses: [], ratio_losses: [], trend_losses: [] },
    };
    try {
      type Pair = { fieldCode: string; origVal: number; desensVal: number | null; unit: string; tMinus1Orig?: number };
      const pairs: Pair[] = [];

      // helper: 是否已被屏蔽（P0_BLOCK / delete 策略）
      function isBlocked(v: unknown): boolean {
        return typeof v === 'string' && v.includes('[已屏蔽');
      }

      // ── Layer 2: m.value ───────────────────────────────────────────
      const oL2 = (original.layer2_raw_material || []) as Array<Record<string, unknown>>;
      const dL2 = (desensitized.layer2_raw_material || []) as Array<Record<string, unknown>>;
      for (let mi = 0; mi < oL2.length; mi++) {
        const oMat = oL2[mi], dMat = dL2[mi];
        if (!oMat || !dMat) continue;
        const oMetrics = (oMat.metrics || []) as Array<Record<string, unknown>>;
        const dMetrics = (dMat.metrics || []) as Array<Record<string, unknown>>;
        for (let j = 0; j < oMetrics.length; j++) {
          const om = oMetrics[j], dm = dMetrics[j];
          if (!om || !dm) continue;
          if (typeof om.value !== 'number') continue;
          if (isBlocked(dm.value)) continue;
          pairs.push({
            fieldCode: String(om.field_code || ''),
            origVal: om.value,
            desensVal: typeof dm.value === 'number' ? dm.value : null,
            unit: String(om.unit || ''),
          });
        }
      }

      // ── Layer 3: m.actual_value + t_minus_1 ───────────────────────
      const oL3 = (original.layer3_process_dynamic || []) as Array<Record<string, unknown>>;
      const dL3 = (desensitized.layer3_process_dynamic || []) as Array<Record<string, unknown>>;
      for (let ai = 0; ai < oL3.length; ai++) {
        const oArea = oL3[ai], dArea = dL3[ai];
        if (!oArea || !dArea) continue;
        const oStages = (oArea.stages || []) as Array<Record<string, unknown>>;
        const dStages = (dArea.stages || []) as Array<Record<string, unknown>>;
        for (let si = 0; si < oStages.length; si++) {
          const oStg = oStages[si], dStg = dStages[si];
          if (!oStg || !dStg) continue;
          const oUnits = (oStg.units || []) as Array<Record<string, unknown>>;
          const dUnits = (dStg.units || []) as Array<Record<string, unknown>>;
          for (let ui = 0; ui < oUnits.length; ui++) {
            const oUnit = oUnits[ui], dUnit = dUnits[ui];
            if (!oUnit || !dUnit) continue;
            const oMets = (oUnit.metrics || []) as Array<Record<string, unknown>>;
            const dMets = (dUnit.metrics || []) as Array<Record<string, unknown>>;
            for (let mi2 = 0; mi2 < oMets.length; mi2++) {
              const om = oMets[mi2], dm = dMets[mi2];
              if (!om || !dm) continue;
              if (typeof om.actual_value !== 'number') continue;
              if (isBlocked(dm.actual_value)) continue;
              pairs.push({
                fieldCode: String(om.field_code || ''),
                origVal: om.actual_value,
                desensVal: typeof dm.actual_value === 'number' ? dm.actual_value : null,
                unit: String(om.unit || ''),
                tMinus1Orig: typeof om.t_minus_1 === 'number' ? om.t_minus_1 : undefined,
              });
            }
          }
        }
      }

      // ── Layer 4: r.current_value ──────────────────────────────────
      const oL4 = (original.layer4_intermediate || []) as Array<Record<string, unknown>>;
      const dL4 = (desensitized.layer4_intermediate || []) as Array<Record<string, unknown>>;
      for (let ri = 0; ri < oL4.length; ri++) {
        const or4 = oL4[ri], dr4 = dL4[ri];
        if (!or4 || !dr4) continue;
        if (typeof or4.current_value !== 'number') continue;
        if (isBlocked(dr4.current_value)) continue;
        pairs.push({
          fieldCode: String(or4.result_code || ''),
          origVal: or4.current_value,
          desensVal: typeof dr4.current_value === 'number' ? dr4.current_value : null,
          unit: String(or4.unit || ''),
        });
      }

      // ── Layer 5: p.current_value ──────────────────────────────────
      const oL5 = (original.layer5_product_quality || []) as Array<Record<string, unknown>>;
      const dL5 = (desensitized.layer5_product_quality || []) as Array<Record<string, unknown>>;
      for (let pi = 0; pi < oL5.length; pi++) {
        const op5 = oL5[pi], dp5 = dL5[pi];
        if (!op5 || !dp5) continue;
        if (typeof op5.current_value !== 'number') continue;
        if (isBlocked(dp5.current_value)) continue;
        pairs.push({
          fieldCode: String(op5.field_code || ''),
          origVal: op5.current_value,
          desensVal: typeof dp5.current_value === 'number' ? dp5.current_value : null,
          unit: String(op5.unit || ''),
        });
      }

      const nFields = pairs.length;
      if (nFields === 0) return { ...defaultOk, n_fields: 0 };

      // 仅保留脱敏值为数值的对（range_clip 等非数值策略直接跳过比较）
      const numPairs = pairs.filter(p => typeof p.desensVal === 'number') as
        Array<Pair & { desensVal: number }>;

      // ── 1. Kendall τ（按单位分组，组内排序保持度）──────────────────
      const unitGroups = new Map<string, Array<{ orig: number; dens: number }>>();
      for (const p of numPairs) {
        const g = unitGroups.get(p.unit) || [];
        g.push({ orig: p.origVal, dens: p.desensVal });
        unitGroups.set(p.unit, g);
      }

      const rankLosses: FidelityScoreResult['loss_details']['rank_losses'] = [];
      let rankSum = 0, rankN = 0;
      for (const [unit, grp] of unitGroups) {
        if (grp.length < 2) continue;
        let C = 0, D = 0;
        for (let i = 0; i < grp.length; i++) {
          for (let j = i + 1; j < grp.length; j++) {
            const od = grp[i].orig - grp[j].orig;
            const dd = grp[i].dens - grp[j].dens;
            if (od === 0 || dd === 0) continue;
            if (Math.sign(od) === Math.sign(dd)) C++; else D++;
          }
        }
        const tot = C + D;
        if (tot === 0) continue;
        const tau = (C - D) / tot;
        const norm = (tau + 1) / 2;
        rankSum += norm; rankN++;
        if (norm < 0.85) rankLosses.push({ unit, concordance_rate: Math.round(norm * 100) / 100 });
      }
      const rankScore = rankN > 0 ? rankSum / rankN : 1.0;

      // ── 2. 比值保持度（从 app_settings.fidelity_ratio_pairs_json 读配置）
      let ratioScore = 1.0;
      const ratioLosses: FidelityScoreResult['loss_details']['ratio_losses'] = [];
      try {
        const ratioPairsJson = settingsRepository.get('fidelity_ratio_pairs_json');
        if (ratioPairsJson) {
          const rPairs = JSON.parse(ratioPairsJson) as Array<[string, string]>;
          const pMap = new Map(numPairs.map(p => [p.fieldCode, p]));
          let devSum = 0, pCount = 0;
          for (const [fa, fb] of rPairs) {
            const pa = pMap.get(fa), pb = pMap.get(fb);
            if (!pa || !pb || pa.origVal === 0 || pb.origVal === 0) continue;
            const origR = pa.origVal / pb.origVal;
            const densR = pa.desensVal / pb.desensVal;
            const dev = Math.abs(densR / origR - 1);
            devSum += dev; pCount++;
            if (dev > 0.05) ratioLosses.push({ field_a: fa, field_b: fb, deviation: Math.round(dev * 1000) / 1000 });
          }
          if (pCount > 0) ratioScore = Math.max(0, 1 - devSum / pCount);
        }
      } catch { /* 未配置比值对或 DB 查询失败 → ratio_score = 1.0 */ }

      // ── 3. 趋势方向保持度（Layer 3 有 t_minus_1 的字段；T-1 不脱敏）──
      const trendLosses: FidelityScoreResult['loss_details']['trend_losses'] = [];
      let trendHits = 0, trendTot = 0;
      for (const p of numPairs) {
        if (typeof p.tMinus1Orig !== 'number') continue;
        const origD = p.origVal - p.tMinus1Orig;
        const densD = p.desensVal - p.tMinus1Orig;  // T-1 在脱敏包中保持原值
        if (Math.abs(origD) < 1e-9) continue;        // 原始趋势为零时跳过
        trendTot++;
        if (Math.sign(origD) === Math.sign(densD)) {
          trendHits++;
        } else {
          trendLosses.push({
            field_code: p.fieldCode,
            reason: `原始趋势${origD > 0 ? '上升' : '下降'}，脱敏后趋势${densD > 0 ? '上升' : (densD < 0 ? '下降' : '持平')}`,
          });
        }
      }
      const trendScore = trendTot > 0 ? trendHits / trendTot : 1.0;

      // ── 合成分 0.4×rank + 0.4×ratio + 0.2×trend ──────────────────
      const score = 0.4 * rankScore + 0.4 * ratioScore + 0.2 * trendScore;
      return {
        score: Math.round(score * 1000) / 1000,
        rank_score: Math.round(rankScore * 1000) / 1000,
        ratio_score: Math.round(ratioScore * 1000) / 1000,
        trend_score: Math.round(trendScore * 1000) / 1000,
        n_fields: nFields,
        loss_details: { rank_losses: rankLosses, ratio_losses: ratioLosses, trend_losses: trendLosses },
      };
    } catch (err) {
      log.warn(`[DesensitizationPipeline] computeFidelityScore failed:: ${err}`);
      return defaultOk;
    }
  }

  computeKAnonymity(taskId: number) {
    const db = require('../main/database').getDatabase();
    return assessReidentification(db, taskId);
  }

  // #8: 化工行业二次脱敏词典（内置，可被 settings 覆盖）
  // 覆盖常见化工工艺代号、催化剂型号、供应商等高风险词汇
  private static readonly BUILTIN_CHEMICAL_TERMS: Array<{ pattern: string; replacement: string }> = [
    // 催化剂型号
    { pattern: '催化剂[A-Za-z0-9-]{1,8}型?', replacement: '[催化剂X]' },
    { pattern: '分子筛[A-Za-z0-9-]{1,8}', replacement: '[分子筛X]' },
    { pattern: 'HZSM-5|SAPO-11|MCM-22|Beta分子筛', replacement: '[分子筛X]' },
    // 工艺技术名称
    { pattern: '加氢裂化|加氢精制|催化裂化|延迟焦化|减压蒸馏|常压蒸馏', replacement: '[工艺单元]' },
    { pattern: 'UOP|Axens|Haldor Topsoe|Shell Global|Grace Davison', replacement: '[技术提供商]' },
    // 原料来源
    { pattern: '大庆原油|胜利原油|沙特重油|伊朗轻油|科威特原油|俄罗斯乌拉尔', replacement: '[原料X]' },
    // 具体数值+关键参数组合
    { pattern: '氢油比\\s*[0-9]+', replacement: '氢油比[数值]' },
    { pattern: '空速\\s*[0-9.]+', replacement: '空速[数值]' },
    // 设备序列号格式
    { pattern: '[A-Z]{2,4}[0-9]{3,6}[A-Z]?', replacement: '[设备X]' },
  ];

  protected getBuiltinChemicalTerms(): Array<{ pattern: string; replacement: string }> {
    return DesensitizationPipeline.BUILTIN_CHEMICAL_TERMS;
  }
}

export const desensitizationPipeline = new DesensitizationPipeline();
