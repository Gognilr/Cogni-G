/**
 * 提示词「出厂版本」机制（V6.8 S1-9 / R23）。
 *
 * 出厂模板由我们维护、随软件发布；客户修改后另存为「本厂版本」（`prompt:createVersion`，非出厂）。
 * 出厂版本沿用 `prompt_template_versions.is_system_seed = 1`，并在 `version_note` 里写「出厂版本 rN」作版本号
 * （历史首版 `系统默认首版模板` 视为 r1）——不新增数据库列，不需要迁移。
 *
 * 软件升级带来更高的出厂版本号时：
 *   · 插入新的出厂版本（旧出厂版本原样保留，历史调用记录仍能对上）；
 *   · 若该模板当前激活的是出厂版本 → 自动切到新版本；
 *   · 若当前激活的是客户自建版本 → **不切换、不覆盖**，只在提示词页顶部提示「有新的出厂版本，可对比后决定」，
 *     客户点「知道了」后不再提示（同一出厂版本号只提示一次）；
 *   · 「恢复出厂」= 激活最新出厂版本，客户的版本全部保留。
 *
 * 每次启动仍会刷新**所有**出厂版本的数据段与输出段（解析协议，不是文风）——已装机客户也必须拿到输出结构修正；
 * 角色 / 任务 / 推理段属于文风，只随新出厂版本走，绝不改写既有版本。
 */
import { getDatabase } from '../main/database';
import { promptTemplateRepository } from '../repositories/prompt-template-repository';
import { settingsRepository } from '../repositories/settings-repository';

export const FACTORY_NOTE_PREFIX = '出厂版本 r';

export interface FactorySeed {
  template_code: string;
  /** 出厂版本号，缺省为 1（首版）。 */
  factory_revision?: number;
  role_prompt: string;
  task_prompt: string;
  data_prompt: string;
  reasoning_prompt: string;
  output_prompt: string;
}

interface VersionRow {
  template_code: string;
  version_no: string;
  is_system_seed: number;
  version_note: string | null;
}

/** 出厂版本号：非出厂版本返回 null；无法解析的出厂版本按 r1 处理。 */
export function factoryRevisionOf(row: Pick<VersionRow, 'is_system_seed' | 'version_note'>): number | null {
  if (!row.is_system_seed) return null;
  const note = String(row.version_note || '');
  const match = note.startsWith(FACTORY_NOTE_PREFIX) ? /^出厂版本 r(\d+)/.exec(note) : null;
  if (match) return parseInt(match[1], 10);
  // 历史首版（「系统默认首版模板」）与其它无法解析的出厂版本一律视为 r1
  return 1;
}

export function factoryVersionNote(revision: number): string {
  return `${FACTORY_NOTE_PREFIX}${revision}`;
}

function versionsOf(templateCode: string): VersionRow[] {
  return getDatabase().prepare(
    'SELECT template_code, version_no, is_system_seed, version_note FROM prompt_template_versions WHERE template_code = ?'
  ).all(templateCode) as VersionRow[];
}

function versionNumber(versionNo: string): number {
  const n = parseInt(String(versionNo).replace(/^v/i, ''), 10);
  return Number.isFinite(n) ? n : 0;
}

/** 最新出厂版本（按出厂版本号，其次版本序号）。 */
export function latestFactoryVersion(templateCode: string): { version_no: string; revision: number } | null {
  let best: { version_no: string; revision: number } | null = null;
  for (const row of versionsOf(templateCode)) {
    const revision = factoryRevisionOf(row);
    if (revision == null) continue;
    if (!best || revision > best.revision || (revision === best.revision && versionNumber(row.version_no) > versionNumber(best.version_no))) {
      best = { version_no: row.version_no, revision };
    }
  }
  return best;
}

export interface FactoryUpgradeResult {
  template_code: string;
  inserted_version_no: string | null;
  switched_active: boolean;
  kept_custom_active: boolean;
}

/**
 * 启动时调用：对每个已存在的模板，按需插入新出厂版本并决定是否自动切换；同时刷新全部出厂版本的数据段与输出段。
 * 模板不存在的（新库首次播种）由 createSeedVersion 直接写入最新出厂版本，这里不处理。
 */
