/**
 * H1：出境文本"泄漏金丝雀"扫描（核心能力提升方案 · 增补篇）
 *
 * 定位：与脱敏管道**完全独立**的最后一道泄漏防线。
 * 现有安全模型是"脱敏管道正确 ⇒ 不泄漏"——管道任何一处 bug（值漏注册/规则
 * 失配/新代码绕过管道）即裸奔。本服务在最终出口对外发文本做独立扫描，把安全
 * 升级为双重独立验证（defense in depth）。
 *
 * ⛔ 独立性铁律：本文件**禁止 import 任何脱敏管道代码**（desensitization-pipeline /
 * obfuscation-engine / task_field_mappings 表）。敏感清单直接查库构建——如果取数
 * 路径与管道共享，管道的 bug 会同时骗过金丝雀，独立性即失效。
 *
 * 扫描范围（与方案 H1 一致，刻意只盯 C 类）：
 *   - C 类字段（field_classification.classification='C' 或 external_send_allowed=0）
 *     在任务六层值表中的全部原始数值（≥4 有效数字，含千分位/科学计数/尾零格式变体）
 *   - C 类字段的真实字段名（精确子串）
 *   - 图谱节点位号 node_code（≥4 字符，装置指纹）
 *   - 原料/产品真实名称（≥3 字符）
 *   为什么不查 A/B 类值：P3 直传低敏字段的原值**合法**出现在外发文本中，全字段
 *   匹配会海量误报；C 类是"绝不可见"的硬保证，是金丝雀的本职。
 *
 * 命中处理（由接入方决定）：canary_mode 设置 = 'block'（默认，阻断）/ 'warn'
 * （仅审计警告放行）。不提供 'off'——安全件不留全关后门。
 * 审计记录只含命中类别与 field_code，**绝不记录原始值本身**。
 */

import { getDatabase } from '../main/database';

// ── 类型 ─────────────────────────────────────────────────────────────────────

export interface CanaryHit {
  kind: 'c_value' | 'c_field_name' | 'node_code' | 'material_name';
  /** 命中的字段编码 / 位号 / 名称标识（不含原始数值） */
  field_code: string;
  /** 命中类别的人话说明（审计/报错展示用） */
  label: string;
}

export interface CanaryInventory {
  /** C 类原始数值的规范化签名集合（签名 → field_code） */
  valueSignatures: Map<string, string>;
  /** C 类真实字段名（≥2 字符） → field_code */
  fieldNames: Map<string, string>;
  /** 图谱位号（≥4 字符） */
  nodeCodes: Set<string>;
  /** 原料/产品真实名称（≥3 字符） */
  materialNames: Set<string>;
}

export interface CanaryScanResult {
  clean: boolean;
  hits: CanaryHit[];
  scannedChars: number;
  inventorySize: { values: number; fieldNames: number; nodeCodes: number; materialNames: number };
  elapsedMs: number;
}

// ── 数字签名 ─────────────────────────────────────────────────────────────────

/**
 * 把数值规范化为"有效数字签名"：剥离符号/小数点/千分位/指数与前导零后的有效
 * 数字序列（去尾零）。同一物理量的全部书写变体（1234.5 / 1,234.50 / 1.2345e3 /
 * 01234.5）归一为同一签名 "12345"，精确等值匹配、零容差——P1 扰动后的值签名
 * 必然不同，不会误伤合法的扰动输出。
 * 返回 null 表示该值不参与匹配（非有限数 / 有效数字 < minSigDigits）。
 */
export function numberSignature(value: number | string, minSigDigits = 4): string | null {
  const num = typeof value === 'number' ? value : parseFloat(String(value).replace(/,/g, ''));
  if (!isFinite(num) || num === 0) return null;
  // 用足够精度的指数形式提取有效数字（17 位覆盖 double 全精度）
  const mantissa = Math.abs(num).toExponential(15).split('e')[0].replace('.', '').replace(/0+$/, '');
  if (mantissa.length < minSigDigits) return null;
  return mantissa;
}

/** 常见物理常数/数学常数的签名白名单（这些数值出现在外发文本中不算泄漏）；导出仅供回归测试断言，勿在业务侧修改集合内容 */
export const CONSTANT_SIGNATURES = new Set<string>(
  [9.80665, 9.81, 3.14159265358979, 3.1416, 8.314, 8.31446, 273.15, 101.325, 101325,
   22.414, 22.4, 6.02214076e23, 1.380649e-23, 2.71828182845905, 1013.25, 760.0001 /* 占位防 760 整数被滤 */]
    .map(v => numberSignature(v, 3))
    .filter((s): s is string => s !== null)
);

