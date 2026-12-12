import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
const pw=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright-core');
const engine=process.argv[2]==='webkit'?'webkit':'chromium';
const browser=await pw[engine].launch({
  ...(process.env.BROWSER_PATH?{executablePath:process.env.BROWSER_PATH}:{}),
  ...(engine==='chromium'?{args:['--no-sandbox']}:{}),
});
const base='https://ika-primary-close.test';
const at=Date.parse('2026-12-31T23:59:59+09:00');
const modules=['client.js','receipt-backup.js','receipt-batch.js'];
const src=Object.fromEntries(await Promise.all(modules.map(async name=>[
  name,(await readFile(process.env.IKAGETTO_TEST_ROOT
    ? resolve(process.env.IKAGETTO_TEST_ROOT,'src','ranking',name)
    : new URL('../../src/ranking/'+name,import.meta.url),'utf8'))
    .replace(/https:\/\/[a-z0-9]+\.supabase\.co/g,base),
])));
assert.match(src['client.js'],/const enrollCountedStarts = false/);
assert.ok(Object.values(src).every(x=>!x.includes('.supabase.co')));
try {
  for (const mode of ['fishing','butcher','cooking']) for(const fault of ['refused','stalled','primary','fresh']){
    const ctx=await browser.newContext({serviceWorkers:'block'});
    const errors=[],unexpected=[],posts=[];
    const throttle=mode==='cooking'&&fault!=='stalled';
    let release;
    const gate=new Promise(resolve=>{release=resolve;});
    try {
      await ctx.addInitScript(({at,fault})=>{
        const denied=location.search==='?denied';
        window.time=at+(denied?0:5000);
        Date.now=()=>window.time;
        window.allowSave=!denied||fault==='primary';
        const set=Storage.prototype.setItem;
        Storage.prototype.setItem=function(k,v){
          if(!window.allowSave&&k.startsWith('ikagetto:ranking:pending-v1:'))throw Error('isolated primary denied');
          return set.call(this,k,v);
        };
        if(denied&&fault!=='primary')Object.defineProperty(window,'indexedDB',{get(){
          if(fault==='stalled')return {open(){window.startedOpen=true;return {};}};
          throw Error('isolated database denied');
        }});
        Object.defineProperty(Navigator.prototype,'onLine',{get:()=>location.search==='?recovered'});
        window.fixtureLocks=[];
        const request=navigator.locks.request.bind(navigator.locks);
        navigator.locks.request=(key,...args)=>{
          window.fixtureLocks.push(key);
          return request(key,...args);
        };
      },{at,fault});
      await ctx.route('**/*',async r=>{
        const u=new URL(r.request().url()),name=u.pathname.slice(1);
        if(u.origin===base&&u.pathname==='/')return r.fulfill({contentType:'text/html',body:'<script type="module">import * as ika from "/client.js";window.ika=ika;</script>'});
        if(u.origin===base&&src[name])return r.fulfill({contentType:'text/javascript',body:src[name]});
        if(u.origin===base&&u.pathname==='/favicon.ico')return r.fulfill({status:204});
        if(u.origin===base&&u.pathname==='/rest/v1/rpc/ikagetto_start_v1'){
          posts.push(r.request().postDataJSON());
          const first=posts.length===1;
          await gate;
          if(throttle&&first)return r.fulfill({status:503,headers:{'Retry-After':'120'},body:'fixture overload'});
          return r.fulfill({json:'accepted'});
        }
        unexpected.push(u.href);return r.abort();
      });
      const page=async phase=>{
        const p=await ctx.newPage();p.on('pageerror',e=>errors.push(String(e)));
        await p.goto(base+'/'+phase);await p.waitForFunction(()=>window.ika);return p;
      };
      const p=await page(fault==='fresh'?'?recovered':'?denied');
      const run=await p.evaluate(mode=>ika.startRankingRun(mode,mode==='fishing'?'':'確認用'),mode);
      const key='ikagetto:ranking:pending-v1:start:'+run.id;
      const read=q=>q.evaluate(k=>JSON.parse(localStorage.getItem(k)),key);
      if(fault==='fresh'){
        assert.deepEqual(await read(p),{operation:'start',run});
        for(let i=0;i<100&&posts.length===0;i++)await new Promise(r=>setTimeout(r,20));
        assert.equal(posts.length,1);
      }else{
        assert.deepEqual(await read(p),fault==='primary'?{operation:'start',run}:null);
        if(fault==='stalled')await p.waitForFunction(()=>window.startedOpen);
        await p.evaluate(t=>{window.time=t+5000;window.allowSave=true;window.dispatchEvent(new PageTransitionEvent('pagehide'));},at);
        assert.deepEqual(await read(p),fault==='primary'?{operation:'start',run}:{operation:'start',run,recoveredPrimary:true});
        await p.close();
        assert.deepEqual(posts,[]);
      }
      const tabs=await Promise.all([page('?recovered'),page('?recovered')]);
      await Promise.all(tabs.map(t=>t.evaluate(()=>window.dispatchEvent(new Event('online')))));
      await Promise.all(tabs.map(t=>t.waitForFunction(k=>fixtureLocks.includes(k),key)));
      // Hold the response until both followers demonstrably attempt the same browser lock.
      for(let i=0;i<100&&posts.length===0;i++)await new Promise(r=>setTimeout(r,20));
      assert.equal(posts.length,1);
      release();
      if(throttle){
        const dueKey='ikagetto:ranking:legacy-hold-v1:'+mode;
        const deadline=at+5000+120000;
        await Promise.all(tabs.map(t=>t.waitForFunction(({dueKey,deadline})=>Number(localStorage.getItem(dueKey))===deadline,{dueKey,deadline})));
        await Promise.all(tabs.map(t=>t.evaluate(ts=>{window.time=ts;window.dispatchEvent(new Event('online'));},deadline-1)));
        await Promise.all(tabs.map(t=>t.evaluate(async k=>{await navigator.locks?.request(k,()=>{});},key)));
        assert.equal(posts.length,1,'before the server deadline neither tab retries');
        await Promise.all(tabs.map(t=>t.evaluate(ts=>{window.time=ts;window.dispatchEvent(new Event('online'));},deadline)));
      }
      await Promise.all(tabs.map(t=>t.waitForFunction(k=>localStorage.getItem(k)===null,key)));
      await Promise.all(tabs.map(t=>t.evaluate(()=>window.dispatchEvent(new Event('online')))));
      await Promise.all(tabs.map(t=>t.evaluate(async k=>{await navigator.locks?.request(k,()=>{});},key)));
      const payload={p_run_id:run.id,p_mode:run.mode,p_display_name:run.name||null};
      assert.deepEqual(posts,throttle?[payload,payload]:[payload]);
      assert.deepEqual(errors,[]);
      assert.deepEqual(unexpected,[]);
      console.log(engine,mode,fault,'passed');
    }finally{release();await ctx.close();}
  }
}finally{await browser.close();}
