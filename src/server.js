import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { WebSocketServer } from 'ws';
import { rooms, createRoom } from './room.js';
import { closeBrowser } from './capture.js';
import { mountAuth, isAuthed, authEnabled } from './auth.js';
import { zipDir } from './zip.js';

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
