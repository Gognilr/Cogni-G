# -*- coding: utf-8 -*-
"""
针状焦工艺 ML 种子数据生成器（仅供测试，非真实生产数据）。

输出与 ml/server.py 的 EXCEL_FEATURE_COLS / EXCEL_LABEL_COLS 完全对齐的训练模板：
  Row1 英文字段名（导入识别）/ Row2 中文标签 / Row3 格式提示 / Row4+ 数据
生成的样本带物理上合理的「原料指标 → 产品质量」相关性，使 XGBoost 能学到真实信号。

用法：  python test-data/gen_needle_coke_seed.py [行数]
默认 100 行。产物：test-data/needle_coke_seed_training.xlsx
"""
import os
import sys
import random
import math

random.seed(2026)  # 固定种子，结果可复现

N = int(sys.argv[1]) if len(sys.argv) > 1 else 100

# ── 列定义（与 server.py 一致）──────────────────────────────────────────────
FEATURES = ['density_20', 'sulfur_content', 'nitrogen_content', 'acid_value',
            'flash_point', 'viscosity_50', 'distillation_ibp', 'distillation_50pct',
            'distillation_ep', 'metal_ni', 'metal_v', 'carbon_residue', 'wax_content']
LABELS = ['true_density', 'sulfur_content_product', 'CTE_value',
          'microstrength', 'ash_content', 'volatile_matter']

CN = {
    'density_20': '20℃密度', 'sulfur_content': '硫含量', 'nitrogen_content': '氮含量',
    'acid_value': '酸值', 'flash_point': '闪点', 'viscosity_50': '50℃黏度',
    'distillation_ibp': '初馏点', 'distillation_50pct': '50%馏出温度', 'distillation_ep': '终馏点',
    'metal_ni': '镍含量', 'metal_v': '钒含量', 'carbon_residue': '残炭值', 'wax_content': '蜡含量',
    'true_density': '真密度', 'sulfur_content_product': '产品硫含量',
    'CTE_value': 'CTE值', 'microstrength': '微强度', 'ash_content': '灰分', 'volatile_matter': '挥发分',
}
HINT = {
    'density_20': 'g/cm³', 'sulfur_content': '%', 'nitrogen_content': '%', 'acid_value': 'mgKOH/g',
    'flash_point': '℃', 'viscosity_50': 'mm²/s', 'distillation_ibp': '℃', 'distillation_50pct': '℃',
    'distillation_ep': '℃', 'metal_ni': 'mg/kg', 'metal_v': 'mg/kg', 'carbon_residue': '%', 'wax_content': '%',
    'true_density': 'g/cm³', 'sulfur_content_product': '%', 'CTE_value': '×10⁻⁶/℃',
    'microstrength': '%', 'ash_content': '%', 'volatile_matter': '%',
}


def clamp(x, lo, hi):
    return max(lo, min(hi, x))


