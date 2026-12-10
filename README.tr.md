<div align="center">

# ReisubW2G

**Aynı film, aynı saniye.**

Bir film sayfasının bağlantısını yapıştır. Sunucu videoyu bulur, en iyi kalitede hazırlar ve odadaki
herkese aynı anda oynatır. Durdur dediğinde herkes durur, başlat dediğinde herkes başlar.

[English](README.md) · **Türkçe**

</div>

![Üç kişinin izlediği bir oda: video altyazıyla oynuyor, sağda sohbet açık](docs/screenshots/room.jpg)

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/quality.jpg" alt="Oynatıcının üstünde açık kalite çarkı: Otomatik, 1080p ve küçültülmüş 720p, 480p, 360p" /></td>
    <td width="50%"><img src="docs/screenshots/subtitle-style.jpg" alt="Canlı önizlemeli altyazı görünümü paneli: renkler, yazı tipi, kenar ve arka plan" /></td>
  </tr>
  <tr>
    <td><b>Kalite sana özel.</b> Çarkı çevirerek göz at, uygulamak için satıra tıkla. Tek çözünürlüklü kaynaklara 720p'den 144p'ye kadar alt kaliteler sunucuda ffmpeg ile eklenir.</td>
    <td><b>Altyazı senin zevkine göre.</b> Aynı anda iki altyazı; renk, çerçeve ya da gölge, arka plan kutusu, yazı tipi, kalınlık ve yükseklik. Canlı önizlemeyle, cihaz başına saklanır.</td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/capture.jpg" alt="Video ekle penceresi: sunucudaki tarayıcının canlı görüntüsü ve bulunan videolar" /></td>
    <td><img src="docs/screenshots/people.jpg" alt="Kişiler sekmesi: herkesin kalitesi, tamponu, senkron farkı ve pingi" /></td>
  </tr>
  <tr>
    <td><b>Videoyu senin yerine bulur.</b> Sunucudaki tarayıcıyı canlı izle, reklamı ya da oynat düğmesini kendin geç, puanlanmış adaylardan seç.</td>
    <td><b>Herkes göz önünde.</b> Kim arabelleğe alıyor, kim hangi kalitede, senkron farkı ve ping. Oynatma herkesin birkaç saniyesi hazır olunca başlar.</td>
  </tr>
</table>

<p align="center"><img src="docs/screenshots/mobile.jpg" width="300" alt="Telefonda oda: üstte altyazılı oynatıcı, altta sohbet" /></p>

## Nasıl çalışır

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
| `ACCESS_KEY` | – | Sitenin şifresi. Davet bağlantısı onu taşır, misafir tek tıkla girer. **Sunucuda mutlaka ayarla.** |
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
- **Canlı yayın**: Kimse kimseyi beklemez. Herkes yayını bağlantısının izin verdiği kadar yakından
  izler; durdurmak ve geri sarmak kişiseldir. Bağlantı yetişmezse kalite adım adım düşer (sunucunun
  ürettiği 144p'ye kadar); yine de çok geride kalan yayının ucuna atlanır. Sunucu yayını odaya
  açıldığı andan itibaren biriktirir, **Canlıya dön** ve geri sarma bu sayede çalışır; ne kadar geri
  sarılabileceği tampon boyutuna bağlıdır.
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
- **Perde ışığı**: Videonun renkleri oynatıcının çevresine yumuşakça yansır; gücü ayarlanabilir.
- **İki dil**: Türkçe ve İngilizce. Tarayıcı diline göre seçilir, Ayarlar'dan değiştirilebilir.
- **Bildirimler**: Sunucuda olan her şey (tarayıcı, yakalanan istekler, aday analizi, ön-yükleme,
  tampon durumu, hatalar, üye olayları) baloncuk + bildirim geçmişi olarak gösterilir. Ayrıca istatistik
  paneli, üye listesi (çözünürlük, tampon, sapma, ping), sohbet ve masaüstü bildirimi seçeneği bulunur.

## Kendi tarayıcınla gönderme (ReisubW2G eklentisi)

Sunucudaki Chrome otomasyonla yönetildiği için Cloudflare Turnstile gibi doğrulamalar onu içeri almaz
(kutuya uzaktan sen tıklasan da). Bu sitelerde `extension/` klasöründeki tarayıcı eklentisi kullanılır (aynı klasör Chrome, Edge,
Brave, Firefox 128+ ve Zen'de çalışır):

1. Odada **Video ekle → Kendi tarayıcınla gönder → Eklentiyi indir** (`/w2g-eklenti.zip`).
2. Chrome: `chrome://extensions` → Geliştirici modu → Paketlenmemiş öğe yükle → çıkarılan klasör.
   Firefox/Zen: `about:debugging#/runtime/this-firefox` → Geçici eklenti yükle → `manifest.json`
   (tarayıcı kapanınca kalkar; kalıcı kurulum için eklentinin addons.mozilla.org'da imzalanması gerekir).
3. **Eklenti bağlantısını kopyala** (anahtar + kurucu jetonu) ve eklenti penceresine yapıştır.
4. Sayfayı kendi tarayıcında aç, doğrulamayı kendin geç, videoyu başlat, eklentide **Odaya gönder**.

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
extension/        Tarayıcı eklentisi (MV3, Chrome ve Firefox): kendi tarayıcından medya linki gönderme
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

Yukarıdaki görüntüler üretilmiş bir demodan (ffmpeg'in çizdiği gün batımı, İngilizce ve Türkçe altyazı)
ve betikle kurulan üç kişilik bir odadan alınır:

```bash
npm run demomedia            # testmedia/demo, http://localhost:8090/watch/demo
npm run screenshots          # docs/screenshots/*.jpg (LANG=tr ile Türkçe arayüz, docs/screenshots/tr/)
```

## Bilinen sınırlar (v0.1)

- DRM'li içerik (Widevine vb.) desteklenmez ve desteklenmeyecek. DASH (`.mpd`) henüz yok.
- Süreli imzalı bağlantılar dolabilir. O zaman bağlantıyı yeniden yükle.
- CAPTCHA / Cloudflare Turnstile otomatik çözülmez ve atlatılmaz. Bu siteler için ReisubW2G eklentisini kullan.
- `ACCESS_KEY` ayarlı değilse kimlik doğrulama yok; sunucuya koyarken mutlaka ayarla.
- Yalnızca izleme hakkın olan içerikler için kullan.
