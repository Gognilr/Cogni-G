import { getDatabase } from '../main/database';
import { nextBusinessCode } from './business-code-service';
import { settingsRepository } from '../repositories/settings-repository';
import { stableContentSha256, WorkflowActor, workflowService } from './workflow-service';
import { EvidenceEnvelope, heuristicEvidence } from './evidence-contract';

// ── V5.0 V5-1 · HAZOP 辅助分析 ─────────────────────────────────────────────
// 定位：选装置区 → 按图谱/规则自动生成 HAZOP 分析底稿（节点×参数×引导词矩阵），
// 预填设计参数/介质危险性提示/既有保护措施；专家补偏差后果与建议 → 导出标准报告。
// 分析结论以专家评审会为准，本服务只作辅助生成，不写危险性结论。

export interface HazopStudy {
  id: number;
  code: string | null;
  title: string;
  process_code: string;
  area_code: string | null;
  status: string;
  created_at: string;
  guideword_coverage_json?: string | null;
  version_no?: number;
  parent_study_id?: number | null;
  approved_by_user_id?: number | null;
  approved_by_name?: string | null;
  approved_at?: string | null;
  content_sha256?: string | null;
  evidence?: EvidenceEnvelope;
}

export interface HazopRow {
  id: number;
  study_id: number;
  node_code: string;
  parameter: string;
  guideword: string;
  deviation: string | null;
  causes: string | null;
  consequences: string | null;
  safeguards: string | null;
  recommendation: string | null;
  risk_rank: string | null;
  ai_prefilled: number;
  reviewed_by_user_id?: number | null;
  reviewed_by_name?: string | null;
  reviewed_at?: string | null;
  updated_at: string;
}

export interface HazopRowPatch {
  causes?: string | null;
  consequences?: string | null;
  safeguards?: string | null;
  recommendation?: string | null;
  risk_rank?: string | null;
}

export type HazopWorkflowAction = 'submit_review' | 'complete_review' | 'approve' | 'return_to_draft';

export type HazopParamKind = 'temperature' | 'pressure' | 'differential_pressure' | 'level' | 'flow' | 'composition';
export type HazopGuideword = 'no' | 'more' | 'less' | 'as well as' | 'part of' | 'reverse' | 'other than';

/** 标准七引导词：英文 key 用标准 HAZOP 原词，展示层可直接取中英文名称/说明。 */
export const HAZOP_GUIDEWORDS: Record<HazopGuideword, { zhName: string; zhDescription: string; enName: string; enDescription: string }> = {
  no: { zhName: '无', zhDescription: '设计意图完全未实现或参数中断。', enName: 'No', enDescription: 'The design intent is not achieved or the parameter is absent.' },
  more: { zhName: '过量', zhDescription: '参数量值高于设计意图。', enName: 'More', enDescription: 'The parameter magnitude is above the design intent.' },
  less: { zhName: '过少', zhDescription: '参数量值低于设计意图。', enName: 'Less', enDescription: 'The parameter magnitude is below the design intent.' },
  'as well as': { zhName: '伴随', zhDescription: '除设计意图外伴随出现额外物质、能量或现象。', enName: 'As well as', enDescription: 'An additional material, energy, or phenomenon is present.' },
  'part of': { zhName: '部分', zhDescription: '设计意图仅部分实现，组成或路径不完整。', enName: 'Part of', enDescription: 'Only part of the design intent, composition, or path is achieved.' },
  reverse: { zhName: '反向', zhDescription: '方向或压差方向与设计意图相反。', enName: 'Reverse', enDescription: 'The direction or differential-pressure direction is opposite to design intent.' },
  'other than': { zhName: '异常替代', zhDescription: '出现与设计意图不同的物质、状态或操作。', enName: 'Other than', enDescription: 'A different material, state, or operation occurs instead of the design intent.' },
};

// 默认适用矩阵：量值类优先 more/less；no 不用于温度；reverse 仅流量/压差；
// 组成/物料类才评估伴随、部分与异常替代。可由 app_settings 的 hazop_guideword_matrix_json 覆盖。
export const GUIDEWORD_MAP: Record<HazopParamKind, HazopGuideword[]> = {
  temperature: ['more', 'less'],
  pressure: ['more', 'less', 'no'],
  differential_pressure: ['more', 'less', 'no', 'reverse'],
  level: ['more', 'less', 'no'],
  flow: ['no', 'more', 'less', 'as well as', 'part of', 'reverse', 'other than'],
  composition: ['as well as', 'part of', 'other than'],
};
export const HAZOP_GUIDEWORD_MATRIX_SETTING = 'hazop_guideword_matrix_json';

