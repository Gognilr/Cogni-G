"""本地规则检索：持久化稀疏词频而非文档正文，查询时按工艺计算 IDF。"""
from collections import Counter
import json
import math
import os
import tempfile
import threading

from .common import ML_MODEL_DIR
from .training_contract import valid_process

# 分桶、分词、模型变化时必须重建索引，不能把旧词表下的向量当作新向量。
_FORMAT = 'rag.char_wb.2-4.hash20.v1'
_BUCKETS = 1 << 20


def _valid_id(value):
    return isinstance(value, str) and bool(value.strip())


def _scope(code):
    # 兼容未传工艺的旧调用，但旧域不是通配符。
    if code is None:
        return ''
    if not valid_process(code):
        raise ValueError('invalid process')
    return code


def _cosine(left, right, weights):
    def norm(vector):
        return math.sqrt(sum(value * value * weights.get(k, 1.) for k, value in vector.items()))

    product = sum(value * right.get(k, 0) * weights.get(k, 1.) for k, value in left.items())
    return min(1., product / (norm(left) * norm(right))) if product > 0 else 0.


class RagEngine:
    INDEX_DIR = os.path.join(ML_MODEL_DIR, 'rag_index')
    BGE_MODEL_NAME = 'BAAI/bge-m3'

    def __init__(self):
        self._lock = threading.RLock()
        self._st_model = None
        self._hasher = None
        self._backend = 'none'
        self._rows = {}  # {工艺: {vector_id: {特征桶: 计数或语义向量分量}}}
        self._unreadable = False
        self._load_index()

    def _encode(self, text, backend):
        if not _valid_id(text):
            raise ValueError('empty text')
        if backend == 'bge-m3':
            # 已有本机语义索引不可混用 TF-IDF；不发起联网下载。
            if self._st_model is None:
                from sentence_transformers import SentenceTransformer
                self._st_model = SentenceTransformer(self.BGE_MODEL_NAME, device='cpu',
                                                     local_files_only=True)
            values = self._st_model.encode(text, normalize_embeddings=True)
            vector = dict(enumerate(map(float, values)))
        else:
            if self._hasher is None:
                from sklearn.feature_extraction.text import HashingVectorizer
                self._hasher = HashingVectorizer(analyzer='char_wb', ngram_range=(2, 4),
                                                n_features=_BUCKETS, alternate_sign=False, norm=None)
            counts = self._hasher.transform([text])
            vector = dict(zip(counts.indices.tolist(), counts.data.tolist()))
        if not vector or not all(math.isfinite(v) for v in vector.values()):
            raise ValueError('invalid vector')
        return vector

    def embed(self, vector_id: str, text: str, *, process_code=None) -> dict:
        result = self._write([{'vector_id': vector_id, 'text': text}], process_code, replace=False)
        if result['ok']:
            return {'ok': True, 'vector_id': vector_id, 'backend': result['backend']}
        return result

    def rebuild(self, items: list, *, process_code=None) -> dict:
        """仅替换指定工艺；失败不清空旧索引。"""
        return self._write(items, process_code, replace=True)

    def _write(self, items, process_code, replace):
        with self._lock:
            if self._unreadable:
                return {'ok': False, 'error': '本地索引无法读取，请保留旧文件并核查'}
            backend = self._backend
            if backend == 'none':
                backend = 'bge-m3' if self._st_model is not None else 'tfidf'
            try:
                scope = _scope(process_code)
                if not isinstance(items, list):
                    raise ValueError('invalid items')
                rows = {} if replace else self._rows.get(scope, {}).copy()
                for item in items:
                    key = item.get('vector_id') if isinstance(item, dict) else None
                    if (not _valid_id(key) or (replace and key in rows)
                            or ('process_code' in item and (item['process_code'] is None
                                                            or item['process_code'] != process_code))):
                        raise ValueError('invalid item')
                    rows[key] = self._encode(item.get('text'), backend)
                candidate = {**self._rows, scope: rows}
                self._save_index(candidate, backend)
            except Exception:
                # 可选依赖或磁盘故障不应阻断分析，也不得向调用方报告写入成功。
                return {'ok': False, 'error': '本地索引未更新，请核查输入、向量后端与存储'}
            self._rows, self._backend = candidate, backend
            return {'ok': True, 'count': len(rows), 'failed': [], 'backend': backend}

    def retrieve(self, query: str, top_k: int = 5, *, process_code=None) -> list:
        if type(top_k) is not int or top_k <= 0:
            return []
        with self._lock:
            try:
                rows = self._rows.get(_scope(process_code))
                if not rows:
                    return []
                q = self._encode(query, self._backend)
            except Exception:
                return []
            # 行快照只读；同一工艺内文档和查询使用相同的平滑 IDF。
            weights = {}
            if self._backend == 'tfidf':
                df = Counter(k for row in rows.values() for k in row)
                weights = {k: (1 + math.log((1 + len(rows)) / (1 + df[k]))) ** 2
                           for k in df.keys() | q.keys()}
        ranked = sorted(((key, _cosine(q, row, weights)) for key, row in rows.items()),
                        key=lambda pair: (-pair[1], pair[0]))
        return [{'vector_id': key, 'similarity': score}
                for key, score in ranked[:top_k] if score > 0.01]

    def status(self) -> dict:
        with self._lock:
            return {
                'rule_count': sum(map(len, self._rows.values())),
                'backend': self._backend,
                'embed_model': self.BGE_MODEL_NAME if self._backend == 'bge-m3' else 'tfidf',
                'index_dir': self.INDEX_DIR,
                'index_read_error': self._unreadable,
            }

    def _save_index(self, rows, backend):
        os.makedirs(self.INDEX_DIR, exist_ok=True)
        filename = os.path.join(self.INDEX_DIR, 'rag_index.json')
        tmp = None
        try:
            with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', dir=self.INDEX_DIR,
                                             delete=False) as f:
                tmp = f.name
                json.dump({'format': _FORMAT, 'backend': backend, 'rows': rows},
                          f, ensure_ascii=False, allow_nan=False, separators=(',', ':'))
                f.flush()
                os.fsync(f.fileno())
            os.replace(tmp, filename)
            tmp = None
        finally:
            if tmp is not None:
                try:
                    os.unlink(tmp)
                except FileNotFoundError:
                    pass

    def _load_index(self):
        try:
            with open(os.path.join(self.INDEX_DIR, 'rag_index.json'), encoding='utf-8') as f:
                data = json.load(f)
            backend = data['backend']
            if data['format'] != _FORMAT or backend not in ('tfidf', 'bge-m3'):
                raise ValueError('unsupported index')
            rows = data['rows']
            for scope, docs in rows.items():
                if scope and not valid_process(scope):
                    raise ValueError('invalid scope')
                for key, vector in docs.items():
                    if not _valid_id(key) or not vector:
                        raise ValueError('invalid record')
                    if any(not 0 <= int(k) < _BUCKETS or str(int(k)) != k
                           or type(v) not in (float, int) or not math.isfinite(v)
                           or (backend == 'tfidf' and (v <= 0 or not float(v).is_integer()))
                           for k, v in vector.items()):
                        raise ValueError('invalid vector')
                    docs[key] = {int(k): v for k, v in vector.items()}
            self._rows, self._backend = rows, backend
        except FileNotFoundError:
            return
        except (OSError, ValueError, TypeError, KeyError, AttributeError, OverflowError, RecursionError):
            self._unreadable = True
