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

/**
 * 执行范围：凭据 + 「是否仍在有效期」。AsyncLocalStorage 的上下文会被在其内**新建**的定时器、事件监听器、
 * Promise 链外的长寿命回调、懒初始化的单例继承——之后每一次回调都会带着系统凭据（S3-b 复核点名的泄漏面）。
 * 所以 `runAsDataEngine` 在 fn 结束（同步返回 / Promise 落定 / 抛错）时**吊销**本范围：此后即使有回调
 * 仍挂着这个 store，`isDataEngineContextActive()` 也为假，治理层照常拒绝。吊销只作用于本次运行自己的范围对象，
 * 不影响别的并发运行。
 */
interface EngineScope { credential: symbol; active: boolean }
const storage = new AsyncLocalStorage<EngineScope>();

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return !!value && (typeof value === 'object' || typeof value === 'function')
    && typeof (value as { then?: unknown }).then === 'function';
}

/**
 * 在数据引擎的执行上下文里运行 fn（同步或异步均可；离开 fn 即吊销）。
 * ⚠ 编排器只应把**短小的同步治理段**包进来（注册 / 验证记录 / 评估 / 批准 / 激活 / 退回），
 * 不要在其内创建定时器、监听器或长寿命资源；训练、配对、预测这类 await 工作不需要凭据，放在外面。
 */
export function runAsDataEngine<T>(fn: () => T): T {
  const scope: EngineScope = { credential: CREDENTIAL, active: true };
  let result: T;
  try {
    result = storage.run(scope, fn);
  } catch (error) {
    scope.active = false;
    throw error;
  }
  if (isThenable(result)) {
    return (result as unknown as Promise<unknown>).then(
      value => { scope.active = false; return value; },
      error => { scope.active = false; throw error; },
    ) as unknown as T;
  }
  scope.active = false;
  return result;
}

/**
 * 退出任何数据引擎上下文再运行 fn：fn 内新建的定时器 / 监听器 / 懒单例不会继承凭据。
 * 编排器在「上下文外启动」的资源（队列消费、定时器、nudge 排队）一律经此入口。它只会**丢掉**权限，不增加权限，
 * 因此任何文件都可以导入。
 */
export function runOutsideDataEngineContext<T>(fn: () => T): T {
  return storage.exit(fn);
}

/** governance-service 用：当前调用链是否由 `runAsDataEngine` 进入且仍在有效期。不可伪造——凭据 Symbol 不出本模块。 */
export function isDataEngineContextActive(): boolean {
  const scope = storage.getStore();
  return !!scope && scope.active && scope.credential === CREDENTIAL;
}

/** 只在引擎上下文里给出系统身份；上下文之外调用即抛错（不返回可复用的对象）。 */
export function currentDataEngineActor(): DataEngineActor {
  if (!isDataEngineContextActive()) {
    throw new Error('系统身份只能在数据引擎执行上下文内取得');
  }
  return { userId: DATA_ENGINE_USER_ID, name: DATA_ENGINE_DISPLAY_NAME, role: 'operator' };
}
