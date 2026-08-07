/**
 * V6.2 G3 · 规范化序列化与内容哈希的**唯一**实现。
 *
 * 立项实测（2026-08-01，全仓扫描）：`createHash('sha256')` 出现在 53 个文件、88 处，
 * 其中至少四份互不兼容的"规范化"实现并存——
 *   - `workflow-service.ts` 的 `canonicalize`（递归键排序 + `JSON.stringify`）；
 *   - `run-manifest-service.ts` 的同名副本（逐字重复）；
 *   - `ml-lineage-invalidation-service.ts` 的 `canonical`（自己拼字符串，
 *     且把 `undefined` 映射成字面量 `'null'`，与前两者对数组的处理不同）；
 *   - `window-feature-schema.ts` 的 `sortKeysDeep`（唯一有 Python 镜像的一份）。
 * 其余数十处直接对业务对象裸 `JSON.stringify` 后取哈希——**键顺序即对象字面量的书写顺序**，
 * 同一逻辑内容换一个构造分支就会得到不同哈希。
 *
 * 两类失效各自都足以让"同输入同哈希"的承诺作废：
 *   ① 假不等（同内容不同哈希）：裸 `JSON.stringify` 的键顺序依赖；
 *   ② 假相等（不同内容同哈希）：`JSON.stringify` 把 `NaN`/`Infinity` 静默变成 `null`，
 *      把值为 `undefined` 的数组洞也变成 `null`。三个语义完全不同的值折叠成同一个字节串，
 *      于是"哈希一致 ⇒ 内容一致"这个反向推断不再成立，而收据复现校验依赖的正是反向推断。
 *
 * 本模块的裁定：**宁可抛错，不做静默降级。** 不可规范化的值一律 loud fail，
 * 由调用方显式决定它该是 `null`、该被剔除，还是本就不该进哈希。
 *
 * 与 Python 的关系：`window-feature-schema.ts` 已有一份必须与 Python 字节一致的哈希。
 * 本模块不笼统宣称"与 Python 一致"，而是提供 `assertPythonMirrorSafe()` 显式校验
 * 该载荷是否落在两语言可证同构的子集内（见该函数注释列出的三条真实分歧）。
 */

// ─────────────────────────────────────────────────────────────────────────────
// 类型
// ─────────────────────────────────────────────────────────────────────────────

/** 规范化哈希引用：固定 `sha256:` 前缀 + 64 位小写十六进制。 */
export type HashRef = string;

export const HASH_ALGORITHM = 'sha256' as const;
export const HASH_REF_PATTERN = /^sha256:[0-9a-f]{64}$/;

/**
 * Versioned semantic hashes are deliberately distinct from byte/file hashes and
 * from the historical unversioned `sha256:<hex>` content reference.
 *
 * Wire form: `semantic-sha256:v<version>:<domain>:<hex>`.
 * `domain` is restricted to an ASCII token so parsing is unambiguous across
 * TypeScript, Python and persisted receipts.
 */
export const SEMANTIC_HASH_SCHEME = 'semantic-sha256' as const;
export const SEMANTIC_HASH_VERSION = 1 as const;
export const SEMANTIC_DOMAIN_PATTERN = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/;
export const SEMANTIC_HASH_REF_PATTERN = /^semantic-sha256:v([1-9][0-9]*):([a-z][a-z0-9]*(?:[.-][a-z0-9]+)*):([0-9a-f]{64})$/;
export type SemanticHashRef = string;

export interface SemanticHashVerification {
  ok: boolean;
  matched: 'current' | 'legacy' | null;
  current: SemanticHashRef;
  /** Present only when legacy verification was explicitly enabled. */
  legacy: HashRef | null;
  /** A legacy match must be appended/backfilled as a new version, never overwritten in place. */
  action: 'NONE' | 'BACKFILL_CURRENT' | 'REJECT';
}

export class CanonicalHashError extends Error {
  readonly code: string;
  readonly path: string;
  constructor(code: string, path: string, message: string) {
    super(`${message}（路径 ${path || '<root>'}）`);
    this.name = 'CanonicalHashError';
    this.code = code;
    this.path = path;
  }
}

