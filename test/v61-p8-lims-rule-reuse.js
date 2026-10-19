'use strict';

/* V6.1 P8：LIMS 必须按受控来源强指纹复用已审批 mapping revision。 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v61-p8-lims-'));
  let database;
  try {
    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 'p8-lims.db'));
    const db = database.getDatabase();
    const { limsImportService } = require(path.join(root, 'dist', 'services', 'lims-import-service'));
    const { computeAutomaticMappingHeaderFingerprint } = require(
      path.join(root, 'dist', 'services', 'automatic-mapping-decision-service'),
    );

    db.prepare(`INSERT INTO process_defs(process_code,process_name)
      VALUES ('P8-LIMS','P8 LIMS 工艺')`).run();
    db.prepare(`INSERT INTO field_dictionary
      (field_code,field_name,data_type,field_category,unit,process_code)
      VALUES ('p8_lims_moisture','P8 水分','number','quality','%','P8-LIMS')`).run();
    db.prepare(`INSERT INTO field_dictionary
      (field_code,field_name,data_type,field_category,unit,process_code)
      VALUES ('p8_lims_wrong','P8 错误字段','number','quality','%','P8-LIMS')`).run();

    const csv = path.join(dir, 'lims-rule-second.csv');
    const headers = [
      'sample_no', 'sampled_at', 'tested_at', 'review_status',
      'method_no', 'item_name', 'value', 'unit',
    ];
    fs.writeFileSync(csv, [
      headers.join(','),
      'S-P8-001,2026-07-30 08:00:00,2026-07-30 09:00:00,approved,M-P8,Moisture,0.42,%',
    ].join('\n'), 'utf8');
    const fingerprint = computeAutomaticMappingHeaderFingerprint(headers);
    const profileId = '99999999-9999-4999-8999-999999999999';
    const now = '2026-07-30T08:00:00.000Z';
    db.prepare(`INSERT INTO source_profiles (
      profile_id,version,revision,source_system_code,source_system_name,process_code,
      file_name_regex,adapter_kind,layout,header_row,header_fingerprint_sha256,
      default_timezone,status,current_mapping_revision,created_by_user_id,created_by_name,
      approved_by_user_id,approved_by_name,approved_at,created_at,updated_at
    ) VALUES (?,1,1,'LIMS-P8','P8 LIMS','P8-LIMS','^lims-rule-.*\\.csv$','lims','table',1,?,
      'Asia/Tokyo','approved',1,1,'P8 管理员',1,'P8 管理员',?,?,?)`).run(
      profileId, fingerprint, now, now, now,
    );
    const snapshot = crypto.createHash('sha256').update('p8-lims-approved-revision').digest('hex');
    db.prepare(`INSERT INTO source_profile_mapping_revisions
      (profile_id,profile_version,mapping_revision,status,snapshot_sha256,mapping_count,
       approved_by_user_id,approved_by_name,approved_at,created_at)
      VALUES (?,1,1,'approved',?,1,1,'P8 管理员',?,?)`).run(
      profileId, snapshot, now, now,
    );
    db.prepare(`INSERT INTO source_profile_mappings
      (mapping_id,profile_id,profile_version,mapping_revision,process_code,raw_tag,
       raw_tag_normalized,field_code,scale_factor,offset_value,source_unit,target_unit,created_at)
      VALUES ('p8-lims-map-1',?,1,1,'P8-LIMS','Moisture','MOISTURE',
        'p8_lims_moisture',1,0,'%','%',?)`).run(profileId, now);

    const preview = await limsImportService.preview(csv, {}, 'P8-LIMS');
    assert.deepStrictEqual({
      outcome: preview.mappingResolution.outcome,
      profileId: preview.mappingResolution.profileId,
      revision: preview.mappingResolution.mappingRevision,
      approved: preview.mappingResolution.approvedMappingsApplied,
      records: preview.mapped.records.length,
      unmapped: preview.mapped.unmapped.length,
      fieldCode: preview.mapped.records[0] && preview.mapped.records[0].fieldCode,
    }, {
      outcome: 'MATCHED',
      profileId,
      revision: 1,
      approved: 1,
      records: 1,
      unmapped: 0,
      fieldCode: 'p8_lims_moisture',
    }, '同来源后续 LIMS 文件必须自动复用当前已审批 revision');

    await assert.rejects(
      () => limsImportService.preview(
        csv,
        { Moisture: { field_code: 'p8_lims_wrong' } },
        'P8-LIMS',
      ),
      error => error && error.errorCode === 'LIMS_APPROVED_MAPPING_CONFLICT',
      '本次会话选择不得覆盖已审批来源规则',
    );

    const imported = await limsImportService.importFile({
      filePath: csv,
      mappings: {},
      operatorName: 'P8 操作员',
      processCode: 'P8-LIMS',
    });
    assert.strictEqual(imported.inserted, 1);
    assert.strictEqual(
      db.prepare(`SELECT f.field_code FROM historian_observation_sources s
        JOIN historian_field_keys f ON f.field_id=s.field_id WHERE s.batch_id=?`).get(imported.batchId).field_code,
      'p8_lims_moisture',
      '正式导入必须与预览使用同一受控规则解析结果',
    );
    console.log('v61-p8-lims-rule-reuse: 3/3 passed');
  } finally {
    try { database && database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch(error => {
  console.error(error);
  app.exit(1);
});
