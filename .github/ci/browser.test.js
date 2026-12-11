import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { resolve, sep } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright-core';

const gameUrl = 'https://chameleonjp-lab.github.io/ikagetto/';
const threeCdn = 'https://cdn.jsdelivr.net/npm/three@0.169.0/';
const root = resolve(process.env.IKAGETTO_TEST_ROOT || fileURLToPath(new URL('../../', import.meta.url)));
const fixture = fileURLToPath(new URL('./fishing-fixture.js', import.meta.url));
const three = new URL('./node_modules/three/', import.meta.url);

function resolveGamePath(url) {
  const base = new URL(gameUrl);
  if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) return null;
  let path;
  try { path = decodeURIComponent(url.pathname.slice(base.pathname.length)) || 'index.html'; }
  catch { return null; }
  if (path === '.github/ci/fishing-fixture.js') return fixture;
  if (!/^(index\.html|ranking\.html|(?:src|assets)\/[a-zA-Z0-9_.\/-]+)$/.test(path)) return null;
  if (path.split('/').some(part => !part || part === '.' || part === '..')) return null;
  const dest = resolve(root, path);
  return dest.startsWith(root + sep) ? dest : null;
}

async function tapCenter(page, selector) {
  const button = page.locator(selector);
  await button.waitFor();
  const { x, y, width, height } = await button.boundingBox();
  const viewport = page.viewportSize();
  assert.ok(x >= 0 && y >= 0 && x + width <= viewport.width + 1 && y + height <= viewport.height + 1, selector);
  await page.touchscreen.tap(x + width / 2, y + height / 2);
}

function rankingRows(offset) {
  if (offset === 100) return [{ rank: 101, display_name: 'Fisher 101', score: 48000, has_more: false }];
  return Array.from({ length: 100 }, (_, index) => ({
    rank: index < 2 ? 1 : index + 1,
    display_name: index === 0 ? 'New record' : index === 1 ? 'Legacy record' : `Fisher ${index + 1}`,
    score: index < 2 ? 80000 : 50000 - index,
    has_more: true,
    ...(index === 0 ? { length_meters: 50, weight_kg: 45000, elapsed_ms: 166000 } : {}),
  }));
}

