/* 绑定选中会话和宿主通知。用法：const feed = createFeed(view).select(id); feed.notify(event)。
 * view 只接收数值和状态。文本仅在本地分词，输出快照不会进入测速窗口。 */
import { Tiktoken } from 'js-tiktoken/lite';
import ranks from 'js-tiktoken/ranks/o200k_base';

let encoder;
const number = value => Number.isFinite(value) && value >= 0 ? value : null;
const fields = ['contextTokens', 'contextWindow', 'threadOutputTokens', 'sessionTokens', 'cost', 'outputTokens', 'tps'];
const terminal = status => status === 'completed' || status === 'aborted';
const tools = new Set(['commandExecution', 'mcpToolCall', 'dynamicToolCall', 'collabAgentToolCall',
  'fileChange', 'webSearch', 'imageGeneration', 'imageView']);
export const textMethod = 'item/agentMessage/delta';
const MAX_TEXT_GAP_MS = 2000;
// 仅当 UUIDv7 时间前缀严格前进才允许缺少 turn/started 的实时事件接续新轮。
const v7 = /^[a-f\d]{8}-[a-f\d]{4}-7[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/;
const newer = (a, b) => v7.test(a) && v7.test(b) && a.slice(0,13) > b.slice(0,13);
// 首个 delta 到达后才建词表会阻塞 renderer，使排队的后续包在同一毫秒涌入。
export function prepareTokenizer() {
  encoder ??= new Tiktoken(ranks);
}
function copyLatency(value) {
  if (!Number.isSafeInteger(value?.count) || value.count <= 0 || number(value.latestMs) === null ||
      number(value.totalMs) === null || value.totalMs < value.latestMs) return {count:0, totalMs:0, latestMs:null};
  return {count:value.count, totalMs:value.totalMs, latestMs:value.latestMs};
}

export function createFeed(view, initialSnapshot = null) {
  let generation = 0;
  const history = new Map();
  function select(threadId, restore = true) {
    const epoch = ++generation;
    view.selectThread(threadId);
    let state = null, start = null, lastTime = 0, cumulative = 0, lastRevision = -1, phase = 0;
    const active = new Set(), finished = new Set(), closedMessages = new Set();
    let awaitingStart = false;
    let lastTextAt = null, message = null, tail = '', tailTokens = 0;
    function cutStream() {
      phase++;
      message = lastTextAt = null;
      tail = '';
      tailTokens = 0;
    }
    const current = () => epoch === generation && Boolean(threadId);
    const matches = p => current() && p?.threadId === threadId;
    const initial = initialSnapshot?.threadId === threadId ? initialSnapshot : null;
    const known = history.get(threadId) ?? {turn:null, retired:new Set(), latest:initial, latency:copyLatency(initial?.latencyStats)};
    if (threadId) {
      history.delete(threadId);
      history.set(threadId, known);
      if (history.size > 128) history.delete(history.keys().next().value);
    }
    function begin(turnId) {
      if (!current() || typeof turnId !== 'string' || !turnId || known.retired.has(turnId)) return false;
      if (state?.turnId === turnId) return true;
      if (known.turn && known.turn !== turnId) known.retired.add(known.turn);
      if (known.retired.size > 128) known.retired.delete(known.retired.values().next().value);
      known.turn = turnId;
      state = {threadId, turnId, status:'running', cost:state?.cost ?? null,
        contextTokens:state?.contextTokens ?? null, contextWindow:state?.contextWindow ?? null,
        threadOutputTokens:state?.threadOutputTokens ?? null, sessionTokens:state?.sessionTokens ?? null,
        latencyStats:copyLatency(known.latency), outputTokens:null, packets:0, speedMeasured:false,
        tps:state?.tps ?? null, estimatedSpeed:state?.estimatedSpeed ?? false};
      lastTime = cumulative = 0;
      awaitingStart = false;
      start = null;
      cutStream();
      active.clear();
      finished.clear();
      closedMessages.clear();
      if (view.beginTurn) view.beginTurn(turnId);
      else view.selectThread(threadId);
      return true;
    }
    // 只认回复正文的第一个非空白字；纯推理和只有工具调用的步骤没有样本。
    function firstResponse(now) {
      if (start === null || now < start || active.size) return false;
      const stats = known.latency;
      stats.latestMs = now - start;
      stats.totalMs += stats.latestMs;
      stats.count++;
      start = null;
      return true;
    }
    function disconnect() {
      // 断线期间可能漏掉整组工具事件，不跨断线测量。
      awaitingStart = false;
      start = null;
      active.clear();
      cutStream();
    }
    function publish() {
      state.latencyStats = copyLatency(known.latency);
      known.latest = {...state};
      if (view.importSnapshot) view.importSnapshot({...state});
      else view.setSnapshot({...state}, {source:'real-host'});
      return true;
    }
    function snapshot(p, revision, allowNewTurn = false) {
      if (!matches(p) || !Number.isSafeInteger(revision) || revision <= lastRevision ||
          (state && state.turnId !== p.turnId && !allowNewTurn) || !begin(p.turnId)) return false;
      if (terminal(state.status) && p.status !== state.status) return false;
      lastRevision = revision;
      for (const key of fields) {
        if (!Object.hasOwn(p, key)) continue;
        state[key] = number(p[key]);
      }
      if (p.latencyStats) known.latency = state.latencyStats = copyLatency(p.latencyStats);
      state.status = ['running','completed','aborted'].includes(p.status) ? p.status : 'unknown';
      return publish();
    }
    function notify({method, params:p}, at = Date.now(), monoAt = globalThis.performance?.now?.() ?? at) {
      if (!matches(p) || number(at) === null || at > Date.now()+50 || number(monoAt) === null) return false;
      const turn = p.turn?.id ?? p.turnId;
      if (method === 'turn/started') {
        if (state?.turnId === turn && !awaitingStart) return false;
        if (newer(state?.turnId, turn) || !begin(turn) || terminal(state.status)) return false;
        awaitingStart = false;
        start = monoAt;
        return publish();
      }
      if (turn !== state?.turnId && (method === 'thread/tokenUsage/updated' || method === textMethod || method === 'item/started')) {
        if (known.turn && turn !== known.turn && !newer(turn, known.turn)) return false;
        if (!begin(turn)) return false;
        awaitingStart = true;
      }
      if (!state || turn !== state.turnId) return false;
      // 用量、用户消息有时先于开始通知。已有正文/工具后不再接受迟到起点。
      if (method !== 'thread/tokenUsage/updated' && p.item?.type !== 'userMessage') awaitingStart = false;
      if (method === 'thread/tokenUsage/updated' && p.tokenUsage) {
        const u = p.tokenUsage;
        state.contextTokens = number(u.last?.totalTokens);
        state.contextWindow = number(u.modelContextWindow) || state.contextWindow;
        state.threadOutputTokens = number(u.total?.outputTokens) ?? state.threadOutputTokens;
        state.sessionTokens = number(u.total?.totalTokens ?? u.total?.total_tokens) ?? state.sessionTokens;
        state.cost = number(u.cost ?? u.total?.cost ?? p.cost) ?? state.cost;
        return publish();
      }
      if (terminal(state.status)) return false;
      if (method === 'turn/completed') {
        // 整轮 timeToFirstTokenMs 与分段延迟不可混用。
        state.status = p.turn?.status === 'completed' ? 'completed' : 'aborted';
        start = null;
        active.clear();
        finished.clear();
        cutStream();
        return publish();
      }
      if (method === 'item/completed' && p.item?.type === 'agentMessage') {
        if (typeof p.item.id === 'string') closedMessages.add(p.item.id);
        if (!message || p.item.id === message) cutStream();
        return false;
      }
      if ((method === 'item/started' || method === 'item/completed') && tools.has(p.item?.type)) {
        const id = p.item.id;
        if (typeof id !== 'string' || !id || id.length > 256 || finished.has(id)) return false;
        if (method === 'item/started') {
          if (active.has(id)) return false;
          if (!active.size) cutStream();
          active.add(id);
          start = null;
          return false;
        }
        finished.add(id);
        // 未见开始的完成事件可能来自重连或乱序，不能推算前一段延迟。
        if (!active.delete(id)) { start = null; cutStream(); return false; }
        if (!active.size) { start = monoAt; cutStream(); }
        return false;
      }
      if (method === 'thread/compacted' || (method === 'item/completed' && p.item?.type === 'contextCompaction')) {
        start = null;
        cutStream();
        state.contextTokens = null;
        return publish();
      }
      if (method !== textMethod || active.size || closedMessages.has(p.itemId) || typeof p.delta !== 'string' || !p.delta ||
          at < lastTime || at < Date.now() - 60000 || (lastTextAt !== null && monoAt < lastTextAt)) return false;
      if ((message && p.itemId && p.itemId !== message) ||
          (lastTextAt !== null && monoAt - lastTextAt > MAX_TEXT_GAP_MS)) cutStream();
      if (lastTextAt === null && !p.delta.trim()) return false;
      firstResponse(monoAt);
      message = p.itemId ?? message;
      prepareTokenizer();
      // 首包只建立基线。后续在内存中拼接短片段再分词，避免拆包把一个词算成多个 token。
      tail += p.delta;
      const size = encoder.encode(tail, [], []).length;
      cumulative += size - tailTokens;
      tailTokens = size;
      if (lastTextAt === null || tail.length >= 1024) { tail = ''; tailTokens = 0; }
      lastTime = at;
      lastTextAt = monoAt;
      const sampleState = view.pushStreamSample({threadId,turnId:turn,phase,outputTokens:cumulative,receivedAt:at,monoAt});
      state.outputTokens = cumulative;
      state.packets = (state.packets ?? 0) + 1;
      if (sampleState?.measured) state.speedMeasured = true;
      state.tps = number(sampleState?.tps) ?? state.tps;
      state.estimatedSpeed = true;
      publish();
      return true;
    }
    if (restore && known.latest && begin(known.latest.turnId)) {
      state = {...known.latest, latencyStats:copyLatency(known.latency)};
      start = null;
      cumulative = state.outputTokens ?? 0;
      publish();
    }
    return {snapshot,notify,current,disconnect};
  }
  return {select, destroy(){ generation++; history.clear(); view.destroy(); }};
}
