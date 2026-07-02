/**
 * V4.0 econ:* 命名空间（经济效益推演中心，A1–A8 承载）
 *
 * 本文件当前承载：
 *   A2 经济核算（calcTask / energyByArea，只读免 token，本地计算）
 *   A6/A7 经济寻优提交（optimizeSubmit，进度轮询复用现有 ml:reverseInferStatus|Cancel）
 * A3 账套 CRUD / A1 快照等写操作由后续卡片在此文件续写（写操作统一走 econ.edit token）。
 *
 * ⚠️ 与既有 economics:*（H4 字段系数，graph.edit）并存不合并——见复核方案 §5.0.2 三条禁令。
 * ⚠️ 安全红线：核算结果（成本/毛利/价格）属 C 级，只经本命名空间只读返回前端本地展示，
 *   绝不写入六层包/外发链路。
 */
import { ipcMain } from 'electron';
import { IpcContext } from '../ipc-context';
import { economicCalcService } from '../../services/economic-calc-service';
import { econOptimizerService, EconOptimizeOptions } from '../../services/econ-optimizer-service';
import { ipcOk, ipcErr } from '../ipc-result';

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function registerEconHandlers(_ctx: IpcContext): void {

  /** A2/A1：任务经济核算（只读，本地，免 token） */
  ipcMain.handle('econ:calcTask', (_event, taskId: unknown, bookId?: unknown) => {
    const tid = parseInt(String(taskId), 10);
    if (!isFinite(tid)) return ipcErr('INVALID_PARAM', 'taskId 不合法');
    const bid = (bookId === undefined || bookId === null || bookId === '') ? undefined : parseInt(String(bookId), 10);
    if (bid !== undefined && !isFinite(bid)) return ipcErr('INVALID_PARAM', 'bookId 不合法');
    try {
      return ipcOk(economicCalcService.calcForTask(tid, bid));
    } catch (e) {
      return ipcErr('CALC_FAILED', (e as Error).message);
    }
  });

  /** A2：能耗成本按装置区聚合（只读，免 token） */
  ipcMain.handle('econ:energyByArea', (_event, taskId: unknown, bookId?: unknown) => {
    const tid = parseInt(String(taskId), 10);
    if (!isFinite(tid)) return ipcErr('INVALID_PARAM', 'taskId 不合法');
    const bid = (bookId === undefined || bookId === null || bookId === '') ? undefined : parseInt(String(bookId), 10);
    if (bid !== undefined && !isFinite(bid)) return ipcErr('INVALID_PARAM', 'bookId 不合法');
    try {
      return ipcOk(economicCalcService.energyByArea(tid, bid));
    } catch (e) {
      return ipcErr('CALC_FAILED', (e as Error).message);
    }
  });

  /**
   * A6/A7：提交经济寻优（异步 job）。系数取自本地 field_economics（C 级，仅发 localhost ML），
   * 进度/结果/取消复用现有 ml:reverseInferStatus / ml:reverseInferCancel。
   */
  ipcMain.handle('econ:optimizeSubmit', async (_event, params: unknown) => {
    if (!params || typeof params !== 'object') return ipcErr('INVALID_PARAM', '参数不合法');
    const p = params as {
      process_code?: string; sense?: string; targetMetric?: string;
      constraints?: Record<string, [number, number]>; numPareto?: unknown;
    };
    const processCode = (typeof p.process_code === 'string') ? p.process_code.trim() : '';
    if (!processCode) return ipcErr('INVALID_PARAM', '未指定工艺（process_code），经济寻优已阻断');
    const metric = p.targetMetric;
    if (metric !== 'profit' && metric !== 'energy' && metric !== 'cost') {
      return ipcErr('INVALID_PARAM', 'targetMetric 必须是 profit / energy / cost');
    }
    const opts: EconOptimizeOptions = {
      targetMetric: metric,
      sense: p.sense === 'minimize' ? 'minimize' : (p.sense === 'maximize' ? 'maximize' : undefined),
      numPareto: p.numPareto !== undefined ? parseInt(String(p.numPareto), 10) : undefined,
    };
    if (p.constraints && typeof p.constraints === 'object') {
      const cons: Record<string, [number, number]> = {};
      for (const [fc, range] of Object.entries(p.constraints)) {
        if (!Array.isArray(range) || range.length !== 2) continue;
        const lo = parseFloat(String(range[0]));
        const hi = parseFloat(String(range[1]));
        if (isFinite(lo) && isFinite(hi) && lo < hi) cons[fc] = [lo, hi];
      }
      if (Object.keys(cons).length > 0) opts.constraints = cons;
    }
    try {
      const res = await econOptimizerService.optimizeEconomic(processCode, opts);
      if (!res.ok) return ipcErr('OPTIMIZE_FAILED', res.error || '提交经济寻优失败');
      return ipcOk({ job_id: res.job_id });
    } catch (e) {
      return ipcErr('OPTIMIZE_FAILED', (e as Error).message);
    }
  });
}
