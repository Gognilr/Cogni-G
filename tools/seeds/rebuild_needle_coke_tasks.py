# -*- coding: utf-8 -*-
# DEPRECATED (V6.5 S2): 本脚本已退役，不得再作为种子入口运行。
# 唯一受支持的仓内入口：electron --no-sandbox dist/tools/seed-factory/cli.js。
# 保留本文件仅为迁移审计和 git rm 清单的可追溯占位；不要向活动库执行。
"""
工智策 · 针状焦任务种子重建脚本（V2，对齐已恢复数据库的真实 field_dictionary / 图谱拓扑）
================================================================================
背景：2026-06-28 数据库被强杀进程损坏，已恢复 schema/字典/图谱，但任务数据链全空（45 条空壳）。
本脚本：
  1. 清空全部任务相关明细数据 + 归档 + ML/语料（见 WIPE）
  2. 重建 350 条「油系针状焦延迟焦化」任务，含完整六层工艺数据
     - 300 条 archived（含 analysis_tasks_archive 快照 + feature_context 供 ML 训练）
     - 50 条在非归档生命周期 12 个状态间均匀分布
数值锚定 field_dictionary 安全区间 + 公开油系针状焦实践数据，不瞎编。

真实工艺模型（取自当前库 process_defs / cp_graph_* / field_dictionary，process_code=needle_coke）：
  区域 PREP 原料预处理区 / COKE 延迟焦化区 / FRAC 分馏稳定区 / CALC 煅烧成型区
  工段 PREP-SETTLE 沉降澄清 / PREP-BLEND 调合 / COKE-HEAT 加热 / COKE-REACT 焦化反应
       FRAC-SEP 分馏 / FRAC-COMP 气压稳定 / CALC-KILN 煅烧 / CALC-COOL 冷却输送
  字段 30 个（raw_material 6 / process 14 / intermediate 4 / product 6），命名为小写蛇形真实码
"""
import sqlite3, os, random, json, uuid
from datetime import datetime, timedelta

random.seed(20260629)
DB = os.environ.get("SEED_DB", r"C:/Users/Administrator/AppData/Roaming/chemical-process-decision-client/chemical-decision.db")
db = sqlite3.connect(DB)
db.execute("PRAGMA foreign_keys=OFF")
c = db.cursor()
PROC = "needle_coke"
ADMIN_UID = 1  # creator_user_id 全归属 admin，保证管理员登录可见全部种子任务

# ───────────────────── 1. 读取真实字段字典 ─────────────────────
FD = {}
for r in c.execute("SELECT field_code,field_name,unit,field_category,standard_field_type,safe_range_min,safe_range_max,constraint_type FROM field_dictionary WHERE process_code=?", (PROC,)):
    FD[r[0]] = dict(name=r[1], unit=r[2], cat=r[3], std=r[4], smin=r[5], smax=r[6], ctype=r[7])
assert len(FD) == 30, f"字段数异常 {len(FD)}（应为30），请先核实字典"

