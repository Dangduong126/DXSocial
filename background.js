import * as G from './lib/graph.js';
import { get, set, getSettings, uid, todayKey, addLog } from './lib/store.js';

const rand = (a, b) => Math.floor(a + Math.random() * (b - a + 1));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const spin = (s) => String(s || '').replace(/\{([^{}]*\|[^{}]*)\}/g, (_, g) => {
  const o = g.split('|');
  return o[Math.floor(Math.random() * o.length)];
});

const MOBILE_IG_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';

/* ================= Khoá tuần tự thao tác giao diện ================= */

let operationEpoch = 0;
let activeUiEpoch = null;
let activeJobId = null;
let stoppingAll = false;
const cancelledJobs = new Set();
const stoppedError = () => Object.assign(new Error('Đã dừng theo yêu cầu'), { code: 'STOPPED' });
function assertOperationActive() {
  if (stoppingAll || (activeUiEpoch !== null && activeUiEpoch !== operationEpoch)) throw stoppedError();
}
let jobsChain = Promise.resolve();
function mutateJobs(fn) {
  const task = jobsChain.then(async () => {
    const jobs = await get('jobs', []);
    const result = await fn(jobs);
    await set('jobs', jobs);
    return result;
  });
  jobsChain = task.catch(() => {});
  return task;
}
let workWindowsChain = Promise.resolve();
function trackWorkWindow(id, remove = false) {
  const task = workWindowsChain.then(async () => {
    const stored = await chrome.storage.session.get(['workWindowIds', 'workWindowJobs']);
    const ids = new Set(stored.workWindowIds || []);
    const owners = stored.workWindowJobs || {};
    if (remove) { ids.delete(id); delete owners[id]; }
    else { ids.add(id); owners[id] = activeJobId; }
    await chrome.storage.session.set({ workWindowIds: [...ids], workWindowJobs: owners });
  });
  workWindowsChain = task.catch(() => {});
  return task;
}
let uiChain = Promise.resolve();
function withUiLock(fn) {
  const epoch = operationEpoch;
  const run = async () => {
    if (epoch !== operationEpoch || stoppingAll) throw stoppedError();
    activeUiEpoch = epoch;
    try { return await fn(); }
    finally { activeUiEpoch = null; }
  };
  const res = uiChain.then(run, run);
  uiChain = res.catch(() => {});
  return res;
}

const manualWindows = new Map(); // windowId -> { jobId, prevIUser, dnrRuleId }
let suppressCookieWatch = false;
let cookieWatchTimer = null;

/* ================= Cookie & Quản lý Đa Tài Khoản Facebook ================= */

async function getCookieVal(name, url = 'https://www.facebook.com') {
  const c = await chrome.cookies.get({ url, name });
  return c?.value || '';
}

async function snapshotDomainsCookies(domains) {
  const lists = await Promise.all(domains.map((d) => chrome.cookies.getAll({ domain: d })));
  return lists.flat().map((c) => ({
    name: c.name,
    value: c.value,
    domain: c.domain,
    path: c.path || '/',
    secure: !!c.secure,
    httpOnly: !!c.httpOnly,
    sameSite: c.sameSite,
    expirationDate: c.expirationDate,
    hostOnly: !!c.hostOnly,
  }));
}

async function clearDomainsCookies(domains) {
  const lists = await Promise.all(domains.map((d) => chrome.cookies.getAll({ domain: d })));
  await Promise.all(lists.flat().map((c) => {
    const proto = c.secure ? 'https://' : 'http://';
    const host = c.domain.replace(/^\./, '');
    return chrome.cookies.remove({ url: proto + host + (c.path || '/'), name: c.name, storeId: c.storeId }).catch(() => {});
  }));
}

// Cache cả lần đọc thiếu thông tin để không mở lại trang liên tục khi avatar không tải được.
const profileLookups = new Map();
async function lookupProfile(key, read, force = false) {
  if (profileLookups.has(key)) return profileLookups.get(key);
  const task = (async () => {
    const cacheKey = 'profileLookup:' + key;
    const cached = (await chrome.storage.session.get(cacheKey))[cacheKey];
    if (!force && cached && Date.now() - cached.at < 5 * 60000) return cached.value;
    try {
      const value = await read();
      await chrome.storage.session.set({ [cacheKey]: { at: Date.now(), value: value || null } });
      return value;
    } catch (error) {
      if (error.code !== 'STOPPED') await chrome.storage.session.set({ [cacheKey]: { at: Date.now(), value: null } });
      throw error;
    }
  })();
  profileLookups.set(key, task);
  try { return await task; }
  finally { profileLookups.delete(key); }
}

async function withBackgroundPage(url, read) {
  const epoch = operationEpoch;
  const { win, tabId } = await openWorkWindow(url, false);
  try {
    if (epoch !== operationEpoch) throw stoppedError();
    const value = await read(tabId);
    if (epoch !== operationEpoch) throw stoppedError();
    return value;
  } finally {
    await chrome.windows.remove(win.id).catch(() => {});
  }
}

async function runInTempOrExistingSocialTab(platform, method, arg = {}) {
  const isIg = platform === 'instagram';
  const urls = isIg ? ['https://www.instagram.com/*'] : ['https://www.threads.com/*', 'https://www.threads.net/*'];
  const home = isIg ? 'https://www.instagram.com/' : 'https://www.threads.com/';
  const caller = isIg ? callIgKit : callThreadsKit;

  const tabs = await chrome.tabs.query({ url: urls });
  if (tabs.length) {
    try {
      const r = await caller(tabs[0].id, method, arg);
      if (r?.ok) return r;
    } catch { /* fallback tạo tab nền */ }
  }
  return withBackgroundPage(home, async (tabId) => {
    await sleep(2500);
    return caller(tabId, method, arg);
  });
}

async function upsertSocialAccount(platform, uidKey, meta, domains) {
  if (!uidKey) return;
  const cookies = await snapshotDomainsCookies(domains);
  if (!cookies.length) return;

  const vault = await get('socialVault', { instagram: {}, threads: {} });
  vault[platform] ||= {};
  vault[platform][uidKey] = { cookies, updatedAt: Date.now() };
  await set('socialVault', vault);

  const listKey = platform === 'instagram' ? 'savedIgAccounts' : 'savedThreadsAccounts';
  const list = await get(listKey, []);
  const idx = list.findIndex((a) => a.uid === uidKey);
  const prev = idx >= 0 ? list[idx] : {};
  const entry = {
    uid: uidKey,
    username: meta.username || prev.username || uidKey,
    handle: meta.handle || prev.handle || `@${meta.username || uidKey}`,
    name: meta.fullName || meta.name || prev.name || `@${meta.username || uidKey}`,
    avatar: meta.avatar || prev.avatar || '',
    profileUrl: meta.profileUrl || prev.profileUrl || (platform === 'instagram' ? 'https://www.instagram.com/' : 'https://www.threads.com/'),
    updatedAt: Date.now(),
  };
  if (idx >= 0) list[idx] = entry;
  else list.unshift(entry);
  await set(listKey, list);
}

const socialChecks = new Map();
let socialCheckChain = Promise.resolve();
function checkSocialSessions(resolveProfiles = false, onlyPlatform = '') {
  if (socialChecks.has(onlyPlatform)) return socialChecks.get(onlyPlatform);
  const task = socialCheckChain.then(() => refreshSocialSessions(resolveProfiles, onlyPlatform));
  socialCheckChain = task.catch(() => {});
  const result = task.finally(() => socialChecks.delete(onlyPlatform));
  socialChecks.set(onlyPlatform, result);
  return result;
}

async function refreshSocialSessions(resolveProfiles = false, onlyPlatform = '') {
  const prevSocial = await get('socialSessions', { instagram: { loggedIn: false }, threads: { loggedIn: false } });
  const savedIgList = await get('savedIgAccounts', []);
  const savedThList = await get('savedThreadsAccounts', []);

  // 1. Instagram
  let igState = prevSocial.instagram || { loggedIn: false };
  if (!onlyPlatform || onlyPlatform === 'instagram') {
    const igUid = await getCookieVal('ds_user_id', 'https://www.instagram.com');
    if (!igUid) {
      igState = { loggedIn: false };
    } else {
      const saved = savedIgList.find((a) => a.uid === igUid);
      let username = (igState.id === igUid && igState.username && !igState.username.startsWith('ig_')) ? igState.username : (saved?.username || '');
      let fullName = (igState.id === igUid && igState.fullName) ? igState.fullName : (saved?.name || '');
      let avatar = (igState.id === igUid && igState.avatar) ? igState.avatar : (saved?.avatar || '');
      let profileUrl = (igState.id === igUid && igState.profileUrl) ? igState.profileUrl : (saved?.profileUrl || 'https://www.instagram.com/');

      if (resolveProfiles || !username || username.startsWith('ig_') || !avatar) {
        try {
          const prof = await lookupProfile(`instagram:${igUid}`, () => runInTempOrExistingSocialTab('instagram', 'getProfile', { uid: igUid }), resolveProfiles);
          if (prof?.ok) {
            username = prof.username || username;
            fullName = prof.fullName || fullName;
            avatar = prof.avatar || avatar;
            profileUrl = prof.profileUrl || profileUrl;
          }
        } catch { /* bỏ qua */ }
      }

      const finalUser = username || `ig_${igUid}`;
      igState = {
        id: igUid,
        loggedIn: true,
        username: finalUser,
        handle: '@' + finalUser.replace(/^@/, ''),
        fullName: fullName || '@' + finalUser.replace(/^@/, ''),
        avatar,
        profileUrl,
        checkedAt: Date.now(),
      };
      await upsertSocialAccount('instagram', igUid, igState, ['instagram.com']);
    }
  }

  // 2. Threads
  let thState = prevSocial.threads || { loggedIn: false };
  if (!onlyPlatform || onlyPlatform === 'threads') {
    const thUid = (await getCookieVal('ds_user_id', 'https://www.threads.com'))
      || (await getCookieVal('ds_user_id', 'https://www.threads.net'));
    const thSess = (await getCookieVal('sessionid', 'https://www.threads.com'))
      || (await getCookieVal('csrftoken', 'https://www.threads.com'));

    if (!thUid && !thSess) {
      thState = { loggedIn: false };
    } else {
      const saved = savedThList.find((a) => a.uid === thUid);
      let username = (thState.id === thUid && thState.username && !thState.username.startsWith('threads')) ? thState.username : (saved?.username || '');
      let fullName = (thState.id === thUid && thState.fullName) ? thState.fullName : (saved?.name || '');
      let avatar = (thState.id === thUid && thState.avatar) ? thState.avatar : (saved?.avatar || '');
      let profileUrl = (thState.id === thUid && thState.profileUrl) ? thState.profileUrl : (saved?.profileUrl || 'https://www.threads.com/');
      let effUid = thUid;

      if (resolveProfiles || !username || username.startsWith('threads') || !avatar) {
        try {
          const prof = await lookupProfile(`threads:${thUid || 'session'}`, () => runInTempOrExistingSocialTab('threads', 'getProfile', { uid: thUid }), resolveProfiles);
          if (prof?.ok) {
            username = prof.username || username;
            fullName = prof.fullName || fullName;
            avatar = prof.avatar || avatar;
            profileUrl = prof.profileUrl || profileUrl;
            effUid ||= prof.username;
          } else if (!thUid) {
            thState = { loggedIn: false };
          }
        } catch { /* bỏ qua */ }
      }

      if (effUid) {
        const finalUser = username || `threads_${effUid}`;
        thState = {
          id: effUid,
          loggedIn: true,
          username: finalUser,
          handle: '@' + finalUser.replace(/^@/, ''),
          fullName: fullName || '@' + finalUser.replace(/^@/, ''),
          avatar,
          profileUrl,
          checkedAt: Date.now(),
        };
        await upsertSocialAccount('threads', effUid, thState, ['threads.com', 'threads.net']);
      }
    }
  }

  const social = { instagram: igState, threads: thState };
  await set('socialSessions', social);
  return social;
}

