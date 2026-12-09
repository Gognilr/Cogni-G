import { getDatabase } from '../../main/database';
import { listOutboundIdentityMappings } from './outbound-identity-projection';

export interface OutboundPolicyCoverageIssue {
  field_code: string;
  field_name: string;
  reason: string;
  required_role: string;
}

const SUPPORTED_FIELD_STRATEGIES = new Set([
  'P0_BLOCK', 'P1_DEVIATION', 'P2_AFFINE', 'P3_PASS', 'P3_ALIAS', 'STAT_PERTURB',
  'DIMENSIONLESS', 'BUCKINGHAM_PI', 'FPE_PSEUDONYM', 'HMAC_PSEUDONYM', 'RANGE_CLIP',
]);
const REQUIRED_ROLE = '系统管理员（维护字段分级与脱敏策略）';

/** Fail closed when a field alias in the exact outgoing request has no active classification or applied strategy. */
export function inspectOutboundPolicyCoverage(taskId: number, outboundPayload: unknown): OutboundPolicyCoverageIssue[] {
  const db = getDatabase();
  const serialized = typeof outboundPayload === 'string' ? outboundPayload : JSON.stringify(outboundPayload);
  if (typeof serialized !== 'string') {
    return [{ field_code: '(请求体)', field_name: '完整请求体', reason: '请求体无法序列化，策略覆盖无法核验', required_role: REQUIRED_ROLE }];
  }

  const codesByAlias = new Map<string, { fieldCode: string; fieldName: string }>();
  for (const mapping of listOutboundIdentityMappings(taskId)) {
    if (mapping.kind === 'field_code') {
      codesByAlias.set(mapping.outbound_value, { fieldCode: mapping.local_value, fieldName: mapping.label });
    }
  }
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='task_field_mappings'").get()) {
    const aliases = db.prepare(`SELECT original_field_code, original_field_name, desensitized_value
      FROM task_field_mappings WHERE task_id=? AND strategy_type='FIELD_ALIAS' ORDER BY id`).all(taskId) as Array<{
        original_field_code: string; original_field_name: string; desensitized_value: string;
      }>;
    for (const row of aliases) {
      if (row.desensitized_value) codesByAlias.set(row.desensitized_value, {
        fieldCode: row.original_field_code,
        fieldName: row.original_field_name || row.original_field_code,
      });
    }
  }

  const candidates = [...codesByAlias.entries()]
    .filter(([alias]) => serialized.includes(alias))
    .map(([, mapping]) => mapping);
  const uniqueCandidates = [...new Map(candidates.map(item => [item.fieldCode, item])).values()];
  const issues: OutboundPolicyCoverageIssue[] = [];
  for (const candidate of uniqueCandidates) {
    const classification = db.prepare(`SELECT classification, external_send_allowed, enabled
      FROM field_classification WHERE field_code=?`).get(candidate.fieldCode) as {
        classification: string; external_send_allowed: number; enabled: number;
      } | undefined;
    let reason: string | null = null;
    if (!classification || !['A', 'B', 'C'].includes(String(classification.classification).toUpperCase())) {
      reason = '字段尚未登记有效的 A/B/C 分级';
    } else if (Number(classification.enabled ?? 1) !== 1) {
      reason = '字段分级已停用';
    } else if (![0, 1].includes(Number(classification.external_send_allowed))) {
      reason = '字段缺少明确的外发许可结论';
    } else {
      const applied = db.prepare(`SELECT strategy_type FROM task_field_mappings
        WHERE task_id=? AND original_field_code=? AND strategy_type != 'FIELD_ALIAS'
        ORDER BY id DESC LIMIT 1`).get(taskId, candidate.fieldCode) as { strategy_type: string } | undefined;
      if (!applied || !SUPPORTED_FIELD_STRATEGIES.has(applied.strategy_type)) {
        reason = '本次任务没有已应用且受支持的脱敏策略映射';
      } else if (Number(classification.external_send_allowed) === 0 && applied.strategy_type !== 'P0_BLOCK') {
        reason = '字段禁止外发，但本次缺少屏蔽策略映射';
      }
    }
    if (reason) {
      issues.push({
        field_code: candidate.fieldCode,
        field_name: candidate.fieldName,
        reason,
        required_role: REQUIRED_ROLE,
      });
    }
  }
  issues.push(...inspectRawValueEgress(db, taskId, serialized));
  return issues;
}

