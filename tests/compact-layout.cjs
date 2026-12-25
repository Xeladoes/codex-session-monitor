/* 功能：验证精简栏不缩小 tok/s 字体，且只在实际空间不足时逐级隐藏可选字段。 */
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');

(async () => {
  const browser = await chromium.launch({executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome', headless: true});
  try {
    const page = await browser.newPage({viewport: {width: 1000, height: 700}});
    const threadId = '00000000-0000-4000-8000-000000000001';
    const bundle = process.argv[2] || 'dist/codex-session-monitor.js';
    await page.goto('data:text/html,' + encodeURIComponent(`
      <section data-codex-composer-root data-composer-placement="thread"
        style="position:fixed;left:120px;bottom:16px;width:720px;height:100px">
        <div data-above-composer-conversation-id="${threadId}"></div>
        <div data-composer-leading-controls style="position:absolute;left:0;right:0;bottom:0;height:40px;display:flex;align-items:center">
          <button data-composer-navigation-target="add-context" aria-label="Add files and more"
            style="width:28px;height:28px">+</button>
          <div style="flex:1 1 auto"></div>
        </div>
        <button data-composer-navigation-target="reasoning"
          style="position:absolute;right:90px;bottom:10px;width:90px;height:28px">model</button>
        <button aria-label="Send" style="position:absolute;right:10px;bottom:10px;width:70px;height:28px">send</button>
      </section>`));
    await page.addInitScript(() => {
      window.__codexMonitorRpc = {subscribe({listener}) { window.emitMetric = listener; return () => {}; }};
    });
    await page.reload();
    const before = await page.locator('[data-composer-navigation-target="reasoning"]').boundingBox();
    await page.addScriptTag({path: bundle});
    await page.waitForFunction(() => window.CodexMonitorBridge?.getState().visibleTaskCount === 1, null, {timeout: 3000});

    await page.evaluate(() => {
      const threadId = CodexMonitorBridge.getState().selectedThreadId;
      performance.now = () => 0;
      window.emitMetric({method: 'turn/started', params: {threadId, turnId: 'turn-1', turn: {id: 'turn-1', status: 'running'}}});
      window.emitMetric({method: 'thread/tokenUsage/updated', params: {
        threadId, turnId: 'turn-1', tokenUsage: {
          last: {totalTokens: 13236}, modelContextWindow: 258400,
          total: {outputTokens: 670, totalTokens: 174639},
        },
      }});
      performance.now = () => 100;
      window.emitMetric({method:'item/started',params:{threadId,turnId:'turn-1',item:{id:'r1',type:'reasoning'}}});
      window.emitMetric({method:'item/agentMessage/delta',params:{threadId,turnId:'turn-1',delta:'hello'}});
    });
    assert.equal(await page.locator('.detail-grid').count(), 0);
    await page.locator('.metrics-summary').click();
    assert.match(await page.locator('[data-field="average-latency"]').innerText(), /1 次/);
    await page.evaluate(() => {
      const threadId = CodexMonitorBridge.getState().selectedThreadId;
      const item = {id:'command-1',type:'commandExecution'};
      const send = (method, t, extra) => {
        performance.now = () => t;
        window.emitMetric({method,params:{threadId,turnId:'turn-1',...extra}});
      };
      send('item/started', 150, {item});
      send('item/completed', 857150, {item});
      send('item/agentMessage/delta', 857450, {delta:'ok'});
      send('turn/completed', 857500, {turn:{id:'turn-1',status:'completed',timeToFirstTokenMs:857425}});
    });
    assert.match(await page.locator('[data-field="average-latency"]').innerText(), /2 次.*200 ms/s);
    await page.locator('.metrics-summary').click();
    assert.equal(await page.locator('.detail-grid').count(), 0);

    const state = await page.locator('codex-session-monitor').evaluate(node => {
      const root = node.shadowRoot.querySelector('.native-metrics');
      const summary = node.shadowRoot.querySelector('.metrics-summary');
      const tps = node.shadowRoot.querySelector('.metrics-item--tps');
      return {
        density: root.dataset.density,
        speedSize: root.style.getPropertyValue('--speed-size'),
        text: summary.innerText,
        tpsFontSize: getComputedStyle(tps).fontSize,
        width: summary.getBoundingClientRect().width,
        hostWidth: node.getBoundingClientRect().width,
      };
    });
    assert.match(state.text, /TTFT\s*300 ms\s*AVG\s*200 ms/);
    assert.match(state.text, /context/);
    assert.equal(state.speedSize, '', 'tok/s 不再使用动态缩小字号');
    assert.equal(state.tpsFontSize, '12px', 'tok/s 保持固定字号');
    assert.ok(state.width <= state.hostWidth + 0.5, '完整精简栏不溢出实际空白区');

    const after = await page.locator('[data-composer-navigation-target="reasoning"]').boundingBox();
    assert.deepEqual(after, before, '原有模型选择按钮位置不应移动');
    await page.locator('[data-codex-composer-root]').evaluate(n => n.style.width = '372px');
    await page.waitForFunction(() => document.querySelector('codex-session-monitor').shadowRoot.querySelector('.native-metrics').dataset.density === 'minimal');
    const minimal = await page.locator('.metrics-summary').innerText();
    assert.match(minimal, /tok\/s/);
    assert.doesNotMatch(minimal, /TTFT|AVG|context/);
    console.log('PASS: compact row keeps fixed tok/s size, shows latest/average first-output latency and context, and preserves native control geometry');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
