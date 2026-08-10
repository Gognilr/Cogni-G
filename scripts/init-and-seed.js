'use strict';
/**
 * 全链路测试初始化脚本
 * 1. 初始化/重置 DB
 * 2. 导入旗舰版许可证
 * 3. 写入管理员用户（admin / Admin@123456）
 * 4. 运行针状焦种子数据
 *
 * 运行: npx electron scripts/init-and-seed.js
 */
const { app } = require('electron');
const path = require('path');

// 旗舰版许可证（11 键）。
// ⚠ 这里曾内嵌 2026-06-05 签发的 **8 键**旧证，缺 `econ.advanced` / `scaleup` / `doe`——
//   而渲染层语义是「有有效证 = 按 features 白名单显隐」，漏键 = 对应入口静默消失、不报错。
//   现象就是「左侧放大推演菜单没了」，而且每跑一次本脚本就把坑重挖一遍。
//   新增 LicenseFeature 时，这份内嵌证必须与 `scripts/make-license.js` 的 features 清单同步重签。
const LICENSE_JSON = `{
  "payload": "eyJ2ZXJzaW9uIjoxLCJ0aWVyIjoiZmxhZ3NoaXAiLCJsaWNlbnNlZSI6IuW3peaZuuetlumXreeOr+a1i+ivleaOiOadgyIsImZlYXR1cmVzIjpbIm1sLnRyYWluIiwib2ZmbGluZS5jZHAiLCJtdWx0aS5tb2RlbC5kaXNwYXRjaCIsImNhdXNhbC5kYWciLCJjb2duaWdyYXBoLmVkaXQiLCJncmFwaHJhZy5pbmZlcmVuY2UiLCJkeGYuaW1wb3J0IiwiYWN0aXZlLnNhbXBsaW5nIiwiZWNvbi5hZHZhbmNlZCIsInNjYWxldXAiLCJkb2UiXSwiaXNzdWVkX2F0IjoiMjAyNi0wNy0yMFQwNjoxODoyOS4wMjhaIiwiZXhwaXJlc19hdCI6IjIwMjctMDctMjBUMjM6NTk6NTkuMDAwWiIsImdyYWNlX2RheXMiOjMwLCJhdXRob3JpemVkX3BhY2tzIjpbIioiXX0=",
  "signature": "yxLZsViEzTCuabYRrGRubVorLMeVk6vS7+ieqZg/MtFsYYoWHS4ImU67TRlBimAHwVcBqO8Xc2AxAYYcew8fAw=="
}`;

// userData 目录必须与应用**同源解析**，不能再写死目录名。
// 这里曾硬编码 `chemical-process-decision-client`——那是 V6.4 A1 改名之前的目录，
// 今天跑一次就会往一个应用根本不会打开的目录里灌种子，然后得出"种子跑了但界面还是空的"。
// A2 指针（数据目录被搬到别的盘）同样要跟随，否则种子写进默认目录、应用读的却是配置目录。
const { resolveProductName } = require(path.join(__dirname, '..', 'dist', 'main', 'product-identity'));
const { applyConfiguredDataDirAtStartup } = require(path.join(__dirname, '..', 'dist', 'main', 'data-location'));
app.setPath('userData', path.join(app.getPath('appData'), resolveProductName()));
applyConfiguredDataDirAtStartup();
app.commandLine.appendSwitch('disable-gpu');

const C = {
  reset:'\x1b[0m', bold:'\x1b[1m',
  green:'\x1b[32m', red:'\x1b[31m', yellow:'\x1b[33m', cyan:'\x1b[36m', gray:'\x1b[90m',
};
const ok   = m => console.log(`  \x1b[32m✓\x1b[0m ${m}`);
const fail = (m,e) => { console.log(`  \x1b[31m✗\x1b[0m ${m}`); if(e) console.log(`     \x1b[33m↳ ${String(e).slice(0,300)}\x1b[0m`); };
const info = m => console.log(`  \x1b[36mℹ\x1b[0m ${m}`);
const head = m => console.log(`\x1b[1m── ${m} ──\x1b[0m`);

