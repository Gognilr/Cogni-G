/**
 * V6.0 A3s：稳态检测算法内核（跃迁书 §A3）
 *
 * 两件纯函数算法，供 `historian-import-service.detectSteadyWindows` 调用（本文件不碰 DB、
 * 不做 IPC，便于单测与 Wave 4 Mondrian 分组复用）：
 *
 *  1. **Cao–Rhinehart R 统计量**（免调参稳态判据）
 *     文献：Cao, S. & Rhinehart, R.R. (1995) "An efficient method for on-line identification
 *     of steady state", Journal of Process Control 5(6): 363–374；综述与临界值讨论见
 *     Rhinehart, R.R. (2013) "Automated steady and transient state identification in noisy
 *     processes", American Control Conference。
 *     核心：用两种方式估计同一个过程方差 σ²，取比值 R。稳态时两者估同一量 → R ≈ 1；
 *     出现漂移/台阶时"偏离滤波均值的均方差"被趋势撑大、"逐点差分均方差"不受趋势影响
 *     （差分把常斜率变成常数偏置，量级远小于累积偏差）→ R ≫ 1。
 *     **比值是无量纲的**，因此对量纲、量程、单位换算完全不敏感——这正是替换掉旧
 *     「slope/std × MAD 双人工容差」的理由（旧口径不同量纲字段共用一套容差不合理）。
 *
 *  2. **PELT 变点检测**（工况自动分段）
 *     文献：Killick, R., Fearnhead, P. & Eckley, I.A. (2012) "Optimal detection of
 *     changepoints with a linear computational cost", JASA 107(500): 1590–1598。
 *     均值变点 + L2 代价 + 剪枝，惩罚项由数据自估（BIC/SIC 口径），同样免调参。
 *     产物 = operating regimes（工况段），供 V6.0 Wave 4 Mondrian 分组 conformal 校准
 *     与模型资格门的"工况覆盖"证据使用。
 *
 * 设计取舍（关键，勿随手改）：
 * - R 统计量是**逐点在线判据**，直接拿"窗内最大 R ≤ 临界值"做窗判定是错的：临界值本身
 *   按单点 5% 假报率标定，窗内几十点必然出现越界点 → 全判非稳。故窗级判定取**中位数
 *   表决**（窗内过半采样时刻在线判稳），既是稳健统计量又不引入新阈值。
 * - 中位数表决对"窗中间一次台阶突变"可能宽容（越界点不足半窗），因此窗级判据额外与
 *   PELT 变点求交：**窗内含变点 → 非稳**。两件算法在此闭合，不是各自为战（本文件下方
 *   合成信号实测：一次 10σ 台阶的 R 中位数仅 1.08，靠 PELT 兜住）。
 * - R 的临界值按**独立同分布噪声**标定；工业时序普遍过采样（自相关），会把稳态数据的 R
 *   整体抬高（实测 AR(1) ρ=0.8 的 R 中位数 2.43 > 临界值 2.0 → 平稳数据被误判非稳，
 *   现场表现为"一个候选窗都出不来"）。故本实现对判据做**自相关归一化**：R* = R / E[R|ρ̂]，
 *   其中 E[R|ρ̂] 由解析式给出（见 expectedRStationary），ρ̂ 用**抗趋势**估计（见
 *   estimateLag1Rho），保证漂移不会被误认成"高自相关"而放宽判据。归一化量仍无量纲、
 *   仍无用户可调参数。
 * - R 滤波器**逐窗独立初始化**，不跨窗沿用状态：指数滤波的记忆长度为 1/λ，一次量级远高于
 *   噪声底的暂态（如 100→300 的爬坡）会让 R 在其后近百点维持高位，导致爬坡之后真实的稳态
 *   段永远出不来（实测：连续状态下第二个平稳段 R 中位数恒在 51）。逐窗初始化用窗自身前若干
 *   点做中性初始化（初始 R = 1），既保留判据本身，又避免跨窗污染。
 */

// ── Cao–Rhinehart R 统计量 ───────────────────────────────────────────────────

/**
 * 滤波因子与临界值默认值（全部为**无量纲**常数，使用者不需要、也不应该传参——A3s 的
 * "免调参"指的就是这里：用户侧不再有 slopeTol/stdTol 这类需要按字段量纲拍脑袋的容差）。
 *
 * - λ1 = 0.2：均值滤波因子。Cao & Rhinehart (1995) 推荐区间 0.05–0.2，取上界使滤波均值
 *   跟得上工况切换（跟不上会把台阶后的整段误判为长尾非稳）。
 * - λ2 = λ3 = 0.1：两个方差滤波因子。文献推荐 0.05–0.1；取 0.1 使有效记忆长度 ≈ 1/λ = 10
 *   个采样点，与本系统 2h 窗 / 5min 采样（约 24 点/窗）匹配，保证窗内 R 有独立信息量。
 * - R_CRITICAL = 2.0：λ1=0.2、λ2=λ3=0.1 时 95% 置信水平的临界值。Cao & Rhinehart 用蒙特卡洛
 *   给出临界值表，随 λ 变化落在 ~1.6–2.5 区间；本组 λ 取 2.0（表内该行的常引用值）。
 *   注意这是**判据内部常数**（等价于显著性水平），不是用户可调容差。
 */
