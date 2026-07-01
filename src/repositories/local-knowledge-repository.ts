/**
 * local-knowledge-repository.ts — T2 local_knowledge_docs 数据访问层
 *
 * Phase 8 Stage 0 · 本地上下文层（LocalContextPack 的持久化来源）
 *
 * 铁律：is_local_only 恒为 1。本层数据永不进脱敏管道、永不出网。
 * doc_type 枚举：sop | hazop | incident_review | maintenance_log | coa | other
 * doc_class（G9）：plant_doc=本厂资料(SOP/HAZOP/事故复盘) | industry_ref=行业参考(手册/设计规范/标准)
 * vector_id：Python RAG 向量库的引用（embedding 后由外部写入）
 */
import crypto from 'crypto';
import { getDatabase } from '../main/database';

export type LocalDocType = 'sop' | 'hazop' | 'incident_review' | 'maintenance_log' | 'coa' | 'other';
export type LocalDocClass = 'plant_doc' | 'industry_ref';

export interface LocalKnowledgeDoc {
  id: number;
  doc_uuid: string;
  doc_type: LocalDocType;
  title: string;
  content_full: string;
  related_device_codes: string | null;   // CSV
  related_field_codes: string | null;    // CSV
  vector_id: string | null;
  is_local_only: 1;                      // 恒为 1
  doc_class: LocalDocClass;              // G9: plant_doc | industry_ref
  citation_label: string | null;         // G9: 引用标注文字，如 "[1] GB/T 1234"
  created_at: string;
  updated_at: string;
}

export interface CreateLocalDocParams {
  doc_type: LocalDocType;
  title: string;
  content_full: string;
  related_device_codes?: string[];
  related_field_codes?: string[];
  doc_class?: LocalDocClass;     // G9: 默认 'plant_doc'
  citation_label?: string;       // G9: 可选引用标注
}

export class LocalKnowledgeRepository {
  /**
   * 新增本地知识文档。
   * doc_uuid 自动生成；vector_id 等 Python 侧嵌入后通过 updateVectorId() 写入。
   */
  addDoc(params: CreateLocalDocParams): LocalKnowledgeDoc {
    const db = getDatabase();
    const uuid = crypto.randomUUID();
    db.prepare(`
      INSERT INTO local_knowledge_docs
        (doc_uuid, doc_type, title, content_full, related_device_codes, related_field_codes,
         is_local_only, doc_class, citation_label, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, datetime('now'), datetime('now'))
    `).run(
      uuid,
      params.doc_type,
      params.title,
      params.content_full,
      params.related_device_codes?.join(',') ?? null,
      params.related_field_codes?.join(',') ?? null,
      params.doc_class ?? 'plant_doc',
      params.citation_label ?? null,
    );
    return this.getDocByUuid(uuid)!;
  }

  /** 按 doc_uuid 查询单条文档。 */
  getDocByUuid(docUuid: string): LocalKnowledgeDoc | null {
    const db = getDatabase();
    return db.prepare(
      'SELECT * FROM local_knowledge_docs WHERE doc_uuid = ?'
    ).get(docUuid) as LocalKnowledgeDoc | null;
  }

  /**
   * 列出本地知识文档（按 doc_type 过滤，可选）。
   * content_full 不返回（节省内存），需全文时用 getDocByUuid()。
   */
  listDocs(docType?: LocalDocType): Omit<LocalKnowledgeDoc, 'content_full'>[] {
    const db = getDatabase();
    if (docType) {
      return db.prepare(
        `SELECT id, doc_uuid, doc_type, title, related_device_codes, related_field_codes,
                vector_id, is_local_only, doc_class, citation_label, created_at, updated_at
         FROM local_knowledge_docs WHERE doc_type = ? ORDER BY updated_at DESC`
      ).all(docType) as Omit<LocalKnowledgeDoc, 'content_full'>[];
    }
    return db.prepare(
      `SELECT id, doc_uuid, doc_type, title, related_device_codes, related_field_codes,
              vector_id, is_local_only, doc_class, citation_label, created_at, updated_at
       FROM local_knowledge_docs ORDER BY updated_at DESC`
    ).all() as Omit<LocalKnowledgeDoc, 'content_full'>[];
  }

  /**
   * Python 侧完成嵌入后，回写 vector_id。
   */
  updateVectorId(docUuid: string, vectorId: string): boolean {
    const db = getDatabase();
    const result = db.prepare(
      `UPDATE local_knowledge_docs SET vector_id = ?, updated_at = datetime('now') WHERE doc_uuid = ?`
    ).run(vectorId, docUuid);
    return result.changes > 0;
  }

  /**
   * 删除本地知识文档（物理删除）。
   * 调用方应在 IPC handler 层写审计日志。
   */
  deleteDoc(docUuid: string): boolean {
    const db = getDatabase();
    const result = db.prepare(
      'DELETE FROM local_knowledge_docs WHERE doc_uuid = ?'
    ).run(docUuid);
    return result.changes > 0;
  }

  /**
   * 查询有向量化的文档列表（供 RAG 状态展示）。
   */
  listEmbedded(): Array<{ doc_uuid: string; title: string; doc_type: string; vector_id: string; doc_class: LocalDocClass; citation_label: string | null }> {
    const db = getDatabase();
    return db.prepare(
      `SELECT doc_uuid, title, doc_type, vector_id, doc_class, citation_label
       FROM local_knowledge_docs WHERE vector_id IS NOT NULL ORDER BY updated_at DESC`
    ).all() as Array<{ doc_uuid: string; title: string; doc_type: string; vector_id: string; doc_class: LocalDocClass; citation_label: string | null }>;
  }

  /**
   * G9：按 vector_id 列表批量查询文档 doc_class 及标注（用于 RAG 检索后分流）。
   * 接受 vector_ids 数组，返回 {doc_uuid, title, doc_class, citation_label, content_full}。
   */
  getDocsByVectorIds(vectorIds: string[]): Array<{
    doc_uuid: string;
    title: string;
    doc_class: LocalDocClass;
    citation_label: string | null;
    content_full: string;
  }> {
    if (vectorIds.length === 0) return [];
    const db = getDatabase();
    const placeholders = vectorIds.map(() => '?').join(',');
    return db.prepare(
      `SELECT doc_uuid, title, doc_class, citation_label, content_full
       FROM local_knowledge_docs WHERE vector_id IN (${placeholders})`
    ).all(...vectorIds) as Array<{
      doc_uuid: string;
      title: string;
      doc_class: LocalDocClass;
      citation_label: string | null;
      content_full: string;
    }>;
  }
}

export const localKnowledgeRepository = new LocalKnowledgeRepository();
