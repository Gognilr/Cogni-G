"""Q-227 sidecar acceptance; train via /set_schema and /train through real local HTTP."""
import concurrent.futures
import json
import math
import os
import socket
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path


SCOPE = 'q227_fixture'
TOKEN = 'synthetic-q227-fixture-token'
ML = Path(__file__).resolve().parents[1]


class PublicationEntry(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.data = Path(self.tmp.name) / 'models'
        self.log = Path(self.tmp.name) / 'sidecar.log'
        self.service = None
        self.addCleanup(self.stop)
        scope = self.data / SCOPE
        scope.mkdir(parents=True)
        # Not valid pickle bytes. R56 must reject BEFORE opening this legacy artifact.
        (scope / 'model_meta.json').write_text('{}', 'utf-8')
        (scope / 'feature_scaler.pkl').write_bytes(b'legacy-format-must-not-load')

    def start(self):
        with socket.socket() as probe:
            probe.bind(('127.0.0.1', 0))
            self.port = probe.getsockname()[1]
        env = dict(os.environ, ML_MODEL_DIR=str(self.data), ML_PORT=str(self.port),
                   ML_AUTH_TOKEN=TOKEN, PYTHONUNBUFFERED='1', OMP_NUM_THREADS='2',
                   OPENBLAS_NUM_THREADS='1', MKL_NUM_THREADS='1')
        env.pop('ML_PARENT_PID', None)
        with self.log.open('ab') as handle:
            self.service = subprocess.Popen([sys.executable, str(ML / 'server.py')], cwd=ML,
                                            env=env, stdout=handle, stderr=handle)
        until = time.monotonic() + 20
        while self.service.poll() is None and time.monotonic() < until:
            try:
                self.call('/health')
                return
            except (OSError, TimeoutError):
                time.sleep(0.1)
        self.fail(self.log.read_text('utf-8'))

    def stop(self):
        if self.service is not None:
            self.service.terminate()
            try:
                self.service.wait(10)
            except subprocess.TimeoutExpired:
                self.service.kill()
                self.service.wait(5)
            self.service = None

    def call(self, endpoint, payload=None):
        headers = {'X-ML-Token': TOKEN, 'Content-Type': 'application/json'}
        data = None if payload is None else json.dumps({'process_code': SCOPE, **payload}).encode('utf-8')
        req = urllib.request.Request(f'http://127.0.0.1:{self.port}{endpoint}', data=data, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=20) as response:
                return response.status, json.load(response)
        except urllib.error.HTTPError as exc:
            return exc.code, json.load(exc)

    def train(self, version, revision, labels):
        code, config = self.call('/set_schema', {
            'config_revision': revision, 'feature_cols': ['f1', 'f2'],
            'label_cols': labels, 'model_type': 'pls', 'validation_mode': 'random_kfold',
            'validation_folds': 3,
        })
        self.assertTrue(code == 200 and config.get('ok'), config)
        rows = []
        for i in range(54):
            x, z = i / 8, math.sin(i / 5)
            rows.append({'f1': x, 'f2': z, 'y1': 1.0 + 2.0 * x + 0.7 * z,
                         'y2': 2.0 + 0.3 * x - 1.7 * z})
        code, result = self.call('/train', {
            'config_revision': revision, 'training_run_id': version,
            'samples': rows, 'replace_pool': True,
        })
        self.assertTrue(code == 200 and result.get('ok'), result)

    def await_training(self, targets, readiness='ML_READY'):
        until = time.monotonic() + 90
        while time.monotonic() < until:
            _, status = self.call('/train_status', {})
            if status.get('status') == 'failed':
                self.fail(str(status) + '\n' + self.log.read_text('utf-8'))
            if status.get('model_loaded') and status.get('targets') == targets \
                    and status.get('readiness_code') == readiness and status.get('progress') != 0:
                return status
            time.sleep(0.05)
        self.fail('model did not become ready\n' + self.log.read_text('utf-8'))

    def predict(self, version=None):
        payload = {'task_context': {'feature_row': {'f1': 3.0, 'f2': 0.1},
                                    'data_quality': {'grade': 'A', 'score': 100}}}
        if version:
            payload['training_run_id'] = version
        return self.call('/predict', payload)

    def test_actual_train_restart_shrink_and_reads_never_mix(self):
        self.start()
        http, legacy = self.predict()
        self.assertEqual(http, 200, legacy)
        self.assertEqual(legacy.get('blocked_code'), 'MODEL_RETRAIN_REQUIRED', legacy)
        self.assertIn('重新训练', legacy['error'])

        self.train('first', 1, ['y1', 'y2'])
        self.await_training(['y1', 'y2'])
        code, first_model = self.call('/model_version_status', {'training_run_id': 'first'})
        self.assertEqual(code, 200, first_model)
        self.assertEqual(first_model['targets'], ['y1', 'y2'])
        self.assertEqual(self.predict()[1]['served_training_run_id'], 'first')

        self.train('second', 2, ['y1'])
        with concurrent.futures.ThreadPoolExecutor(max_workers=4) as executor:
            concurrent_reads = list(executor.map(lambda _index: self.predict(), range(12)))
        self.await_training(['y1'])
        for code, prediction in [*concurrent_reads, self.predict()]:
            self.assertEqual(code, 200, prediction)
            served = prediction['served_training_run_id']
            self.assertIn(served, ('first', 'second'), prediction)
            self.assertEqual(served, prediction['model_version'])
            payload = json.loads(prediction['prediction_json'])
            keys = {item['field_code'] for item in payload['predictions']}
            if keys:  # a genuinely abstained request may return zero targets
                self.assertEqual(keys, {'y1', 'y2'} if served == 'first' else {'y1'})

        old = self.data / SCOPE / 'versions' / 'first'
        new = old.with_name('second')
        self.assertTrue((old / 'xgb_model_y2.pkl').is_file())
        self.assertFalse((new / 'xgb_model_y2.pkl').exists())
        self.assertEqual((self.data / SCOPE / 'feature_scaler.pkl').read_bytes(),
                         b'legacy-format-must-not-load')

        template = Path(self.tmp.name) / 'template.xlsx'
        cache = self.data / SCOPE / 'schema_config.json'
        prior = cache.read_bytes()
        code, exported = self.call('/export_template', {'output_path': str(template),
                                  'feature_cols': ['template_only'], 'label_cols': ['template_target']})
        self.assertTrue(code == 200 and exported.get('ok') and template.is_file(), exported)
        self.assertEqual(cache.read_bytes(), prior)

        self.stop()
        self.start()
        self.assertEqual(self.predict()[1]['served_training_run_id'], 'second')
        self.assertEqual(self.predict('first')[1]['served_training_run_id'], 'first')
        _, status = self.call('/train_status', {})
        self.assertEqual(status['targets'], ['y1'])
        self.assertEqual(cache.read_bytes(), prior)

        # A sidecar restart only restores its cache, not authorization for a new formal run.
        _, result = self.call('/train', {'training_run_id': 'without_reack', 'config_revision': 2,
                             'samples': [{'f1': 1, 'f2': 2, 'y1': 3}]})
        self.assertEqual(result.get('code'), 'TRAINING_CONFIG_REVISION_MISMATCH', result)

        code, cleared = self.call('/clear_data', {})
        self.assertTrue(code == 200 and cleared.get('ok'), cleared)
        self.assertIsNone(self.predict()[1]['served_training_run_id'])
        code, denied = self.call('/model_version_status', {'training_run_id': 'first'})
        self.assertEqual(code, 409, denied)  # previously cached explicit archive also revoked
        self.assertTrue((old / 'xgb_model_y2.pkl').is_file())


if __name__ == '__main__':
    unittest.main()
