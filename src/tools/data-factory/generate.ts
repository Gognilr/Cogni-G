/**
 * 数据工厂 · 编排器 + stage ⑦ Manifest/TruthLedger（V6.0 DF1）
 *
 * TruthLedger 是数据工厂的灵魂（架构 §4）：验收断言不是「导入不报错」，而是
 * 「系统算出的收率/平衡残差/批次血缘 与 ledger 真值在允差内一致」。
 *
 * 确定性：同 scenario + 同 seed + 同工厂版本 ⇒ 逐字节相同输出（manifest 内每文件 SHA-256）。
 */

import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { validateExprAst } from '../../services/expression-ast';
import { FACTORY_VERSION, buildTopology, type Scenario, type TopologyModel } from './model';
import {
  parseEpochMs, scheduleCycles, composeBatches, runMechanism, injectDefects,
  fmtDate, type PipelineResult,
} from './pipeline';
import { makeRng } from './prng';
import { emitDcsCsv, emitHandover, type EmittedFile } from './emitters';

export interface TruthLedger {
  dataset_id: string;
  factory_version: string;
  seed: number;
  epoch: string;
  span_days: number;
  cycle_count: number;
  /** 逐周期已知真值 */
  cycles: Array<{
    cycle_id: string;
    regime: string;
    feed_id: string;
    blend_id: string;
    M_in: number;
    balance_residual: number;      // 守恒层残差（应≈0，噪声前）
    setpoints: Record<string, number>;
    streams: Array<{
      name: string; is_product: boolean; batch_type: string | null;
      product_batch_id: string | null; mass_t: number; yield_fraction: number;
      qualities: Record<string, number>;
    }>;
  }>;
  /** 血缘对应树：采购批 → 掺混批 → 进料批 → 周期 → 产品批 */
  lineage: {
    lots: Array<{ lot_id: string; supplier: string; size_t: number; assay: Record<string, number> }>;
    blends: Array<{ blend_id: string; component_lot_ids: string[]; assay: Record<string, number> }>;
    feeds: Array<{ feed_id: string; cycle_id: string; blend_id: string; mass_t: number }>;
  };
  /** 全局守恒真值：进料总量 vs 产出总量 */
  mass_balance: { total_feed_t: number; total_output_t: number; total_residual: number; max_abs_cycle_residual: number };
  /** 批次经济边际真值（规则 #15 最小科目：主产品收入 − 主原料成本 − 主要能耗） */
  economics: { note: string; prices_used: Array<{ name: string; price: number; unit: string }> };
  /** DF2 起：注入病理清单 */
  injected_defects: unknown[];
}

export interface GenerateOptions {
  scenarioPath: string;
  outDir: string;
  /** 仅计算不落盘（测试用）：返回内存产物与 manifest */
  dryRun?: boolean;
}

export interface GenerateResult {
  datasetId: string;
  outPath: string;
  manifest: Manifest;
  ledger: TruthLedger;
  files: EmittedFile[];
  pipeline: PipelineResult;
  topology: TopologyModel;
  warnings: string[];
}

export interface Manifest {
  dataset_id: string;
  factory_version: string;
  seed: number;
  epoch: string;
  span_days: number;
  scenario_sha256: string;
  generated_files: Array<{ rel: string; sha256: string; bytes: number }>;
  warnings: string[];
}

function sha256(buf: Buffer): string { return crypto.createHash('sha256').update(buf).digest('hex'); }

/** 稳定 JSON 序列化：key 排序，保证字节稳定（manifest/ledger 哈希前提）。 */
export function stableStringify(value: unknown): string {
  const seen = new WeakSet();
  const norm = (v: unknown): unknown => {
    if (v === null || typeof v !== 'object') return v;
    if (seen.has(v as object)) throw new Error('stableStringify: 循环引用');
    seen.add(v as object);
    if (Array.isArray(v)) return v.map(norm);
    const obj = v as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(obj).sort()) out[k] = norm(obj[k]);
    return out;
  };
  return JSON.stringify(norm(value), null, 2);
}

