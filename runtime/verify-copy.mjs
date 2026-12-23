#!/usr/bin/env node
/**
 * 功能：在隔离 profile 中启动最新版 Codex 复制版和外置 monitor agent，记录隐私安全的启动/CDP/注入证据。
 * 使用：node runtime/verify-copy.mjs；可用 CODEX_MONITOR_CDP_PORT 覆盖本机端口。
 * 边界：只启动 staging/26.1212.42035-copy，不读取或复制正式凭据，不写入 /usr/lib/chatgpt。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import process from 'node:process';
import crypto from 'node:crypto';

const root = path.resolve(new URL('..', import.meta.url).pathname);
const stage = path.join(root, 'staging/26.1212.42035-copy');
const runId = `${Date.now()}-${process.pid}`;
const profile = path.join(stage, 'profile', `run-${runId}`);
const port = Number(process.env.CODEX_MONITOR_CDP_PORT || 19229);
const logPath = path.join(stage, 'runtime-agent.jsonl');
const evidencePath = path.join(stage, 'runtime-evidence.json');
const appPath = path.join(stage, 'resources/app.asar');
const expected = '3c732c6c3c06a99f621e86d8700c2c44062ab2cfb47a8d1f33bd16941cbdfe05';
const sha = crypto.createHash('sha256').update(fs.readFileSync(appPath)).digest('hex');
if (sha !== expected) throw new Error('staged app.asar SHA mismatch; refusing to start');
fs.mkdirSync(profile, { recursive: true, mode: 0o700 });
fs.writeFileSync(logPath, '', { mode: 0o600 });

let app;
let agent;
function stopChild(child, group = false) {
  if (!child?.pid) return;
  try { process.kill(group ? -child.pid : child.pid, 'SIGTERM'); } catch { /* already exited */ }
}
function exactProcessIds() {
  const copied = path.join(stage, 'ChatGPT');
  const stagePrefix = `${stage}${path.sep}`;
  const agentScript = path.join(root, 'runtime/agent.mjs');
  const ids = [];
  for (const name of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(name) || Number(name) === process.pid) continue;
    try {
      const argv = fs.readFileSync(`/proc/${name}/cmdline`).toString().split('\0');
      const command = argv.join(' ');
      // Chromium 的 app-server/renderer 不是 ChatGPT 可执行文件本身，
      // 也必须按 staging 路径回收；匹配 staging 绝不触及正式 /usr/lib/chatgpt。
      if (argv[0] === copied || argv[1] === agentScript || command.includes(stagePrefix)) ids.push(Number(name));
    } catch { /* process exited during scan */ }
  }
  return ids;
}
async function cleanup() {
  stopChild(agent);
  stopChild(app, true);
  for (const pid of exactProcessIds()) { try { process.kill(pid, 'SIGTERM'); } catch {} }
  await new Promise((resolve) => setTimeout(resolve, 700));
  for (const pid of exactProcessIds()) { try { process.kill(pid, 'SIGKILL'); } catch {} }
}

const started = new Date().toISOString();
let cdpReady = false;
let targetCount = 0;
let injectedCount = 0;
let adapterStatus = 'not-observed';
let appExit = null;
let agentExit = null;
try {
  app = spawn(path.join(root, 'runtime/launch-copy.sh'), [], {
    cwd: root,
    env: { ...process.env, CODEX_MONITOR_CDP_PORT: String(port), CODEX_MONITOR_COPY_PROFILE: profile },
    stdio: 'ignore',
    detached: true,
  });
  agent = spawn(process.execPath, [path.join(root, 'runtime/agent.mjs'), '--port', String(port), '--log', logPath], {
    cwd: root,
    stdio: 'ignore',
  });
  app.once('exit', (code, signal) => { appExit = { code, signal }; });
  agent.once('exit', (code, signal) => { agentExit = { code, signal }; });
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1500) });
      if (res.ok) {
        cdpReady = true;
        const targets = await res.json();
        targetCount = targets.filter((target) => /^(page|webview|background_page)$/.test(target.type)).length;
        const records = fs.readFileSync(logPath, 'utf8').trim().split('\n').filter(Boolean).map((row) => JSON.parse(row));
        injectedCount = records.filter((row) => row.event === 'target-injected').length;
        if (injectedCount) {
          adapterStatus = 'runtime-injected; bridge availability not asserted';
          break;
        }
      }
    } catch { /* copy is still starting; keep polling */ }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
} finally {
  const evidence = {
    schema: 'codex-monitor-runtime-evidence/v1',
    startedAt: started,
    completedAt: new Date().toISOString(),
    build: '26.1212.42035',
    appAsarSha256: sha,
    officialAppAsarSha256: expected,
    copyOnly: true,
    isolatedProfile: true,
    profile: path.relative(root, profile),
    cdpPort: port,
    cdpReady,
    targetCount,
    injectedCount,
    adapterStatus,
    syntheticEvents: false,
    loginOrManualActionAttempted: false,
    appExit,
    agentExit,
    agentLog: path.relative(root, logPath),
  };
  fs.writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`, { mode: 0o600 });
  console.log(JSON.stringify(evidence, null, 2));
  await cleanup();
}
process.exitCode = cdpReady && injectedCount > 0 ? 0 : 1;
