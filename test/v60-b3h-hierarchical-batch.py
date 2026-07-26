"""B3h deterministic unit contract (numpy only, no ML service needed)."""
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'ml'))
import numpy as np
from engines.hierarchical_batch import fit_batch_comparator, compare_prediction


def check(ok, message):
    if not ok:
        raise AssertionError(message)


# 3 batches x 4 rows, with real between-batch offsets and low within noise.
x = np.array([[i % 4, i % 2] for i in range(12)], dtype=float)
y = np.array([0.0, .1, .0, .1, 10.0, 10.1, 10.0, 10.1, 20.0, 20.1, 20.0, 20.1])
batches = ['A'] * 4 + ['B'] * 4 + ['C'] * 4
artifact = fit_batch_comparator(np, x, y, batches)
check(artifact['available'], 'three complete batches must produce a comparator')
check(artifact['variance']['between_batch'] > artifact['variance']['within_batch'], 'variance decomposition must retain batch signal')

# A deliberately remote primary result must force the Conditional hint.
comparison = compare_prediction(np, artifact, x[0], 'A', 1000.0)
check(comparison['available'] and comparison['disagreement'], 'large main/comparator delta must be a disagreement')
check(comparison['recommendation_status'] == 'Conditional', 'disagreement must downgrade to Conditional')

missing = fit_batch_comparator(np, x, y, None)
check(not missing['available'] and missing['reason'] == 'batch_id_missing', 'missing training batch id must be explicit unavailable')
unknown = compare_prediction(np, artifact, x[0], None, 1.0)
check(not unknown['available'] and unknown['reason'] == 'prediction_batch_id_missing', 'missing prediction batch id must be explicit unavailable')
print('v60-b3h-hierarchical-batch: passed')
