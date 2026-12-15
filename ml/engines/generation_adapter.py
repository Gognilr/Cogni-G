"""Connect the training/prediction runtime to the W4-2 generation boundary."""
from copy import deepcopy
from engines.model_generation import LoadedModelBundle

from engines.training_contract import finite_json

NO_PUBLICATION_TOKEN = object()

# Model-dependent attributes used by prediction, SHAP, reverse and status.
MODEL_FIELDS = (
    '_models', '_scaler', '_feature_cols', '_target_cols', '_last_metrics',
    '_q10_models', '_q90_models', '_feature_medians', '_window_feature_schema',
    '_calibration_residuals', '_conformal_method', '_interval_calibration',
    '_cqr_calibration', '_cvar_calibration', '_model_card_evidence', '_error_drift',
    '_target_ref_stats', '_feature_gains', '_training_coverage', '_training_ref_stats',
    '_model_type', '_ood_detector', '_mspc', '_applicability_domain',
    '_hierarchical_batch_models', '_hierarchical_batch_field', '_baselines',
    '_cluster_centers', '_cluster_models', '_n_clusters', '_cluster_sample_counts',
    '_cluster_feature_active', '_cluster_submodels_enabled', '_gp_feature_importances',
    '_chained_enabled', '_chain_order', '_chain_cols_for',
    '_loaded_training_run_id', '_support_sample_count',
)


def _readonly(*_args, **_kwargs):
    raise TypeError('published model state is read-only')


class _ReadDict(dict):
    __setitem__ = __delitem__ = clear = pop = popitem = setdefault = update = __ior__ = _readonly

    def __deepcopy__(self, memo):
        return deepcopy(dict(self), memo)


class _ReadList(list):
    __setitem__ = __delitem__ = append = clear = extend = insert = pop = remove = reverse = sort = _readonly
    __iadd__ = __imul__ = _readonly

    def __deepcopy__(self, memo):
        return deepcopy(list(self), memo)


def freeze(value):
    """Read-only JSON-shaped values still satisfy existing dict/list checks and serialization."""
    if isinstance(value, dict):
        return _ReadDict((key, freeze(item)) for key, item in value.items())
    if isinstance(value, list):
        return _ReadList(freeze(item) for item in value)
    if isinstance(value, tuple):
        return tuple(freeze(item) for item in value)
    return value  # estimator objects have one generation owner and are never refit


def capture_model_state(engine):
    # Read engine model values only with the lifecycle lock held, or while
    # assembling a private never-published engine.
    return LoadedModelBundle.from_read_only({field: freeze(getattr(engine, field)) for field in MODEL_FIELDS})


def pin_model_engine(engine):
    # Keep the same class so existing prediction routines work, but overwrite
    # model attributes with a single immutable generation captured under lock.
    if engine._is_prediction_view:
        return engine
    if engine._dependency_state in ('alive', 'warming'):
        engine.check_ml_available()
    with engine._lock:
        pinned = object.__new__(type(engine))
        pinned.__dict__.update(engine.__dict__)
        pinned.__dict__.update(engine._loaded_model_bundle.fields())
        pinned._is_prediction_view = True
    return pinned


def write_generation(directory, joblib, meta, scaler, models, q10, q90, detector, clusters):
    # Caller provides a fresh, private generation. Do not read/copy flat files.
    joblib.dump(scaler, str(directory / 'feature_scaler.pkl'))
    for target, model in models.items():
        joblib.dump(model, str(directory / f'xgb_model_{target}.pkl'))
    for suffix, quantile_models in (('_q10', q10), ('_q90', q90)):
        for target, model in quantile_models.items():
            joblib.dump(model, str(directory / f'xgb_model_{target}{suffix}.pkl'))
    if detector is not None:
        joblib.dump(detector, str(directory / 'ood_detector.pkl'))
    if clusters:
        cluster_dir = directory / 'clusters'
        cluster_dir.mkdir()
        for cluster, target_models in clusters.items():
            for target, model in target_models.items():
                joblib.dump(model, str(cluster_dir / f'c{cluster}_{target}.pkl'))
    import json
    with (directory / 'model_meta.json').open('w', encoding='utf-8') as handle:
        json.dump(finite_json(meta), handle, ensure_ascii=False, allow_nan=False)

