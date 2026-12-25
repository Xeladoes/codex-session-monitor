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
      <div data-composer-leading-controls style="position:absolute;left:0;right:0;bottom:0;height:40px">
        <button style="position:absolute;bottom:10px;left:40px;height:26px" data-composer-navigation-target="permissions">完全访问</button>
      </div>
      <button style="position:absolute;bottom:10px;right:10px;height:26px">发送</button></section>` }));
    await page.addInitScript(() => {
      window.__codexMonitorRpc = {subscribe({listener}) { window.emitMetric = listener; return () => {}; }};
    });
    await page.goto('https://monitor.test/');
    const controls = () => page.locator('[data-codex-composer-root] button').evaluateAll(nodes => nodes.filter(n => !n.getRootNode().host?.matches('codex-session-monitor')).map(n => n.getBoundingClientRect().toJSON()));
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
      performance.now = () => at;
      window.emitMetric({method, params: {threadId, turnId, turn: {id: turnId, status: 'completed'}, delta}});
    }, {method, turnId, at, delta});
    // 用实际绘图像素而非 canvas 是否存在判断历史曲线能否回看。
    async function readChart() {
      return panel.locator('canvas').evaluate(async canvas => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const {width, height} = canvas;
        const pixels = canvas.getContext('2d').getImageData(0, 0, width, height).data;
        let colored = 0;
        for (let i = 0; i < pixels.length; i += 4) {
          if (pixels[i+1] - pixels[i+2] > 45 && pixels[i+3] > 100) colored++;
        }
        const expectedWidth = Math.max(260, Math.round(canvas.clientWidth * devicePixelRatio));
        const expectedHeight = Math.max(90, Math.round(canvas.clientHeight * devicePixelRatio));
        return {
          colored,
          image: canvas.toDataURL(),
          sized: width === expectedWidth && height === expectedHeight,
        };
      });
    }
    const delta = 'item/agentMessage/delta';
    await send('turn/started','one',0);
    await send(delta,'one',100,'a');
    assert.deepEqual(await state(), [null,null]);
    await send(delta,'one',300,' one two');
    await send(delta,'one',600,' three four five');
    assert.deepEqual(await state(), [10,10], 'TTFT 和首包前等待不计入 tok/s');
    await send(delta,'one',6200,'c');
    assert.deepEqual(await state(), [10,10], '长暂停后的单包不能清空或稀释最近值');
    await send('turn/completed','one',6300);
    await toggle.click();
    const first = await readChart();
    assert.ok(first.colored > 0, '单个有效速度也有可见标记');
    assert.equal(first.sized, true, '首次展开时 canvas 使用实际布局尺寸');
    await toggle.click();
    await page.evaluate(() => { Date.now = () => 1_900_000; });
    await toggle.click();
    const reopened = await readChart();
    assert.ok(reopened.colored > 0, '停流 15 分钟再展开，仍保留上次曲线');
    assert.equal(reopened.sized, true, '停流后重新展开仍完成 canvas 布局和绘制');
    assert.match(await panel.locator('.chart-header').textContent(), /300 秒/);
    await send('turn/started','two',901000);
    assert.ok((await readChart()).colored > 0, '新一轮等待首字时不清空上次曲线');
    await toggle.click();
    assert.deepEqual(await state(), [10,10]);
    await send(delta,'two',901100,'d');
    await send(delta,'two',901500,' one');
    await send(delta,'two',901900,' two');
    assert.deepEqual(await state(), [2.5,7000/1300], '两轮平均 = 7 token / 1.3 秒，不取两次速度的算术平均');
    await toggle.click();
    assert.equal(await panel.locator('[data-field="average"] .detail-value').textContent(), '5.4 tok/s');
    const second = await readChart();
    assert.ok(second.colored > 0);
    await select(B);
    assert.equal(await panel.isVisible(), false);
    assert.deepEqual(await state(), [null,null]);
    await toggle.click();
    assert.equal((await readChart()).colored, 0, 'B 的空曲线不能显示 A 的历史');
    await toggle.click();
    await send('turn/started','three',901600);
    await send(delta,'three',901700,'a');
    await send(delta,'three',901750,' one two three four five');
    await send(delta,'three',902200,' six seven eight nine ten');
    assert.deepEqual(await state(), [20,20]);
    await select(A);
    assert.deepEqual(await state(), [2.5,7000/1300]);
    await toggle.click();
    assert.ok((await readChart()).colored > 0, '切回 task 后仍能回看该 task 曲线');
    await toggle.click();
    const C = '00000000-0000-4000-8000-000000000003';
    await select(C);
    await send('turn/started','boundary',0);
    await send(delta,'boundary',100,'a');
    await send(delta,'boundary',200,'b');
    assert.equal((await page.evaluate(() => CodexMonitorBridge.getState().streamSampleCount)), 2);
    await send(delta,'boundary',300100,'c');
    assert.equal((await page.evaluate(() => CodexMonitorBridge.getState().streamSampleCount)), 3, '正好 300 秒的旧样本仍保留');
    await send(delta,'boundary',300101,'d');
    assert.equal((await page.evaluate(() => CodexMonitorBridge.getState().streamSampleCount)), 3, '超过 300 秒后仅移除窗口外样本');
    await select(A);
    await page.reload();
    await page.addScriptTag({path: bundle});
    await page.waitForFunction(id => window.CodexMonitorBridge?.getState().selectedThreadId === id, A, {timeout:3000});
    assert.deepEqual(await state(), [2.5,7000/1300], '重载后恢复本任务累计值');
    // 一轮只收到一个包，即使首包 token 数比上轮末包大，也不得跨轮测速。
    await send('turn/started','short',901550);
    await send(delta,'short',901600,'one two three four five');
    await send('turn/completed','short',901700);
    assert.deepEqual(await state(), [2.5,7000/1300], '短回复不得把 TTFT 计入速度');
    // 只剩数值快照（曲线缓存未落盘），重新订阅后首个空更新不能抹去原值。
    await page.evaluate(id => new Promise((resolve, reject) => {
      const req = indexedDB.open('codex-session-monitor');
      req.onsuccess = () => {
        const tx = req.result.transaction('tasks','readwrite');
        const store = tx.objectStore('tasks'), get = store.get(id);
        get.onsuccess = () => store.put({snapshot:get.result.snapshot}, id);
        tx.oncomplete = () => { req.result.close(); resolve(); };
        tx.onabort = reject;
      };
      req.onerror = reject;
    }), A);
    await page.reload();
    await page.addScriptTag({path: bundle});
    await page.waitForFunction(id => window.CodexMonitorBridge?.getState().selectedThreadId === id, A);
    await send('turn/started','again',902000);
    await send(delta,'again',902100,'a');
    await select(B);
    assert.deepEqual(await state(), [20,20]);
    await select(A);
    assert.deepEqual(await state(), [2.5,null], '恢复本任务速度，不捏造缺失的平均值');
    // 模拟正常按住再松开，期间有新的指标到达；不能用 DOM .click() 绕过命中测试。
    const speedBox = await toggle.locator('.metrics-item--tps .metrics-item__value').boundingBox();
    await page.mouse.move(speedBox.x + 6, speedBox.y + speedBox.height / 2);
    await page.mouse.down();
    await send(delta,'again',902300,' one two');
    await send(delta,'again',902600,' three four five');
    await page.mouse.up();
    assert.equal(await panel.isVisible(), true, '指标在按下和松开之间刷新也能打开详情');
    assert.deepEqual(await state(), [10,10]);
    await toggle.click();
    await toggle.click();
    await page.keyboard.press('Escape');
    assert.equal(await panel.isVisible(), false);
    assert.deepEqual(errors, []);
    console.log('PASS: top layer, last speed, weighted average, task isolation, reload, Escape');
  } finally { await browser.close(); }
})().catch(error => {console.error(error); process.exitCode = 1;});
