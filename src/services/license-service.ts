/**
 * P3-T1: Ed25519 许可证体系
 *
 * 许可证格式：{ payload: base64JSON, signature: base64 }
 * payload JSON：{ version, tier, features, issued_at, expires_at, grace_days,
 *                  machine_fingerprint?, licensee? }
 *
 * 签名验证：Node.js 原生 crypto.verify('ed25519')，无需第三方库。
 *
 * 🔑 密钥现状（2026-07-01 密码学核验）：LICENSE_PUBLIC_KEY_B64 已是**正式生产公钥**，
 *   与离线密钥库 scripts/.keys/license_private.pem 配对（已签发许可证验签通过、链路自洽）。
 *   ⛔ 切勿重新运行 make-license/license-tool 的 setupKeys 生成新密钥对——那会替换本公钥，
 *      导致所有【已签发】许可证（含 flagship）立即失效。私钥请离线保管、勿入版本库/云同步。
 */

import crypto from 'crypto';
import os from 'os';
import { execFileSync } from 'child_process';
import { readFileSync } from 'fs';
import { settingsRepository } from '../repositories/settings-repository';

/**
 * 许可证公钥（Ed25519，SPKI DER 格式，Base64 编码）
 * ✅ 正式生产公钥（非测试密钥）——原始字节 AX4qtSeq… ≠ RFC 8037 测试向量 11qYAY…；
 *    前缀 MCowBQYDK2Vw 为所有 Ed25519 SPKI 公钥的通用 DER 头，非测试指纹。
 *    对应私钥在 scripts/.keys/（离线，勿提交）。⛔ 勿改此值，改动即令存量许可证失效。
 */
const LICENSE_PUBLIC_KEY_B64 = 'MCowBQYDK2VwAyEAAX4qtSeqIoOJx/vfR5mlCtjsrl5SxVKUsvaZ7pZQDOU=';

export type LicenseTier = 'standard' | 'enterprise' | 'flagship';
export type LicenseFeature =
  | 'ml.train'               // 本地 ML 训练与预测
  | 'offline.cdp'            // CDP 离线数据包导出/导入
  | 'multi.model.dispatch'   // 多模型并行调度
  | 'causal.dag'             // 贝叶斯 DAG 因果推断
  | 'cognigraph.edit'        // CogniGraph 工艺图谱编辑
  | 'graphrag.inference'     // GraphRAG 子图推理
  | 'dxf.import'             // DXF/P&ID 图纸导入
  | 'active.sampling'        // 高级时序分析与主动补采样（功能待实现，门禁预留）
  // V5.1 G1 落地瘦身·模块分层显隐（三键）——纯前端 UI 显隐用，非硬安全边界：
  //   真正的写权限仍由各自 Capability Token（econ.edit/graph.edit 等）+ admin 门在主进程强制。
  //   兼容语义（applyFeatureVisibility 定稿，见 V5.1 list.md「Opus 契约定稿 · G1」）：
  //   无有效许可证（含未导入/失效/硬过期）= 开发/演示态 → 全显，绝不黑屏；
  //   有效/宽限期许可证在场且未含该键 → 隐藏对应入口。
  | 'econ.advanced'          // 经济中心高级项（What-if / 原料替代 / 自动寻优 / 碳排联动）
  | 'scaleup'                // 放大中心整页（小试→中试→生产推演）
  | string;

/**
 * V6.8 S1-7（R20）：许可功能的中文名——被拒时的提示只写人话，不外露 `cognigraph.edit` 之类的内部权限码。
 * 与渲染层 `HumanLabels.enumLabel('licenseFeature', …)` 是同一份口径（test:v68-s1-graph-humanize 校验两边键与文案一致）。
 */
export const LICENSE_FEATURE_LABELS: Record<string, string> = {
  'ml.train': '本地 ML 训练与预测',
  'offline.cdp': 'CDP 离线数据包',
  'multi.model.dispatch': '多模型并行调度',
  'causal.dag': '贝叶斯 DAG 因果推断',
  'cognigraph.edit': '工艺图谱编辑',
  'graphrag.inference': 'GraphRAG 子图推理',
  'dxf.import': 'DXF/P&ID 图纸导入',
  'active.sampling': '高级主动补采样',
  'econ.advanced': '经济中心进阶功能',
  'scaleup': '研发放大推演',
  'doe': '实验设计 DOE',
  'graph.retire': '工艺图谱退役',
};