def load_generation_state(directory, generation_id):
    """Read one integrity-checked directory; caller holds the store's read lock."""
    import json
    from engines.model_generation import GenerationUnavailable
    from engines.safe_artifact_loader import safe_joblib_load, verify_ml_artifacts
    from engines.training_contract import MODEL_CONTRACT

    root, index = verify_ml_artifacts(str(directory))
    with (root / 'model_meta.json').open(encoding='utf-8') as handle:
        meta = json.load(handle)
    if (meta.get('prediction_contract') != MODEL_CONTRACT
            or meta.get('training_run_id') != generation_id):
        raise GenerationUnavailable('MODEL_RETRAIN_REQUIRED', '模型预测契约已升级，请重新训练')
    targets = tuple(meta['target_cols'])

    def read(rel, kind):
        return safe_joblib_load(str(index[rel]['path']), str(root), kind)

    def optional_models(suffix):
        paths = {target: f'xgb_model_{target}{suffix}.pkl' for target in targets}
        return {target: read(path, 'model') for target, path in paths.items() if path in index}

    kmeans = meta.get('kmeans_info') or {}
    count = int(kmeans.get('n_clusters', 0))
    clusters = {}
    for cluster in range(count):
        paths = {target: f'clusters/c{cluster}_{target}.pkl' for target in targets}
        values = {target: read(path, 'cluster') for target, path in paths.items() if path in index}
        if values:
            clusters[cluster] = values
    chain = meta.get('chained_info') or {}
    state = {
        '_models': optional_models(''),
        '_scaler': read('feature_scaler.pkl', 'scaler'),
        '_q10_models': optional_models('_q10'),
        '_q90_models': optional_models('_q90'),
        '_ood_detector': read('ood_detector.pkl', 'detector') if 'ood_detector.pkl' in index else None,
        '_loaded_training_run_id': generation_id,
        '_support_sample_count': meta.get('support_sample_count', meta.get('sample_count')),
        '_cluster_centers': kmeans.get('cluster_centers'),
        '_cluster_models': clusters,
        '_n_clusters': count,
        '_cluster_sample_counts': kmeans.get('cluster_sample_counts', []),
        '_cluster_feature_active': bool(kmeans.get('cluster_feature_active')),
        '_cluster_submodels_enabled': bool(meta.get('cluster_submodels_enabled')),
        '_chained_enabled': bool(chain.get('enabled') and chain.get('chain_order')),
        '_chain_order': chain.get('chain_order') or [],
        '_chain_cols_for': chain.get('chain_cols_for') or {},
        '_model_type': meta['model_type'],
    }
    for field, metadata_key in {
        '_feature_cols': 'feature_cols', '_target_cols': 'target_cols', '_last_metrics': 'metrics',
        '_feature_medians': 'feature_medians', '_window_feature_schema': 'window_feature_schema',
        '_calibration_residuals': 'calibration_residuals', '_conformal_method': 'conformal_method',
        '_interval_calibration': 'interval_calibration', '_cqr_calibration': 'cqr_calibration',
        '_cvar_calibration': 'cvar_calibration', '_model_card_evidence': 'model_card_evidence',
        '_error_drift': 'error_drift', '_target_ref_stats': 'target_ref_stats',
        '_feature_gains': 'feature_gains', '_training_coverage': 'training_coverage',
        '_training_ref_stats': 'psi_ref_stats', '_mspc': 'mspc_info',
        '_applicability_domain': 'applicability_domain',
        '_hierarchical_batch_models': 'hierarchical_batch_models',
        '_hierarchical_batch_field': 'hierarchical_batch_field', '_baselines': 'baselines',
        '_gp_feature_importances': 'gp_feature_importances',
    }.items():
        state[field] = meta.get(metadata_key)
    if not state['_feature_cols'] or not state['_window_feature_schema'] or set(state['_models']) != set(targets):
        raise GenerationUnavailable('MODEL_RETRAIN_REQUIRED', '模型缺少完整特征/目标契约，请重新训练')
    return state, meta.get('trained_at', '未知')
