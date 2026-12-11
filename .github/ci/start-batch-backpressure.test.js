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
