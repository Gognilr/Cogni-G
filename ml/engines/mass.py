# W2-2 拆分自 server.py（2026-07-02 逐字搬运，行为不变）。
# MASS 相似检索：z-normalized 欧氏距离 + 相似历史片段检索。
from engines.common import _try_import_ml

def _mass_distance(np, query, series):
    """G8：MASS（Mueen's Algorithm for Similarity Search）。
    返回 query 与 series 中每个等长滑窗的 **z-规格化欧氏距离** 数组（长度 n-m+1）。
    用 FFT 求滑动点积，O(n log n)；query z-规格化后 mean=0/std=1，距离公式简化为
        d[i]² = 2m(1 − QT[i] / (m·σ_T[i]))。
    """
    q = np.asarray(query, dtype=float)
    t = np.asarray(series, dtype=float)
    m = q.shape[0]; n = t.shape[0]
    if m < 2 or n < m:
        return np.array([], dtype=float)
    q_mean = float(q.mean()); q_std = float(q.std())
    if q_std < 1e-8:
        q_std = 1e-8
    qn = (q - q_mean) / q_std                       # z-规格化 query
    # 滑窗均值/标准差（前缀和，O(n)）
    cs = np.concatenate([[0.0], np.cumsum(t)])
    cs2 = np.concatenate([[0.0], np.cumsum(t * t)])
    sum_t = cs[m:] - cs[:n - m + 1]
    sum_t2 = cs2[m:] - cs2[:n - m + 1]
    mean_t = sum_t / m
    var_t = sum_t2 / m - mean_t * mean_t
    std_t = np.sqrt(np.maximum(var_t, 1e-12))
    # 滑动点积 QT[i] = Σ_j qn[j]·t[i+j]，FFT 互相关（卷积 t 与反转 qn）
    fft_len = 1
    while fft_len < n + m:
        fft_len <<= 1
    conv = np.fft.irfft(np.fft.rfft(t, fft_len) * np.fft.rfft(qn[::-1], fft_len), fft_len)
    QT = conv[m - 1: m - 1 + (n - m + 1)]
    dist2 = 2.0 * m * (1.0 - QT / (m * std_t))
    return np.sqrt(np.maximum(dist2, 0.0))
def _similar_episodes_handler(payload):
    """G8：在 series 中检索与 query 最相似的 top_k 个片段（含自匹配/重叠排除）。
    入参：{query:[...], series:[...], top_k, exclude_start, exclude_radius}
    出参：{ok, episodes:[{start_idx, distance}], m, n}
    """
    ok, mods = _try_import_ml()
    if not ok:
        return {'ok': False, 'error': 'ML 依赖未安装（numpy）'}
    np = mods['np']
    query = payload.get('query') or []
    series = payload.get('series') or []
    top_k = int(payload.get('top_k', 3) or 3)
    m = len(query); n = len(series)
    if m < 4 or n < m:
        return {'ok': False, 'error': f'数据不足：query={m}, series={n}（query≥4 且 series≥query）'}
    dist = _mass_distance(np, query, series)
    if dist.size == 0:
        return {'ok': False, 'error': '距离计算失败'}
    dist = dist.copy()
    # 排除查询自身位置 ± exclude_radius（避免 trivial match）；默认排除半径=m/2
    excl_start = payload.get('exclude_start')
    excl_radius = int(payload.get('exclude_radius', max(1, m // 2)) or 0)
    if excl_start is not None:
        lo = max(0, int(excl_start) - excl_radius)
        hi = min(dist.size, int(excl_start) + m + excl_radius)
        dist[lo:hi] = np.inf
    episodes = []
    for _ in range(min(top_k, dist.size)):
        idx = int(np.argmin(dist))
        if not np.isfinite(dist[idx]):
            break
        episodes.append({'start_idx': idx, 'distance': round(float(dist[idx]), 6)})
        # 排除该命中 ± m（防止 top-k 全挤在同一片段）
        lo = max(0, idx - m); hi = min(dist.size, idx + m)
        dist[lo:hi] = np.inf
    return {'ok': True, 'episodes': episodes, 'm': m, 'n': n}
