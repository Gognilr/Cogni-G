# -*- coding: utf-8 -*-
"""Convert SYSTEM_BLUEPRINT.md -> Word (.docx), embedding rendered mermaid PNGs.
Run: python scripts/build-blueprint-docx.py"""
import os, re, sys
from docx import Document
from docx.shared import Pt, Inches, RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.oxml.ns import qn, nsmap
from docx.oxml import OxmlElement
from docx.opc.part import Part
from docx.opc.constants import RELATIONSHIP_TYPE as RT

# register the Microsoft SVG namespace so OxmlElement('asvg:...') works
nsmap['asvg'] = 'http://schemas.microsoft.com/office/drawing/2016/SVG/main'

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
# CLI: python build-blueprint-docx.py [md] [assetsDir] [outDocx]
MD = os.path.abspath(sys.argv[1]) if len(sys.argv) > 1 else os.path.join(ROOT, 'docs', 'V3.0', 'SYSTEM_BLUEPRINT.md')
ASSETS = os.path.abspath(sys.argv[2]) if len(sys.argv) > 2 else os.path.join(ROOT, 'docs', 'V3.0', 'blueprint-assets')
OUT = os.path.abspath(sys.argv[3]) if len(sys.argv) > 3 else os.path.join(ROOT, 'docs', 'V3.0', 'SYSTEM_BLUEPRINT.docx')

# legacy fixed names for the architecture blueprint (no fig markers)
MERMAID_IMAGES = ['panorama', 'chain-deep-analysis', 'chain-three-track',
                  'chain-desensitization', 'er-diagram']
MERMAID_CAPTIONS = {
    'panorama': '图 1 · 系统全景架构总图',
    'chain-deep-analysis': '图 2 · 核心调用链：深度 AI 分析（时序）',
    'chain-three-track': '图 3 · 三轨闭环（业务总流程）',
    'chain-desensitization': '图 4 · 数据脱敏出境闸（安全核心）',
    'er-diagram': '图 5 · 核心数据库实体关系（ER）',
}

CJK = 'Microsoft YaHei'
MONO = 'Consolas'

doc = Document()

_svg_counter = [0]
def add_svg_picture(run, svg_path, png_path, width):
    """Embed an SVG (vector, crisp at any zoom) with a PNG raster fallback,
    the way Word 2016+ stores SVG images."""
    run.add_picture(png_path, width=width)          # PNG fallback (also the <a:blip> raster)
    blip = run._r.findall('.//' + qn('a:blip'))[-1]
    # add the svg as a media part + relationship on the document part
    part = doc.part
    _svg_counter[0] += 1
    partname = part.package.next_partname('/word/media/blueprint_svg%d.svg')
    svg_bytes = open(svg_path, 'rb').read()
    svg_part = Part(partname, 'image/svg+xml', svg_bytes, part.package)
    rId = part.relate_to(svg_part, RT.IMAGE)
    # <a:extLst><a:ext uri="{96DAC541-...}"><asvg:svgBlip r:embed="rId"/></a:ext></a:extLst>
    extLst = OxmlElement('a:extLst')
    ext = OxmlElement('a:ext'); ext.set('uri', '{96DAC541-7B7A-43D3-8B79-37D633B846F1}')
    svgBlip = OxmlElement('asvg:svgBlip')
    svgBlip.set(qn('r:embed'), rId)
    ext.append(svgBlip); extLst.append(ext); blip.append(extLst)

# ---- base styles ----
normal = doc.styles['Normal']
normal.font.name = CJK
normal.font.size = Pt(10.5)
normal.element.rPr.rFonts.set(qn('w:eastAsia'), CJK)

def set_cjk(run, font=CJK):
    run.font.name = font
    rPr = run._element.get_or_add_rPr()
    rFonts = rPr.find(qn('w:rFonts'))
    if rFonts is None:
        rFonts = OxmlElement('w:rFonts'); rPr.append(rFonts)
    rFonts.set(qn('w:ascii'), font)
    rFonts.set(qn('w:hAnsi'), font)
    rFonts.set(qn('w:eastAsia'), font)

def add_inline(p, text):
    """Parse **bold** and `code` inline."""
    # split keeping delimiters
    parts = re.split(r'(\*\*.+?\*\*|`[^`]+`)', text)
    for seg in parts:
        if not seg:
            continue
        if seg.startswith('**') and seg.endswith('**'):
            r = p.add_run(seg[2:-2]); r.bold = True; set_cjk(r)
        elif seg.startswith('`') and seg.endswith('`'):
            r = p.add_run(seg[1:-1]); set_cjk(r, MONO); r.font.size = Pt(9.5)
            r.font.color.rgb = RGBColor(0xC0, 0x30, 0x30)
        else:
            r = p.add_run(seg); set_cjk(r)

def add_code_block(lines):
    p = doc.add_paragraph()
    p.paragraph_format.left_indent = Inches(0.1)
    p.paragraph_format.space_after = Pt(2)
    pf = p.paragraph_format; pf.line_spacing = 1.0
    txt = '\n'.join(lines)
    r = p.add_run(txt); set_cjk(r, MONO); r.font.size = Pt(8.5)
    # light gray shading
    pPr = p._p.get_or_add_pPr()
    shd = OxmlElement('w:shd'); shd.set(qn('w:fill'), 'F4F4F4')
    pPr.append(shd)

