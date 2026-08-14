# -*- coding: utf-8 -*-
# DEPRECATED (V6.5 S2): 本脚本已退役，不得再作为种子入口运行。
# 唯一受支持的仓内入口：electron --no-sandbox dist/tools/seed-factory/cli.js。
# 保留本文件仅为迁移审计和 git rm 清单的可追溯占位；不要向活动库执行。
"""
针状焦：专家经验(20) + 化验报告模板 + 脱敏映射 种子（写活动库）
对应问题批次 2026-06-29 的 #11（专家经验中心 / 化验报告）+ #15（重识别风险脱敏映射）。

运行：PYTHONUTF8=1 python tools/seeds/rebuild_experience_lab_desens.py
前提：必须先关闭 Electron（WAL 锁）。完成后自动 wal_checkpoint(TRUNCATE)。
幂等：
  - expert_experiences 按 experience_code(EXP-NC-*) 先删后插
  - lab_report_templates 按 template_name 前缀「针状焦·」先删后插
  - task_field_mappings 仅对「本脚本目标任务集」先删后插（绕开已有真实映射的 135/56/186）
"""
import sqlite3, os, sys, hashlib

DB = r'C:/Users/Administrator/AppData/Roaming/chemical-process-decision-client/chemical-decision.db'
PROCESS = 'needle_coke'
# 这些任务已有真实脱敏映射，不动
SKIP_TASKS = {135, 56, 186}
# 重识别检查任务下拉的状态范围（与 page-audit-center.js 一致）
PRIVACY_STATUSES = ('result_generated', 'awaiting_expert_decision', 'decision_finalized',
                    'awaiting_feedback', 'feedback_completed', 'reviewing', 'review_completed', 'archived')

if not os.path.exists(DB):
    print('活动库不存在:', DB); sys.exit(1)

c = sqlite3.connect(DB)
c.execute('PRAGMA foreign_keys=ON')

