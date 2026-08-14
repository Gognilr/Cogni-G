# -*- coding: utf-8 -*-
# DEPRECATED (V6.5 S2): 本脚本已退役，不得再作为种子入口运行。
# 唯一受支持的仓内入口：electron --no-sandbox dist/tools/seed-factory/cli.js。
# 保留本文件仅为迁移审计和 git rm 清单的可追溯占位；不要向活动库执行。
"""
工智策 · ML监控中心 + 数据导入中心 业务链种子（V2，对齐真实 field_dictionary 小写蛇形码）
================================================================================
依赖：先运行 rebuild_needle_coke_tasks.py（350 任务，300 归档）。
A. ML监控中心 / 大数据中心：
   recommendations        建议（含 >=200 条结构化驳回样本，解锁贝叶斯 DAG）
   execution_feedbacks    执行反馈（A/B/C 样本分层）
   ml_prediction_results  XGBoost 预测 + SHAP + 异常 + TrustScore + OOD + PSI(drift)
   causal_edges           针状焦真实因果边（DAG 叠加）
   feature_lineage        特征谱系
   cp_cluster_labels      K-Means 工况分群标签缓存
   pred_bias_state        在线预测偏差状态（成品 6 字段）
   distillation_corpus    反哺语料（RAG/Few-Shot/SFT/DPO）
B. 数据导入中心（DCS Historian 链路）：
   historian_tag_mappings DCS 位号→字段映射
   historian_import_batches + historian_samples  历史数据批次 + 时序样本
   steady_state_windows   稳态窗（confirmed/candidate）
   quality_lag_configs    化验-工艺时滞配置
   label_pairings         化验值-稳态窗时滞配对
   operation_cycles + cycle_features  焦炭塔生焦/除焦周期 + 周期特征
全部针状焦真实工艺语义，数值锚定 field_dictionary。
"""
import sqlite3, os, json, random, hashlib, uuid
from datetime import datetime, timedelta

random.seed(20260629)
DB = os.environ.get("SEED_DB", r"C:/Users/Administrator/AppData/Roaming/chemical-process-decision-client/chemical-decision.db")
db = sqlite3.connect(DB); db.execute("PRAGMA foreign_keys=OFF"); c = db.cursor()
PROC = "needle_coke"
def iso(dt): return dt.strftime("%Y-%m-%dT%H:%M:%S.000Z")

FD = {}
for r in c.execute("SELECT field_code,field_name,unit,field_category,standard_field_type,safe_range_min,safe_range_max,constraint_type FROM field_dictionary WHERE process_code=?", (PROC,)):
    FD[r[0]] = dict(name=r[1], unit=r[2], cat=r[3], std=r[4], smin=r[5], smax=r[6], ctype=r[7])
def ctr(fc):
    f=FD[fc]; lo=f["smin"] if f["smin"] is not None else 0.0
    hi=f["smax"] if f["smax"] is not None else lo+1.0
    return (lo+hi)/2.0
# 真实中心值（与任务脚本一致）
CENTER = {"rm_fcc_slurry_density_20":1.00,"rm_fcc_slurry_sulfur":0.5,"rm_fcc_slurry_ccr":6.0,"rm_fcc_slurry_ash":0.08,
 "rm_fuel_gas_heat_value":42.0,"rm_fuel_gas_h2s":50.0,"density_20":1.00,"t101_interface_level":35.0,
 "t101_settling_temp":100.0,"h101_outlet_temp":500.0,"h102_outlet_temp":500.0,"dc101_top_pressure":0.18,
 "dc102_top_pressure":0.18,"dc103_top_pressure":0.18,"c101_top_temp":130.0,"recycle_ratio":1.1,
 "v101_discharge_press":1.3,"v101_interstage_temp":60.0,"calcination_temp":1400.0,"true_density":2.14,
 "prod_green_coke_volatile":10.0,"prod_green_coke_moisture":3.0,"prod_circ_oil_density_20":0.95,"prod_circ_oil_ccr":2.0,
 "prod_light_hc_density_20":0.75,"prod_needle_coke_crystallite_size":32.0,"prod_needle_coke_cte":0.9,
 "prod_needle_coke_sulfur":0.4,"prod_needle_coke_true_density":2.15}
def center(fc): return CENTER.get(fc, ctr(fc))
def prec(v):
    a=abs(v)
    return round(v,1) if a>=100 else (round(v,2) if a>=1 else round(v,4))

tasks=[dict(id=r[0],code=r[1],ttype=r[2],status=r[3],created=r[4],target=r[5],creator=r[6]) for r in
       c.execute("SELECT id,task_code,task_type,task_status,created_at,target_summary,creator_name FROM analysis_tasks WHERE process_code=?", (PROC,))]
archived=[t for t in tasks if t["status"]=="archived"]
by_id={t["id"]:t for t in tasks}
assert archived, "未找到归档任务，请先运行任务重建脚本"

prod_cur={}; offspec={}; proc_act={}
for tid,fc,cur,flag in c.execute("SELECT task_id,field_code,current_value_number,conclusion_flag FROM task_product_result_values"):
    if cur is not None: prod_cur.setdefault(tid,{})[fc]=cur
    if flag=="fail": offspec.setdefault(tid,[]).append(fc)
for tid,fc,av in c.execute("SELECT task_id,field_code,actual_value FROM task_process_metric_values WHERE actual_value IS NOT NULL"):
    proc_act.setdefault(tid,{})[fc]=av

print("清理旧 ML/语料数据...")
for t in ["recommendations","execution_feedbacks","ml_prediction_results","causal_edges",
          "feature_lineage","cp_cluster_labels","pred_bias_state","distillation_corpus"]:
    try: c.execute(f"DELETE FROM {t}")
    except Exception as e: print("  skip",t,e)
    try: c.execute("DELETE FROM sqlite_sequence WHERE name=?",(t,))
    except: pass

