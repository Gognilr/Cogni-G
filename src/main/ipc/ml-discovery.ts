/**
 * 机理发现（G5 SINDy）相关 IPC：从 `ml.ts` 的 registerMlHandlers 拆出。
 *
 * R14 ⑤（2026-09-29，Z1 ML 普查）：
 *   - `ml:discoverCorrelations` 补传工艺码——侧车按 process_code 路由引擎束，缺省时落到默认工艺，
 *     页面选的是 A 工艺、跑的却是默认工艺的数据池；
 *   - 新增 `ml:dataPoolColumns`：当前工艺数据池各字段的有效数值条数，机理发现下拉只列有数据的字段。
 * 拆出来是因为 registerMlHandlers 已是全仓库圈复杂度最高的函数（可维护性增量门只降不升）。
 */
import { ipcMain } from 'electron';
import { z } from 'zod';
import { ipcOk, ipcErr } from '../ipc-result';
import { parseIpcInput } from '../ipc-policy';
import { mlBridgeService } from '../../services/ml-bridge-service';

const ProcessCode = z.string().trim().max(64).optional();
const FieldCode = z.string().trim().min(1).max(128);

export function registerMlDiscoveryHandlers(): void {
  // G5：符号回归机理发现（SINDy）——从当前工艺数据池发现可读经验关联式
  ipcMain.handle('ml:discoverCorrelations', async (_event, target: unknown, inputs: unknown, processCode?: unknown) => {
    const parsed = parseIpcInput(z.object({
      target: FieldCode,
      inputs: z.array(FieldCode).min(1, '需指定目标与候选输入字段').max(200),
      processCode: ProcessCode,
    }), { target, inputs, processCode });
    if (!parsed.ok) return parsed.result;
    try {
      return ipcOk(await mlBridgeService.discoverCorrelations(parsed.data.target, parsed.data.inputs, parsed.data.processCode || undefined));
    } catch (e) {
      return ipcErr('DISCOVER_FAILED', (e as Error).message);
    }
  });

  // R14 ⑤：只读，不触发训练或模型加载
  ipcMain.handle('ml:dataPoolColumns', async (_event, processCode?: unknown) => {
    const parsed = parseIpcInput(ProcessCode, processCode);
    if (!parsed.ok) return parsed.result;
    try {
      const res = await mlBridgeService.dataPoolColumns(parsed.data || undefined);
      if (!res || res.ok === false) return ipcErr('ML_DATA_POOL_READ_FAILED', (res && res.error) || '读取数据池失败');
      return ipcOk({ total_rows: Number(res.total_rows || 0), columns: res.columns || {} });
    } catch (e) {
      return ipcErr('ML_UNAVAILABLE', `ML 服务未就绪，无法读取数据池（${(e as Error).message}）`);
    }
  });
}
