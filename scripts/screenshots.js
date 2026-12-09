// README ekran görüntüleri: üç kişilik bir oda kurar, demo videosunu ekler, İngilizce altyazıyla oynatır
// ve docs/screenshots/ altına 2x çözünürlükte görüntü alır.
// Önce: scripts/make-demo-media.sh, ardından sunucu (npm start) ve test sitesi (node scripts/test-site.js).
// Kullanım: node scripts/screenshots.js [w2g adresi] [test sitesi adresi]   (LANG=tr ile Türkçe)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.argv[2] || 'http://localhost:3000';
const SITE = process.argv[3] || 'http://localhost:8090';
const LANG = process.env.LANG === 'tr' ? 'tr' : 'en';
const OUT = path.join(ROOT, 'docs/screenshots', LANG === 'en' ? '' : 'tr');
const SEEK_TO = Number(process.env.SEEK || 72);
fs.mkdirSync(OUT, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }), args: ['--autoplay-policy=no-user-gesture-required'] });

async function person(name, opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, locale: LANG === 'en' ? 'en-US' : 'tr-TR', colorScheme: 'dark', ...opts });
  await ctx.addInitScript(([n, l]) => {
    localStorage.setItem('w2g-lang', l);
    localStorage.setItem('w2g-name', n);
  }, [name, LANG]);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.error(`[${name}]`, e.message));
  return page;
}
const subOn = (page) => page.waitForFunction(() => [...document.querySelectorAll('#subs .cue')].some((c) => c.textContent.trim()), null, { timeout: 8000 }).catch(() => {});
const shot = async (page, file, opts = {}) => {
  await sleep(400);
  await subOn(page);
  await page.screenshot({ path: path.join(OUT, file), type: 'jpeg', quality: 86, ...opts });
  console.log('✓', file);
};
// Fareyi oynatıcı üstünde tutup denetimleri göster
const showControls = async (page) => {
  const b = await page.locator('#player').boundingBox();
  await page.mouse.move(b.x + b.width * 0.62, b.y + b.height * 0.45);
  await page.mouse.move(b.x + b.width * 0.6, b.y + b.height * 0.5);
};

// ---- ana sayfa
const host = await person('Maya');
await host.goto(BASE + '/');
await host.fill('#name', 'Maya');

// ---- oda ve video
await host.click('#create');
await host.waitForURL(/\/r\//);
const roomUrl = host.url();
console.log('oda:', roomUrl);
await host.waitForSelector('#connDot.on');
await host.click('#openAdd');
await host.fill('#urlInput', `${SITE}/watch/demo?title=${encodeURIComponent(LANG === 'en' ? 'Sunset' : 'Gün Batımı')}`);
await host.click('#loadBtn');
// Yakalama kartı dolarken bir görüntü
await host.waitForFunction(() => document.querySelectorAll('#candBody .cand').length > 0, null, { timeout: 60000 });
await host.waitForFunction(() => document.getElementById('shotPh').classList.contains('hidden'), null, { timeout: 30000 }).catch(() => {});
await sleep(1500);
await shot(host, 'capture.jpg');
await host.waitForFunction(() => !document.getElementById('video').paused || document.getElementById('npTitle').textContent && document.querySelector('#video').readyState >= 2, null, { timeout: 90000 });
await host.keyboard.press('Escape');
await sleep(1500);

// ---- odanın varsayılan altyazısı: İngilizce (Türkçe ekran görüntüsünde Türkçe)
await host.waitForFunction(() => document.getElementById('sub1Sel').options.length > 1, null, { timeout: 30000 });
for (let i = 0; i < 10; i++) {
  const ok = await host.evaluate((l) => {
    const sel = document.getElementById('sub1Sel');
    const opt = [...sel.options].find((o) => (l === 'en' ? /english|ingilizce/i : /türkçe|turkish/i).test(o.textContent));
    if (!opt) return false;
    if (sel.value === opt.value) return true;
    sel.value = opt.value;
    sel.dispatchEvent(new Event('change'));
    return false;
  }, LANG);
  if (ok) break;
  await sleep(1000);
}

// ---- diğer izleyiciler
const deniz = await person('Deniz');
await deniz.goto(roomUrl);
const kai = await person('Kai', { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
await kai.goto(roomUrl);
await sleep(4000);

// ---- oynat, güzel bir ana atla
await host.evaluate(() => document.getElementById('playBtn').click());
await sleep(6000);
await showControls(host);
await sleep(300);
{
  const dur = await host.evaluate(() => document.getElementById('video').duration);
  const r = await host.locator('#seek').boundingBox();
  await host.mouse.click(r.x + (SEEK_TO / dur) * r.width, r.y + r.height / 2);
}
await sleep(9000);

// ---- sohbet
const say = async (page, text) => { await page.fill('#chatInput', text); await page.press('#chatInput', 'Enter'); await sleep(700); };
const chat = LANG === 'en'
  ? [[deniz, 'made popcorn, starting without me?'], [host, 'never. everyone buffered, hit play'], [kai, 'watching from the train 🚆'], [deniz, 'that sun is unreal'], [host, 'subtitles on for everyone, switch in the CC menu if you want']]
  : [[deniz, 'patlamış mısır hazır, bensiz mi başlıyorsunuz?'], [host, 'asla. herkes hazır, oynatıyorum'], [kai, 'trenden izliyorum 🚆'], [deniz, 'şu güneşe bak'], [host, 'altyazı herkeste açık, istersen CC menüsünden değiştir']];
for (const [p, t] of chat) await say(p, t);
await sleep(1500);

// ---- ana görüntü: oynatılıyor, altyazı ve sohbet
await host.mouse.move(5, 5);
await sleep(3500); // denetimler gizlensin
await shot(host, 'room.jpg');

// ---- kalite çarkı
await showControls(host);
await host.evaluate(() => document.getElementById('qBtn').click());
await sleep(700);
await shot(host, 'quality.jpg');
await host.keyboard.press('Escape');
await sleep(400);

// ---- ses ve altyazı menüsü, altyazı görünümü
await showControls(host);
await host.evaluate(() => document.getElementById('avBtn').click());
await sleep(600);
await host.evaluate(() => document.getElementById('styleOpen').click());
await sleep(600);
await shot(host, 'subtitle-style.jpg');
await host.keyboard.press('Escape');
await host.mouse.click(5, 300);

// ---- kişiler sekmesi
await host.click('#tabs [data-tab="members"]').catch(() => {});
await sleep(800);
await host.mouse.move(5, 5);
await sleep(3000);
await shot(host, 'people.jpg');

// ---- telefon
await sleep(500);
await shot(kai, 'mobile.jpg');

await browser.close();
