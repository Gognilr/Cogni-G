const assert = require('assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');
// V6.0 Q3：MOC 变更管理已退役，moc-service 诚实经济学断言随之移除（清账 Q5）。
const sopPage = read('src', 'renderer', 'pages', 'page-case-review.js');
assert.match(sopPage, /caseCreateSopRevision/, '已签发 SOP 必须有派生修订入口');
console.log('V5.6 R4 SOP revision static checks passed');
