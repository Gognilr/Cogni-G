/**
 * T3 IpcResult<T> 统一 IPC 返回格式
 *
 * 设计原则：
 * - 仅新增/改动的 IPC handler 采用此格式，存量 handler 保持不变（零回归风险）
 * - ok 字段为必填，明确区分成功与失败
 * - errorCode 使用枚举常量，便于前端 switch/case 处理
 * - auditId 可选，用于关联审计日志记录
 */

export interface IpcOk<T = undefined> {
  /** 操作是否成功 */
  ok: true;
  /** 成功时的返回数据（失败时省略） */
  data?: T;
  /** 关联的审计日志 ID（可选） */
  auditId?: number;
  /** 响应时间戳（ISO 8601）*/
  timestamp: string;
}

/**
 * 失败返回必须同时给出可机器判定的 errorCode 与供渲染层本地化的 messageCode；
 * errorMsg 仅保留给中文兼容与诊断，不应再作为英文界面的展示契约。
 *
 * 这里刻意是判别联合：主进程和渲染层只要判断 `result.ok`，TypeScript 就能
 * 阻止成功分支读取失败字段，或失败分支继续把 data 当成有效业务数据使用。
 */
export interface IpcErrResult {
  ok: false;
  /** 错误码（失败时必填，如 SCHEMA_VALIDATION_FAILED / UNAUTHORIZED / NOT_FOUND / INVALID_PARAM） */
  errorCode: string;
  /** renderer 翻译键；默认等于 errorCode，避免把后端中文拼接文案当展示契约。 */
  messageCode: string;
  /** 用户可见的错误描述（失败时必填） */
  errorMsg: string;
  /** 关联的审计日志 ID（可选） */
  auditId?: number;
  /** 响应时间戳（ISO 8601） */
  timestamp: string;
}

export type IpcResult<T = undefined> = IpcOk<T> | IpcErrResult;

/** 成功结果工厂函数 */
export function ipcOk<T = undefined>(data?: T, auditId?: number): IpcOk<T> {
  return {
    ok: true,
    data,
    auditId,
    timestamp: new Date().toISOString(),
  };
}

/** 失败结果工厂函数 */
export function ipcErr(errorCode: string, errorMsg: string, auditId?: number, messageCode = errorCode): IpcErrResult {
  return {
    ok: false,
    errorCode,
    messageCode,
    errorMsg,
    auditId,
    timestamp: new Date().toISOString(),
  };
}

/** 常用错误码常量 */
export const IPC_ERROR_CODES = {
  SCHEMA_VALIDATION_FAILED: 'SCHEMA_VALIDATION_FAILED',
  UNAUTHORIZED: 'UNAUTHORIZED',
  NOT_FOUND: 'NOT_FOUND',
  INVALID_PARAM: 'INVALID_PARAM',
  CAPABILITY_REQUIRED: 'CAPABILITY_REQUIRED',
  CAPABILITY_EXPIRED: 'CAPABILITY_EXPIRED',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
  ML_UNAVAILABLE: 'ML_UNAVAILABLE',
  LICENSE_REQUIRED: 'LICENSE_REQUIRED',
  ENTITY_ACCESS_DENIED: 'ENTITY_ACCESS_DENIED',
  STATE_CONFLICT: 'STATE_CONFLICT',
  EVIDENCE_INCOMPLETE: 'EVIDENCE_INCOMPLETE',
  RULE_EXECUTION_FAILED: 'RULE_EXECUTION_FAILED',
  VERIFIER_EXECUTION_FAILED: 'VERIFIER_EXECUTION_FAILED',
  NON_FINITE_NUMBER: 'NON_FINITE_NUMBER',
  DECISION_DEGRADED: 'DECISION_DEGRADED',
  DECISION_BLOCKED: 'DECISION_BLOCKED',
  AUDIT_UNAVAILABLE: 'AUDIT_UNAVAILABLE',
} as const;

export type IpcErrorCode = typeof IPC_ERROR_CODES[keyof typeof IPC_ERROR_CODES];