PROD=[fc for fc,f in FD.items() if f["cat"]=="product" and fc!="prod_light_hc_distillation"]
PROC_FIELDS=[fc for fc,f in FD.items() if f["cat"]=="process"]

# ════════════════════ 1. recommendations ════════════════════
ACTION_POOL=[
 ("h101_outlet_temp","process_metric","efficiency_target",["increase","maintain"]),
 ("h102_outlet_temp","process_metric","efficiency_target",["increase","maintain"]),
 ("dc101_top_pressure","process_metric","quality_target",["decrease","maintain"]),
 ("dc102_top_pressure","process_metric","quality_target",["decrease","maintain"]),
 ("dc103_top_pressure","process_metric","quality_target",["decrease","maintain"]),
 ("calcination_temp","process_metric","quality_target",["increase","maintain"]),
 ("recycle_ratio","process_metric","quality_target",["increase","decrease"]),
 ("c101_top_temp","process_metric","stability_target",["increase","decrease"]),
 ("t101_settling_temp","process_metric","quality_target",["increase","maintain"]),
 ("rm_fcc_slurry_ccr","raw_material","quality_target",["decrease"]),
 ("rm_fcc_slurry_sulfur","raw_material","quality_target",["decrease"]),
]
GOAL_TEXT={
 "quality_target":["提高煅后针状焦真密度至2.14 g/cm³以上","将成品CTE降至1.0×10⁻⁶/℃以下","降低成品硫含量至0.4%以下","提升中间相发育、改善晶粒取向"],
 "stability_target":["降低生焦挥发分批次波动","稳定焦炭塔生焦周期与油气产率"],
 "efficiency_target":["提升油气产率与单程生焦收率","降低加热炉单位能耗"],
 "cost_target":["在保证质量前提下降低循环油负荷与能耗"],
}
REASONS=[
 "SHAP 分析显示该参数对目标成品指标贡献度最高，XGBoost 预测偏差为正，存在可调空间。",
 "对照 ML 预测置信区间(CI90)，当前值偏离最优工况，调整后预计改善成品质量且不违反硬约束。",
 "结合相似归档案例与专家经验，该方向调整在历史批次中显著改善了 CTE/真密度。",
 "规则预检未触发硬约束违规，建议幅度落在安全区间内，可安全执行。",
]
REJECT_TAGS=[
 ("equipment.capacity","设备产能受限"),("equipment.maintenance","设备维护/检修中"),
 ("equipment.precision","控制精度不足"),("equipment.failure","设备临时故障"),
 ("scheduling.conflict","排产计划冲突"),("scheduling.timeline","执行时间窗口不足"),
 ("material.shortage","原料库存不足"),("material.quality","原料质量不达标"),
 ("material.substitution","需切换原料批次"),("safety.risk","操作安全风险过高"),
 ("safety.regulation","违反安全规程"),("safety.environment","环保排放超限"),
 ("other.experience","专家经验判断不适用"),("other.data","数据质量存疑"),
]
def rng_around(fc,direction):
    cv=center(fc); f=FD[fc]
    if direction=="increase": lo,hi=cv*1.01,cv*1.05
    elif direction=="decrease": lo,hi=cv*0.95,cv*0.99
    else: lo,hi=cv*0.99,cv*1.01
    if f["smin"] is not None: lo=max(lo,f["smin"]); hi=max(hi,f["smin"])
    if f["smax"] is not None: hi=min(hi,f["smax"]); lo=min(lo,f["smax"])
    return prec(lo),prec(hi)

ins_rec="""INSERT INTO recommendations
 (task_id,recommendation_code,recommendation_type,goal_type,goal_text,action_target_type,
  action_target_code,action_target_name,action_direction,suggested_range_min,suggested_range_max,unit,
  priority_level,risk_level,constraint_notes,risk_notes,evidence_rules_json,evidence_experiences_json,
  evidence_cases_json,model_reasoning_summary,confidence_level,expert_decision_status,final_execution_value,
  expert_feedback_note,confidence_score,trust_score,trust_score_breakdown_json,rejection_tags_json,
  block_reason,physics_check_passed,created_at,updated_at)
 VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)"""

