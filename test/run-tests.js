'use strict';
/**
 * 工智策 全量自动化测试套件 v3.0
 * 运行: npx electron test/run-tests.js
 * API 签名已与 dist/ 编译输出完全对齐
 * 基线（2026-07-23 V6.0 Q5 测试清账后）：901 通过 / 0 失败 / 29 跳过（共 930）。
 *   跳过 = ml_server 离线段（在线自测激活后自动转跑）+ SQ1 已并入 SQ4（v43 退役后无法独立构造 v42 前态）。
 *   DOE/HAZOP/MOC/实验设计中心四中心已 Q3 退役、其表 Q4 删除，相关段落 Q5 已整段摘除。
 */

const { app } = require('electron');
const os      = require('os');
const path    = require('path');
const fs      = require('fs');
const crypto  = require('crypto');
const { run: runCoreFoundation } = require('./domains/core-foundation');
const { run: runTaskLifecycle } = require('./domains/task-lifecycle');
const { run: runContextSecurity } = require('./domains/context-security');
const { run: runPhase8Regression } = require('./domains/phase8-regression');
const { run: runGraphBuilder } = require('./domains/graph-builder');
const { run: runHistorianOutbound } = require('./domains/historian-outbound');
const { run: runS36ToS39 } = require('./domains/derived-evidence');
const { run: runIndustryPack } = require('./domains/industry-pack');
const { run: runTwoStageDimensionless } = require('./domains/two-stage-dimensionless');
const { run: runDvrPropsTools } = require('./domains/dvr-props-tools');
const { run: runOwnershipProcessIsolation } = require('./domains/ownership-process-isolation');
const { run: runProcessPackRoundtrip } = require('./domains/process-pack-roundtrip');
const { run: runMlNamespaceCapability } = require('./domains/ml-namespace-capability');
const { run: runPlatformSafetyNet } = require('./domains/platform-safety-net');
const { run: runUnitsArbitrationHistorian } = require('./domains/units-arbitration-historian');
const { run: runS64OnlineMl } = require('./domains/s64-online-ml');
const { run: runS65S66LlmGoldenBatch } = require('./domains/s65-s66-llm-golden-batch');
const { run: runEconomicFoundations } = require('./domains/economic-foundations');
const { run: runWhatifEconomicScale } = require('./domains/whatif-economic-scale');
const { run: runScaleupRiskTopology } = require('./domains/scaleup-risk-topology');
const { run: runHealthIndustrySandbox } = require('./domains/health-industry-sandbox');
const { run: runTraceCompliance } = require('./domains/trace-compliance');
const { run: runQualitySopDiagnosis } = require('./domains/quality-sop-diagnosis');
const { run: runDemoGovernanceLicense } = require('./domains/demo-governance-license');
const { run: runCollaborationCsvBacklog } = require('./domains/collaboration-csv-backlog');
const { run: runSeedLineageDemo } = require('./domains/seed-lineage-demo');
const { run: runProductizationQuicksetup } = require('./domains/productization-quicksetup');
const { run: runMigrationReliability } = require('./domains/migration-reliability');
const { run: runServiceAuthorizationIpc } = require('./domains/service-authorization-ipc');
const { run: runInstallationLicenseRepository } = require('./domains/installation-license-repository');
const { run: runPageAuthSafety } = require('./domains/page-auth-safety');
const { run: runBackupReleaseGovernance } = require('./domains/backup-release-governance');
const { run: runWhatifScaleupUi } = require('./domains/whatif-scaleup-ui');
const { run: runSimulationFeedback } = require('./domains/simulation-feedback');
const { run: runEconomicExpressionRules } = require('./domains/economic-expression-rules');
const { run: runExpressionScaleupParsing } = require('./domains/expression-scaleup-parsing');
const { run: runDashboardDiagnostics } = require('./domains/dashboard-diagnostics');
const { run: runMechanismGovernance } = require('./domains/mechanism-governance');
const { run: runQualityAggregation } = require('./domains/quality-aggregation');
const { run: runSecurityCredibilityRegression } = require('./domains/security-credibility-regression');
const { run: runMlSafetyOffline } = require('./domains/ml-safety-offline');
const { run: runUiGovernanceStatic } = require('./domains/ui-governance-static');
const { run: runPresentationSafetyRegression } = require('./domains/presentation-safety-regression');
const { run: runQuantityFormatting } = require('./domains/quantity-formatting');
const { run: runDataFactoryMechanism } = require('./domains/data-factory-mechanism');
const { run: runDataFactoryDefects } = require('./domains/data-factory-defects');
const { run: runDataFactoryVersioning } = require('./domains/data-factory-versioning');
const { run: runRuntimeModeA1 } = require('./domains/runtime-mode-a1');
const { run: runShellNavigationUi } = require('./domains/shell-navigation-ui');
const { run: runAuditChainQw1 } = require('./domains/audit-chain-qw1');
const { run: runRetiredModuleCleanup } = require('./domains/retired-module-cleanup');
const { run: runV45Migration } = require('./domains/v45-migration');
const { run: runB1FourOrthogonal } = require('./domains/b1-four-orthogonal');
const { run: runH1QualityGate } = require('./domains/h1-quality-gate');
const { run: runH2TrainingAdmission } = require('./domains/h2-training-admission');
const { run: runC1Provenance } = require('./domains/c1-provenance');
const { run: runD1VariableSemantics } = require('./domains/d1-variable-semantics');
const { run: runE1QuantityCore } = require('./domains/e1-quantity-core');
const { run: runB3SixLayerProvenance } = require('./domains/b3-six-layer-provenance');
const { run: runO1bOutboundProvenance } = require('./domains/o1b-outbound-provenance');
const { run: runC2EvidenceDrawer } = require('./domains/c2-evidence-drawer');
const { run: runE2EconomicDimension } = require('./domains/e2-economic-dimension');
const { run: runG5cThreeTierDisclosure } = require('./domains/g5c-three-tier-disclosure');
const { run: runF1V47Migration } = require('./domains/f1-v47-migration');
const { run: runJ1V52EconomicMigration } = require('./domains/j1-v52-economic-migration');
const { run: runK1V50Migration } = require('./domains/k1-v50-migration');
const { run: runG1FileAdapters } = require('./domains/g1-file-adapters');
const { run: runA3sSteadyState } = require('./domains/a3s-steady-state');
const { run: runG2LimsAdapter } = require('./domains/g2-lims-adapter');
const { run: runI1ReconciliationPrecision } = require('./domains/i1-reconciliation-precision');
const { run: runN1ProductionEvidence } = require('./domains/n1-production-evidence');
const { run: runG3cConfigurationChangeSet } = require('./domains/g3c-configuration-change-set');
const { run: runN01SandboxAlias } = require('./domains/n01-sandbox-alias');

// 回归套件不渲染窗口；在无可用 GPU 的 Windows/CI 会话中必须在 ready 前关闭硬件加速，
// 否则 Chromium 会因 GPU 进程连续启动失败直接终止，掩盖真实测试结果。
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-gpu');
app.commandLine.appendSwitch('no-sandbox');

// 回归默认与已安装应用的常驻 ML 服务隔离，避免训练/clear_data 误写真实模型池。
// 需要激活在线 ML 段时，由调用方显式传入 COGNIPLANT_TEST_ML_SERVICE_URL。
process.env.NODE_ENV = 'test';
if (!process.env.COGNIPLANT_TEST_ML_SERVICE_URL) {
  process.env.COGNIPLANT_TEST_ML_SERVICE_URL = 'http://127.0.0.1:17766';
}

