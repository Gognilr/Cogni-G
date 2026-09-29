/**
 * V6.8 S2-4（R19/R20）：沙盘新库带上生产库**已验证**的许可证。
 *
 * 缺口：沙盘里禁止许可证写操作（`auth:importLicense` 直接拒绝，防止沙盘改动生产授权边界），
 * 而沙盘的新库是空库——正式包要求有效许可证，沙盘里就会卡在「没有许可证又导不进去」。
 *
 * 做法（不放宽任何一道闸）：
 *   · 进入沙盘时（生产进程、生产库已打开），把生产库当前的许可证原文写进沙盘目录下的一次性种子文件；
 *   · 沙盘首次建库后读走并**删除**种子文件，交给许可证服务照常验签（签名 / 有效期 / 机器绑定全部重验，
 *     不因为「来自生产库」就免验）；验不过就不导入，也不留文件；
 *   · 沙盘库里已有许可证（复制的生产库、或上次已导入）时不覆盖。
 * 本模块只做 fs 与流程，不导入 electron / 数据库，验签与写库由调用方以函数传入，便于逐分支逼出来。
 */
import fs from 'fs';
import path from 'path';

/** 沙盘目录下的一次性许可证种子文件名。 */
export const SANDBOX_LICENSE_SEED_FILE = '.license-seed.json';

/** 写入种子。许可证为空（生产库没有许可证）时不写、返回 false。 */
export function writeSandboxLicenseSeed(sandboxDir: string, licenseJson: string | null | undefined): boolean {
  const text = typeof licenseJson === 'string' ? licenseJson.trim() : '';
  if (!text) return false;
  fs.mkdirSync(sandboxDir, { recursive: true });
  fs.writeFileSync(path.join(sandboxDir, SANDBOX_LICENSE_SEED_FILE), text, { encoding: 'utf-8', mode: 0o600 });
  return true;
}

export type SandboxLicenseSeedResult =
  | { status: 'no_seed' }
  | { status: 'skipped_existing_license' }
  | { status: 'imported' }
  | { status: 'rejected'; reason: string };

/**
 * 取走种子并尝试导入。**种子文件无论结果如何都会被删除**——它只用一次，留着没有任何用处，
 * 反而是一份落在沙盘目录里的许可证副本。
 */
export function applySandboxLicenseSeed(
  sandboxDir: string,
  deps: {
    hasLicense: () => boolean;
    importLicense: (licenseJson: string) => unknown;
    log?: { info(message: string): void; warn(message: string): void };
  },
): SandboxLicenseSeedResult {
  const file = path.join(sandboxDir, SANDBOX_LICENSE_SEED_FILE);
  if (!fs.existsSync(file)) return { status: 'no_seed' };
  let text = '';
  try { text = fs.readFileSync(file, 'utf-8'); } catch { text = ''; }
  try { fs.rmSync(file, { force: true }); } catch { /* 删不掉也不阻断启动，下次仍会重试 */ }
  if (deps.hasLicense()) {
    deps.log?.info('[SandboxLicense] 沙盘库已有许可证，未覆盖');
    return { status: 'skipped_existing_license' };
  }
  try {
    deps.importLicense(text);
    deps.log?.info('[SandboxLicense] 已把生产库的许可证（重新验签后）带入沙盘新库');
    return { status: 'imported' };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    deps.log?.warn(`[SandboxLicense] 种子许可证未通过验证，未导入：${reason}`);
    return { status: 'rejected', reason };
  }
}
