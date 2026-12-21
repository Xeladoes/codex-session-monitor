/* 功能：在无头浏览器挂载实际副本 bundle，验证展开面板跟随输入框且不挤动按钮。
 * 使用：在项目根目录运行 node tests/panel-position.cjs [bundle 路径]。 */
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');

(async () => {
  const browser = await chromium.launch({executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome', headless: true});
  try {
    const page = await browser.newPage({viewport: {width: 1700, height: 900}});
    const bundle = process.argv[2] || 'dist/codex-session-monitor.js';
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('https://monitor.test/', route => route.fulfill({ contentType: 'text/html', body: `
      <aside style="position:fixed;inset:0 0 115px;background:white;z-index:2147483647"></aside>
      <section data-codex-composer-root data-composer-placement="thread"
      style="position:fixed;bottom:16px;right:60px;width:min(736px, 100vw - 72px);height:98px">
      <div data-above-composer-conversation-id="00000000-0000-4000-8000-000000000001"></div>
      <button style="position:absolute;bottom:10px;left:40px;height:26px" data-composer-navigation-target="permissions">完全访问</button>
      <button style="position:absolute;bottom:10px;right:10px;height:26px">发送</button></section>` }));
    await page.addInitScript(() => {
      window.__codexMonitorRpc = {subscribe({listener}) { window.emitMetric = listener; return () => {}; }};
    });
    await page.goto('https://monitor.test/');
    const controls = () => page.locator('[data-codex-composer-root] > button').evaluateAll(nodes => nodes.map(n => n.getBoundingClientRect().toJSON()));
    const before = await controls();
    await page.addScriptTag({path: bundle});
    const toggle = page.locator('.metrics-summary');
    const panel = page.locator('.metrics-details');
    assert.equal(await panel.locator('canvas').count(), 0);
    await toggle.click({timeout: 3000});
    for (const [width, height] of [[1700,900], [530,650], [360,340], [1280,820]]) {
      await page.setViewportSize({width, height});
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const box = await page.locator('[data-codex-composer-root]').boundingBox();
      const bar = await toggle.boundingBox();
      const p = await panel.boundingBox();
      assert.ok(await panel.evaluate(n => {
        const r = n.getBoundingClientRect();
        return n.matches(':popover-open') && document.elementFromPoint(r.x + 30, r.y + 30) === n.getRootNode().host;
      }), '顶层浮窗覆盖最大 z-index 的任务面板并能接收点击');
      console.log({width, height, box, bar, panel:p});
      assert.ok(Math.abs(p.x - Math.min(bar.x, box.x + box.width - p.width)) < 1, '左边贴状态灯，右边不越过输入框');
      assert.ok(p.x >= box.x - 1 && p.x + p.width <= width && p.y >= 7);
      assert.ok(Math.abs(p.y + p.height - box.y + 8) < 1, '面板与输入框间隔 8px');
      if (width === 1700) assert.deepEqual(await controls(), before);
      if (height >= 650) assert.ok(await panel.evaluate(n => n.scrollHeight <= n.clientHeight));
    }
    await toggle.click();
    assert.equal(await panel.locator('canvas').count(), 0);
    const A = '00000000-0000-4000-8000-000000000001';
    const B = '00000000-0000-4000-8000-000000000002';
    const state = () => page.evaluate(() => {
      const {tps, averageTps} = CodexMonitorBridge.getState();
      return [tps, averageTps];
    });
    const select = async id => {
      await page.locator('[data-above-composer-conversation-id]').evaluate((n, id) => n.dataset.aboveComposerConversationId = id, id);
      await page.waitForFunction(id => CodexMonitorBridge.getState().selectedThreadId === id, id, {timeout:3000});
    };
    const send = (method, turnId, at, delta) => page.evaluate(({method, turnId, at, delta}) => {
      const threadId = CodexMonitorBridge.getState().selectedThreadId;
      Date.now = () => 1000000 + at;
      window.emitMetric({method, params: {threadId, turnId, turn: {id: turnId, status: 'completed'}, delta}});
    }, {method, turnId, at, delta});
    const delta = 'item/agentMessage/delta';
    await send('turn/started','one',0);
    await send(delta,'one',100,'a');
    assert.deepEqual(await state(), [null,null]);
    await send(delta,'one',200,'b');
    assert.deepEqual(await state(), [10,10]);
    await send(delta,'one',6200,'c');
    assert.deepEqual(await state(), [10,10], '长暂停后的单包不能清空或稀释最近值');
    await send('turn/completed','one',6300);
    await send('turn/started','two',9000);
    assert.deepEqual(await state(), [10,10]);
    await send(delta,'two',9100,'d');
    await send(delta,'two',9500,'e');
    assert.deepEqual(await state(), [2.5,4], '两轮平均 = 2 token / 0.5 秒，不取两次速度的算术平均');
    await toggle.click();
    assert.equal(await panel.locator('[data-field="average"] .detail-value').textContent(), '4.0 tok/s');
    await select(B);
    assert.equal(await panel.isVisible(), false);
    assert.deepEqual(await state(), [null,null]);
    await send('turn/started','three',9600);
    await send(delta,'three',9700,'a');
    await send(delta,'three',9750,'b');
    assert.deepEqual(await state(), [20,20]);
    await select(A);
    assert.deepEqual(await state(), [2.5,4]);
    await page.reload();
    await page.addScriptTag({path: bundle});
    await page.waitForFunction(() => !!window.emitMetric, null, {timeout:3000});
    assert.deepEqual(await state(), [2.5,4], '重载后恢复本任务累计值');
    await toggle.click();
    await page.keyboard.press('Escape');
    assert.equal(await panel.isVisible(), false);
    assert.deepEqual(errors, []);
    console.log('PASS: top layer, last speed, weighted average, task isolation, reload, Escape');
  } finally { await browser.close(); }
})().catch(error => {console.error(error); process.exitCode = 1;});
