"""
生成工智策技术报告 Word 文档
运行: python generate_reports.py
输出: 数据脱敏方法报告.docx  /  预测与反推推理方法报告.docx
"""

from docx import Document
from docx.shared import Pt, RGBColor, Inches, Cm
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.oxml.ns import qn
from docx.oxml import OxmlElement
import copy

# ──────────────────────────────────────────────────────────────
# 样式工具
# ──────────────────────────────────────────────────────────────

BLUE_DARK  = RGBColor(0x1A, 0x3A, 0x5C)   # 深蓝，标题
BLUE_MID   = RGBColor(0x1F, 0x6B, 0xAE)   # 中蓝，一级节标题
BLUE_LIGHT = RGBColor(0x2E, 0x86, 0xC1)   # 浅蓝，二级节标题
GRAY_DARK  = RGBColor(0x33, 0x33, 0x33)   # 正文
GRAY_MID   = RGBColor(0x55, 0x55, 0x55)   # 次要正文
GREEN      = RGBColor(0x1E, 0x8B, 0x4C)   # 强调（成功/安全）
RED        = RGBColor(0xC0, 0x39, 0x2B)   # 强调（风险）
GOLD       = RGBColor(0xD4, 0xAC, 0x0D)   # 强调（中等）
TABLE_HDR  = RGBColor(0x1A, 0x3A, 0x5C)   # 表头背景
TABLE_ALT  = RGBColor(0xEB, 0xF5, 0xFF)   # 斑马行背景


def set_cell_bg(cell, rgb: RGBColor):
    """设置单元格背景色"""
    tc = cell._tc
    tcPr = tc.get_or_add_tcPr()
    shd = OxmlElement('w:shd')
    hex_color = str(rgb)  # RGBColor.__str__ 返回 'RRGGBB' 十六进制
    shd.set(qn('w:val'), 'clear')
    shd.set(qn('w:color'), 'auto')
    shd.set(qn('w:fill'), hex_color)
    tcPr.append(shd)


def set_cell_border(cell, **kwargs):
    """设置单元格边框（top/bottom/left/right）"""
    tc = cell._tc
    tcPr = tc.get_or_add_tcPr()
    tcBorders = OxmlElement('w:tcBorders')
    for side in ('top', 'left', 'bottom', 'right', 'insideH', 'insideV'):
        border = OxmlElement(f'w:{side}')
        border.set(qn('w:val'), kwargs.get(side, 'single'))
        border.set(qn('w:sz'), '4')
        border.set(qn('w:space'), '0')
        border.set(qn('w:color'), kwargs.get('color', 'AAAAAA'))
        tcBorders.append(border)
    tcPr.append(tcBorders)


def add_title(doc, text, color=BLUE_DARK):
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    run = p.add_run(text)
    run.font.size = Pt(22)
    run.font.bold = True
    run.font.color.rgb = color
    run.font.name = '微软雅黑'
    p.paragraph_format.space_before = Pt(6)
    p.paragraph_format.space_after = Pt(18)
    return p


def add_subtitle(doc, text):
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    run = p.add_run(text)
    run.font.size = Pt(11)
    run.font.color.rgb = GRAY_MID
    run.font.name = '微软雅黑'
    p.paragraph_format.space_after = Pt(24)
    return p


def add_h1(doc, text):
    p = doc.add_paragraph()
    run = p.add_run(text)
    run.font.size = Pt(14)
    run.font.bold = True
    run.font.color.rgb = BLUE_MID
    run.font.name = '微软雅黑'
    p.paragraph_format.space_before = Pt(14)
    p.paragraph_format.space_after = Pt(6)
    # 下边框
    pPr = p._p.get_or_add_pPr()
    pBdr = OxmlElement('w:pBdr')
    bottom = OxmlElement('w:bottom')
    bottom.set(qn('w:val'), 'single')
    bottom.set(qn('w:sz'), '6')
    bottom.set(qn('w:space'), '1')
    bottom.set(qn('w:color'), '1F6BAE')
    pBdr.append(bottom)
    pPr.append(pBdr)
    return p


def add_h2(doc, text):
    p = doc.add_paragraph()
    run = p.add_run(text)
    run.font.size = Pt(12)
    run.font.bold = True
    run.font.color.rgb = BLUE_LIGHT
    run.font.name = '微软雅黑'
    p.paragraph_format.space_before = Pt(10)
    p.paragraph_format.space_after = Pt(4)
    return p


def add_h3(doc, text):
    p = doc.add_paragraph()
    run = p.add_run(text)
    run.font.size = Pt(11)
    run.font.bold = True
    run.font.color.rgb = GRAY_DARK
    run.font.name = '微软雅黑'
    p.paragraph_format.space_before = Pt(8)
    p.paragraph_format.space_after = Pt(2)
    return p


