// Lớp lưu trữ đơn giản trên chrome.storage.local

export const DEFAULT_SETTINGS = {
  theme: 'system',          // 'system' (theo máy) | 'light' | 'dark'
  apiVersion: 'v23.0',      // dùng cho phần Quảng cáo
  delayMin: 90,             // giây – khoảng nghỉ tối thiểu giữa 2 thao tác
  delayMax: 240,            // giây
  groupDailyLimit: 15,      // số bài vào nhóm tối đa / ngày
  actionDailyLimit: 60,     // tổng số thao tác tối đa / ngày
  replyPollMinutes: 15,     // chu kỳ quét comment để auto trả lời (FB & Threads)
  defaultMode: 'manual',    // 'manual' = soạn sẵn, bạn bấm Đăng | 'auto' = tự bấm
  backgroundMode: true,    // chạy tự động trong cửa sổ thu nhỏ
};

export async function get(key, def) {
  const r = await chrome.storage.local.get(key);
  return r[key] === undefined ? def : r[key];
}

export async function set(key, val) {
  await chrome.storage.local.set({ [key]: val });
}

export async function getSettings() {
  return { ...DEFAULT_SETTINGS, ...(await get('settings', {})) };
}

export async function saveSettings(patch) {
  const next = { ...(await getSettings()), ...patch };
  await set('settings', next);
  return next;
}

export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

export const todayKey = () => {
  const d = new Date();
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
};

export async function addLog(type, msg, ok = true, extra = {}) {
  const logs = await get('logs', []);
  logs.unshift({ t: Date.now(), type, msg, ok, ...extra });
  await set('logs', logs.slice(0, 500));
}
