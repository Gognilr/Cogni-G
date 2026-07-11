import { ipcMain } from 'electron';
import { IpcContext } from '../ipc-context';
import { ipcOk, ipcErr } from '../ipc-result';
import { diagnosisService } from '../../services/diagnosis-service';

// V5-7 异常诊断向导（根因反推）—— diag:* 命名空间。
// 全部免 token：症状/根因为只读遍历，diag:run 仅附带轻量会话日志写入（口径=decision_snapshots）。
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function registerDiagHandlers(_ctx: IpcContext): void {
  ipcMain.handle('diag:symptoms', () => {
    try { return ipcOk(diagnosisService.listSymptoms()); }
    catch (e) { return ipcErr('LIST_FAILED', (e as Error).message); }
  });

  ipcMain.handle('diag:run', async (_event, symptoms: unknown) => {
    if (!Array.isArray(symptoms)) return ipcErr('INVALID_PARAM', 'symptoms 必须为数组');
    const list = symptoms.map(s => String(s ?? '').trim()).filter(Boolean);
    if (list.length === 0) return ipcErr('INVALID_PARAM', '请至少勾选一个症状');
    try { return ipcOk(await diagnosisService.diagnose(list)); }
    catch (e) { return ipcErr('DIAGNOSE_FAILED', (e as Error).message); }
  });

  ipcMain.handle('diag:sessions', () => {
    try { return ipcOk(diagnosisService.listSessions()); }
    catch (e) { return ipcErr('LIST_FAILED', (e as Error).message); }
  });

  // V5.3 X1：仅提供历史标签与字段字典的对齐候选，不自动写回历史 causal_edges。
  ipcMain.handle('diag:alignmentSuggestions', () => {
    try { return ipcOk(diagnosisService.listAlignmentSuggestions()); }
    catch (e) { return ipcErr('LIST_FAILED', (e as Error).message); }
  });
}
