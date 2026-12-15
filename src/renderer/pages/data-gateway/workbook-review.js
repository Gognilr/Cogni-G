/* W3-2：单机会话内的工作簿对照，不保存、不外发。 */
(() => {
  'use strict';
  let active = null;
  const t = key => window.t(key);
  const timerMs = 1500;
  const columnName = index => {
    let name = '';
    for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + (n - 1) % 26) + name;
    return name;
  };
  // 仅同粒度、完整日历标签才可按字典序比较；不把序号、批号或 Excel 序列解释为日期。
  function calendarGrain(label) {
    // Excel 时刻是无时区日历标签。仅用 ISO 往返校验字段，不变换为本机时间。
    if (/^(?!0000)\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?$/.test(label)) {
      const stamp = label.length === 19 ? label + '.000Z' : label + 'Z';
      const parsed = new Date(stamp);
      if (!Number.isFinite(parsed.getTime()) || parsed.toISOString() !== stamp) return null;
      return label.length === 19 ? 'second' : 'millisecond';
    }
    if (!/^(?!0000)\d{4}-(0[1-9]|1[0-2])(?:-(0[1-9]|[12]\d|3[01]))?$/.test(label)) return null;
    if (label.length === 7) return 'month';
    const day = new Date(label + 'T00:00:00Z');
    return Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === label ? 'day' : null;
  }

  const valueLabel = value => typeof value === 'string' ? value.trim()
    : typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
  const node = (tag, text, css) => {
    const el = document.createElement(tag);
    if (text != null) el.textContent = text;
    if (css) el.className = css;
    return el;
  };
  const button = (label, click, css = 'btn btn-secondary') => {
    const el = node('button', label, css);
    el.type = 'button';
    el.addEventListener('click', click);
    return el;
  };
  const statusText = code => {
    switch (code) {
      case 'UNAUTHORIZED': return t('未登录');
      case 'DATABASE_REPAIR_MODE': return t('数据库完整性修复模式');
      case 'REVIEW_CANCELLED': return t('未选择工作簿或已取消');
      case 'REVIEW_DENIED': return t('仅单机档中已获单独授权的账号可以核对本机工作簿。');
      case 'REVIEW_HOST_UNAVAILABLE': return t('受限读取组件不可用，已停止核对。请联系管理员核实安装包与资源审批。');
      case 'REVIEW_UNAVAILABLE': return t('暂时无法核实本机核对权限，请重试。');
      case 'REVIEW_CHANGED': return t('来源已变化，请重新打开工作簿。');
      case 'REVIEW_VISIBILITY': return t('工作表含筛选、合并或隐藏行列，请另选明细表。');
      case 'REVIEW_UNVERIFIED_CELL': return t('工作表含未核实的公式或错误值，请先核对原表。');
      case 'REVIEW_DATE': return t('工作表含无法核实的日期，请先检查原格及日期格式。');
      case 'REVIEW_FORMAT': return t('工作表含无法核实的百分数格式。');
      case 'REVIEW_SHEETS': return t('无法核对该工作表，请另选工作表或文件。');
      case 'REVIEW_RANGE': return t('无法确认完整表头、明细范围或原格定位。');
      case 'REVIEW_SIZE': return t('工作表超过核对上限，请缩小明细范围。');
      case 'REVIEW_CONFLICT': return t('这份工作簿已失效，请重新打开。');
      case 'REVIEW_DEFINITION': return t('两期的指标定义尚未确认一致。');
      case 'REVIEW_COVERAGE': return t('两期的数据覆盖范围不可比。');
      case 'REVIEW_UNIT': return t('所选指标的单位、单元格格式或数值无法确认。');
      case 'REVIEW_PERIOD': return t('请选择不同的两个时期。');
      case 'REVIEW_COLUMNS': return t('请选择不同且有效的数据列。');
      case 'REVIEW_BATCH_AMBIGUOUS': return t('批号列混有数值和带前导零的文本，可能重号。请先核对批号，或改为按行比较。');
      case 'REVIEW_BATCH_IDENTITY': return t('所选时期含缺失或重复批次标识，请核对复检和来源。');
      case 'REVIEW_NO_COMPARABLE_ROWS': return t('所选两期都必须有可比较的数据。');
      case 'REVIEW_NUMBER_RANGE': return t('计算超过可表示的数值范围。');
      default: return t('无法完整读取或核对工作簿，请重试。');
    }
  };
  const warningText = code => {
    switch (code) {
      case 'REVIEW_BY_ROWS': return t('未选择批次标识，以下按行比较，不代表独立批次。');
      case 'REVIEW_GROUP_FORMAT': return t('分组列混用了百分数格式与其他标识。均值仍可核对；请统一分组标识后再比较构成。');
      case 'REVIEW_GROUP_MISSING': return t('部分明细没有分组，不能作为完整分组解释。');
      case 'REVIEW_METRIC_MISSING': return t('部分明细缺少指标值，未计入均值。请核对综合比率的计入范围。');
      case 'REVIEW_SMALL_SAMPLE': return t('两期中至少有一期的样本很少。');
      case 'REVIEW_SMALL_GROUP_SAMPLE': return t('至少一组的样本很少，不能据此认定工艺改善。');
      case 'REVIEW_FIXED_MIX_INCOMPLETE': return t('分组不完整，不计算整体构成对照。');
      case 'REVIEW_TOTAL_UNCONFIRMED': return t('未确认同口径的分子与分母，不计算综合比率。');
      case 'REVIEW_TOTAL_BEFORE_INVALID': return t('基期的分子或分母无效，不计算该期综合比率。');
      case 'REVIEW_TOTAL_AFTER_INVALID': return t('本期的分子或分母无效，不计算该期综合比率。');
      default: return t('存在未能核对的比较条件。');
    }
  };
  const excludedText = code => code === 'METRIC_MISSING' ? t('缺少指标值')
    : code === 'PERIOD_MISSING' ? t('缺少时期') : t('不在所选时期');
  // 登录和修复状态也可能在核验后变化；全局 IPC 闸拒绝时只允许重查。
  const accessFailure = code => ['REVIEW_DENIED', 'REVIEW_UNAVAILABLE', 'REVIEW_HOST_UNAVAILABLE', 'UNAUTHORIZED', 'DATABASE_REPAIR_MODE'].includes(code);
  const hardFailure = code => accessFailure(code) || ['REVIEW_CHANGED', 'REVIEW_CONFLICT',
    'REVIEW_CANCELLED', 'REVIEW_READ_FAILED', 'REVIEW_SHEETS'].includes(code);

  async function call(payload) {
    try {
      return await window.api.historian.workbookReview(payload);
    } catch (_) {
      return { ok: false, errorCode: 'REVIEW_UNAVAILABLE' };
    }
  }
  function eligible(state) {
    if (!state.root.isConnected || (state.gateway && !state.gateway.classList.contains('active'))) return false;
    if (state.overlay?.isConnected && !state.overlay.hidden) {
      const style = window.getComputedStyle(state.overlay);
      if (style.display !== 'none' && style.visibility !== 'hidden') return false;
    }
    return true;
  }
  const live = state => active === state && eligible(state);
  function setNotice(state, message) { state.notice.textContent = message; }
  function drop(state) {
    state.id = null;
    state.sheet = null;
    state.sameInput = false;
    state.sameReviewData = false;
    state.verifying = null;
    state.outcome = null;
    clearInterval(state.timer);
    state.timer = null;
    state.body.replaceChildren();
    state.clear.hidden = true;
  }
  function lapse(state, code) {
    if (!live(state)) return;
    state.version++;
    drop(state);
    state.open.disabled = true;
    state.retry.hidden = false;
    setNotice(state, statusText(code));
    void call({ op: 'close' });
  }
  async function verify(state, id) {
    if (!live(state) || state.id !== id) return false;
    if (state.verifying && state.verifying.id === id) return state.verifying.promise;
    const pending = { id, promise: null };
    state.verifying = pending;
    pending.promise = (async () => {
      // A stalled IPC is not an indefinitely valid authorization. Only the
      // existing in-flight verification is shared; its deadline never slides.
      let deadline;
      const timeout = new Promise(resolve => {
        deadline = setTimeout(() => resolve({ ok: false, errorCode: 'REVIEW_UNAVAILABLE' }), timerMs * 3);
      });
      let result;
      try { result = await Promise.race([call({ op: 'verify', id }), timeout]); }
      finally { clearTimeout(deadline); }
      if (!live(state) || state.id !== id) return false;
      if (state.verifying === pending) state.verifying = null;
      if (result?.ok !== true || result.data?.allowed !== true) {
        lapse(state, result?.errorCode || 'REVIEW_UNAVAILABLE');
        return false;
      }
      return true;
    })();
    return pending.promise;
  }
  async function loadStatus(state) {
    const version = ++state.version;
    state.open.disabled = true;
    state.retry.hidden = true;
    setNotice(state, t('正在核实本机核对权限…'));
    const status = await call({ op: 'status' });
    if (!live(state) || version !== state.version) return;
    if (status?.ok !== true || status.data?.allowed !== true) {
      state.retry.hidden = false;
      setNotice(state, statusText(status?.errorCode || 'REVIEW_UNAVAILABLE'));
      return;
    }
    state.open.disabled = false;
    setNotice(state, t('可打开一份 Excel 明细表进行两期对照。'));
  }
  async function open(state) {
    const version = ++state.version;
    drop(state);
    state.open.disabled = true;
    state.clear.hidden = false;
    setNotice(state, t('正在打开工作簿…'));
    const result = await call({ op: 'open' });
    if (!live(state) || state.version !== version) return;
    if (result?.ok !== true) {
      if (accessFailure(result?.errorCode)) return lapse(state, result.errorCode);
      setNotice(state, statusText(result?.errorCode));
      state.clear.hidden = true;
      state.open.disabled = false;
      return;
    }
    if (typeof result.data?.id !== 'string' || !result.data.id || !Array.isArray(result.data.sheet?.rows) ||
      !Array.isArray(result.data.sheet?.rowNumbers) || !result.data.sheet?.review) return lapse(state, 'REVIEW_READ_FAILED');
    const { id, sheet } = result.data;
    state.id = id;
    if (!(await verify(state, id)) || state.version !== version) return;
    state.sheet = sheet;
    state.sameInput = result.data.sameInput === true;
    state.sameReviewData = result.data.sameReviewData === true;
    state.open.disabled = false;
    state.clear.hidden = false;
    setNotice(state, t('工作表已读取，请确认两期和比较口径。'));
    configure(state, id, result.data.columnHints);
    state.timer = setInterval(() => {
      if (active === state && !state.root.isConnected) { dispose(); return; }
      if (live(state) && state.id === id) void verify(state, id);
    }, timerMs);
  }

  function addField(root, title, control) {
    const label = node('label', null, 'form-group');
    label.append(node('span', title, 'form-label'), control);
    root.append(label);
    return control;
  }
  function opt(value, label) {
    const el = node('option', label);
    el.value = value;
    return el;
  }
  const select = () => node('select', null, 'form-select');
  const guess = (headers, names) => {
    const matches = headers.map((h, i) => names.includes(h.toLowerCase()) ? i : -1).filter(i => i !== -1);
    return matches.length === 1 ? String(matches[0]) : '';
  };
  // The same physical-row renderer is used before confirmation and in the result trace.
  function originalRow(sheet, row, values, percent, decimal) {
    return grid([t('原格'), t('表头'), t('原始数值或文本'), t('百分数显示')],
      sheet.rows[0].map((header, i) => {
        const address = columnName(sheet.review.firstColumn + i) + row;
        const value = values[i];
        const marked = typeof value === 'number' && percent.has(address);
        const display = marked && Number.isFinite(value * 100) ? decimal(value * 100) + '%' : '';
        return [address, valueLabel(header), value == null || value === '' ? t('空白') : String(value), display];
      }));
  }

  function inspectSource(state, id) {
    const sheet = state.sheet;
    const section = node('section');
    const panel = node('div');
    panel.id = 'gw-workbook-inspect';
    panel.hidden = true;
    const toggle = button(t('先看原表，不做计算'), () => {
      panel.hidden = !panel.hidden;
      toggle.setAttribute('aria-expanded', String(!panel.hidden));
      if (panel.hidden) { reset(); marked = null; }
      else void display(position);
    });
    toggle.id = 'gw-workbook-inspect-toggle';
    toggle.setAttribute('aria-controls', panel.id);
    toggle.setAttribute('aria-expanded', 'false');
    section.append(toggle, panel);
    const toolbar = node('div', null, 'gw-toolbar');
    const input = node('input', null, 'form-input');
    input.id = 'gw-workbook-source-number';
    input.type = 'text';
    input.inputMode = 'numeric';
    input.autocomplete = 'off';
    input.maxLength = 7;
    input.value = String(sheet.rowNumbers[1]);
    addField(toolbar, t('Excel 原行号'), input);
    const message = node('p');
    message.setAttribute('role', 'status');
    const body = node('div');
    body.id = 'gw-workbook-source-body';
    const format = new Intl.NumberFormat(document.documentElement.lang || undefined, { maximumSignificantDigits: 10 });
    let position = 1;
    let version = 0;
    let marked;
    const prev = button(t('上一条明细'), () => display(position - 1));
    const next = button(t('下一条明细'), () => display(position + 1));
    const locate = () => display(/^[1-9][0-9]{0,6}$/.test(input.value) ? sheet.rowNumbers.indexOf(Number(input.value)) : -1);
    toolbar.append(button(t('定位原行'), locate), prev, next);
    panel.append(toolbar, message, body);
    function reset() {
      version++;
      body.replaceChildren();
      message.textContent = '';
    }
    async function display(index) {
      reset();
      const token = version;
      if (panel.hidden || !live(state) || state.id !== id) return;
      if (!(await verify(state, id)) || token !== version || panel.hidden ||
          !live(state) || state.id !== id || !panel.isConnected) return;
      if (index < 1 || index >= sheet.rows.length) {
        message.textContent = t('该行不在已读取的明细中。请核对原行号。');
        return;
      }
      position = index;
      const row = sheet.rowNumbers[index];
      input.value = String(row);
      message.textContent = sheet.name + ' · ' + t('原行') + ' ' + row + ' · ' + index + ' / ' + (sheet.rows.length - 1);
      prev.disabled = index === 1;
      next.disabled = index === sheet.rows.length - 1;
      if (!marked) marked = new Set(sheet.review.percentCells);
      body.replaceChildren(originalRow(sheet, row, sheet.rows[index], marked, n => format.format(n)));
    }
    input.addEventListener('input', reset);
    input.addEventListener('keydown', event => {
      if (event.key === 'Enter') { event.preventDefault(); void locate(); }
    });
    return section;
  }

  function configure(state, id, columnHints) {
    const sheet = state.sheet;
    const headers = sheet.rows[0].map(valueLabel);
    const heading = node('h3', sheet.name);
    heading.tabIndex = -1;
    const form = node('form');
    const first = node('fieldset');
    first.append(node('legend', t('比较条件')));
    const col = (parent, label, candidates = []) => {
      const control = select();
      control.append(opt('', t('未选择')));
      const start = sheet.review.firstColumn;
      headers.forEach((header, index) => {
        if (header) control.append(opt(String(index), columnName(start + index) + ' · ' + header));
      });
      control.value = guess(headers, candidates);
      return addField(parent, label, control);
    };
    const period = col(first, t('时期列'), ['期', '时期', '月份', '年月', '日期', 'period', 'month']);
    const metric = col(first, t('指标列'), ['收率', 'yield']);
    const labels = [t('基期'), t('本期')];
    const periods = labels.map(label => addField(first, label, select()));
    period.id = 'gw-workbook-period-column';
    metric.id = 'gw-workbook-metric-column';
    periods[0].id = 'gw-workbook-before';
    periods[1].id = 'gw-workbook-after';
    const orderHint = node('p', null, 'text-muted');
    orderHint.id = 'gw-workbook-period-order';
    orderHint.setAttribute('role', 'status');
    for (const control of periods) control.setAttribute('aria-describedby', orderHint.id);
    first.append(orderHint);
    const unit = select();
    unit.id = 'gw-workbook-unit';
    unit.append(opt('', t('未选择')), opt('percent', t('百分数（Excel 百分数格式）')), opt('number', t('普通数值（不换算）')));
    addField(first, t('指标单位'), unit);
    first.append(node('p', t('自动选中的列仅为候选。百分数要有原格格式依据，不猜换算。'), 'text-muted'));
    const checkbox = (target, label) => {
      const control = node('input');
      control.type = 'checkbox';
      return addField(target, label, control);
    };
    const sameDefinition = checkbox(first, t('我已核对两期指标定义、单位和计量方法一致'));
    const sameCoverage = checkbox(first, t('我已核对两期的数据覆盖范围可比'));
    sameDefinition.id = 'gw-workbook-definition';
    sameCoverage.id = 'gw-workbook-coverage';

    const details = node('details');
    const summary = node('summary');
    summary.id = 'gw-workbook-details-summary';
    details.append(summary);
    const group = col(details, t('分组列'), ['规格', '产品规格', 'group', 'specification']);
    const batch = col(details, t('批次标识列'), ['批次', '批号', '批次号', 'batch', 'lot']);
    const numerator = col(details, t('综合比率分子'));
    const denominator = col(details, t('综合比率分母'));
    const sameBasis = checkbox(details, t('我已核对分子、分母的计量来源与基准一致'));
    group.id = 'gw-workbook-group';
    batch.id = 'gw-workbook-batch';
    numerator.id = 'gw-workbook-numerator';
    denominator.id = 'gw-workbook-denominator';
    sameBasis.id = 'gw-workbook-basis';
    details.append(node('p', t('不指定批次时只按行计数。复检或跨期重复批号须先核对原表。'), 'text-muted'));
    if (columnHints !== undefined) {
      const columns = { period, metric, group, batch, numerator, denominator };
      for (const [role, control] of Object.entries(columns)) {
        const index = columnHints?.[role];
        control.value = Number.isInteger(index) && index >= 0 && index < headers.length ? String(index) : '';
      }
      const message = columnHints === null
        ? t('原列缺失、重名或无法核实。已清空列选择，请重新指定。')
        : t('仅按同名表头预选列。请重新核对分母、单位、检测方法和时期覆盖范围。');
      const hint = node('p', message);
      hint.id = 'gw-workbook-column-hint';
      hint.setAttribute('role', 'status');
      first.querySelector('legend').after(hint);
    }
    const submit = node('button', t('比较两期'), 'btn btn-primary');
    submit.type = 'submit';
    submit.id = 'gw-workbook-compare';

    const output = node('section');
    output.id = 'gw-workbook-result';
    output.setAttribute('aria-label', t('两期比较结果'));
    state.outcome = output;
    form.append(first, details, submit);
    state.body.replaceChildren(heading, inspectSource(state, id), form, output);
    if (state.sameInput || state.sameReviewData) {
      const notice = node('p', state.sameInput
        ? t('本次文件内容与上次完全相同，工作表未变。可重新核对，但这不是新数据。')
        : t('工作簿内容有变化，所选明细的核对数据未变。请重新确认口径，这不是新数据。'));
      notice.id = 'gw-workbook-unchanged';
      notice.setAttribute('role', 'status');
      heading.after(notice);
    }
    heading.focus();

    function updatePeriods() {
      const key = period.value;
      const set = new Set(key === '' ? [] : sheet.rows.slice(1).map(row => valueLabel(row[Number(key)])).filter(Boolean));
      const values = [...set];
      if (values.length === 2) {
        const grain = calendarGrain(values[0]);
        if (grain && grain === calendarGrain(values[1])) {
          values.sort();
          orderHint.textContent = t('按日历先后预选，较早一期为基期。请核对，可手动调整。');
        } else {
          orderHint.textContent = t('仅按表中出现顺序预选，不能确定时间先后。请核对基期和本期。');
        }
      } else {
        orderHint.textContent = values.length > 2 ? t('有多个时期，请手动选择基期和本期。') : t('请选择不同的两个时期。');
      }
      for (const [index, control] of periods.entries()) {
        control.replaceChildren(opt('', t('未选择')), ...values.map(value => opt(value, value)));
        control.value = values.length === 2 ? values[index] : '';
      }
    }
    function updateUnit() {
      unit.value = '';
      if (metric.value === '') return;
      const key = Number(metric.value);
      const colName = columnName(sheet.review.firstColumn + key);
      const marked = new Set(sheet.review.percentCells);
      const values = sheet.rows.slice(1).map((row, i) => [row[key], sheet.rowNumbers[i + 1]])
        .filter(([value]) => value != null && value !== '');
      if (values.length && values.every(([value, row]) => typeof value === 'number' && marked.has(colName + row))) unit.value = 'percent';
    }
    function updateSummary() {
      const selected = control => control.value === '' ? '' : control.selectedOptions[0]?.textContent || '';
      const parts = [t('分组、批次与综合比率（可选）')];
      parts.push(batch.value === '' ? t('按行平均') : t('按批平均') + '：' + selected(batch));
      if (group.value !== '') parts.push(t('分组') + '：' + selected(group));
      if (numerator.value !== '' || denominator.value !== '') {
        parts.push(t('综合比率') + '：' + (selected(numerator) || t('未选择')) + ' / ' +
          (selected(denominator) || t('未选择')));
      }
      summary.textContent = parts.join(' · ');
    }
    updatePeriods();
    updateUnit();
    updateSummary();
    let revision = 0;
    form.addEventListener('change', event => {
      revision++;
      output.replaceChildren();
      submit.disabled = false;
      setNotice(state, t('工作表已读取，请确认两期和比较口径。'));
      if (event.target === period) updatePeriods();
      if (periods.includes(event.target)) orderHint.textContent = t('已手动调整，请核对方向：本期减基期。');
      if (event.target === period || periods.includes(event.target)) {
        sameCoverage.checked = false;
        sameDefinition.checked = false;
        sameBasis.checked = false;
      }
      if (event.target === metric) updateUnit();
      if ([metric, unit, batch].includes(event.target)) {
        sameDefinition.checked = false;
        sameCoverage.checked = false;
        sameBasis.checked = false;
      }
      if (event.target === group) sameCoverage.checked = false;
      if (event.target === numerator || event.target === denominator) sameBasis.checked = false;
      updateSummary();
    });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (!live(state) || state.id !== id) return;
      const myRevision = ++revision;
      const current = () => live(state) && state.id === id && myRevision === revision;
      output.replaceChildren();
      for (const [control, error] of [
        [period, 'REVIEW_COLUMNS'], [metric, 'REVIEW_COLUMNS'], [periods[0], 'REVIEW_PERIOD'],
        [periods[1], 'REVIEW_PERIOD'], [unit, 'REVIEW_UNIT'], [sameDefinition, 'REVIEW_DEFINITION'], [sameCoverage, 'REVIEW_COVERAGE'],
      ]) {
        if (control.type === 'checkbox' ? !control.checked : !control.value) {
          setNotice(state, statusText(error)); control.focus(); return;
        }
      }
      const spec = {
        period: Number(period.value), metric: Number(metric.value), before: periods[0].value, after: periods[1].value,
        unit: unit.value, sameDefinition: true, sameCoverage: true,
      };
      for (const [key, control] of Object.entries({ group, batch, numerator, denominator })) {
        if (control.value !== '') spec[key] = Number(control.value);
      }
      if (numerator.value !== '' && denominator.value !== '') spec.sameBasis = sameBasis.checked;
      submit.disabled = true;
      setNotice(state, t('正在比较两期…'));
      if (!(await verify(state, id)) || !current()) return;
      const response = await call({ op: 'compare', id, spec });
      if (!current()) return;
      if (response?.ok !== true) {
        if (hardFailure(response?.errorCode)) return lapse(state, response.errorCode);
        submit.disabled = false;
        setNotice(state, statusText(response?.errorCode));
        if (response?.errorCode === 'REVIEW_BATCH_IDENTITY' || response?.errorCode === 'REVIEW_BATCH_AMBIGUOUS') { details.open = true; batch.focus(); }
        return;
      }
      if (!(await verify(state, id)) || !current()) return;
      if (!displayableResult(state.sheet, spec, response.data)) return lapse(state, 'REVIEW_READ_FAILED');
      submit.disabled = false;
      renderResult(output, state, id, spec, response.data, current);
      if (current()) setNotice(state, t('比较完成。可查看依据或换表重算。'));
    });
  }

  // Validate the display envelope and any returned locators, not a second
  // implementation of the comparison. The main process still owns all math.
  function displayableResult(sheet, spec, result) {
    if (!result || result.methodVersion !== 1 || ![result.before, result.after, result.delta].every(Number.isFinite) ||
        result.delta !== result.after - result.before ||
        ![result.beforeN, result.afterN, result.beforeRows, result.afterRows].every(n => Number.isSafeInteger(n) && n > 0) ||
        result.beforeN > result.beforeRows || result.afterN > result.afterRows ||
        result.beforeRows + result.afterRows > sheet.rows.length - 1 ||
        ![result.totalBefore, result.totalAfter, result.fixedMixAfter].every(n => n == null || Number.isFinite(n)) ||
        ![result.groups, result.sources, result.excluded, result.warnings].every(Array.isArray)) return false;
    const issues = result.ratioIssues ?? [];
    if (!Array.isArray(issues) || issues.length > 2) return false;
    const problemPeriods = new Set();
    for (const issue of issues) {
      if (!issue || spec.sameBasis !== true || !Number.isInteger(issue.column) ||
          (issue.column !== spec.numerator && issue.column !== spec.denominator) ||
          !['MISSING','FORMAT','NUMBER','POSITIVE'].includes(issue.reason)) return false;
      const index = sheet.rowNumbers.indexOf(issue.row);
      if (index < 1) return false;
      const period = valueLabel(sheet.rows[index][spec.period]);
      if ((period !== spec.before && period !== spec.after) || problemPeriods.has(period) ||
          (period === spec.before ? result.totalBefore : result.totalAfter) !== null) return false;
      problemPeriods.add(period);
    }
    const rows = new Set(sheet.rowNumbers.slice(1));
    const column = columnName(sheet.review.firstColumn + spec.metric);
    const seen = new Set();
    for (const item of result.sources) {
      if (!item || !Number.isFinite(item.value) || (item.period !== spec.before && item.period !== spec.after) ||
          typeof item.address !== 'string') return false;
      const row = Number(item.address.slice(column.length));
      if (item.address !== column + row || !rows.has(row) || seen.has(row)) return false;
      seen.add(row);
    }
    for (const item of result.excluded) {
      if (!item || !rows.has(item.row) || seen.has(item.row) ||
          !['PERIOD_NOT_SELECTED', 'PERIOD_MISSING', 'METRIC_MISSING'].includes(item.reason)) return false;
      seen.add(item.row);
    }
    return result.groups.every(g => g && typeof g.name === 'string' &&
      [g.before, g.after].every(n => n === null || Number.isFinite(n)) &&
      [g.beforeN, g.afterN].every(n => Number.isSafeInteger(n) && n >= 0));
  }

  function grid(headers, rows) {
    const wrap = node('div', null, 'table-container');
    const table = node('table', null, 'data-table');
    const head = node('thead');
    const trHead = node('tr');
    for (const label of headers) {
      const th = node('th', label);
      th.scope = 'col';
      trHead.append(th);
    }
    head.append(trHead);
    const body = node('tbody');
    for (const cells of rows) {
      const row = node('tr');
      for (const cell of cells) {
        const td = node('td');
        if (cell instanceof HTMLElement) td.append(cell);
        else td.textContent = cell;
        row.append(td);
      }
      body.append(row);
    }
    table.append(head, body);
    wrap.append(table);
    return wrap;
  }

  function renderResult(out, state, id, spec, result, current) {
    const unit = spec.unit === 'percent';
    const format = new Intl.NumberFormat(document.documentElement.lang || undefined, { maximumSignificantDigits: 10 });
    const decimal = value => typeof value === 'number' ? format.format(value) : t('不计算');
    const measure = value => typeof value === 'number' && unit ? decimal(value) + '%' : decimal(value);
    const sheet = state.sheet;
    const h = node('h3', t('实际差异') + '：' + measure(result.before) + ' → ' + measure(result.after));
    h.tabIndex = -1;
    out.append(h);
    if (state.sameInput || state.sameReviewData) out.append(node('p', t('同表重算，数据未更新。')));
    out.append(node('p', t('本期减基期') + '：' + decimal(result.delta) + (unit ? ' ' + t('个百分点') : '')));
    out.append(grid([t('比较值'), spec.before, spec.after], [
      [spec.batch === undefined ? t('按行平均') : t('按批平均'), measure(result.before), measure(result.after)],
      [t('均值计入数量'), decimal(result.beforeN), decimal(result.afterN)],
      [t('所选时期明细总行数'), decimal(result.beforeRows), decimal(result.afterRows)],
      [t('综合比率'), measure(result.totalBefore), measure(result.totalAfter)],
      ...(result.totalBefore != null || result.totalAfter != null ? [
        [t('综合比率计入行数'), decimal(result.totalBeforeN), decimal(result.totalAfterN)],
      ] : []),
    ]));
    if (spec.group !== undefined && !result.warnings.includes('REVIEW_GROUP_FORMAT')) {
      out.append(node('h4', t('分组对照')));
      // Compare directions only for complete common support and visibly distinct means.
      if (Number.isFinite(result.fixedMixAfter) && result.groups.length >= 2 &&
          measure(result.before) !== measure(result.after) &&
          result.groups.every(g => Number.isFinite(g.before) && Number.isFinite(g.after) &&
            measure(g.before) !== measure(g.after))) {
        const sign = Math.sign(result.delta);
        const directions = result.groups.map(g => Math.sign(g.after - g.before));
        if (directions.every(n => n === -sign)) {
          out.append(node('p', t('各组均值与总体均值的变化方向相反，请对照两期构成。')));
        } else if (directions.every(n => n === sign)) {
          out.append(node('p', t('各组均值与总体均值的变化方向相同。')));
        } else {
          out.append(node('p', t('各组均值的变化方向不一致。')));
        }
      }
      out.append(grid([t('分组'), spec.before, t('基期数量'), spec.after, t('本期数量')],
        result.groups.map(g => [g.name, measure(g.before), decimal(g.beforeN), measure(g.after), decimal(g.afterN)])));
      out.append(node('p', t('按基期构成重算本期（对照值）') + '：' + measure(result.fixedMixAfter)));
    }
    out.append(node('p', t('差异仅用于核对，不证明工艺改善、退步或因果。')));
    if (result.warnings.length) {
      const list = node('ul');
      result.warnings.forEach(code => list.append(node('li', warningText(code))));
      out.append(list);
    }

    const method = node('details');
    method.id = 'gw-workbook-method';
    method.append(node('summary', t('核对方法与计量依据') + ' · ' + sheet.name +
      (result.methodVersion === 1 ? ' · v1' : '')));
    method.append(node('p', t('均值按有效指标等权计算；总行数按所选时期统计，含缺指标的行。')));
    if (result.fixedMixAfter != null) {
      method.append(node('p', t('构成对照：各组本期均值分别乘以该组基期有效数量占比，再相加。')));
    }
    if (result.totalBeforeBasis || result.totalAfterBasis) {
      const colLabel = index => columnName(sheet.review.firstColumn + index) + ' · ' + valueLabel(sheet.rows[0][index]);
      method.append(node('p', t('综合比率：分子合计除以分母合计，不是逐行比率的平均。')));
      method.append(grid([t('计量依据'), spec.before, spec.after], [
        [t('分子合计') + ' · ' + colLabel(spec.numerator), decimal(result.totalBeforeBasis?.numeratorSum), decimal(result.totalAfterBasis?.numeratorSum)],
        [t('分母合计') + ' · ' + colLabel(spec.denominator), decimal(result.totalBeforeBasis?.denominatorSum), decimal(result.totalAfterBasis?.denominatorSum)],
      ]));
    }
    out.append(method);
    const rawRows = new Map(sheet.rowNumbers.map((row, i) => [row, sheet.rows[i]]));
    const percent = new Set(sheet.review.percentCells);
    const trace = node('section');
    trace.id = 'gw-workbook-trace';
    const raw = node('div');
    const traceTitle = node('h4', t('查看原格与计入范围'));
    const prevList = node('div');
    const paging = node('div');
    const evidence = [...result.sources.map(item => {
      const row = Number(item.address.match(/\d+$/)?.[0]);
      return { row, address: item.address, period: item.period, detail: measure(item.value) };
    }), ...result.excluded.map(item => {
      const row = rawRows.get(item.row);
      const period = row ? valueLabel(row[spec.period]) : '';
      const counted = item.reason === 'METRIC_MISSING' &&
        ((period === spec.before && result.totalBefore != null) || (period === spec.after && result.totalAfter != null));
      return { row: item.row, address: columnName(sheet.review.firstColumn + spec.metric) + item.row, period,
        detail: counted ? t('缺指标，未计入均值；分子和分母已计入综合比率') : excludedText(item.reason) };
    })];
    const showRow = async item => {
      if (!current()) return;
      raw.replaceChildren();
      const prior = ++rowSequence;
      if (!(await verify(state, id)) || !current() || prior !== rowSequence) return;
      const values = rawRows.get(item.row);
      if (!values) return;
      const rawTitle = node('h5', t('原行') + ' · ' + sheet.name + ' · ' + item.row);
      rawTitle.tabIndex = -1;
      raw.replaceChildren(rawTitle, originalRow(sheet, item.row, values, percent, decimal));
      rawTitle.focus();
    };
    for (const issue of result.ratioIssues || []) {
      const period = valueLabel(rawRows.get(issue.row)[spec.period]);
      const cell = columnName(sheet.review.firstColumn + issue.column) + issue.row;
      const reason = issue.reason === 'MISSING' ? t('空白')
        : issue.reason === 'FORMAT' ? t('分子和分母不能用百分数格式')
        : issue.reason === 'NUMBER' ? t('需要数值单元格') : t('分母必须大于零');
      const locate = button(t('查看首个问题原格') + ' · ' + period + ' · ' + cell + ' · ' + reason,
        () => showRow(issue));
      locate.dataset.workbookRatioIssue = cell;
      out.append(locate);
    }
    let page = 0;
    let rowSequence = 0;
    const n = 12;
    const previous = button(t('上一页'), () => showPage(page - 1, previous));
    const next = button(t('下一页'), () => showPage(page + 1, next));
    const count = node('span');
    count.setAttribute('role', 'status');
    const move = (i, focus) => {
      page = i;
      const rows = evidence.slice(page * n, (page + 1) * n);
      prevList.replaceChildren(grid([t('原行'), t('原格'), t('时期'), t('数值或排除原因'), t('操作')],
        rows.map(item => {
          const view = button(t('查看原行') + ' ' + item.row, () => showRow(item));
          view.dataset.workbookSourceRow = String(item.row);
          return [String(item.row), item.address, item.period, item.detail, view];
        })));
      previous.disabled = page === 0;
      next.disabled = (page + 1) * n >= evidence.length;
      count.textContent = (page + 1) + ' / ' + Math.max(1, Math.ceil(evidence.length / n));
      if (focus?.disabled) (previous.disabled ? next : previous).focus();
    };
    async function showPage(i, focus) {
      if (!current() || i < 0 || i * n >= evidence.length) return;
      const prior = ++rowSequence;
      raw.replaceChildren();
      if (!(await verify(state, id)) || !current() || prior !== rowSequence) return;
      move(i, focus);
    }
    trace.append(traceTitle, prevList, paging, raw);
    paging.append(previous, count, next);
    move(0);
    out.append(trace);
    h.focus();
  }

  function dispose() {
    if (!active) return;
    const state = active;
    active = null;
    state.version++;
    state.observer?.disconnect();
    drop(state);
    state.root.replaceChildren();
    void call({ op: 'close' });
  }
  function render(root) {
    if (active) dispose();
    const state = { root, version: 0, id: null, verifying: null, timer: null, sheet: null,
      gateway: root.closest('#page-data-gateway'), overlay: document.getElementById('authOverlay') };
    active = state;
    const card = node('section', null, 'gw-card');
    const actionBar = node('div', null, 'gw-toolbar');
    state.notice = node('p');
    state.notice.setAttribute('role', 'status');
    state.notice.setAttribute('aria-live', 'polite');
    state.open = button(t('打开或更换 Excel'), () => open(state), 'btn btn-primary');
    state.retry = button(t('重新核实权限'), () => loadStatus(state));
    state.clear = button(t('关闭并清除工作簿'), async () => {
      const version = ++state.version;
      drop(state);
      state.open.disabled = true;
      setNotice(state, t('正在关闭工作簿…'));
      await call({ op: 'close' });
      if (live(state) && version === state.version) {
        await loadStatus(state);
        if (live(state) && !state.open.disabled) state.open.focus();
      }
    });
    state.open.id = 'gw-workbook-open';
    state.retry.id = 'gw-workbook-retry';
    state.clear.id = 'gw-workbook-close';
    state.notice.id = 'gw-workbook-status';
    state.clear.hidden = true;
    state.body = node('div');
    actionBar.append(state.open, state.retry, state.clear);
    card.append(node('h2', t('工作簿核对')), node('p', t('仅限获准的本机 Excel：只读、不保存、不发送。')), actionBar, state.notice, state.body);
    root.replaceChildren(card);
    if (!eligible(state)) { dispose(); return; }
    state.observer = new MutationObserver(() => {
      if (active === state && !eligible(state)) dispose();
    });
    // 兼顾路由样式、登录遮罩、页签重渲染移除挂载点；销毁即停止观察。
    if (state.gateway) state.observer.observe(state.gateway, { attributes: true, attributeFilter: ['class'] });
    if (state.overlay) state.observer.observe(state.overlay, {
      attributes: true, attributeFilter: ['style', 'class', 'hidden'],
    });
    state.observer.observe(document.body, { childList: true, subtree: true });
    void loadStatus(state);
  }
  window.GwWorkbookReview = { render, dispose };
})();