decision_tasks=[t for t in tasks if t["status"] in ("result_generated","awaiting_expert_decision","decision_finalized")]
rec_targets=archived+decision_tasks
rec_count=0; rejected_count=0; rec_decision_by_task={}
for t in rec_targets:
    tid=t["id"]
    created=datetime.fromisoformat(t["created"].replace("Z","")) if isinstance(t["created"],str) else datetime(2025,9,1)
    nrec=random.randint(2,4); decisions=[]
    for k in range(nrec):
        fc,att,gt,dirs=random.choice(ACTION_POOL); f=FD[fc]; direction=random.choice(dirs)
        lo,hi=rng_around(fc,direction)
        if t["status"] in ("awaiting_expert_decision","result_generated"): dec="pending"
        else: dec=random.choices(["accepted","partial","rejected"],weights=[5,2,4])[0]
        decisions.append(dec); rej=None; final_val=None; note=None
        if dec=="rejected":
            tags=random.sample(REJECT_TAGS,random.randint(1,2))
            rej=json.dumps([{"id":i,"label":l} for i,l in tags],ensure_ascii=False); note="经评估暂不执行"; rejected_count+=1
        elif dec=="accepted": final_val=prec((lo+hi)/2); note="按建议值执行"
        elif dec=="partial": final_val=prec(lo+(hi-lo)*random.uniform(0.2,0.8)); note="部分采纳，按现场调整"
        cs=round(random.uniform(0.55,0.93),3); ts=round(random.uniform(0.5,0.9),3)
        bd=json.dumps({"d1_ood":round(random.uniform(0.6,0.98),2),"d2_interval":round(random.uniform(0.5,0.95),2),
                       "d3_shap":round(random.uniform(0.55,0.95),2),"d4_physics":round(random.uniform(0.7,1.0),2),
                       "d5_feedback":round(random.uniform(0.4,0.9),2)},ensure_ascii=False)
        phys=1 if random.random()<0.85 else 0
        c.execute(ins_rec,(tid,f"REC-{tid}-{k+1:02d}","parameter_adjustment",gt,random.choice(GOAL_TEXT[gt]),
            att,fc,f["name"],direction,lo,hi,f["unit"],
            random.choice(["high","medium","medium","low"]),random.choice(["low","medium","high"]),
            f"不得超出{f['name']}安全区间 [{f['smin']}, {f['smax']}]","注意参数联动，调整时同步监控相邻单元",
            json.dumps(["RULE-NC-"+str(random.randint(1,24))],ensure_ascii=False),
            json.dumps(["EXP-NC-"+str(random.randint(1,15))],ensure_ascii=False),
            json.dumps([random.choice(archived)["code"]],ensure_ascii=False),
            random.choice(REASONS),random.choice(["high","medium","low"]),dec,final_val,note,cs,ts,bd,rej,
            None if phys else "HYDRAULIC_HEAD_VIOLATION",phys,iso(created+timedelta(hours=2)),iso(created+timedelta(hours=3))))
        rec_count+=1
    rec_decision_by_task[tid]=decisions
print(f"  recommendations: {rec_count} (驳回={rejected_count})")

# ════════════════════ 2. execution_feedbacks ════════════════════
ins_fb="""INSERT INTO execution_feedbacks
 (task_id,recommendation_id,feedback_status,actual_execution_note,actual_result_summary,deviation_reason,
  feedback_user,feedback_time,sample_class,sample_weight,actual_values_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)"""
fb_stage={"archived","feedback_completed","reviewing","review_completed","awaiting_feedback"}
fb_count=0; cls_dist={"A":0,"B":0,"C":0}
for t in tasks:
    if t["status"] not in fb_stage: continue
    tid=t["id"]; decs=rec_decision_by_task.get(tid,[])
    if not decs: cls=random.choice(["A","B","C"])
    else:
        acc=sum(1 for d in decs if d=="accepted"); rej=sum(1 for d in decs if d=="rejected")
        cls="C" if rej==len(decs) else ("A" if acc==len(decs) else "B")
    w={"A":1.0,"B":0.5,"C":2.0}[cls]; cls_dist[cls]+=1
    created=datetime.fromisoformat(t["created"].replace("Z","")) if isinstance(t["created"],str) else datetime(2025,9,1)
    summ={"A":"建议全部执行，成品CTE与真密度达标","B":"部分建议执行，质量小幅改善","C":"建议未执行，维持原工况"}[cls]
    dev={"A":None,"B":"现场按设备能力部分调整","C":"受设备/排产限制未执行"}[cls]
    c.execute(ins_fb,(tid,None,"completed","操作记录已归档",summ,dev,
        random.choice(["甲班-刘洋","乙班-马俊","丙班-郑伟"]),iso(created+timedelta(days=2)),cls,w,None,
        iso(created+timedelta(days=2)),iso(created+timedelta(days=2))))
    fb_count+=1
print(f"  execution_feedbacks: {fb_count} 分层 {cls_dist}")

# ════════════════════ 3. ml_prediction_results ════════════════════
SHAP_SRC={
 "prod_needle_coke_cte":[("dc101_top_pressure",+1),("rm_fcc_slurry_ccr",+1),("recycle_ratio",-1)],
 "prod_needle_coke_true_density":[("calcination_temp",+1),("h101_outlet_temp",+1)],
 "prod_needle_coke_sulfur":[("rm_fcc_slurry_sulfur",+1),("h101_outlet_temp",+1)],
 "prod_needle_coke_crystallite_size":[("calcination_temp",+1)],
}
ins_pred="INSERT OR REPLACE INTO ml_prediction_results (task_id,prediction_json,shap_json,anomaly_flags_json,model_version,computed_at) VALUES (?,?,?,?,?,?)"
pred_tasks=[t for t in tasks if t["status"] in ("archived","result_generated","awaiting_expert_decision",
            "decision_finalized","awaiting_feedback","feedback_completed","reviewing","review_completed")]
