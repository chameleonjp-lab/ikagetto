import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
const read=path=>readFile(new URL('../../'+path,import.meta.url),'utf8');
const [main,butcher,cooking]=await Promise.all([
 read('src/main.js'),read('src/games/ButcherGame.js'),read('src/games/AjilloCookingGame.js'),
]);
const originalFishing=main.match(/function startFishing\(\) \{[\s\S]*?\n\}/)?.[0];
const startMethod=source=>source.match(/  start\(playerName = ''\) \{[\s\S]*?\n  \}/)?.[0];
assert.ok(originalFishing && startMethod(butcher) && startMethod(cooking), 'Cannot identify the actual entry points under test');

function execute(kind, errorAt){
 const order=[],calls=[];
 const player='開始タイミング検査';
 const phase=point=>{order.push(point);if(point===errorAt)throw Error('fixture: '+point);};
 const record=(mode,name)=>{calls.push({mode,name});phase('record');return {mode,name};};
 let run,receiver;
 if(kind==='fishing'){
  const make=new Function('phase','startRankingRun','name',`
   let activeAppMode,userSwappedInFight,manualSwapToggle,inspectCamInitialized,fishingPlayerName,fishingRun={old:true},fishingRanking;
   const audio={initOnGesture(){phase('prep');}},getPlayerName=()=>name,GuideStore={beginPlay(){},nextEnabled(){}},
     tutorial={beginPlay(){}},hud={setGuideEnabled(){},hideAll(){}},debugForcedLength=()=>undefined,
     engine={startGame(){phase('reset');return {specimen:{}};}},useSquidFor=()=>phase('ready');
   ${originalFishing}
   return {go:startFishing,get:()=>fishingRun};
  `);
  receiver=make(phase,record,player);
  run=()=>receiver.go();
 }else{
  const method=startMethod(kind==='butcher'?butcher:cooking);
  const compiled=new Function('startRankingRun','return function '+method.trim())(record);
  const classList={add(){},remove(){}};
  const game={rankingRun:{old:true},rankingResult:{clear(){if(kind==='butcher')phase('prep');}},fx:{clear(){if(kind==='cooking')phase('prep');}},el:{classList},elTop:{classList},elResScreen:{classList},
    guideCanvas:{style:{}},models:{resetForNewButcher(){phase('reset');},resetForCooking(){phase('reset');}},
    _refreshStepUI(){phase('ready');},_initCurrentStep(){phase('ready');}};
  receiver={get:()=>game.rankingRun};run=()=>compiled.call(game,player);
 }
 if(errorAt)assert.throws(run,{message:'fixture: '+errorAt});else run();
 return {calls,order,run:receiver.get(),player};
}

for(const mode of ['fishing','butcher','cooking']){
 test(mode+' records only a successfully initialized play',()=>{
   for(const failed of ['prep','reset','ready']){
     const e=execute(mode,failed);
     assert.deepEqual(e.calls,[],failed+' must leave no new start');
     assert.equal(e.run,null,'failed new game must not inherit old ranking receipt');
   }
   const success=execute(mode);
   assert.deepEqual(success.order,['prep','reset','ready','record']);
   assert.deepEqual(success.calls,[{mode,name:success.player}]);
   assert.deepEqual(success.run,success.calls[0]);
 });
}
