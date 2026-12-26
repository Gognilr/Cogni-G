/**
 * B2-6（OPT-18）：服务端受限纯静态内联 <svg> 工业图表生成器。
 *
 * 安全与真实性铁律：
 * 1. 仅基于主进程可信结构化数据生成极简纯静态 <svg>：
 *    - 零 <script>、零 on* 事件属性、零 <foreignObject>、零 style 属性、零外链 URI（含 http(s): / javascript: / data: / href / xlink:href / url(...)）。
 *    - 仅允许白名单标签：svg / g / rect / line / circle / text / title。
 * 2. 仅渲染两类具备确定性真实数据支撑的工业图：
 *    - 目标 vs 实测对照图（要求同时具备有限目标值与有限实测/当前值）；
 *    - 设定值/实测值 vs 安全区间子弹图（要求具备有限安全上下限 safe_range_min < safe_range_max 及有限实测或设定值）。
 * 3. 诚实降级：缺少数据或安全上下限时返回 null 显式跳过，绝不伪造安全区间、置信带或 SHAP 瀑布图。
 */

export type ReportChartLocale = 'zh' | 'en';

export interface TargetVsActualChartItem {
  label: string;
  target: number;
  actual: number;
  targetDisplay: string;
  actualDisplay: string;
  actualKind: 'actual' | 'current';
  unit?: string | null;
}

export interface SafetyBulletChartItem {
  label: string;
  safeMin: number;
  safeMax: number;
  safeMinDisplay: string;
  safeMaxDisplay: string;
  actual?: number | null;
  actualDisplay?: string | null;
  setpoint?: number | null;
  setpointDisplay?: string | null;
  unit?: string | null;
}

const MAX_CHART_ITEMS = 12;

export function parseStrictFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const parsed = parseFloat(trimmed);
    if (!Number.isFinite(parsed)) return null;
    // 拒绝尾部含非数字字符的脏字符串
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed)) return null;
    return parsed;
  }
  return null;
}

/**
 * 与 quantity-format.ts 保持同源算法（decimals = max(0, ceil(-log10(precision_abs)))），
 * 零数据库/Electron 依赖，供纯 Node 离线报告与图表模块复用。
 * 未配置正有限 precision_abs 时保持原值字符串，绝不硬编码 toFixed(n) 冒充精度。
 */
export function formatQuantityByPrecisionAbs(
  value: number,
  precisionAbs: number | null | undefined,
): string {
  if (!Number.isFinite(value)) return '—';
  if (precisionAbs == null || !Number.isFinite(precisionAbs) || precisionAbs <= 0) {
    return String(value);
  }
  const raw = Math.ceil(-Math.log10(precisionAbs));
  const decimals = raw < 0 ? 0 : raw;
  return value.toFixed(decimals);
}

function escapeSvgText(value: unknown): string {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/=/g, '&#61;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function truncateLabel(raw: string, maxLen: number): string {
  const clean = raw.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return clean.slice(0, Math.max(1, maxLen - 1)) + '…';
}

function coord(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isFinite(rounded) ? String(rounded) : '0';
}

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

/**
 * 渲染「目标 vs 实测/当前对照图」（纯静态内联 <svg>）。
 * 每项独立归一化比例尺，避免不同物理量纲（如温度 ℃ 与压力 MPa）混用绝对刻度失真。
 * 无有效条目时返回 null（显式跳过）。
 */
