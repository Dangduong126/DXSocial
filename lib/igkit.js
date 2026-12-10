// IG Kit – Bộ giả lập thao tác trên www.instagram.com (Đăng bài Feed & Đăng/Share lên Tin Story)
// Chạy trong isolated world của extension.
(() => {
  if (window.__igkit) return;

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
    const target = el.closest?.('button, [role="button"], a') || el;
    target.scrollIntoView?.({ block: 'center' });
    const r = target.getBoundingClientRect?.();
    if (r && r.width > 0 && r.height > 0) {
      const cx = Math.round(r.left + r.width / 2);
      const cy = Math.round(r.top + r.height / 2);
      const evInit = { bubbles: true, cancelable: true, view: window, clientX: cx, clientY: cy, screenX: cx, screenY: cy, button: 0, buttons: 1 };
      if (typeof PointerEvent === 'function') {
        target.dispatchEvent(new PointerEvent('pointerdown', { ...evInit, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
      }
      target.dispatchEvent(new MouseEvent('mousedown', evInit));
      if (typeof PointerEvent === 'function') {
        target.dispatchEvent(new PointerEvent('pointerup', { ...evInit, buttons: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
      }
      target.dispatchEvent(new MouseEvent('mouseup', { ...evInit, buttons: 0 }));
      target.dispatchEvent(new MouseEvent('click', { ...evInit, buttons: 0, detail: 1 }));
    } else {
      target.click();
    }
  }

  function extractVisibleText(el) {
    if (!el) return '';
    const inner = norm(el.innerText || '');
    if (inner && inner.length <= 50 && !inner.includes('\n')) return inner;
    const leaves = [...(el.querySelectorAll?.('span, div') || [])]
      .filter((s) => !s.children.length)
      .map((s) => norm(s.textContent))
      .filter(Boolean);
    const uniq = [...new Set(leaves)];
    if (uniq.length === 1 && uniq[0].length <= 50) return uniq[0];
    return '';
  }

  function findClickableByText(root, labels, mode = 'eq') {
    const nodes = [...root.querySelectorAll('button, [role="button"], a, span, div')].filter((el) => {
      if (!visible(el)) return false;
      if (el.tagName === 'DIV' || el.tagName === 'SPAN') {
        if (el.children.length > 2) return false;
      }
      return true;
    });
    for (const el of nodes) {
      const l = norm(el.getAttribute('aria-label') || extractVisibleText(el) || el.textContent);
      if (!l || l.length > 80) continue;
      const hit = labels.some((k) => (mode === 'eq' ? l === k : mode === 'starts' ? l.startsWith(k) : l.includes(k)));
      if (hit) return el.closest('button, [role="button"], a') || el;
    }
    return null;
  }

  function getActiveDialog() {
    const dialogs = [...document.querySelectorAll('[role="dialog"]')].filter(visible);
    return dialogs.length ? dialogs[dialogs.length - 1] : null;
  }

  /** Tìm nút chữ ("Tiếp / Next / Chia sẻ / Share") trên thanh tiêu đề góc phải của hộp thoại Instagram (không bấm nhầm mũi tên chuyển ảnh hay nút Stories nền) */
  function findDialogHeaderButton(dlg, labels) {
    if (!dlg) return null;
    const dlgRect = dlg.getBoundingClientRect();
    const candidates = [...dlg.querySelectorAll('button, [role="button"]')]
      .filter((b) => visible(b) && b.getAttribute('aria-disabled') !== 'true' && !b.disabled);

    // Ưu tiên 1: Nút có chữ hiển thị nằm ở thanh header phía trên hộp thoại (top < 115px tính từ đỉnh hộp thoại)
    const headerHits = candidates.filter((b) => {
      const txt = extractVisibleText(b);
      if (!labels.includes(txt)) return false;
      const r = b.getBoundingClientRect();
      return (r.top - dlgRect.top) < 115;
    });
    if (headerHits.length) {
      headerHits.sort((a, b) => b.getBoundingClientRect().left - a.getBoundingClientRect().left);
      return headerHits[0];
    }

    // Ưu tiên 2: Bất kỳ nút nào có chữ hiển thị trực tiếp (không lấy nút icon chỉ có aria-label="Next" dùng để trượt ảnh carousel)
    const textHits = candidates.filter((b) => labels.includes(extractVisibleText(b)));
    return textHits.length ? textHits[0] : null;
  }

  async function dataUrlToFile(dataUrl, i) {
    const blob = await (await fetch(dataUrl)).blob();
    const ext = (blob.type.split('/')[1] || 'jpg').replace('jpeg', 'jpg');
    return new File([blob], `ig_${Date.now()}_${i}.${ext}`, { type: blob.type || 'image/jpeg' });
  }

  /** Trích khung hình từ dataUrl ảnh hoặc video để vẽ lên khung Story 9:16 */
  function loadDrawableMedia(dataUrl) {
    return new Promise((resolve, reject) => {
      if (String(dataUrl || '').startsWith('data:video/')) {
        const vid = document.createElement('video');
        vid.muted = true;
        vid.playsInline = true;
        vid.preload = 'auto';
        const timer = setTimeout(() => reject(new Error('Quá thời gian đọc khung hình video cho Story')), 12000);
        vid.onloadeddata = () => {
          vid.currentTime = Math.min(0.5, (vid.duration || 1) * 0.25);
        };
        vid.onseeked = () => {
          clearTimeout(timer);
          resolve({ el: vid, width: vid.videoWidth || 1080, height: vid.videoHeight || 1080 });
        };
        vid.onerror = () => {
          clearTimeout(timer);
          reject(new Error('Không đọc được video nguồn cho Story'));
        };
        vid.src = dataUrl;
        return;
      }
      const img = new Image();
      img.onload = () => resolve({ el: img, width: img.width || 1080, height: img.height || 1080 });
      img.onerror = () => reject(new Error('Không đọc được ảnh nguồn cho Story'));
      img.src = dataUrl;
    });
  }

  /** Tự lấy ảnh đại diện của một bài đăng / Reel Instagram bất kỳ khi người dùng dán link bài viết để share lên Tin */
  async function fetchPostImageAsDataUrl(postUrl) {
    const html = await (await fetch(postUrl, { credentials: 'include' })).text();
    const rawOg = html.match(/<meta[^>]+property="og:image"[^>]+content="([^"]+)"/i)?.[1]
      || html.match(/"display_url"\s*:\s*"([^"]+)"/)?.[1];
    if (!rawOg) throw new Error('Không lấy được ảnh từ link bài viết Instagram này (hãy kiểm tra link hoặc chọn ảnh trực tiếp)');
    const cleanUrl = rawOg.includes('\\u0026') || rawOg.includes('\\/')
      ? decodeJsonStr(rawOg)
      : new DOMParser().parseFromString(rawOg, 'text/html').documentElement.textContent;
    const blob = await (await fetch(cleanUrl)).blob();
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(fr.result);
      fr.onerror = () => reject(new Error('Không tải được tệp ảnh của bài viết Instagram'));
      fr.readAsDataURL(blob);
    });
  }

  /** Vẽ ảnh Story 1080x1920 chuẩn 9:16 JPEG tự động (nền mờ + ảnh chính + khung chữ/link nếu có) */
  async function composeStoryImage(dataUrl, caption = '', linkText = '') {
    const src = await loadDrawableMedia(dataUrl);
    const W = 1080;
    const H = 1920;
    const cv = document.createElement('canvas');
    cv.width = W;
    cv.height = H;
    const ctx = cv.getContext('2d');

    // Nền gradient ấm + ảnh phóng mờ lấp đầy khung 9:16
    const grad = ctx.createLinearGradient(0, 0, W, H);
    grad.addColorStop(0, '#231915');
    grad.addColorStop(1, '#120e0c');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);

    ctx.save();
    ctx.filter = 'blur(38px) brightness(0.55)';
    const bgScale = Math.max(W / src.width, H / src.height);
    ctx.drawImage(src.el, (W - src.width * bgScale) / 2, (H - src.height * bgScale) / 2, src.width * bgScale, src.height * bgScale);
    ctx.restore();

    // Ảnh chính căn giữa bo góc
    const pad = 56;
    const maxW = W - pad * 2;
    const maxH = caption ? H * 0.62 : H * 0.78;
    const sc = Math.min(maxW / src.width, maxH / src.height);
    const dw = src.width * sc;
    const dh = src.height * sc;
    const dx = (W - dw) / 2;
    const dy = caption ? 200 : (H - dh) / 2;

    ctx.save();
    ctx.beginPath();
    ctx.roundRect(dx, dy, dw, dh, 36);
    ctx.clip();
    ctx.drawImage(src.el, dx, dy, dw, dh);
    ctx.restore();

    // Hộp chữ chú thích trên Story
    let nextY = dy + dh + 64;
    if (caption) {
      ctx.font = '600 40px "Segoe UI", sans-serif';
      const words = caption.split(/\s+/);
      const lines = [];
      let cur = '';
      for (const w of words) {
        const test = cur ? cur + ' ' + w : w;
        if (ctx.measureText(test).width > W - 180) {
          if (cur) lines.push(cur);
          cur = w;
        } else cur = test;
      }
      if (cur) lines.push(cur);
      const showLines = lines.slice(0, 5);
      const boxH = showLines.length * 56 + 56;
      ctx.fillStyle = 'rgba(20, 16, 14, 0.78)';
      ctx.beginPath();
      ctx.roundRect(70, nextY, W - 140, boxH, 28);
      ctx.fill();

      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      showLines.forEach((ln, idx) => {
        ctx.fillText(ln, W / 2, nextY + 52 + idx * 54);
      });
      nextY += boxH + 34;
    }

    if (linkText) {
      const pillTxt = '🔗 ' + linkText.replace(/^https?:\/\/(www\.)?/, '').slice(0, 38);
      ctx.font = '700 34px "Segoe UI", sans-serif';
      const tw = Math.min(W - 160, ctx.measureText(pillTxt).width + 80);
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.roundRect((W - tw) / 2, Math.min(nextY, H - 200), tw, 76, 38);
      ctx.fill();
      ctx.fillStyle = '#e06d3b';
      ctx.textAlign = 'center';
      ctx.fillText(pillTxt, W / 2, Math.min(nextY, H - 200) + 50);
    }

    const jpegDataUrl = cv.toDataURL('image/jpeg', 0.92);
    return new Promise((resolve, reject) => {
      cv.toBlob((blob) => {
        if (!blob) return reject(new Error('Không tạo được ảnh Story'));
        resolve({
          file: new File([blob], `story_${Date.now()}.jpg`, { type: 'image/jpeg' }),
          dataUrl: jpegDataUrl,
        });
      }, 'image/jpeg', 0.92);
    });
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

  async function typeCaption(box, text) {
    if (!text) return true;
    click(box);
    box.focus();
    await sleep(250);
    if (box.tagName === 'TEXTAREA' || box.tagName === 'INPUT') {
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box), 'value')?.set;
      if (setter) setter.call(box, text);
      else box.value = text;
      box.dispatchEvent(new Event('input', { bubbles: true }));
      box.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }

    placeCaretInLexical(box);
    await sleep(180);
    const probe = norm(text.split('\n').find((l) => norm(l).length > 0) || text).slice(0, 12);
    const hasProbe = () => !probe || norm(box.innerText || box.textContent).includes(probe);

    try {
      const dt = new DataTransfer();
      dt.setData('text/plain', text);
      box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    } catch { /* bỏ qua */ }
    await sleep(500);
    if (hasProbe()) return true;

    placeCaretInLexical(box);
    try { document.execCommand('insertText', false, text); } catch { /* bỏ qua */ }
    await sleep(400);
    if (hasProbe()) return true;

    placeCaretInLexical(box);
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (lines[i]) {
        box.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertText', data: lines[i] }));
      }
      if (i < lines.length - 1) {
        box.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertParagraph' }));
      }
    }
    await sleep(400);
    return hasProbe();
  }

  async function captureFileInputViaButton(triggerBtn) {
    if (!triggerBtn) return null;
    for (const old of document.querySelectorAll('input[data-igpilot-captured]')) {
      old.removeAttribute('data-igpilot-captured');
    }
    if (document.documentElement?.dataset) document.documentElement.dataset.igpilotArmFileClick = '1';
    try {
      click(triggerBtn);
      const captured = await waitFor(() => document.querySelector('input[data-igpilot-captured="1"]'), 2200, 150);
      if (captured) return captured;
      triggerBtn.click?.();
      return await waitFor(() => document.querySelector('input[data-igpilot-captured="1"]'), 1800, 150);
    } finally {
      if (document.documentElement?.dataset) delete document.documentElement.dataset.igpilotArmFileClick;
    }
  }

  async function uploadStoryViaMainWorld(jpegDataUrl, caption = '') {
    return new Promise((resolve) => {
      let done = false;
      const finish = (val) => {
        if (done) return;
        done = true;
        window.removeEventListener('igpilot:storyUploadRes', onRes);
        resolve(val);
      };
      const onRes = () => {
        try {
          const raw = document.documentElement?.dataset?.igpilotStoryRes || '{}';
          delete document.documentElement.dataset.igpilotStoryRes;
          finish(JSON.parse(raw));
        } catch (e) {
          finish({ ok: false, error: e.message });
        }
      };
      window.addEventListener('igpilot:storyUploadRes', onRes);
      setTimeout(() => finish({ ok: false, error: 'Hết thời gian chờ tải Story' }), 35000);
      document.documentElement.dataset.igpilotStoryReq = JSON.stringify({
        dataUrl: jpegDataUrl,
        width: 1080,
        height: 1920,
        caption,
      });
      window.dispatchEvent(new CustomEvent('igpilot:storyUploadReq'));
    });
  }

  function checkLogin() {
    if (/\/accounts\/login/.test(location.pathname) || document.querySelector('input[name="username"]')) {
      return 'Chưa đăng nhập Instagram trên trình duyệt này. Hãy mở instagram.com đăng nhập trước.';
    }
    return null;
  }

  async function dismissPopups() {
    for (let i = 0; i < 2; i++) {
      const b = findClickableByText(document, ['lúc khác', 'not now', ' để sau', 'hủy', 'cancel']);
      if (b && b.closest('[role="dialog"]')) { click(b); await sleep(600); }
    }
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

  /** Đọc đầy đủ thông tin + avatar base64 của tài khoản Instagram đang đăng nhập */
  async function getProfile({ uid = '' } = {}) {
    await waitFor(() => document.querySelector('nav a, [role="navigation"] a, input[name="username"]'), 8000);
    const err = checkLogin();
    if (err) return { ok: false, error: err };

    let username = '';
    let fullName = '';
    let rawAvatar = '';
    const badSlugs = new Set(['explore', 'reels', 'direct', 'accounts', 'stories', 'p', 'reel', 'challenge']);

    // 1. Quét trên thanh điều hướng DOM
    const links = [...document.querySelectorAll('nav a[href^="/"], [role="navigation"] a[href^="/"], a[href^="/"]')];
    for (const a of links) {
      const img = a.querySelector('img');
      const m = a.getAttribute('href')?.match(/^\/([A-Za-z0-9._]{2,30})\/?$/);
      if (m && !badSlugs.has(m[1]) && img) {
        username = m[1];
        rawAvatar = img.src || '';
        break;
      }
    }

    if (!username) {
      for (const img of document.querySelectorAll('img[alt]')) {
        const alt = img.getAttribute('alt') || '';
        const m = alt.match(/Ảnh đại diện của ([A-Za-z0-9._]+)/i) || alt.match(/([A-Za-z0-9._]+)'s profile picture/i);
        if (m) {
          username = m[1];
          rawAvatar = img.src || rawAvatar;
          break;
        }
      }
    }

    // 2. Quét trong Relay JSON của trang
    const html = document.documentElement?.innerHTML || '';
    if (uid) {
      const reUid = new RegExp(`"(?:id|pk)":"${uid}"[^{}]{0,600}`, 'g');
      for (const chunk of html.match(reUid) || []) {
        username ||= decodeJsonStr(chunk.match(/"username":"([^"]+)"/)?.[1] || '');
        fullName ||= decodeJsonStr(chunk.match(/"full_name":"([^"]*)"/)?.[1] || '');
        rawAvatar ||= decodeJsonStr(chunk.match(/"profile_pic_url":"([^"]+)"/)?.[1] || '');
      }
    }
    if (!username || !rawAvatar) {
      const viewerChunk = html.match(/"viewer":\{[^{}]{0,900}/)?.[0] || '';
      if (viewerChunk) {
        username ||= decodeJsonStr(viewerChunk.match(/"username":"([^"]+)"/)?.[1] || '');
        fullName ||= decodeJsonStr(viewerChunk.match(/"full_name":"([^"]*)"/)?.[1] || '');
        rawAvatar ||= decodeJsonStr(viewerChunk.match(/"profile_pic_url":"([^"]+)"/)?.[1] || '');
      }
    }

    // 3. Gọi endpoint nội bộ của Instagram Web nếu đã biết username để lấy ảnh HD & tên đầy đủ
    if (username && (!rawAvatar || !fullName)) {
      try {
        const r = await fetch(`https://www.instagram.com/api/v1/users/web_profile_info/?username=${encodeURIComponent(username)}`, {
          credentials: 'include',
          headers: { 'X-IG-App-ID': '936619743392459' },
        });
        if (r.ok) {
          const j = await r.json();
          const u = j?.data?.user;
          if (u) {
            fullName ||= u.full_name || '';
            rawAvatar = u.profile_pic_url_hd || u.profile_pic_url || rawAvatar;
          }
        }
      } catch { /* bỏ qua */ }
    }

    const avatar = await toAvatarDataUrl(rawAvatar);
    return {
      ok: true,
      id: uid,
      username: username || (uid ? `ig_${uid}` : 'instagram'),
      fullName: fullName || (username ? `@${username}` : 'Instagram'),
      avatar,
      profileUrl: username ? `https://www.instagram.com/${username}/` : 'https://www.instagram.com/',
    };
  }

  /** Đăng bài Feed Instagram (1 hoặc nhiều ảnh / video + caption) */
  async function postFeed({ text = '', media = [], autoSubmit = false, jobId } = {}) {
    try {
      await waitFor(() => document.querySelector('nav, [role="navigation"], svg[aria-label], input[name="username"]'), 10000);
      const err = checkLogin();
      if (err) return { ok: false, error: err };
      if (!media?.length) return { ok: false, error: 'Instagram yêu cầu ít nhất 1 ảnh hoặc video để đăng bài' };

      await sleep(1200);
      await dismissPopups();

      // Mở nút Tạo / Create (+)
      const createBtn = await waitFor(() => {
        const svg = document.querySelector('svg[aria-label="Bài viết mới"], svg[aria-label="New post"], svg[aria-label="Tạo"], svg[aria-label="Create"]');
        if (svg) return svg.closest('a, button, [role="button"], [role="link"]') || svg.parentElement;
        return findClickableByText(document, ['tạo', 'create', 'bài viết mới', 'new post']);
      }, 20000);
      if (!createBtn) return { ok: false, error: 'Không tìm thấy nút Tạo bài viết (+) trên Instagram' };
      reportProgress(jobId, 'Đang mở khung soạn và tải ảnh/video');
      click(createBtn);
      await sleep(900);

      // Nếu hiện menu con "Bài viết / Post" (khi nút Tạo gộp Bài viết / Video trực tiếp / Thước phim) thì bấm vào "Bài viết / Post"
      if (!getActiveDialog()) {
        const subPost = [...document.querySelectorAll('a, [role="link"], [role="menuitem"], [role="button"], button')]
          .filter(visible)
          .find((el) => ['bài viết', 'post'].includes(extractVisibleText(el)));
        if (subPost) {
          click(subPost);
          await sleep(900);
        }
      }

      let fileInput = await waitFor(() => {
        const dlg = getActiveDialog();
        return (dlg && dlg.querySelector('input[type="file"]'))
          || document.querySelector('[role="dialog"] input[type="file"], input[type="file"][accept*="image"]');
      }, 6000);

      if (!fileInput) {
        const dlg = getActiveDialog() || document;
        const pickBtn = findClickableByText(dlg, ['chọn từ máy tính', 'select from computer', 'chọn từ thiết bị', 'select from device'], 'has');
        if (pickBtn) fileInput = await captureFileInputViaButton(pickBtn);
      }
      if (!fileInput) return { ok: false, error: 'Không tìm thấy ô tải tệp lên của Instagram' };

      const files = [];
      for (let i = 0; i < media.length; i++) files.push(await dataUrlToFile(media[i], i));
      const dt = new DataTransfer();
      files.forEach((f) => dt.items.add(f));
      fileInput.files = dt.files;
      fileInput.dispatchEvent(new Event('input', { bubbles: true }));
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(2200 + files.length * 900);

      const findCaptionInDialog = (dlg) => dlg?.querySelector?.(
        '[aria-label*="Viết chú thích"], [aria-label*="Write a caption"], [contenteditable="true"][role="textbox"], textarea',
      ) || null;

      // Tự tắt thông báo phụ "Video hiện được chia sẻ dưới dạng thước phim -> OK" nếu xuất hiện
      const dismissOkNotice = async () => {
        const dlg = getActiveDialog();
        if (!dlg) return;
        const okBtn = findClickableByText(dlg, ['ok']);
        if (okBtn && !findDialogHeaderButton(dlg, ['tiếp', 'next', 'chia sẻ', 'share'])) {
          click(okBtn);
          await sleep(600);
        }
      };

      // Vượt qua tuần tự màn hình Cắt ảnh (Crop) -> Chỉnh sửa / Bộ lọc (Edit) -> Viết chú thích (Share)
      // Lưu ý: fileInput cũ bị Instagram gỡ khỏi DOM ngay sau khi chọn ảnh nên phải luôn lấy getActiveDialog() động!
      reportProgress(jobId, 'Đang xử lý bước cắt ảnh và bộ lọc');
      for (let step = 0; step < 4; step++) {
        await dismissOkNotice();
        const dlg = await waitFor(getActiveDialog, 8000, 300);
        if (!dlg) break;
        if (findDialogHeaderButton(dlg, ['chia sẻ', 'share']) || findCaptionInDialog(dlg)) break;

        const nextBtn = await waitFor(() => {
          const d = getActiveDialog();
          return d && findDialogHeaderButton(d, ['tiếp', 'next']);
        }, 12000, 350);
        if (!nextBtn) break;

        const headSnap = norm(dlg.innerText || '').slice(0, 90);
        click(nextBtn);

        const moved = await waitFor(() => {
          const d = getActiveDialog();
          if (!d) return true;
          if (findDialogHeaderButton(d, ['chia sẻ', 'share']) || findCaptionInDialog(d)) return true;
          return norm(d.innerText || '').slice(0, 90) !== headSnap;
        }, 2000, 300);

        if (!moved && document.contains(nextBtn)) {
          nextBtn.click();
          await sleep(1200);
        } else {
          await jitter(900, 1500);
        }
      }

      const shareDialog = await waitFor(getActiveDialog, 8000, 300) || document;
      const capBox = await waitFor(() => findCaptionInDialog(getActiveDialog() || shareDialog), 10000, 350);
      if (capBox && text) {
        reportProgress(jobId, 'Đang điền chú thích và hashtag');
        await typeCaption(capBox, text);
        await jitter(600, 1100);
      }

      if (!autoSubmit) {
        watchManual(() => !getActiveDialog(), jobId);
        return { ok: true, manual: true };
      }

      const shareBtn = await waitFor(() => {
        const d = getActiveDialog();
        return d && findDialogHeaderButton(d, ['chia sẻ', 'share']);
      }, 12000, 350);
      if (!shareBtn) return { ok: false, error: 'Không tìm thấy nút Chia sẻ (Share) trên góc phải hộp thoại Instagram' };

      reportProgress(jobId, 'Đang chia sẻ bài viết và chờ Instagram tải xong');
      click(shareBtn);
      await sleep(1200);
      if (document.contains(shareBtn)) {
        const dCheck = getActiveDialog();
        if (dCheck && findCaptionInDialog(dCheck)) shareBtn.click();
      }

      // Chờ Instagram hoàn tất màn hình "Đang chia sẻ..." sang "Đã chia sẻ bài viết / Post shared" hoặc tự đóng hộp thoại
      const done = await waitFor(() => {
        const d = getActiveDialog();
        if (!d) return true;
        const txt = norm(d.innerText || document.body.innerText || '');
        return /đã chia sẻ bài viết|đã chia sẻ thước phim|your post has been shared|your reel has been shared|post shared|reel shared/i.test(txt);
      }, 90000, 800);
      if (!done) return { ok: false, error: 'Đã bấm Chia sẻ nhưng chưa nhận được xác nhận hoàn tất từ Instagram' };
      await sleep(2200);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: 'Lỗi Instagram: ' + e.message };
    }
  }

  /** Đăng / Share lên Tin (Story) Instagram trên giao diện Mobile Web (kèm lớp cứu hộ Web API cùng phiên) */
  async function postStory({ media = [], postUrl = '', caption = '', linkText = '', autoSubmit = false, jobId } = {}) {
    try {
      await waitFor(() => document.querySelector('nav, header, main, svg[aria-label], input[name="username"]'), 10000);
      const err = checkLogin();
      if (err) return { ok: false, error: err };

      let srcDataUrl = media?.[0] || '';
      if (!srcDataUrl && postUrl && /instagram\.com\/(p|reel|tv)\//i.test(postUrl)) {
        reportProgress(jobId, 'Đang lấy ảnh từ bài viết Instagram để dựng Tin');
        srcDataUrl = await fetchPostImageAsDataUrl(postUrl);
      }
      if (!srcDataUrl) return { ok: false, error: 'Cần chọn ảnh hoặc dán link bài viết Instagram (/p/… hoặc /reel/…) để đưa lên Tin' };

      await sleep(1400);
      await dismissPopups();

      reportProgress(jobId, 'Đang dựng ảnh Story 9:16 và chuẩn bị đăng Tin');
      const { file: storyFile, dataUrl: storyJpegDataUrl } = await composeStoryImage(srcDataUrl, caption, linkText);

      // Mở đúng thẻ input[type="file"] dành riêng cho Tin (Story)
      // Ưu tiên nút Tạo (+) -> chọn "Tin / Story" trước (vì nếu tài khoản đang có sẵn Tin trong 24h, bấm avatar "Tin của bạn" sẽ mở xem Tin cũ thay vì tạo Tin mới)
      let storyInput = null;

      const plusSvg = document.querySelector('svg[aria-label="Tạo"], svg[aria-label="Create"], svg[aria-label="Bài viết mới"], svg[aria-label="New post"]');
      const plusBtn = plusSvg ? (plusSvg.closest('button, [role="button"], a') || plusSvg.parentElement) : null;
      if (plusBtn) {
        click(plusBtn);
        await sleep(750);
        const subStory = await waitFor(() => (
          [...document.querySelectorAll('a, [role="link"], [role="menuitem"], [role="button"], button, span')]
            .filter(visible)
            .find((el) => ['tin', 'story'].includes(extractVisibleText(el)))
        ), 3000, 250);
        if (subStory) {
          storyInput = await captureFileInputViaButton(subStory.closest('a, button, [role="button"]') || subStory);
        }
      }

      if (!storyInput && !/\/create\/story/i.test(location.pathname)) {
        const findYourStoryTrigger = () => {
          const storySvg = document.querySelector('svg[aria-label*="thêm vào tin" i], svg[aria-label*="add to story" i], svg[aria-label="Tin"], svg[aria-label="Story"]');
          if (storySvg) return storySvg.closest('button, [role="button"], a') || storySvg.parentElement;
          return findClickableByText(document, ['thêm vào tin', 'add to story', 'tin của bạn', 'your story']);
        };
        const yourStoryBtn = await waitFor(findYourStoryTrigger, 5000, 350);
        if (yourStoryBtn) {
          storyInput = await captureFileInputViaButton(yourStoryBtn);
        }
      }

      if (storyInput) {
        const dt = new DataTransfer();
        dt.items.add(storyFile);
        storyInput.files = dt.files;
        storyInput.dispatchEvent(new Event('input', { bubbles: true }));
        storyInput.dispatchEvent(new Event('change', { bubbles: true }));
        await sleep(3200);
      }

      if (!autoSubmit) {
        if (storyInput || /\/create\/story/i.test(location.pathname)) {
          watchManual(() => !/\/create\/story/i.test(location.pathname) && !findClickableByText(document, ['thêm vào tin của bạn', 'add to your story'], 'has'), jobId);
          return { ok: true, manual: true };
        }
        return { ok: false, error: 'Chưa mở được khung xem trước Tin ở chế độ thủ công – hãy chọn chế độ Tự bấm "Thêm vào tin của bạn" để đăng Tin trực tiếp' };
      }

      let addStoryBtn = null;
      if (storyInput || /\/create\/story/i.test(location.pathname)) {
        addStoryBtn = await waitFor(
          () => findClickableByText(document, ['thêm vào tin của bạn', 'add to your story', 'chia sẻ lên tin', 'share to story', 'tin của bạn', 'your story'], 'has'),
          9500,
          350,
        );
      }

      if (addStoryBtn && /\/create\/story/i.test(location.pathname)) {
        reportProgress(jobId, 'Đang bấm Thêm vào tin của bạn và chờ hoàn tất');
        click(addStoryBtn);
        const uploaded = await waitFor(() => !/\/create\/story/i.test(location.pathname), 35000, 600);
        if (uploaded) {
          await sleep(2500);
          return { ok: true };
        }
      }

      // Hoàn tất trực tiếp trên phiên Web cùng origin (rupload_igphoto + configure_to_story)
      reportProgress(jobId, 'Đang đăng Tin (Story) trực tiếp qua phiên Instagram');
      const apiRes = await uploadStoryViaMainWorld(storyJpegDataUrl, '');
      if (apiRes?.ok) {
        await sleep(1800);
        return { ok: true };
      }

      return { ok: false, error: apiRes?.error || 'Không đăng được Tin (Story) lên Instagram' };
    } catch (e) {
      return { ok: false, error: 'Lỗi Story Instagram: ' + e.message };
    }
  }

  window.__igkit = { getProfile, postFeed, postStory };
})();