test('short mobile play, result and paginated ranking load offline', { timeout: 55000 }, async () => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_BIN || chromium.executablePath(),
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  try {
    const page = await browser.newPage({
      isMobile: true, hasTouch: true, serviceWorkers: 'block', reducedMotion: 'reduce', viewport: { width: 402, height: 700 },
    });
    page.setDefaultTimeout(12000);
    await page.addInitScript(() => { window.ikagettoFixtureStarts = []; });
    const errors = [];
    const requestedPages = [];
    const unexpectedApi = [];
    const unexpectedExternal = [];
    let serveRankings = false;
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.href.startsWith(gameUrl)) {
        const path = resolveGamePath(url);
        if (!path) return route.fulfill({ status: 404 });
        if (url.pathname.endsWith('/src/ranking/client.js')) {
          const source = await readFile(path, 'utf8');
          const marker = 'export function startRankingRun(mode, name = getPlayerName()) {';
          assert.ok(source.includes(marker));
          return route.fulfill({
            contentType: 'text/javascript',
            body: source.replace(marker, marker + '\n  window.ikagettoFixtureStarts.push(mode);'),
          });
        }
        if (url.pathname.endsWith('/src/main.js')) {
          const source = await readFile(path, 'utf8');
          return route.fulfill({ contentType: 'text/javascript',
            body: source + '\nif(isMockRanking()) window.ikagettoFixtureCookingMenu = () => { butcherGame.hide(); flowMenus.showPostButcherMenu(); };',
          });
        }
        return route.fulfill({ path });
      }
      if (url.href.startsWith(threeCdn)) {
        const path = url.href.slice(threeCdn.length);
        return route.fulfill({ path: fileURLToPath(new URL(path, three)), headers: { 'Access-Control-Allow-Origin': '*' } });
      }
      if (url.hostname.endsWith('.supabase.co')) {
        if (serveRankings && url.pathname.endsWith('/ikagetto_stats_v1')) {
          return route.fulfill({ json: [{ total_play_count: 101, player_count: 101, fishing: 101, butcher: 0, cooking: 0 }] });
        }
        if (serveRankings && url.pathname.endsWith('/ikagetto_board_page_v3')) {
          const args = route.request().postDataJSON();
          requestedPages.push(args);
          return route.fulfill({ json: rankingRows(args.p_offset) });
        }
        unexpectedApi.push(url.pathname);
      } else {
        unexpectedExternal.push(url.origin + url.pathname);
      }
      return route.abort();
    });

    await page.goto(gameUrl + '?mockRanking=1&colossal=50&lang=en', { waitUntil: 'commit' });
    await page.locator('canvas.webgl-canvas').waitFor();
    assert.deepEqual(await page.evaluate(() => window.ikagettoFixtureStarts), []);
    const guide = page.locator('#btn-home-guide');
    assert.equal(await guide.getAttribute('aria-checked'), 'true');
    await guide.tap();
    assert.equal(await guide.getAttribute('aria-checked'), 'false');
    const homeRanking = new URL(await page.locator('#home-ranking-link').getAttribute('href'));
    assert.equal(homeRanking.origin + homeRanking.pathname, 'https://chameleonjp-lab.github.io/chameleonjp_lab/ranking.html');
    assert.equal(homeRanking.search, '?game=ikagetto&lang=en&mode=fishing');
    await page.evaluate(async () => {
      const { startRankingRun, finishRankingRun, isMockRanking } = await import('./src/ranking/client.js');
      if (!isMockRanking()) throw new Error('Refusing to create test records outside mock ranking mode');
      for (let i = 0; i < 31; i++) {
        const run = startRankingRun('fishing', 'CI Fixture ' + i);
        const result = await finishRankingRun(run, 10000 - i, {
          lengthMeters: 20, weightKg: 500, elapsedTime: 60,
        });
        if (!result) throw new Error('Failed to seed in-memory test ranking');
      }
    });
    await page.evaluate(() => { window.ikagettoFixtureStarts.length = 0; });
    await page.locator('#home-player-name').fill('CI Angler');
    await page.locator('#btn-home-play').tap();
    await page.waitForFunction(() => window.ikagettoDebug?.engine.phase === 'SEARCH');
    assert.deepEqual(await page.evaluate(() => window.ikagettoFixtureStarts), ['fishing']);
    await page.evaluate(() => { window.ikagettoDebug.engine.depth = 600; });
    await page.locator('#colossal-alert.lv5').waitFor();
    await page.touchscreen.tap(201, 120);
    await page.locator('#colossal-alert').waitFor({ state: 'hidden' });

    await page.evaluate(() => {
      const engine = window.ikagettoDebug.engine;
      for (let frame = 0; frame < 200 && engine.getSnapshot().squid.lureStage !== 'WRAP'; frame++) engine.update(0.05);
    });
    await page.locator('#btn-hook').tap();
    await page.waitForFunction(() => window.ikagettoDebug.engine.phase === 'FIGHT');
    const expected = await page.evaluate(async () => {
      const { finishFight, seededRandom } = await import('./.github/ci/fishing-fixture.js');
      const savedRandom = Math.random;
      try {
        Math.random = seededRandom(103298);
        return finishFight(window.ikagettoDebug.engine);
      } finally {
        Math.random = savedRandom;
      }
    });
    assert.equal(expected.phase, 'INSPECT', expected.failureCode);
    await tapCenter(page, '#btn-show-result');
    await page.locator('#fr-rank').getByText('EX', { exact: true }).waitFor();
    assert.equal(await page.locator('#fr-len').textContent(), '50 m');
    await page.waitForFunction((score) => document.querySelector('#fr-score').textContent.includes(score),
      expected.result.score.toLocaleString('en-US'));
    const resultBoard = page.locator('#fishing-result-ui .result-board');
    await resultBoard.locator('li').nth(29).waitFor();
    assert.equal(await resultBoard.locator('li').count(), 30);
    assert.match(await resultBoard.locator('li').first().textContent(), /CI Angler/);
    assert.equal(await resultBoard.locator('a').getAttribute('href'),
      'https://chameleonjp-lab.github.io/chameleonjp_lab/ranking.html?game=ikagetto&lang=en&mode=fishing');
    for (const viewport of [{ width: 402, height: 700 }, { width: 874, height: 402 }]) {
      await page.setViewportSize(viewport);
      for (const selector of ['#fr-btn-x', '#fr-btn-next', '#fishing-result-ui .result-board a']) {
        assert.equal(await page.locator(selector).evaluate(element => {
          const box = element.getBoundingClientRect();
          if (box.left < 0 || box.top < 0 || box.right > innerWidth || box.bottom > innerHeight) return false;
          return element.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
        }), true, selector + ' in ' + viewport.width + '×' + viewport.height);
      }
      assert.equal(await resultBoard.locator('ol').evaluate(list => {
        list.scrollTop = list.scrollHeight;
        const scrolls = list.scrollTop > 0;
        list.scrollTop = 0;
        return scrolls;
      }), true);
    }
    await tapCenter(page, '#fr-btn-next');
    await page.locator('#flow-menu-stack button').first().tap();
    await page.locator('#butcher-top').waitFor();
    assert.deepEqual(await page.evaluate(() => window.ikagettoFixtureStarts), ['fishing','butcher']);
    // Still exercise the cooking button and real scene; only the lengthy
    // completion of the previous mode is replaced with its normal menu.
    await page.evaluate(() => window.ikagettoFixtureCookingMenu());
    assert.deepEqual(await page.evaluate(() => window.ikagettoFixtureStarts), ['fishing','butcher']);
    await page.locator('#flow-menu-stack button').first().tap();
    await page.locator('#cook-top').waitFor();
    assert.deepEqual(await page.evaluate(() => window.ikagettoFixtureStarts), ['fishing','butcher','cooking']);

    serveRankings = true;
    await page.goto(gameUrl + 'ranking.html?lang=en', { waitUntil: 'commit' });
    const rows = page.locator('#board-rows tr');
    await rows.nth(99).waitFor();
    assert.equal(await rows.count(), 100);
    assert.deepEqual(await rows.locator('td:last-child').allTextContents().then(values => values.slice(0, 2)), ['80,000', '80,000']);
    assert.match(await rows.first().locator('.catch-metrics').textContent(), /50 m.+45,000 kg.+166 s/);
    assert.equal(await rows.nth(1).locator('.catch-metrics').count(), 0);
    await page.locator('[data-page-step="1"]').first().tap();
    await rows.getByText('Fisher 101', { exact: true }).waitFor();
    assert.equal(await rows.count(), 1);
    assert.deepEqual(requestedPages, [
      { p_mode: 'fishing', p_limit: 100, p_offset: 0 },
      { p_mode: 'fishing', p_limit: 100, p_offset: 100 },
    ]);
    assert.equal(new URL(await page.locator('#ranking-details').getAttribute('href')).searchParams.get('game'), 'ikagetto');
    const hall = page.getByRole('link', { name: 'Hall of Fame' });
    assert.equal(await hall.getAttribute('href'),
      'https://chameleonjp-lab.github.io/chameleonjp_lab/ranking.html?game=ikagetto&lang=en&mode=hall');
    await page.locator('#language').selectOption('ja');
    assert.equal(new URL(await page.getByRole('link', { name: '殿堂入り' }).getAttribute('href')).searchParams.get('lang'), 'ja');
    assert.deepEqual(unexpectedApi, [], 'mock play must not reach Supabase');
    assert.deepEqual(unexpectedExternal, [], 'mock play must not request unexpected hosts');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('successful batch waits a minute even when another tab exits', { timeout: 20000 }, async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || chromium.executablePath() });
  try {
    const ctx = await browser.newContext({ serviceWorkers: 'block' });
    await ctx.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.href === gameUrl + 'receipt-fixture') return route.fulfill({
        contentType: 'text/html',
        body: '<script type="module">import {createReceiptOutbox} from "./src/ranking/receipt-batch.js"; window.outbox=createReceiptOutbox({indexedDB,keyRange:IDBKeyRange,uuid:()=>crypto.randomUUID()});</script>',
      });
      if (url.href === gameUrl + 'src/ranking/receipt-batch.js') return route.fulfill({
        path: resolveGamePath(url), contentType:'application/javascript',
      });
      return route.abort();
    });
    const open = async () => {
      const page = await ctx.newPage();
      await page.goto(gameUrl + 'receipt-fixture');
      await page.waitForFunction(() => window.outbox);
      return page;
    };
    const [a, b] = await Promise.all([open(), open()]);
    const now = Date.parse('2026-12-07T14:59:59Z');
    const lastId = await a.evaluate(async time => {
      let id;
      for (let i = 0; i < 31; i++) {
        id = crypto.randomUUID();
        await outbox.append(id, time + i * 100, ''); // No rankings or network calls.
      }
      return id;
    }, now);
    const sent = await a.evaluate(time => outbox.claim(time + 4000, true, 'a'), now);
    assert.equal(sent.rows.length, 30);
    assert.equal(await a.evaluate(([packet, time]) => outbox.settle(packet, {
      status:'accepted', accepted_through:30, rejected:[],
    }, time + 4001, () => 0.5), [sent, now]), true);
    assert.equal(await b.evaluate(time => outbox.claim(time + 4002, true, 'b-early'), now), null);
    assert.equal(await b.evaluate(time => outbox.claim(time + 64000, true, 'b-boundary'), now), null);
    const remaining = await b.evaluate(time => outbox.claim(time + 64001, true, 'b'), now);
    assert.equal(remaining.producer, sent.producer);
    assert.deepEqual(remaining.rows.map(row => [row.seq, row.id, row.day]), [[31, lastId, '2026-12-08']]);
    const claim = (page, t, owner) => page.evaluate(([t, owner]) => outbox.claim(t, true, owner), [t, owner]);
    const settle = (page, packet, t, accepted_through, rejected=[], retry_after_seconds=0) =>
      page.evaluate(([p, t, a, r, retry]) => outbox.settle(p, {
        status:'accepted', accepted_through:a, rejected:r, retry_after_seconds:retry,
      }, t, () => 0.5), [packet, t, accepted_through, rejected, retry_after_seconds]);
    await settle(b, remaining, now + 64002, 31);
    let t = now + 130000;
    const ids = await a.evaluate(async time => {
      const ids=[];
      for (let i=0; i<35; i++) {
        const id=crypto.randomUUID();
        await outbox.append(id,time,'fixture');
        ids.push(id);
      }
      return ids;
    }, t);
    let packet = await claim(a,t,'partial-a');
    assert.equal(packet.first,32);
    await settle(a,packet,t,32,[{slot:32,reason:'invalid_play_day'}],90);
    assert.deepEqual(await b.evaluate(id=>outbox.getStatus(id),ids[0]), {
      known:true,accepted:false,rejected:'invalid_play_day',
    });
    assert.equal(await claim(b,t+89999,'early'),null);
    t+=90000;
    for (let ack=33; ack<=36; ack++) {
      packet = await claim(b,t,'partial-'+ack);
      assert.ok(packet,'a progressing receipt must not extend the one-minute interval');
      assert.equal(packet.first,ack);
      assert.equal(packet.rows[0].id,ids[ack-32]);
      assert.equal(await claim(a,t,'competing-tab'),null);
      await settle(b,packet,t,ack);
      t+=60000;
    }
    assert.deepEqual(await a.evaluate(id=>outbox.getStatus(id),ids[0]),{
      known:true,accepted:false,rejected:'invalid_play_day',
    });
    assert.deepEqual(await a.evaluate(id=>outbox.getStatus(id),ids[5]),{
      known:true,accepted:false,rejected:null,
    });
  } finally { await browser.close(); }
});

