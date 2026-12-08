// Başsız tarayıcıyla sayfayı açar, videoyu başlatmayı dener ve ağ trafiğinden
// video kaynaklarını (HLS/DASH/MP4) ve altyazı dosyalarını yakalar.
import { EventEmitter } from 'node:events';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { chromium } from 'playwright-core';
import { stealthInit, REPORT_HOST } from './stealth.js';
import { isMaster as isMasterText } from './playlist.js';
import { parseMaster, parseMedia, isMaster, isPlaylistText } from './playlist.js';
import { upstreamText, probeSize, sanitizeHeaders } from './upstream.js';
import { guessLang } from './subtitles.js';

const VIEW = { width: 1280, height: 720 };
let UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
let browserMode = 'headless'; // 'xvfb' | 'headful' | 'headless'
// Bot tespitinin sayfayı kaçırdığı yaygın hedefler
const ESCAPE_RE = /^(about:blank|chrome-error:)|\/\/(www\.)?(google|bing|yahoo|yandex|baidu|duckduckgo)\./i;

const SEGMENT_RE = /\.(ts|m4s|m4a|m4v|aac|cmfv|cmfa|key)(\?|$)/i;
const fmtDur = (s) => {
  if (!s) return '?';
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = Math.floor(s % 60);
  return h ? `${h}sa ${m}dk` : `${m}dk ${ss}sn`;
};

export function classify(url, ct = '') {
  const low = url.toLowerCase();
  ct = (ct || '').toLowerCase();
  if (low.startsWith('blob:') || low.startsWith('data:')) return null;
  // Uzantıya yalnızca yol kısmında bak: "sayfa/?src=film.m3u8" bir sayfadır, video değil
  let u = low;
  try { u = new URL(url).pathname.toLowerCase(); } catch {}
  if (/\.m3u8(\?|$)/.test(u) || ct.includes('mpegurl')) return 'hls';
  if (/\.mpd(\?|$)/.test(u) || ct.includes('dash+xml')) return 'dash';
  if (/\.(vtt|srt|ass|ssa)(\?|$)/.test(u) || ct.includes('text/vtt') || ct.includes('x-subrip')) return 'sub';
  if (SEGMENT_RE.test(u) || ct.includes('mp2t')) return null;
  if (/\.(mp4|webm|mkv|mov)(\?|$)/.test(u) || ct.startsWith('video/')) return 'file';
  return null;
}

let browserPromise = null;
let browserName = '';
let xvfb = null;

