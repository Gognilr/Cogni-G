'use strict';

/**
 * V6.4 R3 · TC64-HIGHRISK-DIRECT：高风险配置直改路径的真实 IPC 门。
 *
 * 负责人 2026-08-13 裁定：**高风险配置不必强制走配置变更集**。本门守的是解封后的
 * 两个性质，缺一不可：
 *   ① 直改真的走得通（写到真相表，并留下一条 APPLIED 变更集快照作为审计痕迹）；
 *   ② 解封没有顺手把鉴权一起解掉（无令牌 / 伪造令牌 / 非 admin 一律仍被拒）。
 *
 * ── 修复前这条路是**两层**堵死的，只摘一层门仍然红 ────────────────────────────
 *   1. `src/main/ipc-auth-gate.ts` 对 `HIGH_RISK_DIRECT_MUTATION_CHANNELS` 里的 18 个
 *      通道无条件返回 `GOV_CHANGESET_REQUIRED`，在 listener 之前就拦掉；
 *   2. `configuration-change-set-service.registerAutoApplied()` 被改成无条件抛
 *      `GOV_HIGH_RISK_AUTO_APPLY_BLOCKED`，而 audit/rule/economics 共 7 处都在**事务内**
 *      调它——只摘网关，写操作照样在事务里抛错回滚，表现与修复前完全一致。
 *   本门的 ②③ 组断言正是为了让"只修一层"必然红。
 *
 * ── 为什么必须从真实 IPC 发起 ────────────────────────────────────────────────
 *   网关是在 `ipcMain.handle` 注册期包裹上去的，夹具直接调 service 或直接写库**根本
 *   碰不到它**——那样写出来的绿证明不了这条路对用户是通的（V6.3 S4~S6 的教训）。
 *
 * 用法：node test/v64-r3-highrisk-direct.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { _electron } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const ADMIN = { displayName: 'R3 门管理员', username: 'r3admin', password: 'R3Gate@12345' };
const OPERATOR = { displayName: 'R3 门操作员', username: 'r3oper', password: 'R3Oper@12345' };

const checks = [];
function check(name, fn) {
  try { fn(); checks.push({ name, ok: true }); }
  catch (error) { checks.push({ name, ok: false, error: String(error && error.message || error) }); }
}

/** 五个受管域各取一条真实直改通道。key 用于把结果与断言对上。 */
// V6.5 E1：经济模块可整体下线（运行时总开关，默认关）。关闭态下 economics:* 一条
// IPC 都不注册、`window.api.economics` 为 undefined，账套系数这一域**在产品里就不存在**，
// 不能再当作本门的被测域。其余四域与全部鉴权断言不受影响；账套系数域由保鲜链
// `npm run verify:econ`（打开态）跑同一个文件覆盖，不是被删掉。
const { isEconomicsEnabled } = require(path.join(ROOT, 'dist', 'shared', 'economics-flag'));
const ECONOMICS_ONLINE = isEconomicsEnabled();
const DOMAIN_CASES = [
  { key: 'CONSTRAINT_RULE', label: '约束规则' },
  { key: 'RULE', label: '表达式约束' },
  { key: 'FIELD_CLASSIFICATION', label: '字段分级' },
  { key: 'INDUSTRIAL_LIMIT', label: '工业限值' },
  ...(ECONOMICS_ONLINE ? [{ key: 'ECONOMIC_PRICE_BOOK', label: '账套系数' }] : []),
];

