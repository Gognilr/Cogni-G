# -*- coding: utf-8 -*-
"""
V6.3 B1 · SBOM / 许可证 / provenance 生成器。

修复历史缺陷（源码复核结论，2026-08-03）：
  - 旧版本输出路径写死到不存在的仓库根级 `交付文档/` 目录（原审核报告称"输出乱码"
    是误判，文件编码本身正常；真实缺陷是目录不存在，脚本从未被验证真实跑通）。
  - 版本号手工硬编码在 PY_LICENSES 字典里，与 ml/requirements.txt 实际锁定版本可漂移。
  - 从未接入任何 npm script / CI 门禁，是否能跑、跑出什么从无人验证。

本版本生成**三套**独立制品（客户端 root / CdpGateway 网关 / ML Python 侧车），
每套都是从真实事实源重新计算，不手工誊抄：

  - 客户端：<repo>/package-lock.json（lockfileVersion 3）+ 磁盘 node_modules 实际 package.json。
  - 网关：  CdpGateway/package-lock.json + CdpGateway/node_modules 实际 package.json。
  - ML：    ml/requirements.lock（含传递依赖 + sha256 hash）+（若存在）ml/.venv 内
            *.dist-info/METADATA 的 License 字段。

输出目录：<repo>/sbom-out/（已加入 .gitignore，不入 git；产物按需现场重新生成）：
  client/bom.cdx.json        client/npm-audit.json
  gateway/bom.cdx.json       gateway/npm-audit.json
  ml/bom.cdx.json            ml/py-verify.json
  licenses/<ecosystem>/<name>-<version>.LICENSE.txt   （能找到全文时落盘）
  provenance.json            fail-closed-report.json（仅在 fail-closed 触发时落盘）

Fail-closed（非零退出，不静默通过），触发条件仅两类：
  1) 任一 lockfile / requirements.lock 缺失、为空或无法解析为期望结构；
  2) 任一组件许可证判定为"未知"（完全拿不到许可证声明）或命中高风险著佐权模式
     （GPL/AGPL/LGPL/SSPL/Commons-Clause 等），且未在 KNOWN_EXCEPTIONS 里
     显式登记豁免理由（例如 PyInstaller：仅构建期使用、产物不链接 GPL 代码）。

npm audit 网络失败、venv 未构建等属于"尽力而为"的辅助证据，不触发 fail-closed，
但会在 provenance.json 与对应 JSON 里如实标记 unavailable，不得静默吞掉。

用法：
  python scripts/gen-sbom.py            生成三套 SBOM + provenance
  npm run sbom                          等价 npm script（见 package.json）
"""
import base64
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import uuid
import zipfile
from datetime import datetime, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
GATEWAY_DIR = os.path.join(ROOT, 'CdpGateway')
ML_DIR = os.path.join(ROOT, 'ml')
OUT_DIR = os.path.join(ROOT, 'sbom-out')
SCRIPT_VERSION = '2.1.0'  # 本脚本自身版本（区别于产品版本），随本次修复递增
UUID_NAMESPACE = uuid.UUID('7c2d9a2e-0b6a-4b8a-9b8a-6c2d9a2e0b6a')
WHEELHOUSE_ENV = 'COGNIG_ML_WHEELHOUSE'

# 已知的高风险著佐权豁免登记：(生态, 包名) -> 理由。新增豁免必须写清可验证理由，
# 不得批量豁免整类许可证。
KNOWN_EXCEPTIONS = {
    ('pypi', 'pyinstaller'): (
        '仅在构建期用于把 ML 服务打包为独立可执行文件；生成的产物不静态/动态链接 '
        'PyInstaller 自身的 GPL 代码（GPL-2.0 附带打包例外条款），产物本身可商用分发。'
    ),
}

HIGH_RISK_PATTERN = re.compile(
    r'(AGPL|L?GPL[-v ]?\d|SSPL|Commons[- ]Clause|EUPL|OSL-\d|CPAL)', re.IGNORECASE
)
# 附带明确"打包/构建例外"措辞的 GPL 声明本身不算未审阅高风险，但仍必须落在
# KNOWN_EXCEPTIONS 里才放行——这里只是防止把例外条款文本本身误判为"未知"。


def now_iso():
    return datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def run(cmd, cwd=None):
    """在 Windows 上 npm/npx 等是 .cmd 批处理，shell=False 时 CreateProcess 无法
    直接执行——必须先用 shutil.which() 按 PATHEXT 解析出真实可执行文件路径，
    不能整体退化成 shell=True（避免引入命令行拼接风险）。"""
    resolved = list(cmd)
    if resolved:
        found = shutil.which(resolved[0])
        if found:
            resolved[0] = found
    try:
        p = subprocess.run(
            resolved, cwd=cwd, capture_output=True, text=True, shell=False, timeout=120
        )
        return p.returncode, p.stdout, p.stderr
    except Exception as e:  # noqa: BLE001 — 工具链缺失/超时都要如实记录，不吞异常
        return -1, '', str(e)


