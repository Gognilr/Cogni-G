'use strict';

const EXISTING_FIT_THRESHOLD = 0.85;
const ZOOM_CAP_THRESHOLD = 1.49;
const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_POLL_MS = 50;

async function inspectPgFullscreenInPage(options) {
  const read = () => {
    const body = document.getElementById('pgMainBody');
    const detail = document.getElementById('pgDetailPanel');
    if (!body) return null;
    const bodyRect = body.getBoundingClientRect();
    const viewport = document.querySelector('#pgCanvas .x6-graph-svg-viewport');
    const canvas = document.getElementById('pgCanvas');
    const viewportRect = viewport && viewport.getBoundingClientRect();
    const canvasRect = canvas && canvas.getBoundingClientRect();
    const fit = viewportRect && canvasRect && canvasRect.width && canvasRect.height
      ? Math.max(viewportRect.width / canvasRect.width, viewportRect.height / canvasRect.height)
      : 0;
    const zoom = window._pgGraph && window._pgGraph.zoom ? window._pgGraph.zoom() : null;
    const wrap = document.getElementById('pgCanvasWrap');
    return {
      top: bodyRect.top,
      height: bodyRect.height,
      winH: window.innerHeight,
      detailH: detail ? detail.getBoundingClientRect().height : 0,
      on: body.classList.contains('pg-body-fullscreen'),
      fit,
      zoom,
      visible: document.visibilityState === 'visible',
      focused: document.hasFocus(),
      innerW: window.innerWidth,
      innerH: window.innerHeight,
      wrapW: wrap ? wrap.clientWidth : 0,
      wrapH: wrap ? wrap.clientHeight : 0,
    };
  };
  if (options.mode === 'measure') return read();
  const maxWait = options.timeoutMs;
  const interval = options.pollMs;
  return (async () => {
    const started = performance.now();
    let state = null;
    let consecutive = 0;
    let nextSampleAt = -Infinity;
    const samples = [];
    const fitThreshold = options.fitThreshold;
    const zoomThreshold = options.zoomThreshold;
    const qualifies = value => !!value && (value.fit >= fitThreshold || (value.zoom != null && value.zoom >= zoomThreshold));
    while (performance.now() - started <= maxWait) {
      state = read();
      const elapsedMs = Math.round(performance.now() - started);
      if (elapsedMs >= nextSampleAt || qualifies(state)) {
        samples.push({ delayMs: elapsedMs, fit: state ? state.fit : 0, zoom: state ? state.zoom : null });
        nextSampleAt = elapsedMs + 250;
      }
      consecutive = qualifies(state) ? consecutive + 1 : 0;
      if (consecutive >= 2) {
        return { ready: true, state, elapsedMs, samples, timeoutMs: maxWait };
      }
      await new Promise(resolve => setTimeout(resolve, interval));
    }
    state = read();
    samples.push({ delayMs: Math.round(performance.now() - started), fit: state ? state.fit : 0, zoom: state ? state.zoom : null });
    return { ready: false, state, elapsedMs: Math.round(performance.now() - started), samples, timeoutMs: maxWait };
  })();
}

async function measurePgFullscreen(win) {
  return win.evaluate(inspectPgFullscreenInPage, { mode: 'measure' });
}

async function waitForPgFullscreenRefit(win, options = {}) {
  const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : DEFAULT_TIMEOUT_MS;
  const pollMs = Number.isFinite(options.pollMs) ? options.pollMs : DEFAULT_POLL_MS;
  return win.evaluate(inspectPgFullscreenInPage, {
    mode: 'wait', timeoutMs, pollMs,
    fitThreshold: EXISTING_FIT_THRESHOLD,
    zoomThreshold: ZOOM_CAP_THRESHOLD,
  });
}

module.exports = {
  EXISTING_FIT_THRESHOLD,
  ZOOM_CAP_THRESHOLD,
  DEFAULT_TIMEOUT_MS,
  measurePgFullscreen,
  waitForPgFullscreenRefit,
};