// 测试可能由 IDE、PowerShell 管道或 CI 日志采集器启动；它们提前关闭
// stdout/stderr 时，Node 会以 EPIPE 触发流 error 事件。测试结果已无处可写，
// 不应因此让 Electron 主进程报未捕获异常；其他流错误仍按原语义抛出。
function ignoreBrokenOutputPipe(stream) {
  stream.on('error', (error) => {
    if (error && error.code === 'EPIPE') return;
    throw error;
  });
}
ignoreBrokenOutputPipe(process.stdout);
ignoreBrokenOutputPipe(process.stderr);

const C = {
  reset:'\x1b[0m', bold:'\x1b[1m',
  green:'\x1b[32m', red:'\x1b[31m', yellow:'\x1b[33m',
  cyan:'\x1b[36m',  gray:'\x1b[90m', blue:'\x1b[34m',
};
const PASS=`${C.green}✓${C.reset}`, FAIL=`${C.red}✗${C.reset}`, SKIP=`${C.yellow}⊘${C.reset}`;
const REQUIRE_ONLINE_ML = process.env.COGNIG_REQUIRE_ONLINE_ML === '1';

// V6.5 E1/T1-5、E2/T2-5：经济模块运行时总开关（默认关）。关闭态下本文件的经济域整段
// 不跑——主链不为下线模块陪跑；保鲜链 `npm run verify:econ` 以打开态跑同一份产物，
// 那时这些域会真的执行。开关解析口径与主进程同源（dist/shared/economics-flag）。
// 计 7 处：S70/S76/经济表达式规则/E2 经济维度/J1 v52 经济迁移 5 个整域跳过 +
// S83（assessEcon 真实数值，scaleup-risk-topology 域）+ SGX-7（同为 assessEcon，
// security-credibility-regression 域）——T2-1 给 assessEcon 加了
// isEconomicsEnabled() 前置 throw，关闭态下真调用会抛错而不是返回可断言的结果。
// 注：S117（econ:quickSetup，productization-quicksetup 域）表面上也调用经济
// IPC，但它绕开单一注册边界直调 handler、且所需 econ_items/econ_field_links
// 由 database.ts 无条件播种，两条路径都不受总开关影响，不需要也不应该跳过。
const { isEconomicsEnabled } = require('../dist/shared/economics-flag');
const ECONOMICS_ONLINE = isEconomicsEnabled();

let total=0, passed=0, failed=0, skipped=0;
const failures=[];
let testDirForCleanup = null;
let testResourcesClosed = false;
let testExitCode = null;

// 不在测试主体中删除 userData：主进程中的异步日志流可能尚未完成 open/write。
// Electron 真正退出后再清理，避免 logs/app.log 出现 ENOENT 竞态。
function cleanupTestDirAfterElectronExit() {
  if (!testResourcesClosed || !testDirForCleanup) return;
  try { fs.rmSync(testDirForCleanup, { recursive:true, force:true }); } catch (_) {}
  testDirForCleanup = null;
}
app.once('will-quit', () => {
  cleanupTestDirAfterElectronExit();
  // Electron 可在 app.quit() 后先于后备 timer 结束进程；显式传递测试结果，
  // 避免失败套件被错误地报告为 0。
  if (testExitCode !== null) process.exit(testExitCode);
});
process.once('exit', cleanupTestDirAfterElectronExit);

function section(name){ console.log(`\n${C.bold}${C.blue}── ${name} ${'─'.repeat(Math.max(0,52-name.length))}${C.reset}`); }
function ok(msg) { total++; passed++;  console.log(`  ${PASS} ${C.gray}${msg}${C.reset}`); }
function ko(msg,e){ total++; failed++;  const d=e instanceof Error?e.message:String(e); console.log(`  ${FAIL} ${C.red}${msg}${C.reset}`); if(d&&d!=='false') console.log(`     ${C.yellow}↳ ${d.slice(0,180)}${C.reset}`); failures.push({msg,detail:d}); }
function skip(msg){
  if (REQUIRE_ONLINE_ML && /^ml_server 离线/.test(msg)) {
    ko(msg, new Error(`ML_REQUIRED_BUT_OFFLINE: ${msg}`));
    return;
  }
  total++; skipped++; console.log(`  ${SKIP} ${C.yellow}${msg}${C.reset}`);
}
async function t(name,fn){ try{ await fn(); ok(name); }catch(e){ ko(name,e); } }
function assert(c,m)    { if(!c) throw new Error(m||'Assertion failed'); }
function assertEq(a,b,m){ if(a!==b) throw new Error(`${m||''}: ${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`); }
function assertGt(a,b,m){ if(!(a>b)) throw new Error(`${m||''}: ${a} ≤ ${b}`); }
function assertNotNull(v,m){ if(v==null) throw new Error(m||'Expected non-null'); }
function assertArr(v,n,m){ assert(Array.isArray(v)&&v.length>=n, m||`Expected array≥${n}`); }

