// Uçtan uca duman testi: oda açar, sayfayı yükletir, bildirimleri yazdırır,
// master/segment/altyazı uçlarını dener ve oynat/durdur akışını simüle eder.
// Kullanım: node scripts/smoke-test.js [sayfa-url] [sunucu]
import WebSocket from 'ws';

const PAGE = process.argv[2] || 'http://localhost:8090/watch/hls';
const BASE = process.argv[3] || 'http://localhost:3000';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Şifreli sunucu için: W2G_KEY ortam değişkeni
let cookie = '';
if (process.env.W2G_KEY) {
  const r = await fetch(`${BASE}/login`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `key=${encodeURIComponent(process.env.W2G_KEY)}&next=/` });
  cookie = (r.headers.get('set-cookie') || '').split(';')[0];
}
const _fetch = globalThis.fetch;
globalThis.fetch = (u, o = {}) => _fetch(u, { ...o, headers: { ...(o.headers || {}), cookie } });
const { roomId, hostToken } = await fetch(`${BASE}/api/rooms`, { method: 'POST' }).then((r) => r.json());
console.log('oda', roomId);
const ws = new WebSocket(`${BASE.replace('http', 'ws')}/ws`, { headers: { cookie } });
let source = null;
let state = null;
let stats = null;
ws.on('message', (raw) => {
  const m = JSON.parse(raw);
  if (m.type === 'notify') console.log(`  [${m.level}] ${m.title}${m.detail ? ' — ' + m.detail : ''}`);
  if (m.type === 'source') source = m.source;
  if (m.type === 'state') state = m.state;
  if (m.type === 'welcome') state = m.room.state;
  if (m.type === 'stats') stats = m;
});
await new Promise((r) => ws.on('open', r));
ws.send(JSON.stringify({ type: 'hello', roomId, name: 'Test', clientId: 'smoke', hostToken }));
await sleep(300);
ws.send(JSON.stringify({ type: 'load', url: PAGE }));

for (let i = 0; i < 90 && !source; i++) await sleep(1000);
if (!source) {
  console.error('KAYNAK BULUNAMADI');
  process.exit(1);
}
console.log('\nKAYNAK:', JSON.stringify({ ...source, url: source.url.slice(0, 80) }, null, 1));

const master = await fetch(BASE + source.playUrl).then((r) => r.text());
console.log('\nMASTER (proxy):\n' + master.split('\n').slice(0, 12).join('\n'));
if (source.kind === 'hls') {
  const pl = master.split('\n').find((l) => l.startsWith('/hls/'));
  const media = await fetch(BASE + pl).then((r) => r.text());
  const seg = media.split('\n').find((l) => l.startsWith('/hls/'));
  const r1 = await fetch(BASE + seg);
  const b1 = await r1.arrayBuffer();
  console.log(`segment: ${r1.status} ${b1.byteLength} B cache=${r1.headers.get('x-w2g-cache')}`);
}
await sleep(3000);
for (const s of source.subtitles) {
  const r = await fetch(`${BASE}/subs/${roomId}/${s.id}.vtt`);
  const t = await r.text();
  console.log(`altyazı ${s.id} ${s.name}: HTTP ${r.status}, ${(t.match(/-->/g) || []).length} cue; ilk: ${t.split('\n').slice(2, 4).join(' | ')}`);
}

// Oynat: tek üye var, durum raporu gönderilene kadar 'preparing' kalmalı
ws.send(JSON.stringify({ type: 'control', action: 'play' }));
await sleep(500);
console.log('\nplay sonrası faz:', state.phase, 'bekleniyor:', state.waitingFor);
ws.send(JSON.stringify({ type: 'status', status: { currentTime: 0, bufferedAhead: 20, duration: source.duration } }));
await sleep(800);
console.log('hazır sonrası faz:', state.phase, 'playing:', state.playing);
await sleep(2500);
ws.send(JSON.stringify({ type: 'control', action: 'seek', position: 120 }));
ws.send(JSON.stringify({ type: 'status', status: { currentTime: 120, bufferedAhead: 30, duration: source.duration } }));
await sleep(1500);
console.log('seek sonrası faz:', state.phase, 'pos:', state.position);
ws.send(JSON.stringify({ type: 'control', action: 'pause' }));
await sleep(6000);
console.log('\nSTATS cache:', stats.cache, '\nprefetch:', stats.prefetch);
ws.close();
process.exit(0);
