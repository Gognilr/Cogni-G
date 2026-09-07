/**
 * 经济能力单一注册边界（V6.5 E1 / T1-2 + T1-4）
 *
 * 方案：`docs/经济模块暂时下线方案.md` §5 T1-2。
 *
 * 全部经济 IPC 只从这一个入口注册：
 *   - `economics:*`（3 条，H4 字段经济系数 CRUD）
 *   - `econ:*`（47 条，V4.0 A 模块经济效益推演）
 *
 * 开关关闭时**一条都不注册**——不是注册后再拒绝，而是通道根本不存在。
 * 「只隐藏 UI 而留着可调用的通道」不算下线（方案 §3 目标②）。
 *
 * 本文件不改任何业务逻辑、不删任何东西：两个既有 registrar 原样保留在
 * `economics.ts` / `econ.ts`，只是调用点收拢到这里。
 */
import { IpcContext } from '../ipc-context';
import { isEconomicsEnabled } from '../../shared/economics-flag';
import { registerEconomicsHandlers } from './economics';
import { registerEconHandlers } from './econ';

/**
 * 注册经济模块的全部 IPC。开关关闭时返回 `false` 且不注册任何通道。
 *
 * @returns 本次是否真的注册了经济通道。
 */
export function registerEconomicsModule(ctx: IpcContext): boolean {
  if (!isEconomicsEnabled()) return false;
  // H4：经济性标注（economics:* 命名空间，系数属 C 级商业机密，永不出境）
  registerEconomicsHandlers(ctx);
  // V4.0 A 模块：经济效益推演（econ:* 命名空间，写走 econ.edit token，与既有 economics:* 并存）
  registerEconHandlers(ctx);
  return true;
}