app.whenReady().then(async () => {
  const R = path.join(__dirname, '..');
  const dbMod = require(path.join(R, 'dist/main/database'));

  // ⛔ 本脚本 Step 2 会 `DELETE FROM analysis_tasks` 等十余张业务表。
  // 在目录名写死成已废弃的 `chemical-process-decision-client` 的年代，它打的是一个
  // 应用根本不会打开的空目录，跑错了也没人受伤；改为与应用同源解析之后，它对准的是
  // **你正在用的那个库**。所以这里补一道显式闸：先把目标目录和将被清空的行数打出来，
  // 没有 `COGNIG_SEED_CONFIRM=1` 一律不动手。
  const targetDir = app.getPath('userData');
  head('目标数据目录');
  info(targetDir);
  if (process.env.COGNIG_SEED_CONFIRM !== '1') {
    try {
      dbMod.initDatabase();
      const probe = dbMod.getDatabase();
      const n = (t) => { try { return probe.prepare(`SELECT COUNT(*) c FROM ${t}`).get().c; } catch { return '?'; } };
      fail(`该目录现有 analysis_tasks=${n('analysis_tasks')}、recommendations=${n('recommendations')}、users=${n('users')} —— 它们会被清空`);
      probe.close();
    } catch (e) { fail('无法读取目标库以核对将被清空的数据', e); }
    info('确认无误后加环境变量重跑：COGNIG_SEED_CONFIRM=1 npx electron scripts/init-and-seed.js');
    process.exit(2);
  }

  try {
    // ── Step 1: 初始化 DB ────────────────────────────────────────────────────
    head('Step 1: 初始化数据库');
    dbMod.initDatabase();
    const db = dbMod.getDatabase();
    ok('DB 已初始化');

    // ── Step 2: 清空旧数据（保留表结构）────────────────────────────────────
    head('Step 2: 清空旧业务数据');
    const CLEAR_TABLES = [
      'recommendations', 'execution_feedbacks', 'case_reviews',
      'task_raw_material_metric_values', 'task_raw_materials',
      'task_process_metric_values', 'task_stage_result_values',
      'task_product_result_values', 'task_process_units',
      'task_process_stages', 'task_device_areas',
      'task_model_results', 'external_call_audits',
      'restore_audit_logs', 'decision_snapshots',
      'distillation_corpus', 'rule_check_logs',
      'task_similarity_cache', 'task_export_logs',
      'analysis_tasks',
      'cp_graph_node_metrics', 'cp_graph_edges', 'cp_graph_nodes',
      'cp_graph_area_defs', 'cp_graph_stage_defs',
      'field_dictionary',
      'causal_edges',
    ];
    for (const t of CLEAR_TABLES) {
      try {
        db.prepare(`DELETE FROM ${t}`).run();
        ok(`已清空 ${t}`);
      } catch(e) {
        fail(`清空 ${t}`, e.message);
      }
    }

    // ── Step 3: 导入旗舰版许可证 ─────────────────────────────────────────
    head('Step 3: 导入旗舰版许可证');
    try {
      const { settingsRepository } = require(path.join(R, 'dist/repositories/settings-repository'));
      settingsRepository.set('license_file', LICENSE_JSON);
      ok('许可证已写入 app_settings');
      // 验证
      const { licenseService } = require(path.join(R, 'dist/services/license-service'));
      const st = licenseService.getLicenseStatus();
      if (st.valid) {
        ok(`许可证验证通过 tier=${st.tier} expires=${st.expires_at.slice(0,10)}`);
        ok(`功能: ${st.features.join(', ')}`);
      } else {
        fail('许可证验证失败', st.error);
      }
    } catch(e) { fail('许可证导入', e); }

    // ── Step 4: 创建管理员用户 ───────────────────────────────────────────
    head('Step 4: 创建管理员账户');
    try {
      const userCount = db.prepare('SELECT COUNT(*) c FROM users').get().c;
      if (userCount === 0) {
        const { argon2id } = require('hash-wasm');
        const crypto = require('crypto');
        const salt = crypto.randomBytes(16);
        const hash = await argon2id({ password: 'Admin@123456', salt, parallelism:1, iterations:3, memorySize:65536, hashLength:32, outputType:'encoded' });
        db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES (?,?,?,?)").run('admin','管理员',hash,'admin');
        ok('管理员账户已创建 (admin / Admin@123456)');
      } else {
        info(`已有 ${userCount} 个用户，跳过创建`);
      }
    } catch(e) { fail('创建用户', e); }

    db.close();
  } catch(e) {
    fail('初始化失败', e);
    process.exit(1);
  }

  ok('\n\x1b[32m初始化完成！\x1b[0m');
  info('接下来请运行种子脚本: npx electron test/seed-needle-coke.js');
  process.exit(0);
});
