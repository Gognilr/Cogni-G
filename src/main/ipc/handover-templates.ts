/** V6.0 G7 · 交接模板包：导出是本地文件写入，识别仅解析本地 Excel。 */
import { dialog, ipcMain } from 'electron';
import * as path from 'path';
import * as os from 'os';
import { IpcContext } from '../ipc-context';
import { ipcErr, ipcOk } from '../ipc-result';
import { parseIpcInput } from '../ipc-policy';
import { handoverTemplateService } from '../../services/handover-template-service';
import { z } from 'zod';

export function registerHandoverTemplateHandlers(ctx: IpcContext): void {
  ipcMain.handle('handoverTemplate:exportAll', async () => {
    const parsed = parseIpcInput(z.undefined(), undefined); if (!parsed.ok) return parsed.result;
    ctx.requireAuth();
    const result = await dialog.showOpenDialog({
      title: '选择交接模板包保存位置',
      defaultPath: path.join(os.homedir(), 'Desktop'),
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || result.filePaths.length === 0) return ipcOk(null);
    try {
      return ipcOk(handoverTemplateService.generateAll(result.filePaths[0]));
    } catch (e) {
      return ipcErr('HANDOVER_TEMPLATE_EXPORT_FAILED', (e as Error).message);
    }
  });

  ipcMain.handle('handoverTemplate:recognize', async (_event, input: unknown) => {
    const parsed = parseIpcInput(z.string().trim().min(1).max(4096), input); if (!parsed.ok) return parsed.result;
    ctx.requireAuth();
    try {
      ctx.assertSafeFilePath(parsed.data);
      return ipcOk(await handoverTemplateService.recognizeFile(parsed.data));
    } catch (e) {
      return ipcErr('HANDOVER_TEMPLATE_RECOGNIZE_FAILED', (e as Error).message);
    }
  });
}
