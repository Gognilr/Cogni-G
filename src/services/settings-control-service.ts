import type Database from 'better-sqlite3';
import { getDatabase } from '../main/database';
import type { SecurityProfile } from '../main/ipc-capabilities';
import type { IpcActor } from '../main/ipc-context';
import { auditRepository } from '../repositories/audit-repository';
import { getSharedUiPreference, setSharedUiPreference } from '../main/sandbox-mode';

type PreferenceValidator = (value: string) => string;

function enumValue(values: readonly string[]): PreferenceValidator {
  return value => {
    if (!values.includes(value)) throw new Error(`偏好值必须是 ${values.join('/')}`);
    return value;
  };
}

// 历史版本允许格式字面量；只在读写边界归一，不批量改写已有记录。
function formatPreference(values: readonly string[], aliases: ReadonlyMap<string, string>): PreferenceValidator {
  const check = enumValue(values);
  return value => check(aliases.get(value) ?? value);
}

function boundedText(maxLength: number, allowEmpty = true): PreferenceValidator {
  return value => {
    if (typeof value !== 'string' || (!allowEmpty && value.length === 0) || value.length > maxLength || /[\u0000]/.test(value)) {
      throw new Error(`偏好值必须是${allowEmpty ? '' : '非空'}且不超过 ${maxLength} 字符`);
    }
    return value;
  };
}

function boundedInteger(min: number, max: number): PreferenceValidator {
  return value => {
    if (!/^(0|[1-9]\d*)$/.test(value)) throw new Error('偏好值必须是十进制整数');
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) throw new Error(`偏好值必须在 ${min}-${max} 之间`);
    return String(parsed);
  };
}

const PUBLIC_PREFERENCES: Readonly<Record<string, PreferenceValidator>> = Object.freeze({
  theme: enumValue(['dark', 'light', 'system']),
  font_size: enumValue(['small', 'normal', 'large']),
  ui_language: enumValue(['zh', 'en']),
  density: enumValue(['comfortable', 'compact']),
  sidebar_collapsed: enumValue(['0', '1']),
  // V6.7 K6：取值域必须与写入方/读取方一致。index.ts 读它时比的是 'exit'，
  // 设置界面写的是 'minimize'/'exit'；此前这里写成 ['0','1']，任何一次保存都会被
  // 校验拒掉，而 tray_on_close 恰在渲染层的 _silentSettingKeys 里 ⇒ **静默失败**：
  // 按钮看着选上了，实际一个字节没落库，重启后回到最小化。
  tray_on_close: enumValue(['minimize', 'exit']),
  desktop_notifications: enumValue(['0', '1']),
  page_size: boundedInteger(10, 200),
  date_format: formatPreference(['iso', 'cn', 'short', 'YYYY/MM/DD', 'DD/MM/YYYY'],
    new Map([['YYYY-MM-DD', 'iso']])),
  auto_lock_minutes: boundedInteger(0, 240),
  default_api_timeout: boundedInteger(5, 600),
  data_retention_days: boundedInteger(1, 3_650),
  steady_window_hours: boundedInteger(1, 168),
  steady_step_minutes: boundedInteger(1, 1_440),
  steady_slope_tol: boundedText(32, false),
  steady_std_tol: boundedText(32, false),
  watermark_text: boundedText(200),
  watermark_date_format: formatPreference(['cn_short', 'iso', 'slash', 'compact', 'full_cn'],
    new Map([['YYYY-MM-DD', 'iso'], ['YYYY/MM/DD', 'slash'], ['YYYY年MM月DD日', 'full_cn']])),
  graph_flow_animation: enumValue(['0', '1']),
  graph_default_process_code: boundedText(128),
});