def add_body(doc, text, indent=False, color=None):
    p = doc.add_paragraph()
    run = p.add_run(text)
    run.font.size = Pt(10.5)
    run.font.name = '微软雅黑'
    run.font.color.rgb = color or GRAY_DARK
    if indent:
        p.paragraph_format.left_indent = Cm(0.8)
    p.paragraph_format.space_after = Pt(3)
    return p


def add_bullet(doc, text, level=0, bold_prefix=None):
    p = doc.add_paragraph(style='List Bullet')
    p.paragraph_format.left_indent = Cm(0.5 + level * 0.6)
    p.paragraph_format.space_after = Pt(2)
    if bold_prefix:
        rb = p.add_run(bold_prefix)
        rb.font.bold = True
        rb.font.size = Pt(10.5)
        rb.font.name = '微软雅黑'
        rb.font.color.rgb = BLUE_LIGHT
    r = p.add_run(text)
    r.font.size = Pt(10.5)
    r.font.name = '微软雅黑'
    r.font.color.rgb = GRAY_DARK
    return p


def add_code(doc, text):
    """代码块：灰色背景，等宽字体"""
    p = doc.add_paragraph()
    p.paragraph_format.left_indent = Cm(0.5)
    p.paragraph_format.right_indent = Cm(0.5)
    p.paragraph_format.space_before = Pt(4)
    p.paragraph_format.space_after = Pt(4)
    run = p.add_run(text)
    run.font.name = 'Courier New'
    run.font.size = Pt(9)
    run.font.color.rgb = RGBColor(0x2C, 0x3E, 0x50)
    # 段落底纹
    pPr = p._p.get_or_add_pPr()
    shd = OxmlElement('w:shd')
    shd.set(qn('w:val'), 'clear')
    shd.set(qn('w:color'), 'auto')
    shd.set(qn('w:fill'), 'EEF2F7')
    pPr.append(shd)
    return p


def add_note(doc, text, color_hex='F0F7FF', border_color='2E86C1'):
    """信息框：浅色背景 + 左侧边框"""
    p = doc.add_paragraph()
    p.paragraph_format.left_indent = Cm(0.3)
    p.paragraph_format.space_before = Pt(4)
    p.paragraph_format.space_after = Pt(8)
    run = p.add_run(text)
    run.font.size = Pt(10)
    run.font.name = '微软雅黑'
    run.font.color.rgb = GRAY_DARK
    pPr = p._p.get_or_add_pPr()
    shd = OxmlElement('w:shd')
    shd.set(qn('w:val'), 'clear')
    shd.set(qn('w:color'), 'auto')
    shd.set(qn('w:fill'), color_hex)
    pPr.append(shd)
    pBdr = OxmlElement('w:pBdr')
    left = OxmlElement('w:left')
    left.set(qn('w:val'), 'single')
    left.set(qn('w:sz'), '18')
    left.set(qn('w:space'), '4')
    left.set(qn('w:color'), border_color)
    pBdr.append(left)
    pPr.append(pBdr)
    return p


def make_table(doc, headers, rows, col_widths=None):
    """创建样式化表格"""
    table = doc.add_table(rows=1 + len(rows), cols=len(headers))
    table.alignment = WD_TABLE_ALIGNMENT.LEFT
    table.style = 'Table Grid'

    # 表头
    hdr_row = table.rows[0]
    for i, h in enumerate(headers):
        cell = hdr_row.cells[i]
        set_cell_bg(cell, TABLE_HDR)
        p = cell.paragraphs[0]
        run = p.add_run(h)
        run.font.bold = True
        run.font.color.rgb = RGBColor(0xFF, 0xFF, 0xFF)
        run.font.size = Pt(10)
        run.font.name = '微软雅黑'
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER

    # 数据行
    for ri, row_data in enumerate(rows):
        row = table.rows[ri + 1]
        if ri % 2 == 1:
            for cell in row.cells:
                set_cell_bg(cell, TABLE_ALT)
        for ci, val in enumerate(row_data):
            cell = row.cells[ci]
            p = cell.paragraphs[0]
            if isinstance(val, tuple):
                text, bold, color = val[0], val[1] if len(val) > 1 else False, val[2] if len(val) > 2 else GRAY_DARK
            else:
                text, bold, color = str(val), False, GRAY_DARK
            run = p.add_run(text)
            run.font.size = Pt(10)
            run.font.name = '微软雅黑'
            run.font.bold = bold
            run.font.color.rgb = color

    # 列宽
    if col_widths:
        for i, w in enumerate(col_widths):
            for row in table.rows:
                row.cells[i].width = Cm(w)

    doc.add_paragraph().paragraph_format.space_after = Pt(6)
    return table


