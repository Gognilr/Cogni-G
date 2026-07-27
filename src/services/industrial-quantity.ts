/**
 * industrial-quantity.ts · V6.0 E1 量纲内核（纯类型 + 纯函数区，零 DB 依赖）
 *
 * 设计源：docs/V6.0/E1_量纲内核类型设计.md（Fable 定稿）｜规格源：跃迁建议书 §A1。
 *
 * 目标：让「把 ℃ 当 kPa 用」「t 与 kg 直接相加」这类错误在 **tsc 编译期**死掉（新代码），
 * 或在**构造点运行期**死掉（来自 DB/用户输入的动态值），而不是死在推理结果里。
 *
 * 三条铁律：
 * 1. **brand 双保险**：`__qty` unique symbol 挡住裸 number 冒充；phantom 参数 `D` 挡住跨量纲赋值。
 *    两个 brand 在运行期都不存在（构造器不写 symbol 属性，纯类型断言产出），零运行期开销。
 * 2. **构造即归一**：`Quantity.value` 恒为 base 单位下的值。系统内部（机理式/协调/ML 特征/经济）
 *    只见 base 值；`field_dictionary.unit` 只影响入口解析与出口格式化（对接 quantity-format.ts）。
 * 3. **温度分立**：绝对温度 `Θ1` 与温差 `Θ1Δ` 是两个不相容量纲——`sub(T1,T2)` 产出温差，
 *    `add(T,ΔT)` 合法，`add(T1,T2)` **编译不过**。offset（℃↔K）只作用于绝对温度。
 *
 * DB 查询（field_dictionary / field_type_dimensions / unit_conversions / substance_molar_mass）
 * 全部隔离在 industrial-quantity-service.ts，本文件不 import 任何数据访问层。
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

// ── brand 载体（ambient 声明，零运行期产物；export 是 declaration emit 的要求）──────────
export declare const __dimBrand: unique symbol;
export declare const __qtyBrand: unique symbol;

/**
 * 量纲签名：'M1L-3'（密度）、'Θ1'（温度）、'Θ1Δ'（温差）、'CUR1'（货币）、'DIMLESS'（纯无量纲）。
 * 由量纲指数序列化而来（顺序恒为 CUR→M→L→T→Θ→N），是运行期比对的唯一格式。
 */
export type DimensionKey = string & { readonly [__dimBrand]: true };

/**
 * branded 数量值：value 永远是 base 单位制下的数值（构造时即归一），
 * 转换只发生在展示/导出边界。phantom 参数 D 让不同量纲在编译期不相容。
 */
export interface Quantity<D extends DimensionKey = DimensionKey> {
  /** base 单位下的值（parseFloat 语义，NaN/Infinity 禁入构造器）。 */
  readonly value: number;
  /** base 单位符号（unit_conversions 的 to_unit 侧；无换算族的单位即其自身）。 */
  readonly baseUnit: string;
  /** 量纲签名。 */
  readonly dim: D;
  /** true = 由 mul/div 派生，量纲未经 field_type_dimensions 核验；落库前必须 assertDim。 */
  readonly derived?: boolean;
  /** 类型 brand：阻断裸 number / 普通对象冒充（运行期不存在此属性）。 */
  readonly [__qtyBrand]: true;
}

// ── 常用量纲别名（人工登记常用集，不求全——未登记的直接用 Quantity<DimensionKey>）────────
export type TemperatureDim = 'Θ1' & DimensionKey;
export type TemperatureDeltaDim = 'Θ1Δ' & DimensionKey;
export type PressureDim = 'M1L-1T-2' & DimensionKey;
export type MassFlowDim = 'M1T-1' & DimensionKey;
export type CurrencyDim = 'CUR1' & DimensionKey;
export type DimlessDim = 'DIMLESS' & DimensionKey;

export type Temperature = Quantity<TemperatureDim>;
export type TemperatureDelta = Quantity<TemperatureDeltaDim>;
export type Pressure = Quantity<PressureDim>;
export type MassFlow = Quantity<MassFlowDim>;
export type Currency = Quantity<CurrencyDim>;
export type Dimensionless = Quantity<DimlessDim>;

