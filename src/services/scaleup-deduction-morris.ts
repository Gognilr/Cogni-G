/**
 * 放大任务的本机筛查。不复算建议区间，不给旧任务补证，不把结果传给外发投影。
 * 模型属于起始工艺；目标与因子只取该推演冻结映射和已核定训练合同的交集。
 */
import { randomUUID } from 'node:crypto';
import { getDatabase } from '../main/database';
import { getCurrentUser, getIsAuthenticated, getSessionEndSignal } from '../main/ipc-context';
import { assertEntityAccess } from '../main/entity-access-guard';
import { semanticSha256Hex } from '../shared/contracts/canonical-hash';
import { qualifiedLocalModel } from './ml-model-eligibility';
import { modelQualificationService } from './model-qualification-service';
import { modelRegistryService } from './model-registry-service';
import { buildFeatureContext } from './ml-task-feature-context';
import { isProductionMode } from './runtime-mode-service';
import { assertScaleupDeductionLicense } from './outbound/scaleup-deduction-license-guard';
import { scaleupService } from './scaleup-service';
import { scaleupDeductionService } from './scaleup-deduction-service';
import type { mlBridgeService } from './ml-bridge-service';
import type { StoredMlPrior } from './scaleup-deduction-outbound';

type Output = Awaited<ReturnType<typeof mlBridgeService.predictEphemeral>>;
type Mapping = { from_field_code: string; to_field_code: string; layer: string };
type Scope = {
  taskId: number; baseId: number; processCode: string; registryId: number; trainingRun: string;
  version: string; hash: string; targets: Mapping[]; inputs: Mapping[]; point: Record<string, number>;
};
interface Cell { field: string; mu_star: number; sigma: number; rank: number }
interface Curve { target: string; effects: Cell[] }
export interface DeductionMorrisView {
  task_id: number; run_id: string; model_version: string; trajectories: number;
  targets: Array<{ name: string; effects: Array<Omit<Cell, 'field'> & { name: string }> }>;
}

const hash = (v: unknown) => semanticSha256Hex('scaleup.deduction-morris', v);
const validCode = (v: unknown): v is string => typeof v === 'string' && !!v && v === v.trim()
  && !['__proto__', 'constructor', 'prototype'].includes(v);
const registeredCodes = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0 &&
  v.every(validCode) && new Set(v).size === v.length;

function authorized(taskId: number, baseId: number, projectId: number): boolean {
  const actor = getCurrentUser();
  if (!actor || !getIsAuthenticated() || !isProductionMode()) return false;
  assertScaleupDeductionLicense('scale_up_deduction');
  assertEntityAccess(actor, 'task', taskId, 'read');
  assertEntityAccess(actor, 'task', baseId, 'read');
  assertEntityAccess(actor, 'project', projectId, 'read');
  return true;
}

