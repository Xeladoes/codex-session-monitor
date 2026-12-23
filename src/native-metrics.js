/*
功能：提供可嵌入输入区工具栏的 Codex 会话指标组件，以及选中会话、快照和实时接收样本 API。
使用：import { createNativeMetrics } from './native-metrics.js'; const api = createNativeMetrics({ mount, initialThreadId });
接口：selectThread(threadId)、importSnapshot(snapshot)、pushStreamSample(sample)、clearMetrics()、getState()。
数据契约：host-bridge.js 提供 threadId、turnId、model、status、ttftMs、outputTokens、threadOutputTokens、tps、cost。
边界：组件不发现 thread、不自动切换选中项、不读取凭证。调用方必须显式传入当前选中的 threadId。
*/

const STATUS_VALUES = new Set(['running', 'completed', 'aborted', 'unknown']);
const STATUS_LABELS = { running: '运行中', completed: '已完成', aborted: '已中止', unknown: '未知' };
const SAMPLE_WINDOW_MS = 2000;
const CURVE_WINDOW_MS = 300_000;


function cleanString(value, fallback = '') {
  return typeof value === 'string' ? value.trim() : fallback;
}

function cleanNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function normalizeStatus(value) {
  return STATUS_VALUES.has(value) ? value : 'unknown';
}

function normalizeSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
    throw new Error('快照必须是 JSON 对象');
  }
  const threadId = cleanString(snapshot.threadId);
  if (!threadId) throw new Error('快照缺少 threadId');
  return {
    threadId,
    turnId: cleanString(snapshot.turnId, 'unknown-turn'),
    model: cleanString(snapshot.model),
    status: normalizeStatus(snapshot.status),
    ttftMs: cleanNumber(snapshot.ttftMs),
    outputTokens: cleanNumber(snapshot.outputTokens),
    threadOutputTokens: cleanNumber(snapshot.threadOutputTokens),
    sessionTokens: cleanNumber(snapshot.sessionTokens),
    contextTokens: cleanNumber(snapshot.contextTokens),
    contextWindow: cleanNumber(snapshot.contextWindow),
    tps: cleanNumber(snapshot.tps),
    cost: cleanNumber(snapshot.cost),
    estimatedSpeed: snapshot.estimatedSpeed === true,
    source: snapshot.source === 'measured' ? 'measured' : 'snapshot',
  };
}

function normalizeStreamSample(sample, now) {
  if (!sample || typeof sample !== 'object') throw new Error('流式样本必须是对象');
  const threadId = cleanString(sample.threadId);
  if (!threadId) throw new Error('流式样本缺少 threadId');
  const outputTokens = cleanNumber(sample.outputTokens);
  if (outputTokens === null) throw new Error('流式样本缺少 outputTokens');
  return {
    threadId,
    turnId: cleanString(sample.turnId, 'unknown-turn'),
    outputTokens,
    receivedAt: cleanNumber(sample.receivedAt) ?? now,
  };
}

function formatTokens(value) {
  return value === null ? '—' : `${Math.round(value).toLocaleString('en-US')} tok`;
}

function formatCompactTokens(value) {
  if (value === null) return '—';
  if (value < 1000) return String(Math.round(value));
  return `${(value / 1000).toFixed(1)}k`;
}

function formatCost(value) {
  return value === null ? '' : `$${value.toFixed(4)}`;
}

function formatTtft(value) {
  return value === null ? '—' : `${Math.round(value)} ms`;
}

function formatTps(value) {
  return value === null ? '— tok/s' : `${value.toFixed(1)} tok/s`;
}

