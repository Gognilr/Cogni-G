#!/usr/bin/env node
/* eslint-disable */
const fs = require('fs');
const path = require('path');
const { analyzeProject } = require('./ipc-contract-check');

const ROOT = path.resolve(__dirname, '..');
const DEFAULT_LEDGER = path.join(__dirname, 'r2-preload-classifications.json');
const ALLOWED_CATEGORIES = new Set(['product_ui', 'backend_only', 'tooling', 'deprecated']);
const DECISION_PIPELINE_APIS = new Set([
  'decisionPipeline.start',
  'decisionPipeline.get',
  'decisionPipeline.cancel',
  'decisionPipeline.retry',
]);
const CURRENT_PRELOAD_ONLY_COUNT = 0;

function validDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value || '') && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
}

function existingEvidence(entry, errors) {
  if (!Array.isArray(entry.evidence) || entry.evidence.length === 0) {
    errors.push(`${entry.api}: evidence must be a non-empty array`);
    return;
  }
  for (const item of entry.evidence) {
    if (!item || typeof item.kind !== 'string' || typeof item.file !== 'string' || typeof item.note !== 'string' || item.note.trim().length < 12) {
      errors.push(`${entry.api}: every evidence item needs kind, file and an explanatory note`);
      continue;
    }
    const absolute = path.resolve(ROOT, item.file);
    if (!absolute.startsWith(`${ROOT}${path.sep}`) || !fs.existsSync(absolute)) {
      errors.push(`${entry.api}: evidence file does not exist inside the repository: ${item.file}`);
    }
  }
}