export const CR_LAMBDA1 = 0.2;
export const CR_LAMBDA2 = 0.1;
export const CR_LAMBDA3 = 0.1;
export const CR_R_CRITICAL = 2.0;
/** 滤波器预热点数：预热期内的 R 不参与判定（初值虽按数据中性初始化，仍给一段收敛期）。 */
export const CR_WARMUP = 10;
export const MIN_STEADY_SERIES_POINTS = 8;
/** 方法标识（写入 stats_json.__meta.method，供前端/下游区分新旧口径）。 */
export const STEADY_METHOD_ID = 'cao-rhinehart-R';
export const SEGMENT_METHOD_ID = 'pelt';
/** 旧记录（stats_json 无 __meta）的口径标识——向后兼容读取时回填，不代表数据有错。 */
export const LEGACY_METHOD_ID = 'legacy-mad-slope';

export interface RStatSeries {
  /** 逐点 R（长度同输入；预热点为 NaN） */
  r: number[];
  /** 预热点数（前 warmup 个点的 R 不可用） */
  warmup: number;
  /** 退化序列（全常值/近似全常值）：δ²、ν² 同时为 0，R 无定义 → 按稳态处理 */
  degenerate: boolean;
}

/**
 * 逐点计算 Cao–Rhinehart R 统计量（单遍在线形式，O(n) 时间 O(1) 状态）。
 *
 * 三个指数滤波（下标 i 为当前点，i−1 为上一点）：
 *   1) 滤波均值        X_f,i  = λ1·x_i + (1−λ1)·X_f,i−1
 *   2) 偏差均方（ν²）  ν²_f,i = λ2·(x_i − X_f,i−1)² + (1−λ2)·ν²_f,i−1
 *      —— 注意用的是**上一时刻**的滤波均值，否则 x_i 自己参与了自己的均值，估计有偏。
 *      E[(x_i − X_f,i−1)²] = σ²·2/(2−λ1)（白噪声下），故 σ̂²⁽¹⁾ = ((2−λ1)/2)·ν²_f。
 *   3) 差分均方（δ²）  δ²_f,i = λ3·(x_i − x_i−1)² + (1−λ3)·δ²_f,i−1
 *      E[(x_i − x_i−1)²] = 2σ²，故 σ̂²⁽²⁾ = δ²_f/2。差分对常斜率不敏感 → 趋势不进这个估计。
 *
 *   R_i = σ̂²⁽¹⁾/σ̂²⁽²⁾ = (2−λ1)·ν²_f,i / δ²_f,i     （稳态白噪声下 E[R] ≈ 1）
 *
 * 初值：用前 min(n, warmup) 点的差分均方做中性初始化（令初始 R = 1），避免"从 0 起步"
 * 的前若干点出现 0/0 或人为的 1.8 常值假象；这些点仍计入 warmup 不参与判定。
 */
export function caoRhinehartRSeries(
  values: number[],
  opts?: { lambda1?: number; lambda2?: number; lambda3?: number; warmup?: number },
): RStatSeries {
  const l1 = opts?.lambda1 ?? CR_LAMBDA1;
  const l2 = opts?.lambda2 ?? CR_LAMBDA2;
  const l3 = opts?.lambda3 ?? CR_LAMBDA3;
  const n = values.length;
  const warmup = Math.min(Math.max(2, opts?.warmup ?? CR_WARMUP), Math.max(2, n));
  const r = new Array<number>(n).fill(NaN);
  if (n < 3) return { r, warmup: n, degenerate: true };

  // 中性初始化：δ²₀ = 前 m 点的差分均方；ν²₀ 取使 R₀ = 1 的值。
  const m = Math.min(n, warmup);
  let sumDiffSq = 0;
  for (let i = 1; i < m; i++) { const d = values[i] - values[i - 1]; sumDiffSq += d * d; }
  let delta2 = m > 1 ? sumDiffSq / (m - 1) : 0;
  let nu2 = delta2 / (2 - l1);   // (2−λ1)·ν² / δ² = 1
  let xf = values[0];

  // 尺度参考：用于判定"δ² 是否为数值意义上的 0"（恒值/量化分辨率极粗的信号）。
  // ⚠ δ²/ν² 的量纲是**值的平方**，故阈值必须用 absMax² 而非 absMax 定标。曾用
  //   `max(absMax,1)·1e-12`（线性尺度）：对小量级字段（如 ppm 级 1e-6 的痕量组分，噪声
  //   1e-8 → δ²≈1e-16 < 1e-12）会把正常噪声误判成"恒值退化" → 该字段任何窗恒判稳，
  //   等于判据对小量级字段整体失效。改用平方相对阈值后，判定与量纲/量程严格无关
  //   （与 R 本身的无量纲性一致）：恒值序列的浮点差分恒为精确 0，仍照常识别。
  let absMax = 0;
  for (let i = 0; i < n; i++) { const a = Math.abs(values[i]); if (a > absMax) absMax = a; }
  const scale = absMax > 0 ? absMax : 1;
  const zeroEps = scale * scale * 1e-24;
  let anyNonDegenerate = false;

  for (let i = 1; i < n; i++) {
    const dev = values[i] - xf;               // 与**上一时刻**滤波均值的偏差
    nu2 = l2 * dev * dev + (1 - l2) * nu2;
    const dd = values[i] - values[i - 1];
    delta2 = l3 * dd * dd + (1 - l3) * delta2;
    xf = l1 * values[i] + (1 - l1) * xf;      // 均值滤波在使用之后再更新
    if (delta2 <= zeroEps) {
      // 差分均方为 0：序列在该段完全恒值。ν² 同步趋 0 → R 为 0/0，按稳态（R=1）处理。
      // 恒值本身是"卡死仪表"的特征，但那是数据质量门（H1 flatline 探测器）的职责，
      // 稳态判据这里不越权改判为非稳（否则卡死信号会被当成剧烈波动，语义颠倒）。
      r[i] = nu2 <= zeroEps ? 1 : Number.POSITIVE_INFINITY;
    } else {
      r[i] = (2 - l1) * nu2 / delta2;
      anyNonDegenerate = true;
    }
  }
  for (let i = 0; i < Math.min(warmup, n); i++) r[i] = NaN;
  return { r, warmup: Math.min(warmup, n), degenerate: !anyNonDegenerate };
}

