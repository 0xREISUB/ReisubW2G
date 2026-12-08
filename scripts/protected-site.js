// Gerçek film sitelerindeki yaygın engelleri taklit eden test sayfası:
// - Oynatıcı başka bir kökenden iframe içinde ("site içinde site"), çerçeve dışında açılmaz
// - Referrer kontrolü, başsız tarayıcı / webdriver / CDP(devtools) tespiti
// - Reklam katmanı (ilk tıklama pop-up açar), oynat düğmesi sadece gerçek (isTrusted) tıklamayı kabul eder
// - Playlist ağdan .m3u8 olarak gelmez: JSON içinde base64 gelir ve blob: URL ile yüklenir
// - Varyant listeleri uzantısız, text/plain; video segmentleri PNG başlığıyla kamufle edilmiş
import fs from 'node:fs';
import path from 'node:path';

// 1x1 şeffaf PNG (67 bayt)
const PNG = Buffer.from(
  '89504e470d0a1a0a0000000d4948445200000001000000010806000000' +
    '1f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);

export function mountProtected(app, ROOT, PORT, page) {
  const PARENT = `http://localhost:${PORT}`;
  const EMBED = `http://127.0.0.1:${PORT}`;
  const hlsDir = path.join(ROOT, 'testmedia/hls');
  const needEmbedRef = (req, res) => {
    const ref = req.headers.referer || '';
    if (!ref.startsWith(EMBED)) {
      res.status(403).send('Yalnızca gömülü oynatıcıdan erişilebilir');
      return false;
    }
    return true;
  };

  // Ana site: reklam katmanı + başka kökenden iframe
  app.get('/watch/protected', (req, res) =>
    res.send(
      page(
        'Korumalı Film Sitesi',
        `<div class="p" style="position:relative">
          <iframe src="${EMBED}/embed/abc${req.query.gercek ? '?gercek=1' : ''}" width="960" height="540" frameborder="0" allow="autoplay; fullscreen" allowfullscreen></iframe>
          <div id="ad" style="position:absolute;inset:0;background:rgba(200,0,80,.35);display:grid;place-items:center;font-size:28px;cursor:pointer">REKLAM — kapatmak için tıkla</div>
        </div>
        <script>document.getElementById('ad').onclick=function(){window.open('/ad','_blank');this.remove();}</script>`,
      ),
    ),
  );
  app.get('/ad', (req, res) => res.send(page('Reklam', '<h2>Reklam sayfası</h2>')));

  // Gömülü oynatıcı (127.0.0.1 = farklı köken)
  app.get('/embed/:id', (req, res) => {
    res.send(
      page(
        'Oynatıcı',
        `<div id="msg" style="position:absolute;top:4px;left:8px;color:#f66"></div>
        <div class="p" style="width:100%;height:480px"><video id="v" style="width:100%;height:100%"></video>
        <div class="big" id="b"><button class="vjs-big-play-button">▶</button></div></div>
        <script src="/vendor/hls.js"></script>
        <script>
        (async function () {
          const fails = [];
          if (window.top === window.self) fails.push('çerçeve dışında açıldı');
          if (!document.referrer.startsWith('${PARENT}')) fails.push('referrer: ' + (document.referrer || 'yok'));
          // ?gercek=1: eklenti testi — gerçek kullanıcı tarayıcısını temsil eder, otomasyon parmak izi kontrolleri atlanır
          const realUser = ${req.query.gercek ? 'true' : 'false'};
          if (!realUser) {
          if (navigator.webdriver) fails.push('webdriver');
          if (/Headless/i.test(navigator.userAgent)) fails.push('UA headless');
          if (navigator.userAgentData && navigator.userAgentData.brands.some((b) => /Headless/i.test(b.brand))) fails.push('UA-CH headless');
          if (!window.outerWidth || !window.outerHeight) fails.push('outer boyut 0');
          if (!navigator.plugins.length) fails.push('eklenti yok');
          if (!window.chrome) fails.push('window.chrome yok');
          try {
            const gl = document.createElement('canvas').getContext('webgl');
            const d = gl.getExtension('WEBGL_debug_renderer_info');
            const r = gl.getParameter(d.UNMASKED_RENDERER_WEBGL);
            if (/SwiftShader|llvmpipe/i.test(r)) fails.push('WebGL ' + r);
          } catch (e) {}
          let cdp = false;
          const err = new Error();
          Object.defineProperty(err, 'stack', { get() { cdp = true; return ''; } });
          console.debug(err);
          const el = document.createElement('div');
          Object.defineProperty(el, 'id', { get() { cdp = true; return 'x'; } });
          console.log(el);
          if (!/\\[native code\\]/.test(Function.prototype.toString.call(console.log))) fails.push('console yamalı');
          await new Promise((r) => setTimeout(r, 100));
          if (cdp) fails.push('devtools/CDP');
          }
          if (fails.length) {
            document.body.innerHTML = '<h1 style="color:#f55">Bot tespit edildi</h1><p>' + fails.join(' · ') + '</p>';
            document.title = 'BOT: ' + fails.join(', ');
            return;
          }
          document.title = 'Embed OK';
          const b = document.getElementById('b');
          b.onclick = async (ev) => {
            if (!ev.isTrusted) { document.getElementById('msg').textContent = 'Sahte tıklama reddedildi'; return; }
            b.remove();
            const j = await fetch('/api/src/' + location.pathname.split('/').pop()).then((r) => r.json());
            const text = new TextDecoder().decode(Uint8Array.from(atob(j.d), (c) => c.charCodeAt(0)));
            const url = URL.createObjectURL(new Blob([text], { type: 'application/vnd.apple.mpegurl' }));
            class L extends Hls.DefaultConfig.loader {
              load(ctx, cfg, cbs) {
                const ok = cbs.onSuccess;
                cbs.onSuccess = (resp, st, c, n) => {
                  if (resp.data instanceof ArrayBuffer && /\\.png/.test(c.url)) resp.data = resp.data.slice(${PNG.length});
                  ok(resp, st, c, n);
                };
                super.load(ctx, cfg, cbs);
              }
            }
            const h = new Hls({ fLoader: L });
            h.loadSource(url);
            const v = document.getElementById('v');
            h.attachMedia(v);
            v.muted = true;
            v.play();
          };
        })();
        </script>`,
      ),
    );
  });

  // Kaynak API: master playlist JSON içinde base64
  app.get('/api/src/:id', (req, res) => {
    if (!needEmbedRef(req, res)) return;
    let m = fs.readFileSync(path.join(hlsDir, 'master.m3u8'), 'utf8');
    m = m.replace(/URI="([^"/]+)\/index\.m3u8"/g, (_, n) => `URI="${EMBED}/pl/${n}"`);
    m = m.replace(/^(v\d+)\/index\.m3u8$/gm, (_, n) => `${EMBED}/pl/${n}`);
    res.json({ d: Buffer.from(m, 'utf8').toString('base64') });
  });

  // Uzantısız, text/plain varyant listeleri
  app.get('/pl/:name', (req, res) => {
    if (!needEmbedRef(req, res)) return;
    const n = req.params.name.replace(/[^\w]/g, '');
    let t = fs.readFileSync(path.join(hlsDir, n, 'index.m3u8'), 'utf8');
    t = t.replace(/^([^#\s].*)$/gm, (line) =>
      n.startsWith('v') ? `${EMBED}/sg/${n}/${line.replace('.ts', '.png')}` : `${EMBED}/media/hls/${n}/${line}`,
    );
    res.type('text/plain').send(t);
  });

  // PNG kılığındaki TS segmentleri
  app.get('/sg/:name/:file', (req, res) => {
    if (!needEmbedRef(req, res)) return;
    const n = req.params.name.replace(/[^\w]/g, '');
    const f = req.params.file.replace(/[^\w.]/g, '').replace('.png', '.ts');
    const p = path.join(hlsDir, n, f);
    if (!fs.existsSync(p)) return res.status(404).end();
    res.type('image/png').send(Buffer.concat([PNG, fs.readFileSync(p)]));
  });
}
