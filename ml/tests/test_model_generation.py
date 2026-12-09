"""Synthetic Q-227 publication/restart tests, with no models or plant data.

Run from repository root: python -m unittest discover -s ml/tests -p test_model_generation.py -v
"""
import json
import multiprocessing
import os
import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from engines.model_generation import GenerationStore, GenerationUnavailable, LoadedModelBundle
from engines.safe_artifact_loader import write_trust_manifest


SCHEMA = {'features': ['f1', 'f2'], 'algorithm': 'test'}


def _writer(tag, targets, quantiles=False):
    def write(directory):
        (directory / 'model_meta.json').write_text(json.dumps({'target_cols': targets}), 'utf-8')
        (directory / 'feature_scaler.pkl').write_bytes(tag.encode())
        for target in targets:
            (directory / f'xgb_model_{target}.pkl').write_bytes(tag.encode())
            if quantiles:
                for suffix in ('_q10', '_q90'):
                    (directory / f'xgb_model_{target}{suffix}.pkl').write_bytes(tag.encode())
    return write


def _publish(store, run, targets, revision=1, *, token=None, quantiles=False):
    return store.publish(revision, SCHEMA, targets, _writer(run, targets, quantiles),
                         generation_id=run, expected_token=token)


def _crash_writer(root, run, phase):
    store = GenerationStore(root, 'process_a')
    update = store._set_state_locked

    def crash(state):
        if phase == 'after':
            update(state)
        os._exit(27)

    store._set_state_locked = crash
    _publish(store, run, ['quality'], token=store.token())


def _pinned_reader(root, pinned, release, result):
    store = GenerationStore(root, 'process_a')
    with store.open_current() as generation:
        first = (generation.directory / 'feature_scaler.pkl').read_bytes()
        pinned.set()
        if not release.wait(15):
            raise TimeoutError('test did not release reader')
        second = (generation.directory / 'xgb_model_quality.pkl').read_bytes()
        result.put((generation.generation_id, first, second))


def _waiting_writer(root, started, committed, result, old_token):
    store = GenerationStore(root, 'process_a')
    started.set()
    try:
        new = _publish(store, 'next', ['quality'], token=old_token)
        result.put(new.generation_id)
        committed.set()
    except Exception as exc:
        result.put(str(exc))


class GenerationTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name) / 'process_a'
        self.store = GenerationStore(self.root, 'process_a')

    def assert_unavailable(self, code, call):
        with self.assertRaises(GenerationUnavailable) as caught:
            call()
        self.assertEqual(caught.exception.code, code)
        return caught.exception

    def test_restart_and_target_shrink(self):
        first = _publish(self.store, 'first', ['quality', 'old'], quantiles=True)
        second = _publish(self.store, 'second', ['quality'], revision=2, token=self.store.token())
        restarted = GenerationStore(self.root, 'process_a')
        self.assertEqual(restarted.current(2, SCHEMA), second)
        self.assertEqual(second.targets, ('quality',))
        self.assertFalse(any('old' in path.name for path in second.directory.iterdir()))
        self.assertEqual(restarted.load('first', 1, SCHEMA), first)
        self.assertTrue((first.directory / 'xgb_model_old_q90.pkl').is_file())
        self.assert_unavailable('MODEL_RETRAIN_REQUIRED', lambda: restarted.current(1, SCHEMA))
        self.assert_unavailable('MODEL_RETRAIN_REQUIRED', lambda: restarted.current(2, {'features': ['f3']}))
        wrong_process = GenerationStore(self.root, 'process_b')
        self.assert_unavailable('MODEL_RETRAIN_REQUIRED', wrong_process.current)

    def test_legacy_or_corrupt_generation_never_falls_back(self):
        self.root.mkdir()
        (self.root / 'model_meta.json').write_text('{}', 'utf-8')
        expired = self.root / 'versions' / 'legacy'
        expired.mkdir(parents=True)
        _writer('legacy', ['quality'])(expired)
        write_trust_manifest(str(expired))
        self.assertIn('重新训练', str(self.assert_unavailable('MODEL_RETRAIN_REQUIRED', self.store.current)))
        self.assert_unavailable('MODEL_RETRAIN_REQUIRED', lambda: self.store.load('legacy'))

        current = _publish(self.store, 'qualified_format', ['quality'])
        rogue_copy = current.directory.with_name('loose_copy')
        shutil.copytree(current.directory, rogue_copy)
        self.assert_unavailable('MODEL_RETRAIN_REQUIRED', lambda: self.store.load('loose_copy'))
        (current.directory / 'feature_scaler.pkl').write_bytes(b'corrupt')
        self.assert_unavailable('MODEL_RETRAIN_REQUIRED', self.store.current)
        write_trust_manifest(str(current.directory))  # re-hashing on restore must not make it trustworthy.
        self.assert_unavailable('MODEL_RETRAIN_REQUIRED', self.store.current)
        self.assertTrue((self.root / 'model_meta.json').is_file())

    def test_incomplete_and_extra_target_artifacts_are_rejected(self):
        original = _publish(self.store, 'original', ['quality'])
        token = self.store.token()

        for defect in ('missing_target', 'one_quantile', 'unexpected_target'):
            def writer(directory):
                _writer('defect', ['quality'])(directory)
                if defect == 'missing_target':
                    (directory / 'xgb_model_quality.pkl').unlink()
                elif defect == 'one_quantile':
                    (directory / 'xgb_model_quality_q10.pkl').write_bytes(b'tag')
                else:
                    (directory / 'xgb_model_old.pkl').write_bytes(b'tag')

            with self.assertRaises(ValueError):
                self.store.publish(2, SCHEMA, ['quality'], writer, generation_id=defect,
                                   expected_token=token)
            self.assertEqual(self.store.current(), original)
            self.assertFalse((self.store.versions / defect).exists())

    def test_tombstone_rejects_stale_writer_and_keeps_archives(self):
        original = _publish(self.store, 'first', ['quality'])
        token = self.store.token()
        self.store.deactivate()
        self.assert_unavailable('MODEL_PUBLICATION_SUPERSEDED',
                                lambda: _publish(self.store, 'late', ['quality'], token=token))
        restarted = GenerationStore(self.root, 'process_a')
        self.assertIsNone(restarted.current())
        self.assertEqual(restarted.load('first'), original)
        self.assertNotEqual(token, restarted.token())

    def test_real_process_exit_before_and_after_commit(self):
        _publish(self.store, 'initial', ['quality'])
        ctx = multiprocessing.get_context('spawn')
        for phase in ('before', 'after'):
            with self.subTest(phase=phase):
                run = 'crash_' + phase
                worker = ctx.Process(target=_crash_writer, args=(self.root, run, phase))
                worker.start()
                try:
                    worker.join(15)
                    self.assertEqual(worker.exitcode, 27)
                    restarted = GenerationStore(self.root, 'process_a')
                    self.assertEqual(restarted.current().generation_id,
                                     'initial' if phase == 'before' else run)
                    if phase == 'before':
                        self.assertTrue((self.store.versions / run / 'feature_scaler.pkl').is_file())
                        self.assert_unavailable('MODEL_RETRAIN_REQUIRED', lambda: restarted.load(run))
                finally:
                    if worker.is_alive():
                        worker.terminate()
                    worker.join(5)

    def test_multiprocess_reader_stays_on_one_generation(self):
        _publish(self.store, 'initial', ['quality'])
        token = self.store.token()
        ctx = multiprocessing.get_context('spawn')
        pinned, release, started, committed = (ctx.Event() for _ in range(4))
        reader_result, writer_result = ctx.Queue(), ctx.Queue()
        reader = ctx.Process(target=_pinned_reader, args=(self.root, pinned, release, reader_result))
        writer = ctx.Process(target=_waiting_writer,
                             args=(self.root, started, committed, writer_result, token))
        reader.start()
        try:
            self.assertTrue(pinned.wait(10))
            writer.start()
            self.assertTrue(started.wait(10))
            self.assertFalse(committed.wait(0.2))
            release.set()
            self.assertEqual(reader_result.get(timeout=10), ('initial', b'initial', b'initial'))
            self.assertEqual(writer_result.get(timeout=10), 'next')
            for worker in (reader, writer):
                worker.join(10)
                self.assertEqual(worker.exitcode, 0)
            self.assertEqual(self.store.current().generation_id, 'next')
        finally:
            release.set()
            for worker in (reader, writer):
                if worker.pid is not None:
                    if worker.is_alive():
                        worker.terminate()
                    worker.join(5)
            reader_result.close()
            writer_result.close()

    def test_rename_failure_keeps_old_pointer_reachable(self):
        old = _publish(self.store, 'first', ['quality'])
        token = self.store.token()
        replace = os.replace

        def denied(source, destination):
            if destination == self.store.pointer:
                raise PermissionError('synthetic pointer sharing conflict')
            return replace(source, destination)

        with patch('engines.model_generation.os.replace', side_effect=denied):
            with self.assertRaises(PermissionError):
                _publish(self.store, 'denied', ['quality'], token=token)
        self.assertEqual(self.store.current(), old)
        self.assert_unavailable('MODEL_RETRAIN_REQUIRED', lambda: self.store.load('denied'))

    def test_loaded_bundle_freezes_metadata_and_shares_estimator(self):
        estimator = object()
        state = {'quality': {'columns': ['f1'], 'model': estimator}}
        bundle = LoadedModelBundle.capture(_models=state)
        state['quality']['columns'].append('f2')
        self.assertEqual(bundle._models['quality']['columns'], ('f1',))
        self.assertIs(bundle._models['quality']['model'], estimator)
        with self.assertRaises(TypeError):
            bundle._models['new'] = estimator


if __name__ == '__main__':
    unittest.main()
