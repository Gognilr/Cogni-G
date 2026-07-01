#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
三种运行模式测试配置脚本 (SQLite 版)
"""

import sqlite3
import os
import sys
from pathlib import Path
from datetime import datetime

# 修复Windows编码问题
import io
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')

# 确定数据库路径
if sys.platform == 'win32':
    # Windows 用户数据目录
    appdata_roaming = os.getenv('APPDATA')
    appdata_local = os.getenv('LOCALAPPDATA')
    if not appdata_roaming:
        appdata_roaming = str(Path.home() / 'AppData' / 'Roaming')
    if not appdata_local:
        appdata_local = str(Path.home() / 'AppData' / 'Local')
    # 尝试多个可能的路径（优先 Roaming）
    possible_paths = [
        os.path.join(appdata_roaming, 'chemical-process-decision-client', 'chemical-decision.db'),
        os.path.join(appdata_local, 'Cogni-G', 'chemical-decision.db'),
        os.path.join(appdata_local, 'chemical-decision.db'),
        os.path.join(str(Path.home()), '.electron-app', 'chemical-decision.db'),
    ]
else:
    possible_paths = [
        os.path.expanduser('~/.config/Cogni-G/chemical-decision.db'),
        os.path.expanduser('~/.electron-app/chemical-decision.db'),
    ]

db_path = None
for path in possible_paths:
    if os.path.exists(path):
        db_path = path
        break

if not db_path:
    # 使用第一个路径作为默认
    db_path = possible_paths[0]
    print(f"⚠️  数据库不存在，将创建: {db_path}")
    os.makedirs(os.path.dirname(db_path), exist_ok=True)

print(f"📂 数据库位置: {db_path}\n")

try:
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    cursor = conn.cursor()

    print('═' * 60)
    print('三种运行模式测试配置脚本')
    print('═' * 60)

    # ──────────────────────────────────────────────────────────────
    # 第一步：配置模型
    # ──────────────────────────────────────────────────────────────
    print('\n1️⃣  清空旧模型配置...')
    cursor.execute('DELETE FROM model_configs WHERE model_code LIKE "test_%"')
    conn.commit()
    print('   ✓ 旧配置已清除')

    print('\n2️⃣  配置本地模型...')
    cursor.execute('''
        INSERT INTO model_configs (
            model_name, model_code, provider, endpoint_url, is_enabled,
            priority, timeout_seconds, max_tokens, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
    ''', (
        'deepseek-r1:7b (本地)',
        'test_local_deepseek',
        'custom',
        'http://172.16.11.11:11434/v1/chat/completions',
        1,
        2,
        300,
        4096
    ))
    local_id = cursor.lastrowid
    conn.commit()
    print(f'   ✓ 本地模型已配置 (ID: {local_id})')

    print('\n3️⃣  配置云端模型...')
    cursor.execute('''
        INSERT INTO model_configs (
            model_name, model_code, provider, endpoint_url, is_enabled,
            priority, timeout_seconds, max_tokens, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
    ''', (
        'deepseek-v4-pro (云端)',
        'test_cloud_deepseek',
        'deepseek',
        'https://api.deepseek.com/v1/chat/completions',
        1,
        1,
        60,
        8192
    ))
    cloud_id = cursor.lastrowid
    conn.commit()
    print(f'   ✓ 云端模型已配置 (ID: {cloud_id})')

    # ──────────────────────────────────────────────────────────────
    # 第二步：配置三种运行模式
    # ──────────────────────────────────────────────────────────────
    print('\n4️⃣  配置三种运行模式...')

    # 清空旧配置
    cursor.execute('DELETE FROM ai_routing_config')
    conn.commit()

    modes = [
        {
            'name': 'cloud_only (云端脱敏)',
            'policy': 'cloud_only',
            'trust_escalation_threshold': 0.60,
            'confidence_escalation_threshold': 0.50,
            'ood_escalation_states': 'out_of_dist',
            'escalate_on_rule_violation': 1,
            'interactive_provider_id': None,
            'deep_provider_id': None,
            'cloud_provider_id': 'test_cloud_deepseek',
            'require_outbound_approval': 1,
            'local_timeout_ms': 120000
        },
        {
            'name': 'local_only (本地原始)',
            'policy': 'local_only',
            'trust_escalation_threshold': 0.80,
            'confidence_escalation_threshold': 0.70,
            'ood_escalation_states': 'in_distribution',
            'escalate_on_rule_violation': 0,
            'interactive_provider_id': 'test_local_deepseek',
            'deep_provider_id': 'test_local_deepseek',
            'cloud_provider_id': None,
            'require_outbound_approval': 0,
            'local_timeout_ms': 300000
        },
        {
            'name': 'hybrid (混合优先)',
            'policy': 'hybrid',
            'trust_escalation_threshold': 0.60,
            'confidence_escalation_threshold': 0.50,
            'ood_escalation_states': 'out_of_dist,high_entropy',
            'escalate_on_rule_violation': 1,
            'interactive_provider_id': 'test_local_deepseek',
            'deep_provider_id': 'test_local_deepseek',
            'cloud_provider_id': 'test_cloud_deepseek',
            'require_outbound_approval': 1,
            'local_timeout_ms': 300000
        }
    ]

    # 只能配置一个活跃模式（config_key='active'），所以轮流演示
    # 最后将hybrid作为活跃模式
    cursor.execute('''
        INSERT OR REPLACE INTO ai_routing_config (
            config_key, policy, trust_escalation_threshold, confidence_escalation_threshold,
            ood_escalation_states, escalate_on_rule_violation, interactive_provider_id,
            deep_provider_id, cloud_provider_id, require_outbound_approval, local_timeout_ms,
            updated_at, updated_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), ?)
    ''', (
        'active',
        modes[2]['policy'],
        modes[2]['trust_escalation_threshold'],
        modes[2]['confidence_escalation_threshold'],
        modes[2]['ood_escalation_states'],
        modes[2]['escalate_on_rule_violation'],
        modes[2]['interactive_provider_id'],
        modes[2]['deep_provider_id'],
        modes[2]['cloud_provider_id'],
        modes[2]['require_outbound_approval'],
        modes[2]['local_timeout_ms'],
        'test_setup'
    ))
    conn.commit()
    print('   ✓ 三种模式配置已保存（当前活跃: hybrid）')

    # ──────────────────────────────────────────────────────────────
    # 第三步：创建三个测试任务
    # ──────────────────────────────────────────────────────────────
    print('\n5️⃣  创建测试任务...')

    timestamp = int(datetime.now().timestamp() * 1000)
    tasks = [
        {
            'code': f'TEST_CLOUD_{timestamp}',
            'name': '【测试】云端脱敏模式 - 原料反推',
            'type': 'raw_material_reverse',
            'target': '需要测试数据脱敏后发往云端 API 的完整链路',
            'expected_mode': 'cloud_only'
        },
        {
            'code': f'TEST_LOCAL_{timestamp}',
            'name': '【测试】本地原始数据模式 - 当前优化',
            'type': 'current_optimization',
            'target': '需要测试本地原始数据（不脱敏）调用的完整链路',
            'expected_mode': 'local_only'
        },
        {
            'code': f'TEST_HYBRID_{timestamp}',
            'name': '【测试】混合优先模式 - 目标达成',
            'type': 'target_achievement',
            'target': '需要测试本地优先，根据 ML 信号自动升级到云端的链路',
            'expected_mode': 'hybrid'
        }
    ]

    task_ids = []
    for task in tasks:
        cursor.execute('''
            INSERT INTO analysis_tasks (
                task_code, task_name, task_type, task_source, creator_name,
                confidentiality_level, task_status, target_summary, routing_mode,
                outbound_permission, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
        ''', (
            task['code'],
            task['name'],
            task['type'],
            'test_automation',
            'test_setup',
            'normal',
            'draft',
            task['target'],
            task['expected_mode'],
            1  # outbound_permission=1
        ))
        task_id = cursor.lastrowid
        task_ids.append(task_id)
        conn.commit()
        print(f"   ✓ {task['name']}")
        print(f"     ID: {task_id}, 编码: {task['code']}")

    # ──────────────────────────────────────────────────────────────
    # 第四步：验证配置
    # ──────────────────────────────────────────────────────────────
    print('\n6️⃣  验证配置...')

    cursor.execute('SELECT COUNT(*) as cnt FROM model_configs WHERE model_code LIKE "test_%"')
    model_count = cursor.fetchone()['cnt']
    print(f'   ✓ 模型数量: {model_count}')

    cursor.execute('SELECT * FROM ai_routing_config WHERE config_key = "active"')
    routing_config = cursor.fetchone()
    if routing_config:
        print(f'   ✓ 活跃路由模式: {routing_config["policy"]}')

    cursor.execute('SELECT COUNT(*) as cnt FROM analysis_tasks WHERE task_code LIKE "TEST_%"')
    task_count = cursor.fetchone()['cnt']
    print(f'   ✓ 测试任务数量: {task_count}')

    # ──────────────────────────────────────────────────────────────
    # 输出使用指南
    # ──────────────────────────────────────────────────────────────
    print('\n' + '═' * 60)
    print('✅ 配置完成！使用指南')
    print('═' * 60)

    print('\n📋 已创建的测试任务:')
    for i, (task, task_id) in enumerate(zip(tasks, task_ids)):
        print(f"   {i + 1}. {task['name']}")
        print(f"      任务ID: {task_id}")
        print(f"      预期模式: {task['expected_mode']}")

    print('\n🔧 本地模型配置:')
    print('   地址: http://172.16.11.11:11434/v1/chat/completions')
    print('   模型: deepseek-r1:7b')
    print('   超时: 300秒')

    print('\n☁️  云端模型配置:')
    print('   地址: https://api.deepseek.com/v1/chat/completions')
    print('   模型: deepseek-v4-pro')

    print('\n🚀 启动应用:')
    print('   npm start')

    print('\n📊 验证步骤:')
    print('   1. 启动应用后进入"任务中心"')
    print('   2. 找到三个 TEST_* 开头的任务')
    print('   3. 逐个点击"录入数据"录入测试数据')
    print('   4. 转至"待审查"状态后，根据任务预期模式选择分析方式')
    print('   5. 查看任务列表的"运行模式"列显示的实际运行模式')

    print('\n📌 注意事项:')
    print('   ⚠️  本地模型需要在 172.16.11.11 的 11434 端口提前启动')
    print('   ⚠️  云端 API 密钥需要在应用中配置')
    print('   ⚠️  运行模式列应显示: ☁️ 云端脱敏 / 💻 本地原始 / 🔀 混合路由')

    print('\n' + '═' * 60 + '\n')

    conn.close()
    print('✅ 数据库操作完成')

except Exception as e:
    print(f'\n❌ 错误: {str(e)}')
    import traceback
    traceback.print_exc()
    sys.exit(1)
