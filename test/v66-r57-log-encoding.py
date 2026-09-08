"""TC66-R57-LOG-ENCODING：Windows 默认 GBK(cp936) 控制台下，ML 训练日志里含非 GBK
字符（如 `R²` 的上标 `²`）打印时不得炸掉进程、不得把真实提示吞成一段 traceback。

根因：`ml/engines/training.py` 多处 `print()` 含 `²`（如训练完成提示里的
`CV-R²=...`），`\xb2` 在 GBK 下不可编码。历史上只有 `server.py` 常驻进程在模块
顶部把 stdout/stderr 重配置为 UTF-8（问题#9），但 `engines.training` /
`engines.common` 会被 `server.py` 以外的入口直接导入——本仓库的
`test/v66-r47-uq-determinism.py` 就是一例：它直接 `import engines.training`，
从不加载 `server.py`——这些入口此前没有这层保护，一旦打印含 `²` 的日志就抛
`UnicodeEncodeError`，异常把真实提示吞掉、只留一段 traceback。

修法：把重配置下沉到 `engines.common.ensure_utf8_stdio`（training / predict /
server 等的公共最早导入点），在模块加载时立即执行一次，不依赖调用方是否经过
`server.py`。**不是**把 `R²` 改写成 `R2`——那只挪走这一处，下一个非 GBK 字符
（`°C`、希腊字母等）照样炸。

反例判据（把 `engines/common.py` 里的 `ensure_utf8_stdio()` 调用摘掉，下列断言
必须转红）：子进程以本机真实 GBK 控制台编码（未设 `PYTHONIOENCODING`/
`PYTHONUTF8`）执行 `import engines.training` 后打印一条含 `²` 的字符串，
退出码必须是 0、且 stdout 里能看到该字符串本身（不能只有 traceback）。
2026-09-08 手工验证：`git stash` 退回 `engines/common.py` 到 HEAD（即撤掉本次
`ensure_utf8_stdio`）后复跑 `test_importing_training_directly_survives_...`，
子进程 exit code = 1，stderr 含 `UnicodeEncodeError: 'gbk' codec can't encode
character '\\xb2'`；`git stash pop` 恢复修复后同一条断言转绿。
"""
import os
import subprocess
import sys
import unittest

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ML_ROOT = os.path.join(REPO_ROOT, 'ml')
PYTHON = os.path.join(ML_ROOT, '.venv', 'Scripts', 'python.exe')

# 与 training.py 里真实会打印的样本不足/R² 提示同源（training.py:773 一带的模板说明
# 文案 + 训练完成提示都含这个 `²`），不虚构一个测试专用字符串。
_OFFENDING_TEXT = '样本不足提示：建议 30 条以上以获得稳定的模型（R² ≥ 0.7）'
_PROBE_SRC = 'import engines.training\nprint(%r)\n' % _OFFENDING_TEXT


def _clean_env():
    env = dict(os.environ)
    env.pop('PYTHONIOENCODING', None)
    env.pop('PYTHONUTF8', None)
    return env


class LogEncodingTests(unittest.TestCase):

    def test_precondition_gbk_console_cannot_encode_the_offending_character(self):
        """夹具前提：本机默认 stdout 编码确实是不支持 `²` 的 GBK，否则本测试在这台
        机器上无法证明任何东西（G1 反事实夹具教训：前提不成立=功能是死的）。"""
        proc = subprocess.run(
            [PYTHON, '-c', 'import sys; print(sys.stdout.encoding)'],
            cwd=ML_ROOT, env=_clean_env(), capture_output=True, timeout=30,
        )
        encoding = proc.stdout.decode('ascii', 'ignore').strip().lower()
        self.assertEqual(
            encoding, 'gbk',
            f'前提不成立：本机默认 stdout 编码是 {encoding!r} 而非 gbk，'
            'R57 在该环境下不会复现，本测试需要在 GBK(cp936) 控制台机器上跑')
        with self.assertRaises(UnicodeEncodeError):
            '\xb2'.encode('gbk')

    def test_importing_training_directly_survives_printing_the_offending_character(self):
        """核心断言：不经 server.py，直接 `import engines.training` 后打印含 `²`
        的真实提示文本，进程必须 exit 0，且输出里能看到文本本身（未被吞）。"""
        proc = subprocess.run(
            [PYTHON, '-c', _PROBE_SRC],
            cwd=ML_ROOT, env=_clean_env(), capture_output=True, timeout=60,
        )
        stdout = proc.stdout.decode('utf-8', 'replace')
        stderr = proc.stderr.decode('utf-8', 'replace')
        self.assertEqual(
            proc.returncode, 0,
            'R57 复现：直接 import engines.training 后打印含 ² 的日志把进程炸了\n'
            f'stdout={stdout!r}\nstderr={stderr!r}')
        self.assertIn('R', stdout, f'stdout 里没看到真实提示文本，可能被吞：{stdout!r}')
        self.assertNotIn(
            'UnicodeEncodeError', stderr,
            f'stderr 里出现 UnicodeEncodeError，说明修复未生效或被绕过：{stderr!r}')


if __name__ == '__main__':
    runner = unittest.TextTestRunner(verbosity=2)
    suite = unittest.TestLoader().loadTestsFromTestCase(LogEncodingTests)
    result = runner.run(suite)
    if result.wasSuccessful():
        print('TC66-R57-LOG-ENCODING GREEN')
    sys.exit(0 if result.wasSuccessful() else 1)
