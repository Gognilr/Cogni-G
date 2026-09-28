/**
 * 配置修改记录（原 V6.0 G3c 配置变更集服务）
 *
 * R14（负责人 2026-09-29 裁定）：工智策是单机软件，第二人审核没有意义——配置变更集的
 * 起草 / 影响面预览 / 提交 / 第二人批准 / 生效整套审核流程**下线**（服务方法、IPC、preload 一并撤除）。
 * 此前 V6.4 R3 已裁定高风险配置不强制走变更集、直接编辑是正式路径；在单机上走变更集提交只会
 * 永远卡在「待复核」。
 *
 * 保留的是**修改记录**：受管域（极值 / 字段分级 / 表达式与约束规则 / 账套价格）的直接编辑，
 * 在调用方事务内经 `registerAutoApplied` 同事务补记一行 APPLIED 记录（改前改后、谁、何时、
 * 递增配置版本号）。它有三个下游，删掉任何一个都会断：
 *   - 运行清单把当时的 MAX(configuration_version) 固化为「这条建议在哪版配置下生成」的锚；
 *   - `audit_logs` 90 天后被归档删除，这张表不归档，是修改历史唯一的长期记录；
 *   - 图谱就绪度「修订历史」检查按它计数。
 * 表结构沿用 K1（v50）configuration_change_sets（头）+ configuration_change_items（明细），
 * 不复制真相数据：真相仍在 industrial_limits / field_classification / expression_rules / field_economics。
 */
import { randomUUID } from 'crypto';
import type Database from 'better-sqlite3';
import { getDatabase } from '../main/database';
import { auditRepository } from '../repositories/audit-repository';
import { isEconomicsEnabled } from '../shared/economics-flag';

export type ConfigurationDomain =
  | 'RULE' | 'CONSTRAINT_RULE' | 'INDUSTRIAL_LIMIT' | 'FIELD_CLASSIFICATION' | 'ECONOMIC_PRICE_BOOK'
  | 'GRAPH_REVISION' | 'FIELD_SEMANTIC' | 'MECHANISM_ASSERTION' | 'CAUSAL_ASSERTION' | 'MODEL_QUALIFICATION';
/** 历史状态值仍在表的 CHECK 里；R14 之后只会写入 APPLIED。 */
export type ChangeSetStatus = 'DRAFT' | 'PENDING_REVIEW' | 'APPROVED' | 'APPLIED' | 'REJECTED' | 'CANCELLED';

const DOMAINS: ReadonlySet<string> = new Set([
  'RULE', 'CONSTRAINT_RULE', 'INDUSTRIAL_LIMIT', 'FIELD_CLASSIFICATION', 'ECONOMIC_PRICE_BOOK',
  'GRAPH_REVISION', 'FIELD_SEMANTIC', 'MECHANISM_ASSERTION', 'CAUSAL_ASSERTION', 'MODEL_QUALIFICATION',
]);
const DELETED_MARKER = { __deleted__: true } as const;

/**
 * 经济下线（默认关）时账套价格域整域不可用：直改补记在调用方事务内抛错，
 * 连带主写入回滚——经济系数不能绕过总开关落库（Z1 装机普查发现）。
 */
function assertDomainOnline(domain: string): void {
  if (domain === 'ECONOMIC_PRICE_BOOK' && !isEconomicsEnabled()) {
    throw new Error('经济模块已下线：账套价格域暂不可用');
  }
}

export interface ChangeSetHead {
  id: string; title: string; status: ChangeSetStatus; requires_four_eyes: number;
  impact_preview_json: string | null; configuration_version: number | null;
  requested_by: string; requested_by_user_id: number | null;
  reviewed_by: string | null; reviewed_by_user_id: number | null; reviewed_at: string | null;
  applied_by: string | null; applied_by_user_id: number | null; applied_at: string | null; review_note: string | null;
  created_at: string; updated_at: string;
}
export interface ChangeSetItem {
  id: string; change_set_id: string; configuration_domain: ConfigurationDomain;
  target_key: string; before_json: string | null; after_json: string; created_at: string;
}
export interface ChangeSetDetail extends ChangeSetHead {
  items: ChangeSetItem[];
  impact_preview: ImpactPreview | null;
}
export interface ImpactPreview {
  computed_at: string;
  summary: { items: number; four_eyes_required: boolean; flipped_batches: number; security_sensitive: boolean };
  by_item: Array<{
    item_id: string; domain: ConfigurationDomain; target_key: string;
    diff: Array<{ field: string; before: unknown; after: unknown }>;
    downstream: Record<string, unknown>;
  }>;
}

const nonEmpty = (v: unknown, label: string, max = 256): string => {
  if (typeof v !== 'string' || !v.trim() || v.trim().length > max) throw new Error(`${label}不能为空或过长`);
  return v.trim();
};

