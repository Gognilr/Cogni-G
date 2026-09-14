/**
 * V6.2 G3 · 版本化工件的种类、身份规则与失效传播 DAG（纯定义，无 DB、无 I/O）。
 *
 * 立项实测（2026-08-01）：
 *   - `decision_run_manifests` 已有 `graph_sha256` / `rule_set_sha256` / `unit_set_sha256`
 *     三个上游版本锚列，但**全部调用方一个都不传**（`scaleup-service.ts:984` 显式
 *     `graphSha256: null`，`whatif-service.ts:115` 与 `ipc/task.ts:466` 连传都不传）。
 *     三列在生产库里恒为 NULL，于是"上游变了 → 历史决策失效"根本没有输入。
 *   - `graph_snapshots` / `moc_requests` 自 v13 建表起，`src/` 内**无任何写入或读取方**
 *     （唯一引用是 `referential-integrity-service.ts` 的孤儿检查）。图谱版本锚不存在实体。
 *   - 失效传播只存在于 ML 血缘一条线（`ml-lineage-invalidation-service.ts`），
 *     来源枚举仅 IMPORT_RECEIPT/PRODUCTION_BATCH/STEADY_WINDOW/LABEL/LINEAGE，
 *     没有任何一条边通向"图谱改了"或"单位改了"。
 *
 * 本文件冻结的是**规则**，不是实现：谁有版本、版本身份怎么算、谁依赖谁、
 * 上游变动向下游传播成什么状态。存储与执行在 `artifact-version-service.ts`。
 */

import type { HashRef } from './canonical-hash';

// ─────────────────────────────────────────────────────────────────────────────
// 工件种类
// ─────────────────────────────────────────────────────────────────────────────

/**
 * G3 任务描述点名统一的八类：graph version、feature schema、mechanism schema、
 * constraint set、unit set、evidence snapshot、compiler manifest、decision receipt。
 *
 * 第九类 `FIELD_SEMANTIC_SET` 是 G2 已经交付的事实（`field_dictionary.semantic_*`
 * 与 `field_semantic_revisions`），且 PLAN §4.4 的 `CanonicalContextIR.semantics.schema_sha256`
 * 直接引用它。不把它纳入 DAG，语义修订就无法向下游快照传播失效，等于 G2 白做。
 */
export const ARTIFACT_KINDS = [
  'GRAPH_REVISION',
  'FIELD_SEMANTIC_SET',
  'UNIT_SET',
  'CONSTRAINT_SET',
  'FEATURE_SCHEMA',
  'MECHANISM_SCHEMA',
  'EVIDENCE_SNAPSHOT',
  'COMPILER_MANIFEST',
  'DECISION_RECEIPT',
] as const;
export type ArtifactKind = (typeof ARTIFACT_KINDS)[number];

/** 工件状态。`SUPERSEDED` 与 `STALE` 的区别见 §失效传播语义。 */
export const ARTIFACT_STATUSES = ['ACTIVE', 'SUPERSEDED', 'STALE', 'REVOKED'] as const;
export type ArtifactStatus = (typeof ARTIFACT_STATUSES)[number];

/** 只有这两种是「传播出去的失效」；`SUPERSEDED` 是本工件自己被新版本顶替，不传播。 */
export type PropagatedStatus = Extract<ArtifactStatus, 'STALE' | 'REVOKED'>;

export interface ArtifactKindSpec {
  kind: ArtifactKind;
  /** 人类可读名（中文，供界面与报告直接使用）。 */
  label: string;
  /** 直接上游种类。空数组 = 根工件（其内容只由库内事实决定）。 */
  upstream: readonly ArtifactKind[];
  /**
   * 作用域粒度：
   *   - `PROCESS`：每个 `process_code` 一份（图谱、约束、语义）；
   *   - `GLOBAL`：全库唯一（单位换算表、特征契约、机理规范）；
   *   - `INSTANCE`：一次运行/一份收据一个实例（快照、清单、收据）。
   */
  scope: 'PROCESS' | 'GLOBAL' | 'INSTANCE';
  /**
   * 是否可重算。可重算的工件在上游变动后是 `STALE`（重跑即可得到新版本）；
   * 不可重算的（收据是历史事实）永远不重算，只标记。
   */
  recomputable: boolean;
  /** 当前是否已有真实生产方。false = 本版本只冻结契约，实体由列出的任务交付。 */
  implemented: boolean;
  /** 实现/交付归属，写进错误信息与文档，避免"契约存在"被误读成"能力存在"。 */
  ownerTask: string;
  note: string;
}

