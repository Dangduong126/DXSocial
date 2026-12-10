const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const read=name=>fs.readFileSync(path.join(__dirname,'..',name),'utf8');
const bg=read('background.js'), kit=read('lib/fbkit.js'), app=read('dashboard/app.js');
function setsHarness() {
 const db={groups:[{id:'a',ownerUid:'u'},{id:'b',ownerUid:'u'},{id:'foreign',ownerUid:'v'}]};let n=0;
 const ctx={getCookieVal:async()=> 'u',get:async(k,d)=>structuredClone(db[k]??d),set:async(k,v)=>{db[k]=structuredClone(v);},uid:()=>String(++n)};
 vm.createContext(ctx);vm.runInContext(bg.slice(bg.indexOf('let groupSetsChain'),bg.indexOf('async function scanPages')),ctx);
 return {ctx,db};
}
test('group sets persist selected groups, update, rename and delete without deleting groups',async()=>{
 const {ctx,db}=setsHarness();
 const one=await ctx.changeGroupSet({ownerUid:'u',name:'Tập 1',groupIds:['a','b','a','foreign']});
 assert.equal(one.groupIds.join(','),'a,b');
 await ctx.changeGroupSet({id:one.id,ownerUid:'u',name:'Tập mới',groupIds:['b']});
 assert.equal(db.groupSets[0].name,'Tập mới');assert.equal(db.groupSets[0].groupIds.join(','),'b');
 await ctx.changeGroupSet({id:one.id,ownerUid:'u',remove:true});
 assert.equal(db.groupSets.length,0);assert.equal(db.groups.length,3);
});
test('group sets reject cross-account writes, duplicates and empty selection',async()=>{
 const {ctx}=setsHarness();
 await assert.rejects(ctx.changeGroupSet({ownerUid:'v',name:'Bad',groupIds:['foreign']}),/Tài khoản/);
 await assert.rejects(ctx.changeGroupSet({ownerUid:'u',name:'Empty',groupIds:[]}),/ít nhất/);
 await ctx.changeGroupSet({ownerUid:'u',name:'Tập 1',groupIds:['a']});
 await assert.rejects(ctx.changeGroupSet({ownerUid:'u',name:'tập 1',groupIds:['b']}),/tồn tại/);
});
test('concurrent group set saves preserve both sets',async()=>{
 const {ctx,db}=setsHarness();
 await Promise.all([ctx.changeGroupSet({ownerUid:'u',name:'One',groupIds:['a']}),ctx.changeGroupSet({ownerUid:'u',name:'Two',groupIds:['b']})]);
 assert.equal(db.groupSets.length,2);
});
test('group selections survive search filters but reset on account switch',()=>{
 const ctx={S:{fbSession:{id:'u'},groups:[{id:'a'},{id:'b'}]},$$:(_,box)=>box.inputs};vm.createContext(ctx);
 vm.runInContext(app.slice(app.indexOf('const groupSelections ='),app.indexOf('function renderGroupSetOptions')),ctx);
 const box={inputs:[]};ctx.groupSelection(box);
 box.inputs=[{value:'a',checked:true}];ctx.groupSelection(box);
 box.inputs=[{value:'b',checked:true}];assert.equal([...ctx.groupSelection(box)].join(','),'a,b');
 box.inputs=[{value:'b',checked:false}];assert.equal([...ctx.groupSelection(box)].join(','),'a');
 ctx.S.fbSession.id='v';assert.equal(ctx.groupSelection(box).size,0);
});
function scanHarness(count=120,loadingUntil=0) {
 let now=0,top=0;const body={},docEl={scrollHeight:count*300};
 const heading={textContent:`Tất cả các nhóm bạn đã tham gia (${count})`};
 const scroller={parentElement:body,clientHeight:500,scrollHeight:count*300,dispatchEvent:()=>{},querySelectorAll:()=>[]};
 Object.defineProperty(scroller,'scrollTop',{get:()=>top,set:value=>{top=Math.max(0,Math.min(value,scroller.scrollHeight));}});
 const nodePool=new Map();
 const getNode=i=>{
   if(!nodePool.has(i)) nodePool.set(i,{href:`https://www.facebook.com/groups/${1000+i}/`,textContent:`Group ${i}`,parentElement:scroller,querySelectorAll:()=>[],getAttribute:()=>'',querySelector:()=>null});
   return nodePool.get(i);
 };
 const anchors=()=>{
   const limit=Math.min(count,Math.max(1,Math.floor(top/300)+1));
   const out=[];
   for(let i=0;i<limit;i++) out.push(getNode(i));
   return out;
 };
 const ctx={Map,Set,WeakSet,Date:{now:()=>now},
 window:{innerHeight:800,scrollBy:(_,dy)=>{top=Math.max(0,Math.min(count*300,top+dy));},scrollTo:()=>{top=Math.min(count*300,top+2400);}},
 document:{body,documentElement:docEl,scrollingElement:docEl,querySelector:()=>null,
   querySelectorAll:sel=>sel.includes('heading')?[heading]:sel.includes('a[href')?anchors():sel.includes('progressbar')&&now<loadingUntil?[{}]:[]},
 getComputedStyle:el=>({overflowY:el===scroller?'auto':'visible'}),
 sleep:async ms=>{now+=ms;},checkSession:()=>null,findAvatarNear:()=>'',visible:()=>true,enabled:()=>true,labelOf:()=>'',click:()=>{},Event:class{}};
 vm.createContext(ctx);vm.runInContext(kit.slice(kit.indexOf('  const RESERVED_GROUP_SLUGS'),kit.indexOf('  async function scrapePages')),ctx);
 return {ctx,get now(){return now;}};
}
test('scan handles large group counts (e.g. 961+) incrementally using delta batches without rescanning',async()=>{
 const h=scanHarness(961,0);let result,passes=0;const collected=[];
 do {
   result=await h.ctx.scrapeGroups({reset:passes===0,rounds:10});
   collected.push(...result.items);
   passes++;
 }while(!result.complete&&passes<120);
 assert.equal(result.complete,true);assert.equal(result.expectedTotal,961);assert.equal(result.count,961);
 assert.equal(collected.length,961);assert.equal(new Set(collected.map(g=>g.id)).size,961);
});
test('loading indicators and expectedTotal prevent early scan completion',async()=>{
 const h=scanHarness(10,20000);
 const first=await h.ctx.scrapeGroups({reset:true,rounds:10});
 assert.equal(first.complete,false);
 let res;for(let i=0;i<10;i++){res=await h.ctx.scrapeGroups({rounds:10});if(res.complete)break;}
 assert.equal(res.complete,true);assert(h.now>=20000);
});
