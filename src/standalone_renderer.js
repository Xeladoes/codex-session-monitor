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
import { locate } from './placement.js';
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
    const rpc = globalThis.__codexMonitorRpc;
    const host = globalThis.__codexMonitorRpcHost;
    if ((host === undefined || host === 'local') && rpc !== connection?.rpc && typeof rpc?.subscribe === 'function') {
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
function makeTask(threadId, cache) {
  const stream = createMetricStream(threadId, cache);
  const task = { stream, snapshot: null };
  const feed = createFeed({
    selectThread() {},
    beginTurn: stream.beginTurn,
    pushStreamSample: stream.push,
    importSnapshot(next) {
      task.snapshot = next;
      if (next.status === 'completed' || next.status === 'aborted') stream.flush();
    },
    destroy: stream.flush,
  });
  task.notify = feed.select(threadId).notify;
  task.destroy = feed.destroy;
  return task;
}

function makeMount() {
  const anchor = document.createElement('codex-session-monitor');
  anchor.dataset.codexMonitor = 'copy-client';
  anchor.style.cssText = 'all:initial;position:fixed;height:0;pointer-events:none;z-index:20;display:none';
  const shadow = anchor.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = css
    .replaceAll(":root[data-theme='light']", ':host([data-theme="light"])')
    .replaceAll(':root', ':host') + `
      .native-metrics { pointer-events: auto; }
      .metrics-details { position: fixed; inset: auto; margin: 0; left: var(--panel-left); bottom: var(--panel-bottom); width: var(--panel-width); max-height: var(--panel-height); color: inherit; pointer-events: auto; }
      .metrics-details::backdrop { pointer-events: none; background: transparent; }
    `;
  const mount = document.createElement('div');
  shadow.append(style, mount);
  document.body.append(anchor);
  return { anchor, mount };
}

// 仅在切换、完成或退出时保存三个数，不写消息、分词结果或事件时间线。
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
          return { last: data.last, tokens: data.tokens, ms: data.ms };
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

function start() {
  if (globalThis.__codexMonitorStarted) return;
  globalThis.__codexMonitorStarted = true;
  const { anchor, mount } = makeMount();
  const ui = createNativeMetrics({ mount, topLayer: true });
  const cache = makeSpeedCache();
  const tasks = new Map();
  let activeThread = null;
  let needsRefresh = false;
  let frame = 0;
  let destroyed = false;
  let observed = [];
  const resize = new ResizeObserver(schedule);
  const mutations = new MutationObserver(schedule);

  function schedule() {
    if (!frame && !destroyed) frame = requestAnimationFrame(sync);
  }

  function taskFor(id) {
    let task = tasks.get(id);
    if (task) tasks.delete(id);
    else if (tasks.size >= MAX_TASKS) {
      // 优先淘汰最久未使用的已结束任务；异常大量未结束任务也不能无限占用内存。
      let victim;
      for (const [key, old] of tasks) {
        if (key === activeThread) continue;
        victim ??= key;
        if (old.snapshot?.status !== 'running') { victim = key; break; }
      }
      tasks.get(victim).destroy();
      tasks.delete(victim);
    }
    task ??= makeTask(id, cache);
    tasks.set(id, task);
    return task;
  }

  function present(task) {
    ui.presentTask(activeThread, task.snapshot, task.stream);
    needsRefresh = false;
  }
  function flushAll() { for (const task of tasks.values()) task.stream.flush(); }
  const rpc = watchLocalRpc(event => {
    const id = event.params.threadId;
    const task = taskFor(id);
    if (!task.notify(event) || id !== activeThread) return;
    if (document.hidden) needsRefresh = true;
    else present(task);
  });

  function sync() {
    frame = 0;
    if (destroyed || document.hidden) return;
    const found = locate(document, {requireFocus: false});
    const threadId = validThreadId(found?.threadId);
    if (threadId !== activeThread) {
      tasks.get(activeThread)?.stream.flush();
      activeThread = threadId;
      if (threadId) present(taskFor(threadId));
      else ui.selectThread('');
    } else if (threadId && needsRefresh) present(tasks.get(threadId));
    const controls = found ? [found.composer, found.permission, ...found.composer.querySelectorAll('button,[role="button"]')] : [];
    if (controls.length !== observed.length || controls.some((el, index) => el !== observed[index])) {
      resize.disconnect();
      observed = controls;
      controls.forEach((el) => resize.observe(el));
    }
    if (!found || !threadId) {
      ui.setExpanded(false);
      anchor.style.display = 'none';
      return;
    }
    const box = found.composer.getBoundingClientRect();
    const permission = found.permission.getBoundingClientRect();
    const width = Math.max(0, Math.min(found.width, box.width - permission.right + box.left - 8));
    const theme = document.documentElement.matches('.dark,[data-theme="dark"]') ||
      found.composer.querySelector('[data-composer-dark="true"]') ? 'dark' : 'light';
    anchor.dataset.theme = theme;
    Object.assign(anchor.style, {
      left: `${found.left}px`,
      top: `${found.centerY}px`,
      width: `${Math.max(64, width)}px`,
      display: 'block',
    });
    // 顶层 popover 直接使用视口坐标。优先贴齐状态灯，空间不足才向左移。
    const gap = 8;
    const left = Math.max(gap, box.left);
    const right = Math.min(document.documentElement.clientWidth - gap, box.right);
    const panelWidth = Math.min(420, right - left);
    const panelLeft = Math.max(left, Math.min(found.left, right - panelWidth));
    // 超高输入框占满视口时退到精简栏上方，避免详情无处展开。
    const panelBottom = (box.top >= 120 ? box.top : found.centerY - 13) - gap;
    anchor.style.setProperty('--panel-width', `${panelWidth}px`);
    anchor.style.setProperty('--panel-height', `${Math.max(0, panelBottom - gap)}px`);
    anchor.style.setProperty('--panel-left', `${panelLeft}px`);
    anchor.style.setProperty('--panel-bottom', `${window.innerHeight - panelBottom}px`);
  }

  function outside(event) {
    if (!event.composedPath().includes(anchor)) ui.setExpanded(false);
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
      for (const task of tasks.values()) task.destroy();
      tasks.clear();
      ui.destroy();
      anchor.remove();
      delete globalThis.CodexMonitorBridge;
    },
    getState: () => ({ ...ui.getState(), subscribed: rpc.subscribed() }),
  };
  schedule();
}

start();
