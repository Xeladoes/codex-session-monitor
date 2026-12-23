#!/usr/bin/env node
/**
 * 功能：Codex Session Monitor 外置运行时注入代理。
 * 使用：node runtime/agent.mjs --port 19229 --log /path/agent.jsonl
 * 输入：仅连接本机 CDP HTTP/WebSocket 端口，读取外置 adapter 和 bundle。
 * 输出：将外置监控脚本注入已允许的 Codex renderer；不修改 app.asar，不访问凭据。
 * 安全边界：只绑定/访问 127.0.0.1；只接受标题或 URL 含 Codex/ChatGPT 的页面；
 *            端口、bundle、adapter 均由启动命令显式提供。
 */
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import crypto from 'node:crypto';
import process from 'node:process';
import { URL } from 'node:url';

const args = new Map();
for (let i = 2; i < process.argv.length; i += 1) {
  if (process.argv[i]?.startsWith('--')) args.set(process.argv[i].slice(2), process.argv[i + 1]);
}
const port = Number(args.get('port') || 9229);
const adapterPath = args.get('adapter') || new URL('./adapter-26.1212.42035.js', import.meta.url).pathname;
const bundlePath = args.get('bundle') || new URL('../dist/codex-session-monitor.js', import.meta.url).pathname;
const logPath = args.get('log') || null;
const adapterVersion = /adapter-(\d+\.\d+\.\d+)\.js$/.exec(adapterPath)?.[1] || 'unknown';
const adapterSource = fs.readFileSync(adapterPath, 'utf8');
const bundleSource = fs.readFileSync(bundlePath, 'utf8');
const injectedSource = `(()=>{
  if (globalThis.__codexMonitorStarted === true || globalThis.__codexMonitorInjectionPending === true) return;
  globalThis.__codexMonitorInjectionPending = true;
  const run = () => {
    if (globalThis.__codexMonitorStarted === true) {
      delete globalThis.__codexMonitorInjectionPending;
      return;
    }
    try { ${adapterSource}\n${bundleSource} }
    catch (e) { console.error('[codex-monitor] injection failed', e?.name); }
    finally { delete globalThis.__codexMonitorInjectionPending; }
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run, {once:true});
  else run();
})()`;

let nextId = 0;
const installed = new Map();
let stopped = false;
let reconnectTimer;

function log(event, fields = {}) {
  const row = JSON.stringify({ at: new Date().toISOString(), event, ...fields });
  console.log(row);
  if (logPath) fs.appendFileSync(logPath, row + '\n', { mode: 0o600 });
}

function encodeClientFrame(text) {
  const payload = Buffer.from(text);
  const mask = crypto.randomBytes(4);
  let header;
  if (payload.length < 126) header = Buffer.from([0x81, 0x80 | payload.length]);
  else if (payload.length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(payload.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(payload.length), 2);
  }
  const masked = Buffer.from(payload);
  for (let i = 0; i < masked.length; i += 1) masked[i] ^= mask[i % 4];
  return Buffer.concat([header, mask, masked]);
}

