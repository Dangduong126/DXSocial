// FB Pilot – MAIN-world GraphQL helper:
// 1. Bắt trực tiếp postId / feedbackId / permalink từ phản hồi story_create khi bấm nút Đăng.
// 2. Thực thi thả cảm xúc bài viết (CometUFIFeedbackReactMutation) kế thừa trực tiếp từ cơ chế PushGroupAuth + reactPost của Zoo.
(() => {
  const capturedParams = (window.__fbpilotCapturedParams ||= {});

  function captureOutgoingParams(body) {
    if (!body) return;
    try {
      const sp = typeof body === 'string'
        ? new URLSearchParams(body)
        : (body instanceof URLSearchParams ? body : null);
      if (!sp) return;
      const keys = ['fb_dtsg', 'lsd', 'jazoest', '__dyn', '__csr', '__hs', '__ccg', '__rev', '__s', '__hsi', '__comet_req', '__spin_r', '__spin_b', '__spin_t', 'dpr'];
      for (const k of keys) {
        const v = sp.get(k);
        if (v) capturedParams[k] = v;
      }
    } catch { /* bỏ qua */ }
  }

  /* ================= Auth & Params (kế thừa từ PushGroupAuth của Zoo) ================= */
  function parseCookieIds() {
    let cUser = '', iUser = '';
    const parts = (document.cookie || '').split(';');
    for (const raw of parts) {
      const s = raw.trim();
      if (!s) continue;
      const eq = s.indexOf('=');
      if (eq < 0) continue;
      const k = s.slice(0, eq).trim();
      let v = s.slice(eq + 1).trim();
      try { v = decodeURIComponent(v); } catch { /* bỏ qua */ }
      v = v.replace(/^"|"$/g, '').trim();
      if (k === 'c_user') cUser = v;
      else if (k === 'i_user') iUser = v;
    }
    return { cUser, iUser };
  }

  function scanScriptsForDtsg() {
    const patterns = [
      /DTSGInitialData["\s]*:["\s]*\{[^}]*"token"["\s]*:["\s]*"([^"]+)"/,
      /"DTSGInitialData":\{[^}]*"token":"([^"]+)"/,
      /"DTSGInitData"[^}]*"token":"([^"]+)"/,
      /fb_dtsg["\s]*:["\s]*"([^"]+)"/,
      /"fb_dtsg":"([^"]+)"/,
      /"token":"([A-Za-z0-9_-]+:[0-9]+:[0-9]+)"/,
    ];
    for (const sc of document.querySelectorAll('script')) {
      const txt = sc.textContent || '';
      if (txt.length < 15) continue;
      for (const p of patterns) {
        const m = txt.match(p);
        if (m?.[1]?.includes(':')) return m[1];
      }
    }
    return '';
  }

  function getLsdFromPage() {
    if (capturedParams.lsd) return capturedParams.lsd;
    try {
      if (typeof window.__lsd === 'string' && window.__lsd) return window.__lsd;
      if (typeof window.require === 'function') {
        const mod = window.require('LSD') || window.require('LSDPayload');
        const tok = mod?.token || mod?.getPayload?.();
        if (tok) return tok;
      }
    } catch { /* bỏ qua */ }
    const patterns = [
      /"LSD"\s*,\s*\[\]\s*,\s*\{\s*"token"\s*:\s*"([A-Za-z0-9_.-]+)"/,
      /"lsd"\s*:\s*"([A-Za-z0-9_.-]+)"/,
      /\["lsd"\][^"]*"([A-Za-z0-9_.-]+)"/,
    ];
    for (const sc of document.querySelectorAll('script')) {
      const txt = sc.textContent || '';
      if (txt.length < 20) continue;
      for (const p of patterns) {
        const m = txt.match(p);
        if (m?.[1]) return m[1];
      }
    }
    return '';
  }

  function getAuth() {
    const { cUser, iUser } = parseCookieIds();
    if (!cUser) return { fbDtsg: '', cUser: '', iUser: '' };
    let fbDtsg = capturedParams.fb_dtsg
      || document.querySelector('input[name="fb_dtsg"]')?.value
      || document.querySelector('[name="fb_dtsg"]')?.value
      || (typeof window.__dtsg === 'object' ? window.__dtsg?.token : window.__dtsg)
      || '';
    if (!fbDtsg) {
      try {
        const d = window.require?.('DTSGInitialData') || window.require?.('DTSG');
        fbDtsg = d?.token || d?.getToken?.() || '';
      } catch { /* bỏ qua */ }
    }
    if (!fbDtsg) fbDtsg = scanScriptsForDtsg();
    return { fbDtsg, cUser, iUser };
  }

  function getRequestParams() {
    const out = { ...capturedParams };
    const keys = ['__dyn', '__hs', '__csr', '__hsdp', '__hblp', '__hsp', '__sjsp', '__hsi', '__rev', '__s', '__spin_r', '__spin_b', '__spin_t', 'dpr', '__ccg', '__comet_req', 'fb_dtsg', 'jazoest', 'lsd'];
    try {
      const entries = (window.performance?.getEntriesByType?.('resource') || [])
        .filter((e) => e.name && (e.name.includes('graphql') || e.name.includes('bnzai') || e.name.includes('bootloader-endpoint')))
        .sort((a, b) => (b.responseEnd || 0) - (a.responseEnd || 0))
        .slice(0, 60);
      let bestUrl = null, bestScore = -1;
      for (const entry of entries) {
        try {
          const u = new URL(entry.name, location.origin);
          if (!u.searchParams.has('__dyn') && !u.searchParams.has('fb_dtsg')) continue;
          let score = (u.searchParams.get('__dyn') || '').length;
          for (const k of keys) if (u.searchParams.get(k)) score += 10;
          if (score > bestScore) { bestScore = score; bestUrl = u; }
        } catch { /* bỏ qua */ }
      }
      if (bestUrl) {
        for (const k of keys) {
          const v = bestUrl.searchParams.get(k);
          if (v && !out[k]) out[k] = v;
        }
      }
    } catch { /* bỏ qua */ }
    if (!out.lsd) out.lsd = getLsdFromPage();
    return out;
  }

  function generateJazoest(dtsg) {
    let sum = 0;
    for (let i = 0; i < (dtsg || '').length; i++) sum += dtsg.charCodeAt(i);
    return '2' + sum;
  }

  function parseAllDataObjects(raw) {
    let text = String(raw || '');
    if (text.startsWith('for (;;);')) text = text.slice(9);
    const out = [];
    try {
      const single = JSON.parse(text);
      if (single && typeof single === 'object') out.push(single);
      return out;
    } catch { /* NDJSON */ }
    for (const line of text.split(/\r?\n/)) {
      const t = line.trim();
      if (t.startsWith('{')) {
        try { out.push(JSON.parse(t)); } catch { /* bỏ qua */ }
      }
    }
    return out;
  }

  function collectGraphqlCriticalErrors(objs) {
    const errs = [];
    for (const o of objs || []) {
      if (!o || typeof o !== 'object') continue;
      for (const e of o.errors || []) {
        if (e?.severity === 'ERROR' || e?.severity === 'CRITICAL') errs.push(e);
      }
      if (o.is_error === true || (o.error != null && o.errorSummary)) {
        errs.push({ message: String(o.errorDescription || o.errorSummary || o.message || 'Lỗi GraphQL') });
      }
    }
    return errs;
  }

  function findDeepKey(node, key, depth = 0) {
    if (depth > 15 || !node || typeof node !== 'object') return null;
    if (Object.prototype.hasOwnProperty.call(node, key) && node[key] && typeof node[key] === 'object') {
      return node[key];
    }
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        const found = findDeepKey(node[i], key, depth + 1);
        if (found) return found;
      }
      return null;
    }
    for (const k of Object.keys(node)) {
      const found = findDeepKey(node[k], key, depth + 1);
      if (found) return found;
    }
    return null;
  }

  function firstFeedbackReactPayload(objs) {
    for (const o of objs || []) {
      const fr = o?.data?.feedback_react || findDeepKey(o, 'feedback_react');
      if (fr && typeof fr === 'object') return fr;
    }
    return null;
  }

  function feedbackReactShowsViewerApplied(fr, reactionId) {
    const fb = fr?.feedback;
    if (!fb || typeof fb !== 'object') return false;
    if (fb.viewer_has_feedback_reaction === true) return true;
    const info = fb.viewer_feedback_reaction_info;
    if (!info || typeof info !== 'object' || !Object.keys(info).length) return false;
    const id = String(info.id ?? info.feedback_reaction_id ?? '');
    if (reactionId && id && (id === reactionId || id.includes(reactionId))) return true;
    const nm = String(info.name || info.localized_name || '').toLowerCase();
    return !!(nm.includes('thích') || nm.includes('like') || nm.includes('love') || nm.includes('yêu thích') || nm.includes('thương'));
  }

  function resolveNumericPostAndGroupFromDom(hintPostId = '', hintGroupId = '', hintUrl = '') {
    let postId = String(hintPostId || '').trim();
    let groupId = String(hintGroupId || '').trim();
    let feedbackId = '';

    if (postId.includes('_')) {
      const parts = postId.split('_');
      if (/^\d+$/.test(parts[0]) && !groupId) groupId = parts[0];
      if (/^\d+$/.test(parts[parts.length - 1])) postId = parts[parts.length - 1];
    }

    const sources = [hintUrl, location.href];
    for (const u of sources) {
      if (!u) continue;
      const gm = u.match(/\/groups\/([^/?#]+)\/(?:posts|permalink)\/([^/?#]+)/i);
      if (gm) {
        if (!groupId && /^\d+$/.test(gm[1])) groupId = gm[1];
        if (!postId && /^\d+$/.test(gm[2])) postId = gm[2];
      }
      try {
        const parsed = new URL(u, location.origin);
        const sfb = parsed.searchParams.get('story_fbid');
        const mp = parsed.searchParams.get('multi_permalinks');
        if (!postId && sfb && /^\d+$/.test(sfb)) postId = sfb;
        if (!postId && mp && /^\d+$/.test(mp)) postId = mp;
      } catch { /* bỏ qua */ }
    }

    // Nếu postId đang là pfbid... hoặc thiếu numeric groupId/feedbackId, quét nhanh từ script dữ liệu trang bài viết hiện tại
    if (!/^\d+$/.test(postId) || (!groupId && /^\/groups\//i.test(location.pathname))) {
      for (const sc of document.querySelectorAll('script')) {
        const txt = sc.textContent || '';
        if (txt.length < 40) continue;
        if (!/^\d+$/.test(postId)) {
          const pm = txt.match(/"legacy_story_hideable_id"\s*:\s*"(\d{10,})"/)
            || txt.match(/"post_id"\s*:\s*"(\d{10,})"/)
            || txt.match(/"story_fbid"\s*:\s*"(\d{10,})"/);
          if (pm?.[1]) postId = pm[1];
        }
        if (!feedbackId) {
          const fm = txt.match(/"feedback"\s*:\s*\{\s*"id"\s*:\s*"(ZmVlZGJhY2s6[A-Za-z0-9+/=]+)"/)
            || txt.match(/"feedback_id"\s*:\s*"(ZmVlZGJhY2s6[A-Za-z0-9+/=]+)"/);
          if (fm?.[1]) feedbackId = fm[1];
        }
        if (!groupId && /^\/groups\//i.test(location.pathname)) {
          const gm = txt.match(/"groupID"\s*:\s*"(\d{6,})"/) || txt.match(/"group_id"\s*:\s*"(\d{6,})"/);
          if (gm?.[1]) groupId = gm[1];
        }
        if (/^\d+$/.test(postId) && (groupId || !/^\/groups\//i.test(location.pathname))) break;
      }
    }

    if (!/^\d+$/.test(postId) && feedbackId) {
      try {
        const dec = atob(feedbackId);
        const m = dec.match(/feedback:(?:\d+_)?(\d{10,})/);
        if (m?.[1]) postId = m[1];
      } catch { /* bỏ qua */ }
    }

    return { postId, groupId: /^\d+$/.test(groupId) ? groupId : '', feedbackId };
  }

  /** Thả cảm xúc bài viết qua CometUFIFeedbackReactMutation – sao chép & kế thừa trực tiếp từ PushGroupAPI.reactPost của Zoo */
  window.__fbpilotReactPost = async function (opts = {}) {
    try {
      const REACTIONS = { LIKE: '1678524932434102', LOVE: '478547185650144' };
      const reactionId = REACTIONS[String(opts.reaction || 'LIKE').toUpperCase()] || REACTIONS.LIKE;
      const { fbDtsg, cUser, iUser } = getAuth();
      if (!fbDtsg || !cUser) return { ok: false, error: 'Không lấy được fb_dtsg hoặc c_user trên trang Facebook' };

      const params = getRequestParams();
      const resolved = resolveNumericPostAndGroupFromDom(opts.postId, opts.groupId, opts.url);
      const plainPostId = resolved.postId;
      const numGroupId = resolved.groupId;

      const feedbackCandidates = [];
      const pushFb = (b64) => { if (b64 && !feedbackCandidates.includes(b64)) feedbackCandidates.push(b64); };
      if (opts.feedbackId && String(opts.feedbackId).startsWith('ZmVlZGJhY2s6')) pushFb(String(opts.feedbackId));
      if (resolved.feedbackId) pushFb(resolved.feedbackId);
      if (/^\d+$/.test(plainPostId)) {
        if (numGroupId) pushFb(btoa('feedback:' + numGroupId + '_' + plainPostId));
        if (cUser && /^\d+$/.test(cUser) && !numGroupId) pushFb(btoa('feedback:' + cUser + '_' + plainPostId));
        if (iUser && /^\d+$/.test(iUser) && iUser !== cUser && !numGroupId) pushFb(btoa('feedback:' + iUser + '_' + plainPostId));
        pushFb(btoa('feedback:' + plainPostId));
      }

      if (!feedbackCandidates.length) {
        return { ok: false, error: 'Chưa giải mã được postId số / feedback_id để gọi GraphQL Like' };
      }

      const isPage = !!(iUser && /^\d+$/.test(iUser) && iUser !== cUser);
      const actorContexts = isPage
        ? [{ actorId: iUser, av: iUser, __user: cUser }, { actorId: iUser, av: iUser, __user: iUser }]
        : [{ actorId: cUser, av: cUser, __user: cUser }];

      const isGroup = !!numGroupId;
      const host = location.hostname === 'web.facebook.com' ? 'https://web.facebook.com' : 'https://www.facebook.com';
      const endpoint = `${host}/api/graphql/`;
      const jazoest = params.jazoest || generateJazoest(fbDtsg);
      let lastErr = 'React GraphQL thất bại';

      for (const act of actorContexts) {
        for (const fbId of feedbackCandidates) {
          const rand6 = String(Math.floor(Math.random() * 900000) + 100000);
          const now = Date.now();
          const attrSingle = `CometSinglePostDialogRoot.react,comet.post.single_dialog,via_cold_start,${now},${rand6},,,`;
          const attrGroup = `CometGroupDiscussionRoot.react,comet.group,unexpected,${now},${rand6},${numGroupId},,,`;
          const referrer = isGroup && /^\d+$/.test(plainPostId) ? `/groups/${numGroupId}/posts/${plainPostId}` : '/profile.php';
          const crn = isGroup ? 'comet.fbweb.CometGroupDiscussionRoute' : 'comet.fbweb.CometSinglePostDialogRoute';

          const variables = {
            input: {
              attribution_id_v2: isGroup ? attrGroup : attrSingle,
              feedback_id: fbId,
              feedback_reaction_id: reactionId,
              feedback_source: 'OBJECT',
              feedback_referrer: referrer,
              is_tracking_encrypted: false,
              tracking: [],
              session_id: crypto.randomUUID(),
              actor_id: act.actorId,
              client_mutation_id: '1',
            },
            useDefaultActor: false,
            __relay_internal__pv__CometUFIReactionsEnableShortNamerelayprovider: false,
          };

          const body = new URLSearchParams({
            av: act.av,
            __aaid: '0',
            __user: act.__user,
            __a: '1',
            __dyn: params.__dyn || '',
            __csr: params.__csr || '',
            __comet_req: params.__comet_req || '15',
            fb_dtsg: fbDtsg,
            jazoest,
            lsd: params.lsd || '',
            fb_api_caller_class: 'RelayModern',
            fb_api_req_friendly_name: 'CometUFIFeedbackReactMutation',
            variables: JSON.stringify(variables),
            server_timestamps: 'true',
            doc_id: '34430477113234631',
            __spin_r: params.__spin_r || params.__rev || '',
            __spin_b: params.__spin_b || 'trunk',
            __spin_t: params.__spin_t || '',
            __crn: crn,
          });

          const headers = {
            'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
            'x-fb-friendly-name': 'CometUFIFeedbackReactMutation',
          };
          if (params.lsd) headers['x-fb-lsd'] = params.lsd;

          try {
            const resp = await fetch(endpoint, {
              method: 'POST',
              headers,
              credentials: 'include',
              body: body.toString(),
            });
            if (!resp.ok) { lastErr = `HTTP ${resp.status}`; continue; }
            const text = await resp.text();
            const objs = parseAllDataObjects(text);
            const crit = collectGraphqlCriticalErrors(objs);
            if (crit.length) {
              lastErr = String(crit[0].message || crit[0].summary || lastErr);
              continue;
            }
            const payload = firstFeedbackReactPayload(objs);
            if (!payload) { lastErr = 'Không có feedback_react trong phản hồi'; continue; }
            if (feedbackReactShowsViewerApplied(payload, reactionId)) {
              document.documentElement.dataset.fbpilotLastReact = JSON.stringify({ liked: true, at: Date.now() });
              return { ok: true, via: 'zoo_graphql' };
            }
            lastErr = 'Facebook trả feedback_react nhưng chưa ghi nhận cảm xúc';
          } catch (e) {
            lastErr = e?.message || String(e);
          }
        }
      }
      return { ok: false, error: lastErr };
    } catch (e) {
      return { ok: false, error: e?.message || String(e) };
    }
  };

  if (window.__fbpilotSnifferInstalled) return;
  window.__fbpilotSnifferInstalled = true;

  function decodeBase64StoryPostId(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    if (s.includes(':')) {
      const tail = s.split(':').pop().split('_').pop();
      if (/^\d{10,}$/.test(tail)) return tail;
    }
    try {
      const b64 = s.replace(/-/g, '+').replace(/_/g, '/');
      const pad = b64.length % 4 ? '='.repeat(4 - (b64.length % 4)) : '';
      const parts = atob(b64 + pad).split(':');
      const last = (parts[parts.length - 1] || '').split('_').pop();
      if (/^\d{10,}$/.test(last)) return last;
    } catch { /* không phải base64 */ }
    return '';
  }

  function normalizePermalink(href) {
    if (!href || typeof href !== 'string') return '';
    try {
      const url = new URL(href, location.origin);
      if (!/(^|\.)facebook\.com$/i.test(url.hostname)) return '';
      if (url.searchParams.has('comment_id') || url.searchParams.has('reply_comment_id')) return '';
      const g = url.pathname.match(/^\/groups\/([^/]+)\/(?:posts|permalink)\/([^/?#]+)/i);
      if (g) return `https://www.facebook.com/groups/${g[1]}/posts/${g[2]}/`;
      const p = url.pathname.match(/^\/([^/]+)\/posts\/([^/?#]+)/i);
      if (p && !['groups', 'events', 'watch', 'marketplace'].includes(p[1].toLowerCase())) {
        return `https://www.facebook.com/${p[1]}/posts/${p[2]}/`;
      }
      const gm = url.pathname.match(/^\/groups\/([^/]+)\/?$/i) && url.searchParams.get('multi_permalinks');
      if (gm) return `https://www.facebook.com/groups/${url.pathname.match(/^\/groups\/([^/]+)/i)[1]}/posts/${encodeURIComponent(gm)}/`;
      if (url.searchParams.has('story_fbid') && url.searchParams.has('id')) {
        return `https://www.facebook.com/permalink.php?story_fbid=${encodeURIComponent(url.searchParams.get('story_fbid'))}&id=${encodeURIComponent(url.searchParams.get('id'))}`;
      }
    } catch { /* bỏ qua */ }
    return '';
  }

  function extractFromStoryCreate(sc, fullObj) {
    const story = sc?.story || sc?.story_render?.story || null;
    const urls = [];
    const postIds = new Set();
    let feedbackId = String(story?.feedback?.id || sc?.feedback?.id || '').trim();
    let numericGroupId = '';

    const locGroup = location.pathname.match(/^\/groups\/([^/?#]+)/i)?.[1] || '';
    if (/^\d+$/.test(locGroup)) numericGroupId = locGroup;
    if (!numericGroupId && /^\d+$/.test(String(story?.to?.id || ''))) numericGroupId = String(story.to.id);

    const addId = (val) => {
      const v = String(val || '').trim();
      if (!v) return;
      if (/^\d{10,}$/.test(v)) postIds.add(v);
      else if (/^\d+_\d{10,}$/.test(v)) {
        const [gPart, pPart] = v.split('_');
        if (!numericGroupId && /^\d+$/.test(gPart) && locGroup) numericGroupId = gPart;
        postIds.add(pPart);
      }
    };

    addId(story?.legacy_story_hideable_id);
    addId(story?.post_id);
    addId(sc?.post_id);
    addId(decodeBase64StoryPostId(story?.id));
    addId(decodeBase64StoryPostId(sc?.story_id));
    if (feedbackId.startsWith('ZmVlZGJhY2s6')) addId(decodeBase64StoryPostId(feedbackId));

    const walk = (node, depth = 0) => {
      if (depth > 16 || node == null) return;
      if (typeof node === 'string') {
        if (!feedbackId && /^ZmVlZGJhY2s6[A-Za-z0-9+/=]+$/.test(node)) {
          feedbackId = node;
          addId(decodeBase64StoryPostId(node));
        }
        if (node.includes('facebook.com/') || node.startsWith('/groups/') || node.includes('/posts/') || node.includes('/permalink')) {
          const u = normalizePermalink(node);
          if (u) urls.push(u);
          const gm = node.match(/\/groups\/([^/]+)\/(?:posts|permalink)\/(\d{10,})/i);
          if (gm) {
            if (!numericGroupId && /^\d+$/.test(gm[1])) numericGroupId = gm[1];
            addId(gm[2]);
          }
        }
        return;
      }
      if (Array.isArray(node)) {
        for (let i = 0; i < node.length; i++) walk(node[i], depth + 1);
        return;
      }
      if (typeof node === 'object') {
        if (node.legacy_story_hideable_id) addId(node.legacy_story_hideable_id);
        if (node.post_id) addId(node.post_id);
        for (const k of Object.keys(node)) walk(node[k], depth + 1);
      }
    };
    walk(sc, 0);

    const directStoryUrl = normalizePermalink(story?.url || story?.wwwURL || story?.permalink_url || '');
    if (directStoryUrl) urls.unshift(directStoryUrl);

    const { cUser, iUser } = parseCookieIds();
    const actorId = String(story?.actors?.[0]?.id || iUser || cUser || '').trim();
    const bestId = [...postIds].sort((a, b) => b.length - a.length)[0] || '';
    let finalUrl = urls[0] || '';
    if (!finalUrl && bestId) {
      if (locGroup) {
        finalUrl = `https://www.facebook.com/groups/${numericGroupId || locGroup}/posts/${bestId}/`;
      } else if (actorId && /^\d+$/.test(actorId)) {
        finalUrl = `https://www.facebook.com/permalink.php?story_fbid=${encodeURIComponent(bestId)}&id=${encodeURIComponent(actorId)}`;
      } else {
        finalUrl = `https://www.facebook.com/${bestId}/`;
      }
    }

    const rawJson = JSON.stringify(sc);
    const hasErrors = Array.isArray(fullObj?.errors) && fullObj.errors.some((e) => e?.severity === 'ERROR' || e?.severity === 'CRITICAL');
    const pendingSignal = /pending_story|post_pending|learn_more_about_pending|awaiting_approval|PENDING_APPROVAL/i.test(rawJson);
    const pending = !hasErrors && (pendingSignal || (!finalUrl && !bestId && !story && /^\/groups\//i.test(location.pathname)));

    if (!finalUrl && !bestId && !feedbackId && !pending) return null;
    return { url: finalUrl, postId: bestId, feedbackId, groupId: numericGroupId, pending, at: Date.now() };
  }

  function inspectGraphqlText(rawText) {
    if (!rawText || typeof rawText !== 'string') return;
    const hasStory = rawText.includes('story_create');
    const hasReact = rawText.includes('feedback_react');
    if (!hasStory && !hasReact) return;

    const lines = rawText.split(/\r?\n/);
    for (let line of lines) {
      line = line.trim();
      if (!line || (!line.includes('story_create') && !line.includes('feedback_react'))) continue;
      if (line.startsWith('for (;;);')) line = line.slice(9);
      try {
        const obj = JSON.parse(line);
        if (hasStory && line.includes('story_create')) {
          const sc = obj?.data?.story_create || findDeepKey(obj, 'story_create');
          if (sc) {
            const info = extractFromStoryCreate(sc, obj);
            if (info) {
              const prevRaw = document.documentElement.dataset.fbpilotLastPost;
              let keepPrev = false;
              if (prevRaw) {
                try {
                  const prev = JSON.parse(prevRaw);
                  if (prev?.url && !info.url) keepPrev = true;
                } catch { /* ghi đè */ }
              }
              if (!keepPrev) document.documentElement.dataset.fbpilotLastPost = JSON.stringify(info);
            }
          }
        }
        if (hasReact && line.includes('feedback_react')) {
          const fr = obj?.data?.feedback_react || findDeepKey(obj, 'feedback_react');
          if (fr) {
            const liked = feedbackReactShowsViewerApplied(fr, '');
            document.documentElement.dataset.fbpilotLastReact = JSON.stringify({ liked, at: Date.now() });
          }
        }
      } catch { /* dòng stream không phải JSON hoàn chỉnh */ }
    }
  }

  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = async function (...args) {
      try {
        const reqUrl = typeof args[0] === 'string' ? args[0] : (args[0]?.url || '');
        if (!reqUrl || /graphql/i.test(reqUrl)) captureOutgoingParams(args[1]?.body);
      } catch { /* bỏ qua */ }
      const res = await origFetch.apply(this, args);
      try {
        const reqUrl = typeof args[0] === 'string' ? args[0] : (args[0]?.url || '');
        if (!reqUrl || /graphql/i.test(reqUrl)) {
          res.clone().text().then(inspectGraphqlText).catch(() => {});
        }
      } catch { /* bỏ qua */ }
      return res;
    };
  }

  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__fbpilotUrl = String(url || '');
    return origOpen.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function (body, ...rest) {
    if (!this.__fbpilotUrl || /graphql/i.test(this.__fbpilotUrl)) {
      captureOutgoingParams(body);
      this.addEventListener('load', function () {
        try {
          if (typeof this.responseText === 'string') inspectGraphqlText(this.responseText);
        } catch { /* bỏ qua */ }
      });
    }
    return origSend.call(this, body, ...rest);
  };
})();
