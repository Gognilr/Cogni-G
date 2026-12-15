"""Q226: offline Chinese retrieval and atomic, process-scoped persistence."""
from concurrent.futures import ThreadPoolExecutor
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from unittest import TestCase, main
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


class RagTest(TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.index = self.root / 'rag_index' / 'rag_index.json'
        with patch.dict(os.environ, ML_MODEL_DIR=tmp.name):
            from engines.rag import RagEngine
        # 不触及已有模型；同进程其他测试可能已导入 common。
        self.enterContext(patch.object(RagEngine, 'INDEX_DIR', str(self.index.parent)))
        if 'sentence_transformers' in sys.modules:
            self.addCleanup(sys.modules.__setitem__, 'sentence_transformers', sys.modules['sentence_transformers'])
        else:
            self.addCleanup(sys.modules.pop, 'sentence_transformers', None)
        sys.modules['sentence_transformers'] = None
        self.engine = RagEngine

    def test_model_directory(self):
        import subprocess
        code = ('from engines.rag import RagEngine; import os; '
                'assert RagEngine.INDEX_DIR == os.path.join(os.environ["ML_MODEL_DIR"], "rag_index")')
        subprocess.run([sys.executable, '-B', '-c', code], check=True,
                       cwd=Path(__file__).resolve().parents[1],
                       env=dict(os.environ, ML_MODEL_DIR=str(self.root)))

    def test_three_and_restart(self):
        records = {'a': '温度传感器维护', 'b': '水泵叶轮检修手册', 'c': '中央控制室巡检日志'}
        rag = self.engine()
        for key, text in records.items():
            self.assertTrue(rag.embed(key, text)['ok'])
        self.assertEqual(rag.retrieve('水泵叶轮', 1)[0]['vector_id'], 'b')
        old = self.index.read_bytes()
        self.assertNotIn(records['b'].encode(), old)
        self.assertEqual(self.engine().status()['rule_count'], 3)
        self.assertEqual(self.engine().retrieve('温度传感器', 1)[0]['vector_id'], 'a')
        self.assertEqual(rag.retrieve('不存在的词'), [])
        self.assertEqual(self.index.read_bytes(), old)
        self.assertTrue(rag.embed('a', '办公平台管理')['ok'])
        self.assertEqual(self.engine().status()['rule_count'], 3)
        self.assertEqual(self.engine().retrieve('温度传感器'), [])

    def test_scope_and_rebuild(self):
        rag = self.engine()
        self.assertTrue(rag.embed('a', '水泵叶轮', process_code='A')['ok'])
        self.assertTrue(rag.embed('a', '办公室管理', process_code='B')['ok'])
        self.assertTrue(rag.embed('legacy', '水泵叶轮')['ok'])
        rag = self.engine()
        self.assertEqual([h['vector_id'] for h in rag.retrieve('水泵叶轮', process_code='A')], ['a'])
        self.assertEqual(rag.retrieve('水泵叶轮', process_code='B'), [])
        self.assertEqual(rag.retrieve('水泵叶轮', process_code=''), [])
        self.assertEqual([h['vector_id'] for h in rag.retrieve('水泵叶轮')], ['legacy'])
        self.assertTrue(rag.rebuild([dict(vector_id='n', text='锅炉检修')], process_code='A')['ok'])
        self.assertFalse(rag.embed('a', '办公', process_code=' ')['ok'])
        rag = self.engine()
        self.assertEqual(rag.retrieve('水泵叶轮', process_code='A'), [])
        self.assertEqual(rag.retrieve('锅炉检修', process_code='A')[0]['vector_id'], 'n')
        self.assertEqual(rag.retrieve('办公室管理', process_code='B')[0]['vector_id'], 'a')
        self.assertEqual(rag.retrieve('锅炉检修', 0, process_code='A'), [])

    def test_failed_write_and_rebuild_keep_previous(self):
        rag = self.engine()
        self.assertTrue(rag.embed('a', '水泵叶轮')['ok'])
        old = self.index.read_bytes()
        with patch('os.replace', side_effect=OSError('simulated disk failure')):
            self.assertFalse(rag.embed('b', '锅炉检修')['ok'])
            self.assertFalse(rag.rebuild([])['ok'])
        self.assertFalse(rag.rebuild([dict(vector_id='b', text='锅炉检修'), {}])['ok'])
        self.assertEqual(list(self.index.parent.iterdir()), [self.index])
        self.assertEqual(self.index.read_bytes(), old)
        self.assertEqual(rag.retrieve('锅炉检修'), [])
        self.assertEqual(rag.retrieve('水泵叶轮')[0]['vector_id'], 'a')

    def test_invalid_index_not_silently_overwritten(self):
        self.index.parent.mkdir()
        for invalid in (b'bad', b'{"ids":["a"],"vectors":[[1]],"backend":"tfidf"}'):
            self.index.write_bytes(invalid)
            rag = self.engine()
            self.assertEqual(rag.retrieve('水泵'), [])
            self.assertFalse(rag.embed('b', '锅炉检修')['ok'])
            self.assertEqual(self.index.read_bytes(), invalid)

    def test_concurrent_single_engine(self):
        rag = self.engine()
        with ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(lambda i: rag.embed(str(i), '检修手册' + str(i)), range(9)))
        self.assertTrue(all(row['ok'] for row in results))
        self.assertEqual(self.engine().status()['rule_count'], 9)


if __name__ == '__main__':
    main(verbosity=2)
