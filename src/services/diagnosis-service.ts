import { getDatabase } from '../main/database';
import { mlBridgeService } from './ml-bridge-service';
import { normalizeRelativeSuspicion } from './diagnosis-score';
import { EvidenceEnvelope, heuristicEvidence, insufficientEvidence } from './evidence-contract';

// ── V5-7 异常诊断向导（根因反推）─────────────────────────────────────────────
// 把 causal_edges 从"驳回→CPT 更新"的单向用法，变成可交互的反向诊断工具：
// 用户勾选症状（异常指标节点）→ 沿 BBN 因果网 child→parent 反向 BFS 排序可能根因 →
// 每个根因挂"最强路径链 + 逐边 p_value + 样本数"（诚实性优先，不夸大）+ 历史相似案例。
//
// BBN 节点命名口径：写入侧（ipc/rule.ts decideRecommendation → 驳回标签）以
//   parent = tag.category（驳回大类，如"设备限制"）/ child = tag.label（子项，如"温度异常"）
//   构建 causal_edges，节点名 = 自由中文文本（非 field_code）。故症状项主源 =
//   causal_edges 的 DISTINCT child；辅以 field_dictionary 温度/压力/质量类字段的异常语义
//   （节点名对齐 field_name，供用户从常用异常指标直接勾选）。

const MAX_DEPTH = 4;               // 反向 BFS 深度上限
const WEAK_SAMPLE_THRESHOLD = 5;   // sample_count 总和 < 5 → weak_evidence
const NOISY_OR_LEAK = 0.03;        // O3#5：noisy-OR 背景泄漏项（未被任何根因覆盖的症状仍有极小背景概率）

type CategoryGroup = 'causal' | 'temperature' | 'pressure' | 'quality';

export interface SymptomItem {
  name: string;       // 节点名（= causal_edges.child 或 field_dictionary.field_name）
  group: CategoryGroup;
  field_code?: string;
  matched_by: 'field_code' | 'text';
}

export interface SymptomGroups {
  causal: SymptomItem[];       // 因果网中出现过的症状节点
  temperature: SymptomItem[];  // 温度类字段
  pressure: SymptomItem[];     // 压力类字段
  quality: SymptomItem[];      // 质量类字段
}

export interface AlignmentSuggestion {
  tag_text: string;
  occurrence_count: number;
  candidates: Array<{ field_code: string; field_name: string }>;
}

export interface DiagPathEdge {
  parent: string;
  child: string;
  p_value: number;
  sample_count: number;
}

export interface DiagPath {
  symptom: string;              // 该路径对应的症状（终点 child）
  strength: number;             // 该路径 p_value 连乘
  edges: DiagPathEdge[];        // 根因→…→症状 逐边（已按根因在前排序）
}

export interface DiagRoot {
  name: string;
  score: number;                // 各症状最强路径强度之和（保留兼容，非主排序键）
  /**
   * 历史兼容字段。值等同 relative_suspicion，但没有独立标注集的校准证据，
   * 绝不能解释为“该根因的后验概率”。新调用方必须使用 relative_suspicion。
   */
  posterior: number;
  /** noisy-OR 路径强度归一后的相对怀疑度，只适用于同一次诊断结果内排序。 */
  relative_suspicion: number;
  /** 固定 false，直到引入独立标注集、Brier 分数和校准曲线。 */
  probability_calibrated: false;
  /** 让调用方无需猜测数值语义。 */
  score_semantics: 'relative_suspicion';
  coveredSymptoms: number;      // 该根因经因果网可达的观测症状数（越多结论越锐利）
  paths: DiagPath[];            // 命中的最强路径链（每症状一条）
  sampleCount: number;          // 命中路径逐边 sample_count 总和
  weakEvidence: boolean;        // sampleCount < 5
  evidence: EvidenceEnvelope;
}

export interface SimilarCase {
  kind: 'case_review';
  task_id: number;
  task_code: string | null;
  task_name: string | null;
  matched_by: string;           // 命中关键词
}

