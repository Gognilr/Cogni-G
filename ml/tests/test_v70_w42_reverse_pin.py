"""Existing service-only reverse entry: submission, status and result keep one pinned ID."""
import pathlib,sys,threading,time
from types import SimpleNamespace
sys.path.insert(0,str(pathlib.Path(__file__).resolve().parents[1]))
from engines.reverse import ReverseInferenceEngine

def test_job_submitted_before_model_switch_cannot_read_or_report_new_generation(monkeypatch):
    first=SimpleNamespace(_loaded_training_run_id='A')
    second=SimpleNamespace(_loaded_training_run_id='B')
    active=[first]
    rv=ReverseInferenceEngine(SimpleNamespace(pin_for_inference=lambda:active[0]))
    started=threading.Event(); finish=threading.Event()
    def probe(te,payload,progress_cb=None):
        started.set()
        assert finish.wait(3)
        return {'ok':True,'observed':te._loaded_training_run_id}
    monkeypatch.setattr(rv,'_infer_pinned',probe)
    assert rv.get_job()['served_training_run_id'] is None
    job=rv.submit({})
    assert started.wait(2)
    active[0]=second
    assert job['served_training_run_id']==rv.get_job()['served_training_run_id']=='A'
    finish.set()
    cutoff=time.monotonic()+3
    while rv.get_job()['status']=='running' and time.monotonic()<cutoff: time.sleep(.01)
    res=rv.get_job()
    assert res['result']['observed']==res['served_training_run_id']==res['result']['served_training_run_id']=='A'
    sync=rv.infer({})
    assert sync['observed']==sync['served_training_run_id']=='B'
