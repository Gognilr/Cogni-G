/**
 * QW2·数字呈现计量学格式化工具（渲染层镜像；CLAUDE.md 永久规则 #17 / V6.0 §G1）。
 *
 * 数值上屏的有效位数由 field_dictionary.precision_abs（仪表精度/化验方法再现性）决定，
 * 不由浮点计算结果的位数决定。新代码禁止裸 toFixed(n) 冒充精度——统一走
 * window.formatQuantity(fieldCode, value, opts)。
 *
 * 小数位算法必须与主进程侧 src/services/quantity-format.ts 保持一致（改动请同步两处）：
 *   decimals = ceil(-log10(precision_abs))（下限 0）；precision_abs 缺失/非正数 → 用兜底位数。
 *
 * 渲染层是纯 Vanilla JS（无打包器，<script> 直接加载），不能 import 主进程 TS 模块，
 * 故独立维护一份字段字典缓存：优先由各页面已经拉取的 window.api.dict.listFields() 结果
 * 通过 primeQuantityDict() 灌入（避免重复请求）；未灌入时 formatQuantity 走懒加载
 * ensureQuantityDictLoaded()（异步，首次调用可能命中兜底位数，字典到位后自动变准）。
 */
(function () {
  'use strict';

  /** @type {Object<string, {precision_abs: number|null, unit: string|null, field_name: string|null}>|null} */
  var _dictCache = null;
  var _loadingPromise = null;
  var _dictReady = false;
  var _listeners = [];

  function _notify(reason) {
    _listeners.slice().forEach(function (listener) {
      try { listener(reason); } catch (e) { /* 单个渲染监听器失败不得阻断其他监听器 */ }
    });
    if (typeof window.CustomEvent === 'function' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new window.CustomEvent('quantity-dictionary-changed', { detail: { reason: reason } }));
    }
  }

  /** 由绝对精度（半宽 a）推算显示小数位数；precision_abs 缺失/非正数/非有限数 → null。 */
  function decimalsFromPrecisionAbs(precisionAbs) {
    if (precisionAbs == null || typeof precisionAbs !== 'number' || !isFinite(precisionAbs) || precisionAbs <= 0) {
      return null;
    }
    var raw = Math.ceil(-Math.log10(precisionAbs));
    return raw < 0 ? 0 : raw;
  }

  /** 按已知 precision_abs 格式化数值（不查缓存，纯函数）。 */
  function formatQuantityValue(value, precisionAbs, opts) {
    opts = opts || {};
    if (value == null || value === '' || !isFinite(Number(value))) {
      return opts.placeholder != null ? opts.placeholder : '--';
    }
    var num = Number(value);
    var decimals = decimalsFromPrecisionAbs(precisionAbs);
    if (decimals == null) decimals = opts.fallbackDecimals != null ? opts.fallbackDecimals : 2;
    var text = num.toFixed(decimals);
    var unc = opts.uncertainty;
    if (unc != null && isFinite(Number(unc))) {
      text += ' ± ' + Math.abs(Number(unc)).toFixed(decimals);
    }
    return text;
  }

  /** 把已拉取的 field_dictionary 行（listFields() 结果）灌入本地缓存。 */
  function primeQuantityDict(fields) {
    if (!fields || typeof fields.forEach !== 'function') return;
    if (!_dictCache) _dictCache = {};
    fields.forEach(function (f) {
      if (!f || !f.field_code) return;
      _dictCache[f.field_code] = {
        precision_abs: f.precision_abs != null ? Number(f.precision_abs) : null,
        unit: f.unit != null ? f.unit : null,
        field_name: f.field_name != null ? f.field_name : null
      };
    });
    _dictReady = true;
    _loadingPromise = null;
    _notify('primed');
  }

  /** 懒加载字典（去重并发请求）；无 window.api.dict 时静默留空（兜底位数生效）。 */
  function ensureQuantityDictLoaded() {
    if (_dictReady && _dictCache) return Promise.resolve(_dictCache);
    if (_loadingPromise) return _loadingPromise;
    var pending = Promise.resolve().then(async function () {
      if (_loadingPromise !== pending) return ensureQuantityDictLoaded();
      var available = window.api && window.api.dict && typeof window.api.dict.listFields === 'function';
      var res = null;
      try { if (available) res = await window.api.dict.listFields(); } catch (_) { /* 下次预热可重试 */ }
      if (_loadingPromise !== pending) return ensureQuantityDictLoaded();
      var fields = Array.isArray(res) ? res : (res && res.ok ? res.data : null);
      if (Array.isArray(fields)) {
        primeQuantityDict(fields);
      } else {
        // 本次展示允许兜底，但不能把一次 IPC 失败当成已取得空字典。
        _loadingPromise = null;
        _dictReady = true;
        _notify(available ? 'load-failed' : 'unavailable');
      }
      return _dictCache || {};
    });
    _loadingPromise = pending;
    return pending;
  }

  /**
   * 按 field_code 格式化数值（同步返回；字典未就位时走兜底位数并触发后台懒加载）。
   * @param {string} fieldCode
   * @param {number|string|null|undefined} value
   * @param {{uncertainty?:number|null, fallbackDecimals?:number, placeholder?:string, appendUnit?:boolean}} [opts]
   */
  function formatQuantity(fieldCode, value, opts) {
    opts = opts || {};
    if (!_dictReady) {
      ensureQuantityDictLoaded();
      if (value == null || value === '' || !isFinite(Number(value))) return opts.placeholder != null ? opts.placeholder : '--';
      return opts.loadingPlaceholder != null ? opts.loadingPlaceholder : '…';
    }
    var entry = _dictCache ? _dictCache[fieldCode] : null;
    var precisionAbs = entry ? entry.precision_abs : null;
    var text = formatQuantityValue(value, precisionAbs, opts);
    if (opts.appendUnit && entry && entry.unit) text += ' ' + entry.unit;
    return text;
  }

  function invalidateQuantityDict() {
    _dictCache = null;
    _loadingPromise = null;
    _dictReady = false;
    _notify('invalidated');
  }

  function onQuantityDictChange(listener) {
    if (typeof listener !== 'function') return function () {};
    _listeners.push(listener);
    return function () { _listeners = _listeners.filter(function (item) { return item !== listener; }); };
  }

  window.formatQuantity = formatQuantity;
  window.formatQuantityValue = formatQuantityValue;
  window.primeQuantityDict = primeQuantityDict;
  window.ensureQuantityDictLoaded = ensureQuantityDictLoaded;
  window.invalidateQuantityDict = invalidateQuantityDict;
  window.onQuantityDictChange = onQuantityDictChange;
})();
