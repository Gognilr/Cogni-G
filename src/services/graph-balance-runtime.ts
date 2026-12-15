/** Read-only production gate for background balance. No test override or IPC capability. */
import { isSandboxActive } from '../main/sandbox-mode';
import { securityProfileForAuthorization } from '../main/ipc-capabilities';
import { isProductionMode } from './runtime-mode-service';

export function graphBalanceRuntime(): string {
  const {referentialIntegrityService} = require('./referential-integrity-service') as typeof import('./referential-integrity-service');
  if (referentialIntegrityService.getRepairModeStatus().active) return 'READ_ONLY_REPAIR';
  if (isSandboxActive() || process.env.GZT_SMOKE === '1' || process.env.GZT_SMOKE_USERDATA) return 'NON_FORMAL_INSTANCE';
  if (!isProductionMode()) return 'NON_PRODUCTION_MODE';
  if (securityProfileForAuthorization() !== 'single_user') return 'CONTROLLED_PROFILE';
  return 'ENABLED';
}
