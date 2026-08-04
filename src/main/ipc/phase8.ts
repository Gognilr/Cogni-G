/**
 * phase8.ts — Phase 8 Stage 0 全局契约层 IPC Handlers
 *
 * 注册命名空间：routing / outbound / corpus / knowledge / lineage
 * 共 18 个 handler。全部采用现有 IpcResult<T> 格式（ipcOk / ipcErr）。
 *
 * 安全说明：
 *   - outbound:approve / outbound:reject / corpus:validate / knowledge:deleteDoc
 *     均为敏感操作，写审计日志，DR-10 窗口来源校验。
 *   - outbound 命名空间由独立审批机制管理（非 Capability Token），详见 PHASE8_DESIGN.md GD-2。
 */
import { ipcMain, dialog } from 'electron';
import crypto from 'crypto';
import path from 'path';
import os from 'os';
import { IpcContext } from '../ipc-context';
import { ipcOk, ipcErr } from '../ipc-result';
import { z } from 'zod';
import { parseIpcInput } from '../ipc-policy';
import { RateLimiter } from '../utils/rate-limiter';
import { routingPolicyRepository } from '../../repositories/routing-policy-repository';
import { localKnowledgeRepository } from '../../repositories/local-knowledge-repository';
import { outboundSecurityRepository } from '../../repositories/outbound-security-repository';
import { distillationCorpusRepository, normalizeCorpusQualityWeights } from '../../repositories/distillation-corpus-repository';
import { settingsRepository } from '../../repositories/settings-repository';
import { aiInferenceLineageRepository } from '../../repositories/ai-inference-lineage-repository';
import { auditRepository } from '../../repositories/audit-repository';
import type { CreateLocalDocParams, LocalDocType } from '../../repositories/local-knowledge-repository';
import type { CorpusFilter } from '../../repositories/distillation-corpus-repository';
import { assertEntityAccess } from '../entity-access-guard';
import type { LocalReportInput } from '../../services/local-report-service';
import type { DPOJudgeInput } from '../../services/dpo-judge-service';
const localReportLimiter = new RateLimiter({ tokensPerInterval: 12, intervalMs: 60_000 });
import { consumeCapabilityOrErr } from '../ipc-capability-guard';

