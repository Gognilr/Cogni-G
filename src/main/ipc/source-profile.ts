import { registerMappingChangeHandlers } from './mapping-change';
import { dialog, ipcMain } from 'electron';
import path from 'path';
import { z } from 'zod';
import { IpcContext } from '../ipc-context';
import { capabilityManager } from '../ipc-capabilities';
import { getDatabase } from '../database';
import { ipcErr, ipcOk } from '../ipc-result';
import { parseIpcInput } from '../ipc-policy';
import { kickRebindJobs } from '../rebind-scheduler';
import { AutomaticMappingDecisionService } from '../../services/automatic-mapping-decision-service';
import { enqueueRebindJob, getRebindJob } from '../../services/historian-rebind-service';
import { receiptMappingScope, receiptColumnMappings, receiptColumnCandidates, rebindJobDetails } from '../../services/binding-correction-service';
import { auditRepository } from '../../repositories/audit-repository';
import {
  MappingRevisionRepository,
  MappingRevisionRepositoryError,
} from '../../repositories/mapping-revision-repository';
import {
  GovernedPublishSourceMappingRevisionSchema,
  ResolveExactMappingsSchema,
  SaveSourceProfileDraftSchema,
  SourceProfileError,
  SourceProfileListSchema,
  SourceProfileRefSchema,
  SourceProfileService,
  type SourceProfileActor,
  type SourceProfileAuditEvent,
} from '../../services/source-profile-service';
import { historianImportService } from '../../services/historian-import-service';
import { TagListError, TagListService } from '../../services/tag-list-service';
import { supportedExtensions } from '../../services/file-adapters';
import {
  ChangeColumnMappingSchema,
  ConfirmOperatorMappingsSchema,
  OperatorMappingConfirmationService,
  OperatorMappingConfirmationError,
} from '../../services/operator-mapping-confirmation-service';
import { MappingRevisionService, MappingRevisionServiceError } from '../../services/mapping-revision-service';
import { productionBatchAccessService } from '../../services/production-batch-access-service';
import type { MappingRevisionAuditEvent } from '../../shared/types/mapping-revision';
import {
  ListMappingRevocationsSchema,
  RevokeMappingRevisionSchema,
  SourceMappingRevocationService,
  SourceMappingRevocationError,
  type SourceMappingRevocationAuditEvent,
} from '../../services/source-mapping-revocation-service';

function revocationService(): SourceMappingRevocationService {
  return new SourceMappingRevocationService(getDatabase(), {
    write(event: SourceMappingRevocationAuditEvent): void {
      auditRepository.writeAuditLog({
        action_code: event.actionCode,
        action_target_type: event.targetType,
        action_target_uuid: event.targetId,
        operator_name: event.actor.operatorName,
        detail_json: JSON.stringify(event.detail),
      });
    },
  });
}

/** B2：渲染层请求体——**刻意不含 header_fingerprint_sha256**，指纹只能由主进程算。 */
const BindHeaderFingerprintRequestSchema = z.object({
  profile_id: z.guid(),
  version: z.number().int().positive(),
  process_code: z.string().trim().min(1).max(128),
  file_path: z.string().trim().min(1).max(4_096),
}).strict();

function service(): SourceProfileService {
  const database = getDatabase();
  return new SourceProfileService(database, {
    write(event: SourceProfileAuditEvent): void {
      auditRepository.writeAuditLog({
        action_code: event.actionCode,
        action_target_type: event.targetType,
        action_target_uuid: event.targetId,
        operator_name: event.actor.operatorName,
        detail_json: JSON.stringify(event.detail),
      });
    },
  }, new MappingRevisionRepository(database));
}

function actor(ctx: IpcContext): SourceProfileActor {
  const current = ctx.actor();
  return { userId: current.userId, operatorName: current.name };
}