/**
 * **抗趋势**的 lag-1 自相关估计。
 *
 * 直接对原序列求 ρ̂ 会被线性趋势顶到 ≈1（漂移段看起来"高度自相关"），若拿它去放宽判据，
 * 漂移就永远判不出来——这是本修正最容易踩的坑。改用逐点差分：线性趋势在差分里只是一个
 * 常数偏置，去均值即消失。由 AR(1) 关系 ρ₁(Δx) = (ρ−1)/2 反解：
 *
 *     ρ̂ = 1 + 2·ρ̂₁(Δx − mean)
 *
 * 校验：白噪声 ρ̂₁(Δ) = −0.5 → ρ̂ = 0 ✓；白噪声 + 线性漂移同样 → ρ̂ = 0 ✓（趋势不放宽判据）；
 * AR(1) ρ=0.8 → ρ̂₁(Δ) = −0.1 → ρ̂ = 0.8 ✓。
 * 夹取到 [0, 0.95]：ρ̂ > 1（强周期/振荡结构，差分本身正相关）时按 0.95 保守封顶，
 * ρ̂ < 0（负相关，如量化抖动）不放宽判据。
 *
 * ⚠ 已知精度边界（勿当 bug"修"）：`ρ̂ = 1 + 2ρ̂₁(Δ)` 把样本自相关的抽样误差**放大一倍**，
 * SE(ρ̂) ≈ 2/√n（n=300 约 ±0.12，n=24 约 ±0.4）。误差方向是**单侧安全**的：ρ̂ 偏高只会
 * 抬高归一化基准 E[R|ρ̂]、把判据变松（宁可漏判非稳，不误判稳态数据为非稳——现场"一个候选
 * 窗都出不来"的代价远高于多出几个候选窗，且候选窗后面还有 PELT 变点门与人工确认两道关）；
 * 线性漂移在差分中成为常数，台阶形成的离群差分以 MAD 筛出。实测（合成信号，
 * SA3S 段有断言）：24 点白噪声窗 200 次全判稳、0 误报，同长度 0.5σ/点漂移窗全判非稳。
 */
export function estimateLag1Rho(values: number[]): number {
  const n = values.length;
  if (n < 4) return 0;
  const d: number[] = [];
  for (let i = 1; i < n; i++) d.push(values[i] - values[i - 1]);
  const median = medianOf(d);
  const mad = medianOf(d.map(diff => Math.abs(diff - median)));
  if (!(mad > 0)) return 0;
  const limit = 4.5 * 1.4826 * mad;
  const retained = d.map(diff => Math.abs(diff - median) <= limit ? diff : null);
  let total = 0;
  let count = 0;
  for (const diff of retained) {
    if (diff === null) continue;
    total += diff;
    count++;
  }
  if (count < 3) return 0;
  const mean = total / count;
  let num = 0, den = 0;
  let previous: number | null = null;
  for (const diff of retained) {
    if (diff === null) { previous = null; continue; }
    const c = diff - mean;
    den += c * c;
    if (previous !== null) num += c * previous;
    previous = c;
  }
  if (!(den > 0)) return 0;
  const rhoDiff = num / den;
  const rho = 1 + 2 * rhoDiff;
  return Math.min(0.95, Math.max(0, rho));
}

