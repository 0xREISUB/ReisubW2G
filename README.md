# ReisubW2G — birlikte izle (v0.1, prototip)

Bir sayfa bağlantısı verirsin; sunucu başsız bir Chrome ile sayfayı açar, videoyu başlatır,
ağ trafiğinden video kaynağını (HLS `.m3u8` / MP4) yakalar, **en yüksek çözünürlüğü**
**400 MB'lık sunucu tamponuna** ön-yükler ve odadaki herkesin aynı anda izlemesini sağlar.

## Çalıştırma

```bash
npm install
npm start            # http://localhost:3000
```

Gereken: Node 20+, Google Chrome (yoksa Playwright Chromium ya da `CHROME_PATH`).
İsteğe bağlı: `ffmpeg` (tek çözünürlüklü kaynaklara alt kalite üretmek için).

| Ortam değişkeni | Varsayılan | Açıklama |
|---|---|---|
| `PORT` | 3000 | HTTP/WebSocket portu |
| `CACHE_MB` | 400 | Oda başına sunucu tamponu |
| `CHROME_PATH` | – | Belirli bir Chrome/Chromium yolu |
| `CAPTURE_MODE` | `auto` | `auto`: Xvfb varsa sanal ekranda gerçek Chrome penceresi, yoksa başsız · `xvfb` · `headless` · `headful` |
| `HEADFUL` | – | `1` verilirse yakalama tarayıcısı ekranında görünür açılır |
| `TRANSCODE_JOBS` | 2 | Aynı anda çalışan ffmpeg küçültme işi |

## Özellikler

- **Kaynak yakalama**: Playwright ile sayfa açılır, oynat düğmeleri/iframe'ler denenir, açılır reklam
  pencereleri kapatılır. `.m3u8`, `.mp4/.webm`, `.vtt/.srt/.ass` istekleri ve `<video>/<track>` öğeleri
  toplanır. İstek başlıkları (Referer, Cookie, User-Agent) saklanır ve proxy'de tekrar kullanılır.
- **Korumaları aşma** (`src/stealth.js`): Gömülü oynatıcıların ("site içinde site") tipik engelleri
  aşılır. Bunlar arasında `navigator.webdriver`, HeadlessChrome UA/Client Hints, CDP/devtools console
  sızıntıları, `Function.toString` kontrolleri, eklenti/`window.chrome`/WebGL (SwiftShader) izleri,
  pencere boyutu ve `window.close` var. Varsayılan olarak Chrome, Xvfb sanal ekranında gerçek pencere
  olarak açılır. Oynat düğmelerine iç içe tüm iframe'lerde **gerçek (isTrusted)** fare tıklamasıyla
  basılır, üstünü örten reklam katmanları önce kapatılır. Koruma betiği sayfayı about:blank/google'a
  kaçırırsa geri dönülür.
- **Gizli kaynaklar**: `blob:`/`data:` URL ile bellekte oluşturulan playlist'ler, uzantısız ya da yanlış
  içerik türüyle gelen m3u8'ler (gövdeden tanınır) ve PNG/JPEG kılığına sokulmuş segmentler
  (sahte başlık atılıp gerçek TS/fMP4 ayıklanır) yakalanır.
- **Çerçeve listesi**: Sayfadaki iframe'ler başlık ve boyutlarıyla listelenir. "Doğrudan aç" ile oynatıcı
  iframe'i üst sayfanın Referer'ıyla tek başına açılabilir.
- **Aday puanlama**: Master playlist, uzun süre ve yüksek çözünürlük öne çıkar; kısa videolar
  (reklam) ve 5 MB altı dosyalar elenir. Oda kurucusu listeden elle de seçebilir.
- **Uzaktan tarayıcı görünümü**: Yakalama sırasında başsız tarayıcının ekranı odada canlı görünür;
  kurucu görüntüye tıklayarak reklam kapatabilir, oynat'a basabilir, bölüm seçebilir.
