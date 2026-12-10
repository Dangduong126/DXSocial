import * as G from '../lib/graph.js';
import { get, set, getSettings, saveSettings, uid, addLog } from '../lib/store.js';

/* ================= Tiện ích chung & Avatar ================= */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtTime = (t) => new Date(t).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' });
const num = (n) => Number(n || 0).toLocaleString('vi-VN');
const money = (n, cur) => Number(n || 0).toLocaleString('vi-VN', { maximumFractionDigits: 2 }) + ' ' + (cur || '');
const spin = (s) => String(s || '').replace(/\{([^{}]*\|[^{}]*)\}/g, (_, g) => {
  const o = g.split('|');
  return o[Math.floor(Math.random() * o.length)];
});

const AVT_COLORS = ['#ea7847', '#f28b5b', '#e06c53', '#d97706', '#c2644f', '#db6b48', '#b85d43'];
function avatarFallback(name = 'FB') {
  const clean = String(name || 'FB').trim();
  const parts = clean.split(/\s+/).filter(Boolean);
  const initials = ((parts[0]?.[0] || 'F') + (parts.length > 1 ? parts[parts.length - 1][0] : (parts[0]?.[1] || ''))).toUpperCase();
  let hash = 0;
  for (let i = 0; i < clean.length; i++) hash = (hash * 31 + clean.charCodeAt(i)) | 0;
  const bg = AVT_COLORS[Math.abs(hash) % AVT_COLORS.length];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80" viewBox="0 0 80 80"><rect width="80" height="80" rx="40" fill="${bg}"/><text x="50%" y="54%" dominant-baseline="middle" text-anchor="middle" fill="#fff" font-family="Google Sans,Plus Jakarta Sans,sans-serif" font-size="30" font-weight="700">${esc(initials)}</text></svg>`;
  return 'data:image/svg+xml;utf8,' + encodeURIComponent(svg);
}

const avtSrc = (url, name) => (url && /^https?:|^data:/.test(url) ? url : avatarFallback(name));
const avtTag = (url, name, cls = 'avt sm') => `<img class="${cls}" src="${esc(avtSrc(url, name))}" data-fbname="${esc(name || 'FB')}" alt="">`;

document.addEventListener('error', (e) => {
  const img = e.target;
  if (img?.tagName === 'IMG' && img.dataset.fbname && !img.dataset.fellback) {
    img.dataset.fellback = '1';
    img.src = avatarFallback(img.dataset.fbname);
  }
}, true);

/* ================= Giao diện Sáng / Tối tự động theo System ================= */
const darkMedia = window.matchMedia('(prefers-color-scheme: dark)');

function applyTheme(mode = 'system') {
  if (mode === 'light' || mode === 'dark') {
    document.documentElement.dataset.theme = mode;
  } else {
    document.documentElement.dataset.theme = darkMedia.matches ? 'dark' : 'light';
  }
}
darkMedia.addEventListener('change', () => {
  if ((S.settings.theme || 'system') === 'system') applyTheme('system');
});

function toast(msg, type = '') {
  const el = document.createElement('div');
  el.className = 'toast ' + type;
  el.textContent = msg;
  $('#toast').appendChild(el);
  setTimeout(() => el.remove(), type === 'err' ? 7000 : 3500);
}

function send(action, payload = {}) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({ action, ...payload }, (res) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      res?.ok ? resolve(res.data) : reject(new Error(res?.error || 'Lỗi không xác định'));
    });
  });
}

async function busy(btn, fn) {
  const label = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = '⏳ Đang xử lý…';
  try { return await fn(); }
  catch (e) { toast(e.message, 'err'); console.error(e); }
  finally { btn.disabled = false; btn.innerHTML = label; }
}

const fileToDataUrl = (file) => new Promise((resolve, reject) => {
  const fr = new FileReader();
  fr.onload = () => resolve(fr.result);
  fr.onerror = () => reject(new Error('Không đọc được file ' + file.name));
  fr.readAsDataURL(file);
});

function resultItem(box, ok, html) {
  box.insertAdjacentHTML('afterbegin', `<div class="item ${ok ? 'ok' : 'err'}"><span class="grow">${html}</span><time>${fmtTime(Date.now())}</time></div>`);
}

const empty = (txt) => `<div class="empty">${txt}</div>`;

/* ================= Trạng thái bộ nhớ ================= */
const S = {
  settings: {},
  fbSession: null,
  socialSessions: { instagram: { loggedIn: false }, threads: { loggedIn: false } },
  savedAccounts: [],
  savedIgAccounts: [],
  savedThreadsAccounts: [],
  pages: [],
  groups: [],
  groupSets: [],
  myPosts: [],
  adsToken: '',
  adsUser: null,
  adAccounts: [],
  adPages: [],
};

async function loadState() {
  S.settings = await getSettings();
  applyTheme(S.settings.theme || 'system');
  S.fbSession = await get('fbSession', null);
  S.socialSessions = await get('socialSessions', { instagram: { loggedIn: false }, threads: { loggedIn: false } });
  S.savedAccounts = await get('savedAccounts', []);
  S.savedIgAccounts = await get('savedIgAccounts', []);
  S.savedThreadsAccounts = await get('savedThreadsAccounts', []);
  const curUid = S.fbSession?.id || '';
  const allPages = await get('pages', []);
  const allGroups = await get('groups', []);
  const allPosts = await get('myPosts', []);
  S.pages = allPages.filter((p) => !curUid || !p.ownerUid || p.ownerUid === curUid);
  S.groups = allGroups.filter((g) => !curUid || !g.ownerUid || g.ownerUid === curUid);
  S.groupSets = (await get('groupSets', [])).filter((entry) => curUid && entry.ownerUid === curUid);
  S.myPosts = allPosts.filter((p) => !curUid || !p.ownerUid || p.ownerUid === curUid);
  S.adsToken = await get('adsToken', '');
  S.adsUser = await get('adsUser', null);
  S.adAccounts = await get('adAccounts', []);
  S.adPages = await get('adPages', []);
  updateQueuePill();
}

async function updateQueuePill() {
  const jobs = await get('jobs', []);
  const n = jobs.filter((j) => j.status === 'pending' || j.status === 'running').length;
  const pill = $('#navQueuePill');
  pill.textContent = n;
  pill.classList.toggle('hidden', n === 0);
}

/* ================= Điều hướng ================= */
const loaders = {};
const currentView = () => location.hash.slice(1) || 'overview';

function go(view) {
  $$('#nav a').forEach((a) => a.classList.toggle('active', a.dataset.view === view));
  $$('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-' + view));
  location.hash = view;
  loaders[view]?.();
}
$$('#nav a').forEach((a) => a.addEventListener('click', () => go(a.dataset.view)));
document.addEventListener('click', (e) => {
  const g = e.target.closest('[data-goto]');
  if (g) go(g.dataset.goto);
});

/* ================= Hộp Account Đa Nền Tảng (FB · IG · Threads) trên Sidebar Phải ================= */
function renderAccountSwitcher() {
  const f = S.fbSession;
  const ig = S.socialSessions.instagram;
  const th = S.socialSessions.threads;
  const header = $('#accHeader');

  if (f) {
    const subBadge = f.isPage
      ? `<img class="avt-sub" src="${esc(avtSrc(f.actorAvatar, f.actorName))}" data-fbname="${esc(f.actorName)}" title="Đang dùng Page: ${esc(f.actorName)}" alt="">`
      : `<span class="avt-dot"></span>`;
    const subText = f.isPage
      ? `📄 Page: ${f.actorName}`
      : `📘 Facebook · ${S.savedAccounts.length || 1} acc`;
    header.innerHTML = `
      <div class="avt-wrap">
        ${avtTag(f.avatar, f.name, 'avt')}
        ${subBadge}
      </div>
      <div class="acc-meta">
        <div class="acc-name">${esc(f.name)}</div>
        <div class="acc-sub">${esc(subText)}</div>
      </div>
      <button type="button" class="acc-toggle-btn">⇄ Đổi</button>`;
  } else {
    header.innerHTML = `
      <div class="avt-wrap">
        ${avtTag('', 'FB', 'avt')}
        <span class="avt-dot off"></span>
      </div>
      <div class="acc-meta">
        <div class="acc-name">FB: Chưa đăng nhập</div>
        <div class="acc-sub">${S.savedAccounts.length ? `Có ${S.savedAccounts.length} acc đã lưu` : 'Bấm để kết nối tài khoản'}</div>
      </div>
      <button type="button" class="acc-toggle-btn">⇄</button>`;
  }

  // Dải mini Instagram & Threads luôn hiển thị kèm Avatar ngay dưới Facebook
  const igLabel = ig?.loggedIn ? (ig.handle || ig.fullName || 'Đã kết nối') : 'Chưa kết nối';
  const thLabel = th?.loggedIn ? (th.handle || th.fullName || 'Đã kết nối') : 'Chưa kết nối';
  $('#accMiniSocial').innerHTML = `
    <div class="mini-soc" data-goto="instagram" title="Instagram: ${esc(ig?.fullName || igLabel)}">
      <div class="avt-mini-wrap">
        <img src="${esc(avtSrc(ig?.avatar, ig?.username || 'IG'))}" data-fbname="${esc(ig?.username || 'IG')}" alt="">
        <span class="mini-dot ${ig?.loggedIn ? '' : 'off'}"></span>
      </div>
      <div class="mini-soc-txt">
        <div class="mini-soc-lbl">Instagram</div>
        <div class="mini-soc-val">${esc(igLabel)}</div>
      </div>
    </div>
    <div class="mini-soc" data-goto="threads" title="Threads: ${esc(th?.fullName || thLabel)}">
      <div class="avt-mini-wrap">
        <img src="${esc(avtSrc(th?.avatar, th?.username || 'TH'))}" data-fbname="${esc(th?.username || 'TH')}" alt="">
        <span class="mini-dot ${th?.loggedIn ? '' : 'off'}"></span>
      </div>
      <div class="mini-soc-txt">
        <div class="mini-soc-lbl">Threads</div>
        <div class="mini-soc-val">${esc(thLabel)}</div>
      </div>
    </div>`;

  const drawer = $('#accDrawer');
  const accRows = S.savedAccounts.map((a) => {
    const isCur = f && a.uid === f.id;
    return `
      <div class="acc-row ${isCur ? 'active' : ''}" data-switch-acc="${esc(a.uid)}">
        ${avtTag(a.avatar, a.name, 'avt sm')}
        <div class="grow"><b>${esc(a.name)}</b><br><small>UID: ${esc(a.uid)}</small></div>
        ${isCur ? '<span title="Đang dùng">✓</span>' : ''}
        <button type="button" class="acc-del" data-del-acc="${esc(a.uid)}" title="Xoá">✕</button>
      </div>`;
  }).join('') || `<div class="muted" style="padding:3px 6px;font-size:12px">Chưa lưu tài khoản FB.</div>`;

  let identityHtml = '';
  const pagesWithId = S.pages.filter((p) => p.fbId);
  if (f && pagesWithId.length) {
    identityHtml = `
      <div class="acc-sec-title">Tư cách Fanpage FB</div>
      <div class="acc-row ${!f.isPage ? 'active' : ''}" data-switch-actor="">
        ${avtTag(f.avatar, f.name, 'avt xs')}
        <div class="grow">👤 Cá nhân: ${esc(f.name)}</div>
        ${!f.isPage ? '<span>✓</span>' : ''}
      </div>
      ${pagesWithId.map((p) => {
        const on = String(f.activeActor) === String(p.fbId);
        return `
          <div class="acc-row ${on ? 'active' : ''}" data-switch-actor="${esc(p.fbId)}">
            ${avtTag(p.avatar, p.name, 'avt xs')}
            <div class="grow">📄 ${esc(p.name)}</div>
            ${on ? '<span>✓</span>' : ''}
          </div>`;
      }).join('')}`;
  }

  const igRows = S.savedIgAccounts.map((a) => {
    const isCur = ig?.loggedIn && a.uid === ig.id;
    return `
      <div class="acc-row ${isCur ? 'active' : ''}" data-switch-soc="instagram" data-soc-uid="${esc(a.uid)}">
        ${avtTag(a.avatar, a.username || a.name, 'avt xs')}
        <div class="grow"><b>${esc(a.handle || a.name)}</b></div>
        ${isCur ? '<span>✓</span>' : ''}
      </div>`;
  }).join('');

  const thRows = S.savedThreadsAccounts.map((a) => {
    const isCur = th?.loggedIn && a.uid === th.id;
    return `
      <div class="acc-row ${isCur ? 'active' : ''}" data-switch-soc="threads" data-soc-uid="${esc(a.uid)}">
        ${avtTag(a.avatar, a.username || a.name, 'avt xs')}
        <div class="grow"><b>${esc(a.handle || a.name)}</b></div>
        ${isCur ? '<span>✓</span>' : ''}
      </div>`;
  }).join('');

  drawer.innerHTML = `
    <div class="acc-sec-title">📘 Facebook (${S.savedAccounts.length})</div>
    ${accRows}
    ${identityHtml}
    <div class="acc-actions">
      <button type="button" class="add" data-acc-act="add">＋ Thêm FB</button>
      <button type="button" data-acc-act="refresh">🔄 Làm mới tất cả</button>
    </div>
    ${igRows ? `<div class="acc-sec-title">📸 Instagram (${S.savedIgAccounts.length})</div>${igRows}` : ''}
    ${thRows ? `<div class="acc-sec-title">🧵 Threads (${S.savedThreadsAccounts.length})</div>${thRows}` : ''}`;
}

$('#accHeader').addEventListener('click', () => {
  $('#accDrawer').classList.toggle('hidden');
});