# ───────────────────── 2. 区域/工段/单元拓扑（取自图谱定义）─────────────────────
AREAS = [  # (area_code, area_name, area_index, constraint_summary)
    ("PREP", "原料预处理区", 0, "油浆沉降脱固 + 调合配料；控制催化剂细粉夹带与原料族组成"),
    ("COKE", "延迟焦化区", 1, "两炉三塔延迟焦化，焦炭塔交替生焦；炉出口温度与塔顶压力为关键控制"),
    ("FRAC", "分馏稳定区", 2, "焦化油气分馏切割 + 富气压缩稳定，蜡油循环回炼"),
    ("CALC", "煅烧成型区", 3, "回转窑高温煅烧脱挥发分，提升真密度与晶粒取向"),
]
STAGES = [  # (area_code, stage_code, stage_name, stage_index, goal, constraint)
    ("PREP", "PREP-SETTLE", "原料沉降澄清", 0, "重力沉降脱除FCC油浆催化剂细粉，降低灰分", "沉降罐温度80-120℃；油渣界位10-60%"),
    ("PREP", "PREP-BLEND",  "原料调合",     1, "调合控制原料20℃密度与芳烃族组成", "调合罐20℃密度0.95-1.05 g/cm³"),
    ("COKE", "COKE-HEAT",   "原料加热",     0, "原料加热至约500℃确保充分裂化", "炉出口温度480-510℃（硬约束上限510℃）"),
    ("COKE", "COKE-REACT",  "延迟焦化反应", 1, "低压延迟焦化成焦，中间相充分发育", "焦炭塔塔顶压力低位操作；生焦挥发分5-14%"),
    ("FRAC", "FRAC-SEP",    "焦化产物分馏", 0, "分馏切割轻烃/循环油，控制循环比", "分馏塔塔顶温度80-200℃；循环比0-5"),
    ("FRAC", "FRAC-COMP",   "气体压缩稳定", 1, "富气压缩稳定回收轻烃", "压缩出口压力1.0-1.6MPa；级间温度40-90℃"),
    ("CALC", "CALC-KILN",   "高温煅烧",     0, "回转窑1250-1450℃煅烧脱挥发分提真密度", "煅烧温度1250-1450℃"),
    ("CALC", "CALC-COOL",   "冷却输送",     1, "煅后焦冷却输送并抽检真密度", "冷却仓真密度2.10-2.20 g/cm³"),
]
# 单元: node_code -> (unit_name, unit_type, stage_code, is_key)
UNITS = [
    ("T-101", "澄清沉降罐",       "tank",         "PREP-SETTLE", 0),
    ("T-102", "原料调合罐",       "tank",         "PREP-BLEND",  0),
    ("H-101", "一号加热炉",       "furnace",      "COKE-HEAT",   1),
    ("H-102", "二号加热炉",       "furnace",      "COKE-HEAT",   1),
    ("DC-101","一号焦炭塔",       "coke-drum",    "COKE-REACT",  1),
    ("DC-102","二号焦炭塔",       "coke-drum",    "COKE-REACT",  1),
    ("DC-103","三号焦炭塔",       "coke-drum",    "COKE-REACT",  1),
    ("C-101", "焦化分馏塔",       "fractionator", "FRAC-SEP",    1),
    ("T-103", "循环油缓冲罐",     "tank",         "FRAC-SEP",    0),
    ("V-101", "气体压缩稳定单元", "unit",         "FRAC-COMP",   1),
    ("K-201", "回转窑煅烧炉",     "furnace",      "CALC-KILN",   1),
    ("T-201", "针状焦冷却输送仓", "tank",         "CALC-COOL",   0),
]
# 字段 -> 承载单元 node_code（process 类，取自 cp_graph_node_metrics 真实绑定）
FIELD_UNIT = {
    "t101_interface_level": "T-101", "t101_settling_temp": "T-101",
    "density_20": "T-102",
    "h101_outlet_temp": "H-101", "h102_outlet_temp": "H-102",
    "dc101_top_pressure": "DC-101", "dc102_top_pressure": "DC-102", "dc103_top_pressure": "DC-103",
    "c101_top_temp": "C-101", "recycle_ratio": "T-103",
    "v101_discharge_press": "V-101", "v101_interstage_temp": "V-101",
    "calcination_temp": "K-201", "true_density": "T-201",
}
# 中间结果字段 -> 工段（取自采样点所属工段）
INTER_STAGE = {
    "prod_green_coke_volatile": "COKE-REACT", "prod_green_coke_moisture": "COKE-REACT",
    "prod_circ_oil_density_20": "FRAC-SEP",   "prod_circ_oil_ccr": "FRAC-SEP",
}

