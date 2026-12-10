import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { WebSocketServer } from 'ws';
import { rooms, createRoom } from './room.js';
import { closeBrowser } from './capture.js';
import { mountAuth, isAuthed, authEnabled } from './auth.js';
import { zipDir } from './zip.js';
import { upstreamFetch } from './upstream.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.PORT || 3000);

const app = express();
app.set('trust proxy', 'loopback, uniquelocal'); // Nginx Proxy Manager arkasında gerçek IP
mountAuth(app);
app.use(express.json({ limit: '5mb' }));
app.use(express.static(path.join(ROOT, 'public')));
app.use('/fonts/bricolage', express.static(path.join(ROOT, 'node_modules/@fontsource-variable/bricolage-grotesque')));
app.use('/fonts/instrument', express.static(path.join(ROOT, 'node_modules/@fontsource-variable/instrument-sans')));
app.get('/vendor/hls.js', (req, res) => res.sendFile(path.join(ROOT, 'node_modules/hls.js/dist/hls.min.js')));

app.post('/api/rooms', (req, res) => {
  const room = createRoom();
  res.json({ roomId: room.id, hostToken: room.hostToken });
});
const canAddFromExt = (room, req) => !room.host() || req.get('x-w2g-host') === room.hostToken;
app.get('/api/rooms/:id', (req, res) => {
  const room = rooms.get(req.params.id);
  if (!room) return res.status(404).json({ error: 'Oda bulunamadı' });
  res.json({ id: room.id, members: room.members.size, hasSource: !!room.source, title: room.source?.summary().title || '', canAdd: canAddFromExt(room, req) });
});
// w2g eklentisi: kullanıcının kendi tarayıcısında bulunan medya linkleri
app.post('/api/rooms/:id/extension', (req, res) => {
  const room = rooms.get(req.params.id);
  if (!room) return res.status(404).json({ error: 'Oda bulunamadı (sunucu yeniden başlamış olabilir)' });
  if (!canAddFromExt(room, req)) return res.status(403).json({ error: 'Video eklemeyi sadece oda kurucusu yapabilir: odadaki "Eklenti bağlantısı"nı kopyala' });
  const { pageUrl, title, items, prefer } = req.body || {};
  if (!Array.isArray(items) || !items.length) return res.status(400).json({ error: 'Gönderilecek video yok' });
  room.loadFromExtension({ pageUrl, title, items: items.slice(0, 40), prefer });
  res.json({ ok: true });
});
// Eklenti: yayın gönderilen sekme açık kaldıkça güncel çerezleri ve adresleri iletir
const REFRESH_HDR = /^(cookie|referer|origin|authorization|user-agent|x-[\w-]+)$/;
app.post('/api/rooms/:id/refresh', (req, res) => {
  const room = rooms.get(req.params.id);
  if (!room) return res.status(404).json({ error: 'Oda bulunamadı', stale: true });
  if (!canAddFromExt(room, req)) return res.status(403).json({ error: 'Yetki yok', stale: true });
  const src = room.source;
  if (!src) return res.json({ ok: false, stale: true });
  // Başka bir sayfadan gelen kaynak yüklenmişse bu sekme artık ilgisiz
  const originOf = (u) => { try { return new URL(u).origin; } catch { return ''; } };
  const { pageUrl, items, hosts } = req.body || {};
  const pageNow = room.capture?.url;
  if (pageNow && pageUrl && originOf(pageNow) !== originOf(pageUrl)) return res.json({ ok: false, stale: true });
  const cleanHosts = {};
  for (const [host, h] of Object.entries(hosts && typeof hosts === 'object' ? hosts : {}).slice(0, 30)) {
    if (!/^[\w.-]+(:\d+)?$/.test(host) || !h || typeof h !== 'object') continue;
    const o = {};
    for (const [k, v] of Object.entries(h)) if (typeof v === 'string' && v.length < 8000 && REFRESH_HDR.test(k.toLowerCase())) o[k.toLowerCase()] = v;
    if (Object.keys(o).length) cleanHosts[host] = o;
  }
  const list = (Array.isArray(items) ? items : []).filter((i) => typeof i?.url === 'string' && /^https?:/i.test(i.url) && i.url.length < 4000);
  res.json({ ok: true, used: src.refreshFromExtension({ items: list, hosts: cleanHosts }) });
});

