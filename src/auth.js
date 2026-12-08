// Basit erişim koruması: ACCESS_KEY ayarlıysa site, proxy uçları ve WebSocket şifre ister.
// Davet bağlantısındaki ?key=... ile gelen kişi otomatik içeri alınır.
import crypto from 'node:crypto';
import express from 'express';

const KEY = process.env.ACCESS_KEY || '';
export const authEnabled = KEY.length > 0;
const SECRET = process.env.SESSION_SECRET || crypto.createHash('sha256').update(`w2g-session:${KEY}`).digest('hex');
const TOKEN = crypto.createHmac('sha256', SECRET).update(`ok:${KEY}`).digest('base64url');
const COOKIE = 'w2g_auth';

const safeEq = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

function cookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function isAuthed(req) {
  if (!authEnabled) return true;
  // w2g eklentisi çerez yerine anahtarı başlıkta gönderir
  const hk = req.headers['x-w2g-key'];
  if (typeof hk === 'string' && hk && safeEq(hk, KEY)) return true;
  const c = cookies(req.headers.cookie)[COOKIE];
  return !!c && safeEq(c, TOKEN);
}

const setCookie = (req, res) => {
  const secure = req.secure || req.headers['x-forwarded-proto'] === 'https';
  res.setHeader('Set-Cookie', `${COOKIE}=${TOKEN}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${60 * 60 * 24 * 30}${secure ? '; Secure' : ''}`);
};

const safeNext = (n) => (typeof n === 'string' && n.startsWith('/') && !n.startsWith('//') ? n : '/');

const loginPage = (next, error) => `<!doctype html><html lang="tr"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" /><title>ReisubW2G · giriş</title>
<link rel="stylesheet" href="/fonts/instrument/index.css" /><link rel="stylesheet" href="/fonts/bricolage/index.css" />
<link rel="stylesheet" href="/css/style.css" /></head>
<body class="landing">
<section class="marquee"><span class="brand">Reisub<span>W2G</span></span><h1>Aynı film, aynı saniye.</h1>
<p>Bu sunucu özel. Davet bağlantısıyla geldiysen otomatik girersin; yoksa oda sahibinden şifreyi iste.</p></section>
<section class="entry"><form method="post" action="/login">
<h2>Giriş</h2>
<input type="hidden" name="next" value="${String(next).replace(/"/g, '&quot;')}" />
<label>Erişim şifresi <input name="key" type="password" autocomplete="current-password" autofocus required /></label>
<button class="btn primary" type="submit">Giriş yap</button>
<p class="err" role="alert">${error || ''}</p>
</form></section></body></html>`;

export function mountAuth(app) {
  if (!authEnabled) {
    app.get('/api/invite', (req, res) => res.json({ key: null }));
    return;
  }
  const fails = new Map(); // ip -> { n, until }
  app.use((req, res, next) => {
    // Davet bağlantısı: ?key=... doğruysa çerez ver ve adresi temizle
    if (typeof req.query.key === 'string' && safeEq(req.query.key, KEY)) {
      setCookie(req, res);
      const u = new URL(req.originalUrl, 'http://x');
      u.searchParams.delete('key');
      return res.redirect(u.pathname + u.search);
    }
    if (isAuthed(req)) return next();
    if (req.path === '/login' || req.path.startsWith('/css/') || req.path.startsWith('/fonts/')) return next();
    const isPage = req.method === 'GET' && !/^\/(api|hls|file|subs|vendor|js)\//.test(req.path);
    if (isPage) return res.redirect(`/login?next=${encodeURIComponent(req.originalUrl)}`);
    res.status(401).json({ error: 'Giriş gerekli' });
  });
  app.get('/login', (req, res) => res.send(loginPage(safeNext(req.query.next), '')));
  app.post('/login', express.urlencoded({ extended: false }), (req, res) => {
    const ip = req.ip;
    const f = fails.get(ip);
    if (f && f.until > Date.now()) return res.status(429).send(loginPage(safeNext(req.body.next), 'Çok fazla hatalı deneme. 10 dakika sonra tekrar dene.'));
    if (safeEq(req.body.key || '', KEY)) {
      fails.delete(ip);
      setCookie(req, res);
      return res.redirect(safeNext(req.body.next));
    }
    const n = (f?.n || 0) + 1;
    fails.set(ip, { n, until: n >= 8 ? Date.now() + 10 * 60000 : 0 });
    res.status(401).send(loginPage(safeNext(req.body.next), 'Şifre yanlış.'));
  });
  app.get('/api/invite', (req, res) => res.json({ key: KEY }));
}
