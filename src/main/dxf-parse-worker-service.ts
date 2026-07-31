/**
 * V6.1 X4 · DXF 解析的 worker 边界（超时、取消、失败恢复）。
 *
 * 三条纪律：
 *  · **超时必须终止线程，不是只 reject**。同步解析中的线程不响应协作式取消，
 *    只 reject 会留下一个继续吃 CPU 的僵尸 worker，用户"取消"了却更卡。
 *  · **取消是真取消**：同一个句柄再次解析不受上一次影响；被取消的那次绝不回填结果。
 *  · **失败可恢复**：worker 崩溃/退出码非 0 都转成人语错误，下一次解析新建 worker，
 *    不因为一次坏文件让整个导入功能此后不可用。
 */
import path from 'path';
import { Worker } from 'worker_threads';
import type { DxfParseResult } from '../services/dxf-parser';

export type DxfWorkerFactory = (filePath: string) => Worker;

export interface DxfParseWorkerOptions {
  timeoutMs?: number;
  workerFactory?: DxfWorkerFactory;
}

export class DxfParseError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'DxfParseError';
    this.code = code;
  }
}

interface WorkerMessage {
  ok: boolean;
  result?: DxfParseResult;
  error?: { message: string };
}

/**
 * 在独立线程中解析 DXF。
 *
 * 返回的 `cancel()` 立即终止线程并让 `promise` 以 `DXF_PARSE_CANCELLED` 拒绝；
 * 终止后到达的任何消息一律丢弃——被取消的解析结果**绝不能**回填到界面上，
 * 否则用户取消后画布会被上一张图的候选覆盖。
 */
export class DxfParseWorkerService {
  private readonly timeoutMs: number;
  private readonly workerFactory: DxfWorkerFactory;

  constructor(options: DxfParseWorkerOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.workerFactory = options.workerFactory
      ?? ((filePath: string) => new Worker(path.join(__dirname, 'dxf-parse-worker.js'), { workerData: { filePath } }));
  }

  parse(filePath: string): { promise: Promise<DxfParseResult>; cancel: () => void } {
    let settled = false;
    let worker: Worker | null = null;
    let timer: NodeJS.Timeout | null = null;
    let cancelFn: () => void = () => { /* 尚未启动 */ };

    const promise = new Promise<DxfParseResult>((resolve, reject) => {
      const finish = (fn: () => void): void => {
        if (settled) return;      // 先到者胜；此后所有消息一律丢弃
        settled = true;
        if (timer) { clearTimeout(timer); timer = null; }
        if (worker) { void worker.terminate(); worker = null; }
        fn();
      };
      cancelFn = () => finish(() => reject(new DxfParseError('DXF_PARSE_CANCELLED', '已取消 DXF 解析')));

      try {
        worker = this.workerFactory(filePath);
      } catch (error) {
        settled = true;
        reject(new DxfParseError('DXF_WORKER_START_FAILED',
          `无法启动 DXF 解析线程：${error instanceof Error ? error.message : String(error)}`));
        return;
      }

      timer = setTimeout(() => {
        // 终止而不是只 reject：同步解析线程不响应协作式取消，
        // 只 reject 会留下继续吃 CPU 的僵尸线程。
        finish(() => reject(new DxfParseError('DXF_PARSE_TIMEOUT',
          `DXF 解析超时（${this.timeoutMs / 1000} 秒），已终止解析线程。请精简图纸后重试。`)));
      }, this.timeoutMs);

      worker.on('message', (msg: WorkerMessage) => {
        if (msg && msg.ok && msg.result) finish(() => resolve(msg.result as DxfParseResult));
        else finish(() => reject(new DxfParseError('DXF_PARSE_FAILED', msg?.error?.message || 'DXF 解析失败')));
      });
      worker.on('error', (error: Error) => {
        finish(() => reject(new DxfParseError('DXF_WORKER_ERROR', `DXF 解析线程异常：${error.message}`)));
      });
      worker.on('exit', (code: number) => {
        // 正常路径下 message 先到并已 settled；能走到这里说明线程异常退出。
        finish(() => reject(new DxfParseError('DXF_WORKER_EXIT', `DXF 解析线程异常退出（退出码 ${code}）`)));
      });
    });

    return { promise, cancel: () => cancelFn() };
  }
}

export const dxfParseWorkerService = new DxfParseWorkerService();
