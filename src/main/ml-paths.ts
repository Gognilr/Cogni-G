import { app } from 'electron';
import path from 'path';

/**
 * ML 模型目录的**唯一**解析入口。
 *
 * 历史教训（打包核查发现）：本函数曾在 bootstrap.ts 与 backup-service.ts 各写一份，
 * 且两份都返回打包模式下并不存在的 `resources/ml/models`；而 electron-builder 把随包
 * 模型投放在 `resources/ml_models`、ml_server.exe 冻结后默认又读 `_internal/models`。
 * 四条路径互不相同 → 随包模型永远加载不到、训练产物写进安装目录（Program Files 无写权限）。
 *
 * 现在收敛为：
 *   - 显式 `ML_MODEL_DIR` = 调用方指定的隔离工件根（测试/现场交付恢复校验可用）
 *   - 打包模式 = `userData/ml/models`（可写、随沙箱重定向、与首启植入落点一致）
 *   - 开发模式 = 仓库 `ml/models`（与 ml/engines/common.py 的 _DEFAULT_ML_MODEL_DIR 一致）
 *
 * ⚠ 打包模式下必须同时通过 `ML_MODEL_DIR` 环境变量把本路径传给 ml_server，
 *   否则 Python 侧仍会回退到冻结包内的 `_internal/models`（见 bootstrap.startMlService）。
 */
export function getMlModelsDir(): string {
  const configured = (process.env.ML_MODEL_DIR || '').trim();
  if (configured) return path.resolve(configured);
  if (app.isPackaged) {
    return path.join(app.getPath('userData'), 'ml', 'models');
  }
  return path.join(__dirname, '..', '..', 'ml', 'models');
}