async function switchSocialAccount({ platform, uid: targetUid }) {
  return withUiLock(async () => {
    const isIg = platform === 'instagram';
    const domains = isIg ? ['instagram.com'] : ['threads.com', 'threads.net'];
    const urls = isIg ? ['https://*.instagram.com/*'] : ['https://*.threads.com/*', 'https://*.threads.net/*'];
    const vault = await get('socialVault', { instagram: {}, threads: {} });
    const target = vault[platform]?.[targetUid];
    if (!target?.cookies?.length) throw new Error('Không tìm thấy phiên đã lưu của tài khoản này');

    suppressCookieWatch = true;
    try {
      await checkSocialSessions(false, platform);
      await clearDomainsCookies(domains);
      await restoreFacebookCookies(target.cookies);
    } finally {
      setTimeout(() => { suppressCookieWatch = false; }, 800);
    }

    const tabs = await chrome.tabs.query({ url: urls });
    for (const t of tabs) chrome.tabs.reload(t.id).catch(() => {});
    const social = await checkSocialSessions(false, platform);
    const acc = isIg ? social.instagram : social.threads;
    await addLog('auth', `Đã chuyển ${isIg ? 'Instagram' : 'Threads'} sang: ${acc?.handle || targetUid}`);
    return social;
  });
}

async function prepareNewSocialAccount({ platform }) {
  return withUiLock(async () => {
    const isIg = platform === 'instagram';
    const domains = isIg ? ['instagram.com'] : ['threads.com', 'threads.net'];
    const loginUrl = isIg ? 'https://www.instagram.com/accounts/login/' : 'https://www.threads.com/login';

    suppressCookieWatch = true;
    try {
      await checkSocialSessions(true, platform);
      await clearDomainsCookies(domains);
      const social = await get('socialSessions', { instagram: { loggedIn: false }, threads: { loggedIn: false } });
      social[platform] = { loggedIn: false };
      await set('socialSessions', social);
    } finally {
      setTimeout(() => { suppressCookieWatch = false; }, 800);
    }
    await chrome.tabs.create({ url: loginUrl, active: true });
    return true;
  });
}

async function removeSavedSocialAccount({ platform, uid: targetUid }) {
  const isIg = platform === 'instagram';
  const listKey = isIg ? 'savedIgAccounts' : 'savedThreadsAccounts';
  const domains = isIg ? ['instagram.com'] : ['threads.com', 'threads.net'];
  const list = (await get(listKey, [])).filter((a) => a.uid !== targetUid);
  await set(listKey, list);

  const vault = await get('socialVault', { instagram: {}, threads: {} });
  if (vault[platform]) delete vault[platform][targetUid];
  await set('socialVault', vault);

  const social = await get('socialSessions', { instagram: { loggedIn: false }, threads: { loggedIn: false } });
  if (social[platform]?.id === targetUid) {
    suppressCookieWatch = true;
    try {
      await clearDomainsCookies(domains);
      social[platform] = { loggedIn: false };
      await set('socialSessions', social);
    } finally {
      setTimeout(() => { suppressCookieWatch = false; }, 600);
    }
  }
  return list;
}

async function setIUser(actorId) {
  suppressCookieWatch = true;
  try {
    if (actorId) {
      await chrome.cookies.set({
        url: 'https://www.facebook.com',
        domain: '.facebook.com',
        path: '/',
        name: 'i_user',
        value: String(actorId),
        secure: true,
        sameSite: 'no_restriction',
        expirationDate: Math.floor(Date.now() / 1000) + 30 * 86400,
      });
    } else {
      await chrome.cookies.remove({ url: 'https://www.facebook.com', name: 'i_user' }).catch(() => {});
    }
  } finally {
    setTimeout(() => { suppressCookieWatch = false; }, 300);
  }
}

async function snapshotFacebookCookies() {
  const all = await chrome.cookies.getAll({ domain: 'facebook.com' });
  return all
    .filter((c) => c.name !== 'i_user')
    .map((c) => ({
      name: c.name,
      value: c.value,
      domain: c.domain,
      path: c.path || '/',
      secure: !!c.secure,
      httpOnly: !!c.httpOnly,
      sameSite: c.sameSite,
      expirationDate: c.expirationDate,
      hostOnly: !!c.hostOnly,
    }));
}

async function clearFacebookCookies() {
  const all = await chrome.cookies.getAll({ domain: 'facebook.com' });
  await Promise.all(all.map((c) => {
    const proto = c.secure ? 'https://' : 'http://';
    const host = c.domain.replace(/^\./, '');
    return chrome.cookies.remove({ url: proto + host + (c.path || '/'), name: c.name, storeId: c.storeId }).catch(() => {});
  }));
}

async function restoreFacebookCookies(cookies = []) {
  const nowSec = Math.floor(Date.now() / 1000);
  const validSameSite = new Set(['no_restriction', 'lax', 'strict', 'unspecified']);
  for (const c of cookies) {
    if (c.expirationDate && c.expirationDate <= nowSec) continue;
    const host = (c.domain || 'www.facebook.com').replace(/^\./, '');
    const details = {
      url: (c.secure !== false ? 'https://' : 'http://') + host + (c.path || '/'),
      name: c.name,
      value: c.value,
      path: c.path || '/',
      secure: c.secure !== false,
      httpOnly: !!c.httpOnly,
    };
    if (!c.hostOnly && c.domain) details.domain = c.domain;
    if (validSameSite.has(c.sameSite)) details.sameSite = c.sameSite;
    if (c.expirationDate) details.expirationDate = c.expirationDate;
    await chrome.cookies.set(details).catch(() => {});
  }
}

async function reloadFacebookTabs() {
  const tabs = await chrome.tabs.query({ url: ['https://*.facebook.com/*'] });
  for (const t of tabs) chrome.tabs.reload(t.id).catch(() => {});
}

async function snapshotCurrentAccountToVault(cUser, meta = {}) {
  if (!cUser) return;
  const cookies = await snapshotFacebookCookies();
  if (!cookies.some((c) => c.name === 'c_user')) return;

  const vault = await get('accountVault', {});
  const prevVault = vault[cUser] || {};
  const adsToken = await get('adsToken', '');
  const adsUser = await get('adsUser', null);
  const adAccounts = await get('adAccounts', []);
  const adPages = await get('adPages', []);

  vault[cUser] = {
    cookies,
    adsState: adsToken ? { adsToken, adsUser, adAccounts, adPages } : (prevVault.adsState || null),
    updatedAt: Date.now(),
  };
  await set('accountVault', vault);

  const accounts = await get('savedAccounts', []);
  const idx = accounts.findIndex((a) => a.uid === cUser);
  const prevAcc = idx >= 0 ? accounts[idx] : {};
  const entry = {
    uid: cUser,
    name: (meta.name && !meta.name.startsWith('UID ')) ? meta.name : (prevAcc.name || meta.name || `UID ${cUser}`),
    avatar: meta.avatar || prevAcc.avatar || '',
    updatedAt: Date.now(),
  };
  if (idx >= 0) accounts[idx] = entry;
  else accounts.unshift(entry);
  await set('savedAccounts', accounts);
}

let fbSessionCheck = null;
function checkFbSession(resolveInfo = false) {
  if (fbSessionCheck) return fbSessionCheck;
  fbSessionCheck = refreshFbSession(resolveInfo).finally(() => { fbSessionCheck = null; });
  return fbSessionCheck;
}

async function refreshFbSession(resolveInfo = false) {
  const cUser = await getCookieVal('c_user');
  const iUser = await getCookieVal('i_user');
  if (!cUser) {
    await set('fbSession', null);
    return null;
  }

  const prev = await get('fbSession', null);
  const saved = (await get('savedAccounts', [])).find((a) => a.uid === cUser);
  let name = (prev?.id === cUser && prev.name && !prev.name.startsWith('UID ')) ? prev.name : (saved?.name || '');
  let avatar = (prev?.id === cUser && prev.avatar) ? prev.avatar : (saved?.avatar || '');

  if (resolveInfo || !name || name.startsWith('UID ') || !avatar) {
    try {
      const info = await lookupProfile(`facebook:${cUser}`, () => runInTempOrExistingFbTab('resolveProfile', { url: `https://www.facebook.com/profile.php?id=${cUser}` }), resolveInfo);
      if (info?.name) name = info.name;
      if (info?.avatar) avatar = info.avatar;
    } catch { /* bỏ qua */ }

    if ((!avatar || !name) && (!iUser || iUser === cUser)) {
      try {
        const nav = await runInExistingFbTabOnly('getNavActor');
        if (nav?.name && !name) name = nav.name;
        if (nav?.avatar && !avatar) avatar = nav.avatar;
      } catch { /* bỏ qua */ }
    }
  }

  const finalName = name || `UID ${cUser}`;
  await snapshotCurrentAccountToVault(cUser, { name: finalName, avatar });

  let actorName = finalName;
  let actorAvatar = avatar;
  let isPage = false;
  if (iUser && iUser !== cUser) {
    isPage = true;
    const pages = await get('pages', []);
    const pg = pages.find((p) => String(p.fbId) === String(iUser));
    actorName = pg?.name || `Page ${iUser}`;
    actorAvatar = pg?.avatar || '';
  }

  const sess = {
    id: cUser,
    name: finalName,
    avatar,
    activeActor: iUser || cUser,
    actorName,
    actorAvatar,
    isPage,
    checkedAt: Date.now(),
  };
  await set('fbSession', sess);
  return sess;
}

async function switchFbAccount({ uid: targetUid }) {
  return withUiLock(async () => {
    const vault = await get('accountVault', {});
    const targetVault = vault[targetUid];
    if (!targetVault?.cookies?.length) throw new Error('Không tìm thấy phiên đã lưu của tài khoản này');

    suppressCookieWatch = true;
    try {
      const curUser = await getCookieVal('c_user');
      if (curUser && curUser !== targetUid) {
        const curSess = await get('fbSession', null);
        await snapshotCurrentAccountToVault(curUser, { name: curSess?.name, avatar: curSess?.avatar });
      }

      await clearFacebookCookies();
      await restoreFacebookCookies(targetVault.cookies);

      const ads = targetVault.adsState;
      await set('adsToken', ads?.adsToken || '');
      await set('adsUser', ads?.adsUser || null);
      await set('adAccounts', ads?.adAccounts || []);
      await set('adPages', ads?.adPages || []);
    } finally {
      setTimeout(() => { suppressCookieWatch = false; }, 800);
    }

    await reloadFacebookTabs();
    const sess = await checkFbSession(false);
    await addLog('auth', `Đã chuyển sang tài khoản: ${sess?.name || targetUid}`);
    return sess;
  });
}