# ─────────────────────────────────────────────────────────────
# 1) 专家经验 20 条（真实针状焦工艺）
# ─────────────────────────────────────────────────────────────
# 字段：code, title, type, goal_type, area, stage, unit, trigger, action,
#        forbidden, success_signal, risk_signal, body, owner
EXPERIENCES = [
    ('EXP-NC-001', '加热炉出口温度与生焦质量的强相关控制', 'tuning', 'target_achievement',
     'COKE', None, 'H101', '生针状焦挥发分偏高（>12%）或晶粒发育不足',
     '将一号加热炉出口温度 h101_outlet_temp 控制在 495~500℃，配合循环比 recycle_ratio 1.05~1.15 协同微调，缓慢提温每次≤1℃/h',
     '严禁单次提温>3℃，避免炉管结焦与雾化恶化',
     '生焦挥发分回落至 8~10%，CTE 下降',
     '炉管压降快速上升、辐射室烟温异常升高',
     '加热炉出口温度是针状焦中间相发育的核心变量。温度过低中间相不充分、各向异性差；过高则雾化分解剧烈、易生镶嵌结构。需与循环比联动，单变量大步调整会破坏液相炭化窗口。',
     '王建国'),
    ('EXP-NC-002', 'FCC 油浆残炭与灰分双控保障原料合格', 'raw_material', 'process_reverse',
     'PREP', None, None, 'FCC 油浆残炭 rm_fcc_slurry_ccr 波动或灰分 rm_fcc_slurry_ash 超标',
     '入炉前控制油浆残炭 4~7%、灰分≤0.05%、硫≤0.5%；灰分高时增加澄清沉降罐 T101 停留时间',
     '禁止灰分>0.1% 的油浆直接进焦化系统',
     '生焦灰分稳定、煅后真密度≥2.12 g/cm³',
     '催化剂粉末夹带、产品灰分升高、石墨化度下降',
     '原料是针状焦质量的第一道闸。灰分中的金属(Fe/Ni/V)会催化生成各向同性焦并损害下游石墨电极性能；残炭决定生焦收率与结构。',
     '李红梅'),
    ('EXP-NC-003', '焦炭塔循环比对针状焦各向异性的影响', 'tuning', 'current_optimization',
     'COKE', None, None, '产品光学织构镶嵌结构偏多、CTE 偏高',
     '适当提高循环比 recycle_ratio 至 1.1~1.3，延长重组分在液相炭化区停留，促进流域型织构发育',
     '循环比>1.5 时显著降低处理量、能耗激增，不可盲目追高',
     'CTE 降至 1.0×10⁻⁶/℃ 以下、晶粒尺寸 Lc 增大',
     '处理量下降过多、装置经济性变差',
     '循环比通过控制重质循环油返回量调节液相炭化的"软化-缩聚"平衡，是针状焦针形结构发育的关键操作杠杆。',
     '王建国'),
    ('EXP-NC-004', '焦炭塔切换周期与生焦塔顶压力管理', 'operating_experience', 'current_optimization',
     'COKE', None, 'DC101', '焦炭塔塔顶压力 dc101_top_pressure 波动影响焦层结构',
     '生焦阶段塔顶压力维持 0.15~0.20 MPa 平稳，切塔前预热充分、给汽吹扫规范',
     '严禁带压窜动或骤然泄压导致焦层坍塌',
     '焦层致密均匀、除焦顺畅',
     '塔顶压力剧烈波动、泡沫层窜入分馏塔',
     '焦炭塔是间歇操作核心。压力稳定关系到液相炭化的体系密度与气泡逸出速率，直接影响针状焦的孔隙结构与机械强度。',
     '张志强'),
    ('EXP-NC-005', '煅烧温度对真密度与CTE的决定作用', 'tuning', 'target_achievement',
     'CALC', None, None, '煅后针状焦真密度 prod_needle_coke_true_density 偏低(<2.10)',
     '回转窑煅烧温度 calcination_temp 提至 1300~1400℃ 并保证足够停留时间，排出挥发分',
     '禁止煅烧温度<1200℃即出料，挥发分残留导致后续石墨化开裂',
     '真密度≥2.12 g/cm³、CTE 稳定',
     '窑尾温度异常、出料带火星、真密度波动',
     '煅烧使生焦脱除挥发分并完成预石墨化，真密度是衡量煅烧充分度的核心指标，与最终石墨电极的体积密度直接相关。',
     '李红梅'),
    ('EXP-NC-006', '硫含量超标的原料-产品传递规律', 'raw_material', 'process_reverse',
     'PREP', None, None, '煅后针状焦硫含量 prod_needle_coke_sulfur 接近上限',
     '严控 FCC 油浆硫 rm_fcc_slurry_sulfur≤0.5%，必要时掺炼低硫料降低综合硫',
     '禁止高硫料(>1%)单独进料',
     '产品硫≤0.5%、无气胀(puffing)风险',
     '石墨化阶段气胀、电极开裂',
     '硫在石墨化高温阶段逸出造成不可逆膨胀(puffing)，是针状焦最敏感的杂质指标。原料硫几乎线性传递到产品。',
     '赵雪'),
    ('EXP-NC-007', '加热炉炉管结焦的早期识别与处置', 'fault_diagnosis', 'review_diagnosis',
     'COKE', None, 'H101', '加热炉出口温度需不断提高才能维持、炉管压降上升',
     '监测 h101/h102 出口温度与压降趋势，结焦初期降低处理量并提高注汽量，安排在线清焦',
     '禁止带结焦继续超温运行直至炉管烧穿',
     '炉管压降回落、热效率恢复',
     '炉管局部过热变红、压降骤升',
     '炉管结焦是延迟焦化最常见隐患。早期表现为同样出口温度需要更高炉膛温度。注汽比与处理量是主要缓解手段。',
     '张志强'),
    ('EXP-NC-008', '分馏塔塔顶温度与轻烃收率平衡', 'tuning', 'current_optimization',
     'FRAC', None, 'C101', '焦化轻烃 prod_light_hc 馏程/密度不合格',
     '分馏塔塔顶温度 c101_top_temp 控制在 110~130℃，兼顾轻烃质量与循环油返塔量',
     '塔顶温度过高导致重组分上窜污染轻烃',
     '轻烃馏程合格、循环油性质稳定',
     '塔顶产品变重、循环比失控',
     '分馏塔塔顶温度决定轻重组分切割点，过高会把重组分带入轻烃、过低则循环油过多影响处理量。',
     '王建国'),
    ('EXP-NC-009', '澄清沉降罐界位控制防止灰分夹带', 'operating_experience', 'current_optimization',
     'PREP', None, 'T101', '澄清沉降罐 T101 油渣界位 t101_interface_level 偏高',
     '界位维持 30~50%，温度 t101_settling_temp 80~120℃ 利于固液分离，定期排渣',
     '禁止界位>70% 造成催化剂粉夹带进料',
     '上层清油灰分稳定、产品灰分受控',
     '界位失控、清油带渣',
     '澄清沉降是油浆脱灰的关键预处理。界位与温度共同决定沉降效率，温度过低粘度大、分离差。',
     '赵雪'),
    ('EXP-NC-010', '生焦水分与挥发分的煅烧前控制', 'stage', 'review_diagnosis',
     'COKE', None, None, '生针状焦水分 prod_green_coke_moisture 偏高影响煅烧能耗',
     '除焦后充分沥水、控制生焦水分≤10%，挥发分 prod_green_coke_volatile 8~12% 为宜',
     '禁止高水分生焦直接大量进窑造成窑内爆裂',
     '煅烧平稳、能耗正常',
     '窑内蒸汽爆裂、真密度波动',
     '生焦水分与挥发分决定煅烧负荷与稳定性。水分过高浪费热量且易爆裂，挥发分过低说明生焦阶段已过度炭化。',
     '李红梅'),
    ('EXP-NC-011', '循环油残炭监控判断系统重质化趋势', 'stage', 'current_optimization',
     'FRAC', None, None, '焦化循环油残炭 prod_circ_oil_ccr 持续上升',
     '跟踪循环油残炭与密度 prod_circ_oil_density_20，上升过快时下调循环比或检查炉温',
     '不应忽视循环油持续重质化直至结焦',
     '循环油性质平稳、系统物料平衡正常',
     '循环油残炭飙升、系统结焦风险',
     '循环油残炭反映系统内重组分累积程度，是判断装置物料平衡与结焦倾向的灵敏在线指标。',
     '张志强'),
    ('EXP-NC-012', '气体压缩稳定系统级间温度管理', 'equipment', 'current_optimization',
     'FRAC', None, 'V101', '气压机级间温度 v101_interstage_temp 偏高',
     '级间温度控制 ≤40℃，出口压力 v101_discharge_press 稳定，保证级间冷却器换热',
     '禁止级间温度超限运行损伤压缩机',
     '压缩机平稳、富气回收正常',
     '级间超温、机组振动报警',
     '气压机是富气回收核心设备。级间温度过高降低效率并危及机组安全，依赖级间冷却与负荷匹配。',
     '陈伟'),
    ('EXP-NC-013', '多焦炭塔压力均衡防止偏流', 'equipment', 'current_optimization',
     'COKE', None, None, '三塔塔顶压力 dc101/dc102/dc103 不一致造成偏流',
     '保持各塔塔顶压力一致(偏差≤0.02 MPa)，切换顺序规范，阀门定期校验',
     '禁止带大压差并联运行',
     '各塔生焦均匀、产品一致性好',
     '塔间偏流、焦层结构不均',
     '多塔并行时压力均衡决定进料分配。偏流会导致各塔焦层质量差异，影响产品批次一致性。',
     '陈伟'),
    ('EXP-NC-014', '针状焦晶粒尺寸Lc的工艺保障路径', 'strategy', 'target_achievement',
     'CALC', None, None, '晶粒尺寸 prod_needle_coke_crystallite_size (Lc) 偏小',
     '从原料芳烃度、循环比、煅烧温度三方面协同提升：优质芳烃料 + 适中循环比 + 充分煅烧',
     '不可单靠提高煅烧温度强行增大 Lc',
     'Lc 增大、石墨化度提升、CTE 下降',
     '产品各向异性差、电极性能不达标',
     'Lc 是石墨化潜力的微观指标，由液相炭化的有序度决定，需原料-焦化-煅烧全链协同，非单点可调。',
     '王建国'),
    ('EXP-NC-015', '燃料气硫化氢对加热炉与环保的双重约束', 'safety_warning', 'current_optimization',
     'COKE', None, None, '燃料气 H2S 含量 rm_fuel_gas_h2s 超标',
     '燃料气 H2S 控制达标后入炉，超标时切换脱硫合格气源，监控烟气 SO2',
     '严禁高 H2S 燃料气直接燃烧排放',
     '烟气 SO2 达标、炉管低温露点腐蚀受控',
     '烟气超标、炉管硫腐蚀',
     'H2S 既造成大气污染又引起加热炉低温段露点腐蚀，是安全环保双敏感参数。',
     '赵雪'),
    ('EXP-NC-016', '开停车阶段焦炭塔预热规范', 'operating_experience', 'review_diagnosis',
     'COKE', None, None, '冷塔切入造成热冲击与焦层质量异常',
     '切塔前用小流量热油/蒸汽充分预热塔体至接近操作温度，按曲线升温',
     '禁止冷塔骤然切入高温进料',
     '塔体应力平稳、首批焦质量正常',
     '塔体热应力开裂、首批焦报废',
     '焦炭塔的间歇特性使开停车成为质量与设备风险高发期。预热曲线管理是降低热冲击的关键经验。',
     '张志强'),
    ('EXP-NC-017', '原料调合罐密度的快速质量预判', 'raw_material', 'current_optimization',
     'PREP', None, None, '原料调合罐 20℃密度 density_20 异常偏离',
     '以 density_20 与 FCC 油浆密度 rm_fcc_slurry_density_20 交叉校核，异常时复检并追溯来料',
     '不可仅凭单点密度即调整工艺',
     '原料密度稳定、批次可追溯',
     '来料性质突变、产品质量波动',
     '密度是最快可得的原料性质指标，可作为芳烃含量与重质程度的快速代理变量用于来料初判。',
     '李红梅'),
    ('EXP-NC-018', '产品真密度异常的根因排查清单', 'fault_diagnosis', 'review_diagnosis',
     'CALC', None, None, '针状焦冷却仓真密度 true_density 与煅后真密度不一致',
     '按"原料芳烃→生焦结构→煅烧充分度"顺序逐段排查，结合挥发分残留与煅烧温度记录定位',
     '不可只调煅烧而忽视生焦阶段根因',
     '真密度恢复稳定、根因明确',
     '反复调整无效、批次报废',
     '真密度异常可能源自多个工段。结构化根因排查清单能避免"头痛医头"，快速锁定主导环节。',
     '陈伟'),
    ('EXP-NC-019', '燃料气发热值波动对炉温稳定的影响', 'abnormal', 'current_optimization',
     'COKE', None, None, '燃料气低位发热值 rm_fuel_gas_heat_value 波动导致炉温震荡',
     '发热值波动时投用炉温-燃料流量串级前馈，平抑出口温度波动',
     '禁止仅靠手动追温应对气质突变',
     '出口温度平稳、产品质量一致',
     '炉温震荡、生焦质量批次波动',
     '燃料气热值变化是炉温扰动的常见外因。前馈补偿比纯反馈调温更能保持加热炉出口温度稳定。',
     '陈伟'),
    ('EXP-NC-020', '针状焦CTE攻关的多目标协同策略', 'strategy', 'target_achievement',
     'CALC', None, None, '煅后针状焦 CTE prod_needle_coke_cte 需降至 1.0×10⁻⁶/℃ 以下',
     '低灰低硫优质芳烃原料 + 加热炉 495~500℃ + 循环比 1.1~1.3 + 煅烧 1350℃ 协同优化',
     '不可牺牲收率或安全片面追求超低 CTE',
     'CTE≤1.0、真密度≥2.13、硫≤0.4%',
     '收率过低、能耗失控、puffing 风险',
     'CTE 是针状焦最高价值指标，决定石墨电极抗热震性。需原料-焦化-煅烧全链多目标协同，是综合性攻关经验。',
     '王建国'),
]

