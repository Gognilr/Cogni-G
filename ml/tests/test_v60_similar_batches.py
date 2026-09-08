"""C4s regression: batch similarity is evidence-bounded and fully offline."""
import sys
from pathlib import Path

_ML_ROOT = str(Path(__file__).resolve().parents[1])
if _ML_ROOT not in sys.path:
    sys.path.insert(0, _ML_ROOT)

from engines.similar_batches import find_similar_batches


def _payload():
    return {
        'query': {
            'features': {'sulfur': 1.0, 'density': 10.0},
            'trajectory': [1, 2, 3, 4, 5, 6],
        },
        'shap_importance': {'sulfur': 10.0, 'density': 0.1},
        'candidates': [
            {'batch_id': 'near', 'features': {'sulfur': 1.02, 'density': 14.0}, 'trajectory': [3, 5, 7, 9, 11, 13]},
            {'batch_id': 'sulfur_far', 'features': {'sulfur': 2.0, 'density': 10.01}, 'trajectory': [1, 2, 3, 4, 5, 6]},
            {'batch_id': 'mid', 'features': {'sulfur': 1.2, 'density': 11.0}, 'trajectory': [1, 1, 2, 3, 5, 8]},
            {'batch_id': 'far', 'features': {'sulfur': 3.0, 'density': 20.0}, 'trajectory': [6, 5, 4, 3, 2, 1]},
        ],
    }


def test_shap_weighted_mahalanobis_and_dtw_rank_complete_evidence():
    result = find_similar_batches(_payload())
    assert result['ok'] and result['available']
    assert result['method']['static'] == 'SHAP_WEIGHTED_MAHALANOBIS'
    assert result['method']['trajectory'] == 'Z_NORMALIZED_DTW'
    assert result['matches'][0]['batch_id'] == 'near'
    assert result['matches'][0]['evidence_status'] == 'COMPLETE'
    assert result['matches'][0]['static_mahalanobis_distance'] is not None
    assert result['matches'][0]['trajectory_dtw_distance'] is not None


def test_missing_trajectory_is_explicit_partial_evidence():
    payload = _payload()
    payload['candidates'][0].pop('trajectory')
    result = find_similar_batches(payload)
    near = next(item for item in result['matches'] if item['batch_id'] == 'near')
    assert near['evidence_status'] == 'PARTIAL'
    assert 'TRAJECTORY_SHAPE_UNAVAILABLE' in near['evidence_reasons']
    assert near['trajectory_dtw_distance'] is None


def test_missing_shap_does_not_claim_attribution():
    payload = _payload()
    payload.pop('shap_importance')
    result = find_similar_batches(payload)
    assert result['warnings'] == ['SHAP_IMPORTANCE_UNAVAILABLE_UNIFORM_FALLBACK']
    assert all(item['evidence_status'] == 'PARTIAL' for item in result['matches'])
    assert all('SHAP_IMPORTANCE_UNAVAILABLE_UNIFORM_FALLBACK' in item['evidence_reasons'] for item in result['matches'])


def test_no_comparable_evidence_is_unavailable_not_fake_score():
    result = find_similar_batches({
        'query': {'features': {'sulfur': 1.0}, 'trajectory': [1, 2, 3]},
        'candidates': [{'batch_id': 'x', 'features': {'sulfur': None}, 'trajectory': [1, 2, 3]}],
    })
    assert result['ok'] and not result['available']
    assert result['matches'] == []
    assert result['reason'] == 'NO_COMPARABLE_BATCH_EVIDENCE'


if __name__ == '__main__':
    test_shap_weighted_mahalanobis_and_dtw_rank_complete_evidence()
    test_missing_trajectory_is_explicit_partial_evidence()
    test_missing_shap_does_not_claim_attribution()
    test_no_comparable_evidence_is_unavailable_not_fake_score()
    print('C4s similar_batches tests passed')