# ───────────────────── 3. 真实针状焦中心值（落在安全区间，锚定公开实践）─────────────────────
CENTER = {
    # 原料 FCC油浆（低硫低灰高芳烃为优）
    "rm_fcc_slurry_density_20": 1.00, "rm_fcc_slurry_sulfur": 0.5,
    "rm_fcc_slurry_ccr": 6.0, "rm_fcc_slurry_ash": 0.08,
    "rm_fuel_gas_heat_value": 42.0, "rm_fuel_gas_h2s": 50.0,
    # 工艺
    "density_20": 1.00, "t101_interface_level": 35.0, "t101_settling_temp": 100.0,
    "h101_outlet_temp": 500.0, "h102_outlet_temp": 500.0,
    "dc101_top_pressure": 0.18, "dc102_top_pressure": 0.18, "dc103_top_pressure": 0.18,
    "c101_top_temp": 130.0, "recycle_ratio": 1.1,
    "v101_discharge_press": 1.3, "v101_interstage_temp": 60.0,
    "calcination_temp": 1400.0, "true_density": 2.14,
    # 中间结果
    "prod_green_coke_volatile": 10.0, "prod_green_coke_moisture": 3.0,
    "prod_circ_oil_density_20": 0.95, "prod_circ_oil_ccr": 2.0,
    # 成品
    "prod_light_hc_density_20": 0.75,
    "prod_needle_coke_crystallite_size": 32.0, "prod_needle_coke_cte": 0.9,
    "prod_needle_coke_sulfur": 0.4, "prod_needle_coke_true_density": 2.15,
}
LOWER_BETTER = {"rm_fcc_slurry_sulfur","rm_fcc_slurry_ccr","rm_fcc_slurry_ash","rm_fuel_gas_h2s",
    "prod_green_coke_volatile","prod_green_coke_moisture","prod_circ_oil_ccr",
    "prod_needle_coke_cte","prod_needle_coke_sulfur"}
HIGHER_BETTER = {"prod_needle_coke_true_density","prod_needle_coke_crystallite_size","true_density","rm_fuel_gas_heat_value"}
CONTROLLED_STD = {"temperature","pressure"}  # 设定值参数

def center(fc):
    if fc in CENTER: return CENTER[fc]
    f = FD[fc]; lo = f["smin"] if f["smin"] is not None else 0.0
    hi = f["smax"] if f["smax"] is not None else lo + 1.0
    return (lo + hi) / 2.0

def prec(v):
    a = abs(v)
    if a >= 100: return round(v, 1)
    if a >= 1:   return round(v, 2)
    return round(v, 4)

def rnd(fc, q=1.0, off=None):
    """中心*工况系数 + 高斯噪声，夹到安全区间；off!=None 时主动越界模拟超标"""
    f = FD[fc]; ctr = center(fc) * q
    val = ctr * (1 + random.gauss(0, 0.03))
    if off is not None:
        val = ctr * (1 + off)
        return prec(val)  # 越界不夹
    if f["smin"] is not None: val = max(val, f["smin"])
    if f["smax"] is not None: val = min(val, f["smax"])
    return prec(val)

# 成品定级（质量目标，独立于 safe_range）
QGRADE = {  # fc -> (优, 良, 合格)  方向由 LOWER/HIGHER 决定
    "prod_needle_coke_true_density": (2.15, 2.135, 2.12),
    "prod_needle_coke_cte":          (1.0, 1.4, 1.9),
    "prod_needle_coke_sulfur":       (0.45, 0.6, 0.9),
    "prod_needle_coke_crystallite_size": (33.0, 30.0, 26.0),
}
def grade_product(fc, val):
    if fc not in QGRADE: return "合格", "pass"
    a, b, ce = QGRADE[fc]
    if fc in LOWER_BETTER:
        if val <= a: return "优", "pass"
        if val <= b: return "良", "pass"
        if val <= ce: return "合格", "pass"
        return "不合格", "fail"
    else:  # higher better
        if val >= a: return "优", "pass"
        if val >= b: return "良", "pass"
        if val >= ce: return "合格", "pass"
        return "不合格", "fail"

