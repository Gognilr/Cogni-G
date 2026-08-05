# -*- coding: utf-8 -*-
"""V6.3 B1 受控 wheelhouse / PEP 639 metadata 反例门。"""
import hashlib
import importlib.util
import os
import tempfile
import zipfile
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / 'scripts' / 'gen-sbom.py'
spec = importlib.util.spec_from_file_location('cognig_gen_sbom', SCRIPT)
module = importlib.util.module_from_spec(spec)
assert spec.loader is not None
spec.loader.exec_module(module)


def write_fixture_wheel(directory: Path) -> tuple[Path, str]:
    wheel = directory / 'fixture_pkg-1.2.3-py3-none-any.whl'
    metadata = '''Metadata-Version: 2.4
Name: fixture-pkg
Version: 1.2.3
License-Expression: Apache-2.0
License-File: LICENSE
'''
    with zipfile.ZipFile(wheel, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
        archive.writestr('fixture_pkg-1.2.3.dist-info/METADATA', metadata)
        archive.writestr(
            'fixture_pkg-1.2.3.dist-info/LICENSE',
            'Apache License\nVersion 2.0, January 2004\n',
        )
        # setuptools 等真实 wheel 会带 vendor dist-info；不能因多份 metadata
        # 误选 vendor 项，主包 Name/Version 必须精确匹配。
        archive.writestr(
            'fixture_pkg/_vendor/other-9.9.9.dist-info/METADATA',
            'Metadata-Version: 2.4\nName: other\nVersion: 9.9.9\nLicense: MIT\n',
        )
    return wheel, hashlib.sha256(wheel.read_bytes()).hexdigest()


with tempfile.TemporaryDirectory(prefix='cognig-v63-b1-') as raw:
    wheelhouse = Path(raw)
    wheel, digest = write_fixture_wheel(wheelhouse)
    info = module.read_wheel_license(str(wheelhouse), 'fixture_pkg', '1.2.3', [digest])
    assert info is not None, '应读取 hash lock 允许的 wheel'
    assert info['license'] == 'Apache-2.0', info
    assert info['filename'] == wheel.name, info
    assert info['sha256'] == digest, info
    assert any(name.endswith('/LICENSE') for name, _ in info['files']), info

    assert module.read_wheel_license(
        str(wheelhouse), 'fixture_pkg', '1.2.3', ['0' * 64]
    ) is None, 'hash 不在 lock allowlist 时必须拒绝'

    old = os.environ.get(module.WHEELHOUSE_ENV)
    os.environ[module.WHEELHOUSE_ENV] = str(wheelhouse)
    try:
        assert module.find_wheelhouse() == os.path.abspath(str(wheelhouse))
    finally:
        if old is None:
            os.environ.pop(module.WHEELHOUSE_ENV, None)
        else:
            os.environ[module.WHEELHOUSE_ENV] = old

print('V6.3 B1 SBOM wheelhouse/license regression passed')