/**
 * V6.8 Z1：原值兜底扫描。上面的覆盖检查只核验「正文里出现的字段代号是否有策略」，
 * 对自由文本里的原始数值、原始区间一概不查——装机外发预览里时空动态段写着
 * 「当前值 504.92」、规则段写着「[500, 540]」，整单仍被判为可发送，最后靠人工逐屏核对才拦下。
 *
 * 判据：正文里出现本任务任一字段的原始数值（原值本身及 1–4 位小数写法，至少 3 位有效数字，
 * 按数字边界匹配），或该字段原始安全范围/规则界值组成的「[下限, 上限]」，即阻断。
 * 显式原值直传（本次映射为 P3_PASS）的字段豁免——那是规则允许的明文。
 * 用 C3 同一出口：进 coverage_issues → C2 预览显示原因、确认按钮置灰、零发送。
 */
function inspectRawValueEgress(
  db: ReturnType<typeof getDatabase>,
  taskId: number,
  serialized: string,
): OutboundPolicyCoverageIssue[] {
  const hasTable = (table: string): boolean =>
    !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
  const columnsOf = (table: string): Set<string> =>
    new Set((db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(row => row.name));

  const passThrough = new Set<string>();
  if (hasTable('task_field_mappings')) {
    const latest = new Map<string, string>();
    for (const row of db.prepare(`SELECT original_field_code, strategy_type FROM task_field_mappings
      WHERE task_id=? AND strategy_type != 'FIELD_ALIAS' ORDER BY id DESC`).all(taskId) as Array<{
        original_field_code: string; strategy_type: string;
      }>) {
      if (!latest.has(row.original_field_code)) latest.set(row.original_field_code, row.strategy_type);
    }
    for (const [code, strategy] of latest) if (strategy === 'P3_PASS') passThrough.add(code);
  }

  const values = new Map<string, { name: string; values: number[] }>();
  const collect = (table: string, codeColumn: string, nameColumn: string, valueColumns: string[], owner: number = taskId): void => {
    if (!hasTable(table)) return;
    const columns = columnsOf(table);
    const present = valueColumns.filter(column => columns.has(column));
    if (!columns.has(codeColumn) || present.length === 0) return;
    const nameSelect = columns.has(nameColumn) ? nameColumn : codeColumn;
    for (const row of db.prepare(`SELECT ${codeColumn} AS code, ${nameSelect} AS name, ${present.join(',')}
      FROM ${table} WHERE task_id=?`).all(owner) as Array<Record<string, unknown>>) {
      const code = String(row.code || '');
      if (!code || passThrough.has(code)) continue;
      const entry = values.get(code) ?? { name: String(row.name || code), values: [] };
      for (const column of present) {
        const v = row[column];
        if (typeof v === 'number' && Number.isFinite(v)) entry.values.push(v);
      }
      values.set(code, entry);
    }
  };
  collect('task_process_metric_values', 'field_code', 'field_name',
    ['actual_value', 'setpoint_value', 'average_value', 'min_value', 'max_value', 'current_value', 'value_t_minus_1', 'value_t_minus_2']);
  collect('task_raw_material_metric_values', 'field_code', 'field_name', ['value_number']);
  collect('task_stage_result_values', 'result_code', 'result_name', ['current_value_number', 'target_value_number', 'deviation_value']);
  collect('task_product_result_values', 'field_code', 'field_name',
    ['current_value_number', 'actual_value_number', 'target_value_number', 'deviation_value']);

  // V6.8 S4-2b：放大推演任务——起始级的原始数值也是「不得出境」的原值。
  //   · 基准任务四张值表里的原值（含没有已确认映射、根本没进任务的起始级字段）：正文出现即阻断；
  //     已进任务的字段，基准值就是任务值，出境时必须是变换后的值，同样不得原样出现；
  //   · 绝对放大依据（容积 / 处理量）：只存本地档案，出境只允许比值。
  if (hasTable('scaleup_deduction_tasks')) {
    const dossier = db.prepare('SELECT base_task_id, scale_basis_json FROM scaleup_deduction_tasks WHERE task_id=?')
      .get(taskId) as { base_task_id: number; scale_basis_json: string } | undefined;
    if (dossier) {
      collect('task_process_metric_values', 'field_code', 'field_name',
        ['actual_value', 'setpoint_value', 'average_value', 'current_value', 'value_t_minus_1', 'value_t_minus_2'], dossier.base_task_id);
      collect('task_raw_material_metric_values', 'field_code', 'field_name', ['value_number'], dossier.base_task_id);
      collect('task_stage_result_values', 'result_code', 'result_name', ['current_value_number', 'target_value_number'], dossier.base_task_id);
      collect('task_product_result_values', 'field_code', 'field_name',
        ['current_value_number', 'actual_value_number', 'target_value_number'], dossier.base_task_id);
      try {
        const basis = JSON.parse(dossier.scale_basis_json) as { from?: Record<string, unknown> | null; to?: Record<string, unknown> | null };
        const basisNumbers: number[] = [];
        for (const level of [basis.from, basis.to]) {
          if (!level || typeof level !== 'object') continue;
          for (const raw of Object.values(level)) {
            const n = typeof raw === 'number' ? raw : parseFloat(String(raw));
            if (Number.isFinite(n) && n > 0) basisNumbers.push(n);
          }
        }
        if (basisNumbers.length > 0) values.set('(放大依据)', { name: '绝对放大依据', values: basisNumbers });
      } catch { /* 放大依据解析失败：没有可扫的数，构造上它本来就不进出境块 */ }
    }
  }

  const significantDigits = (text: string): number => text.replace(/^-/, '').replace('.', '').replace(/^0+/, '').length;
  const renderings = (v: number): string[] => {
    const out = new Set<string>([String(v)]);
    for (let digits = 1; digits <= 4; digits += 1) out.add(v.toFixed(digits));
    return [...out].filter(text => text.includes('.') && significantDigits(text) >= 3);
  };
  const numberPattern = (text: string): RegExp =>
    new RegExp(`(?<![0-9.])${text.replace(/[.\-]/g, match => `\\${match}`)}(?![0-9])`);

  const issues: OutboundPolicyCoverageIssue[] = [];
  const reported = new Set<string>();
  for (const [code, entry] of values) {
    for (const v of entry.values) {
      const hit = renderings(v).find(text => numberPattern(text).test(serialized));
      if (!hit || reported.has(code)) continue;
      reported.add(code);
      issues.push({
        field_code: code, field_name: entry.name,
        reason: `正文含该字段的原始数值「${hit}」（未经脱敏）`,
        required_role: REQUIRED_ROLE,
      });
    }
  }

  const bounds: Array<{ code: string; lo: number; hi: number }> = [];
  if (hasTable('industrial_limits')) {
    for (const row of db.prepare('SELECT param_code, min_value, max_value FROM industrial_limits WHERE enabled=1')
      .all() as Array<{ param_code: string; min_value: number; max_value: number }>) {
      bounds.push({ code: row.param_code, lo: row.min_value, hi: row.max_value });
    }
  }
  if (hasTable('constraint_rules') && columnsOf('constraint_rules').has('lower_bound')) {
    for (const row of db.prepare(`SELECT target_scope_code, lower_bound, upper_bound FROM constraint_rules
      WHERE lower_bound IS NOT NULL AND upper_bound IS NOT NULL`).all() as Array<{
        target_scope_code: string; lower_bound: number; upper_bound: number;
      }>) {
      bounds.push({ code: row.target_scope_code, lo: row.lower_bound, hi: row.upper_bound });
    }
  }
  for (const bound of bounds) {
    if (!values.has(bound.code) || reported.has(bound.code)) continue;
    if (!Number.isFinite(bound.lo) || !Number.isFinite(bound.hi)) continue;
    const esc = (n: number) => String(n).replace(/[.\-]/g, match => `\\${match}`);
    if (new RegExp(`\\[\\s*${esc(bound.lo)}\\s*,\\s*${esc(bound.hi)}\\s*\\]`).test(serialized)) {
      reported.add(bound.code);
      issues.push({
        field_code: bound.code, field_name: values.get(bound.code)!.name,
        reason: `正文含该字段的原始区间「[${bound.lo}, ${bound.hi}]」（未按字段策略变换）`,
        required_role: REQUIRED_ROLE,
      });
    }
  }
  return issues;
}