function createElement(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function makeMetricItem(slotClass, label, value, valueClass = '') {
  const item = createElement('span', `metrics-item metric-slot ${slotClass} ${valueClass}`.trim());
  item.append(createElement('span', 'metrics-item__label', label), createElement('span', 'metrics-item__value', value));
  return item;
}

function makeDetailCell(label, value) {
  const cell = createElement('div', 'detail-cell');
  cell.append(createElement('div', 'detail-label', label), createElement('div', 'detail-value', value));
  return cell;
}

// 每个任务一份纯数值状态，独立于焦点、动画帧和界面挂载；首包不计入接收时长。
export function createMetricStream(threadId, cache) {
  const cached = threadId && cache?.get(threadId);
  const samples = Array.isArray(cached?.samples) ? cached.samples
    .filter(sample => sample && sample.threadId === threadId && Number.isFinite(sample.receivedAt) && Number.isFinite(sample.outputTokens))
    .slice(-8192) : [];
  let speed = cached ? { last: cached.last ?? null, tokens: cached.tokens ?? 0, ms: cached.ms ?? 0 } :
    { last: null, tokens: 0, ms: 0 };
  let dirty = false;
  function flush() {
    if (!dirty || !threadId || !cache) return;
    cache.set(threadId, { ...speed, samples: samples.slice(-8192) });
    dirty = false;
  }
  function push(sample) {
    const prev = samples.at(-1);
    const dt = prev && sample.receivedAt - prev.receivedAt;
    const delta = prev && sample.outputTokens - prev.outputTokens;
    if (prev?.turnId === sample.turnId && dt >= 0 && dt <= SAMPLE_WINDOW_MS && delta > 0) {
      let i = samples.length - 1;
      while (i > 0 && samples[i-1].turnId === sample.turnId && samples[i-1].receivedAt >= sample.receivedAt - SAMPLE_WINDOW_MS) i--;
      const first = samples[i];
      const span = sample.receivedAt - first.receivedAt;
      if (span > 0 && sample.outputTokens > first.outputTokens) {
        speed.last = 1000 * (sample.outputTokens - first.outputTokens) / span;
        speed.tokens += delta;
        speed.ms += dt;
        dirty = true;
      }
    }
    samples.push(sample);
    if (dt < 0) samples.sort((a,b) => a.receivedAt - b.receivedAt);
    const cutoff = sample.receivedAt - CURVE_WINDOW_MS;
    while (samples.length && (samples[0].receivedAt < cutoff || samples.length > 8192)) samples.shift();
    return { tps: speed.last };
  }
  return {
    samples, push, flush,
    get last() { return speed.last; },
    averageTps: () => speed.ms > 0 ? 1000 * speed.tokens / speed.ms : null,
    // 新 turn 不清空 task 曲线；曲线展示 task 最近 300 秒的有效接收历史。
    beginTurn() {},
    curveEnd() { return samples.at(-1)?.receivedAt ?? 0; },
    clear() {
      samples.length = 0;
      speed = { last: null, tokens: 0, ms: 0 };
      dirty = true;
      flush();
    },
  };
}

export function createNativeMetrics({ mount, initialThreadId = '', topLayer = false, speedCache = null } = {}) {
  if (!(mount instanceof HTMLElement)) throw new Error('createNativeMetrics 需要一个 mount HTMLElement');

  let selectedThreadId = cleanString(initialThreadId);
  let snapshot = null;
  let stream = createMetricStream(selectedThreadId, speedCache);
  let expanded = false;
  let detailBuildCount = 0;
  let chartFrame = 0;
  let turnOrder = new Map();
  let latestTurnByThread = new Map();
  let activeTurnId = '';
  let nextTurnOrder = 0;
  let chartCanvas = null;
  let chartResizeObserver = null;
  let layoutObserver = null;

  const root = createElement('section', 'native-metrics');
  root.dataset.testid = 'native-metrics';
  root.innerHTML = `
    <button class="metrics-summary" type="button" data-testid="metrics-summary" data-role="toggle" aria-expanded="false" aria-label="展开会话统计">
      <span class="metrics-status">
        <span class="status-dot status-dot--unknown" data-role="status-dot"></span>
        <span class="status-label" data-role="status-label">unknown</span>
      </span>
      <span data-role="metric-slots"></span>
    </button>
    <div class="metrics-details" data-role="details" aria-hidden="true"></div>
  `;
  mount.replaceChildren(root);

  const refs = {
    statusDot: root.querySelector('[data-role="status-dot"]'),
    statusLabel: root.querySelector('[data-role="status-label"]'),
    metricSlots: root.querySelector('[data-role="metric-slots"]'),
    toggle: root.querySelector('[data-role="toggle"]'),
    details: root.querySelector('[data-role="details"]'),
  };

  if (topLayer) refs.details.popover = 'manual';

  function currentTps() {
    return stream.last ?? snapshot?.tps ?? null;
  }

  // 常驻采集器已完成分词、计速及轮次校验；切换时直接显示，不重放或重复计数。
  function presentTask(threadId, next, series) {
    // 布局同步不等于数据刷新；相同轮次也可能收到新的 TTFT、用量或终态快照。
    if (threadId === selectedThreadId && snapshot === next && stream === series) return;
    if (threadId !== selectedThreadId) {
      stream.flush();
      setExpanded(false);
    }
    selectedThreadId = threadId;
    snapshot = next;
    activeTurnId = next?.turnId ?? '';
    stream = series;
    render();
  }

  function currentState() {
    return {
      selectedThreadId,
      snapshot: snapshot ? { ...snapshot } : null,
      tps: currentTps(),
      averageTps: stream.averageTps(),
      detailMounted: Boolean(chartCanvas),
      detailBuildCount,
      streamSampleCount: stream.samples.length,
    };
  }

  function drawChart() {
    if (!chartCanvas) return;
    const ctx = chartCanvas.getContext('2d');
    const width = Math.max(260, Math.round(chartCanvas.clientWidth * window.devicePixelRatio));
    const height = Math.max(90, Math.round(chartCanvas.clientHeight * window.devicePixelRatio));
    if (chartCanvas.width !== width || chartCanvas.height !== height) {
      chartCanvas.width = width;
      chartCanvas.height = height;
    }
    ctx.clearRect(0, 0, width, height);
    // 以 task 最后一次有效样本为曲线终点，而不是以当前墙上时间为终点。
    // 停流后用户稍后再展开，仍能回看最后一段有效曲线。
    const points = stream.samples
      .filter((sample) => sample.threadId === selectedThreadId)
      .filter((sample) => sample.receivedAt >= stream.curveEnd() - CURVE_WINDOW_MS);
    ctx.strokeStyle = getComputedStyle(root).getPropertyValue('--line-strong');
    ctx.lineWidth = Math.max(1, window.devicePixelRatio);
    for (let i = 1; i < 4; i += 1) {
      const y = (height * i) / 4;
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(width, y); ctx.stroke();
    }
    if (points.length < 2) return;
    const rates = points.slice(1).map((point, i) => {
      const dt = point.receivedAt - points[i].receivedAt;
      const delta = point.outputTokens - points[i].outputTokens;
      const sameTurn = point.turnId === points[i].turnId;
      return sameTurn && dt > 0 && dt <= SAMPLE_WINDOW_MS && delta >= 0 ? delta * 1000 / dt : null;
    });
    const max = Math.max(1, ...rates);
    ctx.strokeStyle = getComputedStyle(root).getPropertyValue('--accent');
    ctx.lineWidth = 2 * window.devicePixelRatio;
    ctx.beginPath();
    const span = points.at(-1).receivedAt - points[0].receivedAt || 1;
    let join = false;
    rates.forEach((rate, index) => {
      if (rate === null) { join = false; return; }
      const x = (points[index + 1].receivedAt - points[0].receivedAt) * width / span;
      const y = height - rate / max * (height - 10) - 5;
      if (!join) ctx.moveTo((points[index].receivedAt - points[0].receivedAt) * width / span, y);
      ctx.lineTo(x, y);
      join = true;
    });
    ctx.stroke();
  }

  function stopChartResources() {
    if (chartFrame) cancelAnimationFrame(chartFrame);
    chartFrame = 0;
    chartResizeObserver?.disconnect();
    chartResizeObserver = null;
    chartCanvas?.remove();
    chartCanvas = null;
  }

  function scheduleChart() {
    if (!chartCanvas || chartFrame) return;
    // ResizeObserver and render() can both request a repaint in the same frame.
    // Keep the first pending frame instead of cancelling it repeatedly; top-layer
    // popover layout may emit several observer callbacks before one paint, and
    // cancelling on every callback can starve the canvas after reopening details.
    chartFrame = requestAnimationFrame(() => {
      chartFrame = 0;
      drawChart();
    });
  }

  function updateDetails() {
    const grid = refs.details.querySelector('.detail-grid');
    const data = snapshot ?? {};
    const fields = [
      ['context', '上下文占用（估）', formatTokens(data.contextTokens ?? null)],
      ['window', '窗口上限', formatTokens(data.contextWindow ?? null)],
      ['cost', '会话费用', data.cost == null ? '未提供' : formatCost(data.cost)],
      ['output', '本轮输出', formatTokens(data.outputTokens ?? null)],
      ['session', '会话总 token', formatTokens(data.sessionTokens ?? null)],
      ['thread', '累计输出', formatTokens(data.threadOutputTokens ?? null)],
      ['ttft', '首字延迟', formatTtft(data.ttftMs ?? null)],
      ['speed', '最近接收速度', formatTps(currentTps())],
      ['average', '会话平均速度', formatTps(stream.averageTps())],
    ];
    for (const [key, label, value] of fields) {
      let cell = grid.querySelector(`[data-field="${key}"]`);
      if (!cell) {
        cell = makeDetailCell(label, value);
        cell.dataset.field = key;
        if (key === 'average') cell.title = '本任务已观测的各轮可见文本，按连续接收时长加权，间隔超过 2 秒不计';
        grid.append(cell);
      } else cell.lastElementChild.textContent = value;
    }
  }

  function buildDetails() {
    detailBuildCount += 1;
    const grid = createElement('div', 'detail-grid');
    const chartWrap = createElement('div', 'chart-wrap');
    const chartHeader = createElement('div', 'chart-header');
    chartHeader.append(createElement('span', 'lazy-note', '最近 300 秒 · tok/s'), createElement('span', 'lazy-note', snapshot?.estimatedSpeed ? '接收速度（估）' : '接收速度'));
    chartCanvas = createElement('canvas', 'chart-canvas');
    chartCanvas.dataset.testid = 'chart-canvas';
    chartWrap.append(chartHeader, chartCanvas);
    refs.details.replaceChildren(grid, chartWrap);
    chartResizeObserver = new ResizeObserver(scheduleChart);
    chartResizeObserver.observe(chartCanvas);
    // 首次展开同步绘制，避免懒挂载后仅等待 rAF 时在快速回看场景中仍保留默认 300x150 空画布。
    drawChart();
    scheduleChart();
  }

  function setExpanded(next) {
    if (expanded === next) return;
    expanded = next;
    root.classList.toggle('is-expanded', expanded);
    refs.toggle.setAttribute('aria-expanded', String(expanded));
    refs.toggle.setAttribute('aria-label', expanded ? '收起会话统计' : '向上展开会话统计');
    refs.details.setAttribute('aria-hidden', String(!expanded));
    if (expanded) {
      buildDetails();
      if (topLayer) {
        refs.details.showPopover();
        // showPopover() moves the details node into the top layer. Re-schedule
        // after that layout transition so a freshly reopened canvas is sized
        // and painted, rather than being left at the browser's 300x150 default.
        scheduleChart();
      }
    } else {
      if (topLayer && refs.details.matches(':popover-open')) refs.details.hidePopover();
      refs.details.replaceChildren();
      stopChartResources();
    }
    render();
  }

  function render() {
    const data = snapshot ?? { status: 'unknown', model: '', cost: null, ttftMs: null };
    refs.statusDot.className = `status-dot status-dot--${data.status}`;
    refs.statusLabel.textContent = STATUS_LABELS[data.status] ?? 'unknown';
    refs.toggle.title = `${refs.statusLabel.textContent} · ${expanded ? '收起' : '展开'}会话统计`;
    const speed = currentTps();
    if (speed !== null) refs.toggle.title += ' · 停流时保留最近接收速度（本地分词估算）';
    if (stream.averageTps() !== null) refs.toggle.title += ` · 会话平均 ${formatTps(stream.averageTps())}`;
    const slots = [makeMetricItem('metric-slot--tps metrics-item--tps', 'tps', formatTps(speed))];
    // TTFT 是精简栏的固定字段；尚未收到官方/本地值时显示 `TTFT —`，
    // 不因为 task 切换或首包尚未到达而把这个字段从布局中移除。
    slots.push(makeMetricItem('metric-slot--ttft', 'TTFT', formatTtft(data.ttftMs ?? null)));
    if (data.cost !== null) slots.push(makeMetricItem('metric-slot--cost', 'cost', formatCost(data.cost)));
    if (data.contextTokens != null) {
      const usage = formatCompactTokens(data.contextTokens);
      const window = formatCompactTokens(data.contextWindow);
      const ratio = data.contextWindow > 0 ? ` (${Math.round(100 * data.contextTokens / data.contextWindow)}%)` : '';
      const context = makeMetricItem('metric-slot--context', 'context', `${usage}/${window}${ratio}`);
      context.title = `最近一次请求合计 ${formatTokens(data.contextTokens)}，压缩后按下次报告更新`;
      slots.push(context);
    }
    refs.metricSlots.replaceChildren(...slots);
    updateDensity(root.getBoundingClientRect().width);
    if (expanded) {
      updateDetails();
      scheduleChart();
    }
  }

  function naturalSummaryWidth() {
    const previous = {
      width: refs.toggle.style.width,
      maxWidth: refs.toggle.style.maxWidth,
      overflow: refs.toggle.style.overflow,
    };
    // Temporarily remove the width clamp so the fixed-size items report their
    // actual required width. This makes hiding depend on real text/content,
    // not on arbitrary breakpoints or a shrinking tok/s font.
    refs.toggle.style.width = 'max-content';
    refs.toggle.style.maxWidth = 'none';
    refs.toggle.style.overflow = 'visible';
    const measured = refs.toggle.getBoundingClientRect().width;
    refs.toggle.style.width = previous.width;
    refs.toggle.style.maxWidth = previous.maxWidth;
    refs.toggle.style.overflow = previous.overflow;
    return measured;
  }

  function updateDensity(width) {
    const available = Number.isFinite(width) && width > 0 ? width : root.getBoundingClientRect().width;
    // Always start from the complete compact row. Then hide optional fields in
    // priority order until the fixed-size row fits. The status light and tok/s
    // are never hidden merely because the composer is narrow.
    root.dataset.density = 'full';
    if (naturalSummaryWidth() <= available) return;
    root.dataset.density = 'cost-hidden';
    if (naturalSummaryWidth() <= available) return;
    root.dataset.density = 'context-hidden';
    if (naturalSummaryWidth() <= available) return;
    root.dataset.density = 'minimal';
  }

  function turnKey(threadId, turnId) {
    return `${threadId}\u0000${turnId}`;
  }

  function registerTurn(threadId, turnId) {
    const key = turnKey(threadId, turnId);
    if (!turnOrder.has(key)) {
      nextTurnOrder += 1;
      turnOrder.set(key, nextTurnOrder);
    }
  }

  function isLateTurn(threadId, incomingTurnId) {
    const latestTurnId = latestTurnByThread.get(threadId);
    if (!latestTurnId || incomingTurnId === latestTurnId) return false;
    const incomingOrder = turnOrder.get(turnKey(threadId, incomingTurnId));
    const latestOrder = turnOrder.get(turnKey(threadId, latestTurnId));
    return incomingOrder !== undefined && latestOrder !== undefined && incomingOrder < latestOrder;
  }

  function acceptTurn(threadId, turnId) {
    registerTurn(threadId, turnId);
    latestTurnByThread.set(threadId, turnId);
    if (threadId === selectedThreadId) activeTurnId = turnId;
  }

  function selectThread(threadId) {
    stream.flush();
    selectedThreadId = cleanString(threadId);
    stream = createMetricStream(selectedThreadId, speedCache);
    snapshot = null;
    activeTurnId = latestTurnByThread.get(selectedThreadId) ?? '';
    setExpanded(false);
    render();
    return currentState();
  }

  function importSnapshot(rawSnapshot) {
    const parsed = typeof rawSnapshot === 'string' ? JSON.parse(rawSnapshot) : rawSnapshot;
    const next = normalizeSnapshot(parsed);
    if (!selectedThreadId || next.threadId !== selectedThreadId) {
      throw new Error(`拒绝导入：快照 threadId=${next.threadId} 与当前选中 ${selectedThreadId || '空'} 不匹配`);
    }
    if (activeTurnId && next.turnId !== activeTurnId) {
      const reason = isLateTurn(next.threadId, next.turnId) ? '迟到' : 'turnId 与当前轮不匹配';
      throw new Error(`拒绝快照：${next.turnId} ${reason}，当前轮为 ${activeTurnId}`);
    }
    acceptTurn(next.threadId, next.turnId);
    snapshot = next;
    if (next.status === 'completed' || next.status === 'aborted') stream.flush();
    render();
    return currentState();
  }

  function pushStreamSample(rawSample) {
    const sample = normalizeStreamSample(rawSample, Date.now());
    if (!selectedThreadId || sample.threadId !== selectedThreadId) {
      throw new Error(`拒绝流式样本：threadId=${sample.threadId} 与当前选中 ${selectedThreadId || '空'} 不匹配`);
    }
    if (activeTurnId && sample.turnId !== activeTurnId) {
      const reason = isLateTurn(sample.threadId, sample.turnId) ? '迟到' : 'turnId 与当前轮不匹配';
      throw new Error(`拒绝流式样本：${sample.turnId} ${reason}，当前轮为 ${activeTurnId}`);
    }
    acceptTurn(sample.threadId, sample.turnId);
    stream.push(sample);
    render();
    return currentState();
  }

  function beginTurn(turnId) {
    const nextTurnId = cleanString(turnId);
    if (!selectedThreadId || !nextTurnId) throw new Error('beginTurn 需要当前选中 threadId 和有效 turnId');
    acceptTurn(selectedThreadId, nextTurnId);
    snapshot = null;
    stream.beginTurn();
    setExpanded(false);
    render();
    return currentState();
  }

  function clearMetrics() {
    setExpanded(false);
    stream.clear();
    snapshot = null;
    render();
    return currentState();
  }

  refs.toggle.addEventListener('click', () => setExpanded(!expanded));
  root.addEventListener('keydown', event => {
    if (expanded && event.key === 'Escape') setExpanded(false);
  });
  layoutObserver = new ResizeObserver(([entry]) => updateDensity(entry.contentRect.width));
  layoutObserver.observe(root);
  updateDensity(root.getBoundingClientRect().width);
  render();

  return {
    selectThread,
    beginTurn,
    importSnapshot,
    pushStreamSample,
    clearMetrics,
    getState: currentState,
    setExpanded,
    presentTask,
    flushSpeed: () => stream.flush(),
    destroy() {
      stream.flush();
      setExpanded(false);
      stopChartResources();
      layoutObserver?.disconnect();
      mount.replaceChildren();
    },
  };
}
