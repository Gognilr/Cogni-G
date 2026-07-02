# W2-2 拆分自 server.py（2026-07-02 逐字搬运，行为不变）。
import os
# RAG 知识检索引擎。

# ─────────────────────────────────────────────
# Phase 8 Stage 3 · 8.9 RAG 规则蒸馏引擎
# ─────────────────────────────────────────────
# 向量后端策略：
#   1. 优先使用 sentence-transformers bge-m3（安装时自动启用）
#   2. 降级：scikit-learn TF-IDF（无额外依赖，已在 requirements.txt）
# 存储：ml/models/rag_index/ 目录下 .npy 文件（numpy 格式）+ id_map.json
# ─────────────────────────────────────────────

class RagEngine:
    INDEX_DIR = os.path.join(os.path.dirname(__file__), 'models', 'rag_index')
    BGE_MODEL_NAME = 'BAAI/bge-m3'

    def __init__(self):
        self._st_model = None      # sentence-transformers 模型（懒加载）
        self._tfidf    = None      # TF-IDF 降级模型
        self._vectors: list = []   # [(vector_id: str, vec: np.ndarray)]
        self._id_map:  dict = {}   # {index: vector_id}
        self._backend  = 'none'    # 'bge-m3' | 'tfidf' | 'none'
        self._load_index()

    # ── 公开接口 ──────────────────────────────────────────────────────
    def embed(self, vector_id: str, text: str) -> dict:
        """嵌入一条规则文本并持久化到索引。"""
        vec = self._encode(text)
        if vec is None:
            return {'ok': False, 'error': '向量化失败（无可用后端）'}
        # 去重：若 vector_id 已存在则更新
        self._vectors = [(vid, v) for vid, v in self._vectors if vid != vector_id]
        self._vectors.append((vector_id, vec))
        self._save_index()
        return {'ok': True, 'vector_id': vector_id, 'backend': self._backend}

    def retrieve(self, query: str, top_k: int = 5) -> list:
        """按语义相似度检索最相近规则。"""
        if not self._vectors:
            return []
        q_vec = self._encode(query)
        if q_vec is None:
            return []
        import numpy as _np
        vecs = _np.stack([v for _, v in self._vectors])   # (N, D)
        sims = vecs.dot(q_vec)                              # cosine sim（已归一化）
        top_idx = _np.argsort(sims)[::-1][:top_k]
        return [
            {'vector_id': self._vectors[i][0], 'similarity': float(sims[i])}
            for i in top_idx if sims[i] > 0.01
        ]

    def rebuild(self, items: list) -> dict:
        """从外部传入 [{vector_id, text}] 重建完整索引。"""
        self._vectors = []
        failed = []
        for item in items:
            vec = self._encode(item.get('text', ''))
            if vec is not None:
                self._vectors.append((item['vector_id'], vec))
            else:
                failed.append(item.get('vector_id', '?'))
        self._save_index()
        return {'ok': True, 'count': len(self._vectors), 'failed': failed, 'backend': self._backend}

    def status(self) -> dict:
        return {
            'rule_count': len(self._vectors),
            'backend':    self._backend,
            'embed_model': self.BGE_MODEL_NAME if self._backend == 'bge-m3' else 'tfidf',
            'index_dir':  self.INDEX_DIR,
        }

    # ── 内部方法 ──────────────────────────────────────────────────────
    def _encode(self, text: str):
        """向量化文本（先尝试 bge-m3，降级到 TF-IDF）。"""
        import numpy as _np
        # 尝试 bge-m3
        if self._st_model is not None or self._backend == 'bge-m3':
            try:
                model = self._get_st_model()
                if model:
                    vec = model.encode(text, normalize_embeddings=True)
                    return _np.array(vec, dtype=_np.float32)
            except Exception:
                pass

        # TF-IDF 降级
        try:
            tfidf = self._get_tfidf(text)
            if tfidf is not None:
                mat = tfidf.transform([text])
                vec = _np.asarray(mat.todense(), dtype=_np.float32).flatten()
                norm = _np.linalg.norm(vec)
                return vec / norm if norm > 0 else vec
        except Exception:
            pass
        return None

    def _get_st_model(self):
        if self._st_model is not None:
            return self._st_model
        try:
            from sentence_transformers import SentenceTransformer
            self._st_model = SentenceTransformer(self.BGE_MODEL_NAME, device='cpu')
            self._backend  = 'bge-m3'
            return self._st_model
        except Exception:
            return None

    def _get_tfidf(self, new_text: str = ''):
        """惰性初始化 TF-IDF：用已有语料 + 新文本拟合。"""
        from sklearn.feature_extraction.text import TfidfVectorizer
        corpus = [text for _, vec in self._vectors]  # 已有语料（重建时可能为空）
        if new_text:
            corpus.append(new_text)
        if not corpus:
            return None
        if self._tfidf is None or new_text:
            self._tfidf = TfidfVectorizer(
                analyzer='char_wb', ngram_range=(2, 4), max_features=4096
            )
            self._tfidf.fit(corpus)
            self._backend = 'tfidf'
        return self._tfidf

    def _save_index(self):
        try:
            import numpy as _np, json as _json
            os.makedirs(self.INDEX_DIR, exist_ok=True)
            ids = [vid for vid, _ in self._vectors]
            vecs = [v.tolist() for _, v in self._vectors]
            with open(os.path.join(self.INDEX_DIR, 'rag_index.json'), 'w', encoding='utf-8') as f:
                _json.dump({'ids': ids, 'vectors': vecs, 'backend': self._backend}, f)
        except Exception as e:
            print(f'[RagEngine] 索引保存失败: {e}', flush=True)

    def _load_index(self):
        idx_file = os.path.join(self.INDEX_DIR, 'rag_index.json')
        if not os.path.exists(idx_file):
            return
        try:
            import numpy as _np, json as _json
            with open(idx_file, encoding='utf-8') as f:
                data = _json.load(f)
            ids  = data.get('ids', [])
            vecs = data.get('vectors', [])
            self._backend = data.get('backend', 'tfidf')
            self._vectors = [
                (vid, _np.array(v, dtype=_np.float32))
                for vid, v in zip(ids, vecs)
            ]
        except Exception as e:
            print(f'[RagEngine] 索引加载失败: {e}', flush=True)
