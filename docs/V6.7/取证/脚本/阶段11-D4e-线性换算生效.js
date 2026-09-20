/**
 * V6.7 阶段 11 · **D4e 线性换算生效**：落库值 = 原值 × scale + offset。
 *
 * ## 先更正登记里的一个前提（这是本条最重要的产出）
 *
 * 登记写的是「给某位号设 `scale_factor`/`offset_value`」，直觉会去动
 * `historian_tag_mappings`（界面上的「位号映射」）。**在装机态那张表根本不参与导入**：
 * [`historian-import-service.ts` 的 `loadMappingMap()`](../../../../src/services/historian-import-service.ts)
 * 第一行就是
 *   `const regressionRuntime = process.env.NODE_ENV === 'test' || <argv 指向 test/*.js>;`
 *   `if (!regressionRuntime) return new Map();`
 * —— 旧表是 V6.1 B6 之后**刻意退役**的（没有来源/工艺作用域，不得再自动应用），
 * 只留给主回归。生产包既不设 NODE_ENV=test，也不会用 test/ 脚本启动。
 *
 * 真正承载换算的是**来源档案的已批准映射版本**（`source_profile_mappings.scale_factor/offset_value`），
 * 由 `previewFile(..., { automaticMapping })` 生成计划、`importFile({ mappingPlan })` 驱动。
 * 所以本脚本走**产品自己的治理链**：
 *   建档草稿 → 发布 → 认领表头强指纹（B2）→ 发布映射版本（带治理事实）→ 预览 → 导入。
 *
 * ## 判据与对照
 * 同一次导入里放两个位号，**只差 scale/offset**：
 *   · `D4E-SCALED`（scale=2 / offset=10）→ 原值 100 必须落库成 210；
 *   · `D4E-PLAIN` （scale=1 / offset=0） → 原值 520 必须原样落库。
 * 没有后者，「值变了」也可能是别处统一改了口径；两个位号同批同文件，差异只能来自换算。
 * ⚠ 两个位号必须映射到**不同** `field_code`：`historian_samples` 上是
 *   `UNIQUE(field_code, sampled_at)`，同字段会被判成重复样本而不是两条数据。
 *
 * 用法：node docs/V6.7/取证/脚本/阶段11-D4e-线性换算生效.js
 * 产物：docs/V6.7/取证/运行产物/stage11-d4e.json（不入库）
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const Database = require('better-sqlite3');
const { _electron } = require('playwright');

const OUT_DIR = path.join(__dirname, '..', '运行产物');
const EXE = 'C:/Users/Administrator/AppData/Local/Programs/CogniG/CogniG.exe';
const DATA_DIR = path.join(process.env.APPDATA, '工智策');
const MAIN_DB = path.join(DATA_DIR, 'chemical-decision.db');
const ADMIN = { username: 'admin', password: 'CogniG2026' };

// ⚠ `unit` 不能省：自动映射的 `checkUnitCompatibility()` 对「来源列缺少单位」直接判
//   `UNIT_CONFLICT` 并整列 BLOCKED（第一版就是这么卡住的，报错只说"单位不兼容"）。
//   CSV 没有单位行时，单位由映射版本里的 `source_unit` 提供。两个字段的登记单位都是 ℃。
const SCALED = { tag: 'D4E-SCALED', field: 'fcc_feed_preheat_temp', unit: '℃', scale: 2, offset: 10, raw: 100 };
const PLAIN = { tag: 'D4E-PLAIN', field: 'fcc_riser_outlet_temp', unit: '℃', scale: 1, offset: 0, raw: 520 };

const results = [];
function check(name, fn) {
  return Promise.resolve().then(fn).then(
    (detail) => { results.push({ name, ok: true, detail: detail === undefined ? null : detail }); },
    (e) => { results.push({ name, ok: false, detail: String((e && e.message) || e) }); }
  );
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }
function sleep(ms) { spawnSync(process.execPath, ['-e', `setTimeout(()=>{}, ${ms})`], { timeout: ms + 5000 }); }
function killApp() { spawnSync('taskkill', ['/IM', 'CogniG.exe', '/T', '/F'], { stdio: 'ignore' }); sleep(1500); }

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  killApp();

  // ⚠ 每次跑都用**全新的档案标识与文件名规则**：上一次跑剩下的档案会继续匹配同名规则，
  //   于是 ① 认领指纹报「已能唯一匹配，无需认领」②计划用的是上一次那份（可能不带单位的）
  //   映射版本 —— 报错指向单位，真因是"用了旧 revision"。前缀带时间戳就互不相干。
  const stamp = Date.now();
  const prefix = `D4E${stamp}`;
  const csvPath = path.join(os.tmpdir(), `${prefix}-linear.csv`);
  // 采样时刻也随 stamp 走：`historian_samples` 上是 UNIQUE(field_code, sampled_at)，
  // 固定时刻会让第二次运行整批判重、断言红在"没入库"而不是换算本身。
  const minute = String(stamp % 60).padStart(2, '0');
  const ts1 = `2026-09-20 04:${minute}:00`;
  const ts2 = `2026-09-20 05:${minute}:00`;
  fs.writeFileSync(csvPath,
    `time,${SCALED.tag},${PLAIN.tag}\n`
    + `${ts1},${SCALED.raw},${PLAIN.raw}\n`
    + `${ts2},${SCALED.raw},${PLAIN.raw}\n`,
    'utf8');

  const app = await _electron.launch({
    executablePath: EXE,
    args: ['--disable-gpu', '--no-sandbox'],
    cwd: path.dirname(EXE),
    env: { ...process.env, COGNIG_KEEP_EXISTING_DB: '1' },
  });
  const win = await app.firstWindow();
  const pageErrors = [];
  win.on('pageerror', (e) => pageErrors.push(String(e && e.message)));

  await check('S0 登录并关掉首次使用向导', async () => {
    await win.waitForSelector('#authOverlay', { state: 'visible', timeout: 120000 });
    await win.waitForSelector('#authUsername', { state: 'visible', timeout: 90000 });
    await win.fill('#authUsername', ADMIN.username);
    await win.fill('#authPassword', ADMIN.password);
    await win.click('#authSubmitBtn');
    await win.waitForFunction(() => {
      const hidden = (id) => {
        const n = document.getElementById(id);
        return !n || getComputedStyle(n).display === 'none' || getComputedStyle(n).visibility === 'hidden';
      };
      return hidden('authOverlay') && hidden('startupOverlay');
    }, undefined, { timeout: 150000 });
    await win.waitForTimeout(2500);
    await win.evaluate(() => { try { if (typeof closeModal === 'function') closeModal(); } catch (e) { /* ignore */ } });
    return { logged_in: true };
  });

  let chain = null;
  await check('S1 走产品治理链：建档 → 发布 → 认领表头指纹 → 发布带 scale/offset 的映射版本', async () => {
    chain = await win.evaluate(async (args) => {
      const out = {};
      const g = await window.api.auth.requestCapability(args.password, 'historian.import');
      out.token_ok = !!(g && g.data && g.data.token);
      const tok = out.token_ok ? g.data.token : null;

      out.draft = await window.api.sourceProfile.saveDraft({
        idempotency_key: `d4e-draft-${args.stamp}`,
        profile: {
          source_system_code: args.prefix,
          source_system_name: 'D4e 线性换算取证源',
          process_code: 'fcc',
          file_name_regex: '^' + args.prefix + '-.*[.]csv$',
          adapter_kind: 'csv',
          layout: 'wide',
          header_row: 1,
          default_timezone: 'Asia/Shanghai',
          quality_code_convention: {},
          unit_convention: {},
        },
      }, tok);
      const view = out.draft && out.draft.data ? out.draft.data : out.draft;
      out.profile_id = view && (view.profile_id || (view.profile && view.profile.profile_id));
      out.version = view && (view.version || (view.profile && view.profile.version));
      out.revision = view && (view.revision || (view.profile && view.profile.revision));
      if (!out.profile_id) return out;

      out.published = await window.api.sourceProfile.publish({
        idempotency_key: `d4e-pub-${args.stamp}`,
        profile_id: out.profile_id,
        version: out.version,
        expected_revision: out.revision,
      }, tok);

      out.bound = await window.api.sourceProfile.bindHeaderFingerprint({
        profile_id: out.profile_id,
        version: out.version,
        process_code: 'fcc',
        file_path: args.csv,
      }, tok);

      const proposed = [
        {
          raw_tag: args.scaled.tag, field_code: args.scaled.field,
          scale_factor: args.scaled.scale, offset_value: args.scaled.offset,
          source_unit: args.scaled.unit, target_unit: args.scaled.unit,
        },
        {
          raw_tag: args.plain.tag, field_code: args.plain.field,
          scale_factor: args.plain.scale, offset_value: args.plain.offset,
          source_unit: args.plain.unit, target_unit: args.plain.unit,
        },
      ];
      out.impact = await window.api.mappingRevision.previewImpact({
        profile_id: out.profile_id,
        profile_version: out.version,
        expected_mapping_revision: 0,
        proposed_mappings: proposed,
      });
      const sha = out.impact && out.impact.data ? out.impact.data.impact_scope_sha256 : null;
      out.impact_sha = sha;
      if (!sha) return out;

      out.revision_published = await window.api.fieldMapping.publishRevision({
        idempotency_key: `d4e-rev-${args.stamp}`,
        profile_id: out.profile_id,
        profile_version: out.version,
        process_code: 'fcc',
        expected_mapping_revision: 0,
        mappings: proposed,
        governance: {
          change_summary: 'D4e 取证：为两个探针位号登记线性换算（一个 2×+10，一个 1×+0 作对照）',
          approval_reason: 'V6.7 阶段 11 B 类取证，验证 scale_factor/offset_value 是否真的作用到落库值',
          expected_impact_scope_sha256: sha,
        },
      }, tok);
      return out;
    }, { password: ADMIN.password, stamp, prefix, csv: csvPath, scaled: SCALED, plain: PLAIN });

    assert(chain.token_ok, '拿不到 historian.import capability token');
    assert(chain.profile_id, `建档失败：${JSON.stringify(chain.draft)}`);
    assert(chain.published && chain.published.ok !== false, `发布档案失败：${JSON.stringify(chain.published)}`);
    assert(chain.bound && chain.bound.ok !== false, `认领表头指纹失败：${JSON.stringify(chain.bound)}`);
    assert(chain.impact_sha, `影响面预览失败：${JSON.stringify(chain.impact)}`);
    assert(chain.revision_published && chain.revision_published.ok !== false,
      `发布映射版本失败：${JSON.stringify(chain.revision_published)}`);
    return {
      profile_id: chain.profile_id, version: chain.version,
      impact_sha: chain.impact_sha,
    };
  });

  let imported = null;
  await check('S2 预览生成计划（必须 READY 且两个位号都 AUTO_APPLY），再按该计划导入', async () => {
    imported = await win.evaluate(async (args) => {
      const out = {};
      const g = await window.api.auth.requestCapability(args.password, 'historian.import');
      const tok = g && g.data ? g.data.token : null;
      const pv = await window.api.historian.previewFile(args.csv, { automaticMapping: { processCode: 'fcc' } });
      const data = pv && pv.data ? pv.data : pv;
      const auto = data && data.automaticMapping;
      out.plan_status = auto ? auto.status : null;
      out.profile_matched = auto && auto.plan ? auto.plan.source_profile : null;
      out.profile_candidates = auto && auto.plan ? auto.plan.source_profile_candidates : null;
      out.summary = auto && auto.plan ? auto.plan.summary : null;
      out.block_reason = auto ? auto.blockReason : null;
      out.decisions = auto && auto.plan
        ? auto.plan.decisions.map(d => ({
          raw_tag: d.raw_tag, disposition: d.disposition, reason: d.reason, method: d.method,
          field_code: d.applied_mapping ? d.applied_mapping.field_code : null,
          scale: d.applied_mapping ? d.applied_mapping.scale_factor : null,
          offset: d.applied_mapping ? d.applied_mapping.offset_value : null,
        }))
        : [];
      if (!auto || !auto.plan) return out;
      out.report = await window.api.historian.importFile({
        filePath: args.csv,
        layout: 'wide',
        processCode: 'fcc',
        dataContract: {
          sourceSystem: 'historian_export',
          sourceRecord: `D4E-LINEAR-${args.stamp}`,
          sourceTimezone: 'Asia/Shanghai',
          qualityCode: 'good',
          unitsConfirmed: true,
          sourceBatchOrCycle: `D4E-${args.stamp}`,
        },
        mappingPlan: auto.plan,
      }, tok);
      return out;
    }, { password: ADMIN.password, csv: csvPath, stamp });

    assert(imported.plan_status === 'READY',
      `计划不是 READY（${imported.plan_status}）：${imported.block_reason || ''}\n    决策：${JSON.stringify(imported.decisions)}`);
    const byTag = Object.fromEntries(imported.decisions.map(d => [d.raw_tag, d]));
    for (const probe of [SCALED, PLAIN]) {
      const d = byTag[probe.tag];
      assert(d && d.disposition === 'AUTO_APPLY',
        `${probe.tag} 未被自动应用：${JSON.stringify(d)}`);
      assert(Number(d.scale) === probe.scale && Number(d.offset) === probe.offset,
        `${probe.tag} 计划里的换算是 ${d.scale}/${d.offset}，登记的是 ${probe.scale}/${probe.offset}`);
    }
    assert(imported.report && imported.report.ok !== false, `导入失败：${JSON.stringify(imported.report)}`);
    return { plan_status: imported.plan_status, decisions: imported.decisions };
  });

  await app.close().catch(() => {});
  killApp();

  let stored = null;
  await check('S3 数据侧：落库值 = 原值 × scale + offset，且对照位号原样落库', () => {
    const db = new Database(MAIN_DB, { readonly: true });
    const rows = db.prepare(
      'SELECT field_code, sampled_at, value FROM historian_samples WHERE field_code IN (?, ?) '
      + "AND sampled_at >= '2026-09-20' ORDER BY field_code, sampled_at"
    ).all(SCALED.field, PLAIN.field);
    db.close();
    const scaled = rows.filter(r => r.field_code === SCALED.field);
    const plain = rows.filter(r => r.field_code === PLAIN.field);
    assert(scaled.length > 0, `换算位号一条都没入库：${JSON.stringify(rows)}`);
    assert(plain.length > 0, '对照位号一条都没入库——没有对照，「值变了」证明不了是换算干的');
    const expect = SCALED.raw * SCALED.scale + SCALED.offset;
    for (const r of scaled) {
      assert(Math.abs(Number(r.value) - expect) < 1e-6,
        `换算位号落库 ${r.value}，期望 ${SCALED.raw}×${SCALED.scale}+${SCALED.offset}=${expect}`);
    }
    for (const r of plain) {
      assert(Math.abs(Number(r.value) - PLAIN.raw) < 1e-6,
        `对照位号（1×+0）落库 ${r.value}，期望原值 ${PLAIN.raw}——两个都变了说明不是换算在起作用`);
    }
    stored = { scaled: scaled.map(r => r.value), plain: plain.map(r => r.value), expect };
    return stored;
  });

  await check('S4 全程零 pageerror', () => {
    assert(pageErrors.length === 0, `渲染层报错：${pageErrors.join(' | ')}`);
    return { page_errors: 0 };
  });

  const failed = results.filter(r => !r.ok);
  const payload = {
    tag: 'STAGE11-D4E-LINEAR-SCALE',
    at: new Date().toISOString(),
    csv: csvPath,
    chain,
    imported,
    stored,
    passed: results.length - failed.length,
    failed: failed.length,
    results,
  };
  const outFile = path.join(OUT_DIR, 'stage11-d4e.json');
  fs.writeFileSync(outFile, JSON.stringify(payload, null, 2), 'utf-8');
  console.log(`[STAGE11-D4E] 通过 ${payload.passed} 项，失败 ${failed.length} 项 → ${outFile}`);
  for (const r of results) console.log(`  ${r.ok ? '✓' : '✗'} ${r.name}${r.ok ? '' : '：' + r.detail}`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => { console.error('[STAGE11-D4E] 异常：', (e && e.stack) || e); killApp(); process.exit(1); });
