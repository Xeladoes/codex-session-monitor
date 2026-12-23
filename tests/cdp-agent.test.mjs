import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import vm from 'node:vm';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
function wsFrame(text) {
  const p=Buffer.from(text), mask=crypto.randomBytes(4); let head;
  if(p.length<126) head=Buffer.from([0x81,0x80|p.length]);
  else {head=Buffer.alloc(4);head[0]=0x81;head[1]=0x80|126;head.writeUInt16BE(p.length,2)}
  const body=Buffer.from(p);for(let i=0;i<body.length;i++)body[i]^=mask[i%4];return Buffer.concat([head,mask,body]);
}
function decodeFrames(buffer, onText) {
  let b=buffer;
  while(b.length>=2){let n=b[1]&127, off=2;if(n===126){if(b.length<4)return;b=b; n=b.readUInt16BE(2);off=4}else if(n===127){if(b.length<10)return;const wide=b.readBigUInt64BE(2);if(wide>BigInt(Number.MAX_SAFE_INTEGER))throw new Error('oversized fixture frame');n=Number(wide);off=10}
    const masked=(b[1]&128)!==0;if(masked)off+=4;if(b.length<off+n)return;
    let p=Buffer.from(b.subarray(off,off+n));if(masked){const m=b.subarray(off-4,off);for(let i=0;i<p.length;i++)p[i]^=m[i%4]}
    if((b[0]&15)===1)onText(p.toString());b=b.subarray(off+n);
  }
  return b;
}
test('CDP agent installs a new-document script and reload re-runs it', async t => {
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'codex-monitor-cdp-'));
  const adapter=path.join(root,'runtime/adapter-26.1212.42035.js');
  const bundle=path.join(tmp,'fixture.js');fs.writeFileSync(bundle,'globalThis.__codexMonitorStarted=true;globalThis.__fixtureMountCount=(globalThis.__fixtureMountCount||0)+1;');
  const log=path.join(tmp,'agent.jsonl');
  const context={document:{readyState:'complete',addEventListener(){}},console};context.globalThis=context;
  let registered='', current=Buffer.alloc(0), reloadCount=0, addScriptCount=0;
  const server=http.createServer((req,res)=>{
    if(req.url==='/json/list'){res.setHeader('content-type','application/json');res.end(JSON.stringify([{id:'fixture-page',type:'page',title:'Codex Stub',url:'http://codex.test/',webSocketDebuggerUrl:`ws://127.0.0.1:${server.address().port}/devtools/page/fixture`} ]));return;}
    if(req.url==='/reload'&&req.method==='POST'){vm.runInNewContext('delete globalThis.__codexMonitorStarted;delete globalThis.__codexMonitorInjectionPending',context);if(registered)vm.runInNewContext(registered,context);reloadCount++;res.end(JSON.stringify({reloadCount,mountCount:context.__fixtureMountCount||0,addScriptCount}));return;}
    if(req.url==='/marker-missing'&&req.method==='POST'){vm.runInNewContext('delete globalThis.__codexMonitorStarted;delete globalThis.__codexMonitorInjectionPending',context);res.end(JSON.stringify({ok:true}));return;}
    res.writeHead(404).end();
  });
  server.on('upgrade',(req,socket)=>{
    const key=req.headers['sec-websocket-key'];const accept=crypto.createHash('sha1').update(key+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '+accept+'\r\n\r\n');
    socket.on('data', chunk=>{current=decodeFrames(Buffer.concat([current,chunk]),raw=>{
      const msg=JSON.parse(raw);let result={};
      if(msg.method==='Page.addScriptToEvaluateOnNewDocument'){registered=msg.params.source;addScriptCount++;result={identifier:'fixture-script'};}
      else if(msg.method==='Runtime.evaluate'){vm.runInNewContext(msg.params.expression,context);result={result:{type:'undefined'}};}
      socket.write(wsFrame(JSON.stringify({id:msg.id,result})));
    })||Buffer.alloc(0);});
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const port=server.address().port;
  const child=spawn(process.execPath,[path.join(root,'runtime/agent.mjs'),'--port',String(port),'--adapter',adapter,'--bundle',bundle,'--log',log],{stdio:'ignore'});
  t.after(async()=>{child.kill('SIGTERM');server.close();fs.rmSync(tmp,{recursive:true,force:true});});
  const deadline=Date.now()+5000;
  while(Date.now()<deadline&&(context.__fixtureMountCount!==1||!registered))await new Promise(r=>setTimeout(r,50));
  if(context.__fixtureMountCount!==1){console.error('stub diagnostic', {agentLog:fs.existsSync(log)?fs.readFileSync(log,'utf8'):'<no log>',registered:Boolean(registered),registeredBytes:registered.length,contextKeys:Object.keys(context)});}
  assert.equal(context.__fixtureMountCount,1,'initial page gets current-document evaluation');
  assert.match(registered,/__fixtureMountCount/,'agent registers addScriptToEvaluateOnNewDocument');
  const response=await fetch(`http://127.0.0.1:${port}/reload`,{method:'POST'});
  const state=await response.json();
  assert.equal(reloadCount,1);
  assert.equal(state.mountCount,2,'registered script runs again after reload');
  assert.equal(state.addScriptCount,1,'reload does not register a duplicate new-document script');
  await fetch(`http://127.0.0.1:${port}/marker-missing`,{method:'POST'});
  const deadline2=Date.now()+5000;
  while(Date.now()<deadline2 && (context.__fixtureMountCount||0)<3) await new Promise(r=>setTimeout(r,50));
  assert.equal(context.__fixtureMountCount,3,'agent re-evaluates the existing script after a marker loss');
  assert.equal(addScriptCount,1,'agent reuses the existing script id after target reload/rebuild');
  const records=fs.readFileSync(log,'utf8');
  assert.match(records,/target-injected/);
  assert.match(records,/target-reuse-new-document-script/);
});
