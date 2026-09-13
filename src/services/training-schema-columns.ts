/**
 * V6.7 J29 · 训练样本列 → 特征/标签角色的**唯一判定入口**。
 *
 * 背景（首客真机）：G0 行业包平台化时删掉了 Python 侧"没配 Schema 就按针状焦硬编码列猜"
 * 的回退——这一步是对的，不能让别的装置误用针状焦字段。但删掉之后，只有
 * 「从归档任务训练」那条路补上了 `setSchema`；**数据接入的两条入池路径**
 * （稳态窗确认、化验时滞配对）一条都没补。于是 1351 条配对样本入池后训练直接失败：
 *   「未配置 Schema（特征/标签列）。请先在「ML 服务监控 → 指标角色配置」中选择…」
 * 而客户点的是数据接入里的「提交配对入池」，那一路从头到尾没提过还要先去别的页面配 Schema。
 *
 * 角色判定不靠猜，只有一个依据：**字段字典的 `field_category`**——
 * 产品 / 中间产物质量是预测目标（标签），其余入选字段是输入特征。
 * 这与 `pairLabelsWithFeatures` 挑标签用的是同一条判据，两处不会分家。
 */
import type Database from 'better-sqlite3';
import { classifyWindowFeatureKey } from '../shared/ml/window-feature-schema';

export interface TrainingSchemaColumns {
  featureCols: string[];
  labelCols: string[];
  /** 无法归约到字典字段的键（血缘/治理元数据、幻影列），如实返回供排障，不进 schema。 */
  ignored: string[];
}

/**
 * 从一批训练样本的列名切出特征列与标签列。
 *
 * · 下划线开头的键是血缘/治理元数据（`_task_id`、`_source_lineage_ids`…），不是测点，一律忽略；
 * · 派生统计列（`<字段>__std` 等）按基字段归约，但**只有基字段本身**能当标签——
 *   标签的标准差不是预测目标；
 * · 字典里不存在的基字段直接忽略：宁可少一列，也不把幻影测点送进训练契约。
 */
export function splitTrainingSchemaColumns(
  db: Database.Database,
  sampleKeys: readonly string[],
): TrainingSchemaColumns {
  const keys = [...new Set(sampleKeys.filter(key => typeof key === 'string' && key && !key.startsWith('_')))].sort();
  const baseOf = new Map<string, string>();
  for (const key of keys) {
    const { field } = classifyWindowFeatureKey(key);
    if (field) baseOf.set(key, field);
  }
  const bases = [...new Set(baseOf.values())];
  if (bases.length === 0) return { featureCols: [], labelCols: [], ignored: [...keys] };

  const known = new Set((db.prepare(
    `SELECT field_code FROM field_dictionary WHERE field_code IN (${bases.map(() => '?').join(',')})`
  ).all(...bases) as Array<{ field_code: string }>).map(row => row.field_code));
  const labelBases = new Set((db.prepare(
    `SELECT field_code FROM field_dictionary
      WHERE field_category IN ('product','intermediate')
        AND field_code IN (${bases.map(() => '?').join(',')})`
  ).all(...bases) as Array<{ field_code: string }>).map(row => row.field_code));

  const featureCols: string[] = [];
  const labelCols: string[] = [];
  const ignored: string[] = [];
  for (const key of keys) {
    const base = baseOf.get(key);
    if (!base || !known.has(base)) { ignored.push(key); continue; }
    if (labelBases.has(base) && key === base) labelCols.push(key);
    else featureCols.push(key);
  }
  return { featureCols, labelCols, ignored };
}
