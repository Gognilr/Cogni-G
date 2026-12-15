"""Synthetic workbook only: actual export, digest, parser and preflight, never fit or publish."""
import ast
from datetime import date
import hashlib
import io
import math
import os
from pathlib import Path
import re
import tempfile
import threading
import traceback

from openpyxl import load_workbook
import pandas as pd

path = Path(__file__).resolve().parents[1] / 'engines' / 'training.py'
module = ast.parse(path.read_text(encoding='utf-8-sig'))
engine = next(n for n in module.body if isinstance(n, ast.ClassDef) and n.name == 'TrainingEngine')
methods = {'export_template', 'validate_excel', '_excel_contract', '_read_preflight_excel', '_parse_excel_df'}
train = next(n for n in engine.body if isinstance(n, ast.FunctionDef) and n.name == 'train_from_excel')
assert any(isinstance(n, ast.Attribute) and n.attr == '_read_preflight_excel' for n in ast.walk(train))
engine.body = [n for n in engine.body if isinstance(n, ast.FunctionDef) and n.name in methods]
assert len(engine.body) == len(methods)
scope = dict(hashlib=hashlib, io=io, math=math, os=os, re=re, traceback=traceback)
exec(compile(ast.Module(body=[engine], type_ignores=[]), str(path), 'exec'), scope)

obj = scope['TrainingEngine']()
obj._process_code = 'synthetic_b'
obj._schema_override = {'feature_cols': ['prior_x'], 'label_cols': ['prior_y']}
obj._lock = threading.Lock()
obj._ml_modules = {'pd': pd}
obj.check_ml_available = lambda: True
obj._data_pool = []
config = {'feature_cols': ['x'], 'label_cols': ['y', 'z'], 'model_type': 'pls', 'config_revision': 2}
schema = obj._excel_contract(config)
with tempfile.TemporaryDirectory() as d:
    template = Path(d) / 'template.xlsx'
    report = obj.export_template(str(template), ['x'], ['y', 'z'], {'x': {'cn': '输入', 'unit': 'kg'}})
    assert report['ok'] and report['sample_count'] == 0
    target = Path(d) / 'read.xlsx'

    def fresh():
        book = load_workbook(template)
        sheet = book.active
        assert [cell.value for cell in sheet[1]] == ['x', 'y', 'z']
        for i in range(7):
            sheet.append([i, i + 1, i + 2])
        return book, sheet

    def check(book):
        book.save(target)
        book.close()
        digest = hashlib.sha256(target.read_bytes()).hexdigest()
        return obj.validate_excel(str(target), digest, config), digest

    book, sheet = fresh()
    sheet['C9'] = None
    sheet['C10'] = None
    result, sha = check(book)
    assert result['ok'] and result['enough'] and result['trainable'] == result['total'] == 7, result
    assert result['file_sha256'] == sha and result['process_code'] == 'synthetic_b'
    frame, _ = obj._read_preflight_excel(str(target), sha, pd, schema)
    assert frame.iloc[0]['x'] == 0 and frame.iloc[-1]['x'] == 6 and frame['z'].isna().sum() == 2
    print('PASS Q139 TEMPLATE ROUNDTRIP ZERO TAIL AND SPARSE SECOND TARGET')

    book, sheet = fresh()
    for row in (8, 9, 10):
        sheet.cell(row=row, column=3).value = None
    result, _ = check(book)
    assert result['ok'] and result['trainable'] == 7 and not result['enough'], result
    for name in ('blank', 'duplicate', 'wrong_process'):
        book, sheet = fresh()
        sheet['B1'] = {'blank': None, 'duplicate': 'x', 'wrong_process': 'prior_y'}[name]
        result, _ = check(book)
        assert not result.get('enough'), (name, result)
    print('PASS Q139 HEADERS AND PER TARGET MINIMUM')

    for name in ('bool_target', 'bool_feature', 'missing_rows', 'numeric_text', 'missing_hint', 'error', 'date', 'formula', 'extra'):
        book, sheet = fresh()
        if name == 'bool_target':
            for row in range(4, 11):
                sheet.cell(row=row, column=2).value = bool(row % 2)
        elif name == 'bool_feature':
            sheet['A10'] = False
        elif name == 'missing_rows':
            sheet.delete_rows(2, 2)
        elif name == 'numeric_text':
            sheet['B3'] = '1.25'
        elif name == 'missing_hint':
            sheet['B3'] = None
        elif name == 'extra':
            sheet['D10'] = 1
        else:
            sheet['B10'] = {'error': '#DIV/0!', 'date': date(2026, 12, 12), 'formula': '=1+2'}[name]
        result, sha = check(book)
        assert result['ok'] is False and not result.get('enough'), (name, result)
        try:
            obj._read_preflight_excel(str(target), sha, pd, schema)
        except ValueError:
            continue
        raise AssertionError('shared parser accepted ' + name)
    assert obj._data_pool == [] and obj._schema_override['feature_cols'] == ['prior_x']
    print('PASS Q139 BOOLEAN AND TEMPLATE ROWS FAIL CLOSED')
