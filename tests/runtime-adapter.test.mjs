import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

test('26.1212 adapter is fail-closed and only accepts local subscription bridge', () => {
  const source = fs.readFileSync(new URL('../runtime/adapter-26.1212.42035.js', import.meta.url), 'utf8');
  const context = {globalThis:null}; context.globalThis=context;
  vm.runInNewContext(source, context);
  assert.equal(context.__codexMonitorAdapter.version, '26.1212.42035');
  assert.equal(context.__codexMonitorAdapter.status(), 'bridge-unavailable');
  context.__codexMonitorRpc = {subscribe(){}};
  assert.equal(context.__codexMonitorAdapter.status(), 'bridge-ready');
  context.__codexMonitorRpcHost = 'remote';
  assert.equal(context.__codexMonitorAdapter.status(), 'bridge-unavailable');
  delete context.__codexMonitorRpc;
  delete context.__codexMonitorRpcHost;
  const rpc = {subscribe(){}};
  context.__codexRoot = {_internalRoot: {current: {
    memoizedProps: null, pendingProps: null, memoizedState: {client: {hostId: 'local', rpc}},
    dependencies: null, updateQueue: null, child: null, sibling: null,
  }}};
  assert.equal(context.__codexMonitorAdapter.status(), 'bridge-ready');
  assert.equal(typeof context.__codexMonitorAdapter.findBridge()?.subscribe, 'function');
});

test('26.1212 adapter prefers resolved RpcStub over an earlier RpcPromise candidate', () => {
  const source = fs.readFileSync(new URL('../runtime/adapter-26.1212.42035.js', import.meta.url), 'utf8');
  const context = {globalThis:null}; context.globalThis=context;
  vm.runInNewContext(source, context);
  const unresolved = function unresolved() {}; unresolved.subscribe = () => {}; unresolved.toString = () => '[object RpcPromise]';
  const resolved = function resolved() {}; resolved.subscribe = () => {}; resolved.toString = () => '[object RpcStub]';
  context.__codexRoot = {_internalRoot: {current: {
    memoizedProps: null,
    pendingProps: null,
    memoizedState: {first: {hostId: 'local', rpc: unresolved}, second: {hostId: 'local', rpc: resolved}},
    dependencies: null,
    updateQueue: null,
    child: null,
    sibling: null,
  }}};
  assert.equal(context.__codexMonitorAdapter.findBridge(), resolved);
});
