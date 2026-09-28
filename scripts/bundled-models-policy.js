'use strict';

/**
 * R14（负责人 2026-09-29 裁定）：安装包不带随包 ML 模型与数据池。
 *
 * 仓库里 `ml/models/` 下的模型全部由种子工厂的合成数据训练（R² 来自生成公式），
 * 按 R6「本厂回测才能上岗」与 R1「未上岗不调 ML」永远不会参与正式建议；
 * 且其特征契约是已停用的 winfeat.v1，装机上一次预测都出不来。
 * 更糟的是随包的 data_pool.json 会被机理发现 / 增益矩阵当成「历史数据」使用，
 * 把合成公式呈现成本厂规律。所以装机必须是诚实的零数据态：模型只能用本厂数据训练产生。
 *
 * 仓库里的 `ml/models/` 仍留给开发与测试（在线 ML 回归、普查夹具要用）。
 * 打包态布局 `resources/cognig-ml-release/ml_models/` 保留为空目录——`bootstrap.ts` 的植入逻辑
 * 与 `ml-paths.ts` 的目录约定不变，空目录即「没有可植入的工艺」。
 *
 * 本函数是两条打包路径（现场测试包 / 正式发布包）共用的唯一判据：staging 的 ml_models 下
 * 出现任何条目即失败。
 */
const fs = require('fs');

function assertNoBundledModels(modelsRoot, fail) {
  const raise = typeof fail === 'function' ? fail : (message) => { throw new Error(message); };
  if (!fs.existsSync(modelsRoot)) raise(`staging 缺少 ml_models 目录（打包态布局要求它存在，内容为空）：${modelsRoot}`);
  const entries = fs.readdirSync(modelsRoot);
  if (entries.length > 0) {
    raise(`R14：安装包不得携带随包模型或数据池，staging 的 ml_models 下出现了 ${entries.length} 项：${entries.slice(0, 5).join('、')}`);
  }
}

module.exports = { assertNoBundledModels };