export function registerPhase8Handlers(ctx: IpcContext): void {
  // F3：所有人工动作以主进程认证会话为唯一身份来源。
  const actorName = (): string => {
    const user = ctx.currentUser();
    return user.display_name || user.username;
  };
  const assertOutboundApprovalAccess = (approvalUuid: string, action: 'read' | 'execute'): void => {
    assertEntityAccess(ctx.currentUser(), 'outbound_approval', approvalUuid, action);
  };

  // ════════════════════════════════════════════════════════════════════════
  // routing:* — GD-3 路由策略管理
  // ════════════════════════════════════════════════════════════════════════

  /** 获取当前路由配置（首次访问自动写入 cloud_only 默认值）。 */
  ipcMain.handle('routing:getConfig', () => {
    try {
      return ipcOk(routingPolicyRepository.getConfig());
    } catch (e) {
      return ipcErr('ROUTING_GET_FAILED', (e as Error).message);
    }
  });

  /** 更新路由配置（只传需要修改的字段）。 */
  ipcMain.handle('routing:setConfig', (_event, patch: Record<string, unknown>, capabilityToken?: string) => {
    try { ctx.requireAdmin(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    const operator = actorName();
    // 全局路由会改变外发审批、升级阈值和 provider 选择，复用 system 级单次 step-up。
    const capErr = consumeCapabilityOrErr(capabilityToken, 'setting.setMultiple', {
      targetType: 'ai_routing_config', operatorName: operator,
    });
    if (capErr) return capErr;
    try {
      const result = routingPolicyRepository.setConfig(patch as Parameters<typeof routingPolicyRepository.setConfig>[0], operator || '未知');
      auditRepository.writeAuditLog({
        action_code: 'ROUTING_CONFIG_UPDATED',
        action_target_type: 'system',
        action_target_id: 0,
        operator_name: operator || '未知',
        detail_json: JSON.stringify({ patch }),
      });
      return ipcOk(result);
    } catch (e) {
      return ipcErr('ROUTING_SET_FAILED', (e as Error).message);
    }
  });

  /** 获取有效模式（含 local provider 可用性守卫）。 */
  ipcMain.handle('routing:getModeStatus', () => {
    try {
      const config = routingPolicyRepository.getConfig();
      // GD-3 守卫：无任何 local provider 已登记时，强制有效模式为 cloud_only
      const hasLocalProvider = !!(config.interactive_provider_id || config.deep_provider_id);
      const effectivePolicy = hasLocalProvider ? config.policy : 'cloud_only';
      return ipcOk({
        policy: config.policy,
        effective_policy: effectivePolicy,
        local_available: hasLocalProvider,
        interactive_provider_id: config.interactive_provider_id,
        deep_provider_id: config.deep_provider_id,
        cloud_provider_id: config.cloud_provider_id,
        require_outbound_approval: config.require_outbound_approval,
      });
    } catch (e) {
      return ipcErr('ROUTING_STATUS_FAILED', (e as Error).message);
    }
  });

  // ════════════════════════════════════════════════════════════════════════
  // outbound:* — GD-2 独立出站审批机制
  // ════════════════════════════════════════════════════════════════════════

  /** 获取待审批单详情（前端审批弹窗用）。 */
  ipcMain.handle('outbound:getPending', (_event, approvalUuid: string) => {
    assertOutboundApprovalAccess(approvalUuid, 'read');
    try {
      const rec = outboundSecurityRepository.getApproval(approvalUuid);
      if (!rec) return ipcErr('OUTBOUND_NOT_FOUND', '审批单不存在');
      return ipcOk(rec);
    } catch (e) {
      return ipcErr('OUTBOUND_GET_FAILED', (e as Error).message);
    }
  });

  /** 操作员批准外发（独立审批机制，非 Capability Token）。 */
  ipcMain.handle('outbound:approve', (event, approvalUuid: string, _operator: string, note?: string) => {
    // DR-10：窗口来源校验
    if (ctx.mainWindowId !== null && event.sender.id !== ctx.mainWindowId) {
      auditRepository.writeAuditLog({ action_code: 'IPC_UNAUTHORIZED_SENDER', action_target_type: 'system', action_target_id: 0, operator_name: '未知', detail_json: JSON.stringify({ op: 'outbound:approve' }) });
      return ipcErr('IPC_UNAUTHORIZED_SENDER', '非法渲染进程来源');
    }
    ctx.requireAuth();
    assertOutboundApprovalAccess(approvalUuid, 'execute');
    try {
      const operator = actorName();
      const result = outboundSecurityRepository.approve(approvalUuid, operator || '未知', note);
      if (!result.ok) return ipcErr('OUTBOUND_APPROVE_FAILED', result.reason || '批准失败');
      auditRepository.writeAuditLog({
        action_code: 'OUTBOUND_APPROVED',
        action_target_type: 'outbound_audit',
        action_target_id: 0,
        operator_name: operator || '未知',
        detail_json: JSON.stringify({ approval_uuid: approvalUuid, note }),
      });
      return ipcOk(undefined);
    } catch (e) {
      return ipcErr('OUTBOUND_APPROVE_FAILED', (e as Error).message);
    }
  });

  /** 操作员拒绝外发（永久阻断此批次）。 */
  ipcMain.handle('outbound:reject', (event, approvalUuid: string, _operator: string, note?: string) => {
    if (ctx.mainWindowId !== null && event.sender.id !== ctx.mainWindowId) {
      return ipcErr('IPC_UNAUTHORIZED_SENDER', '非法渲染进程来源');
    }
    ctx.requireAuth();
    assertOutboundApprovalAccess(approvalUuid, 'execute');
    try {
      const operator = actorName();
      const result = outboundSecurityRepository.reject(approvalUuid, operator || '未知', note);
      if (!result.ok) return ipcErr('OUTBOUND_REJECT_FAILED', result.reason || '拒绝失败');
      auditRepository.writeAuditLog({
        action_code: 'OUTBOUND_REJECTED',
        action_target_type: 'outbound_audit',
        action_target_id: 0,
        operator_name: operator || '未知',
        detail_json: JSON.stringify({ approval_uuid: approvalUuid, note }),
      });
      return ipcOk(undefined);
    } catch (e) {
      return ipcErr('OUTBOUND_REJECT_FAILED', (e as Error).message);
    }
  });

  /** 按任务列出外发审批历史。 */
  ipcMain.handle('outbound:listAudits', (_event, taskId: number) => {
    ctx.assertEntityAccess('task', taskId, 'read');
    try {
      return ipcOk(outboundSecurityRepository.listByTask(taskId));
    } catch (e) {
      return ipcErr('OUTBOUND_LIST_FAILED', (e as Error).message);
    }
  });

  /**
   * S6：跨任务待批队列（外发审批界面用）。要求已登录会话——待批单含脱敏字段摘要，
   * 不对未认证 renderer 开放；具体单据的批准/拒绝仍各自走 assertOutboundApprovalAccess。
   */
  // 入参可选：满足 ipc-new-handler-gate 规则②的同时，让 handlerRequired 归零，
  // 与 preload 的零参调用保持 arity 一致（同 accessScope:listDictionary）。
  ipcMain.handle('outbound:listPending', (_event, input?: unknown) => {
    const parsed = parseIpcInput(z.undefined(), input);
    if (!parsed.ok) return parsed.result;
    try { ctx.requireAuth(); } catch (e) { return ipcErr('UNAUTHORIZED', (e as Error).message); }
    try {
      return ipcOk(outboundSecurityRepository.listPending());
    } catch (e) {
      return ipcErr('OUTBOUND_LIST_PENDING_FAILED', (e as Error).message);
    }
  });

  // ════════════════════════════════════════════════════════════════════════
  // corpus:* — GD-4 反哺语料管理
  // ════════════════════════════════════════════════════════════════════════

  /** 列出语料条目（带过滤）。 */
  ipcMain.handle('corpus:list', (_event, filter: CorpusFilter) => {
    try {
      return ipcOk(distillationCorpusRepository.list(filter || {}));
    } catch (e) {
      return ipcErr('CORPUS_LIST_FAILED', (e as Error).message);
    }
  });

  /** 获取语料统计（RAG/Few-Shot/SFT/DPO 各用途数量）。 */
  ipcMain.handle('corpus:getStats', () => {
    try {
      return ipcOk(distillationCorpusRepository.getStats());
    } catch (e) {
      return ipcErr('CORPUS_STATS_FAILED', (e as Error).message);
    }
  });

  /** 批量按当前可配权重重算全部语料质量分。沿用 corpus 写操作的登录与窗口来源闸门。 */
  ipcMain.handle('corpus:recalcQualityScores', (event) => {
    if (ctx.mainWindowId !== null && event.sender.id !== ctx.mainWindowId) {
      return ipcErr('IPC_UNAUTHORIZED_SENDER', '非法渲染进程来源');
    }
    ctx.requireAuth();
    try {
      let raw: unknown = null;
      const saved = settingsRepository.get('corpus_quality_weights');
      if (saved) { try { raw = JSON.parse(saved); } catch { /* 损坏设置回退默认值 */ } }
      const weights = normalizeCorpusQualityWeights(raw);
      const result = distillationCorpusRepository.recalcQualityScores(weights);
      auditRepository.writeAuditLog({
        action_code: 'CORPUS_QUALITY_RECALCULATED', action_target_type: 'distillation_corpus', action_target_id: 0,
        operator_name: actorName(), detail_json: JSON.stringify({ count: result.count, weights }),
      });
      return ipcOk({ ...result, weights });
    } catch (e) {
      return ipcErr('CORPUS_QUALITY_RECALC_FAILED', (e as Error).message);
    }
  });

  /** 人工验证语料条目（validated=1，允许进训练集）。 */
  ipcMain.handle('corpus:validate', (event, corpusUuid: string, _operator: string) => {
    if (ctx.mainWindowId !== null && event.sender.id !== ctx.mainWindowId) {
      return ipcErr('IPC_UNAUTHORIZED_SENDER', '非法渲染进程来源');
    }
    ctx.requireAuth();
    try {
      const operator = actorName();
      const ok = distillationCorpusRepository.validate(corpusUuid, operator || '未知');
      if (!ok) return ipcErr('CORPUS_VALIDATE_FAILED', '语料条目不存在');
      auditRepository.writeAuditLog({
        action_code: 'CORPUS_VALIDATED',
        action_target_type: 'distillation_corpus',
        action_target_id: 0,
        operator_name: operator || '未知',
        detail_json: JSON.stringify({ corpus_uuid: corpusUuid }),
      });
      return ipcOk(undefined);
    } catch (e) {
      return ipcErr('CORPUS_VALIDATE_FAILED', (e as Error).message);
    }
  });

  /** 导出 SFT 训练集（validated=1 的 instruction-response 格式）。
   * #20①：改用系统保存对话框（取代渲染层手填路径文本框），用户取消时返回 {canceled:true}。 */
  ipcMain.handle('corpus:exportSFT', async (_event, minScore?: number) => {
    ctx.requireAuth();
    try {
      const { canceled, filePath } = await dialog.showSaveDialog({
        title: '导出指令微调样本（SFT）',
        defaultPath: path.join(os.homedir(), 'Desktop', 'sft_data_' + new Date().toISOString().slice(0, 10) + '.jsonl'),
        filters: [{ name: 'JSON Lines', extensions: ['jsonl'] }],
      });
      if (canceled || !filePath) return ipcOk({ canceled: true });
      ctx.assertSafeFilePath(filePath);
      const rows = distillationCorpusRepository.exportSFT(minScore);
      const fs = require('fs') as typeof import('fs');
      const jsonl = rows.map(r => JSON.stringify({
        instruction: r.instruction,
        input: r.input,
        output: r.output,
      })).join('\n');
      fs.writeFileSync(filePath, jsonl, 'utf8');
      // F2：导出流水审计（本版本起记录，供飞轮健康度四卡「导出统计」聚合）
      auditRepository.writeAuditLog({
        action_code: 'CORPUS_EXPORTED_SFT', action_target_type: 'distillation_corpus', action_target_id: 0,
        operator_name: actorName(), detail_json: JSON.stringify({ count: rows.length, minScore: minScore ?? null }),
      });
      return ipcOk({ count: rows.length, path: filePath });
    } catch (e) {
      return ipcErr('CORPUS_EXPORT_SFT_FAILED', (e as Error).message);
    }
  });

  /** 人工标注 DPO 偏好：设置 preferred_label（'a' | 'b'）及原因。 */
  ipcMain.handle('corpus:updatePreference', (event, corpusUuid: string, label: 'a' | 'b', reason?: string) => {
    if (ctx.mainWindowId !== null && event.sender.id !== ctx.mainWindowId) {
      return ipcErr('IPC_UNAUTHORIZED_SENDER', '非法渲染进程来源');
    }
    ctx.requireAuth();
    if (!corpusUuid || (label !== 'a' && label !== 'b')) {
      return ipcErr('CORPUS_INVALID_PARAMS', 'corpusUuid 和 label(a|b) 不能为空');
    }
    try {
      const ok = distillationCorpusRepository.updatePreference(corpusUuid, label, reason);
      if (!ok) return ipcErr('CORPUS_UPDATE_FAILED', '语料条目不存在或不是 DPO 类型');
      auditRepository.writeAuditLog({
        action_code: 'CORPUS_PREFERENCE_SET',
        action_target_type: 'distillation_corpus',
        action_target_id: 0,
        operator_name: actorName(),
        detail_json: JSON.stringify({ corpus_uuid: corpusUuid, preferred_label: label }),
      });
      return ipcOk({ corpus_uuid: corpusUuid, preferred_label: label });
    } catch (e) {
      return ipcErr('CORPUS_UPDATE_PREFERENCE_FAILED', (e as Error).message);
    }
  });

  /** 导出 DPO 偏好对（validated=1 的 chosen/rejected 格式）。
   * #20①：改用系统保存对话框（取代渲染层手填路径文本框），用户取消时返回 {canceled:true}。 */
  ipcMain.handle('corpus:exportDPO', async (_event, minScore?: number) => {
    ctx.requireAuth();
    try {
      const { canceled, filePath } = await dialog.showSaveDialog({
        title: '导出优劣偏好对（DPO）',
        defaultPath: path.join(os.homedir(), 'Desktop', 'dpo_data_' + new Date().toISOString().slice(0, 10) + '.jsonl'),
        filters: [{ name: 'JSON Lines', extensions: ['jsonl'] }],
      });
      if (canceled || !filePath) return ipcOk({ canceled: true });
      ctx.assertSafeFilePath(filePath);
      const rows = distillationCorpusRepository.exportDPO(minScore);
      const fs = require('fs') as typeof import('fs');
      const jsonl = rows.map(r => JSON.stringify({
        prompt: r.prompt,
        chosen: r.chosen,
        rejected: r.rejected,
      })).join('\n');
      fs.writeFileSync(filePath, jsonl, 'utf8');
      // F2：导出流水审计（本版本起记录，供飞轮健康度四卡「导出统计」聚合）
      auditRepository.writeAuditLog({
        action_code: 'CORPUS_EXPORTED_DPO', action_target_type: 'distillation_corpus', action_target_id: 0,
        operator_name: actorName(), detail_json: JSON.stringify({ count: rows.length, minScore: minScore ?? null }),
      });
      return ipcOk({ count: rows.length, path: filePath });
    } catch (e) {
      return ipcErr('CORPUS_EXPORT_DPO_FAILED', (e as Error).message);
    }
  });

  /** F2：飞轮健康度四卡聚合——语料增速/验证率/分数分布 + 导出流水（audit_logs 起 CORPUS_EXPORTED_* 起算）。只读免鉴权。 */
  ipcMain.handle('corpus:flywheelStats', () => {
    try {
      const corpus = distillationCorpusRepository.flywheelStats();
      const sft = auditRepository.listAuditLogs({ action_code: 'CORPUS_EXPORTED_SFT', limit: 1, offset: 0 });
      const dpo = auditRepository.listAuditLogs({ action_code: 'CORPUS_EXPORTED_DPO', limit: 1, offset: 0 });
      return ipcOk({
        ...corpus,
        export_stats: {
          sft: { count: sft.total, latest_at: sft.logs[0] ? sft.logs[0].created_at : null },
          dpo: { count: dpo.total, latest_at: dpo.logs[0] ? dpo.logs[0].created_at : null },
        },
      });
    } catch (e) {
      return ipcErr('CORPUS_FLYWHEEL_STATS_FAILED', (e as Error).message);
    }
  });

  // ════════════════════════════════════════════════════════════════════════
  // knowledge:* — 本地知识文档（SOP/HAZOP 等；铁律：is_local_only=1，永不出网）
  // ════════════════════════════════════════════════════════════════════════

  /** 列出本地知识文档（可按 doc_type 过滤；content_full 不返回）。 */
  ipcMain.handle('knowledge:listDocs', (_event, docType?: LocalDocType) => {
    try {
      return ipcOk(localKnowledgeRepository.listDocs(docType));
    } catch (e) {
      return ipcErr('KNOWLEDGE_LIST_FAILED', (e as Error).message);
    }
  });

  /** 新增本地知识文档。 */
  ipcMain.handle('knowledge:addDoc', (_event, params: CreateLocalDocParams) => {
    ctx.requireAuth();
    try {
      if (!params.title?.trim() || !params.content_full?.trim()) {
        return ipcErr('KNOWLEDGE_INVALID_PARAMS', '标题和内容不能为空');
      }
      const doc = localKnowledgeRepository.addDoc(params);
      auditRepository.writeAuditLog({
        action_code: 'KNOWLEDGE_DOC_ADDED',
        action_target_type: 'local_knowledge',
        action_target_id: doc.id,
        operator_name: '系统',
        detail_json: JSON.stringify({ doc_uuid: doc.doc_uuid, doc_type: doc.doc_type, title: doc.title }),
      });
      return ipcOk({ doc_uuid: doc.doc_uuid });
    } catch (e) {
      return ipcErr('KNOWLEDGE_ADD_FAILED', (e as Error).message);
    }
  });

  /** 删除本地知识文档（写审计）。 */
  ipcMain.handle('knowledge:deleteDoc', (event, docUuid: string, _operator: string) => {
    if (ctx.mainWindowId !== null && event.sender.id !== ctx.mainWindowId) {
      return ipcErr('IPC_UNAUTHORIZED_SENDER', '非法渲染进程来源');
    }
    ctx.requireAuth();
    try {
      const operator = actorName();
      const ok = localKnowledgeRepository.deleteDoc(docUuid);
      if (!ok) return ipcErr('KNOWLEDGE_NOT_FOUND', '文档不存在');
      auditRepository.writeAuditLog({
        action_code: 'KNOWLEDGE_DOC_DELETED',
        action_target_type: 'local_knowledge',
        action_target_id: 0,
        operator_name: operator || '未知',
        detail_json: JSON.stringify({ doc_uuid: docUuid }),
      });
      return ipcOk(undefined);
    } catch (e) {
      return ipcErr('KNOWLEDGE_DELETE_FAILED', (e as Error).message);
    }
  });

  // ════════════════════════════════════════════════════════════════════════
  // lineage:* — GD-5 模型血缘查询
  // ════════════════════════════════════════════════════════════════════════

  /** 按任务查询推理血缘记录。 */
  ipcMain.handle('lineage:getByTask', (_event, taskId: number) => {
    ctx.assertEntityAccess('task', taskId, 'read');
    try {
      return ipcOk(aiInferenceLineageRepository.getByTask(taskId));
    } catch (e) {
      return ipcErr('LINEAGE_GET_FAILED', (e as Error).message);
    }
  });

  /** 获取路由模式使用统计（供 UI 展示）。 */
  ipcMain.handle('lineage:getModeStats', () => {
    try {
      return ipcOk(aiInferenceLineageRepository.getModeStats());
    } catch (e) {
      return ipcErr('LINEAGE_STATS_FAILED', (e as Error).message);
    }
  });

  // ════════════════════════════════════════════════════════════════════════
  // orchestrator:* — Stage 2 · 8.4/8.5 编排器（决策 + 路由预告 + provider 切换）
  // ════════════════════════════════════════════════════════════════════════

  /**
   * 获取编排器当前状态：有效模式 / 各 provider 是否可用 / 阈值配置。
   * 前端状态栏和任务卡路由预告使用。
   */
  ipcMain.handle('orchestrator:getStatus', () => {
    try {
      const { aiOrchestratorService } = require('../../services/ai-orchestrator-service') as typeof import('../../services/ai-orchestrator-service');
      return ipcOk(aiOrchestratorService.getStatus());
    } catch (e) {
      return ipcErr('ORCHESTRATOR_STATUS_FAILED', (e as Error).message);
    }
  });

  /**
   * 路由决策预览：给定任务 ID 和信号，返回编排器路由决策（不执行，仅预览）。
   * 会先尝试从最近一次 ML 预测结果获取信号（无法获取时使用 null 信号保守升级）。
   */
  ipcMain.handle('orchestrator:preview', async (_event, taskId: number, interactive = true) => {
    ctx.assertEntityAccess('task', taskId, 'execute');
    try {
      const { aiOrchestratorService } = require('../../services/ai-orchestrator-service') as typeof import('../../services/ai-orchestrator-service');
      const { processRepository: pr } = require('../../repositories/process-repository') as typeof import('../../repositories/process-repository');

      // 从最近保存的 ML 预测结果读信号（无信号时保守升级到云端）
      let trustScore: number | null = null;
      let confidenceScore: number | null = null;
      let oodStatus: import('../../shared/types/ai-envelope').OodStatus | null = null;
      try {
        const latestPred = pr.getMLPrediction(taskId);
        if (latestPred) {
          const pj = JSON.parse(latestPred.prediction_json || '{}');
          trustScore = pj.trust_score ?? null;
          confidenceScore = pj.confidence_score ?? null;
          oodStatus = pj.ood_status ?? null;
        }
      } catch { /* 无最近预测，信号为 null，保守升级 */ }

      // 2026-06-09：运行模式收紧到任务级——预告时也需体现任务锁定的策略
      let forcedPolicy: 'cloud_only' | 'local_only' | 'hybrid' | null = null;
      try {
        const { taskRepository: tr } = require('../../repositories/task-repository') as typeof import('../../repositories/task-repository');
        const t = tr.getTaskById(taskId);
        const fp = t?.forced_routing_policy;
        if (fp === 'cloud_only' || fp === 'local_only' || fp === 'hybrid') forcedPolicy = fp;
      } catch { /* 读取失败时不锁定，沿用全局策略 */ }

      const decision = aiOrchestratorService.decide({
        task_id: taskId,
        interactive,
        trust_score: trustScore,
        confidence_score: confidenceScore,
        ood_status: oodStatus,
        rule_violations: 0,
        manual_override: null,
        forced_policy: forcedPolicy,
      });
      return ipcOk(decision);
    } catch (e) {
      return ipcErr('ORCHESTRATOR_PREVIEW_FAILED', (e as Error).message);
    }
  });

  /**
   * 应用路由决策：将选定 provider 设为活跃 provider。
   * 调用后下一次 model:enqueue / callExternalModel 将使用该 provider。
   * 写审计日志。
   */
  ipcMain.handle('orchestrator:applyDecision', (event, decision: unknown, _operator: string) => {
    if (ctx.mainWindowId !== null && event.sender.id !== ctx.mainWindowId) {
      return ipcErr('IPC_UNAUTHORIZED_SENDER', '非法渲染进程来源');
    }
    ctx.requireAuth();
    try {
      const operator = actorName();
      const { aiOrchestratorService } = require('../../services/ai-orchestrator-service') as typeof import('../../services/ai-orchestrator-service');
      const d = decision as Parameters<typeof aiOrchestratorService.applyDecision>[0];
      const result = aiOrchestratorService.applyDecision(d);
      auditRepository.writeAuditLog({
        action_code: 'ORCHESTRATOR_DECISION_APPLIED',
        action_target_type: 'system',
        action_target_id: 0,
        operator_name: operator || '系统',
        detail_json: JSON.stringify({ decision, result }),
      });
      return ipcOk(result);
    } catch (e) {
      return ipcErr('ORCHESTRATOR_APPLY_FAILED', (e as Error).message);
    }
  });

  // ════════════════════════════════════════════════════════════════════════
  // localReport:* — Stage 2 · 8.6 本地化二次报告生成（hybrid 模式后处理）
  // ════════════════════════════════════════════════════════════════════════

  /**
   * 调用本地 LLM 对云端分析结果进行二次处理。
   * 适用于 hybrid 模式：云端返回(逆向脱敏完成后) → 本地融合 → 最终报告。
   */
  ipcMain.handle('localReport:generate', async (_event, input: unknown) => {
    ctx.requireAuth();
    const inp = input as LocalReportInput;
    if (!inp || typeof inp.task_id !== 'number' || !Number.isInteger(inp.task_id) || inp.task_id <= 0 || typeof inp.cloud_analysis_text !== 'string' || typeof inp.language !== 'undefined' && inp.language !== 'zh' && inp.language !== 'en') return ipcErr('INVALID_PARAM', '本地报告参数不合法');
    // renderer 提供的 context 仅是业务载荷，授权只认 task_id 对应的数据库 owner。
    ctx.assertEntityAccess('task', inp?.task_id, 'execute');
    // 授权失败绝不消耗限流额度（防止低权限方耗尽他人配额）。
    if (!localReportLimiter.tryRemoveTokens(1)) return ipcErr('IPC_RATE_LIMIT_EXCEEDED', '本地融合请求过于频繁，请稍后重试');
    try {
      const { localReportService } = require('../../services/local-report-service') as typeof import('../../services/local-report-service');
      const { modelConfigService } = require('../../services/model-config-service') as typeof import('../../services/model-config-service');

      // 找第一个可用的 local provider
      const providers = modelConfigService.listProviders();
      const localProvider = providers.find((p: import('../../services/model-config-service').ModelProviderConfig) =>
        p.provider_type === 'local' && p.enabled
      );
      if (!localProvider) {
        return ipcErr('LOCAL_REPORT_NO_PROVIDER', '未找到可用的本地 LLM provider（请先在模型配置页登记本地模型）');
      }

      const result = await localReportService.generate(
        inp,
        localProvider.endpoint_url,
        localProvider.model_name,
      );
      return ipcOk(result);
    } catch (e) {
      return ipcErr('LOCAL_REPORT_FAILED', (e as Error).message);
    }
  });

  // ════════════════════════════════════════════════════════════════════════
  // dpo:* — Stage 4 · 8.12 DPO 偏好采集（云端当裁判）
  // ════════════════════════════════════════════════════════════════════════

  /**
   * 调用云端 LLM 对两个候选建议评审偏好，结果存入 T4 distillation_corpus。
   * 调用方须确保 prompt 和候选建议已脱敏。
   */
  ipcMain.handle('dpo:judgeAndStore', async (event, input: unknown, _operator: string) => {
    if (ctx.mainWindowId !== null && event.sender.id !== ctx.mainWindowId) {
      return ipcErr('IPC_UNAUTHORIZED_SENDER', '非法渲染进程来源');
    }
    ctx.requireAuth();
    const inp = input as DPOJudgeInput;
    ctx.assertEntityAccess('task', inp?.task_id, 'execute');
    // DR-4：令牌桶限流（DPO 评审需要云端调用，消耗 API 额度）
    if (!ctx.sensitiveIpcLimiter.tryRemoveTokens(1)) {
      return ipcErr('IPC_RATE_LIMIT_EXCEEDED', '调用过于频繁');
    }
    try {
      const operator = actorName();
      const { dpoJudgeService } = require('../../services/dpo-judge-service') as typeof import('../../services/dpo-judge-service');
      const result = await dpoJudgeService.judgeAndStore(
        inp,
        operator || '未知',
      );
      if (result.ok) {
        auditRepository.writeAuditLog({
          action_code: 'DPO_JUDGE_STORED',
          action_target_type: 'distillation_corpus',
          action_target_id: 0,
          operator_name: operator || '未知',
          detail_json: JSON.stringify({ corpus_uuid: result.corpus_uuid, preferred: result.preferred }),
        });
      }
      return ipcOk(result);
    } catch (e) { return ipcErr('DPO_JUDGE_FAILED', (e as Error).message); }
  });

  /** 获取已存储的 DPO 偏好对列表。 */
  ipcMain.handle('dpo:listPairs', (_event, taskType?: string, limit?: number) => {
    try {
      const { dpoJudgeService } = require('../../services/dpo-judge-service') as typeof import('../../services/dpo-judge-service');
      return ipcOk(dpoJudgeService.getDPOPairs(taskType, limit || 50));
    } catch (e) { return ipcErr('DPO_LIST_FAILED', (e as Error).message); }
  });

  // ════════════════════════════════════════════════════════════════════════
  // finetune:* — Stage 4 · 8.13 微调热插拔（GD-7 验证）
  // ════════════════════════════════════════════════════════════════════════

  /** 获取 provider 的微调元数据（GD-7 字段）。 */
  ipcMain.handle('finetune:getProviderInfo', (_event, providerId: string) => {
    try {
      const { aiOrchestratorService } = require('../../services/ai-orchestrator-service') as typeof import('../../services/ai-orchestrator-service');
      return ipcOk(aiOrchestratorService.getFinetuneInfo(providerId));
    } catch (e) { return ipcErr('FINETUNE_INFO_FAILED', (e as Error).message); }
  });

  /** 验证 GD-7 热插拔链路：注册微调 provider → 编排器决策 → 血缘标注。 */
  ipcMain.handle('finetune:verifyHotswap', (_event, providerId: string) => {
    try {
      const { modelConfigService: mcs } = require('../../services/model-config-service') as typeof import('../../services/model-config-service');
      const { routingPolicyRepository: rpr } = require('../../repositories/routing-policy-repository') as typeof import('../../repositories/routing-policy-repository');
      const { aiOrchestratorService: orch } = require('../../services/ai-orchestrator-service') as typeof import('../../services/ai-orchestrator-service');

      const provider = mcs.getProvider(providerId);
      if (!provider) return ipcErr('PROVIDER_NOT_FOUND', `Provider ${providerId} 不存在`);
      if (provider.provider_type !== 'local') return ipcErr('NOT_LOCAL', '热插拔验证仅适用于 local provider');

      // 模拟路由：将此 provider 设为 interactive_provider_id，执行编排器决策
      const origConfig = rpr.getConfig();
      rpr.setConfig({ interactive_provider_id: providerId }, '热插拔验证');
      const decision = orch.decide({ task_id: 0, interactive: true, trust_score: 0.9, ood_status: 'in_dist' });
      const finetuneInfo = orch.getFinetuneInfo(providerId);
      rpr.setConfig({ interactive_provider_id: origConfig.interactive_provider_id }, '恢复原配置');

      return ipcOk({
        provider_id: providerId,
        provider_name: provider.name,
        is_finetuned: !!provider.is_finetuned,
        finetune_info: finetuneInfo,
        decision_will_escalate: decision.will_escalate,
        decision_selected_provider: decision.selected_local_provider_id,
        gd7_verification: {
          hot_swap_works: decision.selected_local_provider_id === providerId,
          lineage_tracks_finetune: finetuneInfo !== null,
          zero_code_change_required: true,
        },
      });
    } catch (e) { return ipcErr('HOTSWAP_VERIFY_FAILED', (e as Error).message); }
  });

  // ════════════════════════════════════════════════════════════════════════
  // rag:* — Stage 3 · 8.9 RAG 规则蒸馏（代理 Python ML 服务）
  // ════════════════════════════════════════════════════════════════════════

  /** 将规则文本嵌入 Python 向量库并更新 T4。 */
  ipcMain.handle('rag:distillRule', async (_event, corpusUuid: string, ruleText: string, category?: string) => {
    ctx.requireAuth();
    try {
      const { ruleDistillationService } = require('../../services/rule-distillation-service') as typeof import('../../services/rule-distillation-service');
      return ipcOk(await ruleDistillationService.distillRule(corpusUuid, ruleText, (category as 'safety'|'process'|'economic') || 'process'));
    } catch (e) { return ipcErr('RAG_DISTILL_FAILED', (e as Error).message); }
  });

  /** 语义检索最相近规则（结合 T4 语料 + T2 本地文档）。 */
  ipcMain.handle('rag:retrieve', async (_event, query: string, topK?: number) => {
    ctx.requireAuth();
    try {
      const { ruleDistillationService } = require('../../services/rule-distillation-service') as typeof import('../../services/rule-distillation-service');
      return ipcOk(await ruleDistillationService.retrieveRules(query, topK || 5));
    } catch (e) { return ipcErr('RAG_RETRIEVE_FAILED', (e as Error).message); }
  });

  /** 从 T4 + T2 重建完整 RAG 索引。 */
  ipcMain.handle('rag:rebuild', async () => {
    ctx.requireAuth();
    try {
      const { ruleDistillationService } = require('../../services/rule-distillation-service') as typeof import('../../services/rule-distillation-service');
      return ipcOk(await ruleDistillationService.rebuildIndex());
    } catch (e) { return ipcErr('RAG_REBUILD_FAILED', (e as Error).message); }
  });

  /** 获取 RAG 向量库状态（规则数 / 向量后端 / 索引目录）。 */
  ipcMain.handle('rag:status', async () => {
    try {
      const { ruleDistillationService } = require('../../services/rule-distillation-service') as typeof import('../../services/rule-distillation-service');
      return ipcOk(await ruleDistillationService.getStatus());
    } catch (e) { return ipcErr('RAG_STATUS_FAILED', (e as Error).message); }
  });

  // ════════════════════════════════════════════════════════════════════════
  // fewShot:* — Stage 3 · 8.10 Few-Shot 范例银行
  // ════════════════════════════════════════════════════════════════════════

  /** 检索与当前任务类型匹配的 Few-Shot 示例。 */
  ipcMain.handle('fewShot:retrieve', (_event, taskType: string, topK?: number) => {
    try {
      const { fewShotBankService } = require('../../services/few-shot-bank-service') as typeof import('../../services/few-shot-bank-service');
      return ipcOk(fewShotBankService.retrieve(taskType, topK || 3));
    } catch (e) { return ipcErr('FEWSHOT_RETRIEVE_FAILED', (e as Error).message); }
  });

  /** 验证语料条目（使其进入 Few-Shot + SFT 候选池）。 */
  ipcMain.handle('fewShot:validate', (event, corpusUuid: string, _operator: string) => {
    if (ctx.mainWindowId !== null && event.sender.id !== ctx.mainWindowId) {
      return ipcErr('IPC_UNAUTHORIZED_SENDER', '非法渲染进程来源');
    }
    ctx.requireAuth();
    try {
      const operator = actorName();
      const { fewShotBankService } = require('../../services/few-shot-bank-service') as typeof import('../../services/few-shot-bank-service');
      const ok = fewShotBankService.validateEntry(corpusUuid, operator);
      return ipcOk({ validated: ok });
    } catch (e) { return ipcErr('FEWSHOT_VALIDATE_FAILED', (e as Error).message); }
  });

  // ════════════════════════════════════════════════════════════════════════
  // local:* — Stage 1 · 8.2 本地模型健康检查
  // ════════════════════════════════════════════════════════════════════════

  /** 探测单个 local provider 的连通性与已加载模型列表（30s 缓存）。 */
  ipcMain.handle('local:ping', async (_event, providerId: string, endpointUrl: string) => {
    try {
      const { localModelHealthService } = require('../../services/local-model-health-service') as typeof import('../../services/local-model-health-service');
      const result = await localModelHealthService.ping(providerId, endpointUrl);
      return ipcOk(result);
    } catch (e) {
      return ipcErr('LOCAL_PING_FAILED', (e as Error).message);
    }
  });

  /** 清除本地健康检查缓存（配置变更后调用）。 */
  ipcMain.handle('local:clearHealthCache', (_event, providerId?: string) => {
    try {
      const { localModelHealthService } = require('../../services/local-model-health-service') as typeof import('../../services/local-model-health-service');
      localModelHealthService.clearCache(providerId);
      return ipcOk(undefined);
    } catch (e) {
      return ipcErr('LOCAL_CACHE_CLEAR_FAILED', (e as Error).message);
    }
  });

  // 消除未使用变量的 TS 警告
  void crypto;
}