def sha256_file(path):
    try:
        h = hashlib.sha256()
        with open(path, 'rb') as f:
            for chunk in iter(lambda: f.read(65536), b''):
                h.update(chunk)
        return h.hexdigest()
    except Exception:
        return None


def integrity_to_hex(integrity):
    """package-lock 的 integrity 形如 'sha512-<base64>'，CycloneDX hashes 用十六进制。"""
    if not integrity:
        return None
    m = re.match(r'^(sha\d+)-(.+)$', integrity.strip())
    if not m:
        return None
    alg, b64 = m.group(1), m.group(2)
    try:
        raw = base64.b64decode(b64)
    except Exception:
        return None
    alg_name = {'sha1': 'SHA-1', 'sha256': 'SHA-256', 'sha384': 'SHA-384', 'sha512': 'SHA-512'}.get(
        alg.lower(), alg.upper()
    )
    return {'alg': alg_name, 'content': raw.hex()}


def normalize_license(lic):
    """将 package.json 的 license 字段（str / {type} / [{type}] / None）归一为字符串。"""
    if lic is None:
        return None
    if isinstance(lic, str):
        s = lic.strip()
        return s or None
    if isinstance(lic, dict):
        t = lic.get('type')
        return normalize_license(t)
    if isinstance(lic, list):
        parts = [normalize_license(x) for x in lic]
        parts = [p for p in parts if p]
        return ' OR '.join(parts) if parts else None
    return None


def resolve_node_license(lock_entry, disk_pkg):
    """许可证判定优先级：
    1) package-lock.json 本条目自带的 'license' 字段（npm 近年版本会直接内联，
       对未按当前平台安装的可选二进制包尤其重要——它们在磁盘上根本不存在）。
    2) 磁盘实际安装的 package.json 的 'license'（新式）字段。
    3) 磁盘 package.json 的旧式 'licenses': [{type,url}] 数组字段。
    三者都拿不到才是真正的 unknown。
    """
    lic = normalize_license((lock_entry or {}).get('license'))
    if lic:
        return lic
    if disk_pkg:
        lic = normalize_license(disk_pkg.get('license'))
        if lic:
            return lic
        licenses_arr = disk_pkg.get('licenses')
        if isinstance(licenses_arr, list):
            parts = []
            for item in licenses_arr:
                if isinstance(item, dict):
                    t = item.get('type')
                    if t:
                        parts.append(t)
            if parts:
                return ' OR '.join(parts)
    return None


LICENSE_TEXT_SIGNATURES = (
    (re.compile(r'\bApache License\b', re.IGNORECASE), 'Apache-2.0'),
    (re.compile(r'\b(The )?MIT License\b', re.IGNORECASE), 'MIT'),
    (re.compile(r'\bISC License\b', re.IGNORECASE), 'ISC'),
    (re.compile(r'\bBSD 3-Clause\b', re.IGNORECASE), 'BSD-3-Clause'),
    (re.compile(r'\bBSD 2-Clause\b', re.IGNORECASE), 'BSD-2-Clause'),
    # 经典 MIT 授权文本模板本身没有出现字面 "MIT" 字样的老包（如 spawn-command）；
    # 这段开场白是 MIT 协议的标准措辞，足以作为识别信号，但要单列一个不同的
    # license-status 供人工复核，不能和「package.json 明确声明」混为一谈。
    (re.compile(r'Permission is hereby granted, free of charge, to any person obtaining a copy', re.IGNORECASE), 'MIT'),
    (re.compile(r'Redistribution and use in source and binary forms.*?All rights reserved', re.IGNORECASE | re.DOTALL), 'BSD-2-Clause'),
    (re.compile(r'Apache License.*?LLVM Exceptions', re.IGNORECASE | re.DOTALL), 'Apache-2.0 WITH LLVM-exception'),
)


def sniff_license_from_text(text):
    if not text:
        return None
    for pattern, spdx in LICENSE_TEXT_SIGNATURES:
        if pattern.search(text):
            return spdx
    return None


def combine_license_texts(texts):
    """从 wheel/dist-info 提供的完整许可文本中提取保守的 SPDX 表达式。

    这里仅把可识别的全文签名作为补充事实源；无法识别时继续返回 None，
    让发布门保持 fail-closed，而不是用包名猜许可证。
    """
    expressions = []
    for text in texts:
        value = sniff_license_from_text(text)
        if value and value not in expressions:
            expressions.append(value)
    return ' AND '.join(expressions) if expressions else None


