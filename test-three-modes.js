/**
 * 三种运行模式完整测试脚本
 * 目标：配置本地模型 + 配置三种模式 + 创建和运行三个测试任务
 */

const { app, BrowserWindow } = require('electron');
const path = require('path');
const { initDatabase, getDatabase } = require('./dist/main/database');
const { modelConfigService } = require('./dist/services/model-config-service');
const { routingPolicyRepository } = require('./dist/repositories/routing-policy-repository');
const { taskRepository } = require('./dist/repositories/task-repository');
const { processRepository } = require('./dist/repositories/process-repository');

async function setupTestEnvironment() {
  console.log('═══════════════════════════════════════════════════════════');
  console.log('三种运行模式测试环境配置');
  console.log('═══════════════════════════════════════════════════════════\n');

  // 初始化数据库
  console.log('1️⃣  初始化数据库...');
  initDatabase();
  const db = getDatabase();

  // ──────────────────────────────────────────────────────────────
  // 第一步：配置模型
  // ──────────────────────────────────────────────────────────────
  console.log('\n2️⃣  配置模型提供商...');

  // 创建或获取本地模型配置
  const localModel = {
    name: '本地 DeepSeek-R1',
    vendor: 'custom',
    model_name: 'deepseek-r1:7b',
    api_base_url: 'http://172.16.11.11:11434/v1',
    api_key: '',
    enabled: true,
    is_default: false,
    timeout_seconds: 300,
    max_tokens: 4096,
    temperature: 0.7
  };

  // 创建或获取云端模型配置
  const cloudModel = {
    name: '云端 DeepSeek-V4',
    vendor: 'deepseek',
    model_name: 'deepseek-v4-pro',
    api_base_url: 'https://api.deepseek.com/v1',
    api_key: 'sk-YOUR_API_KEY_HERE', // 需要替换为真实密钥
    enabled: true,
    is_default: true,
    timeout_seconds: 60,
    max_tokens: 8192,
    temperature: 0.7
  };

  // 在数据库中创建提供商配置
  try {
    // 清空旧配置
    db.prepare('DELETE FROM model_configs').run();

    // 插入本地模型
    const localResult = db.prepare(`
      INSERT INTO model_configs (model_name, model_code, provider, endpoint_url, api_key_encrypted,
                                 is_enabled, priority, timeout_seconds, max_tokens)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      localModel.model_name,
      'local_deepseek_r1',
      localModel.vendor,
      localModel.api_base_url,
      null, // 本地模型不需要API密钥
      1,
      2,
      localModel.timeout_seconds,
      localModel.max_tokens
    );
    console.log(`   ✓ 本地模型已配置 (ID: ${localResult.lastInsertRowid})`);

    // 插入云端模型
    const cloudResult = db.prepare(`
      INSERT INTO model_configs (model_name, model_code, provider, endpoint_url, api_key_encrypted,
                                 is_enabled, priority, timeout_seconds, max_tokens)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      cloudModel.model_name,
      'cloud_deepseek_v4',
      cloudModel.vendor,
      cloudModel.api_base_url,
      null, // API密钥加密存储（这里暂不实现）
      1,
      1,
      cloudModel.timeout_seconds,
      cloudModel.max_tokens
    );
    console.log(`   ✓ 云端模型已配置 (ID: ${cloudResult.lastInsertRowid})`);

  } catch (e) {
    console.error(`   ❌ 模型配置失败: ${e.message}`);
    return;
  }

  // ──────────────────────────────────────────────────────────────
  // 第二步：配置三种运行模式
  // ──────────────────────────────────────────────────────────────
  console.log('\n3️⃣  配置三种运行模式...');

  try {
    const configs = [
      {
        name: 'cloud_only - 云端脱敏模式',
        policy: 'cloud_only',
        trust_escalation_threshold: 0.60,
        confidence_escalation_threshold: 0.50,
        ood_escalation_states: ['out_of_dist'],
        escalate_on_rule_violation: true,
        interactive_provider_id: null,
        deep_provider_id: null,
        cloud_provider_id: 'cloud_deepseek_v4',
        require_outbound_approval: true,
        local_timeout_ms: 120000
      },
      {
        name: 'local_only - 本地原始数据模式',
        policy: 'local_only',
        trust_escalation_threshold: 0.80,
        confidence_escalation_threshold: 0.70,
        ood_escalation_states: [],
        escalate_on_rule_violation: false,
        interactive_provider_id: 'local_deepseek_r1',
        deep_provider_id: 'local_deepseek_r1',
        cloud_provider_id: null,
        require_outbound_approval: false,
        local_timeout_ms: 300000 // 本地模型响应慢，增加超时时间
      },
      {
        name: 'hybrid - 混合优先模式',
        policy: 'hybrid',
        trust_escalation_threshold: 0.60,
        confidence_escalation_threshold: 0.50,
        ood_escalation_states: ['out_of_dist', 'high_entropy'],
        escalate_on_rule_violation: true,
        interactive_provider_id: 'local_deepseek_r1',
        deep_provider_id: 'local_deepseek_r1',
        cloud_provider_id: 'cloud_deepseek_v4',
        require_outbound_approval: true,
        local_timeout_ms: 300000
      }
    ];

    for (const config of configs) {
      try {
        routingPolicyRepository.setConfig(config, 'test_setup');
        console.log(`   ✓ 模式已配置: ${config.name}`);
      } catch (e) {
        console.error(`   ❌ 配置失败 ${config.name}: ${e.message}`);
      }
    }
  } catch (e) {
    console.error(`   ❌ 运行模式配置失败: ${e.message}`);
  }

  // ──────────────────────────────────────────────────────────────
  // 第三步：创建测试任务
  // ──────────────────────────────────────────────────────────────
  console.log('\n4️⃣  创建测试任务...');

  const testTasks = [
    {
      task_code: 'TEST_CLOUD_001',
      task_name: '测试_云端脱敏模式',
      task_type: 'target_achievement',
      target_summary: '测试云端脱敏调用链路',
      routing_mode: 'cloud_only'
    },
    {
      task_code: 'TEST_LOCAL_001',
      task_name: '测试_本地原始数据模式',
      task_type: 'current_optimization',
      target_summary: '测试本地原始数据调用链路',
      routing_mode: 'local_only'
    },
    {
      task_code: 'TEST_HYBRID_001',
      task_name: '测试_混合优先模式',
      task_type: 'process_reverse',
      target_summary: '测试混合优先自动升级链路',
      routing_mode: 'hybrid'
    }
  ];

  const taskIds = [];
  for (const task of testTasks) {
    try {
      const result = db.prepare(`
        INSERT INTO analysis_tasks (
          task_code, task_name, task_type, task_source, creator_name,
          confidentiality_level, task_status, target_summary, routing_mode,
          outbound_permission, created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
      `).run(
        task.task_code,
        task.task_name,
        task.task_type,
        'test_automation',
        'test_script',
        'normal',
        'draft',
        task.target_summary,
        task.routing_mode,
        1
      );
      taskIds.push(result.lastInsertRowid);
      console.log(`   ✓ 任务已创建: ${task.task_name} (ID: ${result.lastInsertRowid}, 模式: ${task.routing_mode})`);
    } catch (e) {
      console.error(`   ❌ 任务创建失败 ${task.task_code}: ${e.message}`);
    }
  }

  // ──────────────────────────────────────────────────────────────
  // 第四步：输出配置摘要
  // ──────────────────────────────────────────────────────────────
  console.log('\n═══════════════════════════════════════════════════════════');
  console.log('配置摘要');
  console.log('═══════════════════════════════════════════════════════════');
  console.log(`
✅ 本地模型配置:
   地址: http://172.16.11.11:11434/v1
   模型: deepseek-r1:7b
   超时: 300秒（因为硬件配置低，响应慢）

✅ 三种运行模式已配置:
   1. cloud_only (云端脱敏): 所有数据脱敏后发往云端
   2. local_only (本地原始): 使用本地模型，原始数据不出网
   3. hybrid (混合优先): 本地优先，触发升级条件时转云端

✅ 三个测试任务已创建:
   1. 任务 ID: ${taskIds[0]} - cloud_only 模式测试
   2. 任务 ID: ${taskIds[1]} - local_only 模式测试
   3. 任务 ID: ${taskIds[2]} - hybrid 模式测试

📋 后续步骤:
   1. 启动应用: npm start
   2. 进入"任务中心"
   3. 分别点击三个测试任务的"录入数据"
   4. 在"待审查"状态时，根据模式选择对应的分析按钮：
      - cloud_only: 点击"脱敏预览"→"调用模型"
      - local_only: 点击"💻 本地分析"
      - hybrid: 点击"🔀 分析预览"→根据升级信号判断
   5. 观察任务列表的"运行模式"列，验证实际使用的模式

⚠️  注意:
   - 本地模型在 http://172.16.11.11:11434 需要提前启动
   - 云端模型需要有效的 API 密钥（当前为占位符）
   - 若本地模型不可用，cloud_only 测试仍可运行
  `);

  console.log('═══════════════════════════════════════════════════════════\n');
}

// 在应用准备就绪时运行
if (require.main === module) {
  app.whenReady().then(() => {
    setupTestEnvironment().then(() => {
      console.log('✅ 测试环境设置完成，请启动应用进行测试');
      process.exit(0);
    }).catch(err => {
      console.error('❌ 测试环境设置失败:', err);
      process.exit(1);
    });
  });
}

module.exports = { setupTestEnvironment };