cur = c.cursor()
codes = tuple(e[0] for e in EXPERIENCES)
cur.execute(f"DELETE FROM expert_experiences WHERE experience_code IN ({','.join('?'*len(codes))})", codes)
for e in EXPERIENCES:
    (code, title, etype, goal, area, stage, unit, trig, action, forbidden,
     succ, risk, body, owner) = e
    cur.execute("""INSERT INTO expert_experiences
        (experience_code, experience_title, experience_type, applicable_goal_type,
         applicable_area_code, applicable_stage_code, applicable_unit_code,
         trigger_condition, recommended_action, forbidden_action, success_signal,
         risk_signal, experience_body, owner_expert_name, enabled, created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,datetime('now'))""",
        (code, title, etype, goal, area, stage, unit, trig, action, forbidden, succ, risk, body, owner))
print(f'expert_experiences: 写入 {len(EXPERIENCES)} 条')

# ─────────────────────────────────────────────────────────────
# 2) 化验报告模板（LIMS 解析模板）
# ─────────────────────────────────────────────────────────────
import json
LAB_TEMPLATES = [
    ('针状焦·原料油浆化验报告', 'xlsx',
     json.dumps([
        {'column': 'FCC油浆20℃密度', 'field_code': 'rm_fcc_slurry_density_20', 'unit': 'g/cm³'},
        {'column': 'FCC油浆残炭', 'field_code': 'rm_fcc_slurry_ccr', 'unit': '%'},
        {'column': 'FCC油浆硫含量', 'field_code': 'rm_fcc_slurry_sulfur', 'unit': '%'},
        {'column': 'FCC油浆灰分', 'field_code': 'rm_fcc_slurry_ash', 'unit': '%'},
     ], ensure_ascii=False),
     json.dumps({'sample_col': '样品编号', 'date_col': '取样日期', 'header_row': 1}, ensure_ascii=False)),
    ('针状焦·成品质量化验报告', 'xlsx',
     json.dumps([
        {'column': '真密度', 'field_code': 'prod_needle_coke_true_density', 'unit': 'g/cm³'},
        {'column': '热膨胀系数CTE', 'field_code': 'prod_needle_coke_cte', 'unit': '10⁻⁶/℃'},
        {'column': '硫含量', 'field_code': 'prod_needle_coke_sulfur', 'unit': '%'},
        {'column': '晶粒尺寸Lc', 'field_code': 'prod_needle_coke_crystallite_size', 'unit': 'nm'},
     ], ensure_ascii=False),
     json.dumps({'sample_col': '批次号', 'date_col': '检验日期', 'header_row': 1}, ensure_ascii=False)),
    ('针状焦·中间产物化验报告', 'csv',
     json.dumps([
        {'column': '生焦水分', 'field_code': 'prod_green_coke_moisture', 'unit': '%'},
        {'column': '生焦挥发分', 'field_code': 'prod_green_coke_volatile', 'unit': '%'},
        {'column': '循环油残炭', 'field_code': 'prod_circ_oil_ccr', 'unit': '%'},
        {'column': '循环油密度', 'field_code': 'prod_circ_oil_density_20', 'unit': 'g/cm³'},
     ], ensure_ascii=False),
     json.dumps({'sample_col': '样品号', 'date_col': '日期', 'header_row': 1}, ensure_ascii=False)),
]
cur.execute("DELETE FROM lab_report_templates WHERE template_name LIKE '针状焦·%'")
for name, ftype, mapping, anchor in LAB_TEMPLATES:
    cur.execute("""INSERT INTO lab_report_templates
        (template_name, file_type, mapping_json, anchor_json, enabled, created_at)
        VALUES (?,?,?,?,1,datetime('now'))""", (name, ftype, mapping, anchor))