def classify_license(ecosystem, name, license_str):
    """返回 (status, detail)；status ∈ {'ok', 'exception', 'unknown', 'high_risk'}。"""
    key = (ecosystem, name.lower())
    if not license_str or license_str.strip().upper() in ('UNKNOWN', 'UNLICENSED', ''):
        if key in KNOWN_EXCEPTIONS:
            return 'exception', KNOWN_EXCEPTIONS[key]
        return 'unknown', '未声明许可证'
    if HIGH_RISK_PATTERN.search(license_str):
        if key in KNOWN_EXCEPTIONS:
            return 'exception', KNOWN_EXCEPTIONS[key]
        return 'high_risk', license_str
    return 'ok', license_str


def component_license_field(license_str):
    if not license_str:
        return []
    # 粗略拆分 "A OR B" / "A AND B"，其余按原文作为非 SPDX 自由文本许可证名处理。
    if re.match(r'^[A-Za-z0-9.\-]+$', license_str):
        return [{'license': {'id': license_str}}]
    return [{'license': {'name': license_str}}]


def find_license_text(dir_path):
    """在包目录里找常见许可证全文文件名，返回内容（找不到则 None）。"""
    candidates = [
        'LICENSE', 'LICENSE.txt', 'LICENSE.md', 'License', 'license',
        'LICENCE', 'LICENCE.txt', 'COPYING', 'COPYING.txt',
    ]
    for c in candidates:
        p = os.path.join(dir_path, c)
        if os.path.isfile(p):
            try:
                with open(p, 'r', encoding='utf-8', errors='replace') as f:
                    return f.read()
            except Exception:
                return None
    return None


# ───────────────────────── Node（客户端 / 网关，共用逻辑） ─────────────────────────

def build_node_sbom(ecosystem_label, project_dir, purl_type, license_out_dir):
    lock_path = os.path.join(project_dir, 'package-lock.json')
    pkg_path = os.path.join(project_dir, 'package.json')
    problems = []

    if not os.path.isfile(lock_path):
        return None, [f'[{ecosystem_label}] 缺失 package-lock.json：{lock_path}']
    if not os.path.isfile(pkg_path):
        return None, [f'[{ecosystem_label}] 缺失 package.json：{pkg_path}']

    try:
        with open(lock_path, encoding='utf-8') as f:
            lock = json.load(f)
    except Exception as e:
        return None, [f'[{ecosystem_label}] package-lock.json 解析失败：{e}']
    try:
        with open(pkg_path, encoding='utf-8') as f:
            pkg = json.load(f)
    except Exception as e:
        return None, [f'[{ecosystem_label}] package.json 解析失败：{e}']

    packages = lock.get('packages')
    if not isinstance(packages, dict) or not packages:
        return None, [f'[{ecosystem_label}] package-lock.json 缺少 packages 字段（需要 lockfileVersion>=2）']

    root_deps = set(pkg.get('dependencies', {}).keys()) | set(pkg.get('devDependencies', {}).keys())

    components = {}
    for key, entry in packages.items():
        if key == '' or not isinstance(entry, dict):
            continue
        if not key.startswith('node_modules/'):
            continue
        name = key.split('node_modules/')[-1]
        version = entry.get('version')
        if not version:
            continue
        nested_depth = key.count('node_modules/')
        direct = nested_depth == 1 and name in root_deps

        # 优先读磁盘上实际安装的 package.json，取真实 license/description；
        # lockfile 本身不一定带 license 字段。
        disk_pkg_path = os.path.join(project_dir, key, 'package.json')
        disk_pkg, description = None, ''
        if os.path.isfile(disk_pkg_path):
            try:
                with open(disk_pkg_path, encoding='utf-8') as f:
                    disk_pkg = json.load(f)
                description = disk_pkg.get('description') or ''
            except Exception:
                disk_pkg = None
        license_str = resolve_node_license(entry, disk_pkg)
        license_sniffed = False
        if not license_str:
            pkg_dir = os.path.join(project_dir, key)
            license_str = sniff_license_from_text(find_license_text(pkg_dir))
            license_sniffed = license_str is not None

        dedupe_key = (name, version)
        if dedupe_key in components:
            if direct:
                components[dedupe_key]['_direct'] = True
            continue

        hashes = []
        h = integrity_to_hex(entry.get('integrity'))
        if h:
            hashes.append(h)

        status, detail = classify_license(ecosystem_label, name, license_str)
        if status in ('unknown', 'high_risk'):
            problems.append(
                f'[{ecosystem_label}] {name}@{version} 许可证判定为 {status}：{detail or "(无声明)"}'
            )

        comp = {
            'type': 'library',
            'bom-ref': f'{purl_type}:{name}@{version}',
            'name': name,
            'version': version,
            'purl': f'pkg:{purl_type}/{name.replace("@", "%40", 1) if name.startswith("@") else name}@{version}',
            'scope': 'required',
            'properties': [
                {'name': 'cogni-g:direct', 'value': 'true' if direct else 'false'},
                {'name': 'cogni-g:license-status', 'value': status},
            ],
            '_direct': direct,
        }
        if license_sniffed:
            comp['properties'].append({
                'name': 'cogni-g:license-source',
                'value': 'sniffed-from-LICENSE-file-text（包本身未在 package.json/lockfile 声明 license 字段，'
                         '许可证是从磁盘 LICENSE 全文用签名式匹配推断，非发布方结构化声明，建议人工复核）',
            })
        if hashes:
            comp['hashes'] = hashes
        lic_field = component_license_field(license_str)
        if lic_field:
            comp['licenses'] = lic_field
        if entry.get('resolved'):
            comp['externalReferences'] = [{'type': 'distribution', 'url': entry['resolved']}]
        if description:
            comp['description'] = description[:200]
        components[dedupe_key] = comp

        if license_out_dir and os.path.isdir(os.path.join(project_dir, key)):
            text = find_license_text(os.path.join(project_dir, key))
            if text:
                os.makedirs(license_out_dir, exist_ok=True)
                safe_name = name.replace('/', '__')
                out_path = os.path.join(license_out_dir, f'{safe_name}-{version}.LICENSE.txt')
                if not os.path.isfile(out_path):
                    with open(out_path, 'w', encoding='utf-8', newline='\n') as f:
                        f.write(text)

    comp_list = []
    for c in components.values():
        c.pop('_direct', None)
        comp_list.append(c)
    comp_list.sort(key=lambda c: (c['name'], c['version']))

    bom = {
        'bomFormat': 'CycloneDX',
        'specVersion': '1.5',
        'version': 1,
        'serialNumber': 'urn:uuid:' + str(uuid.uuid5(UUID_NAMESPACE, f'{ecosystem_label}:{pkg.get("version")}')),
        'metadata': {
            'timestamp': now_iso(),
            'component': {
                'type': 'application',
                'name': pkg.get('name', ecosystem_label),
                'version': pkg.get('version', '0.0.0'),
            },
            'tools': [{'vendor': 'Cogni-G', 'name': 'gen-sbom.py', 'version': SCRIPT_VERSION}],
        },
        'components': comp_list,
    }
    return bom, problems


