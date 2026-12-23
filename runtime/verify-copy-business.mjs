#!/usr/bin/env node
/**
 * 功能：只检查正在运行的真实 Codex 复制版 renderer，绝不创建 composer、surface、RPC
 *       事件或演示界面。
 * 使用：CODEX_MONITOR_CDP_PORT=19229 node runtime/verify-copy-business.mjs
 * 结果：
 *   - realComposerAvailable=true：发现官方真实 thread composer，可继续人工验收；
 *   - realComposerAvailable=false：复制版当前没有真实 composer（通常是登录页），
 *     明确返回未验收，不伪造“业务通过”。
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import crypto from 'node:crypto';
import { chromium } from 'playwright-core';

const root = path.resolve(new URL('..', import.meta.url).pathname);
const port = Number(process.env.CODEX_MONITOR_CDP_PORT || 19229);
const output = path.join(root, 'staging/26.1212.42035-copy/real-renderer-evidence.json');
const expectedAppSha = '3c732c6c3c06a99f621e86d8700c2c44062ab2cfb47a8d1f33bd16941cbdfe05';
const appPath = path.join(root, 'staging/26.1212.42035-copy/resources/app.asar');

const evidence = {
  schema: 'codex-monitor-real-renderer-evidence/v1',
  checkedAt: new Date().toISOString(),
  build: '26.1212.42035',
  cdpPort: port,
  copyOnly: true,
  appAsarSha256: null,
  expectedAppAsarSha256: expectedAppSha,
  syntheticSurfaceCreated: false,
  syntheticComposerCreated: false,
  syntheticRpcSent: false,
  realComposerAvailable: false,
  monitorMountedInRealLeadingControls: false,
  realComposerCount: 0,
  monitorCount: 0,
  monitorSubscribed: false,
  monitorState: null,
  targetUrl: null,
  targetTitle: null,
  notes: [],
};

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

try {
  evidence.appAsarSha256 = sha256(appPath);
  if (evidence.appAsarSha256 !== expectedAppSha) throw new Error('staged app.asar SHA mismatch');
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  try {
    const pages = browser.contexts().flatMap(context => context.pages());
    const page = pages.find(item => /^app:\/\//i.test(item.url())) ?? pages[0];
    if (!page) throw new Error('没有可检查的复制版 renderer target');
    evidence.targetUrl = page.url();
    evidence.targetTitle = await page.title();
    const probe = await page.evaluate(() => {
      const roots = [...document.querySelectorAll('[data-codex-composer-root][data-composer-placement="thread"]')]
        .filter(root => root instanceof HTMLElement && root.checkVisibility?.({visibilityProperty: true}) !== false);
      const monitors = [...document.querySelectorAll('codex-session-monitor[data-codex-monitor="runtime"]')];
      const fixtureNodes = document.querySelectorAll(
        '[data-codex-monitor-business-surface-fixture-unique-7f3e], [data-business-composer], [data-business-rpc-fixture]');
      const mounted = monitors.filter(node => node.parentElement?.matches('[data-composer-leading-controls]'));
      const monitorState = globalThis.CodexMonitorBridge?.getState?.() ?? null;
      return {
        realComposerCount: roots.length,
        monitorCount: monitors.length,
        mountedInRealLeadingControls: mounted.length,
        monitorState,
        fixtureNodeCount: fixtureNodes.length,
        started: globalThis.__codexMonitorStarted === true,
        adapterStatus: globalThis.__codexMonitorAdapter?.status?.() ?? 'unknown',
        bodyText: document.body?.innerText?.slice(0, 160) ?? '',
      };
    });
    evidence.realComposerCount = probe.realComposerCount;
    evidence.monitorCount = probe.monitorCount;
    evidence.monitorMountedInRealLeadingControls = probe.mountedInRealLeadingControls === probe.realComposerCount && probe.realComposerCount > 0;
    evidence.realComposerAvailable = probe.realComposerCount > 0;
    evidence.monitorState = probe.monitorState;
    evidence.monitorSubscribed = probe.monitorState?.subscribed === true;
    evidence.syntheticSurfaceCreated = probe.fixtureNodeCount > 0;
    evidence.syntheticComposerCreated = probe.fixtureNodeCount > 0;
    evidence.notes.push(`monitorStarted=${probe.started}`);
    evidence.notes.push(`adapterStatus=${probe.adapterStatus}`);
    evidence.notes.push(`monitorSubscribed=${evidence.monitorSubscribed}`);
    evidence.notes.push(`bodyText=${JSON.stringify(probe.bodyText)}`);
    if (probe.fixtureNodeCount > 0) throw new Error('检测到禁止的 synthetic fixture 节点');
    if (!evidence.realComposerAvailable) {
      evidence.notes.push('当前复制版没有真实 thread composer；通常表示尚未登录，业务 UI 未验收。');
    } else if (!evidence.monitorSubscribed) {
      throw new Error('真实 composer 已出现，但监控未订阅官方本地通知流');
    }
  } finally {
    await browser.close();
  }
} catch (error) {
  evidence.error = `${error?.name || 'Error'}: ${error?.message || error}`;
  evidence.notes.push('未创建任何 synthetic surface、composer 或 RPC。');
  fs.mkdirSync(path.dirname(output), { recursive: true, mode: 0o700 });
  fs.writeFileSync(output, `${JSON.stringify(evidence, null, 2)}\n`, { mode: 0o600 });
  console.error(JSON.stringify(evidence, null, 2));
  process.exitCode = 1;
}

fs.mkdirSync(path.dirname(output), { recursive: true, mode: 0o700 });
fs.writeFileSync(output, `${JSON.stringify(evidence, null, 2)}\n`, { mode: 0o600 });
console.log(JSON.stringify(evidence, null, 2));
if (!evidence.error && !evidence.realComposerAvailable) process.exitCode = 2;