export interface DiagnoseResult {
  roots: DiagRoot[];
  paths_found: boolean;         // 因果网是否有任何可用路径
  /** 保留 noisy_or 枚举兼容；排名语义由 ranking_semantics 明确给出。 */
  method: 'noisy_or' | 'none';
  ranking_semantics: 'relative_suspicion' | 'none';
  probability_calibrated: false;
  degraded_reason: string | null;
  similar: {
    available: boolean;
    reason: string | null;      // ML 离线/无匹配 时的降级文案
    cases: SimilarCase[];
  };
  sessionId: number;
  evidence: EvidenceEnvelope;
}

interface CausalEdgeRow {
  parent: string;
  child: string;
  p_value: number;
  sample_count: number;
}

function classifyFieldGroup(text: string): CategoryGroup | null {
  const s = (text || '').toLowerCase();
  if (/temp|温度|℃/.test(s)) return 'temperature';
  if (/press|压力|pa\b|mpa|bar/.test(s)) return 'pressure';
  if (/purity|quality|质量|纯度|含量|收率|指标|规格/.test(s)) return 'quality';
  return null;
}

export class DiagnosisService {
  /**
   * 症状面板数据源：已关联字段的边按 field_code 聚合，历史无码边按文本聚合；
   * 再补充字段字典中的温度/压力/质量字段。两种因果来源刻意并列，避免历史文本被误合并。
   */
  listSymptoms(): SymptomGroups {
    const db = getDatabase();
    const groups: SymptomGroups = { causal: [], temperature: [], pressure: [], quality: [] };
    const seenFieldCodes = new Set<string>();

    // 新边优先按字段编码聚合，展示字典名称；字典缺失时降级展示编码，仍不丢失诊断入口。
    const codedRows = db.prepare(
      `SELECT ce.field_code, COALESCE(fd.field_name, ce.field_code) AS field_name
       FROM causal_edges ce
       LEFT JOIN field_dictionary fd ON fd.field_code = ce.field_code
       WHERE ce.field_code IS NOT NULL AND TRIM(ce.field_code) <> ''
       GROUP BY ce.field_code
       ORDER BY field_name, ce.field_code`
    ).all() as Array<{ field_code: string; field_name: string }>;
    for (const r of codedRows) {
      seenFieldCodes.add(r.field_code);
      groups.causal.push({ name: r.field_name, group: 'causal', field_code: r.field_code, matched_by: 'field_code' });
    }

    // 历史边保持按原标签文本聚合，绝不根据猜测自动并入字段编码。
    const textRows = db.prepare(
      `SELECT child FROM causal_edges
       WHERE (field_code IS NULL OR TRIM(field_code) = '') AND child IS NOT NULL AND child <> ''
       GROUP BY child ORDER BY child`
    ).all() as Array<{ child: string }>;
    for (const r of textRows) {
      groups.causal.push({ name: r.child, group: 'causal', matched_by: 'text' });
    }

    // 辅源：字段字典中温度/压力/质量类字段（供从常用异常指标直接勾选）
    let dictRows: Array<{ field_code: string; field_name: string; standard_field_type: string | null }> = [];
    try {
      dictRows = db.prepare(
        `SELECT field_code, field_name, standard_field_type FROM field_dictionary`
      ).all() as Array<{ field_code: string; field_name: string; standard_field_type: string | null }>;
    } catch { dictRows = []; }
    for (const f of dictRows) {
      const g = classifyFieldGroup(f.standard_field_type || '') || classifyFieldGroup(f.field_name || '');
      if (!g) continue;
      const name = f.field_name || f.field_code;
      if (seenFieldCodes.has(f.field_code)) continue;
      seenFieldCodes.add(f.field_code);
      groups[g].push({ name, group: g, field_code: f.field_code, matched_by: 'field_code' });
    }
    return groups;
  }

