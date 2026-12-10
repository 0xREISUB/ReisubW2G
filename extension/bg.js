// w2g yakalayıcı — arka plan: sekmelerdeki medya isteklerini izler, popup'a listeler.
const VIDEO_EXT = /\.(mp4|m4v|webm|mov|mkv)$/i;
const SUB_EXT = /\.(vtt|srt|ass|ssa)$/i;
const SKIP_EXT = /\.(ts|m4s|aac|m4a|mp3|jpg|jpeg|png|gif|webp|svg|css|js|woff2?|ico|json|html?)$/i;
const DROP_HDR = /^(sec-|accept-encoding$|range$|host$|connection$|if-|priority$|upgrade-insecure-requests$|content-length$)/i;
const CF_COOKIE = /^(cf_clearance|__cf_bm|cf_chl_[\w-]*|__cflb|_cfuvid)$/i;

// Chrome Cookie/Referer başlıklarını yalnızca 'extraHeaders' ile verir; Firefox bu seçeneği tanımaz
// (verirsek dinleyici hiç kurulmaz) ama başlıkları zaten verir.
const IS_FIREFOX = typeof browser !== 'undefined' && !!browser.runtime?.getBrowserInfo;
const opt = (o) => (IS_FIREFOX ? o : [...o, 'extraHeaders']);
const originOf = (u) => { try { return new URL(u).origin; } catch { return ''; } };

// ---- Tazeleme: yayın gönderilen sekme açık kaldıkça güncel çerez ve adresleri odaya ilet ----
// Siteler parça izinlerini çerezle ya da imzalı adresle verir ve bunlar birkaç dakikada eskir. Tarayıcı
// onları kendiliğinden yeniler; sunucu ise ilk gönderilen kopyayla kalır. Bu yüzden güncelleri iletiyoruz.
const MEDIA_PATH = /\.(m3u8|ts|m4s|aac|m4a|mp4|vtt|key)$/i;
const KEEP_HDR = /^(cookie|referer|origin|authorization|user-agent|x-[\w-]+)$/;
let watch = null; // { tabId, conn: { server, room, key, ht }, pageUrl }
const fresh = { lists: new Map(), hosts: new Map(), lastSent: 0, timer: null };
chrome.storage.local.get('watch').then((r) => { watch = r.watch || null; });
chrome.storage.onChanged.addListener((ch, area) => { if (area === 'local' && ch.watch) watch = ch.watch.newValue || null; });
const stopWatch = () => { watch = null; chrome.storage.local.remove('watch'); };

function noteFresh(d, headers, isList) {
  if (!watch || d.tabId !== watch.tabId) return;
  let u;
  try { u = new URL(d.url); } catch { return; }
  if (!isList && !MEDIA_PATH.test(u.pathname)) return;
  const keep = {};
  for (const [k, v] of Object.entries(headers)) if (KEEP_HDR.test(k)) keep[k] = v;
  if (Object.keys(keep).length) fresh.hosts.set(u.host, keep);
  if (isList || /\.m3u8$/i.test(u.pathname)) fresh.lists.set(u.origin + u.pathname, d.url);
  if (!fresh.timer) fresh.timer = setTimeout(flushFresh, Math.max(1000, 15000 - (Date.now() - fresh.lastSent)));
}

async function flushFresh() {
  fresh.timer = null;
  if (!watch || (!fresh.lists.size && !fresh.hosts.size)) return;
  const { conn } = watch;
  const body = { pageUrl: watch.pageUrl, items: [...fresh.lists.values()].map((url) => ({ url })), hosts: Object.fromEntries(fresh.hosts) };
  fresh.lists.clear();
  fresh.hosts.clear();
  fresh.lastSent = Date.now();
  try {
    const r = await fetch(`${conn.server}/api/rooms/${conn.room}/refresh`, {
      method: 'POST',
      credentials: 'omit',
      headers: { 'content-type': 'application/json', ...(conn.key ? { 'x-w2g-key': conn.key } : {}), ...(conn.ht ? { 'x-w2g-host': conn.ht } : {}) },
      body: JSON.stringify(body),
    });
    const j = await r.json().catch(() => ({}));
    if (j.stale) stopWatch(); // oda kapandı ya da odaya başka bir sayfadan video yüklendi
  } catch {}
}

const pending = new Map(); // requestId -> { headers }
const byUrl = new Map(); // url -> headers (hook ile bulunanlar için)

function headerObj(list = []) {
  const h = {};
  for (const { name, value } of list) {
    if (!value || DROP_HDR.test(name)) continue;
    const k = name.toLowerCase();
    if (k === 'cookie') {
      const kept = value.split(';').map((x) => x.trim()).filter((x) => x && !CF_COOKIE.test(x.split('=')[0]));
      if (kept.length) h.cookie = kept.join('; ');
    } else h[k] = value;
  }
  return h;
}

const pathOf = (u) => { try { return new URL(u).pathname; } catch { return ''; } };
const resp = (list, n) => list?.find((x) => x.name.toLowerCase() === n)?.value || '';