async function prepareNewFbAccount() {
  return withUiLock(async () => {
    suppressCookieWatch = true;
    try {
      const curUser = await getCookieVal('c_user');
      if (curUser) await checkFbSession(true);
      await clearFacebookCookies();
      await set('fbSession', null);
      await set('adsToken', '');
      await set('adsUser', null);
      await set('adAccounts', []);
      await set('adPages', []);
    } finally {
      setTimeout(() => { suppressCookieWatch = false; }, 800);
    }
    await chrome.tabs.create({ url: 'https://www.facebook.com/login', active: true });
    await addLog('auth', 'Đã lưu phiên cũ & mở trang đăng nhập để thêm tài khoản mới');
    return true;
  });
}

async function removeSavedAccount({ uid: targetUid }) {
  const accounts = (await get('savedAccounts', [])).filter((a) => a.uid !== targetUid);
  await set('savedAccounts', accounts);
  const vault = await get('accountVault', {});
  delete vault[targetUid];
  await set('accountVault', vault);

  const curUser = await getCookieVal('c_user');
  if (curUser === targetUid) {
    suppressCookieWatch = true;
    try {
      await clearFacebookCookies();
      await set('fbSession', null);
      await set('adsToken', '');
      await set('adsUser', null);
      await set('adAccounts', []);
      await set('adPages', []);
    } finally {
      setTimeout(() => { suppressCookieWatch = false; }, 600);
    }
  }
  return accounts;
}

async function withIdentity(actorId, fn) {
  const cUser = await getCookieVal('c_user');
  if (!cUser) throw new Error('Chưa đăng nhập Facebook trên trình duyệt này. Hãy mở facebook.com và đăng nhập trước.');
  const prevIUser = await getCookieVal('i_user');
  const targetActor = actorId && String(actorId) !== String(cUser) ? String(actorId) : '';
  if (targetActor !== prevIUser) {
    await setIUser(targetActor);
    await sleep(400);
  }
  let holdWindowId = null;
  try {
    const out = await fn({ cUser, prevIUser });
    if (out?.holdWindowId) holdWindowId = out.holdWindowId;
    return out;
  } finally {
    if (!holdWindowId && targetActor !== prevIUser) {
      await setIUser(prevIUser);
    }
  }
}

/* ================= Điều khiển Tab / Cửa sổ & gọi Kit (FB / IG / Threads) ================= */

function waitTabComplete(tabId, timeout = 45000) {
  return new Promise((resolve, reject) => {
    const finish = (error) => {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onRemoved.removeListener(onRemoved);
      error ? reject(error) : resolve();
    };
    const onUpdated = (id, info) => { if (id === tabId && info.status === 'complete') finish(); };
    const onRemoved = (id) => { if (id === tabId) finish(new Error('Tab thao tác đã đóng')); };
    const timer = setTimeout(() => finish(new Error('Tải trang quá lâu')), timeout);
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);
    chrome.tabs.get(tabId).then((tab) => { if (tab.status === 'complete') finish(); }, finish);
  });
}

async function callFbKit(tabId, method, arg = {}) {
  assertOperationActive();
  if (arg.jobId && method !== 'followUpOnPermalink') await updateJob(arg.jobId, { stage: 'Đang soạn nội dung, tải tệp và gửi' });
  if (method === 'post' || method === 'followUpOnPermalink') {
    await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', files: ['lib/fb_sniffer.js'] }).catch(() => {});
    assertOperationActive();
  }
  await chrome.scripting.executeScript({ target: { tabId }, files: ['lib/fbkit.js'] });
  assertOperationActive();
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId },
    func: (m, a) => window.__fbkit[m](a),
    args: [method, arg],
  });
  assertOperationActive();
  return result;
}

async function callFbReactMain(tabId, opts = {}) {
  assertOperationActive();
  await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', files: ['lib/fb_sniffer.js'] }).catch(() => {});
  assertOperationActive();
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    func: (o) => (window.__fbpilotReactPost ? window.__fbpilotReactPost(o) : { ok: false, error: 'Không khởi tạo được ReactPost' }),
    args: [opts],
  });
  assertOperationActive();
  return result;
}

async function callIgKit(tabId, method, arg = {}) {
  assertOperationActive();
  if (arg.jobId) await updateJob(arg.jobId, { stage: 'Đang soạn nội dung, tải tệp và gửi' });
  if (method !== 'getProfile') {
    await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', files: ['lib/ig_helper.js'] }).catch(() => {});
    assertOperationActive();
  }
  await chrome.scripting.executeScript({ target: { tabId }, files: ['lib/igkit.js'] });
  assertOperationActive();
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId },
    func: (m, a) => window.__igkit[m](a),
    args: [method, arg],
  });
  assertOperationActive();
  return result;
}

async function callThreadsKit(tabId, method, arg = {}) {
  assertOperationActive();
  if (arg.jobId) await updateJob(arg.jobId, { stage: 'Đang soạn nội dung, tải tệp và gửi' });
  await chrome.scripting.executeScript({ target: { tabId }, files: ['lib/threadskit.js'] });
  assertOperationActive();
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId },
    func: (m, a) => window.__threadskit[m](a),
    args: [method, arg],
  });
  assertOperationActive();
  return result;
}

async function openWorkWindow(url, focused, width = 1120, height = 860, allowMinimize = true) {
  const epoch = operationEpoch;
  assertOperationActive();
  const win = await chrome.windows.create(focused
    ? { url, focused: true, width, height }
    : allowMinimize
      ? { url, focused: false, state: 'minimized' }
      : { url, focused: false, width, height });
  await trackWorkWindow(win.id);
  const tabId = win.tabs[0].id;
  try {
    if (epoch !== operationEpoch) throw stoppedError();
    assertOperationActive();
    await waitTabComplete(tabId);
    if (epoch !== operationEpoch) throw stoppedError();
    assertOperationActive();
    return { win, tabId };
  } catch (error) {
    await chrome.windows.remove(win.id).catch(() => {});
    throw error;
  }
}

/** Mở cửa sổ Mobile Instagram riêng biệt (áp dụng iPhone User-Agent + xoá Client Hints Desktop để bật giao diện Mobile đăng Tin Story) */
async function openMobileIgStoryWindow(focused) {
  assertOperationActive();
  const win = await chrome.windows.create({
    url: 'about:blank',
    focused: !!focused,
    width: 420,
    height: 860,
    type: 'popup',
  });
  await trackWorkWindow(win.id);
  const tabId = win.tabs[0].id;
  const ruleId = 800000 + (tabId % 90000);
  try {
  assertOperationActive();
  if (chrome.declarativeNetRequest?.updateSessionRules) {
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [ruleId],
      addRules: [{
        id: ruleId,
        priority: 100,
        action: {
          type: 'modifyHeaders',
          requestHeaders: [
            { header: 'user-agent', operation: 'set', value: MOBILE_IG_UA },
            { header: 'sec-ch-ua', operation: 'remove' },
            { header: 'sec-ch-ua-mobile', operation: 'remove' },
            { header: 'sec-ch-ua-platform', operation: 'remove' },
            { header: 'sec-ch-ua-platform-version', operation: 'remove' },
            { header: 'sec-ch-ua-full-version-list', operation: 'remove' },
            { header: 'sec-ch-ua-model', operation: 'remove' },
            { header: 'sec-ch-ua-arch', operation: 'remove' },
            { header: 'sec-ch-ua-bitness', operation: 'remove' },
          ],
        },
        condition: {
          tabIds: [tabId],
          requestDomains: ['instagram.com'],
          resourceTypes: ['main_frame', 'sub_frame', 'xmlhttprequest', 'script', 'stylesheet', 'image', 'font', 'media', 'other'],
        },
      }],
    });
  }
  await chrome.tabs.update(tabId, { url: 'https://www.instagram.com/' });
  await waitTabComplete(tabId);
  assertOperationActive();
  return { win, tabId, ruleId };
  } catch (error) {
    await removeDnrSessionRule(ruleId);
    await chrome.windows.remove(win.id).catch(() => {});
    throw error;
  }
}

async function removeDnrSessionRule(ruleId) {
  if (!ruleId || !chrome.declarativeNetRequest?.updateSessionRules) return;
  await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [ruleId] }).catch(() => {});
}

async function runInExistingFbTabOnly(method, arg = {}) {
  const tabs = await chrome.tabs.query({ url: 'https://www.facebook.com/*' });
  if (!tabs.length) return null;
  return callFbKit(tabs[0].id, method, arg);
}

async function runInTempOrExistingFbTab(method, arg = {}) {
  const tabs = await chrome.tabs.query({ url: 'https://www.facebook.com/*' });
  if (tabs.length) {
    try { return await callFbKit(tabs[0].id, method, arg); } catch { /* fallback tạo tab tạm */ }
  }
  return withBackgroundPage('https://www.facebook.com/', async (tabId) => {
    await sleep(1500);
    return callFbKit(tabId, method, arg);
  });
}

/* ================= Kho lưu trữ Media cho hàng đợi ================= */

async function saveMedia(dataUrls = []) {
  if (!dataUrls.length) return [];
  const store = await get('mediaStore', {});
  const ids = [];
  for (const d of dataUrls) {
    const id = 'm_' + uid();
    store[id] = d;
    ids.push(id);
  }
  await set('mediaStore', store);
  return ids;
}

async function loadMedia(ids = []) {
  if (!ids?.length) return [];
  const store = await get('mediaStore', {});
  return ids.map((id) => store[id]).filter(Boolean);
}

async function gcMedia(jobs) {
  const activeIds = new Set();
  for (const j of jobs) {
    if (['pending', 'running', 'manual', 'stopped', 'failed'].includes(j.status)) {
      (j.mediaIds || []).forEach((id) => activeIds.add(id));
    }
  }
  const store = await get('mediaStore', {});
  let changed = false;
  for (const k of Object.keys(store)) {
    if (!activeIds.has(k)) { delete store[k]; changed = true; }
  }
  if (changed) await set('mediaStore', store);
}

async function recordMyPost(entry) {
  const cUser = await getCookieVal('c_user');
  const list = await get('myPosts', []);
  if (entry.url && !list.some((p) => p.url === entry.url)) {
    list.unshift({ id: uid(), ownerUid: cUser || '', createdAt: Date.now(), ...entry });
    await set('myPosts', list.slice(0, 200));
  }
}

/* ================= Hàng đợi công việc đa nền tảng ================= */