/** 从外发文本中提取全部数字 token 的签名集合（含千分位/科学计数变体） */
export function extractTextNumberSignatures(text: string, minSigDigits = 4): Set<string> {
  const out = new Set<string>();
  // 数字 token：可选符号 + 数字（允许千分位逗号）+ 可选小数 + 可选指数
  const re = /-?\d{1,3}(?:,\d{3})+(?:\.\d+)?(?:[eE][+-]?\d+)?|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const sig = numberSignature(m[0], minSigDigits);
    if (sig) out.add(sig);
  }
  return out;
}

// ── 敏感清单构建（独立取数） ──────────────────────────────────────────────────

/**
 * 为任务构建敏感清单。直接查库，与脱敏管道零共享。
 * 任何一步查询失败按"该来源为空"降级（金丝雀自身故障不阻断主管线——
 * 但 block 模式下扫描函数本身抛错会被接入方 catch 后按配置处理）。
 */
export function buildInventory(taskId: number): CanaryInventory {
  const db = getDatabase();
  const inv: CanaryInventory = {
    valueSignatures: new Map(),
    fieldNames: new Map(),
    nodeCodes: new Set(),
    materialNames: new Set(),
  };

  // 1. C 类字段集合（classification='C' 或显式禁外发）
  let cFields: { field_code: string }[] = [];
  try {
    cFields = db.prepare(
      "SELECT field_code FROM field_classification WHERE classification = 'C' OR external_send_allowed = 0"
    ).all() as { field_code: string }[];
  } catch { /* 表缺失按空处理 */ }
  const cSet = new Set(cFields.map(f => f.field_code));

  if (cSet.size > 0) {
    const codes = [...cSet];
    const ph = codes.map(() => '?').join(',');

    // 2. C 类字段真实名称（field_dictionary + 各值表的 field_name 冗余列）
    try {
      const rows = db.prepare(`SELECT field_code, field_name FROM field_dictionary WHERE field_code IN (${ph})`).all(...codes) as { field_code: string; field_name: string }[];
      for (const r of rows) {
        if (r.field_name && r.field_name.trim().length >= 2) inv.fieldNames.set(r.field_name.trim(), r.field_code);
      }
    } catch { /* 降级 */ }

    // 3. C 类字段在本任务六层值表中的全部原始数值
    const addVal = (code: string, v: unknown) => {
      if (v === null || v === undefined) return;
      const sig = numberSignature(v as number | string);
      if (sig && !CONSTANT_SIGNATURES.has(sig)) inv.valueSignatures.set(sig, code);
    };
    try {
      const rows = db.prepare(`
        SELECT field_code, field_name, setpoint_value, actual_value, average_value, max_value, min_value,
               fluctuation_value, current_value, value_t_minus_1, value_t_minus_2
        FROM task_process_metric_values WHERE task_id = ? AND field_code IN (${ph})
      `).all(taskId, ...codes) as Record<string, unknown>[];
      for (const r of rows) {
        const code = String(r.field_code);
        for (const col of ['setpoint_value', 'actual_value', 'average_value', 'max_value', 'min_value', 'fluctuation_value', 'current_value', 'value_t_minus_1', 'value_t_minus_2']) addVal(code, r[col]);
        const fn = String(r.field_name || '').trim();
        if (fn.length >= 2) inv.fieldNames.set(fn, code);
      }
    } catch { /* 降级 */ }
    try {
      const rows = db.prepare(`
        SELECT field_code, field_name, value_number, value_text
        FROM task_raw_material_metric_values WHERE task_id = ? AND field_code IN (${ph})
      `).all(taskId, ...codes) as Record<string, unknown>[];
      for (const r of rows) {
        const code = String(r.field_code);
        addVal(code, r.value_number);
        if (r.value_text) addVal(code, r.value_text);
        const fn = String(r.field_name || '').trim();
        if (fn.length >= 2) inv.fieldNames.set(fn, code);
      }
    } catch { /* 降级 */ }
    try {
      const rows = db.prepare(`
        SELECT result_code AS field_code, result_name AS field_name, current_value_number, target_value_number, deviation_value
        FROM task_stage_result_values WHERE task_id = ? AND result_code IN (${ph})
      `).all(taskId, ...codes) as Record<string, unknown>[];
      for (const r of rows) {
        const code = String(r.field_code);
        for (const col of ['current_value_number', 'target_value_number', 'deviation_value']) addVal(code, r[col]);
        const fn = String(r.field_name || '').trim();
        if (fn.length >= 2) inv.fieldNames.set(fn, code);
      }
    } catch { /* 降级 */ }
    try {
      const rows = db.prepare(`
        SELECT field_code, field_name, current_value_number, target_value_number, actual_value_number, deviation_value
        FROM task_product_result_values WHERE task_id = ? AND field_code IN (${ph})
      `).all(taskId, ...codes) as Record<string, unknown>[];
      for (const r of rows) {
        const code = String(r.field_code);
        for (const col of ['current_value_number', 'target_value_number', 'actual_value_number', 'deviation_value']) addVal(code, r[col]);
        const fn = String(r.field_name || '').trim();
        if (fn.length >= 2) inv.fieldNames.set(fn, code);
      }
    } catch { /* 降级 */ }

    // 3b. H4 经济系数（C 级商业机密，永不出境）——表由 H4 创建，未建时静默跳过
    try {
      const rows = db.prepare('SELECT field_code, value FROM field_economics').all() as { field_code: string; value: number }[];
      for (const r of rows) addVal(`economics:${r.field_code}`, r.value);
    } catch { /* H4 未实施，跳过 */ }
  }

  // 3c. V4.0 C1 经济金丝雀扩种：经济值是本地机密，即便未进入任务六层包也要兜底扫描。
  try {
    const addEconomicVal = (code: string, v: unknown) => {
      if (v === null || v === undefined) return;
      const sig = numberSignature(v as number | string);
      if (sig && !CONSTANT_SIGNATURES.has(sig)) inv.valueSignatures.set(sig, code);
    };

    const econRows = db.prepare('SELECT field_code, value FROM field_economics').all() as { field_code: string; value: number }[];
    for (const r of econRows) addEconomicVal(`economics:${r.field_code}`, r.value);

    // 只播激活账套价格，避免历史账套无限膨胀导致每次外发扫描变慢。
    const priceRows = db.prepare(`
      SELECT ep.item_code, ep.unit_price
      FROM econ_prices ep
      JOIN econ_price_books b ON b.id = ep.book_id
      WHERE b.is_active = 1
    `).all() as { item_code: string; unit_price: number }[];
    for (const r of priceRows) addEconomicVal(`econ_price:${r.item_code}`, r.unit_price);

    // 仅最近 5 条快照，按勘误 §4.3-3 控量。
    const snapRows = db.prepare(`
      SELECT id, raw_cost, energy_cost, product_revenue, gross_margin
      FROM econ_calc_snapshots
      ORDER BY datetime(created_at) DESC, id DESC
      LIMIT 5
    `).all() as Array<{ id: number; raw_cost: number; energy_cost: number; product_revenue: number; gross_margin: number }>;
    for (const r of snapRows) {
      addEconomicVal(`econ_snapshot:${r.id}:raw_cost`, r.raw_cost);
      addEconomicVal(`econ_snapshot:${r.id}:energy_cost`, r.energy_cost);
      addEconomicVal(`econ_snapshot:${r.id}:product_revenue`, r.product_revenue);
      addEconomicVal(`econ_snapshot:${r.id}:gross_margin`, r.gross_margin);
    }
  } catch { /* V4.0 经济表未建/查询失败时跳过，不影响主金丝雀 */ }

  // 3d. P4-1 无量纲化基准值（ref 为 C 级数据，绝不出境——外发包只应含 value/ref 比值）。
  // 与 C 类字段集合无关（任何分级的字段都可配无量纲化），故置于 cSet 门外独立扫描。
  try {
    const addRefVal = (code: string, v: unknown) => {
      if (v === null || v === undefined) return;
      const sig = numberSignature(v as number | string);
      if (sig && !CONSTANT_SIGNATURES.has(sig)) inv.valueSignatures.set(sig, code);
    };
    const rows = db.prepare('SELECT field_code, ref_value FROM dimensionless_refs WHERE task_id = ?').all(taskId) as { field_code: string; ref_value: number }[];
    for (const r of rows) addRefVal(`dimensionless_ref:${r.field_code}`, r.ref_value);
  } catch { /* 表未建/查询失败，静默跳过 */ }

  // 4. 图谱位号（≥4 字符；装置指纹，无论字段分级）
  try {
    const rows = db.prepare("SELECT node_code FROM cp_graph_nodes WHERE is_active = 1 AND node_code IS NOT NULL AND length(node_code) >= 4").all() as { node_code: string }[];
    for (const r of rows) inv.nodeCodes.add(r.node_code.trim());
  } catch { /* 降级 */ }

  // 5. 原料/产品真实名称（≥3 字符；本任务原料 + 产品字典）
  try {
    const rows = db.prepare('SELECT material_type_name FROM task_raw_materials WHERE task_id = ?').all(taskId) as { material_type_name: string }[];
    for (const r of rows) {
      const n = (r.material_type_name || '').trim();
      if (n.length >= 3) inv.materialNames.add(n);
    }
  } catch { /* 降级 */ }
  try {
    const rows = db.prepare('SELECT product_name FROM cp_graph_product_defs WHERE is_active = 1').all() as { product_name: string }[];
    for (const r of rows) {
      const n = (r.product_name || '').trim();
      if (n.length >= 3) inv.materialNames.add(n);
    }
  } catch { /* 降级 */ }

  return inv;
}

