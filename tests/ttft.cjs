/* 功能：验证 TTFT 按 task 保留、切换隔离及首包/完成事件更新。
 * 使用：node tests/ttft.cjs；仅驱动 host-bridge，不启动 Codex、不修改安装版本。
 */
const assert = require('node:assert/strict');

(async () => {
  const {createFeed} = await import('../src/host-bridge.js');
  const A = '00000000-0000-4000-8000-000000000001';
  const B = '00000000-0000-4000-8000-000000000002';
  const realNow = Date.now;
  const base = realNow();
  let now = base;
  Date.now = () => now;
  const snapshots = [];
  const samples = [];
  let current = null;
  const view = {
    selectThread() {},
    importSnapshot(snapshot) {
      current = {...snapshot};
      snapshots.push(current);
    },
    pushStreamSample(sample) {
      samples.push({...sample});
      return {tps: 12};
    },
    destroy() {},
  };
  const api = createFeed(view);
  let selected = api.select(A);
  const send = (method, threadId, turnId, at, extra = {}) => {
    now = at;
    return selected.notify({method, params: {threadId, turnId, turn: {id: turnId, status: 'completed'}, ...extra}}, at);
  };
  try {
    send('turn/started', A, 'a1', base);
    send('item/agentMessage/delta', A, 'a1', base + 100, {delta: 'a'});
    assert.equal(current.ttftMs, 100, 'A 首包计算 TTFT');
    send('turn/completed', A, 'a1', base + 200, {turn: {id: 'a1', status: 'completed', timeToFirstTokenMs: 123}});
    assert.equal(current.ttftMs, 123, 'A completed 宿主值覆盖首包估算');

    selected = api.select(B);
    send('turn/started', B, 'b1', base + 300);
    send('item/agentMessage/delta', B, 'b1', base + 350, {delta: 'b'});
    assert.equal(current.ttftMs, 50, 'B 使用自己的 TTFT');

    selected = api.select(A);
    assert.equal(current.ttftMs, 123, '切回 A 后恢复 A 的 TTFT');
    send('turn/started', A, 'a2', base + 1000);
    assert.equal(current.ttftMs, 123, 'A 新 turn 首包前保留旧 TTFT');
    send('item/agentMessage/delta', A, 'a2', base + 1100, {delta: 'c'});
    assert.equal(current.ttftMs, 100, 'A 新 turn 首包到达后更新 TTFT');
    send('turn/completed', A, 'a2', base + 1200, {turn: {id: 'a2', status: 'completed', timeToFirstTokenMs: 77}});
    assert.equal(current.ttftMs, 77, 'A completed 宿主值再次更新');

    selected = api.select(B);
    assert.equal(current.ttftMs, 50, 'B 不串入 A 的 TTFT');
    send('turn/started', B, 'b2', base + 2000);
    assert.equal(current.ttftMs, 50, 'B 新 turn 首包前保留 B 的 TTFT');
    send('turn/completed', B, 'b2', base + 2100, {turn: {id: 'b2', status: 'completed', timeToFirstTokenMs: 88}});
    assert.equal(current.ttftMs, 88, 'B 无首包时由 completed 宿主值更新');

    assert.equal(samples.length, 3, '只有三次 delta 进入测速样本，turn/started/completed 不计入 tok/s');
    assert.deepEqual(samples.map(sample => sample.threadId), [A, B, A]);
    assert.ok(snapshots.length >= 10);
    console.log('PASS: task TTFT persistence, switching isolation, first-token/completed updates, no tok/s contamination');
  } finally {
    api.destroy();
    Date.now = realNow;
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
