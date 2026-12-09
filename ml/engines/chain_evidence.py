"""Out-of-fold predecessor predictions with an explicit training index domain.

No validation row may contribute labels, preprocessing statistics or calibration to
any upstream fit. Unevidenced time prefixes remain NaN and are excluded, never
filled with a target, a full-data model prediction, or zero.
"""
import numpy as np

class EvidenceUnavailable(ValueError):
    pass

class ScopedChain:
    def __init__(self, order, labels, splitter, fit_predict, max_fits=4096):
        self.order=list(order);self.labels=labels;self.splitter=splitter
        self.fit_predict=fit_predict;self.max_fits=max_fits;self.fits=0;self.cache={}
    def matrix(self, prior, training, query):
        training=np.asarray(training,int);query=np.asarray(query,int)
        if not prior: return np.empty((len(query),0))
        return np.column_stack([self.one(t,training,query) for t in prior])
    def one(self, target, training, query):
        tr=np.asarray(training,int); q=np.asarray(query,int)
        if np.intersect1d(tr,q).size:
            raise ValueError('CHAIN_TRAIN_VALID_OVERLAP')
        key=(target,tuple(tr.tolist()),tuple(q.tolist()))
        if key in self.cache: return self.cache[key]
        out=np.full(len(q),np.nan)
        tr=tr[np.isfinite(self.labels[target][tr])]
        if len(tr)>=5 and len(q):
            prior=self.order[:self.order.index(target)]
            tx=self.oof(prior,tr); vx=self.matrix(prior,tr,q)
            ok=np.isfinite(tx).all(axis=1); valid=np.isfinite(vx).all(axis=1)
            if ok.sum()>=5 and valid.any():
                if self.fits>=self.max_fits: raise EvidenceUnavailable('CHAIN_CROSSFIT_BUDGET_EXCEEDED')
                self.fits+=1
                out[valid]=self.fit_predict(target,tr[ok],q[valid],tx[ok],vx[valid])
        self.cache[key]=out
        return out
    def oof(self, previous, rows):
        rows=np.asarray(rows,int)
        if not previous: return np.empty((len(rows),0))
        ans=np.full((len(rows),len(previous)),np.nan)
        for tr,vl in self.splitter(rows):
            if len(tr) and len(vl):
                ans[vl]=self.matrix(previous, rows[tr], rows[vl])
        return ans
