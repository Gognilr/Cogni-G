import { ipcMain } from 'electron';
import { z } from 'zod';
import type { IpcContext } from '../ipc-context';
import { consumeCapabilityOrErr } from '../ipc-capability-guard';
import { ipcErr, ipcOk } from '../ipc-result';
import { parseIpcInput } from '../ipc-policy';
import { securityProfileForAuthorization } from '../ipc-capabilities';
import { settingsControlService } from '../../services/settings-control-service';
import { protectedSettingsSecretService, type ProtectedSettingSecretName } from '../../services/protected-settings-secret-service';

export const SETTINGS_CONTROL_CAPABILITY_OP = 'settings.control.admin';

const preferenceReadSchema = z.object({ key: z.string().min(1).max(128) }).strict();
const preferenceWriteSchema = preferenceReadSchema.extend({ value: z.string().max(65_536) }).strict();
const preferencesWriteSchema = z.object({ values: z.record(z.string(), z.string()) }).strict();
const canaryModeSchema = z.object({ mode: z.enum(['block', 'warn']), capabilityToken: z.string().min(1) }).strict();
const corpusWeightsSchema = z.object({ value: z.string().max(8_192), capabilityToken: z.string().min(1) }).strict();
const dagFusionSchema = z.object({ enabled: z.boolean(), capabilityToken: z.string().min(1) }).strict();
const nodeRuleSchema = z.object({ value: z.string().max(65_536), capabilityToken: z.string().min(1) }).strict();
const backupPolicySchema = z.object({
  enabled: z.boolean(), retention_count: z.number().int().min(1).max(100), path: z.string().max(1024),
  capabilityToken: z.string().min(1),
}).strict();
const dpBudgetSchema = z.object({ limit: z.number().int().min(1).max(10_000), capabilityToken: z.string().min(1) }).strict();
const adminTokenSchema = z.object({ capabilityToken: z.string().min(1) }).strict();
const rotateSchema = adminTokenSchema.extend({
  names: z.array(z.enum(['collab_machine_signing_key_v1', 'desens_hmac_key'])).min(1).max(2),
}).strict();

function invalid(error: unknown) {
  return ipcErr('INVALID_PARAM', (error as Error).message);
}

function requireAdminCapability(ctx: IpcContext, token: string) {
  try { ctx.requireAdmin(); } catch (error) { return ipcErr('UNAUTHORIZED', (error as Error).message); }
  return consumeCapabilityOrErr(token, SETTINGS_CONTROL_CAPABILITY_OP, {
    targetType: 'system', targetId: 0, operatorName: ctx.actor().name,
  });
}

/**
 * V6.3 S1 的分区设置控制面。该模块刻意不提供通用 getAll/get/set：renderer 只能
 * 读取严格公开偏好，受控系统参数和密钥生命周期各走具名 handler。
 */
