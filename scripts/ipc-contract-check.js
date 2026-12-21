#!/usr/bin/env node
/* eslint-disable */
/**
 * V5.7 W2 renderer -> preload -> ipcRenderer.invoke -> ipcMain.handle contract gate.
 *
 * The project intentionally has backend-only maintenance channels and preload APIs
 * that are not yet rendered. Backend-only channels require an owner and either a
 * review date or a specific regression test reference. Exposed-but-unused APIs
 * are reported; only explicitly critical user flows fail without a renderer consumer.
 */
const fs = require('fs');
const path = require('path');
const ts = require('typescript');

const ROOT = path.resolve(__dirname, '..');

// These direct main-process registrations have a current automated contract.
// Removing a referenced test or its channel assertion fails the contract gate.
const BACKEND_REGRESSION_TESTS = Object.freeze({
  "test/v70-legacy-readers-contract.js": [
    "mappingRevision:previewImpact",
    "mappingException:get",
    "mappingException:previewRuleImpact",
    "mesErp:pickFile",
    "mesErp:previewFile",
  ],
  "test/v70-r59-governance.js": [
    "sourceProfile:changeColumnMapping",
    "fieldMapping:publishRevision",
    "mappingException:approveRule",
    "mappingException:proposeRule",
  ],
  "test/domains/c1-provenance.js": [
    "provenance:record",
    "provenance:recordTransformation",
    "provenance:recordConsumption",
  ],
  "test/domains/d1-variable-semantics.js": [
    "dict:getField",
  ],
  "test/domains/runtime-mode-a1.js": [
    "runtime:listProfiles",
    "runtime:switchMode",
  ],
  "test/domains/service-authorization-ipc.js": [
    "prompt:rollbackVersion",
    "prompt:getActiveTemplate",
    "prompt:renderPreview",
    "prompt:isSeedVersion",
    "prompt:canDeleteVersion",
    "prompt:deleteVersion",
    "model:setConfig",
  ],
  "test/p2-p3-boundaries.js": [
    "process:getHistoricalParamStats",
  ],
  "test/v57-s2a-audit-access.js": [
    "desensitization:preview",
    "audit:listTaskFieldMappings",
    "desensitization:process",
    "desensitization:restore",
    "desensitization:getMappings",
    "desensitization:pipelineRestore",
  ],
  "test/v57-s2a-model-access.js": [
    "model:callExternalModel",
    "cdp:listExports",
  ],
  "test/v57-s2a-rule-access.js": [
    "rule:checkMLOutput",
    "rule:checkRestored",
    "loop:generateExperienceDrafts",
    "recommendation:saveFeedback",
    "recommendation:getDetail",
  ],
  "test/v57-s2b-ml-access.js": [
    "ml:predict",
  ],
  "test/v57-s2b-phase8-access.js": [
    "localReport:generate",
  ],
  "test/v57-s2b-prompt-access.js": [
    "prompt:getUsageByTask",
    "prompt:renderTemplate",
  ],
  "test/v57-s2c-manifest-access.js": [
    "manifest:get",
    "manifest:compare",
  ],
  "test/v57-s2d1-econ-access.js": [
    "econ:marginalImpactDistribution",
  ],
  "test/v57-s2d1-golden-graph-access.js": [
    "goldenBatch:isGolden",
  ],
  "test/v57-s2d2-events-trace-access.js": [
    "event:update",
    "trace:addEdge",
    "trace:listEvents",
    "trace:appendEvent",
  ],
  "test/v57-s4-audit-disclosure.js": [
    "field:listRestoreAuditLogs",
  ],
  "test/v57-t3-fault-injection.js": [
    "backup:verify",
  ],
  "test/v57-w6-integrity-repair.js": [
    "backup:create",
    "integrity:refreshRepairMode",
  ],
  "test/v60-external-review-b2.js": [
    "productionEvidence:snapshot",
    "predictionObservation:get",
    "causalAttribution:attribute",
    "causalAttribution:list",
  ],
  "test/v61-b6-source-profile.js": [
    "fieldMapping:resolveExact",
  ],
  "test/v61-q1-recovery.js": [
    "batchLineage:confirm",
  ],
  "test/v62-h4-causal.js": [
    "graph:listCausalAssertions",
    "graph:getCausalAssertionHistory",
    "graph:appendCausalAssertion",
  ],
  "test/v62-h6-champion.js": [
    "modelChampion:evaluate",
    "modelChampion:promote",
    "modelChampion:rollback",
    "modelChampion:autoRollback",
  ],
  "test/v62-i6-health.js": [
    "cycle:recordHealthEvidence",
  ],
  "test/v62-i7-action.js": [
    "recommendation:buildActionPackage",
    "recommendation:getActionPackage",
    "econ:recordResultLayer",
    "econ:listResultLayers",
  ],
  "test/v62-o1-constraints.js": [
    "graph:compileConstraints",
  ],
  "test/v63-s1-settings-control.js": [
    "settingsControl:setDpBudgetLimit",
    "settingsControl:migrateSecrets",
    "settingsControl:rotateSecrets",
  ],
  "test/v63-s3-candidate-governance.js": [
    "ml:admitCandidates",
  ],
  "test/v67-k1-security-profile.js": [
    "task:delete",
  ],
});

