/* 功能：验证主会话和 subagent 同时存在时各自显示独立监控栏。
 * 使用：在项目根目录运行 node tests/multi-composer.cjs。 */
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');

(async () => {
  const browser = await chromium.launch({executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome', headless: true});
  try {
    const page = await browser.newPage({viewport: {width: 1700, height: 900}});
    const A = '00000000-0000-4000-8000-000000000001';
    const B = '00000000-0000-4000-8000-000000000002';
    const bundle = process.argv[2] || 'dist/codex-session-monitor.js';
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto('data:text/html,' + encodeURIComponent(`
      <section data-codex-composer-root data-composer-placement="thread"
        style="position:fixed;left:24px;bottom:16px;width:720px;height:100px">
        <div data-above-composer-conversation-id="${A}"></div>
        <div data-composer-leading-controls style="position:absolute;left:0;right:0;bottom:0;height:40px">
          <button data-composer-navigation-target="permissions" style="position:absolute;left:40px;bottom:10px;width:100px;height:24px">完全访问</button>
        </div>
        <button style="position:absolute;right:10px;bottom:10px;width:70px;height:24px">发送</button>
      </section>
      <section data-codex-composer-root data-composer-placement="thread"
        style="position:fixed;right:24px;bottom:16px;width:720px;height:100px">
        <div data-above-composer-conversation-id="${B}"></div>
        <div data-composer-leading-controls style="position:absolute;left:0;right:0;bottom:0;height:40px">
          <button data-composer-navigation-target="permissions" style="position:absolute;left:40px;bottom:10px;width:100px;height:24px">完全访问</button>
        </div>
        <button style="position:absolute;right:10px;bottom:10px;width:70px;height:24px">发送</button>
      </section>`));
    await page.addInitScript(() => {
      window.__codexMonitorRpc = {subscribe({listener}) { window.metricListener = listener; return () => {}; }};
    });
    await page.reload();
    await page.addScriptTag({path: bundle});
    await page.waitForFunction(() => window.CodexMonitorBridge?.getState().visibleTaskCount === 2, null, {timeout: 3000});

    const state = () => page.evaluate(() => {
      const s = CodexMonitorBridge.getState();
      return {visibleTaskCount: s.visibleTaskCount, ids: s.states.map(item => item.selectedThreadId).sort()};
    });
    assert.deepEqual(await state(), {visibleTaskCount: 2, ids: [A, B].sort()});
    assert.equal(await page.locator('[data-codex-monitor]').count(), 2);
    assert.equal(await page.locator('.metrics-summary').count(), 2);

    const clickAndCheck = async (index, opened) => {
      await page.locator('.metrics-summary').nth(index).click({delay: 90, timeout: 3000});
      const visible = await page.locator('.metrics-details').evaluateAll(nodes =>
        nodes.map(n => n.matches(':popover-open') && Boolean(n.querySelector('canvas'))));
      assert.deepEqual(visible, visible.map((_, i) => i === opened));
    };
    await clickAndCheck(1, 1);
    await clickAndCheck(0, 0);
    await clickAndCheck(0, -1);
    await clickAndCheck(0, 0);

    await page.locator('[data-codex-composer-root]').nth(0).evaluate(root => { root.dataset.composerPlacement = 'home'; });
    await page.waitForFunction(() => CodexMonitorBridge.getState().visibleTaskCount === 1, null, {timeout: 3000});
    assert.equal(await page.locator('[data-codex-monitor]').count(), 1);
    await clickAndCheck(0, 0);
    await clickAndCheck(0, -1);

    await page.locator('[data-codex-composer-root]').nth(0).evaluate(root => { root.dataset.composerPlacement = 'thread'; });
    await page.waitForFunction(() => CodexMonitorBridge.getState().visibleTaskCount === 2, null, {timeout: 3000});
    assert.deepEqual(await state(), {visibleTaskCount: 2, ids: [A, B].sort()});
    await clickAndCheck(1, 1);
    await clickAndCheck(0, 0);
    assert.deepEqual(errors, []);
    console.log('PASS: main and subagent monitors coexist and reappear after subagent closes');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
