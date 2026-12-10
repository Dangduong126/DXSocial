// FB Pilot – MAIN-world helper cho Instagram:
// 1. Bắt chính xác thẻ <input type="file"> nội bộ khi giao diện bấm "Tin của bạn / Chọn từ máy tính" mà không bật hộp thoại chọn tệp của hệ điều hành.
// 2. Lớp dự phòng đăng Tin (Story) trực tiếp qua phiên Web cùng origin (rupload_igphoto + configure_to_story) khi giao diện Mobile Web thay đổi nút bấm.
(() => {
  if (window.__igpilotHelperInstalled) return;
  window.__igpilotHelperInstalled = true;

  // 1. Chặn mở hộp thoại file OS và gắn cờ đúng thẻ input[type="file"] mà React của Instagram vừa gọi .click()
  const origInputClick = HTMLInputElement.prototype.click;
  HTMLInputElement.prototype.click = function (...args) {
    if (this?.type === 'file' && document.documentElement?.dataset?.igpilotArmFileClick === '1') {
      for (const old of document.querySelectorAll('input[data-igpilot-captured]')) {
        old.removeAttribute('data-igpilot-captured');
      }
      this.setAttribute('data-igpilot-captured', '1');
      delete document.documentElement.dataset.igpilotArmFileClick;
      return;
    }
    return origInputClick.apply(this, args);
  };

  function getCsrfToken() {
    const m = (document.cookie || '').match(/(?:^|;\s*)csrftoken=([^;]+)/);
    return m ? decodeURIComponent(m[1].trim()) : '';
  }

  function detectIgAppId() {
    const html = document.documentElement?.innerHTML || '';
    const m = html.match(/"X-IG-App-ID"\s*:\s*"(\d+)"/) || html.match(/"appId"\s*:\s*"(\d+)"/);
    if (m?.[1]) return m[1];
    return /iPhone|Android|Mobile/i.test(navigator.userAgent) ? '1217981644879628' : '936619743392459';
  }

  async function uploadStorySameOrigin({ dataUrl, width = 1080, height = 1920, caption = '' } = {}) {
    const csrf = getCsrfToken();
    if (!csrf) return { ok: false, error: 'Không tìm thấy csrftoken trên phiên Instagram' };

    const appId = detectIgAppId();
    const blob = await (await fetch(dataUrl)).blob();
    const uploadId = String(Date.now());
    const entityName = `fb_uploader_${uploadId}`;
    const ruploadParams = JSON.stringify({
      media_type: 1,
      upload_id: uploadId,
      upload_media_height: height,
      upload_media_width: width,
      xsharing_user_ids: '[]',
      image_compression: JSON.stringify({ lib_name: 'moz', lib_version: '3.1.m', quality: '85' }),
    });

    const upHeaders = {
      'X-CSRFToken': csrf,
      'X-IG-App-ID': appId,
      'X-Requested-With': 'XMLHttpRequest',
      'X-Instagram-Rupload-Params': ruploadParams,
      'X-Entity-Name': entityName,
      'X-Entity-Length': String(blob.size),
      'X-Entity-Type': 'image/jpeg',
      Offset: '0',
      'Content-Type': 'image/jpeg',
    };

    const upRes = await fetch(`${location.origin}/rupload_igphoto/${entityName}`, {
      method: 'POST',
      credentials: 'include',
      headers: upHeaders,
      body: blob,
    });
    if (!upRes.ok) {
      return { ok: false, error: `Tải ảnh Story lên máy chủ lỗi (HTTP ${upRes.status})` };
    }

    const endpoints = [
      {
        url: `${location.origin}/api/v1/web/create/configure_to_story/`,
        body: new URLSearchParams({ upload_id: uploadId, caption: caption || '' }),
      },
      {
        url: `${location.origin}/api/v1/media/configure_to_story/`,
        body: new URLSearchParams({ upload_id: uploadId, caption: caption || '', source_type: '4', configure_mode: '1' }),
      },
    ];

    let lastMsg = '';
    for (const ep of endpoints) {
      try {
        const cfgRes = await fetch(ep.url, {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'X-CSRFToken': csrf,
            'X-IG-App-ID': appId,
            'X-Requested-With': 'XMLHttpRequest',
          },
          body: ep.body.toString(),
        });
        const cfgJson = await cfgRes.json().catch(() => ({}));
        if (cfgRes.ok && (cfgJson?.status === 'ok' || cfgJson?.media)) {
          return { ok: true, via: 'web_story_api' };
        }
        lastMsg = cfgJson?.message || `HTTP ${cfgRes.status}`;
      } catch (e) {
        lastMsg = e?.message || String(e);
      }
    }
    return { ok: false, error: `Cấu hình Story lỗi (${lastMsg || 'không xác định'})` };
  }

  window.addEventListener('igpilot:storyUploadReq', async () => {
    let result;
    try {
      const raw = document.documentElement?.dataset?.igpilotStoryReq || '{}';
      delete document.documentElement.dataset.igpilotStoryReq;
      const payload = JSON.parse(raw);
      result = await uploadStorySameOrigin(payload);
    } catch (e) {
      result = { ok: false, error: e?.message || String(e) };
    }
    document.documentElement.dataset.igpilotStoryRes = JSON.stringify(result);
    window.dispatchEvent(new CustomEvent('igpilot:storyUploadRes'));
  });
})();