export const DIM_TEMPERATURE = 'Θ1' as TemperatureDim;
export const DIM_TEMPERATURE_DELTA = 'Θ1Δ' as TemperatureDeltaDim;
export const DIM_CURRENCY = 'CUR1' as CurrencyDim;
export const DIM_DIMLESS = 'DIMLESS' as DimlessDim;

// ── 错误 ────────────────────────────────────────────────────────────────────────
export type DimensionErrorCode =
  | 'DIMENSION_MISMATCH'        // add/sub/cmp 两侧量纲不同
  | 'UNREGISTERED_DIMENSION'    // 字段无 standard_field_type / 未在 field_type_dimensions 登记
  | 'CROSS_DIMENSION_CONVERSION'// 目标单位与量值不同族（复用 unit_conversions 既有跨量纲报错语义）
  | 'NON_FINITE_VALUE'          // NaN / Infinity 禁入构造器
  | 'NOT_A_QUANTITY'            // 裸 number / 伪造对象混入
  | 'CURRENCY_DEGREE'           // CUR 只允许一次幂（元×元 / 元/元/元 非法）
  | 'UNKNOWN_UNIT'              // 单位不在 units / unit_conversions
  | 'UNKNOWN_SUBSTANCE';        // substance_molar_mass 无此物质

/** 量纲错误。**不得被空 catch 静默吞掉**（design-lint 防回潮，见设计文档 §7）。 */
export class DimensionError extends Error {
  readonly code: DimensionErrorCode;
  constructor(code: DimensionErrorCode, message: string) {
    super(`[${code}] ${message}`);
    this.name = 'DimensionError';
    this.code = code;
  }
}

// ── 量纲指数代数 ─────────────────────────────────────────────────────────────────
/** 量纲指数向量。cur=货币伪量纲（不进 M/L/T/Θ），n=物质的量（摩尔桥用）。 */
export interface DimExponents {
  cur: number;
  m: number;
  l: number;
  t: number;
  theta: number;
  n: number;
  /** 温差标记：仅当量纲恰为 Θ1 时有意义（offset 不参与换算）。 */
  delta: boolean;
}

const ZERO_EXP: DimExponents = { cur: 0, m: 0, l: 0, t: 0, theta: 0, n: 0, delta: false };

/** 补齐缺省项的指数向量构造。 */
export function exponents(partial: Partial<DimExponents>): DimExponents {
  return { ...ZERO_EXP, ...partial };
}

function fmtExp(sym: string, e: number): string {
  if (e === 0) return '';
  // 指数保留原样（支持 0.5 这类分数指数），去掉浮点噪声
  const num = Number.isInteger(e) ? String(e) : String(Number(e.toFixed(6)));
  return sym + num;
}

/** 指数向量 → DimensionKey（顺序恒为 CUR→M→L→T→Θ→N，全零 = 'DIMLESS'）。 */
export function dimensionKey(exp: Partial<DimExponents>): DimensionKey {
  const e = exponents(exp);
  const body =
    fmtExp('CUR', e.cur) + fmtExp('M', e.m) + fmtExp('L', e.l) +
    fmtExp('T', e.t) + fmtExp('Θ', e.theta) + fmtExp('N', e.n);
  if (body === '') return DIM_DIMLESS;
  // 温差标记仅对纯 Θ1 有效（ΔT 参与乘除后即退化为普通 Θ 量纲）
  if (e.delta && body === 'Θ1') return DIM_TEMPERATURE_DELTA;
  return body as DimensionKey;
}

const DIM_TOKEN_RE = /(CUR|M|L|T|Θ|N)(-?\d+(?:\.\d+)?)/g;

