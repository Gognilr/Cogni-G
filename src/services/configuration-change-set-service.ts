/**
 * V6.0 G3c 配置变更集服务（Configuration Change Set）
 *
 * 病灶：规则/极值/分级/账套改动直接落库即生效；Capability Token 只挡「未授权改」，
 * 挡不住「授权改错」；无法回答「历史某条建议在哪个配置版本下生成」。
 *
 * 本服务提供 DRAFT →（diff+影响面预览）→ PENDING_REVIEW → APPROVED → APPLIED 工作流外壳：
 *   - 不复制真相数据（裁定 B / CLAUDE.md 裁定 5）：真相仍在 industrial_limits /
 *     field_classification / expression_rules / field_economics；变更集只做「意图 +
 *     前后快照 + 影响面 + 版本」，APPLIED 时把 after_json 原子写回真相表。
 *   - 极值与字段分级修改强制双人复核（发起≠批准，GMP four-eyes，阻断式）。
 *   - 复用 K1（v50）两表 configuration_change_sets（头）+ configuration_change_items（明细）。
 *
 * 状态流转守卫、双人复核硬约束、影响面只读计算、原子写回 + 基线漂移再校验全在本层。
 */
import { randomUUID } from 'crypto';
import type Database from 'better-sqlite3';
import { getDatabase } from '../main/database';
import { auditRepository } from '../repositories/audit-repository';
import { GovernanceError, governanceService, type GovernanceAction } from './governance-service';
import { artifactVersionService } from './artifact-version-service';
import { contentSha256 } from '../shared/contracts/canonical-hash';
import { isEconomicsEnabled } from '../shared/economics-flag';

export type ConfigurationDomain =
  | 'RULE' | 'CONSTRAINT_RULE' | 'INDUSTRIAL_LIMIT' | 'FIELD_CLASSIFICATION' | 'ECONOMIC_PRICE_BOOK'
  | 'GRAPH_REVISION' | 'FIELD_SEMANTIC' | 'MECHANISM_ASSERTION' | 'CAUSAL_ASSERTION' | 'MODEL_QUALIFICATION';
export type ChangeSetStatus = 'DRAFT' | 'PENDING_REVIEW' | 'APPROVED' | 'APPLIED' | 'REJECTED' | 'CANCELLED';

/** G4：所有受管域都影响约束、证据、外发或决策口径，一律四眼。 */
const FOUR_EYES_DOMAINS: ReadonlySet<ConfigurationDomain> = new Set([
  'RULE', 'CONSTRAINT_RULE', 'INDUSTRIAL_LIMIT', 'FIELD_CLASSIFICATION', 'ECONOMIC_PRICE_BOOK',
  'GRAPH_REVISION', 'FIELD_SEMANTIC', 'MECHANISM_ASSERTION', 'CAUSAL_ASSERTION', 'MODEL_QUALIFICATION',
]);
const DOMAINS: ReadonlySet<string> = new Set(FOUR_EYES_DOMAINS);
const DELETED_MARKER = { __deleted__: true } as const;

/**
 * 经济下线（默认关）时账套价格域整域不可用：变更集是写 field_economics 的第二条路，
 * 只关经济 IPC 不关这里，经济系数就能绕过总开关落库（Z1 装机普查发现）。
 */
function assertDomainOnline(domain: string): void {
  if (domain === 'ECONOMIC_PRICE_BOOK' && !isEconomicsEnabled()) {
    throw new Error('经济模块已下线：账套价格域暂不可用');
  }
}
const NON_TERMINAL: ReadonlyArray<ChangeSetStatus> = ['DRAFT', 'PENDING_REVIEW', 'APPROVED'];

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
export interface ItemInput {
  configuration_domain: ConfigurationDomain;
  target_key: string;
  after: Record<string, unknown> | null; // null = 删除该目标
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

export interface ChangeSetActor {
  userId: number;
  name: string;
  role: 'admin' | 'operator';
}
type ActorInput = ChangeSetActor | string;
type NormalizedActor = { userId: number | null; name: string; role: 'admin' | 'operator'; trustedLegacyCall: boolean };

function normalizeActor(input: ActorInput): NormalizedActor {
  if (typeof input === 'string') {
    return { userId: null, name: nonEmpty(input, 'actor', 128), role: 'operator', trustedLegacyCall: true };
  }
  if (!Number.isSafeInteger(input.userId) || input.userId <= 0) throw new Error('actor.userId 必须是正整数');
  return {
    userId: input.userId,
    name: nonEmpty(input.name, 'actor.name', 128),
    role: input.role,
    trustedLegacyCall: false,
  };
}

const nonEmpty = (v: unknown, label: string, max = 256): string => {
  if (typeof v !== 'string' || !v.trim() || v.trim().length > max) throw new Error(`${label}不能为空或过长`);
  return v.trim();
};
const asObj = (v: unknown): Record<string, unknown> => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('after 必须是对象或 null');
  return v as Record<string, unknown>;
};
const num = (v: unknown, label: string): number => {
  const n = typeof v === 'number' ? v : parseFloat(String(v));
  if (!Number.isFinite(n)) throw new Error(`${label}必须是有效数值`);
  return n;
};
const bit = (v: unknown): number => (v === 1 || v === true || v === '1' ? 1 : 0);

export class ConfigurationChangeSetService {
  // ── 生命周期：创建 / 明细编辑（仅 DRAFT 可写）────────────────────────────────
  createDraft(title: unknown, actorInput: ActorInput): ChangeSetDetail {
    const db = getDatabase();
    const actor = normalizeActor(actorInput);
    const id = randomUUID(); const now = new Date().toISOString();
    db.transaction(() => {
      db.prepare(`INSERT INTO configuration_change_sets
        (id,title,status,requires_four_eyes,requested_by,requested_by_user_id,created_at,updated_at)
        VALUES (?,?,'DRAFT',0,?,?,?,?)`).run(id, nonEmpty(title, '标题'), actor.name, actor.userId, now, now);
      this.audit('CONFIG_CHANGESET_CREATED', id, actor.name, { title, requested_by_user_id: actor.userId });
    })();
    return this.getDetail(id)!;
  }