test('a pending result notices a start accepted in another tab', {timeout: 25000}, async () => {
 const browser = await chromium.launch({executablePath:process.env.CHROME_BIN || chromium.executablePath()});
try{
 for(const mode of ['fishing','butcher','cooking']){
 const ctx=await browser.newContext({serviceWorkers:'block'});
 const calls=[];
 const accepted=new Set();
 await ctx.route('**/*',async r=>{
  const url=new URL(r.request().url());
  if(url.origin!=='https://ika.test') return r.abort('blockedbyclient');
  if(url.pathname.startsWith('/rest/')){
   const payload=r.request().postDataJSON(), method=url.pathname.split('/').at(-1); calls.push([method,payload]);
   if(method==='ikagetto_start_batch_v1'){payload.p_play_ids.forEach(x=>accepted.add(x));return r.fulfill({json:{status:'accepted',accepted_through:payload.p_from+payload.p_play_ids.length-1,rejected:[]}})}
   assert.match(method,/^ikagetto_(finish_v1|fishing_finish_v2)$/);
   assert.ok(accepted.has(payload.p_run_id),'finish must follow the same receipt');
   return r.fulfill({json:[{rank:1,play_count:1}]});
  }
  if(['/client.js','/receipt-batch.js','/receipt-backup.js'].includes(url.pathname)) {
   let body=await readFile(resolve(root,'src/ranking',url.pathname.slice(1)),'utf8');
   if(url.pathname==='/client.js') {
     body=body.replace('const enrollCountedStarts = false;','const enrollCountedStarts = true;')
       .replace(/const projectUrl = .*;/,"const projectUrl = 'https://ika.test';")
       .replace(/const publicKey = .*;/,"const publicKey = 'fixture';");
   }
   return r.fulfill({contentType:'application/javascript',body});
  }
  return r.fulfill({contentType:'text/html',body:`<script type=module>import * as rank from '/client.js';window.rank=rank</script>`});
 });
 await ctx.addInitScript(()=>{
  const fixed=Date.parse('2026-12-08T14:59:01Z');
  Date.now=()=>fixed+(window.skew??0);
  window.ticks=[];
  window.setInterval=(f)=>window.ticks.push(f);
  const original=Storage.prototype.setItem;
  Storage.prototype.setItem=function(k,v){if(window.blockFinish && k.includes(':finish:')) throw new DOMException('fixture','QuotaExceededError'); return original.call(this,k,v);};
 });
 const a=await ctx.newPage(), b=await ctx.newPage();
 for(const p of [a,b]){await p.goto('https://ika.test/');await p.waitForFunction(()=>window.rank)};
 const id=await a.evaluate(async mode=>{
  window.blockFinish=true;
  const run=rank.startRankingRun(mode,'player');
  const result=rank.finishRankingRun(run,10,{lengthMeters:1,weightKg:1,elapsedTime:1});
  window.notified=false; rank.watchRankingFinish(result,()=>window.notified=true);
  if(await result!==null) throw new Error('initial result must be held');
  return run.id;
 },mode);
 assert.deepEqual(calls,[]);
 for(let i=0;i<60&&!calls.length;i++){
  await b.evaluate(()=>{window.skew=61000;window.ticks[0]();});
  await new Promise(r=>setTimeout(r,20));
 }
 assert.equal(calls.length,1,'B must accept exactly one batch before the finish');
 let ready=false;
 for(let i=0;i<60&&!ready;i++){
  ready=await b.evaluate(mode=>new Promise((resolve,reject)=>{const r=indexedDB.open('ikagetto-start-receipts:v2:'+mode,1);r.onerror=()=>reject(r.error);r.onsuccess=()=>{const d=r.result; const q=d.transaction('meta').objectStore('meta').get('s');q.onsuccess=()=>{d.close();resolve(q.result?.ack===1)};};}),mode);
  if(!ready)await new Promise(r=>setTimeout(r,20));
 }
 assert.equal(ready,true);
 assert.equal(calls[0][1].p_play_ids[0],id);
 assert.equal(calls[0][1].p_play_days[0],'2026-12-08');
 await a.evaluate(()=>{
  window.skew=65000;
  window.dispatchEvent(new Event('pagehide'));
 });
 await new Promise(resolve=>setTimeout(resolve,80));
 assert.equal(calls.filter(([kind])=>kind.includes('finish')).length,0,
   'pagehide only attempts a durable start batch, not a non-keepalive result');
 await a.evaluate(()=>window.ticks[0]());
 await a.waitForFunction(()=>window.notified);
 assert.equal(calls.filter(([kind])=>kind.endsWith('_batch_v1')).length,1);
 assert.equal(calls.filter(([kind])=>kind.includes('finish')).length,1);
 assert.equal(calls[0][1].p_mode,mode);
 await ctx.close();
 }
}finally{await browser.close();}
});

