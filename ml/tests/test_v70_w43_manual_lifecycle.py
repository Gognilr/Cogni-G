"""06-G: call the actual POST route with synthetic engines, no listener or training."""
import io
import os
import sys
import tempfile
from pathlib import Path
from types import SimpleNamespace


def main():
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    with tempfile.TemporaryDirectory() as root:
        os.environ['ML_MODEL_DIR'] = root
        os.environ['ML_AUTH_TOKEN'] = 'ephemeral-fixture'
        import server

        def request(token='ephemeral-fixture'):
            out = []
            handler = SimpleNamespace(
                path='/training_activity', rfile=io.BytesIO(b'{}'),
                headers={'X-ML-Token': token, 'Content-Length': '2'},
                _MAX_BODY_SIZE=server.MLHandler._MAX_BODY_SIZE,
                _send_json=out.append, _send_error=lambda status, *_: out.append(status))
            server.MLHandler._handle_post(handler)
            assert len(out) == 1, out
            return out[0]

        def bundle(code):
            def status():
                return {'training_code': code, 'process_code': 'NOT_FOR_IPC'}
            return {'training': SimpleNamespace(get_status=status)}

        previous = server._engine_bundles
        try:
            assert request('wrong') == 403
            # 真实初始对象亦须提供统一状态码；测试中不执行训练。
            assert request() == {'ok': True, 'active': False}
            server._engine_bundles = {}
            assert request() == {'ok': False}
            server._engine_bundles['first'] = bundle('TRAINING_IDLE')
            server._engine_bundles['other'] = bundle('TRAINING_IN_PROGRESS')
            assert request() == {'ok': True, 'active': True}
            server._engine_bundles['other'] = bundle('TRAINING_FAILED')
            assert request() == {'ok': True, 'active': False}
            server._engine_bundles['other'] = bundle(None)
            assert request() == {'ok': False}
            assert set(server._engine_bundles) == {'first', 'other'}
        finally:
            server._engine_bundles = previous
    print('PASS Q141 PYTHON ALL ENGINES')


if __name__ == '__main__':
    main()