  /**
   * 只读盘点未关联字段的历史标签。候选仅基于标签与字段名的相等/双向包含，
   * 不写 causal_edges，避免把语义相近但不等价的旧数据静默改写。
   */
  listAlignmentSuggestions(): AlignmentSuggestion[] {
    const db = getDatabase();
    const tags = db.prepare(
      `SELECT child AS tag_text, COUNT(*) AS occurrence_count
       FROM causal_edges
       WHERE (field_code IS NULL OR TRIM(field_code) = '') AND child IS NOT NULL AND TRIM(child) <> ''
       GROUP BY child ORDER BY occurrence_count DESC, tag_text`
    ).all() as Array<{ tag_text: string; occurrence_count: number }>;
    const fields = db.prepare(
      `SELECT field_code, field_name FROM field_dictionary
       WHERE field_code IS NOT NULL AND TRIM(field_code) <> '' AND field_name IS NOT NULL AND TRIM(field_name) <> ''
       ORDER BY field_name, field_code`
    ).all() as Array<{ field_code: string; field_name: string }>;

    return tags.map(tag => {
      const text = tag.tag_text.trim();
      const candidates = fields
        .filter(field => text === field.field_name || text.includes(field.field_name) || field.field_name.includes(text))
        .map(field => ({ field_code: field.field_code, field_name: field.field_name }));
      return { tag_text: text, occurrence_count: Number(tag.occurrence_count), candidates };
    });
  }

  /** 只用调用方筛出的同工艺边；不写诊断会话，不读案例或调用侧车。 */
  rankScopedSymptoms(clean:string[],edges:CausalEdgeRow[]):DiagRoot[] {
    // 反向邻接表：child → [该 child 的所有父边]
    const parentsOf = new Map<string, CausalEdgeRow[]>();
    for (const e of edges) {
      if (!e.parent || !e.child) continue;
      const arr = parentsOf.get(e.child) || [];
      arr.push(e);
      parentsOf.set(e.child, arr);
    }

    // root 名 → { symptom → 最强路径 }（对同一症状仅保留强度最大的一条）
    const rootMap = new Map<string, Map<string, DiagPath>>();

    for (const symptom of clean) {
      // BFS：队列节点携带"从症状回溯到此节点"的累积强度与路径边（边按遍历顺序=症状→根因，
      // 输出时反转为根因→症状）。已访问集防环（同一症状的一次 BFS 内不重访节点）。
      type QNode = { node: string; strength: number; edges: DiagPathEdge[]; depth: number };
      const start: QNode = { node: symptom, strength: 1, edges: [], depth: 0 };
      const queue: QNode[] = [start];
      const visited = new Set<string>([symptom]);

      while (queue.length > 0) {
        const cur = queue.shift() as QNode;
        if (cur.depth >= MAX_DEPTH) continue;
        const pedges = parentsOf.get(cur.node) || [];
        for (const pe of pedges) {
          if (visited.has(pe.parent)) continue;  // 防环
          visited.add(pe.parent);
          const p = Number(pe.p_value);
          const strength = cur.strength * (Number.isFinite(p) ? p : 0);
          const edgeChain: DiagPathEdge[] = cur.edges.concat([{
            parent: pe.parent, child: pe.child,
            p_value: Number.isFinite(p) ? p : 0,
            sample_count: Number(pe.sample_count) || 0,
          }]);
          // pe.parent 是一个可能根因：记录/更新到该症状的最强路径
          let bySymptom = rootMap.get(pe.parent);
          if (!bySymptom) { bySymptom = new Map(); rootMap.set(pe.parent, bySymptom); }
          const existing = bySymptom.get(symptom);
          if (!existing || strength > existing.strength) {
            // 路径链反转为"根因→…→症状"顺序输出
            bySymptom.set(symptom, { symptom, strength, edges: edgeChain.slice().reverse() });
          }
          queue.push({ node: pe.parent, strength, edges: edgeChain, depth: cur.depth + 1 });
        }
      }
    }

    const roots: DiagRoot[] = [];
    for (const [name, bySymptom] of rootMap.entries()) {
      const paths = Array.from(bySymptom.values());
      const score = paths.reduce((acc, p) => acc + p.strength, 0);
      let sampleCount = 0;
      for (const p of paths) for (const e of p.edges) sampleCount += e.sample_count;
      roots.push({
        name,
        score,
        posterior: 0,
        relative_suspicion: 0,
        probability_calibrated: false,
        score_semantics: 'relative_suspicion',
        coveredSymptoms: bySymptom.size,
        paths, sampleCount, weakEvidence: sampleCount < WEAK_SAMPLE_THRESHOLD,
        evidence: sampleCount >= WEAK_SAMPLE_THRESHOLD
          ? heuristicEvidence('仅适用于当前所选症状、因果边与最多四跳路径的相对排序；不可替代根因确认。', sampleCount)
          : insufficientEvidence('路径样本不足，仅可作为人工排查线索；不可替代根因确认。', sampleCount),
      });
    }

    // M4：noisy-OR 路径相对怀疑度。把每个根因对每个观测症状的最强路径强度 a∈[0,1]
    // 视作 noisy-OR 激活概率，叠加背景泄漏 leak；根因对全部观测症状的联合似然
    //   L(R) = ∏_s [1 - (1 - a_{R,s})·(1 - leak)]（未覆盖症状按 leak 惩罚 → 症状越多结论越锐利）；
    // 均匀权重下 softmax 归一只得到“本次候选之间”的相对排序，并非经真实标签校准的
    // P(根因|症状)。故写入 relative_suspicion；posterior 仅保持历史消费者兼容且明确
    // probability_calibrated=false。无因果边→无根因（method='none'，回退案例检索）；
    // sampleCount 小的根因仍标 weakEvidence（相对怀疑度高也可能证据薄）。
    if (roots.length > 0 && clean.length > 0) {
      const logL = new Map<string, number>();
      for (const r of roots) {
        const bySymptom = rootMap.get(r.name)!;
        let acc = 0;
        for (const sym of clean) {
          const path = bySymptom.get(sym);
          const a = path ? Math.max(0, Math.min(1, path.strength)) : 0;
          const pSym = 1 - (1 - a) * (1 - NOISY_OR_LEAK);
          acc += Math.log(Math.max(pSym, 1e-9));
        }
        logL.set(r.name, acc);
      }
      const relativeScores = normalizeRelativeSuspicion(logL);
      for (const r of roots) {
        const relative = relativeScores.get(r.name) ?? 0;
        r.relative_suspicion = relative;
        r.posterior = relative; // 兼容字段：不是概率，见 DiagRoot.posterior 注释。
      }
    }
    // 主排序按相对怀疑度，并列再按原始路径强度（保留可解释性）。
    roots.sort((a, b) => b.relative_suspicion - a.relative_suspicion || b.score - a.score);

    return roots;
  }