test('all modes restore a result after the primary storage becomes full and the tab closes', {timeout: 30000}, async () => {
 const c=await chromium.launch({executablePath:process.env.CHROME_BIN || chromium.executablePath()});
const base='https://ika.test',results=[];
try{
for(const mode of ['fishing','butcher','cooking']){
 const ctx=await c.newContext({serviceWorkers:'block'});const calls=[], accepted=new Set(), errors=[],unexpected=[];
 let serving=false;
 const enabled=(await readFile(resolve(root,'src/ranking/client.js'),'utf8')).replace('const enrollCountedStarts = false;','const enrollCountedStarts = true;').replace(/const projectUrl = .*;/,"const projectUrl = 'https://ika.test';").replace(/const publicKey = .*;/,"const publicKey = 'fixture';");
 await ctx.route('**/*',async r=>{
  const u=new URL(r.request().url());
  if(u.origin!==base){unexpected.push(u.origin);return r.abort();}
  if(u.pathname.startsWith('/rest/')){
   const payload=r.request().postDataJSON(), method=u.pathname.split('/').at(-1);calls.push([method,payload]);
   if(method==='ikagetto_start_batch_v1'){
    if(!serving)return r.fulfill({status:503,json:{}});
    payload.p_play_ids.forEach(x=>accepted.add(x));return r.fulfill({json:{status:'accepted',accepted_through:payload.p_from+payload.p_play_ids.length-1,rejected:[]}});
   }
   assert.match(method, /^ikagetto_(finish_v1|fishing_finish_v2)$/);
   assert.ok(accepted.has(payload.p_run_id),'finish must follow the same receipt');
   return r.fulfill({json:[{rank:1,play_count:1}]});
  }
  if(u.pathname==='/client.js')return r.fulfill({contentType:'text/javascript',body:enabled});
  if(u.pathname==='/client-off.js')return r.fulfill({contentType:'text/javascript',body:enabled.replace('const enrollCountedStarts = true;','const enrollCountedStarts = false;')});
  if(u.pathname==='/receipt-batch.js'||u.pathname==='/receipt-backup.js')return r.fulfill({contentType:'text/javascript',body:await readFile(resolve(root,'src/ranking',u.pathname.slice(1)),'utf8')});
  return r.fulfill({contentType:'text/html',body:`<script type=module>import * as rank from '${u.searchParams.has('off')?'/client-off.js':'/client.js'}';window.rank=rank</script>`});
 });
 await ctx.addInitScript(()=>{
  const fixed=Date.parse('2026-12-08T14:59:55Z');Date.now=()=>fixed+(window.skew??0);window.ticks=[];window.setInterval=f=>window.ticks.push(f);
  const setter=Storage.prototype.setItem;
  Storage.prototype.setItem=function(k,v){if(k.includes(':pending-v1:'))throw new DOMException('fixture storage is full','QuotaExceededError');return setter.call(this,k,v);};
 });
 const open=async off=>{const p=await ctx.newPage();p.on('pageerror',e=>errors.push(e.message));await p.goto(base+(off?'/?off':''));await p.waitForFunction(()=>!!window.rank);return p;};
 const a=await open(false);
 const id=await a.evaluate(async mode=>{
  const run=rank.startRankingRun(mode,'固定名');
  const x=await rank.finishRankingRun(run,10,{lengthMeters:1,weightKg:1,elapsedTime:1});
  if(x!==null)throw Error('premature finish');
  return run.id;
 },mode);
 assert.deepEqual(calls,[]);
 await a.close();serving=true;
 const b=await open(true);
 for(let i=0;i<40&&!calls.some(([m])=>m.includes('finish'));i++){
  await b.evaluate(()=>{window.skew=80000;for(const t of window.ticks)t();});
  await new Promise(r=>setTimeout(r,23));
 }
 const starts=calls.filter(([m])=>m.endsWith('batch_v1'));
 const ends=calls.filter(([m])=>m.includes('finish'));
 console.log(JSON.stringify({mode,starts:starts.length,ends:ends.length,jst:starts[0]?.[1]?.p_play_days,unexpected,errors}));
 assert.equal(starts.length,1);
 assert.equal(starts[0][1].p_play_ids[0],id);
 assert.equal(starts[0][1].p_play_days[0],'2026-12-08');
 assert.equal(starts[0][1].p_mode,mode);
 assert.equal(ends.length,1);
 assert.equal(ends[0][1].p_run_id,id);
 assert.equal(ends[0][1].p_score,10);
 assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);
 results.push(mode);await ctx.close();
}
 console.log(JSON.stringify({passed:results}));
}finally { await c.close(); }

});