export class ConfigurationChangeSetService {
  /**
   * 直改补记（§3.3 ①，防审计黑洞）：受管域的**直接编辑** IPC 调用此方法，
   * 把「已经落库」的改动补记为一条 APPLIED 记录——只留版本与前后快照痕迹，
   * **不写真相表**（真相已由调用方写完，这里再写一次就是双重写入）。
   *
   * ── 三条实现约束（都不是风格问题）─────────────────────────────────────────
   * ① **不自开事务**。调用点（`ipc/audit.ts`、`ipc/rule.ts`、`ipc/economics.ts`）
   *    全部在事务内，用裸 prepare/run 让补记与主写入同生共死：补记失败必须连带主写入
   *    一起回滚，"真相改了、痕迹没留下"正是本方法要防的审计黑洞。
   *    **前置条件：调用方必须已在事务内**，事务外调用会失去该保护。
   * ② **不要求业务职责授权**。直改路径已有 admin + 一次性令牌；在这里再加一道授权
   *    会重演 O64-2 那种"授权层整层不可达"。
   * ③ **不谎报复核**。单机产品没有第二人复核（R12/R14），`reviewed_by` / `reviewed_at`
   *    一律留空、`requires_four_eyes` 记 0，`review_note` 如实写明。
   */
  registerAutoApplied(domain: ConfigurationDomain, targetKey: string, before: unknown, after: unknown, actor: string): string {
    if (!DOMAINS.has(domain)) throw new Error(`未知配置域 ${domain}`);
    assertDomainOnline(domain);
    const db = getDatabase();
    const key = nonEmpty(targetKey, 'target_key');
    const id = randomUUID();
    const itemId = randomUUID();
    const now = new Date().toISOString();
    const afterValue = after === null ? DELETED_MARKER : after;
    const version = (db.prepare(
      `SELECT COALESCE(MAX(configuration_version),0)+1 AS v FROM configuration_change_sets`,
    ).get() as { v: number }).v;
    const preview: ImpactPreview = {
      computed_at: now,
      summary: { items: 1, four_eyes_required: false, flipped_batches: 0, security_sensitive: true },
      by_item: [{
        item_id: itemId,
        domain,
        target_key: key,
        diff: this.diffFields(
          (before as Record<string, unknown>) ?? null,
          afterValue as Record<string, unknown>,
        ),
        downstream: { auto_applied: true },
      }],
    };
    db.prepare(`INSERT INTO configuration_change_sets
      (id,title,status,requires_four_eyes,impact_preview_json,configuration_version,
       requested_by,applied_by,applied_at,review_note,created_at,updated_at)
      VALUES (?,?,'APPLIED',0,?,?,?,?,?,?,?,?)`)
      .run(id, `[直接编辑] ${domain} · ${key}`, JSON.stringify(preview), version,
        actor, actor, now, '直接编辑，未经第二人复核（单机产品，R12/R14）；由操作者的管理员权限与一次性令牌授权', now, now);
    db.prepare(`INSERT INTO configuration_change_items
      (id,change_set_id,configuration_domain,target_key,before_json,after_json,created_at)
      VALUES (?,?,?,?,?,?,?)`)
      .run(itemId, id, domain, key,
        before == null ? null : JSON.stringify(before), JSON.stringify(afterValue), now);
    this.audit('CONFIG_CHANGESET_AUTO_APPLIED', id, actor, { domain, target_key: key, configuration_version: version });
    return id;
  }

  // ── 查询（只读「配置修改记录」页）──────────────────────────────────────────────
  /** 已生效的修改记录，新的在前。R14 之前遗留的草稿 / 待复核等非生效行不是修改，不列出。 */
  listRecords(limit = 200): ChangeSetHead[] {
    const n = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, 1000) : 200;
    return getDatabase().prepare(`SELECT * FROM configuration_change_sets
      WHERE status='APPLIED' ORDER BY COALESCE(configuration_version,0) DESC, applied_at DESC LIMIT ?`).all(n) as ChangeSetHead[];
  }

  getRecord(recordId: unknown): ChangeSetDetail | null {
    const db = getDatabase(); const id = nonEmpty(recordId, 'recordId', 128);
    const head = db.prepare(`SELECT * FROM configuration_change_sets WHERE id=? AND status='APPLIED'`).get(id) as ChangeSetHead | undefined;
    if (!head) return null;
    const items = this.itemsOf(db, id);
    const impact = head.impact_preview_json ? (JSON.parse(head.impact_preview_json) as ImpactPreview) : null;
    return { ...head, items, impact_preview: impact };
  }

  /** 供闭环写清单时读取当前生效配置版本（MAX(configuration_version)）。无记录时为 null。 */
  currentConfigVersion(): number | null {
    const row = getDatabase().prepare(`SELECT MAX(configuration_version) AS v FROM configuration_change_sets`).get() as { v: number | null };
    return row?.v ?? null;
  }

  private itemsOf(db: Database.Database, id: string): ChangeSetItem[] {
    return db.prepare(`SELECT * FROM configuration_change_items WHERE change_set_id=? ORDER BY created_at, id`).all(id) as ChangeSetItem[];
  }

  private audit(action: string, id: string, actor: string, detail: Record<string, unknown>): void {
    auditRepository.writeAuditLog({ action_code: action, action_target_type: 'configuration_change_set', action_target_uuid: id, operator_name: actor, detail_json: JSON.stringify(detail) });
  }

  private diffFields(before: Record<string, unknown> | null, after: Record<string, unknown>): Array<{ field: string; before: unknown; after: unknown }> {
    const out: Array<{ field: string; before: unknown; after: unknown }> = [];
    if (after && after.__deleted__ === true) return before ? Object.keys(before).map(k => ({ field: k, before: before[k], after: null })) : [];
    const keys = new Set<string>([...(before ? Object.keys(before) : []), ...Object.keys(after)]);
    for (const k of keys) {
      const b = before ? before[k] : undefined; const a = after[k];
      if (JSON.stringify(b) !== JSON.stringify(a)) out.push({ field: k, before: b ?? null, after: a ?? null });
    }
    return out;
  }
}

export const configurationChangeSetService = new ConfigurationChangeSetService();