async function enqueueJobs({ jobs = [], mediaDataUrls = [], spread = true, startAt = 0, executionEpoch = operationEpoch }) {
  if (stoppingAll || executionEpoch !== operationEpoch) throw stoppedError();
  const s = await getSettings();
  const cUser = await getCookieVal('c_user');
  const created = await mutateJobs(async (existing) => {
  if (stoppingAll || executionEpoch !== operationEpoch) throw stoppedError();
  const mediaIds = await saveMedia(mediaDataUrls);
  if (stoppingAll || executionEpoch !== operationEpoch) throw stoppedError();
  const lastPending = existing
    .filter((j) => j.status === 'pending')
    .reduce((m, j) => Math.max(m, j.runAt || 0), 0);

  let cursor = startAt && startAt > Date.now()
    ? startAt
    : spread && lastPending > Date.now()
      ? lastPending + rand(s.delayMin, s.delayMax) * 1000
      : Math.max(startAt || 0, Date.now() + 1500);

  const created = jobs.map((raw, idx) => {
    const runAt = raw.runAt
      ? raw.runAt
      : idx === 0
        ? cursor
        : (cursor += rand(s.delayMin, s.delayMax) * 1000);
    if (idx === 0 && !raw.runAt) cursor = runAt;
    return {
      id: uid(),
      ownerUid: raw.ownerUid ?? (raw.platform && raw.platform !== 'facebook' ? '' : (cUser || '')),
      status: 'pending',
      createdAt: Date.now(),
      mediaIds: raw.mediaIds ?? mediaIds,
      ...raw,
      runAt,
    };
  });

  existing.push(...created);
  return created;
  });
  await scheduleTick();
  return created;
}

async function updateJob(id, patch) {
  return mutateJobs((jobs) => {
    const job = jobs.find((j) => j.id === id);
    if (!job || cancelledJobs.has(id) || job.status === 'stopped') return null;
    if (patch.status === 'running') patch.stage = 'Đang chuẩn bị và tải trang';
    if (patch.status === 'done') patch.stage = 'Hoàn tất';
    if (patch.status === 'manual') patch.stage = 'Chờ bạn bấm gửi';
    if (patch.status === 'failed') patch.stage = 'Thao tác thất bại';
    Object.assign(job, patch);
    return job;
  });
}

async function stopAllJobs(remove = false) {
  if (stoppingAll) throw new Error('Đang dừng tiến trình, vui lòng chờ');
  stoppingAll = true;
  operationEpoch++;
  if (activeJobId) cancelledJobs.add(activeJobId);
  try {
    await set('autoReplyPaused', true);
    await chrome.alarms.clear('tick');
    await chrome.alarms.clear('autoReply');
    const count = await mutateJobs((jobs) => {
      const active = jobs.filter((j) => ['pending', 'running', 'manual'].includes(j.status));
      for (const job of active) {
        cancelledJobs.add(job.id);
        Object.assign(job, { status: 'stopped', stage: 'Đã dừng theo yêu cầu', stoppedAt: Date.now() });
      }
      const count = remove ? jobs.length : active.length;
      if (remove) jobs.splice(0);
      return count;
    });
    await workWindowsChain;
    const { workWindowIds = [] } = await chrome.storage.session.get('workWindowIds');
    for (const id of new Set([...workWindowIds, ...manualWindows.keys()])) {
      const info = manualWindows.get(id);
      manualWindows.delete(id);
      if (info?.dnrRuleId) await removeDnrSessionRule(info.dnrRuleId);
      if (info?.prevIUser !== undefined) await setIUser(info.prevIUser).catch(() => {});
      await chrome.windows.remove(id).catch(() => {});
      await trackWorkWindow(id, true);
    }
    if (remove) await set('mediaStore', {});
    await addLog('queue', remove ? `Đã dừng và xoá ${count} việc trong hàng đợi` : `Đã dừng ${count} việc; tạm dừng tự động trả lời`);
    return { count };
  } finally { stoppingAll = false; }
}

function nextTomorrowMs() {
  const d = new Date();
  d.setHours(24, rand(10, 55), 0, 0);
  return d.getTime();
}

let ticking = false;
async function tick() {
  if (ticking || stoppingAll) return;
  ticking = true;
  try {
    await recoverInterruptedJobs;
    const now = Date.now();
    const jobs = await get('jobs', []);

    const nextJob = jobs
      .filter((j) => j.status === 'pending' && j.runAt <= now)
      .sort((a, b) => a.runAt - b.runAt)[0];

    if (nextJob) {
      await withUiLock(async () => {
        const current = (await get('jobs', [])).find((j) => j.id === nextJob.id);
        if (!current || current.status !== 'pending') return;
        activeJobId = current.id;
        current.executionEpoch = operationEpoch;
        try { await executeJob(current); }
        finally { activeJobId = null; }
      });
    }

    await mutateJobs(async (jobs) => {
      const retained = jobs.filter((j) => ['pending', 'running', 'manual', 'stopped', 'failed'].includes(j.status) || now - j.runAt < 7 * 86400000);
      jobs.splice(0, jobs.length, ...retained);
      await gcMedia(jobs);
    });
  } catch (error) {
    if (error.code !== 'STOPPED') await addLog('queue', error.message, false);
  } finally {
    ticking = false;
    await scheduleTick();
  }
}

async function scheduleTick() {
  if (stoppingAll) return chrome.alarms.clear('tick');
  const jobs = await get('jobs', []);
  const next = jobs
    .filter((j) => j.status === 'pending')
    .reduce((m, j) => Math.min(m, j.runAt), Infinity);
  if (next !== Infinity) {
    chrome.alarms.create('tick', { when: Math.max(Date.now() + 1500, next) });
  } else {
    chrome.alarms.clear('tick');
  }
}

/* Thực thi job Instagram (Bài Feed hoặc Tin Story) */
async function executeInstagramJob(job, s) {
  const igUid = await getCookieVal('ds_user_id', 'https://www.instagram.com');
  if (!igUid) throw new Error('Chưa đăng nhập Instagram trên Chrome. Hãy mở instagram.com đăng nhập trước.');

  const focused = !job.autoSubmit || s.backgroundMode === false;
  const media = await loadMedia(job.mediaIds);
  if (!media.length && !(job.type === 'ig_story' && job.postUrl)) {
    throw new Error('Không tìm thấy tệp ảnh/video đính kèm cho Instagram');
  }

  if (job.type === 'ig_story') {
    let { win, tabId, ruleId } = await openMobileIgStoryWindow(focused);
    try {
      await sleep(rand(2000, 3500));
      const res = await callIgKit(tabId, 'postStory', {
        media,
        postUrl: job.postUrl || '',
        caption: spin(job.text || ''),
        linkText: job.link || '',
        autoSubmit: !!job.autoSubmit,
        jobId: job.id,
      });
      if (!res?.ok) throw new Error(res?.error || 'Đăng Tin Instagram thất bại');
      if (res.manual) {
        await updateJob(job.id, { status: 'manual' });
        await addLog('ig_story', 'Đã mở sẵn Tin (Story) Instagram – chờ bạn bấm "Thêm vào tin của bạn"');
        manualWindows.set(win.id, { jobId: job.id, dnrRuleId: ruleId });
        win = null;
        ruleId = 0;
        return;
      }
      await updateJob(job.id, { status: 'done' });
      await addLog('ig_story', 'Đã đăng lên Tin (Story) Instagram');
    } finally {
      if (ruleId) await removeDnrSessionRule(ruleId);
      if (win) chrome.windows.remove(win.id).catch(() => {});
    }
    return;
  }

  // ig_post (Feed) – mở kích thước chuẩn không minimize để Chrome không đóng băng canvas Cắt/Chỉnh ảnh của Instagram
  let { win, tabId } = await openWorkWindow('https://www.instagram.com/', focused, 1120, 860, false);
  try {
    await sleep(rand(2000, 3500));
    const bodyText = [spin(job.text || ''), job.link || ''].filter(Boolean).join('\n\n');
    const res = await callIgKit(tabId, 'postFeed', {
      text: bodyText,
      media,
      autoSubmit: !!job.autoSubmit,
      jobId: job.id,
    });
    if (!res?.ok) throw new Error(res?.error || 'Đăng bài Instagram thất bại');
    if (res.manual) {
      await updateJob(job.id, { status: 'manual' });
      await addLog('ig_post', 'Đã soạn sẵn bài trên Instagram – chờ bạn bấm Chia sẻ');
      manualWindows.set(win.id, { jobId: job.id });
      win = null;
      return { manual: true };
    }
    await updateJob(job.id, { status: 'done' });
    await addLog('ig_post', 'Đã đăng bài mới lên Instagram');
    return { manual: false };
  } finally {
    if (win) chrome.windows.remove(win.id).catch(() => {});
  }
}

/* Thực thi job Threads (Đăng bài mới) */
async function executeThreadsJob(job, s) {
  const focused = !job.autoSubmit || s.backgroundMode === false;
  const media = await loadMedia(job.mediaIds);
  // Không để cửa sổ ở trạng thái minimized để Chrome không đóng băng React/Lexical trên threads.com
  let { win, tabId } = await openWorkWindow('https://www.threads.com/', focused, 1120, 860, false);
  try {
    await sleep(rand(2200, 3800));
    const bodyText = [spin(job.text || ''), job.link || ''].filter(Boolean).join('\n\n');
    let res = await callThreadsKit(tabId, 'post', {
      text: bodyText,
      media,
      autoSubmit: !!job.autoSubmit,
      jobId: job.id,
    });
    if (!res?.ok && /Không tìm thấy nút Tạo bài|Không mở được khung soạn bài/i.test(res?.error || '')) {
      await chrome.tabs.update(tabId, { url: 'https://www.threads.com/intent/post' });
      await waitTabComplete(tabId);
      await sleep(2600);
      res = await callThreadsKit(tabId, 'post', {
        text: bodyText,
        media,
        autoSubmit: !!job.autoSubmit,
        jobId: job.id,
      });
    }
    if (!res?.ok) throw new Error(res?.error || 'Đăng bài Threads thất bại');
    if (res.manual) {
      await updateJob(job.id, { status: 'manual' });
      await addLog('threads_post', 'Đã soạn sẵn bài trên Threads – chờ bạn bấm Đăng');
      manualWindows.set(win.id, { jobId: job.id });
      win = null;
      return;
    }
    await updateJob(job.id, { status: 'done' });
    await addLog('threads_post', 'Đã đăng bài mới lên Threads');
  } finally {
    if (win) chrome.windows.remove(win.id).catch(() => {});
  }
}