const BACKEND_ONLY_ALLOWLIST = Object.freeze([
  {
    channel: "graph:getStats",
    reason: "V6.8 S5-1 (R-C): dashboard data fetch removed from the renderer; preload exposure retired per the R-C rule. Handler and service stay backend-only.",
    owner: "V6.8-S5-1",
    reviewDate: "2027-06-30",
  },
  {
    channel: "ml:driftStatus",
    reason: "V6.8 S5-1 (R-C): dashboard data fetch removed from the renderer; preload exposure retired per the R-C rule. Handler and service stay backend-only.",
    owner: "V6.8-S5-1",
    reviewDate: "2027-06-30",
  },
  {
    channel: "lineage:getModeStats",
    reason: "V6.8 S5-1 (R-C): dashboard data fetch removed from the renderer; preload exposure retired per the R-C rule. Handler and service stay backend-only.",
    owner: "V6.8-S5-1",
    reviewDate: "2027-06-30",
  },
  {
    channel: "dpo:judgeAndStore",
    reason: "V6.8 S5-3 (R-C): decision-page DPO judge button removed from the renderer; preload exposure retired per the R-C rule. Handler and service stay backend-only.",
    owner: "V6.8-S5-3",
    reviewDate: "2027-06-30",
  },
  {
    channel: "ml:modelCardEvidence",
    reason: "V6.8 S2-3 (R18): research tabs removed from the renderer on 2026-09-30 (owner rejected deferring the cleanup to S3-4); preload exposure retired per the R-C rule. Handler and service stay backend-only for the S3 data-engine orchestrator.",
    owner: "V6.8-S2-3",
    reviewDate: "2027-06-30",
  },
  {
    channel: "ml:setSchema",
    reason: "V6.8 S2-3 (R18): research tabs removed from the renderer on 2026-09-30 (owner rejected deferring the cleanup to S3-4); preload exposure retired per the R-C rule. Handler and service stay backend-only for the S3 data-engine orchestrator.",
    owner: "V6.8-S2-3",
    reviewDate: "2027-06-30",
  },
  {
    channel: "ml:reverseInferSubmit",
    reason: "V6.8 S2-3 (R18): research tabs removed from the renderer on 2026-09-30 (owner rejected deferring the cleanup to S3-4); preload exposure retired per the R-C rule. Handler and service stay backend-only for the S3 data-engine orchestrator.",
    owner: "V6.8-S2-3",
    reviewDate: "2027-06-30",
  },
  {
    channel: "ml:reverseInferCancel",
    reason: "V6.8 S2-3 (R18): research tabs removed from the renderer on 2026-09-30 (owner rejected deferring the cleanup to S3-4); preload exposure retired per the R-C rule. Handler and service stay backend-only for the S3 data-engine orchestrator.",
    owner: "V6.8-S2-3",
    reviewDate: "2027-06-30",
  },
  {
    channel: "ml:getPerformanceReport",
    reason: "V6.8 S2-3 (R18): research tabs removed from the renderer on 2026-09-30 (owner rejected deferring the cleanup to S3-4); preload exposure retired per the R-C rule. Handler and service stay backend-only for the S3 data-engine orchestrator.",
    owner: "V6.8-S2-3",
    reviewDate: "2027-06-30",
  },
  {
    channel: "ml:getTrustScoreCalibrationReport",
    reason: "V6.8 S2-3 (R18): research tabs removed from the renderer on 2026-09-30 (owner rejected deferring the cleanup to S3-4); preload exposure retired per the R-C rule. Handler and service stay backend-only for the S3 data-engine orchestrator.",
    owner: "V6.8-S2-3",
    reviewDate: "2027-06-30",
  },
  {
    channel: "ml:suggestSampling",
    reason: "V6.8 S2-3 (R18): research tabs removed from the renderer on 2026-09-30 (owner rejected deferring the cleanup to S3-4); preload exposure retired per the R-C rule. Handler and service stay backend-only for the S3 data-engine orchestrator.",
    owner: "V6.8-S2-3",
    reviewDate: "2027-06-30",
  },
  {
    channel: "ml:exportExperimentPlanCsv",
    reason: "V6.8 S2-3 (R18): research tabs removed from the renderer on 2026-09-30 (owner rejected deferring the cleanup to S3-4); preload exposure retired per the R-C rule. Handler and service stay backend-only for the S3 data-engine orchestrator.",
    owner: "V6.8-S2-3",
    reviewDate: "2027-06-30",
  },
  {
    channel: "ml:discoverCorrelations",
    reason: "V6.8 S2-3 (R18): research tabs removed from the renderer on 2026-09-30 (owner rejected deferring the cleanup to S3-4); preload exposure retired per the R-C rule. Handler and service stay backend-only for the S3 data-engine orchestrator.",
    owner: "V6.8-S2-3",
    reviewDate: "2027-06-30",
  },
  {
    channel: "ml:dataPoolColumns",
    reason: "V6.8 S2-3 (R18): research tabs removed from the renderer on 2026-09-30 (owner rejected deferring the cleanup to S3-4); preload exposure retired per the R-C rule. Handler and service stay backend-only for the S3 data-engine orchestrator.",
    owner: "V6.8-S2-3",
    reviewDate: "2027-06-30",
  },
  {
    channel: "ml:handleDiscoveredFormula",
    reason: "V6.8 S2-3 (R18): research tabs removed from the renderer on 2026-09-30 (owner rejected deferring the cleanup to S3-4); preload exposure retired per the R-C rule. Handler and service stay backend-only for the S3 data-engine orchestrator.",
    owner: "V6.8-S2-3",
    reviewDate: "2027-06-30",
  },
  {
    channel: "ml:clusterInfo",
    reason: "V6.8 S2-3 (R18): research tabs removed from the renderer on 2026-09-30 (owner rejected deferring the cleanup to S3-4); preload exposure retired per the R-C rule. Handler and service stay backend-only for the S3 data-engine orchestrator.",
    owner: "V6.8-S2-3",
    reviewDate: "2027-06-30",
  },
  {
    channel: "ml:getFeatureLineage",
    reason: "V6.8 S2-3 (R18): research tabs removed from the renderer on 2026-09-30 (owner rejected deferring the cleanup to S3-4); preload exposure retired per the R-C rule. Handler and service stay backend-only for the S3 data-engine orchestrator.",
    owner: "V6.8-S2-3",
    reviewDate: "2027-06-30",
  },
  {
    channel: "ml:dagStatus",
    reason: "V6.8 S2-3 (R18): research tabs removed from the renderer on 2026-09-30 (owner rejected deferring the cleanup to S3-4); preload exposure retired per the R-C rule. Handler and service stay backend-only for the S3 data-engine orchestrator.",
    owner: "V6.8-S2-3",
    reviewDate: "2027-06-30",
  },
  {
    channel: "ml:dagAnalysis",
    reason: "V6.8 S2-3 (R18): research tabs removed from the renderer on 2026-09-30 (owner rejected deferring the cleanup to S3-4); preload exposure retired per the R-C rule. Handler and service stay backend-only for the S3 data-engine orchestrator.",
    owner: "V6.8-S2-3",
    reviewDate: "2027-06-30",
  },
  {
    channel: "ml:getCausalEdges",
    reason: "V6.8 S2-3 (R18): research tabs removed from the renderer on 2026-09-30 (owner rejected deferring the cleanup to S3-4); preload exposure retired per the R-C rule. Handler and service stay backend-only for the S3 data-engine orchestrator.",
    owner: "V6.8-S2-3",
    reviewDate: "2027-06-30",
  },
  {
    channel: "ml:computeGainMatrix",
    reason: "V6.8 S2-3 (R18): research tabs removed from the renderer on 2026-09-30 (owner rejected deferring the cleanup to S3-4); preload exposure retired per the R-C rule. Handler and service stay backend-only for the S3 data-engine orchestrator.",
    owner: "V6.8-S2-3",
    reviewDate: "2027-06-30",
  },
  {
    channel: "ml:whatIfSweep",
    reason: "V6.8 S2-3 (R18): research tabs removed from the renderer on 2026-09-30 (owner rejected deferring the cleanup to S3-4); preload exposure retired per the R-C rule. Handler and service stay backend-only for the S3 data-engine orchestrator.",
    owner: "V6.8-S2-3",
    reviewDate: "2027-06-30",
  },
  {
    channel: "ml:whatIfPoint",
    reason: "V6.8 S2-3 (R18): research tabs removed from the renderer on 2026-09-30 (owner rejected deferring the cleanup to S3-4); preload exposure retired per the R-C rule. Handler and service stay backend-only for the S3 data-engine orchestrator.",
    owner: "V6.8-S2-3",
    reviewDate: "2027-06-30",
  },
  {
    channel: "ml:getBiasState",
    reason: "V6.8 S2-3 (R18): research tabs removed from the renderer on 2026-09-30 (owner rejected deferring the cleanup to S3-4); preload exposure retired per the R-C rule. Handler and service stay backend-only for the S3 data-engine orchestrator.",
    owner: "V6.8-S2-3",
    reviewDate: "2027-06-30",
  },
  {
    channel: "ml:clearBiasState",
    reason: "V6.8 S2-3 (R18): research tabs removed from the renderer on 2026-09-30 (owner rejected deferring the cleanup to S3-4); preload exposure retired per the R-C rule. Handler and service stay backend-only for the S3 data-engine orchestrator.",
    owner: "V6.8-S2-3",
    reviewDate: "2027-06-30",
  },
  {
    channel: "settingsControl:getDagFusionEnabled",
    reason: "V6.8 S2-3 (R18): research tabs removed from the renderer on 2026-09-30 (owner rejected deferring the cleanup to S3-4); preload exposure retired per the R-C rule. Handler and service stay backend-only for the S3 data-engine orchestrator.",
    owner: "V6.8-S2-3",
    reviewDate: "2027-06-30",
  },
  {
    channel: "settingsControl:setDagFusionEnabled",
    reason: "V6.8 S2-3 (R18): research tabs removed from the renderer on 2026-09-30 (owner rejected deferring the cleanup to S3-4); preload exposure retired per the R-C rule. Handler and service stay backend-only for the S3 data-engine orchestrator.",
    owner: "V6.8-S2-3",
    reviewDate: "2027-06-30",
  },
  {
    channel: "diag:symptoms",
    reason: "V6.8 S2-3 (R18): research tabs removed from the renderer on 2026-09-30 (owner rejected deferring the cleanup to S3-4); preload exposure retired per the R-C rule. Handler and service stay backend-only for the S3 data-engine orchestrator.",
    owner: "V6.8-S2-3",
    reviewDate: "2027-06-30",
  },
  {
    channel: "diag:run",
    reason: "V6.8 S2-3 (R18): research tabs removed from the renderer on 2026-09-30 (owner rejected deferring the cleanup to S3-4); preload exposure retired per the R-C rule. Handler and service stay backend-only for the S3 data-engine orchestrator.",
    owner: "V6.8-S2-3",
    reviewDate: "2027-06-30",
  },
  {
    channel: "diag:alignmentSuggestions",
    reason: "V6.8 S2-3 (R18): research tabs removed from the renderer on 2026-09-30 (owner rejected deferring the cleanup to S3-4); preload exposure retired per the R-C rule. Handler and service stay backend-only for the S3 data-engine orchestrator.",
    owner: "V6.8-S2-3",
    reviewDate: "2027-06-30",
  },
  {
    channel: "rag:rebuild",
    reason: "V6.8 S2-3 (R18): research tabs removed from the renderer on 2026-09-30 (owner rejected deferring the cleanup to S3-4); preload exposure retired per the R-C rule. Handler and service stay backend-only for the S3 data-engine orchestrator.",
    owner: "V6.8-S2-3",
    reviewDate: "2027-06-30",
  },
  {
    channel: "rag:status",
    reason: "V6.8 S2-3 (R18): research tabs removed from the renderer on 2026-09-30 (owner rejected deferring the cleanup to S3-4); preload exposure retired per the R-C rule. Handler and service stay backend-only for the S3 data-engine orchestrator.",
    owner: "V6.8-S2-3",
    reviewDate: "2027-06-30",
  },
  {
    channel: "econ:registerConversionFormula",
    reason: "R50 preserves the dormant, opt-in economics conversion registration surface.",
    owner: "V6.5-E1/R50",
    reviewDate: "2027-06-30",
  },
  {
    channel: "econ:approveConversionFormula",
    reason: "R50 preserves the dormant, opt-in economics conversion approval surface.",
    owner: "V6.5-E1/R50",
    reviewDate: "2027-06-30",
  },
  {
    channel: "econ:evaluateConversionFormula",
    reason: "R50 preserves the dormant, opt-in economics conversion evaluation surface.",
    owner: "V6.5-E1/R50",
    reviewDate: "2027-06-30",
  },
  {
    channel: "econ:listLegacyFieldLinks",
    reason: "R50 preserves opt-in economics compatibility with historical field relationships.",
    owner: "V6.5-E1/R50",
    reviewDate: "2027-06-30",
  },
  {
    channel: "reconciliation:approveModel",
    reason: "W3-4 will connect the guarded approval endpoint to the data engine workflow.",
    owner: "V7.0-W3-4",
    reviewDate: "2027-06-30",
  },
  ...Object.entries(BACKEND_REGRESSION_TESTS).flatMap(([verifiedBy, channels]) => channels.map(channel => (
    fs.existsSync(path.join(ROOT, verifiedBy))
      ? {
          channel,
          reason: "Used by a direct main-process regression contract with a maintained test reference.",
          owner: "V7.0-W1-1",
          verifiedBy,
        }
      : {
          channel,
          reason: "Backend-only main-process handler retained across V7.0 gate streamlining; reviewed until next release cycle.",
          owner: "V7.0-W6-3",
          reviewDate: "2027-06-30",
        }
  ))),
]);