# ───────────────────── 4. 任务文案库（针状焦真实语义）─────────────────────
TASK_TYPES = ["target_achievement","current_optimization","raw_material_reverse","process_reverse","review_diagnosis"]
TARGET_SUMMARY = {
 "target_achievement": [
   "提升煅后针状焦真密度至≥2.14 g/cm³、CTE≤1.0×10⁻⁶/℃，达超高功率石墨电极用料标准",
   "实现成品硫含量≤0.4%、晶粒尺寸Lc≥33nm 的稳定达标批次",
   "达成真密度≥2.15 g/cm³ 且生焦挥发分稳定可控的优级批次",
 ],
 "current_optimization": [
   "两炉三塔延迟焦化当前工况优化，降低生焦挥发分波动、稳定油气产率",
   "协同优化炉出口温度与焦炭塔塔顶压力，提升中间相发育与真密度一致性",
   "优化循环比与煅烧温度组合，降低成品CTE、提升晶粒取向",
 ],
 "raw_material_reverse": [
   "针对目标CTE≤1.0，反推FCC油浆残炭值(CCR)与20℃密度适宜区间",
   "由真密度≥2.14目标反推原料油浆密度、硫含量与灰分上限",
   "由成品低硫目标反推FCC油浆硫含量与沉降脱固要求",
 ],
 "process_reverse": [
   "反推达成真密度≥2.14所需的焦炭塔塔顶压力、加热炉出口温度与循环比组合",
   "由目标低CTE反推焦炭塔操作压力与生焦工艺窗口",
   "反推回转窑煅烧温度与冷却仓真密度抽检目标的工艺设定",
 ],
 "review_diagnosis": [
   "复盘本批次CTE超标根因（焦炭塔压力偏高 / 循环比偏低 / 原料CCR偏高）",
   "诊断真密度不达标的工艺链根因，定位煅烧温度与挥发分脱除问题",
   "复盘成品硫含量偏高批次，追溯FCC油浆硫与沉降效果",
 ],
}
CONSTRAINT_SUMMARY = [
 "加热炉出口温度≤510℃（硬上限）；煅烧温度1250-1450℃",
 "焦炭塔塔顶压力低位操作；生焦挥发分5-14%",
 "成品硫≤1.0%、真密度2.10-2.20；循环比0-5",
 "燃料气H2S≤200 mg/Nm³（环保）；分馏塔顶温80-200℃",
]
CREATORS = ["张志远","李建国","王海涛","赵敏","孙工","周立强","陈晓","针状焦种子"]
OPERATORS = ["甲班-刘洋","乙班-马俊","丙班-郑伟","甲班-黄磊","乙班-许静"]
PLANTS = ["针状焦一车间","针状焦二车间","延迟焦化联合装置"]
SHIFTS = ["甲班","乙班","丙班"]
ROUTING = ["cloud_only","local_only","hybrid"]
NONARCH_STATUS = ["draft","ready_for_review","calling_model","awaiting_offline_result",
 "analysis_failed","result_generated","awaiting_expert_decision","decision_finalized",
 "awaiting_feedback","feedback_completed","reviewing","review_completed"]

# ───────────────────── 5. 清空任务数据 ─────────────────────
WIPE = [
 "task_raw_material_metric_values","task_process_metric_values","task_stage_result_values",
 "task_product_result_values","task_raw_materials","task_process_units","task_process_stages",
 "task_device_areas","task_process_events","task_data_quality_flags","task_field_mappings",
 "ml_prediction_results","rule_check_logs","task_model_results","task_model_arbitration",
 "task_export_logs","external_call_audits","execution_feedbacks","recommendations","case_reviews",
 "golden_batches","prompt_template_usages","decision_snapshots","restore_audit_logs",
 "task_similarity_cache","ai_inference_lineage","outbound_security_audits","distillation_corpus",
 "analysis_tasks_archive","analysis_tasks",
]
print("=== 清空任务数据 ===")
for t in WIPE:
    try:
        n = c.execute(f"DELETE FROM {t}").rowcount
        print(f"  {t}: -{n}")
    except Exception as e:
        print(f"  {t}: SKIP ({e})")
for t in WIPE:
    try: c.execute("DELETE FROM sqlite_sequence WHERE name=?", (t,))
    except: pass

# ───────────────────── 6. 生成 350 条任务 ─────────────────────
N, N_ARCH = 350, 300
nonarch = [NONARCH_STATUS[i % len(NONARCH_STATUS)] for i in range(N - N_ARCH)]
random.shuffle(nonarch)
statuses = ["archived"]*N_ARCH + nonarch
random.shuffle(statuses)