/** DimensionKey → 指数向量；格式非法返回 null。 */
export function parseDimensionKey(key: string): DimExponents | null {
  if (!key) return null;
  if (key === 'DIMLESS') return exponents({});
  if (key === 'Θ1Δ') return exponents({ theta: 1, delta: true });
  const out = exponents({});
  let consumed = 0;
  DIM_TOKEN_RE.lastIndex = 0;
  let mt: RegExpExecArray | null;
  while ((mt = DIM_TOKEN_RE.exec(key)) !== null) {
    consumed += mt[0].length;
    const v = parseFloat(mt[2] as string);
    switch (mt[1]) {
      case 'CUR': out.cur = v; break;
      case 'M': out.m = v; break;
      case 'L': out.l = v; break;
      case 'T': out.t = v; break;
      case 'Θ': out.theta = v; break;
      case 'N': out.n = v; break;
      default: return null;
    }
  }
  if (consumed !== key.length) return null;
  return out;
}

/** 是否温差量纲（offset 不参与换算的那一类）。 */
export function isDeltaDim(dim: string): boolean {
  return dim === 'Θ1Δ';
}

// ── 构造器（唯一合法入口）─────────────────────────────────────────────────────────
function assertFinite(value: number, what: string): number {
  const v = typeof value === 'number' ? value : parseFloat(String(value));
  if (!Number.isFinite(v)) {
    throw new DimensionError('NON_FINITE_VALUE', `${what} 必须是有限数值，实为 ${String(value)}`);
  }
  return v;
}

/**
 * 构造 Quantity（value 必须已是 base 单位下的值——从原始单位归一请走
 * industrial-quantity-service.fromField / convertToBase）。
 */
export function makeQuantity<D extends DimensionKey>(
  value: number,
  baseUnit: string,
  dim: D,
  opts?: { derived?: boolean }
): Quantity<D> {
  const v = assertFinite(value, '量值');
  const q: { value: number; baseUnit: string; dim: D; derived?: boolean } = {
    value: v,
    baseUnit: baseUnit || '',
    dim,
  };
  if (opts && opts.derived) q.derived = true;
  return Object.freeze(q) as unknown as Quantity<D>;
}

/** 纯无量纲量（比率/收率/百分数已折算成分数等）。 */
export function dimensionless(value: number): Dimensionless {
  return makeQuantity(value, '', DIM_DIMLESS);
}

/** 货币量（CUR 伪量纲，base 单位默认 CNY）。 */
export function currency(value: number, unit = 'CNY'): Currency {
  return makeQuantity(value, unit, DIM_CURRENCY);
}

/** 绝对温度（base 单位默认 'c'，与 unit_conversions 温度族 base 一致）。 */
export function temperature(value: number, baseUnit = 'c'): Temperature {
  return makeQuantity(value, baseUnit, DIM_TEMPERATURE);
}

/**
 * 温差（Θ1Δ）——化工系统最经典的静默 bug 源：温差不许走 offset 换算，
 * 也不许与绝对温度互相赋值（类型层已隔离）。
 */
export function deltaT(value: number, baseUnit = 'c'): TemperatureDelta {
  return makeQuantity(value, baseUnit, DIM_TEMPERATURE_DELTA);
}

/** 运行期结构判别（防裸 number / 伪造对象混入动态边界）。 */
export function isQuantity(v: unknown): v is Quantity {
  if (!v || typeof v !== 'object') return false;
  const o = v as { value?: unknown; baseUnit?: unknown; dim?: unknown };
  return typeof o.value === 'number' && typeof o.baseUnit === 'string' && typeof o.dim === 'string';
}

function requireQuantity(v: unknown, what: string): Quantity {
  if (!isQuantity(v)) {
    throw new DimensionError('NOT_A_QUANTITY', `${what} 不是 Quantity（裸 number/伪造对象禁入）`);
  }
  return v;
}

// ── 运算（编译期同量纲约束 + 运行期再校验，防 as 强转注入）────────────────────────────
function sameDimOrThrow(a: Quantity, b: Quantity, op: string): void {
  if (a.dim !== b.dim) {
    throw new DimensionError('DIMENSION_MISMATCH', `${op}: ${a.dim} 与 ${b.dim} 量纲不同`);
  }
  if (a.baseUnit.trim().toLowerCase() !== b.baseUnit.trim().toLowerCase()) {
    throw new DimensionError(
      'CROSS_DIMENSION_CONVERSION',
      `${op}: 同量纲 Quantity 尚未归一到同一 baseUnit（${a.baseUnit} / ${b.baseUnit}）`,
    );
  }
}