print(f'lab_report_templates: 写入 {len(LAB_TEMPLATES)} 条')

# ─────────────────────────────────────────────────────────────
# 3) 脱敏映射（task_field_mappings）—— 给可选任务批量补，使重识别检查可用
# ─────────────────────────────────────────────────────────────
# 取重识别检查下拉范围内的 needle_coke 任务（排除已有真实映射的 3 个）
rows = cur.execute(
    f"SELECT id FROM analysis_tasks WHERE process_code=? AND task_status IN ({','.join('?'*len(PRIVACY_STATUSES))}) ORDER BY id DESC LIMIT 80",
    (PROCESS, *PRIVACY_STATUSES)).fetchall()
target_tasks = [r[0] for r in rows if r[0] not in SKIP_TASKS]

# 外发字段集（与脱敏管道实际会处理的 B 级原料/中间/产品字段对齐）+ 基准值（用于分桶产生合理 k）
# (field_code, field_name, category, base_value, strategy_type)
SEND_FIELDS = [
    ('rm_fcc_slurry_density_20', 'FCC油浆20℃密度', 'raw_material', 0.98, 'P2_AFFINE'),
    ('rm_fcc_slurry_ccr',        'FCC油浆残炭值',   'raw_material', 5.5,  'P2_AFFINE'),
    ('rm_fcc_slurry_sulfur',     'FCC油浆硫含量',   'raw_material', 0.45, 'P2_AFFINE'),
    ('rm_fcc_slurry_ash',        'FCC油浆灰分',     'raw_material', 0.04, 'P2_AFFINE'),
    ('prod_needle_coke_true_density', '煅后针状焦真密度', 'product', 2.12, 'P1_PERTURB'),
    ('prod_needle_coke_cte',     '煅后针状焦CTE',   'product', 1.1,  'P1_PERTURB'),
    ('prod_needle_coke_sulfur',  '煅后针状焦硫含量', 'product', 0.42, 'P1_PERTURB'),
    ('prod_green_coke_volatile', '生针状焦挥发分',  'intermediate', 10.0, 'P1_PERTURB'),
]

