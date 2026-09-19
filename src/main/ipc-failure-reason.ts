/**
 * V6.7 J72/J74/J75/J76 —— IPC 失败信封的唯一分型入口。
 *
 * ## 这个文件存在的理由
 *
 * 族 2「错误消息不是人话」四条的共同根因是**诊断信息明明存在，却在某一层被丢掉或不翻译**：
 *
 * - **J72**：`backup:restore` 这一条通道上同时存在两种信封——前置闸返回 `ipcErr` 的
 *   `{ok:false, errorMsg}`，服务层返回 `{success, error}`。渲染层只认后者，于是
 *   前置闸那句写得很好的「未设置统一备份密码，请先设置备份密码或手动输入该备份的密码」
 *   被 `result.error || ''` 整条降级成空串，用户看到「恢复失败：」后面**空白**。
 * - **J76**：`task:deleteWithCascade` 直接把 better-sqlite3 抛出的异常泄到 `invoke` 之外，
 *   渲染层 catch 到的是 `Error invoking remote method '…': SqliteError: FOREIGN KEY constraint failed`，
 *   **原文上屏**。
 *
 * 所以这里定的规矩是两条，不是一条：
 *
 * 1. **同一条 IPC 通道只能有一种信封**（`IpcResult`）。服务层想返回什么形状是服务层的事，
 *    但**跨 IPC 边界之前必须收敛**——形状是主进程决定的，渲染层无从知道会收到哪一种，
 *    所以"让每个调用方各自兼容两种形状"从来不是解法，那正是 J72 的成因。
 * 2. **异常必须被分型成原因码**，而不是把 `message` 原样端出去。分型**只认结构化证据**
 *    （`ReasonedError` 自带的码、Node 的 `err.code`、better-sqlite3 的 `err.code`），
 *    **不按 message 文本猜**——按文本猜的分型换一句话就失守，和硬编码错误串是同一个病。
 *
 * ## 分不出来的怎么办
 *
 * 回落 `INTERNAL_ERROR`，但**原始 message 仍然带在 `detail` 里**。
 * J72 的病是"原因被丢掉"，保住原因本身就是修复；渲染层负责把它渲染成
 * 「人话（技术细节：…）」而不是让它独占整条 toast。
 */

import { ipcErr, IPC_ERROR_CODES, type IpcErrResult } from './ipc-result';

/**
 * 带原因码的领域异常。服务层在**已经知道原因**的地方抛它，
 * 分型器就不必去猜——这是唯一不依赖任何文本匹配的通路。
 */
export class ReasonedError extends Error {
  readonly reasonCode: string;
  /** 补充诊断（表名、行数、被占用的路径…）。会进审计与 errorMsg 的括号部分，不参与判定。 */
  readonly detail?: Record<string, unknown>;

  constructor(reasonCode: string, message: string, detail?: Record<string, unknown>) {
    super(message);
    this.name = 'ReasonedError';
    this.reasonCode = reasonCode;
    this.detail = detail;
  }
}

/**
 * 文件系统"目标被占用/无权替换"的一族 errno。
 * ⚠ 这些是 Node 挂在错误对象上的**结构化属性**，不是从 message 里认出来的字符串。
 * J75 实测撞到的是 `EPERM: operation not permitted, rename …`（ml/models 被占用）。
 */
const LOCKED_ERRNOS = new Set(['EPERM', 'EACCES', 'EBUSY', 'ENOTEMPTY']);

/** better-sqlite3 在约束违例时挂的结构化码。 */
const SQLITE_REASONS: Record<string, string> = {
  SQLITE_CONSTRAINT_FOREIGNKEY: 'FK_CONSTRAINT_FAILED',
  SQLITE_CONSTRAINT_UNIQUE: 'UNIQUE_CONSTRAINT_FAILED',
  SQLITE_CONSTRAINT_PRIMARYKEY: 'UNIQUE_CONSTRAINT_FAILED',
  SQLITE_CONSTRAINT_NOTNULL: 'NOT_NULL_CONSTRAINT_FAILED',
  SQLITE_CONSTRAINT_CHECK: 'CHECK_CONSTRAINT_FAILED',
  SQLITE_BUSY: 'DATABASE_BUSY',
  SQLITE_READONLY: 'DATABASE_READONLY',
};

