/* 用可控单调时钟验证可见首字、连续正文接收、长工具和跨 task 统计。 */
const assert = require('node:assert/strict');
(async () => {
  const {createFeed} = await import('../src/host-bridge.js');
  const {createMetricStream} = await import('../src/native-metrics.js');
  let current, stream, selected, threadId, turnId;
  const view = {
    selectThread(id) { stream = createMetricStream(id); },
    beginTurn() {stream.beginTurn();},
    importSnapshot(value) {current = value;},
    pushStreamSample(sample) {return stream.push(sample);},
    destroy() {},
  };
  let api = createFeed(view);
  function select(id) {threadId = id; selected = api.select(id);}
  const send = (method,t,extra={}) => selected.notify({method,params:{threadId,turnId,...extra}},Date.now(),t);
  const begin = (id,t) => {turnId=id; send('turn/started',t);};
  const text = (t,delta,itemId='m') => send('item/agentMessage/delta',t,{delta,itemId});
  const tool = (event,t,id,type='commandExecution') => send(`item/${event}`,t,{item:{id,type}});
  const check = (count,totalMs,latestMs) => assert.deepEqual(current.latencyStats,{count,totalMs,latestMs});
  select('main'); begin('1',0);
  tool('started',2,'reason','reasoning');
  send('item/reasoning/textDelta',3,{delta:'reasoning'});
  send('item/plan/delta',4,{delta:'plan'});
  text(5,'  '); text(6,'');
  tool('started',10,'a'); tool('started',20,'b','mcpToolCall');
  send('item/commandExecution/outputDelta',23,{delta:'stdout',itemId:'a'});
  tool('completed',400,'a'); tool('completed',410,'a');
  text(600,'not part of the model response');
  tool('completed',857000,'b','mcpToolCall'); tool('completed',857050,'b','mcpToolCall');
  check(0,0,null); assert.equal(stream.samples.length,0);
  text(857300,'hello'); text(857550,' one'); text(857800,' two');
  check(1,300,300); assert.equal(stream.last,4);
  tool('started',857830,'c','dynamicToolCall'); tool('completed',857930,'c','dynamicToolCall');
  text(858030,'first','next'); text(858530,' one','next'); text(859030,' two','next');
  assert.equal(stream.last,2); assert.equal(stream.averageTps(),4000/1500);
  send('turn/completed',859200,{turn:{id:'1',status:'completed',timeToFirstTokenMs:1348826}});
  tool('started',859250,'late'); text(859300,'late'); check(2,400,100);
  select('sub'); begin('2',900000); text(900050,'abc');check(1,50,50);
  select('main');check(2,400,100); begin('3',910000);check(2,400,100);
  send('turn/completed',910100,{turn:{id:'3',status:'interrupted',timeToFirstTokenMs:444}});check(2,400,100);
  begin('4',920000);selected.disconnect();text(925000,'after reconnect');check(2,400,100);
  begin('5',930000);text(930000,'a');check(3,400,0);
  for(let i=0;i<300;i++){begin('t'+i,940000+i*20);text(940010+i*20,'x');}
  check(303,3400,10);
  api = createFeed(view,JSON.parse(JSON.stringify(current))); select('main');check(303,3400,10);
  select('sub');begin('6',1);check(0,0,null);text(2,'first');text(10,' a'.repeat(60));text(11,' b'.repeat(19));
  assert.equal(stream.last,null);assert.equal(stream.averageTps(),null,'79 tokens / 9 ms 是合包，不是可靠速度');
  text(3000,'first');text(3200,' hel');text(3500,'lo');
  assert.equal(stream.last,2,'分片合并为一个 token');
  text(3600,'new message','m2');text(3601,' x'.repeat(100),'m2');
  assert.equal(stream.last,2);assert.equal(stream.averageTps(),2);
  tool('completed',3650,'m2','agentMessage'); text(3700,'late','m2');
  assert.equal(stream.samples.length,8);check(1,1,1);
  select('late-start');
  const old = '01912345-1111-7000-8000-000000000000';
  const next = '01912345-2222-7000-8000-000000000000';
  begin(old,1); text(10,'x'); send('turn/completed',11,{turn:{id:old,status:'completed'}});
  turnId=next; send('thread/tokenUsage/updated',20,{tokenUsage:{}});
  begin(next,30);begin(next,40); text(130,'visible');check(2,109,100);
  begin(old,200);text(210,'stale');assert.equal(current.turnId,next);
  turnId='01912345-3333-7000-8000-000000000000';
  text(300,'first');text(550,' one');text(800,' two');assert.equal(stream.last,4);
  check(2,109,100); // 未观察到起点，不补造首字延迟
  console.log('PASS: visible TTFT, parallel and long tools, per-task lifetime mean, reload, short bursts and message boundaries');
})().catch(error=>{console.error(error);process.exitCode=1;});