/** 不读“最近任务”，不把目标级建议或化验回填当作起始级变量。 */
function scopeFor(taskId: number, writing: boolean): Scope | null {
  const db = getDatabase();
  const row = db.prepare(`SELECT d.*, p.status AS project_status, t.task_status
    FROM scaleup_deduction_tasks d
    JOIN scaleup_projects p ON p.id=d.project_id
    JOIN analysis_tasks t ON t.id=d.task_id AND t.task_type='scale_up_deduction'
      AND t.process_code=d.to_process_code AND COALESCE(t.is_archived,0)=0
    JOIN analysis_tasks b ON b.id=d.base_task_id AND b.task_type<>'scale_up_deduction'
      AND b.process_code=d.from_process_code AND COALESCE(b.is_archived,0)=0
    WHERE d.task_id=? AND d.extrapolation_exceeded=0`).get(taskId) as {
      project_id: number; base_task_id: number; project_status: string; task_status: string;
      from_process_code: string; to_process_code: string; mapping_snapshot_json: string;
      mapping_snapshot_sha256: string; scale_ratio: number;
    } | undefined;
  if (!row || !authorized(taskId, row.base_task_id, row.project_id) ||
      !Number.isFinite(row.scale_ratio) || row.scale_ratio <= 0) return null;
  if (writing && (row.project_status !== 'active' ||
      ['decision_finalized', 'awaiting_feedback', 'feedback_completed', 'reviewing', 'review_completed', 'archived'].includes(row.task_status))) return null;
  const processCode = row.from_process_code, baseId = row.base_task_id;
  const model = qualifiedLocalModel(processCode);
  if (!model || model.process_code !== processCode || model.status !== 'active' ||
      !Number.isSafeInteger(model.id) || model.id < 1 || !validCode(model.model_version) ||
      typeof model.qualificationReceipt !== 'string' || !/^[a-f0-9]{64}$/.test(model.qualificationReceipt) ||
      !validCode(model.training_run_id) || !model.activated_at || !/^[a-f0-9]{64}$/.test(model.evidence_sha256)) return null;
  const assessment = modelQualificationService.latest(model.id);
  if (!assessment || !validCode(assessment.id) || assessment.model_registry_id !== model.id ||
      assessment.qualification_status !== 'QUALIFIED' || !assessment.evidence_complete ||
      !assessment.engineering_complete || assessment.missing_evidence.length) return null;
  const { registry, evidence } = modelRegistryService.verifyRegisteredModel(model.id);
  if (registry.id !== model.id || registry.process_code !== processCode || registry.status !== 'active'
      || registry.training_run_id !== model.training_run_id || registry.model_version !== model.model_version ||
      registry.evidence_sha256 !== model.evidence_sha256 || registry.activated_at !== model.activated_at) return null;
  const conf = JSON.parse(evidence.job.training_config_json || '{}') as Record<string, unknown>;
  const features = conf.feature_field_codes, labels = conf.target_field_codes;
  if (!registeredCodes(features) || !registeredCodes(labels) || features.some(c => labels.includes(c))) return null;
  const snap = JSON.parse(row.mapping_snapshot_json) as {
    carried: Mapping[]; basis_values_sha256: string; from_process_code: string; to_process_code: string;
  };
  if (semanticSha256Hex('scaleup.deduction-mapping-snapshot', snap) !== row.mapping_snapshot_sha256 ||
      snap.from_process_code !== processCode || snap.to_process_code !== row.to_process_code ||
      !Array.isArray(snap.carried) || !registeredCodes(snap.carried.map(c => c.from_field_code)) ||
      !registeredCodes(snap.carried.map(c => c.to_field_code)) ||
      !scaleupDeductionService.frozenBasisMatches(baseId, taskId, snap.carried, snap.basis_values_sha256)) return null;
  const facts = buildFeatureContext(db, baseId);
  if (!facts || facts.process_code !== processCode) return null;
  const targets = snap.carried.filter(c => c.layer === 'product' && labels.includes(c.from_field_code));
  const inputs = snap.carried.filter(c => c.layer === 'process' && features.includes(c.from_field_code)
    && Number.isFinite(facts.features[c.from_field_code]) && facts.features[c.from_field_code] !== 0);
  // 不把超出预算的一部分字段冒充全量筛查，亦不拿其他模型目标补缺。
  if (!targets.length || !inputs.length || inputs.length > 8) return null;
  const point = Object.fromEntries(inputs.map(c => [c.from_field_code, facts.features[c.from_field_code]]));
  const binding = hash({ taskId, baseId, processCode, project: row.project_id, ratio: row.scale_ratio,
    mapping: row.mapping_snapshot_sha256, facts, registry: model.id, version: model.model_version,
    trainingRun: model.training_run_id, evidence: model.evidence_sha256, activated: model.activated_at,
    qualification: assessment.id, receipt: model.qualificationReceipt });
  return { taskId, baseId, processCode, registryId: model.id, trainingRun: model.training_run_id,
    version: model.model_version, hash: binding, targets, inputs, point };
}

function readMeans(scope: Scope, output: Output): Record<string, number> {
  if (output.served_training_run_id !== scope.trainingRun || output.model_version !== scope.trainingRun ||
      output.ood_status !== 'in_dist' || output.blocked || output.abstained || output.uncertainty_decision !== 'PREDICT') {
    throw new Error('本次模型或适用域证据不完整');
  }
  const root = JSON.parse(output.prediction_json);
  if (root?.source !== 'xgboost' || !Array.isArray(root.predictions)) throw new Error('缺少有效预测');
  const means: Record<string, number> = Object.create(null);
  for (const { from_field_code: key } of scope.targets) {
    const rows = root.predictions.filter((v: { field_code?: string }) => v?.field_code === key);
    const p = rows[0];
    if (rows.length !== 1 || !Number.isFinite(p.predicted_value) || !Number.isFinite(p.q10) ||
        !Number.isFinite(p.q90) || p.q10 > p.q90) throw new Error('推演目标证据不完整');
    means[key] = p.predicted_value;
  }
  return means;
}

function currentPrior(taskId: number): string | null {
  const row = getDatabase().prepare(`SELECT ml_prior_json FROM scaleup_deduction_tasks
    WHERE task_id=? AND ml_prior_status='available'`).get(taskId) as {ml_prior_json: string} | undefined;
  return row?.ml_prior_json ?? null;
}

