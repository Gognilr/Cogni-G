'use strict';

// V6.9 U2/U3/U4/U5/U6：小范围真实 renderer VM 门；不依赖 dist/Electron。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { loadRenderer } = require('./helpers/renderer-vm');

const root = path.resolve(__dirname, '..');
const source = (name) => fs.readFileSync(path.join(root, 'src/renderer/pages', name), 'utf8');
const pass = [];
const fail = [];
async function check(name, fn) {
  try { await fn(); pass.push(name); console.log('PASS ' + name); }
  catch (e) { fail.push({ name, error: String(e && e.message || e) }); console.error('FAIL ' + name + ': ' + (e && e.message || e)); }
}

function modules() {
  return {
    scaleupState: { get: () => null },
    scaleupApi: { unwrap: (r) => r && r.ok ? r.data : r },
    processGraphState: { get: () => null },
    processGraphView: {
      allowedModes: () => ['run'], canAccess: () => true, defaultMode: () => 'run',
      definitions: { run: { labelKey: '运行视图', descriptionKey: '查看工艺图谱' } },
    },
  };
}
function baseGlobals(extra = {}) {
  const pageEl = { innerHTML: '' };
  const econBody = { innerHTML: '' };
  const els = {
    pgViewMode: { value: '', innerHTML: '', disabled: false, setAttribute() {}, removeAttribute() {} },
    pgViewModeLabel: { textContent: '', setAttribute() {}, removeAttribute() {} },
    pgViewModeHint: { textContent: '', setAttribute() {}, removeAttribute() {} },
    pgViewRoleLabel: { textContent: '', setAttribute() {}, removeAttribute() {} },
  };
  const window = {
    GwFeatureModules: modules(), _runtimeMode: 'PRODUCTION',
    isOperatorRole: () => false,
    api: {
      scaleup: { listProjects: async () => ({ ok: true, data: [] }), getProject: async () => ({ ok: true, data: null }) },
      task: { list: async () => ({ tasks: [] }) },
    },
  };
  const document = {
    getElementById: (id) => id === 'econTabBody' ? econBody : (els[id] || null),
    querySelectorAll: () => [],
    addEventListener() {}, removeEventListener() {},
  };
  return {
    window, currentUserInfo: { role: 'admin' },
    getPageContentEl: () => pageEl,
    document,
    gwEmptyState: (opts) => `<empty>${(opts.actions || []).map((a) => `<button>${a.label}|${a.onclick}</button>`).join('')}</empty>`,
    gwEmpty: () => '<empty-list/>',
    ...extra,
    __pageEl: pageEl,
    __econBody: econBody,
    __els: els,
  };
}