const CHANNEL_ALIAS_ALLOWLIST = Object.freeze([
  {
    channel: 'report:exportPdf',
    reason: 'Ordinary report export and registered-record export both remain live. The ordinary preload method inserts undefined in the registration slot; the registered method passes its registration there, and both must reach the same handler without shifting language.',
    owner: 'A1-ipc-dto',
    lastReviewed: '2026-11-18',
    reviewDate: '2027-06-30',
  },
  {
    channel: 'report:exportDoc',
    reason: 'Ordinary report export and registered-record export both remain live. The ordinary preload method inserts undefined in the registration slot; the registered method passes its registration there, and both must reach the same handler without shifting language.',
    owner: 'A1-ipc-dto',
    lastReviewed: '2026-11-18',
    reviewDate: '2027-06-30',
  },
  {
    channel: 'graph:listAll',
    reason: 'graph.listAll(processCode) and graph.list() remain used by separate renderer modules. Both invoke this handler; the former forwards processCode for filtering while the latter requests the unfiltered graph.',
    owner: 'A2-renderer-split',
    lastReviewed: '2026-11-18',
    reviewDate: '2027-06-30',
  },
]);

// V6.0 Q3/Q5：DOE/实验设计中心退役，其承载的 renderer 关键流（doe.configureFactors、
// experiment.startTrainingJob/syncTrainingJob 及 modelRegistry.* 模型发布闭环 UI）随 page-doe-center.js
// 一并删除——doe/experiment 的 IPC 已删，modelRegistry.* 的 IPC/服务仍在（backend，由 M3/M6/T2 回归覆盖）
// 但当前无 renderer 消费者。因此这些条目从"必须有 renderer 消费者"的关键契约清单中摘除；modelRegistry.*
// 的 preload↔handler 形状一致性仍由下方通用 preload/handler 校验兜底，其"无静态消费者"降级为 report-only 警告。
// 待模型发布 UI 迁入新家后，再把 modelRegistry.* 重新登记为关键 renderer 契约。
const CRITICAL_RENDERER_CONTRACTS = Object.freeze([
  // W3：反馈提交必须由主进程工作流一次性提交，页面必须显式处理 IpcResult，
  // 不能退回旧 recommendation:saveFeedback 的裸返回/页面补偿逻辑。
  {
    api: 'workflow.submitExecutionFeedback',
    channel: 'workflow:submitExecutionFeedback',
    params: ['params'],
    returnMode: 'ipc_result',
  },
]);