function validateClassifications(ledger, options = {}) {
  const today = options.today || new Date().toISOString().slice(0, 10);
  const project = options.project || analyzeProject({ today });
  const errors = [];
  const entries = ledger && ledger.entries;
  const retiredFromPreload = Array.isArray(ledger && ledger.retiredFromPreload) ? ledger.retiredFromPreload : [];

  if (!project.ok) errors.push(`ipc-contract analysis is not clean (${project.summary.errors} errors)`);
  if (!ledger || ledger.schemaVersion !== 1) errors.push('schemaVersion must be 1');
  if (!ledger || ledger.expectedPreloadOnlyCount !== CURRENT_PRELOAD_ONLY_COUNT) errors.push(`expectedPreloadOnlyCount must match the current live R2 preload-only count ${CURRENT_PRELOAD_ONLY_COUNT}`);
  if (!Array.isArray(entries)) return { ok: false, errors: [...errors, 'entries must be an array'], stats: {} };

  const current = new Map(project.warnings.map(item => [item.api, item]));
  const seen = new Set();
  const retired = new Set();
  const stats = { product_ui: 0, backend_only: 0, tooling: 0, deprecated: 0, retired: 0 };

  for (const api of retiredFromPreload) {
    if (typeof api !== 'string' || !api.trim() || retired.has(api)) errors.push(`retiredFromPreload contains an invalid or duplicate api: ${String(api)}`);
    retired.add(api);
  }

  if (project.summary.exposedWithoutRenderer !== CURRENT_PRELOAD_ONLY_COUNT) {
    errors.push(`current analyzeProject() preload-only count is ${project.summary.exposedWithoutRenderer}, expected ${CURRENT_PRELOAD_ONLY_COUNT}; regenerate and review the ledger`);
  }
  // V6.7 J38：136 → 135。modelRegistry.registerCandidate 重新桥回 renderer（模型治理页调用），
  // 不再属于「从 preload 退役」的历史条目。定额仍然是精确值，不允许为过门放宽。
  if (entries.length !== 135) errors.push(`ledger has ${entries.length} historical entries, expected exactly 135`);

  for (const entry of entries) {
    if (!entry || typeof entry.api !== 'string') {
      errors.push('every entry must have an api');
      continue;
    }
    if (seen.has(entry.api)) errors.push(`${entry.api}: duplicate classification`);
    seen.add(entry.api);
    if (DECISION_PIPELINE_APIS.has(entry.api)) errors.push(`${entry.api}: already has a renderer consumer and must not be in the preload-only ledger`);

    const isRetired = retired.has(entry.api);
    const live = current.get(entry.api);
    if (isRetired) {
      stats.retired += 1;
      if (!['deprecated', 'backend_only'].includes(entry.category)) errors.push(`${entry.api}: retiredFromPreload entries must remain category=deprecated or backend_only`);
      if (live) errors.push(`${entry.api}: retiredFromPreload entry is still exposed in current preload`);
    } else if (!live) errors.push(`${entry.api}: not present in current analyzeProject() preload-only output`);
    else if (entry.channel !== live.channel) errors.push(`${entry.api}: channel drift (${entry.channel} != ${live.channel})`);

    if (!ALLOWED_CATEGORIES.has(entry.category)) errors.push(`${entry.api}: unknown category ${entry.category}`);
    else if (!isRetired) stats[entry.category] += 1;
    if (typeof entry.owner !== 'string' || entry.owner.trim().length < 3) errors.push(`${entry.api}: owner is required`);
    if (!validDate(entry.reviewDate)) errors.push(`${entry.api}: reviewDate must be a real YYYY-MM-DD date`);
    else if (entry.reviewDate < today) errors.push(`${entry.api}: reviewDate ${entry.reviewDate} is expired as of ${today}`);
    if (typeof entry.disposition !== 'string' || entry.disposition.trim().length < 8) errors.push(`${entry.api}: disposition is required`);
    existingEvidence(entry, errors);

    if (entry.category === 'product_ui') {
      const journey = entry.pageJourney;
      if (!journey || typeof journey.page !== 'string' || typeof journey.action !== 'string' || journey.page.trim().length < 3 || journey.action.trim().length < 8) {
        errors.push(`${entry.api}: product_ui requires an explicit pageJourney.page and pageJourney.action`);
      }
      if (!entry.evidence || !entry.evidence.some(item => item.kind === 'renderer_consumer' && /^src\/renderer\/.*\.js$/.test(item.file || ''))) {
        errors.push(`${entry.api}: product_ui requires renderer_consumer source evidence; test/docs references are not page consumers`);
      }
    }
    if (entry.category === 'backend_only') {
      if (entry.removeFromPreload !== true) errors.push(`${entry.api}: backend_only requires removeFromPreload=true`);
      if (typeof entry.removalBlockedBy !== 'string' || entry.removalBlockedBy.trim().length < 24) errors.push(`${entry.api}: backend_only requires a concrete removalBlockedBy reason`);
      if (!/needs-review|pending/i.test(entry.disposition)) errors.push(`${entry.api}: backend_only disposition must remain pending/needs-review until preload is actually reduced`);
    }
    if (entry.category === 'deprecated') {
      if (typeof entry.replacement !== 'string' || entry.replacement.trim().length < 3) errors.push(`${entry.api}: deprecated requires replacement`);
      if (typeof entry.retirementPlan !== 'string' || entry.retirementPlan.trim().length < 24) errors.push(`${entry.api}: deprecated requires retirementPlan`);
    }
    if (entry.category === 'tooling') {
      if (!Array.isArray(entry.toolingEvidence) || entry.toolingEvidence.length === 0) errors.push(`${entry.api}: tooling requires toolingEvidence`);
      else for (const file of entry.toolingEvidence) {
        if (typeof file !== 'string' || (!file.startsWith('scripts/') && !file.startsWith('test/')) || !fs.existsSync(path.join(ROOT, file))) {
          errors.push(`${entry.api}: invalid toolingEvidence ${String(file)}; it must name an existing scripts/ or test/ file`);
        }
      }
    }
  }

  for (const api of current.keys()) if (!seen.has(api) || retired.has(api)) errors.push(`${api}: missing from active classification ledger`);
  const activeCount = entries.filter(entry => entry && typeof entry.api === 'string' && !retired.has(entry.api)).length;
  if (activeCount !== current.size) errors.push(`active ledger count ${activeCount} does not match current preload-only count ${current.size}`);
  return { ok: errors.length === 0, errors, stats, currentCount: current.size, ledgerCount: entries.length, activeCount, retiredCount: retired.size, today };
}

function main(argv = process.argv.slice(2)) {
  const ledgerPath = path.resolve(argv.find(arg => !arg.startsWith('--')) || DEFAULT_LEDGER);
  const ledger = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
  const result = validateClassifications(ledger);
  if (argv.includes('--json')) console.log(JSON.stringify(result, null, 2));
  else {
    console.log(`[r2-preload] current=${result.currentCount} ledger=${result.ledgerCount} review-date=${result.today}`);
    console.log(`[r2-preload] product_ui=${result.stats.product_ui || 0} backend_only=${result.stats.backend_only || 0} tooling=${result.stats.tooling || 0} deprecated=${result.stats.deprecated || 0} retired=${result.retiredCount || 0}`);
    for (const error of result.errors) console.error(`[r2-preload][ERROR] ${error}`);
    console.log(result.ok ? '[r2-preload] PASS' : `[r2-preload] FAIL (${result.errors.length})`);
  }
  if (!result.ok) process.exitCode = 1;
  return result;
}

if (require.main === module) main();

module.exports = { DECISION_PIPELINE_APIS, validateClassifications, main };
