/* This script must parse even when the application modules cannot. */
(function () {
  'use strict';
  var script = document.getElementById('bmfmStartup');
  var stage = document.getElementById('startupStage');
  var actions = document.getElementById('startupActions');
  var details = document.getElementById('startupDetails');
  var copy = document.getElementById('startupCopy');
  var params = window.location.search;
  var compat = /(?:^|[?&])compat=1(?:&|$)/.test(params);
  var android = /(?:^|[?&])host=android(?:&|$)/.test(params);
  var start = Date.now();
  var ready = false;
  var failed = false;
  var phase = 'html';
  var errorCode = '';
  var timing = { html: 0 };
  var timer;
  var bridgeTimer;

  function mark(name, label) {
    if (ready || failed) return;
    phase = name;
    timing[name] = Date.now() - start;
    stage.textContent = label;
  }

  function navigate(useCompat) {
    var query = android ? 'host=android' : '';
    if (useCompat) query += (query ? '&' : '') + 'compat=1';
    window.location.replace(window.location.pathname + (query ? '?' + query : '') + window.location.hash);
  }

  function fail(code, autoRetry) {
    if (ready || failed) return;
    failed = true;
    errorCode = code;
    clearTimeout(timer);
    clearTimeout(bridgeTimer);
    if (autoRetry && android && !compat) {
      navigate(true);
      return;
    }
    document.getElementById('startupTitle').textContent = 'BM Free Music 未能启动';
    stage.textContent += '（' + code + '）';
    actions.hidden = false;
  }

  document.getElementById('startupRetry').onclick = function () { navigate(compat); };
  document.getElementById('startupCompat').onclick = function () { navigate(true); };
  document.getElementById('startupReport').onclick = function () {
    var platform = {};
    try { platform = JSON.parse(window.BMFMAndroid.bootDiagnostics()); } catch (e) {}
    details.value = JSON.stringify({
      version: String(platform.version || '3.0.0'),
      android: /^[0-9]+$/.test(platform.android) ? platform.android : undefined,
      webView: /^[0-9.]+$/.test(platform.webView) ? platform.webView : undefined,
      stage: phase,
      elapsedMs: Date.now() - start,
      timings: timing,
      code: errorCode,
    }, null, 2);
    details.hidden = false;
    copy.hidden = false;
    details.focus();
  };
  copy.onclick = function () {
    details.select();
    try {
      if (document.execCommand('copy')) copy.textContent = '已复制';
    } catch (e) {}
  };
  window.bmfmStartup = {
    mark: mark,
    fail: fail,
    timings: function () { return JSON.parse(JSON.stringify(timing)); },
    ready: function () {
      if (failed || ready) return;
      mark('interactive', '界面可操作');
      ready = true;
      clearTimeout(timer);
      document.getElementById('startupPanel').hidden = true;
    },
  };

  function onError(event) {
    if (event.target === window) fail('SCRIPT_ERROR', true);
  }
  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', function () { fail('PROMISE_REJECTED', true); });
  timer = setTimeout(function () { fail('STARTUP_TIMEOUT', false); }, 8000);

  function startEntry() {
    if (failed) return;
    if (android && !window.BMFMAndroid) {
      mark('bridge-wait', '等待 Android 桥接');
      bridgeTimer = setTimeout(startEntry, 50);
      return;
    }
    if (android) {
      mark('local-service', '本地服务已就绪');
      mark('bridge', 'Android 桥接已连接');
    }
    var entry = document.createElement('script');
    if (!compat && (!('noModule' in entry) || !window.fetch || !window.Promise)) {
      fail('MODULE_UNAVAILABLE', true);
      return;
    }
    mark('module', compat ? '载入兼容程序' : '载入应用模块');
    if (!compat) entry.type = 'module';
    entry.src = compat ? './compat.js' : script.getAttribute('data-entry');
    entry.onerror = function () { fail('ENTRY_UNAVAILABLE', true); };
    document.head.appendChild(entry);
  }
  startEntry();
}());
