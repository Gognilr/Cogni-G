const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { CdpFileTokenStore, MAX_CDP_FILE_BYTES, assertPublicHttpsDestination, validateCdpFile } = require('../dist/main/security-boundaries.js');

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
