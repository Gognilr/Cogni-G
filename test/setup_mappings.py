import sqlite3

db = sqlite3.connect(r'E:\Cogni-G\chemical-decision.db')

# ── 1. 字段字典 ────────────────────────────────────────────────────────────────
# (field_code, field_name, unit, data_type, field_category, standard_field_type,
#  sensitivity_level, masking_required, safe_range_min, safe_range_max,
#  constraint_type, description, is_steady_key, precision_abs,
#  lag_minutes, fluid, phase_hint, pack_id)
fields = [
    # ── 过程量 (process) ──
    ("feed_flow_rate",       "进料流量",       "t/h",  "number", "process",      "flow_mass_rate",              "medium", 0, 38.0, 60.0,  "soft",  "延迟焦化装置新鲜进料流量（FI-101）",    1, 0.1,  0,   "VGO",  "liquid",  "builtin"),
    ("furnace_outlet_temp",  "加热炉出口温度", "°C",   "number", "process",      "temperature",                 "medium", 0, 490.0, 515.0, "hard",  "延迟焦化加热炉辐射段出口温度（TI-101）",1, 0.5,  0,   None,   "vapor",   "builtin"),
    ("furnace_pressure_drop","炉管压降",       "MPa",  "number", "process",      "pressure_differential",       "medium", 0, 0.20,  0.55,  "soft",  "加热炉辐射盘管压降（PI-101）",          0, 0.002, 0,  None,   None,      "builtin"),
    ("coke_drum_top_temp",   "焦炭塔顶温度",   "°C",   "number", "process",      "temperature",                 "medium", 0, 425.0, 465.0, "soft",  "焦炭塔顶部气相温度（TI-201），影响挥发分逸出速率",1, 0.5, 0, None, "vapor","builtin"),
    ("coke_drum_bottom_temp","焦炭塔底温度",   "°C",   "number", "process",      "temperature",                 "medium", 0, 400.0, 445.0, "soft",  "焦炭塔底部液相温度（TI-202）",          0, 0.5,  0,   None,   "liquid",  "builtin"),
    ("coke_drum_pressure",   "焦炭塔顶压力",   "MPa",  "number", "process",      "pressure_gauge",              "medium", 0, 0.12,  0.25,  "hard",  "焦炭塔操作压力（PI-201），低压有利于针状结构形成",1, 0.003, 0, None, "vapor","builtin"),
    ("fractionator_top_temp","分馏塔顶温度",   "°C",   "number", "process",      "temperature",                 "medium", 0, 110.0, 155.0, "soft",  "主分馏塔顶油气温度（TI-301）",          0, 0.5,  0,   None,   "vapor",   "builtin"),
    ("fractionator_mid_temp","分馏塔中段温度", "°C",   "number", "process",      "temperature",                 "medium", 0, 230.0, 280.0, "soft",  "分馏塔中段循环油抽出温度（TI-302）",    0, 0.5,  0,   None,   "liquid",  "builtin"),
    ("recycle_oil_flow",     "循环油回流流量", "t/h",  "number", "process",      "flow_mass_rate",              "medium", 0, 15.0,  32.0,  "soft",  "分馏塔循环油回流至加热炉入口（FI-301），控制循环比",0, 0.2, 0, "recycle_oil","liquid","builtin"),
    ("fractionator_level",   "分馏塔底液位",   "%",    "number", "process",      "level_percent",               "medium", 0, 30.0,  75.0,  "soft",  "主分馏塔塔底液位（LI-301）",            0, 0.5,  0,   None,   "liquid",  "builtin"),
    # ── 原料质量 (raw_material) ──
    ("feedstock_sulfur",     "原料硫含量",     "wt%",  "number", "raw_material", "mass_fraction",               "medium", 0, 0.30,  1.20,  "soft",  "VGO/煤焦油原料中硫元素质量分数（AI-401）",0, 0.01, 0, None, None, "builtin"),
    ("feedstock_ash",        "原料灰分",       "wt%",  "number", "raw_material", "mass_fraction",               "medium", 0, 0.0,   0.20,  "soft",  "原料灰分含量（AI-402），影响产品灰分",  0, 0.005,0,   None,   None,      "builtin"),
    # ── 产品质量 (product) ──
    ("CTE_value",            "热膨胀系数",     "×10⁻⁷/°C","number","product",   "thermal_expansion_coefficient","high",  1, 0.80,  2.50,  "hard",  "针状焦产品热膨胀系数（AI-501），超高功率石墨电极核心指标，越低越好",1, 0.02, 120, "needle_coke","solid","builtin"),
    ("true_density",         "真密度",         "g/cm³","number", "product",      "density",                     "high",  1, 2.08,  2.20,  "soft",  "针状焦真密度（AI-502），表征石墨化度，越高越好",1, 0.003,120, "needle_coke","solid","builtin"),
]

insert_fd = '''
INSERT OR IGNORE INTO field_dictionary
  (field_code, field_name, unit, data_type, field_category, standard_field_type,
   sensitivity_level, masking_required, safe_range_min, safe_range_max,
   constraint_type, description, is_steady_key, precision_abs,
   lag_minutes, fluid, phase_hint, pack_id)
VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
'''
db.executemany(insert_fd, fields)

# ── 2. 位号映射 ────────────────────────────────────────────────────────────────
mappings = [
    ("FI-101", "feed_flow_rate",        1.0, 0.0),
    ("TI-101", "furnace_outlet_temp",   1.0, 0.0),
    ("PI-101", "furnace_pressure_drop", 1.0, 0.0),
    ("TI-201", "coke_drum_top_temp",    1.0, 0.0),
    ("TI-202", "coke_drum_bottom_temp", 1.0, 0.0),
    ("PI-201", "coke_drum_pressure",    1.0, 0.0),
    ("TI-301", "fractionator_top_temp", 1.0, 0.0),
    ("TI-302", "fractionator_mid_temp", 1.0, 0.0),
    ("FI-301", "recycle_oil_flow",      1.0, 0.0),
    ("LI-301", "fractionator_level",    1.0, 0.0),
    ("AI-401", "feedstock_sulfur",      1.0, 0.0),
    ("AI-402", "feedstock_ash",         1.0, 0.0),
    ("AI-501", "CTE_value",             1.0, 0.0),
    ("AI-502", "true_density",          1.0, 0.0),
]

insert_map = '''
INSERT OR REPLACE INTO historian_tag_mappings
  (tag_name, field_code, scale_factor, offset_value, enabled)
VALUES (?,?,?,?,1)
'''
db.executemany(insert_map, mappings)
db.commit()

# ── 验证 ──────────────────────────────────────────────────────────────────────
fd_count = db.execute("SELECT COUNT(*) FROM field_dictionary WHERE pack_id='builtin'").fetchone()[0]
map_count = db.execute("SELECT COUNT(*) FROM historian_tag_mappings").fetchone()[0]

print(f"字段字典写入: {fd_count} 条")
print(f"位号映射写入: {map_count} 条")
print()

rows = db.execute("""
  SELECT m.tag_name, m.field_code, d.field_name, d.unit, d.field_category, d.is_steady_key
  FROM historian_tag_mappings m
  JOIN field_dictionary d ON d.field_code = m.field_code
  ORDER BY d.field_category, m.tag_name
""").fetchall()
print(f"{'位号':<10} {'field_code':<26} {'字段名':<18} {'单位':<12} {'类别':<14} {'稳态键'}")
print("-"*90)
for r in rows:
    print(f"{r[0]:<10} {r[1]:<26} {r[2]:<18} {r[3]:<12} {r[4]:<14} {'✓' if r[5] else ''}")

db.close()
