/*
 * 功能：官方 Codex 26.1111.71025 renderer 的版本锁定会话指标入口。
 * 使用：由 webview/index.html 同源加载；等待被补丁注入的 __codexMonitorRpc，
 *       常驻订阅 local app-server notification，按 task 采集，仅渲染当前会话。
 * 约定：只在当前 renderer 内运行，不访问凭据、不启动外部服务、不显示模型名。
 * 目录：
 *   webview/index.html -> webview/assets/codex-session-monitor.js
 *   renderer bundle    -> window.CodexMonitorBridge / window.__codexMonitorRpc
 */
import { createNativeMetrics, createMetricStream } from './native-metrics.js';
import { locateAll } from './placement.js';
import { createFeed } from './host-bridge.js';
import css from './styles.css';

const METHODS = [
  'turn/started',
  'turn/completed',
  'thread/tokenUsage/updated',
  'item/agentMessage/delta',
  'item/completed',
  'thread/compacted',
];
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const MAX_TASKS = 128;

function validThreadId(value) {
  const id = String(value ?? '').replace(/^local:/i, '').trim();
  return UUID.test(id) ? id.toLowerCase() : null;
}

function dispose(value) {
  try {
    if (typeof value?.[Symbol.dispose] === 'function') value[Symbol.dispose]();
    else if (typeof value === 'function') value();
    else if (typeof value?.dispose === 'function') value.dispose();
  } catch {
    // renderer 更新期间 RPC 可能先断开；清理必须继续。
  }
}

function normalizeEvent(event) {
  if (typeof event?.method !== 'string') return null;
  const p = event.params;
  const threadId = validThreadId(p?.threadId ?? p?.thread_id ?? p?.conversationId);
  if (!threadId || [p.hostId, p.host_id].some(id => id !== undefined && id !== 'local')) return null;
  const turnId = typeof p.turn?.id === 'string' ? p.turn.id :
    (typeof p.turnId === 'string' ? p.turnId : null);
  if (!turnId || turnId.length > 128) return null;
  if (event.method === 'turn/started') {
    return { method: event.method, params: { threadId, turnId, turn: { id: turnId } } };
  }
  if (event.method === 'turn/completed') {
    const status = p.turn?.status;
    if (!['completed', 'failed', 'interrupted', 'aborted'].includes(status)) return null;
    const turn = { id: turnId, status };
    const ttft = p.turn?.timeToFirstTokenMs ?? p.turn?.time_to_first_token_ms;
    if (Number.isSafeInteger(ttft) && ttft >= 0) turn.timeToFirstTokenMs = ttft;
    return { method: event.method, params: { threadId, turnId, turn } };
  }
  if (event.method === 'item/agentMessage/delta') {
    return typeof p.delta === 'string' && p.delta ?
      { method: event.method, params: { threadId, turnId, delta: p.delta } } : null;
  }
  if (event.method === 'thread/tokenUsage/updated') {
    const u = p.tokenUsage ?? p.token_usage;
    if (!u || typeof u !== 'object') return null;
    const tokenUsage = {};
    const context = u.last?.totalTokens ?? u.last?.total_tokens;
    const output = u.total?.outputTokens ?? u.total?.output_tokens;
    const total = u.total?.totalTokens ?? u.total?.total_tokens;
    const cost = u.cost ?? u.total?.cost ?? p.cost;
    const window = u.modelContextWindow ?? u.model_context_window;
    if (Number.isSafeInteger(context) && context >= 0) tokenUsage.last = { totalTokens: context };
    if (Number.isSafeInteger(output) && output >= 0) tokenUsage.total = { outputTokens: output };
    if (Number.isSafeInteger(total) && total >= 0) tokenUsage.total = { ...(tokenUsage.total || {}), totalTokens: total };
    if (Number.isFinite(cost) && cost >= 0) tokenUsage.cost = cost;
    if (Number.isSafeInteger(window) && window > 0) tokenUsage.modelContextWindow = window;
    return Object.keys(tokenUsage).length ? { method: event.method, params: { threadId, turnId, tokenUsage } } : null;
  }
  if (event.method === 'item/completed' && p.item?.type === 'contextCompaction') {
    return { method: event.method, params: { threadId, turnId, item: { type: 'contextCompaction' } } };
  }
  if (event.method === 'thread/compacted') {
    return { method: event.method, params: { threadId, turnId } };
  }
  return null;
}

