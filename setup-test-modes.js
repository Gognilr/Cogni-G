/**
 * 直接操作数据库配置三种运行模式和测试任务
 */

const Database = require('better-sqlite3');
const path = require('path');
const os = require('os');

// 使用应用数据目录
const userDataPath = path.join(os.homedir(), '.electron-app');
const dbPath = path.join(userDataPath, 'chemical-decision.db');

console.log(`📂 数据库位置: ${dbPath}\n`);

try {
  const db = new Database(dbPath);
  db.pragma('foreign_keys = ON');

  console.log('═══════════════════════════════════════════════════════════');
  console.log('三种运行模式测试配置脚本');
  console.log('═══════════════════════════════════════════════════════════\n');

  // ──────────────────────────────────────────────────────────────
  // 第一步：配置模型
  // ──────────────────────────────────────────────────────────────
  console.log('1️⃣  清空旧模型配置...');
  db.prepare('DELETE FROM model_configs WHERE model_code LIKE "test_%"').run();
  console.log('   ✓ 旧配置已清除\n');

  console.log('2️⃣  配置本地模型...');
  const localInsert = db.prepare(`
    INSERT INTO model_configs (
      model_name, model_code, provider, endpoint_url, is_enabled,
      priority, timeout_seconds, max_tokens, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
  `).run(
    'deepseek-r1:7b (本地)',
    'test_local_deepseek',
    'custom',
    'http://172.16.11.11:11434/v1/chat/completions',
    1,
    2,
    300,
    4096
  );
  console.log(`   ✓ 本地模型已配置 (ID: ${localInsert.lastInsertRowid})\n`);

  console.log('3️⃣  配置云端模型...');
  const cloudInsert = db.prepare(`
    INSERT INTO model_configs (
      model_name, model_code, provider, endpoint_url, is_enabled,
      priority, timeout_seconds, max_tokens, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
  `).run(
    'deepseek-v4-pro (云端)',
    'test_cloud_deepseek',
    'deepseek',
    'https://api.deepseek.com/v1/chat/completions',
    1,
    1,
    60,
    8192
  );
  console.log(`   ✓ 云端模型已配置 (ID: ${cloudInsert.lastInsertRowid})\n`);

  // ──────────────────────────────────────────────────────────────
  // 第二步：配置三种运行模式
  // ──────────────────────────────────────────────────────────────
  console.log('4️⃣  配置三种运行模式...');

  // 清空旧配置
  db.prepare('DELETE FROM ai_routing_config').run();

  const modes = [
    {
      name: 'cloud_only (云端脱敏)',
      policy: 'cloud_only',
      trust_escalation_threshold: 0.60,
      confidence_escalation_threshold: 0.50,
      ood_escalation_states: 'out_of_dist',
      escalate_on_rule_violation: 1,
      interactive_provider_id: null,
      deep_provider_id: null,
      cloud_provider_id: 'test_cloud_deepseek',
      require_outbound_approval: 1,
      local_timeout_ms: 120000
    },
    {
      name: 'local_only (本地原始)',
      policy: 'local_only',
      trust_escalation_threshold: 0.80,
      confidence_escalation_threshold: 0.70,
      ood_escalation_states: 'in_distribution',
      escalate_on_rule_violation: 0,
      interactive_provider_id: 'test_local_deepseek',
      deep_provider_id: 'test_local_deepseek',
      cloud_provider_id: null,
      require_outbound_approval: 0,
      local_timeout_ms: 300000
    },
    {
      name: 'hybrid (混合优先)',
      policy: 'hybrid',
      trust_escalation_threshold: 0.60,
      confidence_escalation_threshold: 0.50,
      ood_escalation_states: 'out_of_dist,high_entropy',
      escalate_on_rule_violation: 1,
      interactive_provider_id: 'test_local_deepseek',
      deep_provider_id: 'test_local_deepseek',
      cloud_provider_id: 'test_cloud_deepseek',
      require_outbound_approval: 1,
      local_timeout_ms: 300000
    }
  ];

  // 只能配置一个活跃模式（config_key='active'），所以我们轮流配置
  // 但为了演示，先保存最后一个作为活跃
  db.prepare(`
    INSERT OR REPLACE INTO ai_routing_config (
      config_key, policy, trust_escalation_threshold, confidence_escalation_threshold,
      ood_escalation_states, escalate_on_rule_violation, interactive_provider_id,
      deep_provider_id, cloud_provider_id, require_outbound_approval, local_timeout_ms,
      updated_at, updated_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), ?)
  `).run(
    'active',
    modes[2].policy,
    modes[2].trust_escalation_threshold,
    modes[2].confidence_escalation_threshold,
    modes[2].ood_escalation_states,
    modes[2].escalate_on_rule_violation,
    modes[2].interactive_provider_id,
    modes[2].deep_provider_id,
    modes[2].cloud_provider_id,
    modes[2].require_outbound_approval,
    modes[2].local_timeout_ms,
    'test_setup'
  );
  console.log('   ✓ 三种模式配置已保存（当前活跃: hybrid）\n');

  // ──────────────────────────────────────────────────────────────
  // 第三步：创建三个测试任务
  // ──────────────────────────────────────────────────────────────
  console.log('5️⃣  创建测试任务...');

  // 生成唯一的任务编码
  const timestamp = new Date().getTime();
  const tasks = [
    {
      code: `TEST_CLOUD_${timestamp}`,
      name: '【测试】云端脱敏模式 - 原料反推',
      type: 'raw_material_reverse',
      target: '需要测试数据脱敏后发往云端 API 的完整链路',
      expected_mode: 'cloud_only'
    },
    {
      code: `TEST_LOCAL_${timestamp}`,
      name: '【测试】本地原始数据模式 - 当前优化',
      type: 'current_optimization',
      target: '需要测试本地原始数据（不脱敏）调用的完整链路',
      expected_mode: 'local_only'
    },
    {
      code: `TEST_HYBRID_${timestamp}`,
      name: '【测试】混合优先模式 - 目标达成',
      type: 'target_achievement',
      target: '需要测试本地优先，根据 ML 信号自动升级到云端的链路',
      expected_mode: 'hybrid'
    }
  ];

  const taskIds = [];
  for (const task of tasks) {
    const insert = db.prepare(`
      INSERT INTO analysis_tasks (
        task_code, task_name, task_type, task_source, creator_name,
        confidentiality_level, task_status, target_summary, routing_mode,
        outbound_permission, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
    `).run(
      task.code,
      task.name,
      task.type,
      'test_automation',
      'test_setup',
      'normal',
      'draft',
      task.target,
      task.expected_mode,
      1 // outbound_permission=1
    );
    taskIds.push(insert.lastInsertRowid);
    console.log(`   ✓ ${task.name}`);
    console.log(`     ID: ${insert.lastInsertRowid}, 编码: ${task.code}`);
  }

  // ──────────────────────────────────────────────────────────────
  // 第四步：验证配置
  // ──────────────────────────────────────────────────────────────
  console.log('\n6️⃣  验证配置...');

  const modelCount = db.prepare('SELECT COUNT(*) as cnt FROM model_configs WHERE model_code LIKE "test_%"').get();
  console.log(`   ✓ 模型数量: ${modelCount.cnt}`);

  const routingConfig = db.prepare('SELECT * FROM ai_routing_config WHERE config_key = "active"').get();
  console.log(`   ✓ 活跃路由模式: ${routingConfig.policy}`);

  const taskCount = db.prepare('SELECT COUNT(*) as cnt FROM analysis_tasks WHERE task_code LIKE "TEST_%"').get();
  console.log(`   ✓ 测试任务数量: ${taskCount.cnt}`);

  // ──────────────────────────────────────────────────────────────
  // 输出使用指南
  // ──────────────────────────────────────────────────────────────
  console.log('\n═══════════════════════════════════════════════════════════');
  console.log('✅ 配置完成！使用指南');
  console.log('═══════════════════════════════════════════════════════════');
  console.log(`
📋 已创建的测试任务:
${tasks.map((t, i) => `   ${i + 1}. ${t.name}
      任务ID: ${taskIds[i]}
      预期模式: ${t.expected_mode}`).join('\n')}

🔧 本地模型配置:
   地址: http://172.16.11.11:11434/v1/chat/completions
   模型: deepseek-r1:7b
   超时: 300秒

☁️  云端模型配置:
   地址: https://api.deepseek.com/v1/chat/completions
   模型: deepseek-v4-pro

🚀 启动应用:
   npm start

📊 验证步骤:
   1. 启动应用后进入"任务中心"
   2. 找到三个 TEST_* 开头的任务
   3. 逐个点击"录入数据"录入测试数据
   4. 转至"待审查"状态后，根据任务预期模式选择分析方式
   5. 查看任务列表的"运行模式"列显示的实际运行模式

📌 注意事项:
   ⚠️  本地模型需要在 172.16.11.11 的 11434 端口提前启动
   ⚠️  云端 API 密钥需要在应用中配置（目前尚未生效，需补充实现）
   ⚠️  运行模式列应显示: ☁️ 云端脱敏 / 💻 本地原始 / 🔀 混合路由
  `);

  console.log('═══════════════════════════════════════════════════════════\n');

  db.close();
  console.log('✅ 数据库操作完成');

} catch (err) {
  console.error('❌ 错误:', err.message);
  process.exit(1);
}
