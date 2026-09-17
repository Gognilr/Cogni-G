/**
 * X2：训练依赖清单的可复算指纹。
 *
 * V6.7 J32：原实现只认 `ml/requirements.txt`（相对 `process.cwd()`），
 * 而**现场机上没有 Python 源码树**——功能测试包里只有冻结好的 `ml_server.exe`。
 * 于是装机态每次模型注册都死在「训练环境指纹不可用」，M5/M6 在真实客户环境 100% 不可达。
 * 装机态实测（cwd=安装目录）四条候选路径全不存在，产品原话即上面那句。
 *
 * 修法不是"取不到就跳过"（那会让证据凭空消失），而是**按运行形态取真正代表训练环境的东西**：
 *   · 开发态：`ml/requirements.txt` 的 sha256——依赖清单就是环境；
 *   · 打包态：冻结侧车 `ml_server.exe` 的 sha256——它**就是**实际执行训练的那个二进制，
 *     比一份现场根本不存在的清单更准确；
 *   · 两者都取不到：仍然抛（fail-closed，绝不编造一个指纹）。
 *
 * ⚠ 两种指纹**必须能分辨**：`source` 字段声明它是哪一种。
 * 同一个字段装两种含义而不声明口径，正是 J31 刚踩过的坑（r2 换了验证口径没人知道）。
 * 不同 source 的指纹不可直接比较，比较方必须先看 source。
 */
import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';

export interface TrainingEnvironmentFingerprint {
  /** 指纹来源口径：依赖清单 / 冻结侧车。比较两枚指纹前必须先比它。 */
  source: 'requirements' | 'frozen_sidecar';
  requirements_path: string;
  requirements_sha256: string;
  algorithm: 'sha256';
}

function sha256Of(file: string): string {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/**
 * 打包态的侧车位置与 `getMlBundlePath()` 期望的布局逐字对齐：
 * `resources/cognig-ml-release/ml_server/ml_server.exe`（Windows）/ `ml_server`（其它平台）。
 */
function frozenSidecarCandidates(): string[] {
  const resources = process.resourcesPath;
  if (!resources) return [];
  const exeName = process.platform === 'win32' ? 'ml_server.exe' : 'ml_server';
  return [path.join(resources, 'cognig-ml-release', 'ml_server', exeName)];
}

export function trainingEnvironmentFingerprint(root = process.cwd()): TrainingEnvironmentFingerprint {
  const requirementsPath = path.resolve(root, 'ml', 'requirements.txt');
  if (fs.existsSync(requirementsPath)) {
    return {
      source: 'requirements',
      requirements_path: 'ml/requirements.txt',
      requirements_sha256: sha256Of(requirementsPath),
      algorithm: 'sha256',
    };
  }
  for (const sidecar of frozenSidecarCandidates()) {
    if (!fs.existsSync(sidecar)) continue;
    return {
      source: 'frozen_sidecar',
      // 记相对布局而不是绝对路径：绝对路径随安装目录变，进不了可复算的证据。
      requirements_path: path.posix.join('resources', 'cognig-ml-release', 'ml_server', path.basename(sidecar)),
      requirements_sha256: sha256Of(sidecar),
      algorithm: 'sha256',
    };
  }
  throw new Error(
    '训练环境指纹不可用：既没有 ml/requirements.txt（开发态依赖清单），'
    + '也没有随包冻结侧车 resources/cognig-ml-release/ml_server/（打包态训练环境）。'
    + '两者都取不到时不得编造指纹，模型注册已阻断',
  );
}
