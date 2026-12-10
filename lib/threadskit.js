// Threads Kit – Bộ giả lập thao tác trên www.threads.com / www.threads.net (Đăng bài & Tự trả lời comment theo từ khoá)
// Chạy trong isolated world của extension.
(() => {
  if (window.__threadskit) return;

  function reportProgress(jobId, stage) {
    if (jobId) chrome.runtime.sendMessage({ action: 'jobProgress', jobId, stage }).catch(() => {});
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const jitter = (a, b) => sleep(a + Math.random() * (b - a));
  const norm = (s) => (s || '').replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
  const visible = (el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';

  async function waitFor(fn, timeout = 22000, step = 400) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      try { const v = fn(); if (v) return v; } catch { /* bỏ qua */ }
      await sleep(step);
    }
    return null;
  }

  function click(el) {
    if (!el) return;
    el.scrollIntoView?.({ block: 'center' });
    const r = el.getBoundingClientRect?.();
    if (r && r.width > 0 && r.height > 0) {
      const cx = Math.round(r.left + r.width / 2);
      const cy = Math.round(r.top + r.height / 2);
      const evInit = { bubbles: true, cancelable: true, view: window, clientX: cx, clientY: cy, screenX: cx, screenY: cy, button: 0, buttons: 1 };
      if (typeof PointerEvent === 'function') {
        el.dispatchEvent(new PointerEvent('pointerdown', { ...evInit, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
      }
      el.dispatchEvent(new MouseEvent('mousedown', evInit));
      if (typeof PointerEvent === 'function') {
        el.dispatchEvent(new PointerEvent('pointerup', { ...evInit, buttons: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
      }
      el.dispatchEvent(new MouseEvent('mouseup', { ...evInit, buttons: 0 }));
      el.dispatchEvent(new MouseEvent('click', { ...evInit, buttons: 0, detail: 1 }));
    } else {
      el.click();
    }
  }

  function extractBtnLabel(el) {
    if (!el) return '';
    const aria = norm(el.getAttribute?.('aria-label') || '');
    if (aria && aria.length <= 80) return aria;
    const inner = norm(el.innerText || '');
    if (inner && inner.length <= 45 && !inner.includes('\n')) return inner;
    const leaves = [...(el.querySelectorAll?.('span, div') || [])]
      .filter((s) => !s.children.length)
      .map((s) => norm(s.textContent))
      .filter(Boolean);
    const uniq = [...new Set(leaves)];
    if (uniq.length === 1 && uniq[0].length <= 45) return uniq[0];
    const fb = norm(el.textContent);
    return fb.length <= 60 ? fb : '';
  }

  function findButtonByText(root, labels, mode = 'eq') {
    const els = [...root.querySelectorAll('[role="button"], button, a, [tabindex="0"]')].filter(visible);
    for (const el of els) {
      const l = extractBtnLabel(el);
      if (!l || l.length > 80) continue;
      if (labels.some((k) => (mode === 'eq' ? l === k : mode === 'starts' ? l.startsWith(k) : l.includes(k)))) return el;
    }
    return null;
  }

  async function dataUrlToFile(dataUrl, i) {
    const blob = await (await fetch(dataUrl)).blob();
    const ext = (blob.type.split('/')[1] || 'jpg').replace('jpeg', 'jpg');
    return new File([blob], `threads_${Date.now()}_${i}.${ext}`, { type: blob.type || 'image/jpeg' });
  }

  function placeCaretInLexical(box) {
    try {
      box.focus();
      const sel = window.getSelection?.();
      if (!sel) return;
      const range = document.createRange();
      const target = box.querySelector('p') || box;
      range.selectNodeContents(target);
      range.collapse(false);
      sel.removeAllRanges();
      sel.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
    } catch { /* bỏ qua */ }
  }

  async function typeInto(box, text) {
    if (!text) return true;
    click(box);
    placeCaretInLexical(box);
    await sleep(280);

    const firstNonEmpty = norm(text.split('\n').find((l) => norm(l).length > 0) || text);
    const probe = firstNonEmpty.slice(0, 14);
    const hasProbe = () => !probe || norm(box.innerText || box.textContent).includes(probe);

    // Tầng 1: Dán qua ClipboardEvent (giữ nguyên xuống dòng và emoji)
    try {
      const dt = new DataTransfer();
      dt.setData('text/plain', text);
      box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    } catch { /* bỏ qua */ }
    await sleep(550);
    if (hasProbe()) return true;

    // Tầng 2: execCommand('insertText') khi cửa sổ đang có selection
    placeCaretInLexical(box);
    await sleep(120);
    const lines = text.split('\n');
    try {
      for (let i = 0; i < lines.length; i++) {
        if (lines[i]) document.execCommand('insertText', false, lines[i]);
        if (i < lines.length - 1) {
          box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, shiftKey: true, bubbles: true, cancelable: true }));
          await sleep(45);
        }
      }
    } catch { /* bỏ qua */ }
    await sleep(400);
    if (hasProbe()) return true;

    // Tầng 3: InputEvent('beforeinput') trực tiếp vào trình soạn Lexical của Threads (hoạt động cả khi cửa sổ chạy nền không có focus hệ điều hành)
    placeCaretInLexical(box);
    await sleep(120);
    for (let i = 0; i < lines.length; i++) {
      if (lines[i]) {
        box.dispatchEvent(new InputEvent('beforeinput', {
          bubbles: true,
          cancelable: true,
          inputType: 'insertText',
          data: lines[i],
        }));
      }
      if (i < lines.length - 1) {
        box.dispatchEvent(new InputEvent('beforeinput', {
          bubbles: true,
          cancelable: true,
          inputType: 'insertParagraph',
        }));
        await sleep(40);
      }
    }
    await sleep(450);
    return hasProbe();
  }

  function checkLogin() {
    if (/\/login/.test(location.pathname)) {
      return 'Chưa đăng nhập Threads trên trình duyệt này. Hãy mở threads.com đăng nhập bằng Instagram trước.';
    }
    const hasAuthedUi = !!document.querySelector('svg[aria-label="Tạo"], svg[aria-label="Create"], svg[aria-label="Thread mới"], svg[aria-label="New thread"], [aria-label="Tạo"][role="button"], [aria-label="Create"][role="button"], nav a[href^="/@"], header a[href^="/@"]');
    if (hasAuthedUi) return null;
    const loginBtn = findButtonByText(document, ['đăng nhập', 'log in', 'tiếp tục bằng instagram', 'continue with instagram'], 'starts');
    if (loginBtn) {
      return 'Chưa đăng nhập Threads. Hãy mở threads.com đăng nhập trước.';
    }
    return null;
  }

  function watchManual(isDone, jobId) {
    const iv = setInterval(() => {
      if (isDone()) {
        clearInterval(iv);
        setTimeout(() => chrome.runtime.sendMessage({ action: 'manualDone', jobId }).catch(() => {}), 2500);
      }
    }, 1000);
  }

  function decodeJsonStr(raw) {
    if (!raw) return '';
    try { return JSON.parse('"' + raw.replace(/"/g, '\\"') + '"'); }
    catch { return raw.replace(/\\\//g, '/'); }
  }

  async function toAvatarDataUrl(url) {
    if (!url || url.startsWith('data:')) return url || '';
    try {
      const res = await fetch(url);
      const blob = await res.blob();
      const bmp = await createImageBitmap(blob);
      const cv = document.createElement('canvas');
      cv.width = 96;
      cv.height = 96;
      const ctx = cv.getContext('2d');
      const s = Math.min(bmp.width, bmp.height);
      ctx.drawImage(bmp, (bmp.width - s) / 2, (bmp.height - s) / 2, s, s, 0, 0, 96, 96);
      return cv.toDataURL('image/jpeg', 0.86);
    } catch {
      return '';
    }
  }

  /** Đọc đầy đủ thông tin + avatar base64 của tài khoản Threads đang đăng nhập */
  async function getProfile({ uid = '' } = {}) {
    await waitFor(() => document.querySelector('nav a[href^="/@"], header a[href^="/@"], a[href^="/@"], [href*="/login"]'), 8000);
    const err = checkLogin();
    if (err) return { ok: false, error: err };

    let username = '';
    let fullName = '';
    let rawAvatar = '';

    // 1. Lấy handle từ thanh điều hướng
    for (const a of document.querySelectorAll('nav a[href^="/@"], header a[href^="/@"]')) {
      const m = a.getAttribute('href')?.match(/^\/@([A-Za-z0-9._]+)\/?$/);
      if (m) {
        username = m[1];
        const img = a.querySelector('img');
        if (img?.src) rawAvatar = img.src;
        break;
      }
    }

    // 2. Lấy ảnh đại diện trên thanh "Có gì mới? / What's new?" hoặc theo alt username
    if (username && !rawAvatar) {
      for (const img of document.querySelectorAll('img[alt], img[src*="cdninstagram"], img[src*="fbcdn"]')) {
        const alt = (img.getAttribute('alt') || '').toLowerCase();
        if (alt.includes(username.toLowerCase())) {
          rawAvatar = img.src;
          break;
        }
      }
    }
    if (!rawAvatar) {
      // Khung soạn nhanh đầu trang luôn đặt avatar của chủ tài khoản ngay đầu dòng
      const promptEl = findButtonByText(document, ['có gì mới', "what's new", 'bắt đầu thread', 'start a thread'], 'starts');
      if (promptEl) {
        let cur = promptEl;
        for (let i = 0; i < 5 && cur && !rawAvatar; i++, cur = cur.parentElement) {
          const img = cur.querySelector('img[src*="cdninstagram"], img[src*="fbcdn"]');
          if (img?.src) rawAvatar = img.src;
        }
      }
    }

    // 3. Quét Relay JSON trong trang
    const html = document.documentElement?.innerHTML || '';
    if (uid) {
      const reUid = new RegExp(`"(?:pk|id)":"${uid}"[^{}]{0,700}`, 'g');
      for (const chunk of html.match(reUid) || []) {
        username ||= decodeJsonStr(chunk.match(/"username":"([^"]+)"/)?.[1] || '');
        fullName ||= decodeJsonStr(chunk.match(/"full_name":"([^"]*)"/)?.[1] || '');
        rawAvatar ||= decodeJsonStr(chunk.match(/"profile_pic_url":"([^"]+)"/)?.[1] || '');
      }
    }
    if (username && (!rawAvatar || !fullName)) {
      const escUser = username.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const reUser = new RegExp(`"username":"${escUser}"[^{}]{0,700}`, 'g');
      for (const chunk of html.match(reUser) || []) {
        fullName ||= decodeJsonStr(chunk.match(/"full_name":"([^"]*)"/)?.[1] || '');
        rawAvatar ||= decodeJsonStr(chunk.match(/"profile_pic_url":"([^"]+)"/)?.[1] || '');
      }
    }

    // 4. Tải trang /@username cùng origin nếu vẫn thiếu avatar / tên
    if (username && (!rawAvatar || !fullName)) {
      try {
        const pHtml = await (await fetch(`${location.origin}/@${username}`, { credentials: 'include' })).text();
        const ogImg = pHtml.match(/<meta[^>]+property="og:image"[^>]+content="([^"]+)"/i)?.[1];
        if (ogImg && !rawAvatar) rawAvatar = new DOMParser().parseFromString(ogImg, 'text/html').documentElement.textContent;
        const ogTitle = pHtml.match(/<meta[^>]+property="og:title"[^>]+content="([^"]+)"/i)?.[1];
        if (ogTitle && !fullName) {
          const cleanT = new DOMParser().parseFromString(ogTitle, 'text/html').documentElement.textContent;
          fullName = cleanT.split('(@')[0].replace(/•.*$/, '').trim();
        }
        if (!rawAvatar) {
          const pm = pHtml.match(/"profile_pic_url":"([^"]+)"/);
          if (pm?.[1]) rawAvatar = decodeJsonStr(pm[1]);
        }
      } catch { /* bỏ qua */ }
    }

    const handle = username ? `@${username}` : (uid ? `@threads_${uid}` : '@threads');
    const avatar = await toAvatarDataUrl(rawAvatar);
    return {
      ok: true,
      id: uid,
      username: username || uid || 'threads',
      handle,
      fullName: fullName || handle,
      avatar,
      profileUrl: username ? `${location.origin}/@${username}` : `${location.origin}/`,
    };
  }

  function findComposerTrigger() {
    // 1. Nút Tạo (+) trên thanh điều hướng trái / dưới hoặc nút nổi góc phải
    const createSelectors = [
      '[role="button"][aria-label="Tạo"]',
      '[role="button"][aria-label="Create"]',
      '[role="button"][aria-label="Thread mới"]',
      '[role="button"][aria-label="New thread"]',
      'svg[aria-label="Tạo"]',
      'svg[aria-label="Create"]',
      'svg[aria-label="Thread mới"]',
      'svg[aria-label="New thread"]',
    ];
    for (const sel of createSelectors) {
      for (const node of document.querySelectorAll(sel)) {
        const btn = node.matches?.('[role="button"], button, a') ? node : (node.closest?.('[role="button"], button, a') || node.parentElement);
        if (btn && visible(btn)) return btn;
      }
    }

    // 2. Thanh soạn nhanh "Có gì mới? / What's new? / Bắt đầu thread..." ở đầu bảng tin
    const promptBtn = findButtonByText(document, ['có gì mới', "what's new", 'bắt đầu thread', 'start a thread', 'tạo', 'create'], 'starts');
    if (promptBtn) return promptBtn;

    for (const el of document.querySelectorAll('span, div')) {
      if (el.children.length > 1 || !visible(el)) continue;
      const t = norm(el.textContent);
      if (t === 'có gì mới?' || t === "what's new?" || t === 'bắt đầu thread...' || t === 'start a thread...') {
        return el.closest('[role="button"], button, [tabindex="0"]') || el;
      }
    }
    return null;
  }

  function resolveComposerScope(box) {
    const dlg = box.closest?.('[role="dialog"]');
    if (dlg) return dlg;
    let cur = box.parentElement;
    while (cur && cur !== document.body && cur.tagName !== 'MAIN') {
      const btns = [...cur.querySelectorAll('[role="button"], button')].filter(visible);
      if (btns.some((b) => ['đăng', 'post'].includes(extractBtnLabel(b)))) return cur;
      cur = cur.parentElement;
    }
    return document;
  }

  function isPostSubmitEnabled(b, scope) {
    if (!b || !visible(b)) return false;
    if (b.getAttribute('aria-disabled') === 'true' || b.disabled) return false;
    const st = getComputedStyle(b);
    if (st.pointerEvents === 'none' || parseFloat(st.opacity || '1') < 0.5) return false;
    if (scope && scope !== document && scope.querySelector('[role="progressbar"]')) return false;
    return true;
  }

  /** Đăng bài mới trên Threads */
  async function post({ text = '', media = [], autoSubmit = false, jobId } = {}) {
    try {
      await waitFor(() => document.querySelector('nav, header, [role="button"], svg[aria-label], [href*="/login"]'), 12000);
      const err = checkLogin();
      if (err) return { ok: false, error: err };
      await jitter(700, 1300);

      const findOpenComposerBox = () => (
        [...document.querySelectorAll('[role="dialog"] [contenteditable="true"][role="textbox"], [role="dialog"] [contenteditable="true"][data-lexical-editor="true"]')]
          .filter(visible).pop()
        || [...document.querySelectorAll('[contenteditable="true"][role="textbox"], [contenteditable="true"][data-lexical-editor="true"]')]
          .filter(visible).pop()
      );

      let box = findOpenComposerBox();
      if (!box) {
        const trigger = await waitFor(findComposerTrigger, 20000);
        if (!trigger) return { ok: false, error: 'Không tìm thấy nút Tạo bài trên Threads (hãy kiểm tra đã đăng nhập threads.com)' };
        click(trigger);

        box = await waitFor(findOpenComposerBox, 8000);
        if (!box) {
          // Dự phòng gọi .click() nguyên bản hoặc phím tắt mở khung tạo bài của Threads
          trigger.click?.();
          box = await waitFor(findOpenComposerBox, 7000);
        }
      }
      if (!box) return { ok: false, error: 'Không mở được khung soạn bài Threads' };
      const dialog = resolveComposerScope(box);
      await jitter(450, 900);

      reportProgress(jobId, 'Đang điền nội dung và tải ảnh/video');
      if (text) {
        const typed = await typeInto(box, text);
        if (!typed) return { ok: false, error: 'Không điền được nội dung vào ô soạn bài Threads' };
      }

      if (media?.length) {
        const files = [];
        for (let i = 0; i < media.length; i++) files.push(await dataUrlToFile(media[i], i));
        const dt = new DataTransfer();
        files.forEach((f) => dt.items.add(f));

        const input = dialog.querySelector('input[type="file"]')
          || [...document.querySelectorAll('input[type="file"]')].find((i) => !i.accept || /image|video/.test(i.accept));
        if (input) {
          input.files = dt.files;
          input.dispatchEvent(new Event('change', { bubbles: true }));
        } else {
          placeCaretInLexical(box);
          box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
        }
        await sleep(2500 + files.length * 1400);
      }

      if (/https?:\/\//.test(text)) await sleep(3500);

      if (!autoSubmit) {
        watchManual(() => !document.contains(box), jobId);
        return { ok: true, manual: true };
      }

      reportProgress(jobId, 'Đang chờ Threads sẵn sàng đăng');
      const findSubmitBtn = () => {
        const scope = resolveComposerScope(box);
        const btns = [...scope.querySelectorAll('[role="button"], button')]
          .filter((b) => ['đăng', 'post'].includes(extractBtnLabel(b)) && isPostSubmitEnabled(b, scope));
        return btns.pop() || null;
      };

      const postBtn = await waitFor(findSubmitBtn, media?.length ? 75000 : 20000);
      if (!postBtn) return { ok: false, error: 'Không tìm thấy nút Đăng khả dụng trên hộp thoại Threads' };

      await jitter(500, 1000);
      reportProgress(jobId, 'Đang gửi bài và chờ Threads xác nhận');
      click(postBtn);

      let closed = await waitFor(() => !document.contains(box), 4000, 350);
      if (!closed && document.contains(postBtn) && isPostSubmitEnabled(postBtn, resolveComposerScope(box))) {
        postBtn.click();
      }
      closed = closed || await waitFor(() => !document.contains(box), 45000, 600);
      if (!closed) return { ok: false, error: 'Đã bấm Đăng nhưng hộp thoại Threads chưa đóng' };
      await sleep(2000);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: 'Lỗi Threads: ' + e.message };
    }
  }

  /** Lấy danh sách link bài mới trên trang cá nhân Threads */
  async function collectPosts({ max = 5, username = '' } = {}) {
    await waitFor(() => document.querySelector('a[href*="/post/"], nav, header'), 10000);
    await sleep(1500);

    let targetUser = norm(username).replace(/^@/, '');
    if (location.pathname === '/' || !location.pathname.startsWith('/@')) {
      const prof = await getProfile();
      if (prof.ok && prof.handle?.startsWith('@')) {
        targetUser ||= norm(prof.username).replace(/^@/, '');
        const navLink = document.querySelector(`a[href="/${prof.handle}"], a[href="/${prof.handle}/"]`);
        if (navLink) {
          click(navLink);
          await waitFor(() => location.pathname.startsWith('/@') && document.querySelector('a[href*="/post/"]'), 8000);
          await sleep(1500);
        }
      }
    } else {
      targetUser ||= norm(location.pathname.match(/^\/@([^/?#]+)/)?.[1] || '');
    }

    const out = [];
    for (let i = 0; i < 6 && out.length < max; i++) {
      for (const a of document.querySelectorAll('a[href*="/post/"]')) {
        const m = a.href.match(/https?:\/\/[^/]+\/@([^/?#]+)\/post\/([A-Za-z0-9_-]+)/);
        if (!m) continue;
        if (targetUser && !targetUser.startsWith('threads') && norm(m[1]) !== targetUser) continue;
        const cleanLink = `${location.origin}/@${m[1]}/post/${m[2]}`;
        if (!out.includes(cleanLink)) out.push(cleanLink);
        if (out.length >= max) break;
      }
      if (out.length >= max) break;
      window.scrollBy(0, 900);
      await sleep(1100);
    }
    return { ok: true, links: out };
  }

  function findThreadsReplyButtons() {
    const out = [];
    const seen = new Set();
    const pushBtn = (b) => {
      if (b && !seen.has(b) && visible(b)) {
        seen.add(b);
        out.push(b);
      }
    };
    for (const node of document.querySelectorAll(
      'svg[aria-label="Trả lời"], svg[aria-label="Reply"], [role="button"][aria-label="Trả lời"], [role="button"][aria-label="Reply"], button[aria-label="Trả lời"], button[aria-label="Reply"]',
    )) {
      const btn = node.matches?.('[role="button"], button') ? node : (node.closest?.('[role="button"], button') || node.parentElement);
      pushBtn(btn);
    }
    for (const t of document.querySelectorAll('svg title')) {
      if (/^(trả lời|reply)$/i.test(norm(t.textContent))) {
        const btn = t.closest?.('[role="button"], button');
        pushBtn(btn);
      }
    }
    return out;
  }

  function extractCommentItemFromReplyBtn(replyBtn) {
    let container = replyBtn;
    for (let up = 0; up < 15 && container?.parentElement && container.parentElement !== document.body; up++) {
      container = container.parentElement;
      const postLinks = [...container.querySelectorAll('a[href*="/post/"]')];
      if (!postLinks.length) continue;
      // Gộp theo mã bài /post/CODE duy nhất (vì 1 bình luận thường có 2-3 thẻ <a> cùng trỏ tới 1 CODE: thời gian, ảnh đính kèm, lượt xem)
      const codes = new Map();
      for (const a of postLinks) {
        const m = a.href.match(/\/@([^/?#]+)\/post\/([A-Za-z0-9_-]+)/) || a.href.match(/\/post\/([A-Za-z0-9_-]+)/);
        if (m) {
          const code = m[2] || m[1];
          const userFromPost = m[2] ? m[1] : '';
          if (code && !codes.has(code)) codes.set(code, userFromPost);
        }
      }
      if (codes.size > 1) break; // Đã leo lên khối cha chứa nhiều bình luận khác nhau
      if (codes.size === 1) {
        const [[postCode, userFromPost]] = [...codes.entries()];
        const userLinks = [...container.querySelectorAll('a[href^="/@"]')];
        const author = userFromPost || (userLinks[0]?.getAttribute('href') || '').replace(/^\/@|\/.*$/g, '');
        if (author) return { container, postCode, author };
      }
    }
    return null;
  }

  /** Tự động quét & trả lời comment theo từ khoá trên 1 bài Threads */
  async function autoReply({ rules = [], skipIds = [], selfHandle = '', maxReplies = 8 } = {}) {
    try {
      await waitFor(() => document.querySelector('a[href*="/post/"], nav, header, [href*="/login"]'), 10000);
      const err = checkLogin();
      if (err) return { ok: false, error: err };
      await sleep(2200);

      const currentPostMatch = location.pathname.match(/\/(@[^/]+)\/post\/([A-Za-z0-9_-]+)/)
        || location.pathname.match(/\/post\/([A-Za-z0-9_-]+)/);
      const ownerHandle = norm(selfHandle || (currentPostMatch?.[2] ? currentPostMatch[1] : '') || '').replace(/^@/, '');
      const rootCode = (currentPostMatch?.[2] || currentPostMatch?.[1] || '').trim();
      const skip = new Set(skipIds);
      const triedThisRun = new Set();
      const replied = [];
      let foundComments = 0;

      // Cuộn nhẹ để tải danh sách bình luận bên dưới bài gốc
      window.scrollBy(0, 480);
      await sleep(1400);
      window.scrollTo(0, 0);
      await sleep(500);

      for (let pass = 0; pass < 3 && replied.length < maxReplies; pass++) {
        const replyBtns = findThreadsReplyButtons();
        let actedInPass = false;

        for (const replyBtn of replyBtns) {
          if (replied.length >= maxReplies) break;
          if (!document.contains(replyBtn)) continue;

          const info = extractCommentItemFromReplyBtn(replyBtn);
          if (!info) continue;
          const { container, postCode, author } = info;

          if (!postCode || postCode === rootCode) continue; // Bỏ qua chính bài viết gốc trên đầu
          if (triedThisRun.has(postCode)) continue;
          triedThisRun.add(postCode);
          if (ownerHandle && norm(author) === ownerHandle) continue; // Không tự trả lời chính mình

          foundComments++;
          if (skip.has(postCode)) continue;

          const textSpans = [...container.querySelectorAll('span[dir="auto"], div[dir="auto"]')]
            .filter((el) => !el.querySelector('span[dir="auto"], div[dir="auto"]'))
            .map((el) => (el.textContent || '').trim())
            .filter((t) => t
              && norm(t) !== norm(author)
              && norm(t) !== '@' + norm(author)
              && !/^\d+\s*(giờ|phút|giây|ngày|tuần|h|m|s|d|w)$/i.test(t)
              && !/^(trả lời|reply|thích|like|chia sẻ|share|\d+)$/i.test(t));
          const commentText = [...new Set(textSpans)].join(' ').trim();
          if (!commentText) continue;

          const low = norm(commentText);
          const rule = rules.find((r) => !r.keywords.length || r.keywords.some((k) => k && low.includes(norm(k))));
          if (!rule) continue;

          const pool = (Array.isArray(rule.replies) && rule.replies.length ? rule.replies : [rule.reply || '']).filter(Boolean);
          const rawTpl = pool.length ? pool[Math.floor(Math.random() * pool.length)] : '';
          const replyContent = rawTpl
            .replace(/\{name\}/g, author ? '@' + author : 'bạn')
            .replace(/\{([^{}]*\|[^{}]*)\}/g, (_, g) => { const o = g.split('|'); return o[Math.floor(Math.random() * o.length)]; });
          const images = Array.isArray(rule.images) ? rule.images : (rule.image ? [rule.image] : []);
          if (!replyContent && !images.length) continue;

          const beforeBoxes = new Set(document.querySelectorAll('[contenteditable="true"]'));
          click(replyBtn);

          const box = await waitFor(() => {
            const dlgBox = [...document.querySelectorAll('[role="dialog"] [contenteditable="true"][role="textbox"], [role="dialog"] [contenteditable="true"][data-lexical-editor="true"]')]
              .filter(visible).pop();
            if (dlgBox) return dlgBox;
            return [...document.querySelectorAll('[contenteditable="true"][role="textbox"], [contenteditable="true"][data-lexical-editor="true"]')]
              .filter((el) => visible(el) && !beforeBoxes.has(el)).pop() || null;
          }, 10000);
          if (!box) continue;

          const scope = resolveComposerScope(box);
          await jitter(400, 800);

          if (replyContent) {
            const okType = await typeInto(box, replyContent);
            if (!okType && !images.length) continue;
          }

          if (images.length) {
            const dt = new DataTransfer();
            for (let i = 0; i < images.length; i++) dt.items.add(await dataUrlToFile(images[i], i));
            const inputs = [...scope.querySelectorAll('input[type="file"]')];
            const fInput = inputs[inputs.length - 1]
              || [...document.querySelectorAll('input[type="file"]')].find((i) => !i.accept || /image|video/.test(i.accept));
            if (fInput) {
              if (images.length > 1 && !fInput.multiple) throw new Error('Khung trả lời này chỉ hỗ trợ 1 ảnh. Hãy giảm số ảnh trong mẫu trả lời.');
              fInput.files = dt.files;
              fInput.dispatchEvent(new Event('change', { bubbles: true }));
            } else {
              placeCaretInLexical(box);
              box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
            }
            await sleep(3200);
          }

          await jitter(600, 1200);

          const postBtn = await waitFor(() => {
            const curScope = resolveComposerScope(box);
            const btns = [...curScope.querySelectorAll('[role="button"], button')]
              .filter((b) => !b.querySelector('svg') || norm(b.innerText || '').length > 0)
              .filter((b) => ['đăng', 'post', 'trả lời', 'reply'].includes(extractBtnLabel(b)) && isPostSubmitEnabled(b, curScope));
            return btns.pop() || null;
          }, images.length ? 45000 : 12000);
          if (!postBtn) continue;

          click(postBtn);
          let closedReply = await waitFor(() => !document.contains(box), 3500, 350);
          if (!closedReply && document.contains(postBtn)) postBtn.click();
          const sentOk = closedReply || await waitFor(() => !document.contains(box), 30000);
          if (!sentOk) continue;

          skip.add(postCode);
          replied.push({ id: postCode, author: author ? '@' + author : 'người dùng', withImage: !!images.length });
          actedInPass = true;
          await jitter(3500, 6500);
          break; // Quét lại DOM tươi ở vòng kế tiếp sau khi modal đóng
        }

        if (!actedInPass) {
          window.scrollBy(0, 650);
          await sleep(1000);
        }
      }

      return { ok: true, replied, foundComments };
    } catch (e) {
      return { ok: false, error: 'Lỗi auto-reply Threads: ' + e.message };
    }
  }

  window.__threadskit = { getProfile, post, collectPosts, autoReply };
})();