// 订阅只跟随本机 RPC 的生命周期。切换任务、窗口失焦、没有输入框都不退订。
function watchLocalRpc(onEvent) {
  let connection = null;
  let stopped = false;
  let timer;
  function detach() {
    const old = connection;
    connection = null;
    if (old) dispose(old.handle);
  }
  function check() {
    if (stopped) return;
    clearTimeout(timer);
    const adapter = globalThis.__codexMonitorAdapter;
    let rpc = null;
    try {
      // 外置运行时必须优先使用版本 adapter；只有旧的直接测试入口没有 adapter
      // 时才使用同样 fail-closed 的本地桥回退，避免绕过 host 过滤。
      if (typeof adapter?.findBridge === 'function') rpc = adapter.findBridge();
      else {
        const candidate = globalThis.__codexMonitorRpc;
        const host = globalThis.__codexMonitorRpcHost;
        if ((host === undefined || host === 'local') && typeof candidate?.subscribe === 'function') rpc = candidate;
      }
    } catch {
      rpc = null;
    }
    if (rpc !== connection?.rpc && typeof rpc?.subscribe === 'function') {
      detach();
      const slot = connection = { rpc, handle: null };
      const broken = () => { if (connection === slot) detach(); };
      try {
        const pending = rpc.subscribe({
          type: 'notification', key: { hostId: 'local' }, methods: METHODS,
          listener(event) {
            if (connection !== slot) return;
            const normalized = normalizeEvent(event);
            if (normalized) onEvent(normalized);
          },
        });
        slot.handle = pending;
        Promise.resolve(pending).then(handle => {
          if (connection !== slot) { if (handle !== pending) dispose(handle); return; }
          slot.handle = handle;
          slot.ready = true;
          handle?.onRpcBroken?.(broken);
        }).catch(broken);
      } catch { broken(); }
    }
    // 桥可能晚于页面就绪，或在本地服务重连后更换；这里不轮询会话和消息。
    timer = setTimeout(check, connection ? 1500 : 500);
  }
  check();
  window.addEventListener('focus', check);
  return {
    subscribed: () => connection?.ready === true,
    stop() {
      stopped = true;
      clearTimeout(timer);
      window.removeEventListener('focus', check);
      detach();
    },
  };
}

// 一个任务一个独立的轮次状态机和数值序列。后台任务没有 DOM、画布或定时器。
function makeTask(threadId, cache, stateCache) {
  const stream = createMetricStream(threadId, cache);
  const task = { stream, snapshot: stateCache.get(threadId) };
  const feed = createFeed({
    selectThread() {},
    beginTurn: stream.beginTurn,
    pushStreamSample: stream.push,
    importSnapshot(next) {
      // 新订阅的首个通知可能只有用量，或这轮只收到一个文字包。只沿用本 task
      // 的最后有效测量，不把旧 turn 的终态、累计输出或文本带入新一轮。
      task.snapshot = {
        ...next,
        tps: stream.last ?? next.tps ?? task.snapshot?.tps ?? null,
        ttftMs: next.ttftMs ?? task.snapshot?.ttftMs ?? null,
      };
      stateCache.set(threadId, task.snapshot);
      if (next.status === 'completed' || next.status === 'aborted') stream.flush();
    },
    destroy: stream.flush,
  });
  task.notify = feed.select(threadId).notify;
  task.destroy = feed.destroy;
  return task;
}

