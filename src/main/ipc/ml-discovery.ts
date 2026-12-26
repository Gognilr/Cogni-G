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
import type { IpcContext } from '../ipc-context';
import { ipcOk, ipcErr } from '../ipc-result';
import { parseIpcInput } from '../ipc-policy';
import { mlBridgeService } from '../../services/ml-bridge-service';
import {
  getExploratoryOverviewAsync,
  runExploratoryWhatIfAsync,
  findSimilarExploratoryBatchesAsync,
  saveRepeatabilityR,
} from '../../services/exploratory-ml-service';

const ProcessCode = z.string().trim().max(64).optional();
const FieldCode = z.string().trim().min(1).max(128);

export function registerMlDiscoveryHandlers(ctx?: IpcContext): void {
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

  // Batch 2（P1）+ v1.1 B1-3：双轨 ML 探索概览 / What-if / 相似批次 / 就地补填重复性限 r
  const TargetNameSchema = z.string().trim().min(1).max(128).optional();
  ipcMain.handle('ml:exploratoryOverview', async (_event, input?: unknown) => {
    const parsed = parseIpcInput(z.object({
      processCode: ProcessCode,
      targetName: TargetNameSchema,
      includeNullProcess: z.boolean().optional(),
    }).strict().optional(), input);
    if (!parsed.ok) return parsed.result;
    try {
      return ipcOk(await getExploratoryOverviewAsync(parsed.data?.processCode || undefined, {
        targetName: parsed.data?.targetName,
        includeNullProcess: parsed.data?.includeNullProcess,
      }));
    } catch (e) {
      return ipcErr('EXPLORATORY_OVERVIEW_FAILED', (e as Error).message);
    }
  });

  const NumericInputsSchema = z.record(z.string().min(1).max(128), z.number().finite());
  ipcMain.handle('ml:exploratoryWhatIf', async (_event, input: unknown) => {
    const parsed = parseIpcInput(z.object({
      processCode: ProcessCode,
      inputs: NumericInputsSchema,
      targetValue: z.number().finite().optional(),
      targetName: TargetNameSchema,
      includeNullProcess: z.boolean().optional(),
    }).strict(), input);
    if (!parsed.ok) return parsed.result;
    try {
      return ipcOk(await runExploratoryWhatIfAsync(
        parsed.data.processCode || 'default',
        parsed.data.inputs,
        parsed.data.targetValue,
        {
          targetName: parsed.data.targetName,
          includeNullProcess: parsed.data.includeNullProcess,
        },
      ));
    } catch (e) {
      return ipcErr('EXPLORATORY_WHATIF_FAILED', (e as Error).message);
    }
  });

  ipcMain.handle('ml:exploratorySimilar', async (_event, input: unknown) => {
    const parsed = parseIpcInput(z.object({
      processCode: ProcessCode,
      inputs: NumericInputsSchema,
      topK: z.number().int().min(1).max(20).optional(),
      targetName: TargetNameSchema,
      includeNullProcess: z.boolean().optional(),
    }).strict(), input);
    if (!parsed.ok) return parsed.result;
    try {
      return ipcOk(await findSimilarExploratoryBatchesAsync(
        parsed.data.processCode || 'default',
        parsed.data.inputs,
        parsed.data.topK ?? 5,
        {
          targetName: parsed.data.targetName,
          includeNullProcess: parsed.data.includeNullProcess,
        },
      ));
    } catch (e) {
      return ipcErr('EXPLORATORY_SIMILAR_FAILED', (e as Error).message);
    }
  });

  ipcMain.handle('ml:saveRepeatabilityR', (_event, input: unknown) => {
    const parsed = parseIpcInput(z.object({
      processCode: z.string().trim().min(1).max(64),
      fieldCode: z.string().trim().min(1).max(128),
      rValue: z.number().finite().positive(),
      unit: z.string().max(32).nullable().optional(),
      note: z.string().max(500).nullable().optional(),
    }).strict(), input);
    if (!parsed.ok) return parsed.result;
    try {
      let username = 'system';
      if (ctx) {
        ctx.requireAuth();
        const actor = ctx.currentUser();
        username = actor.display_name || actor.username;
      }
      return ipcOk(saveRepeatabilityR(parsed.data, { username }));
    } catch (e) {
      return ipcErr('REPEATABILITY_SAVE_FAILED', (e as Error).message);
    }
  });
}
