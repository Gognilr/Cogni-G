(function () {
  'use strict';

  const api = window.licenseToolApi;
  const state = {
    tiers: {},
    tierMeta: {},
    featureLabels: {},
    industryPacks: [],
    env: null,
    records: [],
    // 新签发
    issueTier: 'flagship',
    issueBindingMode: 'bound',
    issuePackMode: 'all',
    selectedPacks: new Set(),
    customPacks: [],
    lastIssueFile: '',
    // 换机补发
    reissueSourceMode: 'record',
    reissueOrigin: null, // { file, recordId, rawContent, payload, timeStatus, daysRemaining, canKeepExpiry }
    reissueBindingMode: 'bound',
    reissueExpiryMode: 'keep',
    lastReissueFile: '',
    // 列表筛选
    recordFilterTier: 'all',
    activeDetailRecord: null,
    confirmCallback: null,
  };

  function $(id) { return document.getElementById(id); }

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function showToast(msg, kind) {
    const box = $('toast-container');
    const el = document.createElement('div');
    el.className = 'toast' + (kind ? ' ' + kind : '');
    el.textContent = msg;
    box.appendChild(el);
    setTimeout(() => { el.remove(); }, 2800);
  }

  function tierLabel(tier) {
    return (state.tierMeta[tier] && state.tierMeta[tier].label) || tier || '未知版本';
  }

  function featureLabel(code) {
    return state.featureLabels[code] || code;
  }

  function packDisplayName(code) {
    const found = state.industryPacks.find(p => p.code === code);
    return found ? `${found.name}（${code}）` : code;
  }

  function formatDateTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (!Number.isFinite(d.getTime())) return String(iso);
    const pad = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function formatDateOnly(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (!Number.isFinite(d.getTime())) return String(iso);
    const pad = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  function parseStrictInt(raw, min, max) {
    const s = String(raw ?? '').trim();
    if (!/^\d+$/.test(s)) return null;
    const n = parseInt(s, 10);
    if (!Number.isSafeInteger(n) || n < min || n > max) return null;
    return n;
  }

  function statusBadgeHtml(status, daysRemaining) {
    if (status === 'expired') return '<span class="badge badge-err">已过期</span>';
    if (status === 'grace') return `<span class="badge badge-warn">宽限期（逾 ${Math.abs(daysRemaining || 0)} 天）</span>`;
    if (status === 'expiring') return `<span class="badge badge-warn">剩 ${daysRemaining} 天</span>`;
    if (daysRemaining !== null && daysRemaining !== undefined) return `<span class="badge badge-safe">有效 · 剩 ${daysRemaining} 天</span>`;
    return '<span class="badge badge-safe">有效</span>';
  }

  function tierBadgeHtml(tier) {
    const cls = tier === 'flagship' ? 'badge-flagship' : tier === 'enterprise' ? 'badge-enterprise' : 'badge-standard';
    return `<span class="badge ${cls}">${escapeHtml(tierLabel(tier))}</span>`;
  }

  function setInlineError(id, msg) {
    const el = $(id);
    if (!msg) {
      el.classList.add('hidden');
      el.textContent = '';
    } else {
      el.classList.remove('hidden');
      el.textContent = msg;
    }
  }

  function openConfirm(title, bodyHtml, okText, onConfirm) {
    $('confirm-modal-title').textContent = title;
    $('confirm-modal-body').innerHTML = bodyHtml;
    $('btn-modal-ok').textContent = okText || '确认签发';
    state.confirmCallback = onConfirm;
    $('confirm-modal').classList.remove('hidden');
  }

  function closeConfirm() {
    $('confirm-modal').classList.add('hidden');
    state.confirmCallback = null;
  }

  // ── 切换 Tab ──
  function switchTab(tab) {
    document.querySelectorAll('.nav-item').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.tab === tab);
    });
    document.querySelectorAll('.tab-panel').forEach(panel => {
      panel.classList.toggle('active', panel.id === 'panel-' + tab);
    });
    if (tab === 'records') loadRecords();
    if (tab === 'env') renderEnvPanel();
    if (tab === 'reissue') populateRecordSelect();
  }

  // ── 环境状态 ──
  function applyEnv(env) {
    state.env = env;
    const dot = $('sidebar-key-dot');
    const text = $('sidebar-key-text');
    const dir = $('sidebar-key-dir');
    const alert = $('global-env-alert');

    dir.textContent = env.keyDir;
    dir.title = env.keyDir;

    const isEmbedded = env.keyMode === 'embedded';
    const btnUnlock = $('btn-sidebar-unlock');
    const btnLock = $('btn-sidebar-lock');
    const btnAlertUnlock = $('btn-alert-unlock');
    const btnAlertChoose = $('btn-alert-choose-dir');

    btnUnlock.classList.toggle('hidden', !(isEmbedded && env.keyLocked));
    btnLock.classList.toggle('hidden', !(isEmbedded && env.keyMatched));
    btnAlertUnlock.classList.toggle('hidden', !(isEmbedded && env.keyLocked));
    btnAlertChoose.classList.toggle('hidden', isEmbedded && env.keyLocked);
    $('btn-sidebar-change-dir').textContent = isEmbedded ? '记录目录' : '更换目录';
    alert.classList.remove('warn');

    if (env.keyMatched && env.recordsOk) {
      dot.className = 'status-dot ok';
      text.textContent = isEmbedded ? '已解锁 · 可签发' : '密钥匹配 · 可签发';
      alert.classList.add('hidden');
    } else if (isEmbedded && env.keyLocked) {
      dot.className = 'status-dot warn';
      text.textContent = '私钥已锁定';
      alert.classList.add('warn');
      $('global-env-alert-title').textContent = '内置签发私钥已加密锁定';
      $('global-env-alert-desc').textContent = '点击“输入口令解锁”后即可签发或补发许可证（解锁状态仅保留在当前会话内存）。';
      alert.classList.remove('hidden');
    } else if (env.keyMatched && !env.recordsOk) {
      dot.className = 'status-dot warn';
      text.textContent = '记录文件异常';
      $('global-env-alert-title').textContent = '颁发记录文件损坏';
      $('global-env-alert-desc').textContent = env.recordsError || '无法读取 issued_licenses.json';
      alert.classList.remove('hidden');
    } else {
      dot.className = 'status-dot err';
      text.textContent = env.privateExists ? '私钥不匹配' : '未找到私钥';
      $('global-env-alert-title').textContent = env.privateExists ? '签发私钥与客户端公钥不匹配' : '未找到原签发私钥';
      $('global-env-alert-desc').textContent = env.keyError || '请将原配套 .keys 目录置于本工具同级目录下，或手动指定目录。';
      alert.classList.remove('hidden');
    }

    $('nav-record-count').textContent = String(env.recordCount || 0);
    renderEnvPanel();
  }

  function renderEnvPanel() {
    const env = state.env;
    if (!env) return;
    $('env-pubkey').textContent = env.expectedPublicKey || '';
    const grid = $('env-status-grid');
    const isEmbedded = env.keyMode === 'embedded';
    const keyValClass = env.keyMatched ? 'ok' : (isEmbedded && env.keyLocked ? '' : 'err');
    const keyValText = env.keyMatched
      ? (isEmbedded ? '已解锁 · 匹配公钥' : '已匹配生产公钥')
      : (isEmbedded && env.keyLocked ? '已加密内置（待解锁）' : (env.privateExists ? '与公钥不匹配' : '未找到私钥'));
    const keySubText = env.keyMatched
      ? (isEmbedded ? '密文私钥已在当前会话内存中解锁，关闭或锁定后清除。' : 'license_private.pem 校验通过，可用于离线签发。')
      : (env.keyError || '请恢复原配套密钥。');
    grid.innerHTML = `
      <div class="env-item">
        <div class="env-item-label">签发私钥（Ed25519）</div>
        <div class="env-item-value ${keyValClass}">${keyValText}</div>
        <div class="env-item-sub">${escapeHtml(keySubText)}</div>
      </div>
      <div class="env-item">
        <div class="env-item-label">颁发记录库</div>
        <div class="env-item-value ${env.recordsOk ? 'ok' : 'err'}">${env.recordsOk ? `正常（${env.recordCount} 条）` : '无法读取'}</div>
        <div class="env-item-sub">${escapeHtml(env.recordsOk ? env.recordsFile : env.recordsError)}</div>
      </div>
      <div class="env-item">
        <div class="env-item-label">${isEmbedded ? '记录与输出目录' : '当前密钥目录'}</div>
        <div class="env-item-value ${env.dirExists ? 'ok' : 'err'}">${env.dirExists ? '目录存在' : '首次签发时创建'}</div>
        <div class="env-item-sub mono">${escapeHtml(env.keyDir)}</div>
      </div>
    `;
  }

  async function refreshEnvAndRecords() {
    const envRes = await api.checkEnv();
    if (envRes.ok) applyEnv(envRes.data);
    await loadRecords();
  }

  // ── 新签发页面 ──
  function renderTierCards() {
    const grid = $('issue-tier-grid');
    const order = ['standard', 'enterprise', 'flagship'];
    grid.innerHTML = order.map(tier => {
      const features = state.tiers[tier] || [];
      const meta = state.tierMeta[tier] || { label: tier, desc: '' };
      return `
        <button type="button" class="tier-card ${state.issueTier === tier ? 'selected' : ''}" data-tier="${escapeHtml(tier)}">
          <div class="tier-head">
            <span class="tier-name">${escapeHtml(meta.label)}</span>
            <span class="tier-count">${features.length} 项</span>
          </div>
          <div class="tier-desc">${escapeHtml(meta.desc)}</div>
        </button>
      `;
    }).join('');
    grid.querySelectorAll('.tier-card').forEach(btn => {
      btn.addEventListener('click', () => {
        state.issueTier = btn.dataset.tier;
        renderTierCards();
        renderIssueSummary();
      });
    });
  }

  function renderPackGrid() {
    const query = ($('issue-pack-search').value || '').trim().toLowerCase();
    const list = state.industryPacks.filter(p => !query || p.name.toLowerCase().includes(query) || p.code.toLowerCase().includes(query));
    const grid = $('issue-pack-grid');
    if (!list.length) {
      grid.innerHTML = '<div class="empty-hint" style="grid-column:1/-1;padding:14px">未匹配到内置工艺包，可在下方添加自定义编码</div>';
    } else {
      grid.innerHTML = list.map(p => {
        const checked = state.selectedPacks.has(p.code);
        return `
          <label class="pack-item ${checked ? 'checked' : ''}">
            <input type="checkbox" data-code="${escapeHtml(p.code)}" ${checked ? 'checked' : ''}>
            <div class="pack-item-info">
              <div class="pack-item-name">${escapeHtml(p.name)}</div>
              <div class="pack-item-code">${escapeHtml(p.code)}</div>
            </div>
          </label>
        `;
      }).join('');
      grid.querySelectorAll('input[type="checkbox"]').forEach(chk => {
        chk.addEventListener('change', () => {
          if (chk.checked) state.selectedPacks.add(chk.dataset.code);
          else state.selectedPacks.delete(chk.dataset.code);
          chk.closest('.pack-item').classList.toggle('checked', chk.checked);
          renderIssueSummary();
        });
      });
    }

    const chips = $('issue-custom-chips');
    chips.innerHTML = state.customPacks.map(code => `
      <span class="chip">${escapeHtml(code)} <button type="button" data-remove="${escapeHtml(code)}" title="移除">×</button></span>
    `).join('');
    chips.querySelectorAll('button[data-remove]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.customPacks = state.customPacks.filter(c => c !== btn.dataset.remove);
        renderPackGrid();
        renderIssueSummary();
      });
    });
  }

  function getIssuePacks() {
    if (state.issuePackMode === 'all') return ['*'];
    return [...new Set([...state.selectedPacks, ...state.customPacks])];
  }

  function validateFingerprintHint(inputId, statusId) {
    const val = ($(inputId).value || '').trim().toLowerCase();
    const hint = $(statusId);
    if (!val) {
      hint.textContent = '未填写';
      hint.className = 'label-hint';
      return false;
    }
    if (/^[a-f0-9]{32}$/.test(val)) {
      hint.textContent = '✓ 格式正确（32位）';
      hint.className = 'label-hint ok';
      return true;
    }
    hint.textContent = `需 32 位十六进制（当前 ${val.length} 位）`;
    hint.className = 'label-hint err';
    return false;
  }

  function renderIssueSummary() {
    const tier = state.issueTier;
    const features = state.tiers[tier] || [];
    const licensee = ($('issue-licensee').value || '').trim();
    const days = parseStrictInt($('issue-days').value, 1, 36500);
    const grace = parseStrictInt($('issue-grace').value, 0, 36500);
    const fp = ($('issue-fp').value || '').trim().toLowerCase();
    const packs = getIssuePacks();

    $('issue-licensee-count').textContent = `${licensee.length} / 200`;
    validateFingerprintHint('issue-fp', 'issue-fp-status');

    const expiresText = days
      ? `${formatDateOnly(new Date(Date.now() + days * 86400000).toISOString())}（${days} 天）`
      : '请填写有效整数';

    const bindingText = state.issueBindingMode === 'unbound'
      ? '<span class="summary-val warn">不绑定机器（任意电脑可用）</span>'
      : (fp && /^[a-f0-9]{32}$/.test(fp)
          ? `<span class="summary-val mono safe">${escapeHtml(fp)}</span>`
          : '<span class="summary-val">待粘贴 32 位机器码</span>');

    const packText = state.issuePackMode === 'all'
      ? '全部工艺包（*）'
      : (packs.length ? packs.join(', ') : '未选择');

    $('issue-summary').innerHTML = `
      <div class="summary-row"><span class="summary-key">授权版本</span><span class="summary-val">${tierBadgeHtml(tier)}</span></div>
      <div class="summary-row"><span class="summary-key">被授权方</span><span class="summary-val">${escapeHtml(licensee || '待填写')}</span></div>
      <div class="summary-row"><span class="summary-key">预计到期</span><span class="summary-val">${escapeHtml(expiresText)}</span></div>
      <div class="summary-row"><span class="summary-key">宽限天数</span><span class="summary-val">${grace === null ? '无效' : escapeHtml(grace + ' 天')}</span></div>
      <div class="summary-row"><span class="summary-key">机器授权</span>${bindingText}</div>
      <div class="summary-row"><span class="summary-key">工艺包范围</span><span class="summary-val mono">${escapeHtml(packText)}</span></div>
    `;

    $('issue-feature-count').textContent = String(features.length);
    $('issue-feature-tags').innerHTML = features.map(code =>
      `<span class="tag" title="${escapeHtml(code)}">${escapeHtml(featureLabel(code))}</span>`
    ).join('');
  }

  function openUnlockModal() {
    setInlineError('unlock-error', '');
    $('unlock-passphrase').value = '';
    $('unlock-modal').classList.remove('hidden');
    setTimeout(() => $('unlock-passphrase').focus(), 40);
  }

  function closeUnlockModal() {
    $('unlock-modal').classList.add('hidden');
    $('unlock-passphrase').value = '';
    setInlineError('unlock-error', '');
  }

  async function submitUnlock() {
    const pass = $('unlock-passphrase').value || '';
    if (!pass) {
      setInlineError('unlock-error', '请输入解锁口令。');
      return;
    }
    const btn = $('btn-unlock-ok');
    btn.disabled = true;
    btn.textContent = '解锁中…';
    try {
      const res = await api.unlockEmbeddedKey(pass);
      if (!res.ok) {
        setInlineError('unlock-error', res.error || '解锁失败');
        return;
      }
      closeUnlockModal();
      applyEnv(res.data);
      showToast('私钥已解锁，可以签发许可证', 'ok');
    } finally {
      btn.disabled = false;
      btn.textContent = '解锁签发';
    }
  }

  function handleIssueSubmit() {
    setInlineError('issue-error', '');
    if (state.env && state.env.keyMode === 'embedded' && state.env.keyLocked) {
      openUnlockModal();
      return;
    }
    if (!state.env || !state.env.keyMatched) {
      setInlineError('issue-error', (state.env && state.env.keyError) || '请先在左侧选择正确的 .keys 密钥目录。');
      return;
    }
    const licensee = ($('issue-licensee').value || '').trim();
    if (!licensee) {
      setInlineError('issue-error', '请输入被授权方名称。');
      $('issue-licensee').focus();
      return;
    }
    const days = parseStrictInt($('issue-days').value, 1, 36500);
    if (days === null) {
      setInlineError('issue-error', '有效天数必须是 1–36500 之间的整数。');
      return;
    }
    const graceDays = parseStrictInt($('issue-grace').value, 0, 36500);
    if (graceDays === null) {
      setInlineError('issue-error', '宽限天数必须是 0–36500 之间的整数。');
      return;
    }
    const allowUnbound = state.issueBindingMode === 'unbound';
    const machineFingerprint = allowUnbound ? '' : ($('issue-fp').value || '').trim().toLowerCase();
    if (allowUnbound) {
      if (!$('issue-unbound-confirm').checked) {
        setInlineError('issue-error', '请勾选确认“本次签发不限制使用电脑”。');
        return;
      }
    } else if (!/^[a-f0-9]{32}$/.test(machineFingerprint)) {
      setInlineError('issue-error', '请粘贴客户激活页的完整机器码（32位十六进制）。');
      $('issue-fp').focus();
      return;
    }
    const authorizedPacks = getIssuePacks();
    if (!authorizedPacks.length) {
      setInlineError('issue-error', '请选择至少一个工艺包，或切换为“全部工艺包”。');
      return;
    }
    const notes = ($('issue-notes').value || '').trim();
    const expiresPreview = formatDateOnly(new Date(Date.now() + days * 86400000).toISOString());

    const confirmHtml = `
      <div class="summary-list">
        <div class="summary-row"><span class="summary-key">授权版本</span><span class="summary-val">${tierBadgeHtml(state.issueTier)}</span></div>
        <div class="summary-row"><span class="summary-key">被授权方</span><span class="summary-val">${escapeHtml(licensee)}</span></div>
        <div class="summary-row"><span class="summary-key">到期时间</span><span class="summary-val">${escapeHtml(expiresPreview)}（${days} 天，宽限 ${graceDays} 天）</span></div>
        <div class="summary-row"><span class="summary-key">机器授权</span><span class="summary-val mono ${allowUnbound ? 'warn' : ''}">${allowUnbound ? '不绑定机器（任意电脑可用）' : escapeHtml(machineFingerprint)}</span></div>
        <div class="summary-row"><span class="summary-key">工艺包范围</span><span class="summary-val mono">${escapeHtml(authorizedPacks.includes('*') ? '全部工艺包（*）' : authorizedPacks.join(', '))}</span></div>
      </div>
    `;

    openConfirm('确认签发新许可证', confirmHtml, '立即签发', async () => {
      const btn = $('btn-issue-submit');
      btn.disabled = true;
      try {
        const res = await api.issueLicense({
          tier: state.issueTier,
          licensee,
          days,
          graceDays,
          machineFingerprint,
          allowUnbound,
          authorizedPacks,
          notes,
        });
        if (!res.ok) {
          setInlineError('issue-error', res.error || '签发失败');
          return;
        }
        state.lastIssueFile = res.data.file;
        $('issue-result-path').textContent = res.data.file;
        $('issue-result').classList.remove('hidden');
        if (res.data.env) applyEnv(res.data.env);
        await loadRecords();
        showToast('许可证已签发并完成验签', 'ok');
      } finally {
        btn.disabled = false;
      }
    });
  }

  // ── 换机补发 / 续期页面 ──
  function populateRecordSelect() {
    const sel = $('reissue-record-select');
    const prev = sel.value;
    sel.innerHTML = '<option value="">请选择历史颁发记录…</option>' + state.records.map(r => {
      const tag = `${r.licensee} · ${tierLabel(r.tier)} · 到期 ${formatDateOnly(r.expires_at)} · ${r.machine_fingerprint ? r.machine_fingerprint.slice(0, 8) + '…' : '不绑定'}`;
      return `<option value="${escapeHtml(r.id)}">${escapeHtml(tag)}</option>`;
    }).join('');
    if (prev && state.records.some(r => r.id === prev)) sel.value = prev;
  }

  function applyReissueOrigin(origin) {
    state.reissueOrigin = origin;
    setInlineError('reissue-source-error', '');
    setInlineError('reissue-error', '');
    $('reissue-result').classList.add('hidden');

    if (!origin) {
      $('reissue-origin-card').classList.add('hidden');
      $('btn-reissue-submit').disabled = true;
      renderReissueSummary();
      return;
    }

    const p = origin.payload;
    const packsText = (!p.authorized_packs || !p.authorized_packs.length || p.authorized_packs.includes('*'))
      ? '全部工艺包'
      : p.authorized_packs.join(', ');

    $('reissue-origin-card').innerHTML = `
      <div class="verified-box-title">✓ 原许可证签名验证通过（已锁定原授权范围）</div>
      <div class="summary-list">
        <div class="summary-row"><span class="summary-key">被授权方</span><span class="summary-val">${escapeHtml(p.licensee)}</span></div>
        <div class="summary-row"><span class="summary-key">原版本</span><span class="summary-val">${tierBadgeHtml(p.tier)}</span></div>
        <div class="summary-row"><span class="summary-key">原机器码</span><span class="summary-val mono">${escapeHtml(p.machine_fingerprint || '不绑定机器')}</span></div>
        <div class="summary-row"><span class="summary-key">原到期时间</span><span class="summary-val">${escapeHtml(formatDateTime(p.expires_at))} ${statusBadgeHtml(origin.timeStatus, origin.daysRemaining)}</span></div>
        <div class="summary-row"><span class="summary-key">原宽限 / 工艺包</span><span class="summary-val">${escapeHtml(String(p.grace_days ?? 7))} 天 / ${escapeHtml(packsText)}</span></div>
      </div>
    `;
    $('reissue-origin-card').classList.remove('hidden');

    const keepBtn = $('btn-reissue-keep-expiry');
    if (!origin.canKeepExpiry) {
      keepBtn.disabled = true;
      setReissueExpiryMode('renew');
      $('reissue-keep-note').textContent = '原许可证已过期，必须选择续期并填写新的有效天数。';
    } else {
      keepBtn.disabled = false;
      $('reissue-keep-note').textContent = `保留原到期时间 ${formatDateTime(p.expires_at)}，宽限天数与功能清单不变。`;
    }

    $('btn-reissue-submit').disabled = false;
    renderReissueSummary();
  }

  function setReissueExpiryMode(mode) {
    state.reissueExpiryMode = mode;
    $('reissue-expiry-mode').querySelectorAll('.seg-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.mode === mode);
    });
    $('reissue-keep-note').classList.toggle('hidden', mode !== 'keep');
    $('reissue-renew-box').classList.toggle('hidden', mode !== 'renew');
    renderReissueSummary();
  }

  function renderReissueSummary() {
    validateFingerprintHint('reissue-fp', 'reissue-fp-status');
    const origin = state.reissueOrigin;
    if (!origin) {
      $('reissue-summary').innerHTML = '<div class="empty-hint">请先选择并验证原许可证。</div>';
      return;
    }
    const p = origin.payload;
    const allowUnbound = state.reissueBindingMode === 'unbound';
    const newFp = allowUnbound ? '不绑定机器' : (($('reissue-fp').value || '').trim().toLowerCase() || '待粘贴 32 位机器码');
    const renewDays = parseStrictInt($('reissue-days').value, 1, 36500);
    const newExpiry = state.reissueExpiryMode === 'renew'
      ? (renewDays ? `${formatDateOnly(new Date(Date.now() + renewDays * 86400000).toISOString())}（从今天起 ${renewDays} 天）` : '请填写有效天数')
      : `${formatDateOnly(p.expires_at)}（沿用原证）`;

    $('reissue-summary').innerHTML = `
      <div class="summary-row"><span class="summary-key">被授权方</span><span class="summary-val">${escapeHtml(p.licensee)}</span></div>
      <div class="summary-row"><span class="summary-key">授权版本</span><span class="summary-val">${tierBadgeHtml(p.tier)}</span></div>
      <div class="summary-row"><span class="summary-key">原机器码</span><span class="summary-val mono">${escapeHtml(p.machine_fingerprint || '不绑定机器')}</span></div>
      <div class="summary-row"><span class="summary-key">新机器码</span><span class="summary-val mono ${allowUnbound ? 'warn' : 'changed'}">${escapeHtml(newFp)}</span></div>
      <div class="summary-row"><span class="summary-key">到期时间</span><span class="summary-val ${state.reissueExpiryMode === 'renew' ? 'changed' : ''}">${escapeHtml(newExpiry)}</span></div>
      <div class="summary-row"><span class="summary-key">保留功能</span><span class="summary-val">${p.features.length} 项（与原证一致）</span></div>
    `;
  }

  async function selectRecordForReissue(record) {
    if (!record) return;
    if (!record.fileExists) {
      setInlineError('reissue-source-error', '找不到该记录对应的原许可证文件：' + record.file);
      applyReissueOrigin(null);
      return;
    }
    const res = await api.verifyLicenseFile(record.file);
    if (!res.ok) {
      setInlineError('reissue-source-error', '原许可证验签失败：' + res.error);
      applyReissueOrigin(null);
      return;
    }
    applyReissueOrigin({ ...res.data, recordId: record.id, rawContent: '' });
  }

  function handleReissueSubmit() {
    setInlineError('reissue-error', '');
    if (state.env && state.env.keyMode === 'embedded' && state.env.keyLocked) {
      openUnlockModal();
      return;
    }
    if (!state.env || !state.env.keyMatched) {
      setInlineError('reissue-error', (state.env && state.env.keyError) || '请先选择正确的 .keys 目录。');
      return;
    }
    if (!state.reissueOrigin) {
      setInlineError('reissue-error', '请先选择并验证原许可证。');
      return;
    }
    const allowUnbound = state.reissueBindingMode === 'unbound';
    const machineFingerprint = allowUnbound ? '' : ($('reissue-fp').value || '').trim().toLowerCase();
    if (allowUnbound) {
      if (!$('reissue-unbound-confirm').checked) {
        setInlineError('reissue-error', '请勾选确认“本次补发不限制使用电脑”。');
        return;
      }
    } else if (!/^[a-f0-9]{32}$/.test(machineFingerprint)) {
      setInlineError('reissue-error', '请粘贴新电脑的完整 32 位机器码。');
      $('reissue-fp').focus();
      return;
    }
    const renewMode = state.reissueExpiryMode;
    let days;
    if (renewMode === 'renew') {
      days = parseStrictInt($('reissue-days').value, 1, 36500);
      if (days === null) {
        setInlineError('reissue-error', '续期有效天数必须是 1–36500 之间的整数。');
        return;
      }
    }

    const p = state.reissueOrigin.payload;
    const confirmHtml = `
      <div class="summary-list">
        <div class="summary-row"><span class="summary-key">被授权方</span><span class="summary-val">${escapeHtml(p.licensee)}</span></div>
        <div class="summary-row"><span class="summary-key">新机器授权</span><span class="summary-val mono ${allowUnbound ? 'warn' : ''}">${allowUnbound ? '不绑定机器（任意电脑可用）' : escapeHtml(machineFingerprint)}</span></div>
        <div class="summary-row"><span class="summary-key">新到期时间</span><span class="summary-val">${escapeHtml(renewMode === 'renew' ? formatDateOnly(new Date(Date.now() + days * 86400000).toISOString()) + `（${days} 天）` : formatDateOnly(p.expires_at) + '（沿用原证）')}</span></div>
      </div>
    `;

    openConfirm('确认换机补发 / 续期', confirmHtml, '确认补发', async () => {
      const btn = $('btn-reissue-submit');
      btn.disabled = true;
      try {
        const res = await api.reissueLicense({
          sourceFile: state.reissueOrigin.rawContent ? '' : state.reissueOrigin.file,
          sourceContent: state.reissueOrigin.rawContent || '',
          sourceRecordId: state.reissueOrigin.recordId || '',
          machineFingerprint,
          allowUnbound,
          renewMode,
          days,
          notes: ($('reissue-notes').value || '').trim(),
        });
        if (!res.ok) {
          setInlineError('reissue-error', res.error || '补发失败');
          return;
        }
        state.lastReissueFile = res.data.file;
        $('reissue-result-path').textContent = res.data.file;
        $('reissue-result').classList.remove('hidden');
        if (res.data.env) applyEnv(res.data.env);
        await loadRecords();
        showToast('补发许可证已签发并完成验签', 'ok');
      } finally {
        btn.disabled = false;
      }
    });
  }

  // ── 颁发记录 ──
  async function loadRecords() {
    const res = await api.listRecords();
    if (!res.ok) {
      setInlineError('records-error', res.error || '读取记录失败');
      state.records = [];
      renderRecordsTable();
      return;
    }
    setInlineError('records-error', '');
    state.records = res.data || [];
    $('nav-record-count').textContent = String(state.records.length);
    renderRecordsTable();
    populateRecordSelect();
  }

  function renderRecordsTable() {
    const query = ($('records-search').value || '').trim().toLowerCase();
    const list = state.records.filter(r => {
      if (state.recordFilterTier !== 'all' && r.tier !== state.recordFilterTier) return false;
      if (!query) return true;
      return [r.licensee, r.id, r.machine_fingerprint, r.notes, r.tier]
        .some(v => String(v || '').toLowerCase().includes(query));
    });

    const tbody = $('records-tbody');
    const empty = $('records-empty');
    if (!list.length) {
      tbody.innerHTML = '';
      empty.classList.remove('hidden');
      return;
    }
    empty.classList.add('hidden');
    tbody.innerHTML = list.map(r => {
      const fpText = r.machine_fingerprint ? `${r.machine_fingerprint.slice(0, 8)}…${r.machine_fingerprint.slice(-6)}` : '不绑定';
      const packs = (!r.authorized_packs || !r.authorized_packs.length || r.authorized_packs.includes('*'))
        ? '全部工艺包'
        : r.authorized_packs.join(', ');
      return `
        <tr>
          <td>
            <div>${escapeHtml(r.licensee || '—')}</div>
            <div class="cell-sub mono">${escapeHtml(r.id)}</div>
          </td>
          <td>${tierBadgeHtml(r.tier)}</td>
          <td>
            <div>${escapeHtml(formatDateOnly(r.expires_at))}</div>
            <div style="margin-top:3px">${statusBadgeHtml(r.status, r.daysRemaining)}</div>
          </td>
          <td class="mono nowrap" title="${escapeHtml(r.machine_fingerprint || '不绑定机器')}">${escapeHtml(fpText)}</td>
          <td class="nowrap">${escapeHtml(packs)}</td>
          <td>
            <div class="row-actions">
              <button type="button" class="btn btn-sm btn-ghost" data-act="detail" data-id="${escapeHtml(r.id)}">详情</button>
              <button type="button" class="btn btn-sm btn-secondary" data-act="reveal" data-id="${escapeHtml(r.id)}" ${r.fileExists ? '' : 'disabled'}>定位</button>
              <button type="button" class="btn btn-sm btn-primary" data-act="reissue" data-id="${escapeHtml(r.id)}" ${r.fileExists ? '' : 'disabled'}>补发</button>
            </div>
          </td>
        </tr>
      `;
    }).join('');

    tbody.querySelectorAll('button[data-act]').forEach(btn => {
      btn.addEventListener('click', () => {
        const record = state.records.find(r => r.id === btn.dataset.id);
        if (!record) return;
        const act = btn.dataset.act;
        if (act === 'detail') openDetailModal(record);
        else if (act === 'reveal') api.revealFile(record.file).then(r => { if (!r.ok) showToast(r.error, 'err'); });
        else if (act === 'reissue') {
          switchTab('reissue');
          setReissueSourceMode('record');
          $('reissue-record-select').value = record.id;
          selectRecordForReissue(record);
        }
      });
    });
  }

  function openDetailModal(record) {
    state.activeDetailRecord = record;
    const packs = (!record.authorized_packs || !record.authorized_packs.length || record.authorized_packs.includes('*'))
      ? '全部工艺包（*）'
      : record.authorized_packs.map(packDisplayName).join('、');
    const tags = (record.features || []).map(c => `<span class="tag" title="${escapeHtml(c)}">${escapeHtml(featureLabel(c))}</span>`).join('');
    $('detail-modal-title').textContent = `颁发记录详情 · ${record.licensee || ''}`;
    $('detail-modal-body').innerHTML = `
      <div class="summary-list">
        <div class="summary-row"><span class="summary-key">记录 ID</span><span class="summary-val mono">${escapeHtml(record.id)}</span></div>
        <div class="summary-row"><span class="summary-key">授权版本</span><span class="summary-val">${tierBadgeHtml(record.tier)}</span></div>
        <div class="summary-row"><span class="summary-key">签发时间</span><span class="summary-val">${escapeHtml(formatDateTime(record.issued_at))}</span></div>
        <div class="summary-row"><span class="summary-key">到期时间</span><span class="summary-val">${escapeHtml(formatDateTime(record.expires_at))} ${statusBadgeHtml(record.status, record.daysRemaining)}</span></div>
        <div class="summary-row"><span class="summary-key">宽限天数</span><span class="summary-val">${escapeHtml(String(record.grace_days ?? 7))} 天</span></div>
        <div class="summary-row"><span class="summary-key">客户机器码</span><span class="summary-val mono">${escapeHtml(record.machine_fingerprint || '不绑定机器')}</span></div>
        <div class="summary-row"><span class="summary-key">工艺包范围</span><span class="summary-val">${escapeHtml(packs)}</span></div>
        <div class="summary-row"><span class="summary-key">文件路径</span><span class="summary-val mono">${escapeHtml(record.file)}${record.fileExists ? '' : '（文件缺失）'}</span></div>
        <div class="summary-row"><span class="summary-key">备注</span><span class="summary-val">${escapeHtml(record.notes || '—')}</span></div>
      </div>
      <div class="divider"></div>
      <div class="feature-preview-title">授权功能（${(record.features || []).length} 项）</div>
      <div class="tag-cloud">${tags}</div>
    `;
    $('btn-detail-reveal').disabled = !record.fileExists;
    $('btn-detail-reissue').disabled = !record.fileExists;
    $('detail-modal').classList.remove('hidden');
  }

  function setReissueSourceMode(mode) {
    state.reissueSourceMode = mode;
    $('reissue-source-mode').querySelectorAll('.seg-btn').forEach(b => b.classList.toggle('active', b.dataset.mode === mode));
    $('reissue-source-record-box').classList.toggle('hidden', mode !== 'record');
    $('reissue-source-file-box').classList.toggle('hidden', mode !== 'file');
  }

  // ── 独立验签 ──
  function renderVerifyResult(data) {
    setInlineError('verify-error', '');
    const p = data.payload;
    const packs = (!p.authorized_packs || !p.authorized_packs.length || p.authorized_packs.includes('*'))
      ? '全部工艺包（*）'
      : p.authorized_packs.map(packDisplayName).join('、');
    const tags = (p.features || []).map(c => `<span class="tag" title="${escapeHtml(c)}">${escapeHtml(featureLabel(c))}</span>`).join('');
    $('verify-result').innerHTML = `
      <div class="verified-box-title">✓ Ed25519 签名有效（与当前客户端生产公钥匹配）</div>
      <div class="summary-list">
        <div class="summary-row"><span class="summary-key">文件</span><span class="summary-val mono">${escapeHtml(data.file)}</span></div>
        <div class="summary-row"><span class="summary-key">被授权方</span><span class="summary-val">${escapeHtml(p.licensee || '—')}</span></div>
        <div class="summary-row"><span class="summary-key">授权版本</span><span class="summary-val">${tierBadgeHtml(p.tier)}</span></div>
        <div class="summary-row"><span class="summary-key">签发时间</span><span class="summary-val">${escapeHtml(formatDateTime(p.issued_at))}</span></div>
        <div class="summary-row"><span class="summary-key">到期时间</span><span class="summary-val">${escapeHtml(formatDateTime(p.expires_at))} ${statusBadgeHtml(data.timeStatus, data.daysRemaining)}</span></div>
        <div class="summary-row"><span class="summary-key">宽限天数</span><span class="summary-val">${escapeHtml(String(p.grace_days ?? 7))} 天</span></div>
        <div class="summary-row"><span class="summary-key">绑定机器码</span><span class="summary-val mono">${escapeHtml(p.machine_fingerprint || '不绑定机器')}</span></div>
        <div class="summary-row"><span class="summary-key">工艺包范围</span><span class="summary-val">${escapeHtml(packs)}</span></div>
      </div>
      <div class="divider"></div>
      <div class="feature-preview-title">包含功能（${(p.features || []).length} 项）</div>
      <div class="tag-cloud">${tags}</div>
    `;
    $('verify-result').classList.remove('hidden');
  }

  function wireDropZone(zoneId, onFileRead) {
    const zone = $(zoneId);
    ['dragenter', 'dragover'].forEach(ev => {
      zone.addEventListener(ev, e => {
        e.preventDefault();
        zone.classList.add('dragover');
      });
    });
    ['dragleave', 'drop'].forEach(ev => {
      zone.addEventListener(ev, e => {
        e.preventDefault();
        zone.classList.remove('dragover');
      });
    });
    zone.addEventListener('drop', e => {
      const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => onFileRead(file.name, String(reader.result || ''));
      reader.readAsText(file, 'utf8');
    });
  }

  // ── 事件绑定 ──
  function bindEvents() {
    document.querySelectorAll('.nav-item').forEach(btn => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    // 密钥目录操作
    const doChooseDir = async () => {
      const res = await api.chooseKeyDir();
      if (res.ok && !res.data.canceled) {
        applyEnv(res.data.env);
        await loadRecords();
        showToast('已切换密钥目录', 'ok');
      }
    };
    const doOpenDir = async () => {
      const res = await api.openKeyDir();
      if (!res.ok) showToast(res.error || '打开目录失败', 'err');
    };
    $('btn-sidebar-change-dir').addEventListener('click', doChooseDir);
    $('btn-sidebar-unlock').addEventListener('click', openUnlockModal);
    $('btn-alert-unlock').addEventListener('click', openUnlockModal);
    $('btn-sidebar-lock').addEventListener('click', async () => {
      const res = await api.lockEmbeddedKey();
      if (res.ok) {
        applyEnv(res.data);
        showToast('私钥已锁定并从内存清除', 'ok');
      }
    });
    $('btn-unlock-cancel').addEventListener('click', closeUnlockModal);
    $('btn-unlock-ok').addEventListener('click', submitUnlock);
    $('unlock-passphrase').addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); submitUnlock(); }
    });
    $('unlock-modal').addEventListener('click', e => { if (e.target === $('unlock-modal')) closeUnlockModal(); });
    $('btn-sidebar-open-dir').addEventListener('click', doOpenDir);
    $('btn-alert-choose-dir').addEventListener('click', doChooseDir);
    $('btn-alert-recheck').addEventListener('click', refreshEnvAndRecords);
    $('btn-env-change-dir').addEventListener('click', doChooseDir);
    $('btn-env-recheck').addEventListener('click', refreshEnvAndRecords);
    $('btn-env-reset-dir').addEventListener('click', async () => {
      const res = await api.resetKeyDir();
      if (res.ok) {
        applyEnv(res.data);
        await loadRecords();
        showToast('已恢复默认目录', 'ok');
      }
    });
    $('btn-records-open-dir').addEventListener('click', doOpenDir);
    $('btn-records-refresh').addEventListener('click', loadRecords);

    // 复制公钥
    $('btn-copy-pubkey').addEventListener('click', async () => {
      if (!state.env) return;
      await api.copyText(state.env.expectedPublicKey);
      showToast('生产公钥已复制到剪贴板', 'ok');
    });

    // 新签发输入联动
    ['issue-licensee', 'issue-days', 'issue-grace', 'issue-fp'].forEach(id => {
      $(id).addEventListener('input', () => {
        if (id === 'issue-days') {
          const val = $(id).value.trim();
          $('issue-days-presets').querySelectorAll('.pill').forEach(p => p.classList.toggle('active', p.dataset.days === val));
        }
        renderIssueSummary();
      });
    });

    $('issue-days-presets').querySelectorAll('.pill').forEach(p => {
      p.addEventListener('click', () => {
        $('issue-days').value = p.dataset.days;
        $('issue-days-presets').querySelectorAll('.pill').forEach(x => x.classList.toggle('active', x === p));
        renderIssueSummary();
      });
    });

    $('issue-binding-mode').querySelectorAll('.seg-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        state.issueBindingMode = btn.dataset.mode;
        $('issue-binding-mode').querySelectorAll('.seg-btn').forEach(b => b.classList.toggle('active', b === btn));
        $('issue-bound-box').classList.toggle('hidden', state.issueBindingMode !== 'bound');
        $('issue-unbound-box').classList.toggle('hidden', state.issueBindingMode !== 'unbound');
        renderIssueSummary();
      });
    });

    $('btn-issue-paste-fp').addEventListener('click', async () => {
      const res = await api.readClipboard();
      if (res.ok) {
        $('issue-fp').value = String(res.data || '').trim();
        renderIssueSummary();
      }
    });

    $('issue-pack-mode').querySelectorAll('.seg-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        state.issuePackMode = btn.dataset.mode;
        $('issue-pack-mode').querySelectorAll('.seg-btn').forEach(b => b.classList.toggle('active', b === btn));
        $('issue-packs-box').classList.toggle('hidden', state.issuePackMode !== 'selected');
        renderIssueSummary();
      });
    });

    $('issue-pack-search').addEventListener('input', renderPackGrid);
    $('btn-packs-select-none').addEventListener('click', () => {
      state.selectedPacks.clear();
      state.customPacks = [];
      renderPackGrid();
      renderIssueSummary();
    });
    const addCustomPack = () => {
      const raw = ($('issue-custom-pack').value || '').trim();
      if (!raw) return;
      if (!/^[a-zA-Z0-9_-]+$/.test(raw)) {
        showToast('工艺包编码只能包含字母、数字、下划线和短横线', 'err');
        return;
      }
      if (!state.customPacks.includes(raw) && !state.selectedPacks.has(raw)) {
        state.customPacks.push(raw);
      }
      $('issue-custom-pack').value = '';
      renderPackGrid();
      renderIssueSummary();
    };
    $('btn-add-custom-pack').addEventListener('click', addCustomPack);
    $('issue-custom-pack').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); addCustomPack(); } });

    $('btn-issue-submit').addEventListener('click', handleIssueSubmit);
    $('btn-issue-reveal').addEventListener('click', () => api.revealFile(state.lastIssueFile));
    $('btn-issue-save-copy').addEventListener('click', async () => {
      const res = await api.saveCopy(state.lastIssueFile);
      if (res.ok && !res.data.canceled) showToast('已另存副本', 'ok');
      else if (!res.ok) showToast(res.error, 'err');
    });
    $('btn-issue-copy-path').addEventListener('click', async () => {
      await api.copyText(state.lastIssueFile);
      showToast('文件路径已复制', 'ok');
    });

    // 换机补发 / 续期事件
    $('reissue-source-mode').querySelectorAll('.seg-btn').forEach(btn => {
      btn.addEventListener('click', () => setReissueSourceMode(btn.dataset.mode));
    });
    $('reissue-record-select').addEventListener('change', () => {
      const id = $('reissue-record-select').value;
      const record = state.records.find(r => r.id === id);
      if (record) selectRecordForReissue(record);
      else applyReissueOrigin(null);
    });
    $('btn-reissue-pick-file').addEventListener('click', async () => {
      const res = await api.pickLicenseFile();
      if (!res.ok) {
        setInlineError('reissue-source-error', res.error || '原许可证验签失败');
        applyReissueOrigin(null);
        return;
      }
      if (!res.data.canceled) applyReissueOrigin({ ...res.data, recordId: '', rawContent: '' });
    });
    wireDropZone('reissue-drop-zone', async (name, content) => {
      const res = await api.verifyLicenseContent(name, content);
      if (!res.ok) {
        setInlineError('reissue-source-error', res.error || '原许可证验签失败');
        applyReissueOrigin(null);
        return;
      }
      applyReissueOrigin({ ...res.data, recordId: '', rawContent: content });
      showToast('已验签导入原许可证', 'ok');
    });

    $('reissue-binding-mode').querySelectorAll('.seg-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        state.reissueBindingMode = btn.dataset.mode;
        $('reissue-binding-mode').querySelectorAll('.seg-btn').forEach(b => b.classList.toggle('active', b === btn));
        $('reissue-bound-box').classList.toggle('hidden', state.reissueBindingMode !== 'bound');
        $('reissue-unbound-box').classList.toggle('hidden', state.reissueBindingMode !== 'unbound');
        renderReissueSummary();
      });
    });
    $('btn-reissue-paste-fp').addEventListener('click', async () => {
      const res = await api.readClipboard();
      if (res.ok) {
        $('reissue-fp').value = String(res.data || '').trim();
        renderReissueSummary();
      }
    });
    $('reissue-fp').addEventListener('input', renderReissueSummary);
    $('reissue-expiry-mode').querySelectorAll('.seg-btn').forEach(btn => {
      btn.addEventListener('click', () => { if (!btn.disabled) setReissueExpiryMode(btn.dataset.mode); });
    });
    $('reissue-days').addEventListener('input', () => {
      const val = $('reissue-days').value.trim();
      $('reissue-days-presets').querySelectorAll('.pill').forEach(p => p.classList.toggle('active', p.dataset.days === val));
      renderReissueSummary();
    });
    $('reissue-days-presets').querySelectorAll('.pill').forEach(p => {
      p.addEventListener('click', () => {
        $('reissue-days').value = p.dataset.days;
        $('reissue-days-presets').querySelectorAll('.pill').forEach(x => x.classList.toggle('active', x === p));
        renderReissueSummary();
      });
    });
    $('btn-reissue-submit').addEventListener('click', handleReissueSubmit);
    $('btn-reissue-reveal').addEventListener('click', () => api.revealFile(state.lastReissueFile));
    $('btn-reissue-save-copy').addEventListener('click', async () => {
      const res = await api.saveCopy(state.lastReissueFile);
      if (res.ok && !res.data.canceled) showToast('已另存副本', 'ok');
      else if (!res.ok) showToast(res.error, 'err');
    });
    $('btn-reissue-copy-path').addEventListener('click', async () => {
      await api.copyText(state.lastReissueFile);
      showToast('文件路径已复制', 'ok');
    });

    // 记录筛选
    $('records-search').addEventListener('input', renderRecordsTable);
    $('records-tier-filter').querySelectorAll('.pill').forEach(p => {
      p.addEventListener('click', () => {
        state.recordFilterTier = p.dataset.tier;
        $('records-tier-filter').querySelectorAll('.pill').forEach(x => x.classList.toggle('active', x === p));
        renderRecordsTable();
      });
    });

    // 独立验签
    $('btn-verify-pick-file').addEventListener('click', async () => {
      const res = await api.pickLicenseFile();
      if (!res.ok) {
        $('verify-result').classList.add('hidden');
        setInlineError('verify-error', res.error || '验签失败');
        return;
      }
      if (!res.data.canceled) renderVerifyResult(res.data);
    });
    wireDropZone('verify-drop-zone', async (name, content) => {
      const res = await api.verifyLicenseContent(name, content);
      if (!res.ok) {
        $('verify-result').classList.add('hidden');
        setInlineError('verify-error', res.error || '验签失败');
        return;
      }
      renderVerifyResult(res.data);
      showToast('许可证签名有效', 'ok');
    });

    // 弹窗按钮
    $('btn-modal-cancel').addEventListener('click', closeConfirm);
    $('btn-modal-ok').addEventListener('click', async () => {
      const cb = state.confirmCallback;
      closeConfirm();
      if (cb) await cb();
    });
    $('confirm-modal').addEventListener('click', e => { if (e.target === $('confirm-modal')) closeConfirm(); });

    $('btn-detail-close').addEventListener('click', () => $('detail-modal').classList.add('hidden'));
    $('detail-modal').addEventListener('click', e => { if (e.target === $('detail-modal')) $('detail-modal').classList.add('hidden'); });
    $('btn-detail-reveal').addEventListener('click', () => {
      if (state.activeDetailRecord) api.revealFile(state.activeDetailRecord.file);
    });
    $('btn-detail-reissue').addEventListener('click', () => {
      const record = state.activeDetailRecord;
      $('detail-modal').classList.add('hidden');
      if (record) {
        switchTab('reissue');
        setReissueSourceMode('record');
        $('reissue-record-select').value = record.id;
        selectRecordForReissue(record);
      }
    });
  }

  async function init() {
    bindEvents();
    let lastActivityPing = 0;
    const pingActivity = () => {
      if (!state.env || state.env.keyMode !== 'embedded' || !state.env.keyMatched) return;
      const now = Date.now();
      if (now - lastActivityPing < 30000) return;
      lastActivityPing = now;
      api.touchActivity();
    };
    ['pointerdown', 'keydown'].forEach(ev => {
      document.addEventListener(ev, pingActivity, { passive: true, capture: true });
    });
    api.onKeyAutoLocked(payload => {
      if (payload && payload.env) applyEnv(payload.env);
      const reason = payload && payload.reason;
      const msg = reason === 'screen-lock'
        ? '系统已锁屏，内置签发私钥已自动锁定并从内存清除'
        : reason === 'suspend'
          ? '系统进入休眠，内置签发私钥已自动锁定并从内存清除'
          : '空闲超时，内置签发私钥已自动锁定并从内存清除';
      showToast(msg, '');
    });
    const res = await api.getBootstrap();
    if (!res.ok) {
      showToast('初始化失败', 'err');
      return;
    }
    state.tiers = res.data.tiers || {};
    state.tierMeta = res.data.tierMeta || {};
    state.featureLabels = res.data.featureLabels || {};
    state.industryPacks = res.data.industryPacks || [];
    applyEnv(res.data.env);
    renderTierCards();
    renderPackGrid();
    renderIssueSummary();
    await loadRecords();
    if (res.data.env && res.data.env.keyMode === 'embedded' && res.data.env.keyLocked) {
      openUnlockModal();
    }
  }

  init();
})();