/**
 * 平稳（但可能自相关）序列下 R 的期望值 E[R|ρ]，用作判据的归一化基准。
 *
 * 推导（x 为平稳序列，方差 σ²，lag-k 自相关 ρ^k；a = 1−λ1）：
 *   E[δ²] = E[(xᵢ−xᵢ₋₁)²] = 2σ²(1−ρ)
 *   Var(X_f) = λ1²σ²·ΣΣ a^{j+k−2}ρ^{|j−k|} = λ1σ²(1+aρ) / [(2−λ1)(1−aρ)]
 *   E[xᵢ·X_f,ᵢ₋₁] = λ1σ²ρ/(1−aρ)
 *   E[ν²] = σ²·[ 1 + λ1(1+aρ)/((2−λ1)(1−aρ)) − 2λ1ρ/(1−aρ) ]
 *   E[R]  = (2−λ1)·E[ν²]/E[δ²]
 * ρ=0 时化简为 1（与白噪声下 E[R]≈1 的文献结论一致，可作自检）。
 * 下限取 1：ρ≤0 时不允许把判据放宽到比独立同分布还松。
 */
export function expectedRStationary(rho: number, lambda1 = CR_LAMBDA1): number {
  const r = Math.min(0.95, Math.max(0, rho));
  if (r <= 0) return 1;
  const a = 1 - lambda1;
  const den = 1 - a * r;
  if (!(den > 0)) return 1;
  const bracket = 1 + (lambda1 * (1 + a * r)) / ((2 - lambda1) * den) - (2 * lambda1 * r) / den;
  const e = ((2 - lambda1) * bracket) / (2 * (1 - r));
  return Number.isFinite(e) && e > 1 ? e : 1;
}

export interface SteadyVerdict {
  steady: boolean;
  /** 窗内可用 R 的中位数（原始统计量） */
  r_median: number | null;
  r_max: number | null;
  /** 自相关归一化后的判定量 R* = R_median / E[R|ρ̂]（与临界值直接比较） */
  r_norm: number | null;
  /** 抗趋势 lag-1 自相关估计 */
  rho: number;
  /** 窗内 R* ≤ 临界值的点占比 */
  steady_ratio: number;
  /** 参与判定的点数（已剔除预热点） */
  n_used: number;
  degenerate: boolean;
}

/**
 * 由逐点 R 给出**窗级**稳态判定：中位数表决（≥ 50% 采样时刻在线判稳 ⟺ 中位数 ≤ R_crit）。
 * 见文件头「设计取舍」第一条：不用 max（临界值按单点假报率标定，窗内几十点必有越界），
 * 也不引入新的比例阈值。expectedR 为自相关归一化基准（见 expectedRStationary）。
 */
export function verdictFromR(rSlice: number[], rCritical = CR_R_CRITICAL, expectedR = 1, rho = 0): SteadyVerdict {
  const usable = rSlice.filter(v => Number.isFinite(v));
  const infCount = rSlice.filter(v => v === Number.POSITIVE_INFINITY).length;
  if (usable.length === 0) {
    // 没有可用统计量就是“判不了”，必须 fail-closed，不能编码为稳态。
    return { steady: false, r_median: null, r_max: null, r_norm: null, rho, steady_ratio: 0, n_used: 0, degenerate: infCount === 0 };
  }
  const base = expectedR > 0 ? expectedR : 1;
  const sorted = [...usable].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const rMedian = sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
  const rMax = sorted[sorted.length - 1];
  const rNorm = rMedian / base;
  const okCount = usable.filter(v => v / base <= rCritical).length;
  return {
    steady: rNorm <= rCritical,
    r_median: rMedian,
    r_max: infCount > 0 ? Number.POSITIVE_INFINITY : rMax,
    r_norm: rNorm,
    rho,
    steady_ratio: okCount / usable.length,
    n_used: usable.length,
    degenerate: false,
  };
}

/**
 * R 中位数可能掩盖单次跃迁，PELT 又不能在离端点不足 5 点处切段。
 * 只否决已有的稳态候选，不生成变点。左右至少各 3 个观测，避免把单个尖峰当作平台。
 * 同时要求：均值差至少为段内合并标准差的 3 倍，切口同向跳跃至少达均值差的 1/3，
 * 且分段带来的平方和下降足够大（至少 5 个标准误；长窗按扫描次数提高门槛）。
 * 这是保守筛查，不把重叠切口或相关读数当独立检验。中心化再缩放，避免大基数
 * 小波动时直接做原值平方差；线性扫描，常数额外空间，不按窗长硬切换。
 */
export function hasSeparatedLevels(values: number[]): boolean {
  const n = values.length;
  const origin = values[0];
  let span = 0;
  for (const x of values) span = Math.max(span, Math.abs(x - origin));
  if (span === 0) return false;
  if (!Number.isFinite(span)) return true;
  let sum = 0, sumSquares = 0;
  for (const x of values) {
    const y = (x - origin) / span;
    sum += y;
    sumSquares += y * y;
  }
  const total = sumSquares - sum * sum / n;
  const scanPenalty = Math.max(25, 4 * Math.log(n));
  let leftSum = 0;
  for (let k = 1; k <= n - 3; k++) {
    leftSum += (values[k - 1] - origin) / span;
    if (k < 3) continue;
    const gap = (sum - leftSum) / (n - k) - leftSum / k;
    const jump = (values[k] - values[k - 1]) / span;
    if (separatedCut(n, k, total, gap, jump, scanPenalty)) return true;
  }
  return false;
}