def add_table(rows):
    # rows: list of list[str]; row0 = header, row1 = separator (skip)
    header = rows[0]
    body = rows[2:] if len(rows) > 1 else []
    ncol = len(header)
    t = doc.add_table(rows=1, cols=ncol)
    t.style = 'Light Grid Accent 1'
    t.alignment = WD_TABLE_ALIGNMENT.CENTER
    hcells = t.rows[0].cells
    for i, h in enumerate(header):
        hcells[i].text = ''
        p = hcells[i].paragraphs[0]
        add_inline(p, h.strip())
        for run in p.runs:
            run.bold = True
    for r in body:
        cells = t.add_row().cells
        for i in range(ncol):
            val = r[i].strip() if i < len(r) else ''
            cells[i].text = ''
            add_inline(cells[i].paragraphs[0], val)
    doc.add_paragraph()

def split_row(line):
    s = line.strip()
    if s.startswith('|'): s = s[1:]
    if s.endswith('|'): s = s[:-1]
    return s.split('|')

# ---- parse ----
with open(MD, encoding='utf-8') as f:
    lines = f.read().split('\n')

mermaid_idx = 0
last_fig = [None]
i = 0
n = len(lines)
while i < n:
    line = lines[i]
    stripped = line.strip()

    # fig marker / html comment
    fm = re.match(r'<!--\s*fig:([a-zA-Z0-9_-]+)\s*-->', stripped)
    if fm:
        last_fig[0] = fm.group(1); i += 1; continue
    if stripped.startswith('<!--'):
        i += 1; continue

    # code fence
    if stripped.startswith('```'):
        lang = stripped[3:].strip()
        block = []
        i += 1
        while i < n and not lines[i].strip().startswith('```'):
            block.append(lines[i]); i += 1
        i += 1  # skip closing fence
        if lang == 'mermaid':
            name = last_fig[0] or (MERMAID_IMAGES[mermaid_idx] if mermaid_idx < len(MERMAID_IMAGES) else None)
            last_fig[0] = None
            mermaid_idx += 1
            img = os.path.join(ASSETS, (name or '') + '.png')
            svg = os.path.join(ASSETS, (name or '') + '.svg')
            if name and os.path.exists(img):
                p = doc.add_paragraph(); p.alignment = WD_ALIGN_PARAGRAPH.CENTER
                from PIL import Image
                w, h = Image.open(img).size
                # wide/dense diagrams span full page width; others fit naturally
                dense = (name == 'panorama' or name.startswith('menu') or name.startswith('overview'))
                width_in = 6.4 if dense else min(6.0, w / 200.0)
                run = p.add_run()
                if os.path.exists(svg):
                    add_svg_picture(run, svg, img, width=Inches(width_in))
                else:
                    run.add_picture(img, width=Inches(width_in))
                cap = doc.add_paragraph(); cap.alignment = WD_ALIGN_PARAGRAPH.CENTER
                cr = cap.add_run(MERMAID_CAPTIONS.get(name, name)); cr.italic = True
                cr.font.size = Pt(9); set_cjk(cr); cr.font.color.rgb = RGBColor(0x66,0x66,0x66)
        else:
            if block:
                add_code_block(block)
        continue

    # table
    if stripped.startswith('|') and i + 1 < n and re.match(r'^\s*\|[\s:|-]+\|\s*$', lines[i+1]):
        rows = []
        while i < n and lines[i].strip().startswith('|'):
            rows.append(split_row(lines[i])); i += 1
        add_table(rows)
        continue

    # headings
    if stripped.startswith('#'):
        m = re.match(r'^(#{1,6})\s+(.*)$', stripped)
        level = len(m.group(1)); text = m.group(2).strip()
        if level == 1:
            h = doc.add_heading(level=0)
            r = h.add_run(text); set_cjk(r)
        else:
            h = doc.add_heading(level=min(level-1, 4))
            for r in h.runs: r.text = ''
            r = h.add_run(text); set_cjk(r)
        i += 1
        continue

    # horizontal rule
    if stripped == '---':
        p = doc.add_paragraph()
        pPr = p._p.get_or_add_pPr()
        pbdr = OxmlElement('w:pBdr'); bottom = OxmlElement('w:bottom')
        bottom.set(qn('w:val'), 'single'); bottom.set(qn('w:sz'), '6')
        bottom.set(qn('w:space'), '1'); bottom.set(qn('w:color'), 'CCCCCC')
        pbdr.append(bottom); pPr.append(pbdr)
        i += 1
        continue

    # blockquote
    if stripped.startswith('>'):
        qtext = stripped[1:].strip()
        p = doc.add_paragraph()
        p.paragraph_format.left_indent = Inches(0.25)
        pPr = p._p.get_or_add_pPr()
        shd = OxmlElement('w:shd'); shd.set(qn('w:fill'), 'EEF4FB'); pPr.append(shd)
        add_inline(p, qtext)
        i += 1
        continue

    # bullet list
    mbul = re.match(r'^(\s*)[-*]\s+(.*)$', line)
    if mbul:
        indent = len(mbul.group(1))
        p = doc.add_paragraph(style='List Bullet')
        if indent >= 2:
            p.paragraph_format.left_indent = Inches(0.25 + 0.25 * (indent // 2))
        add_inline(p, mbul.group(2))
        i += 1
        continue

    # numbered list
    mnum = re.match(r'^(\s*)\d+\.\s+(.*)$', line)
    if mnum:
        p = doc.add_paragraph(style='List Number')
        add_inline(p, mnum.group(2))
        i += 1
        continue

    # blank
    if stripped == '':
        i += 1
        continue

    # plain paragraph
    p = doc.add_paragraph()
    add_inline(p, stripped)
    i += 1

doc.save(OUT)
print('saved:', OUT)
print('mermaid images embedded:', mermaid_idx)
