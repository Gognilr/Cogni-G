"""No ML dependencies or model fitting. Exercise the actual isolated Excel receipt methods."""
import ast
import hashlib
import io
from pathlib import Path
import re
import tempfile
import threading

root = Path(__file__).resolve().parents[1]
source = (root / 'engines' / 'training.py').read_text(encoding='utf-8-sig')
tree = ast.parse(source)
server = (root / 'server.py').read_text(encoding='utf-8-sig')
server_tree = ast.parse(server)
engine = next(n for n in tree.body if isinstance(n, ast.ClassDef) and n.name == 'TrainingEngine')
wanted = {'_excel_contract', '_read_preflight_excel', 'normalize_version_id', 'excel_training_outcome',
          '_complete_excel_research'}
parts = [n for n in engine.body if isinstance(n, ast.FunctionDef) and n.name in wanted]
assert len(parts) == len(wanted)
engine.body = parts
regex = next(n for n in tree.body if isinstance(n, ast.Assign) and
             any(isinstance(t, ast.Name) and t.id == '_VERSION_ID_RE' for t in n.targets))
scope = dict(hashlib=hashlib, io=io, re=re)
exec(compile(ast.Module(body=[regex, engine], type_ignores=[]), 'receipt methods', 'exec'), scope)
obj = scope['TrainingEngine']()
obj._process_code = 'synthetic_b'
obj._lock = threading.Lock()
obj.STATUS_DONE = 'done'
obj._excel_outcomes = {'run-1': {'status':'training'}}
obj._models = {'other': 'old'}
obj._data_pool = [{'old': 1}]
config = dict(feature_cols=['x'], label_cols=['y'], config_revision=2, model_type='pls')
assert obj._excel_contract(config)['label_cols'] == ['y']
for bad in [dict(label_cols=['x']), dict(config_revision=True), dict(feature_cols=[])]:
    try:
        obj._excel_contract({**config, **bad})
    except ValueError:
        continue
    raise AssertionError(bad)
with tempfile.TemporaryDirectory() as folder:
    file = Path(folder) / 'bytes.xlsx'
    file.write_bytes(b'only bytes; parser replaced')
    sha = hashlib.sha256(file.read_bytes()).hexdigest()
    calls = []
    obj._parse_excel_df = lambda stream, pd, cfg: calls.append((stream.read(), cfg))
    obj._read_preflight_excel(file, sha, None, config)
    assert calls == [(file.read_bytes(), config)]
    file.write_bytes(b'changed')
    try:
        obj._read_preflight_excel(file, sha, None, config)
    except ValueError:
        assert len(calls) == 1
    else:
        raise AssertionError('changed bytes accepted')
assert obj.excel_training_outcome('run-2')['status'] == 'unknown'
for run, fields in [('run-2', ['y']), ('run-1', ['y','missing'])]:
    try:
        obj._complete_excel_research(run, fields, {'y':1}, {'y':{'mae':0}})
    except ValueError:
        continue
    raise AssertionError('wrong run or partial metrics')
assert obj.excel_training_outcome('run-1')['status'] == 'training'
obj._complete_excel_research('run-1', ['y'], {'y':1}, {'y':{'mae':0}})
outcome = obj.excel_training_outcome('run-1')
assert outcome['process_code'] == 'synthetic_b' and outcome['training_run_id'] == 'run-1'
assert outcome['status'] == 'done' and outcome['metrics']['y']['mae'] == 0
assert obj._models == {'other':'old'} and obj._data_pool == [{'old':1}]
# Structural checks only for publication ordering and routing. No sidecar or HTTP calls here.
worker = source[source.index('    def _train_worker('):]
gate = worker.index('self._complete_excel_research(')
assert gate < worker.index('self._save_data_pool()') < worker.index('self._generation_store.publish(')
assert 'return' in worker[gate:worker.index('self._save_data_pool()')]
routes = next(n.value for n in ast.walk(server_tree) if isinstance(n, ast.Assign)
              and any(isinstance(t, ast.Name) and t.id == 'scoped_write' for t in n.targets))
for name in ['/validate_excel','/train_from_excel','/excel_training_outcome']:
    assert name in ast.literal_eval(routes.comparators[0])
print('PASS Q139 DIGEST AND RESEARCH RECEIPT METHODS')
