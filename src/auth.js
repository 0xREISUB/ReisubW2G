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

// Giriş sayfası dili: önce sitede seçilen dil (w2g_lang çerezi), yoksa tarayıcının dili
const LOGIN_TEXT = {
  tr: { title: 'giriş', h1: 'Aynı film, aynı saniye.', p: 'Bu sunucu özel. Davet bağlantısıyla geldiysen otomatik girersin; yoksa oda sahibinden şifreyi iste.', h2: 'Giriş', key: 'Erişim şifresi', btn: 'Giriş yap', many: 'Çok fazla hatalı deneme. 10 dakika sonra tekrar dene.', wrong: 'Şifre yanlış.' },
  en: { title: 'sign in', h1: 'Same movie, same second.', p: 'This server is private. An invite link signs you in automatically; otherwise ask the room owner for the password.', h2: 'Sign in', key: 'Access password', btn: 'Sign in', many: 'Too many wrong attempts. Try again in 10 minutes.', wrong: 'Wrong password.' },
};
const langOf = (req) => {
  const c = /(?:^|;\s*)w2g_lang=(tr|en)\b/.exec(req.headers.cookie || '');
  if (c) return c[1];
  return /^\s*tr\b/i.test(req.headers['accept-language'] || '') ? 'tr' : 'en';
};

const loginPage = (req, next, errKey) => {
  const lang = langOf(req);
  const t = LOGIN_TEXT[lang];
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" /><title>ReisubW2G · ${t.title}</title>
<link rel="stylesheet" href="/fonts/instrument/index.css" /><link rel="stylesheet" href="/fonts/bricolage/index.css" />
<link rel="stylesheet" href="/css/style.css" /></head>
<body class="landing">
<section class="marquee"><span class="brand">Reisub<span>W2G</span></span><h1>${t.h1}</h1>
<p>${t.p}</p></section>
<section class="entry"><form method="post" action="/login">
<h2>${t.h2}</h2>
<input type="hidden" name="next" value="${String(next).replace(/"/g, '&quot;')}" />
<label>${t.key} <input name="key" type="password" autocomplete="current-password" autofocus required /></label>
<button class="btn primary" type="submit">${t.btn}</button>
<p class="err" role="alert">${errKey ? t[errKey] : ''}</p>
</form></section></body></html>`;
};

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
    if (req.path === '/login' || req.path.startsWith('/css/') || req.path.startsWith('/fonts/') || req.path.startsWith('/ext/')) return next();
    const isPage = req.method === 'GET' && !/^\/(api|hls|file|subs|vendor|js)\//.test(req.path);
    if (isPage) return res.redirect(`/login?next=${encodeURIComponent(req.originalUrl)}`);
    res.status(401).json({ error: 'Giriş gerekli' });
  });
  app.get('/login', (req, res) => res.send(loginPage(req, safeNext(req.query.next), '')));
  app.post('/login', express.urlencoded({ extended: false }), (req, res) => {
    const ip = req.ip;
    const f = fails.get(ip);
    if (f && f.until > Date.now()) return res.status(429).send(loginPage(req, safeNext(req.body.next), 'many'));
    if (safeEq(req.body.key || '', KEY)) {
      fails.delete(ip);
      setCookie(req, res);
      return res.redirect(safeNext(req.body.next));
    }
    const n = (f?.n || 0) + 1;
    fails.set(ip, { n, until: n >= 8 ? Date.now() + 10 * 60000 : 0 });
    res.status(401).send(loginPage(req, safeNext(req.body.next), 'wrong'));
  });
  app.get('/api/invite', (req, res) => res.json({ key: KEY }));
}