/** 许可被拒时给使用者看的话：不含功能码、版本档位码与已授权功能清单，并指向「系统设置 → 许可证」。 */
/**
 * 分层页级功能里，打包版正式模式下「无证即挡」的那几个（其余仍按「无证=演示态全显」）。
 * 与渲染层 `window.featureVisible` 的 `FEATURE_STRICT_WHEN_PACKAGED_PRODUCTION` 必须同一份清单。
 */
export const STRICT_WHEN_PACKAGED_PRODUCTION: ReadonlySet<string> = new Set(['scaleup']);

let packagedProductionOverride: (() => boolean) | null = null;
/** 测试注入：替换「是否打包版正式模式」的探测。传 null 恢复真实探测。 */
export function _setPackagedProductionProbeForTests(probe: (() => boolean) | null): void {
  packagedProductionOverride = probe;
}
function packagedProductionProbe(): boolean {
  if (packagedProductionOverride) return packagedProductionOverride();
  try {
    // 延迟 require：纯 node 脚本里没有 electron；探测失败按「不是打包版」处理（与渲染层未取到时的口径一致见下）
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { app } = require('electron') as typeof import('electron');
    if (!app || !app.isPackaged) return false;
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { isProductionMode } = require('./runtime-mode-service') as typeof import('./runtime-mode-service');
    return isProductionMode();
  } catch {
    return false;
  }
}

export function licenseDeniedMessage(feature: string, hasValidLicense: boolean): string {
  const label = LICENSE_FEATURE_LABELS[feature] || '该功能';
  return hasValidLicense
    ? `当前许可证不包含「${label}」。请到「系统设置 → 许可证」查看已授权的功能，或联系供应商升级许可证后再使用。`
    : `当前尚未导入有效的许可证，无法使用「${label}」。请到「系统设置 → 许可证」导入许可证后再使用。`;
}

export interface LicensePayload {
  /** 许可证格式版本，当前为 1 */
  version: number;
  /** 版本分层 */
  tier: LicenseTier;
  /** 已授权的功能位数组 */
  features: LicenseFeature[];
  /** 颁发时间（ISO 8601） */
  issued_at: string;
  /** 到期时间（ISO 8601） */
  expires_at: string;
  /** 宽限期天数（默认 7 天） */
  grace_days: number;
  /** 可选：机器指纹绑定（CPU型号+网卡MD5） */
  machine_fingerprint?: string;
  /** 可选：被授权方名称 */
  licensee?: string;
  /**
   * #22 可选：已授权工艺包（process_code 列表，如 ['needle_coke','fcc']）。
   * - 缺省/为空/含 '*' = 不限制（授权全部工艺包，向后兼容存量许可证）。
   * - 非空且不含 '*' = 仅允许列出的工艺包导入。
   */
  authorized_packs?: string[];
}

export interface LicenseStatus {
  valid: boolean;
  tier: LicenseTier | null;
  features: LicenseFeature[];
  expires_at: string | null;
  /** 距到期天数（负数表示已过期但在宽限期内） */
  days_remaining: number | null;
  in_grace_period: boolean;
  licensee: string | null;
  /**
   * #22 已授权工艺包列表（process_code）。空数组 = 不限制（授权全部）。
   * 含 '*' 也表示不限制。供前端「已授权工艺包」维度展示与 isPackAuthorized 判定。
   */
  authorized_packs: string[];
  error?: string;
}

interface LicenseCache {
  payload: LicensePayload;
  status: LicenseStatus;
}

export class LicenseService {
  private _cache: LicenseCache | null = null;
  private _cacheTime = 0;
  private readonly CACHE_TTL = 60_000; // 1 分钟缓存
  // 只缓存成功读到的指纹。临时系统错误允许下一次请求恢复。
  private _fingerprintCache: string | null = null;
  private _fingerprintLegacyCache: string | null = null;
  private _fingerprintLegacyWindowsUuidCache: string | null = null;

  /**
   * 从设置库加载已导入许可证并返回状态。
   * 结果缓存 1 分钟，避免频繁解析。
   */
  getLicenseStatus(): LicenseStatus {
    const now = Date.now();
    if (this._cache && (now - this._cacheTime) < this.CACHE_TTL) {
      return this._cache.status;
    }

    const licenseStr = settingsRepository.get('license_file');
    if (!licenseStr) {
      return this._noLicenseStatus();
    }

    try {
      const parsed = JSON.parse(licenseStr) as Record<string, unknown>;
      const result = this._verifyAndParse(parsed);
      this._cache = result;
      this._cacheTime = now;
      return result.status;
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : String(e);
      return { ...this._noLicenseStatus(), error: message };
    }
  }

