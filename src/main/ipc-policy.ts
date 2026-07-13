import { z, ZodType } from 'zod';
import { IpcContext } from './ipc-context';
import { capabilityManager, IPC_POLICIES } from './ipc-capabilities';
import { ipcErr, ipcOk, IpcResult } from './ipc-result';

/** G1：新增/整改 IPC 的统一入口。旧 handler 可逐步迁移，不改变既有调用签名。 */
export function parseIpcInput<T>(schema: ZodType<T>, value: unknown): { ok: true; data: T } | { ok: false; result: IpcResult<never> } {
  const parsed = schema.safeParse(value);
  if (parsed.success) return { ok: true, data: parsed.data };
  return { ok: false, result: ipcErr('SCHEMA_VALIDATION_FAILED', parsed.error.issues.map(i => i.path.join('.') || '参数').join('、') + ' 不合法') };
}

/** 完成登录、step-up 与标准化错误输出；实体/许可证由 policy 的可选 hook 明确声明。 */
export async function executePolicy<TInput, TOutput>(
  ctx: IpcContext, channel: string, token: string | undefined, input: unknown, schema: ZodType<TInput>,
  handler: (data: TInput) => TOutput | Promise<TOutput>,
  options?: { entityGuard?: (data: TInput) => void; licenseGuard?: () => void },
): Promise<IpcResult<TOutput>> {
  const policy = IPC_POLICIES[channel];
  try {
    if (policy?.auth === 'login') ctx.requireAuth();
    const parsed = parseIpcInput(schema, input); if (!parsed.ok) return parsed.result;
    options?.licenseGuard?.(); options?.entityGuard?.(parsed.data);
    if (policy?.capabilityOp) capabilityManager.verify(token || '', policy.capabilityOp, { reusable: policy.stepUp === 'session' });
    return ipcOk(await handler(parsed.data));
  } catch (error) {
    const e = error as Error & { errorCode?: string };
    return ipcErr(e.errorCode || 'IPC_POLICY_FAILED', e.message || 'IPC 操作失败');
  }
}

export const IpcSchemas = { positiveId: z.number().int().positive(), nonEmptyString: z.string().trim().min(1) };
