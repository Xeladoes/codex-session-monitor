/* 独立 Chromium：塞满测试 origin 的 localStorage，首字前切走，并发完成后在 B 重载。 */
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');
const A = '00000000-0000-4000-8000-000000000001';
const B = '00000000-0000-4000-8000-000000000002';
(async () => {
  const browser = await chromium.launch({executablePath:process.env.CHROME_BIN || '/usr/bin/google-chrome'});
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route('https://monitor.test/', route => route.fulfill({contentType:'text/html', body:`
      <section data-codex-composer-root data-composer-placement="thread" style="position:fixed;bottom:15px;width:700px;height:100px">
        <div data-above-composer-conversation-id="${B}"></div>
        <div data-composer-leading-controls style="position:absolute;bottom:0;width:700px;height:40px">
          <button data-composer-navigation-target="permissions" style="position:absolute;bottom:10px;left:40px;height:26px">完全访问</button>
        </div>
      </section>`}));
    await page.addInitScript(() => {
      window.__codexMonitorRpc = {subscribe({listener}) { window.send = (threadId, method, t, extra={}) => {
        performance.now = () => t;
        listener({method,params:{threadId, turnId:'current',turn:{id:'current',status:'completed'},...extra}});
      }; return () => {}; }};
    });
    await page.goto('https://monitor.test/');
    const load = async () => {
      await page.addScriptTag({path:process.argv[2] || 'dist/codex-session-monitor.js'});
      await page.waitForFunction(id=>window.CodexMonitorBridge?.getState().selectedThreadId===id,B);
    };
    const select = async id => {
      await page.evaluate(id=>{document.querySelector('[data-above-composer-conversation-id]').dataset.aboveComposerConversationId=id;},id);
      await page.waitForFunction(id=>CodexMonitorBridge.getState().selectedThreadId===id,id);
    };
    const values = () => page.evaluate(()=>{
      const s=CodexMonitorBridge.getState();
      return [s.snapshot?.status,s.snapshot?.latencyStats?.count,s.snapshot?.latencyStats?.latestMs,s.tps,s.averageTps,s.streamSampleCount];
    });
    await page.evaluate(id=>{
      localStorage.setItem('codex-monitor:state:v4:'+id,JSON.stringify({threadId:id,turnId:'old',status:'completed',latencyStats:{count:1,totalMs:600,latestMs:600}}));
      for(let n=2**22;n>0;n>>=1){try{localStorage.setItem('fill-'+n,'x'.repeat(n));}catch{}}
      try {localStorage.setItem('probe','x'.repeat(256));throw Error('quota not filled');}catch(e){if(e.name!=='QuotaExceededError')throw e;}
    },A);
    await load();await select(A);
    await page.evaluate(a=>send(a,'turn/started',0),A);
    await select(B);
    await page.evaluate(([a,b])=>{
      const text = (id,t,delta) => send(id,'item/agentMessage/delta',t,{delta});
      send(b,'turn/started',100);text(b,200,'single packet');
      const item={id:'tool',type:'commandExecution'};
      send(a,'item/started',250,{item});send(a,'item/completed',2500,{item});
      text(a,2800,'private text');text(a,3050,' one');text(a,3300,' two');
      send(b,'turn/completed',3400);
    },[A,B]);
    assert.deepEqual(await values(),['completed',1,100,null,null,1]);
    // A 尚未结束、也未切回，它的首字和速度必须已经落盘，不能只写内存。
    const checkpoint = await page.evaluate(id => new Promise((resolve,reject) => {
      const req = indexedDB.open('codex-session-monitor');
      req.onsuccess = () => {
        const read = req.result.transaction('tasks').objectStore('tasks').get(id);
        read.onsuccess = () => {req.result.close();resolve(read.result);};
        read.onerror = reject;
      };
      req.onerror = reject;
    }), A);
    assert.equal(checkpoint.snapshot.status,'running');
    assert.equal(checkpoint.snapshot.latencyStats.latestMs,300);
    assert.equal(checkpoint.speed.last,4);
    assert.doesNotMatch(JSON.stringify(checkpoint),/private text/);
    await page.evaluate(a=>send(a,'turn/completed',3500),A);
    await page.reload();await load();
    assert.deepEqual(await values(),['completed',1,100,null,null,1]);
    assert.match(await page.locator('.metrics-summary').getAttribute('title'),/仅收到一个正文包/);
    await select(A);
    assert.deepEqual(await values(),['completed',2,300,4,4,3]);
    await select(B);await select(A);
    assert.deepEqual(await values(),['completed',2,300,4,4,3]);
    assert.deepEqual(errors,[]);
    console.log('PASS: localStorage full, switch before first text, parallel task + tool, reload while away, independent TTFT and rates');
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
