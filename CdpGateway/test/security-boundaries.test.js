const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { CdpFileTokenStore, MAX_CDP_FILE_BYTES, assertPublicHttpsDestination, publicOnlyLookup, validateCdpFile } = require('../dist/main/security-boundaries.js');
const { extractOutboundMessages, buildResultEnvelope, runGatewayPipeline } = require('../dist/main/cdp-core.js');

// 连接时解析：用 IP 字面量，dns.lookup 直接短路，不依赖网络也不依赖 DNS 服务器。
function connectTimeLookup(hostname, options) {
  return new Promise(resolve => publicOnlyLookup(hostname, options, (error, address, family) =>
    resolve({ error: error ? error.message : null, address, family })));
}

function assertSymlinkRejected(tokens, target, link) {
  try {
    fs.symlinkSync(target, link, 'file');
    assert.throws(() => tokens.issue(link), /符号链接/);
    return;
  } catch (error) {
    if (!error || !['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) throw error;
  }

  // 普通 Windows 账户可能没有 SeCreateSymbolicLinkPrivilege。此时只替换
  // lstat 的返回值，仍然执行产品的真实 validateCdpFile/issue 分支，而不是
  // 把安全负例跳过或降级成静态源码断言。
  fs.writeFileSync(link, 'CDP1');
  const originalLstatSync = fs.lstatSync;
  fs.lstatSync = function patchedLstatSync(candidate, ...args) {
    const stat = originalLstatSync.call(fs, candidate, ...args);
    if (path.resolve(String(candidate)) !== path.resolve(link)) return stat;
    return new Proxy(stat, {
      get(subject, property, receiver) {
        if (property === 'isSymbolicLink') return () => true;
        return Reflect.get(subject, property, receiver);
      }
    });
  };
  try {
    assert.throws(() => tokens.issue(link), /符号链接/);
  } finally {
    fs.lstatSync = originalLstatSync;
  }
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cdp-gateway-test-'));
  try {
    const valid = path.join(dir, 'sample.cdp');
    fs.writeFileSync(valid, 'CDP1');
    validateCdpFile(valid);
    const tokens = new CdpFileTokenStore();
    const original = fs.readFileSync(valid);
    const token = tokens.issue(valid);
    fs.writeFileSync(valid, Buffer.from('CDP1-replaced-after-issue'));
    const issuedSnapshot = tokens.consume(token);
    assert.deepStrictEqual(issuedSnapshot.content, original, '签发后的路径替换不得影响消费内容快照');
    assert.throws(() => tokens.consume(token), /已过期或已使用/);

    const afterConsume = path.join(dir, 'after-consume.cdp');
    fs.writeFileSync(afterConsume, Buffer.from('CDP1-original'));
    const consumeThenReplace = tokens.issue(afterConsume);
    const consumed = tokens.consume(consumeThenReplace);
    fs.writeFileSync(afterConsume, Buffer.alloc(MAX_CDP_FILE_BYTES + 1));
    assert.deepStrictEqual(consumed.content, Buffer.from('CDP1-original'), '消费后的文件扩容不得影响已交付快照');

    const target = path.join(dir, 'target.cdp');
    const link = path.join(dir, 'linked.cdp');
    fs.writeFileSync(target, 'CDP1');
    assertSymlinkRejected(tokens, target, link);

    const originalForLinkSwap = path.join(dir, 'link-swap.cdp');
    fs.writeFileSync(originalForLinkSwap, 'CDP1-stable');
    const linkSwapToken = tokens.issue(originalForLinkSwap);
    fs.unlinkSync(originalForLinkSwap);
    try {
      fs.symlinkSync(target, originalForLinkSwap, 'file');
    } catch (error) {
      if (!error || !['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) throw error;
      fs.writeFileSync(originalForLinkSwap, 'CDP1-replaced');
    }
    assert.deepStrictEqual(tokens.consume(linkSwapToken).content, Buffer.from('CDP1-stable'), '签发后替换为符号链接不得改变 token 快照');

    const tokenBudget = new CdpFileTokenStore();
    const budgetOne = path.join(dir, 'budget-one.cdp');
    const budgetTwo = path.join(dir, 'budget-two.cdp');
    const budgetThree = path.join(dir, 'budget-three.cdp');
    fs.writeFileSync(budgetOne, 'CDP1');
    fs.writeFileSync(budgetTwo, 'CDP1');
    fs.writeFileSync(budgetThree, 'CDP1');
    const firstBudgetToken = tokenBudget.issue(budgetOne);
    tokenBudget.issue(budgetTwo);
    assert.throws(() => tokenBudget.issue(budgetThree), /待消费文件过多/, 'token 快照数量必须有硬上限');
    tokenBudget.consume(firstBudgetToken);
    assert.doesNotThrow(() => tokenBudget.issue(budgetThree), '消费后必须释放快照预算供下一次选择使用');
    assert.throws(() => tokens.issue(path.join(dir, 'missing.txt')), /仅支持/);
    const oversized = path.join(dir, 'oversized.cdp');
    fs.writeFileSync(oversized, Buffer.alloc(MAX_CDP_FILE_BYTES + 1));
    assert.throws(() => validateCdpFile(oversized), /超过/);
    await assert.rejects(assertPublicHttpsDestination('http://example.com/api'), /HTTPS/);
    await assert.rejects(assertPublicHttpsDestination('https://127.0.0.1/api'), /受限网络/);
    await assert.rejects(assertPublicHttpsDestination('https://[::1]/api'), /受限网络/);
    await assert.rejects(assertPublicHttpsDestination('https://[::ffff:127.0.0.1]/api'), /受限网络/);
    await assert.rejects(assertPublicHttpsDestination('https://[::ffff:7f00:1]/api'), /受限网络/);
    await assert.rejects(assertPublicHttpsDestination('https://user:pass@example.com/api'), /无效/);

    // ── 连接时解析必须按 options.all 返回对应形态 ──────────────────────────────
    // 光断言源码里出现过 `publicOnlyLookup` 是守实现不守能力：它出现着、也确实被
    // 接进了 https.request，但形态不对时 Node 抛 `Invalid IP address: undefined`，
    // 网关的每一次外发都失败。Node 20+ 的 autoSelectFamily 恒用 { all: true } 调它。
    const allForm = await connectTimeLookup('1.1.1.1', { family: 0, hints: 0, all: true });
    assert.strictEqual(allForm.error, null, 'all:true 形态不得报错');
    assert(Array.isArray(allForm.address), 'options.all=true 时必须回地址数组，回单值会让 Node 拿到 undefined');
    assert(allForm.address.length >= 1 && typeof allForm.address[0].address === 'string' &&
      Number.isInteger(allForm.address[0].family), '数组元素必须是 { address, family }');

    const singleForm = await connectTimeLookup('1.1.1.1', { family: 0, hints: 0 });
    assert.strictEqual(singleForm.error, null, '单值形态不得报错');
    assert.strictEqual(singleForm.address, '1.1.1.1', '不带 all 时必须回单个地址字符串');
    assert.strictEqual(singleForm.family, 4, '不带 all 时必须回 family');

    // 两种形态都必须挡住私网（否则上面的形态修复会顺手把 SSRF 防线放掉）
    for (const options of [{ all: true }, {}]) {
      const blocked = await connectTimeLookup('127.0.0.1', options);
      assert(/受限网络/.test(blocked.error || ''), '连接时解析必须拒绝私网地址：' + JSON.stringify(options));
    }

    // ── 网关只搬运，不自拼提示词 ────────────────────────────────────────────
    // 守的是能力不是接线：下面每一条都真调函数，且各自配了正例做对照，
    // 免得"全都抛错"也能让负例恒真。
    const pkgWithMessages = {
      task: { task_code: 'T-1', process_code: 'fcc' },
      __input_manifest_sha256: 'a'.repeat(64),
      request: { messages: [{ role: 'system', content: 'S' }, { role: 'user', content: 'U' }] },
    };
    assert.deepStrictEqual(extractOutboundMessages(pkgWithMessages),
      [{ role: 'system', content: 'S' }, { role: 'user', content: 'U' }],
      '包里给了 messages 就必须原样取出');

    // 旧格式包：有 allowed_action_targets、没有 request —— 它的内容没过脱敏与出境门
    assert.throws(() => extractOutboundMessages({
      task: { task_code: 'T-1', process_code: 'fcc' },
      allowed_action_targets: [{ field_code: 'fcc_rxn_temp', unit: '℃' }],
    }), /旧版导出包|不含外发消息/, '旧格式 .cdp 必须被拒绝，不得回退到网关自建提示词');
    assert.throws(() => extractOutboundMessages({ request: { messages: [] } }), /为空/, '空 messages 必须拒绝');
    assert.throws(() => extractOutboundMessages({ request: { messages: [{ role: 'user' }] } }), /缺 role 或 content/,
      'messages 条目缺 content 必须拒绝');

    // 网关不得再持有任何提示词模板
    const core = fs.readFileSync(path.join(__dirname, '../src/main/cdp-core.ts'), 'utf8');
    assert(!/DEFAULT_PROMPT_TEMPLATE/.test(core), '网关不得再持有内置提示词模板');
    assert(!/function buildUserPrompt/.test(core), '网关不得再自拼用户消息');

    // ── 回包只封装、不解析 ──────────────────────────────────────────────────
    const envelope = buildResultEnvelope('任意正文', pkgWithMessages, 'm', 'v',
      { finishReason: 'length', usage: { completion_tokens: 0 } });
    assert.strictEqual(envelope.raw_completion, '任意正文', '回包必须原样带回模型正文');
    assert.strictEqual(envelope.finish_reason, 'length', 'finish_reason 必须带回——它是空正文归因的唯一证据');
    assert.strictEqual(envelope.source, 'offline_gateway');
    assert.strictEqual(envelope.schema_version, 2);
    assert(!('recommendations' in envelope), '网关不得自己解析出 recommendations：解析只能发生在主程序一处');
    // 空正文不得在传输层判死（推理模型烧光预算就是这个形态）
    const emptyEnvelope = buildResultEnvelope('', pkgWithMessages, 'm', 'v', { finishReason: 'length' });
    assert.strictEqual(emptyEnvelope.raw_completion, '', '空正文必须原样带回，不得在网关侧抛错');

    // 编排：provider 收到的必须正是包里那组 messages
    let seenMessages = null;
    const piped = await runGatewayPipeline({
      cdpPayload: pkgWithMessages,
      provider: async (messages) => { seenMessages = messages; return { text: 'ok', finishReason: 'stop' }; },
      modelName: 'm', modelVersion: 'v',
    });
    assert.deepStrictEqual(seenMessages, pkgWithMessages.request.messages, 'provider 必须收到包里原样的 messages');
    assert.strictEqual(piped.result.raw_completion, 'ok');

    // ── 渲染层必须能被解析 ──────────────────────────────────────────────────
    // 2026-09-19：一次"反斜杠被吃掉"的编辑把 app.js 改出了语法错误，
    // 界面整个是死的，而所有走 IPC 的取证照样全绿——因为它们根本不经过渲染层。
    // 这一条就是为了让那种事当场红，而不是等到用户打开窗口。
    {
      const rendererSrc = fs.readFileSync(path.join(__dirname, '../src/renderer/app.js'), 'utf8');
      assert.doesNotThrow(() => new (require('vm').Script)(rendererSrc, { filename: 'app.js' }),
        '网关渲染层 app.js 必须能被解析——解析不了等于界面整个不可用');
    }

    const preload = fs.readFileSync(path.join(__dirname, '../src/main/preload.ts'), 'utf8');
    const main = fs.readFileSync(path.join(__dirname, '../src/main/index.ts'), 'utf8');
    const csp = fs.readFileSync(path.join(__dirname, '../src/renderer/index.html'), 'utf8');
    const styles = fs.readFileSync(path.join(__dirname, '../src/renderer/styles.css'), 'utf8');
    assert(!preload.includes('parseFile:'), 'preload must not expose arbitrary renderer paths');
    assert(main.includes("cdp:loadSelectedFile") && main.includes('cdpFileTokens.consume'), 'IPC must consume a selected-file token');
    assert(main.includes('parseCdpBuffer(snapshot.content)') && !main.includes('parseCdpFile('), '消费后必须只解析 token 内容快照，不得按路径重新打开文件');
    assert(main.includes('contextIsolation: true') && main.includes('nodeIntegration: false') && main.includes('sandbox: true'), 'Gateway BrowserWindow 隔离选项不得回退');
    assert(main.includes('setWindowOpenHandler') && main.includes("action: 'deny'"), 'Gateway 必须拒绝 window.open 新窗口');
    assert(main.includes("'will-navigate'") && main.includes("'will-redirect'") && main.includes('isGatewayEntryUrl'), 'Gateway 必须阻断非入口页导航与重定向');
    assert(main.includes('assertPublicHttpsDestination') && main.includes('publicOnlyLookup'), 'outbound calls must retain preflight and connect-time checks');
    assert(!csp.includes('fonts.googleapis.com') && !csp.includes('fonts.gstatic.com'), 'CSP must not allow remote fonts');
    assert(!styles.includes('fonts.googleapis.com'), 'styles must not import remote fonts');
    console.log('CdpGateway security boundary tests: passed');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