app.whenReady().then(async () => {
  const testDir = path.join(os.tmpdir(),'gzt_test_'+Date.now());
  fs.mkdirSync(testDir,{recursive:true});
  testDirForCleanup = testDir;
  try{ app.setPath('userData',testDir); }catch(_){}

  console.log(`${C.bold}${C.cyan}
╔══════════════════════════════════════════════════╗
║       工智策  全量自动化测试套件 v3.0            ║
╚══════════════════════════════════════════════════╝${C.reset}`);
  console.log(`${C.gray}测试数据库: ${testDir}${C.reset}\n`);

  const R = path.join(__dirname,'..');
  const load=(n,f)=>{ try{f();}catch(e){console.log(`${C.yellow}⚠ ${n}: ${e.message.slice(0,80)}${C.reset}`);}};

  let dbMod,TaskStatus,taskRepo,processRepo,auditRepo,recommendRepo,
      ruleRepo,settingsRepo,graphRepo,stateMachine,graphRag,
      archiveSvc,licenseSvc,mlBridge,limitsRepo,promptRepo,packSvc;
  let runManifestSvc;

  load('database',    ()=>{ dbMod        = require(path.join(R,'dist/main/database')); });
  load('enums',       ()=>{ ({TaskStatus}= require(path.join(R,'dist/shared/enums'))); });
  load('taskRepo',    ()=>{ ({taskRepository:taskRepo}                = require(path.join(R,'dist/repositories/task-repository'))); });
  load('processRepo', ()=>{ ({processRepository:processRepo}          = require(path.join(R,'dist/repositories/process-repository'))); });
  load('auditRepo',   ()=>{ ({auditRepository:auditRepo}              = require(path.join(R,'dist/repositories/audit-repository'))); });
  load('recRepo',     ()=>{ ({recommendationRepository:recommendRepo} = require(path.join(R,'dist/repositories/recommendation-repository'))); });
  load('ruleRepo',    ()=>{ ({ruleRepository:ruleRepo}                = require(path.join(R,'dist/repositories/rule-repository'))); });
  load('settingsRepo',()=>{ ({settingsRepository:settingsRepo}        = require(path.join(R,'dist/repositories/settings-repository'))); });
  load('graphRepo',   ()=>{ ({graphRepository:graphRepo}              = require(path.join(R,'dist/repositories/graph-repository'))); });
  load('limitsRepo',  ()=>{ ({industrialLimitsRepository:limitsRepo}  = require(path.join(R,'dist/repositories/industrial-limits-repository'))); });
  load('promptRepo',  ()=>{ ({promptTemplateRepository:promptRepo}    = require(path.join(R,'dist/repositories/prompt-template-repository'))); });
  load('stateMachine',()=>{ ({taskStateMachine:stateMachine}          = require(path.join(R,'dist/services/task-state-machine'))); });
  load('graphRag',    ()=>{ ({graphRagService:graphRag}               = require(path.join(R,'dist/services/graph-rag-service'))); });
  load('archiveSvc',  ()=>{ ({archiveMaintenanceService:archiveSvc}   = require(path.join(R,'dist/services/archive-maintenance-service'))); });
  load('licenseSvc',  ()=>{ ({licenseService:licenseSvc}              = require(path.join(R,'dist/services/license-service'))); });
  load('mlBridge',    ()=>{ ({mlBridgeService:mlBridge}               = require(path.join(R,'dist/services/ml-bridge-service'))); });
  load('packSvc',     ()=>{ packSvc                                   = require(path.join(R,'dist/services/industry-pack-service')); });
  load('runManifestSvc', ()=>{ ({runManifestService:runManifestSvc}  = require(path.join(R,'dist/services/run-manifest-service'))); });

  // 初始化数据库（显式传路径，绕过 app.setPath 在 whenReady 后失效的问题）
  let db;
  try{
    const dbPath = path.join(testDir, 'gongzhice.db');
    if(dbMod.initDatabase) dbMod.initDatabase(dbPath);
    db = dbMod.getDatabase();
  }catch(e){ console.log(`${C.red}× DB 初始化失败: ${e.message}${C.reset}`); }

  // 迁移列已全部并入 CREATE TABLE（2026-05-29 schema 修复），无需手动补跑
  if(db){
    console.log(`${C.gray}ℹ Schema 完整（所有列已在 CREATE TABLE 中声明）${C.reset}`);
  }

  const { existingTables, taskIds, tid0 } = await runCoreFoundation({
    R, testDir, path, fs, crypto, C,
    section, t, ok, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
    db, dbMod, runManifestSvc, settingsRepo, taskRepo, processRepo, recommendRepo,
    ruleRepo, auditRepo, graphRepo, graphRag, archiveSvc,
  });

  await runTaskLifecycle({
    C, section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
    db, taskRepo, processRepo, recommendRepo, stateMachine, licenseSvc,
    promptRepo, limitsRepo,
  });

  const { ctxBuilder } = await runContextSecurity({
    R, path, fs, os, C, section, t, load, skip, assert, assertEq,
    assertNotNull, assertArr, db, taskRepo, processRepo, graphRepo,
    settingsRepo, mlBridge,
  });

  const { routingRepo, corpusRepo } = await runPhase8Regression({
    R, path, load, C, section, t, skip, assert, assertEq,
    assertNotNull, assertArr, db, existingTables,
  });

  await runGraphBuilder({
    R, path, load, section, t, skip, assert, assertEq, assertNotNull, assertArr,
    graphRepo, taskRepo, processRepo, ctxBuilder,
  });

  await runHistorianOutbound({
    R, path, fs, testDir, dbMod, graphRepo, taskRepo,
    section, t, skip, assert, assertEq, assertNotNull,
  });


  await runS36ToS39({
    R, path, dbMod, processRepo, taskRepo, graphRepo, promptRepo,
    section, t, skip, assert, assertEq, assertNotNull,
  });

  // ══ S40 G0 行业包机制 ══════════════════════════════════════════════════════
  await runIndustryPack({
    path, testDir, dbMod, packSvc, section, t, skip, assert, assertEq,
  });

  const { db: restoredDb } = await runTwoStageDimensionless({
    R, path, testDir, db, dbMod, load, auditRepo, routingRepo, corpusRepo,
    graphRepo, taskRepo, section, t, skip, assert, assertEq, assertNotNull,
  });
  db = restoredDb;

  // ───────────────────────────────────────────────────────────────────────
  await runDvrPropsTools({
    R, path, db, dbMod, load, graphRag, graphRepo, taskRepo, settingsRepo,
    section, t, skip, assert, assertEq, assertNotNull,
  });

  // ── S47 C 类字段强制外发阻断（不依赖脱敏规则）────────────────────────────────
  await runOwnershipProcessIsolation({
    R, path, db, dbMod, packSvc, processRepo, taskRepo, graphRepo, corpusRepo, auditRepo,
    section, t, skip, assert, assertEq, assertGt, assertNotNull,
  });

  await runProcessPackRoundtrip({
    R, path, fs, db, dbMod, packSvc, graphRepo, taskRepo, processRepo, corpusRepo,
    section, t, skip, assert, assertEq, assertGt, assertNotNull,
  });

  await runMlNamespaceCapability({
    R, path, db, mlBridge, taskRepo, graphRepo, section, t, skip, assert, assertEq, assertNotNull,
  });

  // ───────────────────────────────────────────────────────────────────────
  await runPlatformSafetyNet({
    R, path, dbMod, taskRepo, graphRepo, section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
  });
  // ───────────────────────────────────────────────────────────────────────
  await runUnitsArbitrationHistorian({
    R, path, fs, testDir, dbMod, taskRepo, recommendRepo, graphRepo, section, t, skip, assert, assertEq, assertNotNull,
  });

  // ══ S64 审查修复 ML 在线端到端（P1-02 清池 / 导入→训练贯通 / P2-03 / P2-01 运行时）══
  // 全部用合成工艺码（S64_*），用后清理，绝不触碰真实 needle_coke/fcc 池。ML 离线则全段 skip。
  await runS64OnlineMl({
    R, path, fs, testDir, dbMod, taskRepo, graphRepo, mlBridge, section, t, skip, assert, assertEq,
  });

  // ══ S65 LLM 桩端到端（#6 反馈回流 plumbing / #1 NULL 工艺安全守门 E2E）══════════
  // 用 test/llm-stub-server.js 的确定性桩驱动 callExternalModel 全链路（图谱模式）。
  // #6 不经 LLM/ML（纯反馈回流装配）；#1 经 callExternalModel + 桩，验证 NULL 工艺任务
  // 跳过 ML 预测（不落 needle_coke）并写审计 ML_PREDICT_SKIPPED_NO_PROCESS。
  await runS65S66LlmGoldenBatch({
    R, path, dbMod, taskRepo, graphRepo, TaskStatus, promptRepo, section, t, skip, assert, assertEq, assertNotNull,
  });

  // ══ S70 V4.0 A3 经济账套 ══════════════════════════════════════════════════
  // 价格账套/条目/字段绑定的 DB 不变量（IPC 写 handler 落到同一 SQL）：
  //   激活互斥 / 条目被引用阻断删除 / 账套级联删价格 / upsert 幂等 / 价格 JOIN 取名。
  if (ECONOMICS_ONLINE) {
    await runEconomicFoundations({
      R, path, crypto, dbMod, taskRepo, auditRepo, recommendRepo, graphRepo, promptRepo,
      section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
    });
  } else {
    skip('S70 经济账套域（经济模块已下线，见 verify:econ）');
  }

  // ══ S76 V4.0 A4 What-if 利润推演 ═════════════════════════════════════════════
  if (ECONOMICS_ONLINE) {
    await runWhatifEconomicScale({
      R, path, dbMod, taskRepo, graphRepo, mlBridge, section, t, skip, assert, assertEq, assertNotNull,
    });
  } else {
    skip('S76 What-if 利润推演域（经济模块已下线，见 verify:econ）');
  }

  // ══ S80 V4.0 B1 研发放大三级数据管理 ══════════════════════════════════════
  // S83（assessEcon 真实数值）在经济模块关闭态下按域内部判断整段自跳，见该域文件顶部注释。
  await runScaleupRiskTopology({
    R, path, dbMod, taskRepo, mlBridge, section, t, skip, assert, assertEq, assertGt, assertNotNull, economicsOnline: ECONOMICS_ONLINE,
  });

  // ══ S86 V4.0 C5 设备健康经济损失诊断（退化代理量 / 缺数据降级） ═══════════════
  await runHealthIndustrySandbox({
    R, path, dbMod, taskRepo, graphRepo, section, t, skip, assert, assertEq, assertGt, assertNotNull,
  });

  // ══ S89 任务中心「直接重调」外发弹窗回归 ═══════════════════════════════════
  // BUG①：analysis_failed 任务若 outbound_permission=0（首次外发即被门禁拦下 / hybrid
  // 升级路径未落标志），点「直接重调」直接 callModel 会撞「任务未完成外发确认，禁止调用外部模型」。
  // BUG②：即便补了授权，直接 callModel 也跳过了选模型弹窗——用户选不了模型、看不到可用性、
  // 换过模型也无从感知。
  // 修复锁死：retryCallModelDirect 必须复用 confirmOutboundAndSend（跳过脱敏预览但弹出
  // 「选择外发方式」弹窗 + 实时拉 provider 列表 + 落 outbound_permission），不得自己直调 callModel。
  await runTraceCompliance({
    R, path, fs, db, dbMod, taskRepo, section, t, skip, assert, assertEq, assertNotNull,
  });
  await runQualitySopDiagnosis({
    R, path, db, taskRepo, section, t, skip, assert, assertEq, assertNotNull,
  });

  // ══ S113 O6 针状焦演示 .cgpack 行业包（D2 段入包 + 价格红线 + 提交产物校验）════
  await runDemoGovernanceLicense({
    R, path, fs, dbMod, taskRepo, graphRepo, packSvc, mlBridge, section, t, skip, assert, assertEq, assertNotNull, assertArr,
  });

  // ══ S98 V5.0 V5-9 离线协作包 ═══════════════════════════════════════════════
  await runCollaborationCsvBacklog({
    R, path, fs, testDir, crypto, dbMod, taskRepo, packSvc, section, t, skip, assert, assertEq, assertNotNull,
  });
  await runSeedLineageDemo({
    R, path, fs, testDir, db, dbMod, taskRepo, recommendRepo, processRepo, section, t, skip, assert, assertEq, assertNotNull,
  });
  // ── S115/S117 产品化聚合与快速账套建立领域 ────────────────────────
  // 不受经济总开关影响（S117 直接绕开注册边界调用真实 handler；econ_items/
  // econ_field_links 由 database.ts 无条件播种），关闭态下也应通过，见域内注释。
  await runProductizationQuicksetup({
    R, path, fs, db, section, t, skip, assert, assertEq, assertNotNull,
  });
  const V42_REVERSE_SQL = `
      ALTER TABLE ml_model_cards RENAME TO _rev_v42_cards;
      ALTER TABLE ml_model_registry RENAME TO _rev_v42_reg;
      CREATE TABLE ml_model_registry (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        model_version TEXT NOT NULL UNIQUE,
        process_code TEXT NOT NULL,
        training_job_id INTEGER NOT NULL UNIQUE,
        training_run_id TEXT NOT NULL UNIQUE,
        dataset_sha256 TEXT NOT NULL,
        evidence_sha256 TEXT NOT NULL UNIQUE,
        training_metrics_json TEXT NOT NULL,
        validation_json TEXT NOT NULL,
        artifact_paths_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'candidate' CHECK(status IN ('candidate','validated','approved','active','retired')),
        created_by_user_id INTEGER, created_by_name TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        validated_by_user_id INTEGER, validated_by_name TEXT, validated_at TEXT,
        approved_by_user_id INTEGER, approved_by_name TEXT, approved_at TEXT, approval_note TEXT,
        activated_by_user_id INTEGER, activated_by_name TEXT, activated_at TEXT,
        retired_at TEXT, retired_reason TEXT,
        FOREIGN KEY(training_job_id) REFERENCES experiment_training_jobs(id)
      );
      INSERT INTO ml_model_registry (id, model_version, process_code, training_job_id, training_run_id, dataset_sha256, evidence_sha256, training_metrics_json, validation_json, artifact_paths_json, status, created_by_user_id, created_by_name, created_at, validated_by_user_id, validated_by_name, validated_at, approved_by_user_id, approved_by_name, approved_at, approval_note, activated_by_user_id, activated_by_name, activated_at, retired_at, retired_reason)
        SELECT r.id, r.model_version, r.process_code,
          CAST(replace(replace(run.source_reference,'legacy:experiment_training_jobs:',''),'local:experiment_training_jobs:','') AS INTEGER),
          r.training_run_id, r.dataset_sha256, r.evidence_sha256, r.training_metrics_json, r.validation_json, r.artifact_paths_json, r.status, r.created_by_user_id, r.created_by_name, r.created_at, r.validated_by_user_id, r.validated_by_name, r.validated_at, r.approved_by_user_id, r.approved_by_name, r.approved_at, r.approval_note, r.activated_by_user_id, r.activated_by_name, r.activated_at, r.retired_at, r.retired_reason
        FROM _rev_v42_reg r LEFT JOIN model_training_runs run ON run.id = r.training_run_evidence_id;
      CREATE TABLE ml_model_cards (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        model_registry_id INTEGER NOT NULL UNIQUE,
        model_version TEXT NOT NULL,
        process_code TEXT NOT NULL,
        card_json TEXT NOT NULL,
        card_sha256 TEXT NOT NULL,
        industrial_validation_json TEXT NOT NULL DEFAULT '{}',
        generated_by_user_id INTEGER,
        generated_by_name TEXT NOT NULL,
        generated_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY(model_registry_id) REFERENCES ml_model_registry(id)
      );
      INSERT INTO ml_model_cards SELECT * FROM _rev_v42_cards;
      DROP TABLE _rev_v42_cards;
      DROP TABLE _rev_v42_reg;
      CREATE INDEX IF NOT EXISTS idx_ml_model_registry_process_status ON ml_model_registry(process_code, status, created_at DESC);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_ml_model_registry_one_active_process ON ml_model_registry(process_code) WHERE status = 'active';
      CREATE INDEX IF NOT EXISTS idx_ml_model_cards_process ON ml_model_cards(process_code, updated_at DESC);
      DROP TABLE IF EXISTS model_training_runs;
      DROP TABLE IF EXISTS model_training_candidates;
    `;

  // V6.0 Q4 · v43 退役 16 表的“重建脚本”（SM2 场景1 反向 + SQ4 构造 v42 库副本复用）。
  // v43 是纯 DROP：其“反向”= 把这 16 张退役表重新建回（空表，无 FK/索引，列取 v42 期形态的充分子集，
  // experiment_training_jobs 含 v34 扩列以支撑 SQ4 迁移证据链）。省略 FK 声明使其对连接 FK 开关不敏感、
  // 且不依赖其他表存在，纯为“让 v43 有表可删”的测试脚手架（v43 只按表名 DROP，不关心列）。
  const V43_RECREATE_RETIRED_SQL = `
      CREATE TABLE IF NOT EXISTS doe_campaigns (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, process_code TEXT, objective TEXT, sense TEXT, status TEXT, note TEXT, code TEXT, created_at TEXT DEFAULT (datetime('now')));
      CREATE TABLE IF NOT EXISTS doe_runs (id INTEGER PRIMARY KEY AUTOINCREMENT, campaign_id INTEGER, round_no INTEGER, suggested_json TEXT, acquisition TEXT, status TEXT, result_json TEXT, result_note TEXT, created_at TEXT DEFAULT (datetime('now')), done_at TEXT);
      CREATE TABLE IF NOT EXISTS doe_campaign_factors (id INTEGER PRIMARY KEY AUTOINCREMENT, campaign_id INTEGER, field_code TEXT, factor_type TEXT, low REAL, high REAL, levels_json TEXT, unit TEXT, fixed INTEGER, constraint_json TEXT, sort_order INTEGER);
      CREATE TABLE IF NOT EXISTS doe_campaign_constraints (id INTEGER PRIMARY KEY AUTOINCREMENT, campaign_id INTEGER, expression_json TEXT, description TEXT, enabled INTEGER);
      CREATE TABLE IF NOT EXISTS hazop_studies (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT, process_code TEXT, area_code TEXT, status TEXT, code TEXT, created_at TEXT DEFAULT (datetime('now')));
      CREATE TABLE IF NOT EXISTS hazop_rows (id INTEGER PRIMARY KEY AUTOINCREMENT, study_id INTEGER, node_code TEXT, parameter TEXT, guideword TEXT, deviation TEXT, causes TEXT, consequences TEXT, safeguards TEXT, recommendation TEXT, risk_rank TEXT, ai_prefilled INTEGER, updated_at TEXT DEFAULT (datetime('now')));
      CREATE TABLE IF NOT EXISTS moc_requests (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT, process_code TEXT, requester TEXT, reason TEXT, before_snapshot_id INTEGER, after_snapshot_id INTEGER, diff_json TEXT, rule_check_json TEXT, econ_impact_json TEXT, status TEXT, approver TEXT, approved_at TEXT, approve_note TEXT, code TEXT, created_at TEXT DEFAULT (datetime('now')));
      CREATE TABLE IF NOT EXISTS experiment_records (id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT, title TEXT, process_code TEXT, status TEXT, owner_user_id INTEGER, owner_name TEXT, linked_task_id INTEGER, linked_doe_campaign_id INTEGER, linked_doe_run_id INTEGER, linked_scaleup_run_id INTEGER, linked_batch_code TEXT, created_at TEXT DEFAULT (datetime('now')));
      CREATE TABLE IF NOT EXISTS experiment_assignments (id INTEGER PRIMARY KEY AUTOINCREMENT, experiment_id INTEGER, user_id INTEGER, user_name TEXT, created_at TEXT DEFAULT (datetime('now')));
      CREATE TABLE IF NOT EXISTS experiment_samples (id INTEGER PRIMARY KEY AUTOINCREMENT, experiment_id INTEGER, sample_code TEXT, parent_sample_id INTEGER, status TEXT, created_at TEXT DEFAULT (datetime('now')));
      CREATE TABLE IF NOT EXISTS experiment_measurements (id INTEGER PRIMARY KEY AUTOINCREMENT, experiment_id INTEGER, sample_id INTEGER, field_code TEXT, value_number REAL, value_text TEXT, status TEXT, created_at TEXT DEFAULT (datetime('now')));
      CREATE TABLE IF NOT EXISTS experiment_attachments (id INTEGER PRIMARY KEY AUTOINCREMENT, experiment_id INTEGER, sample_id INTEGER, file_name TEXT, local_path TEXT, file_sha256 TEXT, created_at TEXT DEFAULT (datetime('now')));
      CREATE TABLE IF NOT EXISTS experiment_feedback_candidates (id INTEGER PRIMARY KEY AUTOINCREMENT, experiment_id INTEGER, candidate_type TEXT, status TEXT, reason TEXT, created_by_name TEXT, training_eligible INTEGER, created_at TEXT DEFAULT (datetime('now')));
      CREATE TABLE IF NOT EXISTS experiment_sample_events (id INTEGER PRIMARY KEY AUTOINCREMENT, experiment_id INTEGER, sample_id INTEGER, event_type TEXT, actor_name TEXT, created_at TEXT DEFAULT (datetime('now')));
      CREATE TABLE IF NOT EXISTS training_staging_items (id INTEGER PRIMARY KEY AUTOINCREMENT, candidate_id INTEGER, experiment_id INTEGER, process_code TEXT, status TEXT, dataset_snapshot_json TEXT, dataset_sha256 TEXT, created_by_name TEXT, created_at TEXT DEFAULT (datetime('now')));
      CREATE TABLE IF NOT EXISTS experiment_training_jobs (id INTEGER PRIMARY KEY AUTOINCREMENT, staging_item_id INTEGER, process_code TEXT, status TEXT, dataset_snapshot_json TEXT, dataset_sha256 TEXT, model_version TEXT, validation_json TEXT, created_by_name TEXT, training_config_json TEXT, training_run_id TEXT, execution_status TEXT, training_log_json TEXT, training_metrics_json TEXT, artifact_paths_json TEXT, failure_reason TEXT, created_at TEXT DEFAULT (datetime('now')), started_at TEXT, finished_at TEXT);
    `;

  // V6.0 F1 · v47 反向脚本（SM2 场景1 与 SF1 复用）：把库还原成"待升级 v46"态。
  // 顺序纪律：① data_lineage_records 用建表重建法脱掉 batch_id→production_batches 外键
  //（SQLite 无 DROP CONSTRAINT，只能重建）→ ② 先删索引再删列（DROP COLUMN 不允许删被索引的列）
  // → ③ 子表先于父表删除。执行方（SM2/SF1）用裸 better-sqlite3 连接，foreign_keys 默认 OFF。
  const V47_REVERSE_SQL = `
      CREATE TABLE _rev_v47_lineage (
        id TEXT PRIMARY KEY,
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        field_code TEXT,
        value_kind TEXT NOT NULL CHECK(value_kind IN ('OBSERVED','CALCULATED','PREDICTED','SIMULATED','RECOMMENDED','ASSUMED')),
        acquisition_source TEXT NOT NULL CHECK(acquisition_source IN ('FILE','MANUAL','INTERNAL')),
        verification_status TEXT NOT NULL CHECK(verification_status IN ('UNVERIFIED','VERIFIED','APPROVED')),
        quality_grade TEXT NOT NULL CHECK(quality_grade IN ('A','B','C','BLOCKED')),
        source_system TEXT, source_tag TEXT, source_record_id TEXT, source_file_sha256 TEXT,
        source_locator TEXT, import_batch_id INTEGER, source_declared_by TEXT, source_declared_at TEXT,
        verified_by TEXT, verified_at TEXT, verification_note TEXT,
        original_value_json TEXT, current_value_json TEXT, unit TEXT, timestamp TEXT, quality_code TEXT,
        batch_id TEXT, version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL,
        FOREIGN KEY (field_code) REFERENCES field_dictionary(field_code),
        FOREIGN KEY (import_batch_id) REFERENCES historian_import_batches(batch_id),
        CHECK (acquisition_source <> 'FILE' OR (source_system IS NOT NULL AND source_file_sha256 IS NOT NULL AND source_locator IS NOT NULL AND import_batch_id IS NOT NULL AND source_declared_by IS NOT NULL AND source_declared_at IS NOT NULL)),
        CHECK (acquisition_source <> 'MANUAL' OR (verified_by IS NOT NULL AND verified_at IS NOT NULL AND verification_note IS NOT NULL))
      );
      INSERT INTO _rev_v47_lineage SELECT id, entity_type, entity_id, field_code, value_kind, acquisition_source, verification_status, quality_grade, source_system, source_tag, source_record_id, source_file_sha256, source_locator, import_batch_id, source_declared_by, source_declared_at, verified_by, verified_at, verification_note, original_value_json, current_value_json, unit, timestamp, quality_code, batch_id, version, created_at FROM data_lineage_records;
      DROP TABLE data_lineage_records;
      ALTER TABLE _rev_v47_lineage RENAME TO data_lineage_records;
      CREATE INDEX IF NOT EXISTS idx_data_lineage_entity ON data_lineage_records(entity_type, entity_id);
      CREATE INDEX IF NOT EXISTS idx_data_lineage_import_batch ON data_lineage_records(import_batch_id);
      DROP INDEX IF EXISTS idx_quality_batch;
      DROP INDEX IF EXISTS idx_quality_events_batch;
      DROP INDEX IF EXISTS idx_analysis_tasks_prod_batch;
      DROP INDEX IF EXISTS idx_batch_lineage_events_batch;
      DROP INDEX IF EXISTS idx_golden_batches_prod_batch;
      ALTER TABLE analysis_tasks DROP COLUMN production_batch_id;
      ALTER TABLE analysis_tasks DROP COLUMN runtime_mode;
      ALTER TABLE analysis_tasks DROP COLUMN evidence_status;
      ALTER TABLE analysis_tasks DROP COLUMN data_quality_grade;
      ALTER TABLE batch_lineage_events DROP COLUMN batch_id;
      ALTER TABLE golden_batches DROP COLUMN production_batch_id;
      DROP TABLE IF EXISTS plant_calendars;
      DROP TABLE IF EXISTS reconciliation_runs;
      DROP TABLE IF EXISTS reconciliation_models;
      DROP TABLE IF EXISTS batch_process_windows;
      DROP TABLE IF EXISTS batch_material_links;
      -- 若已先执行 v49 反向，质量事件不再有 FK；回退 v47 前必须移除指向即将删除
      -- 的批次实体的事件，避免下一次 v49 fail-closed 预检将测试降级路径误判为脏库。
      DELETE FROM data_quality_events WHERE batch_id IN (SELECT id FROM production_batches);
      DROP TABLE IF EXISTS production_batches;
      DROP TABLE IF EXISTS material_lots;
    `;

  // v48（V6.0 G1）反向脚本：产物 = historian_import_batches 的来源声明两列（纯 ADD COLUMN，
  // 无索引/无 FK 依赖，故直接 DROP COLUMN 即可摘干净；存量声明的真相仍在 data_lineage_records，
  // 重迁时由 v48 的回填段搬回来——这正是路径②要验证的）。
  const V48_REVERSE_SQL = `
      ALTER TABLE historian_import_batches DROP COLUMN source_declared_by;
      ALTER TABLE historian_import_batches DROP COLUMN source_declared_at;
    `;

  // v49（V6.0 F2）反向脚本：仅撤 data_quality_events.batch_id 的生产批次 FK。
  const V49_REVERSE_SQL = `
      CREATE TABLE _rev_v49_quality_events (
        id TEXT PRIMARY KEY, assessment_id TEXT, batch_id TEXT, field_code TEXT,
        event_type TEXT NOT NULL, severity TEXT NOT NULL, message TEXT NOT NULL, raw_value_json TEXT,
        resolved INTEGER NOT NULL DEFAULT 0, resolved_by TEXT, resolved_at TEXT, created_at TEXT NOT NULL,
        FOREIGN KEY (assessment_id) REFERENCES data_quality_assessments(id),
        FOREIGN KEY (field_code) REFERENCES field_dictionary(field_code)
      );
      INSERT INTO _rev_v49_quality_events SELECT id,assessment_id,batch_id,field_code,event_type,severity,message,raw_value_json,resolved,resolved_by,resolved_at,created_at FROM data_quality_events;
      DROP TABLE data_quality_events;
      ALTER TABLE _rev_v49_quality_events RENAME TO data_quality_events;
      CREATE INDEX IF NOT EXISTS idx_quality_events_batch ON data_quality_events(batch_id);
    `;

  // v50（V6.0 K1）反向脚本：产物均为本包新建表，按子表→父表删除。配置变更集
  // 与资格/证据表没有跨包写入的平行真相，重迁将由 v50 原样回补。
  const V50_REVERSE_SQL = `
      DROP TABLE IF EXISTS configuration_change_items;
      DROP TABLE IF EXISTS configuration_change_sets;
      DROP TABLE IF EXISTS production_evidence_snapshots;
      DROP TABLE IF EXISTS model_deployment_history;
      DROP TABLE IF EXISTS model_validation_runs;
      DROP TABLE IF EXISTS model_qualifications;
    `;

  // v51（V6.0 M1）反向脚本：本包仅新增预测—实绩事实表及其索引。
  const V51_REVERSE_SQL = `
      DROP TABLE IF EXISTS prediction_observations;
    `;

  // v52（V6.0 J1）反向脚本：本包全为新事实表，按明细→运行→公式的依赖顺序摘除。
  // batch_economic_results 当前仅保存三类运行引用键（J2/J3 尚未落业务约束），先摘除以保证回退态纯净。
  const V52_REVERSE_SQL = `
      DROP TABLE IF EXISTS batch_economic_results;
      DROP TABLE IF EXISTS economic_calculation_lines;
      DROP TABLE IF EXISTS economic_calculation_runs;
      DROP TABLE IF EXISTS conversion_formulas;
  `;

  const V53_REVERSE_SQL = `
      DROP TABLE IF EXISTS recommendation_effectiveness;
    `;

  // v54（V6.0 C3a）反向脚本：本包仅新增配对相似批次因果归因证据表及索引。
  const V54_REVERSE_SQL = `
      DROP TABLE IF EXISTS causal_attribution_reports;
    `;

  // v55（外部审查 B1）反向脚本：移除账型触发器，并把批次经济结果还原为 v54 无 FK 形态。
  const V55_REVERSE_SQL = `
      DROP TRIGGER IF EXISTS trg_batch_economic_results_run_type_insert;
      DROP TRIGGER IF EXISTS trg_batch_economic_results_run_type_update;
      CREATE TABLE _rev_v55_batch_economic_results (
        id TEXT PRIMARY KEY,
        batch_id TEXT NOT NULL,
        actual_run_id TEXT,
        estimated_run_id TEXT,
        scenario_run_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      INSERT INTO _rev_v55_batch_economic_results
        (id,batch_id,actual_run_id,estimated_run_id,scenario_run_id,created_at,updated_at)
        SELECT id,batch_id,actual_run_id,estimated_run_id,scenario_run_id,created_at,updated_at
        FROM batch_economic_results;
      DROP TABLE batch_economic_results;
      ALTER TABLE _rev_v55_batch_economic_results RENAME TO batch_economic_results;
    `;

  const V56_REVERSE_SQL = `
      DROP INDEX IF EXISTS idx_config_change_sets_requester;
      ALTER TABLE configuration_change_sets DROP COLUMN requested_by_user_id;
      ALTER TABLE configuration_change_sets DROP COLUMN reviewed_by_user_id;
      ALTER TABLE configuration_change_sets DROP COLUMN applied_by_user_id;
    `;

  const V57_REVERSE_SQL = `
      ALTER TABLE conversion_formulas DROP COLUMN created_by_user_id;
      ALTER TABLE conversion_formulas DROP COLUMN created_by_name;
      ALTER TABLE conversion_formulas DROP COLUMN ast_sha256;
      ALTER TABLE conversion_formulas DROP COLUMN output_unit;
      ALTER TABLE conversion_formulas DROP COLUMN approval_reason;
      ALTER TABLE econ_field_links DROP COLUMN formula_id;
      ALTER TABLE economic_calculation_lines DROP COLUMN formula_input_sha256;
      ALTER TABLE economic_calculation_runs DROP COLUMN source_evidence_sha256;
    `;

  // ── SM2/SM3/SM4/SQ1/SQ4 迁移可靠性领域 ──────────────────────────────
  const migrationResult = await runMigrationReliability({
    R, path, testDir, fs, db, dbMod, crypto, C,
    section, t, skip, assert, assertEq, assertGt, assertNotNull,
    V42_REVERSE_SQL, V43_RECREATE_RETIRED_SQL, V47_REVERSE_SQL, V48_REVERSE_SQL,
    V49_REVERSE_SQL, V50_REVERSE_SQL, V51_REVERSE_SQL, V52_REVERSE_SQL,
    V53_REVERSE_SQL, V54_REVERSE_SQL, V55_REVERSE_SQL, V56_REVERSE_SQL, V57_REVERSE_SQL,
  });
  db = migrationResult.db;

  // ══ SMC2 服务层授权首刀（V5.2 C2：版本档位硬阻断）══════════════════════
  // V6.0 Q3：DOE 实验设计中心退役，原 DOE 版本档位断言随之移除；同型语义由 scaleup 覆盖（Q5 清账）。
  // ── SMC2/SMC3/SMI2/SMI3 服务授权与 IPC Capability 领域 ───────────────
  await runServiceAuthorizationIpc({
    R, path, fs, C, section, t, skip, assert, assertEq, licenseSvc,
  });

  // ══ SMS1 首次安装完整链路（V5.2 S1：首启向导/demo/任务/分析/反馈/报告/重开一致）══
  // ── SMS1/SMS2/SMB3 首装、许可证与 Repository 领域 ────────────────────
  await runInstallationLicenseRepository({
    R, path, testDir, fs, db, dbMod, C, licenseSvc, taskRepo, recommendRepo,
    section, t, skip, assert, assertEq,
  });

  // ══ SMR2 Renderer 首刀（V5.2 R2：page-process-graph 节点类型常量抽至 pg-node-types.js）══
  // ── SMR2/SMF1/SMF2/SMF3 页面、事件与认证安全领域 ─────────────────────
  await runPageAuthSafety({
    R, path, fs, db, crypto, settingsRepo, taskRepo, recommendRepo,
    section, t, skip, assert, assertEq,
  });

  // ══ SMF4/F5 备份、更新与工程契约收口 ════════════════════════════════════════
  // ── SMF4/F5/SMF6 备份真实性与发布凭据治理领域 ─────────────────────────
  await runBackupReleaseGovernance({
    R, path, fs, section, t, skip, assert, assertEq,
  });

  // ══ SMU1 π 相似性判定语义修正（V5.2 U1：有量纲基准不再误判守恒）══════════
  // ── SMU1–SMU4 放大/What-if UI 与经济风险语义领域 ───────────────────────
  await runWhatifScaleupUi({
    R, path, fs, db, dbMod, settingsRepo, taskRepo,
    section, t, skip, assert, assertEq, assertGt, assertNotNull,
  });

  // ══ SMT1 V5.3 T1 推演溯源列 + 基准任务可选（迁移 / listBasisTasks / basis 校验 / 全链落库）══
  // ── SMT1/SMT1-UI/SMT2/SMT2-UI 推演与实测反馈领域 ─────────────────────
  await runSimulationFeedback({
    R, path, fs, dbMod, taskRepo, mlBridge,
    section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
  });

  // ══ SMX2 V5.3 X2：经济全表聚合覆盖索引（口径不变）══════════════════════
  // ── SMX2/SMT3/SME1 经济聚合、越限归一与表达式领域 ─────────────────────
  if (ECONOMICS_ONLINE) {
    await runEconomicExpressionRules({
      R, path, dbMod, taskRepo, C,
      section, t, skip, assert, assertEq, assertNotNull,
    });
  } else {
    skip('经济表达式规则域（经济模块已下线，见 verify:econ）');
  }

  await runExpressionScaleupParsing({
    R, path, fs, dbMod, taskRepo, C,
    section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
  });

  await runDashboardDiagnostics({
    R, path, fs, db, dbMod, taskRepo, C,
    section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
  });

  await runMechanismGovernance({
    R, path, fs, db, dbMod, taskRepo, ruleRepo, C,
    section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
  });

  await runQualityAggregation({
    R, path, fs, db, dbMod, taskRepo, C,
    section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
  });

  // SGX-7（assessEcon 真实数值）在经济模块关闭态下按域内部判断自跳，见该域文件内注释。
  await runSecurityCredibilityRegression({
    R, path, fs, db, dbMod, taskRepo, processRepo, recommendRepo, TaskStatus, graphRepo, mlBridge, C,
    section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr, economicsOnline: ECONOMICS_ONLINE,
  });

  await runMlSafetyOffline({
    R, path, fs, db, dbMod, taskRepo, graphRepo, mlBridge, C,
    section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
  });

  await runUiGovernanceStatic({
    R, path, fs, C,
    section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
  });

  await runPresentationSafetyRegression({
    R, path, fs, C,
    section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
  });

  await runQuantityFormatting({
    R, path, C, graphRepo,
    section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
  });

  await runDataFactoryMechanism({
    R, testDir, path, fs, dbMod, graphRepo, C,
    section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
  });

  await runDataFactoryDefects({
    R, testDir, path, fs, graphRepo, C,
    section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
  });

  await runDataFactoryVersioning({
    R, testDir, path, fs, C,
    section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
  });

  await runRuntimeModeA1({
    R, testDir, path, fs, dbMod, C,
    section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
  });

  await runShellNavigationUi({
    R, path, fs, C,
    section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
  });

  const auditChainResult = await runAuditChainQw1({
    R, testDir, path, fs, db, dbMod, auditRepo, C,
    section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
  });
  db = auditChainResult.db;

  await runRetiredModuleCleanup({
    R, testDir, path, fs, db, dbMod, C,
    section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
  });

  await runV45Migration({
    R, testDir, path, fs, db, dbMod, C,
    section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
  });

  await runB1FourOrthogonal({
    R, testDir, path, fs, dbMod, C,
    section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
  });

  await runH1QualityGate({
    R, testDir, path, fs, dbMod, graphRepo, C,
    section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
  });

  await runH2TrainingAdmission({
    R, testDir, path, fs, dbMod, graphRepo, C,
    section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
  });

  await runC1Provenance({
    R, testDir, path, fs, dbMod, C,
    section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
  });

  const d1Result = await runD1VariableSemantics({
    R, testDir, path, fs, db, dbMod, graphRepo, C,
    section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
  });
  db = d1Result.db;

  await runE1QuantityCore({
    R, testDir, path, fs, dbMod, C,
    section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
  });

  await runB3SixLayerProvenance({
    R, testDir, path, fs, dbMod, graphRepo, C,
    section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
  });

  const o1bResult = await runO1bOutboundProvenance({
    R, testDir, path, db, dbMod, processRepo, taskRepo, graphRepo, C,
    section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
  });
  db = o1bResult.db;

  await runC2EvidenceDrawer({
    R, path, fs, C,
    section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
  });

  if (ECONOMICS_ONLINE) {
    await runE2EconomicDimension({
      R, testDir, path, fs, dbMod, taskRepo, C,
      section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
    });
  } else {
    skip('E2 经济维度域（经济模块已下线，见 verify:econ）');
  }

  await runG5cThreeTierDisclosure({
    R, path, fs, C,
    section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
  });

  const f1Result = await runF1V47Migration({
    R, testDir, path, fs, db, dbMod, C, V49_REVERSE_SQL, V47_REVERSE_SQL,
    section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
  });
  db = f1Result.db;

  if (ECONOMICS_ONLINE) {
    const j1Result = await runJ1V52EconomicMigration({
      R, testDir, path, fs, db, dbMod, C, V52_REVERSE_SQL,
      section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
    });
    db = j1Result.db;
  } else {
    skip('J1 v52 经济迁移域（经济模块已下线，见 verify:econ）');
  }

  const k1Result = await runK1V50Migration({
    R, testDir, path, fs, db, dbMod, C, V50_REVERSE_SQL,
    section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
  });
  db = k1Result.db;

  const g1Result = await runG1FileAdapters({
    R, testDir, path, fs, crypto, db, dbMod, graphRepo, C, V48_REVERSE_SQL,
    section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
  });
  db = g1Result.db;

  await runA3sSteadyState({
    R, path, fs, dbMod, graphRepo, C,
    section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
  });

  await runG2LimsAdapter({
    R, testDir, path, fs, db, C, crypto,
    section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
  });

  await runI1ReconciliationPrecision({
    R, path, fs, db, mlBridge, C,
    section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
  });

  await runN1ProductionEvidence({
    R, path, db, dbMod, C,
    section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
  });

  await runG3cConfigurationChangeSet({
    R, path, db, C,
    section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
  });

  await runN01SandboxAlias({
    R, path, dbMod, auditRepo, graphRepo, taskRepo, C,
    section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
  });

  // V6.3 S5：model_validation_runs 唯一应用层写入口的静态门。完整先红后绿动态场景
  // （训练者自验/缺快照/metrics结构非法/重复登记/审计故障/跨工艺引用/晋级门无记录时
  // 恒不可通过）在独立进程 test/v63-s5-validation-run.js 中验证，此处只做低风险存在性
  // 普查，不共享本文件的单一 db 连接与既有用户/任务状态。
  await t('V6.3 S5 model_validation_runs 唯一写入口存在（IPC + preload + 能力门 + 独立动态红绿测试）', () => {
    const preloadSrc = fs.readFileSync(path.join(R, 'src/main/preload.ts'), 'utf8');
    assert(preloadSrc.includes('modelValidation: {') && preloadSrc.includes("ipcRenderer.invoke('modelValidation:record'"), 'preload 必须暴露 modelValidation.record');
    const ipcSrc = fs.readFileSync(path.join(R, 'src/main/ipc/model-validation.ts'), 'utf8');
    assert(ipcSrc.includes("ipcMain.handle('modelValidation:record'"), 'IPC 注册器必须提供 modelValidation:record');
    const capsSrc = fs.readFileSync(path.join(R, 'src/main/ipc-capabilities.ts'), 'utf8');
    assert(capsSrc.includes("'model.validation.record'"), 'model.validation.record 必须登记为高危 op');
    const champSrc = fs.readFileSync(path.join(R, 'src/services/champion-challenger-service.ts'), 'utf8');
    assert(champSrc.includes('recordValidationRun(') && champSrc.includes('VALIDATION_ACTOR_UNIDENTIFIED') && champSrc.includes('CROSS_PROCESS_REFERENCE') && champSrc.includes('VALIDATION_RUN_DUPLICATE'), '唯一写入口必须拒绝训练者自验/跨工艺引用/重复登记');
    assert(fs.existsSync(path.join(R, 'test/v63-s5-validation-run.js')), '独立先红后绿动态测试必须存在：node test/v63-s5-validation-run.js');
  });

  try{ if(db) db.close(); }catch(_){}
  try{ if(dbMod?.getArchiveDatabase) dbMod.getArchiveDatabase().close(); }catch(_){}
  testResourcesClosed = true;

  // R63：在线 ML 的门会在 ml/models 下留下 `<用例码>_<13位时间戳>` 合成工艺目录
  // （clearMLData 清数据不删目录）。不清的话它们会一直堆着，并被打包脚本原样带进现场包。
  // 判据与打包侧共用 scripts/synthetic-model-dirs.js，清完就地复验，留一个都算没清干净。
  try {
    const { purgeSyntheticProcessDirs, listSyntheticProcessDirs } = require('../scripts/synthetic-model-dirs');
    const modelsRoot = path.join(R, 'ml', 'models');
    const purgedDirs = purgeSyntheticProcessDirs(modelsRoot);
    const leftoverDirs = listSyntheticProcessDirs(modelsRoot);
    if (purgedDirs.length) console.log(`
${C.yellow}[ml/models] 已清理 ${purgedDirs.length} 个合成工艺目录${C.reset}`);
    if (leftoverDirs.length) {
      failed += 1; total += 1;
      failures.push({ msg: `ml/models 仍残留 ${leftoverDirs.length} 个合成工艺目录`, detail: leftoverDirs.join('、') });
    }
  } catch (err) {
    failed += 1; total += 1;
    failures.push({ msg: 'ml/models 合成工艺目录清理失败', detail: String(err && err.message || err) });
  }

  const pct=total>0?Math.round(passed/total*100):0;
  const bar='█'.repeat(Math.round(pct/5))+'░'.repeat(20-Math.round(pct/5));
  const barC=pct>=90?C.green:pct>=70?C.yellow:C.red;

  console.log(`\n${C.bold}${C.cyan}╔══════════════════════════════════════════════════╗
║                   测试结果汇总                   ║
╠══════════════════════════════════════════════════╣${C.reset}`);
  console.log(`${C.bold}  ${C.green}通过: ${passed.toString().padStart(3)}${C.reset}  ${C.red}失败: ${failed.toString().padStart(3)}${C.reset}  ${C.yellow}跳过: ${skipped.toString().padStart(3)}${C.reset}  ${C.bold}共计: ${total}${C.reset}`);
  console.log(`  ${barC}[${bar}]${C.reset} ${C.bold}${pct}%${C.reset}`);
  if(failures.length){
    console.log(`\n${C.red}${C.bold}  ✗ 失败项目 (${failures.length})：${C.reset}`);
    failures.forEach((f,i)=>{ console.log(`  ${C.red}${(i+1).toString().padStart(2)}. ${f.msg}${C.reset}`); if(f.detail) console.log(`      ${C.yellow}${f.detail.slice(0,160)}${C.reset}`); });
  }
  console.log(`${C.bold}${C.cyan}╚══════════════════════════════════════════════════╝${C.reset}\n`);

  const exitCode = failed>0?1:0;
  testExitCode = exitCode;
  process.exitCode = exitCode;
  app.quit();
  setTimeout(() => { try { process.exit(exitCode); } catch (_) {} }, 1000);
  setTimeout(() => { try { process.kill(process.pid, 'SIGKILL'); } catch (_) {} }, 3000);
}).catch(err=>{
  console.error('测试启动失败:',err);
  process.exitCode = 2;
  setTimeout(() => { try { process.exit(2); } catch (_) {} }, 50);
  setTimeout(() => { try { process.kill(process.pid, 'SIGKILL'); } catch (_) {} }, 1000);
});
