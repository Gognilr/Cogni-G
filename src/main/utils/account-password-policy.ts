/**
 * 账户密码的唯一后端契约。
 *
 * 所有账户创建、个人改密和管理员重置入口必须调用此函数；渲染层只展示本契约文案，
 * 最终裁决始终在主进程，避免不同入口各自维护正则后发生漂移。
 */
export const ACCOUNT_PASSWORD_POLICY_MESSAGE = '密码至少8位，且必须包含大写字母、小写字母和数字';

export type AccountPasswordValidation =
  | { valid: true }
  | { valid: false; message: typeof ACCOUNT_PASSWORD_POLICY_MESSAGE };

export function validateAccountPassword(password: unknown): AccountPasswordValidation {
  const valid = typeof password === 'string'
    && password.length >= 8
    && /[A-Z]/.test(password)
    && /[a-z]/.test(password)
    && /[0-9]/.test(password);
  return valid
    ? { valid: true }
    : { valid: false, message: ACCOUNT_PASSWORD_POLICY_MESSAGE };
}
