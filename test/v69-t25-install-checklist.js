'use strict';
const fs=require('fs'),assert=require('assert');
const fresh='docs/V6.9/新机器装机测试清单-第二轮-20261022.md';
const old='docs/V6.8/新机器装机测试清单-20261015.md';
const content=fs.readFileSync(fresh,'utf8'),previous=fs.readFileSync(old,'utf8');
assert.ok(/已被[\s\S]*?取代/.test(previous)&&previous.includes('新机器装机测试清单-第二轮-20261022.md'),'T25_OLD_CHECKLIST_REDIRECTS_TO_CURRENT');
for(const phrase of ['SHA-256','certutil','私钥','异机证','篡改','位号表','同格式第二份','完整外发预览','离线','强杀','沙箱','UI Automation','chemical-decision-archive.db']){
 assert.ok(content.includes(phrase),'T25_REQUIRED_OPERATOR_STEP '+phrase);
}
assert.ok(content.includes('做什么 | 应看到什么 | 失败时收集什么'),'T25_ACTION_EXPECTATION_FAILURE_EVIDENCE');
console.log('PASS T25_OLD_CHECKLIST_REDIRECTS_TO_CURRENT; T25_REQUIRED_OPERATOR_STEPS; T25_ACTION_EXPECTATION_FAILURE_EVIDENCE');