const FORBIDDEN_CONTROL_KEYS = new Set([
  'security_profile',
  'collab_machine_signing_key_v1', 'desens_hmac_key', 'backup_password_encrypted',
  'super_dev_password_hash', 'dp_budget_daily_limit', 'dp_budget_used_today', 'dp_budget_last_date',
  'active_strategy_template_id', 'corpus_quality_weights', 'dag_topology_fusion_enabled', 'node_code_rule_json',
]);

function dynamicPreferenceValidator(key: string, actor: IpcActor): PreferenceValidator | null {
  const userPrefix = String(actor.userId);
  if (key.startsWith(`ui_state:${userPrefix}:`) && /^ui_state:\d+:[a-z0-9_-]{1,96}$/i.test(key)) return boundedText(16_384);
  if (key === `ui_last_page:${userPrefix}`) return boundedText(96);
  if (key === 'ml_schema_applied' || /^ml_schema_applied__[a-z0-9_-]{1,96}$/i.test(key)) return boundedText(65_536);
  return null;
}

function validatorFor(key: string, actor: IpcActor): PreferenceValidator {
  if (typeof key !== 'string' || key.length === 0 || key.length > 128 || FORBIDDEN_CONTROL_KEYS.has(key)
      || key.startsWith('protected_secret.')) throw new Error(`设置键 ${String(key)} 不属于公开偏好 allowlist`);
  const validator = PUBLIC_PREFERENCES[key] ?? dynamicPreferenceValidator(key, actor);
  if (!validator) throw new Error(`设置键 ${key} 不属于公开偏好 allowlist`);
  return validator;
}

// 仅作用于存量读：与主进程 Number + K5 的有效正整数相同，保留较短的旧时限。
function readIdlePreference(raw: string): string | null {
  if (raw === '0') return raw;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 && n <= 240 ? String(n) : null;
}

function readSetting(db: Database.Database, key: string): string | null {
  const row = db.prepare('SELECT setting_value FROM app_settings WHERE setting_key=?').get(key) as { setting_value: string } | undefined;
  return row?.setting_value ?? null;
}

function writeSetting(db: Database.Database, key: string, value: string): void {
  const now = new Date().toISOString();
  db.prepare(`INSERT INTO app_settings (setting_key,setting_value,updated_at) VALUES (?,?,?)
    ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value,updated_at=excluded.updated_at`)
    .run(key, value, now);
}

function requireAdmin(actor: IpcActor): void {
  if (actor.role !== 'admin') throw new Error('权限不足：受控系统参数仅限管理员');
}

export class SecurityProfileChangeError extends Error {
  constructor(readonly errorCode: 'UNAUTHORIZED' | 'PROFILE_CONFLICT' | 'PROFILE_BUSY' | 'PROFILE_READ_GRANTS', message: string) {
    super(message);
  }
}

