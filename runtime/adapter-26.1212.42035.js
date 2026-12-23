/* Version adapter contract for Codex Desktop 26.1212.42035.
 *
 * This release does not expose the old patched `__codexMonitorRpc` global.
 * The official renderer keeps the local app-server host in the React root;
 * its existing local `host.rpc` is an official RpcStub and its `.subscribe(...)`
 * method is the renderer notification subscription surface. React can expose an
 * unresolved RpcPromise before the RpcStub, so the adapter must prefer the
 * resolved RpcStub. We only locate that existing host object. We do not create a surface,
 * synthetic composer, RPC server, or synthetic event.
 */
(() => {
  const adapter = {
    version: '26.1212.42035',
    bridgeGlobal: '__codexMonitorRpc',
    hostGlobal: '__codexMonitorRpcHost',
    _cached: null,
    _isBridge(value) {
      return typeof value?.subscribe === 'function';
    },
    // Electron 26.1212 exposes two host-shaped values while React is settling:
    // an unresolved RpcPromise and the actual local RpcStub. Only the latter
    // can call the notification subscription method; do not cache the former.
    _isOfficialRpcStub(value) {
      if (!this._isBridge(value)) return false;
      try { return String(value) === '[object RpcStub]'; } catch { return false; }
    },
    _walkObject(value, depth, state) {
      if (state.found || !value || typeof value !== 'object' || depth > 32 ||
          state.objects >= 50000 || state.seen.has(value)) return;
      state.seen.add(value);
      state.objects += 1;
      let keys;
      try { keys = Object.getOwnPropertyNames(value).slice(0, 180); } catch { return; }
      if (value.hostId === 'local' && typeof value.rpc === 'function' && this._isBridge(value.rpc)) {
        if (this._isOfficialRpcStub(value.rpc)) {
          state.found = value.rpc;
          return;
        }
        // Keep a non-preferred candidate only as a last-resort compatibility
        // fallback. Continue walking: the same React tree can also contain the
        // resolved RpcStub, and it must win over this RpcPromise.
        state.fallback ??= value.rpc;
      }
      for (const key of keys) {
        if (key === 'return' || key === 'child' || key === 'sibling' ||
            key === 'alternate' || key === 'stateNode') continue;
        let child;
        try { child = value[key]; } catch { continue; }
        if (child && typeof child === 'object') this._walkObject(child, depth + 1, state);
        if (state.found) return;
      }
    },
    _walkFiber(fiber, depth, state) {
      if (state.found || !fiber || depth > 100 || state.fibers >= 10000) return;
      state.fibers += 1;
      for (const key of ['memoizedProps', 'pendingProps', 'memoizedState', 'dependencies', 'updateQueue']) {
        let value;
        try { value = fiber[key]; } catch { continue; }
        if (value && typeof value === 'object') this._walkObject(value, 0, state);
        if (state.found) return;
      }
      this._walkFiber(fiber.child, depth + 1, state);
      this._walkFiber(fiber.sibling, depth, state);
    },
    findBridge() {
      const direct = globalThis[this.bridgeGlobal];
      const host = globalThis[this.hostGlobal];
      if (host !== undefined && host !== 'local') return null;
      if (this._isBridge(direct)) {
        this._cached = direct;
        return direct;
      }
      if (this._isOfficialRpcStub(this._cached)) return this._cached;
      const root = globalThis.__codexRoot?._internalRoot?.current;
      if (!root) return null;
      const state = {seen: new WeakSet(), objects: 0, fibers: 0, found: null, fallback: null};
      this._walkFiber(root, 0, state);
      const resolved = state.found ?? state.fallback;
      if (this._isBridge(resolved)) this._cached = resolved;
      return this._cached;
    },
    status() { return this.findBridge() ? 'bridge-ready' : 'bridge-unavailable'; },
  };
  Object.defineProperty(globalThis, '__codexMonitorAdapter', {value: adapter, configurable: true});
})();