export interface ClassifiedFailure {
  /** 机器可判定的原因码；渲染层据此查人话表。 */
  reasonCode: string;
  /** 面向使用者的中文原因**正文**——不含「XX失败：」这类措辞前缀（前缀是展示层的事，见 J74）。 */
  reasonText: string;
  /** 补充诊断，可能为空。渲染层只在人话之后以括号形式附带，绝不独占整条提示。 */
  detail?: Record<string, unknown>;
}

/**
 * 任意异常 → 原因码 + 原因正文。**只认结构化证据。**
 *
 * ⚠ 刻意不做的事：不按 `message` 文本匹配来分型。
 * 「`message` 里含 'FOREIGN KEY' 就判外键失败」这种写法，换个 SQLite 版本、
 * 换个语言环境就失守，和把具体错误串硬编码进门里是同一个形态的错误。
 */
export function classifyFailure(err: unknown): ClassifiedFailure {
  if (err instanceof ReasonedError) {
    return { reasonCode: err.reasonCode, reasonText: err.message, detail: err.detail };
  }

  const anyErr = err as { code?: unknown; message?: unknown; path?: unknown; dest?: unknown } | null | undefined;
  const code = typeof anyErr?.code === 'string' ? anyErr.code : '';
  const message = typeof anyErr?.message === 'string' && anyErr.message.length > 0
    ? anyErr.message
    : String(err ?? '');

  if (LOCKED_ERRNOS.has(code)) {
    const target = typeof anyErr?.dest === 'string' ? anyErr.dest : (typeof anyErr?.path === 'string' ? anyErr.path : undefined);
    return {
      reasonCode: 'ASSET_LOCKED',
      reasonText: '目标文件或目录正被其他程序占用，暂时无法替换',
      detail: { errno: code, target, raw: message },
    };
  }

  if (SQLITE_REASONS[code]) {
    return { reasonCode: SQLITE_REASONS[code], reasonText: '数据库约束阻止了这次写入', detail: { sqliteCode: code, raw: message } };
  }

  return { reasonCode: IPC_ERROR_CODES.INTERNAL_ERROR, reasonText: message, detail: { raw: message } };
}

/**
 * 任意异常 → `IpcResult` 失败信封。跨 IPC 边界的唯一出口。
 *
 * `fallbackText` 只在异常本身连 message 都没有时兜底，**不是**用来覆盖真实原因的——
 * 拿一句通用话盖住真因正是 J72 在做的事。
 */
export function failureToIpcErr(err: unknown, fallbackText = '操作失败'): IpcErrResult {
  const { reasonCode, reasonText, detail } = classifyFailure(err);
  const text = reasonText && reasonText.trim().length > 0 ? reasonText : fallbackText;
  const result = ipcErr(reasonCode, text, undefined, reasonCode) as IpcErrResult & { detail?: Record<string, unknown> };
  if (detail) result.detail = detail;
  return result;
}

/**
 * 把一段可能抛异常的同步/异步逻辑包成"只返回信封、绝不让异常跨过 IPC 边界"。
 *
 * ⚠ 这是 J76 的结构性修法：只要 handler 从这里出，`invoke` 就不可能再 reject，
 * 渲染层也就不可能再 catch 到 `Error invoking remote method …` 并把它当成提示文案。
 */
export async function guardIpc<T>(fn: () => T | Promise<T>, fallbackText = '操作失败'): Promise<T | IpcErrResult> {
  try {
    return await fn();
  } catch (err) {
    return failureToIpcErr(err, fallbackText);
  }
}
