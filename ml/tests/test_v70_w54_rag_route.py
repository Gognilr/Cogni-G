"""Synthetic requests through the ML sidecar POST handler; no listeners or training."""
from io import BytesIO
import json
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch


def probe():
    check = TestCase()
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    with TemporaryDirectory() as root, patch.dict(os.environ, ML_MODEL_DIR=root, ML_AUTH_TOKEN='synthetic'):
        import server
        check.assertEqual(server.ML_MODEL_DIR, os.path.abspath(root))

        def post(route, status=200, **data):
            handler = object.__new__(server.MLHandler)
            handler.path = '/rag/' + route
            body = json.dumps(data).encode()
            handler.headers = {'Content-Length': str(len(body)), 'X-ML-Token': 'synthetic'}
            handler.rfile = BytesIO(body)
            reply = []
            handler._send_error = lambda s, m, extra=None: reply.append((s, m))
            handler._send_json = lambda value: reply.append((200, json.loads(json.dumps(value))))
            handler._handle_post()
            check.assertEqual(len(reply), 1)
            check.assertEqual(reply[0][0], status)
            return reply[0][1]

        def ids(**scope):
            return [r['vector_id'] for r in post('retrieve', query='水泵叶轮', **scope)['hits']]

        for key, scope in [('legacy', {}), ('x', {'process_code': 'A'}), ('y', {'process_code': 'B'})]:
            check.assertTrue(post('embed', vector_id=key, text='水泵叶轮', **scope)['ok'])
        server._rag_engine = server.RagEngine()
        check.assertEqual(ids(), ['legacy'])
        check.assertEqual(ids(process_code='A'), ['x'])
        check.assertEqual(ids(process_code='B'), ['y'])
        check.assertEqual(ids(process_code='C'), [])
        for bad in ['', ' ', None, False]:
            post('retrieve', status=400, query='水泵叶轮', process_code=bad)
            post('embed', status=400, vector_id='z', text='水泵叶轮', process_code=bad)
            post('rebuild', status=400, items=[], process_code=bad)
        check.assertFalse(post('rebuild', process_code='A')['ok'])
        check.assertFalse(post('rebuild', items=[dict(vector_id='z', text='水泵叶轮', process_code=None)])['ok'])
        check.assertFalse(post('rebuild', items=[{'vector_id': 'z', 'process_code': 'B',
                                                'text': '水泵叶轮'}], process_code='A')['ok'])
        check.assertEqual(ids(process_code='A'), ['x'])
        check.assertTrue(post('rebuild', items=[], process_code='A')['ok'])
        check.assertEqual(ids(process_code='A'), [])
        check.assertEqual(ids(process_code='B'), ['y'])
        check.assertEqual(ids(), ['legacy'])
        print('PASS scoped embed + restart + retrieve + rebuild; legacy isolated; invalid scopes denied')


if __name__ == '__main__':
    probe()