/** 稳定错误码：跨进程/跨版本可机读，禁止改写既有码的含义。 */
export const CANONICAL_HASH_CODES = {
  NON_FINITE_NUMBER: 'CANON_NON_FINITE_NUMBER',
  UNSUPPORTED_TYPE: 'CANON_UNSUPPORTED_TYPE',
  ARRAY_HOLE: 'CANON_ARRAY_HOLE',
  CIRCULAR_REFERENCE: 'CANON_CIRCULAR_REFERENCE',
  NON_PLAIN_OBJECT: 'CANON_NON_PLAIN_OBJECT',
  DEPTH_EXCEEDED: 'CANON_DEPTH_EXCEEDED',
  INVALID_HASH_REF: 'CANON_INVALID_HASH_REF',
  INVALID_SEMANTIC_DOMAIN: 'CANON_INVALID_SEMANTIC_DOMAIN',
  INVALID_SEMANTIC_VERSION: 'CANON_INVALID_SEMANTIC_VERSION',
  INVALID_SEMANTIC_HASH_REF: 'CANON_INVALID_SEMANTIC_HASH_REF',
  PYTHON_MIRROR_UNSAFE: 'CANON_PYTHON_MIRROR_UNSAFE',
} as const;

/** 递归深度上界：防御自引用之外的病态输入（深度爆栈也是一种 DoS）。 */
const MAX_DEPTH = 64;

// ─────────────────────────────────────────────────────────────────────────────
// 规范化
// ─────────────────────────────────────────────────────────────────────────────

function isPlainObject(value: object): boolean {
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function describe(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (value instanceof Date) return 'Date';
  if (value instanceof Map) return 'Map';
  if (value instanceof Set) return 'Set';
  if (value instanceof RegExp) return 'RegExp';
  if (typeof value === 'object') return (value as object).constructor?.name || 'object';
  return typeof value;
}

/**
 * 规范化为纯 JSON 数据模型。规则（全部是刻意裁定，改任何一条都必须升契约版本）：
 *
 * 1. 对象键按 **UTF-16 码元升序**（`Array.prototype.sort` 默认序），递归。
 * 2. 数组保持原顺序——顺序是数组的语义，排序会抹掉它。
 * 3. `-0` 归一为 `0`：两者在 IEEE-754 下 `===` 相等，却有不同的字面量，
 *    不归一会让同一个数值产生两个哈希。
 * 4. **对象属性值为 `undefined` → 剔除该键**。这是 JSON 数据模型本身的语义
 *    （"没有这个键"与"这个键的值是 undefined"在 JSON 里不可区分），
 *    与 `JSON.stringify` 一致，不制造惊讶。
 * 5. **数组元素为 `undefined`/稀疏洞/函数/symbol → 抛错**。数组位置是有序的，
 *    静默变 `null` 会让"这里没有值"与"这里的值是 null"合并，而下游
 *    （特征向量、候选序列、约束列表）恰恰要区分这两者。
 * 6. `NaN`/`±Infinity` → 抛错。它们不是 JSON 数值，`JSON.stringify` 变 `null` 属静默降级。
 * 7. `bigint`/`symbol`/函数/`Date`/`Map`/`Set`/`RegExp`/类实例 → 抛错。
 *    尤其 `Date`：`toJSON` 会把它变成 ISO 串，而不同的 `Date` 实例可能来自不同时区解析，
 *    让调用方自己决定用什么时间表示，比这里替它选一个更安全。
 */
export function canonicalize(value: unknown, path = '', depth = 0, ancestors?: Set<object>): unknown {
  // 环必须在深度上界之前判定，否则自引用对象会报成"太深"——诊断信息指向错误的方向，
  // 而这两种输入的修法完全不同（一个是数据结构错，一个是载荷设计错）。
  const seen = ancestors ?? new Set<object>();
  if (value !== null && typeof value === 'object' && seen.has(value as object)) {
    throw new CanonicalHashError(CANONICAL_HASH_CODES.CIRCULAR_REFERENCE, path, '存在循环引用，无法规范化');
  }
  if (depth > MAX_DEPTH) {
    throw new CanonicalHashError(CANONICAL_HASH_CODES.DEPTH_EXCEEDED, path, `规范化深度超过 ${MAX_DEPTH}`);
  }
  if (value === null) return null;

  const type = typeof value;
  if (type === 'string' || type === 'boolean') return value;
  if (type === 'number') {
    const num = value as number;
    if (!Number.isFinite(num)) {
      throw new CanonicalHashError(
        CANONICAL_HASH_CODES.NON_FINITE_NUMBER, path,
        `${String(num)} 不是 JSON 数值。JSON.stringify 会把它静默变成 null，不同的非有限值会折叠成同一哈希；请显式决定它应为 null 还是不入哈希`,
      );
    }
    return Object.is(num, -0) ? 0 : num;
  }
  if (type === 'undefined' || type === 'bigint' || type === 'symbol' || type === 'function') {
    throw new CanonicalHashError(
      CANONICAL_HASH_CODES.UNSUPPORTED_TYPE, path,
      `${type} 不能进入内容哈希`,
    );
  }

  if (Array.isArray(value)) {
    const out: unknown[] = [];
    seen.add(value);
    for (let i = 0; i < value.length; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(value, i) || value[i] === undefined) {
        throw new CanonicalHashError(
          CANONICAL_HASH_CODES.ARRAY_HOLE, `${path}[${i}]`,
          '数组元素为 undefined 或稀疏洞。数组位置有序，静默补 null 会让"缺值"与"值为 null"不可区分',
        );
      }
      out.push(canonicalize(value[i], `${path}[${i}]`, depth + 1, seen));
    }
    // 出栈即移除：同一个子对象被多处引用是合法的（DAG），只有回到自身祖先才是环。
    seen.delete(value);
    return out;
  }

  const obj = value as object;
  if (!isPlainObject(obj)) {
    throw new CanonicalHashError(
      CANONICAL_HASH_CODES.NON_PLAIN_OBJECT, path,
      `${describe(value)} 不是纯对象。请先显式转换为 JSON 数据模型，不要依赖 toJSON 的隐式表示`,
    );
  }
  const record = obj as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  seen.add(obj);
  for (const key of Object.keys(record).sort()) {
    const child = record[key];
    if (child === undefined) continue; // 规则 4
    out[key] = canonicalize(child, path ? `${path}.${key}` : key, depth + 1, seen);
  }
  seen.delete(obj);
  return out;
}