base_date = datetime(2025, 7, 1)
def iso(dt): return dt.strftime("%Y-%m-%dT%H:%M:%S.000Z")

ins_task = """INSERT INTO analysis_tasks
 (task_code,task_name,task_type,task_source,linked_batch_code,plant_code,shift_code,
  operator_name,creator_name,creator_user_id,confidentiality_level,outbound_permission,task_status,
  target_summary,constraint_summary,expert_note,review_status,feedback_status,
  created_at,updated_at,is_archived,archived_at,pre_archive_status,analysis_completed_at,routing_mode,process_code)
 VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)"""

count_off = 0
LATER = {"result_generated","awaiting_expert_decision","decision_finalized",
         "awaiting_feedback","feedback_completed","reviewing","review_completed","archived"}

for idx in range(1, N+1):
    ttype = random.choice(TASK_TYPES)
    status = statuses[idx-1]
    created = base_date + timedelta(days=random.randint(0,360), hours=random.randint(0,23), minutes=random.randint(0,59))
    created_s = iso(created)
    tcode = f"AT-{created.strftime('%Y%m%d')}-{uuid.uuid4().hex[:8].upper()}"
    tname = f"针状焦批次_{idx:03d}"
    conf = random.choices(["normal","sensitive","core"], weights=[7,2,1])[0]
    creator = random.choice(CREATORS); operator = random.choice(OPERATORS)
    plant = random.choice(PLANTS); shift = random.choice(SHIFTS)
    batch = f"NC-{created.strftime('%y%m')}-{idx:03d}"
    target = random.choice(TARGET_SUMMARY[ttype]); constraint = random.choice(CONSTRAINT_SUMMARY)
    routing = random.choices(ROUTING, weights=[5,3,2])[0]

    # 批次质量：多数优良，复盘/失败更易超标
    if ttype == "review_diagnosis": is_off = random.random() < 0.55
    elif status == "analysis_failed": is_off = random.random() < 0.40
    else: is_off = random.random() < 0.12
    q = random.uniform(0.985, 1.015)

    review_status = feedback_status = analysis_completed = archived_at = pre_arch = None
    is_arch = 0
    if status in LATER:
        analysis_completed = iso(created + timedelta(hours=random.randint(2,12)))
    if status in {"reviewing","review_completed","archived"}:
        review_status = "in_progress" if status=="reviewing" else "completed"
    if status in {"feedback_completed","reviewing","review_completed","archived"}:
        feedback_status = "completed"
    if status == "archived":
        is_arch = 1
        archived_at = iso(created + timedelta(days=random.randint(1,20)))
        pre_arch = "review_completed"
    updated_s = archived_at or analysis_completed or created_s

    c.execute(ins_task, (tcode,tname,ttype,"manual_create",batch,plant,shift,operator,creator,ADMIN_UID,
        conf,random.choice([0,0,0,1]),status,target,constraint,None,review_status,feedback_status,
        created_s,updated_s,is_arch,archived_at,pre_arch,analysis_completed,routing,PROC))
    task_id = c.lastrowid

    # —— 区域 ——
    area_id = {}
    for ac,an,ai,cs in AREAS:
        c.execute("INSERT INTO task_device_areas(task_id,area_code,area_name,area_index,constraint_summary,expert_note) VALUES(?,?,?,?,?,?)",
                  (task_id,ac,an,ai,cs,None)); area_id[ac]=c.lastrowid
    # —— 工段 ——
    stage_id={}; stage_area={}
    for ac,sc,sn,si,goal,con in STAGES:
        c.execute("INSERT INTO task_process_stages(task_id,task_device_area_id,stage_code,stage_name,stage_index,stage_goal,stage_constraint,stage_note) VALUES(?,?,?,?,?,?,?,?)",
                  (task_id,area_id[ac],sc,sn,si,goal,con,None)); stage_id[sc]=c.lastrowid; stage_area[sc]=ac
    # —— 单元 ——
    unit_id={}; uidx={}
    for ncode,uname,utype,sc,iskey in UNITS:
        ix=uidx.get(sc,0); uidx[sc]=ix+1
        c.execute("INSERT INTO task_process_units(task_id,task_process_stage_id,unit_code,unit_name,unit_type,unit_index,is_key_unit,constraint_summary) VALUES(?,?,?,?,?,?,?,?)",
                  (task_id,stage_id[sc],ncode,uname,utype,ix,iskey,None)); unit_id[ncode]=c.lastrowid

    feat={}; labels={}

    # —— 原料层 ——
    c.execute("INSERT INTO task_raw_materials(task_id,material_type_code,material_type_name,material_batch_code,supplier_code,source_note,is_replaceable,procurement_constraint,raw_note) VALUES(?,?,?,?,?,?,?,?,?)",
              (task_id,"RM-FCC-SLURRY","FCC油浆（催化裂化油浆）",batch,None,"催化裂化澄清油经沉降脱固后作针状焦主原料",1,"低硫低灰高芳烃优先",None))
    rm_id=c.lastrowid
    for fc,f in FD.items():
        if f["cat"]!="raw_material": continue
        val=rnd(fc,q); feat[fc]=val
        c.execute("INSERT INTO task_raw_material_metric_values(task_id,task_raw_material_id,field_code,field_name,value_number,value_text,unit,is_external_send,expert_comment,sampled_at,data_source) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                  (task_id,rm_id,fc,f["name"],val,None,f["unit"],1,None,created_s,"lab"))

    # —— 工艺层 ——
    for fc,f in FD.items():
        if f["cat"]!="process": continue
        ncode=FIELD_UNIT.get(fc)
        if ncode not in unit_id: continue
        val=rnd(fc,q); feat[fc]=val
        sc=[u[3] for u in UNITS if u[0]==ncode][0]
        setp=prec(center(fc)) if f["std"] in CONTROLLED_STD else None
        t1=prec(val*(1+random.gauss(0,0.02))); t2=prec(val*(1+random.gauss(0,0.03)))
        c.execute("""INSERT INTO task_process_metric_values
            (task_id,task_process_stage_id,task_process_unit_id,field_code,field_name,
             setpoint_value,actual_value,average_value,max_value,min_value,fluctuation_value,
             unit,is_external_send,expert_comment,cpk,exceed_duration_minutes,process_state,
             current_value,value_t_minus_1,value_t_minus_2,sample_interval_mins,operator_trend_tag,sampled_at,data_source)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (task_id,stage_id[sc],unit_id[ncode],fc,f["name"],setp,val,val,None,None,None,
             f["unit"],1,None,None,None,"stable",val,t1,t2,120,None,created_s,"dcs"))

    # —— 中间结果层 ——
    for fc,f in FD.items():
        if f["cat"]!="intermediate": continue
        sc=INTER_STAGE.get(fc)
        if sc not in stage_id: continue
        val=rnd(fc,q); feat[fc]=val
        tgt=prec(center(fc)); dev=prec(val-tgt); flag="pass"
        c.execute("INSERT INTO task_stage_result_values(task_id,task_process_stage_id,result_code,result_name,current_value_number,current_value_text,target_value_number,target_value_text,deviation_value,conclusion_flag,unit,sample_process_state,sample_time_minutes) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
                  (task_id,stage_id[sc],fc,f["name"],val,None,tgt,None,dev,flag,f["unit"],"stable",None))

    # —— 成品层 ——
    prod_fcs=[fc for fc,f in FD.items() if f["cat"]=="product"]
    off_fields=set()
    if is_off:
        off_fields=set(random.sample(list(QGRADE.keys()), random.randint(1,2))); count_off+=1
    for fc in prod_fcs:
        f=FD[fc]
        if fc=="prod_light_hc_distillation":
            ibp=random.randint(60,75); fbp=random.randint(175,195)
            c.execute("INSERT INTO task_product_result_values(task_id,field_code,field_name,current_value_number,target_value_number,actual_value_number,current_value_text,target_value_text,actual_value_text,deviation_value,grade_result,conclusion_flag,unit) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
                      (task_id,fc,f["name"],None,None,None,f"初馏点{ibp}℃ / 终馏点{fbp}℃",None,None,None,"合格","pass",f["unit"]))
            continue
        if fc in off_fields:
            off = random.uniform(0.18,0.55) if fc in LOWER_BETTER else -random.uniform(0.02,0.05)
            val=rnd(fc,q,off=off)
        else:
            val=rnd(fc,q)
        labels[fc]=val; tgt=prec(center(fc)); grade,flag=grade_product(fc,val); dev=prec(val-tgt)
        c.execute("INSERT INTO task_product_result_values(task_id,field_code,field_name,current_value_number,target_value_number,actual_value_number,current_value_text,target_value_text,actual_value_text,deviation_value,grade_result,conclusion_flag,unit) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
                  (task_id,fc,f["name"],val,tgt,val,None,None,None,dev,grade,flag,f["unit"]))

    # —— 数据质量标记（约 25%）——
    dq=0
    if random.random()<0.25:
        dq=random.randint(1,2)
        for _ in range(dq):
            fc=random.choice(list(feat.keys()))
            c.execute("INSERT INTO task_data_quality_flags(task_id,field_code,quality_type,quality_note,affected_duration_minutes) VALUES(?,?,?,?,?)",
                      (task_id,fc,random.choice(["sensor_drift","manual_estimate","missing_segment"]),"班组记录异常段",random.choice([30,60,120])))

    # —— 归档快照 ——
    if status=="archived":
        snap={"task_code":tcode,"task_type":ttype,"target_summary":target,
              "recommendation_count":0,"feedback_count":0,"archived_at":archived_at,
              "feature_context":{"features":feat,"labels":labels,"dq_flag_count":dq}}
        c.execute("""INSERT INTO analysis_tasks_archive
            (original_task_id,task_code,task_name,task_type,task_source,linked_batch_code,plant_code,shift_code,
             operator_name,creator_name,creator_user_id,confidentiality_level,task_status,target_summary,
             constraint_summary,expert_note,review_status,feedback_status,task_created_at,task_updated_at,
             snapshot_json,archived_by,archived_at,process_code)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (task_id,tcode,tname,ttype,"manual_create",batch,plant,shift,operator,creator,ADMIN_UID,conf,
             "archived",target,constraint,None,"completed","completed",created_s,updated_s,
             json.dumps(snap,ensure_ascii=False),creator,archived_at,PROC))

db.commit()

# ───────────────────── 7. 校验 ─────────────────────
print("\n=== 重建结果校验 ===")
print("总任务:", c.execute("SELECT COUNT(*) FROM analysis_tasks").fetchone()[0])
print("按状态:")
for r in c.execute("SELECT task_status,COUNT(*) FROM analysis_tasks GROUP BY task_status ORDER BY 2 DESC"): print("   ",r)
print("按类型:")
for r in c.execute("SELECT task_type,COUNT(*) FROM analysis_tasks GROUP BY task_type"): print("   ",r)
print("归档表:", c.execute("SELECT COUNT(*) FROM analysis_tasks_archive").fetchone()[0])
print("区域行:", c.execute("SELECT COUNT(*) FROM task_device_areas").fetchone()[0])
print("工段行:", c.execute("SELECT COUNT(*) FROM task_process_stages").fetchone()[0])
print("单元行:", c.execute("SELECT COUNT(*) FROM task_process_units").fetchone()[0])
print("工艺参数值:", c.execute("SELECT COUNT(*) FROM task_process_metric_values").fetchone()[0])
print("原料指标值:", c.execute("SELECT COUNT(*) FROM task_raw_material_metric_values").fetchone()[0])
print("中间结果值:", c.execute("SELECT COUNT(*) FROM task_stage_result_values").fetchone()[0])
print("成品结果值:", c.execute("SELECT COUNT(*) FROM task_product_result_values").fetchone()[0])
print("不合格成品行:", c.execute("SELECT COUNT(*) FROM task_product_result_values WHERE conclusion_flag='fail'").fetchone()[0])
print("超标批次数:", count_off)
print("外键检查:", c.execute("PRAGMA foreign_key_check").fetchall()[:5] or "OK")
print("完整性:", c.execute("PRAGMA integrity_check").fetchone()[0])
db.close()
print("\n任务种子重建完成。")