function separatedCut(n: number, k: number, total: number, gap: number, jump: number, scanPenalty: number): boolean {
  if (gap === 0 || jump * Math.sign(gap) < Math.abs(gap) / 3) return false;
  const between = gap * gap * k * (n - k) / n;
  const pooled = Math.max(0, total - between) / (n - 2);
  return gap * gap >= 9 * pooled && between >= scanPenalty * pooled;
}

/** 密采样分页：首遍随分桶累积以首读数为原点的矩；跨度增加时将旧矩换到新尺度。
 * 只对拟通过的密集窗按原顺序流式复核同一双平台判据，不保存全部原值，不用桶均值证明原值。
 */
export class DenseLevelMoments {
  private n = 0;
  private origin = 0;
  private span = 0;
  private sum = 0;
  private squares = 0;

  add(value: number): void {
    if (this.n++ === 0) this.origin = value;
    const d = value - this.origin;
    if (Math.abs(d) > this.span) {
      const ratio = this.span / Math.abs(d);
      this.sum *= ratio;
      this.squares *= ratio * ratio;
      this.span = Math.abs(d);
    }
    const y = d === 0 ? 0 : d / this.span;
    this.sum += y;
    this.squares += y * y;
  }

  replay(expected: number) {
    const { n, origin, span, sum, squares } = this;
    const total = squares - sum * sum / n;
    const penalty = Math.max(25, 4 * Math.log(n));
    const seen = new DenseLevelMoments();
    let left = 0, previous = 0, separated = false;
    return {
      visit(value: number) {
        const k = seen.n;
        seen.add(value);
        if (!span || separated) return;
        if (k >= 3 && k <= n - 3) {
          const gap = (sum - left) / (n - k) - left / k;
          separated = separatedCut(n, k, total, gap, (value - previous) / span, penalty);
        }
        left += (value - origin) / span;
        previous = value;
      },
      verdict(): 'clear' | 'separated' | 'unknown' {
        if (n !== expected || !Number.isFinite(total) || !Number.isFinite(span) || seen.n !== n ||
            seen.origin !== origin || seen.span !== span || seen.sum !== sum || seen.squares !== squares) return 'unknown';
        return separated ? 'separated' : 'clear';
      },
    };
  }
}

/**
 * 窗级稳态判定单一入口：逐窗独立初始化 R 滤波 → 抗趋势 ρ̂ → 归一化中位数表决 → 双平台否决。
 * 调用方（detectSteadyWindows）对每个关键字段的每个滑窗调用一次。
 */
export function isSteadySeries(
  values: number[],
  opts?: { lambda1?: number; lambda2?: number; lambda3?: number; warmup?: number; rCritical?: number },
): SteadyVerdict {
  const n = values.length;
  if (n < MIN_STEADY_SERIES_POINTS || values.some(value => !Number.isFinite(value))) {
    return { steady: false, r_median: null, r_max: null, r_norm: null, rho: 0, steady_ratio: 0, n_used: 0, degenerate: false };
  }
  // 短窗按比例缩短预热（中性初始化下无需完整 1/λ 收敛期），保证窗内仍有可判定点
  const warmupOpt = opts?.warmup ?? Math.min(CR_WARMUP, Math.max(2, Math.floor(n / 3)));
  const { r, warmup, degenerate } = caoRhinehartRSeries(values, { ...opts, warmup: warmupOpt });
  const rho = estimateLag1Rho(values);
  if (degenerate) {
    // R 的相对零阈值可能把大基数的小台阶视为常数，仍按实际差值复查；真恒值不受影响。
    return { steady: !hasSeparatedLevels(values), r_median: 1, r_max: 1, r_norm: 1, rho, steady_ratio: 1, n_used: Math.max(0, n - warmup), degenerate: true };
  }
  const expected = expectedRStationary(rho, opts?.lambda1 ?? CR_LAMBDA1);
  const verdict = verdictFromR(r.slice(warmup), opts?.rCritical, expected, rho);
  // 逐点 R 的诊断值和通过比例仍反映原始表决，不用虚构的变点或比例解释否决。
  if (verdict.steady && hasSeparatedLevels(values)) verdict.steady = false;
  return verdict;
}

/** R 证据的固定分辨点数：采样再密，证据也只按这么多个等宽桶均值判定。 */
export const R_EVIDENCE_POINTS = 24;

/**
 * 与采样密度无关的 R 证据（Q-003）。
 *
 * R 只对「每点斜率 / 噪声」敏感：总漂移固定时采样越密每点斜率越小，48 点窗 8σ 总漂移
 * 仅靠 R 判稳 98%、120 点窗 12σ 判稳 100%，写进证据的 r_stat / r_steady 会把漂移窗显示成稳。
 * 窗点数超过 R_EVIDENCE_POINTS 时，先按等宽桶求均值降到固定点数再判，使灵敏度不再随
 * 密度变化（桶均值同时压低噪声，漂移相对噪声反而更清楚）。不超过时与 isSteadySeries 完全一致。
 */