async function main() {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-v64-r3-'));
  let app;
  try {
    app = await _electron.launch({
      executablePath: require('electron'),
      args: ['--disable-gpu', '--no-sandbox', `--user-data-dir=${userData}`, '.'],
      cwd: ROOT,
      env: { ...process.env, GZT_SMOKE: '1', GZT_SMOKE_USERDATA: userData },
    });
    const win = await app.firstWindow();
    const pageErrors = [];
    win.on('pageerror', error => pageErrors.push(String(error && error.message || error)));

    await win.waitForSelector('#authInitForm', { state: 'visible', timeout: 40000 });
    await win.fill('#initDisplayName', ADMIN.displayName);
    await win.fill('#initUsername', ADMIN.username);
    await win.fill('#initPassword', ADMIN.password);
    await win.fill('#initPasswordConfirm', ADMIN.password);
    await win.click('#authSubmitBtn');
    // waitForFunction(fn, arg, options)：options 放第 2 位会被当作 arg，超时静默回落 30s。
    await win.waitForFunction(() => {
      const hidden = (id) => {
        const node = document.getElementById(id);
        return !node || getComputedStyle(node).display === 'none' || getComputedStyle(node).visibility === 'hidden';
      };
      return hidden('authOverlay') && hidden('startupOverlay');
    }, undefined, { timeout: 40000 });

    // ══ 组一 · 五个域各直改一次，必须成功并落到真相表 ═══════════════════════════
    const direct = await win.evaluate(async ({ password, stamp, economicsOnline }) => {
      const tokenFor = async (op) => {
        const cap = await window.api.auth.requestCapability(password, op);
        return cap && cap.ok && cap.data ? cap.data.token : null;
      };
      const out = {};

      // ① CONSTRAINT_RULE —— 修复前必然停在 GOV_CHANGESET_REQUIRED
      // ConstraintRuleMutationSchema 是 .strict() 且字段**全必填**（nullable 不等于 optional），
      // 漏一个就停在 SCHEMA_VALIDATION_FAILED，根本走不到本门要验的那一段。
      out.CONSTRAINT_RULE = {
        key: `R3_CR_${stamp}`,
        res: await window.api.rule.createConstraintRule({
          rule_code: `R3_CR_${stamp}`,
          rule_name: 'R3 门约束规则',
          rule_type: 'parameter_limit',
          target_scope_type: 'metric',
          target_scope_code: 'R3_TEMP',
          trigger_expression: 'R3_TEMP > 100',
          lower_bound: 0,
          upper_bound: 100,
          priority_level: 'high',
          hit_action: 'block',
          rule_description: 'R3 门用例',
          enabled: true,
        }, await tokenFor('rule.expression.edit')),
      };

      // ② RULE（表达式约束）—— AST 形状见 `src/services/expression-ast.ts`：
      // 节点用 `t` 标类型（field/const/bin/fn/not），二元节点是 `{t:'bin',op,l,r}`，
      // 且根节点必须求值为**布尔**。传字符串或换个键名都会停在 AST 校验，
      // 根本走不到本门要验的治理那一段。
      // 入参键是 `expr`（AST 对象）；`expr_json` 是**数据库列名**，service 自己
      // JSON.stringify 后才落库。两者同义不同名，传错会停在 AST 校验。
      const exprRes = await window.api.rule.saveExpressionRule({
        name: `R3 表达式 ${stamp}`,
        expr: {
          t: 'bin', op: '>',
          l: { t: 'field', code: 'R3_TEMP' },
          r: { t: 'const', v: 1 },
        },
        severity: 'hard',
        enabled: 1,
      }, await tokenFor('rule.expression.edit'));
      out.RULE = { key: null, res: exprRes };
      if (exprRes && exprRes.ok && exprRes.data) out.RULE.key = String(exprRes.data.id);

      // ③ FIELD_CLASSIFICATION（仅 requireAdmin，无令牌）
      out.FIELD_CLASSIFICATION = {
        key: `r3_field_${stamp}`,
        res: await window.api.field.setClassification({
          field_code: `r3_field_${stamp}`,
          field_category: 'product_metric',
          classification: 'B',
          notes: 'R3 门备注',
        }),
      };

      // ④ INDUSTRIAL_LIMIT
      out.INDUSTRIAL_LIMIT = {
        key: `r3_limit_${stamp}`,
        res: await window.api.industrialLimits.upsert({
          param_code: `r3_limit_${stamp}`,
          param_name: 'R3 门限值',
          min_value: 10,
          max_value: 90,
          unit: 'C',
        }, await tokenFor('industrialLimits.edit')),
      };

      // ⑤ ECONOMIC_PRICE_BOOK（经济模块打开态才存在这条通道）
      if (economicsOnline) {
        out.ECONOMIC_PRICE_BOOK = {
          key: `r3_econ_${stamp}`,
          res: await window.api.economics.upsert({
            field_code: `r3_econ_${stamp}`,
            coeff_type: 'per_unit_change',
            value: 12.5,
            currency: 'CNY',
            note: 'R3 门备注',
          }, await tokenFor('graph.edit')),
        };
      }
      return out;
    }, { password: ADMIN.password, stamp: Date.now(), economicsOnline: ECONOMICS_ONLINE });

    for (const { key, label } of DOMAIN_CASES) {
      check(`直改「${label}」必须成功（修复前停在 GOV_CHANGESET_REQUIRED）`, () => {
        const got = direct[key];
        assert(got && got.res, `${key} 无返回`);
        assert.notStrictEqual(
          got.res.errorCode, 'GOV_CHANGESET_REQUIRED',
          `${key} 仍被 IPC 网关硬拦——HIGH_RISK_DIRECT_MUTATION_CHANNELS 未清空`,
        );
        assert.notStrictEqual(
          got.res.errorCode, 'GOV_HIGH_RISK_AUTO_APPLY_BLOCKED',
          `${key} 仍被 registerAutoApplied 在事务内抛错回滚——只摘了网关那一层`,
        );
        assert.strictEqual(got.res.ok, true, `${key} 直改失败：${JSON.stringify(got.res)}`);
      });
    }

    // ══ 组二 · 真相表与变更集快照（在主进程读库，不经渲染层）═══════════════════
    const persisted = await app.evaluate(({ app: electronApp }, payload) => {
      const req = process.mainModule.require.bind(process.mainModule);
      const nodePath = req('path');
      const db = req(nodePath.join(electronApp.getAppPath(), 'dist', 'main', 'database')).getDatabase();
      const one = (sql, arg) => db.prepare(sql).get(arg) || null;
      const snapshotOf = (domain, targetKey) => {
        const row = db.prepare(
          `SELECT s.status, s.configuration_version, s.review_note, s.requires_four_eyes,
                  s.reviewed_by, s.reviewed_at, i.before_json, i.after_json
             FROM configuration_change_items i
             JOIN configuration_change_sets s ON s.id = i.change_set_id
            WHERE i.configuration_domain = ? AND i.target_key = ?
            ORDER BY i.rowid DESC LIMIT 1`,
        ).get(domain, targetKey);
        return row || null;
      };
      return {
        truth: {
          CONSTRAINT_RULE: one('SELECT rule_code, upper_bound FROM constraint_rules WHERE rule_code=?', payload.CONSTRAINT_RULE),
          RULE: one('SELECT id, expr_json, severity FROM expression_rules WHERE id=?', Number(payload.RULE)),
          FIELD_CLASSIFICATION: one('SELECT field_code, classification, field_category FROM field_classification WHERE field_code=?', payload.FIELD_CLASSIFICATION),
          INDUSTRIAL_LIMIT: one('SELECT param_code, min_value, max_value FROM industrial_limits WHERE param_code=?', payload.INDUSTRIAL_LIMIT),
          ECONOMIC_PRICE_BOOK: payload.ECONOMIC_PRICE_BOOK
            ? one('SELECT field_code, value, coeff_type FROM field_economics WHERE field_code=?', payload.ECONOMIC_PRICE_BOOK)
            : null,
        },
        snapshots: {
          CONSTRAINT_RULE: snapshotOf('CONSTRAINT_RULE', payload.CONSTRAINT_RULE),
          RULE: snapshotOf('RULE', payload.RULE),
          FIELD_CLASSIFICATION: snapshotOf('FIELD_CLASSIFICATION', payload.FIELD_CLASSIFICATION),
          INDUSTRIAL_LIMIT: snapshotOf('INDUSTRIAL_LIMIT', payload.INDUSTRIAL_LIMIT),
          ECONOMIC_PRICE_BOOK: payload.ECONOMIC_PRICE_BOOK ? snapshotOf('ECONOMIC_PRICE_BOOK', payload.ECONOMIC_PRICE_BOOK) : null,
        },
        autoAppliedAudits: db.prepare(
          "SELECT count(*) AS n FROM audit_logs WHERE action_code='CONFIG_CHANGESET_AUTO_APPLIED'",
        ).get(),
      };
    }, Object.fromEntries(DOMAIN_CASES.map(c => [c.key, direct[c.key] && direct[c.key].key])));

    for (const { key, label } of DOMAIN_CASES) {
      check(`「${label}」的改动真的落到了真相表`, () => {
        assert(persisted.truth[key], `${key} 真相表查不到该行——直改返回成功但没写进去`);
      });
      check(`「${label}」留下一条 APPLIED 变更集快照`, () => {
        const snap = persisted.snapshots[key];
        assert(snap, `${key} 没有变更集快照——registerAutoApplied 未登记，审计黑洞`);
        assert.strictEqual(snap.status, 'APPLIED', `${key} 快照状态应为 APPLIED，实得 ${snap.status}`);
        assert(Number.isInteger(snap.configuration_version) && snap.configuration_version > 0,
          `${key} 快照缺 configuration_version：${snap.configuration_version}`);
        assert(snap.after_json, `${key} 快照缺 after_json`);
      });
    }

    // 退化登记**不得谎报有人复核过**：直改路径本就没有复核环节。
    check('退化登记不得声称经过复核（reviewed_by 必须为空）', () => {
      for (const { key, label } of DOMAIN_CASES) {
        const snap = persisted.snapshots[key];
        if (!snap) continue;
        assert.strictEqual(snap.reviewed_by, null, `「${label}」快照谎报复核人 ${snap.reviewed_by}`);
        assert.strictEqual(snap.reviewed_at, null, `「${label}」快照谎报复核时刻 ${snap.reviewed_at}`);
        assert(String(snap.review_note || '').includes('未经复核'),
          `「${label}」快照未如实标注未经复核：${snap.review_note}`);
      }
    });

    check('每次直改写一条 CONFIG_CHANGESET_AUTO_APPLIED 审计', () => {
      assert(persisted.autoAppliedAudits && persisted.autoAppliedAudits.n >= DOMAIN_CASES.length,
        `期望至少 ${DOMAIN_CASES.length} 条，实得 ${persisted.autoAppliedAudits && persisted.autoAppliedAudits.n}`);
    });

    // 快照必须是真快照：after 与真相表实际落库值一致，不是"登记了个空壳"。
    check('快照 after_json 与真相表实际值一致（不是空壳登记）', () => {
      const limit = persisted.snapshots.INDUSTRIAL_LIMIT;
      assert(limit, '工业限值快照缺失');
      const after = JSON.parse(limit.after_json);
      assert.strictEqual(Number(after.min_value), 10, `after.min_value=${after.min_value}`);
      assert.strictEqual(Number(after.max_value), 90, `after.max_value=${after.max_value}`);
      assert.strictEqual(Number(persisted.truth.INDUSTRIAL_LIMIT.min_value), Number(after.min_value));
      assert.strictEqual(Number(persisted.truth.INDUSTRIAL_LIMIT.max_value), Number(after.max_value));
    });

    // ══ 组三 · 安全不回退（解封最容易顺手弄丢的东西）═════════════════════════════
    const denied = await win.evaluate(async ({ stamp }) => {
      const call = async (fn) => { try { return await fn(); } catch (e) { return { thrown: String(e && e.message || e) }; } };
      return {
        // 无令牌
        noToken: await call(() => window.api.rule.createConstraintRule({
          rule_code: `R3_DENY_A_${stamp}`, rule_name: 'x', rule_type: 'parameter_limit',
          target_scope_type: 'metric', target_scope_code: 'T', trigger_expression: 'T > 1',
          lower_bound: null, upper_bound: null, rule_description: null,
          priority_level: 'high', hit_action: 'block', enabled: true,
        })),
        // 伪造令牌
        fakeToken: await call(() => window.api.rule.createConstraintRule({
          rule_code: `R3_DENY_B_${stamp}`, rule_name: 'x', rule_type: 'parameter_limit',
          target_scope_type: 'metric', target_scope_code: 'T', trigger_expression: 'T > 1',
          lower_bound: null, upper_bound: null, rule_description: null,
          priority_level: 'high', hit_action: 'block', enabled: true,
        }, 'not-a-real-capability-token')),
        // 无令牌的字段分级（该通道只有 requireAdmin，用于验证 admin 门本身还在）
        limitNoToken: await call(() => window.api.industrialLimits.upsert({
          param_code: `r3_deny_${stamp}`, param_name: 'x', min_value: 1, max_value: 2, unit: 'C',
        })),
      };
    }, { stamp: Date.now() });

    check('无令牌调用约束规则写入必须被拒', () => {
      assert.strictEqual(denied.noToken.ok, false, `期望失败，实得 ${JSON.stringify(denied.noToken)}`);
      assert.strictEqual(denied.noToken.errorCode, 'CAPABILITY_REQUIRED', `实得 ${denied.noToken.errorCode}`);
    });
    check('伪造令牌调用约束规则写入必须被拒', () => {
      assert.strictEqual(denied.fakeToken.ok, false, `期望失败，实得 ${JSON.stringify(denied.fakeToken)}`);
    });
    check('无令牌调用工业限值写入必须被拒', () => {
      assert.strictEqual(denied.limitNoToken.ok, false, `期望失败，实得 ${JSON.stringify(denied.limitNoToken)}`);
    });

    // 非 admin：新建 operator → 切换登录 → 同一通道必须被 admin 门挡住。
    const asOperator = await win.evaluate(async ({ admin, operator, stamp }) => {
      // 参数名是 displayName（驼峰），不是 display_name —— handler 只校验"参数不完整"，
      // 传错会静默得到 INVALID_PARAM，于是角色切换没发生、后面两条断言变成空跑。
      const created = await window.api.auth.createUser({
        username: operator.username, password: operator.password,
        displayName: operator.displayName, role: 'operator',
      });
      await window.api.auth.login(operator.username, operator.password);
      const who = await window.api.auth.getCurrentUser();
      const call = async (fn) => { try { return await fn(); } catch (e) { return { thrown: String(e && e.message || e) }; } };
      const res = await call(() => window.api.rule.createConstraintRule({
        rule_code: `R3_DENY_C_${stamp}`, rule_name: 'x', rule_type: 'parameter_limit',
        target_scope_type: 'metric', target_scope_code: 'T', trigger_expression: 'T > 1',
        lower_bound: null, upper_bound: null, rule_description: null,
        priority_level: 'high', hit_action: 'block', enabled: true,
      }, 'irrelevant'));
      const fieldRes = await call(() => window.api.field.setClassification({
        field_code: `r3_deny_field_${stamp}`, field_category: 'product_metric', classification: 'A',
      }));
      await window.api.auth.login(admin.username, admin.password);   // 还原会话，别影响后续断言
      return { created, role: who && (who.data ? who.data.role : who.role), res, fieldRes };
    }, { admin: ADMIN, operator: OPERATOR, stamp: Date.now() });

    check('operator 账号创建并切换成功（否则下面两条断言是空跑）', () => {
      assert.strictEqual(asOperator.role, 'operator', `当前角色应为 operator，实得 ${asOperator.role}；创建结果 ${JSON.stringify(asOperator.created)}`);
    });
    check('非 admin 调用约束规则写入必须被拒', () => {
      assert.strictEqual(asOperator.res.ok, false, `期望失败，实得 ${JSON.stringify(asOperator.res)}`);
      assert.strictEqual(asOperator.res.errorCode, 'UNAUTHORIZED', `实得 ${asOperator.res.errorCode}`);
    });
    check('非 admin 调用字段分级写入必须被拒', () => {
      assert.strictEqual(asOperator.fieldRes.ok, false, `期望失败，实得 ${JSON.stringify(asOperator.fieldRes)}`);
    });

    // ══ 组四 · registerAutoApplied 只留痕迹，不得写真相表 ══════════════════════
    // evaluate 内**必须自己兜住异常**：修复前 registerAutoApplied 是无条件抛错的，
    // 让它穿透会中止整个门，前面几十条 check 一条都打不出来——红态下看不到全貌，
    // 就没法判断"只修一层"到底修没修对。
    const noTruthWrite = await app.evaluate(({ app: electronApp }) => {
      const req = process.mainModule.require.bind(process.mainModule);
      const nodePath = req('path');
      const base = electronApp.getAppPath();
      const db = req(nodePath.join(base, 'dist', 'main', 'database')).getDatabase();
      const svc = req(nodePath.join(base, 'dist', 'services', 'configuration-change-set-service'))
        .configurationChangeSetService;
      const code = `r3_notruth_${Date.now()}`;
      // 真相表**故意不预置该行**：若 registerAutoApplied 越权写真相表，这里就会冒出来。
      const beforeRow = db.prepare('SELECT * FROM industrial_limits WHERE param_code=?').get(code) || null;
      let id = null;
      let thrown = null;
      try {
        id = svc.registerAutoApplied(
          'INDUSTRIAL_LIMIT', code, null,
          { param_code: code, param_name: '不应落真相表', min_value: 1, max_value: 2, unit: 'C', enabled: 1 },
          'R3 门',
        );
      } catch (e) {
        thrown = String((e && e.message) || e);
      }
      const afterRow = db.prepare('SELECT * FROM industrial_limits WHERE param_code=?').get(code) || null;
      const item = id ? (db.prepare(
        'SELECT configuration_domain, target_key FROM configuration_change_items WHERE change_set_id=?',
      ).get(id) || null) : null;
      return { id, thrown, beforeRow, afterRow, item };
    });

    check('registerAutoApplied 登记了一条变更集明细', () => {
      assert.strictEqual(noTruthWrite.thrown, null, `registerAutoApplied 抛错：${noTruthWrite.thrown}`);
      assert(noTruthWrite.id, '未返回变更集 id');
      assert(noTruthWrite.item, '未写入 configuration_change_items');
      assert.strictEqual(noTruthWrite.item.configuration_domain, 'INDUSTRIAL_LIMIT');
    });
    check('registerAutoApplied 不得写真相表（越权写入会在此暴露）', () => {
      assert.strictEqual(noTruthWrite.beforeRow, null, '前置条件失效：真相表本不应有该行');
      assert.strictEqual(noTruthWrite.afterRow, null,
        `registerAutoApplied 越权写了真相表：${JSON.stringify(noTruthWrite.afterRow)}`);
    });

    check('页面无未捕获错误', () => {
      assert.deepStrictEqual(pageErrors, [], `pageErrors=${JSON.stringify(pageErrors)}`);
    });
  } finally {
    if (app) { try { await app.close(); } catch (_) { /* ignore */ } }
    try { fs.rmSync(userData, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  }

  const failed = checks.filter(c => !c.ok);
  for (const c of checks) console.log(`${c.ok ? '  ✓' : '  ✗'} ${c.name}${c.ok ? '' : ` —— ${c.error}`}`);
  console.log(`[TC64-HIGHRISK-DIRECT] ${checks.length - failed.length}/${checks.length} 通过`);
  // 退出码硬落：本文件 require('electron')，只设 process.exitCode 会被 app.quit() 吞掉
  // （scripts/test-exit-code-census.js 规则 A；2026-08-08 O64-5 第 8 条实测）。
  if (failed.length) { process.exitCode = 1; process.exit(1); }
}

main().catch(error => { console.error(error); process.exitCode = 1; process.exit(1); });