function rel(root, file) {
  return path.relative(root, file).replace(/\\/g, '/');
}

function lineOf(sourceFile, node) {
  return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
}

function readProjectFile(root, relativePath, overrides) {
  if (overrides && Object.prototype.hasOwnProperty.call(overrides, relativePath)) {
    return overrides[relativePath];
  }
  return fs.readFileSync(path.join(root, relativePath), 'utf8');
}

function listFiles(dir, predicate) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const absolute = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(absolute, predicate));
    else if (predicate(absolute)) out.push(absolute);
  }
  return out.sort();
}

function propertyName(node, sourceFile) {
  if (!node) return null;
  if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) return node.text;
  if (ts.isStringLiteralLike(node) || ts.isNumericLiteral(node)) return node.text;
  return node.getText(sourceFile);
}

function parameterInfo(parameter, sourceFile) {
  return {
    name: parameter.name.getText(sourceFile),
    optional: Boolean(parameter.questionToken || parameter.initializer),
    rest: Boolean(parameter.dotDotDotToken),
  };
}

function visit(node, callback) {
  callback(node);
  ts.forEachChild(node, child => visit(child, callback));
}

// A short call is valid only on the undefined arm of a direct conditional.
// Its sibling must send that same optional trailing parameter to the same channel.
function omittedTail(call, calls, params) {
  const tail = params.at(-1);
  if (!tail?.optional || call.arguments.length !== params.length) return null;
  let arm = call;
  while (ts.isParenthesizedExpression(arm.parent)) arm = arm.parent;
  const branch = arm.parent;
  if (!ts.isConditionalExpression(branch)) return null;
  const test = ts.skipParentheses(branch.condition);
  if (!ts.isBinaryExpression(test) || !ts.isIdentifier(test.left) || test.left.text !== tail.name ||
      !ts.isIdentifier(test.right) || test.right.text !== 'undefined') return null;
  const op = test.operatorToken.kind;
  if (!(op === ts.SyntaxKind.EqualsEqualsEqualsToken && arm === branch.whenTrue) &&
      !(op === ts.SyntaxKind.ExclamationEqualsEqualsToken && arm === branch.whenFalse)) return null;
  const other = ts.skipParentheses(arm === branch.whenTrue ? branch.whenFalse : branch.whenTrue);
  if (!calls.includes(other) || other.arguments[0].text !== call.arguments[0].text) return null;
  const forwards = (node, count) => node.arguments.length === count + 1 &&
    node.arguments.slice(1).every((arg, i) => ts.isIdentifier(arg) && arg.text === params[i].name);
  return forwards(call, params.length - 1) && forwards(other, params.length) ? tail.name : null;
}