/** 规范化 JSON 字符串：无空白、键有序。环与不可规范化的值已在 `canonicalize` 里 loud fail。 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value)) as string;
}

// ─────────────────────────────────────────────────────────────────────────────
// 哈希
// ─────────────────────────────────────────────────────────────────────────────

function sha256Hex(text: string): string {
  // 延迟 require：本模块也被纯渲染/脚本环境按类型引用，顶层 import crypto 会拖累它们。
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { createHash } = require('crypto') as typeof import('crypto');
  return createHash(HASH_ALGORITHM).update(text, 'utf8').digest('hex');
}

/** 裸十六进制摘要（与既有列 `*_sha256` 的存储形态一致，供迁移期共存）。 */
export function contentSha256(value: unknown): string {
  return sha256Hex(canonicalJson(value));
}

/** 带算法前缀的哈希引用。新写入一律用这个形态，避免日后换算法时无法区分。 */
export function contentHashRef(value: unknown): HashRef {
  return `${HASH_ALGORITHM}:${contentSha256(value)}`;
}

/** 已是裸十六进制的既有摘要 → 引用形态。用于把存量列纳入统一契约而不重算。 */
export function hashRefFromHex(hex: string): HashRef {
  const normalized = String(hex || '').trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(normalized)) {
    throw new CanonicalHashError(CANONICAL_HASH_CODES.INVALID_HASH_REF, '', `不是合法的 sha256 十六进制摘要：${hex}`);
  }
  return `${HASH_ALGORITHM}:${normalized}`;
}

export function isHashRef(value: unknown): value is HashRef {
  return typeof value === 'string' && HASH_REF_PATTERN.test(value);
}

export function assertHashRef(value: unknown, label: string): HashRef {
  if (!isHashRef(value)) {
    throw new CanonicalHashError(CANONICAL_HASH_CODES.INVALID_HASH_REF, label, `${label} 必须是 sha256:<64 位小写十六进制>，实际为 ${String(value)}`);
  }
  return value;
}