export function ensureFactoryPromptRevisions(seeds: FactorySeed[]): FactoryUpgradeResult[] {
  const db = getDatabase();
  const results: FactoryUpgradeResult[] = [];
  for (const seed of seeds) {
    const template = promptTemplateRepository.getPromptTemplateDetail(seed.template_code);
    if (!template) continue;
    const target = seed.factory_revision ?? 1;
    const latest = latestFactoryVersion(seed.template_code);
    let inserted: string | null = null;
    let switched = false;
    let keptCustom = false;

    if (!latest || latest.revision < target) {
      const maxNo = versionsOf(seed.template_code).reduce((max, row) => Math.max(max, versionNumber(row.version_no)), 0);
      inserted = `v${maxNo + 1}`;
      const now = new Date().toISOString();
      const run = db.transaction(() => {
        db.prepare(`
          INSERT INTO prompt_template_versions (template_code, version_no, role_prompt, task_prompt, data_prompt,
            reasoning_prompt, output_prompt, extra_prompt, version_note, created_by, created_at,
            is_system_seed, source_version_no, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, 'system', ?, 1, ?, ?)
        `).run(seed.template_code, inserted, seed.role_prompt, seed.task_prompt, seed.data_prompt,
          seed.reasoning_prompt, seed.output_prompt, factoryVersionNote(target), now, latest ? latest.version_no : null, now);
        const active = versionsOf(seed.template_code).find(row => row.version_no === template.active_version_no);
        if (active && active.is_system_seed) {
          promptTemplateRepository.activatePromptTemplateVersion(seed.template_code, inserted as string);
          switched = true;
        } else {
          keptCustom = true;
        }
      });
      run();
    }
    results.push({ template_code: seed.template_code, inserted_version_no: inserted, switched_active: switched, kept_custom_active: keptCustom });

    // 数据段 / 输出段是解析协议：所有出厂版本每次启动都刷新（角色 / 任务 / 推理段不动）
    db.prepare(`
      UPDATE prompt_template_versions SET output_prompt = ?, data_prompt = ?, updated_at = ?
      WHERE template_code = ? AND is_system_seed = 1
    `).run(seed.output_prompt, seed.data_prompt, new Date().toISOString(), seed.template_code);
  }
  return results;
}

const ACK_KEY_PREFIX = 'prompt_factory_notice_ack:';

export interface FactoryNotice {
  template_code: string;
  template_name: string;
  active_version_no: string;
  latest_factory_version_no: string;
  latest_factory_revision: number;
}

/**
 * 需要在提示词页顶部提示的模板：当前激活的是客户自建版本，且有客户尚未确认过的更高出厂版本号。
 * 出厂版本号只会随软件升级增加；客户点「知道了」后同一版本号不再提示。
 */
export function listFactoryNotices(): FactoryNotice[] {
  const notices: FactoryNotice[] = [];
  for (const template of promptTemplateRepository.listPromptTemplates()) {
    const rows = versionsOf(template.template_code);
    const active = rows.find(row => row.version_no === template.active_version_no);
    if (!active || active.is_system_seed) continue;
    const latest = latestFactoryVersion(template.template_code);
    if (!latest || latest.revision <= 1) continue;
    const acked = parseInt(settingsRepository.get(ACK_KEY_PREFIX + template.template_code) || '0', 10) || 0;
    if (acked >= latest.revision) continue;
    notices.push({
      template_code: template.template_code,
      template_name: template.template_name,
      active_version_no: template.active_version_no,
      latest_factory_version_no: latest.version_no,
      latest_factory_revision: latest.revision,
    });
  }
  return notices;
}

/** 客户点「知道了」：记下已确认的出厂版本号（不改变任何模板）。 */
export function ackFactoryNotices(): number {
  let count = 0;
  for (const notice of listFactoryNotices()) {
    settingsRepository.set(ACK_KEY_PREFIX + notice.template_code, String(notice.latest_factory_revision));
    count++;
  }
  return count;
}

/** 恢复出厂：激活最新出厂版本，客户的版本全部保留。没有出厂版本时返回 null。 */
export function restoreFactoryVersion(templateCode: string): { template_code: string; version_no: string } | null {
  const latest = latestFactoryVersion(templateCode);
  if (!latest) return null;
  const activated = promptTemplateRepository.activatePromptTemplateVersion(templateCode, latest.version_no);
  return activated ? { template_code: templateCode, version_no: latest.version_no } : null;
}
