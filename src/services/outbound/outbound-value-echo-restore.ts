/**
 * V6.8 Z1 ㉞：模型在自由文本里**原样引用**的脱敏数值，回到本地时换回真实值。
 *
 * 装机实测：产品硫走 STAT_PERTURB 外发为 114.8746，模型在风险说明里写「产品硫（…，114.8746 μg/g）」，
 * 代号已被还原成中文名，数字却还是脱敏坐标里的值——专家读到的是一个看似真实、实则被扰动过的「当前值」。
 * 结构化字段（建议区间等）由 desensitizationPipeline.restore 负责；自由文本里的数字此前无人管。
 *
 * 只做**精确回显**的还原：
 *  · 候选只取本任务非直传、非代号的数值映射（原值直传 P3 本来就是真值，代号由身份投影还原）；
 *  · 脱敏值须 ≥3 位有效数字（与外发原始值金丝雀同口径），短数字碰撞面太大；
 *  · 在文本里按整数字面精确匹配（两侧不紧挨数字或小数点），不做近似、不做反算；
 *  · 同一个脱敏串若对应两个不同原值（多轮外发的扰动撞车），整条跳过——宁可不还原也不还原错。
 * 模型自己算出来的新数（差值、比例）不在脱敏映射里，无法可靠还原，本模块不碰。
 */
import { getDatabase } from '../../main/database';
import { desensitizationPipeline } from '../desensitization-pipeline';
import type { TaskFieldMapping } from '../../shared/types/audit';

const NON_VALUE_STRATEGIES = new Set(['FIELD_ALIAS', 'P3_PASS', 'P3_ALIAS']);

function significantDigits(text: string): number {
  const digits = text.replace(/^[-+]/, '').replace('.', '').replace(/^0+/, '');
  return digits.length;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

type EchoMapping = Pick<TaskFieldMapping, 'strategy_type' | 'original_value' | 'desensitized_value'>;

export function buildEchoedValueMap(taskId: number, snapshot?: readonly EchoMapping[]): Map<string, string> {
  let rows: readonly EchoMapping[];
  try {
    rows = snapshot ?? getDatabase().prepare(`SELECT strategy_type, desensitized_value, original_value FROM task_field_mappings
      WHERE task_id=? ORDER BY id DESC`).all(taskId) as EchoMapping[];
  } catch { return new Map(); }
  const candidates = new Map<string, Set<string>>();
  for (const row of rows) {
    if (!row.strategy_type || NON_VALUE_STRATEGIES.has(row.strategy_type)) continue;
    const sent = String(row.desensitized_value ?? '').trim();
    if (!/^[-+]?\d+(\.\d+)?$/.test(sent) || significantDigits(sent) < 3) continue;
    let original = '';
    try { original = String(desensitizationPipeline.decryptFieldValue(String(row.original_value ?? ''))).trim(); } catch { continue; }
    if (!/^[-+]?\d+(\.\d+)?$/.test(original) || original === sent) continue;
    const set = candidates.get(sent) ?? new Set<string>();
    set.add(String(Number(original)));
    candidates.set(sent, set);
  }
  const out = new Map<string, string>();
  for (const [sent, originals] of candidates) {
    if (originals.size === 1) out.set(sent, [...originals][0]);
  }
  return out;
}

export function restoreEchoedDesensitizedValues<T>(taskId: number, payload: T, snapshot?: readonly EchoMapping[]): T {
  const map = buildEchoedValueMap(taskId, snapshot);
  if (map.size === 0) return payload;
  const patterns = [...map.keys()].sort((a, b) => b.length - a.length)
    .map(sent => ({ re: new RegExp(`(?<![\\d.])${escapeRegExp(sent)}(?![\\d]|\\.\\d)`, 'g'), original: map.get(sent) as string }));
  const visit = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(visit);
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, child]) => [key, visit(child)]));
    }
    if (typeof value !== 'string' || !/\d/.test(value)) return value;
    let out = value;
    for (const { re, original } of patterns) out = out.replace(re, original);
    return out;
  };
  return visit(JSON.parse(JSON.stringify(payload))) as T;
}