pred_count=0
for t in pred_tasks:
    tid=t["id"]; cur=prod_cur.get(tid,{}); off=set(offspec.get(tid,[]))
    preds=[]
    for fc in PROD:
        f=FD[fc]; cv=cur.get(fc,center(fc)); pv=prec(center(fc)*(1+random.gauss(0,0.02)))
        span=abs(center(fc))*0.05+1e-6
        preds.append(dict(field_code=fc,field_name=f["name"],current_value=prec(cv),predicted_value=pv,
            q10=prec(pv-span*0.8),q90=prec(pv+span*0.8),conf_lo=prec(pv-span),conf_hi=prec(pv+span),unit=f["unit"]))
    ood=random.choices(["in_distribution","near_boundary","out_of_distribution"],weights=[7,2,1])[0]
    if off: ood=random.choice(["near_boundary","out_of_distribution"])
    pj=dict(source="xgboost",ood_status=ood,confidence_score=round(random.uniform(0.6,0.95),3),
        aleatoric_uncertainty=round(random.uniform(0.05,0.25),3),epistemic_uncertainty=round(random.uniform(0.05,0.3),3),
        trust_score=round(random.uniform(0.55,0.92),3),
        trust_score_breakdown=dict(d1_ood=round(random.uniform(0.6,0.98),2),d2_interval=round(random.uniform(0.5,0.95),2),
            d3_shap=round(random.uniform(0.55,0.95),2),d4_physics=round(random.uniform(0.7,1.0),2),d5_feedback=round(random.uniform(0.4,0.9),2)),
        psi_info=dict(overall_drift=random.choices(["low","medium","high"],weights=[7,2,1])[0],
            high_drift_features=random.sample(["rm_fcc_slurry_ccr","h101_outlet_temp","dc101_top_pressure","calcination_temp"],random.randint(0,2))),
        predictions=preds)
    shap=[]
    for fc in PROD:
        srcs=SHAP_SRC.get(fc)
        if not srcs: continue
        tf=[dict(feature=FD[s]["name"] if s in FD else s,contribution=round(sign*random.uniform(0.05,0.4),3)) for s,sign in srcs]
        shap.append(dict(field_code=fc,field_name=FD[fc]["name"],top_features=tf))
    anom=[]
    for fc in off:
        if fc in FD:
            cv=cur.get(fc,center(fc)); dr=abs((cv-center(fc))/(center(fc) or 1))
            anom.append(dict(field_code=fc,field_name=FD[fc]["name"],actual_value=prec(cv),deviation_ratio=round(dr,3),severity="high" if dr>0.15 else "medium"))
    created=datetime.fromisoformat(t["created"].replace("Z","")) if isinstance(t["created"],str) else datetime(2025,9,1)
    c.execute(ins_pred,(tid,json.dumps(pj,ensure_ascii=False),json.dumps(shap,ensure_ascii=False),
        json.dumps(anom,ensure_ascii=False) if anom else None,"v1.3.0-needlecoke",iso(created+timedelta(hours=1))))
    pred_count+=1
print(f"  ml_prediction_results: {pred_count}")

# ════════════════════ 4. causal_edges（针状焦真实因果）════════════════════
CAUSAL=[
 ("rm_fcc_slurry_sulfur","prod_needle_coke_sulfur",0.94,"initial"),
 ("rm_fcc_slurry_ccr","prod_green_coke_volatile",0.70,"inferred"),
 ("rm_fcc_slurry_density_20","prod_needle_coke_cte",0.62,"inferred"),
 ("h101_outlet_temp","prod_green_coke_volatile",0.68,"inferred"),
 ("h101_outlet_temp","prod_needle_coke_true_density",0.60,"inferred"),
 ("dc101_top_pressure","prod_needle_coke_cte",0.83,"initial"),
 ("dc101_top_pressure","prod_green_coke_volatile",0.66,"inferred"),
 ("recycle_ratio","prod_needle_coke_cte",0.71,"inferred"),
 ("recycle_ratio","prod_green_coke_volatile",0.64,"inferred"),
 ("calcination_temp","prod_needle_coke_true_density",0.91,"initial"),
 ("calcination_temp","true_density",0.86,"inferred"),
 ("calcination_temp","prod_needle_coke_crystallite_size",0.80,"inferred"),
 ("calcination_temp","prod_needle_coke_cte",0.58,"inferred"),
 ("prod_green_coke_volatile","prod_needle_coke_true_density",0.55,"inferred"),
 ("t101_settling_temp","prod_circ_oil_ccr",0.50,"inferred"),
]
for p,ch,pv,et in CAUSAL:
    c.execute("INSERT INTO causal_edges(parent,child,p_value,sample_count,edge_type,updated_at) VALUES(?,?,?,?,?,?)",
              (p,ch,pv,random.randint(40,180),et,iso(datetime(2026,5,1))))
print(f"  causal_edges: {len(CAUSAL)}")

# ════════════════════ 5. feature_lineage ════════════════════
SRC_TBL={"raw_material":"task_raw_material_metric_values","process":"task_process_metric_values",
         "intermediate":"task_stage_result_values","product":"task_product_result_values"}
