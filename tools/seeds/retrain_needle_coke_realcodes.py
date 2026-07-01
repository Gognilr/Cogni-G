# -*- coding: utf-8 -*-
"""
针状焦 ML 模型重训（真实 field_code 对齐版）。

背景（2026-06-29 大坑）：旧模型用「固定 Excel 模板」训练，feature_cols/target_cols 是
裸通用名（density_20…carbon_residue → true_density…CTE_value）；但应用预测时
ml/server.py:_extract_features 用**真实 field_code**（rm_fcc_slurry_*/prod_*/h101_* 等）取数。
两套命名几乎不重合 → 预测时特征全落空、中位数填充 → 退化预测 → 机理「无数据」/反算「未训练」/
收益矩阵全「—」/实绩无对照。

本脚本用**真实 field_code + 物理相关性**生成训练样本，走 server 自带 /set_schema + /train
路径重训，产出 feature_cols/target_cols == 真实 field_code 的模型，与 _extract_features 对齐。

用法：
  1. 先启动脚本模式 ML 服务（同一 python 环境，设 ML_PORT/ML_AUTH_TOKEN）：
       ML_PORT=8799 ML_AUTH_TOKEN=retrain_tok ml/.venv/Scripts/python ml/server.py
  2. 运行本脚本：
       ML_PORT=8799 ML_AUTH_TOKEN=retrain_tok python tools/seeds/retrain_needle_coke_realcodes.py [行数]
"""
import os, sys, json, time, random, urllib.request

random.seed(2026)
N = int(sys.argv[1]) if len(sys.argv) > 1 else 400
PORT = os.environ.get('ML_PORT', '8799')
TOKEN = os.environ.get('ML_AUTH_TOKEN', 'retrain_tok')
BASE = f'http://127.0.0.1:{PORT}'
PROC = 'needle_coke'

# ── 真实 field_code 特征/标签列（与 field_dictionary 完全一致）──
FEATURES = [
    'rm_fcc_slurry_density_20', 'rm_fcc_slurry_sulfur', 'rm_fcc_slurry_ccr', 'rm_fcc_slurry_ash',
    'rm_fuel_gas_heat_value', 'rm_fuel_gas_h2s',
    'c101_top_temp', 'calcination_temp', 'dc101_top_pressure', 'dc102_top_pressure',
    'dc103_top_pressure', 'h101_outlet_temp', 'h102_outlet_temp', 'recycle_ratio',
    't101_interface_level', 't101_settling_temp', 'v101_discharge_press', 'v101_interstage_temp',
    'density_20', 'true_density',
]
LABELS = [
    'prod_needle_coke_true_density', 'prod_needle_coke_cte', 'prod_needle_coke_sulfur',
    'prod_needle_coke_crystallite_size', 'prod_light_hc_density_20',
]
# safe_range（来自 field_dictionary，用于采样范围 + clamp）
RNG = {
    'rm_fcc_slurry_density_20': (0.92, 1.02), 'rm_fcc_slurry_sulfur': (0.1, 2.5),
    'rm_fcc_slurry_ccr': (3.0, 14.0), 'rm_fcc_slurry_ash': (0.02, 0.45),
    'rm_fuel_gas_heat_value': (32.0, 48.0), 'rm_fuel_gas_h2s': (5.0, 180.0),
    'c101_top_temp': (90.0, 190.0), 'calcination_temp': (1280.0, 1440.0),
    'dc101_top_pressure': (0.1, 0.9), 'dc102_top_pressure': (0.1, 0.9), 'dc103_top_pressure': (0.1, 0.9),
    'h101_outlet_temp': (482.0, 508.0), 'h102_outlet_temp': (482.0, 508.0),
    'recycle_ratio': (0.5, 4.5), 't101_interface_level': (15.0, 55.0), 't101_settling_temp': (85.0, 118.0),
    'v101_discharge_press': (1.05, 1.55), 'v101_interstage_temp': (45.0, 85.0),
    'density_20': (0.96, 1.04), 'true_density': (2.10, 2.20),
    'prod_needle_coke_true_density': (2.12, 2.18), 'prod_needle_coke_cte': (0.2, 2.5),
    'prod_needle_coke_sulfur': (0.05, 1.0), 'prod_needle_coke_crystallite_size': (26.0, 49.0),
    'prod_light_hc_density_20': (0.70, 0.85),
}


def clamp(x, lo, hi):
    return max(lo, min(hi, x))


def u(fc):
    lo, hi = RNG[fc]
    return random.uniform(lo, hi)


def norm(fc, v):
    """归一化到 [0,1]（按 safe_range），便于线性组合。"""
    lo, hi = RNG[fc]
    return (v - lo) / (hi - lo) if hi > lo else 0.0


