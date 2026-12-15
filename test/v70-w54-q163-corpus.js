'use strict';

// node test/v70-w54-q163-corpus.js（先编译主进程）。只替代 Electron 窗口/对话框；
// 真实 SQLite 迁移、状态机、反馈工作流、审核、导出代码；合成临时库，不调用/训练模型。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const fixture = require('./fixtures/q163-corpus');

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-q163-'));
  const electron = require.resolve('electron');
  const prior = require.cache[electron], handlers = new Map();
  let dbMod, auth = 0, count = 0;
  const out = path.join(root, 'synthetic.jsonl');
  require.cache[electron] = { id: electron, filename: electron, loaded: true, exports: {
    app: { getPath: () => root }, Notification: { isSupported: () => false },
    ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
    dialog: { showSaveDialog: async () => ({ filePath: out, canceled: false }) },
  } };
  try {
    dbMod = require('../dist/main/database');
    const db = dbMod.initDatabase(path.join(root, 'synthetic.db'));
    const { distillationCorpusRepository: repo, DEFAULT_CORPUS_QUALITY_WEIGHTS } =
      require('../dist/repositories/distillation-corpus-repository');
    const { fewShotBankService: bank } = require('../dist/services/few-shot-bank-service');
    const { dpoJudgeService: judge } = require('../dist/services/dpo-judge-service');
    const { registerPhase8Handlers } = require('../dist/main/ipc/phase8');
    registerPhase8Handlers({
      mainWindowId: 9, requireAuth() { auth++; },
      currentUser: () => ({ display_name: 'SYNTHETIC-A', role: 'admin' }),
      assertSafeFilePath(p) { assert.equal(p, out); },
    });
    const event = { sender: { id: 9 } };
    const invoke = (key, ...args) => handlers.get('corpus:' + key)(event, ...args);
    const make = (task_id, params = {}) => {
      const e = repo.create({
        task_id, task_type: 'q163', usable_for_sft: true, usable_for_dpo: true, usable_for_fewshot: true,
        desensitized_prompt: 'question', cloud_response_full: 'response', candidate_a: 'alpha',
        candidate_b: 'beta', preferred_label: 'a', fewshot_question: 'Q', fewshot_answer: 'A', ...params,
      });
      repo.setFeatureVector(e.corpus_uuid, '{"x":1}');
      return e.corpus_uuid;
    };
    const includes = (rows, uuid) => rows.some(e => e.corpus_uuid === uuid);
    function expect(uuid, allowed, label) {
      const l = repo.list({ validated_only: true, limit: 200 });
      const record = repo.getByUuid(uuid);
      assert.equal(record.validated, Number(allowed), label + '/detail');
      if (record.task_id != null) {
        assert.equal(repo.listByTask(record.task_id).find(e => e.corpus_uuid === uuid).validated,
          Number(allowed), label + '/task');
      }
      assert.equal(includes(l.entries, uuid), allowed, label + '/valid');
      assert.equal(l.total, l.entries.length, label + '/count');
      assert.equal(includes(repo.exportSFT(), uuid), allowed, label + '/SFT');
      assert.equal(includes(repo.exportDPO(), uuid), allowed, label + '/DPO');
      assert.equal(includes(repo.listFewShotWithVectors({ code: 'Q163_A' }), uuid), allowed, label + '/vector');
      assert.equal(includes(repo.listFewShotWithVectors({ code: 'Q163_B' }), uuid), false, label + '/other');
      assert.equal(includes(bank.retrieve('q163', 100).examples, uuid), allowed, label + '/fallback');
      console.log('PASS', ++count, label);
    }

    // 原反例：未定稿，无建议，无反馈，管理员手标。错误窗口与正确窗口都不能放行。
    const empty = Number(db.prepare(`INSERT INTO analysis_tasks
      (task_code,task_name,task_type,creator_name,target_summary,process_code,task_status)
      VALUES ('EMPTY','Q163','review_diagnosis','test','test','Q163_A','awaiting_expert_decision')`).run().lastInsertRowid);
    const old = make(empty);
    assert.equal(handlers.get('corpus:validate')({ sender: { id: 10 } }, old, 'ignored').ok, false);
    assert.equal(invoke('validate', old, 'ignored').ok, false);
    assert.equal(auth, 1);
    assert.equal(bank.validateEntry(old, 'admin'), false);
    expect(old, false, 'no decision / no feedback / admin');
    db.prepare("UPDATE distillation_corpus SET validated=1,validated_by='legacy',quality_score=100 WHERE corpus_uuid=?").run(old);
    assert.equal(invoke('updatePreference', old, 'b').ok, true);
    repo.recalcQualityScores({ ...DEFAULT_CORPUS_QUALITY_WEIGHTS, base: 100 });
    assert.equal(repo.getByUuid(old).quality_score, 100);
    assert.equal(repo.getByUuid(old).validated_by, 'legacy');
    assert.equal(repo.markAsRagRule(old, 'local', 'test'), true);
    assert.ok(includes(repo.list({ usable_for_rag: true }).entries, old));
    assert.ok(includes(judge.getDPOPairs('q163'), old)); // 管理查阅不等于训练导出
    expect(old, false, 'legacy mark + preference + score 100 + RAG readable');
    expect(make(undefined), false, 'unbound corpus');

    const t = fixture.prepareDecision(db);
    const uuid = make(t.tid);
    fixture.finalize(t.tid);
    expect(uuid, false, 'finalized / no feedback');
    const fb = fixture.submitFeedback(t);
    assert.equal(fb.feedback_evidence_status, 'COMPLETE');
    db.pragma('query_only = ON');
    expect(uuid, true, 'accepted / COMPLETE / real zero / no manual mark / read only');
    assert.equal(repo.countEligibleForProcess('Q163_A'), 1);
    assert.equal(repo.countEligibleForProcess('Q163_B'), 0);
    assert.equal(repo.getStats().sft_validated, 1);
    assert.equal(repo.getStats().dpo_validated, 1);
    assert.equal(repo.flywheelStats().validated, 1);
    assert.equal(repo.list({ validated_only: true, offset: 1 }).entries.length, 0);
    db.pragma('query_only = OFF');
    assert.equal(invoke('validate', uuid, 'forged').ok, true);
    assert.equal(repo.getByUuid(uuid).validated_by, 'SYNTHETIC-A');
    for (const key of ['exportSFT','exportDPO']) {
      const result = await invoke(key);
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(result.data.count, 1);
      const row = JSON.parse(fs.readFileSync(out, 'utf8'));
      if (key === 'exportSFT') assert.deepEqual(row, { instruction: 'question', input: '', output: 'response' });
      else assert.deepEqual(row, { prompt: 'question', chosen: 'alpha', rejected: 'beta' });
    }
    assert.equal(db.prepare("SELECT count(*) n FROM audit_logs WHERE action_code='CORPUS_VALIDATED'").get().n, 1);
    console.log('PASS', ++count, 'real IPC handler exports / file rows / owner / audit / counters');

    function mutation(label, sql, value, allowed = false) {
      db.exec('SAVEPOINT q163_probe');
      try {
        db.prepare(sql).run(value);
        expect(uuid, allowed, label);
        if (!allowed) {
          assert.equal(repo.validate(uuid, 'bypass'), false);
          assert.equal(repo.countEligibleForProcess('Q163_A'), 0);
          assert.equal(repo.getStats().sft_validated, 0);
          assert.equal(repo.getStats().dpo_validated, 0);
          assert.equal(repo.flywheelStats().validated, 0);
        }
      } finally { db.exec('ROLLBACK TO q163_probe; RELEASE q163_probe'); }
    }
    for (const stage of ['reviewing','review_completed','archived','draft','decision_finalized']) {
      mutation('stage=' + stage, 'UPDATE analysis_tasks SET task_status=? WHERE id=' + t.tid, stage,
        ['reviewing','review_completed','archived'].includes(stage));
    }
    mutation('recycle bin', 'UPDATE analysis_tasks SET is_archived=1 WHERE id=?', t.tid);
    mutation('batch changed', "UPDATE analysis_tasks SET production_batch_id='else' WHERE id=?", t.tid);
    mutation('pending', "UPDATE recommendations SET expert_decision_status='pending' WHERE id=?", t.rid);
    mutation('all rejected', "UPDATE recommendations SET expert_decision_status='rejected' WHERE id=?", t.rid);
    mutation('malformed JSON', "UPDATE execution_feedbacks SET actual_energy_json='{' WHERE id=?", fb.id);
    mutation('changed observation', "UPDATE execution_feedbacks SET actual_revenue=8 WHERE id=?", fb.id);
    mutation('changed summary', "UPDATE execution_feedbacks SET actual_result_summary='changed' WHERE id=?", fb.id);
    mutation('missing workflow receipt', "DELETE FROM workflow_action_logs WHERE entity_id=? AND action='submit_execution_feedback'", t.tid);
    mutation('newest is incomplete', "INSERT INTO execution_feedbacks(task_id,feedback_user,sample_class) VALUES (?,'test','A')", t.tid);
    mutation('sensitive', 'UPDATE distillation_corpus SET contains_raw_check=1 WHERE corpus_uuid=?', uuid);
    mutation('not redacted', "UPDATE distillation_corpus SET desens_state='raw' WHERE corpus_uuid=?", uuid);
    mutation('synthetic set', "UPDATE analysis_tasks SET data_origin='SYNTHETIC_DEMO' WHERE id=?", t.tid);
    mutation('stale snapshot', "UPDATE distillation_corpus SET snapshot_id='missing' WHERE corpus_uuid=?", uuid);
    repo.recalcQualityScores({ ...DEFAULT_CORPUS_QUALITY_WEIGHTS, base: -1000 });
    assert.equal(repo.getByUuid(uuid).quality_score, 0);
    assert.equal(includes(repo.exportSFT(1), uuid), false);
    assert.equal(includes(repo.exportDPO(1), uuid), false);
    expect(uuid, true, 're-score 0 / eligible / optional minScore separate');

    for (const [status, changes, ok, label] of [
      ['accepted', { actual_revenue: null }, false, 'missing revenue / A is not enough'],
      ['accepted', { abort_reason: 'aborted' }, false, 'aborted'],
      ['rejected', {}, false, 'feedback for rejected recommendation'],
      ['partially_accepted', {}, true, 'partial adoption / COMPLETE'],
      ['accepted', { recommendation_id: null }, true, 'task-level COMPLETE / accepted'],
    ]) {
      const r = fixture.prepareDecision(db, null, status);
      fixture.finalize(r.tid);
      fixture.submitFeedback(r, changes);
      db.prepare("UPDATE execution_feedbacks SET sample_class='A' WHERE task_id=?").run(r.tid);
      expect(make(r.tid), ok, label);
    }
    const n = repo.countEligibleForProcess('Q163_A');
    make(t.tid);
    const sameBatch = fixture.prepareDecision(db);
    db.prepare('UPDATE analysis_tasks SET production_batch_id=? WHERE id=?').run(t.batch, sameBatch.tid);
    fixture.finalize(sameBatch.tid);
    fixture.submitFeedback({ ...sameBatch, batch: t.batch });
    make(sameBatch.tid);
    const fewOnly = fixture.qualify(db);
    make(fewOnly, { usable_for_dpo: false, usable_for_sft: false });
    assert.equal(repo.countEligibleForProcess('Q163_A'), n);
    console.log('PASS', ++count, 'distinct tasks and batches / only export purposes');
    const normalUI = fixture.prepareDecision(db);
    fixture.finalize(normalUI.tid);
    const { executionFeedbackWorkflowService } = require('../dist/services/execution-feedback-workflow-service');
    const receipt = executionFeedbackWorkflowService.submit({
      task_id: normalUI.tid, actual_execution_note: 'ok', actual_result_summary: 'ok',
      deviation_reason: null, actual_values_json: '{"x":0}',
    }, { name: 'Q163', userId: null, role: 'operator' });
    assert.equal(receipt.feedback.feedback_evidence_status, 'PARTIAL');
    expect(make(normalUI.tid), false, 'summary and ordinary actual values alone are partial');
    const noPair = make(t.tid, { preferred_label: undefined });
    assert.equal(includes(repo.exportDPO(), noPair), false);
    assert.ok(repo.updatePreference(noPair, 'b'));
    assert.equal(repo.exportDPO().find(row => row.corpus_uuid === noPair).chosen, 'beta');
    const rag = make(t.tid, { usable_for_sft: false, usable_for_dpo: false, usable_for_fewshot: false, usable_for_rag: true });
    expect(rag, false, 'RAG only remains separate / no training');
    assert.ok(includes(repo.list({ usable_for_rag: true }).entries, rag));
    console.log('Q163 PASS groups=' + count + ' realTraining=0 externalCalls=0');
  } finally {
    await new Promise(resolve => setImmediate(resolve));
    if (dbMod) dbMod.closeDatabase();
    if (prior) require.cache[electron] = prior; else delete require.cache[electron];
    fs.rmSync(root, { recursive: true, force: true });
  }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
