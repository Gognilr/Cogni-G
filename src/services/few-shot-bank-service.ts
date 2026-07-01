/**
 * few-shot-bank-service.ts — Few-Shot 范例银行
 *
 * Phase 8 Stage 3 · 8.10 / P5-2 升级
 *
 * 职责：
 *   - 从 T4 distillation_corpus（usable_for_fewshot=1 AND validated=1）检索
 *     与当前任务最相似的历史优质问答对
 *   - 格式化为 Few-Shot 示例块，注入本地 LLM prompt（`{{few_shot_examples}}` 占位符）
 *
 * P5-2 升级：余弦相似度检索
 *   - validateEntry 时计算并持久化源任务特征向量（task_process_metric_values.actual_value）
 *   - retrieve 时：有 taskId → 余弦相似度排序；pool 空或全部 <0.3 → 回退任务类型+时间排序
 *   - 余弦相似度仅在查询向量与语料向量的共有键上计算，零向量回退回退策略
 *
 * 仅在 provider_type=local 时激活；云端路径不注入（保持现状）。
 */
import { distillationCorpusRepository } from '../repositories/distillation-corpus-repository';
import { taskRepository } from '../repositories/task-repository';
import type { CorpusEntry } from '../repositories/distillation-corpus-repository';

export interface FewShotExample {
  corpus_uuid: string;
  question_summary: string;   // desensitized_prompt 前 200 字
  answer_summary: string;     // cloud_response_full 前 300 字
  task_type: string | null;
  has_cot: boolean;
  similarity?: number;        // P5-2：余弦相似度（0-1），回退策略时 undefined
}

export interface FewShotBlock {
  examples: FewShotExample[];
  block_text: string;        // 格式化后的完整文本，直接注入 prompt
  retrieval_mode: 'cosine' | 'fallback';  // P5-2：检索模式，供审计/日志
}