def gen_row():
    f = {fc: round(u(fc), 4) for fc in FEATURES}
    # ── 归一化代理 ──
    arom = (norm('rm_fcc_slurry_density_20', f['rm_fcc_slurry_density_20']) +
            norm('density_20', f['density_20'])) / 2.0          # 芳烃度（密度代理）
    ccr = norm('rm_fcc_slurry_ccr', f['rm_fcc_slurry_ccr'])     # 残炭=可结焦芳烃
    imp = (norm('rm_fcc_slurry_sulfur', f['rm_fcc_slurry_sulfur']) * 1.0 +
           norm('rm_fcc_slurry_ash', f['rm_fcc_slurry_ash']) * 0.6)   # 杂质负担
    calc = norm('calcination_temp', f['calcination_temp'])     # 煅烧温度
    h101 = norm('h101_outlet_temp', f['h101_outlet_temp'])     # 炉出口温度（焦化深度）
    dc1 = norm('dc101_top_pressure', f['dc101_top_pressure'])  # 焦炭塔压力
    recy = norm('recycle_ratio', f['recycle_ratio'])           # 循环比
    c101 = norm('c101_top_temp', f['c101_top_temp'])           # 分馏塔顶温

    g = random.gauss
    # 产品真密度：芳烃度↑/残炭↑/煅烧温度↑/炉温↑ 利好
    ptd = 2.13 + 0.030 * arom + 0.018 * ccr + 0.020 * calc + 0.008 * h101 - 0.010 * imp + g(0, 0.004)
    # 成品 CTE（越低越好）：杂质↑/焦炭塔压力↑ 升 CTE；芳烃度↑/煅烧温度↑/循环比↑ 降 CTE
    cte = 1.3 + 1.0 * imp + 0.6 * dc1 - 0.8 * arom - 0.7 * calc - 0.4 * recy + g(0, 0.12)
    # 成品硫：原料硫↑/炉温↑（焦化继承）
    psf = 0.10 + 0.65 * norm('rm_fcc_slurry_sulfur', f['rm_fcc_slurry_sulfur']) + 0.20 * h101 + g(0, 0.03)
    # 晶粒尺寸 Lc：煅烧温度主导
    lc = 28.0 + 18.0 * calc + 3.0 * arom + g(0, 1.0)
    # 焦化轻烃密度：分馏塔顶温度↓→轻组分更轻；原料密度轻微带入
    lhc = 0.74 + 0.06 * (1 - c101) + 0.03 * arom + g(0, 0.008)

    f['prod_needle_coke_true_density'] = round(clamp(ptd, *RNG['prod_needle_coke_true_density']), 4)
    f['prod_needle_coke_cte'] = round(clamp(cte, *RNG['prod_needle_coke_cte']), 4)
    f['prod_needle_coke_sulfur'] = round(clamp(psf, *RNG['prod_needle_coke_sulfur']), 4)
    f['prod_needle_coke_crystallite_size'] = round(clamp(lc, *RNG['prod_needle_coke_crystallite_size']), 3)
    f['prod_light_hc_density_20'] = round(clamp(lhc, *RNG['prod_light_hc_density_20']), 4)
    return f


def post(path, payload):
    data = json.dumps(payload).encode('utf-8')
    req = urllib.request.Request(BASE + path, data=data,
                                 headers={'Content-Type': 'application/json', 'X-ML-Token': TOKEN})
    with urllib.request.urlopen(req, timeout=120) as r:
        return json.loads(r.read().decode('utf-8'))


def main():
    print(f'[retrain] 目标服务 {BASE}  process={PROC}  样本数={N}')
    print(f'[retrain] 特征列 {len(FEATURES)} / 标签列 {len(LABELS)}')

    # 1) 清空旧（裸名）池与模型
    print('[1/5] clear_data ...')
    print('   ', post('/clear_data', {'process_code': PROC}))

    # 2) 设置真实 field_code schema
    print('[2/5] set_schema (真实 field_code) ...')
    print('   ', post('/set_schema', {'process_code': PROC, 'feature_cols': FEATURES,
                                       'label_cols': LABELS, 'model_type': 'xgboost'}))

    # 3) 生成样本 + 训练
    samples = [gen_row() for _ in range(N)]
    print(f'[3/5] train ({len(samples)} 样本) ...')
    print('   ', post('/train', {'process_code': PROC, 'samples': samples}))

    # 4) 轮询训练状态
    print('[4/5] 等待训练完成 ...')
    for _ in range(120):
        time.sleep(2)
        st = post('/train_status', {'process_code': PROC})
        s = st.get('status') or st.get('data', {}).get('status')
        prog = st.get('progress') or st.get('data', {}).get('progress')
        print(f'   status={s} progress={prog}')
        if s in ('done', 'failed', 'idle') and prog in (100, None) and s != 'training':
            if s == 'done' or (s == 'idle' and _ > 0):
                break
            if s == 'failed':
                print('   训练失败:', st); sys.exit(2)
    # 5) 验证预测对输入有响应
    print('[5/5] 预测验证（扰动 calcination_temp 看 true_density 是否响应）...')

    def predict(feat):
        ctx = {'process_code': PROC, 'task_context': {'raw_material': feat}}
        return post('/predict', ctx)

    base_feat = {fc: sum(RNG[fc]) / 2 for fc in FEATURES}
    lo = dict(base_feat); lo['calcination_temp'] = RNG['calcination_temp'][0]
    hi = dict(base_feat); hi['calcination_temp'] = RNG['calcination_temp'][1]
    r_lo = predict(lo); r_hi = predict(hi)
    print('   低煅烧温度预测:', json.dumps(r_lo, ensure_ascii=False)[:400])
    print('   高煅烧温度预测:', json.dumps(r_hi, ensure_ascii=False)[:400])
    print('[retrain] 完成。请核对两次预测 true_density/Lc 有差异（说明模型对输入有响应）。')


if __name__ == '__main__':
    main()