/** 请求发起时固定身份与输入。回执不匹配就不排队；不影响先验或正式分析。 */
export function prepareDeductionMorris(taskId: number) {
  const session = getSessionEndSignal(), db = getDatabase();
  const scope = scopeFor(taskId, true);
  if (!scope) return null;
  return (output: Output, prior: StoredMlPrior): (() => Promise<void>) | null => {
    if (prior.extrapolated || prior.development_reference || prior.status !== 'available' ||
        prior.ood_status !== 'in_dist' || !prior.predictions || session.aborted || getDatabase() !== db) return null;
    const means = readMeans(scope, output);
    for (const key of Object.keys(means)) {
      if (prior.predictions[key]?.mean !== Math.round(means[key] * 10000) / 10000) return null;
    }
    if (scopeFor(taskId, true)?.hash !== scope.hash) return null;
    const runId = randomUUID();
    prior.morris_run_id = runId;
    const expected = JSON.stringify(prior);
    return async () => {
      const current = () => !session.aborted && getDatabase() === db &&
        currentPrior(taskId) === expected && scopeFor(taskId, true)?.hash === scope.hash;
      let first = true;
      const sample = await scaleupService.sampleDeductionMorris(
        scope.baseId, scope.point, scope.targets.map(c => c.from_field_code),
        { processCode: scope.processCode, trainingRunId: scope.trainingRun, confirm() {
          if (!current()) throw new Error('本次推演敏感度的证据已变更');
        } },
        response => {
          const values = readMeans(scope, response);
          if (first && Object.keys(means).some(k => values[k] !== means[k])) throw new Error('基准预测已变化');
          first = false;
          return values;
        });
      if (!sample?.available || sample.method !== 'morris' || !sample.by_target || !current()) return;
      // 存目标级映射键和无量纲统计量；不存原始工况、样本、其他目标或手工打分。
      const curves = scope.targets.map(c => ({
        target: c.to_field_code,
        effects: sample.by_target![c.from_field_code].map(m => ({
          field: scope.inputs.find(f => f.from_field_code === m.field_code)!.to_field_code,
          rank: m.rank, mu_star: m.mu_star, sigma: m.sigma,
        })),
      }));
      const binding = hash([scope.hash, expected]);
      const data = { taskId, runId, binding, version: scope.version, trajectories: sample.trajectories, curves };
      const digest = hash(data);
      db.transaction(() => {
        if (!current()) return;
        db.prepare(`INSERT INTO scaleup_morris_runs
          (run_id, task_id, model_registry_id, training_run_id, binding_sha256, result_json, result_sha256, created_at)
          VALUES (?,?,?,?,?,?,?,?)`).run(runId, taskId, scope.registryId, scope.trainingRun, binding,
          JSON.stringify(data), digest, new Date().toISOString());
      })();
    };
  };
}

/** 只读：当前先验精确指向的运行。没有指针、过期、撤权、缺证、损坏，均不取“最近一次”代替。 */
export function readDeductionMorris(taskId: number, priorJson: string): DeductionMorrisView | null {
  try {
    const prior = JSON.parse(priorJson) as StoredMlPrior;
    if (prior?.schema !== 'scaleup-ml-prior.v1' || !prior.morris_run_id || prior.status !== 'available' ||
        prior.extrapolated !== false || prior.development_reference !== false || prior.ood_status !== 'in_dist' ||
        currentPrior(taskId) !== priorJson) return null;
    const scope = scopeFor(taskId, false);
    if (!scope) return null;
    const db = getDatabase(), runId = prior.morris_run_id, binding = hash([scope.hash, priorJson]);
    const row = db.prepare(`SELECT result_json,result_sha256 FROM scaleup_morris_runs
      WHERE task_id=? AND run_id=? AND model_registry_id=? AND training_run_id=? AND binding_sha256=?`)
      .get(taskId, runId, scope.registryId, scope.trainingRun, binding) as { result_json: string; result_sha256: string } | undefined;
    if (!row) return null;
    const data = JSON.parse(row.result_json) as {
      taskId: number; runId: string; version: string; binding: string; trajectories: number; curves: Curve[];
    };
    if (hash(data) !== row.result_sha256 || data.taskId !== taskId || data.runId !== runId ||
        data.version !== scope.version || data.binding !== binding || data.trajectories !== 5 ||
        !Array.isArray(data.curves) || data.curves.length !== scope.targets.length) return null;
    const label = db.prepare('SELECT field_name FROM field_dictionary WHERE field_code=?');
    const name = (code: string): string => {
      const f = label.get(code) as {field_name: string} | undefined;
      return f?.field_name || '（未命名字段）';
    };
    const targets = data.curves.map((curve, i) => {
      if (curve.target !== scope.targets[i].to_field_code || !Array.isArray(curve.effects) ||
          curve.effects.length !== scope.inputs.length || new Set(curve.effects.map(e => e.field)).size !== scope.inputs.length) {
        throw new Error('目标不匹配');
      }
      return { name: name(curve.target), effects: curve.effects.map((e, j) => {
        if (e.rank !== j + 1 || !scope.inputs.some(f => f.to_field_code === e.field) ||
            !Number.isFinite(e.mu_star) || !Number.isFinite(e.sigma) || e.mu_star < 0 || e.sigma < 0) throw new Error('结果不完整');
        return { name: name(e.field), mu_star: e.mu_star, sigma: e.sigma, rank: e.rank };
      }) };
    });
    return { task_id: taskId, run_id: runId, model_version: scope.version, trajectories: data.trajectories, targets };
  } catch { return null; }
}
