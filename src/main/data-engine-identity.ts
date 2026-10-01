/**
 * V6.8 S3-2（R22 / R28）· S3-b：数据引擎的系统身份与执行凭据。
 *
 * 模型链每一步都要求真实 users 行，所以数据引擎在 users 表里有一个真实的系统账号（迁移 v109，
 * `account_kind='system'`）。它必须同时满足三条隔离：
 *   ① 不能登录（auth:login 在校验密码前拒绝）；
 *   ② 不能被管理（用户管理各写通道与仓储层拒绝，列表不列）；
 *   ③ 不能被冒用——本模块持有模块私有的执行凭据（AsyncLocalStorage 里的私有 Symbol）。
 *      任何代码都能手写一个 `{ userId: DATA_ENGINE_USER_ID, … }` 对象，但 governance-service 只在
 *      `isDataEngineContextActive()` 为真时才认这个账号；而进入该上下文的唯一入口是 `runAsDataEngine`。
 *
 * ⚠ `runAsDataEngine` 的调用方由静态门 `test:v68-s3-2-identity-preregistration` 限定：
 *   src 下只有数据引擎编排器（`src/services/ml-engine-orchestrator.ts`）可以出现这个标识符；
 *   governance-service 只允许用只读的 `isDataEngineContextActive`。第二个文件调用 `runAsDataEngine` 即红。
 */
import { AsyncLocalStorage } from 'async_hooks';

/** 与迁移 v109 的 V109_SYSTEM_USER_ID / V109_SYSTEM_USERNAME 逐字相同（门对照）。 */
export const DATA_ENGINE_USER_ID = 900000001;
export const DATA_ENGINE_USERNAME = 'system.data-engine';
/** 审计里的 operator_name；界面据此显示「系统自动（数据引擎）」而不是「本人复核」。 */
export const DATA_ENGINE_DISPLAY_NAME = '系统·数据引擎';

export interface DataEngineActor {
  userId: number;
  name: string;
  /** 与 users.role 一致：系统账号是 operator，不是 admin（R16 单机隐式职责不覆盖它）。 */
  role: 'operator';
}

const CREDENTIAL: unique symbol = Symbol('cogni-g.data-engine.credential');
const storage = new AsyncLocalStorage<{ credential: symbol }>();

/** 在数据引擎的执行上下文里运行 fn（同步或异步均可；上下文随 async 链传播，离开 fn 即失效）。 */
export function runAsDataEngine<T>(fn: () => T): T {
  return storage.run({ credential: CREDENTIAL }, fn);
}

/** governance-service 用：当前调用链是否由 `runAsDataEngine` 进入。不可伪造——凭据 Symbol 不出本模块。 */
export function isDataEngineContextActive(): boolean {
  return storage.getStore()?.credential === CREDENTIAL;
}

/** 只在引擎上下文里给出系统身份；上下文之外调用即抛错（不返回可复用的对象）。 */
export function currentDataEngineActor(): DataEngineActor {
  if (!isDataEngineContextActive()) {
    throw new Error('系统身份只能在数据引擎执行上下文内取得');
  }
  return { userId: DATA_ENGINE_USER_ID, name: DATA_ENGINE_DISPLAY_NAME, role: 'operator' };
}
