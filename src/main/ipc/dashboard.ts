/**
 * 驾驶舱聚合 IPC（dashboard:* 命名空间）
 *
 * W3 §B：「能力解锁进度卡」后端。只读聚合——把分散在 ML 数据池 / 多张表里的
 * 门控阈值与当前计数汇总成一张 `CapabilityProgress[]`，供驾驶舱画进度卡。
 *
 * 单一事实来源：阈值逐条对齐代码出处（见各项注释），勿写死过期数字。
 * 优雅降级：ML 离线时，依赖样本数的能力项 current=null + mlBlocked=true，
 * 前端显示「ML 离线，进度暂不可用」而非报错。
 */
import { ipcMain } from 'electron';
import { IpcContext } from '../ipc-context';
import { ipcOk, ipcErr } from '../ipc-result';
import { getDatabase } from '../database';
import { distillationCorpusRepository } from '../../repositories/distillation-corpus-repository';
import { mlBridgeService } from '../../services/ml-bridge-service';
import { queryAttentionOutstanding, bulkAckAttention } from '../../services/attention-query-service';
import { CapabilityGateProgress, evaluateCapabilityGates } from '../../services/capability-gate-contract';
import { mlReadinessService } from '../../services/ml-readiness-service';
import { productionBatchAccessService } from '../../services/production-batch-access-service';
import { parseIpcInput } from '../ipc-policy';
import { isEconomicsEnabled } from '../../shared/economics-flag';
import { z } from 'zod';

/** B4：批量确认的入参契约。severity 只接受列表用的三档；taskId 为可选的「按任务确认」收窄。 */
const AttentionBulkAckSchema = z.object({
  severity: z.enum(['critical', 'high', 'medium']).optional().or(z.literal('')),
  showMuted: z.boolean().optional(),
  taskId: z.number().int().positive().optional(),
}).strict();

// B1 分析发现汇聚：一条「待办发现」的归一化形状（任务派生静态快照，非实时遥测）
export interface AttentionFinding {
  findingKey: string;                       // 稳定指纹 'rec:<id>'，作 ack 持久化主键
  severity: 'critical' | 'high' | 'medium'; // 物理拦截=critical / 自检·裁判存疑=high / 待决策=medium
  category: string;                         // 语义分类（physics_block / self_check / contradicted / pending）
  title: string;                            // 一句话标题（中文原文即 i18n key）
  detail: string;                           // 详情（目标/动作目标，已 escape 在前端）
  taskId: number;
  taskCode: string;
  taskName: string;
  gotoPage: string;                         // 一键前往来源页
  createdAt: string;
  ackState: 'open' | 'acknowledged' | 'muted' | 'claimed';
  ackUserName: string | null;
}

const ATTENTION_ACK_STATES = new Set(['open', 'acknowledged', 'muted', 'claimed']);

export interface CapabilityProgress {
  key: string;
  label: string;
  current: number | null;
  threshold: number;
  unlocked: boolean;
  unlockedDesc: string;        // 解锁后可做什么（一句话价值）
  gotoPage: string;            // 「去补数据」跳转页
  mlDependent: boolean;
  runnable: boolean;
  production_ready: boolean;
  metric: string;
  statisticalUnit: string;
  independenceRequirement: string;
  runnableThresholdSource: string;
  productionThresholdSource: string;
  blockers: string[];
  nextAction: string;
  degradation: string;
  contractVersion: string;
  evidence_snapshot_id: string | null;
  process_code: string;
  effective_sample_count: number;
  independent_batch_count: number;
  verified_labels_by_target: Record<string, number>;
  time_span_days: number;
  raw_material_domain_count: number;
  operating_domain_count: number;
  quality_blockers: Array<{ code: string; count: number }>;
  next_actions: Array<{ code: string; page: string; label: string }>;
}

