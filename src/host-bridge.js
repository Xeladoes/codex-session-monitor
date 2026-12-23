/* 绑定选中会话和宿主通知。用法：const feed = createFeed(view).select(id); feed.notify(event)。
 * view 只接收数值和状态。文本仅在本地分词，输出快照不会进入测速窗口。 */
import { Tiktoken } from 'js-tiktoken/lite';
import ranks from 'js-tiktoken/ranks/o200k_base';

let encoder;
const number = value => Number.isFinite(value) && value >= 0 ? value : null;
const fields = ['contextTokens', 'contextWindow', 'threadOutputTokens', 'sessionTokens', 'cost', 'ttftMs', 'outputTokens', 'tps'];
const terminal = status => status === 'completed' || status === 'aborted';

export function createFeed(view) {
  let generation = 0;
  const history = new Map();
  function select(threadId, restore = true) {
    const epoch = ++generation;
    view.selectThread(threadId);
    let state = null, start = null, lastTime = 0, cumulative = 0, lastRevision = -1, turnTtftMs = null;
    const current = () => epoch === generation && Boolean(threadId);
    const matches = p => current() && p?.threadId === threadId;
    const known = history.get(threadId) ?? {turn:null, retired:new Set(), latestTtftMs:null};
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
        ttftMs:known.latestTtftMs ?? state?.ttftMs ?? null, outputTokens:null,
        tps:state?.tps ?? null, estimatedSpeed:state?.estimatedSpeed ?? false};
      turnTtftMs = null;
      lastTime = cumulative = 0;
      start = null;
      if (view.beginTurn) view.beginTurn(turnId);
      else view.selectThread(threadId);
      return true;
    }
    function rememberTtft(value) {
      const next = number(value);
      if (next === null) return false;
      state.ttftMs = next;
      turnTtftMs = next;
      known.latestTtftMs = next;
      return true;
    }
    function publish() {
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
        if (key === 'ttftMs') rememberTtft(p[key]);
        else state[key] = number(p[key]);
      }
      state.status = ['running','completed','aborted'].includes(p.status) ? p.status : 'unknown';
      return publish();
    }
    function notify({method, params:p}, at = Date.now()) {
      if (!matches(p) || number(at) === null || at > Date.now()+50) return false;
      const turn = p.turn?.id ?? p.turnId;
      if (method === 'turn/started') {
        if (state?.turnId === turn || !begin(turn)) return false;
        start = at;
        return publish();
      }
      if (!state && (method === 'thread/tokenUsage/updated' || method === 'item/agentMessage/delta')) {
        if (known.turn && turn !== known.turn || !begin(turn)) return false;
      }
      if (!state || turn !== state.turnId) return false;
      if (method === 'thread/tokenUsage/updated' && p.tokenUsage) {
        const u = p.tokenUsage;
        state.contextTokens = number(u.last?.totalTokens);
        state.contextWindow = number(u.modelContextWindow) || state.contextWindow;
        state.threadOutputTokens = number(u.total?.outputTokens) ?? state.threadOutputTokens;
        state.sessionTokens = number(u.total?.totalTokens ?? u.total?.total_tokens) ?? state.sessionTokens;
        state.cost = number(u.cost ?? u.total?.cost ?? p.cost) ?? state.cost;
        return publish();
      }
      // completed 可能携带宿主最终 TTFT；即使先前已收到终态快照，也允许同一轮的
      // 最终值覆盖本地首包估算，但绝不把另一轮的 TTFT 混进来（上面已校验 turnId）。
      if (method === 'turn/completed') {
        const wasTerminal = terminal(state.status);
        if (!wasTerminal) state.status = p.turn?.status === 'completed' ? 'completed' : 'aborted';
        const updated = rememberTtft(p.turn?.timeToFirstTokenMs ?? p.timeToFirstTokenMs ?? p.time_to_first_token_ms);
        if (wasTerminal && !updated) return false;
        return publish();
      }
      if (terminal(state.status)) return false;
      if (method === 'thread/compacted' || (method === 'item/completed' && p.item?.type === 'contextCompaction')) {
        state.contextTokens = null;
        return publish();
      }
      if (method !== 'item/agentMessage/delta' || typeof p.delta !== 'string' || !p.delta ||
          at < lastTime || at < (start ?? 0) || Date.now()-at > 60000) return false;
      encoder ??= new Tiktoken(ranks);
      const tokens = encoder.encode(p.delta, [], []).length;
      if (!lastTime) {
        state.estimatedSpeed = true;
        if (start !== null && turnTtftMs === null) rememberTtft(Math.round(at-start));
        publish();
      }
      lastTime = at;
      cumulative += tokens;
      const sampleState = view.pushStreamSample({threadId,turnId:turn,outputTokens:cumulative,receivedAt:at,tokens,atMs:at});
      state.outputTokens = cumulative;
      state.tps = number(sampleState?.tps) ?? state.tps;
      state.estimatedSpeed = true;
      publish();
      return true;
    }
    if (restore && known.latest && begin(known.latest.turnId)) {
      known.latestTtftMs = number(known.latestTtftMs) ?? number(known.latest.ttftMs);
      state = {...known.latest, ttftMs:known.latestTtftMs ?? known.latest.ttftMs ?? null};
      turnTtftMs = null;
      cumulative = state.outputTokens ?? 0;
      publish();
    }
    return {snapshot,notify,current};
  }
  return {select, destroy(){ generation++; history.clear(); view.destroy(); }};
}
