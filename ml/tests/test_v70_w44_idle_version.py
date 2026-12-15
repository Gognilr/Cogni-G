"""Q225: real status/cancel handlers and job object, no sockets, inference or model files."""
from io import BytesIO
import json
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch


def probe():
    check = TestCase()
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    with TemporaryDirectory() as root, patch.dict(os.environ, ML_MODEL_DIR=root, ML_AUTH_TOKEN='synthetic'):
        import server
        check.assertEqual(server.ML_MODEL_DIR, os.path.abspath(root))
        selected = SimpleNamespace(_process_code='proc_a', _loaded_training_run_id='r1')
        current = SimpleNamespace(_process_code='proc_a', _loaded_training_run_id='other')
        entry = {'engine': selected}
        default = {'training': current, 'prediction': None, 'reverse': server.ReverseInferenceEngine(current)}
        idle = dict(ok=True, status='idle', served_training_run_id=None)
        signed = dict(idle, served_training_run_id='r1')
        receipts = {}

        def select(pc, run):
            if pc == 'proc_a' and run == 'r1':
                return entry
            raise server.ModelVersionUnavailable('VERSION_NOT_FOUND', 'synthetic missing')

        def post(op, run='r1', expected=200):
            handler = object.__new__(server.MLHandler)
            handler.path = '/reverse_infer_' + op
            payload = {'process_code': 'proc_a'}
            if run is not None:
                payload['training_run_id'] = run
            wire = json.dumps(payload).encode()
            handler.headers = {'Content-Length': str(len(wire)), 'X-ML-Token': 'synthetic'}
            handler.rfile = BytesIO(wire)
            response = []
            handler._send_json = lambda value: response.append((200, value))
            handler._send_error = lambda code, *args: response.append((code, None))
            with patch.object(server, '_bundle_for', return_value=default), \
                    patch.object(server, '_versioned_bundle', side_effect=select):
                handler._handle_post()
            check.assertEqual(len(response), 1)
            check.assertEqual(response[0][0], expected)
            return response[0][1]

        for op, method in (('status', 'get_job'), ('cancel', 'cancel_job')):
            receipts[op + '_idle'] = post(op)
            check.assertEqual(receipts[op + '_idle'], signed)
            check.assertEqual(getattr(entry['reverse'], method)(), idle)
            check.assertEqual(post(op, None), idle)
            post(op, 'absent', 409)
            for key, bad in (('_loaded_training_run_id', None), ('_loaded_training_run_id', 'r2'),
                             ('_process_code', 'proc_b')):
                with patch.object(selected, key, bad):
                    check.assertEqual(post(op), idle)
            for altered in (dict(ok=True, status='idle'), dict(idle, ok=False), dict(idle, ok=1), dict(idle, job_id='existing'),
                            dict(idle, status='running'), dict(idle, status='done', result={}),
                            dict(idle, served_training_run_id='wrong')):
                with patch.object(entry['reverse'], method, return_value=altered.copy()):
                    actual = post(op)
                    check.assertEqual(actual, altered)
                    if actual.get('served_training_run_id') == 'wrong':
                        receipts[op + '_wrong'] = actual
            print('PASS requested idle, unversioned, missing or mismatched version, active job:', op)
        # 仅主动采样禁止缺省或空版本：在请求选择模型之前失败，不声称用了某个版本。
        for key in ({}, {'training_run_id': None}):
            body = json.dumps({'process_code': 'proc_a', **key}).encode()
            handler = object.__new__(server.MLHandler)
            handler.path = '/suggest_sampling'
            handler.headers = {'Content-Length': str(len(body)), 'X-ML-Token': 'synthetic'}
            handler.rfile = BytesIO(body)
            response = []
            handler._send_json = response.append
            with patch.object(server, '_engine_for', side_effect=AssertionError('loaded default')), \
                    patch.object(server, '_versioned_bundle', side_effect=AssertionError('loaded version')):
                handler._handle_post()
            check.assertEqual(len(response), 1)
            check.assertIs(response[0].get('ok'), False)
            check.assertEqual(response[0].get('code'), 'MODEL_VERSION_UNAVAILABLE')
            check.assertIn('版本', response[0]['error'])
            check.assertNotIn('suggestions', response[0])
            check.assertNotIn('served_training_run_id', response[0])
        print('PASS unversioned/null sampling: no model lookup, output or version stamp')
        return receipts


if __name__ == '__main__':
    probe()
