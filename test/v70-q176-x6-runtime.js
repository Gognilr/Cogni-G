'use strict';
// V7 Q176: 真 X6、常驻 P&ID、两页实际函数。仅图数据/会话/导航宿主为合成输入，不启动 Electron 用户库。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const root = path.resolve(__dirname, '..');
const read = name => fs.readFileSync(path.join(root, 'src/renderer', name), 'utf8');
const app = read('app.js');
const fragment = (start, end) => app.slice(app.indexOf(start), app.indexOf(end, app.indexOf(start)));
const runtime = [
  fragment('var OPERATOR_VISIBLE_PAGES', 'function setNavItemVisibility'),
  fragment('var _navSeq =', 'function _markPageEdit'),
  fragment('var _pageRuntimeLoads =', '// opts.settingsTab'),
  read('pages/pid-symbols.js'), read('pages/page-decision-center.js'), read('pages/page-task-data-editor.js')
].join('\n;\n');
const base = 'http://q176.invalid';
async function fixture(browser, intercept) {
  const page = await browser.newPage();
  page.setDefaultTimeout(3500);
  const requests = [], errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== base) return route.abort();
    if (url.pathname === '/src/renderer/index.html') return route.fulfill({contentType:'text/html',body:'<!doctype html><main></main>'});
    requests.push(url.pathname);
    if (!/^\/node_modules\/@antv\/x6(-plugin-export)?\/dist\/index\.js$/.test(url.pathname)) return route.abort();
    if (intercept && await intercept(route, requests.length)) return;
    await route.fulfill({path:path.join(root, url.pathname),contentType:'application/javascript'});
  });
  await page.goto(base + '/src/renderer/index.html');
  await page.evaluate(() => {
    const actions = {};
    window.gwRegisterActions = handlers => Object.assign(actions, handlers);
    window.gwAction = name => 'data-handler="' + name + '"';
    document.addEventListener('click', e => {
      const name = e.target.closest('[data-handler]')?.dataset.handler;
      if (name) actions[name]();
    });
    window.GwFeatureModules = {taskDataEditorState:{get:() => null}};
    window.icon = () => ''; window.t = k => k; window.gwUnwrap = x => x; window.showToast = () => {};
    window.currentUserInfo = {id:17,role:'operator'};
    window.enter = pageId => { window.currentPage = pageId; _beginPageVisit(pageId).ready = true; };
    const nodes = ['coke_drum','heat_exchanger','compressor','pump','sink','source','sample','custom','pump'].map((type,i) => ({
      node_code:'code'+i,node_id:'id'+i,node_type:type,x:i*115,y:20,process_code:i===8?'B':'A'
    }));
    const edges = [4,5,6,7,8].map(i => ({from_node:'id0',to_node:'id'+i,edge_type:'material'}));
    window.api = {settingsControl:{getPreference:async()=> '0'},graph:{
      validateTaskBalance:async()=>({violations:[]}), listAllBoundMetrics:async()=>[{field_code:'k',node_id:'id0'}],
      listAll:async()=>({nodes,edges})
    }};
    window.openDecision = async (empty=false) => {
      enter('page-decision-center');
      window._currentDecisionTaskId = 10;
      const html = await _buildDecisionGraphOverlaySection(10,{process_code:'A'},empty?[]:[{id:1,action_target_code:'k'}],null,null,[],null);
      document.querySelector('main').innerHTML = html;
      _initDecisionGraphOverlay();
      return !!html;
    };
    window.openEditor = (graphOn=false) => {
      enter('page-task-data-editor');
      window.currentEditTaskId = window._currentEditorTaskId = 21;
      window._editorGraphView = graphOn; window._editorHasImported = true;
      window._editorGraphNodeById = Object.fromEntries(nodes.map(n => [n.node_id,n]));
      window._editorGraphEdges = edges;
      window._editorGraphModel = _editorBuildGraphModel({task:{id:21,process_code:'A'},
        process_units:[0,1,2,3,8].map(i=>({id:i+1,unit_code:'code'+i}))});
      document.querySelector('main').innerHTML = _buildEditorGraphViewBar()+'<div id="editorAreaRail">Rail</div>'+_buildEditorGraphViewCanvas();
      _editorSyncTopNav(true);
    };
  });
  await page.addScriptTag({content:runtime});
  assert.deepEqual(errors,[]);
  assert.deepEqual(await page.evaluate(()=> ['page-process-graph','page-decision-center','page-task-data-editor'].map(isPageAllowedForCurrentRole)), [false,true,true]);
  return {page,requests,errors};
}
async function run() {
  const browser = await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH || undefined});
  let fails = 0;
  async function test(label, fn, intercept) {
    const context = await fixture(browser,intercept);
    try {
      await fn(context.page,context.requests);
      assert.deepEqual(context.errors,[]);
      assert.ok(context.requests.every(u=>u.startsWith('/node_modules/@antv/')));
      console.log('PASS',label);
    } catch(e) { console.error('FAIL',label, String(e),context.errors); fails++; }
    finally { await context.page.close(); }
  }
  try {
    console.log('Chromium',browser.version());
    await test('冷进决策、无内容不加载、只加载共享依赖',async(p,req)=>{
      assert.equal(await p.evaluate(()=>openDecision(true)),false); assert.equal(req.length,0);
      assert.equal(await p.evaluate(()=>openDecision()),true);
      await p.waitForSelector('#decisionOverlayCanvas .x6-node');
      assert.equal(await p.evaluate(()=>_decisionOverlayGraph.getCellById('id0').shape),'pid');
      assert.equal(await p.evaluate(()=>!!_decisionOverlayGraph.getCellById('id8')),false);
      assert.equal(await p.evaluate(()=>typeof X6PluginExport.Export),'function'); assert.equal(req.length,2);
    });
    await test('冷进编辑、点击切换、导入设备与 IO、无越界、共用一次',async(p,req)=>{
      await p.evaluate(()=>openEditor()); assert.equal(req.length,0);
      await p.click('#editorGraphViewToggle');
      await p.waitForSelector('#editorGraphCanvas .x6-node');
      assert.deepEqual(await p.evaluate(()=>_editorGraph.getNodes().map(n=>n.id).sort()),['id0','id1','id2','id3','id4','id5','id6']);
      assert.equal(req.length,1);
      await p.click('#editorGraphViewToggle');
      assert.equal(await p.evaluate(()=>_editorGraph),null);
      await p.evaluate(()=>openDecision());
      await p.waitForSelector('#decisionOverlayCanvas .x6-node');
      assert.equal(req.length,2);
    });
    await test('并发请求只装一份核心；无命中不退到其他工艺',async(p,req)=>{
      assert.deepEqual(await p.evaluate(async()=>{
        const inputs=[];
        api.graph.listAll=async pc=>{inputs.push(pc);return {nodes:[{node_id:'id0',process_code:'B'}],edges:[]};};
        const html=await openDecision();
        return [html,inputs];
      }),[false,['A']]);
      assert.equal(req.length,0);
      await p.evaluate(()=>Promise.all([ensureX6Runtime(true),ensureX6Runtime(false),ensureX6Runtime(true)]));
      assert.equal(req.length,2);
    });
    await test('未绑定任务仅限明确共享节点',async(p,req)=>{
      assert.deepEqual(await p.evaluate(async()=>{
        enter('page-decision-center'); window._currentDecisionTaskId=10;
        const nodes=[{node_id:'id0',process_code:null},{node_id:'id1',process_code:'A'},{node_id:'id2'}];
        api.graph.listAll=async()=>({nodes,edges:[]});
        await _buildDecisionGraphOverlaySection(10,{},[{id:1,action_target_code:'k'}],null,null,[],null);
        window._editorGraphNodeById=Object.fromEntries(nodes.map(n=>[n.node_id,{...n,node_code:n.node_id,node_type:'pump'}]));
        const model=_editorBuildGraphModel({task:{id:10},process_units:nodes.map(n=>({unit_code:n.node_id}))});
        return [_decisionOverlayModel.nodes.map(n=>n.id),model.nodes.map(n=>n.id)];
      }),[['id0'],['id0']]);
      assert.equal(req.length,0);
    });
    await test('脚本失败可重试、不重载成功核心',async(p,req)=>{
      await p.evaluate(()=>openDecision());
      await p.click('#decisionOverlayCanvas button');
      await p.waitForSelector('#decisionOverlayCanvas .x6-node');
      assert.equal(req.length,3);
    },async(route,num)=>{if(num===2){await route.abort();return true;}});
    await test('编辑器缺少核心可重试、表格不被锁死',async(p,req)=>{
      await p.evaluate(()=>openEditor(true));
      await p.click('#editorGraphCanvas button');
      await p.waitForSelector('#editorGraphCanvas .x6-node'); assert.equal(req.length,2);
      await p.click('#editorGraphViewToggle'); assert.ok(await p.isVisible('#editorAreaRail'));
    },async(route,num)=>{if(num===1){await route.abort();return true;}});
    for (const changed of ['visit','actor','task','table','same-task-reopen']) {
      let release; const gate = new Promise(r=>{release=r;});
      await test('加载途中取消 '+changed, async (p,req)=>{
        await p.evaluate(()=>openEditor(true));
        await p.waitForFunction(()=>!!document.querySelector('script[data-page-runtime-src]'));
        await p.evaluate(mode=>{
          if(mode==='visit'){enter('page-dashboard');enter('page-task-data-editor');}
          if(mode==='actor') window.currentUserInfo={id:17,role:'operator'};
          if(mode==='task') window.currentEditTaskId=22;
          if(mode==='table') toggleEditorGraphView();
          if(mode==='same-task-reopen') window._editorGraphModel={...window._editorGraphModel};
        },changed);
        release(); await p.waitForFunction(()=>window.X6 && X6.Graph);
        assert.equal(await p.evaluate(()=>!!_editorGraph),false); assert.equal(req.length,1);
      },async()=>{await gate;});
    }
    await test('离开详情时偏好迟到不重画',async p=>{
      await p.evaluate(()=>{api.settingsControl.getPreference=()=>new Promise(r=>{window.done=r;});return openDecision();});
      await p.waitForFunction(()=>typeof window.done==='function');
      await p.evaluate(()=>{enter('page-dashboard');done('0');});
      assert.equal(await p.evaluate(()=>!!_decisionOverlayGraph),false);
    });
  } finally {await browser.close();}
  if(fails) process.exitCode=1;
}
run().catch(e=>{console.error(e);process.exitCode=1;});