export function buildTargetVsActualSvg(
  rawItems: TargetVsActualChartItem[],
  locale: ReportChartLocale,
): string | null {
  const items = rawItems
    .filter(item => Number.isFinite(item.target) && Number.isFinite(item.actual))
    .slice(0, MAX_CHART_ITEMS);
  if (items.length === 0) return null;

  const isEn = locale === 'en';
  const width = 680;
  const headerHeight = 46;
  const rowHeight = 44;
  const footerHeight = 14;
  const height = headerHeight + items.length * rowHeight + footerHeight;

  const labelRightX = 168;
  const trackX = 178;
  const trackW = 290;
  const valueTextX = 480;

  const titleText = isEn ? 'Target vs. Actual Comparison' : '目标值与实测值对照图';
  const legendTarget = isEn ? 'Target' : '目标值';
  const legendActual = isEn ? 'Actual / Current' : '实测 / 当前值';

  const parts: string[] = [];
  parts.push(
    `<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${escapeSvgText(titleText)}">`,
  );
  parts.push(`<title>${escapeSvgText(titleText)}</title>`);
  parts.push(`<rect x="0" y="0" width="${width}" height="${height}" rx="6" fill="#ffffff" stroke="#cbd5e1" stroke-width="1"/>`);

  // 标题与图例
  parts.push(
    `<text x="16" y="22" fill="#0f172a" font-size="13" font-weight="700" font-family="sans-serif">${escapeSvgText(titleText)}</text>`,
  );
  parts.push(`<rect x="440" y="13" width="12" height="8" rx="2" fill="#94a3b8"/>`);
  parts.push(
    `<text x="456" y="21" fill="#475569" font-size="11" font-family="sans-serif">${escapeSvgText(legendTarget)}</text>`,
  );
  parts.push(`<rect x="530" y="13" width="12" height="8" rx="2" fill="#2563eb"/>`);
  parts.push(
    `<text x="546" y="21" fill="#475569" font-size="11" font-family="sans-serif">${escapeSvgText(legendActual)}</text>`,
  );
  parts.push(`<line x1="16" y1="36" x2="${width - 16}" y2="36" stroke="#e2e8f0" stroke-width="1"/>`);

  items.forEach((item, index) => {
    const rowTop = headerHeight + index * rowHeight;
    const midY = rowTop + 21;

    if (index % 2 === 1) {
      parts.push(`<rect x="8" y="${rowTop}" width="${width - 16}" height="${rowHeight}" rx="3" fill="#f8fafc"/>`);
    }

    const unitSuffix = item.unit && String(item.unit).trim() ? ` (${String(item.unit).trim()})` : '';
    const displayLabel = truncateLabel(`${item.label}${unitSuffix}`, 22);
    parts.push(
      `<text x="${labelRightX}" y="${midY + 4}" fill="#1e293b" font-size="11" text-anchor="end" font-family="sans-serif">${escapeSvgText(displayLabel)}</text>`,
    );

    // 独立归一化刻度：支持正值、零值与负值
    const lo = Math.min(0, item.target, item.actual);
    const hi = Math.max(0, item.target, item.actual);
    const rawSpan = hi - lo;
    const pad = rawSpan > 0 ? rawSpan * 0.15 : Math.max(1, Math.abs(hi) * 0.25);
    const axisMin = lo < 0 ? lo - pad : 0;
    const axisMax = hi + pad;
    const span = axisMax - axisMin > 0 ? axisMax - axisMin : 1;

    const toX = (v: number) => trackX + clamp((v - axisMin) / span, 0, 1) * trackW;
    const zeroX = toX(0);
    const targetX = toX(item.target);
    const actualX = toX(item.actual);

    // 背景轨道
    parts.push(`<rect x="${trackX}" y="${rowTop + 8}" width="${trackW}" height="26" rx="3" fill="#f1f5f9"/>`);

    // 目标条（上半）
    const tBarX = Math.min(zeroX, targetX);
    const tBarW = Math.max(2, Math.abs(targetX - zeroX));
    parts.push(`<rect x="${coord(tBarX)}" y="${rowTop + 10}" width="${coord(tBarW)}" height="9" rx="2" fill="#94a3b8"/>`);

    // 实测/当前条（下半）
    const aBarX = Math.min(zeroX, actualX);
    const aBarW = Math.max(2, Math.abs(actualX - zeroX));
    parts.push(`<rect x="${coord(aBarX)}" y="${rowTop + 22}" width="${coord(aBarW)}" height="9" rx="2" fill="#2563eb"/>`);

    // 目标参考竖线
    parts.push(
      `<line x1="${coord(targetX)}" y1="${rowTop + 7}" x2="${coord(targetX)}" y2="${rowTop + 35}" stroke="#334155" stroke-width="1.5" stroke-dasharray="2,2"/>`,
    );

    // 右侧精确数值文本（遵守 precision_abs 格式化结果）
    const actualTag = item.actualKind === 'current'
      ? (isEn ? 'Cur' : '当前')
      : (isEn ? 'Act' : '实测');
    const targetTag = isEn ? 'Tgt' : '目标';
    const unitTail = item.unit && String(item.unit).trim() ? ` ${String(item.unit).trim()}` : '';
    const line1 = `${actualTag} ${item.actualDisplay}${unitTail}`;
    const line2 = `${targetTag} ${item.targetDisplay}${unitTail}`;
    parts.push(
      `<text x="${valueTextX}" y="${rowTop + 18}" fill="#1d4ed8" font-size="11" font-weight="600" font-family="sans-serif">${escapeSvgText(line1)}</text>`,
    );
    parts.push(
      `<text x="${valueTextX}" y="${rowTop + 32}" fill="#64748b" font-size="10" font-family="sans-serif">${escapeSvgText(line2)}</text>`,
    );
  });

  parts.push('</svg>');
  return parts.join('');
}

