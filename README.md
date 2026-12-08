# w2g — birlikte izle (v0.1, prototip)

Bir sayfa bağlantısı verirsin; sunucu başsız bir Chrome ile sayfayı açar, videoyu başlatır,
ağ trafiğinden video kaynağını (HLS `.m3u8` / MP4) yakalar, **en yüksek çözünürlüğü**
**400 MB'lık sunucu tamponuna** ön-yükler ve odadaki herkesin aynı anda izlemesini sağlar.

## Çalıştırma

```bash
npm install
npm start            # http://localhost:3000
```

Gereken: Node 20+, Google Chrome (yoksa Playwright Chromium ya da `CHROME_PATH`).

| Ortam değişkeni | Varsayılan | Açıklama |
|---|---|---|
| `PORT` | 3000 | HTTP/WebSocket portu |
| `CACHE_MB` | 400 | Oda başına sunucu tamponu |
| `CHROME_PATH` | – | Belirli bir Chrome/Chromium yolu |
| `HEADFUL` | – | `1` verilirse yakalama tarayıcısı görünür açılır |

## Özellikler

- **Kaynak yakalama**: Playwright ile sayfa açılır, oynat düğmeleri/iframe'ler denenir, açılır reklam
  pencereleri kapatılır. `.m3u8`, `.mp4/.webm`, `.vtt/.srt/.ass` istekleri ve `<video>/<track>` öğeleri
  toplanır. İstek başlıkları (Referer, Cookie, User-Agent) saklanır ve proxy'de tekrar kullanılır.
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
- **Ses ve altyazı**: Sitedeki ses parçaları (örn. Türkçe dublaj) ve altyazılar (HLS segmentli WebVTT,
  harici SRT/VTT/ASS) listelenir. **Çift altyazı** desteklenir. Kurucunun seçimleri oda varsayılanıdır
  ve izleyicilere açık gelir. İzleyici kendi seçimini yapınca kişisel moda geçer. Altyazı kaydırma,
  boyut ve dosya yükleme de var.
- **Bildirimler**: Sunucuda olan her şey (tarayıcı, yakalanan istekler, aday analizi, ön-yükleme,
  tampon durumu, hatalar, üye olayları) baloncuk + bildirim geçmişi olarak gösterilir. Ayrıca istatistik
  paneli, üye listesi (çözünürlük, tampon, sapma, ping), sohbet ve masaüstü bildirimi seçeneği bulunur.

## Mimari

```
src/server.js     Express + WebSocket, proxy uçları
src/room.js       Oda durumu, senkron, hazır-bekleme, bildirim yayını
src/capture.js    Playwright ile kaynak yakalama ve uzaktan görünüm
src/source.js     HLS/MP4 proxy, önbellek, ön-yükleme, altyazı birleştirme
src/cache.js      Bayt sınırlı, oynatma konumuna göre tahliye eden önbellek
src/playlist.js   m3u8 ayrıştırma / yeniden yazma
src/subtitles.js  VTT/SRT/ASS dönüşümleri, dil tahmini
public/           Arayüz (hls.js, özel kontroller, altyazı çizici)
```

Proxy uçları: `/hls/:oda/master.m3u8`, `/hls/:oda/pl?u=`, `/hls/:oda/seg?u=`, `/file/:oda/media`,
`/subs/:oda/:id.vtt`.

## Test

```bash
npm run testmedia      # ffmpeg ile 3 çözünürlük + 2 ses + 2 altyazılı HLS ve MP4 üretir
npm run testsite       # http://localhost:8090 sahte film sitesi (Referer ister)
node scripts/smoke-test.js http://localhost:8090/watch/hls   # uçtan uca test
```

## Bilinen sınırlar (v0.1)

- DRM'li içerik (Widevine vb.) desteklenmez ve desteklenmeyecek. DASH (`.mpd`) henüz yok.
- Süreli imzalı bağlantılar dolabilir. O zaman bağlantıyı yeniden yükle.
- Bot korumalı siteler başsız tarayıcıyı engelleyebilir. Uzaktan görünümden elle müdahale gerekebilir.
- Kimlik doğrulama yok. Proxy uçları oda koduna sahip herkese açık. Yerel ağ/deneme amaçlıdır.
- Yalnızca izleme hakkın olan içerikler için kullan.
