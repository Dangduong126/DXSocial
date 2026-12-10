const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm'), path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../background.js'), 'utf8');
const section = (start,end) => source.slice(source.indexOf(start),source.indexOf(end,source.indexOf(start)));
function harness() {
  const session={}, opened=[], closed=[];
  const ctx={Date, Map, operationEpoch:0, stoppedError:()=>new Error('stopped'),
    chrome:{storage:{session:{get:async key=>({[key]:session[key]}),set:async values=>Object.assign(session,values)}},windows:{remove:async id=>closed.push(id)}},
    openWorkWindow:async(url,focused)=>{opened.push({url,focused});return {win:{id:7},tabId:8};},
  };
  vm.createContext(ctx);
  vm.runInContext(section('const profileLookups =','async function runInTempOrExistingSocialTab'),ctx);
  return {ctx,session,opened,closed};
}
test('simultaneous profile checks share a single lookup',async()=>{
  const h=harness(); let reads=0;
  const read=async()=>{reads++; return {ok:true,avatar:''};};
  const [a,b]=await Promise.all([h.ctx.lookupProfile('ig:1',read),h.ctx.lookupProfile('ig:1',read)]);
  assert.equal(reads,1); assert.equal(a,b);
});
test('missing avatar and failed lookups do not reopen pages for five minutes',async()=>{
  const h=harness(); let reads=0;
  const read=async()=>{reads++;return {ok:true,avatar:''};};
  await h.ctx.lookupProfile('ig:1',read);
  await h.ctx.lookupProfile('ig:1',read);
  assert.equal(reads,1);
  await assert.rejects(h.ctx.lookupProfile('fb:1',async()=>{reads++;throw new Error('offline');}),/offline/);
  assert.equal(await h.ctx.lookupProfile('fb:1',read),null); assert.equal(reads,2);
});
test('explicit refresh, expired cache and another account can fetch new data',async()=>{
  const h=harness(); let reads=0;const read=async()=>({revision:++reads});
  await h.ctx.lookupProfile('th:1',read);
  await h.ctx.lookupProfile('th:1',read,true);
  h.session['profileLookup:th:1'].at=Date.now()-6*60000;
  await h.ctx.lookupProfile('th:1',read);
  await h.ctx.lookupProfile('th:2',read);
  assert.equal(reads,4);
});
test('background read never requests focus and closes its temporary window on success or error',async()=>{
  const h=harness();
  assert.equal(await h.ctx.withBackgroundPage('https://www.instagram.com/',async id=>id),8);
  await assert.rejects(h.ctx.withBackgroundPage('https://www.threads.com/',async()=>{throw new Error('failed');}),/failed/);
  assert(h.opened.every(item=>item.focused===false)); assert.deepEqual(h.closed,[7,7]);
});
test('a read cancelled while its window opens is closed without running the reader',async()=>{
  const h=harness(); let read=false;
  h.ctx.openWorkWindow=async()=>{h.ctx.operationEpoch++;return {win:{id:9},tabId:10};};
  await assert.rejects(h.ctx.withBackgroundPage('https://www.facebook.com/',async()=>{read=true;}),/stopped/);
  assert.equal(read,false); assert.deepEqual(h.closed,[9]);
});
test('social session refreshes coalesce and serialize across platform requests',async()=>{
  const h=harness(); let active=0,max=0,calls=0;
  h.ctx.refreshSocialSessions=async()=>{active++;max=Math.max(max,active);calls++;await Promise.resolve();active--;return {};};
  vm.runInContext(section('const socialChecks =','async function refreshSocialSessions'),h.ctx);
  await Promise.all([h.ctx.checkSocialSessions(false,'instagram'),h.ctx.checkSocialSessions(false,'instagram'),h.ctx.checkSocialSessions(false,'threads')]);
  assert.equal(calls,2); assert.equal(max,1);
});