  addItem(changeSetId: unknown, input: ItemInput, actorInput: ActorInput): ChangeSetDetail {
    const db = getDatabase(); const id = nonEmpty(changeSetId, 'changeSetId');
    const head = this.mustHead(db, id);
    if (head.status !== 'DRAFT') throw new Error(`仅 DRAFT 态可编辑明细，当前 ${head.status}`);
    this.assertDraftOwner(head, normalizeActor(actorInput));
    const domain = input.configuration_domain;
    if (!DOMAINS.has(domain)) throw new Error(`未知配置域 ${domain}`);
    assertDomainOnline(domain);
    const targetKey = nonEmpty(input.target_key, 'target_key');
    const after = input.after === null ? DELETED_MARKER : this.normalizeAfter(db, domain, targetKey, asObj(input.after));
    // 编辑期即时从真相表读当前行作 before（apply 时再做一次漂移校验）
    const before = this.readTruth(db, domain, targetKey);
    const itemId = randomUUID(); const now = new Date().toISOString();
    db.prepare(`INSERT INTO configuration_change_items (id,change_set_id,configuration_domain,target_key,before_json,after_json,created_at)
      VALUES (?,?,?,?,?,?,?)`).run(itemId, id, domain, targetKey, before ? JSON.stringify(before) : null, JSON.stringify(after), now);
    // 明细变化后使既有影响面缓存失效（防「改完没重算就提交」）
    db.prepare(`UPDATE configuration_change_sets SET impact_preview_json=NULL, updated_at=? WHERE id=?`).run(now, id);
    return this.getDetail(id)!;
  }

  removeItem(changeSetId: unknown, itemId: unknown, actorInput: ActorInput): ChangeSetDetail {
    const db = getDatabase(); const id = nonEmpty(changeSetId, 'changeSetId');
    const head = this.mustHead(db, id);
    if (head.status !== 'DRAFT') throw new Error(`仅 DRAFT 态可编辑明细，当前 ${head.status}`);
    this.assertDraftOwner(head, normalizeActor(actorInput));
    db.prepare(`DELETE FROM configuration_change_items WHERE id=? AND change_set_id=?`).run(nonEmpty(itemId, 'itemId'), id);
    db.prepare(`UPDATE configuration_change_sets SET impact_preview_json=NULL, updated_at=? WHERE id=?`).run(new Date().toISOString(), id);
    return this.getDetail(id)!;
  }

  // ── DRAFT 内只读计算：diff + 影响面预览 ─────────────────────────────────────
  /** 重新以真相表当前行填充 before_json（防草稿期间他人已改），返回明细。 */
  computeDiff(changeSetId: unknown): ChangeSetItem[] {
    const db = getDatabase(); const id = nonEmpty(changeSetId, 'changeSetId');
    const head = this.mustHead(db, id);
    const items = this.itemsOf(db, id);
    if (head.status === 'DRAFT') {
      for (const it of items) {
        const cur = this.readTruth(db, it.configuration_domain, it.target_key);
        const nextBefore = cur ? JSON.stringify(cur) : null;
        if (nextBefore !== it.before_json) db.prepare(`UPDATE configuration_change_items SET before_json=? WHERE id=?`).run(nextBefore, it.id);
      }
    }
    return this.itemsOf(db, id);
  }

  previewImpact(changeSetId: unknown, actorInput?: ActorInput): ImpactPreview {
    const db = getDatabase(); const id = nonEmpty(changeSetId, 'changeSetId');
    const head = this.mustHead(db, id);
    if (actorInput !== undefined && head.status === 'DRAFT') this.assertDraftOwner(head, normalizeActor(actorInput));
    const items = head.status === 'DRAFT' ? this.computeDiff(id) : this.itemsOf(db, id);
    let flipped = 0; let securitySensitive = false;
    const byItem: ImpactPreview['by_item'] = [];
    for (const it of items) {
      const before = it.before_json ? JSON.parse(it.before_json) : null;
      const after = JSON.parse(it.after_json);
      const diff = this.diffFields(before, after);
      const ds = this.downstream(db, it.configuration_domain, it.target_key, before, after);
      flipped += Number(ds.flipped_recommendations || 0);
      if (ds.security_sensitive) securitySensitive = true;
      byItem.push({ item_id: it.id, domain: it.configuration_domain, target_key: it.target_key, diff, downstream: ds });
    }
    const fourEyes = items.some(it => FOUR_EYES_DOMAINS.has(it.configuration_domain));
    const preview: ImpactPreview = {
      computed_at: new Date().toISOString(),
      summary: { items: items.length, four_eyes_required: fourEyes, flipped_batches: flipped, security_sensitive: securitySensitive },
      by_item: byItem,
    };
    db.prepare(`UPDATE configuration_change_sets SET impact_preview_json=?, updated_at=? WHERE id=?`)
      .run(JSON.stringify(preview), preview.computed_at, id);
    return preview;
  }

