"""Immutable training-side transforms; validation records never fit any state."""
from dataclasses import dataclass
import numpy as np
import baselines

def stable_centers(X, minimum, *, max_clusters=8):
    """Choose K on this training partition only. Fix PCA sign, then break ties lexically."""
    if len(X)<minimum or len(np.unique(X,axis=0))<3: return np.empty((0,X.shape[1]))
    from sklearn.cluster import KMeans
    _,_,axes=np.linalg.svd(X-X.mean(axis=0),full_matrices=False)
    axis=axes[0]; axis=axis if axis[np.argmax(abs(axis))]>=0 else -axis
    max_k=min(max_clusters,len(np.unique(X,axis=0)),max(3,int((len(X)/30)**.5)))
    best=None;first=previous=None
    for k in range(3,max_k+1):
        m=KMeans(n_clusters=k,random_state=42,n_init=5,max_iter=150).fit(X)
        if first is None: first=m.inertia_
        elif first<=0 or (previous-m.inertia_)/first<.15: break
        best=m; previous=m.inertia_
    centers=best.cluster_centers_
    order=sorted(range(len(centers)),key=lambda i:(float(centers[i]@axis),*centers[i]))
    return centers[order]

def encode_centers(X, centers, width=8):
    """Fixed basis so folds may learn different K without sharing held-out centers."""
    X=np.asarray(X)
    if not width: return X
    onehot=np.zeros((len(X),width),dtype=float)
    if centers is not None and len(centers):
        C=np.asarray(centers)
        if len(C)>width: raise ValueError('CLUSTER_CONTRACT_DIMENSION')
        idx=np.argmin(((X[:,None,:]-C[None,:,:])**2).sum(axis=2),axis=1)
        onehot[np.arange(len(X)),idx]=1.
    return np.column_stack((X,onehot))

@dataclass
class Partition:
    train_x: object
    valid_x: object
    train_y: object
    valid_y: object
    valid_base: object
    train_indices: object
    valid_indices: object
    baseline: object
    medians: object
    mean: object
    centers: object

def prepare(X, y, tr, vl, columns, target, spec=None, min_cluster=100, cluster_width=0,
            chain_train=None,chain_valid=None):
    from sklearn.preprocessing import StandardScaler
    tr=np.asarray(tr,dtype=int); vl=np.asarray(vl,dtype=int)
    if np.intersect1d(tr,vl).size or len(tr)==0 or len(vl)==0: raise ValueError('INVALID_FOLD')
    xtr=np.asarray(X[tr],dtype=float); xvl=np.asarray(X[vl],dtype=float)
    med=np.asarray([np.median(v[np.isfinite(v)]) if np.isfinite(v).any() else 0. for v in xtr.T])
    tr_imp=np.where(np.isfinite(xtr),xtr,med); vl_imp=np.where(np.isfinite(xvl),xvl,med)
    scaler=StandardScaler().fit(tr_imp)
    tr_x=scaler.transform(tr_imp); vl_x=scaler.transform(vl_imp)
    centers=stable_centers(tr_x,min_cluster) if cluster_width else np.empty((0,len(columns)))
    tr_x=encode_centers(tr_x,centers,cluster_width); vl_x=encode_centers(vl_x,centers,cluster_width)
    if chain_train is not None or chain_valid is not None:
        if chain_train is None or chain_valid is None or not np.isfinite(chain_train).all() or not np.isfinite(chain_valid).all():
            raise ValueError('CHAIN_PREDECESSOR_EVIDENCE_UNAVAILABLE')
        tr_x=np.column_stack((tr_x,chain_train));vl_x=np.column_stack((vl_x,chain_valid))
    baseline=baselines.fit_baseline(np,spec,columns,xtr,y[tr],target) if spec else None
    tr_base=baselines.eval_baseline_batch(np,baseline,columns,xtr) if baseline else np.zeros(len(tr))
    vl_base=baselines.eval_baseline_batch(np,baseline,columns,xvl) if baseline else np.zeros(len(vl))
    return Partition(tr_x,vl_x,y[tr]-tr_base,y[vl]-vl_base,vl_base,tr,vl,baseline,med,scaler.mean_,centers)