def run_npm_audit(project_dir, out_path):
    """尽力而为：npm audit 需要网络访问 registry，离线环境会失败——不 fail-closed，
    如实记录 unavailable 原因。"""
    code, stdout, stderr = run(['npm', 'audit', '--json'], cwd=project_dir)
    result = {'generated_at': now_iso(), 'exit_code': code}
    parsed = None
    if stdout.strip():
        try:
            parsed = json.loads(stdout)
        except Exception:
            parsed = None
    # npm 在 registry 不支持 audit 接口（例如走了不提供 /-/npm/v1/security/* 的
    # 内网镜像）时，仍会返回 exit!=0 且 stdout 是**可解析的 JSON**，但内容是
    # npm 自身的错误信封（{message, error, statusCode, ...}），不是真实审计报告。
    # 把这种错误信封当成 available:true 会误导后续消费者，必须用是否含
    # 'vulnerabilities' / 'metadata' 关键字段来判定它到底是不是一份真报告。
    is_real_report = isinstance(parsed, dict) and (
        'vulnerabilities' in parsed or 'metadata' in parsed
    )
    if is_real_report:
        result['available'] = True
        result['report'] = parsed
    else:
        result['available'] = False
        if isinstance(parsed, dict) and parsed.get('message'):
            result['reason'] = str(parsed['message'])[:2000]
            result['raw_error_envelope'] = parsed
        else:
            result['reason'] = stderr.strip()[:2000] or '无法解析 npm audit 输出（可能离线或 registry 不可达）'
    with open(out_path, 'w', encoding='utf-8', newline='\n') as f:
        json.dump(result, f, ensure_ascii=False, indent=2)
    return result['available']


# ───────────────────────────────── ML（Python） ─────────────────────────────────

REQ_LOCK_ENTRY_RE = re.compile(r'^([A-Za-z0-9_.\-]+)==([A-Za-z0-9_.\-+!]+)\s*\\?\s*$')
REQ_LOCK_HASH_RE = re.compile(r'--hash=sha256:([0-9a-fA-F]{64})')
REQ_LOCK_VIA_RE = re.compile(r'^\s*#\s*(via|-r )', re.IGNORECASE)


