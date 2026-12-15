/**
 * V6.1 B4：批次组装 IPC handler 实现。
 *
 * ⚠ 本文件由协调者负责注册（写在 `src/main/ipc/index.ts`），本任务禁止改动任何 IPC
 * 注册聚合入口 / preload.ts。此文件只交付 handler 实现，供协调者按需 `import` 并调用
 * `registerBatchAssemblyHandlers(ctx)`。
 *
 * 集成清单（协调者需要做的事）：
 *  1. `src/main/ipc/index.ts` 里 `import { registerBatchAssemblyHandlers } from './batch-assembly';`
 *     并在聚合函数体内调用 `registerBatchAssemblyHandlers(ctx);`（与其余 registerXxxHandlers 同侧）。
 *  2. `src/main/preload.ts` 暴露以下方法（与现有 batchLineage:* 同风格）：
 *       batchAssembly: {
 *         createDraft: (input, token) => ipcRenderer.invoke('batchAssembly:createDraft', input, token),
 *         updateDraft: (input, token) => ipcRenderer.invoke('batchAssembly:updateDraft', input, token),
 *         preflightConfirm: (batchId) => ipcRenderer.invoke('batchAssembly:preflightConfirm', batchId),
 *         confirm: (input, token) => ipcRenderer.invoke('batchAssembly:confirm', input, token),
 *       }
 *  3. `src/renderer/locales/en.js` 新增下列错误码/文案键值对（中文原文已在服务层报错信息中，
 *     此处只需要英文对照，供国际化兜底 —— 见文件末尾"i18n 键值对建议"注释块）。
 */
import { ipcMain } from 'electron';
import { z } from 'zod';
import { TimestampWithOffset } from '../../shared/contracts/timestamp';
import { IpcContext } from '../ipc-context';
import { capabilityManager } from '../ipc-capabilities';
import { ipcErr, ipcOk } from '../ipc-result';
import { parseIpcInput } from '../ipc-policy';
import {
  batchAssemblyService,
  BatchAssemblyBlockedError,
  BatchAssemblyError,
} from '../../services/batch-assembly-service';
import { productionBatchAccessService } from '../../services/production-batch-access-service';

const Id = z.string().trim().min(1).max(128);
const MaterialLink = z.object({
  materialLotId: Id,
  relationType: z.string().trim().min(1).max(256).optional(),
  quantity: z.number().finite().optional().nullable(),
  unit: z.string().trim().min(1).max(256).optional().nullable(),
  ratio: z.number().finite().optional().nullable(),
});
const DraftFacts = z.object({
  processCode: z.string().trim().min(1).max(256),
  plantCode: z.string().trim().min(1).max(128).nullable().optional(),
  unitCode: z.string().trim().min(1).max(128).nullable().optional(),
  batchNo: z.string().trim().min(1).max(256),
  batchType: z.string().trim().min(1).max(256).optional(),
  startTime: TimestampWithOffset.nullable().optional(),
  endTime: TimestampWithOffset.nullable().optional(),
  processWindowId: Id,
  materialLots: z.array(MaterialLink).min(1).max(200),
  labLineageIds: z.array(Id).max(500).optional(),
  productBatchId: Id.nullable().optional(),
  confidence: z.number().finite().min(0).max(1),
  alignmentMethod: z.string().trim().min(1).max(256),
  note: z.string().trim().max(1000).nullable().optional(),
});
const CreateDraft = z.object({ suggestion: DraftFacts, idempotencyKey: z.string().trim().min(1).max(256) });
const UpdateDraftPatch = z.object({
  addMaterialLots: z.array(MaterialLink).max(200).optional(),
  removeMaterialLotIds: z.array(Id).max(200).optional(),
  processWindowId: Id.optional(),
  confidence: z.number().finite().min(0).max(1).optional(),
  alignmentMethod: z.string().trim().min(1).max(256).optional(),
  labLineageIds: z.array(Id).max(500).optional(),
  productBatchId: Id.nullable().optional(),
  note: z.string().trim().max(1000).nullable().optional(),
});
const UpdateDraft = z.object({
  batchId: Id,
  expectedUpdatedAt: TimestampWithOffset,
  patch: UpdateDraftPatch,
});
const ConfirmAssembly = z.object({
  batchId: Id,
  processWindowId: Id,
  materialLotIds: z.array(Id).min(1).max(200),
  labLineageIds: z.array(Id).max(500).optional(),
  productBatchId: Id.nullable().optional(),
  confidence: z.number().finite().min(0).max(1),
  note: z.string().trim().max(1000).nullable().optional(),
});