// ---- sekme durumu (servis çalışanı uyusa da kaybolmasın diye storage.session) ----
const chains = new Map();
function update(tabId, fn) {
  const key = `tab:${tabId}`;
  const run = (chains.get(tabId) || Promise.resolve()).then(async () => {
    const st = (await chrome.storage.session.get(key))[key] || { items: [] };
    const next = fn(st) || st;
    await chrome.storage.session.set({ [key]: next });
    const n = next.items.filter((i) => i.kind !== 'sub').length;
    chrome.action.setBadgeText({ tabId, text: n ? String(n) : '' }).catch(() => {});
    chrome.action.setBadgeBackgroundColor({ tabId, color: '#8f9cff' }).catch(() => {});
  });
  chains.set(tabId, run.catch(() => {}));
  return run;
}

function addItem(tabId, item) {
  if (tabId < 0) return;
  update(tabId, (st) => {
    const id = (item.url || '').split('#')[0] + (item.inlineText ? `#inline${item.inlineText.length}` : '');
    if (st.items.some((x) => x.id === id)) return st;
    st.items.push({ ...item, id, at: Date.now() });
    if (st.items.length > 60) st.items.splice(0, st.items.length - 60);
    return st;
  });
}

chrome.webRequest.onBeforeSendHeaders.addListener(
  (d) => {
    if (d.tabId < 0) return;
    if (d.type === 'main_frame') {
      update(d.tabId, () => ({ pageUrl: d.url, items: [] }));
      // İzlenen sekme başka bir siteye geçtiyse tazelemeyi bırak (aynı sitede yenileme sürer)
      if (watch && d.tabId === watch.tabId && originOf(d.url) !== originOf(watch.pageUrl)) stopWatch();
      return;
    }
    const headers = headerObj(d.requestHeaders);
    noteFresh(d, headers, false);
    pending.set(d.requestId, headers);
    byUrl.set(d.url, headers);
    if (pending.size > 800) pending.delete(pending.keys().next().value);
    if (byUrl.size > 400) byUrl.delete(byUrl.keys().next().value);
  },
  { urls: ['<all_urls>'] },
  opt(['requestHeaders']),
);

chrome.webRequest.onHeadersReceived.addListener(
  (d) => {
    const headers = pending.get(d.requestId) || {};
    pending.delete(d.requestId);
    if (d.tabId < 0 || d.statusCode >= 400 || d.type === 'main_frame') return;
    const p = pathOf(d.url);
    const ct = resp(d.responseHeaders, 'content-type').toLowerCase();
    let kind = null;
    if (/\.m3u8$/i.test(p) || /mpegurl/.test(ct)) kind = 'hls';
    else if (SUB_EXT.test(p) || /text\/vtt|x-subrip/.test(ct)) kind = 'sub';
    else if (SKIP_EXT.test(p) && !/^video\//.test(ct)) return;
    else if (VIDEO_EXT.test(p) || /^video\/(mp4|webm|quicktime|x-matroska)/.test(ct)) kind = 'file';
    if (!kind) return;
    let size = 0;
    const cr = resp(d.responseHeaders, 'content-range').match(/\/(\d+)/);
    if (cr) size = Number(cr[1]);
    else size = Number(resp(d.responseHeaders, 'content-length') || 0);
    // Küçük mp4 parçaları (HLS segmenti, reklam) listeye girmesin
    if (kind === 'file' && d.type !== 'media' && size && size < 5e6) return;
    if (kind === 'file' && d.type !== 'media' && !size) return;
    const init = d.initiator || originOf(d.documentUrl || d.originUrl); // Chrome: initiator, Firefox: documentUrl
    if (!headers.referer && init && init !== 'null') headers.referer = init + '/';
    if (kind === 'hls') noteFresh(d, headers, true);
    addItem(d.tabId, { kind, url: d.url, headers, size, frame: d.frameId === 0 ? 'top' : 'iframe' });
  },
  { urls: ['<all_urls>'] },
  opt(['responseHeaders']),
);

chrome.tabs.onRemoved.addListener((tabId) => {
  chrome.storage.session.remove(`tab:${tabId}`);
  if (watch && watch.tabId === tabId) stopWatch();
});

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg.type === 'found' && sender.tab) {
    const it = msg.item || {};
    let origin = '';
    try { origin = new URL(msg.frameUrl).origin; } catch {}
    if (it.inline && it.text) {
      addItem(sender.tab.id, { kind: 'hls', url: it.href || msg.frameUrl, inlineText: it.text.slice(0, 4e6), headers: { referer: msg.frameUrl, origin }, frame: msg.top ? 'top' : 'iframe', hidden: true });
    } else if (it.url) {
      addItem(sender.tab.id, { kind: 'hls', url: it.url, headers: byUrl.get(it.url) || { referer: msg.frameUrl }, frame: msg.top ? 'top' : 'iframe' });
    }
    return;
  }
  if (msg.type === 'get') {
    chrome.storage.session.get(`tab:${msg.tabId}`).then((r) => reply(r[`tab:${msg.tabId}`] || { items: [] }));
    return true;
  }
});
