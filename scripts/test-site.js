// Yakalamayı denemek için sahte bir "film sitesi": oynatıcı tıklayınca başlar,
// medya sunucusu Referer başlığı ister (başlık aktarımını test eder).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { mountProtected } from './protected-site.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.TEST_PORT || 8090);
const app = express();

app.use('/media', (req, res, next) => {
  const ref = req.headers.referer || '';
  if (!ref.includes(`:${PORT}`)) return res.status(403).send('Referer gerekli');
  next();
}, express.static(path.join(ROOT, 'testmedia'), { acceptRanges: true }));
// Canlı yayın (npm run fakelive): Referer şartı yok, liste önbelleğe alınmasın
// testmedia/live/.deny dosyası varken parçalar 403 verir (site oturumu kesilmiş gibi)
app.use('/live', (req, res, next) => {
  res.set('cache-control', 'no-store');
  // Sayaç: kaynağa kaç parça isteği geldiğini görmek için (W2G_TEST_LOG=1)
  if (process.env.W2G_TEST_LOG && req.path.endsWith('.ts')) console.log(`seg ${req.path}`);
  if (req.path.endsWith('.ts') && fs.existsSync(path.join(ROOT, 'testmedia/live/.deny'))) return res.status(403).send('yasak');
  next();
}, express.static(path.join(ROOT, 'testmedia/live')));
// Çerezli canlı yayın: tarayıcı her liste isteğinde yeni çerez alır, parçalar 60 sn'den eski
// çerezle 403 verir (gerçek sitelerdeki gibi; eklentinin tazelemesini dener)
const tokAge = (req) => Date.now() - Number((/(?:^|; )livetok=t(\d+)/.exec(req.headers.cookie || '') || [])[1] || 0);
app.use('/live-auth', (req, res, next) => {
  res.set('cache-control', 'no-store');
  if (req.path.endsWith('.m3u8')) res.cookie('livetok', `t${Date.now()}`, { path: '/' });
  else if (req.path.endsWith('.ts') && tokAge(req) > 60000) return res.status(403).send('çerez eski');
  next();
}, express.static(path.join(ROOT, 'testmedia/live')));
app.get('/watch/live-auth', (req, res) => {
  res.cookie('livetok', `t${Date.now()}`, { path: '/' });
  res.send(page('Çerezli Canlı Yayın', `
  <div class="p"><video id="v" controls muted autoplay></video></div>
  <script src="/vendor/hls.js"></script>
  <script>const h = new Hls(); h.loadSource('/live-auth/master.m3u8'); h.attachMedia(document.getElementById('v'));</script>`));
});
app.get('/vendor/hls.js', (req, res) => res.sendFile(path.join(ROOT, 'node_modules/hls.js/dist/hls.min.js')));

const page = (title, body) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>
<style>body{background:#111;color:#eee;font-family:sans-serif;margin:0;padding:20px}.p{position:relative;width:960px;height:540px;background:#000}
.p video{width:100%;height:100%}.big{position:absolute;inset:0;display:grid;place-items:center}.big button{font-size:40px;padding:20px 40px;border-radius:50px;cursor:pointer}</style>
</head><body><h1>${title}</h1>${body}</body></html>`;

app.get('/', (req, res) => res.send(page('Test Sitesi', `<ul>
  <li><a href="/watch/hls">HLS film (3 çözünürlük, 2 ses, 2 altyazı)</a></li>
  <li><a href="/watch/single">Tek çözünürlüklü HLS (1080p, ses gömülü)</a></li>
  <li><a href="/watch/mp4">MP4 film + harici SRT</a></li>
  <li><a href="/watch/demo">Demo: gün batımı (1080p, EN/TR altyazı)</a></li>
  <li><a href="/watch/live">Canlı yayın (önce npm run fakelive)</a></li>
  <li><a href="/watch/live-auth">Çerezli canlı yayın (çerez 60 sn'de eskir)</a></li>
  <li><a href="/watch/protected">Korumalı site (iframe + bot tespiti + gizli playlist)</a></li></ul>`)));

mountProtected(app, ROOT, PORT, page);

app.get('/watch/live', (req, res) => res.send(page('Canlı Yayın', `
  <div class="p"><video id="v" controls muted autoplay></video></div>
  <script src="/vendor/hls.js"></script>
  <script>const h = new Hls(); h.loadSource('/live/master.m3u8'); h.attachMedia(document.getElementById('v'));</script>`)));

app.get('/watch/hls', (req, res) => res.send(page('Örnek Film (HLS)', `
  <div class="p"><video id="v"></video><div class="big" id="b"><button class="vjs-big-play-button">▶ Oynat</button></div></div>
  <script src="/vendor/hls.js"></script>
  <script>
    document.getElementById('b').onclick = () => {
      document.getElementById('b').remove();
      const h = new Hls(); h.loadSource('/media/hls/master.m3u8'); h.attachMedia(document.getElementById('v'));
      document.getElementById('v').muted = true; document.getElementById('v').play();
    };
  </script>`)));

app.get('/watch/single', (req, res) => res.send(page('Tek Kalite (HLS)', `
  <div class="p"><video id="v"></video><div class="big" id="b"><button class="vjs-big-play-button">▶ Oynat</button></div></div>
  <script src="/vendor/hls.js"></script>
  <script>
    document.getElementById('b').onclick = () => {
      document.getElementById('b').remove();
      const h = new Hls(); h.loadSource('/media/single/index.m3u8'); h.attachMedia(document.getElementById('v'));
      document.getElementById('v').muted = true; document.getElementById('v').play();
    };
  </script>`)));

app.get('/watch/demo', (req, res) => res.send(page(String(req.query.title || 'Sunset').replace(/[<>&"]/g, ''), `
  <div class="p"><video id="v"></video><div class="big" id="b"><button class="vjs-big-play-button">▶ Oynat</button></div></div>
  <script src="/vendor/hls.js"></script>
  <script>
    document.getElementById('b').onclick = () => {
      document.getElementById('b').remove();
      const h = new Hls(); h.loadSource('/media/demo/master.m3u8'); h.attachMedia(document.getElementById('v'));
      document.getElementById('v').muted = true; document.getElementById('v').play();
    };
  </script>`)));

app.get('/subs/movie.tr.srt', (req, res) => {
  let out = '';
  for (let i = 0; i < 150; i++) {
    const t = i * 2;
    const ts = (s) => `00:${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')},500`;
    out += `${i + 1}\n${ts(t)} --> ${ts(t + 1)}\nHarici SRT satırı ${i + 1}\n\n`;
  }
  res.type('application/x-subrip').send(out);
});

app.get('/watch/mp4', (req, res) => res.send(page('Örnek Film (MP4)', `
  <div class="p"><video id="v" controls></video><div class="big" id="b"><button class="play">▶ Oynat</button></div></div>
  <script>
    document.getElementById('b').onclick = () => {
      document.getElementById('b').remove();
      const v = document.getElementById('v'); v.src = '/media/movie.mp4'; v.muted = true; v.play();
      fetch('/subs/movie.tr.srt');
    };
  </script>`)));

app.listen(PORT, () => console.log(`Test sitesi: http://localhost:${PORT}`));