/**
 * 同量纲相加。跨量纲**编译不过**（phantom D 约束），运行期再比对 dim 防 `as` 强转。
 * 温度特例：`add(T, ΔT)` 合法且返回绝对温度；`add(T1, T2)` 编译期即拒（物理无意义）。
 */
export function add<D extends DimensionKey>(
  a: Quantity<D>,
  b: D extends TemperatureDim ? TemperatureDelta : Quantity<D>
): Quantity<D>;
export function add(a: Quantity, b: Quantity): Quantity {
  const qa = requireQuantity(a, 'add 左操作数');
  const qb = requireQuantity(b, 'add 右操作数');
  if (qa.dim === DIM_TEMPERATURE && qb.dim === DIM_TEMPERATURE_DELTA) {
    if (qa.baseUnit.trim().toLowerCase() !== qb.baseUnit.trim().toLowerCase()) {
      throw new DimensionError('CROSS_DIMENSION_CONVERSION', `add: 温度与温差 baseUnit 不一致（${qa.baseUnit} / ${qb.baseUnit}）`);
    }
    return makeQuantity(qa.value + qb.value, qa.baseUnit, qa.dim);
  }
  if (qa.dim === DIM_TEMPERATURE && qb.dim === DIM_TEMPERATURE) {
    throw new DimensionError('DIMENSION_MISMATCH', 'add: 两个绝对温度不可相加（需先取温差 sub）');
  }
  sameDimOrThrow(qa, qb, 'add');
  return makeQuantity(qa.value + qb.value, qa.baseUnit, qa.dim);
}

/**
 * 同量纲相减。温度特例：`sub(T1, T2)` 返回 **TemperatureDelta**（Θ1Δ），
 * `sub(T, ΔT)` 返回绝对温度。
 */
export function sub(a: Temperature, b: Temperature): TemperatureDelta;
export function sub(a: Temperature, b: TemperatureDelta): Temperature;
export function sub<D extends DimensionKey>(a: Quantity<D>, b: Quantity<D>): Quantity<D>;
export function sub(a: Quantity, b: Quantity): Quantity {
  const qa = requireQuantity(a, 'sub 左操作数');
  const qb = requireQuantity(b, 'sub 右操作数');
  if (qa.dim === DIM_TEMPERATURE && qb.dim === DIM_TEMPERATURE) {
    sameDimOrThrow(qa, qb, 'sub');
    return makeQuantity(qa.value - qb.value, qa.baseUnit, DIM_TEMPERATURE_DELTA);
  }
  if (qa.dim === DIM_TEMPERATURE && qb.dim === DIM_TEMPERATURE_DELTA) {
    if (qa.baseUnit.trim().toLowerCase() !== qb.baseUnit.trim().toLowerCase()) {
      throw new DimensionError('CROSS_DIMENSION_CONVERSION', `sub: 温度与温差 baseUnit 不一致（${qa.baseUnit} / ${qb.baseUnit}）`);
    }
    return makeQuantity(qa.value - qb.value, qa.baseUnit, DIM_TEMPERATURE);
  }
  sameDimOrThrow(qa, qb, 'sub');
  return makeQuantity(qa.value - qb.value, qa.baseUnit, qa.dim);
}

function combineExponents(a: Quantity, b: Quantity, sign: 1 | -1, op: string): DimensionKey {
  const ea = parseDimensionKey(a.dim);
  const eb = parseDimensionKey(b.dim);
  if (!ea || !eb) {
    throw new DimensionError('DIMENSION_MISMATCH', `${op}: 无法解析量纲（${a.dim} / ${b.dim}）`);
  }
  const cur = ea.cur + sign * eb.cur;
  if (Math.abs(cur) > 1) {
    throw new DimensionError('CURRENCY_DEGREE', `${op}: 货币量纲只允许一次幂，结果 CUR${cur}`);
  }
  // ΔT 参与乘除后退化为普通 Θ 量纲（温差标记只在加减语境有意义）
  return dimensionKey({
    cur,
    m: ea.m + sign * eb.m,
    l: ea.l + sign * eb.l,
    t: ea.t + sign * eb.t,
    theta: ea.theta + sign * eb.theta,
    n: ea.n + sign * eb.n,
  });
}