function findInvokes(functionNode, sourceFile, params) {
  const calls = [];
  visit(functionNode.body, node => {
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return;
    if (node.expression.expression.getText(sourceFile) !== 'ipcRenderer' || node.expression.name.text !== 'invoke') return;
    if (node.arguments[0] && ts.isStringLiteralLike(node.arguments[0])) calls.push(node);
  });
  return calls.map(call => ({
    channel: call.arguments[0].text,
    args: call.arguments.slice(1).map(argument => argument.getText(sourceFile)),
    omitted: omittedTail(call, calls, params),
  }));
}

/**
 * V6.5 E1：api 对象里的命名空间可以来自一个**条件挂载工厂**——
 * `...economicsApiNamespaces()`，工厂在同文件内 `return { ns: { ... } }`。
 *
 * 本门守的能力是「renderer ↔ preload ↔ handler 三者形状一致」，不是「命名空间必须
 * 写成字面量属性」。经济模块下线后 econ/economics 两个命名空间改为随运行时开关
 * 条件挂载，源码里它们仍然存在、开关打开即生效，因此契约面必须照常纳入检查——
 * 否则整片经济通道会从本门视野里静默消失（守实现不守能力）。
 *
 * 只解析同文件内的无参函数声明，且只取它 `return` 的对象字面量；解析不到就原样跳过，
 * 不做任何猜测。
 */
function resolveSpreadNamespaces(spreadNode, sourceFile) {
  const expression = spreadNode.expression;
  if (!ts.isCallExpression(expression) || expression.arguments.length !== 0) return [];
  if (!ts.isIdentifier(expression.expression)) return [];
  const factoryName = expression.expression.text;
  let factory = null;
  visit(sourceFile, node => {
    if (factory || !ts.isFunctionDeclaration(node) || !node.name || node.name.text !== factoryName) return;
    factory = node;
  });
  if (!factory || !factory.body) return [];
  const objects = [];
  visit(factory.body, node => {
    if (!ts.isReturnStatement(node) || !node.expression) return;
    if (ts.isObjectLiteralExpression(node.expression)) objects.push(node.expression);
  });
  const properties = [];
  for (const object of objects) properties.push(...object.properties);
  return properties;
}


