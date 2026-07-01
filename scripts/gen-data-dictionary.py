# -*- coding: utf-8 -*-
"""Generate a data dictionary (Markdown) by extracting all DDL from
src/main/database.ts, replaying it into throwaway in-memory SQLite DBs,
then introspecting via PRAGMA. Output: 交付文档/数据字典.md

Run: python scripts/gen-data-dictionary.py
"""
import os, re, sqlite3, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TS = os.path.join(ROOT, 'src', 'main', 'database.ts')
OUT = os.path.join(ROOT, '交付文档', '数据字典.md')

# ── 表用途（人话，便于阅读；未列出的留空）────────────────────────────────
PURPOSE = {
    'analysis_tasks': '任务主表，12 状态机；一切分析的中心实体',
    'analysis_tasks_archive': '已归档任务（冷库镜像/软归档）',
    'task_raw_materials': '任务-原料条目',
    'task_raw_material_metric_values': '任务-原料检验指标值',
    'task_device_areas': '任务-装置区域（六层结构之一）',
    'task_process_stages': '任务-工段',
    'task_process_units': '任务-工艺单元',
    'task_process_metric_values': '任务-工艺测点值（含 T-2/T-1/T₀ 四维时序）',
    'task_stage_result_values': '任务-阶段结果值',
    'task_product_result_values': '任务-成品质量值',
    'recommendations': 'AI 建议表（含置信度/拦截原因/物理校验）',
    'execution_feedbacks': '执行反馈（含样本分层 A/B/C 与权重）',
    'constraint_rules': '约束规则（规则引擎双向拦截依据）',
    'rejected_rule_fingerprints': '已驳回规则指纹（去重）',
    'expert_experiences': '专家经验库（Few-Shot 来源）',
    'case_reviews': '案例复盘',
    'desensitization_rules': '脱敏规则（多级匹配）',
    'desensitization_strategy_templates': '脱敏策略模板',
    'strategy_template_activations': '策略模板按任务类型激活映射',
    'task_field_mappings': '脱敏字段映射（仿射参数，供 restore 逆映射）',
    'desens_uuid_map': 'FPE 格式保留加密跨任务持久映射',
    'field_classification': '字段分级矩阵（A/B/C）',
    'field_dictionary': '字段元数据字典（CogniGraph 核心）',
    'industrial_limits': '绝对物理极值（与工艺设计值分离）',
    'field_economics': '字段经济性系数（C 级商业机密，永不出境）',
    'external_call_audits': '外发调用审计',
    'audit_logs': '操作审计日志（哈希链防篡改）',
    'restore_audit_logs': '逐字段恢复审计',
    'decision_snapshots': '分析快照（SHA256 防篡改，可追溯）',
    'outbound_security_audits': '出站安全/审批审计',
    'distillation_corpus': '反哺语料超集（RAG/SFT/DPO/Few-Shot）',
    'ai_inference_lineage': '模型推理血缘',
    'ai_routing_config': '三模式路由配置',
    'local_knowledge_docs': '本地知识库文档（SOP/HAZOP，永不出网）',
    'causal_edges': '贝叶斯因果边（BBN CPT 增量更新）',
    'prompt_templates': '提示词模板',
    'prompt_template_versions': '提示词模板版本',
    'prompt_template_usages': '提示词使用记录（A-B 胜率来源）',
    'model_configs': 'AI 模型 Provider 配置',
    'task_model_results': '多模型调用结果',
    'task_export_logs': 'CDP 离线导出记录',
    'app_update_logs': '离线升级记录',
    'app_settings': '系统设置键值',
    'users': '用户（Argon2id 口令，角色 admin/operator）',
    'cp_graph_nodes': '工艺拓扑图谱节点（CogniGraph 核心）',
    'cp_graph_edges': '工艺拓扑图谱边',
    'cp_graph_node_metrics': '节点-测点绑定（field_code 全局唯一）',
    'cp_graph_area_defs': '图谱区域定义',
    'cp_graph_stage_defs': '图谱工段定义',
    'cp_graph_product_defs': '图谱产品定义',
    'cp_graph_product_metrics': '图谱产品指标定义',
    'equipment_class_defs': '设备类目定义（类属性模板）',
    'cp_cluster_labels': 'K-Means 分群标签',
    'feature_lineage': 'ML 特征血缘',
    'operation_cycles': '操作周期（连续/间歇/焦化等）',
    'cycle_features': '周期轨迹特征',
    'cycle_type_defs': '周期类型枚举（行业包提供）',
    'historian_tag_mappings': '历史数据标签映射',
    'historian_import_batches': '历史数据导入批次',
    'historian_samples': '历史样本（时序）',
    'historian_unmapped_rows': '历史导入未映射行',
    'steady_state_windows': '稳态工况窗口',
    'label_pairings': '多速率时滞配对',
    'golden_batches': '黄金批次（最优历史任务对照）',
    'process_events': '工况事件（装置级/任务级）',
    'task_process_events': '任务-工况事件关联',
    'task_data_quality_flags': '数据质量旗标',
    'quality_lag_configs': '质量滞后配置',
    'ml_prediction_results': 'ML 预测结果缓存',
    'rule_check_logs': '规则校验日志',
    'task_similarity_cache': '任务相似度缓存（CBR）',
    'lab_report_templates': '化验报告（LIMS）解析模板',
    'dimensionless_refs': '无量纲化基准值（金丝雀 ref）',
    'property_correlations': '物性关联式（G6）',
    'pred_bias_state': 'EWMA 化验偏差滚动校正状态',
    'archived_audit_logs': '归档审计日志（archive.db）',
    'archived_context_snapshots': '归档六层上下文快照（archive.db）',
    'raw_material_catalog': '原料目录',
    'raw_material_catalog_metrics': '原料检验字段定义',
    'standard_field_templates': '标准字段模板',
    'raw_material_metric_definitions': '原料指标定义',
}