export function isSteadySeriesDensityInvariant(values: number[]): SteadyVerdict {
  const n = values.length;
  if (n <= R_EVIDENCE_POINTS || values.some(value => !Number.isFinite(value))) return isSteadySeries(values);
  const buckets: number[] = [];
  for (let b = 0; b < R_EVIDENCE_POINTS; b++) {
    const start = Math.floor((b * n) / R_EVIDENCE_POINTS);
    const end = Math.floor(((b + 1) * n) / R_EVIDENCE_POINTS);
    let total = 0;
    for (let i = start; i < end; i++) total += values[i];
    buckets.push(total / (end - start));
  }
  return isSteadySeries(buckets);
}

// ── PELT 变点检测（工况分段） ────────────────────────────────────────────────

/**
 * 稳健噪声尺度：σ̂ = 1.4826 · MAD(逐点差分) / √2 / √(1−ρ̂)
 *
 * - 差分消趋势 + MAD 抗离群 → 台阶/漂移不会把噪声尺度顶大（changepoint 文献标准做法）。
 * - **自相关修正 1/√(1−ρ̂)**：差分法估的是 σ√(2(1−ρ))/√2，对正自相关序列会系统性低估边际
 *   标准差（ρ=0.8 时只有真值的 0.45 倍）→ 惩罚项偏小 5 倍 → 平稳数据被切成一地碎段。
 *   ρ̂ 用与 R 判据同一个抗趋势估计，保证两件算法口径一致。
 */
export function robustSigmaFromDiffs(values: number[], rho = estimateLag1Rho(values)): number {
  if (values.length < 3) return 0;
  const diffs: number[] = [];
  for (let i = 1; i < values.length; i++) diffs.push(values[i] - values[i - 1]);
  const med = medianOf(diffs);
  const mad = medianOf(diffs.map(d => Math.abs(d - med)));
  const sigmaDiff = (1.4826 * mad) / Math.SQRT2;
  return rho > 0 ? sigmaDiff / Math.sqrt(1 - rho) : sigmaDiff;
}

function medianOf(a: number[]): number {
  if (a.length === 0) return 0;
  const s = [...a].sort((x, y) => x - y);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 0 ? (s[mid - 1] + s[mid]) / 2 : s[mid];
}

/** PELT 最小段长（结构常数，与 MIN_WINDOW_POINTS 同量级；不是用户可调阈值） */
export const PELT_MIN_SEGMENT = 5;
const PELT_MAX_POINTS = 4096;

/**
 * 惩罚项安全系数（H8）：标准 BIC 惩罚 ×1.3。实测纯白噪声（n=30..720、σ=0.01..100）假变点率
 * 1%–9% → 0%–2.2%；≥2σ 台阶检出率不变（n≥60 均 ≥96%）。仅放宽对 1.5σ 以下微小台阶的灵敏度。
 * 收据：docs/V6.8/取证/运行产物/H8-20261009/。
 */
export const PELT_PENALTY_SCALE = 1.3;

/**
 * PELT（Killick et al. 2012）均值变点检测，L2 代价 + BIC 口径惩罚 + 剪枝。
 *
 * 代价：C(a,b) = Σx² − (Σx)²/(b−a)（段内按均值的残差平方和，用前缀和 O(1) 求值）。
 * 惩罚：β = PELT_PENALTY_SCALE·2·σ̂²·ln(n)·(1+ρ̂)/(1−ρ̂)（H8：BIC 基础上再乘 1.3 的安全系数；统一门复核：1.5 时 AR(0.8) 底噪 5σ 台阶检出降到 26/30，跌破 SA3S-4b 的 90% 检出门，1.3 时白噪声误报门 4/4 且检出 27/30）。
 *   - 2σ̂²·ln n **就是标准 BIC**，不是"加倍的保守值"（勿据此下调到 1 倍）：高斯已知方差下
 *     −2lnL = RSS/σ² + const，每增一个变点新增 2 个自由参数（新段均值 + 变点位置），
 *     BIC 罚 = 2·ln n（−2lnL 尺度）→ 折回本函数用的 RSS 尺度即 2σ̂²·ln n。
 *   - **(1+ρ̂)/(1−ρ̂) 是有效样本量修正**：BIC 罚假设样本独立；自相关序列的段均值方差为
 *     σ²/n_eff（n_eff = n(1−ρ)/(1+ρ)），局部均值自己会游走，不修正则平稳 AR(1) 数据被切成
 *     一地碎段（实测 ρ=0.8、n=300 的平稳序列出 11 个假变点 → 每个窗都含变点 → 一个候选窗
 *     都出不来）。修正后同一序列 0 个变点，而叠加真实漂移/台阶时仍能检出。
 *   σ̂ 与 ρ̂ 均由数据自估 → 惩罚随数据尺度与相关结构自适应，**调用方无需传阈值**。
 * 剪枝：L2 代价满足 C(a,b)+C(b,c) ≤ C(a,c)，K = 0，故当
 *   F(τ) + C(τ,t) ≥ F(t) 时 τ 可永久剔除候选集。
 *
 * @returns 变点索引（升序，每个值 = **新段的起始下标**，不含 0 与 n）
 */