cur.execute(f"DELETE FROM task_field_mappings WHERE task_id IN ({','.join('?'*len(target_tasks))})", target_tasks)
n_map = 0
for ti, tid in enumerate(target_tasks):
    for (fc, fn, cat, base, strat) in SEND_FIELDS:
        # 分桶：base ± 按任务索引的小步长，round 到 1 位 → 跨任务大量同值（k≥2），少量稀有值(k=1)
        step = (ti % 7) * (base * 0.01 + 0.005)
        val = round(base + step, 2)
        desens = f'{val:.2f}'                      # 脱敏后外发值（分桶产生重复→可算 k）
        orig = 'se:seed-' + hashlib.md5(f'{tid}:{fc}'.encode()).hexdigest()[:16]  # 原值占位（C级，不外发）
        cur.execute("""INSERT INTO task_field_mappings
            (task_id, external_call_id, target_field_category, original_field_code,
             original_field_name, original_value, desensitized_value, strategy_type,
             strategy_params_json, correlation_group_id, created_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,datetime('now'))""",
            (tid, None, cat, fc, fn, orig, desens, strat, None, None))
        n_map += 1
print(f'task_field_mappings: 给 {len(target_tasks)} 个任务写入 {n_map} 条脱敏映射（跳过已有真实映射 {sorted(SKIP_TASKS)}）')

c.commit()
# WAL 收尾
c.execute('PRAGMA wal_checkpoint(TRUNCATE)')
c.commit()

# 校验
print('--- 校验 ---')
print('expert_experiences total:', cur.execute('SELECT COUNT(*) FROM expert_experiences').fetchone()[0])
print('lab_report_templates total:', cur.execute('SELECT COUNT(*) FROM lab_report_templates').fetchone()[0])
print('task_field_mappings total:', cur.execute('SELECT COUNT(*) FROM task_field_mappings').fetchone()[0])
print('有脱敏映射的任务数:', cur.execute('SELECT COUNT(DISTINCT task_id) FROM task_field_mappings').fetchone()[0])
c.close()
print('完成。')
