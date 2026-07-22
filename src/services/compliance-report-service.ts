import { getDatabase } from '../main/database';

export interface ComplianceStats {
  period: { from: string; to: string };
  outbound: {
    total: number;
    desensApplied: number;
    desensRate: number;
    cBlockedFields: number;
    byProviderType: Record<string, number>;
  };
  restore: { operations: number; fields: number };
  highRiskOps: { total: number; byOp: Record<string, number> };
  canary: { mechanism: 'active' | 'inactive'; seedCount: number; detections: number | null };
}

function hasTable(tableName: string): boolean {
  const db = getDatabase();
  const row = db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name=?"
  ).get(tableName);
  return !!row;
}

function pickColumn(tableName: string, candidates: string[]): string | null {
  const db = getDatabase();
  const cols = db.prepare(`PRAGMA table_info(${tableName})`).all() as { name: string }[];
  const names = new Set(cols.map(c => c.name));
  return candidates.find(c => names.has(c)) || null;
}

function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export class ComplianceReportService {
  stats(fromIso: string, toIso: string): ComplianceStats {
    const db = getDatabase();
    const from = String(fromIso || '').trim();
    const to = String(toIso || '').trim();
    if (!from || !to) throw new Error('from/to 不能为空');
    if (from > to) throw new Error('from 不能晚于 to');

    let outboundTotal = 0;
    let desensApplied = 0;
    let cBlockedFields = 0;
    const byProviderType: Record<string, number> = {};
    if (hasTable('outbound_security_audits')) {
      const timeCol = pickColumn('outbound_security_audits', ['created_at', 'approved_at', 'submitted_at']) || 'created_at';
      const row = db.prepare(`
        SELECT COUNT(*) AS total,
               SUM(CASE WHEN COALESCE(desensitization_applied, 0) = 1 THEN 1 ELSE 0 END) AS desens_applied,
               SUM(COALESCE(field_c_blocked_count, 0)) AS c_blocked
          FROM outbound_security_audits
         WHERE ${timeCol} >= ? AND ${timeCol} <= ?
      `).get(from, to) as { total: number; desens_applied: number | null; c_blocked: number | null };
      outboundTotal = Number(row?.total || 0);
      desensApplied = Number(row?.desens_applied || 0);
      cBlockedFields = Number(row?.c_blocked || 0);
      const providerRows = db.prepare(`
        SELECT COALESCE(target_provider_type, 'unknown') AS provider_type, COUNT(*) AS n
          FROM outbound_security_audits
         WHERE ${timeCol} >= ? AND ${timeCol} <= ?
         GROUP BY COALESCE(target_provider_type, 'unknown')
      `).all(from, to) as { provider_type: string; n: number }[];
      for (const r of providerRows) byProviderType[r.provider_type || 'unknown'] = Number(r.n || 0);
    }

    let restoreOperations = 0;
    let restoreFields = 0;
    if (hasTable('restore_audit_logs')) {
      const timeCol = pickColumn('restore_audit_logs', ['created_at', 'restored_at']) || 'created_at';
      const row = db.prepare(`
        SELECT COUNT(*) AS operations, COUNT(DISTINCT field_code) AS fields
          FROM restore_audit_logs
         WHERE ${timeCol} >= ? AND ${timeCol} <= ?
      `).get(from, to) as { operations: number; fields: number };
      restoreOperations = Number(row?.operations || 0);
      restoreFields = Number(row?.fields || 0);
    }

    let highRiskTotal = 0;
    const byOp: Record<string, number> = {};
    if (hasTable('audit_logs')) {
      const rows = db.prepare(`
        SELECT action_code, COUNT(*) AS n
          FROM audit_logs
         WHERE created_at >= ? AND created_at <= ?
           AND (action_code LIKE 'capability_%'
                OR action_code IN ('GRAPH_NODE_ADDED','GRAPH_NODE_DELETED','GRAPH_EDGE_ADDED','GRAPH_EDGE_DELETED',
                                   'HISTORIAN_IMPORT','HISTORIAN_DELETE','INDUSTRY_PACK_IMPORTED',
                                   'CONSTRAINT_RULE_DELETED','DESEN_RULE_DELETED','DATABASE_BACKUP_RESTORED',
                                   'DATABASE_CLEARED','OFFLINE_CDP_EXPORTED'))
         GROUP BY action_code
      `).all(from, to) as { action_code: string; n: number }[];
      for (const r of rows) {
        byOp[r.action_code] = Number(r.n || 0);
        highRiskTotal += Number(r.n || 0);
      }
    }

    const seedCount = this.canarySeedCount();
    return {
      period: { from, to },
      outbound: {
        total: outboundTotal,
        desensApplied,
        desensRate: outboundTotal > 0 ? desensApplied / outboundTotal : 0,
        cBlockedFields,
        byProviderType,
      },
      restore: { operations: restoreOperations, fields: restoreFields },
      highRiskOps: { total: highRiskTotal, byOp },
      canary: { mechanism: seedCount > 0 ? 'active' : 'inactive', seedCount, detections: null },
    };
  }

  buildReportHtml(stats: ComplianceStats, lang = 'zh'): string {
    const en = lang === 'en';
    const L = (zh: string, english: string) => en ? english : zh;
    const pct = (stats.outbound.desensRate * 100).toFixed(1) + '%';
    const providerRows = Object.entries(stats.outbound.byProviderType)
      .map(([k, v]) => `<tr><td>${esc(k)}</td><td>${v}</td></tr>`)
      .join('') || `<tr><td colspan="2">${L('无', 'None')}</td></tr>`;
    const opRows = Object.entries(stats.highRiskOps.byOp)
      .map(([k, v]) => `<tr><td>${esc(k)}</td><td>${v}</td></tr>`)
      .join('') || `<tr><td colspan="2">${L('无', 'None')}</td></tr>`;
    const title = L('数据出境合规报告', 'Outbound Data Compliance Report');
    return `<!doctype html><html lang="${en ? 'en' : 'zh'}"><head><meta charset="utf-8"><title>${esc(title)}</title>
      <style>body{font-family:Arial,"Microsoft YaHei",sans-serif;color:#111827;line-height:1.5}
      h1{font-size:22px}h2{font-size:16px;margin-top:20px}table{width:100%;border-collapse:collapse;margin-top:8px}
      th,td{border:1px solid #d1d5db;padding:6px 8px;text-align:left}.num{font-variant-numeric:tabular-nums}
      .note{color:#6b7280;font-size:12px;margin-top:24px}</style></head><body>
      <h1>${esc(title)}</h1>
      <p>${L('周期', 'Period')}: <span class="num">${esc(stats.period.from)}</span> ${L('至', 'to')} <span class="num">${esc(stats.period.to)}</span></p>
      <h2>${L('外发与脱敏', 'Outbound and desensitization')}</h2>
      <table><thead><tr><th>${L('外发次数', 'Outbound calls')}</th><th>${L('脱敏执行次数', 'Desensitization runs')}</th><th>${L('脱敏执行率', 'Desensitization rate')}</th><th>${L('C 类拦截字段数', 'Class-C fields blocked')}</th></tr></thead>
      <tbody><tr><td class="num">${stats.outbound.total}</td><td class="num">${stats.outbound.desensApplied}</td><td class="num">${pct}</td><td class="num">${stats.outbound.cBlockedFields}</td></tr></tbody></table>
      <h2>${L('外发 Provider 分布', 'Provider distribution')}</h2><table><thead><tr><th>${L('Provider 类型', 'Provider type')}</th><th>${L('次数', 'Count')}</th></tr></thead><tbody>${providerRows}</tbody></table>
      <h2>${L('恢复审计', 'Restore audit')}</h2><table><thead><tr><th>${L('恢复操作次数', 'Restore operations')}</th><th>${L('涉及字段数', 'Fields involved')}</th></tr></thead>
      <tbody><tr><td class="num">${stats.restore.operations}</td><td class="num">${stats.restore.fields}</td></tr></tbody></table>
      <h2>${L('高危操作', 'High-risk operations')}</h2><table><thead><tr><th>${L('操作码', 'Operation code')}</th><th>${L('次数', 'Count')}</th></tr></thead><tbody>${opRows}</tbody></table>
      <h2>${L('金丝雀状态', 'Canary status')}</h2><table><thead><tr><th>${L('机制状态', 'Mechanism')}</th><th>${L('种子规模', 'Seed count')}</th><th>${L('检出统计', 'Detection statistics')}</th></tr></thead>
      <tbody><tr><td>${stats.canary.mechanism === 'active' ? L('启用', 'Active') : L('未启用', 'Inactive')}</td><td class="num">${stats.canary.seedCount}</td><td>${stats.canary.detections === null ? L('机制启用（无检出统计）', 'Active (no detection statistics)') : stats.canary.detections}</td></tr></tbody></table>
      <p class="note">${L('本报告由系统审计数据自动生成，供内部保密合规使用。', 'This report is generated from system audit data for internal confidentiality and compliance use.')}</p>
      </body></html>`;
  }

  private canarySeedCount(): number {
    const db = getDatabase();
    let count = 0;
    if (hasTable('field_classification')) {
      const row = db.prepare(
        "SELECT COUNT(*) AS n FROM field_classification WHERE classification='C' OR external_send_allowed=0"
      ).get() as { n: number } | undefined;
      count += Number(row?.n || 0);
    }
    if (hasTable('cp_graph_nodes')) {
      const row = db.prepare("SELECT COUNT(*) AS n FROM cp_graph_nodes WHERE LENGTH(COALESCE(node_code,'')) >= 4").get() as { n: number } | undefined;
      count += Number(row?.n || 0);
    }
    return count;
  }
}

export const complianceReportService = new ComplianceReportService();
