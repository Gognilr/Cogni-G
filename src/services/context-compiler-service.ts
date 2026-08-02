/** V6.2 C2：CanonicalContextIR 的确定性编译入口。 */

import type Database from 'better-sqlite3';
import {
  CANONICAL_CONTEXT_IR_CONTRACT,
  CONTEXT_COMPILER_MANIFEST_CONTRACT,
  CONTEXT_COMPILER_VERSION,
  CONTEXT_PROFILES,
  type CompiledCanonicalContext,
  type ContextCompilerManifest,
  type ContextProfile,
  type ContextProjectionBudget,
} from '../shared/contracts/canonical-context-ir';
import { contentSha256 } from '../shared/contracts/canonical-hash';
import {
  DEFAULT_CONTEXT_PROJECTION_BUDGET,
  graphProjectionService,
  normalizeContextProjectionBudget,
  type BuildCanonicalContextInput,
  type GraphProjectionError,
} from './graph-projection-service';

export interface ContextCompilerInput extends BuildCanonicalContextInput {
  /** 缺省编译全部五个受控 profile（四路数据投影 + 两种 UI 内部视图）。 */
  profiles?: ContextProfile[];
  budget?: Partial<ContextProjectionBudget>;
  anchorNodeId?: string | null;
}

function profileOrder(profile: ContextProfile): number {
  return CONTEXT_PROFILES.indexOf(profile);
}

function selectProfiles(input: ContextProfile[] | undefined): ContextProfile[] {
  const source = input ?? [...CONTEXT_PROFILES];
  const unique = Array.from(new Set(source));
  for (const profile of unique) {
    if (!CONTEXT_PROFILES.includes(profile)) {
      throw new Error(`C2_PROFILE_INVALID: 未知投影 profile：${String(profile)}`);
    }
  }
  return unique.sort((left, right) => profileOrder(left) - profileOrder(right));
}

export class ContextCompilerService {
  /**
   * 同一 snapshot + profile + compiler version + budget 必须生成同一 IR/投影哈希。
   * 此方法保持只读，不把一次 UI 编译写成持久化业务工件；H1 已提供 MECHANISM_SCHEMA，
   * 持久化 decision_run 的 COMPILER_MANIFEST 由 run-manifest-service 负责登记。
   */
  compile(input: ContextCompilerInput, database?: Database.Database): CompiledCanonicalContext {
    const profiles = selectProfiles(input.profiles);
    const budget = normalizeContextProjectionBudget(input.budget);
    const ir = graphProjectionService.buildCanonicalIR({
      snapshotId: input.snapshotId,
      processCode: input.processCode,
      batchId: input.batchId,
    }, database);
    const irSeed = {
      ...ir,
      compiler: { ...ir.compiler, manifest_sha256: null },
    };
    const irSha = contentSha256(irSeed);
    const manifestSeed: Omit<ContextCompilerManifest, 'manifest_sha256'> = {
      contract: CONTEXT_COMPILER_MANIFEST_CONTRACT,
      compiler_version: CONTEXT_COMPILER_VERSION,
      snapshot_ref: ir.snapshot_ref,
      profiles,
      budget,
      ir_sha256: irSha,
    };
    const manifestSha = contentSha256(manifestSeed);
    const manifest: ContextCompilerManifest = { ...manifestSeed, manifest_sha256: manifestSha };
    const compiledIr = {
      ...ir,
      compiler: { ...ir.compiler, manifest_sha256: manifestSha },
    };
    const projections: CompiledCanonicalContext['projections'] = {};
    for (const profile of profiles) {
      projections[profile] = graphProjectionService.project(compiledIr, profile, {
        budget,
        anchorNodeId: input.anchorNodeId,
      });
    }
    const base = {
      contract: CANONICAL_CONTEXT_IR_CONTRACT,
      ir: compiledIr,
      projections,
      manifest,
    };
    return { ...base, canonical_hash: contentSha256(base) };
  }
}

export const contextCompilerService = new ContextCompilerService();

export type { GraphProjectionError };
export { DEFAULT_CONTEXT_PROJECTION_BUDGET };
