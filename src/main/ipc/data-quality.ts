/**
 * V6.0 H2 数据质量域 IPC（dataQuality:* 命名空间）
 *
 * · dataQuality:dashboard        —— 只读看板聚合（H-04：完整率/异常点/失效仪表/缺失化验/批次等级分布）；
 * · dataQuality:admission        —— 只读训练准入判定（H-03：A 放行 / B 待批准 / C 禁正式 / D 全禁）；
 * · dataQuality:candidates       —— 只读训练候选清单（UI 下拉"选择不输入"，规则 #14②）；
 * · dataQuality:approveTraining  —— 高危写：admin（专家）+ 一次性 Capability Token
 *                                   （op=training.admission.approve）+ 审计哈希链留痕。
 *
 * 批准是"让 B 级数据进正式训练"的唯一放行口，故按高危写处理：身份=主进程会话（绝不取
 * 渲染层传的名字）、二次验证、理由必填、审计入链（QW1 仅追加链，事后不可篡改）。
 * 三个 channel 均按 ipc-new-handler-gate 要求：ipcOk/ipcErr 返回 + parseIpcInput 校验入参。
 */
import { ipcMain } from 'electron';
import { z } from 'zod';
import { IpcContext } from '../ipc-context';
import { ipcOk, ipcErr } from '../ipc-result';
import { parseIpcInput } from '../ipc-policy';
import { capabilityManager } from '../ipc-capabilities';
import { getDatabase } from '../database';
import {
  getQualityDashboard,
  evaluateTrainingAdmission,
  evaluateCandidateAdmission,
  approveTrainingCandidateWithAudit,
  listTrainingCandidates,
} from '../../services/training-admission-service';
import { listQualityEvents, resolveQualityEvents } from '../../services/data-quality-event-service';
import { auditRepository } from '../../repositories/audit-repository';

const DashboardSchema = z.object({
  processCode: z.string().trim().max(64).optional().nullable(),
  since: z.string().trim().max(40).optional().nullable(),
  limit: z.number().int().min(1).max(200).optional(),
}).optional().default({});

const AdmissionSchema = z.object({
  purpose: z.enum(['FORMAL', 'RESEARCH']),
  processCode: z.string().trim().max(64).optional().nullable(),
  candidateId: z.number().int().positive().optional().nullable(),
  entities: z.array(z.object({
    entityType: z.string().trim().min(1).max(64),
    entityId: z.string().trim().min(1).max(200),
  })).max(500).optional(),
});

const CandidatesSchema = z.object({
  processCode: z.string().trim().max(64).optional().nullable(),
  status: z.enum(['ready', 'consumed', 'rejected']).optional().nullable(),
  limit: z.number().int().min(1).max(200).optional(),
}).optional().default({});

const ApproveSchema = z.object({
  candidateId: z.number().int().positive(),
  note: z.string().trim().min(1).max(1000),
  capabilityToken: z.string().trim().min(1),
});

const ListEventsSchema = z.object({
  resolved: z.boolean().optional().nullable(),
  severities: z.array(z.string().trim().min(1).max(32)).max(10).optional().nullable(),
  limit: z.number().int().min(1).max(500).optional(),
  batchIds: z.array(z.string().trim().min(1).max(128)).max(500).optional(),
  processCode: z.string().trim().min(1).max(128).optional(),
}).optional().default({});

const ResolveEventsSchema = z.object({
  eventIds: z.array(z.string().trim().min(1).max(128)).min(1).max(500),
  note: z.string().trim().min(1).max(1000),
  capabilityToken: z.string().trim().min(1),
});