def set_doc_margins(doc, top=2.0, bottom=2.0, left=2.5, right=2.5):
    section = doc.sections[0]
    section.top_margin    = Cm(top)
    section.bottom_margin = Cm(bottom)
    section.left_margin   = Cm(left)
    section.right_margin  = Cm(right)


def add_page_break(doc):
    doc.add_page_break()


# ──────────────────────────────────────────────────────────────
# 报告一：数据脱敏方法
# ──────────────────────────────────────────────────────────────

def build_desensitization_report():
    doc = Document()
    set_doc_margins(doc)

    # ── 封面 ──
    doc.add_paragraph().paragraph_format.space_after = Pt(30)
    add_title(doc, '工智策·化工工艺智能决策系统')
    add_title(doc, '数据脱敏方法技术报告', color=BLUE_MID)
    add_subtitle(doc, '版本：v2.0  |  分类：内部技术文档  |  日期：2026-05-20')
    doc.add_paragraph()

    add_note(doc,
        '本报告描述系统在将生产数据发送至外部大模型前所采用的全套数据脱敏机制，'
        '涵盖四级变换策略、差分隐私噪声、文本词典替换及隐私度量方法。'
        '所有变换均可逆，系统在获得大模型响应后自动执行逆向还原。')

    add_page_break(doc)

    # ── 1. 总体架构 ──
    add_h1(doc, '1. 总体架构')
    add_body(doc,
        '系统包含两套脱敏服务，分工明确：')

    make_table(doc,
        ['服务名称', '源文件', '用途'],
        [
            ('DesensitizationPipeline',
             'desensitization-pipeline.ts',
             '主流程：对发送至大模型的六层上下文包做四级可逆脱敏'),
            ('DesensitizationService',
             'desensitization-service.ts',
             '辅助：基于用户在审计中心配置的规则进行字段级脱敏预览'),
        ],
        col_widths=[4.5, 5.5, 7.5])

    add_body(doc,
        '分析报告的核心调用链路为 DesensitizationPipeline，下文以此为主。')

    add_body(doc, '脱敏处理的输入为 TaskContextPackage（六层数据包），输出为同结构的脱敏包'
        '，同时在数据库 task_field_mappings 表中写入每个字段的映射记录（含加密的原始值），'
        '供后续逆向还原使用。')

    # ── 2. 四级脱敏策略 ──
    add_h1(doc, '2. 四级脱敏策略')
    add_body(doc, '系统定义四种策略类型，不同数据层按敏感度选用不同策略：')

    # P0
    add_h2(doc, '2.1  P0_BLOCK — 完全屏蔽')
    add_bullet(doc, 'Layer 3 工艺参数中 is_external_send = false 的字段', bold_prefix='适用范围：')
    add_bullet(doc, '不允许外发的工况事件描述')
    add_body(doc,
        '将 actual_value / setpoint_value / average_value / max_value / min_value '
        '及事件 desc 字段全部替换为字符串"[已屏蔽-核心机密]"。', indent=True)
    add_note(doc,
        '⚠  P0_BLOCK 不可逆：原始值不存储，映射记录中 original_value 为空字符串。'
        '大模型在系统提示中被告知忽略该字段数值，仅参考工艺角色说明。',
        color_hex='FFF3E0', border_color='E67E22')

    # P1
    add_h2(doc, '2.2  P1_DEVIATION — 偏差率编码')
    add_bullet(doc, 'Layer 4 中间体质量（stage_result）', bold_prefix='适用范围：')
    add_bullet(doc, 'Layer 5 成品质量（product_quality）')
    add_body(doc, '变换公式：', indent=True)
    add_code(doc,
        'deviation_rate = (actual_value - target_value) / target_value\n'
        '输出格式 →  "较目标偏高1.5%"  或  "较目标偏低3.2%"')
    add_body(doc,
        '目标值本身从不出现在发送给大模型的上下文中，大模型只能看到相对偏差关系。'
        '大模型在分析和给出建议时，也被要求以偏差率表述（如：建议控制在目标值的 -2%～+1% 范围）。', indent=True)
    add_body(doc, '逆向还原：', indent=True)
    add_code(doc,
        'actual_restored = target_value × (1 + deviation_rate)\n'
        '# target_value 存储于 strategy_params_json → "target_value" 字段')

    # P2
    add_h2(doc, '2.3  P2_AFFINE — 仿射线性变换 + 差分隐私噪声')
    add_bullet(doc, 'Layer 2 原料指标（所有数值型字段）', bold_prefix='适用范围：')
    add_bullet(doc, 'Layer 3 中 is_external_send = true 的工艺参数（温度/压力/流量等）')
    add_body(doc, '这是最核心的数值脱敏策略，由三个子机制叠加组成：', indent=True)

    add_h3(doc, '① 基础仿射变换')
    add_code(doc,
        'y = a × x + b + ε\n\n'
        '# 历史数据充足（count ≥ 10，std > 0）时：\n'
        'a = 1 / (3σ)      → 典型操作范围映射到 [-1, 1] 区间\n'
        'b = -μ / (3σ)\n\n'
        '# 历史数据不足时（极差归一化）：\n'
        'a = 1 / (max - min)\n'
        'b = -min / (max - min)')
    add_body(doc,
        'a 和 b 的推导依赖从数据库读取的历史参数统计（mean/std/min/max），'
        '参数本身与字段物理含义无关，仅保证数值相对大小关系不变。', indent=True)

    add_h3(doc, '② 任务级随机盐（Task-level Affine Salt）')
    add_code(doc,
        'a_final = a × scale          # scale  ∈ [0.70, 1.30]\n'
        'b_final = b × scale + offset # offset ∈ [-0.15, +0.15]')
    add_body(doc,
        '每个任务在当前进程内生成一次唯一的 (scale, offset) 随机对，'
        '使相同字段在不同任务中产生完全不同的仿射参数。'
        '即使攻击者获取了多个任务的脱敏数据，也无法通过统计手段还原指纹。'
        'Salt 仅在内存中存在，但 salted (a, b) 会写入 strategy_params_json 供还原使用。', indent=True)

    add_h3(doc, '③ Laplace 差分隐私噪声（ε = 0.5）')
    add_code(doc,
        '# 全局敏感性 sensitivity = 2σ（历史标准差的两倍）\n'
        'b_laplace = sensitivity / ε_budget        # ε_budget = 0.5\n\n'
        '# Inverse-CDF 精确采样 Laplace(0, b_laplace)\n'
        'u = random()                              # u ∈ (0, 1)\n'
        'ε = -b_laplace × sign(u - 0.5) × ln(1 - 2|u - 0.5|)')
    add_body(doc,
        '差分隐私（Differential Privacy）保证：任意单条记录的加入或删除对输出分布的影响不超过 e^ε 倍。'
        'ε = 0.5 为强隐私预算，噪声量级约为 4σ（对于典型化工参数，绝对噪声在物理量程的数个百分点）。', indent=True)

    add_body(doc, '逆向还原：', indent=True)
    add_code(doc,
        'x_restored = (y - ε - b_final) / a_final\n'
        '# 所有参数 (a_final, b_final, ε) 均存入 strategy_params_json')

    # P3
    add_h2(doc, '2.4  P3_ALIAS — 文本代号替换')
    add_bullet(doc, 'Layer 3 设备工况文本（process_state 字符串）', bold_prefix='适用范围：')
    add_bullet(doc, '允许外发的工况事件描述（desc 字段）')
    add_body(doc, '文本脱敏分四个步骤顺序执行：', indent=True)

    add_h3(doc, 'Step 1 — 多格式设备位号替换（统一→ Unit-X）')
    make_table(doc,
        ['格式', '示例', '正则模式'],
        [
            ('格式 A  单字母+数字', 'R101  V302  T401', r'[A-Z]\d{2,4}[A-Z]?'),
            ('格式 B  单字母-数字', 'R-101  E-201A  T-2403B', r'[A-Z]-\d{1,4}[A-Z]?'),
            ('格式 C  字母+数字-数字', 'V12-3', r'[A-Z]+\d+-\d+'),
            ('格式 D  多字母前缀', 'HEX-101  PMP-203', r'[A-Z]{2,4}-?\d{1,4}[A-Z]?'),
        ],
        col_widths=[3.5, 4.5, 6.5])

    add_h3(doc, 'Step 2 — 数值+单位脱敏')
    add_body(doc, '形如 "380℃  1.2MPa  200kg/h" 的操作数值替换为 "[数值]单位"，避免泄露具体操作参数。', indent=True)
    add_body(doc, '覆盖单位：℃  °C  MPa  kPa  bar  kg/h  t/h  m³/h  L/min  rpm  %', indent=True)

    add_h3(doc, 'Step 3 — 内置化工行业词典（14 条规则）')
    make_table(doc,
        ['类别', '典型词汇', '替换为'],
        [
            ('催化剂型号', 'HZSM-5  SAPO-11  MCM-22  Beta分子筛', '[催化剂X] / [分子筛X]'),
            ('工艺技术名', '加氢裂化  催化裂化  延迟焦化  减压蒸馏', '[工艺单元]'),
            ('技术提供商', 'UOP  Axens  Haldor Topsoe  Shell Global', '[技术提供商]'),
            ('原料来源', '大庆原油  沙特重油  伊朗轻油  科威特原油', '[原料X]'),
            ('操作参数组合', '氢油比+数值  空速+数值', '氢油比[数值]  空速[数值]'),
            ('设备序列号', 'AB1234  XY5678A', '[设备X]'),
        ],
        col_widths=[3.5, 6.0, 4.5])

    add_h3(doc, 'Step 4 — 用户自定义词典')
    add_body(doc,
        '从系统设置（key: desensitization_sensitive_terms）加载 JSON 数组，'
        '格式为 [{"pattern": "正则表达式", "replacement": "替换文本"}, ...]。'
        '无效正则表达式条目会被静默跳过，不影响其他条目执行。', indent=True)

    # ── 3. 原始值保护 ──
    add_h1(doc, '3. 原始值存储保护')
    add_body(doc,
        '脱敏映射记录写入数据库前，original_value 字段经 Electron safeStorage 加密（底层使用 '
        'Windows DPAPI，AES-256-GCM），格式为：')
    add_code(doc, 'se:<Base64(DPAPI_AES256GCM_encrypted_bytes)>')
    add_body(doc,
        '解密只能在与加密时相同的 Windows 用户会话下完成。即使数据库文件被直接复制到其他机器，'
        '原始值也无法被还原。审计界面展示时调用 decryptFieldValue() 实时解密，不落地明文。')

    # ── 4. k-匿名性 ──
    add_h1(doc, '4. k-匿名性度量')
    add_body(doc,
        '系统提供 computeKAnonymity(taskId) 方法，对当前任务的脱敏映射表进行隐私风险评估：')
    add_code(doc,
        '# 按 "strategy_type:desensitized_value" 分组，统计每组记录数\n'
        'k = min_group_size\n'
        'vulnerable_fields = 所有组内记录数 == 1 的字段列表')

    make_table(doc,
        ['k 值范围', '隐私等级', '说明'],
        [
            (('k ≥ 5', False, GREEN), ('高隐私', True, GREEN),
             '每个脱敏值至少对应 5 个不同字段，组合攻击成本高'),
            (('2 ≤ k < 5', False, GOLD), ('中等隐私', True, GOLD),
             '可接受，但存在一定的关联攻击风险'),
            (('k = 1', False, RED), ('⚠ 低隐私', True, RED),
             '存在唯一可识别字段（脱敏值唯一），vulnerable_fields 中列出'),
        ],
        col_widths=[3.5, 3.5, 10.5])

    add_body(doc, '系统建议 k ≥ 5，该指标可在审计中心 → 隐私度量 Tab 页中查询。')

    # ── 5. 数据层汇总 ──
    add_h1(doc, '5. 各数据层处理汇总')

    make_table(doc,
        ['数据层', '包含内容', '策略', '是否可逆'],
        [
            ('Layer 2', '原料指标数值', 'P2_AFFINE', '✓ 可逆'),
            ('Layer 3（非外发）', '受保护工艺参数数值', 'P0_BLOCK', '✗ 不可逆'),
            ('Layer 3（外发）', '允许外发的工艺参数数值', 'P2_AFFINE', '✓ 可逆'),
            ('Layer 3（文本）', '设备工况描述文本', 'P3_ALIAS', '✓ 可逆（别名查表）'),
            ('Layer 4', '中间体质量当前值', 'P1_DEVIATION', '✓ 可逆'),
            ('Layer 5', '成品质量当前值', 'P1_DEVIATION', '✓ 可逆'),
            ('Events（非外发）', '受保护工况事件描述', 'P0_BLOCK', '✗ 不可逆'),
            ('Events（外发）', '允许外发的事件描述', 'P3_ALIAS（设备位号）', '✓ 可逆'),
        ],
        col_widths=[4.0, 5.0, 4.5, 2.5])

    doc.save('desensitization_report.docx')
    print('[OK] desensitization_report.docx generated')


