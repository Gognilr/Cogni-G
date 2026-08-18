'use strict';

const assert = require('assert');
const childProcess = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createReleaseConfig } = require('../scripts/electron-release-config');
const { generateArtifactManifest, verifyArtifactManifest } = require('../scripts/ml-artifact-manifest');
const { loadReleaseContract } = require('../scripts/ml-supply-chain');

const workspaceRoot = path.resolve(__dirname, '..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-p0-e-ml-artifact-'));
const worktreeBefore = childProcess.execFileSync('git', ['status', '--porcelain=v1'], { cwd: workspaceRoot, encoding: 'utf8' });
const hash = character => character.repeat(64);
const direct = {
  numpy: '1.24.4',
  pandas: '2.0.3',
  'scikit-learn': '1.3.2',
  xgboost: '2.0.3',
  shap: '0.44.1',
  openpyxl: '3.1.5',
  joblib: '1.3.2',
  scipy: '1.11.4',
  pyinstaller: '6.21.0'
};

function git(root, args) {
  return childProcess.execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
}

function fixtureLock() {
  return `${Object.entries({ altgraph: '0.17.5', ...direct }).map(([name, version], index) =>
    `${name}==${version} \\\n    --hash=sha256:${hash(String((index % 9) + 1))}`).join('\n')}\n`;
}

function makeRepository(name) {
  const root = path.join(temp, name, 'repo');
  fs.mkdirSync(path.join(root, 'ml'), { recursive: true });
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(root, 'ml', 'requirements.txt'), `${Object.entries(direct).map(([packageName, version]) => `${packageName}==${version}`).join('\n')}\n`);
  fs.writeFileSync(path.join(root, 'ml', 'requirements.lock'), fixtureLock());
  fs.writeFileSync(path.join(root, 'ml', 'release-toolchain.json'), `${JSON.stringify({
    schema_version: 1,
    python_version: '3.11.9',
    python_arch: 'AMD64',
    pyinstaller_version: '6.21.0',
    pip_version: '24.0',
    node_version: '24.14.1',
    npm_version: '11.11.0'
  }, null, 2)}\n`);
  fs.writeFileSync(path.join(root, 'ml', 'ml_server.spec'), "a = Analysis(['server.py'])\n");
  fs.writeFileSync(path.join(root, 'ml', 'server.py'), 'print("server")\n');
  for (const script of ['ml-capabilities.js', 'probe-ml-artifact.py', 'generate-ml-trust-manifests.js', 'ml-release-build.js']) {
    fs.writeFileSync(path.join(root, 'scripts', script), `# fixture ${script}\n`);
  }
  fs.writeFileSync(path.join(root, 'package.json'), '{"name":"fixture","version":"1.0.0"}\n');
  fs.writeFileSync(path.join(root, 'package-lock.json'), '{"name":"fixture","version":"1.0.0","lockfileVersion":3,"packages":{}}\n');
  git(root, ['init']);
  git(root, ['config', 'user.email', 'p0-e@example.invalid']);
  git(root, ['config', 'user.name', 'P0-E Test']);
  git(root, ['add', '.']);
  git(root, ['commit', '-m', 'fixture']);
  return root;
}

function makeStaging(name) {
  const staging = path.join(temp, name, 'staging');
  fs.mkdirSync(path.join(staging, 'ml_server', '_internal'), { recursive: true });
  fs.mkdirSync(path.join(staging, 'ml_models', 'needle_coke'), { recursive: true });
  fs.mkdirSync(path.join(staging, 'release-evidence'), { recursive: true });
  fs.writeFileSync(path.join(staging, 'ml_server', 'ml_server.exe'), Buffer.from('exe fixture\n'));
  fs.writeFileSync(path.join(staging, 'ml_server', '_internal', 'runtime.dll'), Buffer.from('dll fixture\n'));
  fs.writeFileSync(path.join(staging, 'ml_models', 'needle_coke', 'model.pkl'), Buffer.from('model fixture\n'));
  fs.writeFileSync(path.join(staging, 'release-evidence', 'ml-capabilities.json'), '{"reachable":true,"capabilities":{}}\n');
  fs.writeFileSync(path.join(staging, 'release-evidence', 'release-sbom.json'), '{"schema":"fixture-sbom"}\n');
  fs.writeFileSync(path.join(staging, 'release-evidence', 'release-provenance.json'), '{"schema":"fixture-provenance"}\n');
  return staging;
}

function generate(root, staging) {
  return generateArtifactManifest({ root, staging });
}

function mustFail(action, message) {
  assert.throws(action, /ML 工件|manifest|staging|仓库|封签|普通文件|普通目录|不一致|为空|缺少|依赖|SHA256|工具链|clean|版本/, message);
}