async function executeJob(job) {
  assertOperationActive();
  const s = await getSettings();

  // Nhánh Instagram & Threads
  if (job.type === 'ig_post' || job.type === 'ig_story') {
    assertOperationActive();
    await updateJob(job.id, { status: 'running', startedAt: Date.now(), error: '' });
    try {
      const igExec = await executeInstagramJob(job, s);
      // Nếu người dùng tích "Đồng thời share lên Tin (Story)" ngay sau khi đăng Feed IG
      if (job.alsoShareStory && job.type === 'ig_post' && job.mediaIds?.length) {
        await enqueueJobs({
          executionEpoch: job.executionEpoch,
          spread: false,
          jobs: [{
            platform: 'instagram',
            type: 'ig_story',
            targetType: 'ig_story',
            targetUrl: 'https://www.instagram.com/',
            targetName: 'Instagram Tin (Story)',
            actorName: 'Instagram',
            text: (job.storyCaption ?? job.text ?? '').slice(0, 140),
            link: job.link || '',
            mediaIds: [job.mediaIds[0]],
            autoSubmit: true,
            runAt: Date.now() + (igExec?.manual ? 25 : rand(4, 7)) * 1000,
          }],
        });
      }
    } catch (e) {
      if (e.code === 'STOPPED' || job.executionEpoch !== operationEpoch || cancelledJobs.has(job.id)) return;
      await updateJob(job.id, { status: 'failed', error: e.message });
      await addLog(job.type, `Lỗi Instagram: ${e.message}`, false);
    }
    return;
  }

  if (job.type === 'threads_post') {
    assertOperationActive();
    await updateJob(job.id, { status: 'running', startedAt: Date.now(), error: '' });
    try {
      await executeThreadsJob(job, s);
    } catch (e) {
      if (e.code === 'STOPPED' || job.executionEpoch !== operationEpoch || cancelledJobs.has(job.id)) return;
      await updateJob(job.id, { status: 'failed', error: e.message });
      await addLog(job.type, `Lỗi Threads: ${e.message}`, false);
    }
    return;
  }

  // Nhánh Facebook
  const curUser = await getCookieVal('c_user');
  if (job.ownerUid && curUser !== job.ownerUid) {
    const vault = await get('accountVault', {});
    if (vault[job.ownerUid]?.cookies?.length) {
      suppressCookieWatch = true;
      try {
        if (curUser) {
          const curSess = await get('fbSession', null);
          await snapshotCurrentAccountToVault(curUser, { name: curSess?.name, avatar: curSess?.avatar });
        }
        await clearFacebookCookies();
        await restoreFacebookCookies(vault[job.ownerUid].cookies);
      } finally {
        setTimeout(() => { suppressCookieWatch = false; }, 600);
      }
      await checkFbSession(false);
    }
  }

  const day = todayKey();
  const uidSuffix = (job.ownerUid || curUser || 'default') + '_' + day;
  const actKey = 'actionCount_' + uidSuffix;
  const grpKey = 'groupCount_' + uidSuffix;
  const actCount = await get(actKey, 0);
  const grpCount = await get(grpKey, 0);

  if (actCount >= s.actionDailyLimit) {
    await updateJob(job.id, { runAt: nextTomorrowMs() });
    await addLog(job.type, `Đạt giới hạn ${s.actionDailyLimit} thao tác/ngày – dời sang ngày mai`, false);
    return;
  }
  if (job.targetType === 'group' && grpCount >= s.groupDailyLimit) {
    await updateJob(job.id, { runAt: nextTomorrowMs() });
    await addLog(job.type, `Đạt giới hạn ${s.groupDailyLimit} bài nhóm/ngày – dời "${job.targetName}" sang ngày mai`, false);
    return;
  }

  assertOperationActive();
    await updateJob(job.id, { status: 'running', startedAt: Date.now(), error: '' });

  try {
    await withIdentity(job.actorId, async ({ prevIUser }) => {
      const focused = !job.autoSubmit || s.backgroundMode === false;
      const needFollowUp = job.type === 'post' && !!(job.firstComment || job.autoLike || job.shareGroups?.length);
      let { win, tabId } = await openWorkWindow(job.targetUrl, focused, 1120, 860, !needFollowUp);
      try {
        await sleep(rand(2500, 4500));
        const media = await loadMedia(job.mediaIds);
        const bodyText = [spin(job.text || ''), job.link || ''].filter(Boolean).join('\n\n');

        const spunFirstComment = job.type === 'post' ? spin(job.firstComment || '') : '';
        const wantAutoLike = job.type === 'post' && !!job.autoLike;

        let result;
        if (job.type === 'comment') {
          result = await callFbKit(tabId, 'comment', {
            text: spin(job.text || ''),
            media,
            autoSubmit: !!job.autoSubmit,
            jobId: job.id,
          });
        } else {
          result = await callFbKit(tabId, 'post', {
            text: bodyText,
            media,
            autoSubmit: !!job.autoSubmit,
            jobId: job.id,
            actorName: job.actorName || '',
            firstComment: spunFirstComment,
            autoLike: wantAutoLike,
          });
        }

        if (!result?.ok) throw new Error(result?.error || 'Thao tác thất bại');

        // Thực thi Tự thích & Bình luận đầu tiên trực tiếp trên trang bài viết đơn (kèm dự phòng GraphQL của Zoo nếu cần)
        if (!result.manual && !result.pending && (result.createdUrl || result.sniffedPost) && (spunFirstComment || wantAutoLike)
          && (result.deferFollowUpsToUrl || !(result.followUps?.length) || result.followUps.every((f) => f.skipped))) {
          await updateJob(job.id, { stage: 'Đã đăng xong – đang mở bài viết để tự thích / bình luận' });
          await sleep(3000);

          const reactPayload = {
            ...(result.sniffedPost || {}),
            url: result.createdUrl || result.sniffedPost?.url || '',
            reaction: 'LIKE',
          };

          if (result.createdUrl) {
            await chrome.tabs.update(tabId, { url: result.createdUrl });
            await waitTabComplete(tabId);
            await sleep(2800);

            const permRes = await callFbKit(tabId, 'followUpOnPermalink', {
              firstComment: spunFirstComment,
              autoLike: wantAutoLike,
              jobId: job.id,
            });

            if (permRes?.ok) {
              if (permRes.pending) result.pending = true;
              if (permRes.finalUrl && !permRes.pending) result.createdUrl = permRes.finalUrl;
              const list = permRes.followUps || [];

              // Nếu bấm nút DOM trên trang chưa thành công, dùng thêm GraphQL CometUFIFeedbackReactMutation làm lớp cứu hộ
              if (wantAutoLike && !permRes.pending) {
                const likeEntry = list.find((x) => x.action === 'like');
                if (likeEntry && !likeEntry.ok) {
                  const rZoo = await callFbReactMain(tabId, { ...reactPayload, url: result.createdUrl }).catch((e) => ({ ok: false, error: e.message }));
                  if (rZoo?.ok) {
                    likeEntry.ok = true;
                    delete likeEntry.error;
                  }
                }
              }
              result.followUps = list;
            } else {
              const errMsg = permRes?.error || 'Không thực thi được trên trang bài viết';
              let likedFallback = false;
              if (wantAutoLike) {
                const rZoo = await callFbReactMain(tabId, { ...reactPayload, url: result.createdUrl }).catch(() => null);
                likedFallback = !!rZoo?.ok;
              }
              result.followUps = [
                ...(wantAutoLike ? [likedFallback ? { action: 'like', ok: true } : { action: 'like', ok: false, error: errMsg }] : []),
                ...(spunFirstComment ? [{ action: 'comment', ok: false, error: errMsg }] : []),
              ];
            }
          } else {
            const list = [];
            if (wantAutoLike) {
              const rZoo = await callFbReactMain(tabId, reactPayload).catch((e) => ({ ok: false, error: e.message }));
              list.push(rZoo?.ok ? { action: 'like', ok: true } : { action: 'like', ok: false, error: rZoo?.error || 'Chưa lấy được link bài vừa đăng' });
            }
            if (spunFirstComment) {
              list.push({ action: 'comment', ok: false, skipped: true, error: 'Chưa lấy được link bài vừa đăng để mở ô bình luận' });
            }
            result.followUps = list;
          }
        }

        await set(actKey, actCount + 1);
        if (job.targetType === 'group') await set(grpKey, grpCount + 1);

        if (result.manual) {
          await updateJob(job.id, { status: 'manual' });
          await addLog(job.type, `Đã soạn sẵn tại "${job.targetName}" (${job.actorName || 'Cá nhân'}) – chờ bạn bấm gửi`);
          manualWindows.set(win.id, { jobId: job.id, prevIUser });
          const holdWindowId = win.id;
          win = null;
          return { holdWindowId };
        }

        const createdUrl = result.pending ? '' : (result.createdUrl || '');

        if (job.type === 'post' && createdUrl) {
          await recordMyPost({
            url: createdUrl,
            title: (job.text || '(Bài media)').slice(0, 100),
            targetName: job.targetName,
            targetType: job.targetType,
            actorId: job.actorId || '',
            actorName: job.actorName || 'Cá nhân',
          });
        }

        await updateJob(job.id, { status: 'done', pending: !!result.pending, resultUrl: createdUrl, followUps: result.followUps || [] });
        const label = job.type === 'comment' ? 'Đã comment tại' : job.type === 'share' ? 'Đã share vào' : 'Đã đăng lên';
        await addLog(job.type, `${label} "${job.targetName}"${result.pending ? ' (chờ duyệt)' : ''}`);

        for (const followUp of result.followUps || []) {
          const action = followUp.action === 'comment' ? 'Bình luận đầu tiên' : 'Thích bài';
          const outcome = followUp.ok ? (followUp.alreadyLiked ? 'bài đã được thích trước đó' : 'thành công')
            : `${followUp.skipped ? 'bỏ qua' : 'chưa hoàn tất'} — ${followUp.error || 'Không xác nhận được kết quả'}`;
          await addLog(followUp.action, `${action} tại "${job.targetName}": ${outcome}`, !!followUp.ok);
        }
        if (job.shareGroups?.length && !createdUrl) {
          await addLog('share', `Bỏ qua tự share "${job.targetName}": ${result.pending ? 'bài đang chờ duyệt' : 'chưa xác định được liên kết bài vừa đăng'}`, false);
        }

        if (job.shareGroups?.length && createdUrl) {
          await enqueueJobs({
          executionEpoch: job.executionEpoch,
            spread: true,
            startAt: Date.now() + rand(s.delayMin, s.delayMax) * 1000,
            jobs: job.shareGroups.map((g) => ({
              ownerUid: job.ownerUid,
              type: 'share',
              targetType: 'group',
              targetUrl: g.url,
              targetName: g.name,
              actorId: job.shareActorId ?? '',
              actorName: job.shareActorName || 'Cá nhân',
              text: (job.shareCaption || job.text || '').slice(0, 300),
              link: createdUrl,
              autoSubmit: s.defaultMode === 'auto',
            })),
          });
        }

        await sleep(2000);
        return {};
      } finally {
        if (win) chrome.windows.remove(win.id).catch(() => {});
      }
    });
  } catch (e) {
      if (e.code === 'STOPPED' || job.executionEpoch !== operationEpoch || cancelledJobs.has(job.id)) return;
    const tries = (job.tries || 0) + 1;
    await updateJob(job.id, { status: 'failed', tries, error: e.message });
    await addLog(job.type, `Lỗi tại "${job.targetName}": ${e.message}`, false);
  }
}

/* ================= Quét Nhóm / Page / Bài viết Facebook ================= */

let groupScanTask = null;
function scanGroups() {
  if (groupScanTask) return groupScanTask;
  groupScanTask = runGroupScan().finally(() => { groupScanTask = null; });
  return groupScanTask;
}