def parse_requirements_lock(path):
    """解析 `uv pip compile --generate-hashes` 风格的 requirements.lock。
    返回 {name_lower: {'name', 'version', 'hashes': [...], 'via': [...] }}。"""
    entries = {}
    cur = None
    with open(path, encoding='utf-8') as f:
        lines = f.readlines()
    i = 0
    collecting_via = False
    while i < len(lines):
        line = lines[i]
        m = REQ_LOCK_ENTRY_RE.match(line.rstrip('\n'))
        if m:
            cur = {'name': m.group(1), 'version': m.group(2), 'hashes': [], 'via': []}
            entries[m.group(1).lower()] = cur
            collecting_via = False
        elif cur is not None:
            for hm in REQ_LOCK_HASH_RE.finditer(line):
                cur['hashes'].append(hm.group(1))
            stripped = line.strip()
            if stripped.startswith('# via') or stripped.startswith('#   via'):
                collecting_via = True
                rest = stripped.split('via', 1)[-1].strip()
                if rest:
                    cur['via'].append(rest)
            elif collecting_via and stripped.startswith('#'):
                cur['via'].append(stripped.lstrip('#').strip())
            elif stripped and not stripped.startswith('#') and not stripped.startswith('--hash'):
                collecting_via = False
        i += 1
    return entries


# 直接依赖的用途注释（人工维护，仅用于 SBOM description 字段的可读性增强，
# 不作为许可证事实来源——许可证一律从 dist-info METADATA 或 requirements.lock 之外
# 独立判定，缺失即按 'unknown' 处理，不用本表兜底伪造）。
PY_PURPOSE = {
    'numpy': '数值计算基础', 'pandas': '数据表处理',
    'scikit-learn': '机器学习（OOD/聚类/PLS 等）',
    'xgboost': '梯度提升树（预测核心）', 'shap': '模型可解释性',
    'openpyxl': 'Excel 读取', 'joblib': '模型序列化',
    'scipy': '科学优化（反推/物理约束）',
    'pyinstaller': '发布构建工具（构建期，不进入运行时）',
}


def find_venv_site_packages():
    for cand in (
        os.path.join(ML_DIR, '.venv', 'Lib', 'site-packages'),
        os.path.join(ML_DIR, 'venv', 'Lib', 'site-packages'),
        os.path.join(ML_DIR, '.venv', 'lib'),
    ):
        if os.path.isdir(cand):
            return cand
    return None


def parse_metadata_license(metadata_text):
    """读取 PEP  metadata 中的许可证字段，兼容 PEP 639 的 License-Expression。"""
    license_values = []
    license_files = []
    for line in metadata_text.splitlines():
        if line.startswith('License-Expression:'):
            value = line.split(':', 1)[1].strip()
            if value:
                license_values.append(value)
        elif line.startswith('License:'):
            value = line.split(':', 1)[1].strip()
            if value and value.upper() != 'UNKNOWN':
                license_values.append(value)
        elif line.startswith('Classifier: License ::'):
            value = line.split('::', 1)[1].strip()
            if value and value not in license_values:
                license_values.append(value)
        elif line.startswith('License-File:'):
            value = line.split(':', 1)[1].strip()
            if value:
                license_files.append(value)
    return (license_values[0] if license_values else None), license_files


def is_reparse_path(path):
    """Windows reparse/junction 也必须作为不受信输入拒绝。"""
    if os.path.islink(path):
        return True
    try:
        attributes = getattr(os.stat(path, follow_symlinks=False), 'st_file_attributes', 0)
        return bool(attributes & 0x400)  # FILE_ATTRIBUTE_REPARSE_POINT
    except OSError:
        return False


def find_wheelhouse():
    """返回受控 wheelhouse；未提供时返回 None，让调用方退回 exact-version venv。"""
    raw = os.environ.get(WHEELHOUSE_ENV)
    if not raw:
        return None
    candidate = os.path.abspath(raw)
    if not os.path.isabs(raw) or not os.path.isdir(candidate) or is_reparse_path(candidate):
        raise ValueError(f'{WHEELHOUSE_ENV} 必须是普通绝对目录：{raw}')
    entries = sorted(os.listdir(candidate))
    if not entries:
        raise ValueError(f'{WHEELHOUSE_ENV} 不能为空：{candidate}')
    for entry in entries:
        full = os.path.join(candidate, entry)
        if not os.path.isfile(full) or is_reparse_path(full) or not entry.lower().endswith('.whl'):
            raise ValueError(f'{WHEELHOUSE_ENV} 只能包含普通 wheel 文件：{entry}')
    return candidate