export function registerDashboardHandlers(ctx: IpcContext): void {

  // V5.1 D1：四域场景一次性只读聚合。每个域独立降级，单表缺失或历史库不完整不拖垮首页。
  ipcMain.handle('dashboard:sceneSummary', () => {
    const db = getDatabase();
    const actor = ctx.currentUser();
    const adminScope = actor.role === 'admin' ? 1 : 0;
    const unavailable = (reason: string) => ({ available: false, reason });

    let economics: Record<string, unknown>;
    // 经济下线（默认关）时不再读经济表：渲染层早已不显示该场景，聚合也不该替下线模块取数
    if (!isEconomicsEnabled()) economics = { available: false, offline: true, reason: '经济模块已下线' };
    else try {
      const snapshot = db.prepare(`
        SELECT s.id, s.task_id, s.book_id, s.raw_cost, s.energy_cost,
               s.product_revenue, s.gross_margin, s.created_at,
               t.task_code, t.task_name
          FROM econ_calc_snapshots s
          JOIN analysis_tasks t ON t.id = s.task_id
         WHERE (? = 1 OR t.creator_user_id = ?)
      ORDER BY s.created_at DESC, s.id DESC LIMIT 1
      `).get(adminScope, actor.id) as Record<string, unknown> | undefined;
      const activeBook = db.prepare(
        'SELECT id, name FROM econ_price_books WHERE is_active = 1 ORDER BY updated_at DESC, id DESC LIMIT 1'
      ).get() as { id: number; name: string } | undefined;
      const missingBindings = (db.prepare(`
        SELECT COUNT(*) AS n FROM econ_items i
         WHERE NOT EXISTS (SELECT 1 FROM econ_field_links l WHERE l.item_code = i.item_code)
      `).get() as { n: number }).n;
      const missingPrices = activeBook ? (db.prepare(`
        SELECT COUNT(*) AS n FROM econ_items i
         WHERE NOT EXISTS (
           SELECT 1 FROM econ_prices p WHERE p.book_id = ? AND p.item_code = i.item_code
         )
      `).get(activeBook.id) as { n: number }).n : (db.prepare(
        'SELECT COUNT(*) AS n FROM econ_items'
      ).get() as { n: number }).n;
      economics = {
        available: !!snapshot,
        latest_snapshot: snapshot || null,
        active_book: activeBook || null,
        missing_price_count: missingPrices,
        missing_binding_count: missingBindings,
      };
    } catch (e) { economics = unavailable((e as Error).message); }

    let scaleup: Record<string, unknown>;
    try {
      const projects = db.prepare(`
        SELECT p.id, p.name, p.status,
               r.id AS run_id, r.from_level, r.to_level, r.ood,
               r.risk_json, r.econ_json, r.created_at AS run_created_at
          FROM scaleup_projects p
     LEFT JOIN scaleup_runs r ON r.id = (
               SELECT r2.id FROM scaleup_runs r2
                WHERE r2.project_id = p.id
             ORDER BY r2.created_at DESC, r2.id DESC LIMIT 1
          )
      ORDER BY p.created_at DESC, p.id DESC
      `).all() as Array<Record<string, unknown>>;
      const parse = (raw: unknown): Record<string, unknown> | null => {
        if (typeof raw !== 'string' || !raw) return null;
        try { return JSON.parse(raw) as Record<string, unknown>; } catch { return null; }
      };
      scaleup = {
        available: projects.length > 0,
        projects: projects.map(row => {
          const risk = parse(row['risk_json']);
          const econ = parse(row['econ_json']);
          return {
            id: row['id'], name: row['name'], status: row['status'],
            latest_run: row['run_id'] ? {
              id: row['run_id'], from_level: row['from_level'], to_level: row['to_level'],
              ood: row['ood'] === 1,
              risk_screening_index: risk?.['risk_screening_index'] ?? risk?.['failure_probability'] ?? null,
              roi: econ?.['roi'] ?? null,
              created_at: row['run_created_at'],
            } : null,
          };
        }),
      };
    } catch (e) { scaleup = unavailable((e as Error).message); }

    return ipcOk({ economics, scaleup });
  });

  // W3 §B：能力解锁进度聚合（只读，免 token）
  ipcMain.handle('dashboard:getCapabilityProgress', async (_event, rawParams?: unknown) => {
    const db = getDatabase();
    const actor = ctx.currentUser();
    const requestedProcess = rawParams && typeof rawParams === 'object' && !Array.isArray(rawParams)
      && typeof (rawParams as Record<string, unknown>).process_code === 'string'
      ? String((rawParams as Record<string, unknown>).process_code).trim()
      : '';
    let processCode = requestedProcess;
    if (actor.role === 'operator') {
      if (!processCode) {
        const scoped = db.prepare(`SELECT process_code FROM user_access_scopes
          WHERE user_id=? AND process_code IS NOT NULL ORDER BY process_code LIMIT 1`)
          .get(actor.id) as { process_code: string | null } | undefined;
        processCode = scoped?.process_code || '';
      }
      try {
        productionBatchAccessService.assertProcessScope(actor, processCode);
      } catch (error) {
        return ipcErr((error as { errorCode?: string }).errorCode || 'UNAUTHORIZED', (error as Error).message);
      }
    }
    if (!processCode) {
      const first = db.prepare(`SELECT process_code FROM process_defs ORDER BY process_code LIMIT 1`).get() as { process_code: string } | undefined;
      processCode = first?.process_code || 'needle_coke';
    }

    // ── ML 数据池样本数（缺省工艺）；离线则 sampleCount=null ──────────────
    let sampleCount: number | null = null;
    let mlAvailable = false;
    try {
      // 能力进度卡只需知道「样本数」，用 2s 超时快速探针，避免 ML 半宕机时拖慢驾驶舱
      const st = await Promise.race([
        mlBridgeService.getTrainStatus(),
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error('cap probe timeout')), 2000)),
      ]);
      if (st && st.ml_available !== false) {
        mlAvailable = true;
        sampleCount = typeof st.sample_count === 'number' ? st.sample_count : 0;
      }
    } catch { /* ML 离线：保持 sampleCount=null / mlAvailable=false */ }

    // ── 结构化因果证据事件（DAG 的专属统计单位）─────────────────────────
    const rejRow = db.prepare(
      `SELECT COUNT(*) AS cnt FROM recommendations
        WHERE rejection_tags_json IS NOT NULL
          AND rejection_tags_json != ''
          AND rejection_tags_json != '[]'`
    ).get() as { cnt: number };
    const rejectionCount = rejRow.cnt;

    // ── 审核通过的反哺语料（语料能力的专属统计单位）─────────────────────
    let approvedCorpusCount: number | null = null;
    try {
      approvedCorpusCount = distillationCorpusRepository.countEligibleForProcess(processCode);
    } catch { /* 历史库不完整：降级为不可判定 */ }

    // M1 只允许训练暂时消费现有 ML 池行数。SINDy/聚类需要 M3 分别派生
    // 等间隔序列点和去重窗口，不能把 sampleCount 复用成两种统计单位。
    const contracted = evaluateCapabilityGates({
      metrics: {
        effective_training_rows: sampleCount,
        ordered_sequence_points: null,
        deduplicated_window_rows: null,
        structured_causal_events: rejectionCount,
        closed_loop_prediction_events: null,
        a_class_feedback_facts: null,
        immutable_readiness_snapshots: null,
        approved_corpus_events: approvedCorpusCount,
      },
    });
    const latestModel = db.prepare(`SELECT id FROM ml_model_registry
      WHERE process_code=? ORDER BY CASE status WHEN 'active' THEN 0 ELSE 1 END,id DESC LIMIT 1`)
      .get(processCode) as { id: number } | undefined;
    const readiness = Object.fromEntries(mlReadinessService.getAll(processCode, latestModel?.id, db).map(item => [item.capability, item]));
    const items: CapabilityProgress[] = contracted.map((item: CapabilityGateProgress) => {
      const derived = readiness[item.key];
      return {
      ...item,
      current: derived.effective_sample_count,
      runnable: derived.runnable,
      production_ready: derived.production_ready,
      blockers: derived.quality_blockers.map(blocker => blocker.code),
      evidence_snapshot_id: derived.evidence_snapshot_id,
      // 兼容既有驾驶舱卡形状：unlocked 只代表技术可运行，生产就绪必须单看 production_ready。
      threshold: item.runnableMinimum || 1,
      unlocked: derived.runnable,
      unlockedDesc: item.degradation,
      mlDependent: item.key === 'ml_train' || item.key === 'mechanism' || item.key === 'clustering',
      process_code: derived.process_code,
      effective_sample_count: derived.effective_sample_count,
      independent_batch_count: derived.independent_batch_count,
      verified_labels_by_target: derived.verified_labels_by_target,
      time_span_days: derived.time_span_days,
      raw_material_domain_count: derived.raw_material_domain_count,
      operating_domain_count: derived.operating_domain_count,
      quality_blockers: derived.quality_blockers,
      next_actions: derived.next_actions,
    }; });

    return ipcOk({ mlAvailable, process_code: processCode, items });
  });

  // ── B1 分析发现汇聚中心 ───────────────────────────────────────────────────
  // 只读聚合：把散落的任务级发现（recommendations 的待决策/物理拦截/自检/裁判存疑）
  // 收口成一张按严重度排序的待办清单。**全部任务派生、非实时**——刷新时机=登录/进页，
  // 无轮询、无 ticking、无活数（守单机·非实时红线）。H3 越限回放 / DVR 衡算偏差为按需计算
  // （未持久化、可能耗时），不在此实时聚合，由各自页面入口触发，避免暗示在线遥测。
  ipcMain.handle('attention:getOutstanding', async (_event, rawParams?: unknown) => {
    const db = getDatabase();
    const actor = ctx.currentUser();
    return ipcOk(queryAttentionOutstanding(db, actor, rawParams));
  });

  // B4：按当前筛选批量确认。范围判定在服务端用与列表同一个 CTE 完成，不接受渲染层传来的
  // findingKey 清单——那等于让渲染层决定"当前筛选"是什么，正是旧实现只确认当前页的成因。
  // 权限逐条走 assertEntityAccess，无权者跳过并如实回报条数，绝不因为是批量就放宽。
  ipcMain.handle('attention:bulkAck', (_event, rawParams?: unknown) => {
    const parsed = parseIpcInput(AttentionBulkAckSchema, rawParams ?? {});
    if (!parsed.ok) return parsed.result;
    const db = getDatabase();
    const actor = ctx.currentUser();
    try {
      return ipcOk(bulkAckAttention(db, actor, parsed.data, (recommendationId: number) => {
        ctx.assertEntityAccess('recommendation', recommendationId, 'write');
      }));
    } catch (e) {
      return ipcErr('ACK_BULK_FAILED', (e as Error).message);
    }
  });

  // 设置某条发现的处置态（确认/静默/认领/恢复）。低危用户操作，免 Capability Token，
  // 但归属一律服务端权威（不信任渲染进程传入的用户名）。state='open' 即清除处置（删行）。
  ipcMain.handle('attention:setAck', async (_event, params: unknown) => {
    if (!params || typeof params !== 'object') return ipcErr('INVALID_PARAM', '参数不合法');
    const p = params as { findingKey?: string; state?: string; note?: string };
    if (!p.findingKey || typeof p.findingKey !== 'string') return ipcErr('INVALID_PARAM', 'findingKey 不能为空');
    if (!p.state || !ATTENTION_ACK_STATES.has(p.state)) return ipcErr('INVALID_PARAM', 'state 非法');
    const keyMatch = /^rec:([1-9]\d*)$/.exec(p.findingKey);
    if (!keyMatch) return ipcErr('INVALID_PARAM', 'findingKey 格式非法');
    const recommendationId = parseInt(keyMatch[1], 10);
    if (!Number.isSafeInteger(recommendationId) || recommendationId <= 0) {
      return ipcErr('INVALID_PARAM', 'findingKey 格式非法');
    }
    ctx.assertEntityAccess('recommendation', recommendationId, 'write');
    const db = getDatabase();
    const cu = (() => { try { return ctx.currentUser(); } catch { return null; } })();
    try {
      if (p.state === 'open') {
        db.prepare(`DELETE FROM attention_acks WHERE finding_key = ?`).run(p.findingKey);
      } else {
        db.prepare(
          `INSERT INTO attention_acks (finding_key, ack_state, ack_user_id, ack_user_name, note, updated_at)
           VALUES (?, ?, ?, ?, ?, datetime('now'))
           ON CONFLICT(finding_key) DO UPDATE SET
             ack_state = excluded.ack_state, ack_user_id = excluded.ack_user_id,
             ack_user_name = excluded.ack_user_name, note = excluded.note, updated_at = datetime('now')`
        ).run(p.findingKey, p.state, cu?.id ?? null, cu?.display_name ?? null, p.note ? String(p.note) : null);
      }
      return ipcOk({ findingKey: p.findingKey, state: p.state });
    } catch (e) {
      return ipcErr('ACK_FAILED', (e as Error).message);
    }
  });
}
