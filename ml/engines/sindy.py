# W2-2 拆分自 server.py（2026-07-02 逐字搬运，行为不变）。
import math
# SINDy 机理发现：特征库构建 + STLSQ 稀疏回归 + 公式格式化。
from engines.common import _try_import_ml, _num_finite, _spearman_rho

def _build_feature_library(np, X, input_names, max_terms=120):
    """G5：构造候选项库 {x, x², ln(x), 1/x, x_i·x_j, x_i/x_j}（库大小守卫 ≤max_terms）。
    返回 (F 矩阵 n×p, term_names, term_eval)；term_eval[k] 是把单行特征字典映射到该项值的 (lambda)。"""
    n, k = X.shape
    cols = []        # 每列 (name, values[n], eval_fn(row_dict))
    eps = 1e-9
    for i in range(k):
        xi = X[:, i]; nm = input_names[i]
        cols.append((nm, xi.copy(), (lambda d, nm=nm: float(d.get(nm, 0.0)))))
        cols.append((f'{nm}^2', xi * xi, (lambda d, nm=nm: float(d.get(nm, 0.0)) ** 2)))
        if np.all(xi > eps):
            cols.append((f'ln({nm})', np.log(np.maximum(xi, eps)),
                         (lambda d, nm=nm: math.log(max(float(d.get(nm, eps)), eps)))))
        if np.all(np.abs(xi) > eps):
            cols.append((f'1/{nm}', 1.0 / xi,
                         (lambda d, nm=nm: 1.0 / float(d.get(nm, eps)) if abs(float(d.get(nm, eps))) > eps else 0.0)))
    for i in range(k):
        for j in range(i + 1, k):
            ni, nj = input_names[i], input_names[j]
            cols.append((f'{ni}*{nj}', X[:, i] * X[:, j],
                         (lambda d, ni=ni, nj=nj: float(d.get(ni, 0.0)) * float(d.get(nj, 0.0)))))
            if np.all(np.abs(X[:, j]) > eps):
                cols.append((f'{ni}/{nj}', X[:, i] / X[:, j],
                             (lambda d, ni=ni, nj=nj: float(d.get(ni, 0.0)) / float(d.get(nj, eps)) if abs(float(d.get(nj, eps))) > eps else 0.0)))
            if np.all(np.abs(X[:, i]) > eps):
                cols.append((f'{nj}/{ni}', X[:, j] / X[:, i],
                             (lambda d, ni=ni, nj=nj: float(d.get(nj, 0.0)) / float(d.get(ni, eps)) if abs(float(d.get(ni, eps))) > eps else 0.0)))
    cols = cols[:max_terms]   # 库大小守卫
    names = [c[0] for c in cols]
    F = np.column_stack([c[1] for c in cols]) if cols else np.zeros((n, 0))
    evals = [c[2] for c in cols]
    return F, names, evals


def _data_pool_columns_handler(engine, payload):
    """R14 ⑤（Z1 ML 普查）：机理发现下拉只列当前工艺数据池里真有数据的字段。
    与 _discover_correlations_handler 同口径（_pool_to_dataframe + to_numeric 强制转换后非空计数），
    这样界面标出的样本数与点「运行」时的门控看的是同一份数。只读，不触发训练或模型加载。"""
    ok, mods = _try_import_ml()
    if not ok:
        return {'ok': False, 'error': 'ML 依赖未安装'}
    pd = mods['pd']
    df = engine._pool_to_dataframe(pd)
    if df is None or len(df) == 0:
        return {'ok': True, 'total_rows': 0, 'columns': {}}
    columns = {}
    for col in df.columns:
        name = str(col)
        if name.startswith('_') or name.endswith('__dev'):
            continue
        n = int(pd.to_numeric(df[col], errors='coerce').notna().sum())
        if n > 0:
            columns[name] = n
    return {'ok': True, 'total_rows': int(len(df)), 'columns': columns}