export function registerDataQualityHandlers(ctx: IpcContext): void {
  // 只读：数据质量看板聚合（H-04）。
  ipcMain.handle('dataQuality:dashboard', (_event, input?: unknown) => {
    const parsed = parseIpcInput(DashboardSchema, input ?? {}); if (!parsed.ok) return parsed.result;
    try { ctx.requireAuth(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    try {
      const opts = parsed.data ?? {};
      return ipcOk(getQualityDashboard(getDatabase(), {
        processCode: opts.processCode ?? null,
        since: opts.since ?? null,
        limit: opts.limit,
      }));
    } catch (e) {
      return ipcErr('QUALITY_DASHBOARD_FAILED', (e as Error).message);
    }
  });

  // 只读：训练准入判定（H-03）。给 candidateId 走候选口径（含批准留痕），否则按实体清单判定。
  ipcMain.handle('dataQuality:admission', (_event, input?: unknown) => {
    const parsed = parseIpcInput(AdmissionSchema, input); if (!parsed.ok) return parsed.result;
    try { ctx.requireAuth(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    try {
      const db = getDatabase();
      const { purpose, candidateId, entities, processCode } = parsed.data;
      const result = candidateId
        ? evaluateCandidateAdmission(db, candidateId, purpose)
        : evaluateTrainingAdmission(db, { purpose, processCode: processCode ?? null, entities: entities ?? [] });
      return ipcOk(result);
    } catch (e) {
      const err = e as Error & { errorCode?: string };
      return ipcErr(err.errorCode || 'TRAINING_ADMISSION_FAILED', err.message);
    }
  });

  // 只读：训练候选清单（UI 下拉用，"选择不输入"）。
  ipcMain.handle('dataQuality:candidates', (_event, input?: unknown) => {
    const parsed = parseIpcInput(CandidatesSchema, input ?? {}); if (!parsed.ok) return parsed.result;
    try { ctx.requireAuth(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    try {
      const opts = parsed.data ?? {};
      return ipcOk(listTrainingCandidates(getDatabase(), {
        processCode: opts.processCode ?? null,
        status: opts.status ?? 'ready',
        limit: opts.limit,
      }));
    } catch (e) {
      return ipcErr('TRAINING_CANDIDATES_FAILED', (e as Error).message);
    }
  });

  // 高危写：专家批准 B 级训练候选进正式训练（admin + 一次性 token + 审计入链）。
  ipcMain.handle('dataQuality:approveTraining', (_event, input?: unknown) => {
    const parsed = parseIpcInput(ApproveSchema, input); if (!parsed.ok) return parsed.result;
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    try { capabilityManager.consume(parsed.data.capabilityToken, 'training.admission.approve'); }
    catch (e) { return ipcErr('CAPABILITY_REQUIRED', (e as Error).message); }
    try {
      const actor = ctx.actor();
      const approved = approveTrainingCandidateWithAudit(getDatabase(), {
        candidateId: parsed.data.candidateId,
        approvedBy: actor.name,
        note: parsed.data.note,
      });
      return ipcOk(approved.result, approved.auditId);
    } catch (e) {
      const err = e as Error & { errorCode?: string };
      return ipcErr(err.errorCode || 'TRAINING_APPROVAL_FAILED', err.message);
    }
  });

  // R30 只读：按处理状态列出质量例外。处理入口必须先能看到"有哪些没处理"，
  // 否则又变成一个只能凭 id 盲写的接口。
  ipcMain.handle('dataQuality:listEvents', (_event, input?: unknown) => {
    const parsed = parseIpcInput(ListEventsSchema, input ?? {}); if (!parsed.ok) return parsed.result;
    try { ctx.requireAuth(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    try {
      const opts = parsed.data ?? {};
      return ipcOk(listQualityEvents(getDatabase(), {
        resolved: opts.resolved ?? undefined,
        severities: opts.severities ?? undefined,
        limit: opts.limit,
        batchIds: opts.batchIds,
        processCode: opts.processCode,
      }));
    } catch (e) {
      return ipcErr('QUALITY_EVENT_LIST_FAILED', (e as Error).message);
    }
  });

  /**
   * R30 高危写：处理质量例外（admin + 一次性 token + 审计留痕）。
   *
   * 三年语料里 99% 的例外挂在导入回执/字段序列上、没有生产批次绑定，批次卡那个
   * 入口够不着它们；这里是它们的处理入口。处理时刻由服务层取当前时刻，不接受调用方传入。
   */
  ipcMain.handle('dataQuality:resolveEvents', (_event, input?: unknown) => {
    const parsed = parseIpcInput(ResolveEventsSchema, input); if (!parsed.ok) return parsed.result;
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    try { capabilityManager.consume(parsed.data.capabilityToken, 'data.quality.event.resolve'); }
    catch (e) { return ipcErr('CAPABILITY_REQUIRED', (e as Error).message); }
    try {
      const db = getDatabase();
      const actor = ctx.actor();
      const outcome = db.transaction(() => {
        const result = resolveQualityEvents(db, {
          eventIds: parsed.data.eventIds,
          resolvedBy: actor.name,
        });
        auditRepository.writeAuditLog({
          action_code: 'DATA_QUALITY_EVENTS_RESOLVED',
          action_target_type: 'data_quality_event',
          action_target_uuid: parsed.data.eventIds[0],
          operator_name: actor.name,
          detail_json: JSON.stringify({
            event_ids: parsed.data.eventIds,
            resolved: result.resolved,
            already_resolved: result.alreadyResolved,
            resolved_at: result.resolved_at,
            note: parsed.data.note,
          }),
        });
        return result;
      })();
      return ipcOk(outcome);
    } catch (e) {
      const err = e as Error & { errorCode?: string };
      return ipcErr(err.errorCode || 'QUALITY_EVENT_RESOLVE_FAILED', err.message);
    }
  });
}