// ── 扫描 ─────────────────────────────────────────────────────────────────────

/** 纯函数：对外发文本做泄漏扫描。 */
export function scanOutboundText(text: string, inv: CanaryInventory): CanaryScanResult {
  const t0 = Date.now();
  const hits: CanaryHit[] = [];
  const seen = new Set<string>(); // 去重：同一标识只报一次

  // 1. 数值签名比对
  if (inv.valueSignatures.size > 0) {
    const textSigs = extractTextNumberSignatures(text);
    for (const [sig, code] of inv.valueSignatures) {
      if (textSigs.has(sig)) {
        const key = `v:${code}`;
        if (!seen.has(key)) {
          seen.add(key);
          hits.push({ kind: 'c_value', field_code: code, label: `C 类字段 ${code} 的原始数值` });
        }
      }
    }
  }

  // 2. C 类字段名精确子串
  for (const [name, code] of inv.fieldNames) {
    if (text.includes(name)) {
      const key = `f:${code}:${name}`;
      if (!seen.has(key)) {
        seen.add(key);
        hits.push({ kind: 'c_field_name', field_code: code, label: `C 类字段真实名称（${code}）` });
      }
    }
  }

  // 3. 位号精确子串
  for (const code of inv.nodeCodes) {
    if (text.includes(code)) {
      const key = `n:${code}`;
      if (!seen.has(key)) {
        seen.add(key);
        hits.push({ kind: 'node_code', field_code: code, label: `图谱位号 ${code}` });
      }
    }
  }

  // 4. 原料/产品名称精确子串
  for (const name of inv.materialNames) {
    if (text.includes(name)) {
      const key = `m:${name}`;
      if (!seen.has(key)) {
        seen.add(key);
        hits.push({ kind: 'material_name', field_code: name, label: '原料/产品真实名称' });
      }
    }
  }

  return {
    clean: hits.length === 0,
    hits,
    scannedChars: text.length,
    inventorySize: {
      values: inv.valueSignatures.size,
      fieldNames: inv.fieldNames.size,
      nodeCodes: inv.nodeCodes.size,
      materialNames: inv.materialNames.size,
    },
    elapsedMs: Date.now() - t0,
  };
}

/** 便捷入口：按任务构建清单并扫描。 */
export function scanForTask(taskId: number, text: string): CanaryScanResult {
  return scanOutboundText(text, buildInventory(taskId));
}

/** 读取金丝雀模式：'block'（默认）| 'warn'。不提供 off。 */
export function getCanaryMode(): 'block' | 'warn' {
  try {
    const db = getDatabase();
    const row = db.prepare("SELECT setting_value FROM app_settings WHERE setting_key = 'canary_mode'").get() as { setting_value: string } | undefined;
    return row?.setting_value === 'warn' ? 'warn' : 'block';
  } catch {
    return 'block'; // 读取失败按最严格处理
  }
}