async function runGroupScan() {
  return withUiLock(async () => withIdentity('', async ({ cUser }) => {
    let win;
    let count = 0, added = 0, total = 0, expectedTotal = 0;
    let dirtyStorage = false;

    // Nạp danh sách đã lưu vào bộ nhớ 1 lần duy nhất; chỉ ghi xuống storage khi kết thúc để tránh lag giao diện
    const existingGroups = await get('groups', []);
    const keyOf = (g) => `${g.ownerUid || cUser}::${String(g.id).toLowerCase()}`;
    const map = new Map(existingGroups.map((g) => [keyOf(g), g]));

    await set('groupScanProgress', { status: 'running', ownerUid: cUser, count: 0, message: 'Đang mở trang Nhóm đã tham gia (giữ cửa sổ không thu nhỏ)…' });
    try {
      const opened = await openWorkWindow('https://www.facebook.com/groups/joins/?nav_source=tab', true);
      win = opened.win;
      await sleep(3000);

      // Inject fbkit.js đúng 1 lần duy nhất thay vì nạp lại file script ở mỗi đợt
      await chrome.scripting.executeScript({ target: { tabId: opened.tabId }, files: ['lib/fbkit.js'] });

      const deadline = Date.now() + 25 * 60000;
      let complete = false;
      let first = true;

      while (Date.now() < deadline && !complete) {
        assertOperationActive();
        const wInfo = await chrome.windows.get(win.id).catch(() => null);
        if (!wInfo) throw new Error('Cửa sổ quét nhóm đã bị đóng trước khi quét xong');
        if (wInfo.state === 'minimized') {
          await chrome.windows.update(win.id, { state: 'normal' }).catch(() => {});
          await sleep(300);
        }

        const [{ result: res }] = await chrome.scripting.executeScript({
          target: { tabId: opened.tabId },
          func: (opts) => window.__fbkit.scrapeGroups(opts),
          args: [{ reset: first, rounds: 10 }],
        });
        first = false;
        if (!res?.ok) throw new Error(res?.error || 'Không đọc được danh sách nhóm');

        for (const g of res.items || []) {
          const item = { ...g, ownerUid: cUser };
          const k = keyOf(item);
          const prev = map.get(k);
          if (!prev) added++;
          map.set(k, {
            ...prev,
            ...item,
            id: prev?.id || item.id,
            name: (item.name && item.name !== item.id) ? item.name : (prev?.name || item.name),
            avatar: item.avatar || prev?.avatar || '',
          });
          dirtyStorage = true;
        }

        count = res.count || count;
        expectedTotal = res.expectedTotal || expectedTotal;
        complete = !!res.complete;

        const targetTxt = expectedTotal ? `${count} / ${expectedTotal}` : `${count}`;
        await set('groupScanProgress', {
          status: 'running',
          ownerUid: cUser,
          windowId: win.id,
          count,
          expectedTotal,
          added,
          message: `Đang quét nối tiếp: ${targetTxt} nhóm (+${added} mới) · vui lòng không thu nhỏ cửa sổ…`,
        });
      }

      if (dirtyStorage) {
        await set('groups', [...map.values()]);
        dirtyStorage = false;
      }
      total = [...map.values()].filter((x) => !x.ownerUid || x.ownerUid === cUser).length;

      const targetDone = expectedTotal ? `${count}/${expectedTotal}` : `${count}`;
      const message = complete
        ? `Quét nhóm hoàn tất: đọc được ${targetDone} nhóm, thêm ${added} nhóm mới (tổng lưu ${total} nhóm)`
        : `Hết thời gian quét 25 phút: đã lưu ${count} nhóm (+${added} mới).`;
      await set('groupScanProgress', { status: complete ? 'done' : 'partial', ownerUid: cUser, count, expectedTotal, added, total, message });
      await addLog('group', message, complete);
      return { added, total, count, expectedTotal, complete, message };
    } catch (error) {
      if (dirtyStorage) {
        await set('groups', [...map.values()]).catch(() => {});
        dirtyStorage = false;
      }
      total = [...map.values()].filter((x) => !x.ownerUid || x.ownerUid === cUser).length;
      const stopped = activeUiEpoch !== operationEpoch || error.code === 'STOPPED';
      await set('groupScanProgress', {
        status: stopped ? 'stopped' : 'failed',
        ownerUid: cUser,
        count,
        added,
        total,
        message: `${stopped ? 'Đã dừng quét nhóm' : 'Quét nhóm gián đoạn: ' + error.message} (đã lưu ${count} nhóm quét được)`,
      });
      throw error;
    } finally {
      if (win) await chrome.windows.remove(win.id).catch(() => {});
    }
  }));
}

let groupSetsChain = Promise.resolve();
function changeGroupSet({ id = '', name = '', groupIds = [], ownerUid = '', remove = false }) {
  const task = groupSetsChain.then(async () => {
    const account = await getCookieVal('c_user');
    if (!account || account !== ownerUid) throw new Error('Tài khoản đã thay đổi. Hãy tải lại danh sách nhóm.');
    const sets = await get('groupSets', []);
    const index = sets.findIndex((entry) => entry.id === id && entry.ownerUid === account);
    if (id && index < 0) throw new Error('Không tìm thấy tập nhóm của tài khoản này');
    if (remove) {
      if (!id) throw new Error('Hãy chọn tập nhóm cần xoá');
      sets.splice(index, 1);
      await set('groupSets', sets);
      return { removed: true };
    }
    const title = name.trim();
    if (!title || title.length > 80) throw new Error('Tên tập nhóm cần từ 1 đến 80 ký tự');
    if (sets.some((entry) => entry.ownerUid === account && entry.id !== id && entry.name.toLocaleLowerCase() === title.toLocaleLowerCase())) throw new Error('Tên tập nhóm đã tồn tại');
    const groups = await get('groups', []);
    const available = new Set(groups.filter((group) => !group.ownerUid || group.ownerUid === account).map((group) => group.id));
    const ids = [...new Set(groupIds)].filter((groupId) => available.has(groupId));
    if (!ids.length) throw new Error('Hãy chọn ít nhất một nhóm của tài khoản này');
    const entry = { id: id || uid(), ownerUid: account, name: title, groupIds: ids, updatedAt: Date.now() };
    if (index < 0) sets.push(entry); else sets[index] = entry;
    await set('groupSets', sets);
    return entry;
  });
  groupSetsChain = task.catch(() => {});
  return task;
}

async function scanPages() {
  return withUiLock(async () => {
    return withIdentity('', async ({ cUser }) => {
      const { win, tabId } = await openWorkWindow('https://www.facebook.com/pages/?category=your_pages&ref=bookmarks', false);
      try {
        const res = await callFbKit(tabId, 'scrapePages');
        const pages = await get('pages', []);
        const keyOf = (p) => `${p.ownerUid || cUser}::${p.url}`;
        const byKey = new Map(pages.map((p) => [keyOf(p), p]));
        let added = 0;
        for (const item of res?.items || []) {
          const k = `${cUser}::${item.url}`;
          const existing = byKey.get(k);
          if (existing && existing.fbId && existing.avatar) continue;
          let fbId = existing?.fbId || '';
          let name = item.name || existing?.name || '';
          let avatar = item.avatar || existing?.avatar || '';
          try {
            const info = await callFbKit(tabId, 'resolveProfile', { url: item.url });
            if (info?.ok) fbId = info.id || fbId;
            if (info?.name) name = info.name;
            if (info?.avatar) avatar = info.avatar;
          } catch { /* bỏ qua */ }
          if (!existing) added++;
          byKey.set(k, { id: fbId || existing?.id || uid(), fbId, name, avatar, url: item.url, ownerUid: cUser });
        }
        const list = [...byKey.values()];
        await set('pages', list);
        await addLog('page', `Quét Page: thêm ${added} Page mới`);
        return { added, total: list.filter((x) => !x.ownerUid || x.ownerUid === cUser).length };
      } finally {
        chrome.windows.remove(win.id).catch(() => {});
      }
    });
  });
}

