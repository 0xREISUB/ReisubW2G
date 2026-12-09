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
      return;
    }
    const headers = headerObj(d.requestHeaders);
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
    addItem(d.tabId, { kind, url: d.url, headers, size, frame: d.frameId === 0 ? 'top' : 'iframe' });
  },
  { urls: ['<all_urls>'] },
  opt(['responseHeaders']),
);

chrome.tabs.onRemoved.addListener((tabId) => chrome.storage.session.remove(`tab:${tabId}`));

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