/**
 * BATCH_CONFIRM_BLOCKED 需要把结构化 `missing[]` 一并交给渲染层（PLAN 6.3），
 * IpcErrResult 本身没有该字段，这里在基础错误结果上叠加 `missing`，不改动
 * 共享的 `ipc-result.ts` 类型定义。
 */
function toErr(e: unknown, fallback: string): ReturnType<typeof ipcErr> | (ReturnType<typeof ipcErr> & { missing: unknown[] }) {
  if (e instanceof BatchAssemblyBlockedError) {
    return { ...ipcErr(e.errorCode, e.message), missing: e.missing };
  }
  if (e instanceof BatchAssemblyError) return ipcErr(e.errorCode, e.message);
  const stableCode = (e as { errorCode?: unknown })?.errorCode;
  if (typeof stableCode === 'string' && stableCode) return ipcErr(stableCode, (e as Error).message);
  return ipcErr(fallback, (e as Error).message);
}

export function registerBatchAssemblyHandlers(ctx: IpcContext): void {
  const operator = () => { try { return ctx.currentUser().username; } catch { return '系统'; } };
  /** 高危写操作：管理员 + graph.edit capability token（复用 batch-lineage.ts 既有能力域，
   *  不新增 HIGH_RISK_OPS 白名单项，避免改动共享的 ipc-capabilities.ts）。 */
  const authorize = (token: unknown) => {
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    const p = parseIpcInput(Id, token);
    if (!p.ok) return p.result;
    try { capabilityManager.verify(p.data, 'graph.edit', { reusable: true }); return null; }
    catch (e) { return ipcErr('CAPABILITY_REQUIRED', (e as Error).message); }
  };

  ipcMain.handle('batchAssembly:createDraft', (_e, input: unknown, token: unknown) => {
    const p = parseIpcInput(CreateDraft, input);
    if (!p.ok) return p.result;
    try {
      const actor = ctx.currentUser();
      productionBatchAccessService.assertCreate(actor, {
        plant_code: p.data.suggestion.plantCode ?? null,
        unit_code: p.data.suggestion.unitCode ?? null,
        process_code: p.data.suggestion.processCode,
      });
      const auth = authorize(token);
      if (auth) return auth;
      return ipcOk(batchAssemblyService.createDraft(p.data, operator(), actor.id));
    }
    catch (e) { return toErr(e, 'BATCH_ASSEMBLY_CREATE_DRAFT_FAILED'); }
  });

  ipcMain.handle('batchAssembly:updateDraft', (_e, input: unknown, token: unknown) => {
    const p = parseIpcInput(UpdateDraft, input);
    if (!p.ok) return p.result;
    try {
      productionBatchAccessService.assert(ctx.currentUser(), p.data.batchId, 'write');
      const auth = authorize(token);
      if (auth) return auth;
      return ipcOk(batchAssemblyService.updateDraft(p.data, operator()));
    }
    catch (e) { return toErr(e, 'BATCH_ASSEMBLY_UPDATE_DRAFT_FAILED'); }
  });

  ipcMain.handle('batchAssembly:preflightConfirm', (_e, batchId: unknown) => {
    const p = parseIpcInput(Id, batchId);
    if (!p.ok) return p.result;
    try {
      productionBatchAccessService.assert(ctx.currentUser(), p.data, 'read');
      return ipcOk(batchAssemblyService.preflightConfirm(p.data));
    }
    catch (e) { return toErr(e, 'BATCH_ASSEMBLY_PREFLIGHT_FAILED'); }
  });

  // V6.7 J43：只读候选清单。与 preflightConfirm 同一读权限口径（批次可读即可读候选），
  // 不要 capability token——它不写任何东西，把它挡在密码门后只会让人退回手输 ID。
  ipcMain.handle('batchAssembly:listCandidates', (_e, batchId: unknown) => {
    const p = parseIpcInput(Id, batchId);
    if (!p.ok) return p.result;
    try {
      productionBatchAccessService.assert(ctx.currentUser(), p.data, 'read');
      return ipcOk(batchAssemblyService.listCandidates(p.data));
    }
    catch (e) { return toErr(e, 'BATCH_ASSEMBLY_CANDIDATES_FAILED'); }
  });

  ipcMain.handle('batchAssembly:confirm', (_e, input: unknown, token: unknown) => {
    const p = parseIpcInput(ConfirmAssembly, input);
    if (!p.ok) return p.result;
    try {
      productionBatchAccessService.assert(ctx.currentUser(), p.data.batchId, 'write');
      const auth = authorize(token);
      if (auth) return auth;
      return ipcOk(batchAssemblyService.confirmBatch(p.data, operator()));
    }
    catch (e) { return toErr(e, 'BATCH_ASSEMBLY_CONFIRM_FAILED'); }
  });
}