async function addPageByUrl({ url, name, fbId }) {
  const cUser = await getCookieVal('c_user');
  let clean = String(url || '').trim();
  if (!/^https?:\/\//i.test(clean)) clean = 'https://www.facebook.com/' + clean.replace(/^\/+/, '');
  let resolvedId = String(fbId || '').trim();
  let resolvedName = String(name || '').trim();
  let avatar = '';

  try {
    const info = await withUiLock(() => runInTempOrExistingFbTab('resolveProfile', { url: clean }));
    if (info?.id && !resolvedId) resolvedId = info.id;
    if (info?.name && !resolvedName) resolvedName = info.name;
    if (info?.avatar) avatar = info.avatar;
  } catch { /* cho phép lưu thủ công */ }

  const pages = await get('pages', []);
  const entry = {
    id: resolvedId || uid(),
    fbId: resolvedId,
    name: resolvedName || clean.replace('https://www.facebook.com/', ''),
    avatar,
    url: clean,
    ownerUid: cUser || '',
  };
  const idx = pages.findIndex((p) => (p.ownerUid || '') === (cUser || '') && (p.url === clean || (resolvedId && p.fbId === resolvedId)));
  if (idx >= 0) pages[idx] = { ...pages[idx], ...entry, avatar: entry.avatar || pages[idx].avatar };
  else pages.push(entry);
  await set('pages', pages);
  return entry;
}

async function scanRecentPosts({ targetUrl, actorId = '', targetName = '', max = 8 }) {
  return withUiLock(() =>
    withIdentity(actorId, async () => {
      const { win, tabId } = await openWorkWindow(targetUrl, false);
      try {
        const res = await callFbKit(tabId, 'collectPostLinks', { max });
        const links = res?.links || [];
        for (const u of [...links].reverse()) {
          await recordMyPost({
            url: u,
            title: `${targetName || 'Bài viết'} – ${u.slice(-28)}`,
            targetName: targetName || targetUrl,
            actorId,
          });
        }
        return links;
      } finally {
        chrome.windows.remove(win.id).catch(() => {});
      }
    }),
  );
}

/* ================= Tự động trả lời Comment (Facebook & Threads) ================= */

function buildHydratedReplyItems(rules, replyMedia = {}) {
  const specific = [];
  const fallback = [];
  for (const r of rules) {
    const pairs = Array.isArray(r.pairs) && r.pairs.length
      ? r.pairs
      : [{ keywords: r.keywords || [], replies: r.replies?.length ? r.replies : [r.reply || ''], imageIds: Array.isArray(r.imageIds) ? r.imageIds : (r.imageId ? [r.imageId] : []) }];
    for (const p of pairs) {
      const kws = (p.keywords || []).filter(Boolean);
      const replies = (Array.isArray(p.replies) ? p.replies : [p.reply || '']).map((s) => String(s || '').trim()).filter(Boolean);
      const ids = Array.isArray(p.imageIds) ? p.imageIds : (p.imageId ? [p.imageId] : []);
      const images = ids.map((id) => replyMedia[id]).filter(Boolean);
      if (!replies.length && !images.length) continue;
      const item = { keywords: kws, replies, images };
      if (kws.length) specific.push(item);
      else fallback.push(item);
    }
  }
  return [...specific, ...fallback];
}

async function runFbAutoReply(manualTrigger = false) {
  if (stoppingAll) return { totalReplied: 0, scannedPosts: 0 };
  if (!manualTrigger) {
    if (await get('autoReplyPaused', false)) return { totalReplied: 0, scannedPosts: 0 };
    if (!(await get('fbAutoReplyEnabled', true))) return { totalReplied: 0, scannedPosts: 0 };
  }
  const savedRules = await get('replyRules', []);
  const allRules = savedRules.filter((r) => r.enabled);
  if (!allRules.length) {
    if (manualTrigger) {
      throw new Error(savedRules.length
        ? 'Các quy tắc Auto-Reply FB đang tắt – hãy gạt bật ít nhất 1 quy tắc bên dưới'
        : 'Chưa có bộ quy tắc Auto-Reply FB nào – hãy bấm "Lưu bộ quy tắc" trước');
    }
    return { totalReplied: 0, scannedPosts: 0 };
  }
  const s = await getSettings();

  return withUiLock(async () => {
    const sess = await checkFbSession(false);
    if (!sess) {
      await addLog('reply', 'Bỏ qua quét comment FB: chưa đăng nhập Facebook', false);
      return { totalReplied: 0 };
    }
    const rules = allRules.filter((r) => !r.ownerUid || r.ownerUid === sess.id);
    if (!rules.length) return { totalReplied: 0 };

    const repliedIds = new Set(await get('repliedIds', []));
    const replyMedia = await get('replyMediaStore', {});
    const pages = await get('pages', []);

    const groups = new Map();
    for (const r of rules) {
      const key = `${r.actorId || ''}||${r.watchMode || 'post'}||${r.watchUrl}`;
      if (!groups.has(key)) {
        groups.set(key, {
          actorId: r.actorId || '',
          actorName: r.actorName,
          watchMode: r.watchMode || 'post',
          watchUrl: r.watchUrl,
          watchName: r.watchName,
          maxPosts: r.maxPosts || 3,
          rules: [],
        });
      }
      groups.get(key).rules.push(r);
    }

    let totalReplied = 0;
    const selfNames = [sess.name, ...pages.map((p) => p.name)].filter(Boolean);

    for (const grp of groups.values()) {
      assertOperationActive();
      const hydratedRules = buildHydratedReplyItems(grp.rules, replyMedia);
      if (!hydratedRules.length) continue;
      try {
        await withIdentity(grp.actorId, async () => {
          let postUrls = [grp.watchUrl];
          if (grp.watchMode === 'feed') {
            const { win, tabId } = await openWorkWindow(grp.watchUrl, false);
            try {
              const col = await callFbKit(tabId, 'collectPostLinks', { max: grp.maxPosts || 3 });
              postUrls = col?.links || [];
            } finally {
              chrome.windows.remove(win.id).catch(() => {});
            }
          }

          for (const pUrl of postUrls) {
            const { win, tabId } = await openWorkWindow(pUrl, false);
            try {
              const res = await callFbKit(tabId, 'autoReply', {
                rules: hydratedRules,
                skipIds: [...repliedIds].slice(-1500),
                selfNames,
                maxReplies: 8,
              });
              if (res?.ok) {
                for (const item of res.replied || []) {
                  repliedIds.add(item.id);
                  totalReplied++;
                  await addLog('reply', `FB: Đã trả lời${item.withImage ? ' (kèm ảnh)' : ''} ${item.author || 'bình luận'} trên "${grp.watchName || pUrl.slice(0, 45)}"`);
                }
              } else if (res?.error) {
                await addLog('reply', `FB quét "${grp.watchName}" lỗi: ${res.error}`, false);
              }
            } finally {
              chrome.windows.remove(win.id).catch(() => {});
            }
            await sleep(rand(2000, 4000));
          }
        });
      } catch (e) {
        await addLog('reply', `Auto-reply FB lỗi: ${e.message}`, false);
      }
    }

    await set('repliedIds', [...repliedIds].slice(-5000));
    return { totalReplied };
  });
}

async function runThreadsAutoReply(manualTrigger = false) {
  if (stoppingAll) return { totalReplied: 0, scannedPosts: 0, foundComments: 0 };
  if (!manualTrigger) {
    if (await get('autoReplyPaused', false)) return { totalReplied: 0, scannedPosts: 0, foundComments: 0 };
    if (!(await get('threadsAutoReplyEnabled', true))) return { totalReplied: 0, scannedPosts: 0, foundComments: 0 };
  }
  const savedRules = await get('threadsReplyRules', []);
  const rules = savedRules.filter((r) => r.enabled);
  if (!rules.length) {
    if (manualTrigger) {
      throw new Error(savedRules.length
        ? 'Các quy tắc Threads đang tắt – hãy gạt bật ít nhất 1 quy tắc trong danh sách bên dưới'
        : 'Chưa lưu bộ quy tắc Threads nào – hãy điền từ khoá / câu trả lời rồi bấm "Lưu bộ quy tắc Threads" trước');
    }
    return { totalReplied: 0, scannedPosts: 0, foundComments: 0 };
  }

  return withUiLock(async () => {
    const thUid = (await getCookieVal('ds_user_id', 'https://www.threads.com'))
      || (await getCookieVal('ds_user_id', 'https://www.threads.net'));
    const thSess = (await getCookieVal('sessionid', 'https://www.threads.com'))
      || (await getCookieVal('csrftoken', 'https://www.threads.com'));
    if (!thUid && !thSess) {
      const msg = 'Chưa đăng nhập Threads trên trình duyệt này. Hãy mở threads.com đăng nhập trước.';
      await addLog('threads_reply', msg, false);
      if (manualTrigger) throw new Error(msg);
      return { totalReplied: 0, scannedPosts: 0, foundComments: 0 };
    }

    const repliedIds = new Set(await get('threadsRepliedIds', []));
    const replyMedia = await get('replyMediaStore', {});
    const groups = new Map();
    for (const r of rules) {
      const url = r.watchMode === 'profile' ? (r.watchUrl || 'https://www.threads.com/') : r.watchUrl;
      const key = `${r.watchMode || 'profile'}||${url}`;
      if (!groups.has(key)) {
        groups.set(key, {
          watchMode: r.watchMode || 'profile',
          watchUrl: url,
          watchName: r.watchName || 'Threads của tôi',
          maxPosts: r.maxPosts || 3,
          rules: [],
        });
      }
      groups.get(key).rules.push(r);
    }

    let totalReplied = 0;
    let scannedPosts = 0;
    let foundComments = 0;

    for (const grp of groups.values()) {
      assertOperationActive();
      const hydratedRules = buildHydratedReplyItems(grp.rules, replyMedia);
      if (!hydratedRules.length) continue;
      try {
        let postUrls = [grp.watchUrl];
        let selfHandle = '';
        if (grp.watchMode === 'profile') {
          const { win, tabId } = await openWorkWindow('https://www.threads.com/', false, 1120, 860, false);
          try {
            await sleep(2200);
            const prof = await callThreadsKit(tabId, 'getProfile', { uid: thUid });
            if (!prof?.ok) throw new Error(prof?.error || 'Chưa đăng nhập Threads');
            selfHandle = prof.handle || '';
            const cleanUser = (prof.username && !prof.username.startsWith('threads')) ? prof.username : '';
            if (cleanUser) {
              await chrome.tabs.update(tabId, { url: `https://www.threads.com/@${cleanUser}` });
              await waitTabComplete(tabId);
              await sleep(2500);
            }
            const col = await callThreadsKit(tabId, 'collectPosts', {
              max: grp.maxPosts || 3,
              username: cleanUser,
            });
            postUrls = col?.links || [];
          } finally {
            chrome.windows.remove(win.id).catch(() => {});
          }
        }

        for (const pUrl of postUrls) {
          assertOperationActive();
          scannedPosts++;
          const { win, tabId } = await openWorkWindow(pUrl, false, 1120, 860, false);
          try {
            await sleep(2200);
            const res = await callThreadsKit(tabId, 'autoReply', {
              rules: hydratedRules,
              skipIds: [...repliedIds].slice(-1500),
              selfHandle,
              maxReplies: 8,
            });
            if (res?.ok) {
              foundComments += Number(res.foundComments || 0);
              for (const item of res.replied || []) {
                repliedIds.add(item.id);
                totalReplied++;
                await addLog('threads_reply', `Threads: Đã trả lời${item.withImage ? ' (kèm ảnh)' : ''} ${item.author} trên bài ${pUrl.slice(-18)}`);
              }
            } else if (res?.error) {
              await addLog('threads_reply', `Threads quét lỗi: ${res.error}`, false);
            }
          } finally {
            chrome.windows.remove(win.id).catch(() => {});
          }
          await sleep(rand(1800, 3200));
        }
      } catch (e) {
        if (e.code === 'STOPPED') throw e;
        await addLog('threads_reply', `Auto-reply Threads lỗi: ${e.message}`, false);
        if (manualTrigger) throw e;
      }
    }

    await set('threadsRepliedIds', [...repliedIds].slice(-5000));
    if (manualTrigger && totalReplied === 0) {
      await addLog('threads_reply', `Threads: Đã quét ${scannedPosts} bài (${foundComments} bình luận) – chưa có bình luận mới khớp từ khoá`);
    }
    return { totalReplied, scannedPosts, foundComments };
  });
}

async function runAllAutoReplies() {
  const fb = await runFbAutoReply(false);
  const th = await runThreadsAutoReply(false);
  return { totalReplied: (fb?.totalReplied || 0) + (th?.totalReplied || 0) };
}

async function setupReplyAlarm() {
  if (await get('autoReplyPaused', false)) return chrome.alarms.clear('autoReply');
  const s = await getSettings();
  const [fbEnabled, thEnabled, allFb, allTh] = await Promise.all([
    get('fbAutoReplyEnabled', true),
    get('threadsAutoReplyEnabled', true),
    get('replyRules', []),
    get('threadsReplyRules', []),
  ]);
  const fbRules = fbEnabled ? allFb.filter((r) => r.enabled) : [];
  const thRules = thEnabled ? allTh.filter((r) => r.enabled) : [];
  if (fbRules.length || thRules.length) {
    chrome.alarms.create('autoReply', { periodInMinutes: Math.max(2, s.replyPollMinutes) });
  } else {
    chrome.alarms.clear('autoReply');
  }
}

/* ================= Kết nối phiên Ads Manager ================= */

async function extractTokenFromAdsTab(tabId) {
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    func: () => {
      if (typeof window.__accessToken === 'string' && window.__accessToken.startsWith('EAA')) {
        return window.__accessToken;
      }
      const html = document.documentElement?.innerHTML || '';
      const matches = html.match(/EAA[A-Za-z0-9]{40,}/g) || [];
      return matches.find((t) => t.startsWith('EAAB') || t.startsWith('EAAG')) || matches[0] || '';
    },
  });
  return result || '';
}

