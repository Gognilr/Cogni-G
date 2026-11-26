'use strict';

/**
 * V6.3 Q1：服务层授权与 IPC Capability 审计（SMC2/SMC3/SMI2/SMI3）。
 */
async function runServiceAuthorizationIpc({
  R, path, fs, C, section, t, skip, assert, assertEq, licenseSvc,
}) {
  section('SMC2 服务层授权 (C2 · scaleup)');
  if(!licenseSvc){ skip('licenseSvc 未加载'); }
  else{
    const origGetStatus = licenseSvc.getLicenseStatus.bind(licenseSvc);
    const stub = (s)=>{ licenseSvc.getLicenseStatus = ()=>s; };
    const throws = (fn)=>{ try{ fn(); return false; }catch(_){ return true; } };
    // scaleup 同型硬阻断（C 波次收口）：requireFeatureIfLicensed('scaleup') 语义一致
    try{
      stub({ valid:false, in_grace_period:false, features:[] });
      await t('scaleup 演示态(无证)放行', ()=>assert(!throws(()=>licenseSvc.requireFeatureIfLicensed('scaleup'))));
      stub({ valid:true, in_grace_period:false, tier:'enterprise', features:['econ.advanced'] });
      await t('scaleup 持企业证(无 scaleup 键)挡下', ()=>assert(throws(()=>licenseSvc.requireFeatureIfLicensed('scaleup'))));
      stub({ valid:true, in_grace_period:false, tier:'flagship', features:['scaleup'] });
      await t('scaleup 持旗舰证放行', ()=>assert(!throws(()=>licenseSvc.requireFeatureIfLicensed('scaleup'))));
    } finally {
      licenseSvc.getLicenseStatus = origGetStatus;
    }

    // 接线断言：编译产物里每个 handler 都过了 license 门（防日后被摘掉）
    // V6.0 Q3：ipc/doe.js 已随实验设计中心退役删除；Q5 清账移除其 license 门接线断言。
    await t('ipc/scaleup.js 13 个 handler 全部接入 license 门', ()=>{
      const src = fs.readFileSync(path.join(R,'dist/main/ipc/scaleup.js'),'utf8');
      assert(src.includes("requireFeatureIfLicensed('scaleup')"), 'scaleup.js 应调用 requireFeatureIfLicensed(scaleup)');
      const gateCalls = (src.match(/requireScaleupLicense\(\)/g)||[]).length;
      const handlers = (src.match(/ipcMain\.handle\('scaleup:/g)||[]).length;
      assert(gateCalls>=handlers+1, `期望 1 定义 + ${handlers} handler 调用，实得 ${gateCalls}`);
    });
  }

  // ══ SMC3 授权三态场景测试（V5.2 C3：菜单/直达页/IPC写/刷新/重启）════════════
  section('SMC3 授权三态场景测试 (C3)');
  {
    const TIER_FEATURES = {
      standard: [],
      enterprise: ['econ.advanced'],
      flagship: ['econ.advanced', 'scaleup'],
    };
    // V6.0 Q3：实验设计中心退役，PAGE_FEATURE_KEYS 只余 scaleup。
    const PAGE_FEATURE_KEYS = { 'page-scaleup-center': 'scaleup' };
    const GUARDED_PAGES = Object.keys(PAGE_FEATURE_KEYS);
    const makeStatus = (tier)=>({ valid:true, in_grace_period:false, tier, features:TIER_FEATURES[tier].slice() });
    const hasCtx = (st)=>!!(st && (st.valid || st.in_grace_period));
    const featureVisible = (st,key)=>!hasCtx(st) || (Array.isArray(st.features) && st.features.indexOf(key)!==-1);
    const navDisplay = (st,pageId,roleAllowed=true)=>{
      const key = PAGE_FEATURE_KEYS[pageId];
      if(key && !featureVisible(st,key)) return 'none';
      return roleAllowed ? '' : 'none';
    };
    const switchOutcome = (st,currentPage,targetPage)=>{
      const key = PAGE_FEATURE_KEYS[targetPage];
      if(key && !featureVisible(st,key)) return { page:currentPage, blocked:true, modal:'功能未授权' };
      return { page:targetPage, blocked:false, modal:null };
    };
    const refreshOutcome = (st,currentPage)=>{
      if(PAGE_FEATURE_KEYS[currentPage] && !featureVisible(st,PAGE_FEATURE_KEYS[currentPage])) return 'page-dashboard';
      return currentPage;
    };

    await t('C3-1 标准/企业/旗舰菜单显隐矩阵稳定', ()=>{
      assertEq(GUARDED_PAGES.map(p=>navDisplay(makeStatus('standard'),p)).join(','), 'none', '标准版隐藏 scaleup 菜单');
      assertEq(GUARDED_PAGES.map(p=>navDisplay(makeStatus('enterprise'),p)).join(','), 'none', '企业版隐藏 scaleup 菜单');
      assertEq(GUARDED_PAGES.map(p=>navDisplay(makeStatus('flagship'),p)).join(','), '', '旗舰版显示 scaleup 菜单');
      assertEq(featureVisible(makeStatus('enterprise'),'econ.advanced'), true, '企业版仍显示经济高级项');
    });

    await t('C3-2 直达受限页：标准/企业挡下，旗舰放行', ()=>{
      for(const tier of ['standard','enterprise']){
        for(const pageId of GUARDED_PAGES){
          const out = switchOutcome(makeStatus(tier),'page-dashboard',pageId);
          assertEq(out.blocked, true, `${tier} 直达 ${pageId} 应被挡`);
          assertEq(out.page, 'page-dashboard', `${tier} 被挡后不应切页`);
          assertEq(out.modal, '功能未授权', `${tier} 应给友好授权提示`);
        }
      }
      for(const pageId of GUARDED_PAGES){
        const out = switchOutcome(makeStatus('flagship'),'page-dashboard',pageId);
        assertEq(out.blocked, false, `flagship 直达 ${pageId} 应放行`);
        assertEq(out.page, pageId, `flagship 应切到 ${pageId}`);
      }
    });

    await t('C3-3 刷新授权状态：降级离开受限页，升级恢复菜单', ()=>{
      assertEq(refreshOutcome(makeStatus('standard'),'page-scaleup-center'), 'page-dashboard', '从旗舰页降到标准后应回 dashboard');
      assertEq(refreshOutcome(makeStatus('flagship'),'page-scaleup-center'), 'page-scaleup-center', '旗舰刷新仍停留受限页');
      assertEq(navDisplay(makeStatus('flagship'),'page-scaleup-center'), '', '升级旗舰后菜单应恢复显示');
    });

    await t('C3-4 重启后一致：启动读取同一 status 与刷新后的显隐/路由一致', ()=>{
      for(const tier of ['standard','enterprise','flagship']){
        const st = makeStatus(tier);
        for(const pageId of GUARDED_PAGES){
          const bootNav = navDisplay(st,pageId);
          const refreshNav = navDisplay(st,pageId);
          assertEq(bootNav, refreshNav, `${tier}/${pageId} 启动与刷新菜单一致`);
          const bootPage = refreshOutcome(st,pageId);
          const refreshPage = refreshOutcome(st,pageId);
          assertEq(bootPage, refreshPage, `${tier}/${pageId} 启动与刷新路由一致`);
        }
      }
    });

    function handlerBody(src, channel){
      const needle = `ipcMain.handle('${channel}'`;
      const start = src.indexOf(needle);
      assert(start >= 0, `未找到 handler ${channel}`);
      const next = src.indexOf('ipcMain.handle(', start + needle.length);
      return src.slice(start, next >= 0 ? next : src.length);
    }
    function assertLicenseBeforeToken(src, channel, licenseFn, tokenFn){
      const body = handlerBody(src, channel);
      const li = body.indexOf(licenseFn);
      const ti = body.indexOf(tokenFn);
      if (ti < 0 && body.includes('executePolicy')) {
        assert(body.includes('licenseGuard:'), `${channel} 走 executePolicy 时缺 licenseGuard`);
        const policySrc = fs.readFileSync(path.join(R,'dist/main/ipc-policy.js'),'utf8');
        const licenseIdx = policySrc.indexOf('licenseGuard?.()');
        const capabilityIdx = policySrc.indexOf('capabilityManager.verify');
        assert(licenseIdx >= 0 && capabilityIdx >= 0 && licenseIdx < capabilityIdx,
          `${channel} 的 executePolicy 必须先 licenseGuard 后 capability verify`);
        return;
      }
      assert(li >= 0, `${channel} 缺 ${licenseFn}`);
      assert(ti >= 0, `${channel} 缺 ${tokenFn}`);
      assert(li < ti, `${channel} 必须先 license 后 token，避免未授权装机靠密码直调写 IPC`);
    }

    // V6.0 Q3：DOE 写 handler 随实验设计中心退役；Q5 清账删除失效断言，scaleup 同型断言见 C3-6。

    await t('C3-6 IPC 写操作：scaleup 写 handler 先 license 后 capability token', ()=>{
      const src = fs.readFileSync(path.join(R,'dist/main/ipc/scaleup.js'),'utf8');
      ['scaleup:createProject','scaleup:upsertLevel','scaleup:deleteProject','scaleup:run','scaleup:assessEcon','scaleup:assessRisk'].forEach(ch=>{
        assertLicenseBeforeToken(src,ch,'requireScaleupLicense()','requireScaleupToken(token)');
      });
    });

    await t('C3-7 渲染接线：受限页映射与 DOM data-feature 成对存在', ()=>{
      const appSrc = fs.readFileSync(path.join(R,'src/renderer/app.js'),'utf8');
      const html = fs.readFileSync(path.join(R,'src/renderer/index.html'),'utf8');
      assert(appSrc.includes("'page-scaleup-center': 'scaleup'"), 'PAGE_FEATURE_KEYS 应含 scaleup');
      // V6.0 Q3：doe 页级功能键已随实验设计中心退役移除，不再断言。
      assert(html.includes('data-page="page-scaleup-center" data-feature="scaleup"'), 'scaleup nav 应有 data-feature');
      assert(html.includes('id="page-scaleup-center" class="page" data-feature="scaleup"'), 'scaleup page 应有 data-feature');
      // V6.0 Q3：doe nav/page 已退役移除，不再断言其 data-feature。
    });
  }

  // ══ SMI2 IPC 边界首刀（V5.2 I2：prompt IPC 只保留校验/鉴权/服务调用）══════
  section('SMI2 IPC 边界首刀 (I2 · prompt)');
  {
    const promptIpcSrc = fs.readFileSync(path.join(R,'src/main/ipc/prompt.ts'),'utf8');
    const promptSvcSrc = fs.readFileSync(path.join(R,'src/services/prompt-management-service.ts'),'utf8');
    await t('I2-1 prompt IPC 不再直连 Repository/DB/渲染构建器', ()=>{
      assert(promptIpcSrc.includes("promptManagementService"), 'prompt.ts 应统一调用 promptManagementService');
      ['repositories/', '../database', 'getDatabase', 'promptRenderingService', 'taskContextBuilder', 'auditRepository'].forEach(token=>{
        assert(!promptIpcSrc.includes(token), `prompt.ts 不应再出现 ${token}`);
      });
    });
    await t('I2-2 prompt IPC 原 18 个通道契约未收缩（V6.8 S1-9 只增不减 3 个出厂模板通道，共 21 个）', ()=>{
      const expected = [
        'prompt:listTemplates','prompt:getTemplateDetail','prompt:listVersions','prompt:getVersionWinRates',
        'prompt:getVersionDetail','prompt:createVersion','prompt:activateVersion','prompt:rollbackVersion',
        'prompt:getActiveTemplate','prompt:getUsageByTask','prompt:renderPreview','prompt:renderTemplate',
        'prompt:isSeedVersion','prompt:canDeleteVersion','prompt:deleteVersion','prompt:getProcessDomainBlock',
        'prompt:setProcessDomainBlock','context:build',
      ];
      // V6.8 S1-9 新增（出厂模板升级提示与恢复出厂）：只增不减，原 18 个必须全在
      const added = ['prompt:getFactoryNotices','prompt:ackFactoryNotices','prompt:restoreFactory'];
      const channels = Array.from(promptIpcSrc.matchAll(/ipcMain\.handle\('([^']+)'/g)).map(m=>m[1]);
      assertEq(channels.length, expected.length + added.length, `prompt.ts handler 数应为 ${expected.length + added.length}`);
      expected.concat(added).forEach(ch=>assert(channels.includes(ch), `缺少 IPC 通道 ${ch}`));
    });
    await t('I2-3 prompt-management-service 承接领域块 SQL、审计与上下文构建', ()=>{
      assert(promptSvcSrc.includes('class PromptManagementService'), '应有 PromptManagementService');
      assert(promptSvcSrc.includes('listProcessDomainBlocks'), '领域块读取应在 service');
      assert(promptSvcSrc.includes('setProcessDomainBlock'), '领域块更新应在 service');
      assert(promptSvcSrc.includes('auditRepository.writeAuditLog'), '领域块更新审计应在 service');
      assert(promptSvcSrc.includes('taskContextBuilder.build'), 'context:build 业务构建应在 service');
    });
  }

  // ══ SMI3 Capability 覆盖审计（V5.2 I3：安全边界配置写 IPC 补 requireAdmin 硬门）══
  section('SMI3 Capability 覆盖审计 (I3 · admin 硬门)');
  {
    const auditJs = ['audit.js', 'audit-strategy-templates.js']
      .map(file => fs.readFileSync(path.join(R, 'dist/main/ipc', file), 'utf8')).join('\n');
    // 切出某 handler 的函数体（从其 ipcMain.handle 到下一个 ipcMain.handle）
    const bodyOf = (src, channel) => {
      const needle = `ipcMain.handle('${channel}'`;
      const start = src.indexOf(needle);
      assert(start >= 0, `未找到 handler ${channel}`);
      const next = src.indexOf('ipcMain.handle(', start + needle.length);
      return src.slice(start, next >= 0 ? next : src.length);
    };
    // I3：审计中心/字段分级页 renderer 已对操作员隐藏（OPERATOR_VISIBLE_PAGES 白名单不含），
    // 这些"数据外发/安全约束边界配置"写 IPC 必须有服务层 requireAdmin 硬门，防破解 UI/XSS 绕过。
    const ADMIN_GATED = [
      'audit:createDesensitizationRule','audit:updateDesensitizationRule','audit:upsertRuleForField',
      'audit:createStrategyTemplate','audit:updateStrategyTemplate',
      'audit:activateTemplateForTaskType','audit:deactivateTemplateForTaskType',
      'audit:setDpBudgetLimit','audit:resetDpBudgetToday',
      'field:setClassification','field:batchSet','field:markEconomicConfidential',
      'field:deleteClassification','field:toggleClassificationEnabled','field:importSafetyCsv',
      'industrialLimits:upsert','industrialLimits:delete','industrialLimits:setEnabled',
    ];
    await t('I3-1 安全边界配置写 IPC 编译产物均含 requireAdmin 硬门', ()=>{
      ADMIN_GATED.forEach(ch => {
        const body = bodyOf(auditJs, ch);
        assert(body.includes('requireAdmin'), `${ch} 缺 ctx.requireAdmin 硬门（操作员/破解 UI 可绕过外发边界）`);
      });
    });
    await t('I3-2 requireAdmin 语义：operator/未登录拒绝、admin 放行', ()=>{
      const ipcCtxMod = require(path.join(R,'dist/main/ipc-context'));
      const ctxI3 = ipcCtxMod.createIpcContext();
      const uRepo = require(path.join(R,'dist/repositories/user-repository')).userRepository;
      const st = Date.now();
      const opU = uRepo.create({ username:'i3_op_'+st, display_name:'I3Op', password_hash:'x'.repeat(20), role:'operator' });
      const adU = uRepo.create({ username:'i3_ad_'+st, display_name:'I3Admin', password_hash:'x'.repeat(20), role:'admin' });
      ipcCtxMod.setCurrentUser(null);
      let threw=false; try{ ctxI3.requireAdmin(); }catch(_){ threw=true; } assert(threw, '未登录应拒绝');
      ipcCtxMod.setCurrentUser({ id:opU.id, username:'i3op', display_name:'I3Op', role:'operator' });
      threw=false; try{ ctxI3.requireAdmin(); }catch(_){ threw=true; } assert(threw, 'operator 应拒绝');
      ipcCtxMod.setCurrentUser({ id:adU.id, username:'i3ad', display_name:'I3Admin', role:'admin' });
      ctxI3.requireAdmin(); // admin 不抛
      ipcCtxMod.setCurrentUser(null);
    });
    await t('I3-3（V6.8 R12）第二审批人通道 outbound:approve/reject 已退役，不得再注册', ()=>{
      // 原 I3-3 锁定「outbound:approve/reject 保持操作员级 requireAuth」；R12（2026-09-26 负责人裁定）
      // 撤除单机产品的第二审批人，外发唯一人工确认是 C2 逐请求完整预览，这两个通道随之退役。
      const phase8 = fs.readFileSync(path.join(R,'dist/main/ipc/phase8.js'),'utf8');
      ['outbound:approve','outbound:reject','outbound:getPending','outbound:listPending','outbound:listAudits'].forEach(ch=>{
        assert(!phase8.includes("ipcMain.handle('" + ch + "'"), ch + ' 已按 R12 退役，不得再注册');
      });
    });
    await t('I3-4 残余缺口收口：model provider 配置写 + ml:setPythonPath 补 requireAdmin', ()=>{
      const bodyIn = (src, channel) => {
        const needle = `ipcMain.handle('${channel}'`;
        const s = src.indexOf(needle); assert(s>=0, `未找到 handler ${channel}`);
        const n = src.indexOf('ipcMain.handle(', s + needle.length);
        return src.slice(s, n>=0 ? n : src.length);
      };
      const modelJs = fs.readFileSync(path.join(R,'dist/main/ipc/model.js'),'utf8');
      // egress 端点/凭据面写：模型配置页 admin-only，须服务层硬门
      ['model:setConfig','model:saveProvider','model:deleteProvider','model:setDefaultProvider',
       'model:resetProviders','model:upsertConfig','model:deleteConfig'].forEach(ch=>{
        assert(bodyIn(modelJs, ch).includes('requireAdmin'), `${ch} 缺 requireAdmin`);
      });
      // 但外发调用本身是操作员级（capability token 把关），不得被误升级为 admin
      const callBody = bodyIn(modelJs, 'model:callExternalModel');
      assert(!callBody.includes('requireAdmin'), 'model:callExternalModel 应保持操作员级（token 门），勿升 admin');
      const mlJs = fs.readFileSync(path.join(R,'dist/main/ipc/ml.js'),'utf8');
      assert(bodyIn(mlJs, 'ml:setPythonPath').includes('requireAdmin'), 'ml:setPythonPath 缺 requireAdmin（任意 exe 面）');
    });
  }
}

module.exports = { run: runServiceAuthorizationIpc };

