'use strict';

/**
 * ⚠ 已退役（2026-09-29，R14 负责人裁定：配置变更集审核流程下线）——本文件不再接入任何 npm 脚本，请 git rm。
 * 原守护：变更集表单部分字段合并语义（RULE/字段分级/账套）。该能力随变更集的起草 / 提交 / 第二人批准 / 生效流程一并撤除，
 * 修改记录的留痕与只读查询改由 test/domains/g3c-configuration-change-set.js、v62-g4-governance、v60-external-review-b2 守护。
 */

/**
 * V6.4 R4 · TC64-CCS-PARTIAL
 *
 * 这个门故意从 renderer 的配置变更集表单收集 payload，再把同一份 payload
 * 交给主进程服务层完成 addItem -> submit -> approve -> apply。不能用完整的
 * service fixture 代替，否则会把“测试传得比生产表单完整”误判成修复。
 */
const assert = require('assert');
const { fillInitFormAndSubmit } = require('./helpers/ui-first-login');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { _electron } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const checks = [];

function check(name, fn) {
  try { fn(); checks.push({ name, ok: true }); }
  catch (error) { checks.push({ name, ok: false, error: String(error && error.message || error) }); }
}

function assertIpcOk(result, label) {
  assert(result && result.ok === true, `${label}: ${JSON.stringify(result)}`);
  return result.data;
}

// 经济下线（默认关）时账套价格域在表单与服务层两侧都不可用；打开态才走半张表单回归
const ECON_ON = require(path.join(ROOT, 'dist', 'shared', 'economics-flag')).isEconomicsEnabled();