export function registerSettingsControlHandlers(ctx: IpcContext): void {
  ipcMain.handle('settingsControl:listPreferences', (_event, input?: unknown) => {
    const parsed = parseIpcInput(z.undefined(), input);
    if (!parsed.ok) return parsed;
    try { ctx.requireAuth(); return ipcOk(settingsControlService.listPublicPreferences(ctx.actor())); }
    catch (error) { return invalid(error); }
  });

  // V6.8 S3-4：当前安全档位，只读。读不到按受控档（与职责授权同口径 fail-closed），界面据此决定是否隐藏单机档用不到的入口。
  ipcMain.handle('settingsControl:getSecurityProfile', (_event, input?: unknown) => {
    const parsed = parseIpcInput(z.undefined(), input);
    if (!parsed.ok) return parsed;
    try { ctx.requireAuth(); return ipcOk({ profile: securityProfileForAuthorization() }); }
    catch (error) { return invalid(error); }
  });

  ipcMain.handle('settingsControl:getPreference', (_event, input: unknown) => {
    const parsed = parseIpcInput(preferenceReadSchema, input);
    if (!parsed.ok) return parsed;
    try { ctx.requireAuth(); return ipcOk(settingsControlService.getPublicPreference(ctx.actor(), parsed.data.key)); }
    catch (error) { return invalid(error); }
  });

  ipcMain.handle('settingsControl:setPreference', (_event, input: unknown) => {
    const parsed = parseIpcInput(preferenceWriteSchema, input);
    if (!parsed.ok) return parsed;
    try { ctx.requireAuth(); return ipcOk(settingsControlService.setPublicPreference(ctx.actor(), parsed.data.key, parsed.data.value)); }
    catch (error) { return invalid(error); }
  });

  ipcMain.handle('settingsControl:setPreferences', (_event, input: unknown) => {
    const parsed = parseIpcInput(preferencesWriteSchema, input);
    if (!parsed.ok) return parsed;
    try { ctx.requireAuth(); return ipcOk(settingsControlService.setPublicPreferences(ctx.actor(), parsed.data.values)); }
    catch (error) { return invalid(error); }
  });

  ipcMain.handle('settingsControl:getBackupPolicy', (_event, input?: unknown) => {
    const parsed = parseIpcInput(z.undefined(), input);
    if (!parsed.ok) return parsed;
    try { ctx.requireAuth(); return ipcOk(settingsControlService.getBackupPolicy(ctx.actor())); }
    catch (error) { return invalid(error); }
  });

  ipcMain.handle('settingsControl:setBackupPolicy', (_event, input: unknown) => {
    const parsed = parseIpcInput(backupPolicySchema, input);
    if (!parsed.ok) return parsed;
    const capError = requireAdminCapability(ctx, parsed.data.capabilityToken);
    if (capError) return capError;
    try {
      return ipcOk(settingsControlService.setBackupPolicy(ctx.actor(), {
        enabled: parsed.data.enabled, retention_count: parsed.data.retention_count, path: parsed.data.path,
      }));
    } catch (error) { return invalid(error); }
  });

  ipcMain.handle('settingsControl:setDpBudgetLimit', (_event, input: unknown) => {
    const parsed = parseIpcInput(dpBudgetSchema, input);
    if (!parsed.ok) return parsed;
    const capError = requireAdminCapability(ctx, parsed.data.capabilityToken);
    if (capError) return capError;
    try { return ipcOk(settingsControlService.setDpBudgetLimit(ctx.actor(), parsed.data.limit)); }
    catch (error) { return invalid(error); }
  });

  ipcMain.handle('settingsControl:getCanaryMode', (_event, input?: unknown) => {
    const parsed = parseIpcInput(z.undefined(), input);
    if (!parsed.ok) return parsed;
    try { ctx.requireAuth(); return ipcOk(settingsControlService.getCanaryMode(ctx.actor())); }
    catch (error) { return invalid(error); }
  });

  ipcMain.handle('settingsControl:setCanaryMode', (_event, input: unknown) => {
    const parsed = parseIpcInput(canaryModeSchema, input);
    if (!parsed.ok) return parsed;
    const capError = requireAdminCapability(ctx, parsed.data.capabilityToken);
    if (capError) return capError;
    try { return ipcOk(settingsControlService.setCanaryMode(ctx.actor(), parsed.data.mode)); }
    catch (error) { return invalid(error); }
  });

  ipcMain.handle('settingsControl:getCorpusQualityWeights', (_event, input?: unknown) => {
    const parsed = parseIpcInput(z.undefined(), input);
    if (!parsed.ok) return parsed;
    try { ctx.requireAuth(); return ipcOk(settingsControlService.getCorpusQualityWeights(ctx.actor())); }
    catch (error) { return invalid(error); }
  });

  ipcMain.handle('settingsControl:setCorpusQualityWeights', (_event, input: unknown) => {
    const parsed = parseIpcInput(corpusWeightsSchema, input);
    if (!parsed.ok) return parsed;
    const capError = requireAdminCapability(ctx, parsed.data.capabilityToken);
    if (capError) return capError;
    try { return ipcOk(settingsControlService.setCorpusQualityWeights(ctx.actor(), parsed.data.value)); }
    catch (error) { return invalid(error); }
  });

  ipcMain.handle('settingsControl:getDagFusionEnabled', (_event, input?: unknown) => {
    const parsed = parseIpcInput(z.undefined(), input);
    if (!parsed.ok) return parsed;
    try { ctx.requireAuth(); return ipcOk(settingsControlService.getDagFusionEnabled(ctx.actor())); }
    catch (error) { return invalid(error); }
  });

  ipcMain.handle('settingsControl:setDagFusionEnabled', (_event, input: unknown) => {
    const parsed = parseIpcInput(dagFusionSchema, input);
    if (!parsed.ok) return parsed;
    const capError = requireAdminCapability(ctx, parsed.data.capabilityToken);
    if (capError) return capError;
    try { return ipcOk(settingsControlService.setDagFusionEnabled(ctx.actor(), parsed.data.enabled)); }
    catch (error) { return invalid(error); }
  });

  ipcMain.handle('settingsControl:getNodeCodeRule', (_event, input?: unknown) => {
    const parsed = parseIpcInput(z.undefined(), input);
    if (!parsed.ok) return parsed;
    try { ctx.requireAuth(); return ipcOk(settingsControlService.getNodeCodeRule(ctx.actor())); }
    catch (error) { return invalid(error); }
  });

  ipcMain.handle('settingsControl:setNodeCodeRule', (_event, input: unknown) => {
    const parsed = parseIpcInput(nodeRuleSchema, input);
    if (!parsed.ok) return parsed;
    const capError = requireAdminCapability(ctx, parsed.data.capabilityToken);
    if (capError) return capError;
    try { return ipcOk(settingsControlService.setNodeCodeRule(ctx.actor(), parsed.data.value)); }
    catch (error) { return invalid(error); }
  });

  ipcMain.handle('settingsControl:migrateSecrets', (_event, input: unknown) => {
    const parsed = parseIpcInput(adminTokenSchema, input);
    if (!parsed.ok) return parsed;
    const capError = requireAdminCapability(ctx, parsed.data.capabilityToken);
    if (capError) return capError;
    try { return ipcOk(protectedSettingsSecretService.migrateLegacySecrets(ctx.actor())); }
    catch (error) { return invalid(error); }
  });

  ipcMain.handle('settingsControl:rotateSecrets', (_event, input: unknown) => {
    const parsed = parseIpcInput(rotateSchema, input);
    if (!parsed.ok) return parsed;
    const capError = requireAdminCapability(ctx, parsed.data.capabilityToken);
    if (capError) return capError;
    try { return ipcOk(protectedSettingsSecretService.rotate(parsed.data.names as ProtectedSettingSecretName[], ctx.actor())); }
    catch (error) { return invalid(error); }
  });
}