  /**
   * 导入并验证许可证 JSON 字符串。
   * 验证通过后存入 app_settings.license_file 并清除缓存。
   * 失败时抛出含原因的 Error。
   */
  importLicense(licenseJson: string): LicenseStatus {
    this._cache = null;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(licenseJson) as Record<string, unknown>;
    } catch {
      throw new Error('许可证格式无效：不是有效的 JSON');
    }
    const result = this._verifyAndParse(parsed);
    if (!result.status.valid && !result.status.in_grace_period) {
      throw new Error('许可证验证失败：' + (result.status.error || '未知错误'));
    }
    settingsRepository.set('license_file', licenseJson);
    this._cache = result;
    this._cacheTime = Date.now();
    return result.status;
  }

  /**
   * 清除已导入的许可证（用于重置/更换许可证）。
   */
  revokeLicense(): void {
    settingsRepository.set('license_file', '');
    this._cache = null;
    this._cacheTime = 0;
  }

  /**
   * 要求许可证包含指定功能。
   * 不满足时抛出 Error（供 IPC handler 守卫使用）。
   *
   * @param feature 需要的功能标识，如 'ml.train'
   */
  requireFeature(feature: LicenseFeature): void {
    const status = this.getLicenseStatus();
    if (!status.valid && !status.in_grace_period) {
      throw new Error(licenseDeniedMessage(feature, false));
    }
    if (!status.features.includes(feature)) {
      throw new Error(licenseDeniedMessage(feature, true));
    }
  }

  /**
   * V5.2 C2：**分层页级功能**的服务层硬阻断——与 {@link requireFeature} 的唯一区别是「演示态放行」。
   *
   * 适用对象：scaleup 这类"整页级版本卖点"，V5.1 G1 已定其渲染层语义为
   * 「无证=全显可用（演示态不黑屏）、有证按 features[] 白名单显隐」。本方法把该语义**下沉为服务层硬边界**，
   * 令渲染层与服务层一致，堵住"持证低档位用户破解 UI/直调 IPC 白嫖高档位功能"（审计风险 #2）：
   *   - 无有效许可证（含未导入 / 硬过期，即开发/演示态）→ **放行**（保持全显可用，且删证跑演示会连带失去 ml.train 等硬功能，无套利空间）；
   *   - 有有效 / 宽限期许可证但 `features[]` 未含该键 → **抛错挡下**。
   *
   * ⚠ 与 {@link requireFeature}（无证即挡，用于 ml.train/graph 等"无证也不给用"的硬功能）**语义不同**，勿混用。
   */
  requireFeatureIfLicensed(feature: LicenseFeature): void {
    const status = this.getLicenseStatus();
    if (!status.valid && !status.in_grace_period) {
      // V6.8 S2 待裁定 ①（负责人 2026-09-30）：打包版正式模式没有许可证时，放大推演不再「演示态放行」——
      // 客户装机即正式模式（R19）、许可证必需（R20），无证的正式装机不是演示态。开发 / 测试 / 沙盘（演示模式）照旧放行。
      if (STRICT_WHEN_PACKAGED_PRODUCTION.has(feature) && packagedProductionProbe()) {
        throw new Error(licenseDeniedMessage(feature, false));
      }
      return; // 演示态放行（无证=全显可用）
    }
    if (!status.features.includes(feature)) {
      throw new Error(licenseDeniedMessage(feature, true));
    }
  }

  /** Windows 新签发使用 MachineGuid；其他平台沿用系统标识与旧网卡回退。 */
  getMachineFingerprint(): string {
    if (this._fingerprintCache !== null) return this._fingerprintCache;
    try {
      const stableId = this._readMachineId();
      if (!stableId) {
        return process.platform === 'win32' ? 'unknown' : this.getMachineFingerprintLegacy();
      }
      this._fingerprintCache = this._hashMachineId(stableId);
      return this._fingerprintCache;
    } catch {
      return 'unknown';
    }
  }

  /**
   * 旧版指纹算法（CPU型号 + 首块网卡 MAC）。仅用于向后兼容：
   * 校验已绑定旧指纹的存量许可证时，新旧指纹任一匹配即通过，避免升级后误判失效。
   */
  getMachineFingerprintLegacy(): string {
    if (this._fingerprintLegacyCache !== null) return this._fingerprintLegacyCache;
    try {
      const mac = this._getFirstMac();
      if (!mac) return 'unknown';
      this._fingerprintLegacyCache = this._hashMachineId(mac);
      return this._fingerprintLegacyCache;
    } catch {
      return 'unknown';
    }
  }

  /** 首块非内部、非全零网卡 MAC（旧指纹用） */
  private _getFirstMac(): string | undefined {
    const nets = os.networkInterfaces();
    return Object.values(nets)
      .flat()
      .find(n => n && !n.internal && n.mac && n.mac !== '00:00:00:00:00:00')?.mac;
  }

  private _hashMachineId(id: string): string {
    const cpuModel = os.cpus()[0]?.model || 'unknown';
    return crypto.createHash('md5').update(`${cpuModel}|${id}`).digest('hex');
  }

  private _readMachineId(): string | undefined {
    const opts = { timeout: 4000, windowsHide: true, encoding: 'utf-8' as const };
    try {
      if (process.platform === 'win32') {
        const out = execFileSync('reg.exe', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography',
          '/v', 'MachineGuid', '/reg:64'], opts);
        const id = out.match(/^\s*MachineGuid[ \t]+REG_SZ[ \t]+([a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})[ \t]*\r?$/mi)?.[1].toLowerCase();
        if (id && !/^(?:0{32}|f{32})$/.test(id.replace(/-/g, ''))) return id;
        return undefined;
      }
      if (process.platform === 'darwin') {
        const out = execFileSync('ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], opts);
        return out.match(/"IOPlatformUUID"\s*=\s*"([^"]+)"/)?.[1];
      }
      for (const file of ['/etc/machine-id', '/var/lib/dbus/machine-id']) {
        try {
          const id = readFileSync(file, 'utf-8').trim();
          if (id) return id;
        } catch { /* 尝试下一个系统标识文件 */ }
      }
    } catch { /* 读取失败时允许下次重试 */ }
    return undefined;
  }

  /** 升级兼容已有 Windows 主板 UUID 授权，只有新码和旧网卡码均不匹配才查询。 */
  private _getLegacyWindowsUuidFingerprint(): string {
    if (process.platform !== 'win32') return 'unknown';
    if (this._fingerprintLegacyWindowsUuidCache !== null) return this._fingerprintLegacyWindowsUuidCache;
    const opts = { timeout: 4000, windowsHide: true, encoding: 'utf-8' as const };
    for (const [command, args] of [
      ['powershell.exe', ['-NoProfile', '-Command', '(Get-CimInstance -ClassName Win32_ComputerSystemProduct).UUID']],
      ['wmic.exe', ['csproduct', 'get', 'uuid']],
    ] as const) {
      try {
        const output = execFileSync(command, args, opts);
        const uuid = output.match(/^\s*([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\s*$/mi)?.[1];
        if (uuid && uuid.toLowerCase() !== 'ffffffff-ffff-ffff-ffff-ffffffffffff') {
          this._fingerprintLegacyWindowsUuidCache = this._hashMachineId(uuid);
          return this._fingerprintLegacyWindowsUuidCache;
        }
      } catch { /* 尝试另一个旧系统读取入口 */ }
    }
    return 'unknown';
  }

  // ─────────────────────────────────────────────────────────────────────────

  private _noLicenseStatus(): LicenseStatus {
    return {
      valid: false,
      tier: null,
      features: [],
      expires_at: null,
      days_remaining: null,
      in_grace_period: false,
      licensee: null,
      authorized_packs: [],
    };
  }

  /**
   * #22 判断某工艺包是否被当前许可证授权导入。
   * 语义（向后兼容优先，避免误锁）：
   *  - 无有效许可证（含宽限期）→ 不施加工艺包限制（沿用既有「未授权也可用基础功能」口径）。
   *  - authorized_packs 缺省/为空/含 '*' → 授权全部。
   *  - 非空且不含 '*' → 仅列出的 process_code 放行。
   *  - processCode 为空（老包无 process_code）→ 无从限制，放行。
   */
  isPackAuthorized(processCode: string | null | undefined): boolean {
    if (!processCode) return true;
    const status = this.getLicenseStatus();
    if (!status.valid && !status.in_grace_period) return true; // 无许可证不在此处拦截
    const list = status.authorized_packs || [];
    if (list.length === 0 || list.includes('*')) return true;
    return list.includes(processCode);
  }

  /**
   * #22 要求某工艺包已授权，否则抛错（供 pack:import / pack:importBundled 守卫）。
   */
  requirePack(processCode: string | null | undefined): void {
    if (this.isPackAuthorized(processCode)) return;
    const status = this.getLicenseStatus();
    throw new Error(
      `工艺包「${processCode}」未在当前许可证授权范围内（已授权工艺包：` +
      `${(status.authorized_packs || []).join('、') || '无'}）。请联系供应商升级授权。`,
    );
  }

  private _verifyAndParse(obj: Record<string, unknown>): LicenseCache {
    if (!obj || !obj.payload || !obj.signature) {
      throw new Error('许可证结构无效：缺少 payload 或 signature 字段');
    }

    const payloadB64 = String(obj.payload);
    const signatureB64 = String(obj.signature);

    // ── 1. Base64 解码 ──
    const payloadBuf = Buffer.from(payloadB64, 'base64');
    const signatureBuf = Buffer.from(signatureB64, 'base64');

    // ── 2. Ed25519 签名验证 ──
    const publicKeyBuf = Buffer.from(LICENSE_PUBLIC_KEY_B64, 'base64');
    let publicKey: crypto.KeyObject;
    try {
      publicKey = crypto.createPublicKey({
        key: publicKeyBuf,
        format: 'der',
        type: 'spki',
      });
    } catch {
      throw new Error('许可证公钥无效（内部错误），请联系支持人员');
    }

    const isValid = crypto.verify(null, payloadBuf, publicKey, signatureBuf);
    if (!isValid) {
      throw new Error('许可证签名验证失败：文件可能已被篡改或来自不受信任的颁发者');
    }

    // ── 3. 解析 payload ──
    let payload: LicensePayload;
    try {
      payload = JSON.parse(payloadBuf.toString('utf8')) as LicensePayload;
    } catch {
      throw new Error('许可证 payload 解析失败：内容不是有效的 JSON');
    }
    if (!payload.version || !payload.tier || !Array.isArray(payload.features) ||
        !payload.issued_at || !payload.expires_at) {
      throw new Error('许可证 payload 格式无效：缺少必要字段（version/tier/features/dates）');
    }

    // ── 4. 机器指纹校验（可选绑定） ──
    if (payload.machine_fingerprint) {
      const currentFp = this.getMachineFingerprint();
      const fingerprints = [currentFp];
      if (currentFp === 'unknown' || currentFp !== payload.machine_fingerprint) {
        fingerprints.push(this.getMachineFingerprintLegacy());
      }
      if (!fingerprints.includes(payload.machine_fingerprint)) {
        fingerprints.push(this._getLegacyWindowsUuidFingerprint());
      }
      if (payload.machine_fingerprint === 'unknown' || !fingerprints.includes(payload.machine_fingerprint)) {
        if (currentFp === 'unknown') throw new Error('暂时读不到本机机器码，无法验证绑定许可证，请重试');
        throw new Error('许可证绑定的机器指纹不匹配：此许可证不适用于当前计算机');
      }
    }

    // ── 5. 计算有效期状态 ──
    const now = new Date();
    const expiresAt = new Date(payload.expires_at);
    const graceDays = typeof payload.grace_days === 'number' ? payload.grace_days : 7;
    const graceExpiry = new Date(expiresAt.getTime() + graceDays * 24 * 3_600_000);

    const hardExpired = now > graceExpiry;
    const inGrace = now > expiresAt && now <= graceExpiry;
    const daysRemaining = inGrace
      ? -Math.ceil((now.getTime() - expiresAt.getTime()) / 86_400_000) // 负数：已过期天数
      : Math.ceil((expiresAt.getTime() - now.getTime()) / 86_400_000);

    const status: LicenseStatus = {
      valid: !hardExpired,
      tier: payload.tier,
      features: payload.features,
      expires_at: payload.expires_at,
      days_remaining: hardExpired ? 0 : daysRemaining,
      in_grace_period: inGrace,
      licensee: payload.licensee || null,
      authorized_packs: Array.isArray(payload.authorized_packs) ? payload.authorized_packs : [],
    };

    if (hardExpired) {
      status.error = `许可证已彻底过期（到期：${payload.expires_at}，宽限期 ${graceDays} 天已用尽）`;
    } else if (inGrace) {
      const graceLeft = Math.ceil((graceExpiry.getTime() - now.getTime()) / 86_400_000);
      status.error = `许可证已过期，宽限期剩余 ${graceLeft} 天，请尽快续期`;
    }

    return { payload, status };
  }
}

export const licenseService = new LicenseService();
