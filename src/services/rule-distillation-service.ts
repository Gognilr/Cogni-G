/**
 * rule-distillation-service.ts — RAG 规则蒸馏服务（TS 侧）
 *
 * Phase 8 Stage 3 · 8.9
 *
 * 职责：
 *   1. 将云端响应中提炼出的"黄金规则"嵌入 Python RAG 向量库（/rag/embed）
 *   2. 本地推理前检索最相近规则（/rag/retrieve）并注入 prompt（Rule Grounding）
 *   3. 维护 T4 distillation_corpus 中 usable_for_rag=1 的条目与向量 ID 的绑定
 *
 * 免 GPU：Python 侧使用 TF-IDF（已有 scikit-learn）或 bge-m3（可选安装）。
 */
import { mlBridgeService } from './ml-bridge-service';
import { distillationCorpusRepository } from '../repositories/distillation-corpus-repository';
import { localKnowledgeRepository } from '../repositories/local-knowledge-repository';

export interface RuleHit {
  vector_id: string;
  similarity: number;
  rule_text: string;        // 从 T4 取得的规则明文
  rule_category: string | null;
  source: 'corpus' | 'knowledge';  // 来源：T4语料 或 T2本地文档
}

export interface RagStatus {
  rule_count: number;
  backend: string;
  embed_model: string;
  index_dir: string;
}

class RuleDistillationService {

  /**
   * 将一条规则文本嵌入向量库，并更新 T4 条目的 rule_vector_id。
   * @param corpusUuid T4 distillation_corpus.corpus_uuid
   * @param ruleText   规则明文（化工工艺规则/安全规律等）
   * @param category   规则类别：safety / process / economic
   */
  async distillRule(
    corpusUuid: string,
    ruleText: string,
    category: 'safety' | 'process' | 'economic' | 'other' = 'process',
  ): Promise<{ ok: boolean; error?: string }> {
    try {
      const result = await mlBridgeService.callRag('embed', {
        vector_id: corpusUuid,
        text: ruleText,
      }) as { ok: boolean; error?: string };

      if (result.ok) {
        // 更新 T4：标记为 RAG 可用，写入 distilled_rule 和 rule_category
        distillationCorpusRepository.markAsRagRule(corpusUuid, ruleText, category);
      }
      return result;
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }

  /**
   * 嵌入本地知识文档（T2 local_knowledge_docs）到 RAG 向量库。
   * 用于将 SOP / HAZOP 文档纳入检索范围。
   */
  async embedKnowledgeDoc(docUuid: string, text: string): Promise<{ ok: boolean; error?: string }> {
    try {
      const result = await mlBridgeService.callRag('embed', {
        vector_id: `doc:${docUuid}`,
        text,
      }) as { ok: boolean; error?: string };

      if (result.ok) {
        localKnowledgeRepository.updateVectorId(docUuid, `doc:${docUuid}`);
      }
      return result;
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }

  /**
   * 检索与 query 最相近的规则（Rule Grounding）。
   * 自动合并 T4 语料规则 + T2 本地文档的结果。
   */
  async retrieveRules(query: string, topK = 5): Promise<RuleHit[]> {
    try {
      const result = await mlBridgeService.callRag('retrieve', {
        query,
        top_k: topK * 2,  // 多取一些，本地过滤后再截断
      }) as { ok: boolean; hits: Array<{ vector_id: string; similarity: number }> };

      if (!result.ok || !result.hits) return [];

      const hits: RuleHit[] = [];
      for (const h of result.hits) {
        const vectorId = h.vector_id;
        if (vectorId.startsWith('doc:')) {
          // 来自 T2 本地知识文档
          const docUuid = vectorId.slice(4);
          const doc = localKnowledgeRepository.getDocByUuid(docUuid);
          if (doc) {
            hits.push({
              vector_id: vectorId,
              similarity: h.similarity,
              rule_text: doc.content_full.slice(0, 400),
              rule_category: doc.doc_type,
              source: 'knowledge',
            });
          }
        } else {
          // 来自 T4 distillation_corpus
          const entry = distillationCorpusRepository.getByUuid(vectorId);
          if (entry?.distilled_rule) {
            hits.push({
              vector_id: vectorId,
              similarity: h.similarity,
              rule_text: entry.distilled_rule,
              rule_category: entry.rule_category,
              source: 'corpus',
            });
          }
        }
        if (hits.length >= topK) break;
      }
      return hits;
    } catch {
      return [];
    }
  }

  /**
   * 从所有 usable_for_rag=1 的 T4 条目重建完整索引。
   * 用于批量初始化或索引损坏时恢复。
   */
  async rebuildIndex(): Promise<{ ok: boolean; count: number; error?: string }> {
    try {
      // 取 T4 中所有 RAG 可用条目
      const { entries } = distillationCorpusRepository.list({ usable_for_rag: true });
      const items = entries
        .filter(e => e.distilled_rule)
        .map(e => ({ vector_id: e.corpus_uuid, text: e.distilled_rule as string }));

      // 加入 T2 本地文档
      const docs = localKnowledgeRepository.listEmbedded();
      for (const doc of docs) {
        const full = localKnowledgeRepository.getDocByUuid(doc.doc_uuid);
        if (full) {
          items.push({ vector_id: `doc:${doc.doc_uuid}`, text: full.content_full.slice(0, 2000) });
        }
      }

      if (items.length === 0) {
        return { ok: true, count: 0 };
      }
      const result = await mlBridgeService.callRag('rebuild', { items }) as { ok: boolean; count: number };
      return { ok: result.ok, count: result.count ?? items.length };
    } catch (e) {
      return { ok: false, count: 0, error: (e as Error).message };
    }
  }

  /** 获取 RAG 服务状态（规则数 / 向量后端 / 索引目录）。 */
  async getStatus(): Promise<RagStatus | null> {
    try {
      return await mlBridgeService.callRag('status', null, 'GET') as RagStatus;
    } catch {
      return null;
    }
  }
}

export const ruleDistillationService = new RuleDistillationService();