function reseal(manifest) {
  const { manifest_sha256: _, ...body } = manifest;
  return crypto.createHash('sha256').update(`${JSON.stringify(body, null, 2)}\n`, 'utf8').digest('hex');
}

try {
  const realContract = loadReleaseContract(workspaceRoot);
  assert.strictEqual(realContract.toolchain.python_version, '3.11.9');
  assert.strictEqual(realContract.toolchain.pyinstaller_version, '6.21.0');
  assert(realContract.dependencies.length > realContract.direct.length, '真实 lock 必须包含传递依赖');
  assert(realContract.dependencies.every(entry => entry.hashes.length > 0), '真实 lock 每项必须有 SHA256');

  const repo = makeRepository('clean');
  const staging = makeStaging('clean');
  const first = generate(repo, staging);
  const firstText = fs.readFileSync(first.manifestPath, 'utf8');
  const verified = verifyArtifactManifest({ root: repo, staging, manifest: first.manifestPath });
  assert.strictEqual(verified.file_count, 6, '清单必须覆盖 runtime、模型和三类发布证据且排除自身');
  const manifest = JSON.parse(firstText);
  assert(manifest.files.some(file => file.path === 'ml_models/needle_coke/model.pkl'), '模型必须进入统一 manifest');
  assert(manifest.files.some(file => file.path === 'release-evidence/ml-capabilities.json'), 'capabilities 必须进入统一 manifest');
  assert.strictEqual(manifest.git_commit, git(repo, ['rev-parse', 'HEAD']), '必须绑定 HEAD commit');
  assert.strictEqual(manifest.git_tree, git(repo, ['rev-parse', 'HEAD^{tree}']), '必须绑定 HEAD tree');
  assert.strictEqual(manifest.python_target_version, '3.11.9');
  assert.strictEqual(manifest.pyinstaller_version, '6.21.0');
  for (const key of ['release_toolchain', 'requirements_source', 'requirements_lock', 'pyinstaller_spec', 'ml_server_source', 'capabilities_contract', 'artifact_probe', 'trust_manifest_generator', 'release_builder', 'package_json', 'package_lock']) {
    assert.match(manifest.inputs[key].sha256, /^[a-f0-9]{64}$/);
  }
  const second = generate(repo, staging);
  assert.strictEqual(fs.readFileSync(second.manifestPath, 'utf8'), firstText, '相同 staging 和提交必须生成确定性 manifest');

  const config = createReleaseConfig({
    root: repo,
    staging,
    manifest: first.manifestPath,
    baseBuild: {
      extraResources: [
        { from: 'ml/dist/ml_server/', to: 'ml_server/' },
        { from: 'ml/models/', to: 'ml_models/' },
        { from: 'resources/fonts/', to: 'fonts/' }
      ]
    }
  });
  assert.strictEqual(config.extraResources[0].from, path.resolve(staging), 'release 只能从已验证 staging 消费 ML');
  assert.strictEqual(config.extraResources[0].to, 'cognig-ml-release/');
  assert(!JSON.stringify(config.extraResources).includes('ml/dist') && !JSON.stringify(config.extraResources).includes('ml/models'), '旧 ML 路径必须从 release 配置移除');

  // 随包演示语料闸：createReleaseConfig 原样继承 package.json 的 extraResources，
  // 只要有人把功能测试包那条 seed-db 顺手写进 package.json，正式包就会带着约 190 MB
  // SYNTHETIC_DEMO 数据发出去，并在装机首启被 seedBundledDatabaseIfAbsent() 真的植入。
  // 两种写法各断一次——只断 `to` 的话，改成 `from: 'resources/seed-db/'` 就能绕过去。
  for (const [label, offending] of [
    ['按 to 命中', { from: 'resources/seed-db/', to: 'seed-db/', filter: ['**/*.db'] }],
    ['按 from 命中', { from: 'resources/seed-db/', to: '演示数据/' }],
  ]) {
    assert.throws(
      () => createReleaseConfig({
        root: repo,
        staging,
        manifest: first.manifestPath,
        baseBuild: { extraResources: [{ from: 'resources/fonts/', to: 'fonts/' }, offending] },
      }),
      /随包演示语料库/,
      `release 配置必须拒绝随包演示语料（${label}）`,
    );
  }
  // 反向护栏：正常资源不得被上面的判据误伤（否则这道闸会把发布路径整个封死）。
  const cleanConfig = createReleaseConfig({
    root: repo,
    staging,
    manifest: first.manifestPath,
    baseBuild: { extraResources: [{ from: 'resources/industry-packs/', to: 'industry-packs/' }] },
  });
  assert(JSON.stringify(cleanConfig.extraResources).includes('industry-packs'), '正常随包资源不得被 seed-db 闸误伤');

  // package.json 现状核对：这条闸只有在 package.json 干净时才有意义。
  const realBuild = JSON.parse(fs.readFileSync(path.join(workspaceRoot, 'package.json'), 'utf8')).build;
  assert(
    !(Array.isArray(realBuild.extraResources) ? realBuild.extraResources : [])
      .some(r => /seed-db/i.test(String(r && r.from) + String(r && r.to))),
    'package.json 的 build.extraResources 不得出现 seed-db —— 它只属于 electron-builder-fieldtest.cjs',
  );
  // 功能测试配置必须真的能接住随包语料，否则上面的"只属于 fieldtest"是句空话。
  assert(
    fs.readFileSync(path.join(workspaceRoot, 'scripts', 'electron-builder-fieldtest.cjs'), 'utf8')
      .includes('COGNIG_FIELD_TEST_SEED_DB'),
    'electron-builder-fieldtest.cjs 必须提供随包语料入口 COGNIG_FIELD_TEST_SEED_DB',
  );
  config.beforePack();
  const appOut = path.join(temp, 'packaged', 'app');
  fs.mkdirSync(path.join(appOut, 'resources'), { recursive: true });
  fs.cpSync(staging, path.join(appOut, 'resources', 'cognig-ml-release'), { recursive: true });
  config.afterPack({ appOutDir: appOut });

  fs.appendFileSync(path.join(staging, 'ml_server', 'ml_server.exe'), 'tamper');
  mustFail(() => verifyArtifactManifest({ root: repo, staging, manifest: first.manifestPath }), '篡改工件必须硬失败');
  fs.writeFileSync(path.join(staging, 'ml_server', 'ml_server.exe'), 'exe fixture\n');
  fs.writeFileSync(path.join(staging, 'extra.dll'), 'unexpected');
  mustFail(() => verifyArtifactManifest({ root: repo, staging, manifest: first.manifestPath }), '多余工件必须硬失败');
  fs.unlinkSync(path.join(staging, 'extra.dll'));
  fs.unlinkSync(path.join(staging, 'release-evidence', 'ml-capabilities.json'));
  mustFail(() => verifyArtifactManifest({ root: repo, staging, manifest: first.manifestPath }), '缺失 capabilities 必须硬失败');
  for (const [name, relative] of [
    ['models', 'ml_models/needle_coke/model.pkl'],
    ['sbom', 'release-evidence/release-sbom.json'],
    ['provenance', 'release-evidence/release-provenance.json']
  ]) {
    const incomplete = makeStaging(`missing-${name}`);
    fs.unlinkSync(path.join(incomplete, ...relative.split('/')));
    mustFail(() => generate(repo, incomplete), `缺失 ${name} 必须硬失败`);
  }

  const manifestChanged = makeStaging('manifest-changed');
  const changed = generate(repo, manifestChanged);
  const parsed = JSON.parse(fs.readFileSync(changed.manifestPath, 'utf8'));
  parsed.python_target_version = '3.11.8';
  fs.writeFileSync(changed.manifestPath, `${JSON.stringify(parsed, null, 2)}\n`);
  mustFail(() => verifyArtifactManifest({ root: repo, staging: manifestChanged, manifest: changed.manifestPath }), '改 manifest 不重封签必须失败');

  const wrongCommitStaging = makeStaging('wrong-commit');
  const wrongCommit = generate(repo, wrongCommitStaging);
  const wrongCommitManifest = JSON.parse(fs.readFileSync(wrongCommit.manifestPath, 'utf8'));
  wrongCommitManifest.git_commit = '0'.repeat(wrongCommitManifest.git_commit.length);
  wrongCommitManifest.manifest_sha256 = reseal(wrongCommitManifest);
  fs.writeFileSync(wrongCommit.manifestPath, `${JSON.stringify(wrongCommitManifest, null, 2)}\n`);
  mustFail(() => verifyArtifactManifest({ root: repo, staging: wrongCommitStaging, manifest: wrongCommit.manifestPath }), '重封签的错 commit 仍必须失败');

  for (const [name, dirty] of [
    ['staged', root => { fs.writeFileSync(path.join(root, 'ml', 'server.py'), 'changed\n'); git(root, ['add', 'ml/server.py']); }],
    ['unstaged', root => fs.writeFileSync(path.join(root, 'ml', 'server.py'), 'changed\n')],
    ['untracked', root => fs.writeFileSync(path.join(root, 'release-note.txt'), 'untracked\n')]
  ]) {
    dirty(repo);
    mustFail(() => generate(repo, makeStaging(`dirty-${name}`)), `${name} 脏工作树必须拒绝`);
    if (name === 'staged') git(repo, ['reset', 'HEAD', '--', 'ml/server.py']);
    if (name === 'staged' || name === 'unstaged') fs.writeFileSync(path.join(repo, 'ml', 'server.py'), 'print("server")\n');
    if (name === 'untracked') fs.unlinkSync(path.join(repo, 'release-note.txt'));
  }

  const originalLock = fs.readFileSync(path.join(repo, 'ml', 'requirements.lock'), 'utf8');
  fs.writeFileSync(path.join(repo, 'ml', 'requirements.lock'), 'numpy==1.24.4\n');
  mustFail(() => loadReleaseContract(repo), '无 hash lock 必须失败');
  fs.writeFileSync(path.join(repo, 'ml', 'requirements.lock'), originalLock);
  const originalSource = fs.readFileSync(path.join(repo, 'ml', 'requirements.txt'), 'utf8');
  fs.writeFileSync(path.join(repo, 'ml', 'requirements.txt'), originalSource.replace('numpy==1.24.4', 'numpy>=1.24.4'));
  mustFail(() => loadReleaseContract(repo), 'latest/range 依赖必须失败');
  fs.writeFileSync(path.join(repo, 'ml', 'requirements.txt'), originalSource);
  const toolchainPath = path.join(repo, 'ml', 'release-toolchain.json');
  const originalToolchain = fs.readFileSync(toolchainPath, 'utf8');
  fs.writeFileSync(toolchainPath, originalToolchain.replace('6.21.0', '6.99.0'));
  mustFail(() => loadReleaseContract(repo), '工具链版本漂移必须失败');
  fs.writeFileSync(toolchainPath, originalToolchain);

  const packageJson = JSON.parse(fs.readFileSync(path.join(workspaceRoot, 'package.json'), 'utf8'));
  const packageText = JSON.stringify(packageJson);
  assert(!packageText.includes('ml/dist/ml_server') && !packageText.includes('"from":"ml/models/'), 'package build 不得保留开发机 ML 输入');
  assert(packageJson.scripts.dist.includes('ml-release-build.js release'), 'dist 必须走受控发布器');
  assert(packageJson.scripts['verify:release'].includes('npm run dist'), 'verify:release 必须要求真实 artifact + Electron release');
  assert(packageJson.scripts['verify:body'].includes('test:p0-e-release'), '普通 verify 只接轻量 P0-E 契约测试');

  const releaseSource = fs.readFileSync(path.join(workspaceRoot, 'scripts', 'ml-release-build.js'), 'utf8');
  for (const flag of ['--no-index', '--require-hashes', '--only-binary=:all:', '--find-links']) assert(releaseSource.includes(flag), `缺少离线安装硬门 ${flag}`);
  assert(!/taskkill|pip\s+install\s+pyinstaller|requirements\.txt.*pip\s+install/i.test(releaseSource), '发布器不得 taskkill 或安装 latest');
  const batch = fs.readFileSync(path.join(workspaceRoot, 'ml', 'build_ml.bat'), 'utf8');
  assert(!/taskkill\s+\/F\s+\/IM|pip\s+install|rmdir\s+\/s/i.test(batch), 'Windows 兼容入口不得误杀、在线安装或删除历史输出');

  const workflow = fs.readFileSync(path.join(workspaceRoot, '.github', 'workflows', 'release-windows.yml'), 'utf8');
  for (const contractText of ['node-version: 24.14.1', 'python-version: 3.11.9', 'npm ci', 'npm audit --omit=dev', 'ml:wheelhouse:prepare', 'ml:artifact', 'verify:release', 'WINDOWS_CSC_LINK', 'No-Go']) {
    assert(workflow.includes(contractText), `Windows release workflow 缺少：${contractText}`);
  }
  assert(!/uses:\s+[^@\s]+@v\d+\s*$/m.test(workflow), 'GitHub Actions 必须固定到 commit SHA');
  assert(!/BEGIN CERTIFICATE|makecert|New-SelfSignedCertificate/i.test(workflow), 'CI 不得生成或提交假证书');

  assert.strictEqual(childProcess.execFileSync('git', ['status', '--porcelain=v1'], { cwd: workspaceRoot, encoding: 'utf8' }), worktreeBefore, '专项测试不得污染工作树');
  console.log(`P0-E release supply-chain passed (${verified.file_count} files, ${realContract.dependencies.length} hashed dependencies)`);
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
