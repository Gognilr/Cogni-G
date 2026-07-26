/** X2：训练依赖清单的可复算指纹。只读 requirements，不引入第二套锁文件。 */
import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';

export interface TrainingEnvironmentFingerprint {
  requirements_path: string;
  requirements_sha256: string;
  algorithm: 'sha256';
}

export function trainingEnvironmentFingerprint(root = process.cwd()): TrainingEnvironmentFingerprint {
  const requirementsPath = path.resolve(root, 'ml', 'requirements.txt');
  if (!fs.existsSync(requirementsPath)) throw new Error('训练环境指纹不可用：ml/requirements.txt 不存在');
  const source = fs.readFileSync(requirementsPath);
  return { requirements_path: 'ml/requirements.txt', requirements_sha256: createHash('sha256').update(source).digest('hex'), algorithm: 'sha256' };
}
