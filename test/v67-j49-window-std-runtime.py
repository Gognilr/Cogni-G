# -*- coding: utf-8 -*-
"""V6.7 J49 · 运行时特征提取必须四层都读窗口统计（TC67-J49-RUNTIME）。

与 JS 侧 test/v67-j49-window-std-coverage.js 配对：
  - JS 侧证明"上下文包里每层都放得下、取得到 std，且 std 不外发"；
  - 本文件证明"运行时特征提取真的把四层的均值与 `{field}__std` 都抽了出来"。
    走的是真实 `_extract_feature_row` 入口，不抄实现自证。

缺陷原状：只有 layer3 被读。窗统计落任务按图谱节点类型分流成四层
（device→layer3 / source→layer2 / sink→layer5 / sample→layer4），
于是原料、产品、中间产物三层的 `__std` 与中间产物层的均值在预测侧恒缺
⇒ 首客真机 47 个特征列取到 27 列，模型直接 ABSTAIN。

运行：.\\ml\\.venv\\Scripts\\python.exe test\\v67-j49-window-std-runtime.py（仓库根目录）。
"""
import os
import sys
import tempfile

# 模型目录必须在导入 engines 之前指向临时目录（common.py 导入期读 ML_MODEL_DIR）。
os.environ['ML_MODEL_DIR'] = tempfile.mkdtemp(prefix='j49-model-')
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'ml'))

# 四条落表分支各一个字段：层 → (field_code, 均值, 标准差)
LAYERS = {
    'layer2_raw_material': ('j49_source_flow', 120.25, 3.5),
    'layer3_process_dynamic': ('j49_device_temp', 511.5, 2.25),
    'layer4_intermediate': ('j49_sample_ratio', 6.5, 0.125),
    'layer5_product_quality': ('j49_sink_ron', 92.75, 0.45),
}


def build_context(include_std=True, include_layers=None):
    """按上下文包的真实形状造四层；include_layers 为 None 表示四层全给。"""
    keep = set(include_layers) if include_layers is not None else set(LAYERS)

    def std_of(layer):
        return {'fluctuation_value': LAYERS[layer][2]} if include_std else {}

    ctx = {}
    if 'layer2_raw_material' in keep:
        code, mean, _ = LAYERS['layer2_raw_material']
        ctx['layer2_raw_material'] = [{'metrics': [dict(
            {'field_code': code, 'value': mean}, **std_of('layer2_raw_material'))]}]
    if 'layer3_process_dynamic' in keep:
        code, mean, _ = LAYERS['layer3_process_dynamic']
        ctx['layer3_process_dynamic'] = [{'stages': [{'units': [{'metrics': [dict(
            {'field_code': code, 'actual_value': mean}, **std_of('layer3_process_dynamic'))]}]}]}]
    if 'layer4_intermediate' in keep:
        code, mean, _ = LAYERS['layer4_intermediate']
        ctx['layer4_intermediate'] = [dict(
            {'result_code': code, 'current_value': mean}, **std_of('layer4_intermediate'))]
    if 'layer5_product_quality' in keep:
        code, mean, _ = LAYERS['layer5_product_quality']
        ctx['layer5_product_quality'] = [dict(
            {'field_code': code, 'actual_value': mean}, **std_of('layer5_product_quality'))]
    return ctx


def tc_all_four_layers():
    """四层的均值与 __std 都必须抽得出来。"""
    from engines.common import _extract_feature_row
    from engines.window_feature_schema import WINDOW_STD_SUFFIX
    row = _extract_feature_row(build_context())
    missing = []
    for layer, (code, mean, std) in LAYERS.items():
        if row.get(code) != mean:
            missing.append('%s: 均值取不到（%s，实际 %r）' % (layer, code, row.get(code)))
        if row.get(code + WINDOW_STD_SUFFIX) != std:
            missing.append('%s: %s%s 取不到（实际 %r）'
                           % (layer, code, WINDOW_STD_SUFFIX, row.get(code + WINDOW_STD_SUFFIX)))
    assert not missing, (
        '运行时特征提取必须四层都读窗统计，否则这些列在预测侧恒缺、模型恒判特征缺失：\n  '
        + '\n  '.join(missing))


def tc_each_layer_is_load_bearing():
    """逐层拿掉一层，那一层的两列就必须同时消失——证明四条读取分支各自真的在承重。

    没有这一条，上面那条在"某一层其实由别处兜底"时会变成恒真。
    """
    from engines.common import _extract_feature_row
    from engines.window_feature_schema import WINDOW_STD_SUFFIX
    for layer, (code, _mean, _std) in LAYERS.items():
        others = [name for name in LAYERS if name != layer]
        row = _extract_feature_row(build_context(include_layers=others))
        assert code not in row, (
            '拿掉 %s 之后 %s 仍然取得到，说明它不是由这一层提供的，本门的分层断言失去依据'
            % (layer, code))
        assert (code + WINDOW_STD_SUFFIX) not in row, (
            '拿掉 %s 之后 %s%s 仍然取得到，同上' % (layer, code, WINDOW_STD_SUFFIX))


def tc_missing_std_is_reported_not_filled():
    """包里没有 std 时就是没有——不得凭空造一个（填充是下游 schema 对齐阶段的事）。"""
    from engines.common import _extract_feature_row
    from engines.window_feature_schema import WINDOW_STD_SUFFIX
    row = _extract_feature_row(build_context(include_std=False))
    for layer, (code, mean, _std) in LAYERS.items():
        assert row.get(code) == mean, '%s: 去掉 std 不应影响均值' % layer
        assert (code + WINDOW_STD_SUFFIX) not in row, (
            '%s: 上下文包没给 std 时不得凭空产出 %s%s' % (layer, code, WINDOW_STD_SUFFIX))


def main():
    cases = [tc_all_four_layers, tc_each_layer_is_load_bearing, tc_missing_std_is_reported_not_filled]
    for case in cases:
        case()
        print('  OK %s' % case.__name__)
    print('v67-j49-window-std-runtime: %d/%d passed' % (len(cases), len(cases)))


if __name__ == '__main__':
    main()