def read_dist_info_license(site_packages, name, version):
    if not site_packages:
        return None, None
    dist_name = name.replace('-', '_')
    candidates = [
        f'{name}-{version}.dist-info',
        f'{dist_name}-{version}.dist-info',
    ]
    for c in candidates:
        meta_path = os.path.join(site_packages, c, 'METADATA')
        if os.path.isfile(meta_path):
            with open(meta_path, encoding='utf-8', errors='replace') as f:
                metadata_text = f.read()
            license_val, declared_files = parse_metadata_license(metadata_text)
            license_files = [(lf, os.path.join(site_packages, c, lf)) for lf in declared_files]
            if not license_val:
                texts = []
                for _, license_path in license_files:
                    if os.path.isfile(license_path):
                        try:
                            with open(license_path, encoding='utf-8', errors='replace') as f:
                                texts.append(f.read())
                        except OSError:
                            pass
                license_val = combine_license_texts(texts)
            dist_dir = os.path.join(site_packages, c)
            return license_val, license_files
    return None, None


def read_wheel_license(wheelhouse, name, version, expected_hashes):
    """从 hash lock 允许的 wheel 中读取精确版本的 metadata 与许可证全文。"""
    expected = {str(value).lower() for value in expected_hashes}
    package_name = name.replace('_', '-').lower()
    for filename in sorted(os.listdir(wheelhouse)):
        if not filename.lower().endswith('.whl'):
            continue
        wheel_path = os.path.join(wheelhouse, filename)
        wheel_hash = sha256_file(wheel_path)
        if not wheel_hash or (expected and wheel_hash.lower() not in expected):
            continue
        try:
            with zipfile.ZipFile(wheel_path) as archive:
                metadata_names = sorted(
                    entry for entry in archive.namelist()
                    if entry.endswith('.dist-info/METADATA') and not entry.startswith('/')
                )
                if not metadata_names:
                    continue
                metadata_name = None
                metadata_text = None
                for candidate in metadata_names:
                    candidate_text = archive.read(candidate).decode('utf-8', 'replace')
                    fields = {}
                    for line in candidate_text.splitlines():
                        if ':' in line:
                            key, value = line.split(':', 1)
                            fields.setdefault(key.strip().lower(), []).append(value.strip())
                    actual_name = (fields.get('name') or [''])[0].replace('_', '-').lower()
                    actual_version = (fields.get('version') or [''])[0]
                    if actual_name == package_name and actual_version == version:
                        metadata_name = candidate
                        metadata_text = candidate_text
                        break
                if not metadata_name or metadata_text is None:
                    continue
                license_value, declared_files = parse_metadata_license(metadata_text)
                license_texts = []
                logical_files = []
                for declared in declared_files:
                    normalized = declared.replace('\\', '/').lstrip('/')
                    candidates = [normalized, f'{metadata_name.rsplit("/", 1)[0]}/{normalized}']
                    selected = next((candidate for candidate in candidates if candidate in archive.namelist()), None)
                    if selected is None:
                        continue
                    try:
                        text = archive.read(selected).decode('utf-8', 'replace')
                    except UnicodeDecodeError:
                        text = archive.read(selected).decode('latin-1', 'replace')
                    license_texts.append(text)
                    logical_files.append((selected, text))
                if not license_value:
                    license_value = combine_license_texts(license_texts)
                return {
                    'license': license_value,
                    'files': logical_files,
                    'filename': filename,
                    'sha256': wheel_hash,
                }
        except (OSError, zipfile.BadZipFile, KeyError):
            continue
    return None


