/**
 * V6.8 Z1 ㊿ · R13（2026-09-28 负责人裁定）：R12「单机产品不设第二审批人」推广到模型治理。
 *
 * 库层有三道把「模型训练者」与「验证 / 激活者」强行拆开的触发器（v072 建、v073 重建过冲突职责那道）：
 *   - trg_model_trainer_not_validator：训练者不得作为验证人落库；
 *   - trg_model_trainer_not_activator：训练者不得作为激活人落库；
 *   - trg_governance_conflicting_model_duties：同一人不得同时持有「模型训练员」与「模型验证员 / 模型激活员」职责。
 * 单人装机时模型因此永远停在候选、上岗链不可达。服务层同步改为「放行并如实记录本人复核」（审计 review_independence、
 * 注册表清单 self_review_steps、界面标注），客观质量门（数据资格、时间外 / 批次外验证、OOD、工程精度、Shadow）不变。
 *
 * 只动模型治理这三道；配置变更集的作者≠复核人（trg_config_changeset_no_self_review）与正式衡算模型双人复核不在本裁定范围，保留。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';

const DROPPED = ['trg_model_trainer_not_validator', 'trg_model_trainer_not_activator', 'trg_governance_conflicting_model_duties'];

function install(db: Database.Database): void {
  for (const name of DROPPED) db.exec(`DROP TRIGGER IF EXISTS ${name}`);
}

function verify(db: Database.Database): void {
  for (const name of DROPPED) {
    const left = db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name=?").get(name);
    if (left) throw new MigrationError(`[v106] 触发器 ${name} 仍在，R13 单人上岗链会被库层挡下`);
  }
}

export function migrateV106ForTest(db: Database.Database): void {
  install(db);
  verify(db);
}

/** 回到 v105：按 v072 / v073 的现行定义重建三道触发器（表不存在时跳过对应触发器由调用方保证，这里按完整库回放）。 */
export const V106_REVERSE_SQL = `
  CREATE TRIGGER IF NOT EXISTS trg_model_trainer_not_validator
    BEFORE UPDATE OF validated_by_user_id ON ml_model_registry
    WHEN NEW.validated_by_user_id IS NOT NULL AND NEW.validated_by_user_id=(
      SELECT created_by_user_id FROM model_training_runs WHERE id=NEW.training_run_evidence_id
    ) BEGIN SELECT RAISE(ABORT, 'GOV_TRAINER_VALIDATOR_SEPARATION'); END;
  CREATE TRIGGER IF NOT EXISTS trg_model_trainer_not_activator
    BEFORE UPDATE OF activated_by_user_id ON ml_model_registry
    WHEN NEW.activated_by_user_id IS NOT NULL AND NEW.activated_by_user_id=(
      SELECT created_by_user_id FROM model_training_runs WHERE id=NEW.training_run_evidence_id
    ) BEGIN SELECT RAISE(ABORT, 'GOV_TRAINER_ACTIVATOR_SEPARATION'); END;
  CREATE TRIGGER IF NOT EXISTS trg_governance_conflicting_model_duties
    BEFORE INSERT ON governance_acl_grants
    WHEN (
      NEW.business_duty='MODEL_TRAINER' AND EXISTS (
        SELECT 1 FROM governance_acl_grants g WHERE g.user_id=NEW.user_id AND g.revoked_at IS NULL
          AND g.business_duty IN ('MODEL_VALIDATOR','MODEL_ACTIVATOR')
      )
    ) OR (
      NEW.business_duty IN ('MODEL_VALIDATOR','MODEL_ACTIVATOR') AND EXISTS (
        SELECT 1 FROM governance_acl_grants g WHERE g.user_id=NEW.user_id AND g.revoked_at IS NULL
          AND g.business_duty='MODEL_TRAINER'
      )
    ) BEGIN SELECT RAISE(ABORT, 'GOV_CONFLICTING_MODEL_DUTIES'); END;
`;

export const migration: VersionedMigration = {
  version: 106,
  label: 'V6.8 Z1 R13：模型治理不设第二审批人（撤除训练者≠验证 / 激活者与冲突职责三道库层触发器）',
  statements: [],
  run: db => db.transaction(() => {
    install(db);
    verify(db);
  })(),
};
