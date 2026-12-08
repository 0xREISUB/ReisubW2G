// Başsız tarayıcıyla sayfayı açar, videoyu başlatmayı dener ve ağ trafiğinden
// video kaynaklarını (HLS/DASH/MP4) ve altyazı dosyalarını yakalar.
import { EventEmitter } from 'node:events';
import { chromium } from 'playwright-core';
import { parseMaster, parseMedia, isMaster, isPlaylistText } from './playlist.js';
import { upstreamText, probeSize, sanitizeHeaders } from './upstream.js';
import { guessLang } from './subtitles.js';

const VIEW = { width: 1280, height: 720 };
const UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const SEGMENT_RE = /\.(ts|m4s|m4a|m4v|aac|cmfv|cmfa|key)(\?|$)/i;
const fmtDur = (s) => {
  if (!s) return '?';
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = Math.floor(s % 60);
  return h ? `${h}sa ${m}dk` : `${m}dk ${ss}sn`;
};

export function classify(url, ct = '') {
  const u = url.toLowerCase();
  ct = (ct || '').toLowerCase();
  if (u.startsWith('blob:') || u.startsWith('data:')) return null;
  if (/\.m3u8(\?|$)/.test(u) || ct.includes('mpegurl')) return 'hls';
  if (/\.mpd(\?|$)/.test(u) || ct.includes('dash+xml')) return 'dash';
  if (/\.(vtt|srt|ass|ssa)(\?|$)/.test(u) || ct.includes('text/vtt') || ct.includes('x-subrip')) return 'sub';
  if (SEGMENT_RE.test(u) || ct.includes('mp2t')) return null;
  if (/\.(mp4|webm|mkv|mov)(\?|$)/.test(u) || ct.startsWith('video/')) return 'file';
  return null;
}

