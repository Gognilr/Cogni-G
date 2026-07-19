'use strict';

/*
 * GX-1 补测：审计 PDF 导出的「正式性」判定。
 * 背景：docs/V3.0/待测试追踪表.md 长期登记的 ⏳ 欠账——原实现查询
 * `econ_calc_snapshots.calc_status`，而该表**根本没有这一列**，导致草稿任务导出必抛
 * `no such column: calc_status`。修复后改用「是否存在锁定快照」判定正式性
 * （src/services/audit-pdf-service.ts:64-80：snapshot() 只在 status==='complete' 时才
 * 允许落库，故「有快照」≡「正式经济依据」）。此前一直无自动化覆盖。
 *
 * 覆盖：
 *   GX1-1 🔴 草稿任务（无快照、但有经济行）导出 success=true 且不抛 no such column: calc_status（核心回归）
 *   GX1-2 正式任务（有 econ_calc_snapshots 锁定快照）导出同样成功，走 formal 分支
 *   GX1-3 无任何经济配置的任务导出成功，走 not_available 分支（三分支都真跑到，非只测一条）
 *   GX1-4 🔴 防复发静态断言：源码不得再向 econ_calc_snapshots 查询 calc_status 列
 *   GX1-5 封面正式性标签三态文案齐备（正式 / 草稿·非正式 / FORMAL / DRAFT）
 *
 * ⚠ 为什么水印文字不做字节断言：PDFDocument 未关闭压缩（pdfkit 默认 deflate），且正文
 * 用 Helvetica 标准字体（不含中文字形），PDF 字节里 grep「草稿 / 非正式」不可靠，
 * 断言会变成运气。故正式性判定改由「三分支各自导出成功 + 源码级标签/查询断言」共同保证。
 */
