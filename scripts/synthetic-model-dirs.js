'use strict';

/**
 * V6.6 R63：`ml/models` 下**合成工艺目录**的唯一判据与清理入口。
 *
 * 在线 ML 的门（S64 / S120 / p6iso / SGX6 / SMT1 等）为了不改写仓库里已提交的真实工艺，
 * 会用 `<用例码>_<13 位毫秒时间戳>` 建一次性工艺。测试收尾调的是 `clearMLData()`——
 * 它清样本与模型、**不删目录**，于是目录连同 `version_snapshots/1.json` 一直堆在开发机上
 * （2026-09-10 实测 252 个）。`.gitignore` 早就把这类目录挡在版本控制外，所以没人看见；
 * 但**打包这一侧没有对应过滤**，出包时它们连同两个还带着真实 `.pkl` 的目录一起进了现场包，
 * 还被写进信任清单——现场读起来就是"随包支持这些工艺"。
 *
 * 判据只写这一处：`.gitignore` 的 `ml/models/*_<13位>/` 与本文件的正则是同一个约定，
 * 两边各写一遍迟早对不上。测试收尾清理与打包剔除都从这里取。
 */
const fs = require('fs');
const path = require('path');

/** 合成工艺目录名：`<任意前缀>_<13 位毫秒时间戳>`。 */
const SYNTHETIC_PROCESS_DIR_RE = /_[0-9]{13}$/;

/** 列出 modelsRoot 下的合成工艺目录名（不递归、不含真实工艺）。 */
function listSyntheticProcessDirs(modelsRoot) {
  if (!fs.existsSync(modelsRoot)) return [];
  return fs.readdirSync(modelsRoot, { withFileTypes: true })
    .filter(e => e.isDirectory() && SYNTHETIC_PROCESS_DIR_RE.test(e.name))
    .map(e => e.name);
}

/**
 * 删除 modelsRoot 下的合成工艺目录，返回被删的目录名。
 * 只认上面那条正则——真实工艺目录（needle_coke / alkylation 等）一律不动。
 */
function purgeSyntheticProcessDirs(modelsRoot) {
  const purged = [];
  for (const name of listSyntheticProcessDirs(modelsRoot)) {
    fs.rmSync(path.join(modelsRoot, name), { recursive: true, force: true });
    purged.push(name);
  }
  return purged;
}

module.exports = { SYNTHETIC_PROCESS_DIR_RE, listSyntheticProcessDirs, purgeSyntheticProcessDirs };