  // ── 流转：提交 / 复核 / 生效 / 撤回 ─────────────────────────────────────────
  submitForReview(changeSetId: unknown, actorInput: ActorInput): ChangeSetDetail {
    const db = getDatabase(); const id = nonEmpty(changeSetId, 'changeSetId');
    const head = this.mustHead(db, id);
    if (head.status !== 'DRAFT') throw new Error(`仅 DRAFT 态可提交复核，当前 ${head.status}`);
    const actor = normalizeActor(actorInput);
    this.assertDraftOwner(head, actor);
    const items = this.itemsOf(db, id);
    if (items.length === 0) throw new Error('空明细不可提交复核');
    if (!head.impact_preview_json) throw new Error('提交前必须先计算影响面预览（previewImpact）');
    const preview = JSON.parse(head.impact_preview_json) as ImpactPreview;
    if (preview.summary.items !== items.length) throw new Error('影响面预览已过期，请重新计算后再提交');
    this.assertNoTargetConflict(db, id, items);
    const fourEyes = items.some(it => FOUR_EYES_DOMAINS.has(it.configuration_domain)) ? 1 : 0;
    db.transaction(() => {
      db.prepare(`UPDATE configuration_change_sets SET status='PENDING_REVIEW', requires_four_eyes=?, updated_at=? WHERE id=?`)
        .run(fourEyes, new Date().toISOString(), id);
      this.audit('CONFIG_CHANGESET_SUBMITTED', id, actor.name, { items: items.length, requires_four_eyes: fourEyes });
    })();
    return this.getDetail(id)!;
  }

  approve(changeSetId: unknown, actorInput: ActorInput, note?: unknown): ChangeSetDetail {
    const db = getDatabase(); const id = nonEmpty(changeSetId, 'changeSetId');
    const head = this.mustHead(db, id);
    if (head.status !== 'PENDING_REVIEW') throw new Error(`仅 PENDING_REVIEW 态可批准，当前 ${head.status}`);
    const actor = normalizeActor(actorInput);
    this.assertGovernedAction(actor, id, 'APPROVE');
    if (head.requires_four_eyes === 1 && this.isRequester(head, actor)) {
      throw new GovernanceError('GOV_SELF_REVIEW_BLOCKED', '双人复核：批准人不得与发起人相同（发起≠批准）');
    }
    const now = new Date().toISOString();
    db.transaction(() => {
      db.prepare(`UPDATE configuration_change_sets
        SET status='APPROVED', reviewed_by=?, reviewed_by_user_id=?, reviewed_at=?, review_note=?, updated_at=? WHERE id=?`)
        .run(actor.name, actor.userId, now, note == null ? null : String(note).slice(0, 512), now, id);
      this.audit('CONFIG_CHANGESET_APPROVED', id, actor.name, { requires_four_eyes: head.requires_four_eyes });
    })();
    return this.getDetail(id)!;
  }

  reject(changeSetId: unknown, actorInput: ActorInput, note?: unknown): ChangeSetDetail {
    const db = getDatabase(); const id = nonEmpty(changeSetId, 'changeSetId');
    const head = this.mustHead(db, id);
    if (head.status !== 'PENDING_REVIEW' && head.status !== 'APPROVED') throw new Error(`仅 PENDING_REVIEW/APPROVED 态可否决，当前 ${head.status}`);
    const actor = normalizeActor(actorInput);
    this.assertGovernedAction(actor, id, 'REVIEW');
    if (this.isRequester(head, actor)) throw new GovernanceError('GOV_SELF_REVIEW_BLOCKED', '发起人不可否决自己的变更集，请使用撤回');
    const now = new Date().toISOString();
    db.transaction(() => {
      db.prepare(`UPDATE configuration_change_sets
        SET status='REJECTED', reviewed_by=?, reviewed_by_user_id=?, reviewed_at=?, review_note=?, updated_at=? WHERE id=?`)
        .run(actor.name, actor.userId, now, note == null ? null : String(note).slice(0, 512), now, id);
      this.audit('CONFIG_CHANGESET_REJECTED', id, actor.name, {});
    })();
    return this.getDetail(id)!;
  }

  cancel(changeSetId: unknown, actorInput: ActorInput): ChangeSetDetail {
    const db = getDatabase(); const id = nonEmpty(changeSetId, 'changeSetId');
    const head = this.mustHead(db, id);
    if (!NON_TERMINAL.includes(head.status)) throw new Error(`终态变更集不可撤回，当前 ${head.status}`);
    const actor = normalizeActor(actorInput);
    this.assertDraftOwner(head, actor);
    db.transaction(() => {
      db.prepare(`UPDATE configuration_change_sets SET status='CANCELLED', updated_at=? WHERE id=?`).run(new Date().toISOString(), id);
      this.audit('CONFIG_CHANGESET_CANCELLED', id, actor.name, {});
    })();
    return this.getDetail(id)!;
  }

  /** APPROVED → APPLIED：单事务原子写回真相表 + 基线漂移再校验 + 分配全局配置版本号。 */
  apply(changeSetId: unknown, actorInput: ActorInput): ChangeSetDetail {
    const db = getDatabase(); const id = nonEmpty(changeSetId, 'changeSetId');
    const head = this.mustHead(db, id);
    if (head.status !== 'APPROVED') throw new Error(`仅 APPROVED 态可生效，当前 ${head.status}`);
    const actor = normalizeActor(actorInput);
    this.assertGovernedAction(actor, id, 'EXECUTE');
    const items = this.itemsOf(db, id);
    if (items.length === 0) throw new Error('空明细不可生效');
    for (const it of items) assertDomainOnline(it.configuration_domain);
    const now = new Date().toISOString();
    const tx = db.transaction(() => {
      const version = (db.prepare(`SELECT COALESCE(MAX(configuration_version),0)+1 AS v FROM configuration_change_sets`).get() as { v: number }).v;
      for (const it of items) {
        const before = it.before_json ? JSON.parse(it.before_json) : null;
        const after = JSON.parse(it.after_json);
        // 基线漂移再校验：草稿 before 与真相表当前行必须一致，否则整包回滚
        const current = this.readTruth(db, it.configuration_domain, it.target_key);
        if (this.stable(current) !== this.stable(before)) {
          throw new Error(`基线漂移：目标 ${it.target_key} 在复核期间已被他人修改，变更集已回滚`);
        }
        this.writeTruth(db, it.configuration_domain, it.target_key, after);
      }
      db.prepare(`UPDATE configuration_change_sets
        SET status='APPLIED', configuration_version=?, applied_by=?, applied_by_user_id=?, applied_at=?, updated_at=? WHERE id=?`)
        .run(version, actor.name, actor.userId, now, now, id);
      this.audit('CONFIG_CHANGESET_APPLIED', id, actor.name, { configuration_version: version, items: items.length });
      return version;
    });
    tx();
    return this.getDetail(id)!;
  }