$('#accDrawer').addEventListener('click', async (e) => {
  const delBtn = e.target.closest('[data-del-acc]');
  if (delBtn) {
    e.stopPropagation();
    const targetUid = delBtn.dataset.delAcc;
    if (!confirm('Xoá tài khoản này khỏi danh sách chuyển đổi nhanh?')) return;
    await send('removeSavedAccount', { uid: targetUid });
    await reloadAllUI();
    toast('Đã xoá tài khoản khỏi danh sách', 'ok');
    return;
  }

  const accRow = e.target.closest('[data-switch-acc]');
  if (accRow) {
    const targetUid = accRow.dataset.switchAcc;
    if (S.fbSession?.id === targetUid) return;
    try {
      toast('⏳ Đang chuyển đổi tài khoản Facebook…');
      const sess = await send('switchFbAccount', { uid: targetUid });
      $('#accDrawer').classList.add('hidden');
      await reloadAllUI();
      toast(`Đã chuyển sang: ${sess?.name || targetUid}`, 'ok');
    } catch (err) { toast(err.message, 'err'); }
    return;
  }

  const socRow = e.target.closest('[data-switch-soc]');
  if (socRow) {
    const platform = socRow.dataset.switchSoc;
    const targetUid = socRow.dataset.socUid;
    if (S.socialSessions[platform]?.id === targetUid) return;
    try {
      toast(`⏳ Đang chuyển tài khoản ${platform === 'instagram' ? 'Instagram' : 'Threads'}…`);
      await send('switchSocialAccount', { platform, uid: targetUid });
      $('#accDrawer').classList.add('hidden');
      await reloadAllUI();
      toast('Đã chuyển tài khoản thành công', 'ok');
    } catch (err) { toast(err.message, 'err'); }
    return;
  }

  const actorRow = e.target.closest('[data-switch-actor]');
  if (actorRow) {
    const actorId = actorRow.dataset.switchActor;
    try {
      await send('switchIdentityNow', { actorId });
      await reloadAllUI();
      toast(actorId ? 'Đã chuyển trình duyệt sang tư cách Fanpage' : 'Đã chuyển về Trang cá nhân', 'ok');
    } catch (err) { toast(err.message, 'err'); }
    return;
  }

  const actBtn = e.target.closest('[data-acc-act]');
  if (actBtn?.dataset.accAct === 'add') {
    busy(actBtn, async () => {
      await send('prepareNewFbAccount');
      $('#accDrawer').classList.add('hidden');
      await reloadAllUI();
      toast('Đã mở trang đăng nhập FB – đăng nhập xong tài khoản mới sẽ tự được lưu!', 'ok');
    });
  } else if (actBtn?.dataset.accAct === 'refresh') {
    busy(actBtn, async () => {
      await send('checkFbSession', { resolveName: true });
      await send('checkSocialSessions', { resolveProfiles: true });
      await reloadAllUI();
      toast('Đã đồng bộ thông tin & avatar Facebook, Instagram, Threads', 'ok');
    });
  }
});

async function reloadAllUI() {
  await loadState();
  renderAccountSwitcher();
  loaders[currentView()]?.();
}

/* ================= Các bộ dựng giao diện dùng chung ================= */
function renderPageChips(box) {
  if (!S.pages.length) {
    box.innerHTML = `<span class="muted">Chưa lưu Page nào – thêm ở mục <a data-goto="assets">Page, Nhóm &amp; Bài</a>.</span>`;
    return;
  }
  const prev = new Set(selectedChips(box));
  box.innerHTML = S.pages.map((p) => `
    <div class="chip ${prev.has(p.id) ? 'on' : ''}" data-id="${esc(p.id)}">
      ${avtTag(p.avatar, p.name, 'avt xs')}
      <span>${esc(p.name)}</span>
    </div>`).join('');
  box.onclick = (e) => {
    const c = e.target.closest('.chip');
    if (!c) return;
    c.classList.toggle('on');
    box.dispatchEvent(new Event('change'));
  };
}
const selectedChips = (box) => $$('.chip.on', box).map((c) => c.dataset.id);

function fillActorSelect(sel) {
  const cur = sel.value;
  const meLabel = S.fbSession ? `👤 Cá nhân: ${S.fbSession.name}` : '👤 Trang cá nhân của tôi';
  const opts = [`<option value="">${esc(meLabel)}</option>`];
  for (const p of S.pages) {
    if (p.fbId) opts.push(`<option value="${esc(p.fbId)}" data-name="${esc(p.name)}">📄 Page: ${esc(p.name)}</option>`);
    else opts.push(`<option value="" disabled>📄 ${esc(p.name)} (cần dò Page ID)</option>`);
  }
  sel.innerHTML = opts.join('');
  if (cur && [...sel.options].some((o) => o.value === cur && !o.disabled)) sel.value = cur;
}

function actorInfoFrom(sel) {
  const actorId = sel.value || '';
  const opt = sel.selectedOptions[0];
  const actorName = actorId ? (opt?.dataset.name || opt?.textContent || 'Page') : (S.fbSession?.name || 'Cá nhân');
  return { actorId, actorName };
}

const groupSelections = new WeakMap();
function groupSelection(box, sync = true) {
  const owner = S.fbSession?.id || '';
  let state = groupSelections.get(box);
  if (!state || state.owner !== owner) {
    state = { owner, ids: new Set() };
    groupSelections.set(box, state);
  } else if (sync) {
    for (const input of $$('input[type="checkbox"]', box)) {
      if (input.checked) state.ids.add(input.value); else state.ids.delete(input.value);
    }
  }
  const available = new Set(S.groups.map((group) => group.id));
  for (const id of state.ids) if (!available.has(id)) state.ids.delete(id);
  return state.ids;
}

function renderGroupSetOptions(panel) {
  const select = $('[data-group-set]', panel);
  const previous = select.value;
  const owner = S.fbSession?.id || '';
  const sameOwner = panel.dataset.owner === owner;
  panel.dataset.owner = owner;
  select.innerHTML = '<option value="">Chọn tập nhóm đã lưu…</option>' + S.groupSets.map((entry) =>
    `<option value="${esc(entry.id)}">${esc(entry.name)} (${entry.groupIds.filter((id) => S.groups.some((group) => group.id === id)).length}/${entry.groupIds.length} nhóm)</option>`).join('');
  if (sameOwner && S.groupSets.some((entry) => entry.id === previous)) select.value = previous;
  if (!sameOwner) $('[data-set-name]', panel).value = '';
}

function ensureGroupSetControls(box) {
  let panel = box.previousElementSibling;
  if (panel?.dataset.groupSetFor === box.id) return panel;
  panel = document.createElement('div');
  panel.className = 'group-set-controls';
  panel.dataset.groupSetFor = box.id;
  panel.innerHTML = `<div class="group-set-row">
    <select data-group-set aria-label="Tập nhóm đã lưu"></select>
    <button type="button" class="sm" data-set-apply>Dùng tập</button>
    <button type="button" class="sm" data-set-add>Thêm tập vào lựa chọn</button>
  </div><div class="group-set-row">
    <input data-set-name maxlength="80" placeholder="Tên tập, ví dụ: Tập nhóm 1" aria-label="Tên tập nhóm">
    <button type="button" class="sm" data-set-new>Lưu tập mới</button>
    <button type="button" class="sm" data-set-update>Cập nhật tập</button>
    <button type="button" class="sm danger" data-set-delete>Xoá tập</button>
  </div><small data-group-selection-count role="status"></small>`;
  box.before(panel);
  $('[data-group-set]', panel).addEventListener('change', () => {
    const entry = S.groupSets.find((item) => item.id === $('[data-group-set]', panel).value);
    $('[data-set-name]', panel).value = entry?.name || '';
  });
  panel.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button) return;
    busy(button, async () => {
      const id = $('[data-group-set]', panel).value;
      const entry = S.groupSets.find((item) => item.id === id);
      if (button.hasAttribute('data-set-apply') || button.hasAttribute('data-set-add')) {
        if (!entry) throw new Error('Hãy chọn một tập nhóm đã lưu');
        const selected = groupSelection(box);
        if (button.hasAttribute('data-set-apply')) selected.clear();
        const available = new Set(S.groups.map((group) => group.id));
        for (const groupId of entry.groupIds) if (available.has(groupId)) selected.add(groupId);
        renderGroupChecklist(box, box.dataset.filter || '', false);
        const missing = entry.groupIds.filter((groupId) => !available.has(groupId)).length;
        toast(`Đã chọn ${selected.size} nhóm${missing ? ` · bỏ qua ${missing} nhóm không còn trong danh sách` : ''}`, 'ok');
        return;
      }
      if (!button.hasAttribute('data-set-new') && !entry) throw new Error('Hãy chọn tập nhóm cần cập nhật hoặc xoá');
      const ownerUid = S.fbSession?.id || '';
      if (button.hasAttribute('data-set-delete')) {
        await send('deleteGroupSet', { id, ownerUid });
        $('[data-set-name]', panel).value = '';
      } else {
        const saved = await send('saveGroupSet', { id: button.hasAttribute('data-set-new') ? '' : id,
          ownerUid, name: $('[data-set-name]', panel).value, groupIds: [...groupSelection(box)] });
        await loadState();
        refreshGroupChecklists();
        $('[data-group-set]', panel).value = saved.id;
        $('[data-set-name]', panel).value = saved.name;
        toast(`Đã lưu "${saved.name}" gồm ${saved.groupIds.length} nhóm`, 'ok');
        return;
      }
      await loadState();
      refreshGroupChecklists();
      toast('Đã xoá tập nhóm; danh sách nhóm vẫn được giữ lại', 'ok');
    });
  });
  box.addEventListener('change', () => updateGroupSelectionCount(box, panel));
  return panel;
}

function updateGroupSelectionCount(box, panel = box.previousElementSibling) {
  const selected = groupSelection(box);
  $('[data-group-selection-count]', panel).textContent = `Đã chọn ${selected.size}/${S.groups.length} nhóm · lựa chọn được giữ khi lọc tên nhóm`;
}

function renderGroupChecklist(box, filter = '', sync = true) {
  const checked = groupSelection(box, sync);
  box.dataset.filter = filter;
  const f = filter.trim().toLowerCase();
  const list = S.groups.filter((g) => !f || g.name.toLowerCase().includes(f) || g.id.toLowerCase().includes(f));
  box.innerHTML = list.length
    ? list.map((g) => `<label><input type="checkbox" value="${esc(g.id)}" ${checked.has(g.id) ? 'checked' : ''}> ${g.avatar ? avtTag(g.avatar, g.name, 'avt xs') : ''} <span>${esc(g.name)}</span></label>`).join('')
    : empty(f ? 'Không có nhóm khớp bộ lọc' : 'Chưa có nhóm. Thêm hoặc quét ở mục "Page, Nhóm & Bài".');
  const panel = ensureGroupSetControls(box);
  renderGroupSetOptions(panel);
  updateGroupSelectionCount(box, panel);
}

function refreshGroupChecklists() {
  for (const id of ['cpGroups', 'cpShareGroups', 'shGroups']) {
    const box = $('#' + id);
    renderGroupChecklist(box, box.dataset.filter || '');
  }
}
function selectVisibleGroups(box, checked) {
  if (!checked) groupSelection(box).clear();
  $$('input[type="checkbox"]', box).forEach((input) => { input.checked = checked; });
  updateGroupSelectionCount(box);
}
const checkedGroups = (box) => {
  const ids = groupSelection(box);
  return S.groups.filter((group) => ids.has(group.id));
};

/* ================= Hộp thoại chọn nhanh ================= */
let pickCallback = null;
function openPicker(items, titleText, onPick) {
  pickCallback = onPick;
  $('#pickDialog h3').textContent = titleText;
  $('#pickList').innerHTML = items.length
    ? items.map((it, i) => `<div class="item" data-idx="${i}" style="cursor:pointer"><span class="grow"><b>${esc(it.label)}</b>${it.sub ? `<br><small>${esc(it.sub)}</small>` : ''}</span><span>Chọn →</span></div>`).join('')
    : empty('Danh sách trống – hãy đăng bài hoặc thêm ở mục "Page, Nhóm & Bài".');
  $('#pickList').onclick = (e) => {
    const row = e.target.closest('[data-idx]');
    if (!row) return;
    const chosen = items[Number(row.dataset.idx)];
    $('#pickDialog').close();
    pickCallback?.(chosen);
  };
  $('#pickDialog').showModal();
}
$('#pickClose').addEventListener('click', () => $('#pickDialog').close());

function pickSavedPost(onUrl) {
  const items = S.myPosts.map((p) => ({ label: p.title || p.url, sub: `${p.targetName || ''} · ${fmtTime(p.createdAt)}`, url: p.url }));
  openPicker(items, 'Chọn từ Bài viết của tôi', (it) => onUrl(it.url));
}

/* ================= 1. TỔNG QUAN ================= */
const JOB_LABELS = {
  post: '✍️ Đăng FB',
  share: '🔁 Share FB',
  comment: '💬 Comment FB',
  ig_post: '📸 Đăng IG',
  ig_story: '📲 Tin Story IG',
  threads_post: '🧵 Đăng Threads',
};
const STATUS_LABELS = { pending: 'Chờ chạy', running: 'Đang chạy', manual: 'Chờ bấm gửi', done: 'Hoàn tất', failed: 'Lỗi', stopped: 'Đã dừng' };

const jobRow = (j) => `<div class="item"><span class="grow">${JOB_LABELS[j.type] || j.type} → <b>${esc(j.targetName)}</b> <small>(${esc(j.actorName || 'Cá nhân')})</small></span><span class="badge ${j.status}">${STATUS_LABELS[j.status] || j.status}</span><time>${fmtTime(j.runAt)}</time></div>`;
const logRow = (l) => `<div class="item ${l.ok ? 'ok' : 'err'}"><span class="grow">${esc(l.msg)}</span><time>${fmtTime(l.t)}</time></div>`;

