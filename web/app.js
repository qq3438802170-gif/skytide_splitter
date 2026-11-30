/* 对话分段 Pro 预览页：通过 tideUI.call 进入插件业务逻辑，不做任何网络请求。 */
(function () {
  'use strict';

  var textArea = document.getElementById('text');
  var previewButton = document.getElementById('preview');
  var sampleButton = document.getElementById('sample');
  var counter = document.getElementById('counter');
  var errorBox = document.getElementById('error');
  var resultBox = document.getElementById('result');
  var resultHead = document.getElementById('result-head');
  var warningsBox = document.getElementById('warnings');
  var segmentsList = document.getElementById('segments');
  var summary = document.getElementById('summary');
  var modeBadge = document.getElementById('mode-badge');
  var busy = false;

  var SAMPLE = [
    '早上好呀，今天想先做哪件事？我这边有三条建议：',
    '第一，先把昨天没写完的周报补完，半小时就够。',
    '第二，把插件页的截图换成新的，顺便检查一下图标在深色模式下是否清楚。',
    '第三，如果还有时间，我们再把分段延迟调慢一点试试效果。',
    '```',
    '// 代码块会整体保留，不会被拆开',
    'const delay = 0.5 + text.length * 0.1;',
    '```',
    '你决定顺序，我跟着来。'
  ].join('\n');

  function setCounter() {
    counter.textContent = textArea.value.length + ' 字';
  }

  function showError(message) {
    errorBox.hidden = !message;
    errorBox.textContent = message || '';
  }

  function setBusy(value) {
    busy = value;
    previewButton.disabled = value;
    previewButton.textContent = value ? '正在预览…' : '预览分段';
  }

  function seconds(value) {
    var secondsValue = Math.round(value / 100) / 10;
    if (secondsValue >= 60) return (Math.round(secondsValue / 6) / 10).toFixed(1) + ' 分钟';
    return secondsValue.toFixed(1) + ' 秒';
  }

  function render(data) {
    resultBox.hidden = false;
    segmentsList.textContent = '';
    warningsBox.textContent = '';
    warningsBox.hidden = !(data.warnings && data.warnings.length);

    var totalDelay = (data.delaysMs || []).reduce(function (sum, value) { return sum + value; }, 0);
    resultHead.textContent = '共 ' + data.total + ' 段 / ' + data.chars + ' 字 · 总等待 ' +
      seconds(totalDelay) + (data.delayLimited ? ' · 已按上限压缩' : '');

    (data.warnings || []).forEach(function (warning) {
      var line = document.createElement('p');
      line.textContent = '⚠ ' + warning;
      warningsBox.appendChild(line);
    });

    (data.segments || []).forEach(function (segment) {
      var item = document.createElement('li');
      item.className = 'segment';

      var head = document.createElement('div');
      head.className = 'segment-head';

      var index = document.createElement('span');
      index.className = 'index';
      index.textContent = String(segment.index);

      var meta = document.createElement('span');
      meta.className = 'meta';
      meta.textContent = segment.chars + ' 字 · 等待 ' + seconds(segment.delayMs || 0);

      head.appendChild(index);
      head.appendChild(meta);

      var body = document.createElement('pre');
      body.textContent = segment.text;

      item.appendChild(head);
      item.appendChild(body);
      segmentsList.appendChild(item);
    });
  }

  async function loadState() {
    try {
      var state = await window.tideUI.call('state', {});
      modeBadge.textContent = state.mode;
      summary.textContent = state.summary + (state.autoIntercept === false ? ' · 自动拦截已关闭' : '');
    } catch (error) {
      modeBadge.textContent = '未知';
      summary.textContent = '当前设置读取失败，仍可预览（预览时会重新读取配置）。';
    }
  }

  async function preview() {
    if (busy) return;
    var text = textArea.value;
    if (!text.trim()) {
      showError('请先输入或粘贴一段文本。');
      textArea.focus();
      return;
    }
    showError('');
    setBusy(true);
    try {
      var data = await window.tideUI.call('preview', {text: text});
      var scrollTop = window.scrollY || window.pageYOffset || 0;
      render(data);
      // 结果插入后保持当前滚动位置，避免页面突然跳走。
      window.scrollTo(0, scrollTop);
    } catch (error) {
      showError('预览失败：' + (error && error.message ? error.message : error));
    } finally {
      setBusy(false);
    }
  }

  textArea.addEventListener('input', setCounter);
  previewButton.addEventListener('click', preview);
  sampleButton.addEventListener('click', function () {
    textArea.value = SAMPLE;
    setCounter();
  });

  setCounter();
  loadState();
})();

