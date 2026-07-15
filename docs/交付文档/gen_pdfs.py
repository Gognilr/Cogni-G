#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
工智策 CogniPlant 三份交付文档 Markdown -> PDF 批量生成
基于 md-to-pdf 技能改造：循环处理三个文件，输出到当前目录。
"""
import re, os, sys, subprocess, html as html_module, shutil
import markdown
from markdown.extensions.toc import TocExtension
from markdown.extensions.codehilite import CodeHiliteExtension
from markdown.extensions.tables import TableExtension
from datetime import date

OUT_DIR = os.path.dirname(os.path.abspath(__file__))

# ---- Edge ----
EDGE = None
for p in [
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
]:
    if os.path.exists(p):
        EDGE = p
        break
if not EDGE:
    import glob as _g
    c = _g.glob(r"C:\Program Files*\Microsoft\Edge\Application\msedge.exe")
    if c:
        EDGE = c[0]
if not EDGE:
    sys.stderr.write("FATAL: msedge.exe not found\n")
    sys.exit(1)

DOC_AUTHOR = "恒源碳材料股份有限公司 · 信息网络管理部"
DOC_DATE = date.today().strftime("%Y年%m月%d日")
NODE = shutil.which("node")
REPO_ROOT = os.path.abspath(os.path.join(OUT_DIR, "..", ".."))

PLAYWRIGHT_PDF_SCRIPT = r"""
const { chromium } = require('playwright');
const { pathToFileURL } = require('url');
(async () => {
  const browser = await chromium.launch({
    executablePath: process.argv[3],
    headless: true,
    args: ['--no-sandbox']
  });
  const page = await browser.newPage();
  await page.goto(pathToFileURL(process.argv[1]).href, { waitUntil: 'networkidle' });
  await page.pdf({
    path: process.argv[2],
    format: 'A4',
    printBackground: true,
    preferCSSPageSize: true,
    displayHeaderFooter: true,
    headerTemplate: '<span></span>',
    footerTemplate: '<div style="font-size:8px;color:#888;width:100%;text-align:center;">- <span class="pageNumber"></span> / <span class="totalPages"></span> -</div>',
    margin: { top: '0', right: '0', bottom: '0', left: '0' }
  });
  await browser.close();
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
"""

# ---- 三份文档配置 ----
DOCS = [
    {
        "md": "系统架构书-源码分析版.md",
        "title": "工智策 CogniPlant 系统架构书",
        "version": "源码分析版 2026-07-15 · 产品 V1.1.5.6",
        "subtitle": "化工工艺智能决策系统 · 系统架构说明书",
        "badge": "ARCHITECTURE SPECIFICATION",
    },
    {
        "md": "系统功能说明书-源码分析版.md",
        "title": "工智策 CogniPlant 系统功能说明书",
        "version": "源码分析版 2026-07-15 · 产品 V1.1.5.6",
        "subtitle": "化工工艺智能决策系统 · 系统功能说明书",
        "badge": "FUNCTIONAL SPECIFICATION",
    },
    {
        "md": "业务流程说明书-源码分析版.md",
        "title": "工智策 CogniPlant 业务流程说明书",
        "version": "源码分析版 2026-07-15 · 产品 V1.1.5.6",
        "subtitle": "化工工艺智能决策系统 · 业务流程说明书",
        "badge": "BUSINESS PROCESS MANUAL",
    },
]

# ---- HTML 模板 ----
TEMPLATE = """<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>{{TITLE}}</title>
<style>
{{PYGMENTS_CSS}}

@page {
    size: A4;
    margin: 0;
    @bottom-center {
        content: "- " counter(page) " -";
        font-family: "Microsoft YaHei", "SimHei", sans-serif;
        font-size: 9pt;
        color: #999;
    }
}
@page:first { margin: 0; @bottom-center { content: none; } }
html, body {
    margin: 0;
    padding: 0;
}
body {
    font-family: "Microsoft YaHei", "SimHei", "SimSun", sans-serif;
    font-size: 10.5pt;
    line-height: 1.8;
    color: #222;
}
.content {
    padding: 79px 79px 71px 79px;
}

.cover {
    position: fixed;
    top: 0;
    left: 0;
    width: 100vw;
    height: 100vh;
    margin: 0;
    background: linear-gradient(160deg, #0a1628, #16213e 40%, #0f3460 100%);
    display: flex;
    flex-direction: column;
    justify-content: center;
    align-items: center;
    color: #fff;
    position: relative;
    overflow: hidden;
}
.cover::before {
    content: "";
    position: absolute;
    inset: 0;
    background: radial-gradient(ellipse at 30% 50%, rgba(100,149,237,0.1), transparent 60%);
}
.cover-badge {
    display: inline-block;
    border: 1px solid rgba(255,255,255,0.3);
    padding: 6px 28px;
    font-size: 10pt;
    letter-spacing: 8px;
    color: rgba(255,255,255,0.5);
    margin-bottom: 60px;
    z-index: 1;
}
.cover-title {
    font-size: 26pt;
    font-weight: 700;
    margin-bottom: 16px;
    letter-spacing: 4px;
    text-align: center;
    z-index: 1;
    padding: 0 1.5cm;
}
.cover-subtitle {
    font-size: 13pt;
    font-weight: 300;
    color: rgba(255,255,255,0.7);
    margin-bottom: 60px;
    letter-spacing: 4px;
    text-align: center;
    z-index: 1;
}
.cover-divider {
    width: 80px;
    height: 2px;
    background: rgba(255,255,255,0.35);
    margin: 0 auto 48px auto;
    z-index: 1;
}
.cover-meta {
    font-size: 11pt;
    color: rgba(255,255,255,0.6);
    line-height: 2.6;
    z-index: 1;
    text-align: center;
}
.cover-meta strong {
    color: rgba(255,255,255,0.85);
    font-weight: 400;
    display: inline-block;
    width: 48px;
    text-align: right;
    margin-right: 12px;
}
.cover-footer {
    position: absolute;
    bottom: 50px;
    font-size: 10pt;
    color: rgba(255,255,255,0.25);
    letter-spacing: 6px;
    z-index: 1;
}

.toc-page {
    page-break-before: always;
}
.toc-heading {
    text-align: center;
    font-size: 22pt;
    font-weight: 700;
    color: #0d1b2a;
    margin-bottom: 30px;
    letter-spacing: 10px;
    padding-bottom: 10px;
    border-bottom: 2px solid #1a1a2e;
}
.toc-list {
    list-style: none !important;
    padding: 0 !important;
    margin: 0 !important;
}
.toc-list li {
    padding: 3px 0;
    border-bottom: 1px dotted #ddd;
    list-style: none !important;
}
.toc-list a {
    color: #333;
    text-decoration: none;
    display: flex;
    justify-content: space-between;
}
.toc-list a::after {
    content: target-counter(attr(href), page);
    flex-shrink: 0;
    color: #0f3460;
    font-weight: 600;
}
li.toc-h1 > a { font-weight: 700; font-size: 11pt; margin-top: 6px; padding-top: 5px; }
li.toc-h2 > a { padding-left: 24px; font-size: 10.5pt; }
li.toc-h3 > a { padding-left: 48px; font-size: 10pt; color: #666; }

h1 {
    font-size: 20pt; font-weight: 700; color: #0a1628;
    margin-top: 12px; margin-bottom: 14px;
    padding-bottom: 6px;
    border-bottom: 3px solid #0f3460;
    page-break-after: avoid;
}
h2 {
    font-size: 15pt; font-weight: 700; color: #16213e;
    margin-top: 20px; margin-bottom: 8px;
    padding-bottom: 3px;
    border-bottom: 1px solid #b0d0e0;
    page-break-after: avoid;
}
h3 {
    font-size: 12.5pt; font-weight: 700; color: #2c3e50;
    margin-top: 14px; margin-bottom: 6px;
    page-break-after: avoid;
}
h4 { font-size: 11pt; font-weight: 700; color: #34495e; page-break-after: avoid; }

p { margin: 6px 0; text-align: justify; orphans: 2; widows: 2; }
strong { color: #0a1628; }

blockquote {
    margin: 12px 0; padding: 8px 18px;
    border-left: 4px solid #0f3460;
    background: #f5f7fa;
    color: #555;
    font-size: 10pt;
    page-break-inside: avoid;
}
blockquote p { margin: 4px 0; }

pre {
    margin: 12px 0; padding: 14px;
    border-radius: 4px;
    font-family: "Cascadia Code", "Consolas", "Courier New", monospace;
    font-size: 8.5pt; line-height: 1.5;
    overflow-x: auto;
    white-space: pre-wrap; word-wrap: break-word;
    page-break-inside: avoid;
}
code { font-family: "Cascadia Code", "Consolas", "Courier New", monospace; font-size: 9pt; }
:not(pre) > code {
    background: #f0f0f0; padding: 1px 5px; border-radius: 3px;
    color: #c0392b; font-size: 9pt;
}

.mermaid-block {
    margin: 12px 0; padding: 12px 16px;
    background: #fafbfc;
    border: 1px dashed #b0c4de;
    border-radius: 4px;
    overflow-x: auto;
    font-size: 8pt; line-height: 1.35;
    page-break-inside: avoid;
}
.mermaid-block pre {
    background: transparent !important;
    padding: 0 !important; margin: 0 !important;
    font-size: 8pt;
}
.mermaid-block code { color: #2c3e50; background: transparent; font-size: 8pt; }

table {
    width: 100%; border-collapse: collapse;
    margin: 12px 0; font-size: 9pt;
    page-break-inside: avoid;
}
th {
    background: #0f3460; color: #fff;
    padding: 6px 8px; text-align: left;
    font-weight: 600; border: 1px solid #0d2a50;
}
td {
    padding: 5px 8px; border: 1px solid #ddd;
    vertical-align: top;
}
tr:nth-child(even) td { background: #f5f8fc; }
tr:nth-child(odd) td { background: #fff; }

ul, ol { margin: 6px 0; padding-left: 24px; }
li { margin: 3px 0; }

.page-break { page-break-before: always; }
hr { border: none; border-top: 1px solid #ddd; margin: 24px 0; }
</style>
</head>
<body>
{{COVER}}
{{TOC}}
{{BODY}}
</body>
</html>"""

from pygments.formatters import HtmlFormatter
pygments_css = HtmlFormatter(style='monokai').get_style_defs('.highlight')


def handle_mermaid(text):
    def repl(m):
        code = m.group(1).strip()
        return '<div class="mermaid-block"><pre><code>{}</code></pre></div>'.format(
            html_module.escape(code))
    return re.sub(r'```mermaid\n(.*?)```', repl, text, flags=re.DOTALL)


def preprocess(md_text):
    # 移除手动目录
    md_text = re.sub(r'## 目录\s*\n(?:- [^\n]*\n)+', '', md_text)
    md_text = re.sub(r'\n---\n\n# 第一章', '\n\n# 第一章', md_text)
    # mermaid
    md_text = handle_mermaid(md_text)
    # TOC 标记
    md_text = '[TOC]\n\n' + md_text.strip()
    lines = md_text.split('\n')
    processed = []
    for line in lines:
        if (re.match(r'^## \d+\.', line) or
                re.match(r'^## 第[一二三四五六七八九十百]+章', line) or
                re.match(r'^## 附录', line)):
            if processed:
                processed.extend(['', '<div class="page-break"></div>', ''])
        processed.append(line)
    return '\n'.join(processed)


def build_cover(cfg):
    return """<div class="cover">
    <div class="cover-badge">{badge}</div>
    <div class="cover-title">{title}</div>
    <div class="cover-subtitle">{subtitle}</div>
    <div class="cover-divider"></div>
    <div class="cover-meta">
        <p><strong>版本</strong> {version}</p>
        <p><strong>作者</strong> {author}</p>
        <p><strong>日期</strong> {date}</p>
        <p><strong>密级</strong> 内部资料</p>
    </div>
    <div class="cover-footer">恒源碳材料股份有限公司</div>
</div>""".format(
        badge=cfg["badge"], title=cfg["title"], subtitle=cfg["subtitle"],
        version=cfg["version"], author=DOC_AUTHOR, date=DOC_DATE)


def gen_pdf(cfg):
    md_path = os.path.join(OUT_DIR, cfg["md"])
    name = cfg["md"].replace(".md", "")
    html_path = os.path.join(OUT_DIR, name + ".html")
    pdf_path = os.path.join(OUT_DIR, name + ".pdf")
    template_path = os.path.join(OUT_DIR, name + ".template.html")

    with open(md_path, "r", encoding="utf-8") as f:
        md_text = f.read()

    md_text = preprocess(md_text)

    md_html = markdown.markdown(md_text, extensions=[
        'fenced_code', 'tables', 'attr_list',
        TocExtension(permalink=True, baselevel=1, title=''),
        CodeHiliteExtension(guess_lang=True, noclasses=False, css_class='highlight'),
        TableExtension(),
    ])

    toc_match = re.search(r'<div class="toc">\s*(.*?)\s*</div>', md_html, re.DOTALL)
    if toc_match:
        toc_raw = toc_match.group(1)
        toc_raw = re.sub(r'<span class="toclink">.*?</span>', '', toc_raw)
        body_html = md_html[:toc_match.start()] + md_html[toc_match.end():]
        body_html = re.sub(r'<a class="toclink" href="[^"]*">.*?</a>', '', body_html)
    else:
        toc_raw = "<li>No TOC</li>"
        body_html = md_html

    toc_raw = re.sub(r'<ul>', r'<ul class="toc-list">', toc_raw, count=1)
    depth = 0
    toc_styled = []
    for line in toc_raw.split('\n'):
        s = line.strip()
        if s.startswith('<ul'):
            depth += 1
            toc_styled.append(line)
        elif s.startswith('</ul>'):
            depth = max(0, depth - 1)
            toc_styled.append(line)
        elif s.startswith('<li>'):
            line = line.replace('<li>', '<li class="toc-h{}">'.format(min(depth, 3)), 1)
            toc_styled.append(line)
        else:
            toc_styled.append(line)
    toc_styled_str = '\n'.join(toc_styled)

    toc_html = """<div class="toc-page">
    <div class="toc-heading">目 录</div>
    <div class="toc">
        <ul class="toc-list">
{toc}
        </ul>
    </div>
</div>""".format(toc=toc_styled_str)

    with open(template_path, "w", encoding="utf-8") as f:
        f.write(TEMPLATE)

    with open(template_path, "r", encoding="utf-8") as f:
        final_html = f.read()

    final_html = (final_html
        .replace('{{TITLE}}', cfg["title"])
        .replace('{{PYGMENTS_CSS}}', pygments_css)
        .replace('{{COVER}}', build_cover(cfg))
        .replace('{{TOC}}', toc_html)
        .replace('{{BODY}}', '<div class="content">' + body_html + '</div>'))

    with open(html_path, "w", encoding="utf-8") as f:
        f.write(final_html)
    print("[OK] HTML: {} ({:.1f} KB)".format(html_path, os.path.getsize(html_path) / 1024))

    html_url = "file:///" + html_path.replace("\\", "/")
    playwright_cmd = ([NODE, "-e", PLAYWRIGHT_PDF_SCRIPT,
                       html_path, pdf_path, EDGE] if NODE else None)
    edge_cmd = [
        EDGE, "--headless=new", "--disable-gpu", "--no-sandbox",
        "--no-pdf-header-footer",
        "--run-all-compositor-stages-before-draw",
        "--virtual-time-budget=20000",
        "--print-to-pdf=" + pdf_path,
        "--no-margins", html_url,
    ]
    try:
        result = None
        if playwright_cmd:
            result = subprocess.run(
                playwright_cmd, cwd=REPO_ROOT, capture_output=True,
                encoding="utf-8", errors="replace", timeout=300)
        if result is None or result.returncode != 0:
            if result is not None and result.stderr.strip():
                print("[WARN] Playwright PDF failed, fallback to Edge:",
                      result.stderr[:300])
            result = subprocess.run(
                edge_cmd, capture_output=True, encoding="utf-8",
                errors="replace", timeout=300)
        if result.returncode == 0 and os.path.exists(pdf_path):
            size_mb = os.path.getsize(pdf_path) / (1024 * 1024)
            print("[SUCCESS] PDF: {} ({:.1f} MB)".format(pdf_path, size_mb))
        else:
            print("[FAIL] RC={}".format(result.returncode))
            if result.stderr.strip():
                print("stderr:", result.stderr[:300])
    except subprocess.TimeoutExpired:
        print("[FAIL] Timeout")
    except Exception as e:
        print("[FAIL] {}".format(e))
    finally:
        if os.path.exists(template_path):
            os.remove(template_path)
        # keep html for debugging


if __name__ == "__main__":
    for cfg in DOCS:
        print("=" * 60)
        print("Processing:", cfg["md"])
        print("=" * 60)
        gen_pdf(cfg)
    print("\nALL DONE")
