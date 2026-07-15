/* V5.6 F8：外发提示词/响应契约静态回归。
 * 覆盖 system-user 分层、诊断零建议成功、统一 V2 Schema 与 UI 展示契约。
 */
const fs = require('fs');
const path = require('path');

const R = path.resolve(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(R, ...parts), 'utf8');
let failed = 0;
function ok(condition, message) {
  if (!condition) { failed++; process.stderr.write(`FAIL F8: ${message}\n`); }
  else process.stdout.write(`PASS F8: ${message}\n`);
}

const seed = read('src', 'services', 'seed-data.ts');
const render = read('src', 'services', 'prompt-rendering-service.ts');
const call = read('src', 'services', 'external-model-call-service.ts');
const adapter = read('src', 'services', 'v2-protocol-adapter.ts');
const schema = read('src', 'services', 'schemas', 'v2-response.schema.ts');
const page = read('src', 'renderer', 'pages', 'page-decision-center.js');
const en = read('src', 'renderer', 'locales', 'en.js');

ok(seed.includes('const V2_DIAGNOSIS_OUTPUT_SCHEMA'), '存在复盘诊断专用 V2 输出协议');
ok(/template_code: 'review_diagnosis'[\s\S]{0,4000}output_prompt: V2_DIAGNOSIS_OUTPUT_SCHEMA/.test(seed), '复盘模板绑定诊断型输出协议');
ok(seed.includes('"evidence_fields"') && seed.includes('"citations"') && seed.includes('"self_check"'), '通用 V2 Schema 统一声明证据、引用与自检字段');
ok(render.includes('const OUTBOUND_SYSTEM_POLICY') && render.includes('不可信数据'), '渲染层定义不可绕过的 system 安全策略');
ok(render.includes('system_text: string') && render.includes('user_text: string'), '渲染结果显式区分 system 与 user 文本');
ok(!render.includes('系统自动截断'), '候选槽位文案不再伪称自动截断');
ok(call.includes('renderedPrompt.user_text') && call.includes('renderedPrompt.system_text'), '外发调用按 system/user 分层组装消息');
ok(call.includes("task.task_type === TaskType.REVIEW_DIAGNOSIS") && call.includes('_anyRecommendationSaved = true'), '复盘诊断零建议不会被误判为调用失败');
ok(call.includes('review_diagnosis: true') && call.includes('diagnostic_findings'), '复盘诊断结果持久化到决策快照');
ok(adapter.includes('interface V2DiagnosticFinding') && adapter.includes('parseDiagnosticFindings'), '协议适配器解析结构化诊断发现');
ok(schema.includes('diagnostic_findings') && schema.includes('self_check'), 'AJV Schema 接纳诊断与自检字段');
ok(page.includes("t('复盘诊断结论')") && page.includes('_diag.review_diagnosis'), '决策中心渲染零建议复盘诊断卡');
ok(en.includes("'复盘诊断结论': 'Review diagnosis conclusion'"), '新增复盘诊断文案已同步英文翻译');

if (failed) process.exitCode = 1;
