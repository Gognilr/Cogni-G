/**
 * D1p · M4 时序降采样（min / max / first / last）
 *
 * 此模块故意不依赖图表库：渲染层只消费返回的点。每个像素桶保留四类视觉极值，
 * 以固定上界控制传给前端的数据量，同时避免 LTTB 一类单点采样遗漏尖峰。
 */

export interface TimeSeriesPoint {
  /** ISO 时间或 Unix epoch 毫秒；输出会原样保留。 */
  timestamp: string | number;
  value: number;
}

interface IndexedPoint {
  point: TimeSeriesPoint;
  time: number;
  index: number;
}

function parseTime(timestamp: string | number): number {
  const parsed = typeof timestamp === 'number' ? timestamp : new Date(timestamp).getTime();
  if (!Number.isFinite(parsed)) throw new Error(`时序时间戳不可解析: ${String(timestamp)}`);
  return parsed;
}

/**
 * 按像素列执行 M4 降采样。
 *
 * 输入必须按时间非递减排列；拒绝暗中排序，避免调用方误把乱序导入数据画成正常趋势。
 * 点数不超过 `4 × pixelWidth` 时保持原样，避免对小数据集无谓改写。
 */
export function downsampleM4(points: readonly TimeSeriesPoint[], pixelWidth: number): TimeSeriesPoint[] {
  const width = Math.floor(pixelWidth);
  if (!Number.isFinite(width) || width < 1) throw new Error('pixelWidth 必须是不小于 1 的有限整数');
  if (points.length === 0) return [];

  const indexed: IndexedPoint[] = points.map((point, index) => {
    if (!Number.isFinite(point.value)) throw new Error(`时序数值必须为有限数值（索引 ${index}）`);
    return { point, time: parseTime(point.timestamp), index };
  });
  for (let i = 1; i < indexed.length; i++) {
    if (indexed[i].time < indexed[i - 1].time) {
      throw new Error(`时序点必须按时间非递减排列（索引 ${i - 1} 与 ${i}）`);
    }
  }
  if (indexed.length <= width * 4) return points.slice();

  const firstTime = indexed[0].time;
  const lastTime = indexed[indexed.length - 1].time;
  const span = lastTime - firstTime;
  const buckets: IndexedPoint[][] = Array.from({ length: width }, () => []);

  for (const item of indexed) {
    const bucket = span === 0
      ? 0
      : Math.min(width - 1, Math.floor(((item.time - firstTime) / span) * width));
    buckets[bucket].push(item);
  }

  const selected: IndexedPoint[] = [];
  for (const bucket of buckets) {
    if (bucket.length === 0) continue;
    let min = bucket[0];
    let max = bucket[0];
    for (const item of bucket) {
      if (item.point.value < min.point.value) min = item;
      if (item.point.value > max.point.value) max = item;
    }
    // 先按原序去重，确保同一个点既是首点又是极值时不会重复画出。
    const unique = new Map<number, IndexedPoint>();
    for (const item of [bucket[0], min, max, bucket[bucket.length - 1]]) unique.set(item.index, item);
    selected.push(...[...unique.values()].sort((a, b) => a.index - b.index));
  }
  return selected.map(item => item.point);
}
