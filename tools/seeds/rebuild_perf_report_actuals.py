# -*- coding: utf-8 -*-
# DEPRECATED (V6.5 S2): 本脚本已退役，不得再作为种子入口运行。
# 唯一受支持的仓内入口：electron --no-sandbox dist/tools/seed-factory/cli.js。
# 保留本文件仅为迁移审计和 git rm 清单的可追溯占位；不要向活动库执行。
"""
#23 实绩对照（预测精度审计）种子：给若干 execution_feedbacks 补 actual_values_json。

ml:getPerformanceReport 取 execution_feedbacks.actual_values_json JOIN ml_prediction_results.prediction_json，
按目标分组，每目标 ≥10 对（预测值 vs 实际值）才展示 MAE/覆盖率。活动库现状：334 条预测（目标=5 个真实
field_code，与重训模型一致），320 条反馈但仅 4 条有 actual_values_json → 实绩对照空。

本脚本给 ~16 个「有预测+有反馈」的任务补 actual_values_json（实际值=预测值+按区间宽度的小噪声，
使大多数落在 q10/q90 内、覆盖率真实）。幂等：已有 actual_values_json 的反馈不动；够 16 个即停。

用法（**先关闭 Electron**）：PYTHONUTF8=1 python tools/seeds/rebuild_perf_report_actuals.py
"""
import sqlite3, json, random, os, sys

random.seed(2026)
DB = os.environ.get('COGNI_DB') or \
    "C:/Users/Administrator/AppData/Roaming/chemical-process-decision-client/chemical-decision.db"
TARGET_COUNT = 16   # 每目标 ≥10，留余量

TARGETS = ['prod_needle_coke_true_density', 'prod_needle_coke_cte', 'prod_needle_coke_sulfur',
           'prod_needle_coke_crystallite_size', 'prod_light_hc_density_20']


def parse_preds(pj):
    """prediction_json → {target: {value, q10, q90}}（兼容数组/对象两种结构）。"""
    try:
        p = json.loads(pj)
    except Exception:
        return {}
    preds = p.get('predictions', p) if isinstance(p, dict) else p
    out = {}
    if isinstance(preds, list):
        for el in preds:
            fc = el.get('field_code') or el.get('field_name')
            v = el.get('predicted_value', el.get('value'))
            if fc and isinstance(v, (int, float)):
                out[fc] = {'value': v, 'q10': el.get('q10'), 'q90': el.get('q90')}
    elif isinstance(preds, dict):
        for fc, o in preds.items():
            if isinstance(o, dict):
                v = o.get('value', o.get('predicted_value'))
                if isinstance(v, (int, float)):
                    out[fc] = {'value': v, 'q10': o.get('q10'), 'q90': o.get('q90')}
    return out


def main():
    if not os.path.exists(DB):
        print('找不到活动库:', DB); sys.exit(1)
    con = sqlite3.connect(DB)
    c = con.cursor()

    have = c.execute("SELECT COUNT(*) FROM execution_feedbacks WHERE actual_values_json IS NOT NULL AND actual_values_json!=''").fetchone()[0]
    print(f'当前已有 actual_values_json 的反馈: {have}')
    if have >= TARGET_COUNT:
        print('已达标，无需补充。'); con.close(); return

    # 取「有反馈且有预测、但 actual_values_json 为空」的任务（按反馈 id，每任务一条）
    rows = c.execute("""
        SELECT ef.id, ef.task_id, mp.prediction_json
        FROM execution_feedbacks ef
        JOIN ml_prediction_results mp ON mp.task_id = ef.task_id
        WHERE (ef.actual_values_json IS NULL OR ef.actual_values_json='')
        GROUP BY ef.task_id
        ORDER BY ef.task_id
    """).fetchall()

    updated = 0
    for fb_id, task_id, pj in rows:
        if have + updated >= TARGET_COUNT:
            break
        preds = parse_preds(pj)
        actuals = {}
        for tgt in TARGETS:
            p = preds.get(tgt)
            if not p:
                continue
            v = float(p['value'])
            q10, q90 = p.get('q10'), p.get('q90')
            # 噪声尺度=区间宽度/4（约 ±0.5σ），使 ~80-90% 落在区间内；无区间则按 3% 相对噪声
            if isinstance(q10, (int, float)) and isinstance(q90, (int, float)) and q90 > q10:
                sigma = (q90 - q10) / 4.0
            else:
                sigma = abs(v) * 0.03
            actual = round(v + random.gauss(0, sigma), 4)
            actuals[tgt] = actual
        if not actuals:
            continue
        c.execute("UPDATE execution_feedbacks SET actual_values_json=?, updated_at=datetime('now') WHERE id=?",
                  (json.dumps(actuals, ensure_ascii=False), fb_id))
        updated += 1

    con.commit()
    # 校验：每目标覆盖数
    rows2 = c.execute("SELECT actual_values_json FROM execution_feedbacks WHERE actual_values_json IS NOT NULL AND actual_values_json!=''").fetchall()
    per = {t: 0 for t in TARGETS}
    for (aj,) in rows2:
        try:
            d = json.loads(aj)
            for t in TARGETS:
                if t in d:
                    per[t] += 1
        except Exception:
            pass
    print(f'本次补充 {updated} 条，现共 {have + updated} 条带实际值。')
    print('每目标实绩点数:', per)
    try:
        c.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    except Exception:
        pass
    con.close()
    print('完成。重启 app 后「ML 服务监控中心 → 实际效果对照」应显示精度审计。')


if __name__ == '__main__':
    main()
