#!/usr/bin/env node
/* eslint-disable */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { analyzeProject } = require('../scripts/ipc-contract-check');
const { validateClassifications } = require('../scripts/r2-preload-classification-gate');

const ROOT = path.resolve(__dirname, '..');
const LEDGER = path.join(ROOT, 'scripts', 'r2-preload-classifications.json');
const TODAY = '2026-08-06';
const project = analyzeProject({ today: TODAY });
const ledger = JSON.parse(fs.readFileSync(LEDGER, 'utf8'));

let assertions = 0;
function check(value, message) { assertions += 1; assert.ok(value, message); }
function clone(value) { return JSON.parse(JSON.stringify(value)); }
function validate(value, today = TODAY) { return validateClassifications(value, { today, project }); }

check(project.ok, 'current IPC contract must be clean');
check(project.summary.exposedWithoutRenderer === 0, 'analyzeProject() must expose the exact current zero-item preload-only set');
const clean = validate(ledger);
check(clean.ok, clean.errors.join('\n'));
check(clean.ledgerCount === 135 && clean.activeCount === 0 && clean.currentCount === 0 && clean.retiredCount === 135, 'ledger must retain 135 historical entries while exactly covering zero live entries and 135 retired APIs');
check(ledger.retiredFromPreload.length === 135 && ledger.retiredFromPreload.every(api => ledger.entries.some(entry => entry.api === api && ['deprecated', 'backend_only'].includes(entry.category))), 'retired preload history must name all 135 retired APIs');
check(!ledger.entries.some(entry => entry.api.startsWith('decisionPipeline.')), 'the four consumed decisionPipeline APIs must be absent');

const missing = clone(ledger); missing.entries.pop();
check(!validate(missing).ok, 'missing entries must fail closed');
const duplicate = clone(ledger); duplicate.entries[1] = clone(duplicate.entries[0]);
check(!validate(duplicate).ok, 'duplicate APIs must fail closed');
const expired = clone(ledger); expired.entries[0].reviewDate = '2026-08-04';
check(!validate(expired).ok, 'expired reviews must fail closed');
const unknown = clone(ledger); unknown.entries[0].category = 'maybe';
check(!validate(unknown).ok, 'unknown categories must fail closed');

const fakeUi = clone(ledger); Object.assign(fakeUi.entries[0], { category: 'product_ui', pageJourney: { page: 'x', action: 'only a document claim' } });
check(!validate(fakeUi).ok, 'product_ui cannot use test/docs references as a renderer consumer');
const backend = clone(ledger); const backendEntry = backend.entries.find(entry => entry.category === 'backend_only'); backendEntry.removeFromPreload = false;
check(!validate(backend).ok, 'backend_only must explicitly request preload removal without claiming it happened');
const deprecated = clone(ledger); const deprecatedEntry = deprecated.entries.find(entry => entry.category === 'deprecated'); delete deprecatedEntry.replacement;
check(!validate(deprecated).ok, 'deprecated entries require a replacement');
const tooling = clone(ledger); Object.assign(tooling.entries[0], { category: 'tooling', toolingEvidence: ['docs/V6.3/list.md'] });
check(!validate(tooling).ok, 'tooling requires concrete scripts/test evidence');
const consumed = clone(ledger); consumed.entries[0].api = 'decisionPipeline.start';
check(!validate(consumed).ok, 'consumed decisionPipeline APIs must be rejected');

console.log(`[TC63-R2-PRELOAD] ${assertions} assertions passed`);
