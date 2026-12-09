import type Database from 'better-sqlite3';
import { classifyWindowFeatureKey } from '../shared/ml/window-feature-schema';

export type TrainingDictionaryField = {
  field_code: string; field_category: string | null; monotonic_json: string | null;
};

export function loadTrainingDictionary(db: Database.Database, processCode: string): Map<string, TrainingDictionaryField> {
  const rows = db.prepare('SELECT field_code,field_category,monotonic_json FROM field_dictionary WHERE process_code=? OR process_code IS NULL')
    .all(processCode) as TrainingDictionaryField[];
  return new Map(rows.map(row => [row.field_code, row]));
}

export function trainingColumnRole(dict: Map<string, TrainingDictionaryField>, code: string): 'feature' | 'label' | null {
  if (!code || code.startsWith('_')) return null;
  const exact = dict.get(code);
  if (exact) return exact.field_category === 'product' ? 'label' : 'feature';
  const { field, entryId, suffix } = classifyWindowFeatureKey(code);
  if (!field) return entryId === 'unknown' ? null : 'feature';
  return suffix && dict.has(field) ? 'feature' : null;
}

/** 第一次按当前工艺字段字典归类；仅产品本身是标签，统计量及中间产物进特征。 */
export function splitTrainingSchemaColumns(db: Database.Database, processCode: string, keys: Iterable<string>) {
  const dict = loadTrainingDictionary(db, processCode);
  const featureCols: string[] = [];
  const labelCols: string[] = [];
  const ignored: string[] = [];
  for (const code of [...new Set(keys)].sort()) {
    const role = trainingColumnRole(dict, code);
    if (role === 'feature') featureCols.push(code);
    else if (role === 'label') labelCols.push(code);
    else ignored.push(code);
  }
  return { featureCols, labelCols, ignored };
}
