# -*- mode: python ; coding: utf-8 -*-
# PyInstaller 打包规格文件
# 运行方式：在 ml/ 目录下执行 pyinstaller ml_server.spec
# 输出：ml/dist/ml_server[.exe]（无需 Python 环境的独立可执行文件）

from PyInstaller.utils.hooks import collect_all

block_cipher = None

# ── 关键修复：用 collect_all 收集"带原生 DLL / 数据文件"的科学计算包 ──────────────
# 仅靠 hiddenimports 只能让 PyInstaller 找到 .py 模块，但 xgboost / scipy / sklearn /
# shap 依赖编译好的原生库（如 xgboost.dll、scipy 的 .pyd / .dll、sklearn 的 .pyd）和
# 版本/资源数据文件。若不显式 collect_all，打出的 exe 运行时会报
# "XGBoostLibraryNotFound: Cannot find xgboost.dll" 之类错误（ML 服务直接离线）。
# collect_all 同时返回 (datas, binaries, hiddenimports)，把原生库一并打进 exe。
_collect_datas = []
_collect_binaries = []
_collect_hidden = []
for _pkg in ['xgboost', 'scipy', 'sklearn', 'shap', 'numpy', 'pandas', 'joblib', 'openpyxl']:
    _d, _b, _h = collect_all(_pkg)
    _collect_datas += _d
    _collect_binaries += _b
    _collect_hidden += _h

a = Analysis(
    ['server.py'],
    pathex=['.'],
    binaries=_collect_binaries,
    datas=_collect_datas,
    hiddenimports=_collect_hidden + [
        'numpy',
        'pandas',
        'sklearn',
        'sklearn.ensemble',
        'sklearn.model_selection',
        'sklearn.preprocessing',
        'sklearn.metrics',
        'xgboost',
        'shap',
        'scipy',
        'scipy.optimize',
        'joblib',
        'openpyxl',
        'flask',
        'waitress',
    ],
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    # ── 关键修复：排除「可选重型 ML 框架」防止打包崩溃 + 瘦身 ──────────────────────
    # server.py 里的 OCR（paddleocr）/ 句向量（sentence_transformers）/ CoolProp /
    # lightgbm 全部用 try/except 惰性导入，缺失即优雅降级（功能关闭，核心 ML 不受影响）。
    # 它们从未被 collect_all 显式收集（上面只收 8 个核心包），但 PyInstaller 的依赖图
    # 仍会顺着 paddleocr→paddle/cv2/onnxruntime、sentence_transformers→torch/transformers
    # 把这些巨型框架拖进分析。其中 onnxruntime 的 PyInstaller hook 会在隔离子进程里
    # `import onnxruntime`，在本机会触发 Python **致命崩溃**（faulthandler C 栈），
    # 让打包随机以 exit 1 失败。显式 exclude 这些分支后，分析图剪枝、onnxruntime hook
    # 不再运行 → 打包确定性成功，体积/耗时大幅下降，且不丢任何已能用的功能。
    excludes=[
        'matplotlib', 'tkinter', 'PyQt5', 'PySide2',
        # OCR 链（paddleocr 可选，未装即降级）
        'paddle', 'paddleocr', 'paddlex', 'paddle2onnx', 'cv2',
        # ONNX 运行时（onnxruntime import 在本机致命崩溃，是 exit 1 主因）
        'onnxruntime', 'onnx',
        # 句向量链（sentence_transformers 可选，未装即降级为 TF-IDF）
        'torch', 'torchvision', 'transformers', 'sentence_transformers',
        'tokenizers', 'safetensors', 'huggingface_hub',
    ],
    win_no_prefer_redirects=False,
    win_private_assemblies=False,
    cipher=block_cipher,
    noarchive=False,
)

pyz = PYZ(a.pure, a.zipped_data, cipher=block_cipher)

# ── onedir 模式（替代 onefile）──────────────────────────────────────────────
# 原 onefile 把全部依赖压成单个 ~470MB exe，每次启动都要解压到 _MEI 临时目录
# （冷启动 20~30s），慢且易触发"还没起来就被健康检查超时杀掉"的重启循环。
# 改为 onedir：EXE 只含引导器（exclude_binaries=True），所有 DLL/数据由 COLLECT
# 落到 dist/ml_server/ 文件夹与 exe 并排放置，运行时直接加载、免解压，冷启动 1~2s。
exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name='ml_server',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    # UPX 压缩对含原生 DLL 的科学计算包有时会损坏库文件（xgboost.dll 解压失败），关闭。
    upx=False,
    upx_exclude=[],
    runtime_tmpdir=None,
    console=True,   # 保持 console 模式，便于日志输出到 Electron 主进程
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
    icon=None,
)

coll = COLLECT(
    exe,
    a.binaries,
    a.zipfiles,
    a.datas,
    strip=False,
    upx=False,
    upx_exclude=[],
    name='ml_server',   # 输出目录 dist/ml_server/（内含 ml_server.exe + 依赖）
)