TYPE_CN = {'INTEGER': '整数', 'REAL': '浮点', 'TEXT': '文本', 'BLOB': '二进制', 'NUMERIC': '数值', '': '—'}

def extract_and_build(ts_src):
    """Return (main_conn, arch_conn) with the effective schema applied."""
    main = sqlite3.connect(':memory:')
    arch = sqlite3.connect(':memory:')
    main.execute('PRAGMA foreign_keys=OFF')
    arch.execute('PRAGMA foreign_keys=OFF')

    def run(target, sql):
        try:
            target.executescript(sql)
        except Exception:
            for stmt in sql.split(';'):
                s = stmt.strip()
                if s:
                    try: target.execute(s)
                    except Exception: pass

    # 1) every `recv.exec(`...`)` template-literal block
    exec_spans = []
    for m in re.finditer(r'(\w+)\.exec\(\s*`([^`]*)`', ts_src, re.DOTALL):
        recv, sql = m.group(1), m.group(2)
        exec_spans.append((m.start(2), m.end(2)))
        run(arch if recv == 'archiveDb' else main, sql)

    def in_exec(pos):
        return any(a <= pos < b for a, b in exec_spans)

    # 2) backtick-quoted migration entries (CREATE TABLE / ALTER ...) NOT inside an exec() → MAIN
    for m in re.finditer(r'`([^`]*)`', ts_src, re.DOTALL):
        if in_exec(m.start(1)):
            continue
        s = m.group(1).strip()
        if re.match(r'^(ALTER TABLE|CREATE TABLE|CREATE INDEX|CREATE UNIQUE INDEX|DROP)', s, re.IGNORECASE):
            run(main, s)

    # 3) single/double-quoted migration statements → MAIN (idempotent, ignore errors)
    for a, b in re.findall(r"'((?:[^'\\]|\\.)*)'|\"((?:[^\"\\]|\\.)*)\"", ts_src):
        s = (a if a else b).replace("\\'", "'").replace('\\"', '"').strip()
        if re.match(r'^(ALTER TABLE|CREATE TABLE|CREATE INDEX|CREATE UNIQUE INDEX|DROP)', s, re.IGNORECASE):
            try: main.execute(s)
            except Exception: pass
    return main, arch

