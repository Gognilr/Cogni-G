import { ipcMain } from 'electron';
import { IpcContext } from '../ipc-context';
import { ipcErr, ipcOk } from '../ipc-result';
import { referentialIntegrityService } from '../../services/referential-integrity-service';

/** G1：引用完整性只读治理接口。无写通道、无 token，仍受全局登录门保护。 */
export function registerIntegrityHandlers(_ctx: IpcContext): void {
  ipcMain.handle('integrity:scanOrphans', (_event, maxRowsPerRelation?: unknown) => {
    try { return ipcOk(referentialIntegrityService.refreshRepairMode(maxRowsPerRelation)); }
    catch (e) { return ipcErr('INTEGRITY_SCAN_FAILED', (e as Error).message); }
  });
  ipcMain.handle('integrity:orphanReport', (_event, maxRowsPerRelation?: unknown) => {
    try {
      const report = referentialIntegrityService.refreshRepairMode(maxRowsPerRelation);
      return ipcOk({ report, markdown: referentialIntegrityService.toMarkdown(report) });
    } catch (e) { return ipcErr('INTEGRITY_REPORT_FAILED', (e as Error).message); }
  });
  ipcMain.handle('integrity:getRepairMode', () => ipcOk(referentialIntegrityService.getRepairModeStatus()));
  ipcMain.handle('integrity:refreshRepairMode', (_event, maxRowsPerRelation?: unknown) => {
    try { return ipcOk(referentialIntegrityService.refreshRepairMode(maxRowsPerRelation)); }
    catch (e) { return ipcErr('INTEGRITY_REFRESH_FAILED', (e as Error).message); }
  });
}
