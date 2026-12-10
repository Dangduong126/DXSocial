const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require('node:path').join(__dirname, '../background.js'), 'utf8');
const chunk = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
const code = [
  chunk('let operationEpoch', '/* ================= Cookie'),
  chunk('function waitTabComplete', 'async function callFbKit'),
  chunk('async function openWorkWindow', '/** Mở cửa sổ Mobile'),
  chunk('async function gcMedia', 'async function recordMyPost'),
  chunk('async function enqueueJobs', 'function nextTomorrowMs'),
  chunk('async function scheduleTick', '/* Thực thi job Instagram'),
  chunk('const handlers =', 'chrome.runtime.onMessage.addListener'),
  'globalThis.handlersForTest = handlers;',
].join('\n');
function harness(jobs = []) {
  const db = { jobs: structuredClone(jobs), mediaStore: { photo: 'image-data' } };
  const session = { workWindowIds: [] };
  const removed = [], created = [], alarms = new Map();
  const event = () => { const listeners = new Set(); return { addListener: f => listeners.add(f), removeListener: f => listeners.delete(f), emit: (...args) => { for (const f of listeners) f(...args); }, listeners }; };
  let nextId = 100;
  const context = {
    console, setTimeout, clearTimeout,
    get: async (k,d) => structuredClone(db[k] ?? d),
    set: async (k,v) => { db[k] = structuredClone(v); },
    getSettings: async () => ({ delayMin: 1, delayMax: 1 }),
    getCookieVal: async () => 'user',
    saveMedia: async () => ['photo'],
    uid: () => 'job-' + (++nextId), rand: a => a,
    addLog: async () => {}, tick: async () => {},
    setupReplyAlarm: async () => {},
    chrome: {
      storage: { session: { get: async () => structuredClone(session), set: async v => Object.assign(session, structuredClone(v)) } },
      alarms: { clear: async n => alarms.delete(n), create: async (n,v) => alarms.set(n,v) },
      tabs: { get: async id => ({ id, status: 'complete' }), onUpdated: event(), onRemoved: event() },
      windows: { create: async options => { created.push(options); return {id: ++nextId, tabs: [{id: nextId + 1000}]}; }, remove: async id => removed.push(id) }
    }
  };
  vm.createContext(context); vm.runInContext(code, context);
  return { context, db, session, removed, created, alarms, run: code => vm.runInContext(code, context) };
}

test('stop closes only owned windows, preserves jobs/media and blocks late results', async () => {
  const h = harness([{id:'running',status:'running',mediaIds:['photo']},{id:'pending',status:'pending'},{id:'manual',status:'manual'},{id:'done',status:'done'}]);
  h.session.workWindowIds = [10,11];
  await h.context.stopAllJobs();
  assert.deepEqual(h.removed, [10,11]);
  assert.deepEqual(h.db.jobs.map(j=>j.status), ['stopped','stopped','stopped','done']);
  assert.equal(h.db.autoReplyPaused,true);
  await h.context.updateJob('running',{status:'done'});
  assert.equal(h.db.jobs[0].status,'stopped');
  assert.equal(h.db.mediaStore.photo,'image-data');
  await h.context.scheduleTick();
  assert.equal(h.alarms.has('tick'), false);
});

test('delete clears all jobs and media without resurrection from a stale callback', async () => {
  const h=harness([{id:'a',status:'running'},{id:'b',status:'done'}]);
  await Promise.all([h.context.updateJob('a',{stage:'uploading'}), h.context.stopAllJobs(true)]);
  await h.context.updateJob('a',{status:'failed'});
  assert.equal(h.db.jobs.length,0);
  assert.deepEqual(h.db.mediaStore,{});
  await assert.rejects(h.context.enqueueJobs({jobs:[{type:'comment'}],executionEpoch:0}), /Đã dừng/);
  assert.equal(h.db.jobs.length,0);
});