loaders.overview = async () => {
  await loadState();
  renderAccountSwitcher();
  $('#sessionBanner').classList.toggle('hidden', !!S.fbSession);

  const f = S.fbSession;
  const ig = S.socialSessions.instagram;
  const th = S.socialSessions.threads;

  $('#ovAccountsBar').innerHTML = `
    <div class="platform-acc-card">
      ${avtTag(f?.avatar, f?.name || 'FB', 'avt lg')}
      <div style="flex:1;min-width:0">
        <small>📘 FACEBOOK</small>
        <b style="display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(f ? f.name : 'Chưa đăng nhập')}</b>
        <small>${esc(f ? (f.isPage ? `Page: ${f.actorName}` : `UID: ${f.id}`) : 'Mở facebook.com để kết nối')}</small>
      </div>
      <button class="sm" data-goto="settings">Đổi</button>
    </div>
    <div class="platform-acc-card">
      ${avtTag(ig?.avatar, ig?.username || 'IG', 'avt lg')}
      <div style="flex:1;min-width:0">
        <small>📸 INSTAGRAM</small>
        <b style="display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(ig?.loggedIn ? (ig.fullName || ig.handle) : 'Chưa đăng nhập')}</b>
        <small>${esc(ig?.loggedIn ? (ig.handle || `ID: ${ig.id}`) : 'Mở instagram.com để kết nối')}</small>
      </div>
      <button class="sm" data-goto="instagram">Mở</button>
    </div>
    <div class="platform-acc-card">
      ${avtTag(th?.avatar, th?.username || 'TH', 'avt lg')}
      <div style="flex:1;min-width:0">
        <small>🧵 THREADS</small>
        <b style="display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(th?.loggedIn ? (th.fullName || th.handle) : 'Chưa đăng nhập')}</b>
        <small>${esc(th?.loggedIn ? (th.handle || `ID: ${th.id}`) : 'Mở threads.com để kết nối')}</small>
      </div>
      <button class="sm" data-goto="threads">Mở</button>
    </div>`;

  const jobs = await get('jobs', []);
  const logs = await get('logs', []);
  const pending = jobs.filter((j) => j.status === 'pending' || j.status === 'running');
  const startOfDay = new Date().setHours(0, 0, 0, 0);
  const todayOk = logs.filter((l) => l.t >= startOfDay && l.ok && ['post', 'share', 'comment', 'reply', 'ig_post', 'ig_story', 'threads_post', 'threads_reply'].includes(l.type)).length;
  const fbPaused = await get('autoReplyPaused', false);
  const [fbMasterOn, thMasterOn] = await Promise.all([get('fbAutoReplyEnabled', true), get('threadsAutoReplyEnabled', true)]);
  const fbRules = !fbPaused && fbMasterOn ? (await get('replyRules', [])).filter((r) => r.enabled).length : 0;
  const thRules = !fbPaused && thMasterOn ? (await get('threadsReplyRules', [])).filter((r) => r.enabled).length : 0;

  $('#stats').innerHTML = [
    ['📄', S.pages.length, 'Page của acc FB'],
    ['🏘️', S.groups.length, 'Nhóm của acc FB'],
    ['⏱️', pending.length, 'Việc đang chờ'],
    ['✅', todayOk, 'Thao tác hôm nay'],
    ['🤖', fbRules + thRules, 'Auto-reply (FB + Threads)'],
  ].map(([i, v, l]) => `<div class="stat"><b>${i} ${esc(v)}</b><span>${l}</span></div>`).join('');

  $('#ovJobs').innerHTML = pending.sort((a, b) => a.runAt - b.runAt).slice(0, 8).map(jobRow).join('') || empty('Không có việc nào đang chờ');
  $('#ovLogs').innerHTML = logs.slice(0, 12).map(logRow).join('') || empty('Chưa có hoạt động');
};

$('#ovRecheck').addEventListener('click', async () => {
  const sess = await send('checkFbSession', { resolveName: true });
  await reloadAllUI();
  toast(sess ? `Đã kết nối: ${sess.name}` : 'Vẫn chưa thấy phiên đăng nhập Facebook', sess ? 'ok' : 'err');
});

/* ================= 2. ĐĂNG BÀI FACEBOOK ================= */
loaders.compose = async () => {
  await loadState();
  renderAccountSwitcher();
  renderPageChips($('#cpPages'));
  fillActorSelect($('#cpGroupActor'));
  renderGroupChecklist($('#cpGroups'), $('#cpGroupFilter').value);
  renderGroupChecklist($('#cpShareGroups'), $('#cpShareGroupFilter').value);
  $('#cpMode').value = S.settings.defaultMode || 'manual';
  updatePreview();
};

function updatePreview() {
  const pIds = selectedChips($('#cpPages'));
  const firstPage = S.pages.find((p) => p.id === pIds[0]);
  const displayName = firstPage ? firstPage.name : (S.fbSession?.name || 'Tài khoản của bạn');
  const displayAvt = firstPage ? firstPage.avatar : (S.fbSession?.avatar || '');

  $('#pvName').textContent = displayName;
  const pvImg = $('#pvAvatar');
  pvImg.dataset.fbname = displayName;
  delete pvImg.dataset.fellback;
  pvImg.src = avtSrc(displayAvt, displayName);

  $('#pvText').textContent = spin($('#cpMessage').value);
  const sched = $('#cpSchedule').value;
  $('#pvTime').textContent = sched ? '🕒 ' + new Date(sched).toLocaleString('vi-VN') : 'Vừa xong';
  const link = $('#cpLink').value.trim();
  $('#pvLink').classList.toggle('hidden', !link);
  $('#pvLink').textContent = link;

  const imgs = [...$('#cpImages').files].slice(0, 4);
  const vid = $('#cpVideo').files[0];
  const media = $('#pvMedia');
  media.className = 'fbmedia' + ((imgs.length === 1 || vid) ? ' one' : '');
  media.innerHTML = vid
    ? `<video src="${URL.createObjectURL(vid)}" controls></video>`
    : imgs.map((f) => `<img src="${URL.createObjectURL(f)}">`).join('');
}

['#cpMessage', '#cpLink', '#cpSchedule'].forEach((s) => $(s).addEventListener('input', updatePreview));
['#cpImages', '#cpVideo', '#cpPages', '#cpToProfile'].forEach((s) => $(s).addEventListener('change', updatePreview));
$('#cpGroupFilter').addEventListener('input', (e) => renderGroupChecklist($('#cpGroups'), e.target.value));
$('#cpGrpAll').addEventListener('click', () => selectVisibleGroups($('#cpGroups'), true));
$('#cpGrpNone').addEventListener('click', () => selectVisibleGroups($('#cpGroups'), false));
$('#cpAutoShareGroups').addEventListener('change', (e) => $('#cpShareGroupsBox').classList.toggle('hidden', !e.target.checked));
$('#cpShareGroupFilter').addEventListener('input', (e) => renderGroupChecklist($('#cpShareGroups'), e.target.value));
$('#cpFirstCommentEnabled').addEventListener('change', (e) => $('#cpFirstCommentBox').classList.toggle('hidden', !e.target.checked));

$('#cpSubmit').addEventListener('click', (e) => busy(e.currentTarget, async () => {
  const toProfile = $('#cpToProfile').checked;
  const pageIds = selectedChips($('#cpPages'));
  const groups = checkedGroups($('#cpGroups'));
  const msg = $('#cpMessage').value.trim();
  const link = $('#cpLink').value.trim();
  const imgFiles = [...$('#cpImages').files];
  if (imgFiles.length > 20) throw new Error('Chọn tối đa 20 ảnh cho bài viết');
  const vidFile = $('#cpVideo').files[0] || null;
  const autoSubmit = $('#cpMode').value === 'auto';
  const startAt = $('#cpSchedule').value ? new Date($('#cpSchedule').value).getTime() : 0;
  const firstCommentEnabled = $('#cpFirstCommentEnabled').checked;
  const firstComment = firstCommentEnabled ? $('#cpFirstComment').value.trim() : '';
  const autoLike = $('#cpAutoLike').checked;
  if (firstCommentEnabled && !firstComment) throw new Error('Hãy nhập nội dung bình luận đầu tiên');
  if ((firstCommentEnabled || autoLike) && !autoSubmit) throw new Error('Chọn chế độ Tự động bấm Đăng để dùng tự bình luận hoặc tự thích bài');
  const afterShareGroups = $('#cpAutoShareGroups').checked ? checkedGroups($('#cpShareGroups')) : [];

  if (!toProfile && !pageIds.length && !groups.length) throw new Error('Hãy chọn ít nhất 1 nơi đăng (Trang cá nhân, Page hoặc Nhóm)');
  if (!msg && !link && !imgFiles.length && !vidFile) throw new Error('Nội dung bài viết đang trống');
  if ($('#cpAutoShareGroups').checked && !afterShareGroups.length) throw new Error('Chưa chọn nhóm nhận share sau khi đăng');

  const mediaFiles = vidFile ? [vidFile] : imgFiles;
  const mediaDataUrls = [];
  for (const f of mediaFiles) mediaDataUrls.push(await fileToDataUrl(f));

  const grpActor = actorInfoFrom($('#cpGroupActor'));
  const jobs = [];
  let attachedShareOnce = false;

  if (toProfile) {
    jobs.push({
      type: 'post', targetType: 'profile', targetUrl: 'https://www.facebook.com/me',
      targetName: 'Trang cá nhân', actorId: '', actorName: S.fbSession?.name || 'Cá nhân',
      text: msg, link, autoSubmit, firstComment, autoLike,
      shareGroups: !attachedShareOnce && afterShareGroups.length ? afterShareGroups : undefined,
      shareActorId: grpActor.actorId, shareActorName: grpActor.actorName,
    });
    attachedShareOnce = true;
  }

  for (const id of pageIds) {
    const p = S.pages.find((x) => x.id === id);
    if (!p) continue;
    jobs.push({
      type: 'post', targetType: 'page', targetUrl: p.url,
      targetName: `Page: ${p.name}`, actorId: p.fbId || '', actorName: p.name,
      text: msg, link, autoSubmit, firstComment, autoLike,
      shareGroups: !attachedShareOnce && afterShareGroups.length ? afterShareGroups : undefined,
      shareActorId: grpActor.actorId, shareActorName: grpActor.actorName,
    });
    attachedShareOnce = true;
  }

  for (const g of groups) {
    jobs.push({
      type: 'post', targetType: 'group', targetUrl: g.url,
      targetName: `Nhóm: ${g.name}`, actorId: grpActor.actorId, actorName: grpActor.actorName,
      text: msg, link, autoSubmit, firstComment, autoLike,
    });
  }

  const created = await send('enqueueJobs', { jobs, mediaDataUrls, spread: true, startAt });
  resultItem($('#cpResult'), true, `Đã xếp <b>${created.length}</b> lượt đăng vào hàng đợi (${autoSubmit ? 'tự bấm Đăng' : 'chế độ soạn sẵn'}) · <a data-goto="queue">theo dõi</a>`);
  toast(`Đã đưa ${created.length} việc vào hàng đợi`, 'ok');
}));

/* ================= 3. SHARE BÀI FACEBOOK ================= */
loaders.share = async () => {
  await loadState();
  renderAccountSwitcher();
  renderPageChips($('#shPages'));
  fillActorSelect($('#shGroupActor'));
  renderGroupChecklist($('#shGroups'), $('#shGroupFilter').value);
  $('#shMode').value = S.settings.defaultMode || 'manual';
};

$('#shGroupFilter').addEventListener('input', (e) => renderGroupChecklist($('#shGroups'), e.target.value));
$('#shAll').addEventListener('click', () => selectVisibleGroups($('#shGroups'), true));
$('#shNone').addEventListener('click', () => selectVisibleGroups($('#shGroups'), false));
$('#shPickPost').addEventListener('click', () => pickSavedPost((u) => { $('#shLink').value = u; }));

$('#shSubmit').addEventListener('click', (e) => busy(e.currentTarget, async () => {
  const link = $('#shLink').value.trim();
  const msg = $('#shMessage').value.trim();
  if (!/^https?:\/\//i.test(link)) throw new Error('Hãy nhập link bài viết hợp lệ (bắt đầu bằng https://)');

  const toProfile = $('#shToProfile').checked;
  const pageIds = selectedChips($('#shPages'));
  const groups = checkedGroups($('#shGroups'));
  if (!toProfile && !pageIds.length && !groups.length) throw new Error('Hãy chọn ít nhất 1 đích Share (Cá nhân, Page hoặc Nhóm)');

  const autoSubmit = $('#shMode').value === 'auto';
  const startAt = $('#shStart').value ? new Date($('#shStart').value).getTime() : 0;
  const grpActor = actorInfoFrom($('#shGroupActor'));
  const jobs = [];

  if (toProfile) {
    jobs.push({
      type: 'share', targetType: 'profile', targetUrl: 'https://www.facebook.com/me',
      targetName: 'Trang cá nhân', actorId: '', actorName: S.fbSession?.name || 'Cá nhân',
      text: msg, link, autoSubmit,
    });
  }
  for (const id of pageIds) {
    const p = S.pages.find((x) => x.id === id);
    if (!p) continue;
    jobs.push({
      type: 'share', targetType: 'page', targetUrl: p.url,
      targetName: `Page: ${p.name}`, actorId: p.fbId || '', actorName: p.name,
      text: msg, link, autoSubmit,
    });
  }
  for (const g of groups) {
    jobs.push({
      type: 'share', targetType: 'group', targetUrl: g.url,
      targetName: `Nhóm: ${g.name}`, actorId: grpActor.actorId, actorName: grpActor.actorName,
      text: msg, link, autoSubmit,
    });
  }

  const created = await send('enqueueJobs', { jobs, spread: true, startAt });
  resultItem($('#shResult'), true, `Đã xếp <b>${created.length}</b> lượt share vào hàng đợi · <a data-goto="queue">xem tiến độ</a>`);
  toast(`Đã xếp ${created.length} lượt share`, 'ok');
}));

/* ================= Bộ tạo Đa Từ Khoá – Đa Câu Trả Lời – Đính Kèm Ảnh dùng chung (FB & Threads) ================= */
async function compressReplyImage(file, maxSide = 1280) {
  const raw = await fileToDataUrl(file);
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const sc = Math.min(1, maxSide / Math.max(img.width, img.height));
      if (sc === 1 && raw.length < 350000) return resolve(raw);
      const cv = document.createElement('canvas');
      cv.width = Math.round(img.width * sc);
      cv.height = Math.round(img.height * sc);
      cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
      resolve(cv.toDataURL('image/jpeg', 0.86));
    };
    img.onerror = () => resolve(raw);
    img.src = raw;
  });
}

