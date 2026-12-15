'use strict';
// Run with plain Node. No database, real session or persisted preference is used.
const assert=require('node:assert/strict'), fs=require('node:fs'), os=require('node:os');
const path=require('node:path'), vm=require('node:vm'), {spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'), renderer=path.join(root,'src/renderer');
async function main() {
  const window={}, document={documentElement:{},querySelectorAll:()=>[],querySelector:()=>null,getElementById:()=>null};
  const env=vm.createContext({window,document});
  for (const file of ['locales/en.js','i18n.js','human-labels.js'])
    vm.runInContext(fs.readFileSync(path.join(renderer,file),'utf8'),env,{filename:file});
  const H=window.HumanLabels, domains=['rcaDirection','rcaClaimLevel','rcaEvidenceType','rcaStatus','measureGate','processEventType'];
  assert.equal(window.getLang(),'zh');const raw=JSON.stringify(H.ENUMS);
  for(const lang of ['zh','en','zh','en']) {
    await window.setLang(lang);
    for(const domain of domains) for(const [code,zh] of Object.entries(H.ENUMS[domain])) {
      assert.equal(H.enumLabel(domain,code),lang==='en'?window.__I18N_EN[zh]:zh,domain+'/'+code+'/'+lang);
      if(lang==='en') assert.match(H.enumLabel(domain,code),/[A-Za-z]/,code);
    }
    assert.equal(H.enumLabel('measureGate','NOT_REGISTERED'),'NOT_REGISTERED','unknowns are not invented');
    assert.equal(JSON.stringify(H.ENUMS),raw,'locale switches cannot rewrite canonical enum metadata');
  }
  assert.equal(H.enumLabel('measureGate','measure_calibration_expired'),'Calibration expired');
  assert.equal(window.t('已剔除该候选，剩余 {n} 个',{n:3}),'Candidate removed. 3 remaining.');
  assert.equal(window.t('单步最大变化量不能超过安全区间的宽度'),'The maximum change per step cannot exceed the width of the safe range.');
  assert.equal(H.failure('DATABASE_BUSY').nextStep,H.EN[H.NEXT_STEPS.DATABASE_BUSY]);
  console.log('PASS zh/en/zh/en live switch, all 57 domain codes, fallback, parameter and recovery text');
  // Negative control invokes the unmodified product checker on a tiny synthetic renderer with
  // zero debt. The neighboring unwrapped UI label must fail; it is not a reason to exempt this file.
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'r59-translation-'));
  try {
    const scripts=path.join(tmp,'scripts'),src=path.join(tmp,'src/renderer');
    fs.mkdirSync(scripts,{recursive:true});fs.mkdirSync(path.join(src,'locales'),{recursive:true});
    fs.copyFileSync(path.join(root,'scripts/i18n-check.js'),path.join(scripts,'i18n-check.js'));
    fs.writeFileSync(path.join(scripts,'i18n-unwrapped-baseline.json'),JSON.stringify({max_unwrapped_renderer_literals:0}));
    fs.writeFileSync(path.join(src,'locales/en.js'),"window.__I18N_EN={'合成标签':'Synthetic label'};");
    const file=path.join(src,'human-labels.js');
    fs.writeFileSync(file,"const byCode={ EXAMPLE: t=>t('合成标签') };\n");
    function check(){return spawnSync(process.execPath,[path.join(scripts,'i18n-check.js')],{encoding:'utf8'});}
    assert.equal(check().status,0);
    fs.appendFileSync(file,"const neighbor={ EXAMPLE: '相邻的未翻译标签' };\n");
    const red=check();assert.equal(red.status,1);assert.match(red.stdout,/相邻的未翻译标签/);
    console.log('PASS adjacent untranslated label still fails the unmodified guard');
  } finally {fs.rmSync(tmp,{recursive:true,force:true});}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
