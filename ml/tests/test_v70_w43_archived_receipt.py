"""Q209: run this file as a standalone test. No server, training, model loads or DB."""
import copy
import hashlib
import io
import json
import os
from pathlib import Path
import sys
import tempfile
from unittest import TestCase
from unittest.mock import patch


def probe():
    check = TestCase()
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    with tempfile.TemporaryDirectory(prefix='q209-receipt-') as folder, \
            patch.dict(os.environ, ML_MODEL_DIR=folder, ML_AUTH_TOKEN=''):
        from engines.rag import RagEngine
        with patch.object(RagEngine, '_load_index'):
            import server
        check.assertEqual(server.ML_MODEL_DIR, os.path.abspath(folder))
        pc = 'scope_a'
        mode = 'time_rolling_batch'
        engine = server._engine_for(pc)
        store = engine._generation_store

        from engines.safe_artifact_loader import atomic_write_json, verify_ml_artifacts

        def publish(run, r2, n, number, *, interrupted=False):
            metrics = {'quality': {'r2': r2, 'validation_mode': mode}}
            intervals = {'quality': {'split_mode': mode, 'calibrated': False, 'status': 'unavailable',
                                     'calibration_n': n, 'evaluation_n': 1, 'empirical_coverage': None}}
            meta = dict(training_run_id=run, target_cols=['quality'], sample_count=12,
                        metrics=metrics, interval_calibration=intervals)

            def writer(p):
                (p / 'model_meta.json').write_text(json.dumps(meta), encoding='utf-8')
                for name in ('feature_scaler.pkl', 'xgb_model_quality.pkl'):
                    (p / name).write_bytes(b'INERT MARKER ONLY')

            g = store.publish(1, {'validation_mode': mode}, ['quality'], writer,
                              generation_id=run, expected_token=store.token())
            snapshot = Path(engine.VERSION_SNAPSHOTS_DIR) / f'{number}.json'
            snapshot.parent.mkdir(exist_ok=True)
            info = dict(version_id=number, trained_at=f'synthetic-{run}', source='synthetic',
                        sample_count=12, pool_sha256=hashlib.sha256(run.encode()).hexdigest())
            art = dict(model_meta=str(g.directory / 'model_meta.json'),
                       scaler=str(g.directory / 'feature_scaler.pkl'),
                       models=[str(g.directory / 'xgb_model_quality.pkl')], snapshot_path=str(snapshot))
            engine._version_log.append(dict(**info, training_run_id=run, target_count=1,
                                            artifacts=art, validation_mode=mode,
                                            interval_calibration=copy.deepcopy(intervals)))
            engine._version_log = engine._version_log[-20:]
            engine._save_version_log()  # producer phase 1, snapshot not yet written
            if not interrupted:
                atomic_write_json(str(snapshot), info)
                engine._version_log[-1].update(snapshot_path=str(snapshot),
                                                artifact_paths={k: art[k] for k in ('model_meta', 'scaler', 'models')})
                engine._save_version_log()  # phase 2 after success
            engine._last_metrics = metrics
            return g

        def request(payload):
            body = json.dumps(payload).encode()
            handler = object.__new__(server.MLHandler)
            handler.path = '/training_versions'
            handler.headers = {'Content-Length': str(len(body))}
            handler.rfile = io.BytesIO(body)
            reply = []
            handler._send_json = lambda result: reply.append((200, json.loads(json.dumps(result))))
            handler._send_error = lambda status, message, extra=None: reply.append((status, extra))
            handler._handle_post()
            check.assertEqual(len(reply), 1)
            return reply[0]

        a = publish('run_A', 0, 1, 1)
        publish('run_B', -0.4, 2, 2)
        payload = dict(process_code=pc, training_run_id='run_A')
        control = request(dict(process_code=pc))
        check.assertEqual(len(control[1]['versions']), 2)
        check.assertNotIn('metrics', control[1]['versions'][0])
        status, result = request(payload)
        check.assertEqual(status, 200)
        check.assertTrue(result['ok'])
        check.assertEqual(len(result['versions']), 1, 'requested run must not return recent history')
        row = result['versions'][0]
        check.assertEqual(row['training_run_id'], row['model_generation']['generation_id'])
        check.assertEqual(row['process_code'], pc)
        check.assertEqual(row['model_generation']['schema_hash'], a.schema_hash)
        check.assertEqual(row['metrics']['quality']['r2'], 0)
        check.assertEqual(row['interval_calibration']['quality']['calibration_n'], 1)
        check.assertEqual(row['interval_calibration']['quality']['calibrated'], False)
        check.assertEqual(engine.get_status()['metrics']['quality']['r2'], -0.4)
        check.assertEqual(request(dict(process_code=pc)), control)
        print('PASS archived A after B, zero and unavailable retained; unscoped history unchanged')

        for bad in [dict(training_run_id='run_A'), dict(payload, process_code='scope_b'),
                    *(dict(payload, training_run_id=r) for r in [None, '', 'run_A ', 'missing'])]:
            check.assertIn(request(bad)[0], (400, 409), bad)
        original, other = engine._version_log
        for versions in [[original, original], [other], [dict(original, process_code='scope_b')],
                         [dict(original, artifacts=other['artifacts'])], [dict(original, target_count=2)],
                         [dict(original, sample_count=True)], [dict(original, validation_mode='time_rolling')],
                         [dict(original, interval_calibration=other['interval_calibration'])],
                         [dict(original, interval_calibration={})]]:
            with patch.object(engine, '_version_log', versions):
                check.assertEqual(request(payload)[0], 409, versions)
        print('PASS no default, duplicate, wrong process, cross-run paths, counts, modes or mixed calibration')
        # Only damage the disposable synthetic fixture, not the working data or installed models.
        (a.directory / 'model_meta.json').write_text('{}', encoding='utf-8')
        check.assertEqual(request(payload)[0], 409)
        check.assertEqual(request(dict(payload, training_run_id='run_B'))[0], 200)
        print('PASS broken A refused without fallback; B unchanged')
        # Reproduce _vid = len(history) + 1 after truncation. The next 21.json write never happened.
        engine._version_log.extend({'version_id': i} for i in range(3, 21))
        publish('prior', 0, 1, len(engine._version_log) + 1)
        prior = dict(payload, training_run_id='prior')
        check.assertEqual(request(prior)[0], 200)
        current = dict(payload, training_run_id='current')
        publish('current', 0, 1, len(engine._version_log) + 1, interrupted=True)
        active = engine._version_log[-1]
        slot = Path(active['artifacts']['snapshot_path'])
        old = json.loads(slot.read_text(encoding='utf-8'))
        check.assertEqual(old['version_id'], 21)
        check.assertNotEqual(old['pool_sha256'], active['pool_sha256'])
        check.assertNotIn('snapshot_path', active)
        verify_ml_artifacts(engine._model_dir)  # even the root manifest validates the stale pair!
        status = request(current)[0]
        print('REUSED #21: valid manifest, phase 1 only, prior bytes still present, HTTP', status)
        check.assertEqual(status, 409)
        check.assertEqual(request(prior)[0], 409)

        # A valid manifest alone cannot substitute for the producer's second publication.
        fresh = {k: active[k] for k in ('version_id', 'source', 'sample_count', 'trained_at', 'pool_sha256')}
        atomic_write_json(str(slot), fresh)
        engine._save_version_log()
        check.assertEqual(request(current)[0], 409)
        paths = {k: active['artifacts'][k] for k in ('model_meta', 'scaler', 'models')}
        active.update(snapshot_path=str(slot), artifact_paths=paths)
        check.assertEqual(request(current)[0], 409, 'memory phase 2 alone is not durable')
        engine._save_version_log()
        check.assertEqual(request(current)[0], 200)
        for changed in [old, dict(fresh, pool_sha256=old['pool_sha256']), dict(fresh, sample_count=11),
                        dict(fresh, version_id=20), dict(fresh, trained_at=old['trained_at']),
                        dict(fresh, process_code='scope_b'), dict(fresh, training_run_id='prior')]:
            atomic_write_json(str(slot), changed)
            engine._save_version_log()
            check.assertEqual(request(current)[0], 409, changed)
        atomic_write_json(str(slot), fresh)
        check.assertEqual(request(current)[0], 409, 'modified snapshot outside manifest')
        engine._save_version_log()
        check.assertEqual(request(current)[0], 200)
        check.assertEqual(request(prior)[0], 409)
        print('PASS phase 2 durable + same version, time, digest, sample count, scope and sealed bytes')
        return result


if __name__ == '__main__':
    probe()