function normalizeRulePairs(rule) {
  if (Array.isArray(rule.pairs) && rule.pairs.length) {
    return rule.pairs.map((p) => ({
      id: p.id || uid(),
      keywords: Array.isArray(p.keywords) ? p.keywords : [],
      replies: Array.isArray(p.replies) ? p.replies : (p.reply ? [p.reply] : []),
      imageIds: Array.isArray(p.imageIds) ? p.imageIds : (p.imageId ? [p.imageId] : []),
    }));
  }
  return [{
    id: uid(),
    keywords: Array.isArray(rule.keywords) ? rule.keywords : [],
    replies: Array.isArray(rule.replies) ? rule.replies : (rule.reply ? [rule.reply] : []),
    imageIds: Array.isArray(rule.imageIds) ? rule.imageIds : (rule.imageId ? [rule.imageId] : []),
  }];
}

async function gcReplyMedia() {
  const fbRules = await get('replyRules', []);
  const thRules = await get('threadsReplyRules', []);
  const used = new Set();
  for (const r of [...fbRules, ...thRules]) {
    for (const p of normalizeRulePairs(r)) for (const id of p.imageIds) used.add(id);
  }
  const store = await get('replyMediaStore', {});
  let changed = false;
  for (const k of Object.keys(store)) {
    if (!used.has(k)) { delete store[k]; changed = true; }
  }
  if (changed) await set('replyMediaStore', store);
}

function renderRulePairsSummary(rule, mediaStore) {
  const pairs = normalizeRulePairs(rule);
  return `<div class="rule-pairs-preview">${pairs.map((p) => {
    const images = p.imageIds.map((id) => mediaStore[id]).filter(Boolean);
    const kwText = p.keywords.length ? esc(p.keywords.join(', ')) : '<i>mọi bình luận còn lại</i>';
    const countLabel = p.replies.length > 1 ? `<b>(${p.replies.length} câu ngẫu nhiên)</b> ` : '';
    const sample = p.replies[0] ? esc(p.replies[0].slice(0, 68)) + (p.replies[0].length > 68 ? '…' : '') : '<i>(chỉ gửi ảnh)</i>';
    return `<div class="rule-pair-line">
      ${images.map((src) => `<img src="${esc(src)}" alt="" title="Trả lời kèm ${images.length} ảnh">`).join('')}
      <span style="min-width:0;overflow:hidden;text-overflow:ellipsis">🔑 ${kwText} → ${countLabel}${sample}</span>
    </div>`;
  }).join('')}</div>`;
}

function createPairBuilder(boxEl, addBtnEl, platformHint = 'fb') {
  const blankPair = () => ({ id: uid(), keywordsText: '', repliesText: '', images: [] });
  let items = [blankPair()];
  let pendingImages = 0;

  function render() {
    const ph = platformHint === 'threads'
      ? '{Cảm ơn|Chào} {name}, mình gửi chi tiết qua tin nhắn rồi nha!\nDạ {name} xem bảng thông tin ở ảnh đính kèm nhé!'
      : '{Chào|Xin chào} {name}, shop gửi bạn chi tiết ở ảnh bên dưới nhé!\nDạ {name} kiểm tra inbox giúp shop nha!';
    boxEl.innerHTML = items.map((it, idx) => `
      <div class="pair-card" data-pidx="${idx}">
        <div class="pair-head">
          <span class="pair-badge">Nhóm từ khoá #${idx + 1}</span>
          ${items.length > 1 ? `<button type="button" class="sm danger" data-rm-pair>✕ Xoá nhóm</button>` : ''}
        </div>
        <label>Các từ khoá (cách nhau bởi dấu phẩy; để trống = khớp mọi bình luận còn lại)</label>
        <input class="pair-kw" value="${esc(it.keywordsText)}" placeholder="Ví dụ: giá, bao nhiêu, bn, bảng giá" />
        <label>Danh sách câu trả lời khác nhau (mỗi dòng là 1 câu – tự bốc ngẫu nhiên)</label>
        <textarea class="pair-rep" rows="3" placeholder="${esc(ph)}">${esc(it.repliesText)}</textarea>
        <div class="pair-media-row">
          <label class="pair-img-btn">🖼️ Thêm ảnh trả lời<input type="file" accept="image/*" multiple hidden data-pair-file /></label>
          <small>${it.images.length}/20 ảnh · Có thể chọn nhiều ảnh cùng lúc</small>
          <div class="thumbs">${it.images.map((img, i) => `<span class="media-thumb"><img src="${esc(img.data)}" alt="Ảnh ${i + 1}"><button type="button" class="media-remove danger" data-clear-img="${i}" aria-label="Xoá ảnh ${i + 1}">✕</button></span>`).join('')}</div>
          ${it.images.length ? '<button type="button" class="sm danger" data-clear-images>Xoá tất cả ảnh</button>' : ''}
        </div>
      </div>`).join('');
  }

  boxEl.addEventListener('input', (e) => {
    const card = e.target.closest('[data-pidx]');
    if (!card) return;
    const it = items[Number(card.dataset.pidx)];
    if (!it) return;
    if (e.target.classList.contains('pair-kw')) it.keywordsText = e.target.value;
    if (e.target.classList.contains('pair-rep')) it.repliesText = e.target.value;
  });

  boxEl.addEventListener('change', async (e) => {
    if (!e.target.matches('[data-pair-file]')) return;
    const files = [...(e.target.files || [])];
    if (!files.length) return;
    if (pendingImages) { e.target.value = ''; return toast('Vui lòng chờ xử lý xong ảnh trước khi thêm tiếp', 'err'); }
    const card = e.target.closest('[data-pidx]');
    const it = items[Number(card.dataset.pidx)];
    if (!it) return;
    if (it.images.length + files.length > 20) {
      e.target.value = '';
      return toast('Mỗi nhóm trả lời được chọn tối đa 20 ảnh', 'err');
    }
    pendingImages++;
    try {
      const images = await Promise.all(files.map(async (file) => ({ id: '', data: await compressReplyImage(file) })));
      if (items.includes(it)) it.images = [...it.images, ...images].slice(0, 20);
      render();
    } catch (error) { toast(error.message, 'err'); }
    finally { pendingImages--; }

  });

  boxEl.addEventListener('click', (e) => {
    const card = e.target.closest('[data-pidx]');
    if (!card) return;
    const idx = Number(card.dataset.pidx);
    if (e.target.closest('[data-rm-pair]') && items.length > 1) {
      items.splice(idx, 1);
      render();
    } else if (e.target.closest('[data-clear-images]')) {
      items[idx].images = [];
      render();
    } else if (e.target.closest('[data-clear-img]')) {
      items[idx].images.splice(Number(e.target.closest('[data-clear-img]').dataset.clearImg), 1);
      render();
    }
  });

  addBtnEl.addEventListener('click', () => {
    items.push(blankPair());
    render();
  });

  async function collectAndPersistPairs() {
    if (pendingImages) throw new Error('Ảnh đang được xử lý, vui lòng chờ rồi lưu lại');
    const store = await get('replyMediaStore', {});
    let storeChanged = false;
    const out = [];
    for (const it of items) {
      const keywords = it.keywordsText.split(',').map((s) => s.trim()).filter(Boolean);
      const replies = it.repliesText.split('\n').map((s) => s.trim()).filter(Boolean);
      if (!replies.length && !it.images.length) continue;
      const imageIds = it.images.map((img) => {
        const id = img.id && store[img.id] === img.data ? img.id : ('rm_' + uid());
        if (store[id] !== img.data) { store[id] = img.data; storeChanged = true; }
        return id;
      });
      out.push({ id: it.id || uid(), keywords, replies, imageIds });
    }
    if (storeChanged) await set('replyMediaStore', store);
    return out;
  }

  async function loadFromRule(rule) {
    const store = await get('replyMediaStore', {});
    const normPairs = normalizeRulePairs(rule);
    items = normPairs.map((p) => ({
      id: p.id || uid(),
      keywordsText: (p.keywords || []).join(', '),
      repliesText: (p.replies || []).join('\n'),
      images: p.imageIds.filter((id) => store[id]).map((id) => ({ id, data: store[id] })),
    }));
    if (!items.length) items = [blankPair()];
    render();
  }

  function reset() {
    items = [blankPair()];
    render();
  }

  render();
  return { collectAndPersistPairs, loadFromRule, reset };
}

const fbPairBuilder = createPairBuilder($('#arPairsBox'), $('#arAddPair'), 'fb');
const thPairBuilder = createPairBuilder($('#thPairsBox'), $('#thAddPair'), 'threads');
let editingFbRuleId = null;
let editingThRuleId = null;

/* ================= 4. COMMENT & AUTO-REPLY FACEBOOK ================= */
loaders.comment = async () => {
  await loadState();
  renderAccountSwitcher();
  fillActorSelect($('#cmActor'));
  fillActorSelect($('#arActor'));
  renderRules();
};

$('#cmPickPost').addEventListener('click', () => pickSavedPost((u) => { $('#cmUrl').value = u; }));

