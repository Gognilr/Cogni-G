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
import { mlBridgeService } from '../../services/ml-bridge-service';
import { distillationCorpusRepository } from '../../repositories/distillation-corpus-repository';
import { doeService } from '../../services/doe-service';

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
const SEVERITY_RANK: Record<string, number> = { critical: 0, high: 1, medium: 2 };

export interface CapabilityProgress {
  key: string;
  label: string;
  current: number | null;      // ML 离线且 mlDependent 时为 null
  threshold: number;
  unlocked: boolean;
  unlockedDesc: string;        // 解锁后可做什么（一句话价值）
  gotoPage: string;            // 「去补数据」跳转页
  mlDependent: boolean;        // current 是否来自 ML 数据池样本数
}

export function registerDashboardHandlers(ctx: IpcContext): void {

  // V5.1 D1：四域场景一次性只读聚合。每个域独立降级，单表缺失或历史库不完整不拖垮首页。
  ipcMain.handle('dashboard:sceneSummary', () => {
    const db = getDatabase();
    const actor = ctx.currentUser();
    const adminScope = actor.role === 'admin' ? 1 : 0;
    const unavailable = (reason: string) => ({ available: false, reason });

    let economics: Record<string, unknown>;
    try {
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

    let experiments: Record<string, unknown>;
    try {
      const campaigns = doeService.listCampaigns();
      experiments = {
        available: campaigns.length > 0,
        campaigns: campaigns.map(campaign => {
          try {
            return { ...campaign, convergence: doeService.convergence(campaign.id) };
          } catch (e) {
            return { ...campaign, convergence: { available: false, reason: (e as Error).message } };
          }
        }),
      };
    } catch (e) { experiments = unavailable((e as Error).message); }

    let safety: Record<string, unknown>;
    try {
      const unreviewedHazopRows = (db.prepare(
        'SELECT COUNT(*) AS n FROM hazop_rows WHERE ai_prefilled = 1'
      ).get() as { n: number }).n;
      const openMocRequests = (db.prepare(`
        SELECT COUNT(*) AS n FROM moc_requests
         WHERE status NOT IN ('implemented', 'rejected')
      `).get() as { n: number }).n;
      safety = {
        available: true,
        unreviewed_hazop_rows: unreviewedHazopRows,
        open_moc_requests: openMocRequests,
      };
    } catch (e) { safety = unavailable((e as Error).message); }

    return ipcOk({ economics, scaleup, experiments, safety });
  });

  // W3 §B：能力解锁进度聚合（只读，免 token）
  ipcMain.handle('dashboard:getCapabilityProgress', async () => {
    const db = getDatabase();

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

    // ── 结构化驳回样本数（DAG 门控，口径同 ipc/ml.ts:118）──────────────
    const rejRow = db.prepare(
      `SELECT COUNT(*) AS cnt FROM recommendations
        WHERE rejection_tags_json IS NOT NULL
          AND rejection_tags_json != ''
          AND rejection_tags_json != '[]'`
    ).get() as { cnt: number };
    const rejectionCount = rejRow.cnt;

    // ── 反哺语料总数（Few-Shot/DPO 导出门控）──────────────────────────
    let corpusTotal = 0;
    try { corpusTotal = distillationCorpusRepository.getStats().total || 0; } catch { /* 表缺失等：0 */ }

    const mlItem = (key: string, label: string, threshold: number, unlockedDesc: string, gotoPage: string): CapabilityProgress => ({
      key, label, threshold, unlockedDesc, gotoPage,
      mlDependent: true,
      current: sampleCount,
      unlocked: sampleCount !== null && sampleCount >= threshold,
    });

    const items: CapabilityProgress[] = [
      // ML 训练：有效样本 ≥5（server.py train 门控 `len(df) < 5`）
      mlItem('ml_train', 'ML 模型训练', 5,
        '训练本地预测模型，输出预测值与不确定度', 'page-data-gateway'),
      // 机理发现 SINDy：样本 ≥100（server.py `n < 100` 拦截）
      mlItem('mechanism', '机理发现 (SINDy)', 100,
        '从数据中自动发现控制方程与候选物理规律', 'page-ml-monitor'),
      // K-Means 工况分群：≥300（server.py KMEANS_MIN_SAMPLES = 300）
      mlItem('clustering', '工况自动分群', 300,
        'K-Means 识别典型工况簇，分簇建模更精准', 'page-ml-monitor'),
      // DAG 因果拓扑：结构化驳回 ≥200（ipc/ml.ts:128 requiredCount=200）
      {
        key: 'dag', label: 'DAG 因果拓扑', threshold: 200,
        unlockedDesc: 'PC 算法重建因果有向图，洞察变量间因果链',
        gotoPage: 'page-decision-center', mlDependent: false,
        current: rejectionCount, unlocked: rejectionCount >= 200,
      },
      // 反哺语料导出：语料 ≥3（W3 §B0「反哺语料积累」起始门槛）
      {
        key: 'corpus_export', label: '反哺语料导出', threshold: 3,
        unlockedDesc: '导出 Few-Shot / SFT / DPO 微调样本，迭代本地模型',
        gotoPage: 'page-audit-center', mlDependent: false,
        current: corpusTotal, unlocked: corpusTotal >= 3,
      },
    ];

    return ipcOk({ mlAvailable, items });
  });

  // ── B1 分析发现汇聚中心 ───────────────────────────────────────────────────
  // 只读聚合：把散落的任务级发现（recommendations 的待决策/物理拦截/自检/裁判存疑）
  // 收口成一张按严重度排序的待办清单。**全部任务派生、非实时**——刷新时机=登录/进页，
  // 无轮询、无 ticking、无活数（守单机·非实时红线）。H3 越限回放 / DVR 衡算偏差为按需计算
  // （未持久化、可能耗时），不在此实时聚合，由各自页面入口触发，避免暗示在线遥测。
  ipcMain.handle('attention:getOutstanding', async (_event, rawParams?: unknown) => {
    const db = getDatabase();
    const actor = ctx.currentUser();
    const adminScope = actor.role === 'admin' ? 1 : 0;
    const params = rawParams && typeof rawParams === 'object' ? rawParams as {
      limit?: unknown; offset?: unknown; severity?: unknown; showMuted?: unknown;
    } : {};
    const requestedLimit = parseInt(String(params.limit == null ? 20 : params.limit), 10);
    const requestedOffset = parseInt(String(params.offset == null ? 0 : params.offset), 10);
    const limit = Number.isFinite(requestedLimit) ? Math.max(5, Math.min(requestedLimit, 100)) : 20;
    const offset = Number.isFinite(requestedOffset) ? Math.max(0, requestedOffset) : 0;
    const severityFilter = ['critical', 'high', 'medium'].includes(String(params.severity)) ? String(params.severity) : '';
    const showMuted = params.showMuted === true;
    // 候选 = 未归档任务下「被物理拦截」或「仍待决策」的建议（去重：一条建议=一条发现）
    const rows = db.prepare(
      `SELECT r.id, r.task_id, r.goal_text, r.action_target_name, r.action_direction,
              r.expert_decision_status, r.block_reason, r.physics_check_passed,
              r.self_check_flag, r.verification_verdict, r.created_at,
              t.task_code, t.task_name
         FROM recommendations r
         JOIN analysis_tasks t ON t.id = r.task_id
        WHERE t.is_archived = 0
          AND (? = 1 OR t.creator_user_id = ?)
          AND ( r.physics_check_passed = 0
                OR (r.block_reason IS NOT NULL AND r.block_reason != '')
                OR r.expert_decision_status = 'pending' )
        ORDER BY r.created_at DESC`
    ).all(adminScope, actor.id) as Array<{
      id: number; task_id: number; goal_text: string; action_target_name: string;
      action_direction: string; expert_decision_status: string; block_reason: string | null;
      physics_check_passed: number | null; self_check_flag: number | null;
      verification_verdict: string | null; created_at: string;
      task_code: string; task_name: string;
    }>;

    // 处置态映射（finding_key → ack 行）
    const ackRows = db.prepare(
      `SELECT a.finding_key, a.ack_state, a.ack_user_name
         FROM attention_acks a
         JOIN recommendations r ON a.finding_key = ('rec:' || r.id)
         JOIN analysis_tasks t ON t.id = r.task_id
        WHERE (? = 1 OR t.creator_user_id = ?)`
    ).all(adminScope, actor.id) as Array<{ finding_key: string; ack_state: string; ack_user_name: string | null }>;
    const ackMap = new Map(ackRows.map(a => [a.finding_key, a]));

    const findings: AttentionFinding[] = rows.map(r => {
      const isBlocked = r.physics_check_passed === 0 || (!!r.block_reason && r.block_reason !== '');
      const isDoubt = r.self_check_flag === 1 || r.verification_verdict === 'contradicted';
      let severity: AttentionFinding['severity']; let category: string; let title: string;
      if (isBlocked) {
        severity = 'critical'; category = 'physics_block';
        title = '物理验证拦截：建议未通过安全/守恒校验';
      } else if (isDoubt) {
        severity = 'high';
        category = r.verification_verdict === 'contradicted' ? 'contradicted' : 'self_check';
        title = r.verification_verdict === 'contradicted'
          ? 'ML 交叉验证存疑：本地裁判与建议相悖'
          : '模型自检告警：建议可能触碰约束';
      } else {
        severity = 'medium'; category = 'pending';
        title = '待专家决策：分析建议等待二次博弈审批';
      }
      const ack = ackMap.get(`rec:${r.id}`);
      const ackState = (ack && ATTENTION_ACK_STATES.has(ack.ack_state) ? ack.ack_state : 'open') as AttentionFinding['ackState'];
      return {
        findingKey: `rec:${r.id}`,
        severity, category, title,
        detail: (r.goal_text || '') + (r.action_target_name ? ` · ${r.action_target_name}` : ''),
        taskId: r.task_id, taskCode: r.task_code, taskName: r.task_name,
        gotoPage: 'page-decision-center',
        createdAt: r.created_at,
        ackState,
        ackUserName: ack ? (ack.ack_user_name || null) : null,
      };
    });

    // 排序：严重度优先，同级按时间新→旧
    findings.sort((a, b) => {
      const s = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
      return s !== 0 ? s : (a.createdAt < b.createdAt ? 1 : -1);
    });

    // 计数：徽标只数「仍需处理」的（静默/已确认不计入）；按严重度也给分桶
    const active = findings.filter(f => f.ackState !== 'muted' && f.ackState !== 'acknowledged');
    const counts = {
      total: active.length,
      critical: active.filter(f => f.severity === 'critical').length,
      high: active.filter(f => f.severity === 'high').length,
      medium: active.filter(f => f.severity === 'medium').length,
      muted: findings.filter(f => f.ackState === 'muted').length,
    };
    const filtered = findings.filter(f =>
      (!severityFilter || f.severity === severityFilter) && (showMuted || f.ackState !== 'muted')
    );
    return ipcOk({ findings: filtered.slice(offset, offset + limit), total: filtered.length, counts, limit, offset });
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
