// FB Kit – bộ thao tác giao diện Facebook. Được inject vào tab facebook.com (isolated world).
// Mọi hàm public trả về { ok, ... } – không throw ra ngoài.
(() => {
  if (window.__fbkit) return;

  /* ---------------- tiện ích ---------------- */
  function reportProgress(jobId, stage) {
    if (jobId) chrome.runtime.sendMessage({ action: 'jobProgress', jobId, stage }).catch(() => {});
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const jitter = (a, b) => sleep(a + Math.random() * (b - a));
  const norm = (s) => (s || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const visible = (el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';

  async function waitFor(fn, timeout = 20000, step = 400) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      try { const v = fn(); if (v) return v; } catch { /* bỏ qua */ }
      await sleep(step);
    }
    return null;
  }

  const labelOf = (el) => norm(el.getAttribute('aria-label') || el.textContent);

  /** Tìm nút theo nhãn (aria-label hoặc text). mode: 'eq' | 'starts' | 'has' */
  function findButton(root, labels, mode = 'eq') {
    const btns = [...root.querySelectorAll('[role="button"], button, [role="link"]')].filter(visible);
    for (const b of btns) {
      const l = labelOf(b);
      if (!l || l.length > 100) continue;
      if (labels.some((k) => (mode === 'eq' ? l === k : mode === 'starts' ? l.startsWith(k) : l.includes(k)))) return b;
    }
    return null;
  }

  const enabled = (b) => b && b.getAttribute('aria-disabled') !== 'true' && !b.disabled;

  function click(el) {
    el.scrollIntoView({ block: 'center' });
    for (const t of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) el.dispatchEvent(new MouseEvent(t, { bubbles: true }));
    el.click();
  }

  async function dataUrlToFile(dataUrl, i) {
    const blob = await (await fetch(dataUrl)).blob();
    const ext = (blob.type.split('/')[1] || 'bin').replace('jpeg', 'jpg');
    return new File([blob], `media_${Date.now()}_${i}.${ext}`, { type: blob.type });
  }

  async function typeInto(box, text) {
    box.focus();
    await sleep(300);
    const probe = norm(text.split('\n')[0]).slice(0, 15);
    // Dán (paste) giữ nguyên xuống dòng; nếu editor không nhận thì gõ bằng insertText
    const dt = new DataTransfer();
    dt.setData('text/plain', text);
    box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    await sleep(700);
    if (probe && !norm(box.textContent).includes(probe)) {
      const lines = text.split('\n');
      for (let i = 0; i < lines.length; i++) {
        if (lines[i]) document.execCommand('insertText', false, lines[i]);
        if (i < lines.length - 1) {
          box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, shiftKey: true, bubbles: true, cancelable: true }));
          await sleep(60);
        }
      }
      await sleep(400);
    }
    return !probe || norm(box.textContent).includes(probe);
  }

  function pressEnter(box) {
    const o = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true };
    box.dispatchEvent(new KeyboardEvent('keydown', o));
    box.dispatchEvent(new KeyboardEvent('keypress', o));
    box.dispatchEvent(new KeyboardEvent('keyup', o));
  }

  async function attachFiles(scope, dataUrls, openLabels = []) {
    if (!dataUrls?.length) return true;
    const files = [];
    for (let i = 0; i < dataUrls.length; i++) files.push(await dataUrlToFile(dataUrls[i], i));
    const findInput = () => [...scope.querySelectorAll('input[type="file"]')].find((i) => !i.accept || /image|video/.test(i.accept));
    let input = findInput();
    if (!input && openLabels.length) {
      const b = findButton(scope, openLabels, 'has');
      if (b) { click(b); input = await waitFor(findInput, 6000); }
    }
    if (input) {
      if (files.length > 1 && !input.multiple) throw new Error('Khung đính kèm này chỉ hỗ trợ 1 ảnh. Hãy giảm số ảnh đã chọn.');
      const dt = new DataTransfer();
      files.forEach((f) => dt.items.add(f));
      input.files = dt.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    } else {
      // Phương án dự phòng: dán file vào ô soạn thảo
      const box = scope.querySelector('[contenteditable="true"]');
      if (!box) return false;
      const dt = new DataTransfer();
      files.forEach((f) => dt.items.add(f));
      box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }
    await sleep(2500 + files.length * 1500);
    return true;
  }

  function checkSession() {
    if (/\/(login|checkpoint)/.test(location.pathname) || document.querySelector('form[action*="/login"]')) {
      return 'Chưa đăng nhập Facebook hoặc tài khoản đang bị checkpoint';
    }
    return null;
  }

  // Theo dõi chế độ thủ công: báo về background khi người dùng đã bấm Đăng xong
  function watchManual(isDone, jobId) {
    const iv = setInterval(() => {
      if (isDone()) {
        clearInterval(iv);
        setTimeout(() => chrome.runtime.sendMessage({ action: 'manualDone', jobId }).catch(() => {}), 2500);
      }
    }, 1000);
  }

  /* ---------------- ĐĂNG BÀI ---------------- */
  const COMPOSER_TRIGGERS = [
    'bạn viết gì đi', 'viết gì đó', 'write something', 'bạn đang nghĩ gì', "what's on your mind",
    'tạo bài viết công khai', 'create a public post', 'tạo bài viết', 'create post',
  ];
  const POST_LABELS = ['đăng', 'post', 'đăng bài', 'chia sẻ ngay', 'share now'];
  const NEXT_LABELS = ['tiếp', 'next', 'tiếp tục', 'continue'];

  function canonicalPostUrl(href) {
    try {
      const url = new URL(href, location.href);
      if (!/(^|\.)facebook\.com$/.test(url.hostname) || url.searchParams.has('comment_id') || url.searchParams.has('reply_comment_id')) return '';
      const group = url.pathname.match(/^\/groups\/([^/]+)\/(?:posts|permalink)\/([^/]+)/);
      const post = url.pathname.match(/^\/([^/]+)\/posts\/([^/]+)/);
      if (group) return `https://www.facebook.com/groups/${group[1]}/posts/${group[2]}/`;
      if (post) return `https://www.facebook.com/${post[1]}/posts/${post[2]}/`;
      const groupMulti = url.pathname.match(/^\/groups\/([^/]+)\/?$/) && url.searchParams.get('multi_permalinks');
      if (groupMulti) return `https://www.facebook.com/groups/${url.pathname.match(/^\/groups\/([^/]+)/)[1]}/posts/${encodeURIComponent(groupMulti)}/`;
      if (url.searchParams.has('story_fbid') && url.searchParams.has('id')) {
        return `https://www.facebook.com/permalink.php?story_fbid=${encodeURIComponent(url.searchParams.get('story_fbid'))}&id=${encodeURIComponent(url.searchParams.get('id'))}`;
      }
    } catch { /* Không phải liên kết bài viết */ }
    return '';
  }

  const cleanText = (s) => norm((s || '').replace(/[\u200B-\u200D\uFEFF]/g, ''));

  const POST_REACTION_SET = new Set([
    'thích', 'like', 'bỏ thích', 'gỡ thích', 'gỡ like', 'remove like', 'unlike', 'đã thích', 'liked',
    'yêu thích', 'love', 'thương thương', 'care', 'haha', 'wow', 'buồn', 'sad', 'phẫn nộ', 'angry',
  ]);
  const POST_PEER_RE = /\b(comment|bình luận|chia sẻ|share)\b|^(gửi|send)\b/i;

  function isCommentArticle(el) {
    return /^(bình luận|comment|phản hồi|reply)/i.test(el?.getAttribute?.('aria-label') || '');
  }

  function isCommentScopedLabel(l) {
    return /\b(comment|reply|bình luận|phản hồi|trả lời)\b/i.test(l || '');
  }

  function isUnlikedPostLabel(l) {
    if (!l || isCommentScopedLabel(l)) return false;
    return ['thích', 'like'].includes(l)
      || /^(thích|like)\s+(dưới tên|as)\b/i.test(l)
      || /^react with like\b/i.test(l)
      || /^(bày tỏ cảm xúc thích|thả cảm xúc thích|thích bài viết)\b/i.test(l);
  }

  function isReactedPostLabel(l) {
    if (!l || isCommentScopedLabel(l)) return false;
    return ['bỏ thích', 'gỡ thích', 'gỡ like', 'remove like', 'unlike', 'đã thích', 'liked', 'yêu thích', 'love', 'thương thương', 'care', 'haha', 'wow', 'buồn', 'sad', 'phẫn nộ', 'angry'].includes(l)
      || /^(bỏ thích|gỡ thích|gỡ cảm xúc|bỏ cảm xúc|thay đổi cảm xúc|remove like|remove reaction|remove love|remove care|remove haha|remove wow|remove sad|remove angry|unlike|change reaction|change like)\b/i.test(l)
      || /^react with (love|care|haha|wow|sad|angry)\b/i.test(l);
  }

  function extractActionLabel(btn) {
    if (!btn) return '';
    const aria = cleanText(btn.getAttribute?.('aria-label') || '');
    if (aria && aria.length <= 160) return aria;
    if (typeof document.createElement === 'function') {
      const inner = cleanText(btn.innerText || '');
      if (inner && inner.length <= 32 && !inner.includes('\n')) return inner;
      if (btn.querySelectorAll) {
        const leaves = [...btn.querySelectorAll('span')]
          .filter((s) => !s.querySelector('span'))
          .map((s) => cleanText(s.textContent))
          .filter(Boolean);
        const uniq = [...new Set(leaves)];
        if (uniq.length === 1 && uniq[0].length <= 32) return uniq[0];
        const joined = uniq.join(' ');
        if (uniq.length <= 2 && joined.length <= 32) return joined;
      }
    }
    const fallback = cleanText(labelOf(btn));
    return fallback.length <= 160 ? fallback : '';
  }

  function isPostLikeButton(btn, allowDialog = false) {
    if (!btn) return false;
    if (!allowDialog && btn.closest?.('[role="dialog"]')) return false;
    const ca = btn.closest?.('[role="article"]');
    if (ca && isCommentArticle(ca)) return false;
    const lbl = extractActionLabel(btn);
    if (!lbl) return false;
    const isReact = isUnlikedPostLabel(lbl) || isReactedPostLabel(lbl) || POST_REACTION_SET.has(lbl);
    if (!isReact || isCommentScopedLabel(lbl)) return false;

    const explicitAria = cleanText(btn.getAttribute?.('aria-label') || '');
    if (explicitAria && (isUnlikedPostLabel(explicitAria) || isReactedPostLabel(explicitAria))) {
      // Các nhãn mới dạng "React with Like to <Author>'s post" hoặc aria-label="Like" (không nằm trong comment) đã xác định trực tiếp nút cảm xúc bài viết
      let p = btn.parentElement;
      for (let i = 0; i < 8 && p && p !== document.body; i++, p = p.parentElement) {
        const rect = p.getBoundingClientRect?.();
        if (rect && rect.height > 110) break;
        const peers = [...p.querySelectorAll('[role="button"], button')];
        if (peers.length > 14) break;
        if (peers.some((x) => x !== btn && /^(phản hồi|trả lời|reply)\b/.test(extractActionLabel(x)))) return false;
      }
      return true;
    }

    let row = btn.parentElement;
    for (let i = 0; i < 14 && row && row !== document.body; i++, row = row.parentElement) {
      const rect = row.getBoundingClientRect?.();
      if (rect && rect.height > 120) break;
      const allBtns = [...row.querySelectorAll('[role="button"], button')];
      if (allBtns.length < 2) continue;
      const leafBtns = allBtns.filter((p) => !allBtns.some((o) => o !== p && p.contains?.(o)));
      if (leafBtns.length < 2) continue;
      if (leafBtns.length > 14) break;
      const peerLabels = leafBtns
        .filter((p) => p !== btn && !btn.contains?.(p) && !p.contains?.(btn))
        .map(extractActionLabel)
        .filter(Boolean);
      if (peerLabels.some((s) => /^(phản hồi|trả lời|reply)\b/.test(s))) return false;
      if (peerLabels.some((s) => POST_PEER_RE.test(s))) return true;
    }
    return false;
  }

  function hasComposerTrigger(el) {
    for (const b of el.querySelectorAll?.('[role="button"], [role="textbox"]') || []) {
      const l = labelOf(b);
      if (l && l.length < 90 && COMPOSER_TRIGGERS.some((k) => l.startsWith(k))) return true;
    }
    return false;
  }

  function collectFeedPostCards() {
    if (typeof document.createElement !== 'function') {
      const cards = [];
      for (const article of document.querySelectorAll('[role="article"]')) {
        if (!isCommentArticle(article)) cards.push(article);
      }
      return cards;
    }

    const cards = [];
    const rawLikes = [...document.querySelectorAll('[role="button"], button')].filter((b) => isPostLikeButton(b, false));
    const likeBtns = rawLikes.filter((b) => !rawLikes.some((o) => o !== b && o.contains?.(b)));

    for (const article of document.querySelectorAll('[role="article"]')) {
      if (isCommentArticle(article) || article.closest?.('[role="dialog"]')) continue;
      if (article.getAttribute('aria-busy') === 'true') continue;
      const hasPostSignal = likeBtns.some((b) => article.contains(b))
        || [...article.querySelectorAll('a[href]')].some((a) => !!canonicalPostUrl(a.href));
      if (hasPostSignal) cards.push(article);
    }

    // Trên giao diện Facebook Comet mới, thẻ bài viết trong Nhóm thường bỏ role="article" và nút Thích dùng text thay vì aria-label
    for (const btn of likeBtns) {
      if (cards.some((c) => c.contains?.(btn))) continue;
      let card = btn;
      while (card.parentElement && card.parentElement !== document.body) {
        const parent = card.parentElement;
        if (parent.matches?.('[role="feed"], [role="main"], [role="complementary"], [role="banner"], [role="navigation"]')) break;
        if (parent.querySelector?.('[role="feed"]')) break;
        if (likeBtns.filter((b) => parent.contains(b)).length > 1) break;
        if (hasComposerTrigger(parent)) break;
        card = parent;
        if (card.hasAttribute?.('aria-posinset')) break;
      }
      if (card && card !== document.body && !cards.includes(card)) cards.push(card);
    }
    return cards;
  }

  function postUrlDedupeKey(url) {
    const gm = url.match(/\/groups\/[^/]+\/posts\/([^/?#]+)/i);
    return gm ? `gp:${gm[1]}` : url;
  }

  function postCandidates() {
    const out = [];
    for (const article of collectFeedPostCards()) {
      const byKey = new Map();
      for (const anchor of article.querySelectorAll('a[href]')) {
        const closestArt = anchor.closest?.('[role="article"]');
        if (closestArt && closestArt !== article) continue;
        const url = canonicalPostUrl(anchor.href);
        if (url) {
          const key = postUrlDedupeKey(url);
          if (!byKey.has(key)) byKey.set(key, url);
        }
      }
      // Multiple distinct post links may be a shared/quoted post: do not guess which to act on.
      if (byKey.size === 1) out.push({ article, url: [...byKey.values()][0] });
    }
    return out;
  }

  function groupSlugMatches(locGroup, url) {
    if (!locGroup) return true;
    const m = url.match(/^https:\/\/www\.facebook\.com\/groups\/([^/]+)\/posts\//i);
    if (!m) return false;
    const urlGroup = m[1];
    if (urlGroup.toLowerCase() === locGroup.toLowerCase()) return true;
    return /^\d+$/.test(locGroup) !== /^\d+$/.test(urlGroup);
  }

  function buildAuthorVariants(actorName) {
    const out = new Set();
    for (const part of String(actorName || '').split('||')) {
      const n = cleanText(part);
      if (!n || ['cá nhân', 'trang cá nhân'].includes(n) || /^uid\s+\d+$/i.test(n)) continue;
      out.add(n);
      const stripped = cleanText(n.replace(/\s*\([^)]*\)\s*$/, ''));
      if (stripped && stripped.length >= 2) out.add(stripped);
    }
    return [...out];
  }

  function articleMatchesAuthorAndText(article, expectedText, authorVariants) {
    const firstLine = cleanText((expectedText || '').split('\n').find((l) => cleanText(l).length > 0) || expectedText).slice(0, 80);
    const bodyNorm = cleanText(article.innerText || article.textContent || '');
    if (firstLine && !bodyNorm.includes(firstLine)) return false;

    const authors = Array.isArray(authorVariants) ? authorVariants : buildAuthorVariants(authorVariants);
    if (!authors.length) return false;

    const authorLinks = [...article.querySelectorAll('h2 a, h3 a, h4 a, strong a, [data-ad-rendering-role="profile_name"], [data-ad-rendering-role="profile_name"] a, a[href*="/user/"], a[role="link"] strong, span a[role="link"], a[role="link"][aria-label]')];
    return authorLinks.some((a) => {
      const closestArt = a.closest?.('[role="article"]');
      if (closestArt && closestArt !== article) return false;
      const raw = cleanText(a.textContent || a.getAttribute?.('aria-label') || '');
      if (!raw) return false;
      return authors.some((au) => raw === au || (au.length >= 3 && (raw.startsWith(au + ' ') || raw.startsWith(au + ' ·'))));
    });
  }

  function isCardStillPosting(card) {
    if (typeof document.createElement !== 'function') return false;
    const head = cleanText((card.innerText || '').slice(0, 260));
    if (/\b(đang đăng|đang tải lên|posting|uploading)\b/i.test(head)) return true;
    const btns = [...card.querySelectorAll('[role="button"], button')].filter(visible);
    return !btns.some((b) => {
      const l = extractActionLabel(b);
      return isUnlikedPostLabel(l) || isReactedPostLabel(l)
        || ['bình luận', 'viết bình luận', 'comment', 'leave a comment'].includes(l)
        || /^(bình luận|comment)\s+(dưới tên|as|on)\b/.test(l);
    });
  }

  function findCreatedPost(before, text, actorName, beforeCards = null) {
    const authors = buildAuthorVariants(actorName);
    const group = location.pathname.match(/^\/groups\/([^/]+)/)?.[1];

    if (typeof document.createElement === 'function' && typeof MouseEvent === 'function') {
      for (const card of collectFeedPostCards().slice(0, 5)) {
        for (const a of card.querySelectorAll('a[role="link"], a[href="#"], span a')) {
          try {
            a.dispatchEvent(new MouseEvent('pointerenter', { bubbles: true }));
            a.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
          } catch { /* bỏ qua */ }
        }
      }
    }

    const candidates = postCandidates().filter(({ article, url }) => {
      if (before.has(url)) return false;
      if (group && !groupSlugMatches(group, url)) return false;
      if (isCardStillPosting(article)) return false;
      return articleMatchesAuthorAndText(article, text, authors);
    });
    if (candidates.length === 1) return candidates[0];

    // Dự phòng trên trình duyệt thực: bài vừa đăng hiện ngay đầu bảng tin nhóm khi chưa gắn kịp permalink hoặc tên hiển thị bị ẩn/khác biệt
    if (candidates.length === 0 && beforeCards && typeof document.createElement === 'function') {
      const firstLine = cleanText((text || '').split('\n').find((l) => cleanText(l).length > 0) || text).slice(0, 80);
      const allCards = collectFeedPostCards();
      const freshCards = allCards.filter((card, idx) => {
        if (beforeCards.has(card)) return false;
        if (isCardStillPosting(card)) return false;
        for (const a of card.querySelectorAll('a[href]')) {
          const u = canonicalPostUrl(a.href);
          if (u && before.has(u)) return false;
        }
        if (articleMatchesAuthorAndText(card, text, authors)) return true;
        if (!firstLine) return false;
        const txt = cleanText(card.innerText || '');
        if (!txt.includes(firstLine)) return false;
        const justNow = /(vừa xong|vài giây|just now|a few seconds|1 phút|\b1\s*m\b)/i.test(txt);
        return justNow || idx === 0;
      });
      if (freshCards.length === 1) {
        let foundUrl = '';
        for (const a of freshCards[0].querySelectorAll('a[href]')) {
          const u = canonicalPostUrl(a.href);
          if (u && !before.has(u)) { foundUrl = u; break; }
        }
        return { article: freshCards[0], url: foundUrl };
      }
    }
    return null;
  }

  function isBlueActiveReaction(btn) {
    if (typeof getComputedStyle !== 'function' || typeof document.createElement !== 'function') return false;
    const nodes = [btn, ...(btn.querySelectorAll?.('span, i, svg') || [])];
    for (const el of nodes) {
      try {
        const m = (getComputedStyle(el).color || '').match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
        if (m) {
          const r = Number(m[1]), b = Number(m[3]);
          if (b >= 210 && b - r >= 110) return true;
        }
      } catch { /* bỏ qua */ }
    }
    return false;
  }

  function readSniffedReact(minAt = 0) {
    if (typeof document.createElement !== 'function') return null;
    const raw = document.documentElement?.dataset?.fbpilotLastReact;
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw);
      if (minAt && parsed.at && parsed.at < minAt) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  async function likePost(article) {
    const isBrowser = typeof document.createElement === 'function';
    const hasReplyPeer = (btn) => {
      let row = btn.parentElement;
      for (let i = 0; i < 10 && row && row !== document.body; i++, row = row.parentElement) {
        const rect = row.getBoundingClientRect?.();
        if (rect && rect.height > 110) break;
        const peers = [...row.querySelectorAll('[role="button"], button')];
        if (peers.length > 14) break;
        if (peers.some((p) => p !== btn && /^(phản hồi|trả lời|reply)\b/.test(extractActionLabel(p)))) return true;
      }
      return false;
    };
    const buttons = () => {
      const candidates = [...article.querySelectorAll('[role="button"], button')].filter((b) => {
        if (!visible(b)) return false;
        const ca = b.closest?.('[role="article"]');
        if (ca && ca !== article && isCommentArticle(ca)) return false;
        return !ca || ca === article || article.contains?.(ca);
      });
      if (!isBrowser) return candidates;
      let matched = candidates.filter((b) => isPostLikeButton(b, true));
      if (!matched.length) {
        // Dự phòng cho nhóm kín tắt bình luận (chỉ còn 1 nút Thích duy nhất trên thanh hành động)
        matched = candidates.filter((b) => {
          if (b.closest?.('[role="banner"], [role="navigation"], [role="complementary"]')) return false;
          const l = extractActionLabel(b);
          if (!l) return false;
          const okLbl = isUnlikedPostLabel(l) || isReactedPostLabel(l);
          return okLbl && !hasReplyPeer(b);
        });
      }
      return matched.filter((b) => !matched.some((o) => o !== b && o.contains?.(b)));
    };
    const isLikeActionBtn = (b) => isUnlikedPostLabel(extractActionLabel(b));
    const isReactedBtn = (b) => {
      const l = extractActionLabel(b);
      return isReactedPostLabel(l)
        || (b.getAttribute('aria-pressed') === 'true' && /thích|like|react|cảm xúc/i.test(l))
        || (isLikeActionBtn(b) && isBlueActiveReaction(b));
    };
    const alreadyReacted = () => buttons().some(isReactedBtn);
    if (isBrowser) {
      await waitFor(() => alreadyReacted() || buttons().find((b) => enabled(b) && isLikeActionBtn(b)), 10000, 350);
    }
    if (alreadyReacted()) return { ok: true, alreadyLiked: true };
    const button = buttons().find((b) => enabled(b) && isLikeActionBtn(b));
    if (!button) {
      const sample = isBrowser
        ? [...new Set([...article.querySelectorAll('[role="button"], button')].filter(visible).map(extractActionLabel).filter(Boolean))].slice(0, 6).join(', ')
        : '';
      return { ok: false, error: 'Không tìm thấy nút Thích của bài vừa đăng' + (sample ? ` (nút: ${sample})` : '') };
    }

    if (!isBrowser) {
      click(button);
      const liked = await waitFor(alreadyReacted, 10000);
      return liked ? { ok: true } : { ok: false, error: 'Đã bấm Thích nhưng chưa xác nhận được kết quả' };
    }

    if (document.documentElement?.dataset) delete document.documentElement.dataset.fbpilotLastReact;
    const clickTs = Date.now();
    const labelBefore = extractActionLabel(button);

    const isConfirmedLiked = () => {
      const sniff = readSniffedReact(clickTs - 200);
      if (sniff?.liked) return true;
      if (document.contains(button)) {
        if (isReactedBtn(button)) return true;
        const now = extractActionLabel(button);
        if (now && now !== labelBefore && !isUnlikedPostLabel(now)) return true;
      }
      return alreadyReacted();
    };

    button.scrollIntoView?.({ block: 'center' });
    await sleep(250);

    // Bước 1: Click chuẩn (tránh bắn MouseEvent ở toạ độ 0,0 làm bộ nhận diện cử chỉ Pressability của nút Cảm xúc huỷ thao tác hoặc bật-tắt kép)
    button.focus?.();
    button.click();
    let liked = await waitFor(isConfirmedLiked, 2200, 250);

    // Bước 2: Nếu nút yêu cầu chuỗi PointerEvent + MouseEvent tại đúng toạ độ tâm thật trên màn hình
    if (!liked && document.contains(button)) {
      const r = button.getBoundingClientRect();
      const cx = Math.round(r.left + r.width / 2);
      const cy = Math.round(r.top + r.height / 2);
      const hit = document.elementFromPoint?.(cx, cy);
      const target = (hit && button.contains(hit)) ? hit : button;
      const evInit = { bubbles: true, cancelable: true, view: window, clientX: cx, clientY: cy, screenX: cx, screenY: cy, button: 0, buttons: 1 };
      if (typeof PointerEvent === 'function') {
        target.dispatchEvent(new PointerEvent('pointerover', { ...evInit, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
        target.dispatchEvent(new PointerEvent('pointerenter', { ...evInit, bubbles: false, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
        target.dispatchEvent(new PointerEvent('pointerdown', { ...evInit, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
      }
      target.dispatchEvent(new MouseEvent('mousedown', evInit));
      await sleep(60);
      if (typeof PointerEvent === 'function') {
        target.dispatchEvent(new PointerEvent('pointerup', { ...evInit, buttons: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
      }
      target.dispatchEvent(new MouseEvent('mouseup', { ...evInit, buttons: 0 }));
      target.dispatchEvent(new MouseEvent('click', { ...evInit, buttons: 0, detail: 1 }));
      liked = await waitFor(isConfirmedLiked, 2600, 250);
    }

    // Bước 3: Dự phòng kích hoạt bằng phím Enter theo chuẩn WAI-ARIA role="button"
    if (!liked && document.contains(button) && typeof KeyboardEvent === 'function') {
      button.focus?.();
      const kInit = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true };
      button.dispatchEvent(new KeyboardEvent('keydown', kInit));
      button.dispatchEvent(new KeyboardEvent('keyup', kInit));
      liked = await waitFor(isConfirmedLiked, 3200, 250);
    }

    return liked ? { ok: true } : { ok: false, error: 'Đã bấm Thích nhưng chưa xác nhận được kết quả' };
  }

  async function afterPostActions({ created, pending, firstComment, autoLike, jobId, relocate, reasonDetail = '' }) {
    const results = [];
    let current = created;
    const baseReason = pending ? 'Bài đang chờ quản trị viên duyệt' : !current ? 'Chưa xác định chắc chắn bài vừa đăng' : '';
    const reason = baseReason && reasonDetail ? `${baseReason} (${reasonDetail})` : baseReason;
    for (const action of ['comment', 'like']) {
      if (action === 'comment' ? !firstComment : !autoLike) continue;
      if (reason) { results.push({ action, ok: false, skipped: true, error: reason }); continue; }
      try {
        reportProgress(jobId, action === 'comment' ? 'Đang gửi bình luận đầu tiên' : 'Đang thích bài vừa đăng');
        if (!document.contains(current.article)) {
          const byUrl = current.url && postCandidates().find((c) => c.url === current.url);
          const refound = byUrl || (typeof relocate === 'function' ? relocate() : null);
          if (refound?.article) current = { ...current, ...refound, url: refound.url || current.url };
        }
        if (!document.contains(current.article)) throw new Error('Bài vừa đăng không còn trong khung hiện tại');
        let result;
        if (action === 'comment') {
          result = await comment({ text: firstComment, autoSubmit: true, jobId, root: current.article });
          if (result?.postUrl && !current.url) current.url = result.postUrl;
        } else {
          result = await likePost(current.article);
        }
        results.push({ action, ...result });
      } catch (error) { results.push({ action, ok: false, error: error.message }); }
    }
    return results;
  }

  function extractComposerAuthor(dialog, box) {
    const skipRe = /^(tạo bài viết|create post|create a public post|tạo bài viết công khai|đăng|post|tiếp|next|nhóm công khai|nhóm riêng tư|public group|private group|chỉ mình tôi|only me|công khai|public|bạn bè|friends|tùy chỉnh|custom|chọn đối tượng|select audience|ẩn danh|đăng ẩn danh|post anonymously|anonymous|thành viên|members|bạn viết gì|viết gì đó|write something|what's on your mind|bạn đang nghĩ gì|đóng|close|quay lại|back|hủy|cancel|quy tắc nhóm|group rules|bài viết của quản trị viên|admin post|hãy viết gì đó|feeling\/activity|cảm xúc\/hoạt động|cảm xúc|photo\/video|ảnh\/video|live video|video trực tiếp|life event|sự kiện trong đời|tag people|gắn thẻ|check in|gif|reel|thước phim|facebook)/i;
    const isBeforeBox = (el) => !box || typeof el.compareDocumentPosition !== 'function' || !!(el.compareDocumentPosition(box) & 4);
    const tiers = [
      'a[role="link"] strong, a[role="link"] span, strong, h3, h4',
      '[role="button"] span[dir="auto"], span[dir="auto"]',
    ];
    for (const sel of tiers) {
      for (const el of dialog.querySelectorAll(sel)) {
        if (!isBeforeBox(el) || el.closest?.('a[href*="/groups/"]')) continue;
        if (el.children?.length > 2) continue;
        const t = (el.textContent || '').replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/\s+/g, ' ').trim();
        if (t && t.length >= 2 && t.length <= 75 && !/^\d+$/.test(t) && !skipRe.test(t)) return t;
      }
    }
    return '';
  }

  function extractNavAuthor() {
    if (typeof document.createElement !== 'function') return '';
    const badPath = /\/(home|watch|marketplace|groups|gaming|friends|bookmarks|notifications|messages|events|memories|saved|feeds|adsmanager|latest|professional_dashboard|login|help|settings)(\.php)?(\/|$)/i;
    const banner = document.querySelector?.('[role="banner"]');
    const profBtn = banner?.querySelector?.('[aria-label^="Trang cá nhân của "], [aria-label^="Tài khoản của "], [aria-label^="Your profile"]');
    if (profBtn) {
      const m = (profBtn.getAttribute('aria-label') || '').match(/^(?:Trang cá nhân của|Tài khoản của|Your profile,?\s*)\s*(.+)$/i);
      if (m?.[1]?.trim() && !/^facebook$/i.test(m[1].trim())) return m[1].trim();
    }
    for (const a of [...document.querySelectorAll('[role="navigation"] a[href^="https://www.facebook.com/"]')].slice(0, 6)) {
      if (badPath.test(a.href)) continue;
      if (/\/profile\.php\?id=|^https:\/\/www\.facebook\.com\/[A-Za-z0-9.]+\/?$/.test(a.href)) {
        const txt = (a.textContent || '').trim();
        if (txt && txt.length >= 2 && txt.length < 70 && !/^facebook$/i.test(txt)) return txt;
      }
    }
    if (!/^\/(groups|events|watch|marketplace|friends|bookmarks|gaming|messages|notifications)/i.test(location.pathname)) {
      const titleName = (document.title || '').replace(/^\(\d+\)\s*/, '').replace(/\s*[|-]\s*Facebook\s*$/i, '').trim();
      if (titleName && titleName.length >= 2 && titleName.length < 75 && !/^facebook$/i.test(titleName)) return titleName;
    }
    return '';
  }

  function readSniffedPost(minAt = 0) {
    if (typeof document.createElement !== 'function') return null;
    const raw = document.documentElement?.dataset?.fbpilotLastPost;
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw);
      if (minAt && parsed.at && parsed.at < minAt) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  async function switchGroupFeedToNewest() {
    if (!/^\/groups\//.test(location.pathname)) return false;
    const sortBtn = findButton(document, ['phù hợp nhất', 'hoạt động mới', 'hoạt động gần đây', 'bài viết nổi bật', 'most relevant', 'recent activity', 'top posts'], 'starts');
    if (!sortBtn) return false;
    click(sortBtn);
    const newestItem = await waitFor(() => {
      const items = [...document.querySelectorAll('[role="menuitem"], [role="menuitemradio"], [role="option"], [role="button"]')].filter(visible);
      return items.find((el) => /^(bài viết mới|mới nhất|new posts|newest)\b/i.test(labelOf(el)));
    }, 3500);
    if (!newestItem) return false;
    click(newestItem);
    await sleep(2200);
    return true;
  }

  async function post({ text = '', media = [], autoSubmit = false, jobId, firstComment = '', autoLike = false, actorName = '' } = {}) {
    try {
      const err = checkSession();
      if (err) return { ok: false, error: err };
      const before = new Set([...document.querySelectorAll('a[href]')].map((a) => canonicalPostUrl(a.href)).filter(Boolean));
      const beforeCards = new Set(collectFeedPostCards());
      const PENDING_RE = /bài viết của bạn đang chờ|đang chờ phê duyệt|chờ quản trị viên|đang chờ quản trị viên|cần quản trị viên|đã gửi cho quản trị viên|pending approval|submitted for approval|waiting for approval/gi;
      const countPendingText = () => ((document.body?.innerText || '').slice(0, 30000).match(PENDING_RE) || []).length;
      const beforePendingCount = countPendingText();

      await jitter(800, 1600);

      const trigger = await waitFor(() => {
        const els = [...document.querySelectorAll('[role="button"], [role="textbox"]')].filter(visible);
        return els.find((el) => { const l = labelOf(el); return l.length < 90 && COMPOSER_TRIGGERS.some((k) => l.startsWith(k)); });
      }, 25000);
      if (!trigger) return { ok: false, error: 'Không thấy ô soạn bài (chưa tham gia nhóm, nhóm khoá đăng bài, hoặc không có quyền với Page)' };
      click(trigger);

      const box = await waitFor(() => [...document.querySelectorAll('[role="dialog"] [contenteditable="true"][role="textbox"]')].filter(visible).pop(), 15000);
      if (!box) return { ok: false, error: 'Không mở được hộp soạn bài' };
      const dialog = box.closest('[role="dialog"]');

      const composerAuthor = extractComposerAuthor(dialog, box);
      const navAuthor = extractNavAuthor();
      const effectiveActor = [composerAuthor, navAuthor, actorName].filter(Boolean).join('||');

      await jitter(500, 1200);

      reportProgress(jobId, 'Đang điền nội dung và đính kèm ảnh/video');
      if (text && !(await typeInto(box, text))) return { ok: false, error: 'Không chèn được nội dung vào ô soạn' };
      if (media.length && !(await attachFiles(dialog, media, ['ảnh/video', 'photo/video']))) return { ok: false, error: 'Không đính kèm được ảnh/video' };
      if (/https?:\/\//.test(text)) await sleep(4000); // chờ link preview

      if (!autoSubmit) {
        watchManual(() => !document.contains(box), jobId);
        return { ok: true, manual: true };
      }

      reportProgress(jobId, 'Đang chờ tải tệp xong để đăng bài');
      let btn = await waitFor(() => { const b = findButton(dialog, POST_LABELS); return enabled(b) && b; }, media.length ? 120000 : 20000);
      if (!btn) {
        const next = findButton(dialog, NEXT_LABELS);
        if (enabled(next)) {
          click(next);
          btn = await waitFor(() => { const d = [...document.querySelectorAll('[role="dialog"]')].pop(); const b = d && findButton(d, POST_LABELS); return enabled(b) && b; }, 20000);
        }
      }
      if (!btn) return { ok: false, error: 'Không tìm thấy nút Đăng (hoặc nút đang bị khoá)' };
      await jitter(600, 1400);

      // Cập nhật lại danh sách thẻ bài & liên kết cũ ngay sát thời điểm bấm Đăng để loại bỏ các bài cũ vừa tải ngầm
      for (const a of document.querySelectorAll('a[href]')) {
        if (dialog.contains(a)) continue;
        const u = canonicalPostUrl(a.href);
        if (u) before.add(u);
      }
      for (const c of collectFeedPostCards()) {
        if (!dialog.contains(c)) beforeCards.add(c);
      }
      if (document.documentElement?.dataset) delete document.documentElement.dataset.fbpilotLastPost;
      const submitTs = Date.now();

      reportProgress(jobId, 'Đang gửi bài và chờ Facebook xác nhận');
      click(btn);

      const closed = await waitFor(() => !document.contains(box), 90000, 700);
      if (!closed) return { ok: false, error: 'Đã bấm Đăng nhưng hộp soạn chưa đóng – có thể bị Facebook chặn' };

      // Kế thừa hướng tiếp cận từ Zoo: bắt trực tiếp postId / permalink từ phản hồi GraphQL story_create của Facebook
      const sniffed = await waitFor(() => readSniffedPost(submitTs - 1000), 3800, 300);
      const hasPendingToast = () => [...document.querySelectorAll('[role="alert"], [aria-live="polite"], [aria-live="assertive"]')]
        .some((el) => /đang chờ phê duyệt|chờ quản trị viên|đang chờ quản trị viên|cần quản trị viên|đã gửi cho quản trị viên|pending approval|submitted for approval|waiting for approval/i.test(el.textContent || ''));

      const needFollow = !!(firstComment || autoLike);

      if (sniffed?.pending || hasPendingToast()) {
        const followUps = await afterPostActions({ created: null, pending: true, firstComment, autoLike, jobId });
        return { ok: true, pending: true, createdUrl: '', followUps };
      }

      if (sniffed?.url || sniffed?.postId || sniffed?.feedbackId) {
        if (needFollow) {
          return { ok: true, pending: false, createdUrl: sniffed.url || '', sniffedPost: sniffed, followUps: [], deferFollowUpsToUrl: true };
        }
        return { ok: true, pending: false, createdUrl: sniffed.url || '', sniffedPost: sniffed, followUps: [] };
      }

      await sleep(1500);

      // Phương án dự phòng DOM tại chỗ khi không bắt được phản hồi story_create
      const bringFeedBelowComposerIntoView = () => {
        if (trigger && document.contains(trigger)) {
          trigger.scrollIntoView({ block: 'start' });
          window.scrollBy?.(0, -70);
        } else {
          window.scrollTo?.(0, 260);
        }
      };
      bringFeedBelowComposerIntoView();
      await sleep(700);

      let scrolledProbe = false;
      let created = await waitFor(() => {
        const found = findCreatedPost(before, text, effectiveActor, beforeCards);
        if (found) return found;
        if (!scrolledProbe) {
          scrolledProbe = true;
          window.scrollBy?.(0, 260);
        }
        return null;
      }, needFollow ? 8500 : 5000, 650);

      if (!created && needFollow && !hasPendingToast() && !(countPendingText() > beforePendingCount)) {
        bringFeedBelowComposerIntoView();
        if (await switchGroupFeedToNewest()) {
          created = await waitFor(() => findCreatedPost(before, text, effectiveActor, beforeCards), 9500, 650);
        } else {
          window.scrollBy?.(0, 320);
          created = await waitFor(() => findCreatedPost(before, text, effectiveActor, beforeCards), 5500, 650);
        }
      }

      const pending = !created && (hasPendingToast() || countPendingText() > beforePendingCount);
      if (pending) created = null;

      let reasonDetail = '';
      if (!created && !pending && needFollow) {
        const cardsNow = collectFeedPostCards();
        const freshNow = cardsNow.filter((c) => !beforeCards.has(c)).length;
        const authorsDbg = buildAuthorVariants(effectiveActor).slice(0, 2).join('/') || 'chưa rõ tên';
        reasonDetail = `thẻ=${cardsNow.length}, thẻ mới=${freshNow}, tác giả=${authorsDbg}`;
      }

      const followUps = await afterPostActions({
        created,
        pending,
        firstComment,
        autoLike,
        jobId,
        relocate: () => findCreatedPost(before, text, effectiveActor, beforeCards),
        reasonDetail,
      });

      let finalUrl = created?.url || followUps.find((f) => f.postUrl)?.postUrl || '';
      if (!finalUrl && created?.article && document.contains(created.article)) {
        for (const a of created.article.querySelectorAll('a[href]')) {
          const u = canonicalPostUrl(a.href);
          if (u && !before.has(u)) { finalUrl = u; break; }
        }
      }
      return { ok: true, pending, createdUrl: finalUrl, followUps };
    } catch (e) {
      return { ok: false, error: 'Lỗi script: ' + e.message };
    }
  }

  /* ---------------- COMMENT ---------------- */
  const COMMENT_BOX = /bình luận|comment|viết câu trả lời|trả lời|phản hồi|reply|answer/i;

  function findCommentBox(root = document) {
    return [...root.querySelectorAll('[contenteditable="true"][role="textbox"]')]
      .filter((b) => visible(b)
        && (!root.matches?.('[role="article"]') || b.closest('[role="article"]') === root)
        && (COMMENT_BOX.test(b.getAttribute('aria-label') || '')
          || COMMENT_BOX.test(b.getAttribute('aria-placeholder') || '')
          || COMMENT_BOX.test(b.getAttribute('placeholder') || '')
          || (root !== document && COMMENT_BOX.test(b.parentElement?.textContent || '')))
        && !b.closest('[role="dialog"][aria-label*="Tạo"], [role="dialog"][aria-label*="Create"]'))[0];
  }

  async function comment({ text = '', media = [], autoSubmit = false, jobId, root = document, isSinglePostPage = false } = {}) {
    let openedModal = null;
    let postUrl = '';
    try {
      const err = checkSession();
      if (err) return { ok: false, error: err };
      await jitter(600, 1200);

      const mainScope = isSinglePostPage && typeof document.createElement === 'function'
        ? (document.querySelector('[role="main"]') || document)
        : null;

      let box = await waitFor(() => findCommentBox(root) || (mainScope && findCommentBox(mainScope)), root === document || isSinglePostPage ? 6500 : 1500);
      if (!box) {
        const oldDialogs = new Set(typeof document.createElement === 'function' ? document.querySelectorAll('[role="dialog"]') : []);
        const findCommentBtnIn = (scope) => findButton(scope, ['viết bình luận', 'leave a comment', 'bình luận', 'comment'])
          || findButton(scope, ['viết bình luận', 'leave a comment', 'bình luận dưới tên', 'comment as'], 'starts')
          || [...scope.querySelectorAll('[role="button"], button')].filter(visible).find((el) => {
            const l = extractActionLabel(el);
            return ['bình luận', 'viết bình luận', 'comment', 'leave a comment'].includes(l) || /^(bình luận|comment)\s+(dưới tên|as)\b/.test(l);
          });
        const b = findCommentBtnIn(root) || (mainScope && findCommentBtnIn(mainScope));
        if (b) {
          click(b);
          // Trên bảng tin Nhóm Facebook, bấm nút "Bình luận" thường mở bài viết trong hộp thoại [role="dialog"] thay vì mở ô inline
          box = await waitFor(() => {
            const inline = findCommentBox(root) || (mainScope && findCommentBox(mainScope));
            if (inline) return inline;
            if (typeof document.createElement === 'function') {
              for (const d of document.querySelectorAll('[role="dialog"]')) {
                if (oldDialogs.has(d) || !visible(d)) continue;
                const inModal = findCommentBox(d);
                if (inModal) { openedModal = d; return inModal; }
              }
              const act = document.activeElement;
              if (act?.isContentEditable && act.getAttribute('role') === 'textbox' && visible(act)) {
                openedModal = act.closest?.('[role="dialog"]') || null;
                if (openedModal && oldDialogs.has(openedModal)) openedModal = null;
                return act;
              }
            }
            return null;
          }, 9000);
        }
      }
      if (!box) return { ok: false, error: 'Không tìm thấy ô bình luận (bài không tồn tại, bị tắt bình luận hoặc không có quyền)' };
      if (openedModal) {
        postUrl = canonicalPostUrl(location.href);
        if (!postUrl) {
          for (const a of openedModal.querySelectorAll('a[href]')) {
            const u = canonicalPostUrl(a.href);
            if (u) { postUrl = u; break; }
          }
        }
      }
      box.scrollIntoView({ block: 'center' });
      await jitter(400, 800);

      reportProgress(jobId, 'Đang điền nội dung và đính kèm ảnh/video');
      if (text && !(await typeInto(box, text))) return { ok: false, error: 'Không chèn được nội dung bình luận' };
      if (media.length) {
        let scope = box;
        for (let i = 0; i < 8 && scope.parentElement && !scope.querySelector('input[type="file"]'); i++) scope = scope.parentElement;
        if (!(await attachFiles(scope, media))) return { ok: false, error: 'Không đính kèm được ảnh bình luận' };
      }
      if (!autoSubmit) {
        watchManual(() => cleanText(box.textContent) === '' || !document.contains(box), jobId);
        return { ok: true, manual: true };
      }
      await jitter(600, 1100);
      reportProgress(jobId, 'Đang gửi bình luận và chờ Facebook xác nhận');
      box.focus();
      pressEnter(box);

      // Nếu sau 1.5s ô bình luận vẫn còn chữ (trình soạn thảo yêu cầu bấm nút mũi tên Gửi), tự động bấm nút Gửi bên cạnh
      let sent = await waitFor(() => !document.contains(box) || cleanText(box.textContent) === '', 1500);
      if (!sent) {
        let wrap = box;
        while (wrap.parentElement && wrap.parentElement.querySelectorAll('[contenteditable="true"][role="textbox"]').length === 1) {
          wrap = wrap.parentElement;
        }
        const sendBtn = wrap.querySelector?.('#focused-state-composer-submit [role="button"]')
          || findButton(wrap, ['bình luận', 'gửi', 'phản hồi', 'comment', 'send', 'submit', 'post', 'reply']);
        if (enabled(sendBtn)) click(sendBtn);
        sent = await waitFor(() => !document.contains(box) || cleanText(box.textContent) === '', 18000);
      }
      if (!sent) return { ok: false, error: 'Đã nhấn gửi nhưng bình luận chưa được xác nhận' };
      await sleep(1400);
      return postUrl ? { ok: true, postUrl } : { ok: true };
    } catch (e) {
      return { ok: false, error: 'Lỗi script: ' + e.message };
    } finally {
      // Nếu vừa mở hộp thoại xem bài viết trên trang feed để bình luận đầu tiên, đóng lại để bước Tự Thích thao tác được trên thẻ bài
      if (openedModal && !isSinglePostPage && root !== document && document.contains(openedModal)) {
        const topClose = typeof document.createElement === 'function'
          ? [...document.querySelectorAll('[aria-label="Đóng"][role="button"], [aria-label="Close"][role="button"]')].filter(visible).pop()
          : null;
        const closeBtn = findButton(openedModal, ['đóng', 'close'])
          || (openedModal.parentElement && findButton(openedModal.parentElement, ['đóng', 'close']))
          || topClose;
        if (closeBtn) click(closeBtn);
        else if (typeof KeyboardEvent === 'function') {
          document.dispatchEvent?.(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
        }
        await waitFor(() => !document.contains(openedModal), 3000);
        await sleep(300);
      }
    }
  }

  /** Thực thi Bình luận đầu tiên & Tự thích trực tiếp trên trang Permalink đơn của bài vừa đăng */
  async function followUpOnPermalink({ firstComment = '', autoLike = false, jobId } = {}) {
    try {
      const err = checkSession();
      if (err) return { ok: false, error: err };

      const getPrimaryPostScope = () => {
        for (const d of [...document.querySelectorAll('[role="dialog"]')].reverse()) {
          if (!visible(d) || /(tạo|create|notifications|thông báo|messenger|chats|đoạn chat)/i.test(d.getAttribute('aria-label') || '')) continue;
          if ([...d.querySelectorAll('[role="button"], button')].some((b) => isPostLikeButton(b, true)) || findCommentBox(d)) return d;
        }
        return collectFeedPostCards()[0] || document.querySelector('[role="main"]') || document.body;
      };

      await waitFor(() => {
        const hasLike = [...document.querySelectorAll('[role="button"], button')].some((b) => visible(b) && isPostLikeButton(b, true));
        const hasCmt = !!findCommentBox(document);
        if (autoLike && firstComment ? (hasLike && hasCmt) : autoLike ? hasLike : (hasCmt || hasLike)) return true;
        const txt = cleanText((document.querySelector('[role="main"]')?.innerText || '').slice(0, 8000));
        return /chờ phê duyệt|chờ quản trị viên|pending approval|pending post|awaiting approval|trang này hiện không hiển thị|this content isn't available/i.test(txt);
      }, 12000, 400);

      const mainTxt = cleanText((document.querySelector('[role="main"]')?.innerText || document.body?.innerText || '').slice(0, 10000));
      const hasActionBtn = [...document.querySelectorAll('[role="button"], button')].some((b) => isPostLikeButton(b, true)) || !!findCommentBox(document);

      if (!hasActionBtn && /chờ phê duyệt|chờ quản trị viên|đang chờ duyệt|cần quản trị viên|pending approval|pending post|awaiting approval|learn_more_about_pending/i.test(mainTxt)) {
        const followUps = await afterPostActions({ created: null, pending: true, firstComment, autoLike, jobId });
        return { ok: true, pending: true, finalUrl: '', followUps };
      }

      if (!hasActionBtn && /trang này hiện không hiển thị|this content isn't available|nội dung này hiện không có|content isn't available right now/i.test(mainTxt)) {
        const isGroupUrl = /^\/groups\//i.test(location.pathname);
        const followUps = await afterPostActions({
          created: null,
          pending: isGroupUrl,
          firstComment,
          autoLike,
          jobId,
          reasonDetail: isGroupUrl ? '' : 'trang bài viết chưa hiển thị',
        });
        return { ok: true, pending: isGroupUrl, finalUrl: '', followUps };
      }

      // Trên trang Permalink đơn của bài vừa đăng (chưa có comment nào), thực hiện Thích trước rồi Bình luận đầu tiên để không lẫn nút Like của comment mới tạo
      const followUps = [];
      for (const action of ['like', 'comment']) {
        if (action === 'comment' ? !firstComment : !autoLike) continue;
        try {
          reportProgress(jobId, action === 'comment' ? 'Đang gửi bình luận đầu tiên' : 'Đang thích bài vừa đăng');
          const scope = getPrimaryPostScope();
          let res;
          if (action === 'comment') {
            res = await comment({ text: firstComment, autoSubmit: true, jobId, root: scope, isSinglePostPage: true });
          } else {
            res = await likePost(scope);
            if (!res.ok && scope.getAttribute?.('role') !== 'dialog') {
              const mainEl = document.querySelector('[role="main"]') || document.body;
              if (mainEl && mainEl !== scope) res = await likePost(mainEl);
            }
          }
          followUps.push({ action, ...res });
        } catch (e) {
          followUps.push({ action, ok: false, error: e.message });
        }
      }

      let finalUrl = canonicalPostUrl(location.href);
      if (!finalUrl) {
        const scope = getPrimaryPostScope();
        for (const a of scope.querySelectorAll?.('a[href]') || []) {
          const u = canonicalPostUrl(a.href);
          if (u) { finalUrl = u; break; }
        }
      }
      return { ok: true, pending: false, finalUrl, followUps };
    } catch (e) {
      return { ok: false, error: 'Lỗi follow-up permalink: ' + e.message };
    }
  }

  /* ---------------- TỰ TRẢ LỜI COMMENT ---------------- */
  function commentArticles() {
    return [...document.querySelectorAll('[role="article"][aria-label]')].filter((a) => /^(bình luận|comment)/i.test(a.getAttribute('aria-label')));
  }

  function commentInfo(a) {
    const link = [...a.querySelectorAll('a[href*="comment_id="]')][0];
    let id = '';
    if (link) { try { const u = new URL(link.href); id = u.searchParams.get('reply_comment_id') || u.searchParams.get('comment_id') || ''; } catch { /* bỏ qua */ } }
    const author = (a.querySelector('a[role="link"] span, span a span')?.textContent || '').trim();
    const text = [...a.querySelectorAll('div[dir="auto"]')].map((d) => d.textContent.trim()).filter(Boolean).join(' ');
    return { id: id || 'h' + Array.from(author + text).reduce((h, c) => ((h << 5) - h + c.charCodeAt(0)) | 0, 0), author, text };
  }

  async function expandComments() {
    // chuyển bộ lọc sang "Tất cả bình luận" nếu có
    const filter = findButton(document, ['phù hợp nhất', 'most relevant', 'mới nhất', 'newest'], 'starts');
    if (filter) {
      click(filter);
      const all = await waitFor(() => findButton(document, ['tất cả bình luận', 'all comments'], 'starts'), 4000);
      if (all) { click(all); await sleep(2500); }
    }
    for (let i = 0; i < 4; i++) {
      const more = findButton(document, ['xem thêm bình luận', 'view more comments', 'xem các bình luận trước', 'view previous comments'], 'starts');
      if (!more) break;
      click(more);
      await sleep(2000);
    }
  }

  async function autoReply({ rules = [], skipIds = [], selfNames = [], maxReplies = 10 } = {}) {
    try {
      const err = checkSession();
      if (err) return { ok: false, error: err };
      await sleep(2500);
      await expandComments();
      const skip = new Set(skipIds);
      const selves = selfNames.map(norm);
      const replied = [];
      const seen = [];
      for (const a of commentArticles()) {
        if (replied.length >= maxReplies) break;
        const c = commentInfo(a);
        if (!c.text || skip.has(c.id)) continue;
        seen.push(c.id);
        if (selves.includes(norm(c.author))) continue;
        const low = norm(c.text);
        const rule = rules.find((r) => !r.keywords.length || r.keywords.some((k) => k && low.includes(norm(k))));
        if (!rule) continue;

        const pool = (Array.isArray(rule.replies) && rule.replies.length ? rule.replies : [rule.reply || '']).filter(Boolean);
        const rawTpl = pool.length ? pool[Math.floor(Math.random() * pool.length)] : '';
        const text = rawTpl
          .replace(/\{name\}/g, c.author.split(' ').pop() || 'bạn')
          .replace(/\{([^{}]*\|[^{}]*)\}/g, (_, g) => { const o = g.split('|'); return o[Math.floor(Math.random() * o.length)]; });
        const images = Array.isArray(rule.images) ? rule.images : (rule.image ? [rule.image] : []);
        if (!text && !images.length) continue;

        const replyBtn = findButton(a, ['phản hồi', 'reply', 'trả lời']);
        if (!replyBtn) continue;
        click(replyBtn);
        const box = await waitFor(() => {
          const act = document.activeElement;
          if (act?.isContentEditable && act.getAttribute('role') === 'textbox') return act;
          return findCommentBox(a.parentElement || document);
        }, 6000);
        if (!box) continue;

        // Khoanh vùng đúng khung soạn phản hồi của bình luận này (không chạm tới ô bình luận khác)
        let wrap = box;
        while (wrap.parentElement && wrap.parentElement.querySelectorAll('[contenteditable="true"][role="textbox"]').length === 1) {
          wrap = wrap.parentElement;
        }

        if (text && !(await typeInto(box, text))) continue;

        if (images.length) {
          const dt = new DataTransfer();
          for (let i = 0; i < images.length; i++) dt.items.add(await dataUrlToFile(images[i], i));
          const fInput = [...wrap.querySelectorAll('input[type="file"]')].find((i) => !i.accept || /image/.test(i.accept));
          if (fInput) {
            if (images.length > 1 && !fInput.multiple) throw new Error('Khung trả lời này chỉ hỗ trợ 1 ảnh. Hãy giảm số ảnh trong mẫu trả lời.');
            fInput.files = dt.files;
            fInput.dispatchEvent(new Event('change', { bubbles: true }));
          } else {
            box.focus();
            box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
          }
          await sleep(3200);
          await waitFor(() => !wrap.querySelector('[role="progressbar"]'), 20000);
        }

        await jitter(600, 1200);
        box.focus();
        pressEnter(box);
        if (images.length) {
          await sleep(1400);
          const sendBtn = findButton(wrap, ['bình luận', 'phản hồi', 'gửi', 'comment', 'reply', 'send']);
          if (enabled(sendBtn)) click(sendBtn);
        }
        await waitFor(() => norm(box.textContent) === '', 12000);
        replied.push({ id: c.id, author: c.author, withImage: !!images.length });
        await jitter(4000, 9000);
      }
      return { ok: true, replied, seen };
    } catch (e) {
      return { ok: false, error: 'Lỗi script: ' + e.message };
    }
  }

  /* ---------------- QUÉT DỮ LIỆU ---------------- */
  async function collectPostLinks({ max = 5 } = {}) {
    await sleep(3000);
    const out = [];
    const re = /\/(posts|videos|photos?|reel|permalink\.php)\b|story_fbid=|pfbid/;
    for (let i = 0; i < 6 && out.length < max; i++) {
      for (const a of document.querySelectorAll('[role="article"] a[href], [data-pagelet*="Feed"] a[href]')) {
        if (!re.test(a.href) || a.href.includes('comment_id')) continue;
        let u = a.href.split('#')[0];
        try {
          const x = new URL(u);
          const keep = ['story_fbid', 'id', 'fbid', 'v'];
          [...x.searchParams.keys()].forEach((k) => !keep.includes(k) && x.searchParams.delete(k));
          u = x.toString();
        } catch { /* bỏ qua */ }
        if (!out.includes(u)) out.push(u);
        if (out.length >= max) break;
      }
      window.scrollBy(0, 1200);
      await sleep(1500);
    }
    return { ok: true, links: out };
  }

  function findAvatarNear(el) {
    let cur = el;
    for (let i = 0; i < 5 && cur; i++, cur = cur.parentElement) {
      for (const svgImg of cur.querySelectorAll('image')) {
        const u = svgImg.getAttribute('xlink:href') || svgImg.getAttribute('href') || '';
        if (/fbcdn\.net|scontent/.test(u)) return u;
      }
      for (const img of cur.querySelectorAll('img')) {
        if (/fbcdn\.net|scontent/.test(img.src || '')) return img.src;
      }
    }
    return '';
  }

  function decodeHtml(s) {
    return new DOMParser().parseFromString(s || '', 'text/html').documentElement.textContent || '';
  }

  function decodeJsonUri(raw) {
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
      return url;
    }
  }

  const RESERVED_GROUP_SLUGS = new Set([
    'joins', 'feed', 'discover', 'create', 'notifications', 'search',
    'categories', 'you', 'membership', 'admin', 'settings', 'bookmarks',
  ]);
  const GENERIC_GROUP_BTN = /^(xem nhóm|view group|truy cập|visit|tham gia|tham gia nhóm|join|join group|mở|open|xem|view|\.\.\.|…)$/i;
  const GROUP_META_LINE = /^(lần hoạt động|hoạt động lần cuối|hoạt động gần nhất|last active|active\s+\d|đã tham gia|joined\s|\d+[.,]?\d*\s*[kKmM]?\s*(thành viên|members|bài viết|posts))/i;

  function extractCleanGroupName(a) {
    for (const el of a.querySelectorAll('[role="heading"], h2, h3, h4, span[dir="auto"], div[dir="auto"]')) {
      if (el.querySelector('span[dir="auto"], div[dir="auto"]')) continue;
      const t = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (t && t.length <= 260 && !GENERIC_GROUP_BTN.test(t) && !GROUP_META_LINE.test(t)) return t;
    }
    const aria = (a.getAttribute?.('aria-label') || '').replace(/\s+/g, ' ').trim();
    if (aria && aria.length <= 260 && !GENERIC_GROUP_BTN.test(aria) && !GROUP_META_LINE.test(aria)) return aria;
    const alt = (a.querySelector?.('img')?.alt || '').replace(/\s+/g, ' ').trim();
    if (alt && alt.length <= 260 && !GENERIC_GROUP_BTN.test(alt) && !GROUP_META_LINE.test(alt)) return alt;

    let raw = (a.textContent || '').replace(/\s+/g, ' ').trim();
    raw = raw.replace(/\s*(Lần hoạt động gần nhất|Hoạt động lần cuối|Last active).*$/i, '').trim();
    if (raw && raw.length <= 260 && !GENERIC_GROUP_BTN.test(raw) && !GROUP_META_LINE.test(raw)) return raw;
    return '';
  }

  function detectExpectedGroupTotal() {
    const patterns = [
      /(?:tất cả[^()\n]{0,40}nhóm[^()\n]{0,40}tham gia|nhóm bạn đã tham gia|all groups you['’]ve joined|groups you['’]ve joined)\s*[·•(-]\s*([\d.,\s]+)/i,
      /([\d.,]+)\s*(?:nhóm đã tham gia|groups joined)/i,
    ];
    for (const h of document.querySelectorAll('[role="heading"], h1, h2, h3, h4')) {
      const txt = h.textContent || '';
      if (txt.length > 160) continue;
      for (const re of patterns) {
        const m = txt.match(re);
        if (m?.[1]) {
          const n = parseInt(m[1].replace(/[^\d]/g, ''), 10);
          if (n > 0 && n < 50000) return n;
        }
      }
    }
    return 0;
  }

  let groupScanState = null;

  async function scrapeGroups({ reset = false, rounds = 10 } = {}) {
    const err = checkSession();
    if (err) return { ok: false, error: err };

    if (reset || !groupScanState) {
      if (groupScanState?.observer) {
        try { groupScanState.observer.disconnect(); } catch { /* bỏ qua */ }
      }
      groupScanState = {
        found: new Map(),
        dirtyKeys: new Set(),
        seenNodes: new WeakSet(),
        scrollers: new Set(),
        scrollersResolved: false,
        stallCount: 0,
        idleSince: Date.now(),
        expectedTotal: 0,
        complete: false,
        observer: null,
      };
    }
    const state = groupScanState;

    // Chỉ xử lý mỗi thẻ <a> đúng 1 lần duy nhất (O(1) cho mỗi nhóm mới, không bao giờ quét lại từ đầu)
    const harvestAnchor = (a) => {
      if (!a || state.seenNodes.has(a)) return;
      const href = a.href;
      if (!href) { state.seenNodes.add(a); return; }
      const m = href.match(/\/groups\/([^/?#]+)\/?(?:[?#]|$)/);
      if (!m) { state.seenNodes.add(a); return; }
      const rawId = m[1];
      const key = rawId.toLowerCase();
      if (RESERVED_GROUP_SLUGS.has(key)) { state.seenNodes.add(a); return; }

      const name = extractCleanGroupName(a);
      const prev = state.found.get(key);
      // Chỉ tìm avatar nếu nhóm này chưa có avatar (tránh quét DOM thừa)
      const avatar = (!prev || !prev.avatar) ? findAvatarNear(a) : '';

      if (name || avatar) state.seenNodes.add(a);

      if (!prev) {
        if (!name && !avatar) return;
        state.found.set(key, {
          id: rawId,
          name: name || rawId,
          hasRealName: !!name,
          avatar: avatar || '',
          url: `https://www.facebook.com/groups/${rawId}`,
        });
        state.dirtyKeys.add(key);
      } else {
        let changed = false;
        if (name && !prev.hasRealName) {
          prev.name = name;
          prev.hasRealName = true;
          changed = true;
        }
        if (avatar && !prev.avatar) {
          prev.avatar = avatar;
          changed = true;
        }
        if (changed) state.dirtyKeys.add(key);
      }
    };

    const harvestNewAnchors = () => {
      const anchors = document.querySelectorAll('a[href*="/groups/"]');
      for (const a of anchors) {
        if (!state.seenNodes.has(a)) harvestAnchor(a);
      }
      // Xác định khung cuộn đúng 1 lần duy nhất khi có nhóm đầu tiên (không gọi getComputedStyle lặp lại gây quá tải)
      if (!state.scrollersResolved && anchors.length > 0) {
        state.scrollersResolved = true;
        const sample = [anchors[0], anchors[Math.min(anchors.length - 1, 8)]];
        for (const a of sample) {
          let p = a?.parentElement;
          while (p && p !== document.body && p !== document.documentElement) {
            const st = getComputedStyle(p);
            if (p.clientHeight > 120 && p.scrollHeight > p.clientHeight + 8 && /auto|scroll/.test(st.overflowY)) {
              state.scrollers.add(p);
            }
            p = p.parentElement;
          }
        }
      }
    };

    // Gắn MutationObserver để chỉ bắt các node mới vừa được Facebook chèn thêm khi cuộn xuống
    if (!state.observer && typeof MutationObserver !== 'undefined' && document.body) {
      state.observer = new MutationObserver((muts) => {
        for (const mu of muts) {
          for (const node of mu.addedNodes || []) {
            if (node.nodeType !== 1) continue;
            if (node.tagName === 'A') harvestAnchor(node);
            else if (node.querySelectorAll) {
              for (const a of node.querySelectorAll('a[href*="/groups/"]')) harvestAnchor(a);
            }
          }
        }
      });
      state.observer.observe(document.body, { childList: true, subtree: true });
    }

    // Chỉ ở lần đầu tiên (khi đang ở đầu trang): đọc tổng số nhóm và mở rộng mục "Nhóm bạn quản lý" (không dùng scrollIntoView!)
    if (reset) {
      state.expectedTotal = detectExpectedGroupTotal();
      const main = document.querySelector('[role="main"]');
      if (main) {
        for (const btn of main.querySelectorAll('[role="button"], button')) {
          if (btn.closest?.('a[href]')) continue;
          const lb = labelOf(btn);
          if (lb === 'xem thêm' || lb === 'see more' || lb === 'xem tất cả' || lb === 'see all') {
            btn.click(); // dùng .click() thuần để KHÔNG kéo thanh cuộn ngược lên đầu trang
            break;
          }
        }
      }
      harvestNewAnchors();
    }

    const batchLimit = Math.max(1, Math.min(25, rounds));
    for (let r = 0; r < batchLimit && !state.complete; r++) {
      const before = state.found.size;
      if (!state.expectedTotal) state.expectedTotal = detectExpectedGroupTotal();

      // Nếu bị chững lại sau 4 nhịp, chỉ nhích nhẹ 160px (1 hàng thẻ) ở ngay dưới đáy để kích lại sentinel, tuyệt đối không cuộn ngược lên trên
      if (state.stallCount > 0 && state.stallCount % 4 === 0) {
        window.scrollBy?.(0, -160);
        for (const el of state.scrollers) el.scrollTop = Math.max(0, el.scrollTop - 160);
        await sleep(180);
      }

      const docHeight = document.scrollingElement?.scrollHeight || document.documentElement?.scrollHeight || document.body?.scrollHeight || 999999;
      window.scrollTo(0, docHeight);
      for (const el of state.scrollers) {
        el.scrollTop = el.scrollHeight;
        el.dispatchEvent(new Event('scroll', { bubbles: true }));
      }

      await sleep(950);
      harvestNewAnchors();

      const hasSpinner = document.querySelectorAll('[role="progressbar"], [aria-busy="true"]').length > 0;
      if (state.found.size > before) {
        state.stallCount = 0;
        state.idleSince = Date.now();
      } else if (hasSpinner && Date.now() - state.idleSince < 25000) {
        // Đang có vòng xoay tải thêm của Facebook -> giữ nhịp chờ không tính là kẹt cứng
        state.stallCount++;
      } else {
        state.stallCount++;
        const idleMs = Date.now() - state.idleSince;
        if (state.expectedTotal > 0 && state.found.size >= state.expectedTotal && state.stallCount >= 3) {
          state.complete = true;
        } else if (state.expectedTotal > 0 && state.found.size < state.expectedTotal) {
          if (state.stallCount >= 26 && idleMs >= 26000) state.complete = true;
        } else if (state.stallCount >= 16 && idleMs >= 16000) {
          state.complete = true;
        }
      }
    }

    if (state.complete && state.observer) {
      try { state.observer.disconnect(); } catch { /* bỏ qua */ }
      state.observer = null;
    }

    // Chỉ gửi về các nhóm MỚI phát hiện trong đợt này (delta) để không gây nghẽn bộ nhớ & IPC
    const deltaItems = [];
    for (const k of state.dirtyKeys) {
      const g = state.found.get(k);
      if (g) deltaItems.push({ id: g.id, name: g.name, avatar: g.avatar, url: g.url });
    }
    state.dirtyKeys.clear();

    return {
      ok: true,
      items: deltaItems,
      complete: state.complete,
      count: state.found.size,
      expectedTotal: state.expectedTotal,
    };
  }

  async function scrapePages() {
    await sleep(3000);
    const found = new Map();
    const bad = /\/(pages|groups|watch|marketplace|gaming|events|friends|messages|notifications|settings|help|policies|privacy|business|ads|bookmarks|stories|reel|photo|search|hashtag)\b/;
    for (let i = 0; i < 10; i++) {
      document.querySelectorAll('[role="main"] a[href^="https://www.facebook.com/"]').forEach((a) => {
        const name = (a.textContent || '').trim();
        if (!name || name.length > 100 || bad.test(a.href)) return;
        let url;
        try {
          const x = new URL(a.href);
          url = x.pathname.startsWith('/profile.php') ? `https://www.facebook.com/profile.php?id=${x.searchParams.get('id')}` : `https://www.facebook.com${x.pathname.split('/').slice(0, 2).join('/')}`;
        } catch { return; }
        if (url === 'https://www.facebook.com' || url.endsWith('.com/')) return;
        const avatar = findAvatarNear(a);
        if (!found.has(url)) found.set(url, { url, name, avatar });
        else if (avatar && !found.get(url).avatar) found.get(url).avatar = avatar;
      });
      window.scrollTo(0, document.body.scrollHeight);
      await sleep(1200);
    }
    return { ok: true, items: [...found.values()] };
  }

  /** Đọc nhanh tên + avatar của tài khoản đang hiển thị trên thanh điều hướng Facebook */
  async function getNavActor() {
    let avatar = '';
    let name = '';
    const badNavPath = /\/(home|watch|marketplace|groups|gaming|friends|bookmarks|notifications|messages|events|memories|saved|feeds|adsmanager|latest|professional_dashboard|login|help|settings)(\.php)?(\/|$)/i;
    const banner = document.querySelector('[role="banner"]') || document;
    const profBtn = banner.querySelector('[aria-label*="Tài khoản"], [aria-label*="Your profile"], [aria-label*="Trang cá nhân"], [aria-label*="Account"]');
    if (profBtn) avatar = findAvatarNear(profBtn);
    const navLinks = [...document.querySelectorAll('[role="navigation"] a[href^="https://www.facebook.com/"]')];
    for (const a of navLinks.slice(0, 6)) {
      if (badNavPath.test(a.href)) continue;
      if (/\/profile\.php\?id=|^https:\/\/www\.facebook\.com\/[A-Za-z0-9.]+\/?$/.test(a.href)) {
        const txt = (a.textContent || '').trim();
        if (txt && txt.length < 70 && !/^facebook$/i.test(txt)) {
          name = txt;
          avatar ||= findAvatarNear(a);
          break;
        }
      }
    }
    if (avatar) avatar = await toAvatarDataUrl(avatar);
    return { ok: true, name, avatar };
  }

  /** Lấy ID số + tên + avatar của Page/profile từ URL (fetch cùng origin, có cookie) */
  async function resolveProfile({ url }) {
    try {
      const m = url.match(/profile\.php\?id=(\d+)/);
      const html = await (await fetch(url, { credentials: 'include' })).text();
      const pats = [/"pageID":"(\d+)"/, /"delegate_page":\{"id":"(\d+)"\}/, /"profile_owner":\{"id":"(\d+)"\}/, /fb:\/\/(?:page|profile)\/\?id=(\d+)/, /fb:\/\/profile\/(\d+)/, /"userID":"(\d+)"/];
      let id = m?.[1] || null;
      for (const p of pats) { if (id) break; id = html.match(p)?.[1] || null; }

      const rawTitle = (html.match(/<title[^>]*>([^<]*)<\/title>/)?.[1] || '').replace(/\s*[|-]\s*Facebook\s*$/i, '').trim();
      let name = decodeHtml(rawTitle);
      if (!name || /^facebook$/i.test(name)) {
        const nm = html.match(/"profile_owner":\{[^{}]*"name":"([^"]+)"/) || html.match(/"delegate_page":\{[^{}]*"name":"([^"]+)"/) || html.match(/"name":"([^"]{2,80})","profile_picture"/);
        if (nm) name = decodeJsonUri(nm[1]);
      }

      const picPats = [
        /"profilePicLarge":\{"uri":"([^"]+)"/,
        /"profilePic160":\{"uri":"([^"]+)"/,
        /"profilePicMedium":\{"uri":"([^"]+)"/,
        /"profile_picture":\{"uri":"([^"]+)"/,
        /"profile_pic_uri":"([^"]+)"/,
      ];
      let avatar = '';
      for (const pp of picPats) {
        const pm = html.match(pp);
        if (pm?.[1]) { avatar = decodeJsonUri(pm[1]); break; }
      }
      if (!avatar) {
        const og = html.match(/<meta[^>]+property="og:image"[^>]+content="([^"]+)"/i);
        if (og?.[1]) avatar = decodeHtml(og[1]);
      }
      if (avatar) avatar = await toAvatarDataUrl(avatar);

      return id
        ? { ok: true, id, name, avatar }
        : { ok: false, name, avatar, error: 'Không đọc được ID – hãy nhập ID thủ công' };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  }

  window.__fbkit = { post, comment, followUpOnPermalink, autoReply, collectPostLinks, scrapeGroups, scrapePages, resolveProfile, getNavActor };
})();