function makeMount(slot) {
  // 只把 host 插入官方真实 composer 的 leading-controls 容器；不创建窗口、surface
  // 或替代 composer。该容器本身就是“完全访问”所在的原生底部控制行。
  const anchor = document.createElement('codex-session-monitor');
  anchor.dataset.codexMonitor = 'runtime';
  anchor.style.cssText = 'all:initial;display:block;position:absolute;left:0;top:0;width:0;flex:none;min-width:0;height:0;pointer-events:none;z-index:auto';
  const shadow = anchor.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = css
    .replaceAll(":root[data-theme='light']", ':host([data-theme="light"])')
    .replaceAll(':root', ':host') + `
      :host { display:block; position:relative; flex:1 1 0; min-width:0; height:0; }
      .metrics-mount { position:relative; width:100%; height:0; min-width:0; }
      .native-metrics { pointer-events: auto; }
      .metrics-details { position: fixed; inset: auto; margin: 0; left: var(--panel-left); bottom: var(--panel-bottom); width: var(--panel-width); max-height: var(--panel-height); color: inherit; pointer-events: auto; }
      .metrics-details::backdrop { pointer-events: none; background: transparent; }
    `;
  const mount = document.createElement('div');
  mount.className = 'metrics-mount';
  shadow.append(style, mount);
  const parent = slot.leading;
  if (!(parent instanceof HTMLElement) || !parent.isConnected) return { anchor, mount };
  const permission = slot.permission;
  if (permission?.parentElement === parent) parent.insertBefore(anchor, permission.nextSibling);
  else parent.append(anchor);
  positionMount(anchor, slot);
  return { anchor, mount };
}

// 监控节点脱离 flex 流，只覆盖官方 leading-controls 后面的既有空白区。
// 这样不会让模型选择、发送等原有控件发生任何布局位移；slot.width 由
// placement.js 根据下一个真实控件实时计算，窗口变窄时自然收缩。
function positionMount(anchor, slot) {
  const origin = anchor.offsetParent?.getBoundingClientRect?.() ?? slot.composer.getBoundingClientRect();
  anchor.style.left = `${Math.max(0, slot.left - origin.left)}px`;
  anchor.style.top = `${slot.centerY - origin.top}px`;
  anchor.style.width = `${Math.max(0, slot.width)}px`;
}

// 切换、完成或退出时按 task 保存速度与最近 300 秒的数值样本，不存消息文本。
function makeSpeedCache() {
  const fallback = new Map();
  const key = id => `codex-monitor:speed:v1:${id}`;
  return {
    get(id) {
      if (fallback.has(id)) return { ...fallback.get(id) };
      try {
        const data = JSON.parse(localStorage.getItem(key(id)));
        if (Number.isFinite(data?.last) && data.last > 0 &&
            Number.isSafeInteger(data.tokens) && data.tokens > 0 &&
            Number.isSafeInteger(data.ms) && data.ms > 0) {
          return {
            last: data.last, tokens: data.tokens, ms: data.ms,
            samples: Array.isArray(data.samples) ? data.samples.slice(-8192) : [],
          };
        }
      } catch { /* 存储受限或记录损坏时从当前会话重新采样。 */ }
      return null;
    },
    set(id, data) {
      try {
        localStorage.setItem(key(id), JSON.stringify(data));
        fallback.delete(id);
      } catch {
        fallback.set(id, data);
        if (fallback.size > MAX_TASKS) fallback.delete(fallback.keys().next().value);
      }
    },
  };
}

function makeTaskStateCache() {
  const fallback = new Map();
  const key = id => `codex-monitor:state:v2:${id}`;
  return {
    get(id) {
      if (fallback.has(id)) return { ...fallback.get(id) };
      try {
        const data = JSON.parse(localStorage.getItem(key(id)));
        return data && data.threadId === id ? data : null;
      } catch { return null; }
    },
    set(id, snapshot) {
      if (!snapshot || snapshot.threadId !== id) return;
      const data = {
        threadId: id, turnId: snapshot.turnId, status: snapshot.status,
        ttftMs: snapshot.ttftMs, outputTokens: snapshot.outputTokens,
        threadOutputTokens: snapshot.threadOutputTokens, sessionTokens: snapshot.sessionTokens,
        contextTokens: snapshot.contextTokens, contextWindow: snapshot.contextWindow,
        tps: snapshot.tps, cost: snapshot.cost, estimatedSpeed: snapshot.estimatedSpeed,
      };
      try { localStorage.setItem(key(id), JSON.stringify(data)); fallback.delete(id); }
      catch { fallback.set(id, data); }
    },
  };
}