/*
 * i18n 键值对建议（en.js 由协调者添加，本任务禁止改动 locales/en.js）：
 *   BATCH_ASSEMBLY_INPUT_INVALID        -> "Invalid batch assembly input"
 *   BATCH_ASSEMBLY_NOT_FOUND            -> "Production batch not found"
 *   BATCH_ALREADY_CONFIRMED             -> "Production batch is already confirmed and locked"
 *   BATCH_ASSEMBLY_WINDOW_NOT_FOUND     -> "Process window not found"
 *   BATCH_ASSEMBLY_WINDOW_CONFLICT      -> "Process window belongs to another production batch"
 *   BATCH_ASSEMBLY_CROSS_PROCESS        -> "Cross-process binding is not allowed"
 *   BATCH_ASSEMBLY_CROSS_PROCESS_MATERIAL -> "Material lot already bound to another process's batch"
 *   BATCH_ASSEMBLY_MATERIAL_NOT_FOUND   -> "Material lot not found"
 *   BATCH_ASSEMBLY_LAB_NOT_FOUND        -> "Lab lineage record not found"
 *   BATCH_ASSEMBLY_LAB_ALREADY_BOUND    -> "Lab lineage record already bound to another batch"
 *   BATCH_ASSEMBLY_PRODUCT_NOT_FOUND    -> "Product batch not found"
 *   BATCH_ASSEMBLY_PRODUCT_TYPE_INVALID -> "Target batch is not a product/output batch"
 *   BATCH_ASSEMBLY_PRODUCT_ALREADY_BOUND-> "Product batch already bound to another production batch"
 *   BATCH_ASSEMBLY_PROCESS_CONFLICT     -> "Batch number already belongs to another process"
 *   BATCH_ASSEMBLY_STALE                -> "Draft was modified concurrently, please reload"
 *   BATCH_CONFIRM_BLOCKED               -> "Required facts are missing before confirmation"
 *   BATCH_ASSEMBLY_CREATE_DRAFT_FAILED  -> "Failed to create batch assembly draft"
 *   BATCH_ASSEMBLY_UPDATE_DRAFT_FAILED  -> "Failed to update batch assembly draft"
 *   BATCH_ASSEMBLY_PREFLIGHT_FAILED     -> "Failed to run confirmation preflight check"
 *   BATCH_ASSEMBLY_CANDIDATES_FAILED    -> "Failed to list bindable candidates for this batch"
 *   BATCH_ASSEMBLY_CONFIRM_FAILED       -> "Failed to confirm production batch"
 */
