'use strict';
/**
 * 配置字段分级矩阵（field_classification）
 * A类：大模型建议值可还原为真实物理量（专家可执行）
 * B类：分析参考，保留别名，不还原精确值
 * C类：完全不外发给大模型
 */
const { app } = require('electron');
const os = require('os'), path = require('path');
app.setPath('userData', path.join(os.homedir(), 'AppData', 'Roaming', 'chemical-process-decision-client'));
app.commandLine.appendSwitch('disable-gpu');
app.whenReady().then(() => {
  const R = path.join(__dirname, '..');
  const ok   = m => process.stdout.write('  \x1b[32m✓\x1b[0m ' + m + '\n');
  const info = m => process.stdout.write('  \x1b[36mℹ\x1b[0m ' + m + '\n');
  const head = m => process.stdout.write('\n\x1b[1m── ' + m + ' ──\x1b[0m\n');

  const dbMod = require(path.join(R, 'dist/main/database'));
  dbMod.initDatabase();
  const db = dbMod.getDatabase();
  const now = new Date().toISOString();

  // 确认表结构
  const cols = db.prepare("PRAGMA table_info(field_classification)").all().map(c => c.name);
  info('field_classification 列：' + cols.join(', '));

  // 清除旧的针状焦字段分级
  const deleted = db.prepare(
    "DELETE FROM field_classification WHERE field_code IN (" +
    "'h101_outlet_temp','h102_outlet_temp','dc101_top_pressure','dc102_top_pressure','dc103_top_pressure'," +
    "'calcination_temp','recycle_ratio','c101_top_temp'," +
    "'true_density','CTE_value','sulfur_content_product','ash_content'," +
    "'density_20','sulfur_content','nitrogen_content','carbon_residue'," +
    "'metal_ni','metal_v')"
  ).run().changes;
  if (deleted > 0) info('清除旧分级配置 ' + deleted + ' 条');

  // 字段分级矩阵
  // field_classification 列：field_code, field_category, classification(A/B/C),
  //   restore_whitelist(1=可还原), external_send_allowed(1=可外发), notes, updated_at
  const insertFC = db.prepare(`
    INSERT INTO field_classification
      (field_code, field_category, classification, restore_whitelist, external_send_allowed, notes, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  const fields = [
    // ── A类：操作参数（还原后专家可直接执行） ─────────────────────────────────
    // restore_whitelist=1  external_send_allowed=1  classification=A
    ['h101_outlet_temp',    'METRIC', 'A', 1, 1, '一号加热炉出口温度，A类：建议值还原为℃供专家执行', now],
    ['h102_outlet_temp',    'METRIC', 'A', 1, 1, '二号加热炉出口温度，A类：建议值还原为℃供专家执行', now],
    ['dc101_top_pressure',  'METRIC', 'A', 1, 1, '一号焦炭塔顶压力，A类：建议值还原为MPa', now],
    ['dc102_top_pressure',  'METRIC', 'A', 1, 1, '二号焦炭塔顶压力，A类：建议值还原为MPa', now],
    ['dc103_top_pressure',  'METRIC', 'A', 1, 1, '三号焦炭塔顶压力，A类：建议值还原为MPa', now],
    ['calcination_temp',    'METRIC', 'A', 1, 1, '煅烧温度，A类：建议值还原为℃供专家执行', now],
    ['recycle_ratio',       'METRIC', 'A', 1, 1, '循环比，A类：无量纲，还原后直接可操作', now],
    ['c101_top_temp',       'METRIC', 'A', 1, 1, '分馏塔顶温度，A类：建议值还原为℃', now],
    // ── A类：产品质量目标（还原后与目标值对比） ─────────────────────────────────
    ['true_density',         'RESULT', 'A', 1, 1, '真密度，A类：还原后与目标值对比（g/cm³）', now],
    ['CTE_value',            'RESULT', 'A', 1, 1, '热膨胀系数CTE，A类：还原后与目标值对比', now],
    ['sulfur_content_product','RESULT','A', 1, 1, '产品硫含量，A类：还原后判断是否达标', now],
    ['ash_content',          'RESULT', 'A', 1, 1, '灰分，A类：还原后判断是否达标', now],
    // ── B类：原料理化性质（分析参考，保留别名不还原精确值） ─────────────────────
    // restore_whitelist=0  external_send_allowed=1  classification=B
    ['density_20',      'RAW_MATERIAL', 'B', 0, 1, '原料20℃密度，B类：外发分析参考，不还原具体值', now],
    ['sulfur_content',  'RAW_MATERIAL', 'B', 0, 1, '原料硫含量，B类：外发分析参考，保留别名', now],
    ['nitrogen_content','RAW_MATERIAL', 'B', 0, 1, '原料氮含量，B类：外发分析参考，保留别名', now],
    ['carbon_residue',  'RAW_MATERIAL', 'B', 0, 1, '康氏残炭，B类：外发分析参考', now],
    // ── C类：敏感金属含量（完全不外发，防止反推催化剂配方） ─────────────────────
    // restore_whitelist=0  external_send_allowed=0  classification=C
    ['metal_ni', 'RAW_MATERIAL', 'C', 0, 0, '镍含量，C类：不外发（可反推催化剂来源/配方）', now],
    ['metal_v',  'RAW_MATERIAL', 'C', 0, 0, '钒含量，C类：不外发（同上）', now],
  ];

  head('写入字段分级矩阵');
  db.transaction(fs => { for (const f of fs) insertFC.run(...f); })(fields);

  // 验证
  const summary = db.prepare(
    "SELECT classification, COUNT(*) c FROM field_classification " +
    "WHERE field_code IN ('h101_outlet_temp','h102_outlet_temp','calcination_temp'," +
    "'true_density','CTE_value','density_20','sulfur_content','metal_ni','metal_v') " +
    "GROUP BY classification ORDER BY classification"
  ).all();
  summary.forEach(r => {
    const label = r.classification === 'A' ? '✅ A类（可还原，外发）'
                : r.classification === 'B' ? '🟡 B类（参考，外发）'
                : '🚫 C类（不外发）';
    ok(label + '：' + r.c + ' 个字段');
  });

  // 展示各类详情
  head('A类字段（大模型建议值将还原为真实物理量）');
  db.prepare("SELECT field_code, notes FROM field_classification WHERE classification='A' ORDER BY field_code").all()
    .forEach(r => info(r.field_code + '  →  ' + r.notes.split('，')[0]));

  head('B类字段（外发分析但不还原精确值）');
  db.prepare("SELECT field_code, notes FROM field_classification WHERE classification='B' ORDER BY field_code").all()
    .forEach(r => info(r.field_code + '  →  ' + r.notes.split('，')[0]));

  head('C类字段（不外发给大模型）');
  db.prepare("SELECT field_code, notes FROM field_classification WHERE classification='C' ORDER BY field_code").all()
    .forEach(r => info(r.field_code + '  →  ' + r.notes.split('，')[0]));

  // 同步更新 desensitization_rules 中 C类字段的 allow_external_send=0
  const cFields = db.prepare("SELECT field_code FROM field_classification WHERE classification='C'").all().map(r => r.field_code);
  let syncCount = 0;
  for (const fc of cFields) {
    const changed = db.prepare("UPDATE desensitization_rules SET allow_external_send=0 WHERE target_field_code=?").run(fc).changes;
    syncCount += changed;
  }
  if (syncCount > 0) ok('同步更新 ' + syncCount + ' 条 C类字段脱敏规则（allow_external_send=0）');

  process.stdout.write('\n\x1b[1m字段分级矩阵配置完成。\x1b[0m\n');
  process.stdout.write('下次发起 LLM 分析时：\n');
  process.stdout.write('  · A类字段：值被脱敏变换后外发，大模型建议值 → restore() 还原为真实物理量 → 写 restore_audit_logs\n');
  process.stdout.write('  · B类字段：值被脱敏变换后外发，还原时保留别名（不还原精确值）\n');
  process.stdout.write('  · C类字段：从外发包中剔除，大模型完全看不到\n\n');

  db.close();
  process.exit(0);
});
