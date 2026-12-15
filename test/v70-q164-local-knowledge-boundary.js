'use strict';
// Q164 · 只在临时进程里构建合成请求；替代本机检索入口，不启动侧车、不调用模型。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { app } = require('electron');
const scratch = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'cogni-q164-'));
app.setPath('userData', scratch);

async function checkBoundary(db) {
  const builder = require('../dist/services/outbound/outbound-request-builder');
  const { promptRenderingService: renderer } = require('../dist/services/prompt-rendering-service');
  const { mlBridgeService: bridge } = require('../dist/services/ml-bridge-service');
  const { localKnowledgeRepository: docs } = require('../dist/repositories/local-knowledge-repository');
  const { processRepository } = require('../dist/repositories/process-repository');
  const { taskContextBuilder } = require('../dist/services/task-context-builder');

  db.prepare("INSERT INTO process_defs(process_code,process_name,is_builtin) VALUES('q164_fixture','合成工艺',1)").run();
  const taskId = Number(db.prepare(`INSERT INTO analysis_tasks
    (task_code, task_name, task_type, task_source, process_code, creator_name, target_summary)
    VALUES ('Q164','合成任务','target_achievement','manual','q164_fixture','合成','合成目标')`).run().lastInsertRowid);
  const taskDetail = processRepository.getTaskDetail(taskId);
  const version = {
    template_code: 'Q164', version_no: '1', role_prompt: '示例角色 {{industry_ref_knowledge}}',
    task_prompt: '示例目标 {{plant_doc_evidence}}', data_prompt: '{{security_context}}',
    reasoning_prompt: '示例分析 {{industry_ref_knowledge}}', output_prompt: '示例输出 {{plant_doc_evidence}}',
  };
  const input = { taskId, task: taskDetail.task, taskDetail, activeVersion: version, modelType: 'stub',
    isLocalProvider: false, contextPackage: taskContextBuilder.build(taskDetail),
    mlPrediction: null, ruleResult: { passed: true, violations: [], summary: '' } };
  const rows = ['plant_doc', 'industry_ref'].map((doc_class, i) => ({
    doc_class, doc_uuid: 'Q164FakeId' + i, title: 'Q164FakeTitle' + i,
    citation_label: 'Q164FakeRef' + i, content_full: 'Q164FakeText' + i,
  }));
  const reads = [];
  const [callRag, getDocs, render] = [bridge.callRag, docs.getDocsByVectorIds, renderer.renderTemplate];
  const forwarded = [];
  try {
    bridge.callRag = async action => {
      reads.push(action);
      return { results: rows.map(r => ({ vector_id: r.doc_uuid, score: 1 })) };
    };
    docs.getDocsByVectorIds = ids => { reads.push(ids); return rows; };
    renderer.renderTemplate = function (...args) {
      forwarded.push(args[5]);
      return render.apply(this, args);
    };
    const cloud = await builder.renderOutboundPrompt(input);
    assert.equal(cloud.ok, true, cloud.errorMessage);
    assert.deepEqual(reads, [], '云端不能先查本机文档再丢弃');
    assert.deepEqual(forwarded, [undefined]);
    assert.match(cloud.renderedPrompt.user_text, /示例目标/);
    assert.match(cloud.renderedPrompt.user_text, /"desensitized": true/);
    assert.doesNotMatch(JSON.stringify(cloud), /Q164Fake/);
    console.log('  ✓ 云端不检索、不传文；正常模板及脱敏标记保留');

    const local = await builder.renderOutboundPrompt({ ...input, isLocalProvider: true });
    assert.equal(local.ok, true, local.errorMessage);
    assert.deepEqual(reads, ['retrieve', rows.map(r => r.doc_uuid)]);
    const blocks = forwarded[1];
    for (const row of rows) {
      for (const value of [row.title, row.citation_label, row.content_full]) {
        assert.ok(local.renderedPrompt.user_text.includes(value), '本地正例须命中两类资料');
      }
    }
    assert.match(local.renderedPrompt.system_text, /Q164FakeText1/);
    console.log('  ✓ 本机正例实际检索，两类标题、引用及正文均可见');

    const guarded = {
      get plant_docs() { reads.push('plant_docs'); return blocks.plant_docs; },
      get industry_refs() { reads.push('industry_refs'); return blocks.industry_refs; },
    };
    const injected = builder.renderOutboundPromptWithRag(input, guarded);
    assert.equal(injected.ok, true, injected.errorMessage);
    assert.equal(forwarded[2], undefined, '同步入口不得把夹带的命中继续传给渲染器');
    assert.doesNotMatch(JSON.stringify(injected), /Q164Fake/);
    const bound = { transform: (_field, raw) => raw };
    for (const [pkg, ctx] of [[{}, bound], [undefined, bound], [{}, undefined]]) {
      const direct = renderer.renderTemplate(version, taskDetail, 'stub', pkg, ctx, guarded);
      assert.match(direct.system_text, /示例角色/);
      assert.match(direct.user_text, /示例目标/);
      assert.doesNotMatch(JSON.stringify(direct), /Q164Fake/, '模板分段与完整渲染结果均须隔离');
    }
    assert.deepEqual(reads, ['retrieve', rows.map(r => r.doc_uuid)], '不读取调用方夹带的任意知识块');
    console.log('  ✓ 预取结果夹带与直接渲染：两类假词均不进入系统段、用户段或渲染记录');

    const args = { taskId, task: input.task, taskDetail, renderedPrompt: cloud.renderedPrompt,
      contextJson: '{}', analysisHints: '示例提示', mlBlock: '', resampleBlock: '',
      localEvidenceBlock: 'Q164FakeEvidence', systemPrefix: '', c5ResponseInstruction: '示例契约' };
    const messages = builder.assembleOutboundMessages({ ...args, isLocalProvider: false });
    assert.doesNotMatch(JSON.stringify(messages), /Q164Fake/);
    assert.match(messages.userContent, /示例提示/);
    assert.match(messages.combinedSystem, /示例契约/);
    const localMessages = builder.assembleOutboundMessages({ ...args, isLocalProvider: true, renderedPrompt: local.renderedPrompt });
    assert.match(localMessages.userContent, /Q164FakeEvidence/);
    assert.deepEqual(reads, ['retrieve', rows.map(r => r.doc_uuid)]);
    console.log('  ✓ 本机证据仅在本机组装，云端仍有合规提示和响应契约');
  } finally {
    bridge.callRag = callRag;
    docs.getDocsByVectorIds = getDocs;
    renderer.renderTemplate = render;
  }
}

app.whenReady().then(async () => {
  const database = require('../dist/main/database');
  try { await checkBoundary(database.initDatabase(':memory:')); }
  finally { database.closeDatabase(); }
}).finally(() => fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }))
  .then(() => app.exit(0), err => { console.error(err); app.exit(1); });