function joinUnit(a: string, b: string, sep: '·' | '/'): string {
  if (!a && !b) return '';
  if (!b) return a;
  if (!a) return sep === '·' ? b : `1/${b}`;
  return `${a}${sep}${b}`;
}

function derivedBaseUnit(dim: DimensionKey, a: string, b: string, fallback: string): string {
  if (dim !== DIM_CURRENCY) return fallback;
  const currencyCode = `${a} ${b}`.match(/\b[A-Z]{3}\b/);
  return currencyCode ? currencyCode[0] : fallback;
}

/**
 * 乘法：量纲指数相加，返回泛型宽化的 Quantity（新量纲运行期算）。
 * 结果标记 `derived=true`——若结果量纲未在 field_type_dimensions 登记仍允许存在，
 * 但**落地到字段前必须显式 assertDim()**（服务层 isRegisteredDim 可核验）。
 */
export function mul(a: Quantity, b: Quantity): Quantity {
  const qa = requireQuantity(a, 'mul 左操作数');
  const qb = requireQuantity(b, 'mul 右操作数');
  const dim = combineExponents(qa, qb, 1, 'mul');
  const joined = joinUnit(qa.baseUnit, qb.baseUnit, '·');
  return makeQuantity(qa.value * qb.value, derivedBaseUnit(dim, qa.baseUnit, qb.baseUnit, joined), dim, { derived: true });
}

/** 除法：量纲指数相减（除数为 0 → NON_FINITE_VALUE）。 */
export function div(a: Quantity, b: Quantity): Quantity {
  const qa = requireQuantity(a, 'div 左操作数');
  const qb = requireQuantity(b, 'div 右操作数');
  const dim = combineExponents(qa, qb, -1, 'div');
  if (qb.value === 0) {
    throw new DimensionError('NON_FINITE_VALUE', 'div: 除数为 0');
  }
  const joined = joinUnit(qa.baseUnit, qb.baseUnit, '/');
  return makeQuantity(qa.value / qb.value, derivedBaseUnit(dim, qa.baseUnit, qb.baseUnit, joined), dim, { derived: true });
}

/** 无量纲纯数缩放（量纲不变）。 */
export function scale<D extends DimensionKey>(a: Quantity<D>, k: number): Quantity<D> {
  const qa = requireQuantity(a, 'scale 操作数') as Quantity<D>;
  const kk = assertFinite(k, 'scale 系数');
  return makeQuantity(qa.value * kk, qa.baseUnit, qa.dim);
}

/** 同量纲比较：a<b → -1，a===b → 0，a>b → 1。 */
export function cmp<D extends DimensionKey>(a: Quantity<D>, b: Quantity<D>): -1 | 0 | 1 {
  const qa = requireQuantity(a, 'cmp 左操作数');
  const qb = requireQuantity(b, 'cmp 右操作数');
  sameDimOrThrow(qa, qb, 'cmp');
  return qa.value < qb.value ? -1 : qa.value > qb.value ? 1 : 0;
}

export function lt<D extends DimensionKey>(a: Quantity<D>, b: Quantity<D>): boolean {
  return cmp(a, b) < 0;
}

export function gt<D extends DimensionKey>(a: Quantity<D>, b: Quantity<D>): boolean {
  return cmp(a, b) > 0;
}

/**
 * 动态 → 静态的**唯一合法窄化口**（禁 `as Quantity<X>` 直转，design-lint 防回潮）。
 * 量纲不符抛 DimensionError；通过后返回的量值 derived 标记被清除（已核验）。
 */
export function assertDim<D extends DimensionKey>(q: Quantity, dim: D): Quantity<D> {
  const qq = requireQuantity(q, 'assertDim 操作数');
  if (qq.dim !== (dim as string)) {
    throw new DimensionError('DIMENSION_MISMATCH', `assertDim: 期望 ${dim}，实为 ${qq.dim}`);
  }
  return makeQuantity(qq.value, qq.baseUnit, dim);
}