# ──────────────────────────────────────────────────────────────
# 报告二：预测与反推推理方法
# ──────────────────────────────────────────────────────────────

def build_prediction_report():
    doc = Document()
    set_doc_margins(doc)

    # 封面
    doc.add_paragraph().paragraph_format.space_after = Pt(30)
    add_title(doc, '工智策·化工工艺智能决策系统')
    add_title(doc, 'ML 预测与反推推理方法技术报告', color=BLUE_MID)
    add_subtitle(doc, '版本：v2.0  |  分类：内部技术文档  |  日期：2026-05-20')
    doc.add_paragraph()

    add_note(doc,
        '本报告描述系统 ML 服务（Python 3，端口 8765）中实现的六层正向预测机制，'
        '以及基于全局优化的原料反推推理（ReverseInferenceEngine）方法。'
        '所有计算在本地进行，不依赖任何云端推理服务。')

    add_page_break(doc)

    # ── 第一部分：正向预测 ──
    add_h1(doc, '第一部分  正向预测流程')
    add_body(doc,
        '正向预测的目标是：给定当前任务的原料指标和工艺参数（六层上下文包），'
        '预测各产品质量指标的期望值及置信区间。系统采用六层叠加机制：')

    # 层 1：XGBoost
    add_h2(doc, '第一层  XGBoost 多目标回归（主预测器）')
    add_body(doc,
        '每个预测目标（成品质量指标列）独立训练一棵 XGBoost 梯度提升回归树，共用如下超参数：')
    add_code(doc,
        'objective:           reg:squarederror\n'
        'max_depth:           4\n'
        'eta (学习率):         0.1\n'
        'subsample:           0.8\n'
        'colsample_bytree:    0.8\n'
        'min_child_weight:    3\n'
        'num_boost_round:     200（全量最终模型）\n'
        'early_stopping:      20 轮（K-Fold 评估轮次）')

    add_h3(doc, '特征向量构建')
    add_body(doc,
        '从六层上下文中提取原料指标（Layer 2）和工艺动态参数（Layer 3）两类字段，'
        '按训练时确定的列顺序组装为定长向量：', indent=True)
    add_code(doc,
        '原料特征来源：context.raw_material 字典\n'
        '工艺特征来源：context.layer3_process_dynamic → stages → units → metrics[field_code: actual_value]\n'
        '缺失值处理：填充训练集该列中位数（feature_medians，训练后持久化）\n'
        '归一化：StandardScaler（mean/std 由训练集计算，保存至 model_meta.json）')

    add_h3(doc, '公式回退')
    add_body(doc,
        '若模型尚未训练（无 .pkl 文件），系统回退到基于阈值规则的公式估算，'
        '预测结果标注 source: "formula"，前端展示"公式推算"标签。', indent=True)

    # 层 2：K-Fold
    add_h2(doc, '第二层  K-Fold 交叉验证（模型质量评估）')
    add_body(doc,
        '训练时对每个目标执行 K-Fold CV，评估泛化性能：')
    add_code(doc,
        'n_folds = min(5, max(2, n_valid_samples // 3))\n\n'
        '# 样本 ≥ 10 时使用 KFold（random_state=42 确保可复现）\n'
        '# 样本不足时回退到 80/20 固定切分\n\n'
        '# 每折输出：\n'
        'cv_mae_mean ± cv_mae_std\n'
        'cv_r2_mean  ± cv_r2_std')

    add_body(doc, 'R² 评级规则（前端色彩显示）：', indent=False)
    make_table(doc,
        ['R² 值', '评级', '前端颜色'],
        [
            (('R² ≥ 0.90', False, GREEN),  ('优秀', True, GREEN),  ('绿色', False, GREEN)),
            (('0.70 ≤ R² < 0.90', False, GOLD), ('良好', True, GOLD), ('黄色', False, GOLD)),
            (('R² < 0.70', False, RED),   ('较差', True, RED),   ('红色', False, RED)),
        ],
        col_widths=[5.0, 4.0, 4.5])

    # 层 3：分位数
    add_h2(doc, '第三层  分位数回归（预测区间 q10 / q90）')
    add_body(doc,
        '使用 XGBoost 的 reg:quantileerror 目标函数，对每个预测目标额外训练两棵分位数树：')
    add_code(doc,
        '# q10 模型\n'
        'q_params = {**base_params, "objective": "reg:quantileerror", "quantile_alpha": 0.10}\n'
        'q10_booster = xgb.train(q_params, dtrain, num_boost_round=200)\n\n'
        '# q90 模型（同上，quantile_alpha=0.90）')
    add_body(doc,
        'q10 和 q90 构成 80% 预测区间，反映模型对不同样本预测分布的宽度。'
        '两个分位数模型与主模型独立训练，不影响点预测精度。', indent=True)
    add_note(doc, 'q10/q90 区间描述的是模型预测的不确定性范围，'
        '而 Conformal 区间（第四层）描述的是统计覆盖率保证的误差范围，二者含义不同，前端同时展示。')

    # 层 4：Conformal
    add_h2(doc, '第四层  Conformal 预测区间（90% 覆盖率保证）')
    add_body(doc, '分为校准和推理两阶段：')

    add_h3(doc, '校准阶段（训练后执行）')
    add_code(doc,
        '# 取训练集最后 20% 样本（至少 3 条）作为校准集\n'
        'cal_n = max(3, int(n_valid * 0.2))\n'
        'p_cal = booster.predict(X_cal)                 # 主模型预测\n'
        'residuals = sorted([|y_true[j] - p_cal[j]| for j in range(cal_n)])\n'
        '# calibration_residuals 持久化至 model_meta.json')

    add_h3(doc, '推理阶段（每次预测执行）')
    add_code(doc,
        'n_cal = len(calibration_residuals)\n'
        'idx   = min(ceil((n_cal + 1) × 0.9), n_cal) - 1   # 90% 分位数索引\n'
        'margin = calibration_residuals[idx]\n'
        'conf_lo = pred - margin\n'
        'conf_hi = pred + margin')

    add_note(doc,
        '理论保证：在数据可交换假设下，Conformal 区间覆盖率 ≥ 1 - α（此处 α = 0.1，即 ≥ 90%），'
        '与底层模型结构无关，适用于任何回归器。',
        color_hex='E8F8F5', border_color='1E8B4C')

    # 层 5：PSI
    add_h2(doc, '第五层  PSI / Z-score 数据漂移检测')
    add_body(doc,
        '训练后记录每个特征在标准化后的参考分布（mean、std 及 10/25/50/75/90 百分位）。'
        '每次预测时计算当前特征与训练分布的 Z-score 距离：')
    add_code(doc,
        'z = |x_current_scaled - ref_mean| / ref_std\n\n'
        '判定规则：\n'
        '  z ≤ 2.0  →  low    （稳定，无需警告）\n'
        '  2.0 < z ≤ 3.0  →  medium  （中漂移，注意关注）\n'
        '  z > 3.0  →  high   （高漂移，模型可靠性下降）\n\n'
        'overall_drift = max_z 对应的等级')
    add_body(doc,
        '漂移信息以 psi_info 字段嵌入预测结果 JSON，前端预测查询卡片中展示带颜色的漂移状态横幅及高漂移字段列表。')

    # 层 6：SHAP
    add_h2(doc, '第六层  TreeSHAP 特征归因')
    add_body(doc,
        '使用 shap.TreeExplainer 对每次预测进行特征贡献分解：')
    add_code(doc,
        'explainer = shap.TreeExplainer(booster)\n'
        'sv = explainer.shap_values(X_scaled)   # shape: (1, n_features)\n\n'
        '# 按 |contribution| 降序，输出 Top-5 特征\n'
        'top_features = sorted(enumerate(sv[0]), key=lambda x: abs(x[1]), reverse=True)[:5]')
    add_body(doc,
        'SHAP 值表示各特征对当前预测相对于基准值（expected_value）的贡献量，'
        '正值表示推高，负值表示压低。TreeSHAP 是精确算法，复杂度 O(TLD²)，不依赖采样近似。', indent=True)
    add_note(doc,
        'SHAP 计算失败（如 shap 未安装）时，系统以预测值本身作为 shap_value 的占位数据回退，'
        '不阻断主预测流程。')

    add_page_break(doc)

    # ── 第二部分：反推推理 ──
    add_h1(doc, '第二部分  反推推理（ReverseInferenceEngine）')

    add_h2(doc, '2.1  目标与适用场景')
    add_body(doc,
        '给定期望的产品质量目标值（如真密度 2.08、微强度 95），'
        '反推出应该采用哪种原料配方和工艺参数组合，从而在当前已训练的 XGBoost 模型下'
        '最大可能地达到这些质量目标。')
    add_body(doc,
        '适用场景：配方开发、原料替代方案评估、工艺参数优化建议。')

    add_h2(doc, '2.2  问题数学建模')
    add_body(doc, '这是一个约束优化问题：')
    add_code(doc,
        '决策变量：x ∈ ℝⁿ   （n = 特征数量，原料指标 + 工艺参数）\n\n'
        '目标函数（MAE 归一化加权最小二乘）：\n'
        '  minimize  L(x) = Σ_t [ (f_t(x) - target_t) / MAE_t ]²\n\n'
        '  f_t(x)   = 第 t 个目标的 XGBoost 预测函数\n'
        '  target_t = 用户给定的期望质量值\n'
        '  MAE_t    = 训练时交叉验证的 MAE（用于量纲归一化）\n\n'
        '约束（边界）：lb_i ≤ x_i ≤ ub_i')

    add_body(doc,
        '边界 (lb, ub) 的推导优先级：', indent=True)
    add_bullet(doc, '用户通过 feature_bounds 显式指定 → 直接使用',         level=0)
    add_bullet(doc, '字段在 fixed_features 中 → 固定为指定值（零宽度边界）', level=0)
    add_bullet(doc, '默认：从 StandardScaler 参数逆推 ±3σ 范围（即历史可信物理范围）',  level=0)

    add_h2(doc, '2.3  主方法：Differential Evolution（差分进化，全局优化）')
    add_body(doc, '差分进化是一种进化式全局随机优化算法，无需梯度，适合目标函数不连续（决策树预测）的情形。')
    add_code(doc,
        'scipy.optimize.differential_evolution(\n'
        '    objective,\n'
        '    bounds,\n'
        '    maxiter      = 500,          # 最大代数\n'
        '    tol          = 1e-7,         # 收敛容差\n'
        '    seed         = 42,           # 可复现\n'
        '    popsize      = 12,           # 种群大小倍数（实际 = 12 × n_features）\n'
        '    mutation     = (0.5, 1.0),   # 缩放因子 F 随机范围\n'
        '    recombination= 0.7,          # 交叉概率 CR\n'
        '    workers      = 1,\n'
        ')')
    make_table(doc,
        ['参数', '含义', '典型效果'],
        [
            ('popsize = 12', '种群规模 = 12 × n_features，搜索多样性', '特征数 13 → 种群 156 个候选解'),
            ('mutation (0.5, 1.0)', '变异缩放因子 F 随机采样，平衡探索/利用', '越大探索能力越强'),
            ('recombination 0.7', '交叉概率，控制子代继承父代基因比例', '0.7 为经验最优中间值'),
            ('maxiter 500', '最大代数，总评估次数约 156 × 500 = 78000 次', '耗时 10–60 秒'),
        ],
        col_widths=[4.0, 7.5, 6.0])

    add_h2(doc, '2.4  备用方法：L-BFGS-B（梯度法，快速模式）')
    add_body(doc,
        '当用户选择"快速推理"时，改用 L-BFGS-B 拟牛顿法，使用数值梯度（有限差分），速度快但可能陷入局部极值。')
    add_code(doc,
        '# 初始点取各特征训练集中位数\n'
        'x0 = [feature_medians.get(col, (lb + ub) / 2) for col in feature_cols]\n\n'
        'scipy.optimize.minimize(\n'
        '    objective, x0,\n'
        '    method  = "L-BFGS-B",\n'
        '    bounds  = bounds,\n'
        '    options = {"maxiter": 1000, "ftol": 1e-10},\n'
        ')')

    make_table(doc,
        ['对比维度', 'Differential Evolution', 'L-BFGS-B'],
        [
            ('算法类型', '进化算法（全局，无梯度）', '拟牛顿法（局部，数值梯度）'),
            ('适合目标函数', '非连续、多峰、嘈杂', '近似连续、单峰'),
            ('耗时', '10–60 秒', '1–5 秒'),
            ('收敛保证', '近似全局最优（概率保证）', '局部最优（取决于初始点）'),
            ('推荐用途', '正式生产配方建议', '快速参考、交互式探索'),
        ],
        col_widths=[4.0, 6.5, 6.5])

    add_h2(doc, '2.5  输出内容说明')
    make_table(doc,
        ['输出字段', '类型', '含义'],
        [
            ('converged', 'bool', '是否收敛（DE 的 success 标志，L-BFGS-B 的 status==0）'),
            ('optimization_loss', 'float', '最终目标函数值，越接近 0 说明越接近所有目标'),
            ('method_used', 'str', '实际使用的优化方法名称'),
            ('iterations', 'int', '迭代次数（DE 用 nit，L-BFGS-B 用 nfev）'),
            ('feature_recommendations', 'list', '每个特征的推荐值 / 基线值（训练集中位数）/ 偏差 / 可行范围'),
            ('predicted_at_optimum', 'dict', '最优点处各目标的 XGBoost 点预测值'),
            ('interval_at_optimum', 'dict', '最优点处各目标的 q10 / q90 分位数区间'),
            ('target_requested', 'dict', '用户输入的期望目标值（回显用于对比）'),
        ],
        col_widths=[4.5, 2.0, 11.0])

    add_note(doc,
        'feature_recommendations 中仅展示 is_fixed=False 的可调节特征，'
        '固定特征（fixed_features 指定）在前端被过滤不显示。'
        '每条推荐附带 deviation_from_baseline（与训练集中位数的偏差），'
        '帮助操作员判断调整幅度是否在历史经验范围内。',
        color_hex='E8F8F5', border_color='1E8B4C')

    doc.save('prediction_report.docx')
    print('[OK] prediction_report.docx generated')


# ──────────────────────────────────────────────────────────────
if __name__ == '__main__':
    build_desensitization_report()
    build_prediction_report()
    print('\nDone. Two Word documents generated in current directory.')