def build_ml_sbom(license_out_dir):
    lock_path = os.path.join(ML_DIR, 'requirements.lock')
    req_path = os.path.join(ML_DIR, 'requirements.txt')
    problems = []
    if not os.path.isfile(lock_path):
        return None, None, [f'[ml] 缺失 ml/requirements.lock：{lock_path}']
    if not os.path.isfile(req_path):
        return None, None, [f'[ml] 缺失 ml/requirements.txt：{req_path}']

    try:
        entries = parse_requirements_lock(lock_path)
    except Exception as e:
        return None, None, [f'[ml] requirements.lock 解析失败：{e}']
    if not entries:
        return None, None, ['[ml] requirements.lock 未解析出任何依赖条目']

    direct_names = set()
    with open(req_path, encoding='utf-8') as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith('#'):
                continue
            m = re.match(r'^([A-Za-z0-9_.\-]+)', line)
            if m:
                direct_names.add(m.group(1).lower())

    site_packages = find_venv_site_packages()
    try:
        wheelhouse = find_wheelhouse()
    except ValueError as error:
        return None, None, [f'[ml] 受控 wheelhouse 无效：{error}']
    verify = {
        'generated_at': now_iso(),
        'venv_available': site_packages is not None,
        'site_packages': site_packages,
        'wheelhouse': wheelhouse,
        'metadata_source': 'wheelhouse' if wheelhouse else 'exact-version-venv',
        'packages': [],
    }

    comp_list = []
    for name_lower, e in sorted(entries.items()):
        name, version = e['name'], e['version']
        direct = name_lower in direct_names or any('-r ml/requirements.txt' in v for v in e['via'])
        wheel_info = read_wheel_license(wheelhouse, name, version, e['hashes']) if wheelhouse else None
        if wheelhouse:
            license_str = wheel_info.get('license') if wheel_info else None
            license_files = wheel_info.get('files', []) if wheel_info else []
            metadata_found = wheel_info is not None
        else:
            license_str, license_files = read_dist_info_license(site_packages, name, version)
            metadata_found = license_str is not None or license_files is not None

        verify['packages'].append({
            'name': name, 'locked_version': version,
            'metadata_found': metadata_found,
            'license_declared': license_str,
            'wheel_filename': wheel_info.get('filename') if wheel_info else None,
            'wheel_sha256': wheel_info.get('sha256') if wheel_info else None,
        })

        status, detail = classify_license('pypi', name, license_str)
        if status in ('unknown', 'high_risk'):
            suffix = '(未找到与 requirements.lock hash 匹配的 wheel metadata)' if wheelhouse and not wheel_info else '(无声明；没有精确版本的 venv metadata)'
            problems.append(f'[ml] {name}=={version} 许可证判定为 {status}：{detail or suffix}')

        if wheelhouse and not wheel_info:
            problems.append(f'[ml] {name}=={version} 未找到 requirements.lock 允许 hash 对应的 wheel')

        hashes = [{'alg': 'SHA-256', 'content': h} for h in e['hashes']]
        comp = {
            'type': 'library',
            'bom-ref': f'pypi:{name}@{version}',
            'name': name,
            'version': version,
            'purl': f'pkg:pypi/{name}@{version}',
            'scope': 'required',
            'properties': [
                {'name': 'cogni-g:direct', 'value': 'true' if direct else 'false'},
                {'name': 'cogni-g:license-status', 'value': status},
            ],
        }
        if hashes:
            comp['hashes'] = hashes
        lic_field = component_license_field(license_str)
        if lic_field:
            comp['licenses'] = lic_field
        purpose = PY_PURPOSE.get(name_lower)
        if purpose:
            comp['description'] = purpose
        comp_list.append(comp)

        if license_out_dir and license_files:
            os.makedirs(license_out_dir, exist_ok=True)
            out_path = os.path.join(license_out_dir, f'{name}-{version}.LICENSE.txt')
            if not os.path.isfile(out_path):
                try:
                    chunks = []
                    for logical_name, source in license_files:
                        if isinstance(source, str) and os.path.isfile(source):
                            with open(source, encoding='utf-8', errors='replace') as sf:
                                text = sf.read()
                        else:
                            text = str(source)
                        chunks.append(f'===== {logical_name} =====\n{text.rstrip()}\n')
                    with open(out_path, 'w', encoding='utf-8', newline='\n') as f:
                        f.write('\n'.join(chunks))
                except (OSError, UnicodeError):
                    pass

    bom = {
        'bomFormat': 'CycloneDX',
        'specVersion': '1.5',
        'version': 1,
        'serialNumber': 'urn:uuid:' + str(uuid.uuid5(UUID_NAMESPACE, f'ml:{len(comp_list)}:{sha256_file(lock_path)}')),
        'metadata': {
            'timestamp': now_iso(),
            'component': {'type': 'application', 'name': 'cogni-g-ml-server', 'version': _read_ml_version()},
            'tools': [{'vendor': 'Cogni-G', 'name': 'gen-sbom.py', 'version': SCRIPT_VERSION}],
        },
        'components': comp_list,
    }
    return bom, verify, problems


def _read_ml_version():
    """ML 侧车没有独立 package.json；版本事实源用 release-toolchain.json（若存在）
    否则回退到根 package.json 版本号，避免手工硬编码。"""
    toolchain_path = os.path.join(ML_DIR, 'release-toolchain.json')
    if os.path.isfile(toolchain_path):
        try:
            with open(toolchain_path, encoding='utf-8') as f:
                tc = json.load(f)
            v = tc.get('version') or tc.get('ml_version')
            if v:
                return str(v)
        except Exception:
            pass
    try:
        with open(os.path.join(ROOT, 'package.json'), encoding='utf-8') as f:
            return json.load(f).get('version', '0.0.0')
    except Exception:
        return '0.0.0'


# ────────────────────────────────── provenance ──────────────────────────────────