$('#cmSubmit').addEventListener('click', (e) => busy(e.currentTarget, async () => {
  const url = $('#cmUrl').value.trim();
  const msg = $('#cmMessage').value.trim();
  const imgFiles = [...$('#cmImage').files];
  if (imgFiles.length > 20) throw new Error('Chọn tối đa 20 ảnh cho bình luận');
  if (!/^https?:\/\//i.test(url)) throw new Error('Nhập link bài viết hợp lệ');
  if (!msg && !imgFiles.length) throw new Error('Nhập nội dung hoặc chọn ảnh comment');

  const actor = actorInfoFrom($('#cmActor'));
  const autoSubmit = $('#cmMode').value === 'auto';
  const startAt = $('#cmTime').value ? new Date($('#cmTime').value).getTime() : 0;
  const mediaDataUrls = await Promise.all(imgFiles.map(fileToDataUrl));

  await send('enqueueJobs', {
    spread: false,
    mediaDataUrls,
    jobs: [{
      type: 'comment',
      targetType: 'post',
      targetUrl: url,
      targetName: url.replace('https://www.facebook.com/', '').slice(0, 48),
      actorId: actor.actorId,
      actorName: actor.actorName,
      text: msg,
      autoSubmit,
      runAt: startAt > Date.now() ? startAt : Date.now() + 1500,
    }],
  });
  $('#cmMessage').value = '';
  $('#cmImage').value = '';
  $('#cmImage').dispatchEvent(new Event('change', { bubbles: true }));
  resultItem($('#cmResult'), true, startAt > Date.now() ? `Đã hẹn comment lúc ${fmtTime(startAt)}` : 'Đã đưa comment vào hàng đợi chạy ngay');
  toast('Đã lên lịch comment', 'ok');
}));

$('#arWatchMode').addEventListener('change', () => {
  const isFeed = $('#arWatchMode').value === 'feed';
  $('#arMaxBox').classList.toggle('hidden', !isFeed);
  $('#arUrlLabel').textContent = isFeed ? 'Link Page hoặc Trang cá nhân cần quét' : 'Link bài viết cần theo dõi';
  $('#arUrl').placeholder = isFeed ? 'https://www.facebook.com/me hoặc link Page' : 'https://www.facebook.com/…/posts/…';
});

$('#arPick').addEventListener('click', () => {
  if ($('#arWatchMode').value === 'feed') {
    const items = [
      { label: '👤 Trang cá nhân của tôi', sub: 'https://www.facebook.com/me', url: 'https://www.facebook.com/me' },
      ...S.pages.map((p) => ({ label: `📄 ${p.name}`, sub: p.url, url: p.url })),
    ];
    openPicker(items, 'Chọn Page / Trang cá nhân', (it) => { $('#arUrl').value = it.url; });
  } else {
    pickSavedPost((u) => { $('#arUrl').value = u; });
  }
});

function setFbEditState(ruleId) {
  editingFbRuleId = ruleId;
  $('#arAdd').textContent = ruleId ? '💾 Cập nhật bộ quy tắc' : '💾 Lưu bộ quy tắc';
  $('#arCancelEdit').classList.toggle('hidden', !ruleId);
}
$('#arCancelEdit').addEventListener('click', () => {
  setFbEditState(null);
  fbPairBuilder.reset();
});

async function renderFbAutoMasterState() {
  const [masterOn, paused, allRules, settings] = await Promise.all([
    get('fbAutoReplyEnabled', true),
    get('autoReplyPaused', false),
    get('replyRules', []),
    getSettings(),
  ]);
  const curUid = S.fbSession?.id || '';
  const activeCount = allRules.filter((r) => r.enabled && (!curUid || !r.ownerUid || r.ownerUid === curUid)).length;
  const isRunning = !!masterOn && !paused;
  const bar = $('#fbAutoMasterBar');
  const toggle = $('#fbAutoMasterToggle');
  if (!bar || !toggle) return;
  toggle.checked = isRunning;
  bar.classList.toggle('on', isRunning && activeCount > 0);
  $('#fbAutoMasterTitle').textContent = isRunning
    ? (activeCount > 0 ? '🟢 Auto-Reply Facebook: ĐANG BẬT' : '🟡 Auto-Reply Facebook: ĐANG BẬT (chưa có quy tắc bật)')
    : '⚪ Auto-Reply Facebook: ĐANG TẮT';
  $('#fbAutoStatusText').textContent = isRunning
    ? (activeCount > 0
      ? `Tự động quét bình luận mỗi ${Math.max(2, settings.replyPollMinutes || 15)} phút · ${activeCount} bộ quy tắc đang hoạt động`
      : 'Hãy thêm hoặc gạt bật ít nhất 1 bộ quy tắc bên dưới để bắt đầu quét')
    : (paused ? 'Đã tạm dừng (bấm gạt công tắc bên phải để bật lại quét tự động)' : 'Đang tắt quét tự động định kỳ');
}

$('#fbAutoMasterToggle')?.addEventListener('change', async (e) => {
  const enabled = e.target.checked;
  await send('setAutoReplyEnabled', { platform: 'facebook', enabled });
  await renderFbAutoMasterState();
  await renderExecutionProgress();
  toast(enabled ? 'Đã BẬT Auto-Reply Facebook' : 'Đã TẮT Auto-Reply Facebook', 'ok');
});

async function renderRules() {
  const curUid = S.fbSession?.id || '';
  const [allRules, mediaStore] = await Promise.all([get('replyRules', []), get('replyMediaStore', {})]);
  const rules = allRules.filter((r) => !curUid || !r.ownerUid || r.ownerUid === curUid);
  $('#arList').innerHTML = rules.map((r) => `
    <div class="item" data-id="${esc(r.id)}" style="align-items:flex-start">
      <label class="switch" style="margin-top:3px"><input type="checkbox" ${r.enabled ? 'checked' : ''} data-toggle><span></span></label>
      <div class="grow">
        <b>${esc(r.actorName || 'Cá nhân')}</b> · ${r.watchMode === 'feed' ? `${r.maxPosts || 3} bài mới` : '1 bài'} trên <a href="${esc(r.watchUrl)}" target="_blank">${esc(r.watchName)}</a>
        ${renderRulePairsSummary(r, mediaStore)}
      </div>
      <button class="sm" data-edit title="Sửa các từ khoá & ảnh">✏️ Sửa</button>
      <button class="sm danger" data-del title="Xoá">✕</button>
    </div>`).join('') || empty('Chưa có bộ quy tắc tự động trả lời');
  await renderFbAutoMasterState();
}

$('#arAdd').addEventListener('click', (e) => busy(e.currentTarget, async () => {
  const watchUrl = $('#arUrl').value.trim();
  if (!/^https?:\/\//i.test(watchUrl)) throw new Error('Nhập link bài viết hoặc Page hợp lệ cần theo dõi');
  const pairs = await fbPairBuilder.collectAndPersistPairs();
  if (!pairs.length) throw new Error('Hãy nhập ít nhất 1 câu trả lời hoặc chọn ảnh đính kèm');

  const actor = actorInfoFrom($('#arActor'));
  const watchMode = $('#arWatchMode').value;
  const maxPosts = Math.max(1, Math.min(10, Number($('#arMaxPosts').value) || 3));
  const matchedPage = S.pages.find((p) => p.url === watchUrl);
  const matchedPost = S.myPosts.find((p) => p.url === watchUrl);
  const watchName = matchedPage?.name || matchedPost?.title || watchUrl.replace('https://www.facebook.com/', '').slice(0, 42) || 'Facebook';

  const rules = await get('replyRules', []);
  if (editingFbRuleId) {
    const idx = rules.findIndex((r) => r.id === editingFbRuleId);
    if (idx >= 0) {
      rules[idx] = { ...rules[idx], actorId: actor.actorId, actorName: actor.actorName, watchMode, watchUrl, watchName, maxPosts, pairs };
    }
  } else {
    rules.push({
      id: uid(), ownerUid: S.fbSession?.id || '', enabled: true,
      actorId: actor.actorId, actorName: actor.actorName,
      watchMode, watchUrl, watchName, maxPosts, pairs,
    });
  }
  await set('replyRules', rules);
  await gcReplyMedia();
  await send('setAutoReplyEnabled', { platform: 'facebook', enabled: true });
  setFbEditState(null);
  fbPairBuilder.reset();
  renderRules();
  toast(`Đã lưu & bật bộ quy tắc (${pairs.length} nhóm từ khoá)`, 'ok');
}));

$('#arList').addEventListener('click', async (e) => {
  const row = e.target.closest('[data-id]');
  if (!row) return;
  let rules = await get('replyRules', []);
  const rule = rules.find((x) => x.id === row.dataset.id);
  if (!rule) return;

  if (e.target.closest('[data-edit]')) {
    $('#arActor').value = rule.actorId || '';
    $('#arWatchMode').value = rule.watchMode || 'post';
    $('#arWatchMode').dispatchEvent(new Event('change'));
    $('#arMaxPosts').value = rule.maxPosts || 3;
    $('#arUrl').value = rule.watchUrl || '';
    await fbPairBuilder.loadFromRule(rule);
    setFbEditState(rule.id);
    $('#arPairsBox').scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }
  if (e.target.closest('[data-del]')) {
    rules = rules.filter((r) => r.id !== row.dataset.id);
    if (editingFbRuleId === row.dataset.id) { setFbEditState(null); fbPairBuilder.reset(); }
  } else if (e.target.matches('[data-toggle]')) {
    rule.enabled = e.target.checked;
  } else return;

  await set('replyRules', rules);
  await gcReplyMedia();
  await send('setupReplyAlarm');
  renderRules();
});

$('#arRun').addEventListener('click', (e) => busy(e.currentTarget, async () => {
  resultItem($('#arScanResult'), true, '⏳ Đang mở Facebook quét bình luận theo từ khoá…');
  const res = await send('runAutoReplyNow');
  resultItem($('#arScanResult'), true, `✅ Quét hoàn tất – đã trả lời <b>${res?.totalReplied || 0}</b> bình luận FB mới`);
  toast(`Đã quét xong – trả lời ${res?.totalReplied || 0} bình luận FB mới`, 'ok');
}));

/* ================= 5. INSTAGRAM (ĐĂNG BÀI & ĐĂNG TIN STORY) ================= */
function renderIgAccountCard() {
  const ig = S.socialSessions.instagram;
  const box = $('#igAccountCard');
  if (ig?.loggedIn) {
    box.innerHTML = `
      ${avtTag(ig.avatar, ig.username || 'IG', 'avt lg')}
      <div style="flex:1;min-width:0">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
          <b style="font-size:16px">${esc(ig.fullName || ig.handle)}</b>
          <span class="badge done">🟢 Đã kết nối</span>
        </div>
        <small>${esc(ig.handle)} · UID: <code>${esc(ig.id)}</code></small>
      </div>
      <a href="${esc(ig.profileUrl || 'https://www.instagram.com/')}" target="_blank"><button type="button" class="sm">🌐 Trang cá nhân</button></a>
      <button type="button" class="sm primary" data-goto="settings">⇄ Đổi acc (${S.savedIgAccounts.length || 1})</button>`;
  } else {
    box.innerHTML = `
      ${avtTag('', 'IG', 'avt lg')}
      <div style="flex:1;min-width:0">
        <b style="font-size:16px">Chưa đăng nhập Instagram</b>
        <small>Mở <code>instagram.com</code> và đăng nhập. Tài khoản sẽ được nhận diện tự động.</small>
      </div>
      <a href="https://www.instagram.com/" target="_blank"><button type="button" class="sm primary">🌐 Đăng nhập Instagram</button></a>`;
  }
}

loaders.instagram = async () => {
  await loadState();
  renderAccountSwitcher();
  renderIgAccountCard();
  $('#igMode').value = S.settings.defaultMode || 'manual';
  $('#stIgMode').value = 'auto';
  updateStoryPreview();
};


$('#igAlsoStory').addEventListener('change', (e) => {
  $('#igAlsoStoryBox').classList.toggle('hidden', !e.target.checked);
});

$('#igPostSubmit').addEventListener('click', (e) => busy(e.currentTarget, async () => {
  const files = [...$('#igFiles').files].slice(0, 10);
  if (!files.length) throw new Error('Hãy chọn ít nhất 1 ảnh hoặc video cho bài đăng Instagram');
  const caption = $('#igCaption').value.trim();
  const autoSubmit = $('#igMode').value === 'auto';
  const startAt = $('#igSchedule').value ? new Date($('#igSchedule').value).getTime() : 0;
  const alsoShareStory = $('#igAlsoStory').checked;
  const storyCaption = $('#igAlsoStoryText').value.trim();

  const mediaDataUrls = [];
  for (const f of files) mediaDataUrls.push(await fileToDataUrl(f));

  await send('enqueueJobs', {
    spread: false,
    mediaDataUrls,
    jobs: [{
      platform: 'instagram',
      type: 'ig_post',
      targetType: 'ig_feed',
      targetUrl: 'https://www.instagram.com/',
      targetName: 'Instagram Feed',
      actorName: 'Instagram',
      text: caption,
      autoSubmit,
      alsoShareStory,
      storyCaption,
      runAt: startAt > Date.now() ? startAt : Date.now() + 1500,
    }],
  });
  resultItem($('#igPostResult'), true, `Đã xếp bài Instagram vào hàng đợi${alsoShareStory ? ' (kèm tự share lên Tin)' : ''} · <a data-goto="queue">theo dõi</a>`);
  toast('Đã xếp lịch đăng bài Instagram', 'ok');
}));

function updateStoryPreview() {
  const ig = S.socialSessions.instagram;
  const uName = ig?.loggedIn ? (ig.username || 'instagram') : 'your_story';
  $('#stIgUserHead').innerHTML = `${avtTag(ig?.avatar, uName, '')}<span>${esc(uName)}</span>`;

  const file = $('#stIgImage').files[0];
  const cap = spin($('#stIgCaption').value.trim());
  const link = $('#stIgLink').value.trim();
  const imgEl = $('#stIgPvImg');
  if (file) {
    imgEl.src = URL.createObjectURL(file);
    imgEl.classList.remove('hidden');
    $('#stIgPvEmpty').classList.add('hidden');
  } else {
    imgEl.classList.add('hidden');
    $('#stIgPvEmpty').classList.remove('hidden');
  }
  $('#stIgPvCap').textContent = cap;
  $('#stIgPvCap').classList.toggle('hidden', !cap);
  $('#stIgPvLink').textContent = '🔗 ' + link.replace(/^https?:\/\/(www\.)?/, '');
  $('#stIgPvLink').classList.toggle('hidden', !link);
}
$('#stIgImage').addEventListener('change', updateStoryPreview);
$('#stIgCaption').addEventListener('input', updateStoryPreview);
$('#stIgLink').addEventListener('input', updateStoryPreview);

$('#igStorySubmit').addEventListener('click', (e) => busy(e.currentTarget, async () => {
  const file = $('#stIgImage').files[0];
  const postUrl = ($('#stIgPostUrl')?.value || '').trim();
  if (!file && !postUrl) {
    throw new Error('Hãy chọn 1 ảnh hoặc dán link bài đăng / Reel Instagram (instagram.com/p/…) để share lên Tin');
  }
  if (!file && postUrl && !/^https?:\/\/(www\.)?instagram\.com\/(p|reel|tv)\//i.test(postUrl)) {
    throw new Error('Link bài đăng Instagram cần có dạng https://www.instagram.com/p/… hoặc /reel/…');
  }
  const caption = $('#stIgCaption').value.trim();
  const link = $('#stIgLink').value.trim();
  const autoSubmit = $('#stIgMode').value === 'auto';
  const startAt = $('#stIgSchedule').value ? new Date($('#stIgSchedule').value).getTime() : 0;

  const mediaDataUrls = file ? [await fileToDataUrl(file)] : [];
  await send('enqueueJobs', {
    spread: false,
    mediaDataUrls,
    jobs: [{
      platform: 'instagram',
      type: 'ig_story',
      targetType: 'ig_story',
      targetUrl: 'https://www.instagram.com/',
      targetName: 'Instagram Tin (Story)',
      actorName: 'Instagram',
      postUrl,
      text: caption,
      link,
      autoSubmit,
      runAt: startAt > Date.now() ? startAt : Date.now() + 1500,
    }],
  });
  resultItem($('#igStoryResult'), true, `Đã xếp lượt đăng Tin (Story) Instagram · <a data-goto="queue">theo dõi</a>`);
  toast('Đã xếp lịch đưa lên Tin Instagram', 'ok');
}));

/* ================= 6. THREADS (ĐĂNG BÀI & AUTO-REPLY TỪ KHOÁ) ================= */
function renderThreadsAccountCard() {
  const th = S.socialSessions.threads;
  const box = $('#thAccountCard');
  if (th?.loggedIn) {
    box.innerHTML = `
      ${avtTag(th.avatar, th.username || 'TH', 'avt lg')}
      <div style="flex:1;min-width:0">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
          <b style="font-size:16px">${esc(th.fullName || th.handle)}</b>
          <span class="badge done">🟢 Đã kết nối</span>
        </div>
        <small>${esc(th.handle)} · UID: <code>${esc(th.id)}</code></small>
      </div>
      <a href="${esc(th.profileUrl || 'https://www.threads.com/')}" target="_blank"><button type="button" class="sm">🌐 Trang Threads</button></a>
      <button type="button" class="sm primary" data-goto="settings">⇄ Đổi acc (${S.savedThreadsAccounts.length || 1})</button>`;
  } else {
    box.innerHTML = `
      ${avtTag('', 'TH', 'avt lg')}
      <div style="flex:1;min-width:0">
        <b style="font-size:16px">Chưa đăng nhập Threads</b>
        <small>Mở <code>threads.com</code> và đăng nhập bằng Instagram. Tài khoản sẽ được nhận diện tự động.</small>
      </div>
      <a href="https://www.threads.com/" target="_blank"><button type="button" class="sm primary">🌐 Đăng nhập Threads</button></a>`;
  }
}

loaders.threads = async () => {
  await loadState();
  renderAccountSwitcher();
  renderThreadsAccountCard();
  $('#thMode').value = S.settings.defaultMode || 'manual';
  renderThreadsRules();
};


$('#thPostSubmit').addEventListener('click', (e) => busy(e.currentTarget, async () => {
  const msg = $('#thMessage').value.trim();
  const link = $('#thLink').value.trim();
  const files = [...$('#thFiles').files];
  if (files.length > 20) throw new Error('Chọn tối đa 20 ảnh/video cho bài Threads');
  if (!msg && !link && !files.length) throw new Error('Hãy nhập nội dung hoặc đính kèm ảnh/link cho bài Threads');

  const autoSubmit = $('#thMode').value === 'auto';
  const startAt = $('#thSchedule').value ? new Date($('#thSchedule').value).getTime() : 0;
  const mediaDataUrls = [];
  for (const f of files) mediaDataUrls.push(await fileToDataUrl(f));

  await send('enqueueJobs', {
    spread: false,
    mediaDataUrls,
    jobs: [{
      platform: 'threads',
      type: 'threads_post',
      targetType: 'threads',
      targetUrl: 'https://www.threads.com/',
      targetName: 'Threads',
      actorName: 'Threads',
      text: msg,
      link,
      autoSubmit,
      runAt: startAt > Date.now() ? startAt : Date.now() + 1500,
    }],
  });
  resultItem($('#thPostResult'), true, `Đã xếp bài Threads vào hàng đợi · <a data-goto="queue">theo dõi</a>`);
  toast('Đã xếp lịch đăng bài Threads', 'ok');
}));

$('#thWatchMode').addEventListener('change', () => {
  const isPost = $('#thWatchMode').value === 'post';
  $('#thMaxBox').classList.toggle('hidden', isPost);
  $('#thUrlBox').classList.toggle('hidden', !isPost);
});

function setThEditState(ruleId) {
  editingThRuleId = ruleId;
  $('#thRuleAdd').textContent = ruleId ? '💾 Cập nhật bộ quy tắc Threads' : '💾 Lưu bộ quy tắc Threads';
  $('#thCancelEdit').classList.toggle('hidden', !ruleId);
}
$('#thCancelEdit').addEventListener('click', () => {
  setThEditState(null);
  thPairBuilder.reset();
});

async function renderThreadsAutoMasterState() {
  const [masterOn, paused, rules, settings] = await Promise.all([
    get('threadsAutoReplyEnabled', true),
    get('autoReplyPaused', false),
    get('threadsReplyRules', []),
    getSettings(),
  ]);
  const activeCount = rules.filter((r) => r.enabled).length;
  const isRunning = !!masterOn && !paused;
  const bar = $('#thAutoMasterBar');
  const toggle = $('#thAutoMasterToggle');
  if (!bar || !toggle) return;
  toggle.checked = isRunning;
  bar.classList.toggle('on', isRunning && activeCount > 0);
  $('#thAutoMasterTitle').textContent = isRunning
    ? (activeCount > 0 ? '🟢 Auto-Reply Threads: ĐANG BẬT' : '🟡 Auto-Reply Threads: ĐANG BẬT (chưa có quy tắc bật)')
    : '⚪ Auto-Reply Threads: ĐANG TẮT';
  $('#thAutoStatusText').textContent = isRunning
    ? (activeCount > 0
      ? `Tự động quét comment mỗi ${Math.max(2, settings.replyPollMinutes || 15)} phút · ${activeCount} bộ quy tắc đang hoạt động`
      : 'Hãy lưu hoặc gạt bật ít nhất 1 bộ quy tắc bên dưới để tự động trả lời')
    : (paused ? 'Đã tạm dừng sau lệnh Dừng tất cả – gạt công tắc bên phải để BẬT lại' : 'Đang tắt quét tự động định kỳ');
}

$('#thAutoMasterToggle')?.addEventListener('change', async (e) => {
  const enabled = e.target.checked;
  await send('setAutoReplyEnabled', { platform: 'threads', enabled });
  await renderThreadsAutoMasterState();
  await renderExecutionProgress();
  toast(enabled ? 'Đã BẬT Auto-Reply trên Threads' : 'Đã TẮT Auto-Reply trên Threads', 'ok');
});

async function renderThreadsRules() {
  const [rules, mediaStore] = await Promise.all([get('threadsReplyRules', []), get('replyMediaStore', {})]);
  $('#thRuleList').innerHTML = rules.map((r) => `
    <div class="item" data-id="${esc(r.id)}" style="align-items:flex-start">
      <label class="switch" style="margin-top:3px"><input type="checkbox" ${r.enabled ? 'checked' : ''} data-toggle><span></span></label>
      <div class="grow">
        <b>${r.watchMode === 'post' ? '1 bài Threads' : `${r.maxPosts || 3} bài mới nhất`}</b> · ${esc(r.watchName || 'Threads của tôi')}
        ${renderRulePairsSummary(r, mediaStore)}
      </div>
      <button class="sm" data-edit title="Sửa các từ khoá & ảnh">✏️ Sửa</button>
      <button class="sm danger" data-del title="Xoá">✕</button>
    </div>`).join('') || empty('Chưa có bộ quy tắc auto-reply trên Threads');
  await renderThreadsAutoMasterState();
}

$('#thRuleAdd').addEventListener('click', (e) => busy(e.currentTarget, async () => {
  const watchMode = $('#thWatchMode').value;
  const watchUrl = watchMode === 'post' ? $('#thWatchUrl').value.trim() : 'https://www.threads.com/';
  if (watchMode === 'post' && !/^https?:\/\/(www\.)?threads\.(com|net)\//i.test(watchUrl)) {
    throw new Error('Nhập đúng link bài Threads (https://www.threads.com/@…/post/…)');
  }
  const pairs = await thPairBuilder.collectAndPersistPairs();
  if (!pairs.length) throw new Error('Hãy nhập ít nhất 1 câu trả lời hoặc chọn ảnh đính kèm');

  const maxPosts = Math.max(1, Math.min(10, Number($('#thMaxPosts').value) || 3));
  const watchName = watchMode === 'post'
    ? watchUrl.replace(/^https?:\/\/(www\.)?threads\.(com|net)\//, '').slice(0, 36)
    : 'Trang Threads của tôi';

  const rules = await get('threadsReplyRules', []);
  if (editingThRuleId) {
    const idx = rules.findIndex((r) => r.id === editingThRuleId);
    if (idx >= 0) rules[idx] = { ...rules[idx], watchMode, watchUrl, watchName, maxPosts, pairs };
  } else {
    rules.push({ id: uid(), enabled: true, watchMode, watchUrl, watchName, maxPosts, pairs });
  }
  await set('threadsReplyRules', rules);
  await gcReplyMedia();
  await send('setAutoReplyEnabled', { platform: 'threads', enabled: true });
  setThEditState(null);
  thPairBuilder.reset();
  renderThreadsRules();
  toast(`Đã lưu & bật Auto-Reply Threads (${pairs.length} nhóm từ khoá)`, 'ok');
}));

$('#thRuleList').addEventListener('click', async (e) => {
  const row = e.target.closest('[data-id]');
  if (!row) return;
  let rules = await get('threadsReplyRules', []);
  const rule = rules.find((x) => x.id === row.dataset.id);
  if (!rule) return;

  if (e.target.closest('[data-edit]')) {
    $('#thWatchMode').value = rule.watchMode || 'profile';
    $('#thWatchMode').dispatchEvent(new Event('change'));
    $('#thMaxPosts').value = rule.maxPosts || 3;
    $('#thWatchUrl').value = rule.watchMode === 'post' ? (rule.watchUrl || '') : '';
    await thPairBuilder.loadFromRule(rule);
    setThEditState(rule.id);
    $('#thPairsBox').scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }
  if (e.target.closest('[data-del]')) {
    rules = rules.filter((r) => r.id !== row.dataset.id);
    if (editingThRuleId === row.dataset.id) { setThEditState(null); thPairBuilder.reset(); }
  } else if (e.target.matches('[data-toggle]')) {
    rule.enabled = e.target.checked;
  } else return;

  await set('threadsReplyRules', rules);
  await gcReplyMedia();
  if (rules.some((r) => r.enabled)) {
    await send('setAutoReplyEnabled', { platform: 'threads', enabled: true });
  } else {
    await send('setupReplyAlarm');
  }
  renderThreadsRules();
});

$('#thRuleRun').addEventListener('click', (e) => busy(e.currentTarget, async () => {
  resultItem($('#thScanResult'), true, '⏳ Đang mở Threads quét bài viết & bình luận…');
  const res = await send('runThreadsReplyNow');
  resultItem(
    $('#thScanResult'),
    true,
    `✅ Đã quét <b>${res?.scannedPosts || 0}</b> bài Threads (thấy <b>${res?.foundComments || 0}</b> bình luận khách) → Đã trả lời <b>${res?.totalReplied || 0}</b> bình luận mới`,
  );
  toast(`Đã quét Threads xong – trả lời ${res?.totalReplied || 0} bình luận mới`, 'ok');
}));

/* ================= 8. QUẢN LÝ PAGE, NHÓM & BÀI VIẾT ================= */
loaders.assets = async () => {
  await loadState();
  renderAccountSwitcher();
  renderPagesList();
  renderGroupsAssetList();
  renderMyPostsList();
  fillScanSources();
  await renderGroupScanProgress();
};

function fillScanSources() {
  const opts = [`<option value="https://www.facebook.com/me" data-actor="" data-name="Trang cá nhân">👤 Trang cá nhân của tôi</option>`];
  for (const p of S.pages) {
    opts.push(`<option value="${esc(p.url)}" data-actor="${esc(p.fbId || '')}" data-name="${esc(p.name)}">📄 Page: ${esc(p.name)}</option>`);
  }
  $('#mpScanSource').innerHTML = opts.join('');
}

function renderPagesList() {
  $('#pgCount').textContent = S.pages.length;
  $('#pgList').innerHTML = S.pages.map((p) => `
    <div class="item" data-id="${esc(p.id)}">
      ${avtTag(p.avatar, p.name, 'avt sm')}
      <span class="grow">
        <a href="${esc(p.url)}" target="_blank"><b>${esc(p.name)}</b></a>
        ${p.fbId ? `<span class="badge done">ID: ${esc(p.fbId)}</span>` : `<span class="badge pending">Chưa có ID số</span>`}
      </span>
      ${!p.fbId ? `<button class="sm" data-resolve>Dò ID</button>` : ''}
      <button class="sm danger" data-del>✕</button>
    </div>`).join('') || empty('Chưa lưu Page nào cho tài khoản này');
}

$('#pgAdd').addEventListener('click', (e) => busy(e.currentTarget, async () => {
  const url = $('#pgUrl').value.trim();
  if (!url) throw new Error('Nhập link Page');
  const entry = await send('addPageByUrl', { url, name: $('#pgName').value.trim(), fbId: $('#pgFbId').value.trim() });
  $('#pgUrl').value = ''; $('#pgName').value = ''; $('#pgFbId').value = '';
  toast(`Đã lưu Page "${entry.name}"${entry.fbId ? ` (ID: ${entry.fbId})` : ''}`, 'ok');
  await loaders.assets();
}));

$('#pgScan').addEventListener('click', (e) => busy(e.currentTarget, async () => {
  const r = await send('scanPages');
  toast(`Đã quét xong: thêm ${r.added} Page (tổng ${r.total})`, 'ok');
  await loaders.assets();
}));

$('#pgList').addEventListener('click', async (e) => {
  const row = e.target.closest('[data-id]');
  if (!row) return;
  const p = S.pages.find((x) => x.id === row.dataset.id);
  if (!p) return;
  if (e.target.closest('[data-del]')) {
    const allPages = await get('pages', []);
    await set('pages', allPages.filter((x) => !(x.id === p.id && (x.ownerUid || '') === (p.ownerUid || ''))));
    await loaders.assets();
  } else if (e.target.closest('[data-resolve]')) {
    busy(e.target, async () => {
      const upd = await send('addPageByUrl', { url: p.url, name: p.name });
      toast(upd.fbId ? `Đã tìm thấy ID: ${upd.fbId}` : 'Chưa tự đọc được ID – hãy điền ID thủ công', upd.fbId ? 'ok' : 'err');
      await loaders.assets();
    });
  }
});

function renderGroupsAssetList() {
  $('#grCount').textContent = S.groups.length;
  $('#grList').innerHTML = S.groups.map((g) => `
    <div class="item" data-id="${esc(g.id)}">
      ${avtTag(g.avatar, g.name, 'avt sm')}
      <span class="grow"><a href="${esc(g.url)}" target="_blank">${esc(g.name)}</a></span>
      <button class="sm danger" data-del>✕</button>
    </div>`).join('') || empty('Chưa lưu nhóm nào cho tài khoản này');
}

$('#grAdd').addEventListener('click', async () => {
  const raw = $('#grUrl').value.trim();
  const m = raw.match(/facebook\.com\/groups\/([^/?#]+)/i) || raw.match(/^([A-Za-z0-9._-]{4,})$/);
  if (!m) return toast('Link nhóm không hợp lệ', 'err');
  const id = m[1];
  const curUid = S.fbSession?.id || '';
  if (S.groups.some((g) => g.id === id)) return toast('Nhóm này đã có trong danh sách', 'err');
  const allGroups = await get('groups', []);
  allGroups.push({ id, ownerUid: curUid, name: $('#grName').value.trim() || id, url: `https://www.facebook.com/groups/${id}` });
  await set('groups', allGroups);
  $('#grUrl').value = ''; $('#grName').value = '';
  await loaders.assets();
  toast('Đã thêm nhóm', 'ok');
});

async function renderGroupScanProgress() {
  const progress = await get('groupScanProgress', null);
  const own = progress && progress.ownerUid === S.fbSession?.id;
  $('#grScanProgress').textContent = own ? progress.message : 'Mở trang Nhóm đã tham gia và tự cuộn đến cuối danh sách để lấy toàn bộ nhóm.';
  $('#grScan').disabled = !!(own && progress.status === 'running');
}

$('#grScan').addEventListener('click', (e) => busy(e.currentTarget, async () => {
  const r = await send('scanGroups');
  toast(r.message, r.complete ? 'ok' : 'err');
  await loaders.assets();
}));

$('#grList').addEventListener('click', async (e) => {
  if (!e.target.closest('[data-del]')) return;
  const id = e.target.closest('[data-id]').dataset.id;
  const curUid = S.fbSession?.id || '';
  const allGroups = await get('groups', []);
  await set('groups', allGroups.filter((g) => !(g.id === id && (!curUid || !g.ownerUid || g.ownerUid === curUid))));
  await loaders.assets();
});

function renderMyPostsList() {
  $('#mpCount').textContent = S.myPosts.length;
  $('#mpList').innerHTML = S.myPosts.map((p) => `
    <div class="item" data-id="${esc(p.id)}">
      <span class="grow">
        <a href="${esc(p.url)}" target="_blank"><b>${esc(p.title || p.url)}</b></a>
        <small>${esc(p.targetName || '')} · ${fmtTime(p.createdAt)}</small>
      </span>
      <button class="sm" data-act="comment">💬 Comment</button>
      <button class="sm" data-act="share">🔁 Share</button>
      <button class="sm" data-act="boost">📣 Boost</button>
      <button class="sm danger" data-act="del">✕</button>
    </div>`).join('') || empty('Chưa có bài viết đã lưu.');
}

$('#mpAdd').addEventListener('click', async () => {
  const url = $('#mpUrl').value.trim();
  if (!/^https?:\/\//i.test(url)) return toast('Dán link bài viết hợp lệ (https://…)', 'err');
  const allPosts = await get('myPosts', []);
  allPosts.unshift({ id: uid(), ownerUid: S.fbSession?.id || '', url, title: $('#mpTitle').value.trim() || url.slice(0, 70), targetName: 'Thêm thủ công', createdAt: Date.now() });
  await set('myPosts', allPosts.slice(0, 200));
  $('#mpUrl').value = ''; $('#mpTitle').value = '';
  await loaders.assets();
  toast('Đã lưu bài viết', 'ok');
});

$('#mpScan').addEventListener('click', (e) => busy(e.currentTarget, async () => {
  const opt = $('#mpScanSource').selectedOptions[0];
  if (!opt) return;
  const links = await send('scanRecentPosts', {
    targetUrl: opt.value,
    actorId: opt.dataset.actor || '',
    targetName: opt.dataset.name || '',
    max: 6,
  });
  toast(`Đã quét được ${links.length} link bài viết`, 'ok');
  await loaders.assets();
}));

$('#mpList').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const id = btn.closest('[data-id]').dataset.id;
  const post = S.myPosts.find((p) => p.id === id);
  if (!post) return;
  if (btn.dataset.act === 'del') {
    const allPosts = await get('myPosts', []);
    await set('myPosts', allPosts.filter((p) => p.id !== id));
    await loaders.assets();
  } else if (btn.dataset.act === 'comment') {
    go('comment'); $('#cmUrl').value = post.url; $('#cmMessage').focus();
  } else if (btn.dataset.act === 'share') {
    go('share'); $('#shLink').value = post.url; $('#shMessage').focus();
  } else if (btn.dataset.act === 'boost') {
    go('ads'); $('#bsCustomPost').value = post.url; $('#bsName').value = 'Boost ' + (post.title || '').slice(0, 28);
  }
});

/* ================= 9. QUẢNG CÁO ================= */
loaders.ads = async () => {
  await loadState();
  renderAccountSwitcher();
  renderAdsConnection();
  fillBoostPages();
  if (S.adsToken && S.adAccounts.length) loadCampaigns();
  else {
    $('#adTable tbody').innerHTML = `<tr><td colspan="10">${empty('Kết nối phiên Ads Manager ở khung trên để quản lý chiến dịch')}</td></tr>`;
    $('#adStats').innerHTML = '';
  }
};

function renderAdsConnection() {
  const connected = !!S.adsToken && !!S.adsUser;
  $('#adDisconnect').classList.toggle('hidden', !connected);
  $('#adConnInfo').innerHTML = connected
    ? `🟢 Đã kết nối Ads Manager: <b>${esc(S.adsUser.name)}</b> (${S.adAccounts.length} tài khoản quảng cáo)`
    : `🟠 Chưa kết nối phiên Ads Manager cho tài khoản này. Bấm nút bên phải để lấy phiên trực tiếp từ trình duyệt.`;

  const cur = $('#adAccount').value;
  $('#adAccount').innerHTML = S.adAccounts.length
    ? S.adAccounts.map((a) => `<option value="${esc(a.id)}">${esc(a.name || a.id)} (${esc(a.id.replace('act_', ''))}) · ${esc(a.currency)}</option>`).join('')
    : '<option value="">(Chưa có tài khoản quảng cáo)</option>';
  if (cur && S.adAccounts.some((a) => a.id === cur)) $('#adAccount').value = cur;
  updateCurrency();
}

function fillBoostPages() {
  const map = new Map();
  for (const p of S.pages) if (p.fbId) map.set(p.fbId, { id: p.fbId, name: p.name });
  for (const p of S.adPages) if (p.id && !map.has(p.id)) map.set(p.id, { id: p.id, name: p.name });
  const list = [...map.values()];
  $('#bsPage').innerHTML = list.length
    ? list.map((p) => `<option value="${esc(p.id)}">${esc(p.name)} (${esc(p.id)})</option>`).join('')
    : '<option value="">(Thêm Page có ID số ở mục Page, Nhóm & Bài)</option>';
  if ($('#bsPage').value && S.adsToken) fillBoostPosts($('#bsPage').value);
}

async function fillBoostPosts(pageId) {
  if (!pageId || !S.adsToken) { $('#bsPost').innerHTML = '<option value="">(Hoặc dán link bài ở ô dưới)</option>'; return; }
  $('#bsPost').innerHTML = '<option value="">Đang tải bài của Page…</option>';
  try {
    const posts = await G.getPagePosts(pageId);
    $('#bsPost').innerHTML = posts.length
      ? `<option value="">-- Chọn bài viết --</option>` + posts.map((p) => `<option value="${esc(p.id)}">${esc(fmtTime(p.created_time))} – ${esc((p.message || '(bài media)').slice(0, 65))}</option>`).join('')
      : '<option value="">(Dán link bài viết ở ô bên dưới)</option>';
  } catch {
    $('#bsPost').innerHTML = '<option value="">(Dán link bài viết ở ô bên dưới)</option>';
  }
}

$('#bsPage').addEventListener('change', () => fillBoostPosts($('#bsPage').value));
$('#bsPickMyPost').addEventListener('click', () => pickSavedPost((u) => { $('#bsCustomPost').value = u; }));

const currentAct = () => S.adAccounts.find((a) => a.id === $('#adAccount').value);
const updateCurrency = () => { $('#bsCur').textContent = currentAct()?.currency || 'VND'; };
$('#adAccount').addEventListener('change', () => { updateCurrency(); loadCampaigns(); });
$('#adPreset').addEventListener('change', loadCampaigns);
$('#adReload').addEventListener('click', loadCampaigns);

$('#adConnect').addEventListener('click', (e) => busy(e.currentTarget, async () => {
  const r = await send('connectAdsSession');
  toast(`Đã kết nối Ads Manager (${r.adAccounts.length} TK quảng cáo)`, 'ok');
  await loaders.ads();
}));

$('#adManualBtn').addEventListener('click', (e) => busy(e.currentTarget, async () => {
  const token = $('#adManualToken').value.trim();
  if (!token) throw new Error('Hãy dán token EAA…');
  await send('adsTokenLogin', { token });
  $('#adManualToken').value = '';
  toast('Đã kết nối Ads Manager', 'ok');
  await loaders.ads();
}));

$('#adDisconnect').addEventListener('click', async () => {
  await send('disconnectAds');
  await loaders.ads();
});

async function loadCampaigns() {
  const act = currentAct();
  const tbody = $('#adTable tbody');
  if (!act) return;
  tbody.innerHTML = `<tr><td colspan="10">${empty('Đang tải chiến dịch…')}</td></tr>`;
  try {
    const [camps, ins] = await Promise.all([G.getCampaigns(act.id), G.getInsights(act.id, $('#adPreset').value)]);
    const byId = Object.fromEntries(ins.map((i) => [i.campaign_id, i]));
    const tot = ins.reduce((t, i) => ({
      spend: t.spend + Number(i.spend || 0),
      imp: t.imp + Number(i.impressions || 0),
      reach: t.reach + Number(i.reach || 0),
      clicks: t.clicks + Number(i.clicks || 0),
    }), { spend: 0, imp: 0, reach: 0, clicks: 0 });

    $('#adStats').innerHTML = [
      ['💰', money(tot.spend, act.currency), 'Chi tiêu'],
      ['👁️', num(tot.imp), 'Lượt hiển thị'],
      ['👥', num(tot.reach), 'Tiếp cận'],
      ['🖱️', num(tot.clicks), 'Click'],
      ['📊', tot.imp ? ((tot.clicks / tot.imp) * 100).toFixed(2) + '%' : '–', 'CTR'],
    ].map(([i, v, l]) => `<div class="stat"><b>${i} ${esc(v)}</b><span>${l}</span></div>`).join('');

    tbody.innerHTML = camps.map((c) => {
      const i = byId[c.id] || {};
      const on = c.status === 'ACTIVE';
      return `<tr data-id="${esc(c.id)}">
        <td><label class="switch"><input type="checkbox" ${on ? 'checked' : ''} data-camp><span></span></label></td>
        <td class="name">${esc(c.name)}<br><small>${esc(c.objective || '')}</small></td>
        <td><span class="badge ${esc(c.effective_status)}">${esc(c.effective_status)}</span></td>
        <td>${c.daily_budget ? money(G.fromMinor(c.daily_budget, act.currency), act.currency) : c.lifetime_budget ? 'Trọn đời: ' + money(G.fromMinor(c.lifetime_budget, act.currency), act.currency) : 'Theo nhóm QC'}</td>
        <td>${money(i.spend, act.currency)}</td><td>${num(i.impressions)}</td><td>${num(i.reach)}</td><td>${num(i.clicks)}</td>
        <td>${i.ctr ? Number(i.ctr).toFixed(2) + '%' : '–'}</td><td>${i.cpc ? money(i.cpc, act.currency) : '–'}</td></tr>`;
    }).join('') || `<tr><td colspan="10">${empty('Tài khoản này chưa có chiến dịch nào')}</td></tr>`;
  } catch (e) {
    tbody.innerHTML = `<tr><td colspan="10">${empty(esc(e.message))}</td></tr>`;
  }
}

$('#adTable').addEventListener('change', async (e) => {
  if (!e.target.matches('[data-camp]')) return;
  const id = e.target.closest('tr').dataset.id;
  const status = e.target.checked ? 'ACTIVE' : 'PAUSED';
  try {
    await G.setStatus(id, status);
    toast(status === 'ACTIVE' ? 'Đã bật chiến dịch' : 'Đã tạm dừng chiến dịch', 'ok');
    await addLog('ads', `Chiến dịch ${id} → ${status}`);
    setTimeout(loadCampaigns, 1500);
  } catch (err) {
    e.target.checked = !e.target.checked;
    toast(err.message, 'err');
  }
});

$('#bsSubmit').addEventListener('click', (e) => busy(e.currentTarget, async () => {
  const act = currentAct();
  if (!act) throw new Error('Hãy kết nối và chọn tài khoản quảng cáo');
  const pageId = $('#bsPage').value;
  const custom = $('#bsCustomPost').value.trim();
  const postId = custom ? G.postIdFromUrl(custom, pageId) : $('#bsPost').value;
  if (!postId) throw new Error('Hãy chọn bài viết hoặc dán link bài có dạng /posts/123… kèm chọn đúng Page (hoặc nhập PAGEID_POSTID)');

  const budget = Number($('#bsBudget').value);
  if (!(budget > 0)) throw new Error('Ngân sách không hợp lệ');
  const activate = $('#bsActivate').checked;
  if (activate && !confirm(`Xác nhận bật chạy ngay chiến dịch ${money(budget, act.currency)}/ngày trong ${$('#bsDays').value} ngày?`)) return;

  const r = await G.boostPost({
    act: act.id,
    postId,
    name: $('#bsName').value.trim() || 'Boost ' + postId,
    dailyBudget: budget,
    currency: act.currency,
    days: Number($('#bsDays').value) || 0,
    countries: $('#bsCountries').value.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean),
    ageMin: Number($('#bsAgeMin').value) || 18,
    ageMax: Number($('#bsAgeMax').value) || 65,
    genders: $('#bsGender').value ? [Number($('#bsGender').value)] : [],
    activate,
  });
  resultItem($('#bsResult'), true, `Đã tạo chiến dịch <code>${esc(r.campaignId)}</code> (${activate ? 'đang bật' : 'tạm dừng để bạn kiểm tra'})`);
  await addLog('ads', `Tạo chiến dịch Boost ${postId} (${r.campaignId})`);
  loadCampaigns();
}));

/* ================= 10. HÀNG ĐỢI & NHẬT KÝ ================= */
loaders.queue = async () => {
  updateQueuePill();
  const jobs = (await get('jobs', [])).sort((a, b) => a.runAt - b.runAt);
  $('#qTable tbody').innerHTML = jobs.map((j) => `
    <tr data-id="${esc(j.id)}">
      <td>${fmtTime(j.runAt)}</td>
      <td>${JOB_LABELS[j.type] || esc(j.type)}</td>
      <td>${esc(j.actorName || 'Cá nhân')}</td>
      <td class="name"><a href="${esc(j.targetUrl)}" target="_blank">${esc(j.targetName)}</a>${j.error ? `<br><small style="color:var(--err)">${esc(j.error)}</small>` : ''}</td>
      <td>${j.autoSubmit ? 'Tự bấm gửi' : 'Soạn sẵn'}</td>
      <td><span class="badge ${esc(j.status)}">${STATUS_LABELS[j.status] || esc(j.status)}</span></td>
      <td>
        ${['pending', 'failed', 'stopped'].includes(j.status) ? '<button class="sm" data-run>▶ Chạy ngay</button> ' : ''}
        <button class="sm danger" data-cancel>✕</button>
      </td>
    </tr>`).join('') || `<tr><td colspan="7">${empty('Hàng đợi đang trống')}</td></tr>`;

  $('#lgList').innerHTML = (await get('logs', [])).map(logRow).join('') || empty('Chưa có nhật ký');
};

$('#qTable').addEventListener('click', async (e) => {
  const id = e.target.closest('tr')?.dataset.id;
  if (!id) return;
  if (e.target.closest('[data-run]')) busy(e.target, () => send('runNow', { id }).then(() => setTimeout(loaders.queue, 500)));
  if (e.target.closest('[data-cancel]')) busy(e.target.closest('button'), async () => { await send('cancelJob', { id }); await loaders.queue(); });
});
$('#qClear').addEventListener('click', async () => { await send('clearFinished'); loaders.queue(); });
$('#lgClear').addEventListener('click', async () => { await set('logs', []); loaders.queue(); });

/* ================= 11. TÀI KHOẢN & CÀI ĐẶT ================= */
loaders.settings = async () => {
  await loadState();
  renderAccountSwitcher();
  const s = S.settings;
  $('#stTheme').value = s.theme || 'system';
  $('#stDefaultMode').value = s.defaultMode || 'manual';
  $('#stBackgroundMode').checked = s.backgroundMode !== false;
  $('#stApiVersion').value = s.apiVersion || 'v23.0';
  $('#stDelayMin').value = s.delayMin;
  $('#stDelayMax').value = s.delayMax;
  $('#stGroupDaily').value = s.groupDailyLimit;
  $('#stActionDaily').value = s.actionDailyLimit;
  $('#stPoll').value = s.replyPollMinutes;

  $('#stAccountsList').innerHTML = S.savedAccounts.length
    ? S.savedAccounts.map((a) => {
      const isCur = S.fbSession?.id === a.uid;
      return `
        <div class="acc-card-lite ${isCur ? 'current' : ''}" data-uid="${esc(a.uid)}">
          ${avtTag(a.avatar, a.name, 'avt')}
          <div class="grow" style="min-width:0">
            <b style="display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(a.name)}</b>
            <small>UID: ${esc(a.uid)}</small>
            ${isCur ? '<span class="badge done">Đang sử dụng</span>' : ''}
          </div>
          ${!isCur ? '<button class="sm primary" data-sw>Chuyển</button>' : ''}
          <button class="sm danger" data-rm title="Xoá">✕</button>
        </div>`;
    }).join('')
    : empty('Chưa lưu tài khoản Facebook nào. Hãy đăng nhập facebook.com rồi bấm "Làm mới FB".');

  const drawSocialCards = (list, curId, emptyMsg) => (list.length
    ? list.map((a) => {
      const isCur = curId && String(curId) === String(a.uid);
      return `
        <div class="acc-card-lite ${isCur ? 'current' : ''}" data-uid="${esc(a.uid)}">
          ${avtTag(a.avatar, a.username || a.name, 'avt')}
          <div class="grow" style="min-width:0">
            <b style="display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(a.name || a.handle)}</b>
            <small>${esc(a.handle || a.uid)}</small>
            ${isCur ? '<span class="badge done">Đang sử dụng</span>' : ''}
          </div>
          ${!isCur ? '<button class="sm primary" data-sw>Chuyển</button>' : ''}
          <button class="sm danger" data-rm title="Xoá">✕</button>
        </div>`;
    }).join('')
    : empty(emptyMsg));

  $('#stIgAccountsList').innerHTML = drawSocialCards(
    S.savedIgAccounts,
    S.socialSessions.instagram?.loggedIn ? S.socialSessions.instagram.id : '',
    'Chưa có tài khoản Instagram. Mở instagram.com để đăng nhập, sau đó thêm tài khoản tại đây.',
  );
  $('#stThAccountsList').innerHTML = drawSocialCards(
    S.savedThreadsAccounts,
    S.socialSessions.threads?.loggedIn ? S.socialSessions.threads.id : '',
    'Chưa có tài khoản Threads. Mở threads.com để đăng nhập, sau đó thêm tài khoản tại đây.',
  );
};

$('#stTheme').addEventListener('change', async (e) => {
  const theme = e.target.value;
  S.settings = await saveSettings({ theme });
  applyTheme(theme);
});

$('#stAccountsList').addEventListener('click', async (e) => {
  const card = e.target.closest('[data-uid]');
  if (!card) return;
  const targetUid = card.dataset.uid;
  if (e.target.closest('[data-sw]')) {
    busy(e.target, async () => {
      const sess = await send('switchFbAccount', { uid: targetUid });
      await reloadAllUI();
      toast(`Đã chuyển sang: ${sess?.name || targetUid}`, 'ok');
    });
  } else if (e.target.closest('[data-rm]')) {
    if (!confirm('Xoá tài khoản này khỏi danh sách đã lưu?')) return;
    await send('removeSavedAccount', { uid: targetUid });
    await reloadAllUI();
    toast('Đã xoá tài khoản', 'ok');
  }
});

$('#stCheckFb').addEventListener('click', (e) => busy(e.currentTarget, async () => {
  const sess = await send('checkFbSession', { resolveName: true });
  await reloadAllUI();
  toast(sess ? `Đã cập nhật: ${sess.name}` : 'Chưa đăng nhập Facebook trên Chrome', sess ? 'ok' : 'err');
}));

$('#stAddAcc').addEventListener('click', (e) => busy(e.currentTarget, async () => {
  await send('prepareNewFbAccount');
  await reloadAllUI();
  toast('Đã mở tab đăng nhập Facebook – đăng nhập xong tài khoản mới sẽ tự động hiện lên!', 'ok');
}));

function bindSocialSettingsBox(listSel, addSel, platform, label) {
  $(listSel).addEventListener('click', async (e) => {
    const card = e.target.closest('[data-uid]');
    if (!card) return;
    const targetUid = card.dataset.uid;
    if (e.target.closest('[data-sw]')) {
      busy(e.target, async () => {
        await send('switchSocialAccount', { platform, uid: targetUid });
        await reloadAllUI();
        toast(`Đã chuyển tài khoản ${label}`, 'ok');
      });
    } else if (e.target.closest('[data-rm]')) {
      if (!confirm(`Xoá tài khoản ${label} này khỏi danh sách đã lưu?`)) return;
      await send('removeSavedSocialAccount', { platform, uid: targetUid });
      await reloadAllUI();
      toast(`Đã xoá tài khoản ${label}`, 'ok');
    }
  });
  $(addSel).addEventListener('click', (e) => busy(e.currentTarget, async () => {
    await send('prepareNewSocialAccount', { platform });
    await reloadAllUI();
    toast(`Đã mở trang đăng nhập ${label} – đăng nhập xong tài khoản mới sẽ tự động lưu!`, 'ok');
  }));
}
bindSocialSettingsBox('#stIgAccountsList', '#stAddIg', 'instagram', 'Instagram');
bindSocialSettingsBox('#stThAccountsList', '#stAddTh', 'threads', 'Threads');

$('#stSave').addEventListener('click', async () => {
  const min = Math.max(20, Number($('#stDelayMin').value) || 90);
  const max = Math.max(min, Number($('#stDelayMax').value) || 240);
  const theme = $('#stTheme').value || 'system';
  S.settings = await saveSettings({
    theme,
    defaultMode: $('#stDefaultMode').value,
    backgroundMode: $('#stBackgroundMode').checked,
    apiVersion: $('#stApiVersion').value.trim() || 'v23.0',
    delayMin: min,
    delayMax: max,
    groupDailyLimit: Math.max(1, Number($('#stGroupDaily').value) || 15),
    actionDailyLimit: Math.max(1, Number($('#stActionDaily').value) || 60),
    replyPollMinutes: Math.max(2, Number($('#stPoll').value) || 15),
  });
  applyTheme(theme);
  await send('setupReplyAlarm');
  toast('Đã lưu cài đặt', 'ok');
});

/* ================= Tiến độ và điều khiển toàn bộ hàng đợi ================= */
for (const view of ['compose', 'share', 'comment', 'instagram', 'threads', 'queue']) {
  const panel = document.createElement('div');
  panel.className = 'card execution-panel';
  panel.innerHTML = `
    <div class="execution-heading"><strong>Tiến độ toàn bộ hàng đợi</strong><span data-progress-percent>0%</span></div>
    <progress class="execution-progress" max="100" value="0" aria-label="Tỷ lệ việc đã xử lý"></progress>
    <div data-progress-summary class="execution-summary" role="status" aria-live="polite"></div>
    <div data-progress-current class="execution-current"></div>
    <label class="check"><input type="checkbox" data-background-mode checked> Chạy nền khi tự động đăng/gửi</label>
    <small class="muted">Cửa sổ thao tác được thu nhỏ. Chế độ soạn sẵn vẫn mở cửa sổ để bạn bấm gửi.</small>
    <div class="execution-actions">
      <button type="button" data-stop-all>⏹ Dừng tất cả</button>
      <button type="button" class="danger" data-delete-all>🗑 Xoá toàn bộ hàng đợi</button>
      <button type="button" data-resume-replies class="hidden">Bật lại tự động trả lời</button>
    </div>
    <small class="muted">Dừng giữ lại danh sách; xoá sẽ dừng và xoá mọi việc trong hàng đợi. Bài đã gửi và nhật ký được giữ lại.</small>`;
  $(`#view-${view} h1`).after(panel);
}

let progressRenderVersion = 0;
async function renderExecutionProgress() {
  const version = ++progressRenderVersion;
  const [jobs, settings, replyPaused] = await Promise.all([get('jobs', []), getSettings(), get('autoReplyPaused', false)]);
  if (version !== progressRenderVersion) return;
  const count = (status) => jobs.filter((j) => j.status === status).length;
  const done = count('done'), failed = count('failed'), stopped = count('stopped');
  const processed = done + failed + stopped;
  const percent = jobs.length ? Math.round(processed / jobs.length * 100) : 0;
  const running = jobs.filter((j) => j.status === 'running');
  const pending = jobs.filter((j) => j.status === 'pending').sort((a, b) => a.runAt - b.runAt);
  let current = running.map((j) => `${JOB_LABELS[j.type] || j.type} · ${j.targetName || ''} — ${j.stage || 'Đang xử lý'}`).join(' • ');
  if (!current) current = pending.length ? `Tiếp theo: ${pending[0].targetName || ''} · ${fmtTime(pending[0].runAt)}`
    : count('manual') ? 'Có việc đang chờ bạn bấm gửi trong cửa sổ thao tác.'
    : stopped ? 'Đã dừng. Kiểm tra bài trên nền tảng trước khi chạy lại để tránh đăng trùng.'
    : jobs.length ? 'Đã xử lý hết hàng đợi.' : 'Chưa có tiến trình nào.';
  const latestError = [...jobs].reverse().find((j) => j.status === 'failed' && j.error);
  for (const panel of $$('.execution-panel')) {
    $('[data-progress-percent]', panel).textContent = `${percent}% đã xử lý`;
    $('progress', panel).value = percent;
    $('[data-progress-summary]', panel).textContent = `${processed}/${jobs.length} việc đã xử lý · ${done} thành công · ${failed} lỗi · ${stopped} đã dừng · ${count('pending')} chờ · ${count('manual')} chờ gửi`;
    $('[data-progress-current]', panel).textContent = current + (latestError ? ` | Lỗi gần nhất: ${latestError.error}` : '');
    $('[data-background-mode]', panel).checked = settings.backgroundMode !== false;
    $('[data-resume-replies]', panel).classList.toggle('hidden', !replyPaused);
  }
}

document.addEventListener('click', (event) => {
  const button = event.target.closest('[data-stop-all], [data-delete-all], [data-resume-replies]');
  if (!button) return;
  const action = button.hasAttribute('data-delete-all') ? 'deleteAllJobs'
    : button.hasAttribute('data-stop-all') ? 'stopAllJobs' : 'resumeAutoReplies';
  busy(button, async () => {
    await send(action);
    await renderExecutionProgress();
    toast(action === 'deleteAllJobs' ? 'Đã dừng và xoá toàn bộ hàng đợi'
      : action === 'stopAllJobs' ? 'Đã dừng toàn bộ; tự động trả lời đã tạm dừng' : 'Đã bật lại tự động trả lời', 'ok');
  });
});
document.addEventListener('change', async (event) => {
  if (!event.target.matches('[data-background-mode]')) return;
  try {
    S.settings = await saveSettings({ backgroundMode: event.target.checked });
    await renderExecutionProgress();
  } catch (error) { toast(error.message, 'err'); }
});

/* ================= Tự làm mới & Khởi chạy ================= */
function bindRemovableMedia(inputSelector, thumbsSelector) {
  const input = $(inputSelector);
  const box = thumbsSelector ? $(thumbsSelector) : document.createElement('div');
  if (!thumbsSelector) {
    box.className = 'thumbs';
    input.after(box);
  }
  let previewUrls = [];
  const render = () => {
    previewUrls.forEach((url) => URL.revokeObjectURL(url));
    previewUrls = [];
    const files = [...input.files];
    box.innerHTML = files.map((file, index) => {
      let preview = '<span class="media-file-icon" aria-hidden="true">🎬</span>';
      if (file.type.startsWith('image/')) {
        const url = URL.createObjectURL(file);
        previewUrls.push(url);
        preview = `<img src="${esc(url)}" alt="${esc(file.name)}">`;
      }
      return `<div class="media-thumb" title="${esc(file.name)}">
        ${preview}
        <button type="button" class="media-remove danger" data-remove-file="${index}" aria-label="${esc('Xoá ' + file.name)}" title="Xoá tệp này">✕</button>
      </div>`;
    }).join('') + (files.length > 1 ? '<button type="button" class="sm danger" data-clear-files>Xoá tất cả</button>' : '');
  };
  box.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button || !box.contains(button)) return;
    if (button.hasAttribute('data-clear-files')) {
      input.value = '';
    } else if (button.hasAttribute('data-remove-file')) {
      const remaining = new DataTransfer();
      const index = Number(button.dataset.removeFile);
      [...input.files].forEach((file, i) => {
        if (i !== index) remaining.items.add(file);
      });
      input.files = remaining.files;
    } else return;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    input.focus();
  });
  input.addEventListener('change', render);
  render();
}

bindRemovableMedia('#cpImages', '#cpPreviewImgs');
bindRemovableMedia('#cpVideo');
bindRemovableMedia('#cmImage');
bindRemovableMedia('#igFiles', '#igThumbs');
bindRemovableMedia('#stIgImage');
bindRemovableMedia('#thFiles', '#thThumbs');

chrome.storage.onChanged.addListener(async (ch) => {
  if (ch.groupScanProgress) renderGroupScanProgress();
  if (ch.groups || ch.groupSets) {
    await loadState();
    refreshGroupChecklists();
    if (currentView() === 'assets') renderGroupsAssetList();
  }
  if (ch.jobs || ch.settings || ch.autoReplyPaused || ch.threadsAutoReplyEnabled || ch.fbAutoReplyEnabled) {
    renderExecutionProgress();
    if (currentView() === 'threads') renderThreadsAutoMasterState();
    if (currentView() === 'comment') renderFbAutoMasterState();
  }
  if (ch.fbSession || ch.savedAccounts || ch.socialSessions || ch.savedIgAccounts || ch.savedThreadsAccounts) {
    await loadState();
    renderAccountSwitcher();
    if (ch.fbSession) refreshGroupChecklists();
    const v = currentView();
    if (['settings', 'overview', 'instagram', 'threads'].includes(v)) loaders[v]?.();
  } else if (ch.jobs || ch.logs) {
    updateQueuePill();
    const v = currentView();
    if (v === 'queue' || v === 'overview') loaders[v]?.();
  }
});

(async () => {
  applyTheme('system');
  await loadState();
  await renderExecutionProgress();
  if (!S.fbSession || !S.fbSession.avatar) {
    send('checkFbSession', { resolveName: false }).catch(() => {});
  }
  send('checkSocialSessions', { resolveProfiles: false }).catch(() => {});
  renderAccountSwitcher();
  const start = location.hash.slice(1);
  go(loaders[start] ? start : 'overview');
})();