export class SettingsControlService {
  /** 仅供主进程具名控制面在消费独立二验、确认当前会话及编排器空闲后同步调用。 */
  setSecurityProfile(actor: IpcActor, expectedProfile: SecurityProfile, profile: SecurityProfile) {
    requireAdmin(actor);
    // 仅切档需要加载能力策略；普通偏好读写不初始化能力管理器及其定时器。
    const { DEFAULT_SECURITY_PROFILE, SECURITY_PROFILE_SETTING_KEY } =
      require('../main/ipc-capabilities') as typeof import('../main/ipc-capabilities');
    const db = getDatabase();
    return db.transaction(() => {
      const admin = db.prepare(`SELECT display_name,username FROM users
        WHERE id=? AND username=? AND account_kind='human' AND is_active=1 AND role='admin'`)
        .get(actor.userId, actor.username) as { display_name: string; username: string } | undefined;
      if (!admin) throw new SecurityProfileChangeError('UNAUTHORIZED', '当前账号不具备管理员权限');
      // 只有缺行使用安装默认。未知旧值不能当成受控档，也不能借切换直接覆盖。
      const row = db.prepare('SELECT setting_value FROM app_settings WHERE setting_key=?')
        .get(SECURITY_PROFILE_SETTING_KEY) as { setting_value: string } | undefined;
      const before = row ? row.setting_value : DEFAULT_SECURITY_PROFILE;
      if ((profile !== 'single_user' && profile !== 'controlled') ||
          (before !== 'single_user' && before !== 'controlled') || expectedProfile !== before || before === profile) {
        throw new SecurityProfileChangeError('PROFILE_CONFLICT', '安全档位不一致或无效，请重新核对');
      }
      if (db.prepare("SELECT 1 FROM ml_engine_runs WHERE status='RUNNING' LIMIT 1").get()) {
        throw new SecurityProfileChangeError('PROFILE_BUSY', '数据引擎尚有运行记录，请稍后重试');
      }
      // 不替管理员更改任何具名授权，也不能通过切回单机档使旧的读表授权重新生效。
      if (profile === 'single_user' && db.prepare(
        "SELECT 1 FROM app_settings WHERE setting_key GLOB 'security.workbook_read.v1.*' LIMIT 1").get()) {
        throw new SecurityProfileChangeError('PROFILE_READ_GRANTS', '请先核对并撤销已有的本机读表授权');
      }
      const detail = JSON.stringify({ actorId: actor.userId, before, after: profile, previousDefault: !row });
      const last = db.prepare('SELECT MAX(id) AS id FROM audit_logs').get() as { id: number | null };
      writeSetting(db, SECURITY_PROFILE_SETTING_KEY, profile);
      const audit = auditRepository.writeAuditLog({
        action_code: 'SECURITY_PROFILE_CHANGED', action_target_type: 'system', action_target_id: 0,
        operator_name: admin.display_name || admin.username, detail_json: detail,
      }, db);
      if (!audit?.entry_hash || !(audit.id > (last.id ?? 0)) ||
          audit.action_code !== 'SECURITY_PROFILE_CHANGED' || audit.detail_json !== detail ||
          readSetting(db, SECURITY_PROFILE_SETTING_KEY) !== profile) {
        throw new Error('安全档位或审计未写入');
      }
      return { profile, auditId: audit.id };
    }).immediate();
  }

  listPublicPreferences(actor: IpcActor): Record<string, string> {
    const db = getDatabase();
    const rows = db.prepare('SELECT setting_key,setting_value FROM app_settings ORDER BY setting_key').all() as Array<{ setting_key: string; setting_value: string }>;
    // 两项成功读库且确实缺行时返回有效默认；损坏行不冒充默认，也不回写。
    const result: Record<string, string> = { auto_lock_minutes: '30', desktop_notifications: '1' };
    const sharedTheme = getSharedUiPreference('theme');
    for (const row of rows) {
      try {
        const validator = validatorFor(row.setting_key, actor);
        if (row.setting_key === 'auto_lock_minutes') {
          const minutes = readIdlePreference(row.setting_value);
          if (minutes === null) delete result.auto_lock_minutes;
          else result.auto_lock_minutes = minutes;
          continue;
        }
        if (row.setting_key === 'desktop_notifications') delete result.desktop_notifications;
        result[row.setting_key] = validator(row.setting_value);
      } catch { /* 非公开键和畸形旧值都不向 renderer 返回。 */ }
    }
    if (sharedTheme && ['dark', 'light', 'system'].includes(sharedTheme)) result.theme = sharedTheme;
    return result;
  }

  getPublicPreference(actor: IpcActor, key: string): string | null {
    const validate = validatorFor(key, actor);
    const value = readSetting(getDatabase(), key);
    if (key === 'auto_lock_minutes') return value === null ? '30' : readIdlePreference(value);
    if (key === 'desktop_notifications') {
      if (value === null) return '1';
      return value === '1' || value === '0' ? value : null;
    }
    if (value === null) return null;
    // 畸形格式与列表读取一致，按未设置处理；保留原值，不影响其他偏好。
    if (key === 'date_format' || key === 'watermark_date_format') {
      try { return validate(value); } catch { return null; }
    }
    return validate(value);
  }