def git_provenance():
    code, out, _ = run(['git', 'rev-parse', 'HEAD'], cwd=ROOT)
    commit = out.strip() if code == 0 else None
    code, out, _ = run(['git', 'rev-parse', '--abbrev-ref', 'HEAD'], cwd=ROOT)
    branch = out.strip() if code == 0 else None
    code, out, _ = run(['git', 'status', '--porcelain'], cwd=ROOT)
    dirty = bool(out.strip()) if code == 0 else None
    code, out, _ = run(['git', 'remote', 'get-url', 'origin'], cwd=ROOT)
    remote = out.strip() if code == 0 else None
    return {'commit': commit, 'branch': branch, 'dirty': dirty, 'remote': remote}


def toolchain_versions():
    versions = {}
    for label, cmd in (
        ('node', ['node', '--version']),
        ('npm', ['npm', '--version']),
        ('python', [sys.executable, '--version']),
    ):
        code, out, err = run(cmd, cwd=ROOT)
        versions[label] = (out or err).strip() if code == 0 else None
    return versions


# ──────────────────────────────────── main ────────────────────────────────────

def write_json(path, obj):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'w', encoding='utf-8', newline='\n') as f:
        json.dump(obj, f, ensure_ascii=False, indent=2)


def main():
    all_problems = []
    artifacts = {}

    os.makedirs(OUT_DIR, exist_ok=True)

    # 客户端
    client_dir = os.path.join(OUT_DIR, 'client')
    client_lic_dir = os.path.join(OUT_DIR, 'licenses', 'client')
    client_bom, client_problems = build_node_sbom('client', ROOT, 'npm', client_lic_dir)
    all_problems.extend(client_problems)
    if client_bom is not None:
        bom_path = os.path.join(client_dir, 'bom.cdx.json')
        write_json(bom_path, client_bom)
        audit_ok = run_npm_audit(ROOT, os.path.join(client_dir, 'npm-audit.json'))
        artifacts['client'] = {
            'bom_path': os.path.relpath(bom_path, ROOT),
            'bom_sha256': sha256_file(bom_path),
            'component_count': len(client_bom['components']),
            'npm_audit_available': audit_ok,
        }

    # 网关
    gateway_dir = os.path.join(OUT_DIR, 'gateway')
    gateway_lic_dir = os.path.join(OUT_DIR, 'licenses', 'gateway')
    gateway_bom, gateway_problems = build_node_sbom('gateway', GATEWAY_DIR, 'npm', gateway_lic_dir)
    all_problems.extend(gateway_problems)
    if gateway_bom is not None:
        bom_path = os.path.join(gateway_dir, 'bom.cdx.json')
        write_json(bom_path, gateway_bom)
        audit_ok = run_npm_audit(GATEWAY_DIR, os.path.join(gateway_dir, 'npm-audit.json'))
        artifacts['gateway'] = {
            'bom_path': os.path.relpath(bom_path, ROOT),
            'bom_sha256': sha256_file(bom_path),
            'component_count': len(gateway_bom['components']),
            'npm_audit_available': audit_ok,
        }

    # ML
    ml_dir_out = os.path.join(OUT_DIR, 'ml')
    ml_lic_dir = os.path.join(OUT_DIR, 'licenses', 'ml')
    ml_bom, ml_verify, ml_problems = build_ml_sbom(ml_lic_dir)
    all_problems.extend(ml_problems)
    if ml_bom is not None:
        bom_path = os.path.join(ml_dir_out, 'bom.cdx.json')
        write_json(bom_path, ml_bom)
        write_json(os.path.join(ml_dir_out, 'py-verify.json'), ml_verify)
        artifacts['ml'] = {
            'bom_path': os.path.relpath(bom_path, ROOT),
            'bom_sha256': sha256_file(bom_path),
            'component_count': len(ml_bom['components']),
            'venv_available': ml_verify['venv_available'],
        }

    provenance = {
        'generated_at': now_iso(),
        'script_version': SCRIPT_VERSION,
        'git': git_provenance(),
        'toolchain': toolchain_versions(),
        'artifacts': artifacts,
        'fail_closed_problem_count': len(all_problems),
    }
    write_json(os.path.join(OUT_DIR, 'provenance.json'), provenance)

    print(f'[gen-sbom] 输出目录：{OUT_DIR}')
    for eco, info in artifacts.items():
        print(f'[gen-sbom] {eco}: {info.get("component_count")} 个组件 -> {info.get("bom_path")}')

    if all_problems:
        report_path = os.path.join(OUT_DIR, 'fail-closed-report.json')
        write_json(report_path, {'generated_at': now_iso(), 'problems': all_problems})
        print(f'\n[gen-sbom] FAIL-CLOSED：{len(all_problems)} 个问题，详见 {report_path}', file=sys.stderr)
        for p in all_problems:
            print(f'  - {p}', file=sys.stderr)
        return 1

    print('[gen-sbom] 全部三套 SBOM 生成成功，未发现缺失文件或未审阅高风险许可证。')
    return 0


if __name__ == '__main__':
    sys.exit(main())