def tables_of(conn):
    rows = conn.execute(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
    ).fetchall()
    return [r[0] for r in rows]

def md_escape(x):
    return str(x).replace('|', r'\|') if x is not None else ''

def dump(conn, title, anchor_prefix, lines):
    tbls = tables_of(conn)
    lines.append(f'## {title}（共 {len(tbls)} 张表）\n')
    # summary
    lines.append('| 表名 | 用途 | 列数 |')
    lines.append('|------|------|------|')
    meta = {}
    for t in tbls:
        cols = conn.execute(f'PRAGMA table_info("{t}")').fetchall()
        meta[t] = cols
        lines.append(f'| `{t}` | {PURPOSE.get(t,"")} | {len(cols)} |')
    lines.append('')
    # per-table detail
    for t in tbls:
        cols = meta[t]
        lines.append(f'### `{t}`')
        if PURPOSE.get(t):
            lines.append(f'> {PURPOSE[t]}')
        lines.append('')
        lines.append('| 列 | 类型 | 非空 | 主键 | 默认值 |')
        lines.append('|----|------|------|------|--------|')
        for cid, name, ctype, notnull, dflt, pk in cols:
            ct = ctype.upper() if ctype else ''
            tcn = TYPE_CN.get(ct, ct or '—')
            lines.append(f'| `{md_escape(name)}` | {md_escape(ct) or "—"}{("·"+tcn) if ct else ""} | '
                         f'{"✔" if notnull else ""} | {"🔑" if pk else ""} | {md_escape(dflt) or ""} |')
        # foreign keys
        fks = conn.execute(f'PRAGMA foreign_key_list("{t}")').fetchall()
        if fks:
            lines.append('\n**外键**：')
            for fk in fks:
                # id, seq, table, from, to, on_update, on_delete, match
                lines.append(f'- `{md_escape(fk[3])}` → `{md_escape(fk[2])}.{md_escape(fk[4])}`'
                             f'（删除时 {fk[6]}）')
        # indexes
        idxs = conn.execute(f'PRAGMA index_list("{t}")').fetchall()
        real = [ix for ix in idxs if not str(ix[1]).startswith('sqlite_autoindex')]
        if real:
            lines.append('\n**索引**：')
            for ix in real:
                cols_in = conn.execute(f'PRAGMA index_info("{ix[1]}")').fetchall()
                cn = ', '.join(c[2] for c in cols_in)
                uniq = '唯一 ' if ix[2] else ''
                lines.append(f'- {uniq}`{md_escape(ix[1])}`（{md_escape(cn)}）')
        lines.append('')

def main():
    src = open(TS, encoding='utf-8').read()
    mainc, archc = extract_and_build(src)
    lines = []
    lines.append('# 工智策 · 数据字典（Data Dictionary）\n')
    lines.append('> 自动生成自 `src/main/database.ts`（建表 DDL + 迁移）：抽取全部 DDL → 重放进 SQLite → `PRAGMA` 反查。')
    lines.append('> 与代码 schema 严格一致。数据库：SQLite（better-sqlite3，WAL）。\n')
    nmain = len(tables_of(mainc)); narch = len(tables_of(archc))
    lines.append(f'**总览**：主库 `chemical-decision.db` {nmain} 张表 · 冷库 `archive.db` {narch} 张表。\n')
    lines.append('图例：✔=非空 NOT NULL · 🔑=主键 PRIMARY KEY。\n')
    lines.append('---\n')
    dump(mainc, '主库 chemical-decision.db', 'main', lines)
    lines.append('---\n')
    dump(archc, '冷库 archive.db', 'arch', lines)
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    open(OUT, 'w', encoding='utf-8').write('\n'.join(lines))
    print('saved:', OUT)
    print('main tables:', nmain, '| archive tables:', narch)

if __name__ == '__main__':
    main()