  cloneAsDraft(changeSetId: unknown, actorInput: ActorInput): ChangeSetDetail {
    const db = getDatabase(); const id = nonEmpty(changeSetId, 'changeSetId');
    const head = this.mustHead(db, id);
    const actor = normalizeActor(actorInput);
    this.assertReadable(head, actor);
    const items = this.itemsOf(db, id);
    const detail = this.createDraft(`${head.title}（副本）`, actorInput);
    for (const it of items) {
      const after = JSON.parse(it.after_json);
      this.addItem(detail.id, { configuration_domain: it.configuration_domain, target_key: it.target_key, after: after && after.__deleted__ ? null : after }, actorInput);
    }
    return this.getDetail(detail.id)!;
  }

  /**
   * 退化 auto-applied 登记（§3.3 ①，防审计黑洞）：受管域的**直接编辑** IPC 调用此方法，
   * 把「已经落库」的改动补记为一条 APPLIED 变更集——只留版本与前后快照痕迹，
   * **不写真相表**（真相已由调用方写完，这里再写一次就是双重写入）。
   *
   * V6.4 R3（负责人 2026-08-13 裁定「高风险配置不走变更集」）恢复本实现。此前它被改成
   * 无条件抛 `GOV_HIGH_RISK_AUTO_APPLY_BLOCKED`，而 7 个调用点全都在 `db.transaction()`
   * **内**——于是即便摘掉 `ipc-auth-gate.ts` 的网关拦截，写操作仍会在事务里抛错回滚。
   * 两层堵死是这条路"怎么修都不通"的真正原因，改动这里时务必记住。
   *
   * ── 三条实现约束（都不是风格问题）─────────────────────────────────────────
   * ① **不自开事务**。7 个调用点（`ipc/audit.ts` ×5、`ipc/rule.ts` ×2、`ipc/economics.ts` ×2）
   *    已全部在事务内，用裸 prepare/run 让补记与主写入同生共死：补记失败必须连带主写入
   *    一起回滚，"真相改了、痕迹没留下"正是本方法要防的审计黑洞。
   *    **前置条件：调用方必须已在事务内**，事务外调用会失去该保护。
   * ② **不要求业务职责授权**。直改路径已有 admin + 一次性令牌；在这里再加一道
   *    `assertGovernedAction` 会重演 O64-2 那种"授权层整层不可达"。
   * ③ **不谎报复核**。直改本就没有复核环节，故 `reviewed_by` / `reviewed_at` 一律留空、
   *    `requires_four_eyes` 记 0，`review_note` 明写未经复核。该域按策略本应四眼这件事
   *    不丢——写进 impact_preview 的 `four_eyes_required_by_policy` / `satisfied`。
   *    （旧实现把 `reviewed_by` 填成操作者自己，等于在台账上伪造了一次复核。）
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
    const fourEyesByPolicy = FOUR_EYES_DOMAINS.has(domain);
    const version = (db.prepare(
      `SELECT COALESCE(MAX(configuration_version),0)+1 AS v FROM configuration_change_sets`,
    ).get() as { v: number }).v;
    const preview: ImpactPreview = {
      computed_at: now,
      summary: {
        items: 1,
        four_eyes_required: false,
        flipped_batches: 0,
        security_sensitive: fourEyesByPolicy,
      },
      by_item: [{
        item_id: itemId,
        domain,
        target_key: key,
        diff: this.diffFields(
          (before as Record<string, unknown>) ?? null,
          afterValue as Record<string, unknown>,
        ),
        downstream: {
          auto_applied: true,
          four_eyes_required_by_policy: fourEyesByPolicy,
          four_eyes_satisfied: false,
        },
      }],
    };
    db.prepare(`INSERT INTO configuration_change_sets
      (id,title,status,requires_four_eyes,impact_preview_json,configuration_version,
       requested_by,applied_by,applied_at,review_note,created_at,updated_at)
      VALUES (?,?,'APPLIED',0,?,?,?,?,?,?,?,?)`)
      .run(id, `[直接编辑] ${domain} · ${key}`, JSON.stringify(preview), version,
        actor, actor, now, '直接编辑退化登记：未经复核流程，由操作者的 admin 权限与一次性令牌授权', now, now);
    db.prepare(`INSERT INTO configuration_change_items
      (id,change_set_id,configuration_domain,target_key,before_json,after_json,created_at)
      VALUES (?,?,?,?,?,?,?)`)
      .run(itemId, id, domain, key,
        before == null ? null : JSON.stringify(before), JSON.stringify(afterValue), now);
    this.audit('CONFIG_CHANGESET_AUTO_APPLIED', id, actor, {
      domain, target_key: key, configuration_version: version, four_eyes_required_by_policy: fourEyesByPolicy,
    });
    return id;
  }

  // ── 查询 ─────────────────────────────────────────────────────────────────────
  listChangeSets(status?: unknown, actorInput?: ActorInput): ChangeSetHead[] {
    const db = getDatabase();
    const actor = actorInput === undefined ? null : normalizeActor(actorInput);
    const accessSql = actor && actor.role !== 'admin'
      ? ` AND (status <> 'DRAFT' OR requested_by_user_id = @userId)`
      : '';
    if (status != null) {
      const s = nonEmpty(status, 'status');
      return db.prepare(`SELECT * FROM configuration_change_sets
        WHERE status=@status${accessSql} ORDER BY updated_at DESC`).all({
        status: s, ...(actor && actor.role !== 'admin' ? { userId: actor.userId } : {}),
      }) as ChangeSetHead[];
    }
    if (actor && actor.role !== 'admin') {
      return db.prepare(`SELECT * FROM configuration_change_sets
        WHERE status <> 'DRAFT' OR requested_by_user_id = ? ORDER BY updated_at DESC`).all(actor.userId) as ChangeSetHead[];
    }
    return db.prepare(`SELECT * FROM configuration_change_sets ORDER BY updated_at DESC`).all() as ChangeSetHead[];
  }

  getDetail(changeSetId: unknown, actorInput?: ActorInput): ChangeSetDetail | null {
    const db = getDatabase(); const id = nonEmpty(changeSetId, 'changeSetId');
    const head = db.prepare(`SELECT * FROM configuration_change_sets WHERE id=?`).get(id) as ChangeSetHead | undefined;
    if (!head) return null;
    if (actorInput !== undefined) this.assertReadable(head, normalizeActor(actorInput));
    const items = this.itemsOf(db, id);
    const impact = head.impact_preview_json ? (JSON.parse(head.impact_preview_json) as ImpactPreview) : null;
    return { ...head, items, impact_preview: impact };
  }

  /** 供闭环写清单时读取当前生效配置版本（MAX(configuration_version)）。无 APPLIED 集时为 null。 */
  currentConfigVersion(): number | null {
    const row = getDatabase().prepare(`SELECT MAX(configuration_version) AS v FROM configuration_change_sets`).get() as { v: number | null };
    return row?.v ?? null;
  }

