import { IpcContext } from '../ipc-context';
import { registerTaskHandlers } from './task';
import { registerProcessHandlers } from './process';
import { registerMlHandlers } from './ml';
import { registerMlDiscoveryHandlers } from './ml-discovery';
import { registerAuditHandlers } from './audit';
import { registerModelHandlers } from './model';
import { registerGraphHandlers } from './graph';
import { registerRuleHandlers } from './rule';
import { registerPromptHandlers } from './prompt';
import { registerAuthHandlers } from './auth';
import { registerSystemHandlers } from './system';
import { registerPhase8Handlers } from './phase8';
import { registerHistorianHandlers } from './historian';
import { registerSourceProfileHandlers } from './source-profile';
import { registerCycleHandlers } from './cycles';
import { registerPlantCalendarHandlers } from './plant-calendar';
import { registerHealthHandlers } from './health';
import { registerEconomicsModule } from './economics-module';
import { registerGoldenBatchHandlers } from './golden-batch';
import { registerIndustryPackHandlers } from './industry-pack';
import { registerEventHandlers } from './events';
import { registerSandboxHandlers } from './sandbox';
import { registerDataLocationHandlers } from './data-location';
import { registerLabReportHandlers } from './lab-report';
import { registerPropertyHandlers } from './property';
import { registerOcrHandlers } from './ocr';
import { registerLlmExtractHandlers } from './llm-extract';
import { registerDashboardHandlers } from './dashboard';
import { registerMlReadinessHandlers } from './ml-readiness';
import { registerUnitHandlers } from './unit';
import { registerScaleupHandlers } from './scaleup';
import { registerTrainingHandlers } from './training';
import { registerTraceHandlers } from './trace';
import { registerSopHandlers } from './sop';
import { registerDiagHandlers } from './diag';
import { registerCollabHandlers } from './collab';
import { registerDemoHandlers } from './demo';
import { registerRuntimeHandlers } from './runtime';
import { registerDataQualityHandlers } from './data-quality';
import { registerProvenanceHandlers } from './provenance';
import { registerRunManifestHandlers } from './run-manifest';
import { registerIntegrityHandlers } from './integrity';
import { registerHandoverTemplateHandlers } from './handover-templates';
import { registerMesErpHandlers } from './mes-erp';
import { registerModelRegistryHandlers } from './model-registry';
import { registerModelQualificationHandlers } from './model-qualification';
import { registerModelChampionHandlers } from './model-champion';
import { registerModelValidationHandlers } from './model-validation';
import { registerProductionEvidenceGateHandlers } from './production-evidence-gate';
import { registerReconciliationHandlers } from './reconciliation';
import { registerBatchAlignmentHandlers } from './batch-alignment';
import { registerBatchLineageHandlers } from './batch-lineage';
import { registerBatchAssemblyHandlers } from './batch-assembly';
import { registerMappingRevisionHandlers } from './mapping-revision';
import { registerMappingExceptionHandlers } from './mapping-exception';
import { registerPipelineHandlers } from './pipeline';
import { registerLimsImportHandlers } from './lims-import';
import { registerPredictionObservationHandlers } from './prediction-observation';
import { registerRecommendationEffectivenessHandlers } from './recommendation-effectiveness';
import { registerCausalBenefitAttributionHandlers } from './causal-benefit-attribution';
import { registerConfigChangeSetHandlers } from './config-change-set';
import { registerMeasurementHandlers } from './measurement';
import { registerGraphReadinessHandlers } from './graph-readiness';
import { registerLabVerifierHandlers } from './lab-verifier';
import { registerLabReceiptReviewHandlers } from './lab-cell-review';
import { registerAccessScopeHandlers } from './access-scope';
import { registerSettingsControlHandlers } from './settings-control';
import { withAuthGate } from '../ipc-auth-gate';

/**
 * 统一注册所有 IPC handlers。
 * 在 index.ts 的 app.whenReady() 中调用一次。
 *
 * P0 安全网关：全部注册包裹在 withAuthGate 内——除登录/窗口控制/UI 偏好等少数
 * 白名单通道外，所有 handler 在未认证时返回 UNAUTHORIZED（纵深防御）。
 */
export function registerAllIpcHandlers(ctx: IpcContext): void {
  withAuthGate(() => registerAllIpcHandlersInner(ctx));
}