function decodeFrames(buffer, onMessage) {
  let rest = buffer;
  while (rest.length >= 2) {
    const first = rest[0];
    const second = rest[1];
    const opcode = first & 0x0f;
    const masked = (second & 0x80) !== 0;
    let length = second & 0x7f;
    let offset = 2;
    if (length === 126) {
      if (rest.length < 4) break;
      length = rest.readUInt16BE(2);
      offset = 4;
    } else if (length === 127) {
      if (rest.length < 10) break;
      const longLength = rest.readBigUInt64BE(2);
      if (longLength > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('CDP frame too large');
      length = Number(longLength);
      offset = 10;
    }
    if (masked) offset += 4;
    if (rest.length < offset + length) break;
    let payload = Buffer.from(rest.subarray(offset, offset + length));
    if (masked) {
      const mask = rest.subarray(offset - 4, offset);
      for (let i = 0; i < payload.length; i += 1) payload[i] ^= mask[i % 4];
    }
    if (opcode === 0x1) onMessage(payload.toString('utf8'));
    rest = rest.subarray(offset + length);
  }
  return rest;
}

class CdpSocket {
  constructor(wsUrl) {
    this.url = new URL(wsUrl);
    this.socket = null;
    this.buffer = Buffer.alloc(0);
    this.pending = new Map();
    this.opened = false;
    this.closed = false;
  }

  async open() {
    if (this.opened) return;
    const key = crypto.randomBytes(16).toString('base64');
    const host = this.url.hostname || '127.0.0.1';
    const portNumber = Number(this.url.port || 80);
    this.socket = net.connect({ host, port: portNumber });
    await new Promise((resolve, reject) => {
      let response = Buffer.alloc(0);
      let handshakeDone = false;
      const fail = (error) => { if (!handshakeDone) reject(error); };
      this.socket.once('error', fail);
      this.socket.once('connect', () => {
        const request = [
          `GET ${this.url.pathname || '/'}${this.url.search || ''} HTTP/1.1`,
          `Host: ${host}:${portNumber}`,
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Key: ${key}`,
          'Sec-WebSocket-Version: 13',
          '',
          '',
        ].join('\r\n');
        this.socket.write(request);
      });
      const onData = (chunk) => {
        response = Buffer.concat([response, chunk]);
        const marker = response.indexOf('\r\n\r\n');
        if (marker < 0) return;
        const header = response.subarray(0, marker).toString('latin1');
        const accept = header.match(/^Sec-WebSocket-Accept:\s*(.+)$/im)?.[1]?.trim();
        const expected = crypto.createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
        if (!/^HTTP\/1\.1 101 /i.test(header) || accept !== expected) {
          fail(new Error('invalid CDP websocket handshake'));
          this.socket.destroy();
          return;
        }
        handshakeDone = true;
        this.opened = true;
        this.socket.removeListener('data', onData);
        this.socket.on('data', (data) => this.onData(data));
        this.socket.on('close', () => this.close(new Error('CDP websocket closed')));
        this.socket.on('error', (error) => this.close(error));
        resolve();
        const leftover = response.subarray(marker + 4);
        if (leftover.length) this.onData(leftover);
      };
      this.socket.on('data', onData);
      this.socket.once('close', () => fail(new Error('CDP websocket closed during handshake')));
      this.socket.setTimeout(8000, () => { this.socket.destroy(new Error('CDP websocket handshake timeout')); });
    });
  }

  onData(data) {
    if (this.closed) return;
    this.buffer = decodeFrames(Buffer.concat([this.buffer, data]), (raw) => {
      let message;
      try { message = JSON.parse(raw); } catch { return; }
      if (!message.id || !this.pending.has(message.id)) return;
      const pending = this.pending.get(message.id);
      this.pending.delete(message.id);
      if (message.error) pending.reject(new Error(message.error.message || 'CDP error'));
      else pending.resolve(message.result);
    });
  }

  request(method, params = {}) {
    if (this.closed || !this.socket) return Promise.reject(new Error('CDP socket is closed'));
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`CDP request timeout: ${method}`));
      }, 8000);
      this.pending.set(id, {
        resolve: (value) => { clearTimeout(timer); resolve(value); },
        reject: (error) => { clearTimeout(timer); reject(error); },
      });
      this.socket.write(encodeClientFrame(JSON.stringify({ id, method, params })));
    });
  }

  close(error = new Error('CDP websocket closed')) {
    if (this.closed) return;
    this.closed = true;
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
    try { this.socket?.destroy(); } catch { /* best effort */ }
  }
}

function isCodexTarget(target) {
  const typeAllowed = /^(page|webview|background_page)$/.test(String(target.type || ''));
  if (!typeAllowed || !target.webSocketDebuggerUrl) return false;
  const url = String(target.url || '');
  const title = String(target.title || '');
  // Codex 的 renderer 可能使用不含产品名的 app:// URL；该端口由 wrapper
  // 专门绑定给 Codex，因此 app:/codex: 页面按 target type 接受，不再依赖 title。
  if (/^(app|codex):/i.test(url)) return true;
  return /^(https?|file):/i.test(url) && /(codex|chatgpt)/i.test(`${url} ${title}`);
}

async function pageHasMonitor(socket) {
  const result = await socket.request('Runtime.evaluate', {
    expression: 'globalThis.__codexMonitorStarted === true || globalThis.__codexMonitorInjectionPending === true',
    returnByValue: true,
    awaitPromise: false,
  });
  return result?.result?.value === true;
}

async function injectTarget(target) {
  if (!isCodexTarget(target)) return;
  const targetKey = target.webSocketDebuggerUrl;
  const current = installed.get(target.id);
  if (current?.targetKey === targetKey) {
    const probe = new CdpSocket(target.webSocketDebuggerUrl);
    try {
      await probe.open();
      if (await pageHasMonitor(probe)) return;
      log('target-reinject', { targetId: target.id, reason: 'monitor-marker-missing', reusedScript: Boolean(current.scriptId) });
    } catch (error) {
      installed.delete(target.id);
      log('target-reprobe-failed', { targetId: target.id, name: error.name, message: String(error.message).slice(0, 160) });
    } finally {
      probe.close();
    }
  }
  const socket = new CdpSocket(target.webSocketDebuggerUrl);
  await socket.open();
  try {
    await socket.request('Page.enable');
    let scriptId = current?.targetKey === targetKey ? current.scriptId : null;
    if (!scriptId) {
      try {
        const registered = await socket.request('Page.addScriptToEvaluateOnNewDocument', { source: injectedSource, runImmediately: true });
        scriptId = registered?.identifier || scriptId;
      } catch (error) {
        log('cdp-runImmediately-unsupported', { targetId: target.id, message: String(error.message).slice(0, 160) });
        const registered = await socket.request('Page.addScriptToEvaluateOnNewDocument', { source: injectedSource });
        scriptId = registered?.identifier || scriptId;
      }
    } else {
      log('target-reuse-new-document-script', { targetId: target.id, scriptId });
    }
    await socket.request('Runtime.evaluate', { expression: injectedSource, awaitPromise: false, returnByValue: true });
    installed.set(target.id, { targetKey, scriptId, injectedAt: Date.now() });
    log('target-injected', { targetId: target.id, targetType: target.type, urlKind: target.url?.split(':')[0] || 'unknown', adapter: adapterVersion, reusedScript: Boolean(current?.targetKey === targetKey && current.scriptId) });
  } finally {
    socket.close();
  }
}

async function scan() {
  if (stopped) return;
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(2000) });
    if (!response.ok) throw new Error(`CDP HTTP ${response.status}`);
    const targets = await response.json();
    const live = new Set(targets.map((target) => target.id));
    for (const targetId of installed.keys()) {
      if (!live.has(targetId)) {
        installed.delete(targetId);
        log('target-forgotten', { targetId });
      }
    }
    for (const target of targets) {
      injectTarget(target).catch((error) => log('inject-error', { targetId: target.id, name: error.name, message: String(error.message).slice(0, 160) }));
    }
  } catch (error) {
    log('cdp-unavailable', { name: error.name, message: String(error.message).slice(0, 160) });
  }
  reconnectTimer = setTimeout(scan, 1500).unref();
}

const server = http.createServer((request, response) => {
  if (request.url === '/health' || request.url === '/status') {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ ok: true, adapter: adapterVersion, cdpPort: port, injectedTargets: installed.size }));
    return;
  }
  response.writeHead(404);
  response.end();
});
server.listen(0, '127.0.0.1', () => log('agent-ready', { cdpPort: port, healthPort: server.address().port, adapter: adapterVersion }));
process.on('SIGINT', () => { stopped = true; clearTimeout(reconnectTimer); server.close(); process.exit(0); });
process.on('SIGTERM', () => { stopped = true; clearTimeout(reconnectTimer); server.close(); process.exit(0); });
scan();