def gen_row():
    # ── 原料指标（FCC 澄清油 / 油浆典型区间）──
    density_20 = round(random.uniform(1.00, 1.08), 3)        # 芳烃含量↑→密度↑
    sulfur = round(random.uniform(0.30, 1.50), 3)
    nitrogen = round(random.uniform(0.10, 0.60), 3)
    acid = round(random.uniform(0.5, 2.5), 2)
    flash = round(random.uniform(80, 130), 1)
    visc = round(random.uniform(30, 120), 1)
    ibp = round(random.uniform(250, 320), 1)
    d50 = round(ibp + random.uniform(60, 120), 1)
    ep = round(d50 + random.uniform(90, 160), 1)
    ni = round(random.uniform(1, 15), 2)
    v = round(random.uniform(2, 25), 2)
    ccr = round(random.uniform(5, 20), 2)                    # 残炭=可结焦芳烃
    wax = round(random.uniform(2, 8), 2)

    aromaticity = (density_20 - 1.00) / 0.08                 # 0~1，芳烃度代理
    impurity = sulfur + nitrogen * 1.5 + (ni + v) / 30.0     # 杂质负担

    # ── 产品质量（带物理相关性 + 噪声）──
    # 真密度：芳烃度↑、残炭↑利好；杂质↑、蜡↑不利
    true_density = clamp(2.060 + 0.060 * aromaticity + 0.0015 * ccr
                         - 0.020 * impurity - 0.004 * wax + random.gauss(0, 0.006), 2.02, 2.16)
    # 产品硫：跟随原料硫（脱硫后残留约 35~50%）
    sulfur_prod = clamp(sulfur * random.uniform(0.35, 0.50) + random.gauss(0, 0.02), 0.05, 0.9)
    # CTE（越低越好，针状焦典型 1~4.5 ×10⁻⁶/℃）：杂质↑、硫↑致膨胀（puffing）；芳烃度↑利好降 CTE
    cte = clamp(1.2 + 0.9 * impurity - 0.8 * aromaticity + 0.3 * sulfur
                + random.gauss(0, 0.20), 0.8, 4.8)
    # 微强度（越高越好）：芳烃度↑利好；杂质↑不利
    microstrength = clamp(92.0 + 4.0 * aromaticity - 2.5 * impurity + random.gauss(0, 0.8), 85, 99)
    # 灰分：主要由金属决定
    ash = clamp((ni + v) / 60.0 + 0.05 + random.gauss(0, 0.03), 0.05, 0.8)
    # 挥发分：残炭高→挥发分低（焦化更彻底代理）；噪声
    volatile = clamp(11.0 - 0.20 * ccr + 0.3 * wax + random.gauss(0, 0.6), 4, 13)

    vals = {
        'density_20': density_20, 'sulfur_content': sulfur, 'nitrogen_content': nitrogen,
        'acid_value': acid, 'flash_point': flash, 'viscosity_50': visc,
        'distillation_ibp': ibp, 'distillation_50pct': d50, 'distillation_ep': ep,
        'metal_ni': ni, 'metal_v': v, 'carbon_residue': ccr, 'wax_content': wax,
        'true_density': round(true_density, 3), 'sulfur_content_product': round(sulfur_prod, 3),
        'CTE_value': round(cte, 2), 'microstrength': round(microstrength, 1),
        'ash_content': round(ash, 3), 'volatile_matter': round(volatile, 2),
    }
    return vals


def main():
    try:
        from openpyxl import Workbook
        from openpyxl.styles import Font, PatternFill, Alignment
    except ImportError:
        print('需要 openpyxl：pip install openpyxl')
        sys.exit(1)

    all_cols = FEATURES + LABELS
    n_feat = len(FEATURES)
    wb = Workbook()
    ws = wb.active
    ws.title = '训练样本模板'

    feat_fill = PatternFill('solid', fgColor='1976D2')
    label_fill = PatternFill('solid', fgColor='66BB6A')
    cn_fill = PatternFill('solid', fgColor='E3F2FD')
    hint_fill = PatternFill('solid', fgColor='FFF8E1')
    center = Alignment(horizontal='center', vertical='center')

    for i, c in enumerate(all_cols):
        cell = ws.cell(row=1, column=i + 1, value=c)
        cell.font = Font(bold=True, color='FFFFFF', size=11)
        cell.fill = feat_fill if i < n_feat else label_fill
        cell.alignment = center
    for i, c in enumerate(all_cols):
        cell = ws.cell(row=2, column=i + 1, value=CN.get(c, c))
        cell.fill = cn_fill
        cell.font = Font(bold=True, size=10)
        cell.alignment = center
    for i, c in enumerate(all_cols):
        cell = ws.cell(row=3, column=i + 1, value=HINT.get(c, '数值'))
        cell.fill = hint_fill
        cell.font = Font(italic=True, color='666666', size=10)
        cell.alignment = center

    for r in range(N):
        row = gen_row()
        for i, c in enumerate(all_cols):
            ws.cell(row=4 + r, column=i + 1, value=row[c])

    ws.freeze_panes = 'A4'
    out = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'needle_coke_seed_training.xlsx')
    wb.save(out)
    print('已生成 %d 行种子数据 -> %s' % (N, out))
    print('特征列 %d / 标签列 %d' % (n_feat, len(LABELS)))


if __name__ == '__main__':
    main()