export function peltChangePoints(
  values: number[],
  opts?: { minSegment?: number; penalty?: number; sigma?: number },
): number[] {
  const n = values.length;
  const minSeg = Math.max(2, opts?.minSegment ?? PELT_MIN_SEGMENT);
  if (n < 2 * minSeg) return [];
  // 长列按等采样长度求每桶均值。短窗继续使用全部原读数。
  // 工况分界返回桶的原始起点，定位误差受桶宽限制。
  if (n > PELT_MAX_POINTS && opts?.sigma === undefined && opts?.penalty === undefined) {
    const width = Math.ceil(n / PELT_MAX_POINTS);
    const means: number[] = [];
    for (let start = 0; start < n; start += width) {
      const center = values[start];
      const end = Math.min(start + width, n);
      let total = 0;
      for (let i = start; i < end; i++) total += values[i] - center;
      means.push(center + total / (end - start));
    }
    return peltChangePoints(means, { minSegment: Math.max(2, Math.ceil(minSeg / width)) }).map(index => index * width);
  }
  const origin = medianOf(values);

  // 数值噪声地板：σ̂ 必须显著大于信号量级的浮点舍入残差，否则惩罚项 β ∝ σ̂² 会塌到 0，
  // PELT 退化为"每 minSeg 切一刀"。⚠ 这不是理论问题而是踩过的实测坑：恒值序列
  // （flatline 卡死仪表）求整体方差时，Σ 的浮点残差给出 var≈1e-25 → σ̂≈3e-13 → 一条
  // 120 点常值序列被切出 13 个假工况段，regime_total 被污染，且每个窗都"含变点"→ 全判非稳，
  // 语义正好与"卡死=纹丝不动"相反。从中心化后的尺度估计噪声地板，并包括原量级的浮点舍入误差。
  const absMaxV = values.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  const span = values.reduce((m, v) => Math.max(m, Math.abs(v - origin)), 0);
  const sigmaFloor = Math.max(span * 1e-12, absMaxV * Number.EPSILON * 2);

  const rho = estimateLag1Rho(values);
  let sigma = opts?.sigma ?? robustSigmaFromDiffs(values, rho);
  if (!(sigma > sigmaFloor)) {
    // 恒值/量化极粗信号：差分 MAD = 0。退回到整体标准差；仍在噪声地板下 → 无变点可言。
    const mean = values.reduce((sum, value) => sum + (value - origin), 0) / n;
    const varAll = values.reduce((sum, value) => sum + (value - origin - mean) ** 2, 0) / n;
    sigma = Math.sqrt(varAll);
    if (!(sigma > sigmaFloor)) return [];
  }
  const effFactor = (1 + rho) / (1 - rho); // 有效样本量修正（ρ̂ 已夹取到 ≤0.95 → 因子 ≤ 39）
  const penalty = opts?.penalty ?? PELT_PENALTY_SCALE * 2 * sigma * sigma * Math.log(n) * effFactor;

  // 前缀和（含平方），段代价 O(1)
  const s1 = new Float64Array(n + 1);
  const s2 = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    const centered = values[i] - origin;
    s1[i + 1] = s1[i] + centered;
    s2[i + 1] = s2[i] + centered * centered;
  }
  const cost = (a: number, b: number): number => {
    const len = b - a;
    if (len <= 0) return 0;
    const sum = s1[b] - s1[a];
    return Math.max(0, (s2[b] - s2[a]) - (sum * sum) / len);
  };

  const F = new Float64Array(n + 1).fill(Number.POSITIVE_INFINITY);
  F[0] = -penalty;
  const prev = new Int32Array(n + 1).fill(-1);
  let candidates: number[] = [0];

  for (let t = minSeg; t <= n; t++) {
    let best = Number.POSITIVE_INFINITY;
    let bestTau = -1;
    for (const tau of candidates) {
      if (t - tau < minSeg) continue;
      const v = F[tau] + cost(tau, t) + penalty;
      if (v < best) { best = v; bestTau = tau; }
    }
    if (bestTau < 0) continue;
    F[t] = best;
    prev[t] = bestTau;
    // 剪枝（K = 0）
    const kept: number[] = [];
    for (const tau of candidates) {
      if (t - tau < minSeg) { kept.push(tau); continue; }
      if (F[tau] + cost(tau, t) <= F[t]) kept.push(tau);
    }
    kept.push(t); // t 成为后续时刻的新候选变点
    candidates = kept;
  }

  // 回溯
  const cps: number[] = [];
  let t = n;
  while (t > 0 && prev[t] >= 0) {
    const p = prev[t];
    if (p > 0) cps.push(p);
    t = p;
    if (cps.length > n) break; // 防御：不可能发生的环
  }
  return cps.sort((a, b) => a - b);
}

export function steadyChangeTimesByField(series: ReadonlyMap<string, { tMs: number; v: number }[]>): Map<string, number[]> {
  const byField = new Map<string, number[]>();
  for (const [field, points] of series) {
    const changes = peltChangePoints(points.map(point => point.v));
    byField.set(field, changes.map(index => points[index].tMs));
  }
  return byField;
}

// ── 多字段工况分段 ───────────────────────────────────────────────────────────

export interface OperatingRegime {
  /** 段序号，从 0 起（同一次分段内稳定；Wave 4 Mondrian 分组键） */
  index: number;
  start_ms: number;
  end_ms: number;
  /** 触发该段起点的字段（变点驱动者），首段为空 */
  drivers: string[];
}

