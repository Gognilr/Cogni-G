/**
 * 经济模块运行时总开关（V6.5 E1 / T1-4）
 *
 * 方案：`docs/经济模块暂时下线方案.md` §1 判断二、§9 裁定①。
 *
 * ── 三条设计约束 ────────────────────────────────────────────────────────────
 * 1. **运行时开关，不是编译期开关。** 经济代码必须继续留在 `tsc` 编译范围内——
 *    核心接口漂移即编译红，这是「半年后还拿得回来」的唯一零成本保鲜机制（判断一）。
 *    任何把经济源码排除出 `tsconfig` 的做法都违反本约束。
 * 2. **默认关闭。** 未显式打开即视为下线态。
 * 3. **单一事实源是环境变量。** 主进程在启动最早期把解析结果**归一化写回**
 *    `process.env`，渲染进程与 preload 由此继承同一个值：
 *    - 主进程 / 服务层：`isEconomicsEnabled()`
 *    - preload（`sandbox: true`，无法 require 本地模块）：直接读
 *      `process.env.COGNIG_ECONOMICS === '1'`；env 名与归一化值由 E1 隐藏完整性门
 *      静态比对，防止两侧漂移。
 *
 * 打开方式：`COGNIG_ECONOMICS=on`（或 `1` / `true` / `enabled` / `yes`）。
 * 保鲜链 `npm run verify:econ` 即以打开态跑全部经济门。
 */

/** 开关环境变量名。preload 里有一份同名字面量，由隐藏完整性门比对。 */
export const ECONOMICS_ENV_VAR = 'COGNIG_ECONOMICS';

/** 归一化后写回 env 的「开」值。preload 只认这个值。 */
export const ECONOMICS_ENV_ON = '1';

/** 归一化后写回 env 的「关」值。 */
export const ECONOMICS_ENV_OFF = '0';

/** 默认关闭（方案 §9 裁定①）。 */
export const ECONOMICS_DEFAULT_ENABLED = false;

const TRUTHY = new Set(['1', 'on', 'true', 'yes', 'enabled']);
const FALSY = new Set(['0', 'off', 'false', 'no', 'disabled']);

/**
 * 纯函数解析：显式真值 → true，显式假值 → false，其余（未设置/空串/无法识别）
 * → 默认值。无法识别的值不静默当真，也不抛异常打断启动。
 */
export function resolveEconomicsEnabled(raw: string | undefined | null): boolean {
  if (raw === undefined || raw === null) return ECONOMICS_DEFAULT_ENABLED;
  const value = String(raw).trim().toLowerCase();
  if (!value) return ECONOMICS_DEFAULT_ENABLED;
  if (TRUTHY.has(value)) return true;
  if (FALSY.has(value)) return false;
  return ECONOMICS_DEFAULT_ENABLED;
}

/**
 * 主进程启动最早期调用一次：把解析结果归一化写回 `process.env`，
 * 使随后 spawn 的渲染进程/preload 继承到 `'1'` 或 `'0'` 两个确定值之一。
 * 返回归一化后的布尔值。
 */
export function normalizeEconomicsFlag(env: NodeJS.ProcessEnv = process.env): boolean {
  const enabled = resolveEconomicsEnabled(env[ECONOMICS_ENV_VAR]);
  env[ECONOMICS_ENV_VAR] = enabled ? ECONOMICS_ENV_ON : ECONOMICS_ENV_OFF;
  return enabled;
}

/** 主进程 / 服务层唯一能力查询接口。 */
export function isEconomicsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return resolveEconomicsEnabled(env[ECONOMICS_ENV_VAR]);
}