async function saveAndVerifyAdsToken(token) {
  const clean = String(token || '').trim();
  if (!clean.startsWith('EAA')) throw new Error('Token không hợp lệ (cần bắt đầu bằng EAA…)');
  const me = await G.getMe(clean);
  await set('adsToken', clean);
  await set('adsUser', { id: me.id, name: me.name, connectedAt: Date.now() });
  const acts = await G.getAdAccounts();
  await set('adAccounts', acts);
  const adPages = await G.getAdPages();
  if (adPages.length) await set('adPages', adPages);
  const cUser = await getCookieVal('c_user');
  if (cUser) await snapshotCurrentAccountToVault(cUser);
  await addLog('ads', `Đã kết nối Ads Manager: ${me.name} (${acts.length} TK quảng cáo)`);
  return { user: me, adAccounts: acts };
}

async function connectAdsSession() {
  const existing = await chrome.tabs.query({ url: ['https://adsmanager.facebook.com/*', 'https://business.facebook.com/adsmanager/*'] });
  const readSession = async (tabId) => {
    let token = '';
    for (let i = 0; i < 4 && !token; i++) {
      try { token = await extractTokenFromAdsTab(tabId); } catch { /* thử lại */ }
      if (!token) await sleep(2000);
    }
    if (!token) throw new Error('Chưa đọc được phiên Ads Manager. Hãy tự mở Ads Manager, hoàn tất đăng nhập/xác thực rồi bấm Kết nối lại.');
    return saveAndVerifyAdsToken(token);
  };
  if (existing.length) return readSession(existing[0].id);
  return withBackgroundPage('https://adsmanager.facebook.com/adsmanager/manage/campaigns', async (tabId) => {
    await sleep(4500);
    return readSession(tabId);
  });
}

/* ================= Sự kiện hệ thống & Message Router ================= */

chrome.cookies.onChanged.addListener((info) => {
  if (suppressCookieWatch) return;
  const dom = info.cookie.domain || '';
  if (info.cookie.name === 'c_user' && dom.includes('facebook.com')) {
    clearTimeout(cookieWatchTimer);
    cookieWatchTimer = setTimeout(() => { checkFbSession(true).catch(() => {}); }, 2200);
  } else if (info.cookie.name === 'ds_user_id' && dom.includes('instagram.com')) {
    clearTimeout(cookieWatchTimer);
    cookieWatchTimer = setTimeout(() => { checkSocialSessions(true, 'instagram').catch(() => {}); }, 2500);
  } else if (info.cookie.name === 'ds_user_id' && dom.includes('threads.')) {
    clearTimeout(cookieWatchTimer);
    cookieWatchTimer = setTimeout(() => { checkSocialSessions(true, 'threads').catch(() => {}); }, 2500);
  }
});

chrome.windows.onRemoved.addListener(async (winId) => {
  const { workWindowIds = [] } = await chrome.storage.session.get('workWindowIds');
  if (workWindowIds.includes(winId)) {
    const rules = await chrome.declarativeNetRequest.getSessionRules().catch(() => []);
    const tabs = new Set((await chrome.tabs.query({})).map((tab) => tab.id));
    const stale = rules.filter((rule) => rule.id >= 800000 && rule.id < 890000 && rule.condition?.tabIds?.every((id) => !tabs.has(id)));
    if (stale.length) await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: stale.map((rule) => rule.id) }).catch(() => {});
  }
  await trackWorkWindow(winId, true);
  const info = manualWindows.get(winId);
  if (!info) return;
  manualWindows.delete(winId);
  if (info.dnrRuleId) await removeDnrSessionRule(info.dnrRuleId);
  if (info.prevIUser !== undefined) await setIUser(info.prevIUser).catch(() => {});
});

chrome.action.onClicked.addListener(async () => {
  const url = chrome.runtime.getURL('dashboard/index.html');
  const [tab] = await chrome.tabs.query({ url });
  if (tab) {
    chrome.tabs.update(tab.id, { active: true });
    chrome.windows.update(tab.windowId, { focused: true });
  } else {
    chrome.tabs.create({ url });
  }
});

chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === 'tick') tick();
  if (a.name === 'autoReply') runAllAutoReplies().catch((e) => { if (e.code !== 'STOPPED') addLog('reply', e.message, false); });
});

const recoverInterruptedJobs = mutateJobs(async (jobs) => {
  const scan = await get('groupScanProgress', null);
  if (scan?.status === 'running') {
    await set('groupScanProgress', { ...scan, status: 'stopped', message: 'Phiên quét bị gián đoạn. Các nhóm đã lưu được giữ lại; bạn có thể quét lại.' });
    if (scan.windowId) {
      await chrome.windows.remove(scan.windowId).catch(() => {});
      await trackWorkWindow(scan.windowId, true);
    }
  }
  const interrupted = jobs.filter((job) => job.status === 'running');
  if (!interrupted.length) return;
  const { workWindowJobs = {} } = await chrome.storage.session.get('workWindowJobs');
  for (const job of interrupted) {
    cancelledJobs.add(job.id);
    Object.assign(job, { status: 'stopped', stage: 'Phiên chạy bị gián đoạn; kiểm tra bài trước khi chạy lại' });
    for (const [id, owner] of Object.entries(workWindowJobs)) {
      if (owner === job.id) {
        await chrome.windows.remove(Number(id)).catch(() => {});
        await trackWorkWindow(Number(id), true);
      }
    }
  }
});

chrome.runtime.onStartup.addListener(() => { scheduleTick(); setupReplyAlarm(); checkFbSession(false).catch(() => {}); });
chrome.runtime.onInstalled.addListener(() => { scheduleTick(); setupReplyAlarm(); checkFbSession(true).catch(() => {}); });

const handlers = {
  jobProgress: async ({ jobId, stage }, sender) => {
    if (stoppingAll || jobId !== activeJobId || cancelledJobs.has(jobId)) return;
    const { workWindowIds = [] } = await chrome.storage.session.get('workWindowIds');
    if (!workWindowIds.includes(sender?.tab?.windowId)) return;
    await mutateJobs((jobs) => {
      const job = jobs.find((j) => j.id === jobId);
      if (job?.status === 'running' && !cancelledJobs.has(jobId)) job.stage = String(stage || '').slice(0, 180);
    });
  },
  checkFbSession: ({ resolveName }) => checkFbSession(!!resolveName),
  checkSocialSessions: ({ resolveProfiles, platform } = {}) => checkSocialSessions(!!resolveProfiles, platform || ''),
  switchSocialAccount: (p) => switchSocialAccount(p),
  prepareNewSocialAccount: (p) => prepareNewSocialAccount(p),
  removeSavedSocialAccount: (p) => removeSavedSocialAccount(p),
  switchFbAccount: (p) => switchFbAccount(p),
  prepareNewFbAccount: () => prepareNewFbAccount(),
  removeSavedAccount: (p) => removeSavedAccount(p),
  switchIdentityNow: async ({ actorId }) => {
    await setIUser(actorId || '');
    await reloadFacebookTabs();
    return checkFbSession(false);
  },
  enqueueJobs: (p) => enqueueJobs(p),
  stopAllJobs: () => stopAllJobs(false),
  deleteAllJobs: () => stopAllJobs(true),
  resumeAutoReplies: async () => {
    if (stoppingAll || (activeUiEpoch !== null && activeUiEpoch !== operationEpoch)) throw new Error('Đang kết thúc thao tác cũ, vui lòng chờ');
    await set('autoReplyPaused', false);
    await setupReplyAlarm();
  },
  runNow: async ({ id }) => {
    if (stoppingAll || (activeUiEpoch !== null && activeUiEpoch !== operationEpoch)) throw new Error('Đang kết thúc thao tác cũ, vui lòng chờ');
    await mutateJobs((jobs) => {
      const job = jobs.find((j) => j.id === id);
      if (!job || !['pending', 'failed', 'stopped'].includes(job.status)) throw new Error('Không thể chạy lại việc này');
      cancelledJobs.delete(id);
      Object.assign(job, { runAt: Date.now(), status: 'pending', stage: 'Chờ chạy', error: '' });
    });
    await scheduleTick();
    tick();
  },
  cancelJob: async ({ id }) => {
    if (id === activeJobId) throw new Error('Hãy dùng Dừng tất cả trước khi xoá việc đang chạy');
    await mutateJobs(async (jobs) => {
      const index = jobs.findIndex((j) => j.id === id);
      if (index >= 0 && ['running', 'manual'].includes(jobs[index].status)) throw new Error('Hãy dừng trước khi xoá việc đang thao tác');
      if (index >= 0) jobs.splice(index, 1);
      await gcMedia(jobs);
    });
    await scheduleTick();
  },
  clearFinished: async () => {
    await mutateJobs(async (jobs) => {
      const keep = jobs.filter((j) => !['done', 'failed'].includes(j.status));
      jobs.splice(0, jobs.length, ...keep);
      await gcMedia(jobs);
    });
  },
  manualDone: async ({ jobId }, sender) => {
    if (jobId) {
      const job = await updateJob(jobId, { status: 'done' });
      if (job) await addLog('post', 'Bạn đã hoàn tất bấm gửi thủ công');
    }
    const winId = sender?.tab?.windowId;
    if (winId && manualWindows.has(winId)) {
      const info = manualWindows.get(winId);
      manualWindows.delete(winId);
      if (info.dnrRuleId) await removeDnrSessionRule(info.dnrRuleId);
      if (info.prevIUser !== undefined) await setIUser(info.prevIUser).catch(() => {});
      chrome.windows.remove(winId).catch(() => {});
    }
  },
  scanGroups: () => scanGroups(),
  saveGroupSet: (payload) => changeGroupSet(payload),
  deleteGroupSet: (payload) => changeGroupSet({ ...payload, remove: true }),
  scanPages: () => scanPages(),
  addPageByUrl: (p) => addPageByUrl(p),
  scanRecentPosts: (p) => scanRecentPosts(p),
  setupReplyAlarm: () => setupReplyAlarm(),
  setAutoReplyEnabled: async ({ platform, enabled }) => {
    const on = !!enabled;
    if (platform === 'threads') await set('threadsAutoReplyEnabled', on);
    else if (platform === 'facebook') await set('fbAutoReplyEnabled', on);
    if (on) await set('autoReplyPaused', false);
    await setupReplyAlarm();
    return { enabled: on };
  },
  runAutoReplyNow: () => runFbAutoReply(true),
  runThreadsReplyNow: () => runThreadsAutoReply(true),
  connectAdsSession: () => connectAdsSession(),
  adsTokenLogin: ({ token }) => saveAndVerifyAdsToken(token),
  disconnectAds: async () => {
    await set('adsToken', '');
    await set('adsUser', null);
    await set('adAccounts', []);
    const cUser = await getCookieVal('c_user');
    if (cUser) {
      const vault = await get('accountVault', {});
      if (vault[cUser]) { vault[cUser].adsState = null; await set('accountVault', vault); }
    }
  },
  refreshAdAccounts: async () => {
    const acts = await G.getAdAccounts();
    await set('adAccounts', acts);
    return acts;
  },
};

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const h = handlers[msg?.action];
  if (!h) return false;
  Promise.resolve(h(msg, sender))
    .then((data) => sendResponse({ ok: true, data }))
    .catch((e) => sendResponse({ ok: false, error: e.message || String(e) }));
  return true;
});