  /**
   * 反向诊断：从每个选中症状沿 child→parent BFS（深度≤4，已访问集防环），
   * 记录到每个可达祖先节点的"最强路径"（p_value 连乘取 max）。
   * 根因得分 = 各症状最强路径强度之和；命中路径逐边 sample_count 总和 < 5 → weak_evidence。
   */
  async diagnose(symptoms: string[]): Promise<DiagnoseResult> {
    const db = getDatabase();
    const clean = Array.from(new Set((symptoms || []).map(s => String(s || '').trim()).filter(Boolean)));

    const edges = db.prepare(
      `SELECT parent, child, p_value, sample_count FROM causal_edges`
    ).all() as CausalEdgeRow[];

    const roots = this.rankScopedSymptoms(clean,edges);
    const pathsFound = roots.length > 0;
    const method: DiagnoseResult['method'] = pathsFound ? 'noisy_or' : 'none';
    const degradedReason = pathsFound ? null : '因果网暂无相关边，仅供参考案例检索';

    // 相似案例：本地 case-review 关键词检索兜底 + ML similar_episodes（数值序列型，
    // 无当前任务序列上下文时不可用则降级，不崩）。
    const similar = await this.findSimilarCases(clean);

    // 轻量会话日志（免 token 写，口径=decision_snapshots）
    const rankingSemantics: DiagnoseResult['ranking_semantics'] = pathsFound ? 'relative_suspicion' : 'none';
    const evidence = pathsFound
      ? heuristicEvidence('仅适用于当前所选症状、已录入因果边与相对怀疑度排序；不是后验概率或根因结论。', roots.reduce((n, r) => n + r.sampleCount, 0))
      : insufficientEvidence('没有可用因果路径，仅可查看相似案例线索；不得作根因结论。', 0);
    const results = {
      roots,
      paths_found: pathsFound,
      method,
      ranking_semantics: rankingSemantics,
      probability_calibrated: false as const,
      degraded_reason: degradedReason,
      evidence,
    };
    const ins = db.prepare(
      `INSERT INTO diagnosis_sessions (symptoms_json, results_json) VALUES (?, ?)`
    ).run(JSON.stringify(clean), JSON.stringify(results));

    return {
      roots,
      paths_found: pathsFound,
      method,
      ranking_semantics: rankingSemantics,
      probability_calibrated: false,
      degraded_reason: degradedReason,
      similar,
      sessionId: Number(ins.lastInsertRowid),
      evidence,
    };
  }