let browserPromise = null;
let browserName = '';
async function getBrowser(notify) {
  if (browserPromise) {
    const b = await browserPromise.catch(() => null);
    if (b?.isConnected()) return b;
  }
  const args = ['--autoplay-policy=no-user-gesture-required', '--disable-blink-features=AutomationControlled', '--mute-audio'];
  const attempts = [];
  if (process.env.CHROME_PATH) attempts.push({ name: process.env.CHROME_PATH, opts: { executablePath: process.env.CHROME_PATH } });
  attempts.push({ name: 'Google Chrome', opts: { channel: 'chrome' } });
  attempts.push({ name: 'Playwright Chromium', opts: {} });
  browserPromise = (async () => {
    let lastErr;
    for (const a of attempts) {
      try {
        const b = await chromium.launch({ headless: process.env.HEADFUL ? false : true, args, ...a.opts });
        browserName = a.name;
        notify?.('info', 'Tarayıcı başlatıldı', `${a.name} ${b.version()}`);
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
}

let candSeq = 0;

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
  }

  info() {
    return {
      url: this.url,
      status: this.status,
      title: this.pageTitle,
      browser: browserName,
      selectedId: this.selectedId,
      candidates: this.candidates.map(({ headers, ...c }) => c),
      subtitles: this.subtitles.map(({ headers, text, ...s }) => s),
    };
  }

  #setStatus(s) {
    this.status = s;
    this.emit('update');
  }

  async start() {
    // Doğrudan medya bağlantısıysa tarayıcıya gerek yok
    const kind = classify(this.url);
    if (kind === 'hls' || kind === 'file') {
      this.notify('info', 'Doğrudan medya bağlantısı', `Tür: ${kind.toUpperCase()}, tarayıcı atlandı`);
      this.#setStatus('analyzing');
      await this.#addCandidate(this.url, kind, { referer: new URL(this.url).origin + '/' }, 'doğrudan');
      this.#maybeAutoSelect(true);
      return;
    }
    this.#setStatus('launching');
    this.notify('info', 'Tarayıcı hazırlanıyor', 'Kaynak yakalama için başsız tarayıcı açılıyor');
    const browser = await getBrowser(this.notify);
    if (this.closed) return;
    this.context = await browser.newContext({ viewport: VIEW, userAgent: UA, locale: 'tr-TR', ignoreHTTPSErrors: true });
    await this.context.addInitScript(() => {
      Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
    });
    this.context.on('request', (req) => this.#onRequest(req));
    this.context.on('response', (res) => this.#onResponse(res));
    this.page = await this.context.newPage();
    this.context.on('page', async (p) => {
      if (p === this.page) return;
      // Reklam pop-up'larını kapat ama mevcut sayfayı koru
      this.notify('info', 'Açılır pencere kapatıldı', p.url().slice(0, 100));
      setTimeout(() => p.close().catch(() => {}), 300);
    });
    this.page.on('framenavigated', (f) => {
      if (f === this.page.mainFrame()) this.notify('debug', 'Sayfa yönlendi', f.url().slice(0, 140));
    });
    this.#setStatus('loading');
    this.notify('info', 'Sayfa açılıyor', this.url);
    this.#startFrames();
    try {
      await this.page.goto(this.url, { waitUntil: 'domcontentloaded', timeout: 45000 });
      this.pageTitle = await this.page.title().catch(() => '');
      this.notify('success', 'Sayfa yüklendi', this.pageTitle || this.url);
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

  async #autoPlayLoop() {
    const SELECTORS = [
      '.vjs-big-play-button', '.jw-display-icon-container', '.jw-icon-display', '.plyr__control--overlaid',
      '.ytp-large-play-button', 'button[aria-label*="play" i]', 'button[title*="play" i]',
      '[class*="play-button" i]', '[class*="playbutton" i]', '[class*="btn-play" i]', '.play', '#play',
      'button[aria-label*="oynat" i]',
    ];
    while (!this.closed && !this.selectedId && this.clickRound < 12) {
      this.clickRound++;
      if (this.candidates.some((c) => c.strong)) break;
      this.notify('debug', `Oynatma denemesi #${this.clickRound}`, `${this.page.frames().length} çerçeve taranıyor`);
      for (const frame of this.page.frames()) {
        try {
          const found = await frame.evaluate((sels) => {
            const vids = [...document.querySelectorAll('video')];
            const tracks = [];
            const srcs = [];
            for (const v of vids) {
              v.muted = true;
              v.play?.().catch(() => {});
              if (v.currentSrc && !v.currentSrc.startsWith('blob:')) srcs.push(v.currentSrc);
              for (const t of v.querySelectorAll('track')) tracks.push({ src: t.src, label: t.label, lang: t.srclang });
            }
            let clicked = 0;
            for (const s of sels) {
              for (const el of document.querySelectorAll(s)) {
                const r = el.getBoundingClientRect();
                if (r.width > 10 && r.height > 10 && clicked < 2) {
                  el.click();
                  clicked++;
                }
              }
            }
            return { videos: vids.length, tracks, srcs, clicked };
          }, SELECTORS);
          for (const s of found.srcs) this.#consider(s, classify(s) || 'file', null, 'video.currentSrc');
          for (const t of found.tracks) if (t.src) this.#addSubtitle(t.src, null, t.label, t.lang);
        } catch {}
      }
      // İlk turlarda sayfanın ortasına da tıkla (birçok oynatıcı tıklamayla başlar)
      if (this.clickRound <= 3) {
        try {
          const box = await this.#largestPlayerBox();
          const x = box ? box.x + box.width / 2 : VIEW.width / 2;
          const y = box ? box.y + box.height / 2 : VIEW.height / 2;
          await this.page.mouse.click(x, y);
        } catch {}
      }
      await new Promise((r) => setTimeout(r, 3000));
    }
  }

  async #largestPlayerBox() {
    let best = null;
    for (const sel of ['video', 'iframe']) {
      for (const el of await this.page.$$(sel)) {
        const b = await el.boundingBox().catch(() => null);
        if (b && b.width * b.height > (best ? best.width * best.height : 40000)) best = b;
      }
      if (best) return best;
    }
    return best;
  }

  #onRequest(req) {
    const url = req.url();
    const kind = classify(url);
    if (!kind) return;
    this.#consider(url, kind, req, 'istek');
  }

  #onResponse(res) {
    const url = res.url();
    const ct = res.headers()['content-type'] || '';
    const kind = classify(url, ct);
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

  async #addCandidate(url, kind, headers, via) {
    const cand = {
      id: `c${++candSeq}`,
      kind,
      url,
      via,
      headers: sanitizeHeaders(headers),
      foundAt: Date.now(),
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
        const { text, finalUrl } = await upstreamText(url, cand.headers);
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
      cand.note = `Analiz hatası: ${e.message}`;
      this.notify('warn', 'Aday analiz edilemedi', `${e.message} — ${url.slice(0, 120)}`);
    }
    // Puanlama: uzun süre (reklam değil) + master + çözünürlük
    const estDur = cand.duration || (cand.size ? cand.size / 250000 : 0); // ~2 Mbps varsayımı
    cand.score = Math.min(estDur, 36000) * 10 + cand.maxHeight + (cand.isMaster ? 500 : 0) + cand.audios * 50 + cand.subs * 50;
    cand.strong = estDur >= 180 || cand.live;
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
    const strong = this.candidates.find((c) => c.strong);
    if (!strong && !force) return;
    clearTimeout(this.autoTimer);
    // Diğer çözünürlükler/master gelsin diye kısa bir bekleme
    this.autoTimer = setTimeout(() => {
      if (this.selectedId || !this.candidates.length) return;
      const best = this.candidates[0];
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
    try {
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