const assert = require('assert');
const { app } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const dist = (...parts) => path.join(root, 'dist', ...parts);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-gx1-audit-pdf-'));
  const outDir = path.join(dir, 'out');
  fs.mkdirSync(outDir, { recursive: true });
  let database;
  let passCount = 0;

  const step = async (label, fn) => {
    await fn();
    passCount++;
    console.log('  PASS: ' + label);
  };

  try {
    app.setPath('userData', dir);
    database = require(dist('main', 'database'));
    database.initDatabase(path.join(dir, 'gx1-audit-pdf.db'));
    const db = database.getDatabase();

    const { taskRepository } = require(dist('repositories', 'task-repository'));
    const { auditPdfService } = require(dist('services', 'audit-pdf-service'));
    const { graphRepository } = require(dist('repositories', 'graph-repository'));

    const stamp = Date.now();
    const mkTask = (name) => taskRepository.createTask({
      task_name: name + '_' + stamp,
      task_type: 'current_optimization',
      task_source: 'manual',
      confidentiality_level: 'normal',
      creator_name: 'GX1',
      target_summary: 'gx1 审计 PDF 正式性',
    });

    // 让任务具备「经济行」——draft_incomplete 分支要求实时核算能算出至少一条经济行。
    const giveEconLines = (taskId, code) => {
      graphRepository.upsertField({
        field_code: code, field_name: 'GX1原料量', field_category: 'raw_material', unit: 't',
      });
      db.prepare('INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES (?,?,?,?)')
        .run(code + '_item', 'raw', 'GX1原料', 't');
      const book = db.prepare("INSERT INTO econ_price_books (name, currency, is_active) VALUES (?, 'CNY', 1)")
        .run('GX1账套_' + code).lastInsertRowid;
      db.prepare('INSERT INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?,?,?,?)')
        .run(book, code + '_item', 1000, 't');
      db.prepare('INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES (?,?,?)')
        .run(code, code + '_item', 'consume');
      const rm = db.prepare('INSERT INTO task_raw_materials (task_id, material_type_code, material_type_name) VALUES (?,?,?)')
        .run(taskId, code + '_rm', 'GX1原料');
      db.prepare('INSERT INTO task_raw_material_metric_values (task_id, task_raw_material_id, field_code, field_name, value_number) VALUES (?,?,?,?,?)')
        .run(taskId, rm.lastInsertRowid, code, 'GX1原料量', 10);
      return Number(book);
    };

    // ── GX1-1 核心回归：草稿任务导出不得抛 no such column: calc_status ──────────
    await step('GX1-1 草稿任务（无锁定快照）导出 success=true，且不抛 no such column: calc_status', async () => {
      const tk = mkTask('GX1草稿');
      giveEconLines(tk.id, 'gx1_draft_t');
      const snapBefore = db.prepare('SELECT COUNT(*) AS c FROM econ_calc_snapshots WHERE task_id = ?').get(tk.id);
      assert.strictEqual(snapBefore.c, 0, '前置：草稿任务不应有锁定快照');

      const res = await auditPdfService.exportTaskAuditPdf(tk.id, outDir, 'GX1测试员');
      assert.strictEqual(res.success, true,
        '🔴 草稿任务导出应成功（修复前此处必抛 no such column: calc_status）；实际 error=' + String(res.error));
      assert.ok(!/calc_status/i.test(String(res.error || '')),
        '🔴 error 中不得再出现 calc_status（原缺陷特征）');
      assert.ok(res.filePath && fs.existsSync(res.filePath), '应真实写出 PDF 文件');
      assert.ok(fs.statSync(res.filePath).size > 1000, 'PDF 不应是空壳（>1KB）');
    });

    // ── GX1-2 正式分支：存在锁定快照 ─────────────────────────────────────────
    await step('GX1-2 有 econ_calc_snapshots 锁定快照的任务导出成功（formal 分支）', async () => {
      const tk = mkTask('GX1正式');
      const book = giveEconLines(tk.id, 'gx1_formal_t');
      const cols = db.prepare('PRAGMA table_info(econ_calc_snapshots)').all().map((c) => c.name);
      assert.ok(!cols.includes('calc_status'),
        '🔴 前提校验：econ_calc_snapshots 确实没有 calc_status 列（这正是原 bug 的根源）；实际列=' + cols.join(','));
      // 直接落一条快照，模拟「已锁定正式经济依据」。
      // 列名以实现为准（economic-calc-service.ts:502 的 INSERT），勿臆造：
      //   task_id, book_id, raw_cost, energy_cost, product_revenue, gross_margin, breakdown_json, sha256
      const breakdownJson = JSON.stringify({ gx1: true });
      const sha256 = require('crypto').createHash('sha256').update(breakdownJson, 'utf8').digest('hex');
      db.prepare(`INSERT INTO econ_calc_snapshots
          (task_id, book_id, raw_cost, energy_cost, product_revenue, gross_margin, breakdown_json, sha256)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(tk.id, book, 10000, 0, 0, -10000, breakdownJson, sha256);
      const res = await auditPdfService.exportTaskAuditPdf(tk.id, outDir, 'GX1测试员');
      assert.strictEqual(res.success, true, '正式任务导出应成功；error=' + String(res.error));
      assert.ok(res.filePath && fs.existsSync(res.filePath), '应真实写出 PDF 文件');
    });

    // ── GX1-3 not_available 分支：无任何经济配置 ─────────────────────────────
    await step('GX1-3 无任何经济配置的任务导出成功（not_available 分支）', async () => {
      const tk = mkTask('GX1无经济');
      const res = await auditPdfService.exportTaskAuditPdf(tk.id, outDir, 'GX1测试员');
      assert.strictEqual(res.success, true, '无经济配置任务导出应成功；error=' + String(res.error));
      assert.ok(res.filePath && fs.existsSync(res.filePath), '应真实写出 PDF 文件');
    });

    // ── GX1-4 防复发：源码不得再查 econ_calc_snapshots.calc_status ────────────
    await step('GX1-4 源码不得再向 econ_calc_snapshots 查询 calc_status 列（防复发）', () => {
      const src = fs.readFileSync(path.join(root, 'src/services/audit-pdf-service.ts'), 'utf8');
      // 剥注释：文件里有解释该缺陷的注释，正文提及 calc_status 属正常，不应误判。
      const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');
      assert.ok(!/calc_status/.test(code),
        '🔴 audit-pdf-service 代码（去注释后）不得再出现 calc_status —— 该列在 econ_calc_snapshots 上不存在，查询必抛');
      assert.ok(/econ_calc_snapshots/.test(code), '仍应基于 econ_calc_snapshots 判定正式性');
    });

    // ── GX1-5 封面正式性标签三态文案齐备 ────────────────────────────────────
    await step('GX1-5 封面正式性标签三态文案齐备（正式 / 草稿·非正式 / 中英）', () => {
      const src = fs.readFileSync(path.join(root, 'src/services/audit-pdf-service.ts'), 'utf8');
      assert.ok(src.indexOf('草稿 / 非正式') >= 0, '应有中文「草稿 / 非正式」标签');
      assert.ok(src.indexOf('DRAFT / NOT FORMAL') >= 0, '应有英文 DRAFT / NOT FORMAL 标签');
      assert.ok(/formalStatus === 'formal'/.test(src), '应按 formalStatus 区分正式/非正式');
      assert.ok(/draft_incomplete/.test(src) && /not_available/.test(src), '三态判定应齐备');
    });

    // ── GX1-6 🔴 中文字体：PDF 必须内嵌真实中文字体，不得回落 Helvetica ─────────
    // 背景：Helvetica 是单字节 WinAnsi 编码、不含中文字形，doc.text('草稿') **不抛异常**，
    // 而是把 UTF-16 码元当原始字节写入（实测内容流 <83497a3f975e6b635f0f>），阅读器
    // 渲染为 `Iz?^kc_` 乱码。审计 PDF 是对外交付物，此处必须钉死。
    await step('GX1-6 导出的 PDF 内嵌中文字体（FontFile2 + ToUnicode），且不再引用 Helvetica', async () => {
      const tk = mkTask('GX1字体');
      giveEconLines(tk.id, 'gx1_font_t');
      const res = await auditPdfService.exportTaskAuditPdf(tk.id, outDir, 'GX1测试员');
      assert.strictEqual(res.success, true, '导出应成功；error=' + String(res.error));
      const raw = fs.readFileSync(res.filePath, 'latin1');
      assert.ok(raw.indexOf('FontFile2') >= 0 || raw.indexOf('FontFile3') >= 0,
        '🔴 PDF 必须内嵌字体文件（FontFile2/3）——没有内嵌说明仍在用内置标准字体');
      assert.ok(raw.indexOf('ToUnicode') >= 0, 'PDF 应有 ToUnicode 映射（中文可被复制/检索）');
      assert.ok(raw.indexOf('/BaseFont /Helvetica') < 0 && raw.indexOf('/BaseFont/Helvetica') < 0,
        '🔴 PDF 不得再引用 Helvetica 作为字体资源（水印/封面曾因默认字体未切换而漏网）');
    });

    // ── GX1-7 🔴 字体缺失必须 loud 失败，绝不静默产出乱码 ───────────────────────
    await step('GX1-7 字体解析不到时：返回 success:false + 明确文案，且不生成任何文件', async () => {
      const pdfFont = require(dist('services', 'pdf-font'));
      // 注入空候选，确认解析器本身会如实返回 null（不偷偷兜底）
      assert.strictEqual(pdfFont.resolveCjkFont({ bundledDirs: [], systemPaths: [] }), null,
        '候选全空时 resolveCjkFont 应返回 null');
      // 真实可用时应能解析出存在的字体文件
      const real = pdfFont.resolveCjkFont();
      assert.ok(real && fs.existsSync(real.regular), '本机应能解析出可用中文字体（随包或系统兜底）');
      assert.ok(['bundled', 'system'].includes(real.source), 'source 应标明来源');

      // 临时让服务解析不到字体，验证 loud 失败路径
      const before = fs.readdirSync(outDir).length;
      const orig = pdfFont.resolveCjkFont;
      pdfFont.resolveCjkFont = () => null;
      try {
        const tk = mkTask('GX1无字体');
        const res = await auditPdfService.exportTaskAuditPdf(tk.id, outDir, 'GX1测试员');
        assert.strictEqual(res.success, false, '🔴 字体缺失必须导出失败，不得静默产出乱码 PDF');
        assert.ok(/中文字体/.test(String(res.error)), '错误文案应说明是中文字体缺失；实际=' + String(res.error));
        assert.ok(!res.filePath, '失败时不应返回文件路径');
        assert.strictEqual(fs.readdirSync(outDir).length, before, '失败时不得留下任何半成品文件');
      } finally {
        pdfFont.resolveCjkFont = orig;
      }
    });

    console.log(`\nGX-1 审计 PDF 正式性测试通过：${passCount} 项断言段全部 PASS`);
  } finally {
    try { database && database.closeDatabase(); } catch (_) {}
    // ⚠ 清理失败不得抛出：finally 里的异常会**顶替**并掩盖真正的断言失败
    // （Windows 上日志目录常被占用导致 ENOTEMPTY，实测掩盖过 GX1-2 的真实错误）。
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
}).then(() => app.quit()).catch((error) => {
  console.error(error);
  // ⚠ 必须用 app.exit(1)：Electron 下 app.quit() 会吞掉 process.exitCode，
  // 断言失败也会以 exit 0 收场，导致本测试段在 verify 链中形同虚设（2026-07-18 实测确认）。
  app.exit(1);
});