  // ── 内部：头/明细读取与守卫 ─────────────────────────────────────────────────
  private mustHead(db: Database.Database, id: string): ChangeSetHead {
    const head = db.prepare(`SELECT * FROM configuration_change_sets WHERE id=?`).get(id) as ChangeSetHead | undefined;
    if (!head) throw new Error('变更集不存在');
    return head;
  }
  private isRequester(head: ChangeSetHead, actor: NormalizedActor): boolean {
    if (head.requested_by_user_id != null && actor.userId != null) {
      return Number(head.requested_by_user_id) === actor.userId;
    }
    return actor.trustedLegacyCall && head.requested_by === actor.name;
  }
  private assertDraftOwner(head: ChangeSetHead, actor: NormalizedActor): void {
    if (actor.role === 'admin') return;
    if (this.isRequester(head, actor)) return;
    throw new Error('仅变更集发起人或管理员可执行此操作');
  }
  private assertReadable(head: ChangeSetHead, actor: NormalizedActor): void {
    if (head.status !== 'DRAFT' || actor.role === 'admin' || this.isRequester(head, actor)) return;
    throw new Error('无权读取他人的配置变更草稿');
  }
  private assertGovernedAction(actor: NormalizedActor, resourceId: string, action: GovernanceAction): void {
    if (actor.userId == null) {
      throw new GovernanceError('GOV_IDENTIFIED_ACTOR_REQUIRED', '受管配置操作必须使用已认证的用户身份');
    }
    governanceService.assertResourceAccess(
      { userId: actor.userId, name: actor.name, role: actor.role },
      { action, resource_type: 'CONFIGURATION_CHANGE_SET', resource_id: resourceId },
    );
  }
  private itemsOf(db: Database.Database, id: string): ChangeSetItem[] {
    return db.prepare(`SELECT * FROM configuration_change_items WHERE change_set_id=? ORDER BY created_at, id`).all(id) as ChangeSetItem[];
  }
  private assertNoTargetConflict(db: Database.Database, selfId: string, items: ChangeSetItem[]): void {
    for (const it of items) {
      const clash = db.prepare(`SELECT s.id FROM configuration_change_items i JOIN configuration_change_sets s ON s.id=i.change_set_id
        WHERE i.configuration_domain=? AND i.target_key=? AND s.id<>? AND s.status IN ('DRAFT','PENDING_REVIEW','APPROVED') LIMIT 1`)
        .get(it.configuration_domain, it.target_key, selfId) as { id: string } | undefined;
      if (clash) throw new Error(`目标 ${it.target_key} 已被未终结变更集 ${clash.id} 持有，不可并发修改`);
    }
  }

  private audit(action: string, id: string, actor: string, detail: Record<string, unknown>): void {
    auditRepository.writeAuditLog({ action_code: action, action_target_type: 'configuration_change_set', action_target_uuid: id, operator_name: actor, detail_json: JSON.stringify(detail) });
  }