// field_dictionary.standard_field_type → 参数分类。命中才参与 HAZOP 矩阵。
const STD_TYPE_TO_PARAM: Record<string, HazopParamKind> = {
  temperature: 'temperature',
  temp: 'temperature',
  pressure: 'pressure',
  differential_pressure: 'differential_pressure',
  pressure_difference: 'differential_pressure',
  pressure_diff: 'differential_pressure',
  dp: 'differential_pressure',
  flow: 'flow',
  flowrate: 'flow',
  flow_rate: 'flow',
  level: 'level',
  liquid_level: 'level',
  composition: 'composition',
  concentration: 'composition',
  component: 'composition',
};

interface NodeRow {
  node_id: string;
  node_code: string | null;
  display_name: string;
}

interface MetricRow {
  field_code: string;
  field_name: string | null;
  standard_field_type: string | null;
}

interface EdgeRow {
  from_node: string;
  to_node: string;
  medium: string | null;
  design_pressure: number | null;
  design_temperature: number | null;
}

interface SubstanceRow {
  fluid: string;
  aliases_json: string | null;
  lel_vol_pct: number | null;
  uel_vol_pct: number | null;
  flash_point_c: number | null;
  autoignition_c: number | null;
  tlv_ppm: number | null;
  idlh_ppm: number | null;
  hazard_class: string | null;
}

function normKey(s: string): string {
  return String(s || '').toLowerCase().replace(/\s+/g, '');
}