(async () => {
  await check('U2_SCALEUP_PRODUCTION_EMPTY_STATE_HAS_NO_DEMO_ACTION', async () => {
    const g = baseGlobals();
    const r = loadRenderer(['src/renderer/pages/page-scaleup-center.js'], g);
    await r.call('renderScaleupCenter');
    assert.doesNotMatch(g.__pageEl.innerHTML, /一键载入演示|onboardingOpenFromEmpty/);
    assert.match(g.__pageEl.innerHTML, /去新建项目/);
  });

  await check('U2_ECONOMICS_PRODUCTION_EMPTY_STATE_HAS_NO_DEMO_ACTION', async () => {
    const g = baseGlobals();
    const r = loadRenderer(['src/renderer/pages/page-economics-center.js'], g);
    await r.call('renderEconomicsCenter');
    assert.doesNotMatch(g.__econBody.innerHTML, /一键载入演示|onboardingOpenFromEmpty/);
    assert.match(g.__econBody.innerHTML, /去任务中心/);
  });

  await check('U2_DEMO_ACTION_LABEL_NAMES_THE_OPENED_WIZARD', async () => {
    const g = baseGlobals();
    g.window._runtimeMode = 'DEVELOPMENT';
    const scaleup = loadRenderer(['src/renderer/pages/page-scaleup-center.js'], g);
    await scaleup.call('renderScaleupCenter');
    assert.match(g.__pageEl.innerHTML, /打开演示数据向导\|onboardingOpenFromEmpty\('page-scaleup-center','scaleup'\)/);

    const econGlobals = baseGlobals();
    econGlobals.window._runtimeMode = 'DEVELOPMENT';
    const economics = loadRenderer(['src/renderer/pages/page-economics-center.js'], econGlobals);
    await economics.call('renderEconomicsCenter');
    assert.match(econGlobals.__econBody.innerHTML, /打开演示数据向导\|onboardingOpenFromEmpty\('page-economics-center','economics'\)/);
  });

  await check('U3_SCALEUP_SCROLL_CARDS_ARE_FLEX_CONTAINERS', async () => {
    const r = loadRenderer(['src/renderer/pages/page-scaleup-center.js'], baseGlobals());
    await r.call('renderScaleupCenter');
    const html = r.context.__pageEl ? r.context.__pageEl.innerHTML : '';
    assert.strictEqual((html.match(/<div class="gw-card flex-col overflow-hidden" style="display:flex;flex-direction:column;min-height:0">/g) || []).length, 2,
      '两个推演卡片都应具有display:flex列布局和可收缩高度');
  });

  await check('U4_BOUNDARY_EDIT_ACTION_SAYS_MODIFY', async () => {
    const r = loadRenderer(['src/renderer/pages/page-rules-center.js'], baseGlobals());
    const html = r.call('_bcRowHtml', {
      type: 'safe_range', field_name: '反应温度', source_name: '字段字典',
      lower: 10, upper: 20, unit: '°C', editor: { kind: 'field_dictionary' },
    });
    assert.match(html, />修改<\/button>/);
    const conflict = r.call('boundaryConflictsHtml', { process_code: 'p', conflicts: [{
      kind: 'bounds_inverted', field_code: 'temp', field_name: '反应温度', lower: 20, upper: 10,
      editor: { kind: 'field_dictionary' },
    }] });
    assert.match(conflict, />修改<\/button>/, '矛盾提示入口也应使用直接动作文案');
  });

  await check('U5_PROCESS_GRAPH_HIDES_ROLE_MICROCOPY_AND_STAR', async () => {
    const g = baseGlobals();
    const r = loadRenderer(['src/renderer/pages/pg-node-types.js', 'src/renderer/pages/page-process-graph.js'], g);
    r.call('_pgApplyViewMode');
    assert.strictEqual(g.__els.pgViewRoleLabel.textContent, '', '工具栏不得显示角色名');
    assert.doesNotMatch(source('page-process-graph.js'), /t\('★ 设为默认'\)/);
  });

  await check('U6_CODE_RULE_EDITOR_USES_PLAIN_LANGUAGE_AND_VISIBLE_SAVE', async () => {
    const r = loadRenderer(['src/renderer/pages/pg-node-types.js', 'src/renderer/pages/page-process-graph.js'], baseGlobals());
    const html = r.call('_pgBuildCodeRuleEditorHtml');
    assert.doesNotMatch(html, /\{prefix\}|\{segment\}|\{seq(?::\d+)?\}/);
    assert.match(html, /类型前缀/);
    assert.match(html, /区域段/);
    assert.match(html, /流水号/);
    assert.ok(html.indexOf('保存规则') < html.indexOf('<table'), '保存入口须在较长规则表格之前显著出现');
    assert.strictEqual(r.call('_pgCodePatternForStorage', '类型前缀-区域段补足2位序号'), '{prefix}-{segment}{seq:02}',
      '人语插入格式保存前仍须转换为兼容的内部规则');
    const input = { value: '', selectionStart: 0, selectionEnd: 0, focus() {}, setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; } };
    const patternInput = { ...input, value: '类型前缀-区域段补足2位序号' };
    let savedRule = null;
    r.window.withCapability = async (_op, _reason, run) => run('test-token');
    r.window.api.settingsControl = { setNodeCodeRule: async (raw, token) => { assert.strictEqual(token, 'test-token'); savedRule = JSON.parse(raw); return { ok: true }; } };
    r.context.clearCapabilityTokenCache = () => {};
    r.context.document.getElementById = (id) => id === 'pgCodePattern' ? patternInput
      : (id === 'pgCodeSeqStart' ? { value: '1' } : (id === 'pgCodeSeqStep' ? { value: '1' } : null));
    patternInput.value = '';
    r.call('_pgInsertCodeToken', 'prefix');
    assert.strictEqual(patternInput.value, '类型前缀', '点击插入显示人语而不是内部标记');
    patternInput.value = '类型前缀-区域段补足2位序号';
    await r.call('_pgSaveCodeRule');
    assert.strictEqual(savedRule.pattern, '{prefix}-{segment}{seq:02}', '保存时应写原有内部规则格式');
  });

await check('W5_2_Q135_Q136_SOURCE_FILL_REQUIRES_EXPLICIT_REVIEW_AND_THE_EXACT_OBSERVATION', async () => {
    function input(col, value, rowId = 15) {
      return {
        dataset: { fieldCode: 'FLOW_01', col, tdeId: String(rowId), tdeIn: 'metric', tdeUnit: 'kg/h' }, value,
        readOnly: false, disabled: false, offsetParent: {}, events: [],
        dispatchEvent(ev) { this.events.push(ev.type); },
        getAttribute() { return null; },
      };
    }
    const setpoint = input('setpoint', '100');
    const actual = input('actual', '42');
    const average = input('average', '40');
    const adjacent = input('actual', '27', 16);
    const editor = { dataset: {}, querySelectorAll: () => [setpoint, adjacent, actual, average] };
    const sourceBody = { innerHTML: '' };
    let confirmation;
    let write;
    let receipt;
    const r = loadRenderer(['src/renderer/pages/page-task-data-editor.js'], {
      currentEditTaskId: 31, Event: global.Event, currentUserInfo:{}, currentPage:'page-task-data-editor',
      document: { addEventListener() {}, getElementById: (id) => id === 'editorScrollContainer' ? editor : (id === 'sourcePanelBody' ? sourceBody : null) },
      showConfirmModal: (text, callback) => { confirmation = { text, callback }; },
      window: { GwFeatureModules: { taskDataEditorState: { get: () => null } } },
    });
    r.window._currentEditorTaskId = 31;
    r.window.updateMetricNumeric = (...args) => { write = args; return new Promise(resolve => { receipt = resolve; }); };
    const evidence = {
      task_id: 31, raw_label:'入口流量', source_text:'入口流量: 44 kg/h', value:44, source_unit:'kg/h', block_reason:null,
      target: { kind:'metric', row_id:15, field_code:'FLOW_01', field_name:'入口流量', unit:'kg/h' },
    };
    r.call('openSourcePanel', [evidence]);
    assert.match(sourceBody.innerHTML, /44 kg\/h/);
    assert.match(sourceBody.innerHTML, /核对并保存/);
    assert.doesNotMatch(sourceBody.innerHTML, /已保存到实际观察值/);
    assert.strictEqual(r.call('fillSourceItem', 0), true);
    assert.match(confirmation.text, /44 kg\/h.*入口流量.*42/);
    assert.strictEqual(write, undefined, '用户尚未确认，不写入');
    const saving = confirmation.callback();
    assert.deepStrictEqual(write, [15, 'actual', '44']);
    assert.strictEqual(r.window._sourceItems[0].saved, false, '未收到写入确认不报保存');
    assert.strictEqual(setpoint.value, '100');
    assert.strictEqual(average.value, '40');
    assert.strictEqual(adjacent.value, '27');
    receipt(true);
    assert.strictEqual(await saving, true);
    assert.strictEqual(actual.value, '44');
    assert.deepStrictEqual(actual.events, ['input']);
    assert.match(sourceBody.innerHTML, /已保存到实际观察值/);

    actual.value='50';
    r.call('_tdeGridInput',{target:actual});
    assert.doesNotMatch(sourceBody.innerHTML,/已保存到实际观察值/,'后来修改了同一格，不沿用旧回执');
    for (const change of ['value','restore','user','page','unit']) {
      const user = r.context.currentUserInfo;
      r.call('openSourcePanel',[evidence]);
      assert.strictEqual(r.call('fillSourceItem',0),true);
      const pending=confirmation.callback();
      if (change==='value') actual.value='53';
      if (change==='restore') r.call('_tdeGridInput',{target:actual});
      if (change==='user') r.context.currentUserInfo={};
      if (change==='page') r.context.currentPage='page-dashboard';
      if (change==='unit') actual.dataset.tdeUnit='t/h';
      receipt(true);
      assert.strictEqual(await pending,false,change);
      assert.strictEqual(r.window._sourceItems[0].saved,false,change);
      assert.doesNotMatch(sourceBody.innerHTML,/已保存到实际观察值/);
      r.context.currentUserInfo=user;
      r.context.currentPage='page-task-data-editor';
      actual.dataset.tdeUnit='kg/h';
    }
    r.call('openSourcePanel',[evidence]);
    assert.strictEqual(r.call('fillSourceItem',0),true);
    const user=r.context.currentUserInfo;
    r.context.currentUserInfo={};
    const oldWrite=write;
    const rejected=confirmation.callback();
    assert.strictEqual(write,oldWrite,'确认前换用户，不写入');
    assert.strictEqual(await rejected,false);
    r.context.currentUserInfo=user;
    r.call('openSourcePanel', [{ ...evidence, value:46 }]);
    assert.strictEqual(r.call('fillSourceItem', 0), true);
    actual.dataset.tdeUnit = 't/h';
    assert.strictEqual(await confirmation.callback(), false, '旧预览单位已过期不得写入');
    assert.strictEqual(actual.value, '44');
    actual.dataset.tdeUnit = 'kg/h';
    r.call('openSourcePanel', [{ ...evidence, value:46, block_reason:'UNIT_MISMATCH' }]);
    assert.doesNotMatch(sourceBody.innerHTML, /核对并保存/);
    assert.strictEqual(r.call('fillSourceItem', 0), false);
    r.context.currentEditTaskId = 32;
    assert.strictEqual(r.call('fillSourceItem', 0), false, '其他任务不能应用先前的来源');
  });

  await check('W5_2_Q138_OCR_OFFLINE_NOT_INSTALL_AND_ONE_REQUEST_AT_A_TIME', async () => {
    let calls = 0, release;
    const editor = {dataset:{}};
    const r = loadRenderer(['src/renderer/pages/page-task-data-editor.js'], {
      currentEditTaskId: 31, currentPage:'page-task-data-editor', currentUserInfo:{},
      document: { addEventListener() {}, getElementById: id => id==='editorScrollContainer'?editor:null },
      window: { _currentEditorTaskId:31, GwFeatureModules: { taskDataEditorState: { get: () => null } }, api: { ocr: {
        selectImage: async () => { calls++; return new Promise(resolve => { release = resolve; }); },
        extractFromImage: async (pathname, taskId) => {
          assert.strictEqual(pathname,'synthetic.png');
          assert.strictEqual(taskId,31);
          return { ok:true, data:{ available:false, reason:'SIDE_CAR_OFFLINE' } };
        },
      } } },
    });
    const first = r.call('showOcrPickModal');
    await r.call('showOcrPickModal');
    assert.strictEqual(calls,1);
    release({ ok:true, data:{ canceled:false, imagePath:'synthetic.png' } });
    await first;
    assert.match(r.toasts.at(-1).message,/服务离线/);
    assert.ok(!r.modals.some(modal => /安装|pip/.test(modal.title + modal.body)));
  });


  await check('W5_2_Q138_EVENT_KEEPS_EXACT_NODE_AND_WAITS_FOR_ITS_RECEIPT', async () => {
    const root = { dataset:{} };
    const selected = { checked:true };
    const button = { disabled:false };
    const dialog = { open:true, classList:{contains:()=>false} };
    let finish;
    const writes = [];
    const event = {
      event_type:'other', started_at:'2026-02-03T04:05:06', description:'合成切换', process_code:'rv1_rec_a',
      node_matches:[{ match:{ node_id:'rv1_node_a' } }], raw_node_names:['T-101'], can_apply:true,
      source_line:'2026-02-03 04:05:06 T-101 合成切换',
    };
    const r = loadRenderer(['src/renderer/pages/page-task-data-editor.js'], {
      currentEditTaskId:31, currentPage:'page-task-data-editor', currentUserInfo:{}, Boolean, requestEventEditToken: async () => 'synthetic-only',
      document: { addEventListener() {}, getElementById: id => ({
        globalModal:dialog, editorScrollContainer:root, 'llm-evt-0':selected, llmApplyBtn:button,
      })[id] || null },
      window: { GwFeatureModules: { taskDataEditorState: { get: () => null } },
        _currentEditorTaskId:31,
        api: { event:{ create(input, token) {
          writes.push({input,token}); return new Promise(resolve => { finish = resolve; });
        } } },
      },
    });
    r.call('_showLlmExtractResultModal', {events:[event], values:[]},31);
    const first = r.call('applyLlmExtractResult');
    assert.strictEqual(await r.call('applyLlmExtractResult'), false);
    assert.strictEqual(writes.length,1);
    assert.strictEqual(writes[0].input.affected_node_ids_json,'["rv1_node_a"]');
    assert.strictEqual(writes[0].input.reviewed_recognition.source_line,event.source_line);
    assert.strictEqual(writes[0].token,'synthetic-only');
    assert.strictEqual(button.disabled,true);
    finish({ok:true,data:{task_id:32,event_id:99}});
    assert.strictEqual(await first,false);
    assert.ok(!r.toasts.some(t => t.type === 'success'));
    assert.match(r.modals.at(-1).title,/未保存/);
  });

  await check('W5_2_Q138_REPLIES_BELONG_TO_ORIGINAL_EDITOR_TEXT_AND_DIALOG', async () => {
    const actor = {};
    let release, edited, body, calls = 0;
    const elements = { editorScrollContainer:{dataset:{},removeEventListener(){},querySelectorAll:()=>[]} };
    const dialog = () => ({open:true,classList:{contains:()=>false}});
    const r = loadRenderer(['src/renderer/pages/page-task-data-editor.js'], {
      currentEditTaskId:31, currentPage:'page-task-data-editor', currentUserInfo:actor, Boolean,
      document:{addEventListener(){},getElementById:id=>elements[id] || null},
      showModal(title, html) {
        body = title;
        elements.globalModal = dialog();
        if (html.includes('llmExtractText')) {
          elements.llmExtractText = {value:'入口：42 ℃',addEventListener:(name,fn)=>{edited=fn;},removeEventListener(){}};
          elements.llmExtractStatus = {style:{}};
          elements.llmExtractStartBtn = {};
        } else elements.llmApplyBtn = {};
      },
      requestEventEditToken:async ()=>'fake',
      window:{ _currentEditorTaskId:31, api:{
        llmExtract:{fromText:()=>new Promise(done=>{release=done;})},
        ocr:{selectImage:()=>new Promise(done=>{release=done;}),extractFromImage:async()=>{calls++;}},
        event:{create:()=>{calls++;return new Promise(done=>{release=done;});}},
      }},
    });
    const data = {parse_ok:true,values:[],events:[1,2].map(n=>({
      event_type:'other',description:'测试',node_matches:[],can_apply:true,started_at:'2026-02-03T04:05:0'+n,
    }))};
    for (const change of ['text','restore','user','page','root','close']) {
      r.call('showLlmExtractModal');
      const original = body;
      const run = r.call('_llmExtractStart');
      if (change==='text') elements.llmExtractText.value='入口：24 ℃';
      if (change==='restore') { edited(); elements.llmExtractText.value='入口：42 ℃'; }
      if (change==='user') r.context.currentUserInfo={};
      if (change==='page') r.context.currentPage='page-dashboard';
      if (change==='root') elements.editorScrollContainer={...elements.editorScrollContainer};
      if (change==='close') elements.globalModal.classList.contains=()=>true;
      release({ok:true,data});
      await run;
      assert.strictEqual(body,original,change);
      r.context.currentUserInfo=actor;
      r.context.currentPage='page-task-data-editor';
    }
    delete elements.globalModal;
    const pick=r.call('showOcrPickModal');
    r.call('leave_page-task-data-editor');
    release({ok:true,data:{imagePath:'synthetic.png'}});
    await pick;
    assert.strictEqual(calls,0);
    r.call('showLlmExtractModal');
    const run=r.call('_llmExtractStart');
    release({ok:true,data});await run;
    assert.match(body,/确认写入/);
    elements['llm-evt-0']=elements['llm-evt-1']={checked:true};
    const writing = r.call('applyLlmExtractResult');
    await new Promise(resolve=>setImmediate(resolve));
    assert.strictEqual(calls,1);
    elements.globalModal=dialog();
    release({ok:true,data:{task_id:31,event_id:99}});
    await new Promise(resolve=>setImmediate(resolve));
    assert.strictEqual(calls,1,'不能继续写下一条');
    assert.strictEqual(await writing,false);
    assert.ok(!r.toasts.some(e=>e.type==='success'));
  });

  await check('W5_2_Q137_SANITY_ONLY_CHECKS_OBSERVED_VALUES_AND_REPORTS_UNKNOWN', async () => {
    const status = { textContent:'', style:{}, hidden:true };
    const field = {
      dataset: { tdeIn:'metric', col:'actual', tdeId:'15', tdeUnit:'kg/h', fieldCode:'Q137_FLOW' },
      value:'73',
      closest: () => ({ querySelector: () => status }),
      dispatchEvent() {},
    };
    const root = { dataset:{}, contains: (node) => node === field };
    const lookups = [];
    let answer, expire;
    const scope = { task_id:31, row_id:15, field_code:'Q137_FLOW', unit:'kg/h', value:73 };
    const receipt = data => ({ok:true,data:{scope,detail:null,phaseWarning:null,phaseState:'not_applicable',...data}});
    const actor = { id:1 };
    const r = loadRenderer(['src/renderer/pages/page-task-data-editor.js'], {
      currentEditTaskId:31, currentPage:'page-task-data-editor', currentUserInfo:actor,
      setTimeout: fn => { expire = fn; return 1; }, clearTimeout() {},
      Event: global.Event,
      document: { addEventListener() {}, querySelector: () => null, getElementById: (id) => id === 'editorScrollContainer' ? root : null },
      window: { GwFeatureModules: { taskDataEditorState: { get: () => null } }, api: { process: {
        valueSanityCheck: (input) => { lookups.push(input); return Promise.resolve(answer); },
      } } },
    });
    for (const kind of ['setpoint','average','prod-target']) {
      field.dataset.col = kind;
      await r.call('_editorSanityBlurHandler',{target:field});
    }
    assert.strictEqual(lookups.length,0);
    field.dataset.col = 'actual';
    const blur = () => r.call('_editorSanityBlurHandler',{target:field});
    answer = receipt({level:'not_evaluated',reason:'INSUFFICIENT_HISTORY'});
    await blur();
    assert.strictEqual(lookups.length,1);
    assert.deepEqual({...lookups[0]},scope);
    assert.match(status.textContent,/历史实际样本不足/);
    answer = receipt({level:'not_evaluated',reason:'SCOPE_UNAVAILABLE'});
    await blur();
    assert.match(status.textContent,/口径无法核实/);
    for (answer of [{ok:false},receipt({level:'ok',scope:null}),receipt({level:'ok',reason:'UNKNOWN'}),
      receipt({level:'not_evaluated',reason:'UNKNOWN'}),receipt({level:'suspect_transposition',detail:{candidate:37}}),
      ...Object.keys(scope).map(k=>receipt({level:'ok',scope:{...scope,[k]:'wrong'}}))]) {
      await blur();
      assert.match(status.textContent,/检查未完成/);
    }
    assert.equal(r.modals.length,0);
    for (const phaseState of ['unavailable',undefined]) {
      answer = receipt({level:'ok',phaseState});
      await blur();
      assert.match(status.textContent,/相态未核实/);
    }
    answer = receipt({level:'ok',phaseState:'warning',phaseWarning:{message:'不应直接展示估算参数'}});
    await blur();
    assert.match(status.textContent,/相态提示基于估算/);
    assert.doesNotMatch(status.textContent,/不应直接展示/);
    const suspect = receipt({level:'suspect_transposition',detail:{median:37,mad:1,k:5,candidate:37}});
    let release;
    function delayed() {
      answer = new Promise(resolve=>{ release=resolve; });
      return blur();
    }
    const timeout = delayed();
    expire();
    await timeout;
    assert.match(status.textContent,/检查未完成/);
    release(suspect);
    const old = delayed();
    answer = receipt({level:'ok',phaseState:'checked'});
    await blur();
    release(suspect);
    await old;
    assert.equal(status.hidden,true);
    for (const [obj,key,value] of [
      [field.dataset,'tdeUnit','L'],[field.dataset,'fieldCode','B'],[field.dataset,'tdeId','16'],
      [field.dataset,'tdeProcess','B'],[field.dataset,'tdeStage','S2'],[field.dataset,'tdeDevice','D2'],
      [field,'value','72'],[r.context,'currentEditTaskId',32],[r.context,'currentUserInfo',{id:2}],
      [r.context,'currentPage','other'],[root.dataset,'taskInputsLocked','1'],
    ]) {
      const previous = obj[key];
      const wait = delayed();
      obj[key] = value;
      release(suspect);
      await wait;
      obj[key] = previous;
      assert.equal(r.modals.length,0,key);
      assert.equal(status.hidden,true,key);
    }
    answer = suspect;
    await blur();
    const token = () => Number(r.modals.at(-1).footer.match(/data-arg="37,(\d+)"/)[1]);
    const oldToken = token();
    assert.match(r.modals.at(-1).body,/73.*37/);
    field.value = '72';
    assert.strictEqual(r.call('_doSanityReplace',37,oldToken),false);
    assert.strictEqual(field.value,'72', '旧弹窗不能覆盖已经继续编辑的实测值');
    field.value = '73';
    await blur();
    assert.strictEqual(r.call('_doSanityReplace',37,oldToken),false);
    field.dataset.tdeUnit = 'L';
    assert.strictEqual(r.call('_doSanityReplace',37,token()),false);
    field.dataset.tdeUnit = 'kg/h';
    await blur();
    r.call('_doSanityConfirm',token());
    assert.match(status.textContent,/已人工核对/);
    const count = lookups.length;
    await blur();
    assert.equal(lookups.length,count);
    r.call('_sanityEdit',field);
    assert.equal(status.hidden,true);
    await blur();
    assert.equal(lookups.length,count+1);
    assert.strictEqual(r.call('_doSanityReplace',37,token()),true);
    assert.equal(field.value,'37');
    const before = lookups.length;
    field.value = '1,5';
    await blur();
    field.value = '73';
    for (const [k,v] of [['tdeUnit',''],['tdeUnit',' kg/h'],['fieldCode','x '],['tdeId','15x']]) {
      const prev = field.dataset[k];
      field.dataset[k] = v;
      await blur();
      assert.match(status.textContent,/口径无法核实/);
      field.dataset[k] = prev;
    }
    assert.strictEqual(lookups.length,before);
  });

  await check('W5_2_Q185_MANUAL_EVENT_BOUND_RECEIPT',async()=>{
    function fixture(){
      let calls=0,reloads=0,clears=0;
      const form={evtType:{value:'other'},evtDesc:{value:' demo '},evtStartedAt:{value:'2026-01-04T08:30'},
        evtEndedAt:{value:''},evtSeverity:{value:'info'},evtAddBtn:{disabled:false},
        evtAffectedNodes:{options:[{selected:true,value:'node-a'},{selected:false,value:'node-b'}]},
        editorEvents:{dataset:{eventProcessCode:'p'},contains:el=>Object.values(form).includes(el)},
        editorScrollContainer:{dataset:{}}};
      const r=loadRenderer(['src/renderer/pages/page-task-data-editor.js'],{
        currentPage:'page-task-data-editor',currentEditTaskId:31,currentUserInfo:{id:5},
        document:{addEventListener(){},getElementById:id=>form[id]||null},
        requestEventEditToken:async()=> 'synthetic',clearEventEditTokenCache:()=>{clears++;},
        window:{_currentEditorTaskId:31,GwFeatureModules:{taskDataEditorState:{get:()=>null}},api:{event:{}}},
      });
      const good=v=>({ok:true,data:{...v,event_id:9,source:'manual',confirmation_status:'UNCONFIRMED'}});
      const x={r,form,respond:good,good,run:()=>r.call('addEditorEvent',31),
        stats:()=>[calls,reloads,clears,r.toasts.filter(z=>z.type==='success').length]};
      r.window.api.event.create=(v,key)=>{calls++;assert.equal(key,'synthetic');return x.respond(v);};
      r.context.loadEditorEvents=()=>{reloads++;};
      return x;
    }
    for(const bad of [null,undefined,true,{ok:true},{ok:false,errorCode:'CAPABILITY_EXPIRED'},
      ...[{task_id:32},{event_id:0},{event_id:'9'},{event_type:'different'},{started_at:null},{ended_at:'other'},
          {description:null},{affected_node_ids_json:null},{severity:'warning'},{source:'import'},{confirmation_status:'CONFIRMED'}]
        .map(patch=>v=>({ok:true,data:{...v,event_id:9,source:'manual',confirmation_status:'UNCONFIRMED',...patch}}))]){
      const x=fixture();x.respond=typeof bad==='function'?bad:()=>bad;
      await x.run();assert.deepEqual(x.stats(),[1,0,bad&&bad.errorCode?1:0,0]);
      assert.equal(x.form.evtAddBtn.disabled,false);
    }
    for(const alter of [
      x=>{x.r.context.currentUserInfo={id:5};},x=>{x.r.context.currentUserInfo.id=6;},
      x=>{x.r.context.currentPage='page-task-center';},x=>{x.r.context.currentEditTaskId=9;},
      x=>{x.form.editorScrollContainer.dataset.taskInputsLocked='1';},x=>{x.form.evtDesc.value='changed';},
      x=>{x.form.evtAffectedNodes.options[0].selected=false;},x=>{x.form.evtType={value:'other'};},
    ]){
      const x=fixture();let release;
      x.r.context.requestEventEditToken=()=>new Promise(done=>{release=done;});
      const wait=x.run();alter(x);release('synthetic');await wait;assert.deepEqual(x.stats(),[0,0,0,0]);
    }
    const x=fixture();let finish;
    x.respond=v=>new Promise(done=>{finish=()=>done(x.good(v));});
    const wait=x.run();await new Promise(setImmediate);await x.run();
    x.form.evtDesc.value='new draft';finish();await wait;
    assert.deepEqual(x.stats(),[1,0,0,0]);assert.match(x.r.toasts.at(-1).message,/尚未保存/);
    for(const withNodes of [true,false]){
      const y=fixture();if(!withNodes)delete y.form.evtAffectedNodes;
      assert.equal(await y.run(),true);assert.deepEqual(y.stats(),[1,1,0,1]);
    }
  });

  await check('W5_2_Q185_EVENT_NODE_CHOICES_ARE_SCOPED_AND_KEEP_HISTORY', async () => {
    const panel = { innerHTML: '', dataset: {} };
    const nodeRows = [
      { node_id: 'p-1', process_code: 'p', display_name: '当前工艺节点', is_active: 1 },
      { node_id: 'p-2', process_code: 'p', display_name: '历史停用节点', is_active: 0 },
      { node_id: 'q-1', process_code: 'q', display_name: '另一工艺节点', is_active: 1 },
    ];
    let graphOk = true;
    let graphReads = 0;
    const r = loadRenderer(['src/renderer/pages/page-task-data-editor.js'], {
      currentEditTaskId: 31,
      document: { addEventListener() {}, getElementById: (id) => id === 'editorEvents' ? panel : null },
      window: {
        GwFeatureModules: { taskDataEditorState: { get: () => null } },
        api: {
          event: { list: async () => ({ ok: true, data: [{ event_id: 17, task_id: 31, event_type: 'other', severity: 'info',
            description: '既有事件', affected_node_ids_json: '["p-2"]' }] }) },
          graph: { listNodes: async () => {
            graphReads++;
            return graphOk ? { ok: true, data: nodeRows } : { ok: false, errorCode: 'LIST_FAILED' };
          } },
        },
      },
    });
    await r.call('loadEditorEvents', 31, 'p');
    assert.match(panel.innerHTML, /<option value="p-1">当前工艺节点<\/option>/);
    assert.doesNotMatch(panel.innerHTML, /<option value="p-2">|另一工艺节点/);
    assert.match(panel.innerHTML, /历史停用节点/);
    graphOk = false;
    await r.call('loadEditorEvents', 31);
    assert.match(panel.innerHTML, /影响节点加载失败/);
    assert.match(panel.innerHTML, /既有事件/);
    graphOk = true;
    await r.call('loadEditorEvents', 31, 'q');
    assert.match(panel.innerHTML, /<option value="q-1">另一工艺节点<\/option>/);
    assert.doesNotMatch(panel.innerHTML, /当前工艺节点/);
    const readsBeforeUnassigned = graphReads;
    await r.call('loadEditorEvents', 31, '');
    assert.match(panel.innerHTML, /请先为任务关联工艺/);
    assert.strictEqual(graphReads, readsBeforeUnassigned);
  });

  await check('W5_2_Q036_CLOSED_INPUTS_READONLY_PRESERVES_HISTORY_ACTIONS', async () => {
    const field = { tagName: 'INPUT', type: 'text', value: '38' };
    const flag = { tagName: 'INPUT', type: 'checkbox' };
    const action = (name) => ({ tagName: 'BUTTON', style: {}, getAttribute: () => name });
    const importButton = action('tde.openImportDrawer');
    const historyButton = action('tde.exportTaskDataTemplate');
    const exitButton = action('tde.exitEditorFullscreen');
    const root = {
      dataset: {},
      querySelectorAll: (s) => s === '[data-action]' ? [importButton, historyButton, exitButton] : [field, flag],
      insertBefore: (banner) => { root.banner = banner; },
    };
    const r = loadRenderer(['src/renderer/pages/page-task-data-editor.js'], {
      currentEditTaskId: 31,
      document: { addEventListener() {}, createElement: () => ({ style: {}, setAttribute() {} }),
        getElementById: (id) => id === 'editorScrollContainer' ? root : null },
      window: { GwFeatureModules: { taskDataEditorState: { get: () => null } } },
    });
    assert.equal(r.call('_tdeTaskInputsLocked', { task_status: 'ready_for_review', is_archived: 0 }), false);
    assert.equal(r.call('_tdeTaskInputsLocked', { task_status: 'draft', analysis_completed_at: '2026-12-10T00:00:00Z' }), true);
    assert.equal(r.call('_tdeTaskInputsLocked', { task_status: 'archived' }), true);
    r.call('_tdeApplyTaskInputsReadOnly');
    assert.equal(field.value, '38');
    assert.equal(field.readOnly, true);
    assert.equal(flag.disabled, true);
    assert.equal(importButton.hidden, true);
    assert.equal(historyButton.hidden, undefined);
    assert.equal(exitButton.hidden, undefined);
    assert.match(root.banner.textContent, /克隆为新任务/);
    let writes = 0;
    r.window.api = { process: { updateMetricValue: async () => { writes++; return true; } } };
    assert.equal(await r.call('updateMetricNumeric', 1, 'actual', '40'), false);
    assert.equal(writes, 0);
  });

  await check('W5_2_Q086_RELOAD_REJECTS_ANOTHER_TASK_OR_SESSION',async()=>{
    for(const switchUser of [false,true]) {
      const {r}=taskEditorPasteFixture();
      const page={innerHTML:'initial'};
      Object.assign(r.context,{getPageContentEl:()=>page,_loadEditorFlowAnim:()=>{},_sanityReset:()=>{},
        _invalidateRecognition:()=>{},_loadEditorOverlayMaps:()=>{throw Error('wrong detail accepted');}});
      r.window.api.task.getDetail=async()=>{
        if(switchUser)r.context.currentUserInfo={id:7};
        return {task:{id:switchUser?31:32}};
      };
      assert.equal(await r.call('saveTaskDataEditor',31),false);
      if(switchUser)assert.equal(page.innerHTML,'initial');else assert.match(page.innerHTML,/状态已变更/);
      assert(!r.toasts.some(s=>s.type==='success'));
    }
  });
  await check('W5_2_Q086_QUEUE_OWNER_AND_TASK_CENTER_HANDOFF', async () => {
    for(const stale of ['account','same-id','task','page','root','frozen','in-place']){
      const {r,writes,root}=taskEditorPasteFixture();
      let release, submitted=0;
      r.window.startTaskAnalysis=()=>{submitted++;return true;};
      r.window.api.process.updateMetricValue=(id,data)=>{
        writes.push(data.actual_value);
        return writes.length === 1 ? new Promise(done=>{release=done;}) : true;
      };
      const first=r.call('updateMetricNumeric', 2, 'actual', '0');
      await Promise.resolve();
      const queued=r.call('updateMetricNumeric', 2, 'actual', '15');
      const submit=r.call('submitTaskForReview',31);
      if(stale==='account')r.context.currentUserInfo={id:8};
      if(stale==='same-id')r.context.currentUserInfo={id:7};
      if(stale==='in-place')r.context.currentUserInfo.id=8;
      if(stale==='task')r.context.currentEditTaskId=45;
      if(stale==='page')r.context.currentPage='page-task-center';
      if(stale==='frozen')root.dataset.taskInputsLocked='1';
      if(stale==='root')r.context.document.getElementById=()=>({dataset:{}});
      release(true);
      await first;await queued;await submit;
      assert.deepEqual(writes,[0],stale);
      assert.equal(submitted,0,stale);
      assert.equal(r.toasts.length,0);
      if(stale==='page')assert.equal(r.window.taskEditorAllowsAnalysis(31),false);
    }
  });
  await check('W5_2_Q086_REAL_TRUE_AND_LIST_PENDING_GUARD',async()=>{
    const {r,writes}=taskEditorPasteFixture();
    let resolve;
    r.window.api.process.updateMetricValue=()=>new Promise(done=>{resolve=done;});
    const first=r.call('updateMetricNumeric',1,'actual','4');
    assert.equal(typeof resolve,'function','leave blur must issue first write before the page changes');
    r.context.currentPage='page-task-center';
    assert.equal(r.window.taskEditorAllowsAnalysis(31),false);
    assert.equal(r.window.taskEditorAllowsAnalysis(32),true);
    resolve(true);await first;
    assert.equal(r.window.taskEditorAllowsAnalysis(31),true);
    r.context.currentPage='page-task-data-editor';
    for(const receipt of [{ok:true,data:false},{ok:true},null,0]){
      r.window.api.process.updateMetricValue=()=>receipt;
      assert.equal(await r.call('updateMetricNumeric',1,'actual','4'),false);
      assert.equal(r.window.taskEditorAllowsAnalysis(31),false);
    }
    r.window.api.process.updateMetricValue=(id,d)=>{writes.push(d.actual_value);return true;};
    const a=r.call('updateMetricNumeric',1,'actual','4'),b=r.call('updateMetricNumeric',1,'actual','0');
    assert.equal(await a,true);assert.equal(await b,true);
    assert.deepEqual(writes,[4,0]);assert.equal(r.window.taskEditorAllowsAnalysis(31),true);
    assert.equal(await r.call('updateMetricNumeric',1,'actual','4ma'),false);
    assert.equal(r.window.taskEditorAllowsAnalysis(31),false);
  });
  await check('W5_2_Q099_LATE_PASTE_AND_NEW_EDIT_CANNOT_CONFIRM_OLDER_SAVE',async()=>{
    const {r,writes,cards,paste,confirmations}=taskEditorPasteFixture();
    const f=cards[0].fields.actual;
    f.value='3';await paste(f,'4\t8');
    r.context.currentUserInfo={id:7};
    assert.equal(await confirmations[0].apply(),false);assert.equal(writes.length,0);
    const x=taskEditorPasteFixture().r;
    let release,redraws=0;
    x.window.api.process.updateMetricValue=()=>new Promise(done=>{release=done;});
    x.context.renderTaskDataEditor=()=>{redraws++;return true;};
    const first=x.call('updateMetricNumeric',1,'actual','1');
    const saving=x.call('saveTaskDataEditor',31);
    await Promise.resolve();
    x.context._sourceCurrent=()=>false;
    x.call('_tdeGridInput',{target:{getAttribute:()=> 'temporal'}});
    release(true);await first;assert.equal(await saving,false);
    assert.equal(redraws,0);assert(!x.toasts.some(s=>s.type==='success'));
  });

  await check('W5_2_Q086_SAVE_WAITS_FOR_WRITE_AND_NEVER_REPORTS_REJECTION_AS_SAVED', async () => {
    const root = { dataset: {}, contains: () => false };
    const r = loadRenderer(['src/renderer/pages/page-task-data-editor.js'], {
      currentEditTaskId: 31, currentPage:'page-task-data-editor', currentUserInfo:{id:7}, setTimeout: () => {},
      document: { addEventListener() {}, getElementById: (id) => id === 'editorScrollContainer' ? root : null },
      window: {
        GwFeatureModules: { taskDataEditorState: { get: () => null } },
        api: { task: { getDetail: async () => ({ task: { task_status: 'draft' } }) }, process: {} },
      },
    });
    let renderCount = 0;
    r.context.scheduleStepperRefresh = () => {};
    r.context.renderTaskDataEditor = async () => { renderCount++; return true; };
    let resolveWrite;
    r.window.api.process.updateMetricValue = () => new Promise(resolve => { resolveWrite = resolve; });
    const pending = r.call('updateMetricNumeric', 1, 'actual', '40');
    const save = r.call('saveTaskDataEditor', 31);
    await Promise.resolve();
    assert.equal(typeof resolveWrite, 'function');
    assert.equal(r.toasts.length, 0, '未收到真实写入结果不报成功');

    resolveWrite({ ok: false, error: '当前无法保存样例' });
    assert.equal(await pending, false);
    assert.equal(await save, false);
    assert.equal(renderCount, 0, '通用错误保留未保存的编辑状态');
    assert.ok(r.toasts.some(({message}) => message.includes('当前无法保存样例')));
    assert.ok(!r.toasts.some(({type}) => type === 'success'));
    let submitted = 0;
    r.window.startTaskAnalysis = async () => { submitted++; return true; };
    assert.equal(await r.call('submitTaskForReview', 31), false);
    assert.equal(submitted, 0);

    r.window.api.process.updateMetricValue = async () => undefined;
    assert.equal(await r.call('updateMetricNumeric', 1, 'actual', '40'), false, '缺少主进程成功回执不得默认绿灯');
    r.window.api.process.updateMetricValue = async () => true;
    const retry = r.call('updateMetricNumeric', 1, 'actual', '40');
    await r.call('saveTaskDataEditor', 31);
    assert.equal(await retry, true);
    assert.equal(renderCount, 1);
    assert.equal(r.toasts.at(-1).message, '数据已保存');
  });

  await check('W5_2_Q036_RELOADS_WHEN_SERVER_FREEZES_INPUT_DURING_EDIT', async () => {
    const root = { dataset: {}, contains: () => false };
    const r = loadRenderer(['src/renderer/pages/page-task-data-editor.js'], {
      currentEditTaskId: 31, currentPage:'page-task-data-editor', currentUserInfo:{id:7}, setTimeout: () => {},
      document: { addEventListener() {}, getElementById: (id) => id === 'editorScrollContainer' ? root : null },
      window: {
        GwFeatureModules: { taskDataEditorState: { get: () => null } },
        api: {
          task: { getDetail: async () => ({ task: { task_status: 'result_generated' } }) },
          process: { updateMetricValue: async () => { throw new Error('状态已变，输入未写入'); } },
        },
      },
    });
    let reloaded = 0;
    r.context.renderTaskDataEditor = async () => { reloaded++; root.dataset.taskInputsLocked = '1'; return true; };
    const edit = r.call('updateMetricNumeric', 1, 'actual', '52');
    const save = r.call('saveTaskDataEditor', 31);
    assert.equal(await edit, false);
    assert.equal(await save, false);
    assert.equal(reloaded, 1);
    assert.equal(root.dataset.taskInputsLocked, '1');
    assert.ok(r.toasts.some(({type}) => type === 'error'));
    assert.ok(!r.toasts.some(({type}) => type === 'success'));
  });


  function taskEditorPasteFixture() {
    const writes = [];
    const scope = { querySelectorAll: () => cards };
    const types = ['setpoint', 'actual', 'average'];
    const cards = [1, 2, 3].map((id) => {
      const row = { fields: {}, querySelector: (selector) => row.fields[selector.split('"')[1]] || null };
      for (const col of types) {
        row.fields[col] = {
          value: '', readOnly: false, disabled: false, offsetParent: {},
          classList: { contains: (cls) => cls === 'grid-input' },
          getAttribute: (name) => ({ 'data-col': col, 'data-tde-in': 'metric', 'data-tde-id': String(id), 'data-tde-arg': col }[name]),
          closest: (selector) => selector === '.metric-grid' ? scope : row,
          dispatchEvent() {},
        };
      }
      return row;
    });
    const root = { dataset: {}, contains: (node) => cards.some((row) => Object.values(row.fields).includes(node)) };
    const r = loadRenderer(['src/renderer/pages/page-task-data-editor.js'], {
      currentEditTaskId: 31, currentPage:'page-task-data-editor', currentUserInfo:{id:7},
      Event: class { constructor(type, opts) { this.type = type; this.bubbles = opts.bubbles; } },
      document: { addEventListener() {}, getElementById: (id) => id === 'editorScrollContainer' ? root : null },
      window: {
        GwFeatureModules: { taskDataEditorState: { get: () => null } },
        api: { task: { getDetail: async () => ({ task: { task_status: 'draft' } }) }, process: {
          updateMetricValue: async (id, value) => { writes.push([id, { ...value }]); return true; },
        } },
      },
    });
    r.context.scheduleStepperRefresh = () => {};
    const confirmations = [];
    r.context.showConfirmModal = (message, apply) => confirmations.push({ message, apply });
    const paste = (target, text) => r.call('_editorPasteHandler', {
      target, clipboardData: { getData: () => text }, preventDefault() {},
    });
    return { r, cards, writes, paste, confirmations, root };
  }

  await check('W5_2_Q099_NUMERIC_ENTRY_DOES_NOT_TRUNCATE_OR_DEFAULT', async () => {
    const { r, cards, writes } = taskEditorPasteFixture();
    const f = cards[0].fields.actual;
    for (const bad of ['1,5', '1,234.5', '10bar', 'Infinity', '1e999', '1e-999', '-0.01e-999']) {
      f.value = bad;
      assert.equal(await r.call('_tdeGridChange', { target: f }), false);
    }
    assert.equal(writes.length, 0);
    assert.equal(await r.call('saveTaskDataEditor', 31), false);
    f.value = '－１２．５e+1';
    assert.equal(await r.call('_tdeGridChange', { target: f }), true);
    assert.deepEqual(writes, [[1, { actual_value: -125 }]]);
    f.value = '';
    assert.equal(await r.call('_tdeGridChange', { target: f }), true);
    assert.deepEqual(writes.at(-1), [1, { actual_value: null }]);

    const entries = { histBackfillT0: { value: '2026-01-02T03:04' }, histBackfillInterval: { value: 'bad' } };
    const get = r.context.document.getElementById;
    r.context.document.getElementById = (id) => entries[id] || get(id);
    r.call('showHistorianBackfillModal');
    const requests = [];
    r.window.api.process.backfillFromHistorian = async (input) => { requests.push(input); return { ok: true, data: {} }; };
    for (const invalid of ['bad', '0', '-1', '120min', '10081']) {
      entries.histBackfillInterval.value = invalid;
      await r.call('doHistorianBackfill');
    }
    assert.equal(requests.length, 0);
    entries.histBackfillInterval.value = '37.5';
    await r.call('doHistorianBackfill');
    assert.equal(requests.at(-1).interval_mins, 37.5);
  });

  await check('W5_2_Q036_TEMPLATE_IMPORT_SESSION_AND_RECEIPT', async()=>{
    const ok={ok:true,summary:'已记录文件来源，证据状态为未核验',evidence_status:'BLOCKED',evidence_snapshot_id:'s'};
    const empty={ok:true,summary:'没有可导入数值',evidence_status:null,evidence_snapshot_id:null};
    const detail={task:{id:31,task_status:'draft'},raw_materials:[],device_areas:[{}]};
    function session(reply=ok,read=async()=>detail) {
      const {r,confirmations,root}=taskEditorPasteFixture();
      let calls=0,refresh=0,drawer=0;
      r.window.api.task.getDetail=read;
      r.window.api.template={importTaskData:id=>{assert.equal(id,31);calls++;return reply;}};
      r.context.renderTaskDataEditor=current=>{refresh++;return current ? current() : true;};
      r.context.openImportDrawer=()=>{drawer++;};
      return {r,root,confirmations,run:()=>r.call('importTaskDataTemplate',31),stats:()=>[calls,refresh,drawer]};
    }
    const zero=session(empty);await zero.run();await zero.confirmations[0].apply();
    assert.equal(zero.r.toasts.at(-1).type,'info');assert.deepEqual(zero.stats(),[1,0,0]);
    for (const read of [async()=>{throw Error('read');},async()=>null,async()=>({...detail,raw_materials:null}),
      ...[{id:32},{is_archived:true},{analysis_completed_at:'now'},{task_type:'scale_up_deduction'},{task_status:'completed'}]
        .map(change=>async()=>({...detail,task:{...detail.task,...change}}))]) {
      const x=session(ok,read);await x.run();assert.equal(x.confirmations.length,0);assert.deepEqual(x.stats(),[0,0,0]);
    }
    const noRows=session(ok,async()=>({...detail,device_areas:[]}));await noRows.run();assert.deepEqual(noRows.stats(),[0,0,1]);
    for(const reply of [null,{ok:1},{ok:true},{...ok,evidence_status:'QUALIFIED'},{...ok,evidence_snapshot_id:''},
      {...ok,summary:null},{...ok,canceled:true},{...ok,errorCode:'FAILED'}]){
      const x=session(reply);await x.run();await x.confirmations[0].apply();
      assert.deepEqual(x.stats(),[1,0,0]);assert.equal(x.r.toasts.at(-1).type,'warning');
      assert.equal(x.r.window.taskEditorAllowsAnalysis(31),false);
    }
    for(const reply of [{canceled:true},{ok:false,error:'bad'}]){
      const x=session(reply);await x.run();await x.confirmations[0].apply();
      assert.deepEqual(x.stats(),[1,0,0]);assert.equal(x.r.window.taskEditorAllowsAnalysis(31),true);
      assert.equal(x.r.toasts.length,reply.canceled?0:1);
    }
    const stale=session();const read=stale.run();stale.r.context.currentUserInfo={id:7};await read;
    assert.equal(stale.confirmations.length,0);
    for(const mode of ['user','task','page','locked','edit']){
      const x=session();await x.run();
      if(mode==='user')x.r.context.currentUserInfo={id:7};
      if(mode==='task')x.r.context.currentEditTaskId=32;
      if(mode==='page')x.r.context.currentPage='page-task-center';
      if(mode==='locked')x.root.dataset.taskInputsLocked='1';
      if(mode==='edit')await x.r.call('updateMetricNumeric',1,'actual','0');
      await x.confirmations[0].apply();assert.deepEqual(x.stats(),[0,0,0]);
    }
    for(const mode of ['same','user','edit','page']){
      let finish;const x=session(new Promise(resolve=>{finish=resolve;}));
      await x.run();const apply=x.confirmations[0].apply,pending=apply();await apply();
      assert.equal(x.r.window.taskEditorAllowsAnalysis(31),false);assert.equal(x.r.window.taskEditorAllowsAnalysis(32),true);
      if(mode==='user')x.r.context.currentUserInfo={id:7};
      if(mode==='edit')await x.r.call('updateMetricNumeric',1,'actual','0');
      if(mode==='page')x.r.context.currentPage='page-task-center';
      finish(ok);await pending;assert.deepEqual(x.stats(),[1,mode==='same'?1:0,0]);
      assert.equal(x.r.toasts.some(a=>a.type==='success'),mode==='same');
      if(mode==='same')assert.match(x.r.toasts.at(-1).message,/未核验/);
    }
  });

  await check('W5_2_Q099_HISTORIAN_ACK_NOT_ALL_BLANKS_ARE_MISSING_SAMPLES', async()=>{
    const ok={filled:1,filled_codes:['a'],no_data:0,no_data_codes:[],lineage_recorded:1,unlinked_cells:0,
      evidence_snapshots:{excluded_cells:0,published:[{snapshot_id:'sample',import_batch_id:5,fact_count:1}],failures:[]}};
    const none={...ok,filled:0,filled_codes:[],lineage_recorded:0,evidence_snapshots:{excluded_cells:0,published:[],failures:[]}};
    function session(reply,interval='120') {
      const {r}=taskEditorPasteFixture();
      const entries={histBackfillT0:{value:'2026-01-02T03:04'},histBackfillInterval:{value:interval}};
      const prev=r.context.document.getElementById;
      r.context.document.getElementById=id=>entries[id]||prev(id);
      let calls=0,refresh=0;
      r.context.renderTaskDataEditor=()=>{refresh++;return true;};
      r.window.api.process.backfillFromHistorian=()=>{calls++;return reply;};
      r.call('showHistorianBackfillModal');
      return {r,run:()=>r.call('doHistorianBackfill'),stats:()=>[calls,refresh]};
    }
    for(const [data,message,type,refresh,interval] of [
      [none,/没有需要回填/,'info',0],[{...none,no_data:1,no_data_codes:['a']},/1 行无匹配/,'info',0],
      [ok,/回填 1 行/,'success',1],[ok,/取整/,'warning',1,'37.5'],
      [{...ok,no_data:1,no_data_codes:['b']},/另有 1 行/,'warning',1],
      [{...ok,unlinked_cells:1},/未核实/,'warning',1],
      [{...ok,evidence_snapshots:null},/未核实/,'warning',1],
      [{...ok,evidence_snapshots:{...ok.evidence_snapshots,failures:[{}]}},/未核实/,'warning',1],
      [{...ok,evidence_snapshots:{...ok.evidence_snapshots,excluded_cells:1}},/未核实/,'warning',1],
      [{...ok,filled:'1'},/未核实/,'warning',0],[{...none,no_data:-1},/未核实/,'warning',0],
      [{...ok,filled_codes:[]},/未核实/,'warning',0],[{},/未核实/,'warning',0]
    ]) {
      const x=session({ok:true,data},interval);
      await x.run();assert.deepEqual(x.stats(),[1,refresh]);assert.match(x.r.toasts.at(-1).message,message);
      assert.equal(x.r.toasts.at(-1).type,type);
    }
    const retry=session({ok:false,error:'read failed'});await retry.run();
    assert.match(retry.r.toasts.at(-1).message,/read failed/);
    const changed=session({ok:true,data:ok});changed.r.context.currentUserInfo={id:7};
    await changed.run();assert.deepEqual(changed.stats(),[0,0]);
    for(const mode of ['same','new-edit','user','page']){
      let release;const x=session(new Promise(done=>{release=done;}));
      const pending=x.run();await x.run();
      assert.equal(x.r.window.taskEditorAllowsAnalysis(31),false);
      if(mode==='new-edit')await x.r.call('updateMetricNumeric',1,'actual','0');
      if(mode==='page')x.r.context.currentPage='page-task-center';
      if(mode==='user')x.r.context.currentUserInfo={id:7};
      release({ok:true,data:ok});await pending;
      assert.deepEqual(x.stats(),[1,mode==='same'?1:0]);assert.equal(x.r.toasts.some(a=>a.type==='success'),mode==='same');
      if(mode==='new-edit')assert.equal(x.r.window.taskEditorAllowsAnalysis(31),false);
    }
  });

  await check('W5_2_Q086_TEMPORAL_VALUES_REJECT_AMBIGUITY_AND_RETAIN_TRUE_ZERO', async () => {
    const { r, writes } = taskEditorPasteFixture();
    const update = (field, val) => r.call('updateTemporalMetric', 7, field, val);
    for (const bad of ['', '0', '-1', '120min', '1.5', '1441']) {
      assert.equal(await update('sample_interval_mins', bad), false);
    }
    for (const bad of ['1,23', '25kg', '1e-500', '1e500']) {
      assert.equal(await update('value_t_minus_1', bad), false);
    }
    assert.equal(writes.length, 0);
    assert.equal(await r.call('saveTaskDataEditor', 31), false);
    assert.equal(await update('sample_interval_mins', '1440'), true);
    assert.equal(await update('value_t_minus_1', '0e-500'), true);
    assert.equal(await update('current_value', '－５．３'), true);
    assert.equal(await update('value_t_minus_2', ''), true);
    assert.deepEqual(writes, [
      [7, { sample_interval_mins: 1440 }], [7, { value_t_minus_1: 0 }],
      [7, { current_value: -5.3 }], [7, { value_t_minus_2: null }],
    ]);
  });

  await check('W5_2_Q099_GRID_PASTE_DOES_NOT_SHIFT_HIDDEN_ROWS_OR_CROSS_COLUMNS', async () => {
    const { r, cards, writes, paste } = taskEditorPasteFixture();
    const first = cards[0].fields.actual;
    cards[1].fields.actual.offsetParent = null;
    assert.equal(await paste(first, '1\n2'), false);
    assert.equal(writes.length, 0);
    assert.equal(cards[2].fields.actual.value, '', '隐藏行不能让下一可见行接走数值');
    cards[1].fields.actual.offsetParent = {};
    assert.equal(await paste(first, '1\t2\t3'), false, '不能从实际值/均值跨入其他业务区');
    assert.equal(await paste(first, '2\n1,5'), false, '不能部分写入含歧义数字的剪贴板');
    assert.equal(writes.length, 0);
    assert.match(r.toasts.at(-1).message, /无效数字/);

    assert.equal(await paste(first, '2\n\n5'), true);
    assert.deepEqual(writes, [[1, { actual_value: 2 }], [3, { actual_value: 5 }]]);
    assert.equal(cards[1].fields.actual.value, '', '空剪贴板行保持占位但不清空或改写');
  });

  await check('W5_2_Q099_GRID_PASTE_OVERWRITE_NEEDS_CONFIRMATION_AND_REAL_RECEIPTS', async () => {
    const { r, cards, writes, paste, confirmations } = taskEditorPasteFixture();
    const first = cards[0].fields.actual;
    first.value = '34';
    assert.equal(await paste(first, '2\t6'), undefined);
    assert.equal(writes.length, 0);
    assert.match(confirmations[0].message, /写入 2.*覆盖 1/);
    first.value = '36';
    assert.equal(await confirmations[0].apply(), false);
    assert.equal(writes.length, 0);

    let releaseAverage;
    r.window.api.process.updateMetricValue = (id, value) => {
      writes.push([id, { ...value }]);
      return value.actual_value != null ? Promise.resolve(true) : new Promise((resolve) => { releaseAverage = resolve; });
    };
    await paste(first, '2\t6');
    const pending = confirmations[1].apply();
    await new Promise(setImmediate);
    assert.equal(writes.length, 2);
    assert.ok(!r.toasts.some(({type}) => type === 'success'));
    releaseAverage({ ok: false, error: '样例均值未保存' });
    assert.equal(await pending, false);
    assert.match(r.toasts.at(-1).message, /已保存 1 个，未保存 1 个/);
    assert.equal(await r.call('saveTaskDataEditor', 31), false);
    assert.ok(!r.toasts.some(({type}) => type === 'success'));
  });

  console.log(JSON.stringify({ passed: pass.length, failed: fail.length, failures: fail }, null, 2));
  process.exitCode = fail.length ? 1 : 0;
})();
