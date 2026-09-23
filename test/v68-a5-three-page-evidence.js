'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { _electron } = require('playwright');

const ROOT = path.join(__dirname, '..');
const EVIDENCE_DIR = path.join(ROOT, 'docs', 'V6.8', '取证');
const ADMIN = { displayName: 'A5 取证管理员', username: 'v68a5probe', password: 'Probe@12345' };
const TASK_NAME = 'V6.8 A5 证据演示任务';
const EXPECTED_L1 = '本次未使用历史模型参考（原因：本工艺尚无完成资格核验的模型）';
const REASON_CODE = 'ML_NO_QUALIFIED_MODEL';

function wait(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

(async function main() {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-v68-a5-'));
  let app = null;
  const pageErrors = [];
  try {
    app = await _electron.launch({
      executablePath: require('electron'),
      args: ['--disable-gpu', '--no-sandbox', `--user-data-dir=${userData}`, '.'],
      cwd: ROOT,
      env: { ...process.env, GZT_SMOKE: '1', GZT_SMOKE_USERDATA: userData },
    });
    const win = await app.firstWindow();
    await win.setViewportSize({ width: 1440, height: 1000 });
    win.on('pageerror', (error) => pageErrors.push(String((error && error.stack) || error)));
    win.on('dialog', (dialog) => dialog.dismiss().catch(() => {}));

    await win.waitForSelector('#authInitForm', { state: 'visible', timeout: 60000 });
    await win.fill('#initDisplayName', ADMIN.displayName);
    await win.fill('#initUsername', ADMIN.username);
    await win.fill('#initPassword', ADMIN.password);
    await win.fill('#initPasswordConfirm', ADMIN.password);
    await win.click('#authSubmitBtn');
    await win.waitForFunction(() => {
      const auth = document.getElementById('authOverlay');
      const startup = document.getElementById('startupOverlay');
      const hidden = (element) => !element || getComputedStyle(element).display === 'none' || element.style.display === 'none';
      return hidden(auth) && hidden(startup);
    }, null, { timeout: 60000 });

    const targets = [
      { pageId: 'page-decision-center', label: '决策中心' },
      { pageId: 'page-task-center', label: '任务中心' },
      { pageId: 'page-feedback-center', label: '复盘报告' },
    ];
    const fixtureLogs = [{
      id: 1,
      created_at: new Date().toISOString(),
      action_code: 'MODEL_CALL_SUCCEEDED',
      detail_json: JSON.stringify({
        decision_evidence: {
          state: 'complete', source_mode: 'online_cloud', ml_status: 'not_used',
          first_rule_status: 'not_applicable', rule_status: 'passed', verifier_status: 'skipped',
          missing_evidence: [], decision_allowed: true, reason_codes: [REASON_CODE],
        },
      }),
    }];
    fs.mkdirSync(EVIDENCE_DIR, { recursive: true });

    for (const target of targets) {
      await win.evaluate((pageId) => window.switchPage(pageId), target.pageId);
      await win.waitForFunction((pageId) => {
        const page = document.getElementById(pageId);
        return page && page.classList.contains('active');
      }, target.pageId, { timeout: 30000 });
      if (target.pageId === 'page-task-center') {
        await win.waitForSelector('#page-task-center .content #tlKeyword', { state: 'visible', timeout: 30000 });
      }
      await wait(500);
      await win.evaluate(({ pageId, pageLabel, logs, taskName }) => {
        const page = document.getElementById(pageId);
        const content = page && page.querySelector('.content');
        if (!content) throw new Error(`页面内容容器缺失：${pageId}`);
        if (!window.ThreeTierDisclosure || typeof window.ThreeTierDisclosure.renderMlNotUsedDisclosure !== 'function') {
          throw new Error('三层披露组件尚未装载');
        }
        document.querySelectorAll('[data-a5-disclosure-fixture]').forEach((existing) => existing.remove());
        const fixture = document.createElement('section');
        fixture.setAttribute('data-a5-disclosure-fixture', pageId);
        fixture.className = 'five-part-section';
        fixture.style.cssText = 'position:fixed;z-index:99999;top:68px;left:256px;right:16px;margin:12px 0;padding:12px;border:1px dashed var(--border);border-radius:8px;background:var(--bg-secondary);box-shadow:0 8px 24px rgba(0,0,0,.3)';
        fixture.innerHTML = '<h4>' + window.escapeHtml(window.t('本次模型参考')) + '</h4>' +
          '<div style="font-size:11px;color:var(--text-muted);margin-bottom:4px">' + window.escapeHtml('合成审计证据演示 · ' + taskName + ' · ' + pageLabel) + '</div>' +
          window.ThreeTierDisclosure.renderMlNotUsedDisclosure(logs);
        document.body.appendChild(fixture);
      }, { pageId: target.pageId, pageLabel: target.label, logs: fixtureLogs, taskName: TASK_NAME });
      const fixture = win.locator(`[data-a5-disclosure-fixture="${target.pageId}"]`);
      const disclosure = fixture.locator('.gw-three-tier-disclosure');
      await disclosure.waitFor({ state: 'visible', timeout: 10000 });
      const visibleText = await disclosure.innerText();
      assert.ok(visibleText.includes(EXPECTED_L1), `${target.label} 应显示本次 ML 未使用的人话原因`);
      assert.ok(!visibleText.includes(REASON_CODE), `${target.label} 的 L1/L2 不得展示原因码`);
      assert.strictEqual(await disclosure.locator('.gw-evidence-cell').count(), 6,
        `${target.label} 应展示三层披露约定的六格证据卡`);
      const persisted = await win.evaluate((pageId) => {
        const page = document.getElementById(pageId);
        const fixture = document.querySelector(`[data-a5-disclosure-fixture="${pageId}"]`);
        const card = fixture && fixture.querySelector('.gw-three-tier-disclosure');
        const rect = card && card.getBoundingClientRect();
        return {
          active: !!page && page.classList.contains('active'),
          attached: !!fixture && fixture.isConnected,
          visible: !!card && getComputedStyle(card).display !== 'none' && rect.width > 0 && rect.height > 0,
          viewportVisible: !!rect && rect.bottom > 0 && rect.top < innerHeight && rect.right > 0 && rect.left < innerWidth,
          rect: rect ? { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right } : null,
          text: card ? card.innerText : '',
          cells: card ? card.querySelectorAll('.gw-evidence-cell').length : 0,
        };
      }, target.pageId);
      assert.ok(persisted.active && persisted.attached && persisted.visible, `${target.label} 截图前披露卡应仍在当前页可见`);
      assert.ok(persisted.viewportVisible, `${target.label} 披露卡需要处在截图视口内，rect=${JSON.stringify(persisted.rect)}`);
      assert.ok(persisted.text.includes(EXPECTED_L1) && !persisted.text.includes(REASON_CODE), `${target.label} 截图前 L1/L2 文案不得泄露原因码`);
      assert.strictEqual(persisted.cells, 6, `${target.label} 截图前应保留六格证据卡`);
      console.log(`VISIBLE ${target.label} rect=${JSON.stringify(persisted.rect)}`);

      const file = path.join(EVIDENCE_DIR, `A5-${target.label}-模型未使用.png`);
      await win.screenshot({ path: file, fullPage: false, animations: 'disabled' });
      console.log(`CAPTURED ${path.relative(ROOT, file)}`);

      // 清掉弹层，再进入下一页；页面切换本身仍走产品路由。
      await win.keyboard.press('Escape').catch(() => {});
      await wait(200);
      await win.keyboard.press('Escape').catch(() => {});
      await wait(200);
    }

    assert.deepStrictEqual(pageErrors, [], `截图取证期间不得有未捕获页面异常：${pageErrors.join('\n')}`);
    console.log('V6.8 A5 三页面真实 Electron 取证通过：3/3');
  } finally {
    if (app) { try { await app.close(); } catch (_) {} }
    try { fs.rmSync(userData, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); } catch (_) {}
  }
})().catch((error) => {
  console.error(error && error.stack ? error.stack : error);
  process.exit(1);
});
