#!/bin/bash
# ========================================================================
# 工智策 ML 服务打包脚本（Linux / macOS）
# 用途：将 server.py 打包为 dist/ml_server 可执行文件
# 用法：chmod +x build_ml.sh && ./build_ml.sh
# ========================================================================

set -e
echo "[工智策 ML 打包] 开始打包 ML 服务..."

# 检查 PyInstaller
if ! command -v pyinstaller &> /dev/null; then
    echo "[错误] 未找到 pyinstaller，请先运行: pip install pyinstaller"
    exit 1
fi

# 清理旧产物
rm -rf dist build

# 安装依赖
echo "[依赖] 安装 requirements.txt 中的依赖..."
pip install -r requirements.txt -q

echo "[打包] 运行 PyInstaller..."
pyinstaller ml_server.spec --clean --noconfirm

# 检查结果
if [ -f "dist/ml_server" ]; then
    chmod +x dist/ml_server
    echo ""
    echo "[成功] 打包完成！"
    echo "  输出文件: $(pwd)/dist/ml_server"
    SIZE=$(du -sh dist/ml_server | cut -f1)
    echo "  文件大小: $SIZE"
else
    echo "[错误] 打包失败，未找到 dist/ml_server"
    exit 1
fi