function start() {
  if (globalThis.__codexMonitorStarted) return;
  globalThis.__codexMonitorStarted = true;
  const cache = makeSpeedCache();
  const stateCache = makeTaskStateCache();
  const tasks = new Map();
  const views = new Map();
  let frame = 0;
  let destroyed = false;
  let observed = [];
  const missingSince = new Map();
  let recoveryTimer = 0;
  const resize = new ResizeObserver(schedule);
  const mutations = new MutationObserver(schedule);

  function schedule() {
    if (!frame && !destroyed) frame = requestAnimationFrame(sync);
  }

  function createView(composer, slot) {
    const {anchor, mount} = makeMount(slot);
    const ui = createNativeMetrics({mount, topLayer: true});
    const view = {composer, anchor, ui, threadId: null};
    views.set(composer, view);
    return view;
  }

  function destroyView(view) {
    view.ui.setExpanded(false);
    view.ui.destroy();
    view.anchor.remove();
    views.delete(view.composer);
    missingSince.delete(view.composer);
  }

  function taskFor(id) {
    let task = tasks.get(id);
    if (task) tasks.delete(id);
    else if (tasks.size >= MAX_TASKS) {
      // 优先淘汰最久未使用的已结束任务；异常大量未结束任务也不能无限占用内存。
      let victim;
      for (const [key, old] of tasks) {
        victim ??= key;
        if (old.snapshot?.status !== 'running') { victim = key; break; }
      }
      tasks.get(victim).destroy();
      tasks.delete(victim);
    }
    task ??= makeTask(id, cache, stateCache);
    tasks.set(id, task);
    return task;
  }

  function present(view, threadId, task) {
    view.threadId = threadId;
    view.ui.presentTask(threadId, task.snapshot, task.stream);
  }

  function flushAll() { for (const task of tasks.values()) task.stream.flush(); }

  const rpc = watchLocalRpc(event => {
    const id = event.params.threadId;
    const task = taskFor(id);
    if (!task.notify(event) || document.hidden) return;
    for (const view of views.values()) {
      if (view.threadId === id) present(view, id, task);
    }
  });

  function sync() {
    frame = 0;
    if (destroyed || document.hidden) return;
    const found = locateAll(document, {requireFocus: false});
    const current = new Set();
    const controls = [];

    for (const slot of found) {
      const threadId = validThreadId(slot.threadId);
      if (!threadId) continue;
      const view = views.get(slot.composer) ?? createView(slot.composer, slot);
      const task = taskFor(threadId);
      current.add(slot.composer);
      present(view, threadId, task);
      controls.push(slot.composer, slot.permission, ...slot.composer.querySelectorAll('button,[role="button"]'));

      positionMount(view.anchor, slot);
      const box = slot.composer.getBoundingClientRect();
      const theme = document.documentElement.matches('.dark,[data-theme="dark"]') ||
        slot.composer.querySelector('[data-composer-dark="true"]') ? 'dark' : 'light';
      view.anchor.dataset.theme = theme;
      // 详情仍使用原生 popover 顶层，避免展开时改变 Codex composer 高度；
      // 这些变量只用于详情面板几何，不用于定位精简条。
      const gap = 8;
      const left = Math.max(gap, box.left);
      const right = Math.min(document.documentElement.clientWidth - gap, box.right);
      const panelWidth = Math.min(420, Math.max(220, right - left));
      const barBox = view.anchor.getBoundingClientRect();
      const panelLeft = Math.max(left, Math.min(barBox.left, right - panelWidth));
      const panelBottom = (box.top >= 120 ? box.top : slot.centerY - 13) - gap;
      view.anchor.style.setProperty('--panel-width', `${panelWidth}px`);
      view.anchor.style.setProperty('--panel-height', `${Math.max(0, panelBottom - gap)}px`);
      view.anchor.style.setProperty('--panel-left', `${panelLeft}px`);
      view.anchor.style.setProperty('--panel-bottom', `${window.innerHeight - panelBottom}px`);
    }

    // React/route transitions can detach a composer for one or two frames. Do not
    // destroy a live host merely because one placement pass saw no slot: keep it
    // for a short, bounded recovery window and re-run placement. A composer that
    // is actually disconnected (for example, closing the subagent) is removed
    // immediately; a still-connected but temporarily unlocatable composer is
    // removed only after the grace period.
    const now = performance.now();
    let needsRecovery = false;
    for (const view of [...views.values()]) {
      if (current.has(view.composer)) {
        missingSince.delete(view.composer);
        continue;
      }
      if (!view.composer.isConnected || view.composer.getAttribute('data-composer-placement') !== 'thread') {
        destroyView(view);
        continue;
      }
      const since = missingSince.get(view.composer) ?? now;
      missingSince.set(view.composer, since);
      if (now - since >= 500) destroyView(view);
      else needsRecovery = true;
    }
    if (needsRecovery && !recoveryTimer) {
      recoveryTimer = setTimeout(() => {
        recoveryTimer = 0;
        schedule();
      }, 120);
    }

    const uniqueControls = [...new Set(controls)];
    if (uniqueControls.length !== observed.length || uniqueControls.some((el, index) => el !== observed[index])) {
      resize.disconnect();
      observed = uniqueControls;
      observed.forEach(el => resize.observe(el));
    }
  }

  function outside(event) {
    const path = event.composedPath();
    for (const view of views.values()) {
      if (!path.includes(view.anchor)) view.ui.setExpanded(false);
    }
  }
  function hidden() {
    if (document.hidden) flushAll();
    else schedule();
  }

  mutations.observe(document.documentElement, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: [
      'data-app-action-sidebar-thread-active', 'data-app-action-sidebar-thread-id',
      'data-app-action-sidebar-thread-host-id', 'data-app-action-sidebar-thread-kind',
      'data-codex-composer-root', 'data-composer-placement', 'data-above-composer-conversation-id', 'data-theme', 'class',
      'aria-label', 'hidden',
    ],
  });
  window.addEventListener('resize', schedule);
  window.addEventListener('focus', schedule);
  window.addEventListener('pagehide', flushAll);
  document.addEventListener('transitionend', schedule, true);
  window.addEventListener('scroll', schedule, true);
  document.addEventListener('pointerdown', outside, true);
  document.addEventListener('visibilitychange', hidden);
  globalThis.CodexMonitorBridge = {
    destroy() {
      destroyed = true;
      rpc.stop();
      window.removeEventListener('resize', schedule);
      window.removeEventListener('focus', schedule);
      window.removeEventListener('pagehide', flushAll);
      window.removeEventListener('scroll', schedule, true);
      document.removeEventListener('transitionend', schedule, true);
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('visibilitychange', hidden);
      mutations.disconnect();
      resize.disconnect();
      cancelAnimationFrame(frame);
      clearTimeout(recoveryTimer);
      recoveryTimer = 0;
      for (const task of tasks.values()) task.destroy();
      tasks.clear();
      for (const view of [...views.values()]) destroyView(view);
      views.clear();
      delete globalThis.CodexMonitorBridge;
    },
    // 保留单输入框时的旧字段；多输入框时额外返回每个可见 task 的状态。
    getState: () => {
      const states = [...views.values()].map(view => view.ui.getState());
      const first = states[0] ?? {
        selectedThreadId: '', snapshot: null, tps: null, averageTps: null,
        detailMounted: false, detailBuildCount: 0, streamSampleCount: 0,
      };
      return {...first, visibleTaskCount: states.length, states, subscribed: rpc.subscribed()};
    },
  };
  schedule();
}

start();