  // ── 真相表读写映射（§2.2）──────────────────────────────────────────────────
  private normalizeAfter(
    db: Database.Database,
    domain: ConfigurationDomain,
    targetKey: string,
    input: Record<string, unknown>,
  ): Record<string, unknown> {
    // 变更集明细是“部分表单 patch”，不是整行替换。已有真相行先作为基线合并，
    // 只有新建行才允许走默认值；这样新增域或新增字段不会再因为 UI 少传一列而静默清空。
    const current = this.readTruth(db, domain, targetKey);
    const patch: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(input)) {
      // 危险键必须**显式**拒绝。合并语义落地前，`{"__proto__":{…}}` 这类载荷之所以被挡下，
      // 靠的是"该域必填字段缺失 → nonEmpty 抛错"这条**偶然**防线；一旦以真相行作基线合并，
      // 缺的字段被补齐，偶然防线就失效了（实测：`v60-external-review-b2` 的
      // "dangerous JSON keys must be rejected" 因此转红）。这里把它变成不依赖字段完整性的硬契约。
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
        throw new Error(`after 含危险键 ${key}，已拒绝`);
      }
      if (value !== undefined) patch[key] = value;
    }
    // 空 patch 必须拒绝，不能当成"什么都不改"。
    // 危险键载荷（如 `{"__proto__":{…}}`）经 IPC 结构化克隆后到达服务端时**已被剥成空对象**，
    // 合并语义落地前它之所以被挡下，靠的是"该域必填字段缺失 → nonEmpty 抛错"；以真相行作基线后
    // 空 patch 会合并出一份完全合法的 after，非法载荷就此静默通过（实测：`v60-external-review-b2`
    // 的 "dangerous JSON keys must be rejected" 转红）。一个不声明任何字段的变更项本身也没有业务意义。
    if (Object.keys(patch).length === 0) {
      throw new Error('after 未声明任何字段，变更项无效');
    }
    const after: Record<string, unknown> = current ? { ...current, ...patch } : patch;
    const existing = current !== null;
    const defaultForNew = (key: string, fallback: unknown): unknown => (
      !existing && (after[key] === undefined || after[key] === null) ? fallback : after[key]
    );
    switch (domain) {
      case 'INDUSTRIAL_LIMIT': {
        const min = num(after.min_value, 'min_value'); const max = num(after.max_value, 'max_value');
        if (min >= max) throw new Error('min_value 必须小于 max_value');
        return { param_code: nonEmpty(after.param_code ?? targetKey, 'param_code', 128), param_name: nonEmpty(after.param_name ?? after.param_code ?? targetKey, 'param_name', 128), min_value: min, max_value: max, unit: after.unit == null ? null : String(after.unit).slice(0, 16), enabled: bit(defaultForNew('enabled', 1)) };
      }
      case 'FIELD_CLASSIFICATION': {
        const cls = String(defaultForNew('classification', 'B'));
        if (!['A', 'B', 'C'].includes(cls)) throw new Error('classification 必须为 A/B/C');
        const category = defaultForNew('field_category', 'process_metric');
        return { field_code: nonEmpty(after.field_code ?? targetKey, 'field_code', 128), field_category: category == null ? null : String(category), classification: cls, restore_whitelist: bit(defaultForNew('restore_whitelist', 0)), external_send_allowed: bit(defaultForNew('external_send_allowed', 1)), notes: after.notes == null ? null : String(after.notes) };
      }
      case 'ECONOMIC_PRICE_BOOK':
        return { field_code: nonEmpty(after.field_code ?? targetKey, 'field_code', 128), coeff_type: String(defaultForNew('coeff_type', 'per_unit_change')), value: num(after.value, 'value'), currency: String(defaultForNew('currency', 'CNY')), note: after.note == null ? null : String(after.note) };
      case 'RULE':
        return { id: after.id == null ? null : num(after.id, 'id'), name: nonEmpty(after.name ?? '', 'name', 128), process_code: after.process_code == null ? null : String(after.process_code), expr_json: typeof after.expr_json === 'string' ? after.expr_json : JSON.stringify(defaultForNew('expr_json', {})), severity: String(defaultForNew('severity', 'hard')), enabled: bit(defaultForNew('enabled', 1)) };
      case 'CONSTRAINT_RULE':
        return {
          rule_code: nonEmpty(after.rule_code ?? '', 'rule_code', 128),
          rule_name: nonEmpty(after.rule_name ?? '', 'rule_name', 256),
          rule_type: nonEmpty(after.rule_type ?? '', 'rule_type', 64),
          target_scope_type: nonEmpty(after.target_scope_type ?? '', 'target_scope_type', 64),
          target_scope_code: nonEmpty(after.target_scope_code ?? '', 'target_scope_code', 128),
          trigger_expression: nonEmpty(after.trigger_expression ?? '', 'trigger_expression', 4000),
          lower_bound: after.lower_bound == null ? null : num(after.lower_bound, 'lower_bound'),
          upper_bound: after.upper_bound == null ? null : num(after.upper_bound, 'upper_bound'),
          priority_level: nonEmpty(defaultForNew('priority_level', 'medium'), 'priority_level', 32),
          hit_action: nonEmpty(after.hit_action ?? '', 'hit_action', 64),
          rule_description: after.rule_description == null ? null : String(after.rule_description).slice(0, 4000),
          enabled: bit(defaultForNew('enabled', 1)),
          pack_id: after.pack_id == null ? null : String(after.pack_id).slice(0, 128),
          source: String(defaultForNew('source', 'manual')).slice(0, 64),
        };
      case 'GRAPH_REVISION': {
        const processCode = nonEmpty(after.process_code ?? '', 'process_code', 128);
        const revisionId = nonEmpty(after.revision_id ?? '', 'revision_id', 256);
        const content = asObj(after.content);
        if (String(content.process_code ?? '') !== processCode) throw new GovernanceError('GOV_TARGET_KEY_MISMATCH', 'GRAPH_REVISION content.process_code 必须与 process_code 一致');
        const computed = contentSha256(content);
        const supplied = String(after.content_sha256 ?? computed).trim().toLowerCase();
        if (!/^[0-9a-f]{64}$/.test(supplied) || supplied !== computed) throw new GovernanceError('GOV_GRAPH_REVISION_HASH_MISMATCH', 'GRAPH_REVISION content_sha256 与内容不一致');
        return { revision_id: revisionId, process_code: processCode, content, content_sha256: supplied };
      }
      default:
        throw new GovernanceError('GOV_DOMAIN_NOT_IMPLEMENTED', `配置域 ${domain} 尚无权威真相表映射`);
    }
  }

  private readTruth(db: Database.Database, domain: ConfigurationDomain, key: string): Record<string, unknown> | null {
    switch (domain) {
      case 'INDUSTRIAL_LIMIT':
        return (db.prepare(`SELECT param_code,param_name,min_value,max_value,unit,enabled FROM industrial_limits WHERE param_code=?`).get(key) as Record<string, unknown> | undefined) ?? null;
      case 'FIELD_CLASSIFICATION':
        return (db.prepare(`SELECT field_code,field_category,classification,restore_whitelist,external_send_allowed,notes FROM field_classification WHERE field_code=?`).get(key) as Record<string, unknown> | undefined) ?? null;
      case 'ECONOMIC_PRICE_BOOK':
        return (db.prepare(`SELECT field_code,coeff_type,value,currency,note FROM field_economics WHERE field_code=?`).get(key) as Record<string, unknown> | undefined) ?? null;
      case 'RULE': {
        const idNum = parseInt(key, 10);
        if (!Number.isFinite(idNum)) return null;
        return (db.prepare(`SELECT id,name,process_code,expr_json,severity,enabled FROM expression_rules WHERE id=?`).get(idNum) as Record<string, unknown> | undefined) ?? null;
      }
      case 'CONSTRAINT_RULE':
        return (db.prepare(`SELECT rule_code,rule_name,rule_type,target_scope_type,target_scope_code,
          trigger_expression,lower_bound,upper_bound,priority_level,hit_action,rule_description,enabled,pack_id,source
          FROM constraint_rules WHERE rule_code=?`).get(key) as Record<string, unknown> | undefined) ?? null;
      case 'GRAPH_REVISION': {
        const row = db.prepare(`SELECT artifact_uid,content_sha256,content_json,status
          FROM artifact_versions WHERE kind='GRAPH_REVISION' AND scope_key=? AND status='ACTIVE'
          ORDER BY created_at DESC, artifact_uid DESC LIMIT 1`).get(key) as {
            artifact_uid: string; content_sha256: string; content_json: string | null; status: string;
          } | undefined;
        if (!row) return null;
        return {
          process_code: key,
          artifact_uid: row.artifact_uid,
          content_sha256: row.content_sha256,
          content: row.content_json ? JSON.parse(row.content_json) : null,
          status: row.status,
        };
      }
      default:
        throw new GovernanceError('GOV_DOMAIN_NOT_IMPLEMENTED', `配置域 ${domain} 尚无权威真相表映射`);
    }
  }

  private writeTruth(db: Database.Database, domain: ConfigurationDomain, key: string, after: Record<string, unknown>): void {
    const deleted = after && after.__deleted__ === true;
    switch (domain) {
      case 'INDUSTRIAL_LIMIT':
        if (deleted) { db.prepare(`DELETE FROM industrial_limits WHERE param_code=?`).run(key); return; }
        db.prepare(`INSERT INTO industrial_limits (param_code,param_name,min_value,max_value,unit,enabled,updated_at)
          VALUES (?,?,?,?,?,?,datetime('now'))
          ON CONFLICT(param_code) DO UPDATE SET param_name=excluded.param_name,min_value=excluded.min_value,max_value=excluded.max_value,unit=excluded.unit,enabled=excluded.enabled,updated_at=excluded.updated_at`)
          .run(key, after.param_name, after.min_value, after.max_value, after.unit ?? null, after.enabled ?? 1);
        return;
      case 'FIELD_CLASSIFICATION':
        if (deleted) { db.prepare(`DELETE FROM field_classification WHERE field_code=?`).run(key); return; }
        db.prepare(`INSERT INTO field_classification (field_code,field_category,classification,restore_whitelist,external_send_allowed,notes,updated_at)
          VALUES (?,?,?,?,?,?,datetime('now'))
          ON CONFLICT(field_code) DO UPDATE SET field_category=excluded.field_category,classification=excluded.classification,restore_whitelist=excluded.restore_whitelist,external_send_allowed=excluded.external_send_allowed,notes=excluded.notes,updated_at=excluded.updated_at`)
          .run(key, after.field_category ?? 'process_metric', after.classification, after.restore_whitelist ?? 0, after.external_send_allowed ?? 1, after.notes ?? null);
        return;
      case 'ECONOMIC_PRICE_BOOK':
        if (deleted) { db.prepare(`DELETE FROM field_economics WHERE field_code=?`).run(key); return; }
        db.prepare(`INSERT INTO field_economics (field_code,coeff_type,value,currency,note,updated_at)
          VALUES (?,?,?,?,?,datetime('now'))
          ON CONFLICT(field_code) DO UPDATE SET coeff_type=excluded.coeff_type,value=excluded.value,currency=excluded.currency,note=excluded.note,updated_at=excluded.updated_at`)
          .run(key, after.coeff_type ?? 'per_unit_change', after.value, after.currency ?? 'CNY', after.note ?? null);
        return;
      case 'RULE': {
        const idNum = parseInt(key, 10);
        if (!Number.isSafeInteger(idNum) || idNum <= 0 || String(idNum) !== key) {
          throw new GovernanceError('GOV_STABLE_TARGET_KEY_REQUIRED', '表达式规则 target_key 必须是受控的正整数 id');
        }
        if (deleted) { db.prepare(`DELETE FROM expression_rules WHERE id=?`).run(idNum); return; }
        if (after.id != null && Number(after.id) !== idNum) {
          throw new GovernanceError('GOV_TARGET_KEY_MISMATCH', '表达式规则 target_key 必须与 after.id 一致');
        }
        if (Number.isFinite(idNum) && db.prepare(`SELECT 1 FROM expression_rules WHERE id=?`).get(idNum)) {
          db.prepare(`UPDATE expression_rules SET name=?,process_code=?,expr_json=?,severity=?,enabled=?,updated_at=datetime('now') WHERE id=?`)
            .run(after.name, after.process_code ?? null, after.expr_json, after.severity ?? 'hard', after.enabled ?? 1, idNum);
        } else {
          db.prepare(`INSERT INTO expression_rules (id,name,process_code,expr_json,severity,enabled,created_at) VALUES (?,?,?,?,?,?,datetime('now'))`)
            .run(idNum, after.name, after.process_code ?? null, after.expr_json, after.severity ?? 'hard', after.enabled ?? 1);
        }
        return;
      }
      case 'CONSTRAINT_RULE':
        if (deleted) { db.prepare(`DELETE FROM constraint_rules WHERE rule_code=?`).run(key); return; }
        if (String(after.rule_code) !== key) {
          throw new GovernanceError('GOV_TARGET_KEY_MISMATCH', '约束规则 target_key 必须与 rule_code 一致');
        }
        db.prepare(`INSERT INTO constraint_rules
          (rule_code,rule_name,rule_type,target_scope_type,target_scope_code,trigger_expression,
           lower_bound,upper_bound,priority_level,hit_action,rule_description,enabled,pack_id,source)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT(rule_code) DO UPDATE SET rule_name=excluded.rule_name,rule_type=excluded.rule_type,
          target_scope_type=excluded.target_scope_type,target_scope_code=excluded.target_scope_code,
          trigger_expression=excluded.trigger_expression,lower_bound=excluded.lower_bound,
          upper_bound=excluded.upper_bound,priority_level=excluded.priority_level,
          hit_action=excluded.hit_action,rule_description=excluded.rule_description,
          enabled=excluded.enabled,pack_id=excluded.pack_id,source=excluded.source`)
          .run(key, after.rule_name, after.rule_type, after.target_scope_type, after.target_scope_code ?? null,
            after.trigger_expression, after.lower_bound ?? null, after.upper_bound ?? null,
            after.priority_level, after.hit_action, after.rule_description ?? null, after.enabled ?? 1,
            after.pack_id ?? null, after.source ?? 'manual');
        return;
      case 'GRAPH_REVISION': {
        if (deleted) throw new GovernanceError('GOV_GRAPH_REVISION_DELETE_BLOCKED', 'GRAPH_REVISION 只能通过新版本替代，不允许删除当前版本');
        if (String(after.process_code) !== key) throw new GovernanceError('GOV_TARGET_KEY_MISMATCH', 'GRAPH_REVISION target_key 必须与 process_code 一致');
        const content = asObj(after.content);
        const computed = contentSha256(content);
        if (computed !== String(after.content_sha256)) throw new GovernanceError('GOV_GRAPH_REVISION_HASH_MISMATCH', 'GRAPH_REVISION 写回前哈希复核失败');
        const uid = artifactVersionService.register({
          kind: 'GRAPH_REVISION', scopeKey: key, content,
          businessRef: `graph_revision:${String(after.revision_id)}`,
          createdBy: 'configuration-change-set',
        }, db);
        artifactVersionService.supersedeOlder('GRAPH_REVISION', key, uid, db);
        return;
      }
      default:
        throw new GovernanceError('GOV_DOMAIN_NOT_IMPLEMENTED', `配置域 ${domain} 尚无权威真相表映射`);
    }
  }

  // ── 影响面（只读）──────────────────────────────────────────────────────────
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

  private downstream(db: Database.Database, domain: ConfigurationDomain, key: string, before: Record<string, unknown> | null, after: Record<string, unknown>): Record<string, unknown> {
    try {
      if (domain === 'INDUSTRIAL_LIMIT') {
        if (after && after.__deleted__ === true) return { flipped_recommendations: 0, note: '删除极值：解除该字段安全硬约束' };
        const nMin = Number(after.min_value); const nMax = Number(after.max_value);
        const oMin = before ? Number(before.min_value) : null; const oMax = before ? Number(before.max_value) : null;
        const rows = db.prepare(`SELECT actual_value AS v FROM task_process_metric_values WHERE field_code=? AND actual_value IS NOT NULL`).all(key) as Array<{ v: number }>;
        let flipped = 0; const examples: number[] = [];
        for (const r of rows) {
          const nowIn = r.v >= nMin && r.v <= nMax;
          const wasIn = oMin == null || oMax == null ? nowIn : (r.v >= oMin && r.v <= oMax);
          if (nowIn !== wasIn) { flipped++; if (examples.length < 5) examples.push(r.v); }
        }
        return { flipped_recommendations: flipped, evaluated_values: rows.length, examples, security_sensitive: false };
      }
      if (domain === 'FIELD_CLASSIFICATION') {
        const order: Record<string, number> = { A: 0, B: 1, C: 2 };
        const loosenClass = before ? order[String(after.classification)] < order[String(before.classification)] : false;
        const openSend = bit(after.external_send_allowed) === 1 && (!before || bit(before.external_send_allowed) === 0);
        const openRestore = bit(after.restore_whitelist) === 1 && (!before || bit(before.restore_whitelist) === 0);
        const sensitive = loosenClass || openSend || openRestore;
        return { flipped_recommendations: 0, security_sensitive: sensitive, loosened_classification: loosenClass, opened_external_send: openSend, opened_restore_whitelist: openRestore };
      }
      if (domain === 'ECONOMIC_PRICE_BOOK') {
        return { flipped_recommendations: 0, note: '仅影响未来经济复算；历史经济快照已封签不漂移（J5）', historical_impact: 0 };
      }
      // RULE：规则改动影响拦截判定；历史建议拦截翻转采样统计成本高，试点期先标注不逐条重跑。
      return { flipped_recommendations: 0, note: '规则改动影响后续拦截判定（影响面按近期建议采样，试点期不逐条重跑）' };
    } catch {
      return { flipped_recommendations: 0, note: '影响面评估跳过（下游数据不可用）' };
    }
  }

  /** 稳定序列化（键排序），供基线漂移比对，避免属性顺序造成的伪差异。 */
  private stable(v: unknown): string {
    if (v == null) return 'null';
    const o = v as Record<string, unknown>;
    return JSON.stringify(Object.keys(o).sort().reduce((acc, k) => { acc[k] = o[k]; return acc; }, {} as Record<string, unknown>));
  }
}

export const configurationChangeSetService = new ConfigurationChangeSetService();
