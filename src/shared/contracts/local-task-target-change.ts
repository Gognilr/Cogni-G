/** Q029 local, descriptive target intent. Not a setpoint, recommendation, or egress payload. */
export type TargetChangeKind = 'absolute' | 'percentage_point' | 'relative_percent';
export type TargetChangeDirection = 'increase' | 'decrease';

export interface LocalTaskTargetChangeV1 {
  schema_version: 1;
  field_code: string;
  kind: TargetChangeKind;
  direction: TargetChangeDirection;
  magnitude: string;
  baseline: { source: 'operator_declared'; value: string; unit: string };
}

/** Resolve from the current task's registered field, not from renderer input or free text. */
export interface LocalTargetFieldEvidence {
  fieldCode: string;
  unit: string;
  scale: 'percent_0_to_100' | 'ratio_scale' | 'other';
}

type Decimal = { coefficient: bigint; scale: number };
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
export function isLocalTargetFieldCode(code: unknown): code is string {
  return typeof code === 'string' && code === code.trim() && IDENTIFIER.test(code);
}

export function isLocalTargetPercentageUnit(unit: string): boolean {
  return unit === '%' || unit === 'wt%' || unit === 'mol%';
}

const DECIMAL = /^(-?)([0-9]{1,12})(?:\.([0-9]{1,9}))?$/;
const pow = (n: number): bigint => 10n ** BigInt(n);

function fail(): never {
  throw Object.assign(new Error('目标变化口径、数值、单位或基准无效'), { errorCode: 'INVALID_TARGET_CHANGE' });
}

function strictObject(input: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail();
  const result = input as Record<string, unknown>;
  if (Object.keys(result).length !== keys.length || keys.some(k => !Object.hasOwn(result, k))) fail();
  return result;
}

function readDecimal(raw: unknown): Decimal {
  const match = typeof raw === 'string' && raw === raw.trim() ? DECIMAL.exec(raw) : null;
  if (!match) fail();
  const fraction = match[3] ?? '';
  return { coefficient: BigInt(match[1] + match[2] + fraction), scale: fraction.length };
}

function printDecimal({ coefficient, scale }: Decimal): string {
  const negative = coefficient < 0n;
  const digits = String(negative ? -coefficient : coefficient).padStart(scale + 1, '0');
  if (scale === 0) return (negative ? '-' : '') + digits;
  const fraction = digits.slice(-scale).replace(/0+$/, '');
  return (negative ? '-' : '') + digits.slice(0, -scale) + (fraction ? '.' + fraction : '');
}

/**
 * With no request (including historic text-only tasks), return null; never infer or persist intent from text.
 * The computed equivalent is display-only, derived exactly from the explicitly declared baseline.
 */
export function normalizeLocalTaskTargetChange(raw: unknown, field: LocalTargetFieldEvidence):
  { intent: LocalTaskTargetChangeV1; equivalent: { targetValue: string; unit: string } } | null {
  if (raw === null || raw === undefined) return null;
  const i = strictObject(raw, ['schema_version', 'field_code', 'kind', 'direction', 'magnitude', 'baseline']);
  const b = strictObject(i.baseline, ['source', 'value', 'unit']);
  const { kind, direction } = i;
  if (i.schema_version !== 1 || !isLocalTargetFieldCode(i.field_code)
    || !field || i.field_code !== field.fieldCode || typeof field.unit !== 'string' || !field.unit
    || field.unit !== field.unit.trim() || field.unit.length > 32 || /[\u0000-\u001f\u007f]/.test(field.unit)
    || (field.scale !== 'percent_0_to_100' && field.scale !== 'ratio_scale' && field.scale !== 'other')
    // A percent-looking unit with no corresponding scale evidence is ambiguous, even for
    // an absolute change. Do not silently treat it as an unrestricted or ratio field.
    || ((field.scale === 'percent_0_to_100') !== isLocalTargetPercentageUnit(field.unit))
    || b.source !== 'operator_declared' || b.unit !== field.unit
    || (kind !== 'absolute' && kind !== 'percentage_point' && kind !== 'relative_percent')
    || (direction !== 'increase' && direction !== 'decrease')) fail();
  const baseline = readDecimal(b.value);
  const magnitude = readDecimal(i.magnitude);
  if (magnitude.coefficient <= 0n) fail();

  // A percent unit alone does not establish a percentage-scale denominator. For ratios, do not
  // infer scale suitability (e.g. °C, pH or an unknown unit are not approved ratio scales).
  const isPercent = field.scale === 'percent_0_to_100' && isLocalTargetPercentageUnit(field.unit);
  if (kind === 'percentage_point' && !isPercent) fail();
  if (kind === 'relative_percent' && (
    baseline.coefficient <= 0n || (!isPercent && field.scale !== 'ratio_scale')
  )) fail();

  const sign = direction === 'increase' ? 1n : -1n;
  const delta = kind === 'relative_percent'
    ? { coefficient: magnitude.coefficient * baseline.coefficient, scale: magnitude.scale + baseline.scale + 2 }
    : magnitude;
  const scale = Math.max(baseline.scale, delta.scale);
  const base = baseline.coefficient * pow(scale - baseline.scale);
  const target = base + sign * delta.coefficient * pow(scale - delta.scale);
  if (isPercent && (base < 0n || base > 100n * pow(scale) || target < 0n || target > 100n * pow(scale))) fail();
  if (field.scale === 'ratio_scale' && (base < 0n || target < 0n)) fail();

  return {
    intent: {
      schema_version: 1, field_code: i.field_code, kind, direction, magnitude: printDecimal(magnitude),
      baseline: { source: 'operator_declared', unit: field.unit, value: printDecimal(baseline) },
    },
    equivalent: { targetValue: printDecimal({ coefficient: target, scale }), unit: field.unit },
  };
}