export function loadScenario(scenarioPath: string): { scenario: Scenario; raw: Buffer; dir: string } {
  const raw = fs.readFileSync(scenarioPath);
  const scenario = JSON.parse(raw.toString('utf8')) as Scenario;
  return { scenario, raw, dir: path.dirname(path.resolve(scenarioPath)) };
}

/** 主编排：解析 → 拓扑 → 调度 → 组批 → 机理 → 缺陷(pass-through) → 出文件 → manifest+ledger。 */
export function generate(opts: GenerateOptions): GenerateResult {
  const { scenario, raw, dir } = loadScenario(opts.scenarioPath);
  validateScenario(scenario);

  const topology = buildTopology(scenario, dir);
  const epochMs = parseEpochMs(scenario.epoch);
  const rootRng = makeRng(scenario.seed);

  const cycles = scheduleCycles(scenario, epochMs);
  if (cycles.length === 0) throw new Error('调度未产生任何生产周期（检查 span_days / cycle_hours / 检修窗）');
  const { lots, blends, feeds } = composeBatches(scenario, cycles, epochMs, rootRng);
  const mech = runMechanism(scenario, topology, cycles, blends, feeds);

  const pipeline: PipelineResult = {
    cycles, lots, blends, feeds, results: mech.results, dcs: mech.dcs,
    warnings: [...topology.warnings, ...mech.warnings],
  };
  const injected = injectDefects(pipeline, scenario.defects, rootRng.derive('defects'));
  const finalPipeline = injected.result;

  // ── stage ⑥ Emitters ──
  const coverFrom = fmtDate(epochMs);
  const coverTo = fmtDate(epochMs + scenario.span_days * 86400000);
  const dcsFiles = emitDcsCsv(finalPipeline);
  const { handover, lab, price } = emitHandover(scenario, topology, finalPipeline, coverFrom, coverTo);

  // ── stage ⑦ TruthLedger ──
  const ledger = buildLedger(scenario, finalPipeline, injected.injectedTruth);
  const ledgerFile: EmittedFile = { rel: 'truth/ledger.json', content: Buffer.from(stableStringify(ledger), 'utf8') };

  const allFiles: EmittedFile[] = [...dcsFiles, ...lab, ...handover, ...price, ledgerFile]
    .sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));

  // ── manifest（逐文件 SHA-256，key 已排序保证字节稳定） ──
  const manifest: Manifest = {
    dataset_id: scenario.dataset_id,
    factory_version: FACTORY_VERSION,
    seed: scenario.seed,
    epoch: scenario.epoch,
    span_days: scenario.span_days,
    scenario_sha256: sha256(raw),
    generated_files: allFiles.map((f) => ({ rel: f.rel, sha256: sha256(f.content), bytes: f.content.length })),
    warnings: finalPipeline.warnings,
  };
  const manifestFile: EmittedFile = { rel: 'manifest.json', content: Buffer.from(stableStringify(manifest), 'utf8') };

  const outPath = path.resolve(opts.outDir, scenario.dataset_id);
  const files = [manifestFile, ...allFiles];
  if (!opts.dryRun) {
    fs.rmSync(outPath, { recursive: true, force: true });
    for (const f of files) {
      const abs = path.join(outPath, f.rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, f.content);
    }
  }

  return {
    datasetId: scenario.dataset_id,
    outPath,
    manifest,
    ledger,
    files,
    pipeline: finalPipeline,
    topology,
    warnings: finalPipeline.warnings,
  };
}

