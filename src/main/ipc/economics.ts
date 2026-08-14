/**
 * H4 经济性标注 IPC（economics:* 命名空间）
 *
 * ⚠️ 安全约束（不可违反）：
 *   field_economics.value 属 C 级商业机密，永不出境——
 *   不进任何 prompt/外发文本/云端调用。仅本地展示层计算使用。
 *
 * 鉴权：写操作（upsert/delete）均需 Capability Token（graph.edit op，
 * 与字典管理共用同一会话级 8h reusable token）。读操作免 token。
 */
import { ipcMain } from 'electron';
import { IpcContext } from '../ipc-context';
import { getDatabase } from '../database';
import { capabilityManager } from '../ipc-capabilities';
import { ipcOk, ipcErr } from '../ipc-result';
import { configurationChangeSetService } from '../../services/configuration-change-set-service';

export function registerEconomicsHandlers(ctx: IpcContext): void {
  // V6.4 R3（负责人 2026-08-13 裁定「高风险配置不走变更集」）：账套系数直接编辑是正式路径，
  // 由 requireEditToken 的 graph.edit 令牌授权；registerAutoApplied 补记 APPLIED 快照留痕。
  // 必须在调用方事务内调用，且不得 try/catch 吞掉——补记失败要连带主写入一起回滚。
  const autoRegister = (fieldCode: string, before: unknown, after: unknown): void => {
    const user = ctx.currentUser();
    const actor = user.display_name || user.username;
    configurationChangeSetService.registerAutoApplied('ECONOMIC_PRICE_BOOK', fieldCode, before, after, actor);
  };

  function requireEditToken(token?: string) {
    try {
      capabilityManager.verify(token || '', 'graph.edit', { reusable: true });
      return null;
    } catch (e) {
      return ipcErr('CAPABILITY_REQUIRED', (e as Error).message);
    }
  }

  /** 读取全部经济系数（本地展示用，免 token） */
  ipcMain.handle('economics:list', () => {
    try {
      const db = getDatabase();
      const rows = db.prepare(
        `SELECT fe.field_code, fe.coeff_type, fe.value, fe.currency, fe.note, fe.updated_at,
                fd.field_name, fd.unit
           FROM field_economics fe
      LEFT JOIN field_dictionary fd ON fd.field_code = fe.field_code
          ORDER BY fe.updated_at DESC`
      ).all();
      return ipcOk(rows);
    } catch (e) {
      return ipcErr('LIST_FAILED', (e as Error).message);
    }
  });

  /** 新建或更新一条经济系数（需 Capability Token） */
  ipcMain.handle('economics:upsert', (_event, params: unknown, capabilityToken?: string) => {
    const authErr = requireEditToken(capabilityToken);
    if (authErr) return authErr;

    if (!params || typeof params !== 'object') return ipcErr('INVALID_PARAM', '参数不合法');
    const p = params as { field_code?: string; value?: unknown; coeff_type?: string; currency?: string; note?: string };

    if (!p.field_code || typeof p.field_code !== 'string' || !p.field_code.trim()) {
      return ipcErr('INVALID_PARAM', 'field_code 不能为空');
    }
    const val = parseFloat(String(p.value));
    if (!isFinite(val)) return ipcErr('INVALID_PARAM', '经济系数值必须是有效数字');

    const coeffType = (p.coeff_type && typeof p.coeff_type === 'string') ? p.coeff_type.trim() : 'per_unit_change';
    const currency  = (p.currency  && typeof p.currency  === 'string') ? p.currency.trim()  : 'CNY';
    const note      = (p.note      && typeof p.note      === 'string') ? p.note.trim()      : null;

    try {
      const db = getDatabase();
      const code = p.field_code.trim();
      const result = db.transaction(() => {
        const before = db.prepare(`SELECT field_code,coeff_type,value,currency,note FROM field_economics WHERE field_code=?`).get(code) ?? null;
        db.prepare(`
          INSERT INTO field_economics (field_code, coeff_type, value, currency, note, updated_at)
               VALUES (?, ?, ?, ?, ?, datetime('now'))
          ON CONFLICT(field_code) DO UPDATE SET
               coeff_type  = excluded.coeff_type,
               value       = excluded.value,
               currency    = excluded.currency,
               note        = excluded.note,
               updated_at  = excluded.updated_at
        `).run(code, coeffType, val, currency, note);
        const after = db.prepare(`SELECT field_code,coeff_type,value,currency,note FROM field_economics WHERE field_code=?`).get(code) ?? null;
        autoRegister(code, before, after);
        return { field_code: code, value: val };
      })();
      return ipcOk(result);
    } catch (e) {
      return ipcErr('UPSERT_FAILED', (e as Error).message);
    }
  });

  /** 删除一条经济系数（需 Capability Token） */
  ipcMain.handle('economics:delete', (_event, fieldCode: unknown, capabilityToken?: string) => {
    const authErr = requireEditToken(capabilityToken);
    if (authErr) return authErr;

    if (!fieldCode || typeof fieldCode !== 'string') return ipcErr('INVALID_PARAM', 'fieldCode 不能为空');
    try {
      const db = getDatabase();
      const code = fieldCode.trim();
      const deleted = db.transaction(() => {
        const before = db.prepare(`SELECT field_code,coeff_type,value,currency,note FROM field_economics WHERE field_code=?`).get(code) ?? null;
        const result = db.prepare('DELETE FROM field_economics WHERE field_code = ?').run(code);
        if (result.changes === 0) return false;
        autoRegister(code, before, null);
        return true;
      })();
      return deleted
        ? ipcOk({ field_code: code, deleted: true })
        : ipcErr('NOT_FOUND', `字段 ${fieldCode} 无经济系数记录`);
    } catch (e) {
      return ipcErr('DELETE_FAILED', (e as Error).message);
    }
  });
}