  private async findSimilarCases(symptoms: string[]): Promise<DiagnoseResult['similar']> {
    const db = getDatabase();
    const cases: SimilarCase[] = [];
    // 本地关键词检索兜底：症状名匹配已归档/复盘任务的名称或目标摘要。
    const seenTask = new Set<number>();
    for (const kw of symptoms) {
      if (!kw) continue;
      let rows: Array<{ id: number; task_code: string | null; task_name: string | null }> = [];
      try {
        rows = db.prepare(
          `SELECT id, task_code, task_name FROM analysis_tasks
           WHERE (task_name LIKE ? OR IFNULL(target_summary,'') LIKE ?)
             AND task_type <> 'scale_up_deduction'
           ORDER BY id DESC LIMIT 5`
        ).all(`%${kw}%`, `%${kw}%`) as Array<{ id: number; task_code: string | null; task_name: string | null }>;
      } catch { rows = []; }
      for (const r of rows) {
        if (seenTask.has(r.id)) continue;
        seenTask.add(r.id);
        cases.push({ kind: 'case_review', task_id: r.id, task_code: r.task_code, task_name: r.task_name, matched_by: kw });
      }
    }

    // ML 相似历史工况（similar_episodes 为数值序列检索；诊断向导无当前任务序列上下文，
    // ML 离线或无可用序列时该区降级为不可用，不崩）。
    let mlAvailable = false;
    let mlReason: string | null = null;
    try {
      const probe = await mlBridgeService.similarEpisodes([0, 0, 0], [0, 0, 0, 0, 0, 0], 1);
      mlAvailable = !!(probe && probe.ok);
      if (!mlAvailable) mlReason = 'ML 服务离线，案例检索不可用';
    } catch {
      mlReason = 'ML 服务离线，案例检索不可用';
    }

    if (cases.length === 0 && !mlAvailable) {
      return { available: false, reason: mlReason || '暂无匹配的历史案例', cases: [] };
    }
    return { available: true, reason: mlAvailable ? null : mlReason, cases };
  }

  listSessions(): Array<{ id: number; symptoms: string[]; roots: DiagRoot[]; created_at: string }> {
    const db = getDatabase();
    const rows = db.prepare(
      `SELECT id, symptoms_json, results_json, created_at FROM diagnosis_sessions ORDER BY id DESC LIMIT 50`
    ).all() as Array<{ id: number; symptoms_json: string; results_json: string; created_at: string }>;
    return rows.map(r => {
      let symptoms: string[] = [];
      let roots: DiagRoot[] = [];
      try { symptoms = JSON.parse(r.symptoms_json) as string[]; } catch { symptoms = []; }
      try { roots = (JSON.parse(r.results_json) as { roots?: DiagRoot[] }).roots || []; } catch { roots = []; }
      return { id: r.id, symptoms, roots, created_at: r.created_at };
    });
  }
}

export const diagnosisService = new DiagnosisService();
