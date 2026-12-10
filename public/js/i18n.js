// Dil desteği (Türkçe / English).
// Kaynak dil Türkçe: arayüz, sunucu bildirimleri ve sabit HTML Türkçe yazılır. İngilizce seçildiyse
// sayfaya yazılan her metin (metin düğümleri ve title/placeholder/aria-label) aşağıdaki sözlükten
// çevrilir. Değişken içeren cümleler {a} gibi yer tutucularla kalıp olarak yazılır; yakalanan parçalar
// da ayrıca çevrilir. " · " ve " — " ile ayrılmış metinler parça parça çevrilir.
// translate="no" taşıyan öğelerin içine (sohbet, isimler, altyazılar) dokunulmaz.
(function () {
  const saved = localStorage.getItem('w2g-lang');
  const lang = saved === 'tr' || saved === 'en' ? saved : /^tr\b/i.test(navigator.language || '') ? 'tr' : 'en';
  document.documentElement.lang = lang;
  document.cookie = `w2g_lang=${lang}; path=/; max-age=31536000; samesite=lax`;

  const EN = [
    // ---- genel / başlık çubuğu
    ['ReisubW2G · oda', 'ReisubW2G · room'],
    ['ReisubW2G · birlikte izle', 'ReisubW2G · watch together'],
    ['Oda', 'Room'],
    ['Ana sayfa', 'Home'],
    ['Davet bağlantısını kopyala', 'Copy invite link'],
    ['Kaynak aranıyor', 'Finding source'],
    ['Kaynak yakalamayı göster', 'Show source capture'],
    ['Bağlanıyor', 'Connecting'],
    ['Bağlı', 'Connected'],
    ['Bağlantı koptu', 'Disconnected'],
    ['Sunucu bağlantısı', 'Server connection'],
    ['Video ekle', 'Add video'],
    ['İstatistikler', 'Stats'],
    ['Ayarlar', 'Settings'],
    ['Odadakiler', 'People in the room'],
    ['Kapat', 'Close'],
    ['Misafir', 'Guest'],
    ['Odada görünecek adın?', 'Your name in the room?'],
    ['Davet bağlantısı (kopyala)', 'Invite link (copy)'],
    ['Eklenti bağlantısı (kopyala)', 'Extension link (copy)'],

    // ---- giriş sayfası
    ['Aynı film, aynı saniye.', 'Same movie, same second.'],
    ['Bir oda aç, film sayfasının bağlantısını yapıştır. Videoyu biz bulur, en iyi kalitede hazırlarız; durdur dediğinde herkes durur, başlat dediğinde herkes başlar.', 'Open a room and paste a movie page link. We find the video and prepare it in the best quality; pause and everyone pauses, play and everyone plays.'],
    ['Odaya gir', 'Join a room'],
    ['Görünecek adın', 'Your display name'],
    ['Örn. Yusuf', 'e.g. Alex'],
    ['Yeni oda aç', 'Open a new room'],
    ['ya da bir odaya katıl', 'or join a room'],
    ['Oda kodu ya da davet bağlantısı', 'Room code or invite link'],
    ['Katıl', 'Join'],
    ['Oda kodunu ya da davet bağlantısını yapıştır', 'Paste a room code or invite link'],
    ['Bu kodla açık bir oda yok. Kodu kontrol et ya da yeni oda aç.', 'No open room with this code. Check the code or open a new room.'],
    ['“{a}” kodlu oda artık yok: kapanmış ya da sunucu yeniden başlamış olabilir. Yeni bir oda açabilirsin.', 'Room “{a}” no longer exists: it was closed or the server restarted. You can open a new room.'],

    // ---- perde ve oynatıcı
    ['Perde boş', 'The screen is empty'],
    ['Bir film sayfasının bağlantısını ekle; videoyu bulup herkes için hazırlayalım.', 'Add a movie page link and we will find the video and get it ready for everyone.'],
    ['Henüz video yok', 'No video yet'],
    ['Video ekle düğmesiyle başla', 'Start with the Add video button'],
    ['Kurucunun video eklemesi bekleniyor', 'Waiting for the host to add a video'],
    ['Herkes hazırlanıyor', 'Everyone is getting ready'],
    ['Oynatılıyor', 'Playing'],
    ['Duraklatıldı', 'Paused'],
    ['Bitti', 'Ended'],
    ['Hazır', 'Ready'],
    ['Kaynak: {a}', 'Source: {a}'],
    ['Canlı', 'Live'],
    ['Canlıya dön', 'Go live'],
    ['Canlı yayının en güncel anına git', 'Jump to the latest moment of the live stream'],
    ['Canlı yayın', 'Live stream'],
    ['Herkes yayını kendi hızında, bağlantısının izin verdiği kadar yakından izler; durdurmak ve geri sarmak kişiseldir.', 'Everyone follows the stream as closely as their connection allows; pausing and rewinding only affect you.'],
    ['Bağlantısı canlıya yetişmeyenler için {a} sunucuda küçültülerek sunulacak', '{a} will be downscaled on the server for anyone whose connection can\'t keep up with the live stream'],
    ['Canlıdan çok geride kaldın, yayının ucuna atlandı', 'You fell far behind the live stream, so you jumped to the latest moment'],
    ['Bağlantın canlıya yetişmiyor', "Your connection can't keep up with the live stream"],
    ["Kalite {a}p'ye düşürüldü", 'Quality lowered to {a}p'],
    ['Bağlantı toparlandı', 'Connection recovered'],
    ['Canlıya yetişildi', 'Caught up with the live stream'],
    ['Yayın sitesi erişimi kesti', 'The video site cut off access'],
    ['Yayın sitesi parçaları vermiyor', "The video site isn't serving the stream"],
    ['Kaynak sunucu HTTP {a} ile isteklerimizi geri çeviriyor; büyük ihtimalle çok istek koruması. Sunucu istekleri seyreltiyor, genellikle birkaç dakikada kendiliğinden düzelir. 5 dakikadan uzun sürerse video sayfasını yenileyip eklentiden yeniden gönder.', 'The source server is refusing our requests with HTTP {a}, most likely a too-many-requests protection. The server is spacing out its requests; this usually clears on its own in a few minutes. If it lasts longer than 5 minutes, reload the video page and send it again from the extension.'],
    ['Eklenti bağlantıyı tazeliyor', 'The extension is keeping the link fresh'],
    ['Video sitesinin sekmesi açık kaldıkça güncel çerezler ve bağlantılar sunucuya iletiliyor', "While the video site's tab stays open, fresh cookies and links are passed to the server"],
    ['Kaynak sunucu HTTP {a} veriyor: sitenin oturumu kapanmış ya da süresi dolmuş olabilir. Video sayfasını yenileyip eklentiden yeniden gönder. İzlerken o sekmeyi açık tutmak kesilmeyi önleyebilir.', 'The source server returns HTTP {a}: the site session may have closed or expired. Reload the video page and send it again from the extension. Keeping that tab open while watching may prevent this.'],
    ['Yayın sitesine erişim geri geldi', 'Access to the video site is back'],
    ['Parçalar yeniden alınıyor', 'Segments are loading again'],
    ['Düşürüldü', 'Lowered'],
    ['Geride kaldığın kısım atlandı', 'The part you fell behind on was skipped'],
    ['Kalite sınırı kaldırıldı', 'Quality limit removed'],
    ['Durdur, yalnızca senin için (Boşluk)', 'Pause, just for you (Space)'],
    ['Oynat (Boşluk)', 'Play (Space)'],
    ['Canlı yayın, herkes kendi yerinde', 'Live, everyone at their own spot'],
    ['Yayının kendi altyazıları canlıda kullanılamıyor', "The stream's own subtitles can't be used while live"],
    ['Canlı yayın bitti', 'Live stream ended'],
    ['Kaydedilen {a} izlenebilir (tamponda kalan kadarı)', 'The recorded {a} can still be watched (as much as is in the buffer)'],
    ['Canlı yayın listesi alınamıyor', "Can't fetch the live stream playlist"],
    ['Canlı yayın listesi boş', 'The live stream playlist is empty'],
    ['Oynat', 'Play'],
    ['Oynat / durdur', 'Play / pause'],
    ['Herkes için oynat (Boşluk)', 'Play for everyone (Space)'],
    ['Herkes için durdur (Boşluk)', 'Pause for everyone (Space)'],
    ['10 sn geri (←)', 'Back 10 s (←)'],
    ['10 saniye geri', 'Back 10 seconds'],
    ['10 sn ileri (→)', 'Forward 10 s (→)'],
    ['10 saniye ileri', 'Forward 10 seconds'],
    ['Sesi kapat (M)', 'Mute (M)'],
    ['Sesi aç (M)', 'Unmute (M)'],
    ['Ses düzeyi', 'Volume'],
    ['Sohbete yaz (Enter)', 'Write in chat (Enter)'],
    ['Sohbete yaz', 'Write in chat'],
    ['Tam ekran (F)', 'Fullscreen (F)'],
    ['Tam ekrandan çık (F)', 'Exit fullscreen (F)'],
    ['Tam ekran', 'Fullscreen'],
    ['Bir şey yaz…', 'Say something…'],
    ['{a} sn', '{a} s'],
    ['+{a} sn', '+{a} s'],
    ['−{a} sn', '−{a} s'],
    ['Video sessiz başladı; sesi açmak için hoparlör düğmesine bas', 'The video started muted; press the speaker button to turn sound on'],
    ['Tarayıcın sesli otomatik oynatmaya izin vermedi', 'Your browser blocked autoplay with sound'],
    ['otomatik oynatma engellendi', 'autoplay blocked'],
    ['sessiz başlatıldı', 'started muted'],
    ['video hatası', 'video error'],
    ['Video oynatılamadı', 'The video could not be played'],
    ['Herkes hazırlanıyor', 'Everyone is getting ready'],
    ['{a} hazır', '{a} ready'],

    // ---- kalite
    ['Kalite', 'Quality'],
    ['yalnızca senin için', 'just for you'],
    ['Görüntü kalitesi', 'Video quality'],
    ['Görüntü kalitesi (yalnızca senin için)', 'Video quality (just for you)'],
    ['Çevirip göz at, seçmek için üstüne tıkla', 'Spin to browse, click to choose'],
    ['Çevirerek kalite seç', 'Spin to pick a quality'],
    ['Çevirerek seç', 'Spin to pick'],
    ['Otomatik', 'Auto'],
    ['Orijinal', 'Original'],
    ['Orijinal dosya', 'Original file'],
    ['Tarayıcının seçtiği', 'Browser’s choice'],
    ['tek kalite', 'single quality'],
    ['şu an {a}', 'now {a}'],
    ['küçültülür', 'downscaled'],
    ['Görüntü kalitesi kaydedildi', 'Video quality saved'],
    ['Bağlantına göre otomatik', 'Automatic, based on your connection'],
    ['{a}p, yalnızca senin için', '{a}p, just for you'],
    ['Oynatıcı hazır', 'Player ready'],
    ['{a} çözünürlük: {b}', '{a} resolutions: {b}'],
    ['Çözünürlük {a}', 'Resolution {a}'],
    ['otomatik', 'auto'],
    ['elle', 'manual'],
    ['otomatik, {a}', 'auto, {a}'],
    ['elle, {a}', 'manual, {a}'],
    ['Tarayıcının kendi HLS desteği', 'Browser’s built-in HLS'],
    ['Doğrudan video dosyası', 'Direct video file'],
    ['Oynatıcı uyarısı', 'Player warning'],
    ['Oynatıcı hatası, kurtarılıyor', 'Player error, recovering'],
    ['oynatıcı hatası', 'player error'],

    // ---- ses ve altyazı menüsü
    ['Ses ve altyazı', 'Audio & subtitles'],
    ['Oda ayarlarını kullan', 'Use room settings'],
    ['Burada seçtiğin ses ve altyazı odanın varsayılanı olur. Çözünürlük herkese özeldir.', 'The audio and subtitles you pick here become the room default. Quality is personal.'],
    ['Açıkken kurucunun ses ve altyazı seçimi sana da uygulanır. Kendin seçersen kapanır.', 'When on, the host’s audio and subtitle choice applies to you. Picking your own turns it off.'],
    ['yalnızca kurucu değiştirebilir', 'only the host can change this'],
    ['Ses', 'Audio'],
    ['Altyazı', 'Subtitles'],
    ['İkinci altyazı', 'Second subtitle'],
    ['Görünüm', 'Appearance'],
    ['Renk, kenar, arka plan', 'Color, edge, background'],
    ['Altyazı ara', 'Find subtitles'],
    ['Kaydır', 'Shift'],
    ['Boyut', 'Size'],
    ['Bilgisayardan altyazı yükle', 'Upload subtitle from computer'],
    ['Tek ses parçası', 'Single audio track'],
    ['Kapalı', 'Off'],
    ['kapalı', 'off'],
    ['hazırlanıyor', 'preparing'],
    ['varsayılan', 'default'],
    ['Geri', 'Back'],
    ['Oda ses/altyazı ayarları uygulandı', 'Room audio/subtitle settings applied'],
    ['Oda ses/altyazı ayarları uygulanıyor', 'Applying room audio/subtitle settings'],
    ['Kendi ses ve altyazı seçimin geçerli', 'Your own audio and subtitle choice is active'],
    ['Oda ayarlarına dönmek için menüdeki anahtarı aç', 'Turn on the switch in the menu to go back to room settings'],
    ['Ses: {a}, altyazı: {b}', 'Audio: {a}, subtitles: {b}'],
    ['Ses: {a}, altyazı: {b} ve {c}', 'Audio: {a}, subtitles: {b} and {c}'],
    ['Ses parçası değişti', 'Audio track changed'],
    ['Altyazı eklenemedi', 'Could not add subtitle'],
    ['Altyazı yüklendi: {a}', 'Subtitle loaded: {a}'],
    ['Altyazı yüklenemedi', 'Could not load subtitle'],
    ['{a} satır', '{a} lines'],

    // ---- altyazı görünümü
    ['Altyazı görünümü', 'Subtitle appearance'],
    ['Sıfırla', 'Reset'],
    ['Bu bir örnek altyazı satırı', 'This is a sample subtitle line'],
    ['iki satır da olabilir.', 'it can span two lines.'],
    ['Yükseklik', 'Height'],
    ['alttan %{a}', '{a}% from bottom'],
    ['en altta', 'at the bottom'],
    ['Yazı rengi', 'Text color'],
    ['Yazı tipi', 'Font'],
    ['Site', 'Site'],
    ['Sade', 'Plain'],
    ['Kalınlık', 'Weight'],
    ['Normal', 'Normal'],
    ['Kalın', 'Bold'],
    ['Kenar', 'Edge'],
    ['Yok', 'None'],
    ['Çerçeve', 'Outline'],
    ['Gölge', 'Shadow'],
    ['Kenar rengi', 'Edge color'],
    ['Çerçeve kalınlığı', 'Outline width'],
    ['Arka plan', 'Background'],
    ['Kutu', 'Box'],
    ['Kutu rengi', 'Box color'],
    ['Kutu opaklığı', 'Box opacity'],
    ['%{a}', '{a}%'],
    ['Özel renk', 'Custom color'],
    ['Altyazı görünümü sıfırlandı', 'Subtitle appearance reset'],

    // ---- OpenSubtitles
    ['Anahtar', 'Key'],
    ["Herkes kendi anahtarını kullanır. Anahtar yalnızca bu tarayıcıda saklanır; arama ve indirme buradan doğrudan OpenSubtitles'a gider, indirme hakkı da senden düşer. Ücretsiz anahtarı opensubtitles.com hesabındaki API consumers bölümünden alabilirsin.", 'Everyone uses their own key. It is stored only in this browser; searches and downloads go straight from here to OpenSubtitles and count against your own quota. Get a free key under API consumers in your opensubtitles.com account.'],
    ['API anahtarı', 'API key'],
    ['Daha çok indirme hakkı için giriş yap (isteğe bağlı)', 'Log in for more downloads (optional)'],
    ['OpenSubtitles kullanıcı adı', 'OpenSubtitles username'],
    ['Şifre', 'Password'],
    ["Şifre saklanmaz; yalnızca OpenSubtitles'tan oturum anahtarı almak için kullanılır.", 'The password is not stored; it is only used to get a session token from OpenSubtitles.'],
    ['Kaydet', 'Save'],
    ['Anahtarı sil', 'Remove key'],
    ['Film ya da dizi adı', 'Movie or show title'],
    ['Ara', 'Search'],
    ['{a} olarak giriş yapıldı.', 'Logged in as {a}.'],
    ['Anahtarla, giriş yapmadan kullanıyorsun; indirme hakkı daha az.', 'Using the key without logging in; you get fewer downloads.'],
    ['OpenSubtitles anahtarın silindi', 'Your OpenSubtitles key was removed'],
    ['Bu tarayıcıda kayıtlı değil artık', 'It is no longer stored in this browser'],
    ['API anahtarını yapıştır.', 'Paste your API key.'],
    ['Anahtar deneniyor…', 'Checking the key…'],
    ['OpenSubtitles hazır', 'OpenSubtitles ready'],
    ['{a} olarak giriş yapıldı', 'Logged in as {a}'],
    ['{a} olarak giriş yapıldı, günde {b} indirme', 'Logged in as {a}, {b} downloads a day'],
    ['Anahtar kaydedildi (yalnızca bu tarayıcıda)', 'Key saved (only in this browser)'],
    ['Aranacak bir ad yaz.', 'Type a title to search.'],
    ['Aranıyor…', 'Searching…'],
    ['{a} sonuç. Birine dokununca odaya eklenir, herkes görür.', '{a} results. Tap one to add it to the room for everyone.'],
    ['Sonuç yok. Adı kısaltmayı ya da başka dil eklemeyi dene.', 'No results. Try a shorter title or another language.'],
    ['birebir', 'exact match'],
    ['odada', 'in room'],
    ['İE', 'HI'],
    ['İşitme engelliler için', 'For the hard of hearing'],
    ['çeviri', 'machine'],
    ['Makine çevirisi', 'Machine translation'],
    ['Bu altyazı zaten odada; senin için seçildi.', 'This subtitle is already in the room; it was selected for you.'],
    ['İndiriliyor…', 'Downloading…'],
    ['Eklendi ve seçildi; odadaki herkes listede görüyor.', 'Added and selected; everyone in the room can see it in the list.'],
    ['Eklendi ve seçildi; odadaki herkes listede görüyor. Bugün {a} indirme hakkın kaldı.', 'Added and selected; everyone in the room can see it in the list. {a} downloads left today.'],
    ['Eklendi ve seçildi; odadaki herkes listede görüyor. Bugün {a} indirme hakkın kaldı ({b} sonra yenilenir).', 'Added and selected; everyone in the room can see it in the list. {a} downloads left today (resets in {b}).'],
    ['İndirme hakkın doldu: {a}', 'Your download quota is used up: {a}'],
    ["OpenSubtitles'a ulaşılamadı (bağlantı ya da tarayıcı engeli)", 'Could not reach OpenSubtitles (network or browser block)'],
    ['Anahtar ya da oturum kabul edilmedi: {a}', 'Key or session was rejected: {a}'],
    ['Türkçe', 'Turkish'],
    ['İngilizce', 'English'],
    ['Almanca', 'German'],
    ['Fransızca', 'French'],
    ['İspanyolca', 'Spanish'],
    ['Arapça', 'Arabic'],
    ['Rusça', 'Russian'],
    ['İtalyanca', 'Italian'],
    ['Japonca', 'Japanese'],
    ['Korece', 'Korean'],
    ['Türkçe Dublaj', 'Turkish dub'],

    // ---- yan panel, sohbet, kişiler
    ['Sohbet', 'Chat'],
    ['Kişiler', 'People'],
    ['Etkinlik', 'Activity'],
    ['Ayrıntılar', 'Details'],
    ['Temizle', 'Clear'],
    ['Gönder', 'Send'],
    ['Mesaj yaz, Enter ile gönder', 'Type a message, Enter to send'],
    ['Sohbet mesajı', 'Chat message'],
    ['Sohbet burada. Birini davet etmek için üstten bağlantıyı kopyala.', 'Chat lives here. Copy the link at the top to invite someone.'],
    ['Kurucu', 'Host'],
    ['Sen', 'You'],
    ['kendi seçimi', 'own choice'],
    ['Hata: {a}', 'Error: {a}'],
    ['Arabelleğe alıyor', 'Buffering'],
    ['İzliyor', 'Watching'],
    ['Görüntü', 'Quality'],
    ['Tampon', 'Buffer'],
    ['Senkron', 'Sync'],
    ['Gecikme', 'Latency'],
    ['Hız', 'Speed'],
    ['senin, otomatik', 'yours, auto'],
    ['senin görüntün', 'your quality'],
    ['senkron farkı', 'sync offset'],
    ['Tamamı', 'All of it'],
    ['sunucuda hazır', 'ready on server'],
    ['kişi', 'person'],
    ['kişi izliyor', 'people watching'],
    ['Davet bağlantısı kopyalandı', 'Invite link copied'],
    ['Bağlantıyı alan herkes şifresiz odaya girebilir', 'Anyone with the link can enter the room without a password'],
    ['Eklenti bağlantısı kopyalandı', 'Extension link copied'],
    ['Eklenti penceresine yapıştır', 'Paste it into the extension popup'],

    // ---- video ekle penceresi ve yakalama
    ['Yapıştır', 'Paste'],
    ['Panodan yapıştır', 'Paste from clipboard'],
    ['Videoyu bul', 'Find video'],
    ['Film sayfasının bağlantısı ya da doğrudan .m3u8 / .mp4', 'Movie page link, or a direct .m3u8 / .mp4'],
    ['Sayfayı arka planda açıp videoyu bulacağız. Reklam ya da oynat düğmesi gerekirse aşağıdaki görüntüye tıklayabilirsin.', 'We open the page in the background and find the video. If an ad or a play button is in the way, click the preview below.'],
    ['Video yalnızca oda kurucusu tarafından eklenebilir. Arama sürerken ilerlemeyi buradan izleyebilirsin.', 'Only the room host can add a video. You can follow the search from here.'],
    ['Bağlantı http:// ya da https:// ile başlamalı', 'The link must start with http:// or https://'],
    ['Panoya erişilemedi', 'Could not access the clipboard'],
    ['Kutuya tıklayıp Ctrl+V ile yapıştırabilirsin', 'Click the box and paste with Ctrl+V'],
    ['Site doğrulama istiyor mu (Cloudflare vb.)? Kendi tarayıcınla gönder', 'Site asks for verification (Cloudflare etc.)? Send it from your own browser'],
    ["Sunucudaki tarayıcı otomasyonla yönetildiği için bazı siteler onu içeri almaz. Bu durumda sayfayı kendi Chrome'unda açarsın, doğrulamayı kendin geçersin; ReisubW2G eklentisi oynayan videonun linkini odaya gönderir. Video yine sunucu üzerinden herkese dağıtılır.", 'Some sites refuse the server’s automated browser. In that case open the page in your own Chrome and pass the check yourself; the ReisubW2G extension sends the playing video’s link to the room. The video is still served to everyone through the server.'],
    ['Eklentiyi indir', 'Download the extension'],
    ['Firefox ya da Zen kullanıyorsan', 'On Firefox or Zen,'],
    ['kalıcı sürümü kur', 'install the permanent version'],
    ['(imzalı, kendini günceller).', '(signed, updates itself).'],
    ["zip'i bir klasöre çıkar.", 'then unzip it into a folder.'],
    ['Eklenti bağlantısını kopyala', 'Copy extension link'],
    ['ve eklenti penceresine yapıştır (oda başına bir kez).', 'and paste it into the extension popup (once per room).'],
    ['Eklenti bağlantısı oda kurucusu yetkisi taşır, kimseyle paylaşma. Cloudflare çerezlerin sunucuya gönderilmez.', 'The extension link carries host rights, do not share it. Your Cloudflare cookies are never sent to the server.'],
    ['Tarayıcı görüntüsü bekleniyor…', 'Waiting for the browser view…'],
    ['Tıklaman uzak tarayıcıya iletilir', 'Your clicks are sent to the remote browser'],
    ['Uzak tarayıcı görüntüsü', 'Remote browser view'],
    ['Oynatmayı yeniden dene', 'Retry playback'],
    ['Aşağı kaydır', 'Scroll down'],
    ['Uzak sayfaya yazı gönder', 'Type into the remote page'],
    ['Yaz', 'Type'],
    ['Tarayıcıyı kapat', 'Close browser'],
    ['Bulunan videolar', 'Videos found'],
    ['Oynatıcı başlatılıyor, ağ trafiği izleniyor…', 'Starting playback, watching network traffic…'],
    ['Sayfadaki çerçeveler', 'Frames on the page'],
    ['Henüz yok', 'None yet'],
    ['Altyazı dosyaları', 'Subtitle files'],
    ['Başlıyor', 'Starting'],
    ['Tarayıcı açılıyor', 'Opening browser'],
    ['Sayfa yükleniyor', 'Loading page'],
    ['Video aranıyor', 'Looking for video'],
    ['İnceleniyor', 'Analyzing'],
    ['Video bulundu', 'Video found'],
    ['Tarayıcı kapalı', 'Browser closed'],
    ['gerçek pencere, sanal ekran', 'real window, virtual display'],
    ['görünür pencere', 'visible window'],
    ['başsız', 'headless'],
    ['eklenti ile', 'via extension'],
    ['Kendi tarayıcın', 'Your own browser'],
    ['Tarayıcı kapatıldı. Yeni bir bağlantı ekleyerek tekrar açabilirsin.', 'The browser is closed. Add a new link to open it again.'],
    ['{a} çözünürlük, en yüksek {b}p', '{a} resolutions, up to {b}p'],
    ['tek çözünürlük', 'single resolution'],
    ['1 çözünürlük, en yüksek {b}p', '1 resolution, {b}p'],
    ['Bunu oynat', 'Play this'],
    ['{a} ses', '{a} audio'],
    ['{a} altyazı', '{a} subtitles'],
    ['canlı', 'live'],
    ['Akış (HLS)', 'Stream (HLS)'],
    ['Video dosyası', 'Video file'],
    ['gizli', 'hidden'],
    ['uygun', 'good fit'],
    ['Seçili', 'Selected'],
    ['Seç', 'Pick'],
    ['Başlıksız', 'Untitled'],
    ['Doğrudan aç', 'Open directly'],
    ['Bu çerçeveyi üst sayfanın Referer bilgisiyle tek başına aç', 'Open this frame on its own with the parent page as Referer'],
    ['Kısa — reklam olabilir', 'Short — might be an ad'],
    ['Analiz hatası: {a}', 'Analysis error: {a}'],

    // ---- istatistik
    ['Bu cihaz', 'This device'],
    ['Sunucu tamponu', 'Server buffer'],
    ['Dolu', 'Filled'],
    ['{a} iniyor', '{a} downloading'],
    ['hedef {a}', 'target {a}'],
    ['hız ×{a}', 'rate ×{a}'],
    ['gecikme {a}', 'latency {a}'],
    ['Kaynak sunucu', 'Source server'],
    ['Önbellek', 'Cache'],
    ['Ön-yükleme', 'Preloading'],
    ['Kaynak', 'Source'],
    ['Kullanılan', 'Used'],
    ['Parça', 'Pieces'],
    ['İsabet / ıska', 'Hits / misses'],
    ['Atılan', 'Evicted'],
    ['Odaya gönderilen', 'Sent to room'],
    ['Sona kadar hazır', 'Ready to the end'],
    ['Tampon dolu, izledikçe ilerliyor', 'Buffer full, moves as you watch'],
    ['İndiriliyor', 'Downloading'],
    ['Oda konumu', 'Room position'],
    ['İleride hazır', 'Ready ahead'],
    ['İndirilen / hata', 'Downloaded / errors'],
    ['Tür', 'Type'],
    ['HLS akışı', 'HLS stream'],
    ['HLS akışı, canlı', 'HLS stream, live'],
    ['Süre', 'Length'],
    ['Çözünürlükler', 'Resolutions'],
    ['Ön-yüklenen', 'Preloaded'],
    ['İstek', 'Requests'],
    ['İndirilen', 'Downloaded'],
    ['Hata', 'Errors'],
    ['Son hata', 'Last error'],
    ['Bant tahmini', 'Bandwidth estimate'],
    ['Saat farkı', 'Clock offset'],
    ['Düşen kare', 'Dropped frames'],
    ['Durum', 'State'],
    ['Hedef', 'Target'],
    ['Hız', 'Speed'],

    // ---- ayarlar
    ['Oda', 'Room'],
    ['Başlatmadan önce herkesi bekle', 'Wait for everyone before starting'],
    ['Başlamak için gereken tampon', 'Buffer needed to start'],
    ['sn', 's'],
    ['En uzun bekleme', 'Longest wait'],
    ['Biri takılırsa herkesi durdur', 'Pause everyone if someone stalls'],
    ['Adın', 'Your name'],
    ['Bildirim baloncukları', 'Notification bubbles'],
    ['Yalnızca önemliler', 'Important only'],
    ['Hepsi', 'All'],
    ['Sekme arkadayken masaüstü bildirimi', 'Desktop notifications when the tab is in the background'],
    ['Kendi tampon hedefin', 'Your own buffer target'],
    ['Perde ışığı (videonun renkleri etrafa yansır)', 'Ambient light (the video’s colors glow around it)'],
    ['Dil', 'Language'],

    // ---- sunucu bildirimleri: oda
    ['Oda oluşturuldu', 'Room created'],
    ['Kod: {a}', 'Code: {a}'],
    ['sunucu tamponu {a} MB', 'server buffer {a} MB'],
    ['{a} katıldı', '{a} joined'],
    ['Oda kurucusu', 'Room host'],
    ['{a} kişi', '{a} people'],
    ['{a} kişi kaldı', '{a} people left'],
    ['{a} ayrıldı', '{a} left'],
    ['Yeni üye için kısa senkron', 'Quick sync for a new member'],
    ['{a} arabelleğe alıyor', '{a} is buffering'],
    ['Önce bir video yükle', 'Load a video first'],
    ['Herkesin hazır olması bekleniyor', 'Waiting for everyone to be ready'],
    ['hedef: herkes {a} sn ileriyi arabelleğe alsın (en fazla {b} sn)', 'goal: everyone buffers {a} s ahead (at most {b} s)'],
    ['{a} başlattı', '{a} started it'],
    ['Sistem', 'System'],
    ['▶ Oynatılıyor', '▶ Playing'],
    ['⏸ Durduruldu', '⏸ Paused'],
    ['Durduruldu', 'Paused'],
    ['⏩ Atlandı', '⏩ Seeked'],
    ['Atlandı', 'Seeked'],
    ['{a} atladı', '{a} seeked'],
    ['{a} durdurdu', '{a} paused'],
    ['Herkes hazır', 'Everyone is ready'],
    ['Yeni video', 'New video'],
    ['Bekleme zaman aşımı', 'Wait timed out'],
    ['{a} beklenmeden başlatıldı', 'Started without waiting for {a}'],
    ['Zaman aşımı', 'Timed out'],
    ['Arabellek bitti, herkes bekliyor', 'Buffer ran out, everyone is waiting'],
    ['{a} takıldı', '{a} stalled'],
    ['Video bitti', 'Video ended'],
    ['Video süresi öğrenildi', 'Video length detected'],
    ['{a}: çözünürlük {b}', '{a}: quality {b}'],
    ['elle seçildi', 'chosen manually'],
    ['{a}: oynatıcı hatası', '{a}: player error'],
    ['Geçersiz bağlantı', 'Invalid link'],
    ['Kaynak yakalama başladı', 'Source capture started'],
    ['Yakalama başarısız', 'Capture failed'],
    ['Altyazı odaya eklendi', 'Subtitle added to the room'],
    ['Eklenti kaynağı işlenemedi', 'Could not process the source from the extension'],
    ['Kaynak otomatik seçildi', 'Source picked automatically'],
    ['Kaynak elle seçildi', 'Source picked manually'],
    ['Kaynak hazırlanamadı', 'Could not prepare the source'],
    ['Video hazır', 'Video ready'],
    ['▶ ile herkes birlikte başlar', 'press ▶ and everyone starts together'],
    ['canlı yayın herkeste kendiliğinden başlar', 'the live stream starts on its own for everyone'],
    ['Oda varsayılanları güncellendi', 'Room defaults updated'],
    ['{a}: ses {b}, altyazı {c}', '{a}: audio {b}, subtitles {c}'],
    ['Oda bulunamadı', 'Room not found'],
    ['Oda bulunamadı (sunucu yeniden başlamış olabilir)', 'Room not found (the server may have restarted)'],
    ['Video eklemeyi sadece oda kurucusu yapabilir: odadaki "Eklenti bağlantısı"nı kopyala', 'Only the room host can add videos: copy the room’s “Extension link”'],
    ['Gönderilecek video yok', 'No video to send'],
    ['Yüklenen altyazı', 'Uploaded subtitle'],
    ['Altyazı eklendi', 'Subtitle added'],
    ['{a} ({b} satır)', '{a} ({b} lines)'],
    ['Dosya altyazı için fazla büyük', 'The file is too large for a subtitle'],
    ['Bu bağlantı OpenSubtitles indirme bağlantısı değil', 'This is not an OpenSubtitles download link'],
    ['İndirme bağlantısı HTTP {a} döndü; süresi dolmuş olabilir', 'The download link returned HTTP {a}; it may have expired'],
    ['İndirme OpenSubtitles dışına yönlendi', 'The download redirected outside OpenSubtitles'],
    ['{a} altyazı ekledi', '{a} added a subtitle'],
    ['Biri', 'Someone'],
    ['{a} satır. Ses ve altyazı menüsünden herkes seçebilir.', '{a} lines. Anyone can pick it in the Audio & subtitles menu.'],
    ['Proxy hatası', 'Proxy error'],
    ['Yetki yok', 'Not allowed'],
    ['Video yalnızca oda kurucusu tarafından yüklenebilir', 'Only the room host can load a video'],
    ['Oda ayarları değişti', 'Room settings changed'],
    ['Giriş gerekli', 'Login required'],

    // ---- sunucu bildirimleri: kaynak ve tampon
    ['Kaynak bir m3u8 playlist değil (HTML ya da hata sayfası döndü)', 'The source is not an m3u8 playlist (got HTML or an error page)'],
    ['Gizli playlist kullanılıyor', 'Using a hidden playlist'],
    ['Sayfanın bellekte oluşturduğu m3u8 sunucuya alındı; göreli yollar çerçeve adresine göre çözülüyor', 'The m3u8 the page built in memory was taken to the server; relative paths resolve against the frame address'],
    ['En yüksek çözünürlük seçildi', 'Highest resolution selected'],
    ['{a} varyant: {b} → ön-yükleme {c} ({d} Mbps)', '{a} variants: {b} → preloading {c} ({d} Mbps)'],
    ['Ses parçaları', 'Audio tracks'],
    ['Tek çözünürlüklü HLS', 'Single-resolution HLS'],
    ['Master playlist yok; tek varyant kullanılacak', 'No master playlist; using the single variant'],
    ['Şifreli segmentler (AES-128)', 'Encrypted segments (AES-128)'],
    ['Anahtar da proxy üzerinden iletilecek', 'The key is proxied too'],
    ['{a} MB, {b}', '{a} MB, {b}'],
    ['Range yok, önbellek devre dışı', 'no Range support, cache disabled'],
    ['Altyazılar', 'Subtitles'],
    ['Altyazı bulunamadı', 'No subtitles found'],
    ['Altyazı dosyasını elle ekleyebilirsin (Altyazı ekle)', 'You can add a subtitle file by hand (Upload subtitle)'],
    ['Alt kaliteler eklendi', 'Lower qualities added'],
    ['Kaynak yalnızca {a}p veriyor; {b} sunucuda küçültülerek sunulacak. Seçen olursa hazırlanır.', 'The source only offers {a}p; {b} will be downscaled on the server, prepared when someone picks one.'],
    ['Alt kaliteler üretilemedi', 'Could not create lower qualities'],
    ['Alt kaliteler üretilemiyor', 'Lower qualities unavailable'],
    ['Sunucuda ffmpeg yok', 'ffmpeg is not installed on the server'],
    ['{a}p hazırlanamadı', 'Could not prepare {a}p'],
    ['{a}p yavaş hazırlanıyor', '{a}p is preparing slowly'],
    ["{a} sn'lik parça {b} sn sürdü; sunucu işlemcisi yetişmiyor olabilir, takılma olursa başka kalite seç", 'A {a} s segment took {b} s; the server CPU may not keep up, pick another quality if it stutters'],
    ['Playlist yüklendi ({a})', 'Playlist loaded ({a})'],
    ['{a} segment, {b}', '{a} segments, {b}'],
    ['{a} segment, {b} (canlı)', '{a} segments, {b} (live)'],
    ['Ses parçası yüklenemedi', 'Could not load the audio track'],
    ['Ön-yükleme sesi değişti', 'Preload audio changed'],
    ['Sunucu tamponu artık oda varsayılan ses parçasını dolduruyor', 'The server buffer now fills the room’s default audio track'],
    ['Kamufle segment çözüldü', 'Disguised segments decoded'],
    ['Segmentler "{a}" kılığında (başlık "{b}", {c} bayt)', 'Segments disguised as "{a}" (header "{b}", {c} bytes)'],
    ['gerçek {a} verisi ayıklandı', 'real {a} data extracted'],
    ['Ön-yükleme başladı', 'Preloading started'],
    ['Hedef: {a} MB sunucu tamponu, en yüksek çözünürlükte', 'Target: {a} MB server buffer, at the highest resolution'],
    ['Tampon: {a} MB', 'Buffer: {a} MB'],
    ['İleride ~{a} hazır', '~{a} ready ahead'],
    ['{a} MB tampon doldu', '{a} MB buffer full'],
    ['İleride ~{a} sunucuda hazır. Bundan sonra yalnızca tampon yetişmezse haber verilecek.', '~{a} ready ahead on the server. From now on you will only hear about it if the buffer falls behind.'],
    ['Videonun sonuna kadar önbelleğe alındı', 'Cached to the end of the video'],
    ['{a} → son', '{a} → end'],
    ['Ön-yükleme hatası', 'Preload error'],
    ['Tampon bu video için küçük', 'The buffer is small for this video'],
    ['{a} MB sadece ~{b} ileriye yetiyor (yüksek bitrate). Sunucuda CACHE_MB değerini artırabilirsin.', '{a} MB covers only ~{b} ahead (high bitrate). You can raise CACHE_MB on the server.'],
    ['Tampon toparlandı', 'Buffer recovered'],
    ['Tampon yetişmiyor', 'Buffer is falling behind'],
    ['İleride sadece ~{a} hazır: {b}', 'Only ~{a} ready ahead: {b}'],
    ['kaynak sunucu hata veriyor ({a})', 'the source server returns errors ({a})'],
    ['bilinmeyen hata', 'unknown error'],
    ['indirme {a}, video {b} istiyor; kaynak sunucu yavaş', 'downloading at {a}, the video needs {b}; the source server is slow'],
    ['kaynak sunucudan veri gelmiyor', 'no data from the source server'],
    ['indirme {a}; kısa süreli yavaşlama olabilir', 'downloading at {a}; may be a short slowdown'],
    ['Altyazı ayrıştırılamadı', 'Could not parse the subtitle'],
    ['Altyazı hazır: {a}', 'Subtitle ready: {a}'],
    ['{a} satır, dil: {b}', '{a} lines, language: {b}'],
    ['Altyazı alınamadı: {a}', 'Could not fetch subtitle: {a}'],

    // ---- sunucu bildirimleri: yakalama tarayıcısı
    ['Sanal ekran açılamadı', 'Could not open the virtual display'],
    ['{a}; başsız moda geçiliyor', '{a}; switching to headless mode'],
    ['Tarayıcı başlatıldı', 'Browser started'],
    ['sanal ekranda gerçek pencere (Xvfb)', 'real window on a virtual display (Xvfb)'],
    ['başsız mod', 'headless mode'],
    ['gizlilik yamaları aktif', 'stealth patches on'],
    ['{a} başlatılamadı', 'Could not start {a}'],
    ['Eklentiden kaynak geldi', 'Source received from the extension'],
    ['{a} video, {b} altyazı', '{a} videos, {b} subtitles'],
    ['Gelen linkler sunucudan açılamadı', 'The server could not open the received links'],
    ["Video sunucusu VDS'ten gelen isteği reddetti olabilir (link IP'ye ya da oturuma bağlı). Sayfayı yenileyip videoyu yeniden başlatarak tekrar gönder.", 'The video host may have refused the server’s request (link tied to an IP or session). Reload the page, restart the video and send again.'],
    ['Eklentide seçilen video kullanılıyor', 'Using the video picked in the extension'],
    ['Doğrudan medya bağlantısı', 'Direct media link'],
    ['Tür: {a}, tarayıcı atlandı', 'Type: {a}, browser skipped'],
    ['Bağlantı doğrudan oynatılamadı', 'The link could not be played directly'],
    ['Sayfa olarak tarayıcıda açılıp video aranacak', 'It will be opened as a page and searched for video'],
    ['Tarayıcı hazırlanıyor', 'Preparing the browser'],
    ['Kaynak yakalama için gizlilik yamalı Chrome açılıyor', 'Opening stealth-patched Chrome to capture the source'],
    ['Açılır pencere kapatıldı', 'Pop-up closed'],
    ['Sayfa açılıyor', 'Opening page'],
    ['Sayfa yüklendi', 'Page loaded'],
    ['Sayfa tam yüklenemedi', 'Page did not fully load'],
    ['Henüz video kaynağı bulunamadı', 'No video source found yet'],
    ['Önizlemeye tıklayarak oynatmayı elle başlatabilirsin', 'Click the preview to start playback by hand'],
    ['Oynatma denemesi #{a}', 'Playback attempt #{a}'],
    ["{a} çerçeve (iç içe iframe'ler dahil) taranıyor", 'Scanning {a} frames (nested iframes included)'],
    ['Oynat düğmesine tıklandı', 'Clicked the play button'],
    ['Sayfa yönlendi', 'Page redirected'],
    ['Koruma yönlendirmesi engellendi', 'Blocked a protection redirect'],
    ['Gizli DASH playlist bulundu', 'Hidden DASH playlist found'],
    ['Bu sürümde DASH desteklenmiyor', 'DASH is not supported in this version'],
    ['Gizli playlist yakalandı ({a}: URL)', 'Hidden playlist captured ({a}: URL)'],
    ['Ağda görünmeyen m3u8, {a} bayt', 'm3u8 not visible on the network, {a} bytes'],
    ['çerçeve {a}', 'frame {a}'],
    ['Kılık değiştirmiş playlist', 'Disguised playlist'],
    ['İçerik türü "{a}" ama gövde m3u8: {b}', 'Content type "{a}" but the body is m3u8: {b}'],
    ['İçerik türü "{a}" ama gövde m3u8 (master): {b}', 'Content type "{a}" but the body is m3u8 (master): {b}'],
    ['DASH (.mpd) kaynağı yakalandı', 'DASH (.mpd) source captured'],
    ['Bu sürümde DASH desteklenmiyor; HLS/MP4 aranmaya devam ediliyor. {a}', 'DASH is not supported in this version; still looking for HLS/MP4. {a}'],
    ['Ağ isteği yakalandı ({a})', 'Network request captured ({a})'],
    ['yanıt: {a}', 'response: {a}'],
    ['istek: {a}', 'request: {a}'],
    ['doğrudan: {a}', 'direct: {a}'],
    ['eklenti: {a}', 'extension: {a}'],
    ['eklenti (gizli playlist): {a}', 'extension (hidden playlist): {a}'],
    ['Adsız', 'Untitled'],
    ['Segment', 'Segments'],
    ['Harici altyazı bulundu', 'External subtitle found'],
    ['{a} ({b}, {c} satır)', '{a} ({b}, {c} lines)'],
    ['dil ?', 'language ?'],
    ['Altyazı indirilemedi', 'Could not download subtitle'],
    ['Küçük video dosyası atlandı', 'Skipped a small video file'],
    ['{a} MB — muhtemelen reklam', '{a} MB — probably an ad'],
    ['Aday analiz edildi: {a}', 'Candidate analyzed: {a}'],
    ['Aday analiz edilemedi', 'Could not analyze candidate'],
    ['süre {a}', 'length {a}'],
    ['CANLI', 'LIVE'],
    ['AES şifreli', 'AES encrypted'],
    ['Otomatik kaynak seçimi', 'Automatic source choice'],
    ['{a} puan {b}', '{a} score {b}'],
    ['Çerçeve doğrudan açılıyor', 'Opening the frame directly'],
    ['Uzaktan giriş hatası', 'Remote input error'],
    ['Yakalama tarayıcısı kapatıldı', 'Capture browser closed'],
    ['zaman aşımı (10 dk)', 'timeout (10 min)'],
    ['kaynak seçildi, kaynak tasarrufu', 'source picked, saving resources'],
    ['yeni bağlantı', 'new link'],
    ['oda kapandı', 'room closed'],
    ['{a} kapattı', '{a} closed it'],
    ['Altyazı', 'Subtitles'],
  ];

  // Sözlükten tam eşleşme haritası ve yer tutuculu kalıplar
  const exact = new Map();
  const patterns = [];
  const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (const [tr, en] of EN) {
    if (!/\{[a-z]\}/.test(tr)) {
      if (!exact.has(tr)) exact.set(tr, en);
      continue;
    }
    const keys = [];
    const re = new RegExp('^' + escRe(tr).replace(/\\\{([a-z])\\\}/g, (_, k) => (keys.push(k), '([\\s\\S]+?)')) + '$');
    patterns.push({ re, keys, en, fixed: tr.replace(/\{[a-z]\}/g, '').length });
  }
  patterns.sort((a, b) => b.fixed - a.fixed); // en çok sabit metin içeren kalıp önce

  const cache = new Map();
  function split(s, sep, depth) {
    if (!s.includes(sep)) return null;
    const parts = s.split(sep);
    const out = parts.map((x) => translate(x, depth + 1));
    return out.some((x, i) => x !== parts[i]) ? out.join(sep) : null;
  }
  function tr1(s, depth) {
    if (exact.has(s)) return exact.get(s);
    const dot = split(s, ' · ', depth);
    if (dot != null) return dot;
    for (const p of patterns) {
      const m = p.re.exec(s);
      if (!m) continue;
      const vals = {};
      p.keys.forEach((k, i) => (vals[k] = depth < 3 ? translate(m[i + 1], depth + 1) : m[i + 1]));
      return p.en.replace(/\{([a-z])\}/g, (_, k) => vals[k] ?? '');
    }
    return split(s, ' — ', depth);
  }
  // Baştaki ve sondaki boşluk/ayraç korunur, çekirdek çevrilir (", Herkes hazır" → ", Everyone is ready")
  function translate(s, depth = 0) {
    if (lang !== 'en' || !s || !/[A-Za-zÇĞİÖŞÜçğıöşü]/.test(s)) return s;
    if (cache.has(s)) return cache.get(s);
    const m = /^([\s,·;—–]*)([\s\S]*?)([\s,·;—–]*)$/.exec(s);
    let out = m[2] ? tr1(m[2], depth) : null;
    out = out == null ? s : m[1] + out + m[3];
    if (cache.size > 5000) cache.clear();
    cache.set(s, out);
    return out;
  }

  // Bütün öğe çevirileri (cümle içinde biçimlendirme olan yerler)
  const HTML_EN = {
    extStep2: '<b>Chrome, Edge, Brave:</b> open <code>chrome://extensions</code>, turn on <b>Developer mode</b> (top right) and choose the folder with <b>Load unpacked</b>.<br><b>Firefox, Zen:</b> open <code>about:debugging#/runtime/this-firefox</code>, choose <b>Load Temporary Add-on</b> and pick <code>manifest.json</code> in the folder. It is removed when the browser closes.',
    extStep4: 'Open the movie page, start the video, click the extension icon and press <b>Send to room</b>.',
  };

  const ATTRS = ['title', 'placeholder', 'aria-label', 'alt'];
  const skip = (el) => !el || el.closest('[translate="no"], script, style, code');
  function translateNode(n) {
    if (n.nodeType === 3) {
      if (skip(n.parentElement)) return;
      const v = translate(n.nodeValue);
      if (v !== n.nodeValue) n.nodeValue = v;
      return;
    }
    if (n.nodeType !== 1 || skip(n)) return;
    const key = n.getAttribute('data-i18n-html');
    if (key && HTML_EN[key]) {
      n.innerHTML = HTML_EN[key];
      n.removeAttribute('data-i18n-html');
      return;
    }
    for (const a of ATTRS) {
      const v = n.getAttribute(a);
      if (v) {
        const t = translate(v);
        if (t !== v) n.setAttribute(a, t);
      }
    }
    for (let c = n.firstChild; c; c = c.nextSibling) translateNode(c);
  }

  function start() {
    if (lang !== 'en') return;
    document.title = translate(document.title);
    translateNode(document.body);
    new MutationObserver((list) => {
      for (const m of list) {
        if (m.type === 'characterData') translateNode(m.target);
        else if (m.type === 'attributes') translateNode(m.target);
        else m.addedNodes.forEach(translateNode);
      }
    }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
    new MutationObserver(() => {
      const t = translate(document.title);
      if (t !== document.title) document.title = t;
    }).observe(document.querySelector('title'), { childList: true });
  }

  function setLang(l) {
    localStorage.setItem('w2g-lang', l);
    document.cookie = `w2g_lang=${l}; path=/; max-age=31536000; samesite=lax`;
    location.reload();
  }

  window.I18N = { lang, locale: lang === 'en' ? 'en-GB' : 'tr-TR', T: translate, setLang, start };
})();
