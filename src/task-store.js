/* 后台数值存储：按 threadId 读取，原子保存快照和曲线，不占用宿主 localStorage。 */
const DB = 'codex-session-monitor';
const STORE = 'tasks';

function legacy(id) {
  const read = key => {
    try { return JSON.parse(localStorage.getItem(`codex-monitor:${key}:${id}`)); }
    catch { return null; }
  };
  let snapshot = read('state:v4');
  if (snapshot?.threadId !== id) {
    const old = read('state:v2');
    // 老版整轮延迟和包含工具耗时的速度不能混进新口径。
    snapshot = old?.threadId === id ? {threadId:id, turnId:old.turnId, status:old.status,
      contextTokens:old.contextTokens, contextWindow:old.contextWindow, sessionTokens:old.sessionTokens,
      threadOutputTokens:old.threadOutputTokens, cost:old.cost, outputTokens:old.outputTokens} : null;
  }
  const speed = read('speed:v2');
  return {snapshot, speed: Number.isFinite(speed?.last) && speed.last > 0 &&
    Number.isSafeInteger(speed.tokens) && speed.tokens > 0 && Number.isFinite(speed.ms) && speed.ms > 0 ? speed : null};
}

export function openTaskStore() {
  let db = null, closed = false;
  const ready = new Promise(resolve => {
    let done = false;
    const finish = value => {
      if (done || closed) { value?.close(); resolve(); return; }
      done = true;
      clearTimeout(timeout);
      db = value;
      resolve();
    };
    const timeout = setTimeout(() => finish(null), 2000);
    try {
      const request = indexedDB.open(DB, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      request.onerror = request.onblocked = () => finish(null);
      request.onsuccess = () => finish(request.result);
    } catch { finish(null); }
  });
  const fallback = new Map();
  return {
    async load(id) {
      await ready;
      if (fallback.has(id)) return fallback.get(id);
      if (!db || closed) return legacy(id);
      return new Promise(resolve => {
        try {
          const request = db.transaction(STORE).objectStore(STORE).get(id);
          request.onsuccess = () => resolve(request.result?.snapshot?.threadId === id ? request.result : legacy(id));
          request.onerror = () => resolve(legacy(id));
        } catch { resolve(legacy(id)); }
      });
    },
    save(id, snapshot, speed) {
      const record = {snapshot, speed};
      function remember() {
        fallback.set(id, record);
        if (fallback.size > 128) fallback.delete(fallback.keys().next().value);
      }
      if (!db || closed) return remember();
      try {
        const tx = db.transaction(STORE, 'readwrite');
        tx.onabort = remember;
        tx.oncomplete = () => fallback.delete(id);
        tx.objectStore(STORE).put(record, id);
      } catch { remember(); }
    },
    close() { closed = true; db?.close(); },
  };
}