test('stop invalidates current and queued UI work but allows new explicit work', async () => {
  const h=harness(); let release, started;
  const ready=new Promise(r=>started=r), gate=new Promise(r=>release=r);
  const current=h.context.withUiLock(async()=>{started();await gate;h.context.assertOperationActive();});
  current.catch(()=>{});
  await ready;
  let ran=false;
  const queued=h.context.withUiLock(async()=>{ran=true;}); queued.catch(()=>{});
  await h.context.stopAllJobs(); release();
  await assert.rejects(current,/Đã dừng/); await assert.rejects(queued,/Đã dừng/);
  assert.equal(ran,false);
  await h.context.withUiLock(async()=>{ran=true;}); assert.equal(ran,true);
});

test('background work is created minimized; manual work remains visible', async () => {
  const h=harness();
  await h.context.openWorkWindow('https://www.facebook.com/',false);
  await h.context.openWorkWindow('https://www.threads.com/',true);
  assert.equal(h.created[0].state,'minimized'); assert.equal(h.created[0].focused,false);
  assert.equal(h.created[0].width,undefined);
  assert.equal(h.created[1].focused,true); assert.equal(h.created[1].width,1120);
  assert.equal(h.session.workWindowIds.length,2);
  assert.equal(h.context.chrome.tabs.onUpdated.listeners.size,0);
});

test('window created during stop is closed and never used', async () => {
  const h=harness(); let release, started;
  const ready=new Promise(r=>started=r);
  h.context.chrome.windows.create=async()=>{started();return new Promise(r=>release=()=>r({id:51,tabs:[{id:52}]}));};
  const work=h.context.withUiLock(()=>h.context.openWorkWindow('https://www.facebook.com/',false)); work.catch(()=>{});
  await ready; await h.context.stopAllJobs(); release();
  await assert.rejects(work,/Đã dừng/); assert(h.removed.includes(51));
});

test('stopped jobs retain photos and can be explicitly run again', async()=>{
  const h=harness([{id:'a',status:'pending',mediaIds:['photo']}]);
  await h.context.stopAllJobs();
  await h.context.gcMedia(h.db.jobs); assert.equal(h.db.mediaStore.photo,'image-data');
  await h.context.handlersForTest.runNow({id:'a'});
  assert.equal(h.db.jobs[0].status,'pending');
  await h.context.updateJob('a',{status:'running'}); assert.equal(h.db.jobs[0].status,'running');
  assert.equal(h.alarms.has('tick'),true);
});

test('concurrent submissions preserve both sets of jobs', async()=>{
  const h=harness();
  await Promise.all([h.context.enqueueJobs({jobs:[{type:'post'}]}),h.context.enqueueJobs({jobs:[{type:'threads_post'}]})]);
  assert.equal(h.db.jobs.length,2);
});

test('restart recovery stops interrupted jobs and closes their windows only', async()=>{
  const h=harness([{id:'old',status:'running'},{id:'wait',status:'pending'}]);
  h.session.workWindowIds=[21,22]; h.session.workWindowJobs={21:'old',22:'other'};
  h.run(chunk('const recoverInterruptedJobs =', 'chrome.runtime.onStartup'));
  await h.run('recoverInterruptedJobs');
  assert.equal(h.db.jobs[0].status,'stopped'); assert.equal(h.db.jobs[1].status,'pending');
  assert.deepEqual(h.removed,[21]);
  assert.deepEqual(h.session.workWindowIds,[22]);
});

test('late or untrusted progress cannot overwrite stopped or completed state', async()=>{
  const h=harness([{id:'a',status:'running',stage:'start'}]);
  h.session.workWindowIds=[10]; h.run("activeJobId = 'a';");
  await h.context.handlersForTest.jobProgress({jobId:'a',stage:'wrong window'},{tab:{windowId:99}});
  assert.equal(h.db.jobs[0].stage,'start');
  await h.context.handlersForTest.jobProgress({jobId:'a',stage:'uploading'},{tab:{windowId:10}});
  assert.equal(h.db.jobs[0].stage,'uploading');
  await h.context.updateJob('a',{status:'done'});
  await h.context.handlersForTest.jobProgress({jobId:'a',stage:'late'},{tab:{windowId:10}});
  assert.equal(h.db.jobs[0].stage,'Hoàn tất');
});
