"""Linear data reconciliation: WLS, global chi-square and GUM uncertainty.

The engine deliberately has no database or industrial semantics.  The main
process owns model definitions, precision provenance and persistence.
"""
from statistics import NormalDist
import math
import numpy as np


_NORMAL = NormalDist()
_COND_LIMIT = 1e10


def _chi2_ppf(prob, df):
    """Use scipy when packaged; Wilson-Hilferty keeps the offline fallback."""
    try:
        from scipy.stats import chi2
        return float(chi2.ppf(prob, df))
    except Exception:
        z = _NORMAL.inv_cdf(prob)
        return float(df * max(0.0, 1 - 2 / (9 * df) + z * math.sqrt(2 / (9 * df))) ** 3)


def _finite_vector(name, values, n=None):
    if not isinstance(values, list) or (n is not None and len(values) != n):
        raise ValueError(f'{name} length is invalid')
    array = np.asarray(values, dtype=float)
    if array.ndim != 1 or not np.all(np.isfinite(array)):
        raise ValueError(f'{name} must contain finite numbers')
    return array


def _rank(matrix):
    return int(np.linalg.matrix_rank(matrix))


def _precheck(A, measured):
    unknown = np.flatnonzero(~measured)
    au = A[:, unknown]
    rank_au = _rank(au) if unknown.size else 0
    if rank_au != unknown.size:
        return None, 'UNOBSERVABLE'
    redundancy = A.shape[0] - rank_au
    return redundancy, None


def _solve(A, c, y, sigma, measured):
    """Solve the equality-constrained WLS KKT system without matrix inverse."""
    n = A.shape[1]
    indices = np.flatnonzero(measured)
    weights = np.zeros(n, dtype=float)
    weights[indices] = 1.0 / np.square(sigma[indices])
    H = np.diag(weights)
    rhs = np.concatenate((weights * y, c))
    kkt = np.block([[H, A.T], [A, np.zeros((A.shape[0], A.shape[0]))]])
    try:
        solution = np.linalg.solve(kkt, rhs)
    except np.linalg.LinAlgError as exc:
        raise ValueError('ILL_CONDITIONED') from exc
    x_hat = solution[:n]
    adjustment = np.full(n, np.nan, dtype=float)
    adjustment[indices] = y[indices] - x_hat[indices]
    chi_obs = float(np.sum(np.square(adjustment[indices] / sigma[indices])))

    # Covariance of x_hat is the x block of KKT^{-1}; solve against identity
    # rather than calculating an explicit inverse of a covariance matrix.
    try:
        inv_kkt = np.linalg.solve(kkt, np.eye(kkt.shape[0]))
    except np.linalg.LinAlgError as exc:
        raise ValueError('ILL_CONDITIONED') from exc
    cov_hat = inv_kkt[:n, :n]
    variances = np.clip(np.diag(cov_hat), 0.0, None)
    u_hat = np.sqrt(variances)

    # For all-measured systems this is exactly Sigma A' (A Sigma A')^-1 A Sigma.
    # The KKT covariance also handles an observable unmeasured variable.
    adj_variance = np.square(sigma) - variances
    z = [None] * n
    for i in indices:
        denom = math.sqrt(max(float(adj_variance[i]), 0.0))
        z[i] = float(adjustment[i] / denom) if denom > 1e-12 else None
    return x_hat, adjustment, chi_obs, u_hat, z


