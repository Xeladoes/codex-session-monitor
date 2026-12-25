/* 功能：在无头 Chromium 里交错回放两个本地任务，检查失焦、隐藏、切换、重连和销毁。
 * 使用：在项目根目录运行 node tests/background.cjs [待验 bundle]。不截图、不连接真实会话。 */
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');
const A = '00000000-0000-4000-8000-000000000001';
const B = '00000000-0000-4000-8000-000000000002';
(async () => {
  const browser = await chromium.launch({executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome',headless:true});
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route('https://monitor.test/', r => r.fulfill({contentType:'text/html',body:`<!DOCTYPE html>
      <section data-codex-composer-root data-composer-placement="thread" style="position:fixed;bottom:15px;left:200px;width:700px;height:100px">
        <div data-above-composer-conversation-id="${A}"></div>
        <div data-composer-leading-controls style="position:absolute;left:0;right:0;bottom:0;height:40px">
          <button data-composer-navigation-target="permissions" style="position:absolute;bottom:10px;left:40px;height:26px">完全访问</button>
        </div>
      </section>`}));
    await page.goto('https://monitor.test/');
    await page.evaluate(() => {
      window.focused = true; window.covered = false;
      document.hasFocus = () => window.focused;
      Object.defineProperty(document,'hidden',{get:()=>window.covered});
      window.listeners = new Set(); window.subs = 0;
      window.reconnect = () => { window.__codexMonitorRpc = {subscribe({listener}) {
        listeners.add(listener); window.subs++; window.latest = listener;
        return Promise.resolve({dispose: () => listeners.delete(listener)});
      }}; };
      reconnect();
      window.slot = document.querySelector('[data-above-composer-conversation-id]');
      window.paint = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      window.emit = (threadId, method, at, fields = {}, late = false) => {
        Date.now = () => 1000000 + at;
        performance.now = () => at * 5;
        const turnId = threadId.slice(-1);
        const event = {method,params:{threadId,turnId,turn:{id:turnId,status:'completed'},...fields}};
        for (const fn of late ? [window.stale] : listeners) fn(event);
      };
    });
    await page.addScriptTag({path:process.argv[2] || 'dist/codex-session-monitor.js'});
    const bar = page.locator('.metrics-summary');
    const panel = page.locator('.metrics-details');
    await page.waitForFunction(()=>window.listeners.size===1);
    await page.evaluate(id=>{emit(id,'turn/started',0);emit(id,'item/agentMessage/delta',100,{delta:'a'});}, A);
    await bar.click({timeout:3000});
    await page.evaluate(async id=>{
      window.focused=false; window.dispatchEvent(new Event('blur')); window.dispatchEvent(new Event('resize')); await paint();
      emit(id,'item/agentMessage/delta',150,{delta:' one two'});
      emit(id,'item/agentMessage/delta',200,{delta:' three four five'});
    }, A);
    const blur = [await bar.isVisible(),await panel.isVisible(),await page.evaluate(()=>listeners.size),await page.evaluate(()=>CodexMonitorBridge.getState().tps)];
    await page.evaluate(async ([a,b])=>{
      window.focused=true; window.dispatchEvent(new Event('focus')); await paint();
      slot.dataset.aboveComposerConversationId=b; await paint();
      emit(b,'turn/started',250);emit(b,'item/agentMessage/delta',300,{delta:'v'});
      emit(a,'item/agentMessage/delta',400,{delta:' six seven eight nine ten'});
      emit(b,'item/agentMessage/delta',400,{delta:' one two'});
      emit(b,'item/agentMessage/delta',500,{delta:' three four five'});
      emit(a,'thread/tokenUsage/updated',550,{tokenUsage:{last:{totalTokens:123},total:{totalTokens:1234},cost:0.02}});
      emit(a,'item/agentMessage/delta',560,{hostId:'remote',delta:'ignored'});
    }, [A,B]);
    const state = () => page.evaluate(()=>{const s=CodexMonitorBridge.getState();return [s.selectedThreadId,s.snapshot?.status,s.snapshot?.outputTokens,s.tps,s.averageTps,s.snapshot?.contextTokens,s.snapshot?.latencyStats?.latestMs,s.streamSampleCount];});
    const bState = await state();
    await bar.click({timeout:3000});
    await page.evaluate(async ([a,b])=>{
      window.covered=true; document.dispatchEvent(new Event('visibilitychange')); await paint();
      emit(a,'turn/completed',600);
      emit(b,'item/agentMessage/delta',700,{delta:' six seven eight nine ten'});
      window.covered=false; document.dispatchEvent(new Event('visibilitychange')); await paint();
    }, [A,B]);
    const restored = [await panel.isVisible(),await state()];
    await page.evaluate(async id=>{slot.dataset.aboveComposerConversationId=id;await paint();}, A);
    const aState=await state();
    console.log({blur,bState,restored,aState,subscriptions:await page.evaluate(()=>subs)});
    assert.deepEqual(blur,[true,true,1,10]);
    assert.deepEqual(bState,[B,'running',6,5,5,null,250,3]);
    assert.deepEqual(restored,[true,[B,'running',11,5,5,null,250,4]]);
    assert.deepEqual(aState,[A,'completed',11,10000/1500,10000/1500,123,500,4]);
    assert.equal(await page.evaluate(()=>subs),1);
    await page.evaluate(async id=>{
      document.querySelector('section').dataset.composerPlacement='home'; await paint();
      emit(id,'item/agentMessage/delta',900,{delta:' one two three four five'});
      window.stale=window.latest;reconnect();
    }, B);
    assert.equal(await bar.isVisible(),false);
    await page.waitForFunction(()=>window.subs===2 && listeners.size===1,null,{timeout:5000});
    await page.evaluate(async id=>{
      emit(id,'item/agentMessage/delta',950,{delta:'ignored'},true);
      emit(id,'item/agentMessage/delta',1100,{delta:' new'});
      slot.dataset.aboveComposerConversationId=id;document.querySelector('section').dataset.composerPlacement='thread';await paint();
    },B);
    assert.deepEqual(await state(),[B,'running',17,5,5,null,250,6]);
    assert.equal(await page.evaluate(()=>{CodexMonitorBridge.destroy();return listeners.size;}),0);
    assert.deepEqual(errors,[]);
    console.log('PASS: unfocused, hidden, concurrent tasks, no composer, reconnect, cleanup');
  } finally {await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
