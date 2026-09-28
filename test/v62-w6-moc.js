'use strict';

/** V6.2 W6 — TC62-MOC：图谱差异、四眼复核、外部 MOC 影子与替代收据。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const contract = require(path.join(ROOT, 'dist/shared/contracts/graph-version-moc'));
const {
  graphRevisionSha256,
  diffGraphVersions,
  evaluateGraphVersionMoc,
  buildGraphVersionSupersedeDecision,
} = contract;
let passed = 0;
const ok = (label) => { passed += 1; console.log(`  ✓ ${label}`); };

function node(id, name) {
  return {
    node_id: id, node_type: 'reactor', node_code: `${id}-CODE`, display_name: name,
    unit: 'kg/h', linked_field_code: `${id}.PV`, equipment_class: 'reactor', parent_area_code: 'AREA-1',
    physical_constraints_json: null, class_attrs_json: null,
  };
}
function definition(processCode, name = 'R-101') {
  return {
    process_code: processCode,
    nodes: [node('N-1', name)],
    edges: [],
    field_bindings: [{ node_id: 'N-1', field_code: 'N-1.PV', sort_order: 0, is_external_send: 0 }],
  };
}
function version(id, processCode, name = 'R-101', author = 11) {
  const content = definition(processCode, name);
  return { ...content, revision_id: id, graph_sha256: graphRevisionSha256(content), author_user_id: author };
}
function reviewInput(base, candidate, extra = {}) {
  return {
    base, candidate, phase: 'PUBLISH',
    physical_recheck: 'PASS', rule_recheck: 'PASS', model_recheck: 'PASS', independent_review: 'PASS',
    author_user_id: candidate.author_user_id, reviewer_user_id: 22,
    external_moc_status: 'NOT_REQUIRED', external_moc_ref: null,
    historical_task_reference: 'task:historical-001', ...extra,
  };
}

try {
  const base = version('rev-base', 'P-1');
  const candidate = version('rev-candidate', 'P-1', 'R-101-updated');
  const reordered = {
    ...candidate,
    nodes: [...candidate.nodes].reverse(),
    field_bindings: [...candidate.field_bindings].reverse(),
  };
  assert.strictEqual(graphRevisionSha256(candidate), graphRevisionSha256(reordered), '规范化排序应稳定哈希');
  const diff = diffGraphVersions(base, candidate);
  assert.strictEqual(diff.summary.node_changed, 1);
  assert.strictEqual(diff.summary.edge_added, 0);
  assert.match(diff.diff_sha256, /^[0-9a-f]{64}$/);
  ok('TC62-MOC-001 节点字段差异与重排确定性哈希');

  const otherProcess = version('rev-other', 'P-2');
  const scopeDecision = evaluateGraphVersionMoc(reviewInput(base, otherProcess));
  assert.strictEqual(scopeDecision.status, 'BLOCKED');
  assert(scopeDecision.blockers.some(item => item.code === 'PROCESS_SCOPE_MISMATCH'));
  ok('TC62-MOC-002 跨工艺候选 fail-closed');

  const incomplete = evaluateGraphVersionMoc(reviewInput(base, candidate, {
    physical_recheck: 'NOT_RUN', rule_recheck: 'NOT_RUN', model_recheck: 'NOT_RUN', independent_review: 'NOT_RUN',
    reviewer_user_id: null,
  }));
  assert.strictEqual(incomplete.status, 'REVIEW_REQUIRED');
  assert(incomplete.blockers.some(item => item.code === 'PHYSICAL_RECHECK_REQUIRED'));
  assert(incomplete.blockers.some(item => item.code === 'INDEPENDENT_REVIEW_REQUIRED'));
  ok('TC62-MOC-003 物理/规则/模型重检缺失和独立复核缺失不发布');

  const selfReview = evaluateGraphVersionMoc(reviewInput(base, candidate, {
    reviewer_user_id: candidate.author_user_id,
  }));
  assert.strictEqual(selfReview.status, 'BLOCKED');
  assert(selfReview.blockers.some(item => item.code === 'REVIEWER_EQUALS_AUTHOR'));
  ok('TC62-MOC-004 作者不得兼任复核人');

  const pending = evaluateGraphVersionMoc(reviewInput(base, candidate, {
    external_moc_status: 'PENDING', external_moc_ref: 'moc:pending-1',
  }));
  assert.strictEqual(pending.status, 'SHADOW_ONLY');
  assert.strictEqual(pending.publish_allowed, false);
  assert.strictEqual(pending.shadow_allowed, true);
  ok('TC62-MOC-005 外部 MOC 待定允许影子但禁止发布');

  const publishable = evaluateGraphVersionMoc(reviewInput(base, candidate, {
    external_moc_status: 'APPROVED', external_moc_ref: 'moc:approved-1',
  }));
  assert.strictEqual(publishable.status, 'PUBLISHABLE');
  assert.strictEqual(publishable.publish_allowed, true);
  const supersede = buildGraphVersionSupersedeDecision(publishable);
  assert.strictEqual(supersede.supersedes_revision_id, base.revision_id);
  assert.strictEqual(supersede.historical_task_reference, 'task:historical-001');
  assert.match(supersede.decision_sha256, /^[0-9a-f]{64}$/);
  ok('TC62-MOC-006 发布收据保留旧 revision 与历史任务引用');

  const config = fs.readFileSync(path.join(ROOT, 'src/services/configuration-change-set-service.ts'), 'utf8');
  const audit = fs.readFileSync(path.join(ROOT, 'src/main/ipc/audit.ts'), 'utf8');
  const economics = fs.readFileSync(path.join(ROOT, 'src/main/ipc/economics.ts'), 'utf8');
  const rule = fs.readFileSync(path.join(ROOT, 'src/main/ipc/rule.ts'), 'utf8');
  const artifact = fs.readFileSync(path.join(ROOT, 'src/services/artifact-version-service.ts'), 'utf8');
  assert(config.includes("'GRAPH_REVISION'") && config.includes("'MODEL_QUALIFICATION'"));
  // R14：变更集审核流程下线，四眼域随之撤除；受管域直改仍须同事务补记修改记录（registerAutoApplied）。
  assert(config.includes('registerAutoApplied') && !config.includes('FOUR_EYES_DOMAINS'));
  for (const source of [audit, economics, rule]) {
    assert(!source.includes('登记失败不阻断'), '高风险治理拒绝不得被吞掉');
  }
  assert(artifact.includes('computeGraphRevisionContent'));
  assert(!/SELECT[\s\S]{0,160}graph_snapshots/i.test(artifact), 'GRAPH_REVISION 不得读取退役 graph_snapshots');
  ok('TC62-MOC-007 高危直写 fail-closed、直改补记修改记录和活图谱工件来源静态门');

  console.log(`\n✅ TC62-MOC passed: ${passed}/7`);
} catch (error) {
  console.error(error);
  process.exit(1);
}