/** 内容与摘要是否一致。收据复现校验的最小原子操作。 */
export function verifyContentHash(value: unknown, expected: string): boolean {
  const actual = isHashRef(expected) ? contentHashRef(value) : contentSha256(value);
  return actual === String(expected).trim().toLowerCase();
}

function semanticDomain(value: unknown): string {
  const domain = typeof value === 'string' ? value.trim() : '';
  if (!SEMANTIC_DOMAIN_PATTERN.test(domain) || domain.length > 96) {
    throw new CanonicalHashError(
      CANONICAL_HASH_CODES.INVALID_SEMANTIC_DOMAIN, 'domain',
      'semantic hash domain must be a lowercase ASCII token (max 96 characters)',
    );
  }
  return domain;
}

function semanticVersion(value: unknown): number {
  const version = typeof value === 'number' ? value : Number.NaN;
  if (!Number.isSafeInteger(version) || version < 1 || version > 9999) {
    throw new CanonicalHashError(
      CANONICAL_HASH_CODES.INVALID_SEMANTIC_VERSION, 'version',
      'semantic hash version must be an integer between 1 and 9999',
    );
  }
  return version;
}

/**
 * The only entrypoint for a new structured semantic identity/receipt.
 *
 * Hash preimage (UTF-8):
 * `COGNI-G\0SEMANTIC\0<domain>\0v<version>\0<canonical-json>`.
 * The NUL separators make concatenation boundaries unambiguous. Domain and
 * version are outside the business payload so two protocols cannot collide
 * even when their JSON happens to be identical.
 *
 * Unicode is intentionally preserved byte-for-byte (no NFC/NFKC folding).
 * Callers that own a human-text normalization policy must apply it before this
 * boundary and version that policy. Arrays remain ordered; Date is rejected;
 * finite JSON numbers and -0 normalization follow `canonicalize` above.
 */
export function semanticHashRef(
  domainInput: string,
  value: unknown,
  versionInput: number = SEMANTIC_HASH_VERSION,
): SemanticHashRef {
  const domain = semanticDomain(domainInput);
  const version = semanticVersion(versionInput);
  const preimage = semanticPreimage(domain, version, value);
  return `${SEMANTIC_HASH_SCHEME}:v${version}:${domain}:${sha256Hex(preimage)}`;
}

/** 预映射只此一处成形，`semanticHashRef` 与 `semanticSha256Hex` 因此不可能算出不同摘要。 */
function semanticPreimage(domain: string, version: number, value: unknown): string {
  return `COGNI-G\u0000SEMANTIC\u0000${domain}\u0000v${version}\u0000${canonicalJson(value)}`;
}

/**
 * 与 `semanticHashRef` 完全同一预映射，但只返回裸 64 位十六进制摘要。
 *
 * **这不是绕过语义引用的口子。** 只在承载位置本身不接受带前缀的字符串时使用：
 *   1. 列上有 `length(x)=64` / `NOT GLOB '*[^0-9a-f]*'` 约束；
 *   2. 摘要要拼进有固定形状的标识（如 `i7-<32hex>`）；
 *   3. 同一列已被别的模块按裸摘要写入与重算，改成引用串会让对方的重算校验恒不相等。
 * 其余场合一律存完整引用串——前缀里的域与版本是可读的自证信息，丢掉就退回"一串没人
 * 知道怎么算出来的十六进制"。
 *
 * 域分隔仍然生效：两个不同域即使载荷字节相同也不会撞出同一摘要。
 */
export function semanticSha256Hex(
  domainInput: string,
  value: unknown,
  versionInput: number = SEMANTIC_HASH_VERSION,
): string {
  const domain = semanticDomain(domainInput);
  const version = semanticVersion(versionInput);
  return sha256Hex(semanticPreimage(domain, version, value));
}

export function parseSemanticHashRef(value: unknown): { version: number; domain: string; sha256: string } | null {
  if (typeof value !== 'string') return null;
  const match = SEMANTIC_HASH_REF_PATTERN.exec(value.trim());
  if (!match) return null;
  const version = Number(match[1]);
  if (!Number.isSafeInteger(version) || version < 1 || version > 9999) return null;
  return { version, domain: match[2], sha256: match[3] };
}