export const ARTIFACT_KIND_SPECS: Readonly<Record<ArtifactKind, ArtifactKindSpec>> = {
  GRAPH_REVISION: {
    kind: 'GRAPH_REVISION', label: '图谱定义版本', upstream: [], scope: 'PROCESS',
    recomputable: true, implemented: true, ownerTask: 'G3（锚计算）/ W6（MOC 版本化）',
    note: '内容 = 该工艺下启用的节点、边、端口与字段绑定的规范化投影。'
      + '不取自 graph_snapshots——该表自 v13 起无任何写入方，锚必须来自活图谱本身。',
  },
  FIELD_SEMANTIC_SET: {
    kind: 'FIELD_SEMANTIC_SET', label: '字段语义集', upstream: [], scope: 'PROCESS',
    recomputable: true, implemented: true, ownerTask: 'G2（已交付）/ I3（现场标注）',
    note: '内容 = 该工艺下每个字段的 semantic_id + 语义列 + semantic_revision。'
      + '语义修订必然使依赖它的快照过期，这是 G2 的 semantic_sha256 真正被消费的地方。',
  },
  UNIT_SET: {
    kind: 'UNIT_SET', label: '单位与量纲集', upstream: [], scope: 'GLOBAL',
    recomputable: true, implemented: true, ownerTask: 'G3（锚计算）',
    note: '内容 = unit_conversions 全表 + field_type_dimensions 全表。'
      + '换算因子改一位小数，历史衡算与经济结论就不再可复现——必须是有版本的工件。',
  },
  CONSTRAINT_SET: {
    kind: 'CONSTRAINT_SET', label: '约束规则集', upstream: [], scope: 'PROCESS',
    recomputable: true, implemented: true, ownerTask: 'G3（锚计算）/ O1（约束模型）',
    note: '内容 = 作用于该工艺的启用规则（含全局作用域规则）。'
      + '禁用一条规则等于放宽准入，必须与"候选当时通过了哪套约束"绑定。',
  },
  FEATURE_SCHEMA: {
    kind: 'FEATURE_SCHEMA', label: '特征契约', upstream: [], scope: 'GLOBAL',
    recomputable: true, implemented: true, ownerTask: 'V6.1 M9（已交付 winfeat.v1）',
    note: '身份沿用既有 WINDOW_FEATURE_SCHEMA_CURRENT_HASH（V6.7 J30 起为 winfeat.v2），本契约不另算一份。'
      + '刻意**不**依赖字段语义集：winfeat.v1 定义的是后缀与标量键的键空间'
      + '（`classifyWindowFeatureKey` 把 field_code 当不透明串处理），与具体字段无关；'
      + '而语义集是按工艺分版本的，让一个全局工件去钉某个工艺的语义会凭空造出跨工艺耦合。',
  },
  MECHANISM_SCHEMA: {
    kind: 'MECHANISM_SCHEMA', label: '机理片段规范', upstream: ['UNIT_SET'], scope: 'GLOBAL',
    recomputable: true, implemented: true, ownerTask: 'H1',
    note: 'H1 已交付七类局部机理片段的声明式规范、显式失败码与降级契约。'
      + '模板仍是 SPEC_ONLY；现场公式与参数必须形成新 revision 并经过批准。',
  },
  EVIDENCE_SNAPSHOT: {
    kind: 'EVIDENCE_SNAPSHOT', label: '生产证据快照',
    upstream: ['GRAPH_REVISION', 'FIELD_SEMANTIC_SET', 'UNIT_SET', 'CONSTRAINT_SET'], scope: 'INSTANCE',
    recomputable: false, implemented: true, ownerTask: 'C1',
    note: '快照冻结的是某段时间的生产事实，事实不可重算——上游变动只能标记，不能重生成。'
      + 'C1 同时钉住图谱、字段语义、单位与约束四个权威根锚。',
  },
  COMPILER_MANIFEST: {
    kind: 'COMPILER_MANIFEST', label: '编译与运行清单',
    upstream: [
      'EVIDENCE_SNAPSHOT', 'FEATURE_SCHEMA', 'MECHANISM_SCHEMA', 'CONSTRAINT_SET',
      'GRAPH_REVISION', 'FIELD_SEMANTIC_SET', 'UNIT_SET',
    ],
    scope: 'INSTANCE', recomputable: true, implemented: true, ownerTask: 'V5.5 R2（decision_run_manifests）/ C2',
    note: '既有 decision_run_manifests 即本工件的存量形态；其 graph/rule/unit 三个锚列此前恒 NULL，G3 补上计算与回填。'
      + '刻意同时直连 GRAPH_REVISION/FIELD_SEMANTIC_SET/UNIT_SET，而不是只经由 EVIDENCE_SNAPSHOT 间接依赖：'
      + '① 这三个锚是清单**自己**的列，它确实直接钉住了它们；'
      + '② C1 交付前根本没有快照，若只留间接路径，改一次图谱传播不到任何清单，'
      + '失效传播就要等 C1 才有意义——而清单此刻就在生产。'
      + 'C1 落地后形成菱形（清单与快照各自钉同一批根锚），DAG 允许菱形，传播闭包按 uid 去重。',
  },
  DECISION_RECEIPT: {
    kind: 'DECISION_RECEIPT', label: '决策收据',
    upstream: ['COMPILER_MANIFEST', 'CONSTRAINT_SET'], scope: 'INSTANCE',
    recomputable: false, implemented: false, ownerTask: 'O5 / W7',
    note: '终端工件。收据是"当时依据什么做了什么决定"的历史事实，'
      + '任何情况下不重算、不改写，只能追加标记。O5 交付前不得注册。',
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// 依赖 DAG
// ─────────────────────────────────────────────────────────────────────────────

/** 某种类的全部直接上游。 */
export function upstreamKinds(kind: ArtifactKind): readonly ArtifactKind[] {
  return ARTIFACT_KIND_SPECS[kind].upstream;
}

/** 某种类的全部直接下游（由 upstream 反推，不另维护一张表以免两处漂移）。 */
export function downstreamKinds(kind: ArtifactKind): ArtifactKind[] {
  return ARTIFACT_KINDS.filter(candidate => ARTIFACT_KIND_SPECS[candidate].upstream.includes(kind));
}

/** 该依赖边在种类层面是否合法。服务层据此拒绝越级或反向连边。 */
export function isDeclaredDependency(downstream: ArtifactKind, upstream: ArtifactKind): boolean {
  return ARTIFACT_KIND_SPECS[downstream].upstream.includes(upstream);
}

/**
 * 种类层面必须无环——有环则失效传播不会终止。这是**结构性**校验，
 * 与实例层面的环无关（实例环由服务层在写边时另行拦截）。
 */
export function findKindCycle(): ArtifactKind[] | null {
  const state = new Map<ArtifactKind, 'visiting' | 'done'>();
  const stack: ArtifactKind[] = [];
  const visit = (kind: ArtifactKind): ArtifactKind[] | null => {
    const mark = state.get(kind);
    if (mark === 'done') return null;
    if (mark === 'visiting') return [...stack.slice(stack.indexOf(kind)), kind];
    state.set(kind, 'visiting');
    stack.push(kind);
    for (const up of ARTIFACT_KIND_SPECS[kind].upstream) {
      const cycle = visit(up);
      if (cycle) return cycle;
    }
    stack.pop();
    state.set(kind, 'done');
    return null;
  };
  for (const kind of ARTIFACT_KINDS) {
    const cycle = visit(kind);
    if (cycle) return cycle;
  }
  return null;
}

/** 拓扑序（上游在前）。传播遍历与文档生成共用同一顺序，避免两处各排一次。 */
export function topologicalKinds(): ArtifactKind[] {
  const out: ArtifactKind[] = [];
  const seen = new Set<ArtifactKind>();
  const visit = (kind: ArtifactKind): void => {
    if (seen.has(kind)) return;
    seen.add(kind);
    for (const up of ARTIFACT_KIND_SPECS[kind].upstream) visit(up);
    out.push(kind);
  };
  for (const kind of ARTIFACT_KINDS) visit(kind);
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// 失效传播语义
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 四个状态的确切含义（写进这里是为了让每个消费点用同一套判据）：
 *
 * - `ACTIVE`：当前有效，可以作为新决策的依据。
 * - `SUPERSEDED`：本工件被同作用域的**新版本**顶替。历史证据仍然有效且可复现，
 *   只是不再是"当前"。**不向下游传播**——一份收据引用的是被顶替的图谱版本，
 *   这恰恰是它应该引用的东西，把它标脏是错的。
 * - `STALE`：上游发生了变化，本工件**引用的事实已经不是最新的**。可重算的工件重跑即可，
 *   不可重算的（快照/收据）则是永久标记：它仍可复现，但不得作为新决策的依据。
 * - `REVOKED`：上游被撤销（数据被判定错误、批次作废、映射被推翻）。本工件**不可再用**，
 *   包括不可用于复现"当时的正确性"——因为当时依据的事实本身是错的。
 *
 * 传播规则（唯一一条，刻意不做成可配置的边属性）：
 *
 * > 上游 `REVOKED` → 下游 `REVOKED`；上游 `STALE` → 下游 `STALE`。
 *
 * 不设"某些边可以吸收撤销"的例外。理由：一旦允许边级豁免，
 * "这份收据依据的数据是错的但收据仍然有效"就会变成可配置的说法，
 * 而这正是失效传播要防的那件事。需要保留历史的场景由
 * `SUPERSEDED` 与工件本身的不可变性满足，不需要靠削弱撤销来实现。
 */
export function propagateStatus(upstream: PropagatedStatus): PropagatedStatus {
  return upstream;
}

/** 状态是否禁止把该工件当作新决策的依据。 */
export function blocksNewDecisions(status: ArtifactStatus): boolean {
  return status === 'STALE' || status === 'REVOKED';
}

/** 状态是否禁止把该工件当作历史复现的依据。只有撤销会毁掉复现价值。 */
export function blocksReplay(status: ArtifactStatus): boolean {
  return status === 'REVOKED';
}

/**
 * 状态跃迁是否允许。方向单调：ACTIVE → {SUPERSEDED, STALE, REVOKED}，
 * SUPERSEDED/STALE → REVOKED，SUPERSEDED ↔ STALE 互不覆盖，REVOKED 是终态。
 * 不允许任何回到 ACTIVE 的跃迁——"撤销后又生效"必须靠注册新版本表达。
 */
export function canTransition(from: ArtifactStatus, to: ArtifactStatus): boolean {
  if (from === to) return false;
  if (to === 'ACTIVE') return false;
  if (from === 'REVOKED') return false;
  if (to === 'REVOKED') return true;
  if (from === 'ACTIVE') return true;
  return false;
}

// ─────────────────────────────────────────────────────────────────────────────
// 身份
// ─────────────────────────────────────────────────────────────────────────────

/** 全局唯一作用域键的字面量。`PROCESS` 作用域用 process_code，其余用它。 */
export const GLOBAL_SCOPE_KEY = 'GLOBAL';

/**
 * 工件身份 = `<kind>@<scope_key>#<sha256 十六进制>`。
 *
 * 三段都必要：种类让身份自解释；作用域让"A 工艺的图谱"与"B 工艺的图谱"
 * 即使内容碰巧相同也是两个工件（它们的下游不同）；内容哈希让同内容天然幂等。
 * **不用自增主键或 UUID**——那样同一份内容重复注册会得到两个身份，
 * 幂等注册与"同输入同哈希"就都失去意义。
 */
export function artifactUid(kind: ArtifactKind, scopeKey: string, hash: HashRef | string): string {
  const scope = String(scopeKey || '').trim() || GLOBAL_SCOPE_KEY;
  const hex = String(hash).startsWith(`sha256:`) ? String(hash).slice(7) : String(hash);
  return `${kind}@${scope}#${hex}`;
}

export function parseArtifactUid(uid: string): { kind: ArtifactKind; scopeKey: string; sha256: string } | null {
  const match = /^([A-Z_]+)@(.+)#([0-9a-f]{64})$/.exec(String(uid || ''));
  if (!match) return null;
  const kind = match[1] as ArtifactKind;
  if (!ARTIFACT_KINDS.includes(kind)) return null;
  return { kind, scopeKey: match[2], sha256: match[3] };
}

/** 稳定错误码。 */
export const ARTIFACT_VERSION_CODES = {
  UNKNOWN_KIND: 'AV_UNKNOWN_KIND',
  KIND_NOT_IMPLEMENTED: 'AV_KIND_NOT_IMPLEMENTED',
  UNDECLARED_DEPENDENCY: 'AV_UNDECLARED_DEPENDENCY',
  UPSTREAM_NOT_FOUND: 'AV_UPSTREAM_NOT_FOUND',
  UPSTREAM_NOT_ACTIVE: 'AV_UPSTREAM_NOT_ACTIVE',
  INSTANCE_CYCLE: 'AV_INSTANCE_CYCLE',
  IMMUTABLE_CONTENT: 'AV_IMMUTABLE_CONTENT',
  ILLEGAL_TRANSITION: 'AV_ILLEGAL_TRANSITION',
  SCOPE_REQUIRED: 'AV_SCOPE_REQUIRED',
  PIN_BROKEN: 'AV_PIN_BROKEN',
} as const;
