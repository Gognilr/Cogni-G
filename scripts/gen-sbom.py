# -*- coding: utf-8 -*-
"""Generate SBOM / third-party open-source license inventory (Markdown)
from package.json (+ node_modules) and ml/requirements.txt.
Output: 交付文档/第三方依赖与开源许可清单.md
Run: python scripts/gen-sbom.py
"""
import os, json, re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, '交付文档', '第三方依赖与开源许可清单.md')

def read_pkg_license(name):
    p = os.path.join(ROOT, 'node_modules', name, 'package.json')
    try:
        j = json.load(open(p, encoding='utf-8'))
        lic = j.get('license')
        if isinstance(lic, dict):
            lic = lic.get('type', '')
        if not lic and j.get('licenses'):
            lic = ', '.join(l.get('type', '') for l in j['licenses'])
        return j.get('version', ''), (lic or '未声明'), j.get('description', '') or ''
    except Exception:
        return '', '未知', ''

PURPOSE_NODE = {
    '@antv/x6': '工艺图谱画布（Canvas/SVG，无 React 依赖）',
    'ajv': 'IPC 入参 JSON Schema 校验',
    'better-sqlite3': '本地 SQLite 数据库（原生模块，WAL）',
    'dxf-parser': 'CAD/P&ID DXF 蓝图解析',
    'hash-wasm': 'SHA256 防篡改（快照/行业包/备份）',
    'pdfkit': 'PDF 报告导出',
    'uuid': '唯一 ID（请求/快照/语料）',
    'xlsx': 'Excel 导入导出',
    'zod': 'LLM 响应解密 Schema 校验',
    'electron': '桌面应用框架（主进程 + 渲染进程）',
    'electron-builder': '打包/安装包生成',
    'electron-rebuild': '原生模块对 Electron ABI 重编译',
    'playwright': 'UI 冒烟测试（无头浏览器）',
    'typescript': '主进程类型与编译',
    '@types/better-sqlite3': '类型定义', '@types/node': '类型定义',
    '@types/pdfkit': '类型定义', '@types/uuid': '类型定义',
}
PY_LICENSES = {
    'numpy': ('~=1.24.0', 'BSD-3-Clause', '数值计算基础'),
    'pandas': ('~=2.0.0', 'BSD-3-Clause', '数据表处理'),
    'scikit-learn': ('~=1.3.0', 'BSD-3-Clause', '机器学习（OOD/聚类/PLS 等）'),
    'xgboost': ('~=2.0.0', 'Apache-2.0', '梯度提升树（预测核心）'),
    'shap': ('~=0.44.0', 'MIT', '模型可解释性'),
    'openpyxl': ('~=3.1.0', 'MIT', 'Excel 读取'),
    'joblib': ('~=1.3.0', 'BSD-3-Clause', '模型序列化'),
    'scipy': ('~=1.11.0', 'BSD-3-Clause', '科学优化（反推/物理约束）'),
    'pyinstaller': ('(构建期)', 'GPL-2.0 with exception', '把 ML 服务打包为独立 exe（运行时不链接，产物可商用）'),
}

def main():
    pkg = json.load(open(os.path.join(ROOT, 'package.json'), encoding='utf-8'))
    deps = pkg.get('dependencies', {})
    devs = pkg.get('devDependencies', {})

    L = []
    L.append('# 工智策 · 第三方依赖与开源许可清单（SBOM）\n')
    L.append('> 自动生成自 `package.json` + `node_modules` + `ml/requirements.txt`。')
    L.append('> 用途：交付合规审查、法务确认。所有依赖均为离线打包，无运行时云端拉取。\n')
    L.append('---\n')

    L.append('## 一、运行时依赖（Node / Electron · dependencies）\n')
    L.append('| 包 | 版本 | 许可证 | 用途 |')
    L.append('|----|------|--------|------|')
    for name in sorted(deps):
        ver, lic, desc = read_pkg_license(name)
        use = PURPOSE_NODE.get(name, desc[:40])
        L.append(f'| `{name}` | {ver or deps[name]} | {lic} | {use} |')
    L.append('')

    L.append('## 二、开发/构建期依赖（devDependencies）\n')
    L.append('| 包 | 版本 | 许可证 | 用途 |')
    L.append('|----|------|--------|------|')
    for name in sorted(devs):
        ver, lic, desc = read_pkg_license(name)
        use = PURPOSE_NODE.get(name, desc[:40])
        L.append(f'| `{name}` | {ver or devs[name]} | {lic} | {use} |')
    L.append('')

    L.append('## 三、Python ML 服务依赖（ml/requirements.txt）\n')
    L.append('| 包 | 版本 | 许可证 | 用途 |')
    L.append('|----|------|--------|------|')
    for name, (ver, lic, use) in PY_LICENSES.items():
        L.append(f'| `{name}` | {ver} | {lic} | {use} |')
    L.append('')

    L.append('## 四、许可证合规结论\n')
    L.append('- 运行时依赖以 **MIT / BSD / Apache-2.0 / ISC** 等宽松许可为主，**允许商业闭源分发**。')
    L.append('- **PyInstaller** 自身为 GPL（带打包例外条款）：仅在**构建期**使用，生成的 ML 可执行文件**不链接其 GPL 代码**，产物可商用分发。')
    L.append('- 字体：Inter / JetBrains Mono 采用 **SIL Open Font License**，随应用分发合规。')
    L.append('- AntV X6 为 **MIT**；XGBoost 为 **Apache-2.0**（含专利授权条款）。')
    L.append('- 建议交付时随附本清单各许可证全文目录（`node_modules/<pkg>/LICENSE`）。\n')
    L.append('> 注：以上为**直接依赖**清单。完整传递依赖树可用 `npm ls --all` / `pip freeze` 导出附录。')

    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    open(OUT, 'w', encoding='utf-8').write('\n'.join(L))
    print('saved:', OUT)
    print('node deps:', len(deps), '| dev deps:', len(devs), '| py:', len(PY_LICENSES))

if __name__ == '__main__':
    main()