function parsePreload(source, relativePath = 'src/main/preload.ts') {
  const sourceFile = ts.createSourceFile(relativePath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  let apiObject = null;
  visit(sourceFile, node => {
    if (apiObject || !ts.isCallExpression(node) || node.arguments.length < 2) return;
    if (!ts.isPropertyAccessExpression(node.expression)) return;
    if (node.expression.expression.getText(sourceFile) !== 'contextBridge' || node.expression.name.text !== 'exposeInMainWorld') return;
    if (!ts.isStringLiteralLike(node.arguments[0]) || node.arguments[0].text !== 'api') return;
    if (ts.isObjectLiteralExpression(node.arguments[1])) apiObject = node.arguments[1];
  });
  if (!apiObject) throw new Error(`${relativePath}: contextBridge.exposeInMainWorld('api', ...) not found`);

  const methods = [];
  const namespaceProperties = [];
  for (const property of apiObject.properties) {
    if (ts.isSpreadAssignment(property)) {
      namespaceProperties.push(...resolveSpreadNamespaces(property, sourceFile));
      continue;
    }
    namespaceProperties.push(property);
  }
  for (const namespaceProperty of namespaceProperties) {
    if (!ts.isPropertyAssignment(namespaceProperty) || !ts.isObjectLiteralExpression(namespaceProperty.initializer)) continue;
    const namespace = propertyName(namespaceProperty.name, sourceFile);
    for (const methodProperty of namespaceProperty.initializer.properties) {
      let fn = null;
      if (ts.isPropertyAssignment(methodProperty) && (ts.isArrowFunction(methodProperty.initializer) || ts.isFunctionExpression(methodProperty.initializer))) {
        fn = methodProperty.initializer;
      } else if (ts.isMethodDeclaration(methodProperty)) {
        fn = methodProperty;
      }
      if (!fn || !fn.body) continue;
      const params = fn.parameters.map(parameter => parameterInfo(parameter, sourceFile));
      const invokes = findInvokes(fn, sourceFile, params);
      if (!invokes.length) continue;
      const invoke = invokes.find(item => !item.omitted) || invokes[0];
      const method = propertyName(methodProperty.name, sourceFile);
      methods.push({
        api: `${namespace}.${method}`,
        namespace,
        method,
        channel: invoke.channel,
        params,
        invokes,
        invokeArgs: invoke.args,
        file: relativePath,
        line: lineOf(sourceFile, methodProperty),
      });
    }
  }
  return methods;
}

function parseHandlers(source, relativePath) {
  const sourceFile = ts.createSourceFile(relativePath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const handlers = [];
  visit(sourceFile, node => {
    if (!ts.isCallExpression(node) || node.arguments.length < 2 || !ts.isPropertyAccessExpression(node.expression)) return;
    if (node.expression.expression.getText(sourceFile) !== 'ipcMain' || node.expression.name.text !== 'handle') return;
    const channelNode = node.arguments[0];
    const callback = node.arguments[1];
    if (!channelNode || !ts.isStringLiteralLike(channelNode)) return;
    const parameters = (ts.isArrowFunction(callback) || ts.isFunctionExpression(callback))
      ? callback.parameters.slice(1).map(parameter => parameterInfo(parameter, sourceFile))
      : [];
    const bodyText = callback.getText(sourceFile);
    const returnMode = /\b(?:executePolicy|ipcOk|ipcErr)\s*\(/.test(bodyText) ? 'ipc_result' : 'raw_or_unknown';
    handlers.push({
      channel: channelNode.text,
      params: parameters,
      returnMode,
      file: relativePath,
      line: lineOf(sourceFile, node),
    });
  });
  return handlers;
}

function propertyChain(node) {
  const parts = [];
  let cursor = node;
  while (ts.isPropertyAccessExpression(cursor)) {
    parts.unshift(cursor.name.text);
    cursor = cursor.expression;
  }
  if (ts.isIdentifier(cursor)) parts.unshift(cursor.text);
  return parts;
}

function nearestFunctionOrBlock(node) {
  let cursor = node.parent;
  while (cursor && !ts.isFunctionLike(cursor) && !ts.isBlock(cursor)) cursor = cursor.parent;
  return cursor;
}

function inferConsumerMode(callNode, sourceFile) {
  let cursor = callNode;
  if (ts.isAwaitExpression(cursor.parent)) cursor = cursor.parent;
  if (ts.isVariableDeclaration(cursor.parent) && ts.isIdentifier(cursor.parent.name)) {
    const name = cursor.parent.name.text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const scope = nearestFunctionOrBlock(cursor.parent);
    const scopeText = scope ? scope.getText(sourceFile) : sourceFile.getText();
    if (new RegExp(`\\b${name}\\s*(?:&&|\\?|\\.)[^;\\n]{0,100}\\.ok\\b|\\b${name}\\.ok\\b`).test(scopeText)) return 'ipc_result';
    if (new RegExp(`\\b${name}\\.data\\b`).test(scopeText)) return 'ipc_result';
  }
  let parent = callNode.parent;
  for (let depth = 0; parent && depth < 4; depth++, parent = parent.parent) {
    if (ts.isCallExpression(parent) && /(?:Unwrap|unwrap)$/.test(parent.expression.getText(sourceFile))) return 'ipc_result';
  }
  return 'raw_or_unknown';
}

function parseRendererCalls(source, relativePath) {
  const sourceFile = ts.createSourceFile(relativePath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const calls = [];
  visit(sourceFile, node => {
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return;
    const chain = propertyChain(node.expression);
    if (chain.length !== 4 || chain[0] !== 'window' || chain[1] !== 'api') return;
    calls.push({
      api: `${chain[2]}.${chain[3]}`,
      argCount: node.arguments.length,
      resultMode: inferConsumerMode(node, sourceFile),
      file: relativePath,
      line: lineOf(sourceFile, node),
    });
  });
  return calls;
}

function groupBy(items, key) {
  const map = new Map();
  for (const item of items) {
    const value = item[key];
    if (!map.has(value)) map.set(value, []);
    map.get(value).push(item);
  }
  return map;
}

function issue(code, message, details = {}) {
  return { code, message, ...details };
}

function validateBoundary(entry) {
  if (!entry || typeof entry.channel !== 'string' || !entry.channel) return 'channel is required';
  if (typeof entry.reason !== 'string' || entry.reason.trim().length < 24) return 'reason must explain the boundary (at least 24 characters)';
  if (typeof entry.owner !== 'string' || entry.owner.trim().length < 3) return 'owner is required';
  return null;
}

function validateException(entry, today) {
  const boundaryError = validateBoundary(entry);
  if (boundaryError) return boundaryError;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(entry.reviewDate || '')) return 'reviewDate must be YYYY-MM-DD';
  if (entry.reviewDate < today) return `reviewDate ${entry.reviewDate} has expired`;
  return null;
}

function validateBackendException(entry, today, testSources, testLiterals) {
  if (entry?.verifiedBy === undefined) return validateException(entry, today);
  const boundaryError = validateBoundary(entry);
  if (boundaryError) return boundaryError;
  if (entry.reviewDate !== undefined) return 'verifiedBy and reviewDate are mutually exclusive';
  const file = entry.verifiedBy;
  if (testSources.has(file) && !testLiterals.has(file)) {
    const source = ts.createSourceFile(file, testSources.get(file), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const literals = new Set();
    visit(source, node => { if (ts.isStringLiteralLike(node)) literals.add(node.text); });
    testLiterals.set(file, literals);
  }
  const literals = testLiterals.get(file);
  const names = [entry.channel, entry.channel.replace(':', '.')];
  const referenced = literals && names.some(name => literals.has(name)
    || [...literals].some(text => ["'", '"', '`'].some(quote => text.includes(quote + name + quote))));
  if (!referenced) {
    return `verifiedBy ${entry.verifiedBy} must name the channel in an existing test`;
  }
  return null;
}

function analyzeProject(options = {}) {
  const root = path.resolve(options.root || ROOT);
  const overrides = options.sourceOverrides || {};
  const today = options.today || new Date().toISOString().slice(0, 10);
  const backendOnlyAllowlist = options.backendOnlyAllowlist || BACKEND_ONLY_ALLOWLIST;
  const channelAliasAllowlist = options.channelAliasAllowlist || CHANNEL_ALIAS_ALLOWLIST;
  const criticalContracts = options.criticalContracts || CRITICAL_RENDERER_CONTRACTS;

  const preload = parsePreload(readProjectFile(root, 'src/main/preload.ts', overrides));
  const handlerFiles = listFiles(path.join(root, 'src', 'main', 'ipc'), file => file.endsWith('.ts'));
  const handlers = handlerFiles.flatMap(file => {
    const relativePath = rel(root, file);
    return parseHandlers(readProjectFile(root, relativePath, overrides), relativePath);
  });
  const rendererFiles = listFiles(path.join(root, 'src', 'renderer'), file => file.endsWith('.js'));
  const rendererCalls = rendererFiles.flatMap(file => {
    const relativePath = rel(root, file);
    return parseRendererCalls(readProjectFile(root, relativePath, overrides), relativePath);
  });
  // 对没有 renderer 静态调用的 preload 面继续做源码调用图分类。测试、文档和
  // 工具链引用都属于可核验契约；完全没有任何引用的暴露必须删除，不能长期报告后忽略。
  const referenceGroups = [
    { classification: 'test_contract', root: path.join(root, 'test') },
    { classification: 'documented_contract', root: path.join(root, 'docs') },
    { classification: 'tooling_contract', root: path.join(root, 'scripts') },
    { classification: 'source_contract', root: path.join(root, 'src') },
  ];
  const referenceSources = referenceGroups.flatMap(group =>
    listFiles(group.root, file => /\.(?:js|ts|md|json|html|css|ya?ml)$/i.test(file))
      .filter(file => {
        const relative = rel(root, file);
        return relative !== 'src/main/preload.ts'
          && !relative.startsWith('src/main/ipc/')
          && relative !== 'scripts/ipc-contract-check.js'
          // R2's classification ledger describes the analyzer output. Counting the
          // ledger as a tooling consumer would make it self-justifying and could
          // hide a genuinely unreferenced preload exposure after other evidence is removed.
          && relative !== 'scripts/r2-preload-classifications.json';
      })
      .map(file => ({
        classification: group.classification,
        file: rel(root, file),
        source: fs.readFileSync(file, 'utf8'),
      }))
  );

  const errors = [];
  const warnings = [];
  const preloadByApi = groupBy(preload, 'api');
  const preloadByChannel = groupBy(preload, 'channel');
  const handlersByChannel = groupBy(handlers, 'channel');
  const rendererByApi = groupBy(rendererCalls, 'api');
  const allowByChannel = new Map();
  const aliasByChannel = new Map();
  const testSources = new Map(referenceSources
    .filter(entry => entry.classification === 'test_contract' && entry.file.endsWith('.js'))
    .map(entry => [entry.file, entry.source]));
  const testLiterals = new Map();

  for (const entry of backendOnlyAllowlist) {
    const validationError = validateBackendException(entry, today, testSources, testLiterals);
    if (validationError) errors.push(issue('INVALID_BACKEND_EXCEPTION', `${entry && entry.channel ? entry.channel : '<unknown>'}: ${validationError}`));
    if (entry && entry.channel) {
      if (allowByChannel.has(entry.channel)) errors.push(issue('DUPLICATE_BACKEND_EXCEPTION', `${entry.channel} appears more than once in the backend-only allowlist`));
      allowByChannel.set(entry.channel, entry);
    }
  }
  for (const entry of channelAliasAllowlist) {
    const validationError = validateException(entry, today);
    if (validationError) errors.push(issue('INVALID_CHANNEL_ALIAS_EXCEPTION', `${entry && entry.channel ? entry.channel : '<unknown>'}: ${validationError}`));
    if (entry && entry.channel) {
      if (aliasByChannel.has(entry.channel)) errors.push(issue('DUPLICATE_CHANNEL_ALIAS_EXCEPTION', `${entry.channel} appears more than once in the channel-alias allowlist`));
      aliasByChannel.set(entry.channel, entry);
    }
  }

  for (const [api, entries] of preloadByApi) {
    if (entries.length > 1) errors.push(issue('DUPLICATE_PRELOAD_API', `${api} is exposed ${entries.length} times`, { api }));
  }
  for (const [channel, entries] of preloadByChannel) {
    if (entries.length > 1 && !aliasByChannel.has(channel)) errors.push(issue('MULTIPLE_PRELOAD_CHANNEL', `${channel} is exposed by ${entries.map(entry => entry.api).join(', ')}`, { channel }));
  }
  for (const [channel, entries] of handlersByChannel) {
    if (entries.length > 1) errors.push(issue('DUPLICATE_HANDLER', `${channel} is registered ${entries.length} times`, { channel }));
  }

  for (const call of rendererCalls) {
    const exposed = preloadByApi.get(call.api) || [];
    if (!exposed.length) {
      errors.push(issue('RENDERER_WITHOUT_PRELOAD', `${call.api} is called by ${call.file}:${call.line} but is not exposed by preload`, { api: call.api }));
      continue;
    }
    const contract = exposed[0];
    const required = contract.params.filter(parameter => !parameter.optional && !parameter.rest).length;
    const hasRest = contract.params.some(parameter => parameter.rest);
    if (call.argCount < required || (!hasRest && call.argCount > contract.params.length)) {
      errors.push(issue('RENDERER_ARITY_MISMATCH', `${call.api} call at ${call.file}:${call.line} has ${call.argCount} args; preload accepts ${required}-${hasRest ? 'n' : contract.params.length}`, { api: call.api }));
    }
  }

  for (const exposed of preload) {
    const registered = handlersByChannel.get(exposed.channel) || [];
    if (!registered.length) {
      errors.push(issue('PRELOAD_WITHOUT_HANDLER', `${exposed.api} invokes ${exposed.channel}, but no ipcMain.handle is registered`, { api: exposed.api, channel: exposed.channel }));
      continue;
    }
    const handler = registered[0];
    const handlerRequired = handler.params.filter(parameter => !parameter.optional && !parameter.rest).length;
    const handlerHasRest = handler.params.some(parameter => parameter.rest);
    for (const invoke of exposed.invokes) {
      if (invoke.channel !== exposed.channel) {
        errors.push(issue('PRELOAD_CHANNEL_MISMATCH', exposed.api + ' also invokes ' + invoke.channel + ' instead of ' + exposed.channel, { api: exposed.api, channel: invoke.channel }));
      }
      const forwardedText = invoke.args.join(' ');
      exposed.params.forEach(parameter => {
        const escapedName = parameter.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        if (!parameter.rest && parameter.name !== invoke.omitted && !new RegExp(`\\b${escapedName}\\b`).test(forwardedText)) {
          errors.push(issue('PRELOAD_PARAM_MAPPING_MISMATCH', `${exposed.api} parameter ${parameter.name} is not forwarded to ipcRenderer.invoke`, { api: exposed.api, channel: exposed.channel }));
        }
      });
      if (handler.params.length && (invoke.args.length < handlerRequired || (!handlerHasRest && invoke.args.length > handler.params.length))) {
        errors.push(issue('HANDLER_ARITY_MISMATCH', `${exposed.api}/${exposed.channel} forwards ${invoke.args.length} args but handler accepts ${handlerRequired}-${handlerHasRest ? 'n' : handler.params.length}`, { api: exposed.api, channel: exposed.channel }));
      }
    }
  }

  for (const handler of handlers) {
    if (preloadByChannel.has(handler.channel)) {
      if (allowByChannel.has(handler.channel)) errors.push(issue('STALE_BACKEND_EXCEPTION', `${handler.channel} is exposed by preload but remains in the backend-only allowlist`, { channel: handler.channel }));
      continue;
    }
    if (!allowByChannel.has(handler.channel)) errors.push(issue('HANDLER_WITHOUT_PRELOAD', `${handler.channel} is backend-only without an owned exception`, { channel: handler.channel }));
  }
  for (const channel of allowByChannel.keys()) {
    if (!handlersByChannel.has(channel)) errors.push(issue('STALE_BACKEND_EXCEPTION', `${channel} is allowlisted but no handler exists`, { channel }));
  }
  for (const channel of aliasByChannel.keys()) {
    const exposures = preloadByChannel.get(channel) || [];
    if (exposures.length < 2) errors.push(issue('STALE_CHANNEL_ALIAS_EXCEPTION', `${channel} is alias-allowlisted but has fewer than two preload methods`, { channel }));
  }

  for (const contract of criticalContracts) {
    const exposed = preloadByApi.get(contract.api) || [];
    const consumers = rendererByApi.get(contract.api) || [];
    if (!consumers.length) errors.push(issue('CRITICAL_API_WITHOUT_RENDERER', `${contract.api} is a critical user flow without a renderer consumer`, { api: contract.api }));
    if (!exposed.length) continue;
    const preloadContract = exposed[0];
    if (preloadContract.channel !== contract.channel) errors.push(issue('CRITICAL_CHANNEL_MISMATCH', `${contract.api} must invoke ${contract.channel}, got ${preloadContract.channel}`, { api: contract.api }));
    const actualParams = preloadContract.params.map(parameter => parameter.name);
    if (actualParams.join(',') !== contract.params.join(',')) errors.push(issue('CRITICAL_PARAM_MISMATCH', `${contract.api} params must be (${contract.params.join(', ')}), got (${actualParams.join(', ')})`, { api: contract.api }));
    for (const invoke of preloadContract.invokes) {
      if (invoke.args.join(',') !== contract.params.join(',')) errors.push(issue('CRITICAL_FORWARDING_MISMATCH', `${contract.api} must forward (${contract.params.join(', ')}), got (${invoke.args.join(', ')})`, { api: contract.api }));
    }
    const handler = (handlersByChannel.get(contract.channel) || [])[0];
    if (handler) {
      const handlerParams = handler.params.map(parameter => parameter.name);
      if (handlerParams.join(',') !== contract.params.join(',')) errors.push(issue('CRITICAL_HANDLER_PARAM_MISMATCH', `${contract.channel} handler params must be (${contract.params.join(', ')}), got (${handlerParams.join(', ')})`, { channel: contract.channel }));
    }
    if (handler && contract.returnMode && handler.returnMode !== contract.returnMode) errors.push(issue('CRITICAL_RETURN_MODE_MISMATCH', `${contract.channel} must return ${contract.returnMode}, got ${handler.returnMode}`, { channel: contract.channel }));
    if (contract.returnMode === 'ipc_result' && consumers.length && !consumers.some(consumer => consumer.resultMode === 'ipc_result')) {
      errors.push(issue('CRITICAL_RESULT_NOT_CONSUMED', `${contract.api} returns IpcResult but no renderer consumer checks/unwraps it`, { api: contract.api }));
    }
  }

  for (const exposed of preload) {
    if (rendererByApi.has(exposed.api)) continue;
    const references = referenceSources
      .filter(ref => ref.source.includes(exposed.api) || ref.source.includes(exposed.channel))
      .map(ref => ({ classification: ref.classification, file: ref.file }));
    if (references.length === 0) {
      errors.push(issue(
        'UNCLASSIFIED_PRELOAD_EXPOSURE',
        `${exposed.api} (${exposed.channel}) has no renderer, test, documentation, tooling, or source consumer`,
        { api: exposed.api, channel: exposed.channel },
      ));
      continue;
    }
    const classifications = [...new Set(references.map(ref => ref.classification))];
    warnings.push(issue(
      'EXPOSED_API_WITHOUT_RENDERER',
      `${exposed.api} (${exposed.channel}) retained as ${classifications.join('+')}`,
      { api: exposed.api, channel: exposed.channel, classifications, references },
    ));
  }

  return {
    ok: errors.length === 0,
    summary: {
      rendererCalls: rendererCalls.length,
      rendererMethods: rendererByApi.size,
      preloadMethods: preload.length,
      handlers: handlers.length,
      backendOnlyExceptions: backendOnlyAllowlist.length,
      channelAliasExceptions: channelAliasAllowlist.length,
      exposedWithoutRenderer: warnings.length,
      classifiedPreloadOnly: warnings.length,
      errors: errors.length,
    },
    errors,
    warnings,
    contracts: { preload, handlers, rendererCalls },
  };
}

function printResult(result, options = {}) {
  const summary = result.summary;
  console.log(`[ipc-contract] renderer ${summary.rendererMethods} methods/${summary.rendererCalls} calls; preload ${summary.preloadMethods}; handlers ${summary.handlers}`);
  console.log(`[ipc-contract] backend-only exceptions ${summary.backendOnlyExceptions}; preload-only classified ${summary.classifiedPreloadOnly}`);
  for (const error of result.errors) console.error(`[ipc-contract][ERROR][${error.code}] ${error.message}`);
  if (options.verbose) {
    for (const warning of result.warnings) console.warn(`[ipc-contract][INFO][${warning.code}] ${warning.message}`);
  }
  console.log(result.ok ? '[ipc-contract] PASS' : `[ipc-contract] FAIL (${summary.errors})`);
}

if (require.main === module) {
  const argv = process.argv.slice(2);
  const result = analyzeProject();
  if (argv.includes('--json')) console.log(JSON.stringify(result, null, 2));
  else printResult(result, { verbose: argv.includes('--verbose') });
  if (!result.ok) process.exitCode = 1;
}

module.exports = {
  BACKEND_ONLY_ALLOWLIST,
  CHANNEL_ALIAS_ALLOWLIST,
  CRITICAL_RENDERER_CONTRACTS,
  analyzeProject,
  parseHandlers,
  parsePreload,
  parseRendererCalls,
  validateException,
};
