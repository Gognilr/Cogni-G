/**
 * 数据工厂 · 数据集登记表读取（V6.0 DF3 版本化）
 *
 * dataset-registry.json 是各 Wave 验收数据集的「钉版清单」：登记场景文件 + 期望
 * dataset_sha256。漂移守卫测试逐条重新 generate() 并断言实际 dataset_sha256 与
 * 登记值一致——任何数据工厂输出变动都必须被显式感知并重新钉版，不许静默漂移。
 */

import * as fs from 'fs';
import * as path from 'path';

export interface DatasetRegistryEntry {
  dataset_id: string;
  scenario_file: string;
  dataset_version: string;
  waves: string[];
  tc_groups: string[];
  expected_dataset_sha256: string;
  note: string;
}

/** 读取 dataset-registry.json（与本文件同目录）。 */
export function loadDatasetRegistry(registryPath?: string): DatasetRegistryEntry[] {
  const p = registryPath ?? path.join(__dirname, 'dataset-registry.json');
  const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
  if (!Array.isArray(raw)) throw new Error('dataset-registry.json 必须为数组');
  return raw as DatasetRegistryEntry[];
}