base=datetime(2025,7,1); fl=0
for i,(fc,f) in enumerate(FD.items()):
    c.execute("INSERT INTO feature_lineage(feature_code,feature_name,source_table,transformation,added_at,deprecated_at,model_version_range) VALUES(?,?,?,?,?,?,?)",
        (fc,f["name"],SRC_TBL[f["cat"]],"raw",iso(base+timedelta(days=i//5)),None,'{"from":"v1.0","to":null}')); fl+=1
c.execute("INSERT INTO feature_lineage(feature_code,feature_name,source_table,transformation,added_at,model_version_range) VALUES(?,?,?,?,?,?)",
    ("dq_flag_count","数据质量标记数","task_data_quality_flags","count",iso(base+timedelta(days=8)),'{"from":"v1.1","to":null}')); fl+=1
c.execute("INSERT INTO feature_lineage(feature_code,feature_name,source_table,transformation,added_at,deprecated_at,model_version_range) VALUES(?,?,?,?,?,?,?)",
    ("h101_outlet_temp_lag1","一号炉出口温度(T-1)","task_process_metric_values","lag_1",iso(base+timedelta(days=12)),None,'{"from":"v1.2","to":null}')); fl+=1
c.execute("INSERT INTO feature_lineage(feature_code,feature_name,source_table,transformation,added_at,deprecated_at,model_version_range) VALUES(?,?,?,?,?,?,?)",
    ("dc101_top_pressure_legacy","一号塔顶压力(旧采集)","task_process_metric_values","raw",iso(base),iso(datetime(2026,1,1)),'{"from":"v0.9","to":"v1.0"}')); fl+=1
print(f"  feature_lineage: {fl}")

# ════════════════════ 6. cp_cluster_labels ════════════════════
NK=4; cl=0
for t in archived:
    feat="|".join(f"{k}={round(v,1)}" for k,v in sorted(proc_act.get(t["id"],{}).items())[:8])
    fh=hashlib.md5(feat.encode()).hexdigest()
    c.execute("INSERT INTO cp_cluster_labels(feature_hash,cluster_id,distance_to_center,n_clusters_total,assigned_at) VALUES(?,?,?,?,?)",
        (fh,random.randint(0,NK-1),round(random.uniform(0.1,2.5),3),NK,iso(datetime(2026,5,15)))); cl+=1
print(f"  cp_cluster_labels: {cl} (簇数={NK})")

# ════════════════════ 7. pred_bias_state（在线预测偏差）════════════════════
pb=0
for fc in PROD:
    c.execute("INSERT INTO pred_bias_state(field_code,bias_value,n_samples,updated_at) VALUES(?,?,?,?)",
        (fc,round(random.uniform(-0.05,0.05)*center(fc),4),random.randint(60,260),iso(datetime(2026,5,20)))); pb+=1
print(f"  pred_bias_state: {pb}")

# ════════════════════ 8. distillation_corpus ════════════════════
RAG_RULES=[
 ("原料控制","FCC油浆残炭值(CCR)偏高时生焦产率升高但易引入各向同性组分恶化CTE，针状焦原料宜控制CCR并强化沉降脱固降灰分。"),
 ("原料控制","油浆20℃密度反映芳烃族组成，密度过低芳烃不足中间相发育差，建议掺配高芳烃组分提升可缩聚性。"),
 ("原料控制","油浆硫含量直接传递至成品，原料硫每升高0.1%成品硫约升高0.05%，应优选低硫澄清油。"),
 ("焦化操作","焦炭塔塔顶压力升高生焦挥发分上升、针状取向变差，针状焦宜维持低压操作改善晶粒取向。"),
 ("焦化操作","加热炉出口温度低于498℃裂解不足、油气产率下降，建议提温至500-505℃且不超过510℃硬上限。"),
 ("焦化操作","循环比提升可改善中间相质量、降低CTE，但单程生焦收率下降，需权衡产率与质量。"),
 ("煅烧控制","回转窑煅烧温度由1350℃升至1450℃可使真密度提高约0.02g/cm³、晶粒Lc增大，须控制窑内氧含量防烧损。"),
 ("煅烧控制","煅烧停留时间不足时挥发分脱除不完全、真密度偏低，应核查窑转速与给料速率。"),
 ("质量诊断","真密度不达标多源于煅烧温度不足或停留时间偏短，应优先核查回转窑温度曲线。"),
 ("质量诊断","CTE超标常由原料CCR/密度偏高或焦炭塔压力偏高导致各向同性组分增多，应从原料净化与降压两路排查。"),
]
FEWSHOT=[
 ("FCC油浆CCR=10%，目标CTE≤1.0，应如何处理原料？","CCR偏高会增加各向同性组分恶化CTE。建议强化沉降脱固并掺配高芳烃低残炭组分调合，将进焦原料族组成优化后再焦化。","raw_material_reverse"),
 ("煅后针状焦真密度仅2.10 g/cm³，如何提升？","真密度偏低通常因煅烧温度不足。建议将回转窑煅烧温度由1350℃提升至1420-1450℃，停留时间充分，窑内氧含量控制1-2%。","process_reverse"),
 ("生焦挥发分波动大、批次不稳，怎么优化？","挥发分波动多与加热炉出口温度和焦炭塔压力波动相关。建议稳定炉出口温度在502±2℃，焦炭塔塔顶压力低位稳定操作，并核查循环比稳定性。","current_optimization"),
 ("成品硫含量0.85%偏高，根因如何定位？","成品硫主要继承自原料。应追溯FCC油浆硫含量(本批偏高)，优选低硫澄清油；焦化与煅烧对硫脱除有限。","review_diagnosis"),
 ("目标真密度≥2.15，反推煅烧工艺窗口？","为达真密度≥2.15，建议煅烧温度1420-1460℃、充分停留、窑内氧含量1-2%，并保证给料粒度均匀。","process_reverse"),
 ("如何在保证CTE前提下提升单程生焦收率？","可适度降低循环比并将炉出口温度维持502℃，在CTE可接受范围内提升收率；同时监控生焦挥发分不超标。","current_optimization"),
]
SFT_CASES=[
 ("你是化工工艺智能决策分析助手，擅长针状焦延迟焦化工艺分析。",
  "本批油系针状焦：原料CCR=8%、20℃密度=1.00、油浆硫=0.7%；炉出口温度500℃、焦炭塔塔顶压力0.20MPa、循环比0.9；煅烧温度1380℃。成品CTE=1.15、真密度=2.11。请分析并给出优化建议。",
  "结论：CTE偏高且真密度偏低，主因焦炭塔压力偏高叠加煅烧温度不足。建议：①焦炭塔塔顶压力降至低位以改善针状取向；②煅烧温度提至1430℃以提升真密度并降低CTE；③原料CCR偏高，建议强化沉降脱固与调合。预计CTE可降至1.0以下、真密度升至2.14。",
  "先识别成品偏差(CTE高/真密度低)，再沿原料→焦化→煅烧因果链定位：压力偏高引入各向同性组分→CTE升高；煅烧温度不足→真密度偏低。逐项给出落在安全区间内的调整幅度。"),
 ("你是化工工艺智能决策分析助手，擅长针状焦原料反推分析。",
  "目标：成品CTE≤1.0、真密度≥2.14。当前原料：CCR=11%、20℃密度=0.96、硫=0.9%。请反推原料适宜区间。",
  "原料三项均不利：CCR偏高、密度偏低(芳烃不足)、硫偏高。建议原料区间：CCR适度降低并强化脱固、提升芳烃使密度回到约1.00、硫≤0.5%。措施：强化沉降/调合，掺配高芳烃组分，优选低硫澄清油。",
  "从目标成品指标出发，按SHAP贡献度锁定原料类关键因子(CCR、密度、硫)，分别给出有利于中间相发育的区间。"),
]
DPO_PAIRS=[
 ("针对CTE超标(1.15)，给出焦化操作调整建议。",
  "建议将焦炭塔塔顶压力降至低位操作，并维持炉出口温度502℃，以改善中间相针状取向、降低CTE，调整幅度在安全区间内。",
  "建议大幅提高焦炭塔塔顶压力以提高产率。",
  "a","候选A降压符合针状焦低压成焦机理且不违反约束；候选B升压会恶化CTE，方向错误。"),
 ("真密度偏低(2.10)，给出煅烧调整建议。",
  "建议煅烧温度由1380℃提升至1440℃、停留时间充分，窑内氧含量控制1-2%，可有效提升真密度。",
  "建议降低煅烧温度到1300℃以节能。",
  "a","候选A符合高温煅烧提升真密度的机理；候选B降温会进一步降低真密度，与目标相悖。"),
 ("原料硫偏高导致成品硫超标，给出建议。",
  "建议优选硫≤0.5%的低硫澄清油，或对油浆进行预处理脱硫；焦化/煅烧脱硫能力有限不可依赖。",
  "建议提高煅烧温度以脱除硫分。",
  "a","候选A抓住硫主要继承自原料的事实；候选B高估煅烧脱硫能力，不符合工艺实际。"),
]
CORP_COLS=["corpus_uuid","task_id","snapshot_id","outbound_approval_uuid","usable_for_rag","usable_for_fewshot",
 "usable_for_sft","usable_for_dpo","system_prompt","desensitized_prompt","logic_skeleton","cloud_response_full",
 "cloud_cot","candidate_a","candidate_b","preferred_label","preference_reason","preference_judge","distilled_rule",
 "rule_vector_id","rule_category","fewshot_question","fewshot_answer","fewshot_task_type","cloud_model_id",
 "cloud_model_version","local_model_id","local_model_version","prompt_template_code","prompt_version_no",
 "desens_state","contains_raw_check","quality_score","validated","validated_by","validated_at","task_type",
 "call_stage","feature_vector_json","created_at"]
def corp_insert(**p):
    cu=str(uuid.uuid4()); d=dict.fromkeys(CORP_COLS,None)
    d.update(corpus_uuid=cu,rule_vector_id=cu,usable_for_rag=0,usable_for_fewshot=0,usable_for_sft=0,usable_for_dpo=0,
             desens_state="desensitized",contains_raw_check=0,validated=0); d.update(p)
    c.execute(f"INSERT INTO distillation_corpus ({','.join(CORP_COLS)}) VALUES ({','.join('?'*len(CORP_COLS))})",[d[k] for k in CORP_COLS])
def rtask(): return random.choice(archived)["id"]
def vts(): return iso(datetime(2026,5,random.randint(1,28)))
corp=0
for cat,rule in RAG_RULES:
    v=random.random()<0.6
    corp_insert(task_id=rtask(),usable_for_rag=1,distilled_rule=rule,rule_category=cat,cloud_model_id="claude-sonnet-4-6",
        cloud_model_version="2026-05",quality_score=round(random.uniform(0.7,0.97),2),validated=1 if v else 0,
        validated_by="工艺专家-张工" if v else None,validated_at=vts() if v else None,
        task_type=random.choice(["current_optimization","review_diagnosis"]),created_at=vts()); corp+=1
for q,a,tt in FEWSHOT:
    v=random.random()<0.6
    corp_insert(task_id=rtask(),usable_for_fewshot=1,fewshot_question=q,fewshot_answer=a,fewshot_task_type=tt,
        cloud_model_id="claude-sonnet-4-6",cloud_model_version="2026-05",quality_score=round(random.uniform(0.72,0.96),2),
        validated=1 if v else 0,validated_by="工艺专家-李工" if v else None,validated_at=vts() if v else None,task_type=tt,created_at=vts()); corp+=1
for sp,dp,resp,cot in SFT_CASES:
    for _ in range(4):
        v=random.random()<0.65
        corp_insert(task_id=rtask(),usable_for_sft=1,system_prompt=sp,desensitized_prompt=dp,cloud_response_full=resp,cloud_cot=cot,
            logic_skeleton="原料→焦化→分馏→煅烧 因果链分析",cloud_model_id="claude-sonnet-4-6",cloud_model_version="2026-05",
            prompt_template_code="process_reverse",prompt_version_no=1,quality_score=round(random.uniform(0.75,0.98),2),
            validated=1 if v else 0,validated_by="工艺专家-王工" if v else None,validated_at=vts() if v else None,task_type="process_reverse",created_at=vts()); corp+=1
for prm,ca,cb,lbl,reason in DPO_PAIRS:
    for _ in range(3):
        v=random.random()<0.6
        corp_insert(task_id=rtask(),usable_for_dpo=1,desensitized_prompt=prm,candidate_a=ca,candidate_b=cb,preferred_label=lbl,
            preference_reason=reason,preference_judge="DPO评审-赵工",cloud_model_id="claude-sonnet-4-6",cloud_model_version="2026-05",
            quality_score=round(random.uniform(0.7,0.95),2),validated=1 if v else 0,validated_by="工艺专家-赵工" if v else None,
            validated_at=vts() if v else None,task_type="review_diagnosis",created_at=vts()); corp+=1
print(f"  distillation_corpus: {corp}")

# ════════════════════ 9. 数据导入中心（DCS Historian 链路）════════════════════
print("数据导入中心链路...")
# 仅清理本脚本生成的批次（marker 前缀 NC-DCS-），保留 seed-data.ts 的演示窗
old=[r[0] for r in c.execute("SELECT batch_id FROM historian_import_batches WHERE file_name LIKE 'NC-DCS-%'")]
for bid in old:
    c.execute("DELETE FROM historian_samples WHERE batch_id=?",(bid,))
    c.execute("DELETE FROM label_pairings WHERE window_id IN (SELECT window_id FROM steady_state_windows WHERE batch_id=?)",(bid,))
    c.execute("DELETE FROM steady_state_windows WHERE batch_id=?",(bid,))
    c.execute("DELETE FROM historian_import_batches WHERE batch_id=?",(bid,))

# 9.1 DCS 位号映射（位号→字段，1:1，scale=1 offset=0）
TAGMAP=[("TI-1101","h101_outlet_temp"),("TI-1102","h102_outlet_temp"),("PI-2101","dc101_top_pressure"),
 ("PI-2102","dc102_top_pressure"),("PI-2103","dc103_top_pressure"),("TI-3101","c101_top_temp"),
 ("TI-5201","calcination_temp"),("DI-5202","true_density"),("FI-3103","recycle_ratio"),
 ("DI-1021","density_20"),("TI-1011","t101_settling_temp"),("LI-1012","t101_interface_level"),
 ("PI-4101","v101_discharge_press"),("TI-4102","v101_interstage_temp")]
c.execute("DELETE FROM historian_tag_mappings")
try: c.execute("DELETE FROM sqlite_sequence WHERE name='historian_tag_mappings'")
except: pass
for tag,fc in TAGMAP:
    c.execute("INSERT INTO historian_tag_mappings(tag_name,field_code,scale_factor,offset_value,enabled,created_at) VALUES(?,?,?,?,?,?)",
              (tag,fc,1.0,0.0,1,iso(datetime(2026,6,20))))
print(f"  historian_tag_mappings: {len(TAGMAP)}")

# 9.2 历史批次 + 时序样本 + 稳态窗（3 个批次，各含升温瞬态 + 平稳段）
SERIES_FIELDS=["h101_outlet_temp","h102_outlet_temp","dc101_top_pressure","c101_top_temp",
 "calcination_temp","true_density","recycle_ratio","t101_settling_temp","v101_interstage_temp"]
def pad(n): return str(n).padStart if False else str(n).zfill(2)
def fmt(base,addmin):
    d=base+timedelta(minutes=addmin)
    return d.strftime("%Y-%m-%dT%H:%M:%S")
batch_days=[datetime(2026,6,21,8,0),datetime(2026,6,24,8,0),datetime(2026,6,27,8,0)]
STEP=10; TRANS=60; PLAT=180
ins_b="INSERT INTO historian_import_batches(file_name,file_sha256,row_count,time_from,time_to,status,imported_by,imported_at) VALUES(?,?,?,?,?,?,?,?)"
ins_s="INSERT OR IGNORE INTO historian_samples(batch_id,field_code,sampled_at,value) VALUES(?,?,?,?)"
total_samp=0; total_win=0; win_for_label=[]
for bi,base in enumerate(batch_days,1):
    rows=[]
    for fc in SERIES_FIELDS:
        v=center(fc)
        for m in range(0,TRANS,STEP):
            frac=0.92+0.08*(m/TRANS); rows.append((fc,fmt(base,m),prec(v*frac*(1+random.gauss(0,0.004)))))
        for m in range(TRANS,TRANS+PLAT+1,STEP):
            rows.append((fc,fmt(base,m),prec(v*(1+random.gauss(0,0.0015)))))
    times=sorted(r[1] for r in rows)
    fname=f"NC-DCS-{base.strftime('%Y%m%d')}.csv"
    bid=c.execute(ins_b,(fname,hashlib.md5(fname.encode()).hexdigest(),len(rows),times[0],times[-1],"processed","system_seed",iso(base))).lastrowid
    for fc,ts,val in rows: c.execute(ins_s,(bid,fc,ts,val)); total_samp+=1
    # 平稳段 = 稳态窗：批次1/2 confirmed，批次3 candidate
    win_start=fmt(base,TRANS); win_end=fmt(base,TRANS+PLAT)
    plat_n=PLAT//STEP+1
    stats={fc:{"mean":center(fc),"std":round(abs(center(fc))*0.0015,5),"slope":0.0,"n":plat_n} for fc in SERIES_FIELDS}
    status="confirmed" if bi<3 else "candidate"
    wid=c.execute("INSERT INTO steady_state_windows(batch_id,win_start,win_end,stats_json,status,task_id,created_at) VALUES(?,?,?,?,?,?,?)",
        (bid,win_start,win_end,json.dumps(stats,ensure_ascii=False),status,None,iso(base))).lastrowid
    total_win+=1
    if status=="confirmed": win_for_label.append((wid,base))
print(f"  historian_import_batches: {len(batch_days)}  historian_samples: {total_samp}  steady_state_windows: {total_win}")

# 9.3 化验-工艺时滞配置（化验标签字段 ← 工艺字段）
c.execute("DELETE FROM quality_lag_configs")
try: c.execute("DELETE FROM sqlite_sequence WHERE name='quality_lag_configs'")
except: pass
LAGS=[("prod_needle_coke_true_density","calcination_temp",90,180,"mean","煅烧温度→成品真密度，回转窑停留+冷却时滞"),
 ("prod_needle_coke_cte","dc101_top_pressure",120,240,"mean","焦炭塔压力→成品CTE，生焦+煅烧滞后"),
 ("prod_needle_coke_sulfur","h101_outlet_temp",60,150,"mean","炉出口温度→成品硫(继承为主)，焦化滞后"),
 ("true_density","calcination_temp",60,120,"mean","煅烧温度→冷却仓真密度抽检时滞"),
 ("prod_green_coke_volatile","h101_outlet_temp",30,90,"mean","炉出口温度→生焦挥发分时滞")]
for qf,pf,lo,hi,agg,note in LAGS:
    c.execute("INSERT INTO quality_lag_configs(quality_field_code,process_field_code,lag_minutes_min,lag_minutes_max,aggregation,note,enabled) VALUES(?,?,?,?,?,?,?)",
              (qf,pf,lo,hi,agg,note,1))
print(f"  quality_lag_configs: {len(LAGS)}")

# 9.4 化验值-稳态窗配对（confirmed 窗各配 1-2 条化验值）
lp=0
for wid,base in win_for_label:
    for qf,val in [("prod_needle_coke_true_density",prec(2.15*(1+random.gauss(0,0.01)))),
                   ("true_density",prec(2.14*(1+random.gauss(0,0.01))))]:
        # 化验时刻 = 平稳段中点 + 时滞
        lab_t=fmt(base,TRANS+90+120)
        c.execute("INSERT INTO label_pairings(label_field_code,label_sampled_at,window_id,paired_at) VALUES(?,?,?,?)",
                  (qf,lab_t,wid,iso(base+timedelta(hours=6)))); lp+=1
print(f"  label_pairings: {lp}")

# 9.5 焦炭塔生焦/除焦周期 + 周期特征
c.execute("DELETE FROM operation_cycles WHERE created_by='system_seed'")
nodes=["nc-dc101","nc-dc102","nc-dc103"]
cyc=0; cf=0
cbase=datetime(2026,6,1,0,0)
for nd in nodes:
    for no in range(1,4):  # 每塔 3 个周期
        start=cbase+timedelta(hours=(no-1)*48 + nodes.index(nd)*16)
        ctype="coking" if no%2==1 else "decoking"
        end=start+timedelta(hours=24 if ctype=="coking" else 12)
        cid=c.execute("INSERT INTO operation_cycles(node_id,cycle_type,cycle_no,started_at,ended_at,notes,created_by,created_at) VALUES(?,?,?,?,?,?,?,?)",
            (nd,ctype,no,iso(start),iso(end),f"{nd} 第{no}个{ctype}周期",  "system_seed",iso(start))).lastrowid
        cyc+=1
        # 周期特征：该塔塔顶压力字段
        pf={"nc-dc101":"dc101_top_pressure","nc-dc102":"dc102_top_pressure","nc-dc103":"dc103_top_pressure"}[nd]
        feats={"mean":center(pf),"max":prec(center(pf)*1.08),"min":prec(center(pf)*0.92),"duration_h":24 if ctype=="coking" else 12}
        c.execute("INSERT INTO cycle_features(cycle_id,field_code,features_json,computed_at) VALUES(?,?,?,?)",
                  (cid,pf,json.dumps(feats,ensure_ascii=False),iso(end))); cf+=1
print(f"  operation_cycles: {cyc}  cycle_features: {cf}")

db.commit()

# ── 校验 ──
print("\n=== 校验 ===")
dag=c.execute("SELECT COUNT(*) FROM recommendations WHERE rejection_tags_json IS NOT NULL AND rejection_tags_json NOT IN ('','[]')").fetchone()[0]
print(f"DAG 驳回样本: {dag} / 200 -> {'已解锁' if dag>=200 else '未解锁'}")
print("样本分层:",c.execute("SELECT sample_class,COUNT(*),ROUND(AVG(sample_weight),2) FROM execution_feedbacks GROUP BY sample_class").fetchall())
print("语料统计:",dict(zip(["total","rag","fewshot","sft","sft_v","dpo","dpo_v"],
    c.execute("SELECT COUNT(*),SUM(usable_for_rag),SUM(usable_for_fewshot),SUM(usable_for_sft),SUM(CASE WHEN usable_for_sft=1 AND validated=1 THEN 1 ELSE 0 END),SUM(usable_for_dpo),SUM(CASE WHEN usable_for_dpo=1 AND validated=1 THEN 1 ELSE 0 END) FROM distillation_corpus").fetchone())))
print("ml_prediction_results:",c.execute("SELECT COUNT(*) FROM ml_prediction_results").fetchone()[0])
print("causal_edges:",c.execute("SELECT COUNT(*) FROM causal_edges").fetchone()[0])
print("feature_lineage:",c.execute("SELECT COUNT(*) FROM feature_lineage").fetchone()[0])
print("cp_cluster_labels:",c.execute("SELECT COUNT(*) FROM cp_cluster_labels").fetchone()[0])
print("pred_bias_state:",c.execute("SELECT COUNT(*) FROM pred_bias_state").fetchone()[0])
print("historian_batches:",c.execute("SELECT COUNT(*) FROM historian_import_batches").fetchone()[0],
      " samples:",c.execute("SELECT COUNT(*) FROM historian_samples").fetchone()[0],
      " windows:",c.execute("SELECT COUNT(*) FROM steady_state_windows").fetchone()[0])
print("tag_mappings:",c.execute("SELECT COUNT(*) FROM historian_tag_mappings").fetchone()[0],
      " quality_lag:",c.execute("SELECT COUNT(*) FROM quality_lag_configs").fetchone()[0],
      " label_pairings:",c.execute("SELECT COUNT(*) FROM label_pairings").fetchone()[0])
print("operation_cycles:",c.execute("SELECT COUNT(*) FROM operation_cycles").fetchone()[0],
      " cycle_features:",c.execute("SELECT COUNT(*) FROM cycle_features").fetchone()[0])
print("外键:",c.execute("PRAGMA foreign_key_check").fetchall()[:3] or "OK")
print("完整性:",c.execute("PRAGMA integrity_check").fetchone()[0])
db.close(); print("\nML监控中心 + 数据导入中心 种子完成。")
