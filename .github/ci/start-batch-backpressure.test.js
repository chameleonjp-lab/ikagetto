import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright-core');
const root=process.env.IKAGETTO_TEST_ROOT||fileURLToPath(new URL('../../',import.meta.url));
const origin='https://ikagetto-retry.invalid';
const started=Date.parse('2026-12-10T14:59:58Z');
const modes=['butcher','cooking','fishing'];

test('all three staged start modes honor a gateway Retry-After and keep original batch records', {timeout:15000},async()=>{
  const modules=new Map(await Promise.all(['client','receipt-backup','receipt-batch'].map(async p=>[p,await readFile(resolve(root,'src/ranking/'+p+'.js'),'utf8')])));
  const source=modules.get('client');
  assert.ok(source.includes('const enrollCountedStarts = false;'),'production enrollment stays off');
  const browser=await chromium.launch({args:['--no-sandbox'],...(process.env.CHROME_BIN?{executablePath:process.env.CHROME_BIN}:{})});
  const ctx=await browser.newContext({serviceWorkers:'block'});
  const sent=new Map(),unexpected=[];
  try {
    await ctx.route('**/*',route=>{
      const req=route.request(),u=new URL(req.url());
      if(u.origin===origin&&u.pathname==='/'){
        return route.fulfill({contentType:'text/html',body:'<script type="module">import * as game from "/client.js'+(u.searchParams.has('off')?'?off':'')+'";window.game=game;</script>'});
      }
      if(u.origin===origin&&u.pathname.match(/^\/[a-z-]+\.js$/)){
        const code=modules.get(u.pathname.slice(1,-3));
        if(code)return route.fulfill({contentType:'text/javascript',body:code.replace(/https:\/\/[^'"]+\.supabase\.co/g,origin)
          .replace('const enrollCountedStarts = false;',u.searchParams.has('off')?'const enrollCountedStarts = false;':'const enrollCountedStarts = true;')});
      }
      if(u.origin===origin&&u.pathname==='/rest/v1/rpc/ikagetto_start_batch_v1'){
        const body=req.postDataJSON(), previous=sent.get(body.p_mode)||[];
        sent.set(body.p_mode,[...previous,body]);
        return previous.length
          ? route.fulfill({json:{status:'accepted',accepted_through:body.p_from+body.p_play_ids.length-1,rejected:[]}})
          : route.fulfill({status:body.p_mode==='butcher'?503:429,contentType:'text/html',
              headers:{'Retry-After':body.p_mode==='butcher'?new Date(started+180000).toUTCString():'120'},
              body:'<p>fixture gateway throttling</p>'});
      }
      unexpected.push(u.href);return route.abort();
    });
    await ctx.addInitScript(t=>{
      window.fixtureAt=t;Date.now=()=>window.fixtureAt;
      window.tickBatch=null;
      window.setInterval=(fn,ms)=>{if(ms===5000)window.tickBatch=fn;return 1;};
    },started);
    let page=await ctx.newPage();
    await page.goto(origin);
    await page.waitForFunction(()=>window.game&&window.tickBatch);
    const runs=await page.evaluate(modes=>modes.map(mode=>game.startRankingRun(mode,'')),modes);
    const now=async (p,delta)=>await p.evaluate(t=>{window.fixtureAt=t;window.tickBatch();},started+delta);
    const size=()=>[...sent.values()].reduce((count,list)=>count+list.length,0);
    const until=async count=>{for(let i=0;i<100&&size()<count;i++)await new Promise(r=>setTimeout(r,25));assert.equal(size(),count);};
    await page.waitForTimeout(200);
    await now(page,60000);
    await until(3);
    const cooldowns=()=>page.evaluate(modes=>Promise.all(modes.map(mode=>new Promise((resolve,reject)=>{
      const r=indexedDB.open('ikagetto-start-receipts:v2:'+mode);
      r.onerror=()=>reject(r.error);
      r.onsuccess=()=>{
        const db=r.result, q=db.transaction('meta').objectStore('meta').get('s');
        q.onerror=()=>{db.close();reject(q.error);};
        q.onsuccess=()=>{db.close();resolve(q.result?.due);};
      };
    }))),modes);
    let due;
    for(let i=0;i<75;i++){
      due=await cooldowns();
      if(due.every(v=>v===started+180000))break;
      await page.waitForTimeout(25);
    }
    assert.deepEqual(due,[started+180000,started+180000,started+180000]);
    await page.close();
    page=await ctx.newPage();
    await page.goto(origin+'/?off');
    await page.waitForFunction(()=>window.game&&window.tickBatch);
    await now(page,179999);
    await page.waitForTimeout(160);
    assert.equal(size(),3,'the header applies before any JSON decoder runs');
    await now(page,180000);
    await until(6);
    for(const [i,mode] of modes.entries()){
      assert.deepEqual(sent.get(mode)[0],sent.get(mode)[1]);
      assert.deepEqual(sent.get(mode)[0].p_play_ids,[runs[i].id]);
      assert.deepEqual(sent.get(mode)[0].p_play_days,['2026-12-10']);
    }
    for (const run of runs) {
      const getStatus=()=>page.evaluate(async r=>{
        const {createReceiptOutbox}=await import('/receipt-batch.js');
        return createReceiptOutbox({indexedDB,keyRange:IDBKeyRange,uuid:()=>crypto.randomUUID(),
          dbName:'ikagetto-start-receipts:v2:'+r.mode}).getStatus(r.id);
      },run);
      let status;for(let i=0;i<80&&!status?.accepted;i++){status=await getStatus();if(!status?.accepted)await page.waitForTimeout(25);}
      assert.equal(status?.accepted,true);
    }
    await now(page,300000);await page.waitForTimeout(150);
    assert.equal(size(),6,'accepted totals must not resend');
    assert.deepEqual(unexpected,[]);
    console.log('fishing, butcher, cooking: 429/503 HTML with numeric/date Retry-After; reopen OFF keeps IDs and JST day; zero external requests.');
  } finally { await browser.close(); }
});

for(const denied of [false,true]) test('legacy starts honor seconds and dates after restart; primary writes refused: '+denied, {timeout:15000},async()=>{
const browser=await chromium.launch({args:['--no-sandbox'],...(process.env.CHROME_BIN?{executablePath:process.env.CHROME_BIN}:{})});
const origin='https://ikagetto-legacy.test';
const rpc='https://ikagetto-isolated-rpc.test';
const clock=Date.parse('2026-12-10T14:59:58Z');
const modules=Object.fromEntries(await Promise.all(['client','receipt-backup','receipt-batch'].map(async n=>[n,(await readFile(resolve(root,'src/ranking/'+n+'.js'),'utf8')).replace(/https:\/\/[a-z0-9]+\.supabase\.co/g,rpc)])));
assert.ok(modules.client.includes('const enrollCountedStarts = false;'));
if(Object.values(modules).some(s=>s.includes('.supabase.co')))throw Error('live endpoint in fixture');
let now=clock,calls=[];
const wait=async(check)=>{for(let i=0;i<70;i++){if(await check())return;await new Promise(r=>setTimeout(r,40));}throw Error('isolated observation missing');};
try{
const c=await browser.newContext({serviceWorkers:'block'});
if(denied)await c.addInitScript(()=>{
 const put=Storage.prototype.setItem;
 Storage.prototype.setItem=function(k,v){
  if(k.startsWith('ikagetto:ranking:pending-v1:')||k.startsWith('ikagetto:ranking:legacy-hold-v1:'))throw new DOMException('fixture denied','QuotaExceededError');
  return put.call(this,k,v);
 };
});
const headers={'access-control-allow-origin':origin,'access-control-allow-headers':'apikey,content-type','access-control-allow-methods':'POST,OPTIONS','access-control-expose-headers':'retry-after'};
await c.route('**/*',async route=>{
 const req=route.request(),u=new URL(req.url());
 if(u.origin===origin&&u.pathname==='/')return route.fulfill({contentType:'text/html',body:`<script>Date.now=()=>window.fixtureNow??${now};</script><script type="module">import * as game from "/client.js";window.game=game;</script>`});
 const path=u.pathname.slice(1,-3);
 if(u.origin===origin&&u.pathname.endsWith('.js')&&Object.hasOwn(modules,path))return route.fulfill({contentType:'text/javascript',body:modules[path]});
 if(u.origin!==rpc||u.pathname!=='/rest/v1/rpc/ikagetto_start_v1')return route.abort();
 if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
 const p=req.postDataJSON();calls.push(p);const count=calls.filter(x=>x.p_mode===p.p_mode).length;
 if(count===1&&p.p_mode!=='cooking')return route.fulfill({status:p.p_mode==='fishing'?429:503,headers:{...headers,'Retry-After':p.p_mode==='fishing'?'600':new Date(clock+600000).toUTCString()},contentType:'text/html',body:'<b>mock gateway</b>'});
 return route.fulfill({headers,json:'accepted'});
});
async function open(){const p=await c.newPage();await p.goto(origin);await p.waitForFunction(()=>window.game);return p;}
const p=await open();
const runs=await p.evaluate(()=>['fishing','butcher','cooking'].map(mode=>game.startRankingRun(mode,'')));
await wait(()=>calls.length===3);
if(denied){
 const backupRows=p=>p.evaluate(async()=>{
  const m=await import('/receipt-backup.js');
  return m.makeReceiptBackup(indexedDB,()=>false).pending();
 });
 await wait(async()=>{
  const [f,b]=await p.evaluate(async()=>{
   const m=await import('/receipt-backup.js'), db=m.makeReceiptBackup(indexedDB,()=>false);
   return Promise.all([db.legacyDue('fishing'),db.legacyDue('butcher')]);
  });
  const rows=await backupRows(p);
  return f===clock+600000&&b===f&&rows.length===2&&rows.every(x=>x.job.operation==='start');
 });
}
await new Promise(r=>setTimeout(r,220));await p.close();
now=clock+65000;const q=await open();await new Promise(r=>setTimeout(r,280));assert.equal(calls.length,3,'must not replay either held legacy start at +65s');
const wake=(p,t)=>p.evaluate(t=>{window.fixtureNow=t; window.dispatchEvent(new Event('online'));},t);
await wake(q,clock+599999);await new Promise(r=>setTimeout(r,150));assert.equal(calls.length,3);
await wake(q,clock+600000);await wait(()=>calls.length>=5);
await wake(q,clock+750000);await new Promise(r=>setTimeout(r,120));assert.equal(calls.length,5);
if(denied)await wait(async()=>(await q.evaluate(async()=>{
 const m=await import('/receipt-backup.js');return m.makeReceiptBackup(indexedDB,()=>false).pending();
})).length===0);
for(const run of runs)assert.deepEqual(calls.filter(x=>x.p_mode===run.mode).map(x=>x.p_run_id),Array(run.mode==='cooking'?1:2).fill(run.id));
console.log('PASS all modes: numeric/date 600s wait; cooking not held; same IDs; no later replay.');
}finally{await browser.close();}
});