function sourceError(error: unknown, fallbackCode: string) {
  if (error instanceof SourceProfileError) return ipcErr(error.errorCode, error.message);
  if (error instanceof MappingRevisionRepositoryError) return ipcErr(error.errorCode, error.message);
  if (error instanceof MappingRevisionServiceError) return ipcErr(error.errorCode, error.message);
  return ipcErr(fallbackCode, (error as Error).message);
}

function requireAdminWrite(ctx: IpcContext, capabilityToken?: string) {
  try {
    ctx.requireAdmin();
  } catch (error) {
    return ipcErr('UNAUTHORIZED', (error as Error).message);
  }
  try {
    capabilityManager.verify(capabilityToken || '', 'historian.import', { reusable: true });
    return null;
  } catch (error) {
    const code = (error as { errorCode?: string }).errorCode || 'CAPABILITY_REQUIRED';
    return ipcErr(code, (error as Error).message);
  }
}

export function registerSourceProfileHandlers(ctx: IpcContext): void {
  registerMappingChangeHandlers(ctx);
  ipcMain.handle('sourceProfile:listMappingRevocations', (_event, raw: unknown) => {
    const parsed = parseIpcInput(ListMappingRevocationsSchema, raw);
    if (!parsed.ok) return parsed.result;
    try {
      ctx.requireAdmin();
      return ipcOk(revocationService().list(parsed.data));
    } catch (error) {
      if (error instanceof SourceMappingRevocationError) return ipcErr(error.errorCode, error.message);
      return ipcErr('MAPPING_REVOCATION_LIST_FAILED', (error as Error).message);
    }
  });

  ipcMain.handle('sourceProfile:revokeMappingRevision', (_event, raw: unknown, capabilityToken?: string) => {
    const parsed = parseIpcInput(RevokeMappingRevisionSchema, raw);
    if (!parsed.ok) return parsed.result;
    const auth = requireAdminWrite(ctx, capabilityToken);
    if (auth) return auth;
    try {
      const currentActor = ctx.actor();
      const revoked = revocationService().revoke(parsed.data, {
        userId: currentActor.userId,
        operatorName: currentActor.name,
      });
      kickRebindJobs(); // V6.9 I3b：撤销与重算作业同一事务排队，这里开始在后台跑
      return ipcOk(revoked);
    } catch (error) {
      if (error instanceof SourceMappingRevocationError) return ipcErr(error.errorCode, error.message);
      return ipcErr('MAPPING_REVOCATION_FAILED', (error as Error).message);
    }
  });

  ipcMain.handle('sourceProfile:confirmOperatorMappings', async (_event, raw: unknown, capabilityToken?: string) => {
    const parsed = parseIpcInput(ConfirmOperatorMappingsSchema, raw);
    if (!parsed.ok) return parsed.result;
    try {
      ctx.requireAuth();
      capabilityManager.verify(capabilityToken || '', 'historian.import', { reusable: true });
      ctx.assertSafeFilePath(parsed.data.file_path);
      const current = ctx.currentUser();
      productionBatchAccessService.assertProcessScope(current, parsed.data.process_code);
      const preview = await historianImportService.previewFile(parsed.data.file_path, {
        automaticMapping: { processCode: parsed.data.process_code, operatorConfirmation: true },
        // V6.9 F6：确认针对的是操作员在预览里选的那张工作表
        ...(parsed.data.sheet !== undefined ? { sheet: parsed.data.sheet } : {}),
      });
      const automatic = preview.automaticMapping;
      if (!automatic?.plan || automatic.status !== 'READY') {
        return ipcErr(
          automatic?.errorCode || 'OPERATOR_MAPPING_PREVIEW_BLOCKED',
          automatic?.blockReason || '本次文件无法生成安全的映射确认计划。',
        );
      }
      if (!preview.adapterKind || preview.headerRowIndex === undefined) {
        return ipcErr('OPERATOR_MAPPING_PREVIEW_INCOMPLETE', '服务端文件预览缺少适配器或表头行信息。');
      }
      const database = getDatabase();
      const revisionRepository = new MappingRevisionRepository(database);
      const profiles = new SourceProfileService(database, {
        write(event: SourceProfileAuditEvent): void {
          auditRepository.writeAuditLog({
            action_code: event.actionCode,
            action_target_type: event.targetType,
            action_target_uuid: event.targetId,
            operator_name: event.actor.operatorName,
            detail_json: JSON.stringify(event.detail),
          });
        },
      }, revisionRepository);
      const revisions = new MappingRevisionService(revisionRepository, {
        write(event: MappingRevisionAuditEvent): void {
          auditRepository.writeAuditLog({
            action_code: event.actionCode,
            action_target_type: event.targetType,
            action_target_uuid: event.targetId,
            operator_name: event.actor.operatorName,
            detail_json: JSON.stringify(event.detail),
          });
        },
      });
      const confirmation = new OperatorMappingConfirmationService(database, profiles, revisions);
      const currentActor = ctx.actor();
      const result = confirmation.confirm(parsed.data, automatic.plan, {
        fileName: path.basename(parsed.data.file_path),
        processCode: parsed.data.process_code,
        adapterKind: preview.adapterKind,
        layout: automatic.layout,
        headerRow: preview.headerRowIndex + 1,
        sheetName: preview.sheetName ?? null,
      }, { userId: currentActor.userId, operatorName: currentActor.name });
      kickRebindJobs(); // V6.9 I3b：新确认的列在历史回执上的原值随后台作业补进字段数据
      const refreshed = await historianImportService.previewFile(parsed.data.file_path, {
        automaticMapping: { processCode: parsed.data.process_code, operatorConfirmation: true },
        // V6.9 F6：确认针对的是操作员在预览里选的那张工作表
        ...(parsed.data.sheet !== undefined ? { sheet: parsed.data.sheet } : {}),
      });
      return ipcOk({ ...result, preview: refreshed });
    } catch (error) {
      if (error instanceof OperatorMappingConfirmationError) return ipcErr(error.errorCode, error.message);
      if (error instanceof SourceProfileError || error instanceof MappingRevisionServiceError) {
        return sourceError(error, 'OPERATOR_MAPPING_CONFIRM_FAILED');
      }
      const code = (error as { errorCode?: string }).errorCode || 'OPERATOR_MAPPING_CONFIRM_FAILED';
      return ipcErr(code, (error as Error).message);
    }
  });

  ipcMain.handle('sourceProfile:list', (_event, raw: unknown) => {
    const parsed = parseIpcInput(SourceProfileListSchema, raw);
    if (!parsed.ok) return parsed.result;
    try {
      ctx.requireAdmin();
      return ipcOk(service().list(parsed.data));
    } catch (error) {
      return sourceError(error, 'SOURCE_PROFILE_LIST_FAILED');
    }
  });

  ipcMain.handle('sourceProfile:saveDraft', (_event, raw: unknown, capabilityToken?: string) => {
    const parsed = parseIpcInput(SaveSourceProfileDraftSchema, raw);
    if (!parsed.ok) return parsed.result;
    const auth = requireAdminWrite(ctx, capabilityToken);
    if (auth) return auth;
    try {
      return ipcOk(service().saveDraft(parsed.data, actor(ctx)));
    } catch (error) {
      return sourceError(error, 'SOURCE_PROFILE_SAVE_FAILED');
    }
  });

  ipcMain.handle('sourceProfile:publish', (_event, raw: unknown, capabilityToken?: string) => {
    const parsed = parseIpcInput(SourceProfileRefSchema, raw);
    if (!parsed.ok) return parsed.result;
    const auth = requireAdminWrite(ctx, capabilityToken);
    if (auth) return auth;
    try {
      return ipcOk(service().publish(parsed.data, actor(ctx)));
    } catch (error) {
      return sourceError(error, 'SOURCE_PROFILE_PUBLISH_FAILED');
    }
  });

  ipcMain.handle('sourceProfile:disable', (_event, raw: unknown, capabilityToken?: string) => {
    const parsed = parseIpcInput(SourceProfileRefSchema, raw);
    if (!parsed.ok) return parsed.result;
    const auth = requireAdminWrite(ctx, capabilityToken);
    if (auth) return auth;
    try {
      return ipcOk(service().disable(parsed.data, actor(ctx)));
    } catch (error) {
      return sourceError(error, 'SOURCE_PROFILE_DISABLE_FAILED');
    }
  });

  /**
   * V6.7 B2：认领本次文件的表头强指纹。
   *
   * 渲染进程只能给「哪份文件 + 哪个工艺 + 认领到哪个来源档案」，**不能传指纹本身**——
   * 与 historian-import-service 的 B7 边界同口径（调用方不得注入 fingerprint/headers/
   * columns/profile id）。指纹一律取自主进程本次真实解析出的决策计划。
   *
   * 三道前置，缺一不认领：
   *   ① 计划必须是「没选出来源档案」的状态（选出来了说明本就不缺指纹）；
   *   ② 请求认领的档案必须出现在本次计划的候选里（即它确实按元数据匹配了这份文件）；
   *   ③ 服务层再验一次「当前指纹为 NULL」（首次认领）。
   */
  ipcMain.handle('sourceProfile:bindHeaderFingerprint', async (_event, raw: unknown, capabilityToken?: string) => {
    const parsed = parseIpcInput(BindHeaderFingerprintRequestSchema, raw);
    if (!parsed.ok) return parsed.result;
    const auth = requireAdminWrite(ctx, capabilityToken);
    if (auth) return auth;
    try {
      const preview = await historianImportService.previewFile(parsed.data.file_path, {
        automaticMapping: { processCode: parsed.data.process_code },
      });
      const automatic = preview.automaticMapping;
      const plan = automatic?.plan ?? null;
      if (!plan) {
        return ipcErr(
          'SOURCE_PROFILE_FINGERPRINT_NOT_APPLICABLE',
          automatic?.blockReason || '本次文件未能生成映射决策，无法认领表头。',
        );
      }
      if (plan.source_profile) {
        return ipcErr(
          'SOURCE_PROFILE_FINGERPRINT_NOT_APPLICABLE',
          '本次文件已能唯一匹配到来源档案，无需认领表头。',
        );
      }
      const candidate = plan.source_profile_candidates.find(
        item => item.profile_id === parsed.data.profile_id && item.version === parsed.data.version,
      );
      if (!candidate) {
        return ipcErr(
          'SOURCE_PROFILE_FINGERPRINT_NOT_APPLICABLE',
          '该来源档案不在本次文件的候选范围内，不能认领这份表头。',
        );
      }
      return ipcOk(service().bindHeaderFingerprint({
        profile_id: parsed.data.profile_id,
        version: parsed.data.version,
        header_fingerprint_sha256: plan.header_fingerprint_sha256,
      }, actor(ctx)));
    } catch (error) {
      return sourceError(error, 'SOURCE_PROFILE_FINGERPRINT_BIND_FAILED');
    }
  });

  ipcMain.handle('sourceProfile:listLegacyExactMappings', (_event) => {
    const parsed = parseIpcInput(z.undefined(), undefined);
    if (!parsed.ok) return parsed.result;
    try {
      ctx.requireAdmin();
      return ipcOk(service().listLegacyExactMappings());
    } catch (error) {
      return sourceError(error, 'SOURCE_PROFILE_LEGACY_LIST_FAILED');
    }
  });

  ipcMain.handle('fieldMapping:publishRevision', (_event, raw: unknown, capabilityToken?: string) => {
    // ABI-only: a legacy confirmation token never authorizes a retired write route.
    void capabilityToken;
    const legacy = parseIpcInput(GovernedPublishSourceMappingRevisionSchema, raw);
    return legacy.ok ? ipcErr('R59_APPROVAL_REQUIRED', '请先预览并提交映射变更提议；原入口不能直接生效。') : legacy.result;
  });

  ipcMain.handle('fieldMapping:resolveExact', (_event, raw: unknown) => {
    const parsed = parseIpcInput(ResolveExactMappingsSchema, raw);
    if (!parsed.ok) return parsed.result;
    try {
      ctx.requireAuth();
      return ipcOk(service().resolveExactMappings(parsed.data));
    } catch (error) {
      return sourceError(error, 'SOURCE_MAPPING_RESOLVE_FAILED');
    }
  });

  // V6.9 I3c：读取、候选和提交都以服务端回执范围为准；渲染层不提供工艺或换算公式。
  const ReceiptRefSchema = z.object({ batch_id: z.number().int().positive() }).strict();
  const ColumnRefSchema = ReceiptRefSchema.extend({ raw_tag: z.string().trim().min(1).max(256) }).strict();
  const JobRefSchema = z.object({ job_id: z.guid() }).strict();
  const authorizeReceipt = (batchId: number) => {
    ctx.requireAuth();
    const scope = receiptMappingScope(getDatabase(), batchId);
    productionBatchAccessService.assertImportBatch(ctx.currentUser(), batchId);
    productionBatchAccessService.assertProcessScope(ctx.currentUser(), scope.process_code);
    return scope;
  };
  const authorizeJob = (jobId: string) => {
    ctx.requireAuth();
    const db = getDatabase(), job = getRebindJob(db, jobId);
    if (!job) throw new Error('数据更新作业不存在');
    const profile = db.prepare('SELECT process_code FROM source_profiles WHERE profile_id=? AND version=?').get(job.profile_id, job.profile_version) as { process_code: string } | undefined;
    if (!profile) throw new Error('来源档案不存在');
    productionBatchAccessService.assertProcessScope(ctx.currentUser(), profile.process_code);
    for (const batchId of job.receipts) if (db.prepare('SELECT 1 FROM historian_import_batches WHERE batch_id=?').get(batchId)) productionBatchAccessService.assertImportBatch(ctx.currentUser(), batchId);
    return job;
  };
  ipcMain.handle('sourceProfile:receiptColumnMappings', (_event, raw: unknown) => {
    const parsed = parseIpcInput(ReceiptRefSchema, raw);
    if (!parsed.ok) return parsed.result;
    try { authorizeReceipt(parsed.data.batch_id); return ipcOk(receiptColumnMappings(getDatabase(), parsed.data.batch_id)); }
    catch (error) { return sourceError(error, 'RECEIPT_MAPPING_READ_FAILED'); }
  });
  ipcMain.handle('sourceProfile:receiptColumnCandidates', (_event, raw: unknown) => {
    const parsed = parseIpcInput(ColumnRefSchema, raw);
    if (!parsed.ok) return parsed.result;
    try { authorizeReceipt(parsed.data.batch_id); return ipcOk(receiptColumnCandidates(getDatabase(), parsed.data.batch_id, parsed.data.raw_tag)); }
    catch (error) { return sourceError(error, 'RECEIPT_MAPPING_CANDIDATES_FAILED'); }
  });
  ipcMain.handle('sourceProfile:changeColumnMapping', (_event, raw: unknown, capabilityToken?: string) => {
    // ABI-only: a legacy confirmation token never authorizes a retired write route.
    void capabilityToken;
    const legacy = parseIpcInput(ChangeColumnMappingSchema, raw);
    return legacy.ok ? ipcErr('R59_APPROVAL_REQUIRED', '请先预览并提交映射变更提议；原入口不能直接生效。') : legacy.result;
  });

  ipcMain.handle('sourceProfile:rebindJob', (_event, raw: unknown) => {
    const parsed = parseIpcInput(JobRefSchema, raw);
    if (!parsed.ok) return parsed.result;
    try {
      authorizeJob(parsed.data.job_id);
      const details = rebindJobDetails(getDatabase(), parsed.data.job_id);
      details.affected_tasks = details.affected_tasks.filter(task => {
        try { ctx.assertEntityAccess('task', task.id, 'read'); return true; } catch { return false; }
      });
      return ipcOk(details);
    }
    catch (error) { return sourceError(error, 'RECEIPT_MAPPING_JOB_FAILED'); }
  });
  ipcMain.handle('sourceProfile:retryRebindJob', (_event, raw: unknown, capabilityToken?: string) => {
    const parsed = parseIpcInput(JobRefSchema, raw);
    if (!parsed.ok) return parsed.result;
    try {
      const job = authorizeJob(parsed.data.job_id);
      capabilityManager.verify(capabilityToken || '', 'historian.import', { reusable: true });
      if (job.status !== 'FAILED') throw new Error('只有失败的数据更新作业可以重试');
      const db = getDatabase();
      const profile = db.prepare('SELECT current_mapping_revision r FROM source_profiles WHERE profile_id=? AND version=?').get(job.profile_id, job.profile_version) as { r: number };
      const retry = db.transaction(() => enqueueRebindJob(db, { profileId: job.profile_id, profileVersion: job.profile_version,
        fromRevision: job.from_revision, toRevision: profile.r, reason: job.reason, actorName: actor(ctx).operatorName }))();
      kickRebindJobs();
      return ipcOk({ job_id: retry });
    } catch (error) { return sourceError(error, 'RECEIPT_MAPPING_RETRY_FAILED'); }
  });

  // ── V6.9 I2 / R30：工厂位号表（点表）导入 ─────────────────────────────────────
  const TagListPreviewSchema = z.object({
    file_path: z.string().trim().min(1).max(4096),
    process_code: z.string().trim().min(1).max(128),
  }).strict();
  const TagListPublishSchema = TagListPreviewSchema.extend({
    choices: z.array(z.object({
      row: z.number().int().min(1).max(1_000_000),
      field_code: z.string().trim().min(1).max(128).optional(),
      skip: z.boolean().optional(),
    }).strict()).max(20_000),
  }).strict();
  const TagListCommitDraftSchema = TagListPreviewSchema.extend({
    process_name: z.string().trim().max(200).nullable().optional(),
    selected_rows: z.array(z.number().int().min(1).max(1_000_000)).max(20_000).optional(),
    publish_tag_mappings: z.boolean().optional(),
  }).strict();
  const tagListService = () => {
    const database = getDatabase();
    const revisionRepository = new MappingRevisionRepository(database);
    const writeAudit = (event: { actionCode: string; targetType: string; targetId: string; actor: { operatorName: string }; detail: unknown }): void => {
      auditRepository.writeAuditLog({
        action_code: event.actionCode,
        action_target_type: event.targetType,
        action_target_uuid: event.targetId,
        operator_name: event.actor.operatorName,
        detail_json: JSON.stringify(event.detail),
      });
    };
    return new TagListService(
      database,
      new SourceProfileService(database, { write: writeAudit as (event: SourceProfileAuditEvent) => void }, revisionRepository),
      new MappingRevisionService(revisionRepository, { write: writeAudit as (event: MappingRevisionAuditEvent) => void }),
    );
  };
  const tagListError = (error: unknown, fallback: string) =>
    error instanceof TagListError ? ipcErr(error.errorCode, error.message) : sourceError(error, fallback);

  ipcMain.handle('tagList:pickFile', async (_event, input?: unknown) => {
    const parsed = parseIpcInput(z.undefined(), input);
    if (!parsed.ok) return parsed.result;
    try { ctx.requireAdmin(); } catch (error) { return ipcErr('UNAUTHORIZED', (error as Error).message); }
    const result = await dialog.showOpenDialog({
      title: '选择工厂位号表（DCS 点表 / 仪表索引）',
      filters: [{ name: '位号表 (Excel / CSV)', extensions: supportedExtensions().map(ext => ext.replace(/^\./, '')) }],
      properties: ['openFile'],
    });
    if (result.canceled || result.filePaths.length === 0) return ipcOk(null);
    return ipcOk(result.filePaths[0]);
  });

  ipcMain.handle('tagList:preview', async (_event, raw: unknown) => {
    const parsed = parseIpcInput(TagListPreviewSchema, raw);
    if (!parsed.ok) return parsed.result;
    try {
      ctx.requireAdmin();
      ctx.assertSafeFilePath(parsed.data.file_path);
      productionBatchAccessService.assertProcessScope(ctx.currentUser(), parsed.data.process_code);
      return ipcOk(await tagListService().preview(parsed.data.file_path, parsed.data.process_code));
    } catch (error) {
      return tagListError(error, 'TAG_LIST_PREVIEW_FAILED');
    }
  });

  ipcMain.handle('tagList:publish', async (_event, raw: unknown, capabilityToken?: string) => {
    const parsed = parseIpcInput(TagListPublishSchema, raw);
    if (!parsed.ok) return parsed.result;
    const auth = requireAdminWrite(ctx, capabilityToken);
    if (auth) return auth;
    try {
      ctx.assertSafeFilePath(parsed.data.file_path);
      productionBatchAccessService.assertProcessScope(ctx.currentUser(), parsed.data.process_code);
      return ipcOk(await tagListService().publish(parsed.data, actor(ctx)));
    } catch (error) {
      return tagListError(error, 'TAG_LIST_PUBLISH_FAILED');
    }
  });

  // B2-2（OPT-13）：目标工艺尚无字段字典时，从点表生成字典草稿结构化预览（不写库）
  ipcMain.handle('tagList:previewDraft', async (_event, raw: unknown) => {
    const parsed = parseIpcInput(TagListPreviewSchema, raw);
    if (!parsed.ok) return parsed.result;
    try {
      ctx.requireAdmin();
      ctx.assertSafeFilePath(parsed.data.file_path);
      const existsProcess = getDatabase().prepare('SELECT 1 FROM process_defs WHERE process_code = ?').get(parsed.data.process_code);
      if (existsProcess) {
        productionBatchAccessService.assertProcessScope(ctx.currentUser(), parsed.data.process_code);
      }
      return ipcOk(await tagListService().previewDictionaryDraft(parsed.data.file_path, parsed.data.process_code));
    } catch (error) {
      return tagListError(error, 'TAG_LIST_DRAFT_PREVIEW_FAILED');
    }
  });

  // B2-2（OPT-13）：人工确认预览后落库字典草稿（默认「本机草稿 · 待分类」，无流程拓扑绝不生成有向边）
  ipcMain.handle('tagList:commitDraft', async (_event, raw: unknown, capabilityToken?: string) => {
    const parsed = parseIpcInput(TagListCommitDraftSchema, raw);
    if (!parsed.ok) return parsed.result;
    const auth = requireAdminWrite(ctx, capabilityToken);
    if (auth) return auth;
    try {
      ctx.assertSafeFilePath(parsed.data.file_path);
      const existsProcess = getDatabase().prepare('SELECT 1 FROM process_defs WHERE process_code = ?').get(parsed.data.process_code);
      if (existsProcess) {
        productionBatchAccessService.assertProcessScope(ctx.currentUser(), parsed.data.process_code);
      }
      return ipcOk(await tagListService().commitDictionaryDraft(parsed.data, actor(ctx)));
    } catch (error) {
      return tagListError(error, 'TAG_LIST_DRAFT_COMMIT_FAILED');
    }
  });
}