// Firefox/Zen: imzalı .xpi'ler releases/firefox/ altında. Giriş gerekmez (Firefox güncellemeyi
// çerezsiz sorar; eklentinin kodu zaten açık kaynak).
const XPI_DIR = path.join(ROOT, 'releases/firefox');
const XPI_RE = /^w2g-eklenti-(\d+(?:\.\d+)*)\.xpi$/;
const verCmp = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0); return 0; };
const xpis = () => { try { return fs.readdirSync(XPI_DIR).map((f) => XPI_RE.exec(f)).filter(Boolean).map((m) => ({ file: m[0], version: m[1] })).sort((a, b) => verCmp(a.version, b.version)); } catch { return []; } };
app.get('/ext/firefox-updates.json', (req, res) => {
  const base = `${req.protocol}://${req.get('host')}/ext/`;
  res.json({ addons: { 'w2g-capture@reisub.xyz': { updates: xpis().map((x) => ({ version: x.version, update_link: base + x.file })) } } });
});
app.get('/ext/latest.xpi', (req, res) => {
  const last = xpis().at(-1);
  if (!last) return res.status(404).send('Firefox için imzalı eklenti henüz yok');
  res.redirect(`/ext/${last.file}`);
});
app.get('/ext/:file', (req, res) => {
  if (!XPI_RE.test(req.params.file)) return res.status(404).end();
  res.type('application/x-xpinstall').sendFile(path.join(XPI_DIR, req.params.file), (e) => e && !res.headersSent && res.status(404).end());
});