function buildLedger(scenario: Scenario, pipeline: PipelineResult, injectedDefects: unknown[]): TruthLedger {
  let totalFeed = 0, totalOutput = 0, totalResidual = 0, maxAbsResidual = 0;
  for (const r of pipeline.results) {
    totalFeed += r.M_in;
    for (const s of r.streams) totalOutput += s.mass_t;
    totalResidual += r.balance_residual;
    maxAbsResidual = Math.max(maxAbsResidual, Math.abs(r.balance_residual));
  }
  return {
    dataset_id: scenario.dataset_id,
    factory_version: FACTORY_VERSION,
    seed: scenario.seed,
    epoch: scenario.epoch,
    span_days: scenario.span_days,
    cycle_count: pipeline.cycles.length,
    cycles: pipeline.results.map((r) => ({
      cycle_id: r.cycle_id,
      regime: r.regime_name,
      feed_id: r.feed_id,
      blend_id: r.blend_id,
      M_in: r.M_in,
      balance_residual: r.balance_residual,
      setpoints: r.setpoints,
      streams: r.streams.map((s) => ({
        name: s.name, is_product: s.is_product, batch_type: s.batch_type,
        product_batch_id: s.product_batch_id, mass_t: s.mass_t, yield_fraction: s.yield_fraction, qualities: s.qualities,
      })),
    })),
    lineage: {
      lots: pipeline.lots.map((l) => ({ lot_id: l.lot_id, supplier: l.supplier, size_t: l.size_t, assay: l.assay })),
      blends: pipeline.blends.map((b) => ({ blend_id: b.blend_id, component_lot_ids: b.component_lot_ids, assay: b.assay })),
      feeds: pipeline.feeds.map((f) => ({ feed_id: f.feed_id, cycle_id: f.cycle_id, blend_id: f.blend_id, mass_t: f.mass_t })),
    },
    mass_balance: {
      total_feed_t: Math.round(totalFeed * 1e6) / 1e6,
      total_output_t: Math.round(totalOutput * 1e6) / 1e6,
      total_residual: Math.round(totalResidual * 1e9) / 1e9,
      max_abs_cycle_residual: maxAbsResidual,
    },
    economics: {
      note: '规则#15 最小科目：主产品收入 − 主原料成本 − 主要能耗；此处仅登记所用价格快照，边际核算由系统侧完成',
      prices_used: scenario.economics.prices.map((p) => ({ name: p.name, price: p.price, unit: p.unit })),
    },
    injected_defects: injectedDefects,
  };
}

/** 场景静态校验（DF1 期硬约束）。 */
export function validateScenario(scenario: Scenario): void {
  if (!scenario.dataset_id || typeof scenario.dataset_id !== 'string') throw new Error('场景缺少 dataset_id');
  if (!Number.isInteger(scenario.seed)) throw new Error('场景 seed 必须为整数');
  if (!Number.isFinite(scenario.span_days) || scenario.span_days <= 0) throw new Error('场景 span_days 必须为正数');
  if (!Array.isArray(scenario.regimes) || scenario.regimes.length === 0) throw new Error('场景至少需要一个 regime');
  if (!Array.isArray(scenario.transforms) || scenario.transforms.length === 0) throw new Error('场景至少需要一个 transform');
  if (!Array.isArray(scenario.defects)) throw new Error('场景 defects 必须为数组');
  if (scenario.defects.length > 0) throw new Error('DF1 期 defects 必须为空数组（缺陷注入由 DF2 实现）');
  // 每个 transform 恰好一个 closing 流股；所有关联式/质量式必须过 AST 白名单校验（数值根）
  for (const tr of scenario.transforms) {
    const closings = tr.outputs.filter((o) => o.closing).length;
    if (closings !== 1) throw new Error(`transform ${tr.node_id} 必须恰好一个 closing 流股（当前 ${closings} 个）`);
    for (const out of tr.outputs) {
      if (out.closing) continue;
      if (!out.yield_expr) throw new Error(`transform ${tr.node_id} 流股「${out.name}」缺少 yield_expr`);
      const v = validateExprAst(out.yield_expr, { root: 'number' });
      if (!v.ok) throw new Error(`transform ${tr.node_id} 流股「${out.name}」收率式非法：${v.error}`);
    }
    for (const q of tr.qualities ?? []) {
      const v = validateExprAst(q.expr, { root: 'number' });
      if (!v.ok) throw new Error(`transform ${tr.node_id} 质量字段「${q.field_code}」表达式非法：${v.error}`);
    }
  }
}
