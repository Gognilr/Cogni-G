import { ipcMain } from 'electron';
import type { IpcContext } from '../ipc-context';
import { parseIpcInput } from '../ipc-policy';
import { ipcErr, ipcOk } from '../ipc-result';
import { LabVerifierError, labVerifierManagementSchema, manageLabVerifier } from '../../services/lab-verifier-grant-service';

export function registerLabVerifierHandlers(ctx: IpcContext): void {
  ipcMain.handle('labVerifier:manage', (_event, input: unknown) => {
    try {
      ctx.requireAuth();
      ctx.requireAdmin();
    } catch {
      return ipcErr('UNAUTHORIZED', '仅管理员可管理化验核验授权');
    }
    try {
      const parsed = parseIpcInput(labVerifierManagementSchema, input);
      if (!parsed.ok) return parsed.result;
      const result = manageLabVerifier(parsed.data);
      return ipcOk(result.data, result.auditId);
    } catch (error) {
      if (error instanceof LabVerifierError) return ipcErr(error.errorCode, error.message);
      return ipcErr('LAB_VERIFIER_UNAVAILABLE', '无法确认化验核验授权，请刷新后重试');
    }
  });
}
