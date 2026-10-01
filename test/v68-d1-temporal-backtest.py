"""V6.8 D1: chronological splits keep production batches intact and report a prior-value baseline."""
import os
import sys
import tempfile
import shutil
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ML_ROOT = ROOT / 'ml'
sys.path.insert(0, str(ML_ROOT))
TEMP_MODEL_DIR = tempfile.mkdtemp(prefix='cogni-v68-d1-')
os.environ['ML_MODEL_DIR'] = TEMP_MODEL_DIR


def main():
    from engines.training import TrainingEngine
    from engines.common import _try_import_ml

    ok, modules = _try_import_ml()
    assert ok, 'project ML venv is missing training dependencies'
    np, pd, KFold = modules['np'], modules['pd'], modules['KFold']
    engine = TrainingEngine.__new__(TrainingEngine)

    times = []
    groups = []
    for batch in range(12):
        for sample in range(12):
            day = batch * 2 + sample / 12
            times.append((datetime(2026, 1, 1, tzinfo=timezone.utc) + timedelta(days=day)).isoformat())
            groups.append(f'B{batch:02d}')

    splits, info = engine._build_validation_splits(
        np, pd, KFold, len(times), 'time_rolling_batch', 3,
        group_values=groups, time_values=times,
    )
    assert info['available'] and len(splits) >= 2, f'time/batch split unavailable: {info}'
    times_ns = np.asarray(pd.to_datetime(times, utc=True).astype('int64'))
    for train_idx, valid_idx in splits:
        assert not (set(groups[i] for i in train_idx) & set(groups[i] for i in valid_idx)), 'batch leaked across train/validation'
        assert int(np.max(times_ns[train_idx])) < int(np.min(times_ns[valid_idx])), 'future timestamp leaked into training'

    missing, missing_info = engine._build_validation_splits(
        np, pd, KFold, len(times), 'time_rolling_batch', 3,
        group_values=groups, time_values=None,
    )
    assert not missing and not missing_info['available'], 'missing time field must fail closed'
    assert '时间字段' in missing_info['warning']

    train = TrainingEngine('v68_d1_temporal_backtest')
    configured = train.set_schema(
        ['x'], ['y'], model_type='random_forest', hyperparam_search=False,
        validation_mode='time_rolling_batch', validation_group_field='_production_batch_id',
        validation_time_field='collected_at', validation_folds=3,
    )
    assert configured['ok'], configured
    train._data_pool = []
    for batch in range(12):
        for sample in range(12):
            index = batch * 12 + sample
            timestamp = datetime(2026, 1, 1, tzinfo=timezone.utc) + timedelta(days=batch * 2 + sample / 12)
            value = 10 + batch * 0.5 + sample * 0.08
            train._data_pool.append({
                '_sid': index + 1,
                '_production_batch_id': f'B{batch:02d}',
                'collected_at': timestamp.isoformat(),
                'x': float(batch + sample / 12),
                'y': float(value),
            })
    train._train_worker('json_samples')
    assert train._status == train.STATUS_DONE, f'training failed: {train._message}'
    metric = train._last_metrics.get('y') or {}
    prior = metric.get('previous_value_baseline') or {}
    assert metric.get('validation_mode') == 'time_rolling_batch', f'temporal validation metric missing: {metric}'
    assert prior.get('kind') == 'previous_observed_value'
    assert prior.get('available') is True, f'previous-value baseline unavailable: {prior}'
    assert len(prior.get('skill_score_per_fold') or []) >= 2, f'per-fold prior-value skills missing: {prior}'
    # V6.8 S3-c：工程精度门要的时间滚动绝对误差 P95（样本足够时必须给出有限非负数，且不小于平均误差）
    p95 = metric.get('abs_error_p95')
    assert p95 is not None and p95 >= 0 and p95 >= metric.get('mae') - 1e-6, f'abs_error_p95 missing or inconsistent: {metric}'
    assert metric.get('abs_error_n', 0) >= 20, f'abs_error_n too small: {metric}'
    interval = (train._interval_calibration or {}).get('y') or {}
    assert interval.get('split_mode') == 'time_rolling_batch', f'interval evidence does not match temporal split: {interval}'
    print('v68-d1-temporal-backtest: time/batch separation, fail-closed missing time, previous-value baseline and interval split passed')


if __name__ == '__main__':
    try:
        main()
    finally:
        shutil.rmtree(TEMP_MODEL_DIR, ignore_errors=True)