async function main() {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-v64-r4-'));
  let app;
  let result = null;
  try {
    app = await _electron.launch({
      executablePath: require('electron'),
      args: ['--disable-gpu', '--no-sandbox', `--user-data-dir=${userData}`, '.'],
      cwd: ROOT,
      env: { ...process.env, GZT_SMOKE: '1', GZT_SMOKE_USERDATA: userData },
    });
    const win = await app.firstWindow();
    await win.waitForSelector('#authInitForm', { state: 'visible', timeout: 40000 });
    // ㊸：填表后核对四字段、空字段先取证落盘再重填一次（完整 verify 中偶发「只剩用户名为空」）
    await fillInitFormAndSubmit(win, { displayName: 'R4 Gate Admin', username: 'r4gateadmin', password: 'R4Gate@12345' }, 'v64-r4-partial');
    await win.waitForFunction(() => {
      const hidden = (id) => {
        const node = document.getElementById(id);
        return !node || getComputedStyle(node).display === 'none' || getComputedStyle(node).visibility === 'hidden';
      };
      return hidden('authOverlay') && hidden('startupOverlay');
    }, undefined, { timeout: 40000 });

    const payloads = await win.evaluate((econOn) => {
      if (typeof window._ccsAddItemForm !== 'function' || typeof window._ccsCollectAfter !== 'function') {
        throw new Error('配置变更集渲染表单函数未加载');
      }

      function setValue(id, value) {
        const node = document.getElementById(id);
        if (!node) throw new Error(`表单控件缺失: ${id}`);
        node.value = value == null ? '' : String(value);
      }
      function setChecked(id, value) {
        const node = document.getElementById(id);
        if (!node) throw new Error(`表单控件缺失: ${id}`);
        node.checked = !!value;
      }
      function setSelect(id, value) {
        const node = document.getElementById(id);
        if (!node) throw new Error(`表单控件缺失: ${id}`);
        const wanted = String(value);
        if (![...node.options].some((option) => option.value === wanted)) {
          node.add(new Option(wanted, wanted));
        }
        node.value = wanted;
      }
      function form(domain, fill) {
        window._ccsDomain = domain;
        document.body.innerHTML = window._ccsAddItemForm();
        setChecked('ccsDelete', false);
        fill();
        return window._ccsCollectAfter(domain);
      }

      const rule = form('RULE', () => {
        setValue('ccsKey', '1');
        setValue('ccsName', 'R4 gate rule');
        setSelect('ccsSev', 'hard');
        setChecked('ccsEnabled', false);
        // R4 修复后的结构化编辑器控件；旧版表单没有这些控件，故会自然收集半张表。
        if (document.getElementById('ccsProcessCode')) setSelect('ccsProcessCode', 'r4_gate_process');
        if (document.getElementById('ccsExprLeftType')) setSelect('ccsExprLeftType', 'field');
        if (document.getElementById('ccsExprLeftField')) setSelect('ccsExprLeftField', 'r4_gate_temp');
        if (document.getElementById('ccsExprOp')) setSelect('ccsExprOp', '>');
        if (document.getElementById('ccsExprRightType')) setSelect('ccsExprRightType', 'const');
        if (document.getElementById('ccsExprRightConst')) setValue('ccsExprRightConst', 5);
      });
      const field = form('FIELD_CLASSIFICATION', () => {
        setValue('ccsKey', 'r4_gate_field');
        setSelect('ccsClass', 'B');
        setChecked('ccsSend', true);
        setChecked('ccsRestore', false);
        if (document.getElementById('ccsFieldCategory')) setSelect('ccsFieldCategory', 'product');
        if (document.getElementById('ccsNotes')) setValue('ccsNotes', 'R4 keep field note');
      });
      window._ccsDomain = 'RULE';
      document.body.innerHTML = window._ccsAddItemForm();
      const econOptionPresent = !!document.querySelector('#ccsDomain option[value="ECONOMIC_PRICE_BOOK"]');
      const economics = !econOn ? null : form('ECONOMIC_PRICE_BOOK', () => {
        setValue('ccsKey', 'r4_gate_econ');
        setValue('ccsVal', 12.5);
        setValue('ccsCur', 'CNY');
        if (document.getElementById('ccsCoeffType')) setSelect('ccsCoeffType', 'percentage_change');
        if (document.getElementById('ccsNote')) setValue('ccsNote', 'R4 keep economics note');
      });
      return { rule, field, economics, econOptionPresent };
    }, ECON_ON);

    // 服务层回归故意保留原生产表单的“半张”形状；修复后的完整表单另由 payload shape 断言覆盖。
    // 这样即使 UI 后续再次少传一列，服务层合并语义仍会把已有真相保护住。
    const partialPayloads = {
      rule: { key: payloads.rule.key, after: {
        id: payloads.rule.after.id, name: payloads.rule.after.name,
        severity: payloads.rule.after.severity, enabled: payloads.rule.after.enabled,
      } },
      field: { key: payloads.field.key, after: {
        field_code: payloads.field.after.field_code, classification: payloads.field.after.classification,
        external_send_allowed: payloads.field.after.external_send_allowed, restore_whitelist: payloads.field.after.restore_whitelist,
      } },
      economics: !ECON_ON ? null : { key: payloads.economics.key, after: {
        field_code: payloads.economics.after.field_code, value: payloads.economics.after.value,
        currency: payloads.economics.after.currency,
      } },
    };

    result = await app.evaluate(({ app: electronApp }, { formPayloads, servicePayloads, mutationMode, econOn }) => {
      const req = process.mainModule.require.bind(process.mainModule);
      const nodePath = req('path');
      const base = electronApp.getAppPath();
      const db = req(nodePath.join(base, 'dist', 'main', 'database')).getDatabase();
      const service = req(nodePath.join(base, 'dist', 'services', 'configuration-change-set-service'))
        .configurationChangeSetService;
      const governance = req(nodePath.join(base, 'dist', 'services', 'governance-service')).governanceService;
      if (mutationMode) {
        // 反例模式：把 RULE 合并语义退回“缺列即默认值”，第一条门必须重新转红。
        const prototype = Object.getPrototypeOf(service);
        const revertedNormalizeAfter = function (_db, domain, _targetKey, after) {
          if (domain !== 'RULE') return after;
          return {
            id: after.id == null ? null : Number(after.id),
            name: String(after.name || ''),
            process_code: after.process_code == null ? null : String(after.process_code),
            expr_json: typeof after.expr_json === 'string' ? after.expr_json : JSON.stringify(after.expr_json || {}),
            severity: after.severity == null ? 'hard' : String(after.severity),
            enabled: after.enabled == null ? 1 : (after.enabled === true || after.enabled === 1 ? 1 : 0),
          };
        };
        prototype.normalizeAfter = revertedNormalizeAfter;
        service.normalizeAfter = revertedNormalizeAfter;
      }
      const stamp = Date.now();
      const existing = db.prepare("SELECT id,display_name FROM users WHERE role='admin' ORDER BY id LIMIT 1").get();
      if (!existing) throw new Error('R4 gate 未找到初始化管理员');
      const requester = { userId: Number(existing.id), name: 'R4 Gate Requester', role: 'admin' };
      const reviewerId = Number(db.prepare(`INSERT INTO users
        (username,display_name,password_hash,role,is_active,created_at)
        VALUES (?,?,?,?,1,datetime('now'))`).run(`r4-reviewer-${stamp}`, 'R4 Gate Reviewer', 'x', 'admin').lastInsertRowid);
      const reviewer = { userId: reviewerId, name: 'R4 Gate Reviewer', role: 'admin' };
      const ruleExpr = JSON.stringify({
        t: 'bin', op: '>', l: { t: 'field', code: 'r4_gate_temp' }, r: { t: 'const', v: 5 },
      });

      const seed = {
        ruleId: Number(db.prepare(`INSERT INTO expression_rules
          (name,process_code,expr_json,severity,enabled,created_at)
          VALUES (?,?,?,?,?,datetime('now'))`)
          .run('R4 Existing Rule', 'r4_gate_process', ruleExpr, 'hard', 1).lastInsertRowid),
        fieldCode: 'r4_gate_field',
        econCode: 'r4_gate_econ',
      };
      // 表单门固定使用刚生成的 RULE id；旧表单本来就只收这四个字段。
      formPayloads.rule.target_key = String(seed.ruleId);
      formPayloads.rule.after.id = seed.ruleId;
      servicePayloads.rule.after.id = seed.ruleId;
      db.prepare(`INSERT INTO field_classification
        (field_code,field_category,classification,restore_whitelist,external_send_allowed,notes)
        VALUES (?,?,?,?,?,?)`).run(seed.fieldCode, 'product', 'B', 0, 1, 'R4 keep field note');
      db.prepare(`INSERT INTO field_economics
        (field_code,coeff_type,value,currency,note)
        VALUES (?,?,?,?,?)`).run(seed.econCode, 'percentage_change', 10, 'CNY', 'R4 keep economics note');

      const runGoverned = (title, item) => {
        const draft = service.createDraft(title, requester);
        service.addItem(draft.id, item, requester);
        service.previewImpact(draft.id, requester);
        service.submitForReview(draft.id, requester);
        governance.grantAccess(requester, reviewer.userId, 'SAFETY_REVIEWER', {
          action: 'APPROVE', resource_type: 'CONFIGURATION_CHANGE_SET', resource_id: draft.id, scope: {},
        });
        governance.grantAccess(requester, reviewer.userId, 'SAFETY_REVIEWER', {
          action: 'EXECUTE', resource_type: 'CONFIGURATION_CHANGE_SET', resource_id: draft.id, scope: {},
        });
        service.approve(draft.id, reviewer);
        const applied = service.apply(draft.id, reviewer);
        const itemRow = db.prepare(`SELECT after_json FROM configuration_change_items
          WHERE change_set_id=? ORDER BY rowid DESC LIMIT 1`).get(draft.id);
        return { id: draft.id, appliedStatus: applied.status, after: JSON.parse(itemRow.after_json) };
      };

      formPayloads.rule.target_key = String(seed.ruleId);
      formPayloads.field.target_key = seed.fieldCode;
      if (econOn) formPayloads.economics.target_key = seed.econCode;
      const applied = {
        rule: runGoverned('R4 RULE partial form', {
          configuration_domain: 'RULE', target_key: formPayloads.rule.target_key, after: servicePayloads.rule.after,
        }),
        field: runGoverned('R4 FIELD partial form', {
          configuration_domain: 'FIELD_CLASSIFICATION', target_key: formPayloads.field.target_key, after: servicePayloads.field.after,
        }),
      };
      let econRejected = null;
      if (econOn) {
        applied.economics = runGoverned('R4 ECON partial form', {
          configuration_domain: 'ECONOMIC_PRICE_BOOK', target_key: formPayloads.economics.target_key, after: servicePayloads.economics.after,
        });
      } else {
        const draft = service.createDraft('R4 ECON offline', requester);
        try {
          service.addItem(draft.id, { configuration_domain: 'ECONOMIC_PRICE_BOOK', target_key: seed.econCode, after: { field_code: seed.econCode, value: 99 } }, requester);
          econRejected = '';
        } catch (e) { econRejected = String(e && e.message || e); }
      }
      const truth = {
        rule: db.prepare('SELECT id,name,process_code,expr_json,severity,enabled FROM expression_rules WHERE id=?').get(seed.ruleId),
        field: db.prepare('SELECT field_code,field_category,classification,restore_whitelist,external_send_allowed,notes FROM field_classification WHERE field_code=?').get(seed.fieldCode),
        economics: db.prepare('SELECT field_code,coeff_type,value,currency,note FROM field_economics WHERE field_code=?').get(seed.econCode),
      };

      const newKey = `r4_new_limit_${stamp}`;
      const newApplied = runGoverned('R4 new row defaults', {
        configuration_domain: 'INDUSTRIAL_LIMIT', target_key: newKey,
        after: { param_code: newKey, param_name: 'R4 new row', min_value: 1, max_value: 2, unit: 'C' },
      });
      const newTruth = db.prepare('SELECT param_code,enabled FROM industrial_limits WHERE param_code=?').get(newKey);
      return { seed, ruleExpr, payloads: formPayloads, applied, truth, newApplied, newTruth, mutationMode, econRejected };
    }, { formPayloads: payloads, servicePayloads: partialPayloads, mutationMode: process.env.R4_DEFAULT_REVERT === '1', econOn: ECON_ON });
    result.econOptionPresent = payloads.econOptionPresent;

    check('TC64-CCS-PARTIAL · RULE 半张表单不得清空表达式与工艺码（修复前此处应转红）', () => {
      assert.strictEqual(result.applied.rule.appliedStatus, 'APPLIED');
      assert.strictEqual(result.truth.rule.process_code, 'r4_gate_process',
        `当前错误行为：部分 payload 把 process_code 覆盖为 ${result.truth.rule.process_code}`);
      assert.strictEqual(result.truth.rule.expr_json, result.ruleExpr,
        `当前错误行为：部分 payload 把 expr_json 覆盖为 ${result.truth.rule.expr_json}`);
    });
    check('TC64-CCS-PARTIAL · RULE payload 来自结构化表单且保留既有字段', () => {
      assert(Object.prototype.hasOwnProperty.call(result.payloads.rule.after, 'expr_json'), 'RULE payload 缺 expr_json');
      assert(Object.prototype.hasOwnProperty.call(result.payloads.rule.after, 'process_code'), 'RULE payload 缺 process_code');
      assert.strictEqual(result.truth.rule.name, 'R4 gate rule');
      assert.strictEqual(result.truth.rule.enabled, 0);
    });
    check('TC64-CCS-PARTIAL · FIELD_CLASSIFICATION 不得重置类目与备注', () => {
      assert.strictEqual(result.truth.field.field_category, 'product');
      assert.strictEqual(result.truth.field.notes, 'R4 keep field note');
      assert.strictEqual(result.truth.field.classification, 'B');
    });
    if (ECON_ON) {
      check('TC64-CCS-PARTIAL · ECONOMIC_PRICE_BOOK 不得重置系数类型与备注', () => {
        assert.strictEqual(result.truth.economics.coeff_type, 'percentage_change');
        assert.strictEqual(result.truth.economics.note, 'R4 keep economics note');
        assert.strictEqual(Number(result.truth.economics.value), 12.5);
      });
    } else {
      check('TC64-CCS-PARTIAL · 经济下线态账套价格域：表单不可选、服务层拒收、系数不变', () => {
        assert.strictEqual(result.econOptionPresent, false, '经济下线态配置变更集下拉仍出现「账套价格」');
        assert(/经济模块已下线/.test(result.econRejected || ''), `服务层未拒收账套价格域：${result.econRejected}`);
        assert.strictEqual(Number(result.truth.economics.value), 10, '下线态经济系数被改写');
      });
    }
    check('TC64-CCS-PARTIAL · 新建行仍使用默认值', () => {
      assert.strictEqual(result.newApplied.appliedStatus, 'APPLIED');
      assert.strictEqual(result.newTruth.enabled, 1);
    });
    check('TC64-CCS-PARTIAL · 变更集快照确实走过完整生命周期', () => {
      for (const key of (ECON_ON ? ['rule', 'field', 'economics'] : ['rule', 'field'])) {
        assert.strictEqual(result.applied[key].appliedStatus, 'APPLIED', `${key} 未 APPLIED`);
        assert(result.applied[key].after, `${key} 缺 after_json`);
      }
    });
  } catch (error) {
    check('TC64-CCS-PARTIAL harness', () => { throw error; });
  } finally {
    if (app) { try { await app.close(); } catch (_) { /* ignore */ } }
    try { fs.rmSync(userData, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  }

  const failed = checks.filter((item) => !item.ok);
  for (const item of checks) console.log(`${item.ok ? '  ✓' : '  ✗'} ${item.name}${item.ok ? '' : ` — ${item.error}`}`);
  console.log(`[TC64-CCS-PARTIAL] ${checks.length - failed.length}/${checks.length} passed`);
  if (process.env.R4_DEFAULT_REVERT === '1') {
    console.log(`[TC64-CCS-PARTIAL mutation] harnessMode=${result && result.mutationMode}`);
    const mutationRed = failed.some((item) => item.name.indexOf('RULE 半张表单') >= 0);
    console.log(`[TC64-CCS-PARTIAL mutation] mutationRed=${mutationRed}`);
    if (mutationRed) process.exit(0);
  }
  if (failed.length) { process.exitCode = 1; process.exit(1); }
}

main().catch((error) => { console.error(error); process.exitCode = 1; process.exit(1); });
