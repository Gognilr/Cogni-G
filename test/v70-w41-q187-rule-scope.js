'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { loadRenderer } = require('./helpers/renderer-vm');

const EN = (() => {
  const global = {window:{}};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/renderer/locales/en.js'), 'utf8'), global);
  return global.window.__I18N_EN;
})();
const withNewLocale = process.argv.includes('--with-en');
const source = 'src/renderer/pages/page-rules-center.js';
const decode = s => s.replace(/&(amp|quot|lt|gt);/g, (_, q) => ({amp:'&',quot:'"',lt:'<',gt:'>'})[q]);

function attributes(markup) {
  const out = {};
  for (const m of markup.matchAll(/([\w-]+)(?:="([^"]*)")?/g)) out[m[1]] = m[2] == null ? true : decode(m[2]);
  return out;
}

function dom() {
  let nodes = new Map();
  function element(tag, attributes, content) {
    const e = {
      tagName: tag, disabled: !!attributes.disabled, checked: !!attributes.checked, hidden: !!attributes.hidden,
      style: {}, validity: {badInput: false}, getAttribute: n => attributes[n] ?? null, querySelectorAll: () => [],
      textContent: decode(content.replace(/<[^>]*>/g, '')),
    };
    if (tag !== 'select') {
      e.value = attributes.value ?? (tag === 'textarea' ? e.textContent : '');
      if (tag === 'input') e.value = String(e.value).replace(/[\r\n]/g, '');
      if (tag === 'div') {
        let html='', children=[];
        Object.defineProperty(e, 'innerHTML', {get:()=>html, set:value=>{
          children.forEach(id=>nodes.delete(id)); html=value; children=read(value);
        }});
      }
      return e;
    }
    let options = [], index = -1, html = '';
    Object.defineProperties(e, {
      options: { get: () => options },
      selectedIndex: { get: () => index },
      innerHTML: {
        get: () => html,
        set: value => {
          html = value;
          options = [...value.matchAll(/<option\b([^>]*)>([^<]*)<\/option>/g)].map(m => ({
            ...attributesForOption(m[1]), text: decode(m[2]),
          }));
          index = options.findIndex(o => o.selected);
          if (index < 0 && options.length) index = 0;
        },
      },
      value: { get: () => options[index]?.value || '', set: v => { index = options.findIndex(o => o.value === v); } },
    });
    function attributesForOption(markup) { const a = optionsAttrs(markup); return {value:a.value || '', selected:!!a.selected}; }
    e.innerHTML = content;
    return e;
  }
  function optionsAttrs(markup) { return attributes(markup); }
  function read(body) {
      const added=[];
      function add(tag, a, content) {
        if (a.id) {nodes.set(a.id, element(tag,a,content)); added.push(a.id);}
      }
      for (const m of body.matchAll(/<(select|textarea)\b([^>]*)>([\s\S]*?)<\/\1>/g)) {
        const a = attributes(m[2]);
        add(m[1],a,m[3]);
      }
      for (const m of body.matchAll(/<(input|div|button)\b([^>]*)>/g)) {
        const a = attributes(m[2]);
        add(m[1],a,'');
      }
      return added;
  }
  return {
    getElementById: id => nodes.get(id) || null,
    setModal(body) { nodes=new Map(); read(body); },
    clear() { nodes = new Map(); },
  };
}

function rule(overrides = {}) {
  return {
    id: 42, rule_code:'FIXTURE_RULE', rule_name:'虚构界限', rule_type:'parameter_limit', target_scope_type:'metric',
    target_scope_code:'F_TEMP', lower_bound: 1, upper_bound: 10, hit_action:'block', priority_level:'high',
    trigger_expression:'F_TEMP 应在区间 [1, 10]', rule_description:'说明', enabled:true, ...overrides,
  };
}

function rig(initialRule, language = 'zh', fixture = {}) {
  const doc = dom(), writes = [], tokens = [], modals = [], close = [], confirms = [], navigations = [];
  const root = { innerHTML: '', querySelector: () => null };
  const ruleExtra = fixture.rule || {};
  const graphExtra = fixture.graph || {};
  let detail = initialRule, result = {ok:true}, token = 'fixture-approved';
  const page = loadRenderer(fixture.expression ? ['src/renderer/pages/expr-free-text-parser.js', source] : [source], {
    document: doc, Boolean, NaN, ruleTypeLabels: {parameter_limit:'参数限制'},
    currentUserInfo: {role:fixture.role || 'admin'},
    getPageContentEl: () => root,
    showSkeleton: () => {},
    showConfirmModal: (message, apply) => confirms.push({message,apply}),
    switchPage: name => navigations.push(name),
    gwToolbar: ({filters,actions,count}) => filters.join('') + actions.join('') + count,
    gwEmpty: ({title,desc,action}) => [title,desc,action].filter(Boolean).join(' '),
    gwDataTable: ({columns, rows}) => (rows || []).flatMap(row => (columns || []).map(c => c.render ? c.render(row) : '')).join(' '),
    t: (k, p = {}) => (language==='en' ? EN[k] || k : k).replace(/\{(\w+)\}/g, (_, n) => p[n] ?? ''),
    requestCapabilityToken: async (operation, reason) => { tokens.push({operation,reason}); return token; },
    showModal: (title, body, footer) => { modals.push({title,body,footer}); doc.setModal(body + footer); },
    closeModal: () => { close.push(true); doc.clear(); },
    window: {genSequentialCode: () => 'RULE_42', api:{
      rule:{
        getConstraintRuleDetail:async () => detail,
        listConstraintRules:async () => [detail],
        countDraftRules:async () => ({ok:true,data:{count:0,live_draft_rule_ids:[]}}),
        createConstraintRule:async (data,given) => { writes.push({data:JSON.parse(JSON.stringify(data)),given}); return result; },
        ...ruleExtra,
        updateConstraintRule:async (id,data,given) => {
          writes.push({id,data:JSON.parse(JSON.stringify(data)),given});
          return result;
        },
      },
      graph:{
        ...graphExtra,
        listAreaDefs:async () => [{area_code:'A1',area_name:'区域一',process_code:'fcc'}],
        listStageDefs:async () => ({data:[{stage_code:'S1',stage_name:'工段一',process_code:'fcc'}]}),
        listNodes:async () => [{node_code:'U1',node_id:'n1',display_name:'设备一',process_code:'fcc',is_active:1}],
      },
      dict:{listFields:async () => [{field_code:'F_TEMP',field_name:'温度',unit:'℃',process_code:'fcc'}], ...fixture.dict},
    }},
  });
  page.context.renderRulesCenter = () => Promise.resolve();
  return {
    ...page, element: id => doc.getElementById(id), modals, writes, tokens, close, root, confirms, navigations,
    async open() {
      await page.actions['rules.viewDetailEdit'](42);
      // Older registered actions return void while detail and scope reads finish asynchronously.
      await new Promise(resolve => setImmediate(resolve));
    },
    save: () => page.actions['rules.saveEdit'](42),
    value(id, value, action) {
      const el = doc.getElementById(id);
      el.value = value;
      if (action) page.actions['rules.'+action](el);
    },
    setDetail(next) { detail=next; },
    setResult(next) { result=next; },
    setToken(next) { token=next; },
  };
}

test('Q187: global editor stays global/* after a description-only update', async () => {
  const h = rig(rule({ target_scope_type:'global', target_scope_code:'*', trigger_expression:'已有全局元规则', lower_bound:null }), 'en');
  await h.open();
  assert.equal(h.element('erScope').value,'global');
  assert.equal(h.element('erScopeCode').value,'*');
  assert.equal(h.element('erScope').disabled,true);
  assert.equal(h.element('erScopeCode').disabled,true);
  assert.equal(h.element('erBindForm'),null);
  assert.equal(h.element('erScope').options[0].text,EN['全局']);
  h.value('erDesc','只改说明');
  await h.save();
  assert.equal(h.tokens.length,1);
  assert.equal(h.tokens[0].operation,'rule.expression.edit');
  assert.equal(h.writes.length,1);
  assert.equal(h.writes[0].id,42);
  assert.equal(h.writes[0].given,'fixture-approved');
  assert.equal(h.writes[0].data.target_scope_type,'global');
  assert.equal(h.writes[0].data.target_scope_code,'*');
  assert.equal(h.writes[0].data.trigger_expression,'已有全局元规则');
  assert.equal(h.writes[0].data.rule_description,'只改说明');
  assert.equal('binding_form' in h.writes[0].data,false);
});

test('Q187: existing area, stage, unit and metric scopes retain their saved codes; no new global creation', async () => {
  for (const [type, code] of [['area','A1'],['stage','S1'],['unit','U1'],['metric','F_TEMP'],['area','LEGACY-A9']]) {
    const h = rig(rule({target_scope_type:type,target_scope_code:code}));
    await h.open();
    assert.equal(h.element('erScope').value,type);
    assert.equal(h.element('erScopeCode').value,code);
    assert.ok(!h.element('erScope').options.some(option=>option.value==='global'));
    h.value('erDesc','仅改描述');
    await h.save();
    assert.equal(h.writes.length,1);
    assert.equal(h.writes[0].data.target_scope_type,type);
    assert.equal(h.writes[0].data.target_scope_code,code);
  }
});

test('Q187: missing scope, invalid number and backwards or equal bound never request authorization', async () => {
  const h = rig(rule());
  await h.open();
  h.value('erScope','stage','editScopeTypeChange');
  assert.equal(h.element('erScopeCode').value,'');
  await h.save();
  assert.equal(h.toasts.at(-1).message,'请选择作用域编码');
  h.value('erScopeCode','S1','editScopeCodeChange');
  h.value('erLower','11','editBoundsInput');
  assert.equal(h.element('erBoundaryPreview').textContent,'上限必须大于下限');
  await h.save();
  assert.equal(h.toasts.at(-1).message,'上限必须大于下限');
  h.value('erLower','10','editBoundsInput');
  await h.save();
  assert.equal(h.toasts.at(-1).message,'上限必须大于下限');
  h.element('erLower').validity.badInput=true;
  h.value('erLower','','editBoundsInput');
  assert.equal(h.element('erBoundaryPreview').textContent,'范围上下限必须是数值');
  await h.save();
  assert.equal(h.toasts.at(-1).message,'范围上下限必须是数值');
  assert.deepEqual(h.tokens,[]);
  assert.deepEqual(h.writes,[]);
});

test('Q187: generated expressions follow valid numeric fields, preserve their old language and accept one-sided bounds', async () => {
  for (const [locale, generated, expect] of [
    ['zh','F_TEMP 应在区间 [1, 10]','F_TEMP 应在区间 [?, 15.5]'],
    ['en','F_TEMP should be within [1, 10]','F_TEMP should be within [?, 15.5]'],
  ]) {
    const h = rig(rule({trigger_expression:generated}), locale);
    await h.open();
    h.value('erLower','','editBoundsInput');
    h.value('erUpper','15.5','editBoundsInput');
    assert.equal(h.element('erExpr').value,expect);
    assert.match(h.element('erBoundaryPreview').textContent,/15\.5/);
    if (locale==='en') assert.match(h.element('erBoundaryPreview').textContent,/Not set/);
    assert.equal(h.element('erReviewBox').hidden,true);
    await h.save();
    assert.equal(h.writes[0].data.trigger_expression,expect);
    assert.equal(h.writes[0].data.lower_bound,null);
    assert.equal(h.writes[0].data.upper_bound,15.5);
  }
});

test('Q102/Q187: deleting the last numeric bound cannot silently save an empty rule; zero and one-sided edits survive', async () => {
  for (const [lo, hi, language] of [[null, 10, 'zh'], [0, null, 'en'], [1, 10, 'zh']]) {
    const h = rig(rule({lower_bound:lo, upper_bound:hi, trigger_expression:'F_TEMP 应在区间 [' + (lo ?? '?') + ', ' + (hi ?? '?') + ']'}), language);
    await h.open();
    const closed = h.close.length;
    h.value('erLower','','editBoundsInput');
    h.value('erUpper','','editBoundsInput');
    await h.save();
    assert.equal(h.tokens.length,0);
    assert.equal(h.writes.length,0);
    assert.equal(h.close.length,closed);
    assert.equal(h.toasts.at(-1).type,'error');
    assert.equal(h.toasts.at(-1).message,language === 'en' ? 'Enter at least one numeric limit or set a structured constraint' : '请至少填写一个数值界限，或设置结构化约束');
    h.value('erLower','0','editBoundsInput');
    await h.save();
    assert.equal(h.writes.length,1);
    assert.equal(h.writes[0].data.lower_bound,0);
    assert.equal(h.writes[0].data.upper_bound,null);
    assert.equal(h.writes[0].data.trigger_expression,'F_TEMP 应在区间 [0, ?]');
  }
});

test('Q102/Q187: structured replacement, global metadata and existing text drafts do not require numeric limits', async () => {
  const h = rig(rule());
  await h.open();
  h.value('erLower','','editBoundsInput');
  h.value('erUpper','','editBoundsInput');
  h.value('erBindForm','forbidden');
  h.actions['rules.bindingFormChange']('er');
  assert.equal(h.element('erExpr').value,'按结构化约束校核');
  await h.save();
  assert.equal(h.tokens.length,0,'an incomplete binding cannot replace the last numeric limit');
  h.element('erBindFields_forbidden').querySelectorAll = () => [{value:'F_TEMP'}];
  await h.save();
  assert.equal(h.writes.length,1);
  assert.equal(h.writes[0].data.binding_form,'forbidden');
  assert.equal(h.writes[0].data.trigger_expression,'按结构化约束校核');

  const global = rig(rule({target_scope_type:'global',target_scope_code:'*',trigger_expression:'已有全局元规则'}));
  await global.open();
  global.value('erLower','','editBoundsInput');
  global.value('erUpper','','editBoundsInput');
  global.element('erReviewRange').checked=true;
  await global.save();
  assert.equal(global.writes[0].data.target_scope_code,'*');
  assert.equal(global.writes[0].data.trigger_expression,'已有全局元规则');

  const draft = rig(rule({source:'auto_from_rejection',enabled:false,lower_bound:null,upper_bound:null,trigger_expression:'保留人工核实说明'}));
  await draft.open();
  draft.value('erDesc','先修改草稿');
  await draft.save();
  assert.equal(draft.writes[0].data.enabled,false);
  assert.equal(draft.writes[0].data.trigger_expression,'保留人工核实说明');
});

test('Q187: custom/AST expressions stay intact; later changes invalidate review and need confirmation', async () => {
  const sourceText = '{\n  "op":"gt",\n  "value":10\n}';
  const h = rig(rule({trigger_expression:sourceText}), withNewLocale ? 'en' : 'zh');
  await h.open();
  h.value('erUpper','18','editBoundsInput');
  assert.equal(h.element('erReviewBox').hidden,false);
  if (withNewLocale) assert.match(h.modals[0].body,/The scope or limits have changed/);
  await h.save();
  assert.equal(h.tokens.length,0);
  assert.equal(h.toasts.at(-1).message,withNewLocale ? 'Check the original trigger expression before saving.' : '请先核对原触发表达式');
  h.element('erReviewRange').checked=true;
  h.value('erUpper','19','editBoundsInput');
  assert.equal(h.element('erReviewRange').checked,false);
  await h.save();
  assert.equal(h.writes.length,0);
  h.element('erReviewRange').checked=true;
  await h.save();
  assert.equal(h.writes[0].data.trigger_expression,sourceText);
  assert.equal(h.writes[0].data.upper_bound,19);

  const manual = rig(rule({trigger_expression:'保留自定义触发条件'}));
  await manual.open();
  manual.value('erUpper','40','editBoundsInput');
  manual.value('erExpr','我明确更新为另一条触发条件','editExpressionInput');
  assert.equal(manual.element('erReviewBox').hidden,true);
  manual.value('erUpper','41','editBoundsInput');
  assert.equal(manual.element('erReviewBox').hidden,false);
  await manual.save();
  assert.equal(manual.writes.length,0);
  manual.value('erExpr','按上限 41 人工复核','editExpressionInput');
  await manual.save();
  assert.equal(manual.writes[0].data.trigger_expression,'按上限 41 人工复核');
});

test('Q187: failed reads open no editor; refused writes retain the dialog and neither refresh nor report success', async () => {
  const h = rig({ok:false,error:'read error'});
  await h.open();
  assert.equal(h.modals.length,0);
  assert.equal(h.toasts.at(-1).message,'获取规则失败');
  h.setDetail(rule());
  await h.open();
  h.setToken(null);
  await h.save();
  assert.equal(h.writes.length,0);
  h.setToken('fresh');
  h.setResult({ok:false,error:'fixture rejection'});
  const closes = h.close.length;
  await h.save();
  assert.equal(h.writes.length,1);
  assert.equal(h.close.length,closes);
  assert.equal(h.toasts.at(-1).type,'error');
  assert.match(h.toasts.at(-1).message,/fixture rejection/);
  assert.ok(h.element('erScope'));
});

const nextEventLoop = () => new Promise(resolve => setImmediate(resolve));
async function createModal(h, scope='metric', value='F_TEMP') {
  await h.actions['rules.showCreateModal']();
  await nextEventLoop();
  h.value('crName','示例工艺控制');
  h.value('crScope',scope,'scopeTypeChange');
  h.value('crScopeCode',value,'scopeCodeChange');
}
async function submitCreate(h) {
  await h.actions['rules.createRule']();
  await nextEventLoop();
}

test('Q094: draft title and capability are honest; editing cannot activate a draft', async () => {
  const h = rig(rule({source:'auto_from_rejection', enabled:false, lower_bound:0.00000003}));
  const tail = h.actions['rules.viewDetail'](42);
  await tail; await nextEventLoop();
  assert.match(h.modals.at(-1).body,/3e-8|0\.00000003/);
  await h.open();
  assert.equal(h.element('erEnabled').disabled,true);
  h.element('erEnabled').checked=true;
  await h.save();
  assert.equal(h.writes[0].data.enabled,false);
  h.actions['rules.confirmDraft'](42);
  assert.match(h.confirms[0].message,/启用不等于可自动拦截/);
  assert.match(h.confirms[0].message,/不计为已通过/);
  const reader = rig(rule(), 'zh', {role:'operator'});
  reader.actions['rules.viewDetail'](42);
  await nextEventLoop();
  assert.ok(reader.modals.length);
  assert.doesNotMatch(reader.modals.at(-1).footer,/rules.viewDetailEdit/);
  await reader.open();
  assert.equal(reader.modals.length,1);
  reader.actions['rules.confirmDraft'](42);
  assert.deepEqual(reader.confirms,[]);
});

test('Q102: inclusive one-sided input sets persisted numeric data including zero', async () => {
  for(const [op, input, bounds] of [['gte','0',[0,null]],['lte','-0.125',[null,-0.125]]]) {
    const h = rig(rule());
    await createModal(h);
    assert.doesNotMatch(h.modals[0].body,/<option value="(gt|lt|eq)"/);
    h.value('crExprOp',op,'exprOpChange');
    h.value('crExprValue',input,'exprValueInput');
    await submitCreate(h);
    assert.equal(h.tokens[0].operation,'rule.expression.edit');
    assert.equal(h.writes.length,1);
    assert.deepEqual([h.writes[0].data.lower_bound,h.writes[0].data.upper_bound],bounds);
    assert.match(h.writes[0].data.trigger_expression,/F_TEMP/);
  }
});

test('Q102: missing numerical bounds, inverted range and unstructured area reject prior to capability', async () => {
  const h = rig(rule());
  await createModal(h);
  await submitCreate(h);
  assert.match(h.toasts.at(-1).message,/至少填写一个数值界限/);
  h.value('crExprOp','lte','exprOpChange');
  await submitCreate(h);
  assert.match(h.toasts.at(-1).message,/填写单侧数值界限/);
  h.value('crExprOp','between','exprOpChange');
  h.value('crExprLo','5'); h.actions['rules.betweenSync']('lo');
  h.value('crExprHi','2'); h.actions['rules.betweenSync']('hi');
  await submitCreate(h);
  assert.match(h.toasts.at(-1).message,/上限必须大于下限/);
  h.value('crScope','area','scopeTypeChange');
  h.value('crScopeCode','A1','scopeCodeChange');
  h.value('crExprOp','gte','exprOpChange');
  h.value('crExprValue','1','exprValueInput');
  await submitCreate(h);
  assert.match(h.toasts.at(-1).message,/需要设置结构化约束/);
  assert.deepEqual(h.tokens,[]);
  assert.deepEqual(h.writes,[]);
});

test('Q121: failed conflict checks keep known cards, do not claim clean, and retry real adapters', async () => {
  let phase='conflict-error'; const calls=[];
  const card={field_code:'F_TEMP',field_name:'虚构温度',unit:'℃',manipulable:true,items:[]};
  const h = rig(rule(), 'zh', {role:'operator', graph:{listProcesses:async () => phase==='process-error' ? {ok:false} : {ok:true,data:[{process_code:'fcc',process_name:'虚构工艺'}]}},rule:{
    getParameterBoundaryCards:async code => {calls.push(['cards',code]);return {ok:true,data:{cards:[card],process_items:[]}};},
    getBoundaryConflicts:async code => {calls.push(['check',code]);return phase==='conflict-error' ? {ok:false} : {ok:true,data:{conflicts:phase==='empty'?[]:[{kind:'bounds_inverted', field_code:'F_TEMP', field_name:'虚构温度', process_code:'fcc', source:'rule', editor:{kind:'field_dictionary',field_code:'F_TEMP'}}]}};},
  }});
  await h.call('_renderBoundaryTab');
  assert.match(h.root.innerHTML,/虚构温度/);
  assert.match(h.root.innerHTML,/当前无法确认是否存在矛盾/);
  assert.doesNotMatch(h.root.innerHTML,/没有发现边界矛盾/);
  assert.match(h.root.innerHTML,/rules.boundaryRetry/);
  phase='issue';
  await h.actions['rules.boundaryRetry']();
  assert.match(h.root.innerHTML,/1 处不能视为已通过校核/);
  assert.doesNotMatch(h.root.innerHTML,/rules\.boundaryConflictEdit|rules\.boundaryEdit/);
  h.actions['rules.boundaryConflictEdit'](0);
  assert.deepEqual(h.navigations,[]);
  phase='empty';
  await h.call('_renderBoundaryTab');
  assert.match(h.root.innerHTML,/没有发现边界矛盾/);
  phase='process-error';
  await h.call('_renderBoundaryTab');
  assert.match(h.root.innerHTML,/工艺列表读取失败/);
  assert.doesNotMatch(h.root.innerHTML,/没有发现边界矛盾|还没有工艺|虚构温度/);
  assert.deepEqual(calls,[['cards','fcc'],['check','fcc'],['cards','fcc'],['check','fcc'],['cards','fcc'],['check','fcc']]);
});

test('Q119: the renderer requires explicit per-row selection and forwards only selected rows with unchanged authority', async () => {
  let withNew=true; const commits=[];
  const h = rig(rule(), 'zh', {rule:{
    previewConstraintRulesImport: async () => ({ok:true,data:{
      valid:true,preview_id:withNew?'fixture-preview':null,file_name:'safe.xlsx',total_rows:withNew?4:3,
      valid_rows:withNew?1:0,identical_rows:1,conflicts:[{row:3,code:'FIRST',fields:['upper_bound']},{row:5,code:'SECOND',fields:['enabled']}],
    }}),
    importConstraintRules: async (...args) => { commits.push(Array.from(args.slice(0,2)).concat([Array.from(args[2])])); return {ok:true,data:{imported:1,skipped:3}}; },
  }});
  await h.actions['rules.importRules']();
  assert.match(h.modals.at(-1).body,/新增 1 条，完全一致 1 条，同码有差异 2 条/);
  assert.match(h.modals.at(-1).body,/FIRST.*上限/);
  assert.match(h.modals.at(-1).body,/不会覆盖/);
  assert.equal(h.element('rulesConfirmImportButton').disabled,true);
  await h.actions['rules.confirmImport']();
  assert.deepEqual(h.tokens,[]);
  h.actions['rules.importSkipRow']('3',{checked:true});
  h.actions['rules.importSkipRow']('4',{checked:true}); // a new row cannot be selected or silently omitted
  assert.equal(h.element('rulesConfirmImportButton').disabled,true);
  h.actions['rules.importSkipRow']('5',{checked:true});
  assert.equal(h.element('rulesConfirmImportButton').disabled,false);
  h.actions['rules.importSkipRow']('3',{checked:false});
  assert.equal(h.element('rulesConfirmImportButton').disabled,true);
  h.actions['rules.importSkipRow']('3',{checked:true});
  await h.actions['rules.confirmImport']();
  assert.equal(h.tokens[0].operation,'rule:importConstraintRules');
  assert.deepEqual(commits,[['fixture-preview','fixture-approved',[3,5]]]);
  assert.match(h.toasts.at(-1).message,/成功 1 条，跳过 3 条/);
  withNew=false;
  await h.actions['rules.importRules']();
  assert.match(h.modals.at(-1).body,/没有新增规则，未写入任何规则/);
  assert.doesNotMatch(h.modals.at(-1).footer,/rules.confirmImport/);
});

test('Q118: expression dropdown, shortcut and saved AST agree on process vs explicit shared scope', async () => {
  const exprWrites=[];
  const fields=[
    {field_code:'SHARED',field_name:'公共压力',process_code:null},
    {field_code:'FCC_TEMP',field_name:'本工艺温度',process_code:'fcc'},
    {field_code:'OTHER',field_name:'其他工艺温度',process_code:'other'},
    {field_code:'ORPHAN',field_name:'历史未归属'},
  ];
  const h=rig(rule(),'zh',{expression:true,dict:{listFields:async()=>fields},graph:{
    listProcesses:async()=>({ok:true,data:[{process_code:'fcc'},{process_code:'other'}]}),
  },rule:{saveExpressionRule:async (...args)=>{exprWrites.push(JSON.parse(JSON.stringify(args)));return {ok:true};}}});
  await h.actions['rules.exprShowModal'](0,'upper_limit');
  const opts=()=>h.element('exprRow0_leftField').options.map(o=>o.value);
  assert.deepEqual(opts(),['','SHARED']);
  h.value('exprScope','fcc','exprScopeChange');
  assert.deepEqual(opts(),['','SHARED','FCC_TEMP']);
  h.value('exprFreeText','其他工艺温度 > 40');
  h.actions['rules.exprFreeTextParse']();
  assert.match(h.element('exprFreeTextMsg').innerHTML,/找不到字段/);
  assert.deepEqual(h.tokens,[]);
  h.value('exprFreeText','本工艺温度 > 40');
  h.actions['rules.exprFreeTextParse']();
  assert.equal(h.element('exprRow0_leftField').value,'FCC_TEMP');
  h.value('exprScope','',null); // simulate stale or mismatching selection reaching save
  await h.actions['rules.exprSaveFromEditor'](0);
  assert.match(h.toasts.at(-1).message,/当前作用域不可用/);
  assert.deepEqual(exprWrites,[]);
  assert.deepEqual(h.tokens,[]);
  h.value('exprScope','fcc','exprScopeChange');
  await h.actions['rules.exprSaveFromEditor'](0);
  assert.equal(exprWrites.length,1);
  assert.equal(exprWrites[0][0].process_code,'fcc');
  assert.deepEqual(exprWrites[0][0].expr.l,{t:'field',code:'FCC_TEMP'});
  assert.equal(exprWrites[0][1],'fixture-approved');
});

test('Q118: stale ownership is refreshed and failed dictionary reads are not opening an empty editor', async () => {
  let readFailure=true, process='fcc', reads=0;
  const h=rig(rule(),'zh',{expression:true,dict:{listFields:async()=>{reads++; return readFailure ? {ok:false} : [{field_code:'MOVED',field_name:'迁移字段',process_code:process}];}},graph:{
    listProcesses:async()=>({ok:true,data:[{process_code:'fcc'},{process_code:'other'}]}),
  }});
  await h.actions['rules.exprShowModal'](0);
  assert.equal(h.modals.length,0);
  assert.match(h.toasts.at(-1).message,/读取失败/);
  readFailure=false;
  await h.actions['rules.exprShowModal'](0);
  h.value('exprScope','fcc','exprScopeChange');
  assert.ok(h.element('exprRow0_leftField').options.some(o=>o.value==='MOVED'));
  h.actions['rules.closeModal']();
  process='other';
  await h.actions['rules.exprShowModal'](0);
  h.value('exprScope','fcc','exprScopeChange');
  assert.ok(!h.element('exprRow0_leftField').options.some(o=>o.value==='MOVED'));
  assert.equal(reads,3);
});


test('Q120: actual advanced expression can be previewed, confirmed, edited, and saved as a safe AST', async () => {
  const outputs=[];
  const process=[{process_code:'fcc',process_name:'虚构工艺'}];
  const fields=[
    {field_code:'A',field_name:'蒸汽压力',process_code:null},
    {field_code:'B',field_name:'夹套#温度℃',process_code:null},
  ];
  const h=rig(rule(),'zh',{expression:true,dict:{listFields:async()=>fields},graph:{
    listProcesses:async()=>({ok:true,data:process}),
  },rule:{
    saveExpressionRule:async (...args)=>{outputs.push(JSON.parse(JSON.stringify(args)));return {ok:true};},
    listExpressionRules:async()=>({ok:true,data:[{...outputs[0][0],id:900}]}),
  }});
  await h.actions['rules.exprShowModal'](0,'upper_limit');
  const formula='非（sqrt（[夹套#温度℃]）≥１ｅ－３且蒸汽压力≤4）';
  h.value('exprFreeText',formula,'exprQuickTextChanged');
  await h.actions['rules.exprSaveFromEditor'](0);
  assert.match(h.toasts.at(-1).message,/请重新解析/);
  h.actions['rules.exprFreeTextParse']();
  assert.equal(h.element('exprStructuredBox').hidden,true);
  assert.match(h.element('exprAdvancedBox').innerHTML,/NOT/);
  assert.match(h.element('exprAdvancedBox').innerHTML,/sqrt/);
  await h.actions['rules.exprSaveFromEditor'](0);
  assert.match(h.toasts.at(-1).message,/先核对并确认/);
  assert.equal(h.tokens.length,0);
  h.element('exprCheckAdvanced').checked=true;
  h.value('exprFreeText',formula+' 或 [陌生字段] > 0','exprQuickTextChanged');
  h.actions['rules.exprFreeTextParse']();
  await h.actions['rules.exprSaveFromEditor'](0);
  assert.equal(outputs.length,0);
  assert.match(h.element('exprFreeTextMsg').innerHTML,/找不到字段/);
  h.value('exprFreeText',formula,'exprQuickTextChanged');
  h.actions['rules.exprFreeTextParse']();
  h.element('exprCheckAdvanced').checked=true;
  await h.actions['rules.exprSaveFromEditor'](0);
  assert.equal(outputs.length,1);
  const ast=outputs[0][0].expr;
  assert.equal(ast.t,'not'); assert.equal(ast.x.op,'and');
  assert.equal(ast.x.l.l.name,'sqrt'); assert.equal(ast.x.l.l.args[0].code,'B');
  assert.equal(ast.x.l.r.v,0.001);
  assert.equal(ast.x.r.l.code,'A');
  assert.ok(!JSON.stringify(outputs[0]).includes('夹套#温度℃'));
  h.context._rulesCenterTab='expression_rules';
  await h.call('_renderExpressionRulesTab');
  await h.actions['rules.exprShowModal'](900);
  assert.match(h.element('exprAdvancedBox').innerHTML,/NOT/);
  h.value('exprName','已有复杂规则改说明');
  h.element('exprCheckAdvanced').checked=true;
  await h.actions['rules.exprSaveFromEditor'](900);
  assert.equal(outputs[1][0].id,900);
  assert.deepEqual(outputs[1][0].expr,ast);
});

test('Q120: read failure has retry, read-only users see no mutation actions, and a real empty list stays empty', async () => {
  let readFailure=true;
  const h=rig(rule(),'zh',{role:'operator',expression:true,graph:{
    listProcesses:async()=>({ok:true,data:[]}),
  },rule:{listExpressionRules:async()=>readFailure?{ok:false}:{ok:true,data:[]}}});
  h.context._rulesCenterTab='expression_rules';
  await h.call('_renderExpressionRulesTab');
  assert.match(h.root.innerHTML,/表达式约束读取失败/);
  assert.match(h.root.innerHTML,/rules.exprRetry/);
  assert.doesNotMatch(h.root.innerHTML,/暂无表达式约束规则|0 条|rules.exprShowModal/);
  readFailure=false;
  await h.actions['rules.exprRetry']();
  assert.match(h.root.innerHTML,/暂无表达式约束规则/);
  assert.doesNotMatch(h.root.innerHTML,/rules.exprShowModal/);
  await h.actions['rules.exprShowModal'](0);
  assert.equal(h.modals.length,0);
  h.actions['rules.exprDeleteRule'](42,'testing');
  assert.deepEqual(h.confirms,[]);
});