/** P5-2：两个特征向量的余弦相似度（仅在共有键上计算）。 */
function cosineSimilarity(a: Record<string, number>, b: Record<string, number>): number {
  const sharedKeys = Object.keys(a).filter(k => k in b);
  if (sharedKeys.length === 0) return 0;
  let dot = 0, normA = 0, normB = 0;
  for (const k of sharedKeys) {
    dot += a[k] * b[k];
    normA += a[k] * a[k];
    normB += b[k] * b[k];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  if (denom < 1e-12) return 0;
  return Math.max(0, Math.min(1, dot / denom));
}

/** 相似度低于此阈值时整体回退到任务类型+时间排序。 */
const COSINE_FALLBACK_THRESHOLD = 0.3;

class FewShotBankService {
  /**
   * 检索 Few-Shot 示例。
   *
   * P5-2 策略：
   *   1. 若提供 taskId 且语料库有特征向量，用余弦相似度排序（Top topK）
   *   2. pool 为空或最高相似度 < COSINE_FALLBACK_THRESHOLD → 回退任务类型+时间排序
   *
   * @param taskType  当前任务类型（用于回退过滤）
   * @param topK      返回示例数上限（默认 3）
   * @param taskId    P5-2：当前任务 ID，有则启动余弦检索
   */
  retrieve(taskType: string | null, topK = 3, taskId?: number): FewShotBlock {
    // B4：解析任务工艺，按工艺隔离召回（杜绝跨工艺 Few-Shot 串味）。
    //   taskId 存在 → 解析 process_code（含 null=未分类），启用隔离；
    //   taskId 缺失 / 任务不存在 → undefined，不隔离（兼容旧调用）。
    let iso: { code: string | null } | undefined;
    if (taskId !== undefined) {
      const pc = taskRepository.getTaskProcessCode(taskId);
      if (pc !== undefined) iso = { code: pc };
    }
    // 尝试余弦相似度检索
    if (taskId !== undefined) {
      const cosineResult = this._retrieveByCosine(taskType, topK, taskId, iso);
      if (cosineResult) return cosineResult;
    }
    // 回退：任务类型+时间排序
    const examples = this._fetchExamplesFallback(taskType, topK, iso);
    const blockText = this._format(examples);
    return { examples, block_text: blockText, retrieval_mode: 'fallback' };
  }

  /**
   * 验证一条语料条目（validated=1），使其进入 Few-Shot 候选池。
   * P5-2：同时计算并持久化源任务的特征向量（若提供 sourceTaskId）。
   */
  validateEntry(corpusUuid: string, operator: string, sourceTaskId?: number): boolean {
    const ok = distillationCorpusRepository.validate(corpusUuid, operator);
    if (ok && sourceTaskId !== undefined) {
      try {
        const vec = taskRepository.getTaskFeatureVector(sourceTaskId);
        if (Object.keys(vec).length > 0) {
          distillationCorpusRepository.setFeatureVector(corpusUuid, JSON.stringify(vec));
        }
      } catch {
        // 向量计算失败不阻断验证本身（降级为 NULL，检索时回退策略）
      }
    }
    return ok;
  }

  /** P5-2：余弦相似度检索路径。返回 null 表示应触发回退。 */
  private _retrieveByCosine(taskType: string | null, topK: number, taskId: number, iso?: { code: string | null }): FewShotBlock | null {
    try {
      // 1. 获取当前任务特征向量
      const queryVec = taskRepository.getTaskFeatureVector(taskId);
      if (Object.keys(queryVec).length === 0) return null;

      // 2. 读取所有有特征向量的已验证 few-shot 条目（B4：按工艺隔离）
      const pool = distillationCorpusRepository.listFewShotWithVectors(iso);
      if (pool.length === 0) return null;

      // 3. 计算余弦相似度
      const scored: Array<{ entry: typeof pool[0]; sim: number }> = [];
      for (const entry of pool) {
        let entryVec: Record<string, number>;
        try { entryVec = JSON.parse(entry.feature_vector_json); } catch { continue; }
        const sim = cosineSimilarity(queryVec, entryVec);
        scored.push({ entry, sim });
      }
      if (scored.length === 0) return null;

      // 4. 判断是否满足相似度阈值（最高相似度 < 阈值则回退）
      const maxSim = Math.max(...scored.map(s => s.sim));
      if (maxSim < COSINE_FALLBACK_THRESHOLD) return null;

      // 5. 按相似度降序排名，取 Top topK
      scored.sort((a, b) => b.sim - a.sim);
      const topScored = scored.slice(0, topK);

      // 6. 补全 fewshot_question/answer（pool 子集字段已含，直接用）
      const examples: FewShotExample[] = topScored.map(s => ({
        corpus_uuid: s.entry.corpus_uuid,
        question_summary: (s.entry.fewshot_question || '').slice(0, 200).replace(/\n+/g, ' '),
        answer_summary: (s.entry.fewshot_answer || '').slice(0, 300).replace(/\n+/g, ' '),
        task_type: s.entry.task_type,
        has_cot: false,
        similarity: Math.round(s.sim * 10000) / 10000,
      }));

      const blockText = this._format(examples, true);
      return { examples, block_text: blockText, retrieval_mode: 'cosine' };
    } catch {
      return null; // 任何异常 → 回退
    }
  }

  /** 回退策略：任务类型+时间排序（原有逻辑）。B4：同样按工艺隔离。 */
  private _fetchExamplesFallback(taskType: string | null, topK: number, iso?: { code: string | null }): FewShotExample[] {
    const { entries } = distillationCorpusRepository.list({
      usable_for_fewshot: true,
      validated_only: true,
      task_type: taskType ?? undefined,
      process_isolation: iso,
      limit: topK * 3,
    });
    return entries
      .filter(e => e.desensitized_prompt && e.cloud_response_full)
      .slice(0, topK)
      .map(e => this._toExample(e));
  }

  private _toExample(e: CorpusEntry): FewShotExample {
    const qSummary = (e.desensitized_prompt || '').slice(0, 200).replace(/\n+/g, ' ');
    const aSummary = (e.cloud_response_full || '').slice(0, 300).replace(/\n+/g, ' ');
    return {
      corpus_uuid: e.corpus_uuid,
      question_summary: qSummary,
      answer_summary: aSummary,
      task_type: e.task_type,
      has_cot: !!(e.cloud_cot),
    };
  }

  private _format(examples: FewShotExample[], showSimilarity = false): string {
    if (examples.length === 0) return '';
    const lines: string[] = [
      '【Few-Shot 参考示例（来自历史验证分析，供本地模型学习输出格式）】',
    ];
    examples.forEach((ex, i) => {
      lines.push(`\n─── 示例 ${i + 1} ───`);
      if (showSimilarity && ex.similarity !== undefined) {
        lines.push(`（与当前工况相似度：${(ex.similarity * 100).toFixed(1)}%）`);
      }
      lines.push(`问题摘要：${ex.question_summary}`);
      lines.push(`参考答案：${ex.answer_summary}`);
      if (ex.has_cot) {
        lines.push('（此示例含推理链，输出时请展示推理过程）');
      }
    });
    lines.push('\n─────────────────────────────');
    return lines.join('\n');
  }
}

export const fewShotBankService = new FewShotBankService();
