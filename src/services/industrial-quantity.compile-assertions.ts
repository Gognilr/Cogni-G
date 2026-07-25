/**
 * industrial-quantity.compile-assertions.ts · V6.0 E1 量纲内核「编译期性质固化」
 *
 * 设计文档 §6.4 要求把「`add(T1, T2)` 编译不过」这类**编译期**性质用 `@ts-expect-error`
 * 固化——运行期测试（test/run-tests.js SE1 段）看不见编译期错误，只有本文件能守住。
 *
 * 机制：本文件在 tsconfig include 范围内，`npm run build` / `npx tsc --noEmit` 会检查它。
 * 一旦某条 `@ts-expect-error` 下面的表达式**变得合法**（类型约束被削弱），tsc 立刻报
 * 「Unused '@ts-expect-error' directive」——即量纲类型安全回潮的告警器。
 * 本文件不含任何运行期逻辑（函数体永不被调用）。
 */
import {
  add,
  sub,
  mul,
  assertDim,
  currency,
  deltaT,
  dimensionless,
  makeQuantity,
  temperature,
  DIM_CURRENCY,
  DIM_TEMPERATURE_DELTA,
  type DimensionKey,
  type MassFlow,
  type Pressure,
  type Quantity,
  type Temperature,
  type TemperatureDelta,
} from './industrial-quantity';

/* istanbul ignore next */
export function __e1CompileAssertions(): void {
  const t1: Temperature = temperature(120);
  const t2: Temperature = temperature(80);
  const dt: TemperatureDelta = deltaT(40);
  const p: Pressure = makeQuantity(101325, 'pa', 'M1L-1T-2' as Pressure['dim']);
  const w: MassFlow = makeQuantity(2.5, 'kg/h', 'M1T-1' as MassFlow['dim']);
  const money = currency(1000);
  const ratio = dimensionless(0.85);

  // ① 温差铁律：绝对温度不可相加（物理无意义），温度 + 温差合法
  // @ts-expect-error 两个绝对温度相加必须编译不过
  add(t1, t2);
  const t3: Temperature = add(t1, dt);
  void t3;

  // ② sub(T1,T2) 产出温差，且温差不可当绝对温度用
  const d2: TemperatureDelta = sub(t1, t2);
  // @ts-expect-error 温差不可赋给绝对温度
  const bad: Temperature = d2;
  void bad;

  // ③ 跨量纲加减编译不过（压力 + 质量流量 / 压力 + 无量纲）
  // @ts-expect-error 压力与质量流量不可相加
  add(p, w);
  // @ts-expect-error 压力与无量纲量不可相减
  sub(p, ratio);

  // ④ CUR 伪量纲：CUR±CUR 合法；CUR 与物理量纲相加编译不过
  const money2 = add(money, currency(20));
  void money2;
  // @ts-expect-error 货币不可与压力相加
  add(money, p);

  // ⑤ 裸 number 不能冒充 Quantity（brand 双保险的第一道）
  // @ts-expect-error 裸 number 禁入
  add(t1, 5);
  // @ts-expect-error 普通对象禁入（缺 brand）
  const fake: Quantity = { value: 1, baseUnit: 'kg', dim: 'M1' as DimensionKey };
  void fake;

  // ⑥ mul 返回宽化 Quantity，必须经 assertDim 才能窄化（禁 as Quantity<X> 直转）
  const line = mul(w, makeQuantity(500, 'CNY/kg', 'CUR1M-1' as DimensionKey));
  const revenue = assertDim(line, DIM_CURRENCY);
  void revenue;
  // @ts-expect-error 宽化 Quantity 不可直接赋给具体量纲别名
  const wrong: Temperature = line;
  void wrong;

  // ⑦ 温差量纲常量类型正确
  const d3 = assertDim(d2, DIM_TEMPERATURE_DELTA);
  void d3;
}
