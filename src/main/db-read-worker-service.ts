import path from 'path';
import { Worker } from 'worker_threads';
import type Database from 'better-sqlite3';

type ReadOperation = 'historicalParamStats' | 'kAnonymity' | 'historianWindowBuckets';
type WorkerFactory = () => Worker;

interface PendingJob {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: NodeJS.Timeout;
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
 * 查询在独立 worker + 独立 readonly 连接中执行；超时或 worker 异常时终止并丢弃
 * 整个 worker，下一次请求自动创建新实例，避免失控的同步 native 调用继续占用资源。
 */
export class DbReadWorkerService {
  private worker: Worker | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, PendingJob>();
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
  ): Promise<{ k: number; vulnerable_fields: string[]; total_fields: number }> {
    return this.run('kAnonymity', dbPath, { taskId }) as Promise<{
      k: number; vulnerable_fields: string[]; total_fields: number;
    }>;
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
    const worker = this.worker;
    this.worker = null;
    this.rejectAll(new Error('SQLite 只读 worker 已关闭'));
    if (worker) await worker.terminate();
  }

  private run(operation: ReadOperation, dbPath: string, payload: Record<string, unknown>): Promise<unknown> {
    const worker = this.ensureWorker();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return;
        const error = new Error(`SQLite 只读 worker 超时（${this.timeoutMs}ms）`);
        (error as NodeJS.ErrnoException).code = 'DB_READ_WORKER_TIMEOUT';
        this.recycle(worker, error);
      }, this.timeoutMs);
      timer.unref();
      this.pending.set(id, { resolve, reject, timer });
      worker.postMessage({ id, operation, dbPath, payload });
    });
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = this.workerFactory();
    this.worker = worker;
    worker.unref();
    worker.on('message', (response: WorkerResponse) => {
      const job = this.pending.get(response.id);
      if (!job) return;
      clearTimeout(job.timer);
      this.pending.delete(response.id);
      if (response.error) {
        const error = new Error(response.error.message);
        (error as NodeJS.ErrnoException).code = response.error.code;
        job.reject(error);
      } else {
        job.resolve(response.result);
      }
    });
    worker.on('error', error => this.recycle(worker, error));
    worker.on('exit', code => {
      if (this.worker !== worker) return;
      this.worker = null;
      if (this.pending.size > 0) {
        this.rejectAll(new Error(`SQLite 只读 worker 在请求完成前退出（code=${code}）`));
      }
    });
    return worker;
  }

  private recycle(worker: Worker, error: Error): void {
    if (this.worker !== worker) return;
    this.worker = null;
    this.rejectAll(error);
    void worker.terminate();
  }

  private rejectAll(error: Error): void {
    for (const job of this.pending.values()) {
      clearTimeout(job.timer);
      job.reject(error);
    }
    this.pending.clear();
  }
}

export const dbReadWorkerService = new DbReadWorkerService();
