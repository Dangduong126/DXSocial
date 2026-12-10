// Marketing API – dùng token lấy từ phiên Ads Manager của bạn (không cần Meta App)
import { get, getSettings } from './store.js';

export const ZERO_DECIMAL = new Set(['VND', 'JPY', 'KRW', 'CLP', 'ISK', 'PYG', 'TWD', 'HUF']);

export class GraphError extends Error {
  constructor(e = {}) {
    super(e.error_user_msg || e.message || 'Graph API error');
    this.code = e.code;
    this.subcode = e.error_subcode;
  }
}

const serialize = (v) => (typeof v === 'object' ? JSON.stringify(v) : String(v));

async function handle(res) {
  let data;
  try { data = await res.json(); } catch { data = {}; }
  if (!res.ok || data.error) {
    const err = new GraphError(data.error || { message: `HTTP ${res.status}` });
    if (err.code === 190) err.message = 'Phiên Ads Manager đã hết hạn – vào Quảng cáo → "Kết nối Ads Manager" để lấy lại';
    throw err;
  }
  return data;
}

export async function api(path, { method = 'GET', params = {}, token } = {}) {
  token ||= await get('adsToken', '');
  if (!token) throw new Error('Chưa kết nối Ads Manager');
  const { apiVersion } = await getSettings();
  const url = new URL(`https://graph.facebook.com/${apiVersion}/${path.replace(/^\//, '')}`);
  const entries = Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '');
  const init = { method, credentials: 'include' };
  if (method === 'GET' || method === 'DELETE') {
    for (const [k, v] of entries) url.searchParams.set(k, serialize(v));
    url.searchParams.set('access_token', token);
  } else {
    const fd = new URLSearchParams();
    for (const [k, v] of entries) fd.append(k, serialize(v));
    fd.append('access_token', token);
    init.body = fd;
  }
  return handle(await fetch(url, init));
}

export async function paginate(path, opts = {}, max = 500) {
  let data = await api(path, opts);
  const out = [...(data.data || [])];
  while (data.paging?.next && out.length < max) {
    data = await handle(await fetch(data.paging.next, { credentials: 'include' }));
    out.push(...(data.data || []));
  }
  return out.slice(0, max);
}

export const toMinor = (amount, currency) => Math.round(Number(amount) * (ZERO_DECIMAL.has(currency) ? 1 : 100));
export const fromMinor = (v, currency) => Number(v || 0) / (ZERO_DECIMAL.has(currency) ? 1 : 100);

export const getMe = (token) => api('/me', { token, params: { fields: 'id,name' } });

export const getAdAccounts = () =>
  paginate('/me/adaccounts', { params: { fields: 'id,name,account_status,currency,amount_spent,balance', limit: 100 } });

export const getAdPages = () =>
  paginate('/me/accounts', { params: { fields: 'id,name,link', limit: 100 } }).catch(() => []);

export const getCampaigns = (act) =>
  paginate(`/${act}/campaigns`, {
    params: { fields: 'id,name,status,effective_status,objective,daily_budget,lifetime_budget,created_time', limit: 100 },
  });

export const getInsights = (act, datePreset = 'last_7d') =>
  paginate(`/${act}/insights`, {
    params: { level: 'campaign', fields: 'campaign_id,spend,impressions,reach,clicks,ctr,cpc', date_preset: datePreset, limit: 200 },
  });

export const setStatus = (id, status) => api(`/${id}`, { method: 'POST', params: { status } });
export const deleteObject = (id) => api(`/${id}`, { method: 'DELETE' });

/** Danh sách bài của Page để chọn Boost */
export async function getPagePosts(pageId) {
  let token;
  try { token = (await api(`/${pageId}`, { params: { fields: 'access_token' } })).access_token; } catch { /* dùng token hiện tại */ }
  const fields = 'id,message,created_time,permalink_url,full_picture';
  try {
    return (await api(`/${pageId}/posts`, { token, params: { fields, limit: 30 } })).data || [];
  } catch {
    return (await api(`/${pageId}/ads_posts`, { token, params: { fields, limit: 30 } })).data || [];
  }
}

/** Đổi link bài viết thành ID dạng PAGEID_POSTID */
export function postIdFromUrl(url, pageId) {
  const s = String(url || '').trim();
  if (/^\d+_\d+$/.test(s)) return s;
  const m = s.match(/story_fbid=(\d+)/) || s.match(/\/posts\/(\d+)/) || s.match(/\/videos\/(\d+)/) || s.match(/fbid=(\d+)/) || s.match(/^(\d+)$/);
  return m && pageId ? `${pageId}_${m[1]}` : null;
}

/** Boost bài viết có sẵn. Mặc định tạo ở trạng thái PAUSED. */
export async function boostPost({
  act, postId, name, dailyBudget, currency, days,
  countries = ['VN'], ageMin = 18, ageMax = 65, genders = [], activate = false,
}) {
  const created = [];
  try {
    const camp = await api(`/${act}/campaigns`, {
      method: 'POST',
      params: {
        name: `${name} - Campaign`, objective: 'OUTCOME_ENGAGEMENT', status: 'PAUSED',
        special_ad_categories: [], daily_budget: toMinor(dailyBudget, currency), bid_strategy: 'LOWEST_COST_WITHOUT_CAP',
      },
    });
    created.push(camp.id);
    const targeting = { geo_locations: { countries }, age_min: ageMin, age_max: ageMax, targeting_automation: { advantage_audience: 0 } };
    if (genders.length) targeting.genders = genders;
    const adset = await api(`/${act}/adsets`, {
      method: 'POST',
      params: {
        name: `${name} - Ad set`, campaign_id: camp.id, billing_event: 'IMPRESSIONS',
        optimization_goal: 'POST_ENGAGEMENT', destination_type: 'ON_POST', status: 'PAUSED',
        start_time: new Date().toISOString(),
        end_time: days ? new Date(Date.now() + days * 86400000).toISOString() : undefined,
        targeting,
      },
    });
    const creative = await api(`/${act}/adcreatives`, { method: 'POST', params: { name: `${name} - Creative`, object_story_id: postId } });
    const ad = await api(`/${act}/ads`, {
      method: 'POST', params: { name: `${name} - Ad`, adset_id: adset.id, creative: { creative_id: creative.id }, status: 'PAUSED' },
    });
    if (activate) {
      await setStatus(ad.id, 'ACTIVE');
      await setStatus(adset.id, 'ACTIVE');
      await setStatus(camp.id, 'ACTIVE');
    }
    return { campaignId: camp.id, adsetId: adset.id, adId: ad.id };
  } catch (e) {
    for (const id of created) { try { await deleteObject(id); } catch { /* bỏ qua */ } }
    throw e;
  }
}