def _discover_correlations_handler(engine, payload):
    """G5：符号回归机理发现（SINDy 工业裁剪）。从数据池取 (X=候选输入, y=目标)，
    构造候选项库 → 标准化 LASSO(LassoLarsIC, BIC/AIC) 稀疏拟合 → 反标准化为可读工程公式。
    门控 n≥100。返回 1~3 候选式（每个 ≤4 项）+ 训练/CV R² + 显著性警示。"""
    ok, mods = _try_import_ml()
    if not ok:
        return {'ok': False, 'error': 'ML 依赖未安装'}
    np = mods['np']; pd = mods['pd']
    try:
        from sklearn.linear_model import LassoLarsIC
        from sklearn.linear_model import LinearRegression
        from sklearn.model_selection import KFold
        from sklearn.metrics import r2_score
    except Exception as e:
        return {'ok': False, 'error': f'sklearn 缺失: {e}'}

    target = payload.get('target')
    inputs = payload.get('inputs') or []
    if not target or not inputs:
        return {'ok': False, 'error': '需指定 target 与 inputs（候选输入字段）'}
    df = engine._pool_to_dataframe(pd)
    # 问题#8：把笼统的"数据池为空或目标列缺失"拆成两种可自助排查的情形
    if df is None or len(df) == 0:
        return {'ok': False, 'error': '数据池为空：请先在「数据导入中心」导入历史数据，或在 ML 监控中心从归档/Excel 训练样本入池后再运行机理发现'}
    if target not in df.columns:
        _avail = [c for c in df.columns if not str(c).startswith('_')]
        _hint = ('，数据池可用列：' + '、'.join(_avail[:20]) + ('…' if len(_avail) > 20 else '')) if _avail else ''
        return {'ok': False, 'error': f'目标列「{target}」不在数据池中{_hint}'}
    inputs = [c for c in inputs if c in df.columns]
    if not inputs:
        return {'ok': False, 'error': '候选输入字段均不在数据池中'}
    sub = df[[target] + inputs].apply(pd.to_numeric, errors='coerce').dropna()
    n = len(sub)
    if n < 100:
        return {'ok': False, 'error': f'样本不足（{n} < 100），机理发现门控未达标'}
    y = sub[target].values.astype(float)
    X = sub[inputs].values.astype(float)

    F, names, _ = _build_feature_library(np, X, inputs)
    if F.shape[1] == 0:
        return {'ok': False, 'error': '候选项库为空（输入数据范围导致 ln/倒数项全被排除）'}

    # 标准化（项库 + 目标）
    fmean = F.mean(axis=0); fstd = F.std(axis=0); fstd[fstd < 1e-12] = 1.0
    Fs = (F - fmean) / fstd
    ymean = float(y.mean()); ystd = float(y.std()) or 1.0
    ys = (y - ymean) / ystd

    def _to_engineering(coef_std, intercept_std, idx):
        """把标准化系数还原为工程单位可读公式的 (terms, intercept)。"""
        terms = []
        inter = ymean + ystd * intercept_std
        for k in idx:
            c_eng = ystd * coef_std[k] / fstd[k]
            inter -= c_eng * fmean[k]
            terms.append({'term': names[k], 'coef': round(float(c_eng), 6)})
        return terms, round(float(inter), 6)

    def _cv_r2(idx):
        if not idx:
            return None
        Fi = F[:, idx]
        kf = KFold(n_splits=min(5, max(2, n // 30)), shuffle=True, random_state=42)
        r2s = []
        for tr, vl in kf.split(Fi):
            lr = LinearRegression().fit(Fi[tr], y[tr])
            r2s.append(float(r2_score(y[vl], lr.predict(Fi[vl]))))
        return round(float(np.mean(r2s)), 4)

    candidates = []
    seen = set()
    for crit in ('bic', 'aic'):
        try:
            m = LassoLarsIC(criterion=crit)
            m.fit(Fs, ys)
            nz = [k for k in range(len(names)) if abs(m.coef_[k]) > 1e-8]
            # 按 |标准化系数| 降序取前 4 项（每式 ≤4 项）
            nz = sorted(nz, key=lambda k: -abs(m.coef_[k]))[:4]
            if not nz:
                continue
            key = tuple(sorted(nz))
            if key in seen:
                continue
            seen.add(key)
            # 用所选项做 OLS（工程单位）拟合，得干净系数 + 训练 R²
            lr = LinearRegression().fit(F[:, nz], y)
            train_r2 = round(float(r2_score(y, lr.predict(F[:, nz]))), 4)
            terms = [{'term': names[k], 'coef': round(float(c), 6)} for k, c in zip(nz, lr.coef_)]
            candidates.append({
                'criterion': crit, 'terms': terms, 'intercept': round(float(lr.intercept_), 6),
                'train_r2': train_r2, 'cv_r2': _cv_r2(nz),
                'formula': _format_formula(target, terms, float(lr.intercept_)),
            })
        except Exception as _ce:
            print(f'[G5] {crit} 拟合失败: {_ce}')

    # 第三候选：在 BIC 解基础上保留 top-2 项（更稀疏的"机理骨架"）
    if candidates and len(candidates[0]['terms']) > 2:
        nz2_names = [t['term'] for t in candidates[0]['terms'][:2]]
        nz2 = [names.index(nm) for nm in nz2_names if nm in names]
        if nz2 and tuple(sorted(nz2)) not in seen:
            lr = LinearRegression().fit(F[:, nz2], y)
            terms = [{'term': names[k], 'coef': round(float(c), 6)} for k, c in zip(nz2, lr.coef_)]
            candidates.append({
                'criterion': 'top2', 'terms': terms, 'intercept': round(float(lr.intercept_), 6),
                'train_r2': round(float(r2_score(y, lr.predict(F[:, nz2]))), 4), 'cv_r2': _cv_r2(nz2),
                'formula': _format_formula(target, terms, float(lr.intercept_)),
            })

    return {
        'ok': True, 'target': target, 'n_samples': n,
        'candidates': candidates[:3],
        'small_sample_warning': bool(n < 200),
        'library_size': len(names),
    }


def _format_formula(target, terms, intercept):
    """生成可读公式字符串：target ≈ b0 + c1·term1 + c2·term2 …"""
    parts = [f'{round(intercept, 4)}']
    for t in terms:
        c = t['coef']; sign = '+' if c >= 0 else '−'
        parts.append(f'{sign} {abs(round(c, 4))}·{t["term"]}')
    return f'{target} ≈ ' + ' '.join(parts)