/**
 * 多字段工况分段：逐字段跑 PELT → 变点时间戳合并到同一时间轴 → 邻近变点归并成一个边界。
 * 归并容差 = 该字段序列的中位采样间隔（结构量，不是用户阈值），避免同一次工况切换被不同
 * 字段的采样错位切成好几段。
 */
export function segmentOperatingRegimes(
  seriesByField: Map<string, { tMs: number; v: number }[]>,
  opts?: { minSegment?: number; changesByField?: ReadonlyMap<string, readonly number[]> },
): OperatingRegime[] {
  let tMin = Number.POSITIVE_INFINITY;
  let tMax = Number.NEGATIVE_INFINITY;
  const raw: { tMs: number; field: string }[] = [];
  let tolMs = 0;

  for (const [field, pts] of seriesByField) {
    if (pts.length === 0) continue;
    if (pts[0].tMs < tMin) tMin = pts[0].tMs;
    if (pts[pts.length - 1].tMs > tMax) tMax = pts[pts.length - 1].tMs;
    const gaps: number[] = [];
    for (let i = 1; i < pts.length; i++) gaps.push(pts[i].tMs - pts[i - 1].tMs);
    const medGap = medianOf(gaps);
    if (medGap > tolMs) tolMs = medGap;
    const changes = opts?.changesByField?.get(field)
      ?? peltChangePoints(pts.map(p => p.v), { minSegment: opts?.minSegment }).map(index => pts[index].tMs);
    for (const tMs of changes) raw.push({ tMs, field });
  }
  if (!isFinite(tMin) || !isFinite(tMax) || tMax <= tMin) return [];

  raw.sort((a, b) => a.tMs - b.tMs);
  const boundaries: { tMs: number; drivers: string[] }[] = [];
  for (const c of raw) {
    const last = boundaries[boundaries.length - 1];
    if (last && c.tMs - last.tMs <= tolMs) {
      if (!last.drivers.includes(c.field)) last.drivers.push(c.field);
    } else {
      boundaries.push({ tMs: c.tMs, drivers: [c.field] });
    }
  }

  const regimes: OperatingRegime[] = [];
  let startMs = tMin;
  let drivers: string[] = [];
  for (const b of boundaries) {
    if (b.tMs <= startMs || b.tMs >= tMax) continue;
    regimes.push({ index: regimes.length, start_ms: startMs, end_ms: b.tMs, drivers });
    startMs = b.tMs;
    drivers = b.drivers;
  }
  regimes.push({ index: regimes.length, start_ms: startMs, end_ms: tMax, drivers });
  return regimes;
}

/** 求时间点所属工况段序号；无分段结果时返回 null。 */
export function regimeIndexAt(regimes: OperatingRegime[], tMs: number): number | null {
  for (const r of regimes) {
    if (tMs >= r.start_ms && tMs <= r.end_ms) return r.index;
  }
  return null;
}

/**
 * A3s：稳态窗方法标识在 `stats_json` 中的保留键。
 *
 * 向后兼容纪律：老记录的 stats_json 里没有这个键，读取端一律按 legacy 口径
 * （`LEGACY_METHOD_ID`）解读，**不得当成异常或错误状态**——旧窗不是坏窗，
 * 只是用旧判据算的。键名以双下划线开头，与字段编码空间天然隔离
 * （field_code 命名空间前缀用的是 `pc__` 形式，不会以 `__` 打头）。
 */
export const STEADY_META_KEY = '__meta';

/** A3s：写进 `stats_json[STEADY_META_KEY]` 的方法学元数据（与逐字段统计并列存放）。 */
export interface SteadyWindowMeta {
  /** 判稳方法标识，当前为 `cao-rhinehart-R`；缺席=legacy */
  method: string;
  /** 工况分段方法标识，当前为 `pelt` */
  segmentation: string;
  /** 本次判定所用 R 临界值 */
  r_critical: number;
  /** 三个指数滤波常数 [λ1, λ2, λ3] */
  lambda: [number, number, number];
  /** 本窗所属工况段序号（PELT 分段结果；null=未落在任何段内） */
  regime_index: number | null;
  /** 本批次工况段总数（供 Wave 4 Mondrian 分组取用） */
  regime_total: number;
  /** 判窗窗长（小时） */
  window_hours: number;
  detected_at: string;
  /** V6.2 I4：稳态/事件/多速率/标签时滞对齐契约元数据。 */
  i4_contract?: string;
  alignment_status?: 'READY' | 'DEGRADED' | 'BLOCKED';
  alignment_policy_sha256?: string;
  requirement_profile_id?: string | null;
  required_fields?: string[];
  missing_required_fields?: string[];
  event_ids?: number[];
  event_blockers?: Array<{ event_id: number; event_type: string; severity: string; started_at: string; ended_at: string | null }>;
  sampling_periods_s?: Record<string, number | null>;
  lag_policy_sha256?: string | null;
  feature_schema_hash?: string;
  alignment_reason_codes?: string[];
  alignment_reason_detail?: string[];
}
