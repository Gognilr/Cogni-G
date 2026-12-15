import path from 'path';
import { Worker } from 'worker_threads';
import type Database from 'better-sqlite3';
import type { assessReidentification } from '../services/reidentification-risk-service';

type ReadOperation = 'historicalParamStats' | 'kAnonymity' | 'historianWindowBuckets';
type WorkerFactory = () => Worker;

interface PendingJob {
  request: { id: number; operation: ReadOperation; dbPath: string; payload: Record<string, unknown> };
  resolve(value: unknown): void;
  reject(error: Error): void;
}

interface WorkerResponse {
  id: number;
  result?: unknown;
  error?: { message: string; code?: string };
}

export interface DbReadWorkerOptions {
  timeoutMs?: number;
  workerFactory?: WorkerFactory;
}

/** 解析当前已初始化连接的真实 main 文件；支持测试/沙箱传给 initDatabase 的自定义路径。 */
export function resolveWorkerDatabasePath(database: Database.Database): string {
  const rows = database.pragma('database_list') as Array<{ name: string; file: string }>;
  const main = rows.find(row => row.name === 'main');
  if (!main?.file) {
    throw new Error('SQLite 只读 worker 不支持无文件的内存数据库');
  }
  return path.resolve(main.file);
}

/**
 * 重型只读 SQLite 查询边界。
 *
 * 查询在独立 worker + 独立 readonly 连接中执行。每次只派发一项，超时从派发时计。
 * 失效 worker 只影响正在执行的请求，排队任务由新 worker 继续处理。
 */
export class DbReadWorkerService {
  private worker: Worker | null = null;
  private nextId = 1;
  private readonly queue: PendingJob[] = [];
  private active: { job: PendingJob; timer: NodeJS.Timeout } | null = null;
  private readonly terminating = new Set<Promise<number>>();
  private closing = false;
  private readonly timeoutMs: number;
  private readonly workerFactory: WorkerFactory;

  constructor(options: DbReadWorkerOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.workerFactory = options.workerFactory ?? (() => new Worker(path.join(__dirname, 'db-read-worker.js')));
  }

  getHistoricalParamStats(
    dbPath: string,
    fieldCode: string,
  ): Promise<{ mean: number; std: number; min: number; max: number; count: number } | null> {
    return this.run('historicalParamStats', dbPath, { fieldCode }) as Promise<{
      mean: number; std: number; min: number; max: number; count: number;
    } | null>;
  }

  computeKAnonymity(
    dbPath: string,
    taskId: number,
  ): Promise<ReturnType<typeof assessReidentification>> {
    return this.run('kAnonymity', dbPath, { taskId }) as Promise<ReturnType<typeof assessReidentification>>;
  }

  getHistorianWindowBuckets(
    dbPath: string,
    taskId: number,
    fieldCode: string,
    start: string,
    end: string,
    bucketCount: number,
  ): Promise<{ total_count: number; bucket_count: number; buckets: Array<{ bucket: number; start: string; end: string; n: number; min: number; max: number; first: number; last: number }> }> {
    return this.run('historianWindowBuckets', dbPath, { taskId, fieldCode, start, end, bucketCount }) as Promise<{
      total_count: number; bucket_count: number; buckets: Array<{ bucket: number; start: string; end: string; n: number; min: number; max: number; first: number; last: number }>;
    }>;
  }

  async close(): Promise<void> {
    this.closing = true;
    const worker = this.worker;
    this.worker = null;
    const error = new Error('SQLite 只读 worker 已关闭');
    this.rejectActive(error);
    this.rejectQueued(error);
    if (worker) this.terminate(worker);
    try {
      await Promise.all(this.terminating);
    } finally {
      this.closing = false;
    }
  }

  private run(operation: ReadOperation, dbPath: string, payload: Record<string, unknown>): Promise<unknown> {
    if (this.closing) return Promise.reject(new Error('SQLite 只读 worker 正在关闭'));
    return new Promise((resolve, reject) => {
      this.queue.push({ request: { id: this.nextId++, operation, dbPath, payload }, resolve, reject });
      this.dispatch();
    });
  }

  private dispatch(): void {
    if (this.closing || this.active || this.queue.length === 0) return;
    let worker: Worker;
    try {
      worker = this.ensureWorker();
    } catch (error) {
      this.rejectQueued(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    const job = this.queue.shift()!;
    const timer = setTimeout(() => {
      if (this.active?.job !== job) return;
      const error: NodeJS.ErrnoException = new Error(`SQLite 只读 worker 超时（${this.timeoutMs}ms）`);
      error.code = 'DB_READ_WORKER_TIMEOUT';
      this.recycle(worker, error);
    }, this.timeoutMs);
    timer.unref();
    this.active = { job, timer };
    try {
      worker.postMessage(job.request);
    } catch (error) {
      this.recycle(worker, error instanceof Error ? error : new Error(String(error)));
    }
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = this.workerFactory();
    this.worker = worker;
    worker.unref();
    worker.on('message', (response: WorkerResponse) => {
      const active = this.active;
      if (this.worker !== worker || active?.job.request.id !== response.id) return;
      clearTimeout(active.timer);
      this.active = null;
      if (response.error) {
        const error: NodeJS.ErrnoException = new Error(response.error.message);
        error.code = response.error.code;
        active.job.reject(error);
      } else {
        active.job.resolve(response.result);
      }
      this.dispatch();
    });
    worker.on('error', error => this.recycle(worker, error));
    worker.on('exit', code => {
      this.recycle(worker, new Error(`SQLite 只读 worker 在请求完成前退出（code=${code}）`), false);
    });
    return worker;
  }

  private recycle(worker: Worker, error: Error, terminate = true): void {
    if (this.worker !== worker) return;
    this.worker = null;
    this.rejectActive(error);
    if (terminate) this.terminate(worker);
    this.dispatch();
  }

  private terminate(worker: Worker): void {
    const exiting = worker.terminate();
    this.terminating.add(exiting);
    const forget = () => { this.terminating.delete(exiting); };
    void exiting.then(forget, forget);
  }

  private rejectActive(error: Error): void {
    const active = this.active;
    if (!active) return;
    this.active = null;
    clearTimeout(active.timer);
    active.job.reject(error);
  }

  private rejectQueued(error: Error): void {
    for (const job of this.queue.splice(0)) job.reject(error);
  }
}

export const dbReadWorkerService = new DbReadWorkerService();
