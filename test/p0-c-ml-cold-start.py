"""P0-C ML 冷启动状态机与并发查询专项。

仅替换 training 模块内的依赖导入函数，不加载真实 numpy/xgboost，
用于稳定复现低速预热、依赖缺失和异常失败。
"""
import os
import sys
import tempfile
import threading
import time
import unittest


REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ML_ROOT = os.path.join(REPO_ROOT, 'ml')
if ML_ROOT not in sys.path:
    sys.path.insert(0, ML_ROOT)

_TEMP_MODELS = tempfile.TemporaryDirectory(prefix='cogni-g-p0c-models-')
os.environ['ML_MODEL_DIR'] = _TEMP_MODELS.name

from engines import training as training_module  # noqa: E402


class ColdStartStateTests(unittest.TestCase):
    def setUp(self):
        self.original_import = training_module._try_import_ml

    def tearDown(self):
        training_module._try_import_ml = self.original_import

    def test_status_never_imports_dependencies(self):
        calls = []

        def forbidden_import():
            calls.append(True)
            raise AssertionError('get_status 不得触发依赖导入')

        training_module._try_import_ml = forbidden_import
        engine = training_module.TrainingEngine('p0c-status-only')
        status = engine.get_status()
        self.assertEqual(status['service_state'], 'alive')
        self.assertEqual(status['readiness_code'], 'SERVICE_ALIVE')
        self.assertIsNone(status['ml_available'])
        self.assertEqual(calls, [])

    def test_slow_prewarm_keeps_concurrent_status_fast(self):
        calls = []
        release = threading.Event()

        def slow_import():
            calls.append(True)
            release.wait(3)
            return True, {'joblib': object()}

        training_module._try_import_ml = slow_import
        engine = training_module.TrainingEngine('p0c-slow')
        first = engine.prewarm_dependencies_async()
        second = engine.prewarm_dependencies_async()
        self.assertIs(first, second, '并发预热必须复用同一线程')

        deadline = time.monotonic() + 2
        while engine.get_status()['service_state'] != 'warming' and time.monotonic() < deadline:
            time.sleep(0.01)
        self.assertEqual(engine.get_status()['service_state'], 'warming')

        durations = []
        states = []

        def query():
            started = time.monotonic()
            states.append(engine.get_status()['service_state'])
            durations.append(time.monotonic() - started)

        workers = [threading.Thread(target=query) for _ in range(24)]
        for worker in workers:
            worker.start()
        for worker in workers:
            worker.join(1)
        self.assertEqual(states, ['warming'] * 24)
        self.assertLess(max(durations), 0.2, 'warming 状态查询被重型导入阻塞')

        release.set()
        first.join(3)
        self.assertFalse(first.is_alive())
        status = engine.get_status()
        self.assertEqual(status['service_state'], 'degraded')
        self.assertEqual(status['readiness_code'], 'MODEL_NOT_LOADED')
        self.assertTrue(status['ml_available'])
        self.assertEqual(len(calls), 1)

    def test_missing_dependencies_are_stable_degraded(self):
        training_module._try_import_ml = lambda: (
            False,
            {'error': "No module named 'xgboost'"},
        )
        engine = training_module.TrainingEngine('p0c-degraded')
        engine.prewarm_dependencies()
        first = engine.get_status()
        second = engine.get_status()
        self.assertEqual(first['service_state'], 'degraded')
        self.assertEqual(first['readiness_code'], 'ML_DEPENDENCY_UNAVAILABLE')
        self.assertFalse(first['retryable'])
        self.assertEqual(second['readiness_code'], first['readiness_code'])

    def test_unexpected_prewarm_error_is_failed(self):
        def explode():
            raise RuntimeError('synthetic prewarm failure')

        training_module._try_import_ml = explode
        engine = training_module.TrainingEngine('p0c-failed')
        engine.prewarm_dependencies()
        status = engine.get_status()
        self.assertEqual(status['service_state'], 'failed')
        self.assertEqual(status['readiness_code'], 'ML_PREWARM_FAILED')
        self.assertFalse(status['retryable'])


if __name__ == '__main__':
    unittest.main(verbosity=2)