  setPublicPreference(actor: IpcActor, key: string, value: string): true {
    const normalized = validatorFor(key, actor)(value);
    if (key === 'theme') setSharedUiPreference('theme', normalized);
    writeSetting(getDatabase(), key, normalized);
    return true;
  }

  setPublicPreferences(actor: IpcActor, input: Record<string, string>): true {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('偏好批量输入必须是对象');
    const entries = Object.entries(input);
    if (entries.length === 0 || entries.length > 32) throw new Error('偏好批量输入数量必须在 1-32 之间');
    const normalized = entries.map(([key, value]) => {
      if (typeof value !== 'string') throw new Error(`偏好值 ${key} 必须是字符串`);
      return [key, validatorFor(key, actor)(value)] as const;
    });
    getDatabase().transaction(() => normalized.forEach(([key, value]) => {
      if (key === 'theme') setSharedUiPreference('theme', value);
      writeSetting(getDatabase(), key, value);
    }))();
    return true;
  }

  getBackupPolicy(actor: IpcActor): { enabled: boolean; retention_count: number; path: string } {
    if (actor.role !== 'admin' && actor.role !== 'operator') throw new Error('未登录');
    const db = getDatabase();
    const enabled = readSetting(db, 'auto_backup_hours') === '1';
    const retention = Number(readSetting(db, 'backup_retention_count') || '7');
    return {
      enabled,
      retention_count: Number.isInteger(retention) && retention >= 1 && retention <= 100 ? retention : 7,
      path: readSetting(db, 'backup_path') || '',
    };
  }

  getCanaryMode(actor: IpcActor): 'block' | 'warn' {
    if (actor.role !== 'admin' && actor.role !== 'operator') throw new Error('未登录');
    return readSetting(getDatabase(), 'canary_mode') === 'warn' ? 'warn' : 'block';
  }

  setCanaryMode(actor: IpcActor, mode: 'block' | 'warn'): { mode: 'block' | 'warn' } {
    requireAdmin(actor);
    const db = getDatabase();
    return db.transaction(() => {
      writeSetting(db, 'canary_mode', mode);
      auditRepository.writeAuditLog({
        action_code: 'OUTBOUND_CANARY_MODE_UPDATED', action_target_type: 'system', action_target_id: 0,
        operator_name: actor.name, detail_json: JSON.stringify({ mode }),
      }, db);
      return { mode };
    })();
  }

  getCorpusQualityWeights(actor: IpcActor): string | null {
    if (actor.role !== 'admin' && actor.role !== 'operator') throw new Error('未登录');
    return readSetting(getDatabase(), 'corpus_quality_weights');
  }

  setCorpusQualityWeights(actor: IpcActor, value: string): true {
    requireAdmin(actor);
    if (typeof value !== 'string' || value.length > 8_192) throw new Error('语料质量权重参数过长');
    let parsed: unknown;
    try { parsed = JSON.parse(value); } catch { throw new Error('语料质量权重必须是 JSON'); }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('语料质量权重必须是对象');
    const entries = Object.entries(parsed as Record<string, unknown>);
    // 质量分最终会在仓储层 clamp 到 0–100；权重本身允许负值（例如 rejected/class_c
    // 的扣分项），但限制幅度，避免管理员误填极端值污染整批评分。
    if (entries.length === 0 || entries.length > 32 || entries.some(([, v]) => typeof v !== 'number' || !Number.isFinite(v) || v < -100 || v > 100)) {
      throw new Error('语料质量权重范围无效');
    }
    const db = getDatabase();
    db.transaction(() => {
      writeSetting(db, 'corpus_quality_weights', JSON.stringify(parsed));
      auditRepository.writeAuditLog({
        action_code: 'CORPUS_QUALITY_WEIGHTS_UPDATED', action_target_type: 'system', action_target_id: 0,
        operator_name: actor.name, detail_json: JSON.stringify({ keys: entries.map(([key]) => key) }),
      }, db);
    })();
    return true;
  }