function registerAllIpcHandlersInner(ctx: IpcContext): void {
  registerTaskHandlers(ctx);
  registerProcessHandlers(ctx);
  registerMlHandlers(ctx);
  registerMlDiscoveryHandlers(ctx);
  registerAuditHandlers(ctx);
  registerModelHandlers(ctx);
  registerGraphHandlers(ctx);
  registerRuleHandlers(ctx);
  registerPromptHandlers(ctx);
  registerAuthHandlers(ctx);
  registerSystemHandlers(ctx);
  // Phase 8 Stage 0：全局契约层（routing / outbound / corpus / knowledge / lineage）
  registerPhase8Handlers(ctx);
  // P0-B1：历史数据离线文件导入网关（historian:* 命名空间）
  registerHistorianHandlers(ctx);
  // V6.1 B6：版本化来源档案与 profile+process+raw-tag 作用域映射。
  registerSourceProfileHandlers(ctx);
  // P0-A3：操作周期维度（cycle:* 命名空间）
  registerCycleHandlers(ctx);
  // V6.0 G2t：工厂生产日/班次/检修期时间语义
  registerPlantCalendarHandlers(ctx);
  // H7：系统体检页
  registerHealthHandlers(ctx);
  // E1/T1-2：经济能力（economics:* + econ:*）唯一注册边界，随运行时总开关整体上下线。
  registerEconomicsModule(ctx);
  // P1-3：黄金批次对照（goldenBatch:* 命名空间）
  registerGoldenBatchHandlers(ctx);
  // G0：行业包导入导出（pack:* 命名空间）
  registerIndustryPackHandlers(ctx);
  // P0-A4：工况事件实体（event:* 命名空间）
  registerEventHandlers(ctx);
  // H6：训练沙箱模式（sandbox:* 命名空间）
  registerSandboxHandlers(ctx);
  // V6.4 A2：数据目录变更（dataLocation:* 命名空间，change/reset = admin + datadir.change token + 重启）
  registerDataLocationHandlers(ctx);
  // P0-B3：化验报告（LIMS）模板解析（labReport:* 命名空间）
  registerLabReportHandlers(ctx);
  // V6.0 G2：表格型 LIMS 本地文件预览/导入；严格复用 LimsFileAdapter 与 historian.import 门。
  registerLimsImportHandlers(ctx);
  registerMesErpHandlers(ctx);
  // G6：物性计算库（prop:* 命名空间）
  registerPropertyHandlers(ctx);
  // P0-B2：OCR 录入（ocr:* 命名空间，读操作免 token）
  registerOcrHandlers(ctx);
  // P0-B5：LLM 文本抽取（llmExtract:* 命名空间，读操作免 token，默认 local_only）
  registerLlmExtractHandlers(ctx);
  // W3 §B：驾驶舱能力解锁进度聚合（dashboard:* 命名空间，只读免 token）
  registerDashboardHandlers(ctx);
  registerMlReadinessHandlers(ctx);
  // 方案B：单位录入主表（unit:* 命名空间，只读免 token）
  registerUnitHandlers(ctx);
  // V4.0 B 模块：研发放大推演（scaleup:* 命名空间，写走 scaleup.edit token）
  registerScaleupHandlers(ctx);
  // V4.0 D1：操作员虚拟推演培训（training:* 命名空间，仅沙箱模式可用）
  registerTrainingHandlers(ctx);
  // V5.7 M3：已验证训练制品的注册、审批、激活与回滚（全局 admin 发布边界）。
  registerModelRegistryHandlers(ctx);
  registerModelQualificationHandlers(ctx);
  registerModelChampionHandlers(ctx);
  registerModelValidationHandlers(ctx);
  registerProductionEvidenceGateHandlers(ctx);
  registerRunManifestHandlers(ctx);
  // V5.5 G1：只读引用完整性扫描（不提供自动删除/修复）。
  registerIntegrityHandlers(ctx);
  // V5.0：批次谱系追溯（trace:* 命名空间，手动补录写走 trace.edit token）
  registerTraceHandlers(ctx);
  // V5.0：SOP 文档生成器（sop:* 命名空间，写走 sop.edit token）
  registerSopHandlers(ctx);
  // V5.0 V5-7：异常诊断向导（diag:* 命名空间，只读+轻量会话日志，全免 token）
  registerDiagHandlers(ctx);
  // V5.0 V5-9：离线协作包（collab:* 命名空间，导出/导入需 collab.import token，admin-only）
  registerCollabHandlers(ctx);
  // O2：演示数据一键载入/清除（demo:* 命名空间，install/clear 需 demo.manage token + admin，status 只读免 token）
  registerDemoHandlers(ctx);
  registerRuntimeHandlers(ctx); // V6.0 A1：运行模式读写（switchMode = admin + capability）
  // V6.0 H2：数据质量看板 + 训练准入（dashboard/admission 只读；approveTraining = admin + capability + 审计入链）
  registerDataQualityHandlers(ctx);
  // V6.0 C1：数据血缘（provenance:* 命名空间，读免 token，写走 provenance.edit 会话级 token）
  registerProvenanceHandlers(ctx);
  // V6.0 G7：系统内生成交接模板包，并为后续导入流水线提供表头零映射识别。
  registerHandoverTemplateHandlers(ctx);
  // V6.0 I1：线性数据协调（模型配置、执行与可追溯运行记录）
  registerReconciliationHandlers(ctx);
  // V6.0 G4：只读批次组装建议；歧义返回例外而不写入批次事实。
  registerBatchAlignmentHandlers(ctx);
  // V6.0 F2：批次卡确认、产品链路与质量例外归属。
  registerBatchLineageHandlers(ctx);
  registerBatchAssemblyHandlers(ctx);
  registerMappingRevisionHandlers(ctx);
  registerMappingExceptionHandlers(ctx);
  // V6.1 P1：导入流水线六步状态只读聚合；进度一律由数据库事实派生，不存前端变量。
  registerPipelineHandlers(ctx);
  registerPredictionObservationHandlers(ctx);
  registerRecommendationEffectivenessHandlers(ctx);
  registerCausalBenefitAttributionHandlers(ctx);
  // 配置修改记录（configChangeSet:* 只读；R14 起变更集审核流程下线，记录由直改同事务补记）
  registerConfigChangeSetHandlers(ctx);
  registerMeasurementHandlers(ctx);
  registerGraphReadinessHandlers(ctx);
  // V6.3 S4：user_access_scopes 唯一具名写入面（accessScope:* 命名空间，全部 admin-only）。
  registerAccessScopeHandlers(ctx);
  registerLabVerifierHandlers(ctx);
  registerLabReceiptReviewHandlers(ctx);
  // V6.3 S1：将公开偏好、受控系统参数和秘密生命周期收敛到具名设置控制面。
  registerSettingsControlHandlers(ctx);
}