export class HazopService {
  /**
   * 生成 HAZOP 底稿。算法（卡片第 228 行六步）：
   * ① 取区内节点 + 关联边；② 每节点绑定测点过滤温度/压力/流量/液位四类参数；
   * ③ 参数×引导词全组合成行；④ safeguards 预填=命中 constraint_rules + industrial_limits 区间；
   * ⑤ consequences 候选=边 medium 匹配 substance_safety_props 危险性一句话（只作提示前缀）；
   * ⑥ causes 候选=causal_edges 中 child≈该参数字段的 parent 列表。单事务落库。
   */
  generateStudy(processCode: string, areaCode: string | undefined, title: string): { studyId: number; rowCount: number; coverage: Partial<Record<HazopParamKind, HazopGuideword[]>> } {
    const pc = String(processCode || '').trim();
    const ac = areaCode == null ? null : String(areaCode).trim() || null;
    const ttl = String(title || '').trim();
    if (!pc) throw new Error('process_code 不能为空');
    if (!ttl) throw new Error('研究标题不能为空');

    const db = getDatabase();

    // ① 区内节点
    let nodeSql = 'SELECT node_id, node_code, display_name FROM cp_graph_nodes WHERE is_active = 1 AND process_code = ?';
    const nodeArgs: unknown[] = [pc];
    if (ac) { nodeSql += ' AND parent_area_code = ?'; nodeArgs.push(ac); }
    nodeSql += ' ORDER BY created_at ASC';
    const nodes = db.prepare(nodeSql).all(...nodeArgs) as NodeRow[];
    if (nodes.length === 0) throw new Error('该工艺/装置区下没有活跃节点，无法生成 HAZOP 底稿');

    const nodeIds = new Set(nodes.map(n => n.node_id));

    // ① 关联边（两端都在区内的边，取介质/设计参数）
    const edges = (db.prepare(
      'SELECT from_node, to_node, medium, design_pressure, design_temperature FROM cp_graph_edges WHERE is_active = 1'
    ).all() as EdgeRow[]).filter(e => nodeIds.has(e.from_node) || nodeIds.has(e.to_node));

    // ⑤ 预载可燃/有毒物质别名索引（匹配范式对齐 rule-engine GLOBAL-FLAMMABILITY-MARGIN）
    const substances = db.prepare(
      'SELECT fluid, aliases_json, lel_vol_pct, uel_vol_pct, flash_point_c, autoignition_c, tlv_ppm, idlh_ppm, hazard_class FROM substance_safety_props WHERE enabled = 1'
    ).all() as SubstanceRow[];
    const aliasIndex = new Map<string, SubstanceRow>();
    for (const s of substances) {
      aliasIndex.set(normKey(s.fluid), s);
      let aliases: string[] = [];
      try { const a = JSON.parse(s.aliases_json || '[]'); if (Array.isArray(a)) aliases = a; } catch { /* 损坏别名忽略 */ }
      for (const al of aliases) if (al) aliasIndex.set(normKey(String(al)), s);
    }
    const matchMedium = (medium: string | null): SubstanceRow | null => {
      const k = normKey(medium || '');
      if (!k) return null;
      if (aliasIndex.has(k)) return aliasIndex.get(k)!;
      for (const [ak, row] of aliasIndex) { if (ak.length >= 2 && k.includes(ak)) return row; }
      return null;
    };

    // 每个节点关联的介质危险性提示（取该节点相连边的介质，去重）
    const nodeHazardHints = new Map<string, string[]>();
    for (const e of edges) {
      const sub = matchMedium(e.medium);
      if (!sub) continue;
      const hint = this.buildHazardHint(e.medium || sub.fluid, sub);
      for (const nid of [e.from_node, e.to_node]) {
        if (!nodeIds.has(nid)) continue;
        const arr = nodeHazardHints.get(nid) || [];
        if (arr.indexOf(hint) === -1) arr.push(hint);
        nodeHazardHints.set(nid, arr);
      }
    }

    const now = new Date().toISOString();
    const guidewordMatrix = this.getGuidewordMatrix();
    const tx = db.transaction(() => {
      const code = nextBusinessCode('hazop_studies', 'HAZOP');
      const coverage: Partial<Record<HazopParamKind, HazopGuideword[]>> = {};
      const studyRes = db.prepare(
        'INSERT INTO hazop_studies (code, title, process_code, area_code, status, created_at, guideword_coverage_json) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).run(code, ttl, pc, ac, 'draft', now, '{}');
      const studyId = Number(studyRes.lastInsertRowid);

      const insertRow = db.prepare(`
        INSERT INTO hazop_rows
          (study_id, node_code, parameter, guideword, deviation, causes, consequences, safeguards, risk_rank, ai_prefilled, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
      `);

      let rowCount = 0;
      for (const node of nodes) {
        const nodeCode = node.node_code || node.display_name || node.node_id;
        const metrics = this.listNodeParams(node.node_id);
        const hazardHints = nodeHazardHints.get(node.node_id) || [];
        for (const m of metrics) {
          const paramKind = STD_TYPE_TO_PARAM[normKey(m.standard_field_type || '')];
          if (!paramKind) continue;
          const guidewords = guidewordMatrix[paramKind];
          if (guidewords.length > 0) coverage[paramKind] = guidewords;
          const paramLabel = m.field_name || m.field_code;
          for (const gw of guidewords) {
            const deviation = this.buildDeviation(paramLabel, gw);
            const causes = this.buildCausesCandidate(m.field_code);
            const consequences = hazardHints.length ? hazardHints.join('；') : null;
            const safeguards = this.buildSafeguards(node.node_id, node.node_code, m.field_code);
            const riskRank = this.buildRiskRank(m.field_code, gw, consequences, safeguards);
            insertRow.run(studyId, nodeCode, paramLabel, gw, deviation, causes, consequences, safeguards, riskRank, now);
            rowCount++;
          }
        }
      }
      db.prepare('UPDATE hazop_studies SET guideword_coverage_json = ? WHERE id = ?')
        .run(JSON.stringify(coverage), studyId);
      return { studyId, rowCount, coverage };
    });
    return tx();
  }

  /** 返回生效矩阵；仅接受已注册参数类与标准七引导词，损坏配置安全回退默认值。 */
  getGuidewordMatrix(): Record<HazopParamKind, HazopGuideword[]> {
    const result = Object.fromEntries(Object.entries(GUIDEWORD_MAP).map(([k, v]) => [k, [...v]])) as Record<HazopParamKind, HazopGuideword[]>;
    const raw = settingsRepository.get(HAZOP_GUIDEWORD_MATRIX_SETTING);
    if (!raw) return result;
    try {
      const configured = JSON.parse(raw) as unknown;
      if (!configured || typeof configured !== 'object' || Array.isArray(configured)) return result;
      for (const kind of Object.keys(GUIDEWORD_MAP) as HazopParamKind[]) {
        const candidate = (configured as Record<string, unknown>)[kind];
        if (!Array.isArray(candidate)) continue;
        const guidewords = candidate.filter((g): g is HazopGuideword => typeof g === 'string' && Object.prototype.hasOwnProperty.call(HAZOP_GUIDEWORDS, g));
        if (guidewords.length === candidate.length) result[kind] = Array.from(new Set(guidewords));
      }
    } catch { /* 损坏配置不影响安全分析，使用默认矩阵 */ }
    return result;
  }

  updateRow(rowId: number, patch: HazopRowPatch, actor?: WorkflowActor): { id: number } {
    const rid = parseInt(String(rowId), 10);
    if (!Number.isFinite(rid) || rid <= 0) throw new Error('rowId 不合法');
    const db = getDatabase();
    const existing = db.prepare('SELECT * FROM hazop_rows WHERE id = ?').get(rid) as HazopRow | undefined;
    if (!existing) throw new Error('HAZOP 行不存在');
    const study = db.prepare('SELECT status FROM hazop_studies WHERE id = ?').get(existing.study_id) as { status: string } | undefined;
    if (!study) throw new Error('HAZOP 研究不存在');
    if (study.status === 'approved') {
      const err = new Error('已批准的 HAZOP 研究不可直接编辑，请复制为新研究版本') as Error & { code?: string };
      err.code = 'IMMUTABLE_APPROVED';
      throw err;
    }

    const cols: string[] = [];
    const vals: unknown[] = [];
    const fields: Array<keyof HazopRowPatch> = ['causes', 'consequences', 'safeguards', 'recommendation', 'risk_rank'];
    for (const f of fields) {
      if (Object.prototype.hasOwnProperty.call(patch, f)) {
        cols.push(`${f} = ?`);
        vals.push(patch[f] == null ? null : String(patch[f]));
      }
    }
    // 专家改后置 ai_prefilled=0（留痕"人已复核"）
    cols.push('ai_prefilled = 0');
    if (actor) {
      cols.push('reviewed_by_user_id = ?');
      vals.push(actor.userId == null ? null : actor.userId);
      cols.push('reviewed_by_name = ?');
      vals.push(String(actor.name || '').trim() || '系统');
      cols.push('reviewed_at = ?');
      vals.push(new Date().toISOString());
    }
    cols.push(`updated_at = ?`);
    vals.push(new Date().toISOString());
    vals.push(rid);
    db.prepare(`UPDATE hazop_rows SET ${cols.join(', ')} WHERE id = ?`).run(...vals);
    return { id: rid };
  }

  /**
   * HAZOP 研究级状态机。批准前必须每行均由人工复核；批准时以完整研究内容计算 hash 并与动作日志原子绑定。
   */
  transitionStudy(studyIdRaw: unknown, action: HazopWorkflowAction, actor: WorkflowActor, note?: string | null): HazopStudy {
    const studyId = parseInt(String(studyIdRaw), 10);
    if (!Number.isFinite(studyId) || studyId <= 0) throw new Error('studyId 不合法');
    const study = this.getStudy(studyId);
    if (!study) throw new Error('HAZOP 研究不存在');
    const transitions: Record<HazopWorkflowAction, { from: string[]; to: string }> = {
      submit_review: { from: ['draft'], to: 'in_review' },
      complete_review: { from: ['in_review'], to: 'reviewed' },
      approve: { from: ['reviewed'], to: 'approved' },
      return_to_draft: { from: ['in_review', 'reviewed'], to: 'draft' },
    };
    const rule = transitions[action];
    if (!rule || !rule.from.includes(study.status)) {
      const err = new Error(`非法 HAZOP 状态跳转：${study.status} → ${action}`) as Error & { code?: string };
      err.code = 'BAD_STATE';
      throw err;
    }
    if ((action === 'complete_review' || action === 'approve') && study.rows.some(row => !row.reviewed_at || !row.reviewed_by_name)) {
      const err = new Error('尚有 HAZOP 行未由人工复核，不能进入下一状态') as Error & { code?: string };
      err.code = 'REVIEW_INCOMPLETE';
      throw err;
    }
    const content = {
      id: study.id, code: study.code, title: study.title, process_code: study.process_code,
      area_code: study.area_code, version_no: study.version_no || 1,
      guideword_coverage_json: study.guideword_coverage_json || null,
      rows: study.rows.map(row => ({
        id: row.id, node_code: row.node_code, parameter: row.parameter, guideword: row.guideword,
        deviation: row.deviation, causes: row.causes, consequences: row.consequences,
        safeguards: row.safeguards, recommendation: row.recommendation, risk_rank: row.risk_rank,
        reviewed_by_user_id: row.reviewed_by_user_id || null, reviewed_by_name: row.reviewed_by_name || null,
        reviewed_at: row.reviewed_at || null,
      })),
    };
    workflowService.transition({
      entityType: 'hazop_study', entityId: studyId, action,
      fromStatus: study.status, toStatus: rule.to, actor, note: note == null ? null : String(note), content,
      update: (db) => {
        if (action === 'approve') {
          const result = db.prepare(`
            UPDATE hazop_studies
               SET status = ?, approved_by_user_id = ?, approved_by_name = ?, approved_at = datetime('now'),
                   content_sha256 = ?
             WHERE id = ? AND status = ?
          `).run(rule.to, actor.userId == null ? null : actor.userId, actor.name, stableContentSha256(content), studyId, study.status);
          if (result.changes !== 1) throw new Error('HAZOP 状态已被并发修改');
          return;
        }
        const result = db.prepare('UPDATE hazop_studies SET status = ? WHERE id = ? AND status = ?')
          .run(rule.to, studyId, study.status);
        if (result.changes !== 1) throw new Error('HAZOP 状态已被并发修改');
      },
    });
    return this.getStudy(studyId)!;
  }

  /** 已批准 HAZOP 只能复制为新草稿修订，不允许原地覆盖历史研究或审批 hash。 */
  createRevision(studyIdRaw: unknown, actor: WorkflowActor): HazopStudy {
    const studyId = parseInt(String(studyIdRaw), 10);
    if (!Number.isFinite(studyId) || studyId <= 0) throw new Error('studyId 不合法');
    const source = this.getStudy(studyId);
    if (!source) throw new Error('HAZOP 研究不存在');
    if (source.status !== 'approved') throw new Error('仅已批准 HAZOP 研究可以创建修订版本');
    const db = getDatabase();
    let revisionId = 0;
    db.transaction(() => {
      const code = nextBusinessCode('hazop_studies', 'HAZOP');
      const result = db.prepare(`
        INSERT INTO hazop_studies (code, title, process_code, area_code, status, created_at, guideword_coverage_json, version_no, parent_study_id)
        VALUES (?, ?, ?, ?, 'draft', datetime('now'), ?, ?, ?)
      `).run(code, source.title, source.process_code, source.area_code || null, source.guideword_coverage_json || null,
        Number(source.version_no || 1) + 1, source.id);
      revisionId = Number(result.lastInsertRowid);
      const insertRow = db.prepare(`
        INSERT INTO hazop_rows (study_id, node_code, parameter, guideword, deviation, causes, consequences, safeguards, recommendation, risk_rank, ai_prefilled, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, datetime('now'))
      `);
      for (const row of source.rows) insertRow.run(revisionId, row.node_code, row.parameter, row.guideword, row.deviation,
        row.causes, row.consequences, row.safeguards, row.recommendation, row.risk_rank);
      workflowService.transition({
        entityType: 'hazop_study', entityId: revisionId, action: 'create_revision', fromStatus: 'approved', toStatus: 'draft', actor,
        content: { source_study_id: source.id, source_content_sha256: source.content_sha256 || null, version_no: Number(source.version_no || 1) + 1 },
        update: () => { /* 新草稿已在同一外层事务插入；日志失败会回滚全部。 */ },
      });
    })();
    return this.getStudy(revisionId)!;
  }

  listStudies(): Array<HazopStudy & { row_count: number; reviewed_count: number }> {
    return getDatabase().prepare(`
      SELECT s.*,
             (SELECT COUNT(*) FROM hazop_rows r WHERE r.study_id = s.id) AS row_count,
             (SELECT COUNT(*) FROM hazop_rows r WHERE r.study_id = s.id AND r.ai_prefilled = 0) AS reviewed_count
        FROM hazop_studies s
       ORDER BY s.created_at DESC, s.id DESC
    `).all() as Array<HazopStudy & { row_count: number; reviewed_count: number }>;
  }

  getStudy(id: number): (HazopStudy & { rows: HazopRow[] }) | null {
    const sid = parseInt(String(id), 10);
    if (!Number.isFinite(sid) || sid <= 0) return null;
    const db = getDatabase();
    const study = db.prepare('SELECT * FROM hazop_studies WHERE id = ?').get(sid) as HazopStudy | undefined;
    if (!study) return null;
    const rows = db.prepare('SELECT * FROM hazop_rows WHERE study_id = ? ORDER BY node_code ASC, id ASC').all(sid) as HazopRow[];
    return { ...study, rows, evidence: heuristicEvidence('适用于该工艺/区域、图谱参数与引导词覆盖范围的 HAZOP 底稿；风险排序和后果结论须经专家评审会确认。', rows.filter(r => !!r.reviewed_at).length) };
  }

  deleteStudy(id: number): { id: number } {
    const sid = parseInt(String(id), 10);
    if (!Number.isFinite(sid) || sid <= 0) throw new Error('id 不合法');
    const db = getDatabase();
    const tx = db.transaction(() => {
      db.prepare('DELETE FROM hazop_rows WHERE study_id = ?').run(sid);
      db.prepare('DELETE FROM hazop_studies WHERE id = ?').run(sid);
    });
    tx();
    return { id: sid };
  }

  /** 拼标准 HAZOP 表格 HTML（前端调 report:exportDoc）。lang='en' 时表头英文。 */
  buildReportHtml(studyId: number, lang: string): string {
    const detail = this.getStudy(studyId);
    if (!detail) throw new Error('HAZOP 研究不存在');
    const en = lang === 'en';
    const esc = (v: unknown): string => String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const L = en
      ? { title: 'HAZOP Study Worksheet', node: 'Node', param: 'Parameter', guide: 'Guide Word', dev: 'Deviation', cause: 'Causes', cons: 'Consequences', safe: 'Safeguards', rec: 'Recommendation', risk: 'Risk', reviewed: 'Reviewed', ai: 'AI Draft', coverage: 'Guideword coverage evaluated in this study', disclaimer: 'This worksheet is auto-generated by the system from the process graph and rules. Conclusions are subject to the expert HAZOP review meeting.' }
      : { title: 'HAZOP 分析工作表', node: '节点', param: '参数', guide: '引导词', dev: '偏差', cause: '原因', cons: '后果', safe: '保护措施', rec: '建议', risk: '风险', reviewed: '已复核', ai: 'AI 预填', coverage: '本次评估的参数类 × 引导词覆盖范围', disclaimer: '本底稿由系统按图谱与规则自动生成，分析结论以专家评审会为准。' };
    const coverage = this.parseCoverage(detail.guideword_coverage_json);
    const coverageHtml = Object.entries(coverage).map(([kind, guidewords]) => {
      const labels = guidewords.map(g => {
        const meta = HAZOP_GUIDEWORDS[g];
        return esc(en ? `${meta.enName} (${meta.enDescription})` : `${meta.zhName}（${meta.zhDescription}）`);
      }).join('；');
      return `<li><strong>${esc(this.paramKindLabel(kind as HazopParamKind, en))}</strong>：${labels}</li>`;
    }).join('') || `<li>${esc(en ? 'No coverage snapshot recorded for this legacy study.' : '历史研究未记录覆盖快照。')}</li>`;

    const rowsHtml = detail.rows.map(r => `<tr>
      <td>${esc(r.node_code)}</td>
      <td>${esc(r.parameter)}</td>
      <td>${esc(r.guideword)}</td>
      <td>${esc(r.deviation)}</td>
      <td>${esc(r.causes)}</td>
      <td>${esc(r.consequences)}</td>
      <td>${esc(r.safeguards)}</td>
      <td>${esc(r.recommendation)}</td>
      <td>${esc(r.risk_rank)}</td>
      <td>${r.ai_prefilled ? L.ai : L.reviewed}</td>
    </tr>`).join('');

    return `<div style="font-family:Arial,Helvetica,sans-serif">
      <h2>${esc(detail.title)} — ${L.title}</h2>
      <p>process_code: ${esc(detail.process_code)}${detail.area_code ? ' · area: ' + esc(detail.area_code) : ''} · ${esc(detail.created_at)}</p>
      <h3>${L.coverage}</h3><ul>${coverageHtml}</ul>
      <p><strong>${en ? 'Evidence level' : '证据等级'}:</strong> ${en ? 'Heuristic' : '启发式'}; ${en ? 'reviewed rows' : '已人工复核行'}: ${detail.evidence?.sample_count ?? 0}. ${en ? 'Risk ranking is not a final safety conclusion; expert HAZOP review is required.' : '风险排序不构成最终安全结论，必须经专家 HAZOP 评审。'}</p>
      <table border="1" cellspacing="0" cellpadding="4" style="border-collapse:collapse;font-size:12px;width:100%">
        <thead><tr>
          <th>${L.node}</th><th>${L.param}</th><th>${L.guide}</th><th>${L.dev}</th>
          <th>${L.cause}</th><th>${L.cons}</th><th>${L.safe}</th><th>${L.rec}</th><th>${L.risk}</th><th></th>
        </tr></thead>
        <tbody>${rowsHtml}</tbody>
      </table>
      <p style="margin-top:12px;color:#666;font-size:11px">${L.disclaimer}</p>
    </div>`;
  }

  // ── 内部工具 ───────────────────────────────────────────────────────────────

  private listNodeParams(nodeId: string): MetricRow[] {
    return getDatabase().prepare(`
      SELECT m.field_code, d.field_name, d.standard_field_type
        FROM cp_graph_node_metrics m
        JOIN field_dictionary d ON d.field_code = m.field_code
       WHERE m.node_id = ?
       ORDER BY m.sort_order, m.id
    `).all(nodeId) as MetricRow[];
  }

  private buildDeviation(paramLabel: string, guideword: string): string {
    const map: Record<string, string> = {
      more: `${paramLabel} 高于设计值`,
      less: `${paramLabel} 低于设计值`,
      no: `${paramLabel} 中断/无`,
      'as well as': `${paramLabel} 伴随额外物质/能量/现象`,
      reverse: `${paramLabel} 反向`,
      'part of': `${paramLabel} 仅部分实现`,
      'other than': `${paramLabel} 异常替代`,
    };
    return map[guideword] || `${paramLabel} ${guideword}`;
  }

  private buildHazardHint(mediumLabel: string, sub: SubstanceRow): string {
    const parts: string[] = [];
    if (sub.lel_vol_pct != null && sub.uel_vol_pct != null) parts.push(`燃爆区间 ${sub.lel_vol_pct}%–${sub.uel_vol_pct}%(vol)`);
    if (sub.flash_point_c != null) parts.push(`闪点 ${sub.flash_point_c}℃`);
    if (sub.autoignition_c != null) parts.push(`自燃点 ${sub.autoignition_c}℃`);
    if (sub.tlv_ppm != null) parts.push(`TLV ${sub.tlv_ppm}ppm`);
    if (sub.idlh_ppm != null) parts.push(`IDLH ${sub.idlh_ppm}ppm`);
    const detail = parts.length ? '（' + parts.join('，') + '）' : '';
    return `介质 ${mediumLabel} 危险性提示${detail}`;
  }

  /** ⑥ causes 候选：causal_edges 反向递归遍历 child→parent，按路径概率衰减排序。 */
  private buildCausesCandidate(fieldCode: string): string | null {
    const rows = getDatabase().prepare(`
      WITH RECURSIVE rev(parent, child, prob, depth, path) AS (
        SELECT parent, child, COALESCE(p_value, 0.5), 1, child || '<-' || parent
          FROM causal_edges WHERE child = ?
        UNION ALL
        SELECT e.parent, e.child, rev.prob * COALESCE(e.p_value, 0.5), rev.depth + 1, rev.path || '<-' || e.parent
          FROM causal_edges e
          JOIN rev ON e.child = rev.parent
         WHERE rev.depth < 3 AND instr(rev.path, e.parent) = 0
      )
      SELECT parent, MAX(prob) AS score, MIN(depth) AS depth
        FROM rev
       GROUP BY parent
       ORDER BY score DESC, depth ASC
       LIMIT 8
    `).all(fieldCode) as Array<{ parent: string; score: number; depth: number }>;
    if (!rows.length) return null;
    return '可能原因（因果反向遍历）：' + rows.map(p => `${p.parent}(p≈${Number(p.score).toFixed(2)}, ${p.depth}跳)`).join('、');
  }

  private buildRiskRank(fieldCode: string, guideword: string, consequences: string | null, safeguards: string | null): string {
    const db = getDatabase();
    const causal = db.prepare('SELECT MAX(COALESCE(p_value, 0.5)) AS p FROM causal_edges WHERE child = ?')
      .get(fieldCode) as { p: number | null } | undefined;
    const p = Number(causal?.p ?? 0.35);
    let likelihood = p >= 0.8 ? 5 : p >= 0.6 ? 4 : p >= 0.4 ? 3 : p >= 0.2 ? 2 : 1;
    if (guideword === 'no' || guideword === 'reverse') likelihood = Math.min(5, likelihood + 1);
    let severity = 2;
    const text = `${consequences || ''} ${safeguards || ''}`;
    if (/IDLH|自燃|燃爆|爆|毒|block|硬限位|联锁/.test(text)) severity = 5;
    else if (/闪点|高温|高压|critical|红线/.test(text)) severity = 4;
    else if (/报警|波动|warn|质量/.test(text)) severity = 3;
    if (safeguards && /联锁|独立|SIS/.test(safeguards)) likelihood = Math.max(1, likelihood - 1);
    const score = severity * likelihood;
    const rank = score >= 16 ? 'high' : score >= 8 ? 'medium' : 'low';
    return `S${severity}-L${likelihood}-${rank}`;
  }

  /** ④ safeguards：命中 constraint_rules（target_scope_code = node/field）+ industrial_limits 区间。 */
  private buildSafeguards(nodeId: string, nodeCode: string | null, fieldCode: string): string | null {
    const db = getDatabase();
    const parts: string[] = [];
    const scopeCodes = [fieldCode, nodeId];
    if (nodeCode) scopeCodes.push(nodeCode);
    const placeholders = scopeCodes.map(() => '?').join(', ');
    const rules = db.prepare(
      `SELECT rule_name, hit_action FROM constraint_rules WHERE enabled = 1 AND target_scope_code IN (${placeholders})`
    ).all(...scopeCodes) as Array<{ rule_name: string; hit_action: string }>;
    for (const r of rules) parts.push(`规则「${r.rule_name}」(${r.hit_action})`);

    const lim = db.prepare(
      'SELECT min_value, max_value, unit FROM industrial_limits WHERE enabled = 1 AND param_code = ?'
    ).get(fieldCode) as { min_value: number; max_value: number; unit: string | null } | undefined;
    if (lim) parts.push(`硬限位 ${lim.min_value}~${lim.max_value}${lim.unit || ''}`);

    return parts.length ? parts.join('；') : null;
  }

  private parseCoverage(raw: string | null | undefined): Partial<Record<HazopParamKind, HazopGuideword[]>> {
    if (!raw) return {};
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const coverage: Partial<Record<HazopParamKind, HazopGuideword[]>> = {};
      for (const kind of Object.keys(GUIDEWORD_MAP) as HazopParamKind[]) {
        const value = parsed[kind];
        if (Array.isArray(value)) coverage[kind] = value.filter((g): g is HazopGuideword => typeof g === 'string' && Object.prototype.hasOwnProperty.call(HAZOP_GUIDEWORDS, g));
      }
      return coverage;
    } catch { return {}; }
  }

  private paramKindLabel(kind: HazopParamKind, en: boolean): string {
    const labels: Record<HazopParamKind, [string, string]> = {
      temperature: ['温度', 'Temperature'], pressure: ['压力', 'Pressure'], differential_pressure: ['压差', 'Differential pressure'],
      level: ['液位', 'Level'], flow: ['流量', 'Flow'], composition: ['组成/浓度', 'Composition/concentration'],
    };
    return labels[kind][en ? 1 : 0];
  }
}

export const hazopService = new HazopService();