- **En yüksek çözünürlük + 400 MB tampon**: Sunucu en yüksek varyantı ve varsayılan ses parçasını
  oynatma konumunun ilerisinden indirir. Tampon dolunca geride kalan parçalar atılır, izledikçe ilerler.
  Diğer çözünürlükler isteyen olursa anında indirilip aynı önbellekte paylaşılır.
- **Senkron oynatma**: Oynat/durdur/atla herkese uygulanır. Oynat'a basınca herkesin belirli bir süre
  (varsayılan 8 sn) arabelleğe alması beklenir, sonra herkes aynı anda başlar. Biri takılırsa herkes
  durur ve bekler. Küçük sapmalar oynatma hızıyla, büyükler atlamayla düzeltilir.
- **Kişisel çözünürlük**: Otomatik (bağlantıya göre) ya da elle seçilir. Kimse diğerini etkilemez.
  Seçim döner çarkla yapılır: çevirmek göz gezdirir, uygulamak için satıra tıklanır.
- **Alt kaliteler**: Kaynak yalnızca tek çözünürlük veriyorsa (ör. 1080p) sunucu 720p, 480p, 360p ve
  144p varyantları ekler. Biri seçince segmentler ffmpeg ile (düşük öncelikte, zaman damgaları korunarak)
  küçültülür, sonraki birkaç segment önceden hazırlanır ve sonuç önbelleğe girer. Otomatik mod
  orijinalde kalır; küçültülmüş kaliteler yalnızca elle seçilir. Canlı yayınlarda ve şifreli
  segmentlerde, ayrıca doğrudan MP4 dosyalarında yapılmaz.
- **Ses ve altyazı**: Sitedeki ses parçaları (örn. Türkçe dublaj) ve altyazılar (HLS segmentli WebVTT,
  harici SRT/VTT/ASS) listelenir. **Çift altyazı** desteklenir. Kurucunun seçimleri oda varsayılanıdır
  ve izleyicilere açık gelir. İzleyici kendi seçimini yapınca kişisel moda geçer. Ses ve altyazı da
  kalite gibi döner çarkla seçilir. Altyazı görünümü kişiye özeldir: yazı ve ikinci altyazı rengi,
  yükseklik, yazı tipi, kalınlık, kenar (yok, çerçeve, gölge; rengi ve kalınlığı), arka plan kutusu (rengi ve
  opaklığı). Canlı önizlemeyle ayarlanır. Altyazı kaydırma,
  boyut ve dosya yükleme de var.
- **OpenSubtitles**: Ses ve altyazı menüsündeki "Altyazı ara" ile aranır. Herkes kendi API anahtarını
  kullanır: anahtar yalnızca kendi tarayıcısında saklanır, arama ve indirme oradan doğrudan
  OpenSubtitles'a gider, indirme hakkı da o kişiden düşer (isteğe bağlı giriş, şifre saklanmaz).
  İndirilen altyazı odaya eklenir ve herkes listede görür. Kurucu eklediyse oda varsayılanı olur. Aynı dosya
  odada varsa yeniden indirilmez. Doğrudan MP4 dosyalarında dosya hash'iyle birebir eşleşen altyazılar
  öne çıkar. Eski Türkçe kodlamalı (Windows-1254) dosyalar düzgün okunur.
- **Bildirimler**: Sunucuda olan her şey (tarayıcı, yakalanan istekler, aday analizi, ön-yükleme,
  tampon durumu, hatalar, üye olayları) baloncuk + bildirim geçmişi olarak gösterilir. Ayrıca istatistik
  paneli, üye listesi (çözünürlük, tampon, sapma, ping), sohbet ve masaüstü bildirimi seçeneği bulunur.

## Kendi tarayıcınla gönderme (ReisubW2G eklentisi)

Sunucudaki Chrome otomasyonla yönetildiği için Cloudflare Turnstile gibi doğrulamalar onu içeri almaz
(kutuya uzaktan sen tıklasan da). Bu sitelerde `extension/` klasöründeki Chrome eklentisi kullanılır:

1. Odada **Video ekle → Kendi tarayıcınla gönder → Eklentiyi indir** (`/w2g-eklenti.zip`).
2. `chrome://extensions` → Geliştirici modu → Paketlenmemiş öğe yükle → çıkarılan klasör.
3. **Eklenti bağlantısını kopyala** (anahtar + kurucu jetonu) ve eklenti penceresine yapıştır.
4. Sayfayı kendi Chrome'unda aç, doğrulamayı kendin geç, videoyu başlat, eklentide **Odaya gönder**.

Eklenti ağdaki m3u8/mp4/vtt isteklerini (başlıklarıyla), bellekte üretilen (blob) ve uzantısız
playlistleri görür; `POST /api/rooms/:oda/extension` ile sunucuya yollar. Sunucu adayları her zamanki gibi
analiz edip en iyisini seçer, video yine sunucu üzerinden dağıtılır. Cloudflare çerezleri
(`cf_clearance`, `__cf_bm` …) sunucuya gönderilmez. Video sunucusu linki senin IP'ne bağladıysa sunucu
açamaz; bu durumda bildirim gelir.

## Mimari

```
src/server.js     Express + WebSocket, proxy uçları
src/room.js       Oda durumu, senkron, hazır-bekleme, bildirim yayını
src/capture.js    Playwright ile kaynak yakalama, uzaktan görünüm, eklentiden gelen adaylar
src/auth.js       ACCESS_KEY şifresi, davet bağlantısı, eklenti başlığı (x-w2g-key)
extension/        Chrome eklentisi (MV3): kendi tarayıcından medya linki gönderme
src/source.js     HLS/MP4 proxy, önbellek, ön-yükleme, altyazı birleştirme
src/cache.js      Bayt sınırlı, oynatma konumuna göre tahliye eden önbellek
src/playlist.js   m3u8 ayrıştırma / yeniden yazma
src/subtitles.js  VTT/SRT/ASS dönüşümleri, dil tahmini
src/ladder.js     Tek çözünürlüklü kaynaklar için ffmpeg ile alt kaliteler
public/           Arayüz (hls.js, özel kontroller, altyazı çizici)
```

Proxy uçları: `/hls/:oda/master.m3u8`, `/hls/:oda/pl?u=`, `/hls/:oda/seg?u=`, `/file/:oda/media`,
`/subs/:oda/:id.vtt`, alt kaliteler için `/hls/:oda/tx.m3u8?h=` ve `/hls/:oda/tx?h=&i=`. OpenSubtitles için
`POST /api/rooms/:oda/opensubtitles` ve `GET /api/rooms/:oda/moviehash`.

## Test

```bash
npm run testmedia      # ffmpeg ile 3 çözünürlük + 2 ses + 2 altyazılı HLS, tek çözünürlüklü HLS ve MP4 üretir
npm run testsite       # http://localhost:8090 sahte film siteleri (Referer ister)
                       #  /watch/protected: başka kökenden iframe, bot/devtools tespiti, isTrusted tıklama,
                       #  blob playlist, uzantısız listeler, PNG kılığında segmentler
                       #  (?gercek=1: otomasyon parmak izi kontrolleri kapalı, eklenti testi için)
node scripts/smoke-test.js http://localhost:8090/watch/hls   # uçtan uca test
```

## Bilinen sınırlar (v0.1)

- DRM'li içerik (Widevine vb.) desteklenmez ve desteklenmeyecek. DASH (`.mpd`) henüz yok.
- Süreli imzalı bağlantılar dolabilir. O zaman bağlantıyı yeniden yükle.
- CAPTCHA / Cloudflare Turnstile otomatik çözülmez ve atlatılmaz. Bu siteler için ReisubW2G eklentisini kullan.
- `ACCESS_KEY` ayarlı değilse kimlik doğrulama yok; sunucuya koyarken mutlaka ayarla.
- Yalnızca izleme hakkın olan içerikler için kullan.
