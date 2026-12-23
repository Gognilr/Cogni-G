/**
 * Batch 1（P0）：任务最小闭环同页 4 步工作台外挂面板。
 * 暴露：window.TaskMiniLoopPanel = { mount(containerEl, opts), openForTask(taskId), dispose() }
 * 预留挂载槽：#taskMiniLoopEvidenceSlot（供 Batch 2 工程师佐证卡无侵入挂载）。
 */
(function () {
  'use strict';

  function _t(key) {
    return (typeof window.t === 'function') ? window.t(key) : key;
  }

  function _esc(val) {
    if (typeof window.escapeHtml === 'function') return window.escapeHtml(String(val == null ? '' : val));
    return String(val == null ? '' : val)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  var _state = {
    container: null,
    opts: {},
    tasks: [],
    selectedTaskId: null,
    report: null,
    expandedChapters: { 1: true, 2: true, 3: true, 4: false, 5: true, 6: false },
    quickTitle: '',
    quickProcess: '',
    quickObjective: '',
    noteText: '',
    busy: false,
    error: '',
    notice: '',
    lang: 'zh',
  };

  function _statusColor(status) {
    if (status === 'ok') return 'var(--success, #16a34a)';
    if (status === 'warning') return 'var(--warning, #d97706)';
    if (status === 'blocked') return 'var(--danger, #dc2626)';
    return 'var(--text-secondary)';
  }

  function _statusLabel(status) {
    if (status === 'ok') return _t('正常');
    if (status === 'warning') return _t('关注');
    if (status === 'missing') return _t('缺失');
    if (status === 'blocked') return _t('阻塞');
    return status || '—';
  }

  async function _loadTasks() {
    try {
      var res = await window.api.task.list({ limit: 15, offset: 0 });
      var list = res && res.tasks ? res.tasks : (Array.isArray(res) ? res : []);
      _state.tasks = list;
      if (!_state.selectedTaskId && list.length > 0) {
        _state.selectedTaskId = list[0].id;
      }
    } catch {
      _state.tasks = [];
    }
  }

  async function _generateReport() {
    if (!_state.selectedTaskId) {
      _state.error = _t('请先选择或创建一个任务');
      return _render();
    }
    _state.busy = true;
    _state.error = '';
    _state.notice = '';
    _render();
    try {
      var res = await window.api.task.generateLocalEngineReport(_state.selectedTaskId, _state.lang);
      if (!res || !res.ok || !res.data) {
        _state.error = (res && res.errorMsg) || _t('本地报告生成失败');
      } else {
        _state.report = res.data;
        _state.notice = _t('离线本地 6 章报告已生成（未调用大模型）');
      }
    } catch (e) {
      _state.error = (e && e.message) || _t('本地报告生成失败');
    } finally {
      _state.busy = false;
      _render();
    }
  }

  async function _quickCreateTask() {
    var title = String(_state.quickTitle || '').trim();
    if (!title) {
      _state.error = _t('请输入任务标题');
      return _render();
    }
    _state.busy = true;
    _state.error = '';
    _render();
    try {
      var payload = {
        task_name: title,
        process_code: String(_state.quickProcess || '').trim() || undefined,
        objective: String(_state.quickObjective || '').trim() || undefined,
        task_type: 'optimization',
      };
      var res = await window.api.task.create(payload);
      var newId = res && (res.id || (res.data && res.data.id));
      if (!newId) {
        _state.error = (res && (res.errorMsg || res.error)) || _t('创建任务失败');
      } else {
        _state.selectedTaskId = Number(newId);
        _state.quickTitle = '';
        _state.quickObjective = '';
        _state.report = null;
        await _loadTasks();
        _state.notice = _t('任务已创建，可直接生成离线本地报告');
      }
    } catch (e) {
      _state.error = (e && e.message) || _t('创建任务失败');
    } finally {
      _state.busy = false;
      _render();
    }
  }

  async function _saveNote() {
    var notes = String(_state.noteText || '').trim();
    if (!_state.selectedTaskId) {
      _state.error = _t('请先选择目标任务');
      return _render();
    }
    if (!notes) {
      _state.error = _t('请输入现场核对备注');
      return _render();
    }
    _state.busy = true;
    _state.error = '';
    _render();
    try {
      var res = await window.api.task.saveLocalNotes(_state.selectedTaskId, notes, 'other');
      if (!res || !res.ok) {
        _state.error = (res && res.errorMsg) || _t('保存备注失败');
      } else {
        _state.noteText = '';
        _state.notice = _t('现场核对备注已留痕保存');
      }
    } catch (e) {
      _state.error = (e && e.message) || _t('保存备注失败');
    } finally {
      _state.busy = false;
      _render();
    }
  }

  function _renderChapters() {
    var r = _state.report;
    if (!r) {
      return '<div style="padding:14px;border:1px dashed var(--border);border-radius:8px;font-size:12px;color:var(--text-secondary)">' +
        _esc(_t('点击“生成本地报告”即可在不联网、不调用大模型的情况下生成 6 章核查报告。')) +
      '</div>';
    }
    var chaptersHtml = (r.chapters || []).map(function (ch) {
      var open = Boolean(_state.expandedChapters[ch.index]);
      var metricsHtml = (ch.metrics && ch.metrics.length)
        ? '<div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:8px">' +
          ch.metrics.map(function (m) {
            return '<div style="padding:4px 10px;border:1px solid var(--border);border-radius:8px;font-size:11px">' +
              '<span style="color:var(--text-secondary)">' + _esc(m.label) + '：</span>' +
              '<strong style="color:' + _statusColor(m.status || 'ok') + '">' + _esc(m.value) + '</strong>' +
            '</div>';
          }).join('') +
          '</div>'
        : '';
      var bulletsHtml = (ch.bullets && ch.bullets.length)
        ? '<ul style="margin:8px 0 0 18px;padding:0;font-size:12px;color:var(--text-primary);line-height:1.6">' +
          ch.bullets.map(function (b) { return '<li>' + _esc(b) + '</li>'; }).join('') +
          '</ul>'
        : '';
      return (
        '<div style="border:1px solid var(--border);border-radius:8px;margin-bottom:8px;overflow:hidden;background:var(--bg-card)">' +
          '<button type="button" data-tml-ch="' + ch.index + '" style="width:100%;display:flex;align-items:center;justify-content:space-between;padding:8px 12px;background:transparent;border:none;cursor:pointer;color:var(--text-primary);text-align:left">' +
            '<span style="font-size:13px;font-weight:600">' + ch.index + '. ' + _esc(ch.title) + '</span>' +
            '<span style="font-size:11px;font-weight:600;color:' + _statusColor(ch.status) + '">' + _esc(_statusLabel(ch.status)) + (open ? ' ▲' : ' ▼') + '</span>' +
          '</button>' +
          (open
            ? '<div style="padding:0 12px 10px;border-top:1px solid var(--border)">' +
                '<div style="margin-top:8px;font-size:12px;color:var(--text-secondary)">' + _esc(ch.summary) + '</div>' +
                metricsHtml +
                bulletsHtml +
              '</div>'
            : '') +
        '</div>'
      );
    }).join('');

    return (
      '<div>' +
        '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px">' +
          '<span style="font-size:11px;padding:2px 8px;border-radius:999px;border:1px solid var(--accent);color:var(--accent)">' + _esc(_t('离线本地确定性引擎 · 未调用大模型')) + '</span>' +
          '<span style="font-size:12px;font-weight:600;color:' + _statusColor(r.overallStatus) + '">' + _esc(r.headline) + '</span>' +
        '</div>' +
        chaptersHtml +
        '<div style="font-size:11px;color:var(--text-secondary);margin-top:4px">' + _esc(r.disclaimer) + '</div>' +
      '</div>'
    );
  }

  function _render() {
    var el = _state.container;
    if (!el) return;

    var stepItems = [
      { idx: 1, label: _t('选工况 / 建任务'), done: Boolean(_state.selectedTaskId) },
      { idx: 2, label: _t('快速填数据'), done: Boolean(_state.selectedTaskId) },
      { idx: 3, label: _t('本地引擎出报告'), done: Boolean(_state.report) },
      { idx: 4, label: _t('现场核对闭环'), done: false },
    ];
    var stepsHtml = '<div style="display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-bottom:12px">' +
      stepItems.map(function (s) {
        return '<div style="padding:6px 10px;border-radius:8px;border:1px solid ' + (s.done ? 'var(--accent)' : 'var(--border)') + ';font-size:12px;display:flex;align-items:center;gap:6px">' +
          '<strong style="color:' + (s.done ? 'var(--accent)' : 'var(--text-secondary)') + '">' + s.idx + '</strong>' +
          '<span>' + _esc(s.label) + '</span>' +
        '</div>';
      }).join('') +
      '</div>';

    var optionsHtml = _state.tasks.map(function (t) {
      var label = '#' + t.id + ' ' + (t.task_name || t.task_code || '—');
      return '<option value="' + t.id + '"' + (Number(t.id) === Number(_state.selectedTaskId) ? ' selected' : '') + '>' + _esc(label) + '</option>';
    }).join('');

    var statusBar = '';
    if (_state.error) {
      statusBar = '<div style="margin-bottom:10px;padding:7px 10px;border-radius:8px;border:1px solid var(--danger,#dc2626);color:var(--danger,#dc2626);font-size:12px">' + _esc(_state.error) + '</div>';
    } else if (_state.notice) {
      statusBar = '<div style="margin-bottom:10px;padding:7px 10px;border-radius:8px;border:1px solid var(--accent);color:var(--accent);font-size:12px">' + _esc(_state.notice) + '</div>';
    }

    el.innerHTML =
      '<div class="gw-card" style="padding:14px;border:1px solid var(--border);border-radius:10px;margin:10px 14px 12px">' +
        '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px">' +
          '<div>' +
            '<strong style="font-size:14px">' + _esc(_t('任务最小闭环工作台')) + '</strong>' +
            '<span style="font-size:12px;color:var(--text-secondary);margin-left:8px">' + _esc(_t('同页完成建任务、跳喂数、无大模型报告与备注留痕')) + '</span>' +
          '</div>' +
          (_state.opts && _state.opts.onClose
            ? '<button type="button" class="gw-btn-outline" style="font-size:12px;padding:3px 10px" data-tml-action="close">' + _esc(_t('收起')) + '</button>'
            : '') +
        '</div>' +
        stepsHtml +
        statusBar +
        '<div style="display:grid;grid-template-columns:minmax(0,2fr) minmax(220px,1fr);gap:12px;align-items:start">' +
          '<div style="display:flex;flex-direction:column;gap:12px">' +
            '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">' +
              '<select data-tml-task="1" style="min-width:220px;padding:5px 8px;border:1px solid var(--border);border-radius:6px;background:var(--bg-card);color:var(--text-primary);font-size:12px">' +
                '<option value="">' + _esc(_t('请选择任务…')) + '</option>' + optionsHtml +
              '</select>' +
              '<button type="button" class="gw-btn-outline" data-tml-action="go-drop">' + _esc(_t('去一拖即喂')) + '</button>' +
              '<button type="button" class="gw-btn primary" data-tml-action="gen-report"' + (_state.busy ? ' disabled' : '') + '>' + _esc(_state.busy ? _t('生成中…') : _t('生成本地报告（离线·无大模型）')) + '</button>' +
            '</div>' +
            _renderChapters() +
            '<div style="display:flex;gap:8px;align-items:flex-start">' +
              '<textarea data-tml-note="1" rows="2" placeholder="' + _esc(_t('记录现场核对结果或执行备注…')) + '" style="flex:1;padding:6px 8px;border:1px solid var(--border);border-radius:6px;background:var(--bg-card);color:var(--text-primary);font-size:12px">' + _esc(_state.noteText) + '</textarea>' +
              '<button type="button" class="gw-btn-outline" data-tml-action="save-note"' + (_state.busy ? ' disabled' : '') + '>' + _esc(_t('保存备注')) + '</button>' +
            '</div>' +
          '</div>' +
          '<div style="display:flex;flex-direction:column;gap:10px">' +
            '<div style="border:1px solid var(--border);border-radius:8px;padding:10px;background:var(--bg-card)">' +
              '<div style="font-size:12px;font-weight:600;margin-bottom:8px">' + _esc(_t('快速建任务')) + '</div>' +
              '<input type="text" data-tml-qtitle="1" value="' + _esc(_state.quickTitle) + '" placeholder="' + _esc(_t('任务标题（必填）')) + '" style="width:100%;box-sizing:border-box;padding:5px 8px;margin-bottom:6px;border:1px solid var(--border);border-radius:6px;background:transparent;color:var(--text-primary);font-size:12px" />' +
              '<input type="text" data-tml-qproc="1" value="' + _esc(_state.quickProcess) + '" placeholder="' + _esc(_t('工艺编码（可选）')) + '" style="width:100%;box-sizing:border-box;padding:5px 8px;margin-bottom:6px;border:1px solid var(--border);border-radius:6px;background:transparent;color:var(--text-primary);font-size:12px" />' +
              '<input type="text" data-tml-qobj="1" value="' + _esc(_state.quickObjective) + '" placeholder="' + _esc(_t('分析目标（可选）')) + '" style="width:100%;box-sizing:border-box;padding:5px 8px;margin-bottom:8px;border:1px solid var(--border);border-radius:6px;background:transparent;color:var(--text-primary);font-size:12px" />' +
              '<button type="button" class="gw-btn-outline" style="width:100%" data-tml-action="quick-create"' + (_state.busy ? ' disabled' : '') + '>' + _esc(_t('创建并选中')) + '</button>' +
            '</div>' +
            '<div id="taskMiniLoopEvidenceSlot"></div>' +
          '</div>' +
        '</div>' +
      '</div>';

    _bindEvents(el);
    _mountEngineerEvidenceCard();
  }

  function _isOperatorRole() {
    var u = window.currentUserInfo || window.__currentUser;
    return Boolean(u && String(u.role || '').toLowerCase() === 'operator');
  }

  async function _mountEngineerEvidenceCard() {
    var slot = document.getElementById('taskMiniLoopEvidenceSlot');
    if (!slot) return;
    if (_isOperatorRole()) {
      slot.innerHTML = '';
      return;
    }
    if (!window.api || !window.api.ml || typeof window.api.ml.exploratoryOverview !== 'function') return;
    try {
      var res = await window.api.ml.exploratoryOverview(_state.quickProcess || undefined);
      if (!res || !res.ok || !res.data) return;
      var ov = res.data;
      var top = (ov.shapRanking || []).slice(0, 3);
      var doneSteps = (ov.promotionLadder || []).filter(function (s) { return s.status === 'done'; }).length;
      slot.innerHTML =
        '<div style="border:1px solid var(--border);border-radius:8px;padding:10px;background:var(--bg-card)">' +
          '<div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:6px">' +
            '<strong style="font-size:12px">' + _esc(_t('工程师佐证卡')) + '</strong>' +
            '<span style="font-size:10px;padding:1px 6px;border-radius:999px;border:1px solid var(--warning,#d97706);color:var(--warning,#d97706)">EXPLORATORY</span>' +
          '</div>' +
          '<div style="font-size:11px;color:var(--text-secondary);margin-bottom:6px">' +
            _esc(_t('可用汇总样本')) + ' ' + ov.sampleCount + ' · ' + _esc(_t('上岗准备度')) + ' ' + doneSteps + '/5' +
          '</div>' +
          (top.length
            ? top.map(function (it) {
                return '<div style="font-size:11px;display:flex;justify-content:space-between;margin-bottom:2px">' +
                  '<span>' + _esc(it.feature) + '</span>' +
                  '<strong>' + Math.round((it.importance || 0) * 100) + '%</strong>' +
                '</div>';
              }).join('')
            : '<div style="font-size:11px;color:var(--text-secondary)">' + _esc(_t('暂缺探索排行样本')) + '</div>') +
          '<button type="button" class="gw-btn-outline" data-tml-action="go-insights" style="width:100%;margin-top:8px;font-size:11px">' + _esc(_t('打开数据洞察')) + '</button>' +
        '</div>';
      var goBtn = slot.querySelector('[data-tml-action="go-insights"]');
      if (goBtn) {
        goBtn.addEventListener('click', function () {
          if (typeof window.switchPage === 'function') window.switchPage('page-insights');
        });
      }
    } catch {
      slot.innerHTML = '';
    }
  }

  function _bindEvents(el) {
    var taskSel = el.querySelector('[data-tml-task]');
    if (taskSel) {
      taskSel.addEventListener('change', function () {
        _state.selectedTaskId = taskSel.value ? Number(taskSel.value) : null;
        _state.report = null;
        _render();
      });
    }
    var qt = el.querySelector('[data-tml-qtitle]');
    if (qt) qt.addEventListener('input', function () { _state.quickTitle = qt.value; });
    var qp = el.querySelector('[data-tml-qproc]');
    if (qp) qp.addEventListener('input', function () { _state.quickProcess = qp.value; });
    var qo = el.querySelector('[data-tml-qobj]');
    if (qo) qo.addEventListener('input', function () { _state.quickObjective = qo.value; });
    var nt = el.querySelector('[data-tml-note]');
    if (nt) nt.addEventListener('input', function () { _state.noteText = nt.value; });

    el.querySelectorAll('[data-tml-ch]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var idx = Number(btn.getAttribute('data-tml-ch'));
        _state.expandedChapters[idx] = !_state.expandedChapters[idx];
        _render();
      });
    });

    el.querySelectorAll('[data-tml-action]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var act = btn.getAttribute('data-tml-action');
        if (act === 'close' && _state.opts && typeof _state.opts.onClose === 'function') _state.opts.onClose();
        else if (act === 'gen-report') _generateReport();
        else if (act === 'quick-create') _quickCreateTask();
        else if (act === 'save-note') _saveNote();
        else if (act === 'go-drop') {
          if (typeof window.switchPage === 'function') {
            window.switchPage('page-data-gateway');
            setTimeout(function () {
              if (typeof window.dgToggleSmartDrop === 'function') window.dgToggleSmartDrop(true);
            }, 120);
          }
        }
      });
    });
  }

  window.TaskMiniLoopPanel = {
    mount: async function (containerEl, opts) {
      _state.container = containerEl || null;
      _state.opts = opts || {};
      await _loadTasks();
      _render();
    },
    openForTask: async function (taskId) {
      _state.selectedTaskId = Number(taskId) || null;
      _state.report = null;
      await _loadTasks();
      _render();
    },
    dispose: function () {
      _state.container = null;
      _state.opts = {};
    },
  };
})();