def reconcile(payload):
    """Return only JSON-safe values for POST /reconcile."""
    if not isinstance(payload, dict):
        raise ValueError('payload must be an object')
    rows = payload.get('constraints')
    if not isinstance(rows, list) or not rows or not all(isinstance(r, list) for r in rows):
        raise ValueError('constraints must be a non-empty matrix')
    n = len(rows[0])
    if n == 0 or any(len(r) != n for r in rows):
        raise ValueError('constraints matrix is ragged')
    A = np.asarray(rows, dtype=float)
    if not np.all(np.isfinite(A)):
        raise ValueError('constraints must contain finite numbers')
    c = _finite_vector('c', payload.get('c'), A.shape[0])
    y = _finite_vector('y', payload.get('y'), n)
    sigma = _finite_vector('sigma', payload.get('sigma'), n)
    mask_raw = payload.get('measured_mask')
    if not isinstance(mask_raw, list) or len(mask_raw) != n or not all(isinstance(v, bool) for v in mask_raw):
        raise ValueError('measured_mask must be boolean[] matching y')
    measured = np.asarray(mask_raw, dtype=bool)
    if np.any(sigma[measured] <= 0):
        raise ValueError('measured sigma must be positive')
    labels = payload.get('labels')
    if not isinstance(labels, list) or len(labels) != n or not all(isinstance(v, str) and v.strip() for v in labels):
        raise ValueError('labels must be non-empty string[] matching y')
    alpha = float(payload.get('alpha', 0.05))
    if not 0 < alpha < 1:
        raise ValueError('alpha must be in (0, 1)')

    active = measured.copy()
    eliminated = []
    step = 0
    while True:
        redundancy, precheck_error = _precheck(A, active)
        if precheck_error:
            return {'status': 'UNOBSERVABLE', 'reason': 'unmeasured variables are not linearly observable', 'eliminated': eliminated}
        if redundancy <= 0:
            # It remains a valid constrained solve, but statistical validation is impossible.
            try:
                x_hat, adjustments, _chi, u_hat, z = _solve(A, c, y, sigma, active)
            except ValueError:
                return {'status': 'ILL_CONDITIONED', 'eliminated': eliminated}
            return {'status': 'NO_REDUNDANCY', 'x_hat': x_hat.tolist(),
                    'adjustments': [None if not active[i] else float(adjustments[i]) for i in range(n)],
                    'z_scores': z, 'chi2': None, 'eliminated': eliminated,
                    'u_hat': u_hat.tolist(), 'localization_capable': False}

        # P=A Sigma A' is the specified WLS closed-form matrix while every
        # variable is measured.  After a sequential rejection, unmeasured
        # columns make that raw P singular by construction; the KKT solve
        # below is then the correct observable-variable formulation.
        if bool(np.all(active)):
            P = (A * np.square(sigma)) @ A.T
            try:
                if not np.isfinite(np.linalg.cond(P)) or np.linalg.cond(P) > _COND_LIMIT:
                    return {'status': 'ILL_CONDITIONED', 'eliminated': eliminated}
            except np.linalg.LinAlgError:
                return {'status': 'ILL_CONDITIONED', 'eliminated': eliminated}
        try:
            x_hat, adjustments, chi_obs, u_hat, z = _solve(A, c, y, sigma, active)
        except ValueError:
            return {'status': 'ILL_CONDITIONED', 'eliminated': eliminated}
        critical = _chi2_ppf(1 - alpha, redundancy)
        chi = {'obs': chi_obs, 'critical': critical, 'df': redundancy, 'alpha': alpha}
        localization_capable = redundancy >= 2
        if chi_obs < critical:
            return {'status': 'PASSED_AFTER_ELIMINATION' if eliminated else 'PASSED',
                    'x_hat': x_hat.tolist(), 'adjustments': [None if not active[i] else float(adjustments[i]) for i in range(n)],
                    'z_scores': z, 'chi2': chi, 'eliminated': eliminated,
                    'u_hat': u_hat.tolist(), 'localization_capable': localization_capable}
        if redundancy < 2:
            return {'status': 'FAILED', 'x_hat': x_hat.tolist(),
                    'adjustments': [None if not active[i] else float(adjustments[i]) for i in range(n)],
                    'z_scores': z, 'chi2': chi, 'eliminated': eliminated,
                    'u_hat': u_hat.tolist(), 'localization_capable': False}
        candidates = [(abs(v), i, v) for i, v in enumerate(z) if active[i] and v is not None]
        if not candidates:
            return {'status': 'FAILED', 'x_hat': x_hat.tolist(), 'adjustments': adjustments.tolist(),
                    'z_scores': z, 'chi2': chi, 'eliminated': eliminated,
                    'u_hat': u_hat.tolist(), 'localization_capable': localization_capable}
        # I1 §3.3：总体 χ² 未通过并不自动证明某一个测点可定位。
        # 仅在最大 |z| 越过 Šidák family-wise 阈值时才允许逐点剔除；
        # 否则如实返回 FAILED，避免把分散失配伪装为单点故障。
        active_count = int(np.count_nonzero(active))
        sidak_per_test_alpha = 1.0 - (1.0 - alpha) ** (1.0 / active_count)
        z_critical = _NORMAL.inv_cdf(1.0 - sidak_per_test_alpha / 2.0)
        abs_z, index, z_value = max(candidates)
        if abs_z <= z_critical:
            return {'status': 'FAILED', 'x_hat': x_hat.tolist(),
                    'adjustments': [None if not active[i] else float(adjustments[i]) for i in range(n)],
                    'z_scores': z, 'chi2': chi, 'eliminated': eliminated,
                    'u_hat': u_hat.tolist(), 'localization_capable': localization_capable,
                    'measurement_threshold': z_critical}
        step += 1
        eliminated.append({'label': labels[index], 'z': float(z_value), 'step': step})
        active[index] = False
