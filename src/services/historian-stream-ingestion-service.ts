import * as path from 'path';
import { Worker } from 'worker_threads';
import type { FileAdapterKind, TableLayout, TagMappingEntry } from './file-adapters';
import type { DateOrder } from './file-adapters/shared';
import type { TimeSeriesRecipe } from './file-adapters/read-recipe';

export interface HistorianStreamMetadata {
  kind: FileAdapterKind;
  fileName: string;
  sha256: string;
  dataRowCount: number;
  totalRowsHint: number | null;
  header: string[];
  headerRowIndex: number;
  sheetName: string | null;
  /** V6.9 I1：正式导入实际采用的读法（与预览同一判定函数、同一开头窗口）。 */
  recipe: TimeSeriesRecipe;
  encoding: 'utf8' | 'gbk' | null;
}

export interface HistorianStreamChunk {
  samples: Array<{ tag: string; fieldCode: string; sampledAt: string; value: number }>;
  unmapped: Array<{ tag: string; sampledAt: string; value: number }>;
  processedRows: number;
}

export interface HistorianStreamResult {
  mappedReadings: number;
  unmappedReadings: number;
  badRows: number;
  badRowExamples: string[];
  timeFrom: string | null;
  timeTo: string | null;
  qualityScore: number;
  mappingCoverage: number;
  rowValidity: number;
  unmappedTagCounts: Array<{ tag: string; count: number }>;
  lineageFields: Array<{ fieldCode: string; tag: string; firstTimestamp: string }>;
  usedTags: string[];
  recipe: TimeSeriesRecipe;
  encoding: 'utf8' | 'gbk' | null;
}

export interface HistorianStreamOptions {
  filePath: string;
  adapterKind?: FileAdapterKind;
  sheet?: string | number;
  layout: TableLayout;
  maxDataRows: number;
  /** V6.9 I1：年份在后的日期有歧义时，操作员的选择或来源档案记住的选择。 */
  dateOrder?: DateOrder | null;
  mappings: Map<string, TagMappingEntry>;
  signal?: AbortSignal;
  onMetadata(metadata: HistorianStreamMetadata): void;
  onChunk(chunk: HistorianStreamChunk): void;
  onProgress?(processedRows: number, totalRows: number): void;
}

export class HistorianImportCancelledError extends Error {
  readonly errorCode = 'HISTORIAN_IMPORT_CANCELLED';
  constructor() {
    super('导入已取消，未写入文件回执或样本');
    this.name = 'HistorianImportCancelledError';
  }
}

/**
 * 解析和逐点映射固定在资源受限 worker；主进程一次只接收 5,000 个读数。
 * worker 内的格式适配器仍是唯一解析入口，因此 CSV / Excel / JSON 的安全预算、
 * SHA 与 schema 规则不会产生第二套实现。
 */
export async function streamHistorianFile(options: HistorianStreamOptions): Promise<HistorianStreamResult> {
  if (options.signal?.aborted) throw new HistorianImportCancelledError();
  const workerPath = path.join(__dirname, 'historian-stream-worker.js');
  return new Promise<HistorianStreamResult>((resolve, reject) => {
    const worker = new Worker(workerPath, {
      workerData: {
        filePath: options.filePath,
        adapterKind: options.adapterKind,
        sheet: options.sheet,
        layout: options.layout,
        maxDataRows: options.maxDataRows,
        dateOrder: options.dateOrder ?? null,
        chunkReadings: 5_000,
        mappings: [...options.mappings.entries()],
      },
      resourceLimits: {
        maxOldGenerationSizeMb: 192,
        maxYoungGenerationSizeMb: 32,
        stackSizeMb: 4,
      },
    });
    let settled = false;
    /**
     * 无论成功、失败还是取消，都在结算时终止工作线程。
     * 只依赖"worker 跑完自然退出"是不够的：解析中途 fail（如超出行数上限）时
     * 线程仍可能持有文件读流，句柄要等 GC 才释放。主进程长期运行会因此累积
     * 线程与文件句柄，退出时也会因未收尾的句柄产生非 0 退出码。
     */
    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      options.signal?.removeEventListener('abort', abort);
      void worker.terminate();
      fn();
    };
    const abort = (): void => {
      finish(() => reject(new HistorianImportCancelledError()));
    };
    options.signal?.addEventListener('abort', abort, { once: true });
    worker.on('message', (message: {
      type?: string;
      metadata?: HistorianStreamMetadata;
      samples?: HistorianStreamChunk['samples'];
      unmapped?: HistorianStreamChunk['unmapped'];
      processedRows?: number;
      result?: HistorianStreamResult;
      errorCode?: string;
      message?: string;
    }) => {
      if (settled) return;
      try {
        if (message.type === 'metadata' && message.metadata) {
          options.onMetadata(message.metadata);
          options.onProgress?.(0, message.metadata.dataRowCount);
        } else if (message.type === 'chunk') {
          const chunk = {
            samples: message.samples || [],
            unmapped: message.unmapped || [],
            processedRows: Number(message.processedRows) || 0,
          };
          options.onChunk(chunk);
          options.onProgress?.(chunk.processedRows, 0);
        } else if (message.type === 'complete' && message.result) {
          finish(() => resolve(message.result!));
        } else if (message.type === 'error') {
          const error = Object.assign(new Error(message.message || '历史数据流式解析失败'), {
            errorCode: message.errorCode || 'HISTORIAN_STREAM_FAILED',
          });
          finish(() => reject(error));
        }
      } catch (error) {
        finish(() => reject(error));
      }
    });
    worker.once('error', () => finish(() => reject(new Error('历史数据流式解析进程异常退出'))));
    worker.once('exit', code => {
      if (code !== 0 && !settled) finish(() => reject(new Error('历史数据流式解析进程被安全终止')));
    });
  });
}
