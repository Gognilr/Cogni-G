/** 驳回原因的权威目录。标签描述专家选择，不是工艺变量对或因果强度。 */
export interface RejectionReason {
  id: string;
  category: string;
  label: string;
  field_code?: string;
}

const catalog = new Map<string, Readonly<RejectionReason>>();
function group(prefix: string, category: string, labels: Record<string, string>) {
  for (const [key, label] of Object.entries(labels)) {
    const id = prefix + '.' + key;
    catalog.set(id, Object.freeze({ id, category, label }));
  }
}
group('equipment', '设备限制', {
  capacity: '设备产能受限', maintenance: '设备维护/检修中', precision: '控制精度不足', failure: '设备临时故障',
});
group('scheduling', '排产计划', {
  conflict: '排产计划冲突', timeline: '执行时间窗口不足', priority: '其他优先任务插队',
});
group('material', '原料供应', {
  shortage: '原料库存不足', quality: '原料质量不达标', substitution: '需切换原料批次', supplier: '供应商交货延迟',
});
group('safety', '安全合规', {
  risk: '操作安全风险过高', regulation: '违反安全规程', environment: '环保排放超限',
});
group('other', '其他原因', {
  experience: '专家经验判断不适用', data: '数据质量存疑',
});

export const REJECTION_REASONS = Object.freeze([...catalog.values()]);

const text = (value: unknown): string => typeof value === 'string' ? value.trim() : '';
type Legacy = string | { category: string; label: string; field_code?: string };
type Stored = RejectionReason | Legacy;
const fromCatalog = (tag: Stored): tag is RejectionReason => typeof tag !== 'string' && 'id' in tag;

function parseTag(value: unknown): Stored | null {
  // 旧版字符串可为目录编号，也可为历史回放的自由文字。后者原样保留，不产生目录身份。
  if (typeof value === 'string') return catalog.get(value.trim()) ?? (value.trim() ? value : null);
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const tag = value as Record<string, unknown>;
  const field = text(tag.field_code);
  if (tag.field_code != null && (!field || /[\u0000-\u001f\u007f]/u.test(field))) return null;
  const association = field ? { field_code: field } : {};
  if ('id' in tag) {
    // 即使带了貌似合法的名称，未知 id 也不得回退为旧标签或伪造一个新类别。
    const match = catalog.get(text(tag.id));
    return match ? { ...match, ...association } : null;
  }
  const category = text(tag.category) || text(tag.parent);
  const label = text(tag.label) || text(tag.child);
  if (!category && !label) return null;
  const exact = REJECTION_REASONS.find(row => row.category === category && row.label === label);
  // 非目录历史分类只留原始业务说明；不作为专家确认的字段、关联或模型输入。
  return exact ? { ...exact, ...association } : { category, label };
}

/** 新决策整组校验；旧记录只读投影时隔离单个坏值，不改审计与历史行。 */
function parseTags(raw: string | null | undefined, strict: boolean): Stored[] {
  let values: unknown;
  try { values = typeof raw === 'string' ? JSON.parse(raw) : null; } catch { values = null; }
  if (!Array.isArray(values) || !values.length) {
    if (strict) throw new Error('驳回原因标签必须为非空数组');
    return [];
  }
  const result: Stored[] = [];
  const seen = new Map<string, string | undefined>();
  for (const value of values) {
    const tag = parseTag(value);
    if (!tag) {
      if (strict) throw new Error('驳回原因编号或关联字段无效');
      continue;
    }
    if (fromCatalog(tag)) {
      if (seen.has(tag.id)) {
        if (strict && seen.get(tag.id) !== tag.field_code) throw new Error('同一驳回原因关联了不同字段');
        continue;
      }
      seen.set(tag.id, tag.field_code);
    }
    result.push(tag);
  }
  return result;
}

export function normalizeRejectionTags(raw: string | null | undefined): string {
  return JSON.stringify(parseTags(raw, true));
}

/** 只读消费：无编号旧文本可在本机回看，不把未验证文字、关联字段或内部编号塞进提示词。 */
export function readRejectionReasons(raw: string | null | undefined) {
  const values = parseTags(raw, false);
  const reasons = values.filter(fromCatalog);
  const labels = reasons.map(tag => tag.category + '/' + tag.label);
  const local = values.map(tag => {
    const label = typeof tag === 'string' ? tag : [tag.category, tag.label].filter(Boolean).join('/');
    return fromCatalog(tag) ? label : '历史记录：' + label;
  });
  return {
    reasons,
    promptText: labels.join('、'),
    localText: local.join('、'),
  };
}
