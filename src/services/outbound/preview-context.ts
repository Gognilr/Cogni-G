import { getDatabase } from '../../main/database';
import type { OutboundPreviewFieldMapping } from '../../main/outbound-preview-approval';
import { semanticHashRef } from '../../shared/contracts/canonical-hash';
import { desensitizationPipeline } from '../desensitization-pipeline';

/** Reuse the normal projection and discard its scratch mappings after assembling the local preview. */
export function withTransientOutboundPreview<T>(build: () => T): T {
  const discard = Symbol('outbound-preview');
  let preview!: T;
  try {
    getDatabase().transaction(() => {
      preview = build();
      throw discard;
    })();
  } catch (error) {
    if (error !== discard) throw error;
  }
  return preview;
}

export function outboundPolicyVersion(session: { taskType: string; activeStrategyTemplateId: number | null }): string {
  const db = getDatabase();
  const tableRows = (table: string, orderBy: string): unknown[] => {
    const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
    return exists ? db.prepare(`SELECT * FROM ${table} ORDER BY ${orderBy}`).all() : [];
  };
  const policyState = {
    task_type: session.taskType,
    active_strategy_template_id: session.activeStrategyTemplateId,
    rules: tableRows('desensitization_rules', 'id'),
    templates: tableRows('desensitization_strategy_templates', 'id'),
    activations: tableRows('strategy_template_activations', 'task_type'),
    field_classifications: tableRows('field_classification', 'field_code'),
  };
  return semanticHashRef('outbound.policy', policyState);
}

export function outboundFieldMappings(taskId: number): OutboundPreviewFieldMapping[] {
  const rows = getDatabase().prepare(`SELECT target_field_category, original_field_code, original_field_name,
      original_value, desensitized_value, strategy_type
    FROM task_field_mappings WHERE task_id=? AND strategy_type != 'FIELD_ALIAS' ORDER BY id`)
    .all(taskId) as Array<{
      target_field_category: string; original_field_code: string; original_field_name: string;
      original_value: string | null; desensitized_value: string; strategy_type: string;
    }>;
  return rows.map(row => ({
    category: row.target_field_category,
    field_code: row.original_field_code,
    field_name: row.original_field_name,
    // V6.8 Z1 ⑱：映射表里本地原值是加密存储的；C2 预览「本地原文和值」要给操作员看明文，
    // 此前直接展示 enc:… 密文，逐项核对无从下手。解密只在本机、只进预览，不进出境正文。
    local_value: row.original_value ? desensitizationPipeline.decryptFieldValue(row.original_value) : row.original_value,
    outbound_value: row.desensitized_value,
    policy: row.strategy_type,
  }));
}