let extZip = null;
app.get('/w2g-eklenti.zip', (req, res) => {
  extZip ||= zipDir(path.join(ROOT, 'extension'), 'w2g-eklenti/');
  res.set('content-type', 'application/zip').set('content-disposition', 'attachment; filename="w2g-eklenti.zip"').end(extZip);
});
app.post('/api/rooms/:id/subtitle', async (req, res) => {
  const room = rooms.get(req.params.id);
  if (!room?.source) return res.status(400).json({ error: 'Oda ya da video yok' });
  try {
    let { name, lang, text, url } = req.body || {};
    if (url && !text) {
      const r = await fetch(url);
      text = await r.text();
      name ||= decodeURIComponent(new URL(url).pathname.split('/').pop());
    }
    const s = room.source.addExternalSubtitle(name || 'Yüklenen altyazı', lang, text, 'upload');
    room.notify('success', 'Altyazı eklendi', `${s.name} (${s.count} satır)`);
    room.broadcastSource();
    res.json({ id: s.id });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// OpenSubtitles: arama ve indirme hakkı her kullanıcının kendi tarayıcısında, kendi anahtarıyla yapılır.
// Sunucu yalnızca OpenSubtitles'ın verdiği geçici indirme bağlantısından dosyayı alıp odaya ekler.
const OS_HOST = /(^|\.)opensubtitles\.(com|org)$/i;
function decodeSubtitle(buf) {
  const utf8 = new TextDecoder('utf-8').decode(buf);
  if (!utf8.includes('�')) return utf8.replace(/^﻿/, '');
  return new TextDecoder('windows-1254').decode(buf); // eski Türkçe altyazılar
}
app.post('/api/rooms/:id/opensubtitles', async (req, res) => {
  const room = rooms.get(req.params.id);
  if (!room?.source) return res.status(400).json({ error: 'Oda ya da video yok' });
  const { link, text, fileId, name, lang, release, by } = req.body || {};
  const fid = Number(fileId);
  const existing = room.source.subtitles.find((x) => fid && x.osFileId === fid);
  if (existing) return res.json({ id: existing.id, existed: true });
  try {
    let body;
    if (typeof text === 'string' && text) {
      // Kullanıcının tarayıcısı dosyayı kendisi indirdi (tercih edilen yol)
      if (text.length > 5 * 1024 * 1024) throw new Error('Dosya altyazı için fazla büyük');
      body = text.replace(/^\uFEFF/, '');
    } else {
      // Tarayıcı indiremediyse sunucu dener; yalnızca OpenSubtitles adreslerine
      const u = new URL(String(link || ''));
      if (u.protocol !== 'https:' || !OS_HOST.test(u.hostname)) throw new Error('Bu bağlantı OpenSubtitles indirme bağlantısı değil');
      const r = await fetch(u, { signal: AbortSignal.timeout(20000), redirect: 'follow', headers: { 'user-agent': 'ReisubW2G v0.1' } });
      if (!r.ok) throw new Error(`İndirme bağlantısı HTTP ${r.status} döndü; süresi dolmuş olabilir`);
      if (!OS_HOST.test(new URL(r.url).hostname)) throw new Error('İndirme OpenSubtitles dışına yönlendi');
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length > 5 * 1024 * 1024) throw new Error('Dosya altyazı için fazla büyük');
      body = decodeSubtitle(buf);
    }
    const title = String(name || release || 'OpenSubtitles').slice(0, 120);
    const s = room.source.addExternalSubtitle(title, String(lang || '').slice(0, 8), body, 'opensubtitles');
    s.osFileId = fid || null;
    room.notify('success', `${String(by || 'Biri').slice(0, 40)} altyazı ekledi`, `OpenSubtitles · ${s.name}${s.lang ? ` [${s.lang}]` : ''} · ${s.count} satır. Ses ve altyazı menüsünden herkes seçebilir.`);
    room.broadcastSource();
    res.json({ id: s.id });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});
// Doğrudan dosyalarda birebir eşleşme için OpenSubtitles hash'i (boyut + ilk ve son 64 KB)
app.get('/api/rooms/:id/moviehash', async (req, res) => {
  const src = rooms.get(req.params.id)?.source;
  if (!src || src.kind !== 'file' || !src.rangeOk || !(src.size > 131072)) return res.json({ hash: null });
  try {
    src.osHash ||= (async () => {
      const K = 65536;
      const [a, b] = await Promise.all([
        upstreamFetch(src.url, src.headers, { range: `0-${K - 1}` }),
        upstreamFetch(src.url, src.headers, { range: `${src.size - K}-${src.size - 1}` }),
      ]);
      let h = BigInt(src.size);
      for (const part of [a.buf, b.buf]) for (let i = 0; i + 8 <= Math.min(part.length, K); i += 8) h = (h + part.readBigUInt64LE(i)) & 0xffffffffffffffffn;
      return h.toString(16).padStart(16, '0');
    })();
    res.json({ hash: await src.osHash, size: src.size });
  } catch (e) {
    src.osHash = null;
    res.json({ hash: null, error: e.message });
  }
});

// Olmayan odaya gelen ana sayfaya döner (sebebi orada bir kez yazılır)
app.get('/r/:id', (req, res) => {
  if (!rooms.has(req.params.id)) return res.redirect(`/?yok=${encodeURIComponent(req.params.id.slice(0, 32))}`);
  res.sendFile(path.join(ROOT, 'public/room.html'));
});

// ---- medya proxy ----
const withSource = (fn) => async (req, res) => {
  const room = rooms.get(req.params.id);
  if (!room?.source) return res.status(404).send('kaynak yok');
  try {
    await fn(room, room.source, req, res);
  } catch (e) {
    if (!res.headersSent) res.status(502).send(e.message);
    if (room.source?.denied && /HTTP 40[13]/.test(e.message)) return; // "erişimi kesti" uyarısı zaten verildi
    const now = Date.now();
    if (!room.lastProxyErr || now - room.lastProxyErr > 3000) {
      room.lastProxyErr = now;
      room.notify('error', 'Proxy hatası', `${e.message} — ${String(req.query.u || req.path).slice(0, 120)}`);
    }
  }
};

const M3U8 = 'application/vnd.apple.mpegurl';
app.get('/hls/:id/master.m3u8', withSource(async (room, src, req, res) => {
  res.type(M3U8).set('cache-control', 'no-store').send(src.masterPlaylist());
}));
app.get('/hls/:id/pl', withSource(async (room, src, req, res) => {
  res.type(M3U8).set('cache-control', 'no-store').send(await src.mediaPlaylist(String(req.query.u)));
}));
app.get('/hls/:id/seg', withSource(async (room, src, req, res) => {
  const { entry, cached } = await src.segment(String(req.query.u), req.query.br ? String(req.query.br) : null);
  room.served += entry.buf.length;
  res.set('content-type', entry.type || 'application/octet-stream');
  res.set('x-w2g-cache', cached ? 'HIT' : 'MISS');
  res.set('cache-control', 'no-store');
  res.end(entry.buf);
}));
app.get('/hls/:id/tx.m3u8', withSource(async (room, src, req, res) => {
  if (!src.ladder) return res.status(404).send('Alt kalite yok');
  res.type(M3U8).set('cache-control', 'no-store').send(src.ladder.mediaPlaylist(Number(req.query.h)));
}));
app.get('/hls/:id/tx', withSource(async (room, src, req, res) => {
  if (!src.ladder) return res.status(404).send('Alt kalite yok');
  const { entry, cached } = await src.ladder.segment(Number(req.query.h), Number(req.query.i));
  room.served += entry.buf.length;
  res.set('content-type', 'video/mp2t');
  res.set('x-w2g-cache', cached ? 'HIT' : 'MISS');
  res.set('cache-control', 'no-store');
  res.end(entry.buf);
}));
app.get('/file/:id/media', withSource(async (room, src, req, res) => src.serveFile(req, res)));
app.get('/subs/:id/:sub', withSource(async (room, src, req, res) => {
  const vtt = await src.subtitleVtt(req.params.sub.replace(/\.vtt$/, ''));
  res.type('text/vtt; charset=utf-8').set('cache-control', 'no-store').send(vtt);
}));

// ---- WebSocket ----
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws', verifyClient: (info) => isAuthed(info.req) });

wss.on('connection', (ws) => {
  let room = null;
  let me = null;
  ws.on('message', async (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (msg.type === 'ping') return ws.send(JSON.stringify({ type: 'pong', t: msg.t, ts: Date.now() }));
    if (msg.type === 'hello') {
      room = rooms.get(msg.roomId);
      if (!room) {
        ws.send(JSON.stringify({ type: 'error', error: 'Oda bulunamadı' }));
        return ws.close();
      }
      me = room.join(ws, msg);
      return;
    }
    if (!room || !me) return;
    switch (msg.type) {
      case 'control':
        if (msg.action === 'play') room.requestPlay(me);
        else if (msg.action === 'pause') room.pause(me);
        else if (msg.action === 'seek') room.seek(me, msg.position);
        break;
      case 'status':
        room.status(me, msg.status || {});
        break;
      case 'load':
        if (!room.canAdmin(me)) return room.send(me, { type: 'notify', level: 'warn', title: 'Yetki yok', detail: 'Video yalnızca oda kurucusu tarafından yüklenebilir', ts: Date.now() });
        room.load(me, String(msg.url || '').trim());
        break;
      case 'capture-input':
        if (room.canAdmin(me)) room.capture?.input(msg.event || {});
        break;
      case 'capture-select':
        if (room.canAdmin(me)) room.capture?.select(msg.id);
        break;
      case 'capture-close':
        if (room.canAdmin(me)) room.capture?.close(`${me.name} kapattı`);
        break;
      case 'defaults':
        if (room.canAdmin(me)) room.setDefaults(me, msg.defaults || {});
        break;
      case 'settings':
        if (room.canAdmin(me)) {
          Object.assign(room.settings, msg.settings || {});
          room.notify('info', 'Oda ayarları değişti', JSON.stringify(room.settings));
          room.broadcast({ type: 'settings', settings: room.settings });
        }
        break;
      case 'chat': {
        const item = { ts: Date.now(), name: me.name, text: String(msg.text || '').slice(0, 500) };
        if (!item.text) break;
        room.chat.push(item);
        if (room.chat.length > 200) room.chat.shift();
        room.broadcast({ type: 'chat', ...item });
        break;
      }
      case 'client-event':
        // İstemci tarafındaki önemli olayları herkese bildirim olarak yay
        room.notify(msg.level || 'debug', `${me.name}: ${String(msg.title || '').slice(0, 80)}`, String(msg.detail || '').slice(0, 200));
        break;
    }
  });
  ws.on('close', () => {
    if (room && me) room.leave(me);
  });
});

// Boş odaları temizle (30 dk)
setInterval(() => {
  for (const r of rooms.values()) {
    if (r.members.size === 0) {
      r.emptySince ||= Date.now();
      if (Date.now() - r.emptySince > 30 * 60000) r.destroy();
    } else r.emptySince = 0;
  }
}, 60000);

const HOST = process.env.HOST || '0.0.0.0';
server.listen(PORT, HOST, () => console.log(`w2g çalışıyor: http://${HOST}:${PORT}${authEnabled ? ' (şifre korumalı)' : ''}`));

const shutdown = async () => {
  await closeBrowser();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