/**
 * Compatibility verifier for an append-only migration.
 *
 * Legacy acceptance is opt-in and only accepts the historical canonical
 * content digest (raw 64 hex or `sha256:<hex>`). A legacy match returns
 * `BACKFILL_CURRENT`: persist `current` alongside the old receipt or create a
 * superseding row. It must never be used to overwrite the historical digest.
 */
export function verifySemanticHash(
  domain: string,
  value: unknown,
  expectedInput: string,
  options: { version?: number; allowLegacy?: boolean } = {},
): SemanticHashVerification {
  const version = options.version ?? SEMANTIC_HASH_VERSION;
  const current = semanticHashRef(domain, value, version);
  const expected = String(expectedInput || '').trim().toLowerCase();
  if (expected === current) {
    return { ok: true, matched: 'current', current, legacy: null, action: 'NONE' };
  }
  if (options.allowLegacy === true) {
    const legacy = contentHashRef(value);
    if (expected === legacy || expected === legacy.slice(7)) {
      return { ok: true, matched: 'legacy', current, legacy, action: 'BACKFILL_CURRENT' };
    }
    return { ok: false, matched: null, current, legacy, action: 'REJECT' };
  }
  return { ok: false, matched: null, current, legacy: null, action: 'REJECT' };
}

// ─────────────────────────────────────────────────────────────────────────────
// Python 镜像安全子集
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 校验该载荷落在「JS `JSON.stringify(sortKeysDeep(x))` 与 Python
 * `json.dumps(x, sort_keys=True, separators=(',',':'), ensure_ascii=False)` 字节相同」的子集内。
 *
 * 三条**实际存在**的分歧（不是理论风险，改任一条都会让两端哈希不等）：
 *
 * 1. **指数记法的指数位数**。JS `1e-7` → `"1e-7"`，Python → `"1e-07"`；
 *    JS `1e21` → `"1e+21"`，Python 同为 `"1e+21"`。故只允许十进制常规区间的数值：
 *    `|x| = 0` 或 `1e-6 ≤ |x| < 1e21`。
 * 2. **键排序的码位 vs 码元**。JS 的默认 `sort()` 比较 UTF-16 码元，Python `sorted()`
 *    比较 Unicode 码位。对 BMP 内字符两者一致；一旦出现星芒面字符（U+10000 以上），
 *    其代理对首元 `0xD800-0xDBFF` 会排在 `0xE000-0xFFFF` 的 BMP 字符**之前**，
 *    而 Python 会把它排在**之后**。故键与字符串一律限制在 BMP 内。
 * 3. **孤立代理**。ES2019 起 `JSON.stringify` 会把孤立代理转义为 `\udXXX`，
 *    Python 的 `ensure_ascii=False` 则直接输出该码位。故禁止孤立代理。
 *
 * 只有需要跨语言比对哈希的载荷才调用本函数；纯 TS 内部的哈希不受这些限制。
 */
export function assertPythonMirrorSafe(value: unknown, path = ''): void {
  const normalized = canonicalize(value, path);
  walkMirrorSafe(normalized, path);
}

function walkMirrorSafe(value: unknown, path: string): void {
  if (value === null || typeof value === 'boolean') return;
  if (typeof value === 'number') {
    const abs = Math.abs(value);
    if (abs !== 0 && (abs < 1e-6 || abs >= 1e21)) {
      throw new CanonicalHashError(
        CANONICAL_HASH_CODES.PYTHON_MIRROR_UNSAFE, path,
        `数值 ${value} 会被 JS 与 Python 序列化成不同的指数记法，跨语言哈希不可比`,
      );
    }
    return;
  }
  if (typeof value === 'string') { assertBmpOnly(value, path); return; }
  if (Array.isArray(value)) {
    value.forEach((item, i) => walkMirrorSafe(item, `${path}[${i}]`));
    return;
  }
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    assertBmpOnly(key, path ? `${path}.${key}` : key);
    walkMirrorSafe(child, path ? `${path}.${key}` : key);
  }
}

function assertBmpOnly(text: string, path: string): void {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdfff) {
      throw new CanonicalHashError(
        CANONICAL_HASH_CODES.PYTHON_MIRROR_UNSAFE, path,
        '含星芒面字符或孤立代理：JS 按 UTF-16 码元排序/转义，Python 按码位，两端字节不等',
      );
    }
  }
}
