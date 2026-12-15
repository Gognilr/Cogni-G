"""S05 regression: one negative observation and more than one removable neighbour."""
import pathlib, sys
sys.path.insert(0,str(pathlib.Path(__file__).resolve().parents[1]))
import numpy as np
from engines.bbn import BayesianBeliefUpdater
from engines.dag import DagAnalysisEngine

def test_rejections_add_no_positive_evidence():
    a=BayesianBeliefUpdater.compute_new_cpt(.5,0)
    b=BayesianBeliefUpdater.compute_new_cpt(a['new_p_value'],a['new_sample_count'])
    assert abs(a['new_p_value']-1/3)<1e-6 and abs(b['new_p_value']-.25)<1e-6
    assert b['delta_p']<0

def test_each_separable_neighbor_and_insufficient_evidence():
    class Independent(DagAnalysisEngine):
        @classmethod
        def _cond_indep(cls,data,x,y,z_set,n):
            return not z_set, .9, .01
    X=np.random.default_rng(42).normal(size=(120,5))
    assert Independent.analyze(list('abcde'),X)['n_edges_total']==0
    assert DagAnalysisEngine.analyze(list('abcde'),X[:3])['code']=='DAG_EVIDENCE_INSUFFICIENT'
    assert DagAnalysisEngine.analyze(list('abcde'),np.ones((15,5)))['code']=='DAG_EVIDENCE_INSUFFICIENT'