/**
 * 渲染「设定值/实测值 vs 安全区间子弹图」（纯静态内联 <svg>）。
 * 仅对具备有限安全上下限（safeMin < safeMax）且至少有有限实测值或设定值的参数渲染；
 * 无合格条目时返回 null（显式跳过，绝不伪造安全区间）。
 */
export function buildSafetyRangeBulletSvg(
  rawItems: SafetyBulletChartItem[],
  locale: ReportChartLocale,
): string | null {
  const items = rawItems
    .filter(item => {
      if (!Number.isFinite(item.safeMin) || !Number.isFinite(item.safeMax) || item.safeMin >= item.safeMax) {
        return false;
      }
      const hasActual = typeof item.actual === 'number' && Number.isFinite(item.actual);
      const hasSetpoint = typeof item.setpoint === 'number' && Number.isFinite(item.setpoint);
      return hasActual || hasSetpoint;
    })
    .slice(0, MAX_CHART_ITEMS);
  if (items.length === 0) return null;

  const isEn = locale === 'en';
  const width = 680;
  const headerHeight = 46;
  const rowHeight = 48;
  const footerHeight = 14;
  const height = headerHeight + items.length * rowHeight + footerHeight;

  const labelRightX = 168;
  const trackX = 178;
  const trackW = 284;
  const valueTextX = 474;

  const titleText = isEn ? 'Process Parameters vs. Safety Range' : '工艺参数安全区间子弹图';
  const legendSafe = isEn ? 'Safety Range' : '安全区间';
  const legendSp = isEn ? 'Setpoint' : '设定值';
  const legendAct = isEn ? 'Actual (In / Out)' : '实测值（正常/越限）';

  const parts: string[] = [];
  parts.push(
    `<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${escapeSvgText(titleText)}">`,
  );
  parts.push(`<title>${escapeSvgText(titleText)}</title>`);
  parts.push(`<rect x="0" y="0" width="${width}" height="${height}" rx="6" fill="#ffffff" stroke="#cbd5e1" stroke-width="1"/>`);

  // 标题与图例
  parts.push(
    `<text x="16" y="22" fill="#0f172a" font-size="13" font-weight="700" font-family="sans-serif">${escapeSvgText(titleText)}</text>`,
  );
  parts.push(`<rect x="330" y="13" width="12" height="8" rx="2" fill="#bbf7d0" stroke="#16a34a" stroke-width="1"/>`);
  parts.push(
    `<text x="346" y="21" fill="#475569" font-size="10" font-family="sans-serif">${escapeSvgText(legendSafe)}</text>`,
  );
  parts.push(`<line x1="428" y1="12" x2="428" y2="22" stroke="#0f172a" stroke-width="2"/>`);
  parts.push(
    `<text x="434" y="21" fill="#475569" font-size="10" font-family="sans-serif">${escapeSvgText(legendSp)}</text>`,
  );
  parts.push(`<circle cx="504" cy="17" r="4" fill="#2563eb"/>`);
  parts.push(`<circle cx="515" cy="17" r="4" fill="#dc2626"/>`);
  parts.push(
    `<text x="524" y="21" fill="#475569" font-size="10" font-family="sans-serif">${escapeSvgText(legendAct)}</text>`,
  );
  parts.push(`<line x1="16" y1="36" x2="${width - 16}" y2="36" stroke="#e2e8f0" stroke-width="1"/>`);

  items.forEach((item, index) => {
    const rowTop = headerHeight + index * rowHeight;
    const barY = rowTop + 14;
    const barH = 14;
    const centerY = barY + barH / 2;

    if (index % 2 === 1) {
      parts.push(`<rect x="8" y="${rowTop}" width="${width - 16}" height="${rowHeight}" rx="3" fill="#f8fafc"/>`);
    }

    const unitSuffix = item.unit && String(item.unit).trim() ? ` (${String(item.unit).trim()})` : '';
    const displayLabel = truncateLabel(`${item.label}${unitSuffix}`, 22);
    parts.push(
      `<text x="${labelRightX}" y="${centerY + 4}" fill="#1e293b" font-size="11" text-anchor="end" font-family="sans-serif">${escapeSvgText(displayLabel)}</text>`,
    );

    const hasActual = typeof item.actual === 'number' && Number.isFinite(item.actual);
    const hasSetpoint = typeof item.setpoint === 'number' && Number.isFinite(item.setpoint);

    const values = [item.safeMin, item.safeMax];
    if (hasActual) values.push(item.actual as number);
    if (hasSetpoint) values.push(item.setpoint as number);

    const minVal = Math.min(...values);
    const maxVal = Math.max(...values);
    const spanRaw = maxVal - minVal;
    const pad = spanRaw > 0 ? spanRaw * 0.15 : 1;
    const axisMin = minVal - pad;
    const axisMax = maxVal + pad;
    const span = axisMax - axisMin > 0 ? axisMax - axisMin : 1;

    const toX = (v: number) => trackX + clamp((v - axisMin) / span, 0, 1) * trackW;
    const safeMinX = toX(item.safeMin);
    const safeMaxX = toX(item.safeMax);

    // 整体轨道
    parts.push(`<rect x="${trackX}" y="${barY}" width="${trackW}" height="${barH}" rx="3" fill="#e2e8f0"/>`);

    // 安全区间带
    const safeW = Math.max(2, safeMaxX - safeMinX);
    parts.push(
      `<rect x="${coord(safeMinX)}" y="${barY}" width="${coord(safeW)}" height="${barH}" rx="2" fill="#bbf7d0" stroke="#16a34a" stroke-width="1"/>`,
    );

    // 安全上下限文字刻度
    parts.push(
      `<text x="${coord(safeMinX)}" y="${rowTop + 41}" fill="#15803d" font-size="9" text-anchor="middle" font-family="sans-serif">${escapeSvgText(item.safeMinDisplay)}</text>`,
    );
    parts.push(
      `<text x="${coord(safeMaxX)}" y="${rowTop + 41}" fill="#15803d" font-size="9" text-anchor="middle" font-family="sans-serif">${escapeSvgText(item.safeMaxDisplay)}</text>`,
    );

    // 设定值竖线标记
    if (hasSetpoint) {
      const spX = toX(item.setpoint as number);
      parts.push(
        `<line x1="${coord(spX)}" y1="${barY - 4}" x2="${coord(spX)}" y2="${barY + barH + 4}" stroke="#0f172a" stroke-width="2"/>`,
      );
    }

    // 实测值主标记圆点
    let outOfRange = false;
    if (hasActual) {
      const actVal = item.actual as number;
      outOfRange = actVal < item.safeMin || actVal > item.safeMax;
      const actX = toX(actVal);
      const fill = outOfRange ? '#dc2626' : '#2563eb';
      parts.push(
        `<circle cx="${coord(actX)}" cy="${coord(centerY)}" r="5" fill="${fill}" stroke="#ffffff" stroke-width="1.5"/>`,
      );
    }

    // 右侧精确数值说明
    const unitTail = item.unit && String(item.unit).trim() ? ` ${String(item.unit).trim()}` : '';
    const line1Parts: string[] = [];
    if (hasActual && item.actualDisplay != null) {
      line1Parts.push(`${isEn ? 'Act' : '实测'} ${item.actualDisplay}${unitTail}`);
    }
    if (hasSetpoint && item.setpointDisplay != null) {
      line1Parts.push(`${isEn ? 'SP' : '设定'} ${item.setpointDisplay}${unitTail}`);
    }
    const statusTag = hasActual
      ? (outOfRange ? (isEn ? ' [OUT]' : ' [越限]') : (isEn ? ' [IN]' : ' [区间内]'))
      : '';
    const line1 = `${line1Parts.join(' · ')}${statusTag}`;
    const line2 = `${isEn ? 'Safe' : '安全'} ${item.safeMinDisplay} ~ ${item.safeMaxDisplay}${unitTail}`;

    parts.push(
      `<text x="${valueTextX}" y="${rowTop + 20}" fill="${outOfRange ? '#dc2626' : '#0f172a'}" font-size="10" font-weight="600" font-family="sans-serif">${escapeSvgText(line1)}</text>`,
    );
    parts.push(
      `<text x="${valueTextX}" y="${rowTop + 34}" fill="#64748b" font-size="10" font-family="sans-serif">${escapeSvgText(line2)}</text>`,
    );
  });

  parts.push('</svg>');
  return parts.join('');
}
