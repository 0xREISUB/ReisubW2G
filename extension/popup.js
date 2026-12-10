const $ = (id) => document.getElementById(id);
let conn = null; // { server, room, key, ht }
let tab = null;
let state = { items: [] };

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const mb = (b) => (b >= 1e9 ? (b / 1e9).toFixed(1) + ' GB' : (b / 1e6).toFixed(0) + ' MB');
const fileName = (u) => { try { const x = new URL(u); return decodeURIComponent(x.pathname.split('/').pop() || x.host); } catch { return u; } };
const host = (u) => { try { return new URL(u).host; } catch { return ''; } };

function parseLink(text) {
  const u = new URL(text.trim());
  const m = u.pathname.match(/\/r\/([\w-]+)/);
  if (!m) throw new Error(T('Bağlantıda oda kodu yok (…/r/ODA biçiminde olmalı)'));
  return { server: u.origin, room: m[1], key: u.searchParams.get('key') || '', ht: u.searchParams.get('ht') || '' };
}

function api(path, opts = {}) {
  const headers = { 'content-type': 'application/json', ...(conn.key ? { 'x-w2g-key': conn.key } : {}), ...(conn.ht ? { 'x-w2g-host': conn.ht } : {}) };
  return fetch(conn.server + path, { ...opts, headers, credentials: 'omit' }).then(async (r) => {
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(body.error ? T(body.error) : T('Sunucu {a} döndü', r.status));
    return body;
  });
}

function setConn(text, cls) {
  $('conn').textContent = text;
  $('conn').className = `conn ${cls || ''}`;
}

async function checkRoom() {
  setConn(T('Kontrol ediliyor…'));
  $('otherRoom').textContent = '';
  try {
    const r = await api(`/api/rooms/${conn.room}`);
    setConn(T(r.canAdd ? 'Bağlı' : 'Bağlı (sadece izleyici)'), r.canAdd ? 'ok' : 'bad');
    $('roomInfo').innerHTML = `${LANG === 'en' ? 'Room' : 'Oda'} <b>${esc(conn.room)}</b> · ${r.members} ${LANG === 'en' ? 'people' : 'kişi'} · ${esc(host(conn.server))}`;
    if (!r.canAdd) $('otherRoom').textContent = T('Oda kurucusu sen değilsin ya da bağlantıda kurucu izni yok. Kurucunun "Eklenti bağlantısı"nı kullan.');
    // Açık başka bir oda sekmesi varsa haber ver
    const tabs = await chrome.tabs.query({ url: `${conn.server}/r/*` });
    const other = tabs.map((t) => t.url.match(/\/r\/([\w-]+)/)?.[1]).find((id) => id && id !== conn.room);
    if (other && r.canAdd) $('otherRoom').textContent = T('Açık başka bir oda var ({a}). Ona göndermek için o odanın eklenti bağlantısını yapıştır.', other);
    return r.canAdd;
  } catch (e) {
    setConn(T('Bağlanamadı'), 'bad');
    $('otherRoom').textContent = e.message;
    return false;
  }
}

function render() {
  const vids = state.items.filter((i) => i.kind !== 'sub');
  const subs = state.items.filter((i) => i.kind === 'sub');
  const rows = [...vids, ...subs].map((i) => {
    const kind = T(i.kind === 'hls' ? 'Akış (m3u8)' : i.kind === 'file' ? 'Video dosyası' : 'Altyazı');
    const tags = [i.hidden && T('gizli'), i.frame === 'iframe' && T('gömülü'), i.kind === 'file' && i.size && mb(i.size)].filter(Boolean);
    return `<div class="item ${i.kind === 'sub' ? 'sub' : ''}">
      <span class="k">${kind}${tags.map((t) => `<span class="tag">${esc(t)}</span>`).join('')}</span>
      ${i.kind === 'sub' ? '<span></span>' : `<button class="btn sm" data-id="${esc(i.id)}">${T('Bunu gönder')}</button>`}
      <span class="u" title="${esc(i.url)}">${esc(i.hidden ? T('Sayfanın bellekte oluşturduğu playlist') : fileName(i.url))} · ${esc(host(i.url))}</span></div>`;
  });
  $('list').innerHTML = rows.join('');
  $('empty').classList.toggle('hidden', vids.length > 0);
  $('sendBest').disabled = !vids.length;
  $('sendBest').textContent = vids.length ? T('Odaya gönder ({a})', `${vids.length} video${subs.length ? `, ${subs.length} ${LANG === 'en' ? 'subtitles' : 'altyazı'}` : ''}`) : T('Odaya gönder');
}

async function send(prefer) {
  const msg = $('msg');
  msg.className = 'msg';
  msg.textContent = T('Gönderiliyor…');
  document.querySelectorAll('button').forEach((b) => (b.disabled = true));
  try {
    const items = state.items.map(({ id, at, ...i }) => i);
    await api(`/api/rooms/${conn.room}/extension`, {
      method: 'POST',
      body: JSON.stringify({ pageUrl: tab.url, title: tab.title, items, prefer: prefer?.url }),
    });
    // Bu sekme açık kaldıkça güncel çerez ve bağlantılar odaya iletilir (bg.js)
    await chrome.storage.local.set({ watch: { tabId: tab.id, conn, pageUrl: tab.url, at: Date.now() } });
    msg.className = 'msg ok';
    msg.textContent = T('Gönderildi. Sunucu linkleri inceliyor; sonucu odadaki bildirimlerden izleyebilirsin.') + ' ' + T('Bu sekmeyi açık tutarsan bağlantı kendiliğinden tazelenir.');
  } catch (e) {
    msg.className = 'msg bad';
    msg.textContent = e.message;
  } finally {
    document.querySelectorAll('button').forEach((b) => (b.disabled = false));
    render();
  }
}

async function showMain() {
  $('setup').classList.add('hidden');
  $('main').classList.remove('hidden');
  const forced = Number(new URLSearchParams(location.search).get('tab')); // test için
  [tab] = forced ? [await chrome.tabs.get(forced)] : await chrome.tabs.query({ active: true, currentWindow: true });
  state = await chrome.runtime.sendMessage({ type: 'get', tabId: tab.id });
  render();
  await checkRoom();
}

function showSetup(err = '') {
  $('main').classList.add('hidden');
  $('setup').classList.remove('hidden');
  $('setupErr').textContent = err;
  setConn(T('Bağlı değil'));
  $('linkInput').focus();
}

$('linkForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    conn = parseLink($('linkInput').value);
    await chrome.storage.local.set({ conn });
    showMain();
  } catch (err) {
    showSetup(err.message === T('Bağlantıda oda kodu yok (…/r/ODA biçiminde olmalı)') ? err.message : T('Bu bir oda bağlantısı değil'));
  }
});
$('changeRoom').onclick = () => showSetup();
$('sendBest').onclick = () => send(null);
$('list').addEventListener('click', (e) => {
  const id = e.target.closest('[data-id]')?.dataset.id;
  if (id) send(state.items.find((i) => i.id === id));
});

// Firefox (MV3) site erişimini kullanıcı onayına bırakabilir: izin yoksa iste
const ALL = { origins: ['<all_urls>'] };
chrome.permissions.contains(ALL).then((ok) => $('perm').classList.toggle('hidden', ok)).catch(() => {});
$('permBtn').onclick = () => chrome.permissions.request(ALL).then((ok) => ok && $('perm').classList.add('hidden')).catch(() => {});

chrome.storage.local.get('conn').then((r) => {
  conn = r.conn || null;
  conn ? showMain() : showSetup();
});