  getDagFusionEnabled(actor: IpcActor): boolean {
    if (actor.role !== 'admin' && actor.role !== 'operator') throw new Error('未登录');
    return readSetting(getDatabase(), 'dag_topology_fusion_enabled') === '1';
  }

  setDagFusionEnabled(actor: IpcActor, enabled: boolean): { enabled: boolean } {
    requireAdmin(actor);
    const db = getDatabase();
    return db.transaction(() => {
      writeSetting(db, 'dag_topology_fusion_enabled', enabled ? '1' : '0');
      auditRepository.writeAuditLog({
        action_code: 'DAG_TOPOLOGY_FUSION_UPDATED', action_target_type: 'system', action_target_id: 0,
        operator_name: actor.name, detail_json: JSON.stringify({ enabled }),
      }, db);
      return { enabled };
    })();
  }

  getNodeCodeRule(actor: IpcActor): string | null {
    if (actor.role !== 'admin' && actor.role !== 'operator') throw new Error('未登录');
    return readSetting(getDatabase(), 'node_code_rule_json');
  }

  setNodeCodeRule(actor: IpcActor, value: string): true {
    requireAdmin(actor);
    if (typeof value !== 'string' || value.length > 65_536) throw new Error('节点编码规则过长');
    if (value !== '') {
      try {
        const parsed = JSON.parse(value);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('节点编码规则必须是对象');
      } catch { throw new Error('节点编码规则必须是 JSON 对象'); }
    }
    const db = getDatabase();
    db.transaction(() => {
      writeSetting(db, 'node_code_rule_json', value);
      auditRepository.writeAuditLog({
        action_code: 'NODE_CODE_RULE_UPDATED', action_target_type: 'system', action_target_id: 0,
        operator_name: actor.name, detail_json: JSON.stringify({ cleared: value === '' }),
      }, db);
    })();
    return true;
  }

  setBackupPolicy(actor: IpcActor, input: { enabled: boolean; retention_count: number; path: string }): { enabled: boolean; retention_count: number; path: string } {
    requireAdmin(actor);
    if (typeof input?.enabled !== 'boolean' || !Number.isInteger(input?.retention_count)
        || input.retention_count < 1 || input.retention_count > 100 || typeof input?.path !== 'string'
        || input.path.length > 1024 || input.path.includes('\0')) throw new Error('自动备份策略参数无效');
    const db = getDatabase();
    return db.transaction(() => {
      writeSetting(db, 'auto_backup_hours', input.enabled ? '1' : '0');
      writeSetting(db, 'backup_retention_count', String(input.retention_count));
      writeSetting(db, 'backup_path', input.path);
      auditRepository.writeAuditLog({
        action_code: 'BACKUP_POLICY_UPDATED', action_target_type: 'system', action_target_id: 0,
        operator_name: actor.name,
        detail_json: JSON.stringify({ enabled: input.enabled, retention_count: input.retention_count, has_custom_path: input.path.length > 0 }),
      }, db);
      return input;
    })();
  }

  setDpBudgetLimit(actor: IpcActor, limit: number): { limit: number } {
    requireAdmin(actor);
    if (!Number.isInteger(limit) || limit < 1 || limit > 10_000) throw new Error('DP 预算上限必须为 1-10000 的整数');
    const db = getDatabase();
    return db.transaction(() => {
      writeSetting(db, 'dp_budget_daily_limit', String(limit));
      auditRepository.writeAuditLog({
        action_code: 'DP_BUDGET_LIMIT_UPDATED', action_target_type: 'system', action_target_id: 0,
        operator_name: actor.name, detail_json: JSON.stringify({ limit }),
      }, db);
      return { limit };
    })();
  }
}

export const settingsControlService = new SettingsControlService();