function hasBin(name) {
  try {
    execFileSync('which', [name], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

// Görünmez sanal ekran: başsız (headless) değil, gerçek Chrome penceresi -> tespit edilmesi çok daha zor
async function startXvfb() {
  for (let d = 99; d < 120; d++) {
    if (fs.existsSync(`/tmp/.X${d}-lock`)) continue;
    const proc = spawn('Xvfb', [`:${d}`, '-screen', '0', '1920x1080x24', '-nolisten', 'tcp', '-ac'], { stdio: 'ignore' });
    await new Promise((r) => setTimeout(r, 600));
    if (proc.exitCode === null) {
      proc.unref();
      return { proc, display: `:${d}` };
    }
  }
  throw new Error('Xvfb başlatılamadı');
}

async function getBrowser(notify) {
  if (browserPromise) {
    const b = await browserPromise.catch(() => null);
    if (b?.isConnected()) return b;
  }
  const args = [
    '--autoplay-policy=no-user-gesture-required',
    '--disable-blink-features=AutomationControlled',
    '--mute-audio',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-features=IsolateOrigins,site-per-process,Translate',
    '--window-size=1296,860',
  ];
  const want = (process.env.CAPTURE_MODE || 'auto').toLowerCase();
  let headless = true;
  const env = { ...process.env };
  if (process.env.HEADFUL || want === 'headful') {
    headless = false;
    browserMode = 'headful';
  } else if ((want === 'auto' || want === 'xvfb') && hasBin('Xvfb')) {
    try {
      xvfb ||= await startXvfb();
      env.DISPLAY = xvfb.display;
      headless = false;
      browserMode = 'xvfb';
    } catch (e) {
      notify?.('warn', 'Sanal ekran açılamadı', `${e.message}; başsız moda geçiliyor`);
    }
  }
  if (headless) browserMode = 'headless';
  const attempts = [];
  if (process.env.CHROME_PATH) attempts.push({ name: process.env.CHROME_PATH, opts: { executablePath: process.env.CHROME_PATH } });
  attempts.push({ name: 'Google Chrome', opts: { channel: 'chrome' } });
  attempts.push({ name: 'Playwright Chromium', opts: {} });
  browserPromise = (async () => {
    let lastErr;
    for (const a of attempts) {
      try {
        const b = await chromium.launch({ headless, args, env, ignoreDefaultArgs: ['--enable-automation'], ...a.opts });
        browserName = a.name;
        const major = b.version().split('.')[0];
        UA = `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
        const modeTxt = { xvfb: 'sanal ekranda gerçek pencere (Xvfb)', headful: 'görünür pencere', headless: 'başsız mod' }[browserMode];
        notify?.('info', 'Tarayıcı başlatıldı', `${a.name} ${b.version()} · ${modeTxt} · gizlilik yamaları aktif`);
        b.on('disconnected', () => { browserPromise = null; });
        return b;
      } catch (e) {
        lastErr = e;
        notify?.('warn', `${a.name} başlatılamadı`, e.message.split('\n')[0]);
      }
    }
    throw lastErr;
  })();
  return browserPromise;
}

export async function closeBrowser() {
  const b = await browserPromise?.catch(() => null);
  await b?.close().catch(() => {});
  browserPromise = null;
  try { xvfb?.proc.kill(); } catch {}
  xvfb = null;
}

let candSeq = 0;

// Eklentiden gelen başlıklar: Cloudflare doğrulama çerezleri kullanıcının tarayıcısına/IP'sine aittir, sunucuya taşınmaz.
const CF_COOKIE = /^(cf_clearance|__cf_bm|cf_chl_[\w-]*|__cflb|_cfuvid)$/i;
function cleanHeaders(h) {
  const out = {};
  if (!h || typeof h !== 'object') return out;
  for (const [k, v] of Object.entries(h)) {
    if (typeof v !== 'string' || v.length > 8000) continue;
    const key = k.toLowerCase();
    if (key === 'cookie') {
      const kept = v.split(';').map((x) => x.trim()).filter((x) => x && !CF_COOKIE.test(x.split('=')[0]));
      if (kept.length) out.cookie = kept.join('; ');
    } else out[key] = v;
  }
  return out;
}

export class CaptureSession extends EventEmitter {
  constructor(url, notify) {
    super();
    this.url = url;
    this.notify = notify;
    this.candidates = []; // analiz edilmiş video adayları
    this.subtitles = []; // harici altyazı dosyaları
    this.seen = new Set();
    this.status = 'starting';
    this.closed = false;
    this.selectedId = null;
    this.autoTimer = null;
    this.clickRound = 0;
    this.pageTitle = '';
    this.frames = [];
    this.frameTitles = new Map();
    this.guardCount = 0;
    this.lastInputAt = 0;
  }

  info() {
    return {
      url: this.url,
      status: this.status,
      title: this.pageTitle,
      browser: this.remote ? 'Kendi tarayıcın' : browserName,
      selectedId: this.selectedId,
      mode: this.remote ? 'extension' : browserMode,
      frames: this.frames || [],
      candidates: this.candidates.map(({ headers, inlineText, ...c }) => c),
      subtitles: this.subtitles.map(({ headers, text, ...s }) => s),
    };
  }

  #setStatus(s) {
    this.status = s;
    this.emit('update');
  }

  // Kullanıcının kendi Chrome'undan (w2g eklentisi) gelen adaylar: sunucuda tarayıcı açılmaz.
  // Doğrulamayı (Cloudflare vb.) kullanıcı kendi tarayıcısında kendisi geçer; buraya sadece medya linkleri gelir.
  async ingest({ title, items = [], prefer } = {}) {
    this.remote = true;
    this.pageTitle = String(title || '').slice(0, 200);
    this.#setStatus('analyzing');
    const ok = (i) => i && typeof i.url === 'string' && /^https?:/i.test(i.url);
    const subs = items.filter((i) => ok(i) && i.kind === 'sub').slice(0, 20);
    const vids = items.filter((i) => (ok(i) || i?.inlineText) && (i.kind === 'hls' || i.kind === 'file')).slice(0, 15);
    this.notify('info', 'Eklentiden kaynak geldi', `${vids.length} video, ${subs.length} altyazı · ${this.url.slice(0, 120)}`);
    for (const s of subs) await this.#addSubtitle(s.url, cleanHeaders(s.headers), s.label, s.lang);
    await Promise.all(vids.map((v) => this.#addCandidate(v.url, v.kind, cleanHeaders(v.headers), v.inlineText ? 'eklenti (gizli playlist)' : 'eklenti', typeof v.inlineText === 'string' ? v.inlineText.slice(0, 4e6) : null, v.url)));
    if (this.closed) return;
    const usable = this.candidates.filter((c) => !c.failed);
    if (!usable.length) {
      this.#setStatus('closed');
      this.notify('error', 'Gelen linkler sunucudan açılamadı', 'Video sunucusu VDS\'ten gelen isteği reddetti olabilir (link IP\'ye ya da oturuma bağlı). Sayfayı yenileyip videoyu yeniden başlatarak tekrar gönder.');
      return;
    }
    const pick = prefer && usable.find((c) => c.srcUrl === prefer || c.url === prefer);
    if (pick) {
      this.notify('success', 'Eklentide seçilen video kullanılıyor', pick.url.slice(0, 120));
      this.select(pick.id, false);
    } else this.#maybeAutoSelect(true);
  }

  async start() {
    // Doğrudan medya bağlantısıysa tarayıcıya gerek yok
    const kind = classify(this.url);
    if (kind === 'hls' || kind === 'file') {
      this.notify('info', 'Doğrudan medya bağlantısı', `Tür: ${kind.toUpperCase()}, tarayıcı atlandı`);
      this.#setStatus('analyzing');
      await this.#addCandidate(this.url, kind, { referer: new URL(this.url).origin + '/' }, 'doğrudan');
      if (this.candidates.some((c) => !c.failed)) {
        this.#maybeAutoSelect(true);
        return;
      }
      this.notify('warn', 'Bağlantı doğrudan oynatılamadı', 'Sayfa olarak tarayıcıda açılıp video aranacak');
    }
    this.#setStatus('launching');
    this.notify('info', 'Tarayıcı hazırlanıyor', 'Kaynak yakalama için gizlilik yamalı Chrome açılıyor');
    const browser = await getBrowser(this.notify);
    if (this.closed) return;
    const major = UA.match(/Chrome\/(\d+)/)[1];
    this.context = await browser.newContext({
      viewport: VIEW,
      userAgent: UA,
      locale: 'tr-TR',
      timezoneId: 'Europe/Istanbul',
      ignoreHTTPSErrors: true,
      bypassCSP: true, // gizli playlist raporlarının CSP'ye takılmaması için
      extraHTTPHeaders: browserMode === 'headless' ? { 'sec-ch-ua': `"Google Chrome";v="${major}", "Chromium";v="${major}", "Not_A Brand";v="24"` } : {},
    });
    await this.context.addInitScript(stealthInit);
    this.context.on('request', (req) => this.#onRequest(req));
    this.context.on('response', (res) => this.#onResponse(res));
    this.page = await this.context.newPage();
    this.context.on('page', async (p) => {
      if (p === this.page) return;
      // Reklam pop-up'larını kapat ama mevcut sayfayı koru
      this.notify('info', 'Açılır pencere kapatıldı', p.url().slice(0, 100));
      setTimeout(() => p.close().catch(() => {}), 300);
    });
    this.page.on('framenavigated', (f) => this.#onNavigated(f));
    this.page.on('frameattached', () => setTimeout(() => this.#refreshFrames(), 800));
    this.page.on('framedetached', () => this.#refreshFrames());
    this.#setStatus('loading');
    this.notify('info', 'Sayfa açılıyor', this.url);
    this.#startFrames();
    try {
      await this.page.goto(this.url, { waitUntil: 'domcontentloaded', timeout: 45000 });
      this.pageTitle = await this.page.title().catch(() => '');
      this.notify('success', 'Sayfa yüklendi', this.pageTitle || this.url);
      this.loaded = true;
      this.lastGoodUrl = this.page.url();
    } catch (e) {
      this.notify('warn', 'Sayfa tam yüklenemedi', e.message.split('\n')[0]);
    }
    if (this.closed) return;
    this.#setStatus('searching');
    this.#autoPlayLoop();
    // Hiçbir şey bulunmazsa bile oturum belli bir süre açık kalır (uzaktan tıklama için)
    this.deadline = setTimeout(() => {
      if (!this.selectedId) {
        if (this.candidates.length) this.#maybeAutoSelect(true);
        else this.notify('warn', 'Henüz video kaynağı bulunamadı', 'Önizlemeye tıklayarak oynatmayı elle başlatabilirsin');
      }
    }, 60000);
    this.idleClose = setTimeout(() => this.close('zaman aşımı (10 dk)'), 10 * 60000);
  }

  #startFrames() {
    const tick = async () => {
      if (this.closed || !this.page) return;
      try {
        if (this.listenerCount('frame') > 0) {
          const buf = await this.page.screenshot({ type: 'jpeg', quality: 45, timeout: 5000 });
          this.emit('frame', buf.toString('base64'));
        }
      } catch {}
      if (!this.closed) this.frameTimer = setTimeout(tick, 900);
    };
    tick();
  }

  // Oynat düğmesi seçicileri (iframe'ler dahil her çerçevede denenir)
  static SELECTORS = [
    '.vjs-big-play-button', '.jw-display-icon-container', '.jw-icon-display', '.plyr__control--overlaid',
    '.ytp-large-play-button', '.fp-play', '.mejs__overlay-button', '.dplayer-mobile-play', '.art-control-play',
    'button[aria-label*="play" i]', 'button[title*="play" i]', 'button[aria-label*="oynat" i]',
    '[class*="play-button" i]', '[class*="playbutton" i]', '[class*="btn-play" i]', '[class*="play_button" i]',
    '[id*="play" i]:not(video)', '.play', '.play-btn', '.icon-play',
  ];

  async #autoPlayLoop() {
    while (!this.closed && !this.selectedId && this.clickRound < 15) {
      this.clickRound++;
      if (this.candidates.some((c) => c.strong)) break;
      const frames = this.page.frames();
      this.notify('debug', `Oynatma denemesi #${this.clickRound}`, `${frames.length} çerçeve (iç içe iframe'ler dahil) taranıyor`);
      await this.#refreshFrames();
      let clicked = 0;
      for (const frame of frames) {
        if (frame.isDetached()) continue;
        try {
          const found = await frame.evaluate(() => {
            const vids = [...document.querySelectorAll('video')];
            const tracks = [];
            const srcs = [];
            for (const v of vids) {
              v.muted = true;
              v.play?.().catch(() => {});
              const s = v.currentSrc || v.src;
              if (s && !s.startsWith('blob:')) srcs.push(s);
              for (const so of v.querySelectorAll('source')) if (so.src && !so.src.startsWith('blob:')) srcs.push(so.src);
              for (const t of v.querySelectorAll('track')) tracks.push({ src: t.src, label: t.label, lang: t.srclang });
            }
            return { tracks, srcs };
          });
          for (const s of found.srcs) this.#consider(s, classify(s) || 'file', null, `<video> (${new URL(frame.url()).host})`);
          for (const t of found.tracks) if (t.src) this.#addSubtitle(t.src, { referer: frame.url() }, t.label, t.lang);
        } catch {}
        // Gerçek (isTrusted) fare tıklamaları: oynatıcılar sahte el.click()'i reddedebiliyor
        if (clicked >= 2) continue;
        for (const sel of CaptureSession.SELECTORS) {
          if (clicked >= 2 || this.closed) break;
          try {
            const loc = frame.locator(sel).first();
            if (!(await loc.isVisible({ timeout: 200 }))) continue;
            const box = await loc.boundingBox();
            if (!box || box.width < 12 || box.height < 12) continue;
            try {
              await loc.click({ timeout: 1200 });
            } catch {
              // Üstünü bir reklam katmanı örtüyorsa koordinata tıkla (katmanı kapatır)
              await this.page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
            }
            clicked++;
            this.notify('debug', 'Oynat düğmesine tıklandı', `${sel} @ ${new URL(frame.url()).host}`);
          } catch {}
        }
      }
      // Oynatıcının ortasına gerçek tıklama (çoğu oynatıcı/katman buna tepki verir)
      if (this.clickRound <= 5) {
        try {
          const box = await this.#largestPlayerBox();
          const x = box ? box.x + box.width / 2 : VIEW.width / 2;
          const y = box ? box.y + box.height / 2 : VIEW.height / 2;
          await this.page.mouse.move(x - 30, y - 20);
          await this.page.mouse.click(x, y, { delay: 60 });
        } catch {}
      }
      await new Promise((r) => setTimeout(r, 2500));
    }
  }

  async #largestPlayerBox() {
    let best = null;
    const area = (b) => (b ? b.width * b.height : 0);
    for (const frame of this.page.frames()) {
      for (const sel of ['video', 'iframe']) {
        try {
          for (const el of await frame.$$(sel)) {
            const b = await el.boundingBox().catch(() => null);
            // video'lar iframe'lere tercih edilir
            const score = area(b) * (sel === 'video' ? 2 : 1);
            if (b && b.width > 150 && b.height > 100 && score > (best?.score || 0)) best = { ...b, score };
          }
        } catch {}
      }
    }
    return best;
  }

  async #refreshFrames() {
    if (!this.page || this.closed) return;
    const out = [];
    for (const f of this.page.frames()) {
      if (f === this.page.mainFrame() || f.isDetached()) continue;
      const url = f.url();
      if (!/^https?:/.test(url)) continue;
      let depth = 0;
      for (let p = f.parentFrame(); p && p !== this.page.mainFrame(); p = p.parentFrame()) depth++;
      const title = await f.title().catch(() => '');
      const el = await f.frameElement().catch(() => null);
      const box = el ? await el.boundingBox().catch(() => null) : null;
      out.push({ url, title, depth: depth + 1, w: Math.round(box?.width || 0), h: Math.round(box?.height || 0) });
      const prev = this.frameTitles.get(url);
      if (title && prev !== title) {
        this.frameTitles.set(url, title);
        this.notify(/bot|blocked|denied|reddedildi|engellendi|devtools/i.test(title) ? 'warn' : 'debug', 'Çerçeve', `${title} — ${url.slice(0, 120)}`);
      }
    }
    const sig = JSON.stringify(out);
    if (sig !== this.framesSig) {
      this.framesSig = sig;
      this.frames = out;
      this.emit('update');
    }
  }

  #onNavigated(f) {
    if (!this.page || f !== this.page.mainFrame()) return;
    const url = f.url();
    this.notify('debug', 'Sayfa yönlendi', url.slice(0, 140));
    const userAction = Date.now() - (this.lastInputAt || 0) < 5000;
    if (this.loaded && !userAction && ESCAPE_RE.test(url) && this.lastGoodUrl && this.guardCount < 3) {
      // Koruma betiği bizi sayfadan kaçırdı: geri dön
      this.guardCount++;
      this.notify('warn', 'Koruma yönlendirmesi engellendi', `${url.slice(0, 80)} → ${this.lastGoodUrl.slice(0, 80)} (${this.guardCount}/3)`);
      setTimeout(() => this.page?.goto(this.lastGoodUrl, { waitUntil: 'domcontentloaded', referer: this.referer }).catch(() => {}), 200);
      return;
    }
    if (this.loaded && /^https?:/.test(url)) this.lastGoodUrl = url;
  }

  #onReport(req) {
    let data;
    try {
      data = JSON.parse(req.postData() || '{}');
    } catch {
      return;
    }
    if (data.type === 'mpd') return this.notify('warn', 'Gizli DASH playlist bulundu', 'Bu sürümde DASH desteklenmiyor');
    if (data.type !== 'm3u8' || !data.text) return;
    const key = `inline:${data.text.length}:${data.text.slice(0, 200)}`;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    const origin = (() => { try { return new URL(data.href).origin; } catch { return ''; } })();
    this.notify('success', `Gizli playlist yakalandı (${data.via}: URL)`, `Ağda görünmeyen m3u8, ${data.text.length} bayt — çerçeve ${data.href.slice(0, 100)}`);
    const headers = { referer: data.href, origin, 'user-agent': UA };
    this.#addCandidate(data.href, 'hls', headers, `${data.via} URL`, data.text).then(() => this.#maybeAutoSelect(false));
  }

  #onRequest(req) {
    const url = req.url();
    if (url.includes(REPORT_HOST)) return this.#onReport(req);
    const kind = classify(url);
    if (!kind) return;
    this.#consider(url, kind, req, 'istek');
  }

  async #onResponse(res) {
    const url = res.url();
    if (url.includes(REPORT_HOST) || url.startsWith('blob:') || url.startsWith('data:')) return;
    const ct = res.headers()['content-type'] || '';
    let kind = classify(url, ct);
    if (!kind && !this.seen.has(url)) {
      // Uzantısız / yanlış içerik türüyle gelen playlist'leri gövdeden tanı
      const rt = res.request().resourceType();
      const len = Number(res.headers()['content-length'] || 0);
      if ((rt === 'xhr' || rt === 'fetch' || rt === 'other') && res.status() === 200 && !/^(image|video|audio|font)\//i.test(ct) && (!len || len < 3e6)) {
        try {
          const body = await res.body();
          const head = body.subarray(0, 64).toString('utf8').trimStart();
          if (head.startsWith('#EXTM3U')) {
            kind = 'hls';
            this.notify('info', 'Kılık değiştirmiş playlist', `İçerik türü "${ct || '?'}" ama gövde m3u8${isMasterText(body.toString('utf8')) ? ' (master)' : ''}: ${url.slice(0, 120)}`);
          } else if (/^WEBVTT/.test(head)) kind = 'sub';
        } catch {}
      }
    }
    if (!kind || this.seen.has(url)) return;
    if (kind === 'file') {
      // Küçük dosyaları (segment/reklam) ele: toplam boyut 5 MB'tan büyük olmalı
      const cr = res.headers()['content-range'];
      const total = cr ? Number(cr.split('/')[1]) : Number(res.headers()['content-length'] || 0);
      if (total && total < 5 * 1024 * 1024) return;
    }
    this.#consider(url, kind, res.request(), 'yanıt');
  }

  async #consider(url, kind, req, via) {
    const key = url.split('#')[0];
    if (this.seen.has(key) || this.closed) return;
    this.seen.add(key);
    let headers = {};
    try {
      headers = req ? await req.allHeaders() : {};
    } catch {}
    if (!headers.referer && this.page) headers.referer = this.page.url();
    if (!headers.cookie && this.context) {
      try {
        const cookies = await this.context.cookies(url);
        if (cookies.length) headers.cookie = cookies.map((c) => `${c.name}=${c.value}`).join('; ');
      } catch {}
    }
    if (kind === 'sub') return this.#addSubtitle(url, headers);
    if (kind === 'dash') {
      this.notify('warn', 'DASH (.mpd) kaynağı yakalandı', 'Bu sürümde DASH desteklenmiyor; HLS/MP4 aranmaya devam ediliyor. ' + url.slice(0, 120));
      return;
    }
    this.notify('info', `Ağ isteği yakalandı (${kind.toUpperCase()})`, `${via}: ${url.slice(0, 160)}`);
    await this.#addCandidate(url, kind, headers, via);
    this.#maybeAutoSelect(false);
  }

  async #addSubtitle(url, headers, label, lang) {
    if (this.subtitles.some((s) => s.url === url)) return;
    headers = headers || { referer: this.page?.url() };
    try {
      const { text } = await upstreamText(url, headers);
      const cueCount = (text.match(/-->/g) || []).length;
      if (cueCount < 15) return; // segmentli HLS altyazı parçası olabilir, atla
      const name = label || decodeURIComponent(new URL(url).pathname.split('/').pop() || 'altyazı');
      const sub = { url, headers: sanitizeHeaders(headers), name, lang: lang || guessLang(label, url), cues: cueCount, text };
      this.subtitles.push(sub);
      this.notify('success', 'Harici altyazı bulundu', `${name} (${sub.lang || 'dil ?'}, ${cueCount} satır)`);
      this.emit('update');
      this.emit('subtitle', sub);
    } catch (e) {
      this.notify('debug', 'Altyazı indirilemedi', `${e.message} ${url.slice(0, 100)}`);
    }
  }

  async #addCandidate(url, kind, headers, via, inlineText = null, srcUrl = url) {
    const cand = {
      id: `c${++candSeq}`,
      kind,
      url,
      srcUrl,
      via,
      headers: sanitizeHeaders(headers),
      foundAt: Date.now(),
      inline: !!inlineText,
      inlineText,
      duration: 0,
      maxHeight: 0,
      variants: 0,
      audios: 0,
      subs: 0,
      size: 0,
      isMaster: false,
      score: 0,
      note: '',
    };
    try {
      if (kind === 'hls') {
        const { text, finalUrl } = inlineText ? { text: inlineText, finalUrl: url } : await upstreamText(url, cand.headers);
        if (!isPlaylistText(text)) throw new Error('m3u8 değil');
        cand.url = finalUrl;
        if (isMaster(text)) {
          const m = parseMaster(text, finalUrl);
          cand.isMaster = true;
          cand.variants = m.variants.length;
          cand.maxHeight = m.variants[0]?.height || 0;
          cand.audios = m.media.filter((x) => x.type === 'AUDIO').length;
          cand.subs = m.media.filter((x) => x.type === 'SUBTITLES').length;
          const best = m.variants[0];
          if (best) {
            const v = await upstreamText(best.url, cand.headers);
            const mp = parseMedia(v.text, v.finalUrl);
            cand.duration = mp.totalDuration;
            cand.live = !mp.endList;
            cand.encrypted = mp.encrypted;
          }
        } else {
          const mp = parseMedia(text, finalUrl);
          cand.duration = mp.totalDuration;
          cand.live = !mp.endList;
          cand.encrypted = mp.encrypted;
          cand.variants = 1;
          // Bu, bir master'ın alt listesi olabilir — o durumda master zaten tercih edilir
        }
      } else {
        const p = await probeSize(url, cand.headers);
        cand.size = p.size;
        cand.rangeOk = p.rangeOk;
        if (p.size && p.size < 5 * 1024 * 1024) {
          this.notify('debug', 'Küçük video dosyası atlandı', `${(p.size / 1e6).toFixed(1)} MB — muhtemelen reklam`);
          return;
        }
        if (!p.rangeOk) cand.note = 'Sunucu Range desteklemiyor';
      }
    } catch (e) {
      cand.failed = true;
      cand.note = `Analiz hatası: ${e.message}`;
      this.notify('warn', 'Aday analiz edilemedi', `${e.message} — ${url.slice(0, 120)}`);
    }
    // Puanlama: uzun süre (reklam değil) + master + çözünürlük
    const estDur = cand.duration || (cand.size ? cand.size / 250000 : 0); // ~2 Mbps varsayımı
    cand.score = Math.min(estDur, 36000) * 10 + cand.maxHeight + (cand.isMaster ? 500 : 0) + cand.audios * 50 + cand.subs * 50;
    if (cand.failed) cand.score = -1;
    cand.strong = !cand.failed && (estDur >= 180 || cand.live);
    if (estDur && estDur < 90 && !cand.live) cand.note ||= 'Kısa — reklam olabilir';
    this.candidates.push(cand);
    this.candidates.sort((a, b) => b.score - a.score);
    const parts = [];
    if (cand.isMaster) parts.push(`${cand.variants} çözünürlük, en yüksek ${cand.maxHeight}p`);
    if (cand.audios) parts.push(`${cand.audios} ses`);
    if (cand.subs) parts.push(`${cand.subs} altyazı`);
    if (cand.duration) parts.push(`süre ${fmtDur(cand.duration)}`);
    if (cand.size) parts.push(`${(cand.size / 1e6).toFixed(0)} MB`);
    if (cand.live) parts.push('CANLI');
    if (cand.encrypted) parts.push('AES şifreli');
    this.notify(cand.strong ? 'success' : 'info', `Aday analiz edildi: ${kind.toUpperCase()}`, parts.join(' · ') || cand.note || url.slice(0, 100));
    this.emit('update');
  }

  #maybeAutoSelect(force) {
    if (this.selectedId) return;
    const usable = () => this.candidates.filter((c) => !c.failed);
    const strong = usable().find((c) => c.strong);
    if (!strong && !force) return;
    if (!usable().length) return;
    clearTimeout(this.autoTimer);
    // Diğer çözünürlükler/master gelsin diye kısa bir bekleme
    this.autoTimer = setTimeout(() => {
      const best = usable()[0];
      if (this.selectedId || !best) return;
      this.notify('success', 'Otomatik kaynak seçimi', `${best.kind.toUpperCase()} puan ${Math.round(best.score)} — ${best.url.slice(0, 120)}`);
      this.select(best.id, true);
    }, force ? 100 : 4000);
  }

  select(id, auto = false) {
    const c = this.candidates.find((x) => x.id === id);
    if (!c) return;
    this.selectedId = id;
    this.#setStatus('selected');
    // Kaynak seçildikten sonra tarayıcıyı bir süre açık tut (başka aday seçilebilsin), sonra kapat
    clearTimeout(this.idleClose);
    if (this.page) this.idleClose = setTimeout(() => this.close('kaynak seçildi, kaynak tasarrufu'), 90000);
    this.emit('select', c, auto);
  }

  async input(ev) {
    if (!this.page || this.closed) return;
    this.lastInputAt = Date.now();
    try {
      if (ev.type === 'open-frame' && ev.url) {
        // Gömülü oynatıcıyı ana sayfa olarak aç; Referer olarak üst sayfayı gönder
        const referer = this.page.url();
        this.referer = referer;
        this.notify('info', 'Çerçeve doğrudan açılıyor', `${ev.url.slice(0, 120)} (Referer: ${referer.slice(0, 80)})`);
        await this.page.goto(ev.url, { referer, waitUntil: 'domcontentloaded', timeout: 45000 });
        this.lastGoodUrl = this.page.url();
        this.clickRound = 0;
        this.#autoPlayLoop();
        return;
      }
      if (ev.type === 'click') await this.page.mouse.click(ev.x * VIEW.width, ev.y * VIEW.height);
      else if (ev.type === 'scroll') await this.page.mouse.wheel(0, ev.dy || 300);
      else if (ev.type === 'key') await this.page.keyboard.press(ev.key);
      else if (ev.type === 'text') await this.page.keyboard.type(ev.text);
      else if (ev.type === 'back') await this.page.goBack();
      else if (ev.type === 'retry') {
        this.clickRound = 0;
        this.#autoPlayLoop();
      }
    } catch (e) {
      this.notify('debug', 'Uzaktan giriş hatası', e.message.split('\n')[0]);
    }
  }

  async close(reason = '') {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.frameTimer);
    clearTimeout(this.autoTimer);
    clearTimeout(this.deadline);
    clearTimeout(this.idleClose);
    this.status = 'closed';
    await this.context?.close().catch(() => {});
    this.notify('info', 'Yakalama tarayıcısı kapatıldı', reason);
    this.emit('update');
    this.emit('closed');
  }
}
